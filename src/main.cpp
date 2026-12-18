// Aether.exe, the host: it owns the window and the browser view (WebView2) and runs the core (Aether.core.dll), which
// holds everything else. An update swaps the core while this process, its window and its page stay (see core_api.h).
//
//   Aether.exe                     the app window
//   Aether.exe --serve             only the local server (tests)
//   Aether.exe --offscreen         a window that is never visible (tests)
//   --no-webview                   with --offscreen: the native window only, no page (tests of the host itself)
//   --data <folder>                where chats, bots and the key live (default: %LOCALAPPDATA%\Aether,
//                                  or the AETHER_HOME environment variable)
//   --size WxH                     window client size in 96-dpi units
//   --model <file> [--stream]      handed to the core: run this GGUF model instead of Claude
//
// Which core runs: <data>\core\active.txt names a file in <data>\core\; without it, Aether.core.dll beside this exe.
// To swap while running: put the new core in <data>\core\ under a new name, then write that name into
// <data>\core\pending.txt (or POST /api/core/swap). The host checks the new core, stops the old one, starts the new
// one on the same port with the same session token, and reloads the page only if the page's own files changed.
// A core that cannot start is refused and the old one keeps running (the reason goes to <data>\core\swap-failed.txt).
#include <windows.h>
#include <shellapi.h>

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <memory>
#include <mutex>
#include <stdexcept>

#include "../res/resource.h"
#include "core_api.h"
#include "json.h"
#include "util.h"
#include "window.h"

namespace fs = std::filesystem;
using namespace aether;

namespace {

std::string resource(HINSTANCE instance, int id) {
    HRSRC found = FindResourceW(instance, MAKEINTRESOURCEW(id), RT_RCDATA);
    HGLOBAL loaded = found ? LoadResource(instance, found) : nullptr;
    const void* data = loaded ? LockResource(loaded) : nullptr;
    if (!data) throw std::runtime_error("a built-in file is missing from Aether.exe");
    return std::string(static_cast<const char*>(data), SizeofResource(instance, found));
}

fs::path exe_dir() {
    std::wstring path(32768, L'\0');
    DWORD n = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
    path.resize(n);
    return fs::path(path).parent_path();
}

// Per Windows user, away from wherever the exe was put: a key and chats should not
// travel with a copied folder or end up in a code repository.
fs::path default_data_dir() {
    std::string home = env_var(L"AETHER_HOME");
    if (!home.empty()) return fs::path(widen(home));
    std::string local = env_var(L"LOCALAPPDATA");
    if (!local.empty()) return fs::path(widen(local)) / "Aether";
    return exe_dir() / "data";
}

// The WebView2 loader travels inside the exe and is unpacked into the data folder.
fs::path unpack_loader(HINSTANCE instance, const fs::path& data) {
    std::string bytes = resource(instance, IDR_LOADER);
    fs::path target = data / "runtime" / "WebView2Loader.dll";
    std::string existing;
    if (!read_file(target, existing) || existing != bytes) write_file_atomic(target, bytes);
    return target;
}

struct Options {
    bool serve = false;
    bool offscreen = false;
    bool no_webview = false;
    bool stream = false;  // --stream: read model weights from disk as needed
    int width = 0;
    int height = 0;
    fs::path data;
    std::wstring model;  // a GGUF file to run instead of Claude
};

Options parse_args() {
    Options options;
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    for (int i = 1; argv && i < argc; ++i) {
        std::wstring arg = argv[i];
        if (arg == L"--serve") options.serve = true;
        else if (arg == L"--offscreen") options.offscreen = true;
        else if (arg == L"--no-webview") options.no_webview = true;
        else if (arg == L"--stream") options.stream = true;
        else if (arg == L"--data" && i + 1 < argc) options.data = argv[++i];
        else if (arg == L"--model" && i + 1 < argc) options.model = argv[++i];
        else if (arg == L"--size" && i + 1 < argc) {
            int w = 0, h = 0;
            if (swscanf_s(argv[++i], L"%dx%d", &w, &h) == 2 && w >= 300 && h >= 300 && w <= 8000 && h <= 8000) {
                options.width = w;
                options.height = h;
            }
        }
    }
    if (argv) LocalFree(argv);
    if (options.data.empty()) options.data = default_data_dir();
    options.data = fs::absolute(options.data);
    return options;
}

// Brings an already running Aether forward instead of starting a second one.
bool already_running() {
    CreateMutexW(nullptr, TRUE, L"Local\\AetherApp.SingleInstance");  // held until exit
    if (GetLastError() != ERROR_ALREADY_EXISTS) return false;
    if (HWND other = FindWindowW(L"AetherWindow", nullptr)) {
        if (IsIconic(other)) ShowWindow(other, SW_RESTORE);
        SetForegroundWindow(other);
    }
    return true;
}

std::string trim(std::string s) {
    while (!s.empty() && (s.back() == '\n' || s.back() == '\r' || s.back() == ' ' || s.back() == '\t')) s.pop_back();
    size_t at = 0;
    while (at < s.size() && (s[at] == ' ' || s[at] == '\t' || s[at] == '\xEF' || s[at] == '\xBB' || s[at] == '\xBF')) at++;
    return s.substr(at);
}

// A bare file name of a .dll: nothing that could point outside <data>\core\.
bool plain_dll_name(const std::string& name) {
    return name.size() > 4 && name.size() < 100 && name.compare(name.size() - 4, 4, ".dll") == 0 &&
           name.find_first_of("/\\:") == std::string::npos && name.find("..") == std::string::npos;
}

// One loaded core file. Never unloaded: a thread of the old core may still be leaving its code, and a few MB of
// unused code is cheaper than a crash.
struct Core {
    HMODULE module = nullptr;
    fs::path path;
    AetherCoreStartFn start = nullptr;
    AetherCoreBusyFn busy = nullptr;
    AetherCoreStopFn stop = nullptr;
};

bool load_core(const fs::path& path, Core& core, std::string& error) {
    std::error_code ec;
    if (!fs::is_regular_file(path, ec)) {
        error = "the core file is not there: " + narrow(path.wstring());
        return false;
    }
    HMODULE module = LoadLibraryExW(path.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
    if (!module) {
        error = "the core file could not be loaded (error " + std::to_string(GetLastError()) + ")";
        return false;
    }
    auto abi = reinterpret_cast<AetherCoreAbiFn>(reinterpret_cast<void*>(GetProcAddress(module, "aether_core_abi")));
    core.start = reinterpret_cast<AetherCoreStartFn>(reinterpret_cast<void*>(GetProcAddress(module, "aether_core_start")));
    core.busy = reinterpret_cast<AetherCoreBusyFn>(reinterpret_cast<void*>(GetProcAddress(module, "aether_core_busy")));
    core.stop = reinterpret_cast<AetherCoreStopFn>(reinterpret_cast<void*>(GetProcAddress(module, "aether_core_stop")));
    if (!abi || !core.start || !core.busy || !core.stop) {
        FreeLibrary(module);  // nothing of it ran, so it is safe to let go
        error = "that file is not an Aether core";
        return false;
    }
    if (abi() != AETHER_CORE_ABI) {
        FreeLibrary(module);
        error = "that core was built for another version of the host (" + std::to_string(abi()) + " instead of " +
                std::to_string(AETHER_CORE_ABI) + ")";
        return false;
    }
    core.module = module;
    core.path = path;
    return true;
}

class CoreHost {
public:
    CoreHost(const Options& options, const fs::path& exe) : options_(options), exe_(exe), dir_(options.data / "core") {}

    // Starts the first core. Returns false with the reason when there is none that runs.
    bool boot(std::string& error) {
        {
            // A core staged while Aether was closed is simply the one to start with.
            std::string text;
            std::error_code ec;
            if (read_file(dir_ / "pending.txt", text)) {
                const std::string name = trim(text);
                if (plain_dll_name(name) && fs::is_regular_file(dir_ / widen(name), ec)) {
                    try {
                        write_file_atomic(dir_ / "active.txt", name);
                    } catch (const std::exception&) {
                    }
                }
                fs::remove(dir_ / "pending.txt", ec);
            }
        }
        clean_old_cores();
        fs::path file = chosen_core();
        if (!load_core(file, current_, error)) return false;
        if (!start_current(error, std::string(), std::string())) return false;
        write_state();
        return true;
    }

    const std::string& url() const { return url_; }
    void attach(WindowControl* control, bool has_window) {
        control_ = control;
        has_window_ = has_window;
    }
    void shutdown() {
        if (current_.stop) current_.stop();
    }

    // Any thread: a core (or build.ps1's pending.txt) wants this file.
    void request(const std::wstring& file) {
        {
            std::lock_guard<std::mutex> guard(lock_);
            requested_ = narrow(file);
        }
        if (control_ && control_->hwnd) PostMessageW(control_->hwnd, kWindowPoke, 0, 0);
    }

    // The window's thread, about once a second and after every poke.
    void tick() {
        std::string file;
        {
            std::lock_guard<std::mutex> guard(lock_);
            file = requested_;
        }
        if (file.empty()) {
            std::string text;
            if (read_file(dir_ / "pending.txt", text)) file = trim(text);
            if (file.empty()) return;
        }
        if (!plain_dll_name(file)) {
            fail(file, "that is not a plain core file name");
            return clear_request(true);
        }
        const fs::path target = dir_ / widen(file);
        std::error_code ec;
        if (fs::equivalent(target, current_.path, ec)) return clear_request(true);  // already running it
        // The old core's reply in progress is not cut off: wait for it, but not for ever.
        const ULONGLONG now = GetTickCount64();
        if (current_.busy && current_.busy() > 0) {
            if (!wait_since_) wait_since_ = now;
            if (now - wait_since_ < 90000) return;
        }
        wait_since_ = 0;
        swap_to(target, file);
        clear_request(true);
    }

    int swaps() const { return swaps_; }

private:
    fs::path chosen_core() {
        std::string text;
        if (read_file(dir_ / "active.txt", text)) {
            std::string name = trim(text);
            std::error_code ec;
            if (plain_dll_name(name) && fs::is_regular_file(dir_ / widen(name), ec)) return dir_ / widen(name);
        }
        return exe_ / "Aether.core.dll";
    }

    // At start nothing is loaded, so every core file except the active one can go.
    void clean_old_cores() {
        std::error_code ec;
        if (!fs::is_directory(dir_, ec)) return;
        const fs::path keep = chosen_core();
        for (const auto& entry : fs::directory_iterator(dir_, ec)) {
            const fs::path p = entry.path();
            if (p.extension() == L".dll" && !fs::equivalent(p, keep, ec)) fs::remove(p, ec);
        }
    }

    void clear_request(bool also_file) {
        {
            std::lock_guard<std::mutex> guard(lock_);
            requested_.clear();
        }
        if (also_file) {
            std::error_code ec;
            fs::remove(dir_ / "pending.txt", ec);
        }
    }

    void fail(const std::string& file, const std::string& why) {
        Json j = Json::object();
        j.set("file", file);
        j.set("error", why);
        j.set("time", static_cast<long long>(GetTickCount64()));
        try {
            write_file_atomic(dir_ / "swap-failed.txt", j.dump());
        } catch (const std::exception&) {
        }
        failed_ = why;
        write_state();
    }

    // Starts the loaded core. A port that was just let go can take a moment to come back, so when the address differs
    // from the one the page is on, try again a few times before accepting a new one.
    bool start_current(std::string& error, const std::string& token, const std::string& want_url) {
        const std::wstring data = options_.data.wstring();
        const std::wstring exe = exe_.wstring();
        AetherCoreStart in{};
        in.size = sizeof in;
        in.abi = AETHER_CORE_ABI;
        in.data_dir = data.c_str();
        in.exe_dir = exe.c_str();
        in.model = options_.model.c_str();
        in.stream = options_.stream ? 1 : 0;
        in.token = token.c_str();
        in.host.ctx = this;
        in.host.request_swap = [](void* ctx, const wchar_t* file) { static_cast<CoreHost*>(ctx)->request(file); };
        for (int attempt = 0; attempt < 12; ++attempt) {
            AetherCoreResult out{};
            if (!current_.start(&in, &out)) {
                error = out.error[0] ? out.error : "the core did not start";
                return false;
            }
            if (want_url.empty() || want_url == out.url || attempt == 11) {
                url_ = out.url;
                token_ = out.token;
                build_ = out.build;
                assets_ = out.assets_id;
                return true;
            }
            current_.stop();
            Sleep(250);
        }
        return false;
    }

    void swap_to(const fs::path& target, const std::string& file) {
        Core next;
        std::string error;
        if (!load_core(target, next, error)) return fail(file, error);  // checked before anything is stopped
        const Core previous = current_;
        const std::string old_url = url_, old_assets = assets_, old_build = build_;
        previous.stop();
        current_ = next;
        if (!start_current(error, token_, old_url)) {
            // The new core would not start: the old one comes back, the window and page never knew.
            current_ = previous;
            std::string back;
            if (!start_current(back, token_, old_url)) {
                fail(file, error + "; and the old core would not restart: " + back);
                if (!options_.serve && !options_.offscreen) {
                    MessageBoxW(nullptr, L"Aether could not restart its core. Close Aether and open it again.", L"Aether", MB_OK | MB_ICONERROR);
                }
                return;
            }
            return fail(file, error);
        }
        ++swaps_;
        failed_.clear();
        try {
            write_file_atomic(dir_ / "active.txt", file);
        } catch (const std::exception&) {
        }
        std::error_code ec;
        fs::remove(dir_ / "swap-failed.txt", ec);
        write_run_file();
        if (control_ && control_->set_url && url_ != old_url) control_->set_url(widen(url_));
        else if (control_ && control_->reload && assets_ != old_assets) control_->reload();  // only when the page itself changed
        write_state();
    }

    void write_run_file() {
        Json run = Json::object();
        run.set("url", url_);
        run.set("pid", static_cast<long long>(GetCurrentProcessId()));
        try {
            write_file_atomic(options_.data / "run.json", run.dump());
        } catch (const std::exception&) {
        }
    }

public:
    void write_run() { write_run_file(); }

    // What tests and bug reports can read: which window, which core, how many swaps.
    void write_state() {
        Json j = Json::object();
        j.set("pid", static_cast<long long>(GetCurrentProcessId()));
        j.set("hwnd", static_cast<long long>(reinterpret_cast<intptr_t>(control_ ? control_->hwnd : nullptr)));
        j.set("core", narrow(current_.path.filename().wstring()));
        j.set("build", build_);
        j.set("assets", assets_);
        j.set("url", url_);
        j.set("swaps", static_cast<long long>(swaps_));
        j.set("swapError", failed_);
        try {
            write_file_atomic(options_.data / "host-state.json", j.dump());
        } catch (const std::exception&) {
        }
    }

private:
    const Options& options_;
    fs::path exe_, dir_;
    Core current_;
    std::string url_, token_, build_, assets_, failed_;
    WindowControl* control_ = nullptr;
    bool has_window_ = false;
    std::mutex lock_;
    std::string requested_;
    ULONGLONG wait_since_ = 0;
    int swaps_ = 0;
};

}  // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    Options options = parse_args();
    if (!options.serve && !options.offscreen && already_running()) return 0;
    int code = 0;
    try {
        CoreHost host(options, exe_dir());
        std::string error;
        if (!host.boot(error)) throw std::runtime_error(error);
        host.write_run();

        if (options.serve) {
            WindowControl none;
            host.attach(&none, false);
            for (;;) {
                Sleep(500);
                host.tick();
            }
        } else {
            WindowControl control;
            host.attach(&control, true);
            WindowOptions window;
            window.url = widen(host.url());
            window.data_dir = options.data;
            if (!options.no_webview) window.loader = unpack_loader(instance, options.data);
            window.offscreen = options.offscreen;
            window.no_webview = options.no_webview;
            window.width = options.width;
            window.height = options.height;
            window.control = &control;
            window.on_created = [&host] { host.write_state(); };
            window.on_tick = [&host] { host.tick(); };
            window.on_poke = [&host] { host.tick(); };
            code = run_window(instance, window);
        }
        host.shutdown();
        std::error_code ec;
        fs::remove(options.data / "run.json", ec);
        fs::remove(options.data / "host-state.json", ec);
    } catch (const std::exception& e) {
        try {
            write_file_atomic(options.data / "startup-error.log", e.what());
        } catch (const std::exception&) {
        }
        if (!options.serve && !options.offscreen) {
            std::wstring message = L"Aether could not start:\n\n" + widen(e.what());
            MessageBoxW(nullptr, message.c_str(), L"Aether", MB_OK | MB_ICONERROR);
        }
        code = 1;
    }
    ExitProcess(static_cast<UINT>(code));
}
