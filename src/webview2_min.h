// The few WebView2 COM interfaces Aether uses.
//
// The WebView2 SDK header is not on this PC, so these are written from the interface layout
// in Microsoft.Web.WebView2.Core.dll 1.0.2903.40 (the same version as the loader DLL).
// Method order is the vtable order and must not change. Slots Aether never calls are
// placeholders that only hold their place; interfaces end after the last slot used.
#pragma once

#include <windows.h>
#include <unknwn.h>
#if defined(__MINGW32__) && !__has_include(<EventToken.h>)
typedef struct EventRegistrationToken { __int64 value; } EventRegistrationToken;
#else
#include <EventToken.h>
#endif

#define AETHER_SLOT(name) virtual HRESULT STDMETHODCALLTYPE slot_##name() = 0

struct ICoreWebView2;
struct ICoreWebView2Controller;
struct ICoreWebView2Environment;

struct COREWEBVIEW2_COLOR {
    BYTE A, R, G, B;
};

struct ICoreWebView2Settings : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE get_IsScriptEnabled(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_IsScriptEnabled(BOOL) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_IsWebMessageEnabled(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_IsWebMessageEnabled(BOOL) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_AreDefaultScriptDialogsEnabled(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_AreDefaultScriptDialogsEnabled(BOOL) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_IsStatusBarEnabled(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_IsStatusBarEnabled(BOOL) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_AreDevToolsEnabled(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_AreDevToolsEnabled(BOOL) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_AreDefaultContextMenusEnabled(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_AreDefaultContextMenusEnabled(BOOL) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_AreHostObjectsAllowed(BOOL*) = 0;
    virtual HRESULT STDMETHODCALLTYPE put_AreHostObjectsAllowed(BOOL) = 0;
};

struct ICoreWebView2NewWindowRequestedEventArgs : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE get_Uri(LPWSTR*) = 0;
    AETHER_SLOT(put_NewWindow);
    AETHER_SLOT(get_NewWindow);
    virtual HRESULT STDMETHODCALLTYPE put_Handled(BOOL) = 0;
    AETHER_SLOT(get_Handled);
    virtual HRESULT STDMETHODCALLTYPE get_IsUserInitiated(BOOL*) = 0;
};

struct ICoreWebView2NavigationStartingEventArgs : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE get_Uri(LPWSTR*) = 0;
    virtual HRESULT STDMETHODCALLTYPE get_IsUserInitiated(BOOL*) = 0;
    AETHER_SLOT(get_IsRedirected);
    AETHER_SLOT(get_RequestHeaders);
    AETHER_SLOT(get_Cancel);
    virtual HRESULT STDMETHODCALLTYPE put_Cancel(BOOL) = 0;
};

struct ICoreWebView2ProcessFailedEventArgs : IUnknown {
    // 0: the browser process exited; 1: the page's render process exited.
    virtual HRESULT STDMETHODCALLTYPE get_ProcessFailedKind(int*) = 0;
};

struct __declspec(uuid("4e8a3389-c9d8-4bd2-b6b5-124fee6cc14d")) ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler
    : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(HRESULT, ICoreWebView2Environment*) = 0;
};

struct __declspec(uuid("6c4819f3-c9b7-4260-8127-c9f5bde7f68c")) ICoreWebView2CreateCoreWebView2ControllerCompletedHandler
    : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(HRESULT, ICoreWebView2Controller*) = 0;
};

struct __declspec(uuid("d4c185fe-c81c-4989-97af-2d3fa7ab5651")) ICoreWebView2NewWindowRequestedEventHandler : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs*) = 0;
};

struct __declspec(uuid("9adbe429-f36d-432b-9ddc-f8881fbd76e3")) ICoreWebView2NavigationStartingEventHandler : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs*) = 0;
};

struct __declspec(uuid("79e0aea4-990b-42d9-aa1d-0fcc2e5bc7f1")) ICoreWebView2ProcessFailedEventHandler : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE Invoke(ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs*) = 0;
};

struct ICoreWebView2Environment : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE CreateCoreWebView2Controller(
        HWND, ICoreWebView2CreateCoreWebView2ControllerCompletedHandler*) = 0;
};

struct ICoreWebView2 : IUnknown {
    virtual HRESULT STDMETHODCALLTYPE get_Settings(ICoreWebView2Settings**) = 0;
    AETHER_SLOT(get_Source);
    virtual HRESULT STDMETHODCALLTYPE Navigate(LPCWSTR) = 0;
    AETHER_SLOT(NavigateToString);
    virtual HRESULT STDMETHODCALLTYPE add_NavigationStarting(ICoreWebView2NavigationStartingEventHandler*,
                                                            EventRegistrationToken*) = 0;
    AETHER_SLOT(remove_NavigationStarting);
    AETHER_SLOT(add_ContentLoading);
    AETHER_SLOT(remove_ContentLoading);
    AETHER_SLOT(add_SourceChanged);
    AETHER_SLOT(remove_SourceChanged);
    AETHER_SLOT(add_HistoryChanged);
    AETHER_SLOT(remove_HistoryChanged);
    AETHER_SLOT(add_NavigationCompleted);
    AETHER_SLOT(remove_NavigationCompleted);
    AETHER_SLOT(add_FrameNavigationStarting);
    AETHER_SLOT(remove_FrameNavigationStarting);
    AETHER_SLOT(add_FrameNavigationCompleted);
    AETHER_SLOT(remove_FrameNavigationCompleted);
    AETHER_SLOT(add_ScriptDialogOpening);
    AETHER_SLOT(remove_ScriptDialogOpening);
    AETHER_SLOT(add_PermissionRequested);
    AETHER_SLOT(remove_PermissionRequested);
    virtual HRESULT STDMETHODCALLTYPE add_ProcessFailed(ICoreWebView2ProcessFailedEventHandler*,
                                                       EventRegistrationToken*) = 0;
    AETHER_SLOT(remove_ProcessFailed);
    AETHER_SLOT(AddScriptToExecuteOnDocumentCreated);
    AETHER_SLOT(RemoveScriptToExecuteOnDocumentCreated);
    AETHER_SLOT(ExecuteScript);
    AETHER_SLOT(CapturePreview);
    virtual HRESULT STDMETHODCALLTYPE Reload() = 0;
    AETHER_SLOT(PostWebMessageAsJson);
    AETHER_SLOT(PostWebMessageAsString);
    AETHER_SLOT(add_WebMessageReceived);
    AETHER_SLOT(remove_WebMessageReceived);
    AETHER_SLOT(CallDevToolsProtocolMethod);
    AETHER_SLOT(get_BrowserProcessId);
    AETHER_SLOT(get_CanGoBack);
    AETHER_SLOT(get_CanGoForward);
    AETHER_SLOT(GoBack);
    AETHER_SLOT(GoForward);
    AETHER_SLOT(GetDevToolsProtocolEventReceiver);
    AETHER_SLOT(Stop);
    virtual HRESULT STDMETHODCALLTYPE add_NewWindowRequested(ICoreWebView2NewWindowRequestedEventHandler*,
                                                            EventRegistrationToken*) = 0;
};

struct __declspec(uuid("4d00c0d1-9434-4eb6-8078-8697a560334f")) ICoreWebView2Controller : IUnknown {
    AETHER_SLOT(get_IsVisible);
    virtual HRESULT STDMETHODCALLTYPE put_IsVisible(BOOL) = 0;
    AETHER_SLOT(get_Bounds);
    virtual HRESULT STDMETHODCALLTYPE put_Bounds(RECT) = 0;
    AETHER_SLOT(get_ZoomFactor);
    AETHER_SLOT(put_ZoomFactor);
    AETHER_SLOT(add_ZoomFactorChanged);
    AETHER_SLOT(remove_ZoomFactorChanged);
    AETHER_SLOT(SetBoundsAndZoomFactor);
    virtual HRESULT STDMETHODCALLTYPE MoveFocus(int reason) = 0;  // 0: programmatic
    AETHER_SLOT(add_MoveFocusRequested);
    AETHER_SLOT(remove_MoveFocusRequested);
    AETHER_SLOT(add_GotFocus);
    AETHER_SLOT(remove_GotFocus);
    AETHER_SLOT(add_LostFocus);
    AETHER_SLOT(remove_LostFocus);
    AETHER_SLOT(add_AcceleratorKeyPressed);
    AETHER_SLOT(remove_AcceleratorKeyPressed);
    AETHER_SLOT(get_ParentWindow);
    AETHER_SLOT(put_ParentWindow);
    virtual HRESULT STDMETHODCALLTYPE NotifyParentWindowPositionChanged() = 0;
    virtual HRESULT STDMETHODCALLTYPE Close() = 0;
    virtual HRESULT STDMETHODCALLTYPE get_CoreWebView2(ICoreWebView2**) = 0;
};

struct __declspec(uuid("c979903e-d4ca-4228-92eb-47ee3fa96eab")) ICoreWebView2Controller2 : ICoreWebView2Controller {
    AETHER_SLOT(get_DefaultBackgroundColor);
    virtual HRESULT STDMETHODCALLTYPE put_DefaultBackgroundColor(COREWEBVIEW2_COLOR) = 0;
};

// Exported by WebView2Loader.dll.
using CreateCoreWebView2EnvironmentFn = HRESULT(STDAPICALLTYPE*)(
    PCWSTR browserExecutableFolder, PCWSTR userDataFolder, IUnknown* environmentOptions,
    ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler* handler);

#undef AETHER_SLOT

#ifdef __MINGW32__
// MinGW reads __declspec(uuid) but needs these to answer __uuidof (used only by test builds made with MinGW).
__CRT_UUID_DECL(ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, 0x4e8a3389, 0xc9d8, 0x4bd2, 0xb6, 0xb5, 0x12, 0x4f, 0xee, 0x6c, 0xc1, 0x4d)
__CRT_UUID_DECL(ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, 0x6c4819f3, 0xc9b7, 0x4260, 0x81, 0x27, 0xc9, 0xf5, 0xbd, 0xe7, 0xf6, 0x8c)
__CRT_UUID_DECL(ICoreWebView2NewWindowRequestedEventHandler, 0xd4c185fe, 0xc81c, 0x4989, 0x97, 0xaf, 0x2d, 0x3f, 0xa7, 0xab, 0x56, 0x51)
__CRT_UUID_DECL(ICoreWebView2NavigationStartingEventHandler, 0x9adbe429, 0xf36d, 0x432b, 0x9d, 0xdc, 0xf8, 0x88, 0x1f, 0xbd, 0x76, 0xe3)
__CRT_UUID_DECL(ICoreWebView2ProcessFailedEventHandler, 0x79e0aea4, 0x990b, 0x42d9, 0xaa, 0x1d, 0x0f, 0xcc, 0x2e, 0x5b, 0xc7, 0xf1)
__CRT_UUID_DECL(ICoreWebView2Controller, 0x4d00c0d1, 0x9434, 0x4eb6, 0x80, 0x78, 0x86, 0x97, 0xa5, 0x60, 0x33, 0x4f)
__CRT_UUID_DECL(ICoreWebView2Controller2, 0xc979903e, 0xd4ca, 0x4228, 0x92, 0xeb, 0x47, 0xee, 0x3f, 0xa9, 0x6e, 0xab)
#endif
