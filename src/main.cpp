// Aether: a Claude chat app for this PC.
//
//   Aether.exe                     the app window
//   Aether.exe --serve             only the local server (tests)
//   Aether.exe --offscreen         a window that is never visible (tests)
//   --data <folder>                where chats, bots and the key live (default: %LOCALAPPDATA%\Aether,
//                                  or the AETHER_HOME environment variable)
//   AETHER_LAB=<folder>            the Preview Lab folder (default: a "lab" folder beside the exe)
//   --size WxH                     window client size in 96-dpi units
//   --stream                       with --model: read the weights from disk as they are needed
//                                  (for a model larger than RAM; a small model runs the same way)
#include "app.h"
#include "local_engine.h"
#include "upstream.h"
#include "util.h"
#include "window.h"

#include <shellapi.h>

#include <cstdio>
#include <memory>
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

}  // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    Options options = parse_args();
    if (!options.serve && !options.offscreen && already_running()) return 0;
    int code = 0;
    try {
        Assets assets{resource(instance, IDR_INDEX), resource(instance, IDR_STYLES), resource(instance, IDR_APPJS),
                      resource(instance, IDR_LIBJS), resource(instance, IDR_LIGHTNING), resource(instance, IDR_ORBJS), resource(instance, IDR_SOUNDPACK), resource(instance, IDR_LOOKJS)};
        ApiEndpoint endpoint;
        std::string base = env_var(L"AETHER_API_BASE");  // a stand-in API on this PC, for tests
        if (!base.empty()) {
            // Never fall back to the real API when a stand-in was asked for.
            auto local = parse_loopback_base(base);
            if (!local) throw std::runtime_error("AETHER_API_BASE must be an http://127.0.0.1 address");
            endpoint = *local;
        }
        // Kept alive until the process ends: request threads may still be finishing.
        Upstream upstream(endpoint);
        if (!options.model.empty()) {
            auto engine = std::make_shared<LocalEngine>();
            std::string model_error;
            if (!engine->load(narrow(options.model), options.stream, model_error)) {
                throw std::runtime_error("The model could not be opened: " + model_error);
            }
            upstream.use_local(engine);
        }
        App* app = new App(options.data, std::move(assets), upstream);
        {
            // The Preview Lab: AETHER_LAB, else a "lab" folder beside the exe (or up to 3 folders above it), else one in the data folder.
            std::string lab = env_var(L"AETHER_LAB");
            std::error_code ec;
            fs::path dir = !lab.empty() ? fs::path(widen(lab)) : exe_dir() / "lab";
            if (lab.empty() && !fs::is_directory(dir, ec)) {
                // Not beside the exe (a build in build\Release keeps it at the project root): look up to 3 folders higher.
                fs::path up = exe_dir();
                bool found = false;
                for (int i = 0; i < 3 && !found; i++) {
                    up = up.parent_path();
                    if (up.empty()) break;
                    if (fs::is_directory(up / "lab", ec)) {
                        dir = up / "lab";
                        found = true;
                    }
                }
                if (!found) dir = options.data / "lab";
            }
            app->set_lab_dir(dir);
        }
        std::string error;
        if (!app->start(error)) throw std::runtime_error(error);

        fs::path run_file = options.data / "run.json";
        Json run = Json::object();
        run.set("url", app->url());
        run.set("pid", static_cast<long long>(GetCurrentProcessId()));
        write_file_atomic(run_file, run.dump());

        if (options.serve) {
            Sleep(INFINITE);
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
