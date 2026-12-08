// Aether: a Claude chat app for this PC.
//
//   Aether.exe                     the app window
//   Aether.exe --serve             only the local server (tests)
//   Aether.exe --offscreen         a window that is never visible (tests)
//   --data <folder>                where chats, bots and the key live (default: %LOCALAPPDATA%\Aether,
//                                  or the AETHER_HOME environment variable)
//   --size WxH                     window client size in 96-dpi units
//   --expect-version X             exits 0 if this exe is version X, and does nothing else (the
//                                  update's start-up check)
//   --after-update PID             this run was started by an update: wait for PID to close first
#include "app.h"
#include "config.h"
#include "updater.h"
#include "upstream.h"
#include "util.h"
#include "window.h"
#include "work.h"

#include <shellapi.h>

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <stdexcept>

#include "../res/resource.h"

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
    bool expect_version = false;
    std::string expected_version;
    unsigned long after_update_pid = 0;
    int width = 0;
    int height = 0;
    fs::path data;
};

Options parse_args() {
    Options options;
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    for (int i = 1; argv && i < argc; ++i) {
        std::wstring arg = argv[i];
        if (arg == L"--serve") options.serve = true;
        else if (arg == L"--offscreen") options.offscreen = true;
        else if (arg == L"--data" && i + 1 < argc) options.data = argv[++i];
        else if (arg == L"--expect-version" && i + 1 < argc) {
            options.expect_version = true;
            options.expected_version = narrow(argv[++i]);
        } else if (arg == L"--after-update" && i + 1 < argc) {
            options.after_update_pid = wcstoul(argv[++i], nullptr, 10);
        } else if (arg == L"--size" && i + 1 < argc) {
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

}  // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    Options options = parse_args();
    // The update's start-up check: say whether this is the version asked for, and nothing else.
    if (options.expect_version) ExitProcess(options.expected_version == config::kVersion ? 0 : 3);
    // An update starts this exe while the old one is still closing. Wait until it is gone.
    if (options.after_update_pid) wait_for_process_exit(options.after_update_pid, 20000);
    const bool windowed = !options.serve && !options.offscreen;
    if (windowed && already_running()) return 0;
    int code = 0;
    try {
        // Updates come from GitHub. The tests never reach the internet: there they are off,
        // unless a stand-in on this PC is named.
        UpdaterConfig updates;
        const std::string update_base = env_var(L"AETHER_UPDATE_BASE");
        if (!update_base.empty()) {
            auto source = parse_update_base(update_base);
            if (!source) throw std::runtime_error("AETHER_UPDATE_BASE must be an http://127.0.0.1 address");
            updates.source = *source;
        }
        updates.enabled = windowed || !update_base.empty();
        updates.auto_start = windowed || env_var(L"AETHER_UPDATE_AUTO") == "1";
        updates.just_updated = options.after_update_pid != 0;
        // An update that was downloaded last time goes in now, before anything opens.
        if (updates.enabled && !options.after_update_pid && apply_pending_update(options.data)) ExitProcess(0);

        Assets assets{resource(instance, IDR_INDEX),       resource(instance, IDR_STYLES),
                      resource(instance, IDR_APPJS),       resource(instance, IDR_LIBJS),
                      resource(instance, IDR_ICONSJS),     resource(instance, IDR_LIGHTNING),
                      resource(instance, IDR_SOUNDSJS),    resource(instance, IDR_ORBJS),
                      resource(instance, IDR_WORKJS),      resource(instance, IDR_EFFECTSJS),
                      resource(instance, IDR_EFFECTSCSS), resource(instance, IDR_TEAMSJS),
                      resource(instance, IDR_TEAMSCSS),   resource(instance, IDR_RESEARCHJS),
                      resource(instance, IDR_VOICEJS),     resource(instance, IDR_COMPANIONSJS),
                      resource(instance, IDR_MEMORYJS),    resource(instance, IDR_AGENTJS),
                      resource(instance, IDR_DEMOSJS),
                      resource(instance, IDR_SHAREJS),     resource(instance, IDR_SKILLSJS),
                      resource(instance, IDR_ROUTINESJS),  resource(instance, IDR_PROMPTSJS),
                      resource(instance, IDR_JOBSJS),      resource(instance, IDR_PREFSJS),
                      resource(instance, IDR_PALETTEJS)};
        ApiEndpoint endpoint;
        std::string base = env_var(L"AETHER_API_BASE");  // a stand-in API on this PC, for tests
        if (!base.empty()) {
            // Never fall back to the real API when a stand-in was asked for.
            auto local = parse_loopback_base(base);
            if (!local) throw std::runtime_error("AETHER_API_BASE must be an http://127.0.0.1 address");
            endpoint = *local;
        }
        // Local AI talks to Ollama on this PC (port 11434). A stand-in on another loopback port is for tests.
        LocalConfig local;
        const std::string ollama_base = env_var(L"AETHER_OLLAMA_BASE");
        if (!ollama_base.empty()) {
            auto stand_in = parse_loopback_base(ollama_base);
            if (!stand_in) throw std::runtime_error("AETHER_OLLAMA_BASE must be an http://127.0.0.1 address");
            local.endpoint = *stand_in;
        }
        // Tests: pretend this PC has so many GB of memory, to check what fits.
        const std::string pretend_ram = env_var(L"AETHER_RAM_GB");
        if (!pretend_ram.empty()) {
            const double gb = std::atof(pretend_ram.c_str());
            if (gb >= 1 && gb <= 1024) local.fake_ram_gb = gb;
        }
        // Tests: how long "a minute" of work time lasts, in milliseconds. Unset, it is a real minute.
        int64_t minute_ms = kMinuteMs;
        const std::string test_minute = env_var(L"AETHER_MINUTE_MS");
        if (!test_minute.empty()) {
            const long long ms = std::atoll(test_minute.c_str());
            if (ms >= 20 && ms <= 60000) minute_ms = ms;
        }
        // Kept alive until the process ends: request threads may still be finishing.
        App* app = new App(options.data, std::move(assets), Upstream(endpoint), updates, local, minute_ms);
        // Tests: lets a bot read a stand-in site on this PC. Only the loopback address opens; every other private place
        // stays closed.
        if (env_var(L"AETHER_WEB_ALLOW_LOCAL") == "1") {
            WebPolicy web_policy;
            web_policy.allow_local = true;
            app->set_web_policy(web_policy);
        }
        // Notices also show as desktop balloons. Set before start, so that a reminder which came due while the app was
        // closed shows as well.
        app->set_desktop_notifier(show_balloon);
        std::string error;
        if (!app->start(error)) throw std::runtime_error(error);
        if (updates.enabled) remove_old_exes();  // the previous version, left behind by an update

        HANDLE quit_event = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        if (options.serve) {
            app->set_quit_handler([quit_event] { SetEvent(quit_event); });
        } else {
            app->set_quit_handler([] { request_close(); });
        }

        fs::path run_file = options.data / "run.json";
        Json run = Json::object();
        run.set("url", app->url());
        run.set("pid", static_cast<long long>(GetCurrentProcessId()));
        write_file_atomic(run_file, run.dump());

        if (options.serve) {
            WaitForSingleObject(quit_event, INFINITE);  // until an update closes this copy
        } else {
            WindowOptions window;
            window.url = widen(app->url());
            window.data_dir = options.data;
            window.loader = unpack_loader(instance, options.data);
            window.offscreen = options.offscreen;
            window.width = options.width;
            window.height = options.height;
            code = run_window(instance, window);
        }
        app->stop();
        std::error_code ec;
        fs::remove(run_file, ec);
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
