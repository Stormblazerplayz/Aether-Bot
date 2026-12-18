// Prints what Windows says about Aether's window, from outside the process: its handle, its owner process, its class.
// Used by tests/core_swap_check.py to prove that the window is the same one before and after a core swap.
//   aether_hwnd_probe.exe  ->  hwnd=<number> pid=<number> alive=1
#include <windows.h>

#include <cstdio>

int main() {
    HWND w = FindWindowW(L"AetherWindow", nullptr);
    DWORD pid = 0;
    if (w) GetWindowThreadProcessId(w, &pid);
    wchar_t cls[64] = L"";
    if (w) GetClassNameW(w, cls, 64);
    printf("hwnd=%lld pid=%lu alive=%d class=%ls\n", static_cast<long long>(reinterpret_cast<intptr_t>(w)),
           static_cast<unsigned long>(pid), (w && IsWindow(w)) ? 1 : 0, cls);
    return w ? 0 : 1;
}
