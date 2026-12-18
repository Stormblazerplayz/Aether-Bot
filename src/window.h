// The Aether window: a native Win32 window showing the app's page in WebView2.
#pragma once

#include <windows.h>

#include <filesystem>
#include <functional>
#include <string>

namespace aether {

// Filled in by the window once it exists. Use it from the window's own thread only (on_tick, on_poke, on_created).
// The host swaps the app's core while this window stays: reload() re-reads the page, set_url() moves the page to a new
// address (and lets it through the navigation guard).
struct WindowControl {
    HWND hwnd = nullptr;
    std::function<void()> reload;
    std::function<void(const std::wstring&)> set_url;
};

// Posted to the window (from any thread) to run WindowOptions::on_poke on the window's thread.
constexpr UINT kWindowPoke = WM_APP + 7;

struct WindowOptions {
    std::wstring url;                    // http://127.0.0.1:port/
    std::filesystem::path data_dir;      // browser profile, window position
    std::filesystem::path loader;        // WebView2Loader.dll
    bool offscreen = false;              // for tests: never visible, never takes focus
    int width = 0;                       // client size in 96-dpi units; 0: remembered or default
    int height = 0;
    bool no_webview = false;             // for tests: the native window only, no page (tests the host without WebView2)
    WindowControl* control = nullptr;
    std::function<void()> on_created;    // the native window exists (the page is not loaded yet)
    std::function<void()> on_tick;       // about once a second
    std::function<void()> on_poke;       // after kWindowPoke
};

// Runs until the window is closed. Returns the process exit code.
int run_window(HINSTANCE instance, const WindowOptions& options);

}  // namespace aether
