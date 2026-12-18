// Aether.core.dll: everything except the window. See core_api.h.
#include "core_api.h"

#include <windows.h>

#include <cstdio>
#include <cstring>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <string>

#include "app.h"
#include "local_engine.h"
#include "upstream.h"
#include "util.h"
#include "whats_new.h"

#include "../res/resource.h"

#ifndef AETHER_CORE_ID
#define AETHER_CORE_ID ::aether::whats_new::kBuild
#endif

namespace fs = std::filesystem;
using namespace aether;

namespace {

App* g_app = nullptr;  // the running core's app; null while stopped

HMODULE this_module() {
    HMODULE module = nullptr;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                       reinterpret_cast<LPCWSTR>(&this_module), &module);
    return module;
}

std::string resource(int id) {
    HMODULE module = this_module();
    HRSRC found = FindResourceW(module, MAKEINTRESOURCEW(id), RT_RCDATA);
    HGLOBAL loaded = found ? LoadResource(module, found) : nullptr;
    const void* data = loaded ? LockResource(loaded) : nullptr;
    if (!data) throw std::runtime_error("a built-in file is missing from the core");
    return std::string(static_cast<const char*>(data), SizeofResource(module, found));
}

// A short id that changes whenever any of the page's files change (FNV-1a over all of them).
std::string assets_id(const Assets& a) {
    unsigned long long h = 1469598103934665603ULL;
    for (const std::string* s : {&a.index_html, &a.styles_css, &a.app_js, &a.lib_js, &a.lightning, &a.orb_js, &a.look_js}) {
        for (unsigned char c : *s) {
            h ^= c;
            h *= 1099511628211ULL;
        }
        h ^= 0xff;
        h *= 1099511628211ULL;
    }
    char text[24];
    snprintf(text, sizeof text, "%016llx", h);
    return text;
}

void put(char* out, size_t cap, const std::string& text) {
    if (!cap) return;
    size_t n = text.size() < cap - 1 ? text.size() : cap - 1;
    memcpy(out, text.data(), n);
    out[n] = 0;
}

// The Preview Lab: AETHER_LAB, else a "lab" folder beside the exe (or up to 3 folders above it), else one in the data folder.
fs::path lab_dir(const fs::path& exe_dir, const fs::path& data) {
    std::string lab = env_var(L"AETHER_LAB");
    std::error_code ec;
    fs::path dir = !lab.empty() ? fs::path(widen(lab)) : exe_dir / "lab";
    if (lab.empty() && !fs::is_directory(dir, ec)) {
        fs::path up = exe_dir;
        bool found = false;
        for (int i = 0; i < 3 && !found; i++) {
            up = up.parent_path();
            if (up.empty()) break;
            if (fs::is_directory(up / "lab", ec)) {
                dir = up / "lab";
                found = true;
            }
        }
        if (!found) dir = data / "lab";
    }
    return dir;
}

}  // namespace

#define AETHER_EXPORT extern "C" __declspec(dllexport)

AETHER_EXPORT uint32_t aether_core_abi() { return AETHER_CORE_ABI; }

AETHER_EXPORT int aether_core_start(const AetherCoreStart* in, AetherCoreResult* out) {
    if (!in || !out || in->size < sizeof(AetherCoreStart) || in->abi != AETHER_CORE_ABI) {
        if (out) put(out->error, sizeof out->error, "The core and the host do not speak the same version.");
        return 0;
    }
    memset(out, 0, sizeof *out);
    put(out->build, sizeof out->build, AETHER_CORE_ID);
    if (g_app) {
        put(out->error, sizeof out->error, "This core is already running.");
        return 0;
    }
    App* app = nullptr;
    try {
#ifdef AETHER_TEST_FAIL_START
        throw std::runtime_error("this test core is built to refuse to start");
#endif
        const fs::path data = fs::absolute(fs::path(in->data_dir));
        Assets assets{resource(IDR_INDEX),     resource(IDR_STYLES),    resource(IDR_APPJS),
                      resource(IDR_LIBJS),     resource(IDR_LIGHTNING), resource(IDR_ORBJS),
                      resource(IDR_SOUNDPACK), resource(IDR_LOOKJS)};
        put(out->assets_id, sizeof out->assets_id, assets_id(assets));
        ApiEndpoint endpoint;
        std::string base = env_var(L"AETHER_API_BASE");  // a stand-in API on this PC, for tests
        if (!base.empty()) {
            // Never fall back to the real API when a stand-in was asked for.
            auto local = parse_loopback_base(base);
            if (!local) throw std::runtime_error("AETHER_API_BASE must be an http://127.0.0.1 address");
            endpoint = *local;
        }
        Upstream upstream(endpoint);
        if (in->model && in->model[0]) {
            auto engine = std::make_shared<LocalEngine>();
            std::string model_error;
            if (!engine->load(narrow(in->model), in->stream != 0, model_error)) {
                throw std::runtime_error("The model could not be opened: " + model_error);
            }
            upstream.use_local(engine);
        }
        app = new App(data, std::move(assets), upstream);
        if (in->token && in->token[0]) app->set_token(in->token);
        app->set_core_id(AETHER_CORE_ID);
        app->set_lab_dir(lab_dir(fs::path(in->exe_dir), data));
        if (in->host.request_swap) {
            AetherHost host = in->host;
            app->set_swap_handler([host](const std::string& file) { host.request_swap(host.ctx, widen(file).c_str()); });
        }
        std::string error;
        if (!app->start(error)) throw std::runtime_error(error);
        put(out->url, sizeof out->url, app->url());
        put(out->token, sizeof out->token, app->token());
        g_app = app;
        return 1;
    } catch (const std::exception& e) {
        put(out->error, sizeof out->error, e.what());
    } catch (...) {
        put(out->error, sizeof out->error, "The core stopped with an unknown error.");
    }
    delete app;
    return 0;
}

AETHER_EXPORT int aether_core_busy() { return g_app ? static_cast<int>(g_app->busy()) : 0; }

// Stops the server and every thread the app started (the destructor joins them), so the process holds nothing of this
// core but its code. The host keeps the file loaded: a leftover thread could still be running inside it.
AETHER_EXPORT void aether_core_stop() {
    App* app = g_app;
    g_app = nullptr;
    if (!app) return;
    try {
        app->stop();
        delete app;
    } catch (...) {
    }
}
