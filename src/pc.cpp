#include "pc.h"

#include <algorithm>
#include <cctype>
#include <cstdlib>

#ifdef _WIN32
#include <windows.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <wincodec.h>
#endif

namespace aether {

namespace {

std::string lower(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

std::string trim_text(const std::string& s) {
    const size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return {};
    return s.substr(a, s.find_last_not_of(" \t\r\n") - a + 1);
}

}  // namespace

bool pc_safe_app_name(const std::string& name) {
    if (name.empty() || name.size() > 40) return false;
    bool letter = false;
    for (unsigned char c : name) {
        if (std::isalnum(c)) letter = true;
        else if (c != ' ' && c != '.' && c != '-' && c != '_') return false;
    }
    return letter && name.find("..") == std::string::npos;
}

std::string pc_app_alias(const std::string& n) {
    static const struct { const char* from; const char* to; } table[] = {
        {"calculator", "calc"}, {"calc", "calc"}, {"notepad", "notepad"}, {"paint", "mspaint"}, {"mspaint", "mspaint"},
        {"file explorer", "explorer"}, {"explorer", "explorer"}, {"files", "explorer"}, {"task manager", "taskmgr"},
        {"taskmgr", "taskmgr"}, {"command prompt", "cmd"}, {"cmd", "cmd"}, {"snipping tool", "snippingtool"},
        {"wordpad", "wordpad"}, {"character map", "charmap"},
    };
    for (const auto& row : table) {
        if (n == row.from) return row.to;
    }
    return n;
}

bool pc_snap_rect(const PcRect& work, const std::string& preset, PcRect& out) {
    const std::string p = lower(trim_text(preset));
    const long w = work.width(), h = work.height();
    if (w <= 0 || h <= 0) return false;
    if (p == "left") out = {work.left, work.top, work.left + w / 2, work.bottom};
    else if (p == "right") out = {work.left + w / 2, work.top, work.right, work.bottom};
    else if (p == "top") out = {work.left, work.top, work.right, work.top + h / 2};
    else if (p == "bottom") out = {work.left, work.top + h / 2, work.right, work.bottom};
    else if (p == "center" || p == "centre") {
        const long cw = w * 6 / 10, ch = h * 6 / 10;
        out = {work.left + (w - cw) / 2, work.top + (h - ch) / 2, work.left + (w - cw) / 2 + cw, work.top + (h - ch) / 2 + ch};
    } else {
        // "800x600" or "800 x 600"
        long a = 0, b = 0;
        size_t i = 0;
        while (i < p.size() && std::isdigit(static_cast<unsigned char>(p[i]))) a = a * 10 + (p[i++] - '0');
        while (i < p.size() && (p[i] == ' ' || p[i] == 'x' || p[i] == '*')) ++i;
        const size_t digits_at = i;
        while (i < p.size() && std::isdigit(static_cast<unsigned char>(p[i]))) b = b * 10 + (p[i++] - '0');
        if (a <= 0 || b <= 0 || digits_at == i || i != p.size() || a > 20000 || b > 20000) return false;
        a = std::min(a, w);
        b = std::min(b, h);
        out = {work.left + (w - a) / 2, work.top + (h - b) / 2, work.left + (w - a) / 2 + a, work.top + (h - b) / 2 + b};
    }
    return true;
}

#ifdef _WIN32

namespace {

struct Win {
    HWND hwnd = nullptr;
    std::string title;
    std::string exe;  // lower case, without ".exe"
    DWORD pid = 0;
};

std::string narrow(const std::wstring& w) {
    if (w.empty()) return {};
    const int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
    std::string out(static_cast<size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), out.data(), n, nullptr, nullptr);
    return out;
}

std::wstring widen(const std::string& s) {
    if (s.empty()) return {};
    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    std::wstring out(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), n);
    return out;
}

std::string exe_of(DWORD pid) {
    HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!h) return {};
    wchar_t buf[MAX_PATH * 2];
    DWORD len = static_cast<DWORD>(sizeof(buf) / sizeof(buf[0]));
    std::string out;
    if (QueryFullProcessImageNameW(h, 0, buf, &len)) {
        std::wstring full(buf, len);
        const size_t slash = full.find_last_of(L"\\/");
        std::wstring file = slash == std::wstring::npos ? full : full.substr(slash + 1);
        if (file.size() > 4 && _wcsicmp(file.c_str() + file.size() - 4, L".exe") == 0) file.resize(file.size() - 4);
        out = lower(narrow(file));
    }
    CloseHandle(h);
    return out;
}

BOOL CALLBACK collect(HWND hwnd, LPARAM param) {
    auto* out = reinterpret_cast<std::vector<Win>*>(param);
    if (!IsWindowVisible(hwnd) || GetWindow(hwnd, GW_OWNER) != nullptr) return TRUE;
    const LONG ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
    if ((ex & WS_EX_TOOLWINDOW) && !(ex & WS_EX_APPWINDOW)) return TRUE;
    DWORD cloaked = 0;
    if (SUCCEEDED(DwmGetWindowAttribute(hwnd, 14 /* DWMWA_CLOAKED */, &cloaked, sizeof(cloaked))) && cloaked) return TRUE;
    wchar_t title[256];
    const int n = GetWindowTextW(hwnd, title, 256);
    if (n <= 0) return TRUE;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid == GetCurrentProcessId()) return TRUE;  // Aether's own window is never listed or touched
    Win w;
    w.hwnd = hwnd;
    w.pid = pid;
    w.title = narrow(std::wstring(title, static_cast<size_t>(n)));
    w.exe = exe_of(pid);
    if (w.exe == "explorer" && (w.title == "Program Manager")) return TRUE;
    out->push_back(std::move(w));
    return TRUE;
}

std::vector<Win> windows() {
    std::vector<Win> out;
    EnumWindows(collect, reinterpret_cast<LPARAM>(&out));
    return out;
}

// The window the model means: its title or its program name contains what it said.
PcResult find_window(const std::string& name, Win& found) {
    const std::string want = lower(trim_text(name));
    if (want.empty()) return {false, "Say which app, for example notepad."};
    std::vector<Win> matches;
    for (const Win& w : windows()) {
        if (lower(w.title).find(want) != std::string::npos || w.exe.find(want) != std::string::npos ||
            w.exe.find(pc_app_alias(want)) != std::string::npos) {
            matches.push_back(w);
        }
    }
    if (matches.empty()) return {false, "No open window matches \"" + trim_text(name) + "\"."};
    for (const Win& m : matches) {
        if (m.pid != matches[0].pid) {
            std::string list;
            for (const Win& x : matches) list += (list.empty() ? "" : "; ") + x.title;
            return {false, "More than one app matches: " + list + ". Ask which one."};
        }
    }
    found = matches[0];  // the top one in the stacking order
    return {true, {}};
}

std::string short_title(const std::string& t) {
    return t.size() > 60 ? t.substr(0, 57) + "..." : t;
}

// Looks for a program the person can start by name: an alias, then the system folders, then App Paths.
std::wstring find_program(const std::string& name) {
    const std::string app = pc_app_alias(lower(trim_text(name)));
    std::wstring wide = widen(app);
    if (wide.find(L'.') == std::wstring::npos) wide += L".exe";
    wchar_t dir[MAX_PATH];
    const UINT n = GetSystemDirectoryW(dir, MAX_PATH);
    wchar_t found[MAX_PATH * 2];
    std::vector<std::wstring> places;
    if (n) places.emplace_back(dir, n);
    const UINT w = GetWindowsDirectoryW(dir, MAX_PATH);
    if (w) places.emplace_back(dir, w);
    for (const std::wstring& place : places) {
        if (SearchPathW(place.c_str(), wide.c_str(), nullptr, MAX_PATH * 2, found, nullptr)) return found;
    }
    // Programs that registered themselves (Chrome, Discord, Steam, ...): App Paths in the registry.
    for (HKEY root : {HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE}) {
        const std::wstring key = L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + wide;
        wchar_t value[MAX_PATH * 2];
        DWORD size = sizeof(value) - sizeof(wchar_t);
        if (RegGetValueW(root, key.c_str(), nullptr, RRF_RT_REG_SZ, nullptr, value, &size) == ERROR_SUCCESS) {
            std::wstring path = value;
            if (path.size() > 1 && path.front() == L'"') path = path.substr(1, path.find(L'"', 1) - 1);
            if (GetFileAttributesW(path.c_str()) != INVALID_FILE_ATTRIBUTES) return path;
        }
    }
    return {};
}

PcRect work_area_of(HWND hwnd) {
    MONITORINFO mi{};
    mi.cbSize = sizeof(mi);
    GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mi);  // the window stays on its own monitor
    return {mi.rcWork.left, mi.rcWork.top, mi.rcWork.right, mi.rcWork.bottom};
}

}  // namespace

std::string pc_encode_jpeg(const unsigned char* bgr, int tw, int th, int* failed_step) {
    const UINT stride = static_cast<UINT>(((tw * 3) + 3) & ~3);
    std::string image;
    int failed_at = 0;
    {
        const HRESULT init = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        IWICImagingFactory* factory = nullptr;
        IWICBitmapEncoder* encoder = nullptr;
        IWICBitmapFrameEncode* frame = nullptr;
        IPropertyBag2* props = nullptr;
        IStream* stream = nullptr;
        int step = 0;  // the first thing that failed, so a failure says where
        const auto ok = [&](HRESULT hr) { ++step; if (FAILED(hr) && !failed_at) failed_at = step; return SUCCEEDED(hr); };
        bool good = ok(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory)));
        good = good && ok(CreateStreamOnHGlobal(nullptr, TRUE, &stream));
        good = good && ok(factory->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, &encoder));
        good = good && ok(encoder->Initialize(stream, WICBitmapEncoderNoCache));
        good = good && ok(encoder->CreateNewFrame(&frame, &props));
        if (good && props) {
            PROPBAG2 option{};
            option.pstrName = const_cast<LPOLESTR>(L"ImageQuality");
            VARIANT quality;
            VariantInit(&quality);
            quality.vt = VT_R4;
            quality.fltVal = 0.8f;
            props->Write(1, &option, &quality);
        }
        good = good && ok(frame->Initialize(props));
        good = good && ok(frame->SetSize(static_cast<UINT>(tw), static_cast<UINT>(th)));
        WICPixelFormatGUID format = GUID_WICPixelFormat24bppBGR;
        good = good && ok(frame->SetPixelFormat(&format));
        good = good && IsEqualGUID(format, GUID_WICPixelFormat24bppBGR);
        good = good && ok(frame->WritePixels(static_cast<UINT>(th), stride, stride * static_cast<UINT>(th), const_cast<BYTE*>(bgr)));
        good = good && ok(frame->Commit());
        good = good && ok(encoder->Commit());
        if (good) {
            HGLOBAL mem_handle = nullptr;
            STATSTG stat{};
            if (SUCCEEDED(GetHGlobalFromStream(stream, &mem_handle)) && SUCCEEDED(stream->Stat(&stat, STATFLAG_NONAME)) && mem_handle) {
                const void* data = GlobalLock(mem_handle);
                if (data) {
                    image.assign(static_cast<const char*>(data), static_cast<size_t>(stat.cbSize.QuadPart));
                    GlobalUnlock(mem_handle);
                }
            }
        }
        if (props) props->Release();
        if (frame) frame->Release();
        if (encoder) encoder->Release();
        if (stream) stream->Release();
        if (factory) factory->Release();
        if (SUCCEEDED(init)) CoUninitialize();
    }
    if (failed_step) *failed_step = failed_at;
    return image;
}

namespace {

// The screen, scaled to at most 1280 wide, as a JPEG.
PcResult look() {
    const int sw = GetSystemMetrics(SM_CXSCREEN), sh = GetSystemMetrics(SM_CYSCREEN);
    if (sw <= 0 || sh <= 0) return {false, "The screen could not be read."};
    const int tw = std::min(sw, 1280);
    const int th = std::max(1, static_cast<int>(static_cast<long long>(sh) * tw / sw));
    HDC screen = GetDC(nullptr);
    HDC mem = CreateCompatibleDC(screen);
    BITMAPINFO bmi{};
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = tw;
    bmi.bmiHeader.biHeight = -th;  // top-down
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 24;
    bmi.bmiHeader.biCompression = BI_RGB;
    void* bits = nullptr;
    HBITMAP dib = CreateDIBSection(screen, &bmi, DIB_RGB_COLORS, &bits, nullptr, 0);
    PcResult r;
    if (!dib || !bits) {
        if (dib) DeleteObject(dib);
        DeleteDC(mem);
        ReleaseDC(nullptr, screen);
        return {false, "The screen could not be read."};
    }
    HGDIOBJ old = SelectObject(mem, dib);
    SetStretchBltMode(mem, HALFTONE);
    SetBrushOrgEx(mem, 0, 0, nullptr);
    const BOOL copied = StretchBlt(mem, 0, 0, tw, th, screen, 0, 0, sw, sh, SRCCOPY);
    GdiFlush();
    const UINT stride = static_cast<UINT>(((tw * 3) + 3) & ~3);

    int failed_at = 0;
    if (copied) r.image = pc_encode_jpeg(static_cast<const unsigned char*>(bits), tw, th, &failed_at);
    SelectObject(mem, old);
    DeleteObject(dib);
    DeleteDC(mem);
    ReleaseDC(nullptr, screen);
    if (r.image.empty()) return {false, std::string("The screen picture could not be made") + (copied ? " (step " + std::to_string(failed_at) + ")." : " (the copy failed).")};
    r.ok = true;
    r.image_kind = "jpeg";
    r.text = "Took a picture of the main screen (" + std::to_string(tw) + " by " + std::to_string(th) + ").";
    return r;
}

}  // namespace

PcResult pc_run(const std::string& action, const std::string& name, const std::string& arg) {
    if (action == "list") {
        std::string out;
        int count = 0;
        for (const Win& w : windows()) {
            if (count++ >= 20) break;
            out += "- " + short_title(w.title) + " (" + (w.exe.empty() ? "?" : w.exe) + ")" + (IsIconic(w.hwnd) ? " [minimized]" : "") + "\n";
        }
        return {true, out.empty() ? "No app windows are open." : "Open windows:\n" + out};
    }
    if (action == "look") return look();
    if (action == "open") {
        if (!pc_safe_app_name(name)) return {false, "That is not an app name I can open. Use a plain name such as notepad."};
        const std::wstring program = find_program(name);
        if (program.empty()) return {false, "I could not find an app called \"" + trim_text(name) + "\"."};
        const HINSTANCE h = ShellExecuteW(nullptr, L"open", program.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        if (reinterpret_cast<INT_PTR>(h) <= 32) return {false, "Windows would not open \"" + trim_text(name) + "\"."};
        return {true, "Opened " + trim_text(name) + "."};
    }
    if (action == "close" || action == "minimize" || action == "maximize" || action == "restore" || action == "resize") {
        Win w;
        PcResult found = find_window(name, w);
        if (!found.ok) return found;
        const std::string label = short_title(w.title);
        if (action == "close") {
            PostMessageW(w.hwnd, WM_CLOSE, 0, 0);  // a polite close: the app can still ask to save
            return {true, "Asked " + label + " to close. If it had unsaved work it may ask first."};
        }
        if (action == "minimize") { ShowWindow(w.hwnd, SW_MINIMIZE); return {true, "Minimized " + label + "."}; }
        if (action == "maximize") { ShowWindow(w.hwnd, SW_MAXIMIZE); return {true, "Maximized " + label + "."}; }
        if (action == "restore") { ShowWindow(w.hwnd, SW_RESTORE); return {true, "Restored " + label + "."}; }
        PcRect target;
        if (!pc_snap_rect(work_area_of(w.hwnd), arg, target)) {
            return {false, "Say how: left, right, top, bottom, center, or a size such as 800x600."};
        }
        if (IsIconic(w.hwnd) || IsZoomed(w.hwnd)) ShowWindow(w.hwnd, SW_RESTORE);
        SetWindowPos(w.hwnd, nullptr, target.left, target.top, target.width(), target.height(), SWP_NOZORDER | SWP_NOACTIVATE);
        return {true, "Resized " + label + " (" + trim_text(arg) + ")."};
    }
    return {false, "Unknown action. Use list, open, close, minimize, maximize, restore, resize or look."};
}

#else

PcResult pc_run(const std::string&, const std::string&, const std::string&) {
    return {false, "Window tools are only available on Windows."};
}

#endif

}  // namespace aether
