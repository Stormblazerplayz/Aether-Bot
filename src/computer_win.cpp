// Computer use on Windows: the screen picture, the mouse and keyboard (SendInput), the Ctrl+Alt+Space Stop hotkey and
// the on-screen frame and bar. The rules (what to ask, what to refuse) are in computer.cpp.
#include "computer.h"

#ifdef _WIN32

#include <windows.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <set>
#include <thread>

#include "pc.h"
#include "util.h"

namespace aether {

namespace {

constexpr UINT kSync = WM_APP + 1;  // posted to the UI thread: apply the shown state
constexpr int kIdAllow = 101, kIdTask = 102, kIdSkip = 103, kIdStop = 104;
const wchar_t* kBarClass = L"AetherComputerBar";
const wchar_t* kFrameClass = L"AetherComputerFrame";

bool is_extended_key(unsigned short vk) {
    switch (vk) {
        case VK_LEFT: case VK_RIGHT: case VK_UP: case VK_DOWN: case VK_HOME: case VK_END: case VK_PRIOR: case VK_NEXT:
        case VK_INSERT: case VK_DELETE: case VK_LWIN: case VK_RWIN: case VK_SNAPSHOT: return true;
        default: return false;
    }
}

void send_key(unsigned short vk, bool up) {
    INPUT in{};
    in.type = INPUT_KEYBOARD;
    in.ki.wVk = vk;
    in.ki.wScan = static_cast<WORD>(MapVirtualKeyW(vk, MAPVK_VK_TO_VSC));
    in.ki.dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (is_extended_key(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
    SendInput(1, &in, sizeof in);
}

bool send_mouse(DWORD flags, DWORD data = 0) {
    INPUT in{};
    in.type = INPUT_MOUSE;
    in.mi.dwFlags = flags;
    in.mi.mouseData = data;
    return SendInput(1, &in, sizeof in) == 1;
}

class WinBackend : public CuBackend {
public:
    WinBackend() {
        ready_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        thread_ = std::thread([this] { ui_main(); });
        WaitForSingleObject(ready_, 5000);
    }

    ~WinBackend() override {
        release_all();
        if (ui_tid_) PostThreadMessageW(ui_tid_, WM_QUIT, 0, 0);
        if (thread_.joinable()) thread_.join();
        if (ready_) CloseHandle(ready_);
    }

    bool screen_size(int& w, int& h) override {
        w = GetSystemMetrics(SM_CXSCREEN);
        h = GetSystemMetrics(SM_CYSCREEN);
        return w > 0 && h > 0;
    }

    bool capture(int x0, int y0, int x1, int y1, int ow, int oh, std::string& jpeg, std::string& error) override {
        if (x1 <= x0 || y1 <= y0 || ow <= 0 || oh <= 0) {
            error = "bad size";
            return false;
        }
        HDC screen = GetDC(nullptr);
        HDC mem = CreateCompatibleDC(screen);
        BITMAPINFO bmi{};
        bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bmi.bmiHeader.biWidth = ow;
        bmi.bmiHeader.biHeight = -oh;  // top-down
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 24;
        bmi.bmiHeader.biCompression = BI_RGB;
        void* bits = nullptr;
        HBITMAP dib = CreateDIBSection(screen, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
        bool ok = false;
        if (dib && bits) {
            HGDIOBJ old = SelectObject(mem, dib);
            SetStretchBltMode(mem, HALFTONE);
            SetBrushOrgEx(mem, 0, 0, nullptr);
            ok = StretchBlt(mem, 0, 0, ow, oh, screen, x0, y0, x1 - x0, y1 - y0, SRCCOPY | CAPTUREBLT) != 0;
            if (ok) draw_pointer(mem, x0, y0, x1, y1, ow, oh);
            GdiFlush();
            if (ok) {
                int failed = 0;
                jpeg = pc_encode_jpeg(static_cast<const unsigned char*>(bits), ow, oh, &failed);
                if (jpeg.empty()) error = "the encoder failed at step " + std::to_string(failed);
                ok = !jpeg.empty();
            } else {
                error = "the screen copy failed";
            }
            SelectObject(mem, old);
        } else {
            error = "no memory for the picture";
        }
        if (dib) DeleteObject(dib);
        DeleteDC(mem);
        ReleaseDC(nullptr, screen);
        return ok;
    }

    bool cursor(int& x, int& y) override {
        POINT p;
        if (!GetCursorPos(&p)) return false;
        x = p.x;
        y = p.y;
        return true;
    }

    bool move(int x, int y) override { return SetCursorPos(x, y) != 0; }

    bool click(int x, int y, char b, int clicks, const std::vector<unsigned short>& mods) override {
        if (!move(x, y)) return false;
        pause(40);
        hold(mods);
        const DWORD down = b == 'r' ? MOUSEEVENTF_RIGHTDOWN : b == 'm' ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_LEFTDOWN;
        const DWORD up = b == 'r' ? MOUSEEVENTF_RIGHTUP : b == 'm' ? MOUSEEVENTF_MIDDLEUP : MOUSEEVENTF_LEFTUP;
        bool ok = true;
        for (int i = 0; i < clicks && ok && !is_stopped(); ++i) {
            ok = send_mouse(down);
            pause(25);
            ok = send_mouse(up) && ok;
            pause(45);
        }
        release(mods);
        return ok;
    }

    bool button(char, bool down) override {
        const bool ok = send_mouse(down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP);
        std::lock_guard<std::mutex> g(m_);
        left_down_ = down && ok;
        return ok;
    }

    bool drag(int x0, int y0, int x1, int y1, const std::vector<unsigned short>& mods) override {
        if (!move(x0, y0)) return false;
        pause(60);
        hold(mods);
        bool ok = button('l', true);
        pause(80);
        const int steps = 14;
        for (int i = 1; i <= steps && ok && !is_stopped(); ++i) {
            ok = move(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps);
            pause(16);
        }
        pause(60);
        ok = button('l', false) && ok;
        release(mods);
        return ok;
    }

    bool scroll(int x, int y, char dir, int amount, const std::vector<unsigned short>& mods) override {
        if (!move(x, y)) return false;
        pause(40);
        hold(mods);
        bool ok = true;
        for (int i = 0; i < amount && ok && !is_stopped(); ++i) {
            if (dir == 'u') ok = send_mouse(MOUSEEVENTF_WHEEL, static_cast<DWORD>(WHEEL_DELTA));
            else if (dir == 'd') ok = send_mouse(MOUSEEVENTF_WHEEL, static_cast<DWORD>(-WHEEL_DELTA));
            else if (dir == 'r') ok = send_mouse(MOUSEEVENTF_HWHEEL, static_cast<DWORD>(WHEEL_DELTA));
            else ok = send_mouse(MOUSEEVENTF_HWHEEL, static_cast<DWORD>(-WHEEL_DELTA));
            pause(30);
        }
        release(mods);
        return ok;
    }

    bool type_text(const std::string& utf8) override {
        const std::wstring text = widen(utf8);
        for (size_t i = 0; i < text.size() && !is_stopped(); ++i) {
            const wchar_t c = text[i];
            if (c == L'\r') continue;
            if (c == L'\n' || c == L'\t') {
                const unsigned short vk = c == L'\n' ? VK_RETURN : VK_TAB;
                send_key(vk, false);
                send_key(vk, true);
            } else {
                INPUT in[2]{};
                in[0].type = in[1].type = INPUT_KEYBOARD;
                in[0].ki.wScan = in[1].ki.wScan = c;
                in[0].ki.dwFlags = KEYEVENTF_UNICODE;
                in[1].ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
                if (SendInput(2, in, sizeof(INPUT)) != 2) return false;
            }
            pause(8);
        }
        return true;
    }

    bool key(const std::vector<unsigned short>& vks, int repeat) override {
        for (int r = 0; r < repeat && !is_stopped(); ++r) {
            hold(vks);
            pause(15);
            release(vks);
            pause(40);
        }
        return true;
    }

    bool hold_key(const std::vector<unsigned short>& vks, double seconds) override {
        hold(vks);
        for (double t = 0; t < seconds && !is_stopped(); t += 0.05) pause(50);
        release(vks);
        return true;
    }

    std::string own_window_at(int x, int y) override {
        POINT p{x, y};
        HWND h = WindowFromPoint(p);
        if (!h) return "";
        HWND root = GetAncestor(h, GA_ROOT);
        if (!root) root = h;
        if (root == frame_) return "";  // click-through
        DWORD pid = 0;
        GetWindowThreadProcessId(root, &pid);
        if (pid != GetCurrentProcessId()) return "";
        if (root == bar_) return "The Aether control bar is at that spot. Aim somewhere else.";
        return "That spot belongs to one of Aether's own windows, which Aether cannot use. Work in another app.";
    }

    bool keyboard_is_own() override {
        HWND fg = GetForegroundWindow();
        if (!fg) return false;
        DWORD pid = 0;
        GetWindowThreadProcessId(fg, &pid);
        return pid == GetCurrentProcessId() && GetAncestor(fg, GA_ROOT) != bar_;
    }

    void show(bool on, const std::string& line) override {
        bool first = false;
        {
            std::lock_guard<std::mutex> g(m_);
            first = on && !show_on_;
            show_on_ = on;
            line_ = line;
        }
        if (first) step_aside();
        if (!on) bring_back();
        sync();
    }

    void ask(const CuAsk* q) override {
        {
            std::lock_guard<std::mutex> g(m_);
            has_ask_ = q != nullptr;
            if (q) ask_ = *q;
        }
        sync();
    }

    void release_all() override {
        std::set<unsigned short> keys;
        bool left = false;
        {
            std::lock_guard<std::mutex> g(m_);
            keys.swap(held_);
            left = left_down_;
            left_down_ = false;
        }
        for (unsigned short vk : keys) send_key(vk, true);
        if (left) send_mouse(MOUSEEVENTF_LEFTUP);
    }

private:
    bool is_stopped() const { return stopped && stopped(); }
    // Sleeps in small steps so Stop is heard quickly.
    void pause(int ms) const {
        for (int t = 0; t < ms && !is_stopped(); t += 10) Sleep(static_cast<DWORD>(std::min(10, ms - t)));
    }
    void hold(const std::vector<unsigned short>& vks) {
        for (unsigned short vk : vks) {
            send_key(vk, false);
            std::lock_guard<std::mutex> g(m_);
            held_.insert(vk);
        }
    }
    void release(const std::vector<unsigned short>& vks) {
        for (auto it = vks.rbegin(); it != vks.rend(); ++it) {
            send_key(*it, true);
            std::lock_guard<std::mutex> g(m_);
            held_.erase(*it);
        }
    }
    void sync() {
        if (ui_tid_) PostThreadMessageW(ui_tid_, kSync, 0, 0);
    }

    // The mouse pointer, drawn into the picture (the screen copy does not include it).
    void draw_pointer(HDC mem, int x0, int y0, int x1, int y1, int ow, int oh) {
        CURSORINFO ci{};
        ci.cbSize = sizeof ci;
        if (!GetCursorInfo(&ci) || !(ci.flags & CURSOR_SHOWING) || !ci.hCursor) return;
        if (ci.ptScreenPos.x < x0 || ci.ptScreenPos.x >= x1 || ci.ptScreenPos.y < y0 || ci.ptScreenPos.y >= y1) return;
        int hx = 0, hy = 0;
        ICONINFO ii{};
        if (GetIconInfo(ci.hCursor, &ii)) {
            hx = static_cast<int>(ii.xHotspot);
            hy = static_cast<int>(ii.yHotspot);
            if (ii.hbmMask) DeleteObject(ii.hbmMask);
            if (ii.hbmColor) DeleteObject(ii.hbmColor);
        }
        const int px = static_cast<int>((ci.ptScreenPos.x - x0) * static_cast<double>(ow) / (x1 - x0)) - hx;
        const int py = static_cast<int>((ci.ptScreenPos.y - y0) * static_cast<double>(oh) / (y1 - y0)) - hy;
        DrawIconEx(mem, px, py, ci.hCursor, 0, 0, 0, nullptr, DI_NORMAL);
    }

    // When Aether's own window has the keyboard, it steps aside (minimizes) so the app behind it comes forward; it
    // comes back when the task ends.
    void step_aside() {
        HWND fg = GetForegroundWindow();
        if (!fg) return;
        HWND root = GetAncestor(fg, GA_ROOT);
        DWORD pid = 0;
        GetWindowThreadProcessId(root, &pid);
        if (pid != GetCurrentProcessId() || root == bar_ || root == frame_) return;
        ShowWindow(root, SW_MINIMIZE);
        stepped_aside_ = root;
        pause(500);  // the minimize animation
    }
    void bring_back() {
        HWND w = stepped_aside_;
        stepped_aside_ = nullptr;
        if (w && IsWindow(w) && IsIconic(w)) ShowWindow(w, SW_SHOWNOACTIVATE);
    }

    // ---- the UI thread: hotkey, frame and bar

    static int scale(int v) {
        static int dpi = [] {
            HDC dc = GetDC(nullptr);
            int d = dc ? GetDeviceCaps(dc, LOGPIXELSX) : 96;
            if (dc) ReleaseDC(nullptr, dc);
            return d > 0 ? d : 96;
        }();
        return MulDiv(v, dpi, 96);
    }

    static LRESULT CALLBACK bar_proc(HWND h, UINT m, WPARAM w, LPARAM l) {
        WinBackend* self = reinterpret_cast<WinBackend*>(GetWindowLongPtrW(h, GWLP_USERDATA));
        switch (m) {
            case WM_CREATE: {
                auto* cs = reinterpret_cast<CREATESTRUCTW*>(l);
                SetWindowLongPtrW(h, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(cs->lpCreateParams));
                return 0;
            }
            case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
            case WM_COMMAND:
                if (self) self->on_button(LOWORD(w));
                return 0;
            case WM_ERASEBKGND: return 1;
            case WM_PAINT:
                if (self) self->paint(h);
                return 0;
            default: return DefWindowProcW(h, m, w, l);
        }
    }

    void on_button(int id) {
        std::string ask_id;
        {
            std::lock_guard<std::mutex> g(m_);
            ask_id = ask_.id;
        }
        if (id == kIdStop) {
            if (on_stop) on_stop();
        } else if (on_answer) {
            on_answer(ask_id, id == kIdAllow ? CuAnswer::Allow : id == kIdTask ? CuAnswer::AllowTask : CuAnswer::Skip);
        }
    }

    void paint(HWND h) {
        PAINTSTRUCT ps;
        HDC dc = BeginPaint(h, &ps);
        RECT rc;
        GetClientRect(h, &rc);
        HBRUSH bg = CreateSolidBrush(RGB(11, 27, 38));
        FillRect(dc, &rc, bg);
        DeleteObject(bg);
        HPEN pen = CreatePen(PS_SOLID, scale(2), RGB(57, 229, 196));
        HGDIOBJ old_pen = SelectObject(dc, pen);
        HGDIOBJ old_brush = SelectObject(dc, GetStockObject(NULL_BRUSH));
        RoundRect(dc, rc.left + 1, rc.top + 1, rc.right - 1, rc.bottom - 1, scale(14), scale(14));
        SelectObject(dc, old_brush);
        SelectObject(dc, old_pen);
        DeleteObject(pen);
        bool asking;
        CuAsk q;
        std::string line;
        {
            std::lock_guard<std::mutex> g(m_);
            asking = has_ask_;
            q = ask_;
            line = line_;
        }
        HFONT font = CreateFontW(-scale(15), 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                                 CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
        HGDIOBJ old_font = SelectObject(dc, font);
        SetBkMode(dc, TRANSPARENT);
        const int pad = scale(14);
        if (asking) {
            SetTextColor(dc, RGB(233, 247, 244));
            RECT a{pad, scale(8), rc.right - pad, scale(34)};
            const std::wstring text = widen((q.risky ? "Aether wants to (risky): " : "Aether wants to: ") + q.summary);
            DrawTextW(dc, text.c_str(), -1, &a, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
            if (!q.why.empty()) {
                SetTextColor(dc, RGB(255, 207, 112));
                RECT b{pad, scale(32), rc.right - pad, scale(56)};
                const std::wstring why = widen(q.why);
                DrawTextW(dc, why.c_str(), -1, &b, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
            }
        } else {
            HBRUSH dot = CreateSolidBrush(RGB(57, 229, 196));
            HGDIOBJ ob = SelectObject(dc, dot);
            SelectObject(dc, GetStockObject(NULL_PEN));
            Ellipse(dc, pad, scale(15), pad + scale(10), scale(25));
            SelectObject(dc, ob);
            DeleteObject(dot);
            SetTextColor(dc, RGB(233, 247, 244));
            RECT a{pad + scale(20), 0, rc.right - scale(110), rc.bottom};
            const std::wstring text = widen(line.empty() ? std::string("Aether is using your computer") : line) +
                                      (hotkey_shown_ ? L"  (Stop: Ctrl+Alt+Space)" : L"");
            DrawTextW(dc, text.c_str(), -1, &a, DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
        }
        SelectObject(dc, old_font);
        DeleteObject(font);
        EndPaint(h, &ps);
    }

    HWND make_button(const wchar_t* text, int id) {
        HWND b = CreateWindowExW(0, L"BUTTON", text, WS_CHILD | BS_PUSHBUTTON | WS_TABSTOP, 0, 0, 10, 10, bar_,
                                 reinterpret_cast<HMENU>(static_cast<INT_PTR>(id)), GetModuleHandleW(nullptr), nullptr);
        HFONT f = CreateFontW(-scale(14), 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                              CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Segoe UI");
        SendMessageW(b, WM_SETFONT, reinterpret_cast<WPARAM>(f), TRUE);
        return b;
    }

    // Applies the shown state: the frame, the bar and which buttons it has.
    void apply() {
        bool on, asking;
        {
            std::lock_guard<std::mutex> g(m_);
            on = show_on_;
            asking = has_ask_;
        }
        // Ctrl+Alt+Space is only taken while Aether is in control or asking, never while it is idle.
        if ((on || asking) && !hotkey_) {
            hotkey_ = RegisterHotKey(nullptr, 1, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_SPACE) != 0;
            hotkey_shown_ = hotkey_;  // another app may already own it: then only the Stop button works
        }
        if (!on && !asking && hotkey_) {
            UnregisterHotKey(nullptr, 1);
            hotkey_ = false;
        }
        const int sw = GetSystemMetrics(SM_CXSCREEN), sh = GetSystemMetrics(SM_CYSCREEN);
        if (on) {
            SetWindowPos(frame_, HWND_TOPMOST, 0, 0, sw, sh, SWP_NOACTIVATE | SWP_SHOWWINDOW);
            const int t = scale(5);
            HRGN outer = CreateRectRgn(0, 0, sw, sh), inner = CreateRectRgn(t, t, sw - t, sh - t);
            CombineRgn(outer, outer, inner, RGN_DIFF);
            SetWindowRgn(frame_, outer, TRUE);  // the system owns outer now
            DeleteObject(inner);
        } else {
            ShowWindow(frame_, SW_HIDE);
        }
        if (!on && !asking) {
            ShowWindow(bar_, SW_HIDE);
            return;
        }
        const int bw = scale(asking ? 660 : 600), bh = scale(asking ? 104 : 44);
        SetWindowPos(bar_, HWND_TOPMOST, (sw - bw) / 2, scale(8), bw, bh, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        const int bt = scale(30), gap = scale(8), pad = scale(14);
        const int y = asking ? bh - bt - scale(10) : (bh - bt) / 2;
        int x = bw - pad;
        const auto place = [&](HWND b, int w, bool visible) {
            ShowWindow(b, visible ? SW_SHOWNOACTIVATE : SW_HIDE);
            if (!visible) return;
            x -= w;
            SetWindowPos(b, nullptr, x, y, w, bt, SWP_NOACTIVATE | SWP_NOZORDER);
            x -= gap;
        };
        place(b_stop_, scale(80), true);
        place(b_skip_, scale(80), asking);
        place(b_task_, scale(150), asking);
        place(b_allow_, scale(100), asking);
        InvalidateRect(bar_, nullptr, TRUE);
    }

    void ui_main() {
        HINSTANCE inst = GetModuleHandleW(nullptr);
        WNDCLASSW bc{};
        bc.lpfnWndProc = bar_proc;
        bc.hInstance = inst;
        bc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
        bc.lpszClassName = kBarClass;
        RegisterClassW(&bc);
        WNDCLASSW fc{};
        fc.lpfnWndProc = DefWindowProcW;
        fc.hInstance = inst;
        fc.hbrBackground = CreateSolidBrush(RGB(57, 229, 196));
        fc.lpszClassName = kFrameClass;
        RegisterClassW(&fc);
        frame_ = CreateWindowExW(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                                 kFrameClass, L"Aether control frame", WS_POPUP, 0, 0, 10, 10, nullptr, nullptr, inst, nullptr);
        if (frame_) SetLayeredWindowAttributes(frame_, 0, 215, LWA_ALPHA);
        bar_ = CreateWindowExW(WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, kBarClass, L"Aether control bar", WS_POPUP,
                               0, 0, 10, 10, nullptr, nullptr, inst, this);
        if (bar_) {
            b_allow_ = make_button(L"Allow", kIdAllow);
            b_task_ = make_button(L"Allow this task", kIdTask);
            b_skip_ = make_button(L"Skip", kIdSkip);
            b_stop_ = make_button(L"Stop", kIdStop);
        }
        ui_tid_ = GetCurrentThreadId();
        MSG msg;
        PeekMessageW(&msg, nullptr, WM_USER, WM_USER, PM_NOREMOVE);  // make the queue
        SetEvent(ready_);
        while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
            if (msg.message == WM_HOTKEY && msg.wParam == 1) {
                if (on_stop) on_stop();
                continue;
            }
            if (msg.message == kSync && !msg.hwnd) {
                MSG more;
                while (PeekMessageW(&more, nullptr, kSync, kSync, PM_REMOVE)) {}  // one apply covers every change so far
                if (bar_ && frame_) apply();
                continue;
            }
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        if (hotkey_) UnregisterHotKey(nullptr, 1);
        if (bar_) DestroyWindow(bar_);
        if (frame_) DestroyWindow(frame_);
    }

    HANDLE ready_ = nullptr;
    std::thread thread_;
    DWORD ui_tid_ = 0;
    HWND frame_ = nullptr, bar_ = nullptr;
    HWND b_allow_ = nullptr, b_task_ = nullptr, b_skip_ = nullptr, b_stop_ = nullptr;
    HWND stepped_aside_ = nullptr;
    std::atomic<bool> hotkey_shown_{true};
    bool hotkey_ = false;  // UI thread only: Ctrl+Alt+Space is registered

    std::mutex m_;
    bool show_on_ = false;
    bool has_ask_ = false;
    bool left_down_ = false;
    std::string line_;
    CuAsk ask_;
    std::set<unsigned short> held_;
};

}  // namespace

std::unique_ptr<CuBackend> make_windows_backend() { return std::make_unique<WinBackend>(); }

}  // namespace aether

#else  // not Windows

namespace aether {
std::unique_ptr<CuBackend> make_windows_backend() { return nullptr; }
}  // namespace aether

#endif
