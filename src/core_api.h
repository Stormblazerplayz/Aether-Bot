// The line between the two halves of Aether.
//
//   Aether.exe       the host: a small program that owns the window and the browser view (WebView2). It rarely changes.
//   Aether.core.dll  the core: the server, chats, tools, models and the page. This is what an update replaces.
//
// The host loads a core, shows the core's address in its window, and can later swap the core for a newer one while the
// window, the browser view and the process stay. The page keeps its draft, scroll and panes because it is never closed:
// the new core keeps the same port and the same session token, so the open page simply carries on.
//
// Only plain C types cross this line (no std::string, no exceptions): the host and each core have their own runtime.
#pragma once

#include <stdint.h>
#include <stddef.h>

// Raise when the structs or functions below change in a way an older host or core cannot cope with.
#define AETHER_CORE_ABI 1

#ifdef __cplusplus
extern "C" {
#endif

// What the core can ask of the host. ctx is passed back to every call.
struct AetherHost {
    void* ctx;
    // Ask the host to swap to the core file (a bare file name inside <data>\core\). Safe from any thread.
    void (*request_swap)(void* ctx, const wchar_t* file);
};

struct AetherCoreStart {
    uint32_t size;               // sizeof(AetherCoreStart)
    uint32_t abi;                // AETHER_CORE_ABI
    const wchar_t* data_dir;     // chats, bots, key
    const wchar_t* exe_dir;      // where Aether.exe is (the Preview Lab is looked for near it)
    const wchar_t* model;        // a GGUF file to run instead of Claude, or empty
    int stream;                  // read the model's weights from disk as needed
    const char* token;           // the session token of the page that is open; empty on the first start
    struct AetherHost host;
};

struct AetherCoreResult {
    char url[160];               // http://127.0.0.1:port/
    char token[80];              // the session token in use (give it back on the next start)
    char build[64];              // the core's build id
    char assets_id[24];          // changes whenever the page's files change: the host reloads the page only then
    char error[512];             // why start failed
};

typedef uint32_t (*AetherCoreAbiFn)(void);
typedef int (*AetherCoreStartFn)(const struct AetherCoreStart*, struct AetherCoreResult*);  // 1 = running
typedef int (*AetherCoreBusyFn)(void);   // replies being written right now
typedef void (*AetherCoreStopFn)(void);  // stops the server and every thread; the core can be started again after

#ifdef __cplusplus
}
#endif
