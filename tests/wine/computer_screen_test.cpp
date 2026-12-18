// Drives the REAL Windows backend of computer use against a small target window in a second process.
//
// !! This moves the real mouse and presses real keys. Run it only where that is harmless: in the cloud under
// !! Xvfb + wine (tests/wine/run.sh). It is not part of build.ps1 and must never run on a person's desktop.
#include <windows.h>

#include <cstdio>
#include <fstream>
#include <string>
#include <thread>
#include <filesystem>

#include "computer.h"
#include "json.h"
#include "pc.h"
#include "util.h"

using namespace aether;

static int g_checks = 0, g_failed = 0;
#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

// ---- the target process: an edit box and a button; its title says what happened
static int g_clicks = 0;
static HWND g_edit = nullptr;
static LRESULT CALLBACK target_proc(HWND h, UINT m, WPARAM w, LPARAM l) {
    switch (m) {
        case WM_COMMAND:
            if (LOWORD(w) == 2) ++g_clicks;
            return 0;
        case WM_TIMER: {
            wchar_t text[256] = L"";
            GetWindowTextW(g_edit, text, 256);
            std::wstring t = L"clicks=" + std::to_wstring(g_clicks) + L" text=[" + text + L"]";
            SetWindowTextW(h, t.c_str());
            return 0;
        }
        case WM_DESTROY: PostQuitMessage(0); return 0;
        default: return DefWindowProcW(h, m, w, l);
    }
}
static int run_target() {
    WNDCLASSW c{};
    c.lpfnWndProc = target_proc;
    c.hInstance = GetModuleHandleW(nullptr);
    c.lpszClassName = L"AetherTestTarget";
    c.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    RegisterClassW(&c);
    HWND h = CreateWindowW(L"AetherTestTarget", L"starting", WS_OVERLAPPEDWINDOW | WS_VISIBLE, 300, 200, 520, 320, nullptr, nullptr, c.hInstance, nullptr);
    g_edit = CreateWindowW(L"EDIT", L"", WS_CHILD | WS_VISIBLE | WS_BORDER | ES_AUTOHSCROLL, 20, 20, 440, 30, h, reinterpret_cast<HMENU>(1), c.hInstance, nullptr);
    CreateWindowW(L"BUTTON", L"Press me", WS_CHILD | WS_VISIBLE, 20, 80, 140, 40, h, reinterpret_cast<HMENU>(2), c.hInstance, nullptr);
    SetTimer(h, 1, 50, nullptr);
    SetForegroundWindow(h);
    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    return 0;
}

static std::wstring target_title(HWND* out = nullptr) {
    HWND h = FindWindowW(L"AetherTestTarget", nullptr);
    if (out) *out = h;
    wchar_t t[256] = L"";
    if (h) GetWindowTextW(h, t, 256);
    return t;
}
static bool title_has(const wchar_t* part) {
    for (int i = 0; i < 40; ++i) {  // up to 2 s
        if (target_title().find(part) != std::wstring::npos) return true;
        Sleep(50);
    }
    return false;
}

static void save_screen(const std::filesystem::path& path) {
    const int w = GetSystemMetrics(SM_CXSCREEN), h = GetSystemMetrics(SM_CYSCREEN);
    HDC screen = GetDC(nullptr);
    HDC mem = CreateCompatibleDC(screen);
    BITMAPINFO bmi{};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = w;
    bmi.bmiHeader.biHeight = -h;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 24;
    void* bits = nullptr;
    HBITMAP dib = CreateDIBSection(screen, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
    HGDIOBJ old = SelectObject(mem, dib);
    BitBlt(mem, 0, 0, w, h, screen, 0, 0, SRCCOPY | CAPTUREBLT);
    GdiFlush();
    std::string jpeg = pc_encode_jpeg(static_cast<const unsigned char*>(bits), w, h);
    std::ofstream(path, std::ios::binary) << jpeg;
    SelectObject(mem, old);
    DeleteObject(dib);
    DeleteDC(mem);
    ReleaseDC(nullptr, screen);
}

static Json args(const std::string& json) {
    Json j;
    Json::parse(json, j);
    return j;
}

// A point inside the target (client coordinates) as the model would give it: in the screenshot's space.
static std::string at(const CuScale& sc, HWND target, int cx, int cy) {
    POINT p{cx, cy};
    ClientToScreen(target, &p);
    return "[" + std::to_string(p.x * sc.shot_w / sc.screen_w) + "," + std::to_string(p.y * sc.shot_h / sc.screen_h) + "]";
}

int wmain(int argc, wchar_t** argv) {
    if (argc > 1 && std::wstring(argv[1]) == L"--target") return run_target();
    const std::string out_dir = argc > 1 ? narrow(argv[1]) : ".";

    // start the target
    wchar_t self[MAX_PATH];
    GetModuleFileNameW(nullptr, self, MAX_PATH);
    std::wstring cmd = std::wstring(L"\"") + self + L"\" --target";
    STARTUPINFOW si{};
    si.cb = sizeof si;
    PROCESS_INFORMATION pi{};
    CHECK(CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi));
    HWND target = nullptr;
    for (int i = 0; i < 100 && !target; ++i) {
        Sleep(100);
        target_title(&target);
    }
    CHECK(target != nullptr);
    if (!target) return 1;
    Sleep(500);

    std::filesystem::path dir = std::filesystem::path(out_dir) / "cu_data";
    std::filesystem::create_directories(dir);
    {
        auto backend = make_windows_backend();
        CHECK(backend != nullptr);
        ComputerUse cu(dir, std::move(backend));
        Json mode = Json::object();
        mode.set("mode", "always");
        cu.update(mode);
        cu.set_pause_ms(250);
        cu.begin_task();
        std::vector<std::string> asked;
        CuAnswer reply = CuAnswer::Skip;
        cu.set_asker([&](const CuAsk& q) { asked.push_back(q.summary); return reply; });

        int sw = GetSystemMetrics(SM_CXSCREEN), sh = GetSystemMetrics(SM_CYSCREEN);
        CuScale sc = cu_scale(sw, sh);
        std::printf("screen %dx%d, picture %dx%d\n", sw, sh, sc.shot_w, sc.shot_h);

        // a screenshot: a real JPEG of the right size
        ToolResult shot = cu.run("screenshot", args("{}"));
        CHECK(shot.ok && !shot.image.empty() && shot.image_type == "image/jpeg");
        std::string raw;
        CHECK(base64_decode(shot.image, raw) && raw.size() > 1000 && static_cast<unsigned char>(raw[0]) == 0xFF && static_cast<unsigned char>(raw[1]) == 0xD8);
        std::ofstream(std::filesystem::path(out_dir) / "shot1.jpg", std::ios::binary) << raw;

        // warm up: the first click on a new window may only activate it
        cu.run("left_click", args("{\"coordinate\":" + at(sc, target, 200, 35) + "}"));
        Sleep(300);
        // click the button twice
        ToolResult c1 = cu.run("left_click", args("{\"coordinate\":" + at(sc, target, 60, 100) + "}"));
        CHECK(c1.ok && !c1.image.empty());
        CHECK(title_has(L"clicks=1"));
        CHECK(cu.run("double_click", args("{\"coordinate\":" + at(sc, target, 60, 100) + "}")).ok);
        CHECK(title_has(L"clicks=3"));

        // click into the edit box and type, including a non-English letter
        CHECK(cu.run("left_click", args("{\"coordinate\":" + at(sc, target, 200, 35) + "}")).ok);
        CHECK(cu.run("type", args("{\"text\":\"Hello Storm \\u00e9\"}")).ok);
        CHECK(title_has(L"text=[Hello Storm \u00e9]"));
        std::ofstream(std::filesystem::path(out_dir) / "shot2.jpg", std::ios::binary) << [&] {
            std::string r2;
            ToolResult s2 = cu.run("screenshot", args("{}"));
            base64_decode(s2.image, r2);
            return r2;
        }();

        // keys: select all, delete the text with BackSpace
        CHECK(cu.run("key", args("{\"text\":\"Home\"}")).ok);
        CHECK(cu.run("key", args("{\"text\":\"shift+End\"}")).ok);
        CHECK(cu.run("key", args("{\"text\":\"BackSpace\"}")).ok);
        CHECK(title_has(L"text=[]"));
        CHECK(cu.run("type", args("{\"text\":\"abc\"}")).ok && title_has(L"text=[abc]"));
        CHECK(cu.run("key", args("{\"text\":\"Left\",\"repeat\":2}")).ok);
        CHECK(cu.run("type", args("{\"text\":\"X\"}")).ok && title_has(L"text=[aXbc]"));

        // zoom and cursor position
        ToolResult z = cu.run("zoom", args("{\"region\":[0,0," + std::to_string(sc.shot_w / 2) + "," + std::to_string(sc.shot_h / 2) + "]}"));
        CHECK(z.ok && !z.image.empty());
        ToolResult pos = cu.run("cursor_position", args("{}"));
        CHECK(pos.ok && pos.text.rfind("X=", 0) == 0);

        // a risky key asks, and "no" leaves the window alone
        asked.clear();
        ToolResult close = cu.run("key", args("{\"text\":\"alt+F4\"}"));
        CHECK(!close.ok && asked.size() == 1 && asked[0] == "Press alt+F4");
        Sleep(300);
        CHECK(IsWindow(target));

        // Aether's own windows are refused: this process makes one and the model aims at it
        HWND own = CreateWindowW(L"EDIT", L"own", WS_POPUP | WS_VISIBLE | WS_BORDER, 20, 20, 200, 120, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
        MSG m;
        while (PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
        Sleep(200);
        ToolResult refused = cu.run("left_click", args("{\"coordinate\":[" + std::to_string(120 * sc.shot_w / sc.screen_w) + "," + std::to_string(70 * sc.shot_h / sc.screen_h) + "]}"));
        std::printf("refused: ok=%d text=%s\n", refused.ok, refused.text.c_str());
        CHECK(!refused.ok && refused.text.find("own windows") != std::string::npos);
        SetForegroundWindow(own);
        Sleep(200);
        ToolResult typing = cu.run("type", args("{\"text\":\"nope\"}"));
        CHECK(!typing.ok);
        DestroyWindow(own);
        SetForegroundWindow(target);
        Sleep(200);

        // The real ask path: the bar shows the question with buttons, and a real click on "Allow" answers it.
        cu.set_asker(nullptr);
        cu.update(args("{\"mode\":\"each\"}"));
        ToolResult asked_result;
        std::thread worker([&] { asked_result = cu.run("screenshot", args("{}")); });
        HWND bar = nullptr;
        for (int i = 0; i < 100 && !(bar && IsWindowVisible(bar)); ++i) {
            Sleep(50);
            bar = FindWindowW(L"AetherComputerBar", nullptr);
        }
        CHECK(bar && IsWindowVisible(bar));
        Json pend = cu.state().at("pending");
        CHECK(pend.is_object() && pend.get_str("summary") == "Look at the screen");
        save_screen(std::filesystem::path(out_dir) / "bar_asking.jpg");
        HWND allow = bar ? FindWindowExW(bar, nullptr, L"BUTTON", L"Allow") : nullptr;
        CHECK(allow && IsWindowVisible(allow));
        if (allow) {
            RECT r;
            GetWindowRect(allow, &r);
            std::printf("bar at %ld,%ld  allow button at %ld,%ld\n", r.left, r.top, r.left, r.top);
            SetCursorPos((r.left + r.right) / 2, (r.top + r.bottom) / 2);
            Sleep(100);
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
            Sleep(50);
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
        }
        worker.join();
        CHECK(asked_result.ok && !asked_result.image.empty());
        save_screen(std::filesystem::path(out_dir) / "frame_active.jpg");  // the frame and the slim bar while in control
        HWND frame = FindWindowW(L"AetherComputerFrame", nullptr);
        CHECK(frame && IsWindowVisible(frame));
        cu.end_task();
        Sleep(200);
        CHECK(!IsWindowVisible(frame));
        cu.begin_task();
        for (int i = 0; i < 40 && bar && IsWindowVisible(bar); ++i) Sleep(100);
        CHECK(!bar || !IsWindowVisible(bar));
        cu.update(args("{\"mode\":\"always\"}"));
        cu.set_asker([&](const CuAsk&) { return CuAnswer::Allow; });

        cu.run("screenshot", args("{}"));  // in control again: the hotkey is only taken while Aether is in control
        // Stop from the hotkey: the outside script presses Ctrl+Alt+Space once this file exists.
        std::ofstream(std::filesystem::path(out_dir) / "hotkey_ready") << "go";
        bool stopped = false;
        for (int i = 0; i < 80 && !stopped; ++i) {  // the outside script (xdotool) may have pressed it
            stopped = cu.state().at("stopped").boolean(false);
            if (!stopped) Sleep(50);
        }
        if (!stopped) {
            auto key = [](WORD vk, bool up) {
                INPUT in{};
                in.type = INPUT_KEYBOARD;
                in.ki.wVk = vk;
                in.ki.wScan = static_cast<WORD>(MapVirtualKeyW(vk, MAPVK_VK_TO_VSC));
                in.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0;
                SendInput(1, &in, sizeof in);
                Sleep(60);
            };
            key(VK_CONTROL, false); key(VK_MENU, false); key(VK_SPACE, false); key(VK_SPACE, true); key(VK_MENU, true); key(VK_CONTROL, true);
        }
        for (int i = 0; i < 200 && !stopped; ++i) {
            stopped = cu.state().at("stopped").boolean(false);
            if (!stopped) Sleep(50);
        }
        std::printf("hotkey stop heard: %s\n", stopped ? "yes" : "no");
        if (stopped) {
            CHECK(!cu.run("screenshot", args("{}")).ok);
            cu.begin_task();
            CHECK(cu.run("screenshot", args("{}")).ok);
        }
        cu.end_task();
    }
    PostMessageW(target, WM_CLOSE, 0, 0);
    TerminateProcess(pi.hProcess, 0);
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed == 0 ? 0 : 1;
}
