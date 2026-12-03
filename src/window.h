// The Aether window: a native Win32 window showing the app's page in WebView2.
#pragma once

#include <windows.h>

#include <filesystem>
#include <string>

namespace aether {

struct WindowOptions {
    std::wstring url;                    // http://127.0.0.1:port/
    std::filesystem::path data_dir;      // browser profile, window position
    std::filesystem::path loader;        // WebView2Loader.dll
    bool offscreen = false;              // for tests: never visible, never takes focus
    int width = 0;                       // client size in 96-dpi units; 0: remembered or default
    int height = 0;
};

// Runs until the window is closed. Returns the process exit code.
int run_window(HINSTANCE instance, const WindowOptions& options);

// Closes the window the way its close button does. Safe to call from any thread.
void request_close();

}  // namespace aether
