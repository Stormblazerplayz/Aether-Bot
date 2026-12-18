#include "window.h"

#include <dwmapi.h>
#include <objbase.h>
#include <shellapi.h>
#include <wrl/client.h>

#include <algorithm>
#include <functional>

#include "../res/resource.h"
#include "json.h"
#include "util.h"
#include "webview2_min.h"

namespace aether {

namespace {

using Microsoft::WRL::ComPtr;

constexpr const wchar_t* kClassName = L"AetherWindow";
constexpr COLORREF kBackground = RGB(5, 11, 22);

// A COM callback object around a function.
template <typename Interface, typename... Args>
class Callback final : public Interface {
public:
    explicit Callback(std::function<HRESULT(Args...)> fn) : fn_(std::move(fn)) {}
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** out) override {
        if (riid == __uuidof(IUnknown) || riid == __uuidof(Interface)) {
            *out = static_cast<Interface*>(this);
            AddRef();
            return S_OK;
        }
        *out = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&refs_); }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG left = InterlockedDecrement(&refs_);
        if (!left) delete this;
        return left;
    }
    HRESULT STDMETHODCALLTYPE Invoke(Args... args) override { return fn_(args...); }

private:
    LONG refs_ = 1;
    std::function<HRESULT(Args...)> fn_;
};

template <typename Interface, typename... Args, typename Fn>
ComPtr<Interface> callback(Fn fn) {
    ComPtr<Interface> p;
    p.Attach(new Callback<Interface, Args...>(std::move(fn)));
    return p;
}

class Window {
public:
    Window(HINSTANCE instance, const WindowOptions& options)
        : instance_(instance), options_(options), url_(options.url) {}

    int run();

private:
    static LRESULT CALLBACK proc(HWND hwnd, UINT msg, WPARAM w, LPARAM l);
    LRESULT handle(UINT msg, WPARAM w, LPARAM l);
    bool create();
    void create_webview();
    void on_controller(HRESULT hr, ICoreWebView2Controller* controller);
    void fail(const std::wstring& message);
    void open_external(const std::wstring& uri);
    void save_placement();
    void fit();

    HINSTANCE instance_;
    const WindowOptions& options_;
    std::wstring url_;  // the page's address; the navigation guard lets this one through
    HWND hwnd_ = nullptr;
    bool failed_ = false;
    int render_failures_ = 0;
    ComPtr<ICoreWebView2Environment> environment_;
    ComPtr<ICoreWebView2Controller> controller_;
    ComPtr<ICoreWebView2> web_;
};

LRESULT CALLBACK Window::proc(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    Window* self = nullptr;
    if (msg == WM_NCCREATE) {
        self = static_cast<Window*>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams);
        self->hwnd_ = hwnd;
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
    } else {
        self = reinterpret_cast<Window*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    }
    return self ? self->handle(msg, w, l) : DefWindowProcW(hwnd, msg, w, l);
}

void Window::fit() {
    if (!controller_) return;
    RECT rc;
    GetClientRect(hwnd_, &rc);
    controller_->put_Bounds(rc);
}

LRESULT Window::handle(UINT msg, WPARAM w, LPARAM l) {
    switch (msg) {
        case WM_SIZE:
            if (controller_) {
                controller_->put_IsVisible(w != SIZE_MINIMIZED);
                if (w != SIZE_MINIMIZED) fit();
            }
            return 0;
        case WM_MOVE:
        case WM_MOVING:
            if (controller_) controller_->NotifyParentWindowPositionChanged();
            break;
        case WM_SETFOCUS:
            if (controller_) controller_->MoveFocus(0);
            return 0;
        case WM_TIMER:
            if (w == 1 && options_.on_tick) options_.on_tick();
            return 0;
        case kWindowPoke:
            if (options_.on_poke) options_.on_poke();
            return 0;
        case WM_GETMINMAXINFO: {
            UINT dpi = GetDpiForWindow(hwnd_);
            auto* info = reinterpret_cast<MINMAXINFO*>(l);
            info->ptMinTrackSize = {MulDiv(440, dpi, 96), MulDiv(520, dpi, 96)};
            return 0;
        }
        case WM_DPICHANGED: {
            const RECT* r = reinterpret_cast<const RECT*>(l);
            SetWindowPos(hwnd_, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top,
                         SWP_NOZORDER | SWP_NOACTIVATE);
            return 0;
        }
        case WM_CLOSE:
            save_placement();
            DestroyWindow(hwnd_);
            return 0;
        case WM_DESTROY:
            KillTimer(hwnd_, 1);
            if (options_.control) *options_.control = WindowControl{};
            if (controller_) controller_->Close();
            web_.Reset();
            controller_.Reset();
            environment_.Reset();
            PostQuitMessage(failed_ ? 1 : 0);
            return 0;
        default:
            break;
    }
    return DefWindowProcW(hwnd_, msg, w, l);
}

bool Window::create() {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof wc;
    wc.lpfnWndProc = proc;
    wc.hInstance = instance_;
    wc.hIcon = LoadIconW(instance_, MAKEINTRESOURCEW(IDI_APP));
    wc.hIconSm = static_cast<HICON>(LoadImageW(instance_, MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON,
                                               GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), 0));
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = CreateSolidBrush(kBackground);
    wc.lpszClassName = kClassName;
    RegisterClassExW(&wc);

    UINT dpi = GetDpiForSystem();
    DWORD ex_style = options_.offscreen ? WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE : 0;
    int width = options_.width ? options_.width : 1180;
    int height = options_.height ? options_.height : 800;
    RECT rc{0, 0, MulDiv(width, dpi, 96), MulDiv(height, dpi, 96)};
    AdjustWindowRectExForDpi(&rc, WS_OVERLAPPEDWINDOW, FALSE, ex_style, dpi);
    int w = rc.right - rc.left, h = rc.bottom - rc.top;

    RECT work{};
    SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
    if (!options_.offscreen) {
        w = std::min<int>(w, work.right - work.left);
        h = std::min<int>(h, work.bottom - work.top);
    }
    int x = options_.offscreen ? -32000 : work.left + (work.right - work.left - w) / 2;
    int y = options_.offscreen ? -32000 : work.top + (work.bottom - work.top - h) / 2;
    if (!CreateWindowExW(ex_style, kClassName, L"Aether", WS_OVERLAPPEDWINDOW, x, y, w, h, nullptr, nullptr, instance_,
                         this)) {
        return false;
    }
    BOOL dark = TRUE;
    DwmSetWindowAttribute(hwnd_, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, &dark, sizeof dark);
    COLORREF caption = RGB(7, 17, 29);
    DwmSetWindowAttribute(hwnd_, 35 /* DWMWA_CAPTION_COLOR, Windows 11 */, &caption, sizeof caption);

    int show = options_.offscreen ? SW_SHOWNOACTIVATE : SW_SHOWNORMAL;
    // Restore the last position, if it is still on a screen.
    std::string saved;
    Json placement;
    if (!options_.offscreen && !options_.width && read_file(options_.data_dir / "window.json", saved) &&
        Json::parse(saved, placement)) {
        RECT r{static_cast<LONG>(placement.at("left").integer()), static_cast<LONG>(placement.at("top").integer()),
               static_cast<LONG>(placement.at("right").integer()), static_cast<LONG>(placement.at("bottom").integer())};
        // A saved size smaller than the window's minimum (a stale or squeezed placement) is ignored, so the app never
        // opens as a narrow strip that shows only the sidebar.
        const UINT dpi = GetDpiForWindow(hwnd_);
        const bool big_enough = r.right - r.left >= MulDiv(440, dpi, 96) && r.bottom - r.top >= MulDiv(520, dpi, 96);
        if (big_enough && MonitorFromRect(&r, MONITOR_DEFAULTTONULL)) {
            WINDOWPLACEMENT wp{};
            wp.length = sizeof wp;
            wp.rcNormalPosition = r;
            wp.showCmd = placement.at("maximized").boolean() ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL;
            SetWindowPlacement(hwnd_, &wp);
            show = static_cast<int>(wp.showCmd);
        }
    }
    ShowWindow(hwnd_, show);
    if (options_.control) {
        options_.control->hwnd = hwnd_;
        options_.control->reload = [this] {
            if (web_) web_->Reload();
        };
        options_.control->set_url = [this](const std::wstring& url) {
            const bool moved = url != url_;
            url_ = url;
            if (moved && web_) web_->Navigate(url_.c_str());
        };
    }
    SetTimer(hwnd_, 1, 1000, nullptr);
    if (options_.on_created) options_.on_created();
    return true;
}

void Window::save_placement() {
    if (options_.offscreen) return;
    WINDOWPLACEMENT wp{};
    wp.length = sizeof wp;
    if (!GetWindowPlacement(hwnd_, &wp)) return;
    Json p = Json::object();
    p.set("left", static_cast<long long>(wp.rcNormalPosition.left));
    p.set("top", static_cast<long long>(wp.rcNormalPosition.top));
    p.set("right", static_cast<long long>(wp.rcNormalPosition.right));
    p.set("bottom", static_cast<long long>(wp.rcNormalPosition.bottom));
    p.set("maximized", wp.showCmd == SW_SHOWMAXIMIZED ||
                           (wp.showCmd == SW_SHOWMINIMIZED && (wp.flags & WPF_RESTORETOMAXIMIZED) != 0));
    try {
        write_file_atomic(options_.data_dir / "window.json", p.dump());
    } catch (const std::exception&) {
        // Not worth stopping the close for.
    }
}

void Window::fail(const std::wstring& message) {
    failed_ = true;
    if (!options_.offscreen) MessageBoxW(hwnd_, message.c_str(), L"Aether", MB_OK | MB_ICONERROR);
    try {
        write_file_atomic(options_.data_dir / "window-error.log", narrow(message));
    } catch (const std::exception&) {
    }
    DestroyWindow(hwnd_);
}

void Window::open_external(const std::wstring& uri) {
    bool web = uri.rfind(L"https://", 0) == 0 || uri.rfind(L"http://", 0) == 0 || uri.rfind(L"mailto:", 0) == 0;
    if (web && !options_.offscreen) ShellExecuteW(hwnd_, L"open", uri.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

void Window::create_webview() {
    HMODULE loader = LoadLibraryExW(options_.loader.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
    auto create_environment =
        loader ? reinterpret_cast<CreateCoreWebView2EnvironmentFn>(
                     reinterpret_cast<void*>(GetProcAddress(loader, "CreateCoreWebView2EnvironmentWithOptions")))
               : nullptr;
    if (!create_environment) return fail(L"Aether could not load WebView2Loader.dll.");

    auto done = callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, HRESULT, ICoreWebView2Environment*>(
        [this](HRESULT hr, ICoreWebView2Environment* environment) -> HRESULT {
            if (FAILED(hr) || !environment) {
                fail(L"Aether could not start the Microsoft Edge WebView2 Runtime.");
                return S_OK;
            }
            environment_ = environment;
            auto ready = callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, HRESULT,
                                  ICoreWebView2Controller*>([this](HRESULT code, ICoreWebView2Controller* controller) {
                on_controller(code, controller);
                return S_OK;
            });
            if (FAILED(environment_->CreateCoreWebView2Controller(hwnd_, ready.Get()))) {
                fail(L"Aether could not create its window contents.");
            }
            return S_OK;
        });
    std::wstring profile = (options_.data_dir / "webview").wstring();
    HRESULT hr = create_environment(nullptr, profile.c_str(), nullptr, done.Get());
    if (FAILED(hr)) {
        fail(L"Aether needs the Microsoft Edge WebView2 Runtime, which was not found on this PC.");
    }
}

void Window::on_controller(HRESULT hr, ICoreWebView2Controller* controller) {
    if (FAILED(hr) || !controller) return fail(L"Aether could not create its window contents.");
    controller_ = controller;
    if (FAILED(controller_->get_CoreWebView2(&web_)) || !web_) return fail(L"Aether could not create its page.");

    ComPtr<ICoreWebView2Controller2> colour;
    if (SUCCEEDED(controller_.As(&colour))) {
        colour->put_DefaultBackgroundColor({255, 5, 11, 22});  // the page's --bg
    }
    ComPtr<ICoreWebView2Settings> settings;
    if (SUCCEEDED(web_->get_Settings(&settings))) {
        settings->put_IsStatusBarEnabled(FALSE);
        settings->put_AreDevToolsEnabled(FALSE);
        settings->put_IsWebMessageEnabled(FALSE);
        settings->put_AreHostObjectsAllowed(FALSE);
    }

    EventRegistrationToken token{};
    // Links open in the normal browser; the app's own window never leaves Aether.
    auto new_window = callback<ICoreWebView2NewWindowRequestedEventHandler, ICoreWebView2*,
                               ICoreWebView2NewWindowRequestedEventArgs*>(
        [this](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) {
            args->put_Handled(TRUE);
            LPWSTR uri = nullptr;
            if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
                open_external(uri);
                CoTaskMemFree(uri);
            }
            return S_OK;
        });
    web_->add_NewWindowRequested(new_window.Get(), &token);

    auto navigating = callback<ICoreWebView2NavigationStartingEventHandler, ICoreWebView2*,
                               ICoreWebView2NavigationStartingEventArgs*>(
        [this](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) {
            LPWSTR uri = nullptr;
            if (FAILED(args->get_Uri(&uri)) || !uri) return S_OK;
            std::wstring target = uri;
            CoTaskMemFree(uri);
            if (target.rfind(url_, 0) != 0) {
                args->put_Cancel(TRUE);
                BOOL user = FALSE;
                args->get_IsUserInitiated(&user);
                if (user) open_external(target);
            }
            return S_OK;
        });
    web_->add_NavigationStarting(navigating.Get(), &token);

    auto failed = callback<ICoreWebView2ProcessFailedEventHandler, ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs*>(
        [this](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) {
            int kind = -1;
            args->get_ProcessFailedKind(&kind);
            if (kind == 0) {
                fail(L"The browser engine stopped. Open Aether again; your chats are saved.");
            } else if (kind == 1 && ++render_failures_ <= 3 && web_) {
                web_->Reload();
            }
            return S_OK;
        });
    web_->add_ProcessFailed(failed.Get(), &token);

    fit();
    web_->Navigate(url_.c_str());
    if (!options_.offscreen) controller_->MoveFocus(0);
}

int Window::run() {
    if (!create()) return 1;
    if (!options_.no_webview) create_webview();
    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    return static_cast<int>(msg.wParam);
}

}  // namespace

int run_window(HINSTANCE instance, const WindowOptions& options) {
    HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    int code = 1;
    {
        Window window(instance, options);
        code = window.run();
    }
    if (SUCCEEDED(hr)) CoUninitialize();
    return code;
}

}  // namespace aether
