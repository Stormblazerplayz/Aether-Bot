// Tests Aether's own PC backend (src/orbit_pc_win.cpp) against a pretend orbitvm, under wine in the cloud: a named pipe
// that answers like orbitvm's control pipe, a shared screen with a known picture, and a log of every input it was told
// to send. The same program plays both parts: `orbit_pc_test.exe --fake-vm <name> <folder>` is the pretend machine, which
// the backend starts itself (so the hidden start, the wait for the screen and the idle stop are the real code).
// Nothing here touches a real mouse or keyboard.
#include <windows.h>
#include <objbase.h>
#include <wincodec.h>

#include <chrono>
#include <cstdlib>
#include <functional>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>
#include <vector>

#include "computer.h"
#include "json.h"
#include "orbit_pc.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

static int g_checks = 0, g_failed = 0;
#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static bool has(const std::string& t, const std::string& p) { return t.find(p) != std::string::npos; }

// ---------------------------------------------------------------- the pretend machine

static int fake_vm(const std::string& name, const fs::path& root) {
    const fs::path run = root / "run" / name;
    fs::create_directories(run);
    const std::string map_name = "Local\\orbitpc-" + name + "-screen";
    const DWORD W = 1280, H = 800, STRIDE = W * 4;
    HANDLE map = CreateFileMappingW(INVALID_HANDLE_VALUE, nullptr, PAGE_READWRITE, 0, 0x10000 + STRIDE * H, widen(map_name).c_str());
    if (!map) return 11;
    unsigned char* base = static_cast<unsigned char*>(MapViewOfFile(map, FILE_MAP_WRITE, 0, 0, 0));
    if (!base) return 12;
    auto u32 = [&](size_t off, unsigned v) { std::memcpy(base + off, &v, 4); };
    u32(0, 0x5342524F);
    u32(4, 1);
    u32(8, W);
    u32(12, H);
    u32(16, STRIDE);
    u32(20, 1);
    u32(32, 2);
    // left half red, right half blue, a white stripe across the top 10 rows (B,G,R,X)
    for (DWORD y = 0; y < H; ++y) {
        for (DWORD x = 0; x < W; ++x) {
            unsigned char* p = base + 0x10000 + y * STRIDE + x * 4;
            const bool top = y < 10;
            p[0] = top ? 255 : (x < W / 2 ? 0 : 255);
            p[1] = top ? 255 : 0;
            p[2] = top ? 255 : (x < W / 2 ? 255 : 0);
            p[3] = 0;
        }
    }
    const std::wstring pipe_name = widen("\\\\.\\pipe\\orbitpc-" + name);
    HANDLE pipe = CreateNamedPipeW(pipe_name.c_str(), PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT, PIPE_UNLIMITED_INSTANCES,
                                   65536, 65536, 0, nullptr);
    if (pipe == INVALID_HANDLE_VALUE) return 13;
    std::ofstream log(run / "events.log", std::ios::app);
    log << "boot\n" << std::flush;
    for (;;) {
        if (!ConnectNamedPipe(pipe, nullptr) && GetLastError() != ERROR_PIPE_CONNECTED) continue;
        std::string line;
        char ch;
        DWORD n = 0;
        while (ReadFile(pipe, &ch, 1, &n, nullptr) && n == 1 && ch != '\n') line += ch;
        Json req, reply = Json::object();
        bool quit = false;
        if (!Json::parse(line, req) || !req.is_object()) {
            reply.set("ok", false);
            reply.set("error", "bad json");
        } else {
            const std::string op = req.get_str("op");
            if (const Json* id = req.find("id")) reply.set("id", *id);
            Json copy = req;
            copy.erase("id");
            if (op != "status") log << copy.dump() << "\n" << std::flush;
            if (op == "status") {
                reply.set("ok", true);
                reply.set("name", name);
                reply.set("state", "running");
                Json screen = Json::object();
                screen.set("w", static_cast<int>(W));
                screen.set("h", static_cast<int>(H));
                screen.set("shm", map_name);
                reply.set("screen", std::move(screen));
                Json guest = Json::object();
                guest.set("connected", true);
                reply.set("guest", std::move(guest));
            } else if (op == "power.stop") {
                reply.set("ok", true);
                quit = true;
            } else if (op == "input.type" && has(req.get_str("text"), "\xC3")) {
                reply.set("ok", false);
                reply.set("error", "these characters cannot be typed on the US keyboard");
            } else if (op == "screen.wait" || op.rfind("input.", 0) == 0 || op == "clipboard.set") {
                reply.set("ok", true);
            } else {
                reply.set("ok", false);
                reply.set("error", "unknown op " + op);
            }
        }
        const std::string out = reply.dump() + "\n";
        DWORD wrote = 0;
        WriteFile(pipe, out.data(), static_cast<DWORD>(out.size()), &wrote, nullptr);
        FlushFileBuffers(pipe);
        DisconnectNamedPipe(pipe);
        if (quit) {
            log << "exit\n" << std::flush;
            return 0;
        }
    }
}

// ---------------------------------------------------------------- the test

static std::string read_log(const fs::path& root, const std::string& name) {
    std::ifstream f(root / "run" / name / "events.log");
    return std::string((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
}

static int count(const std::string& hay, const std::string& needle) {
    int n = 0;
    for (size_t at = hay.find(needle); at != std::string::npos; at = hay.find(needle, at + 1)) ++n;
    return n;
}

static bool wait_for(const std::function<bool()>& ok, int ms) {
    for (int t = 0; t < ms; t += 100) {
        if (ok()) return true;
        Sleep(100);
    }
    return ok();
}

// The colour (r,g,b) of a pixel of a JPEG, decoded with Windows' own decoder.
static bool jpeg_pixel(const std::string& jpeg, int x, int y, int rgb[3], int* w = nullptr, int* h = nullptr) {
    IWICImagingFactory* f = nullptr;
    if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f)))) return false;
    IWICStream* st = nullptr;
    IWICBitmapDecoder* dec = nullptr;
    IWICBitmapFrameDecode* fr = nullptr;
    IWICFormatConverter* conv = nullptr;
    bool ok = false;
    if (SUCCEEDED(f->CreateStream(&st)) && SUCCEEDED(st->InitializeFromMemory(reinterpret_cast<BYTE*>(const_cast<char*>(jpeg.data())), static_cast<DWORD>(jpeg.size()))) &&
        SUCCEEDED(f->CreateDecoderFromStream(st, nullptr, WICDecodeMetadataCacheOnDemand, &dec)) && SUCCEEDED(dec->GetFrame(0, &fr)) &&
        SUCCEEDED(f->CreateFormatConverter(&conv)) &&
        SUCCEEDED(conv->Initialize(fr, GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom))) {
        UINT fw = 0, fh = 0;
        conv->GetSize(&fw, &fh);
        if (w) *w = static_cast<int>(fw);
        if (h) *h = static_cast<int>(fh);
        BYTE px[4];
        WICRect r{x, y, 1, 1};
        if (SUCCEEDED(conv->CopyPixels(&r, 4, 4, px))) {
            rgb[0] = px[2];
            rgb[1] = px[1];
            rgb[2] = px[0];
            ok = true;
        }
    }
    if (conv) conv->Release();
    if (fr) fr->Release();
    if (dec) dec->Release();
    if (st) st->Release();
    f->Release();
    return ok;
}

static bool close_to(int a, int b) { return std::abs(a - b) <= 24; }

static fs::path make_root(const std::string& tag) {
    const fs::path root = fs::temp_directory_path() / ("aether_orbit_" + tag + "_" + new_id().substr(0, 6));
    fs::create_directories(root / "out");
    fs::create_directories(root / "guest" / "lite-0.2");
    for (const char* f : {"out/orbitvm.dll", "guest/lite-0.2/vmlinuz", "guest/lite-0.2/starx-lite.sqfs"}) std::ofstream(root / f) << "x";
    return root;
}

static OrbitPcSettings settings_for(const fs::path& root, const std::string& name, const std::string& mode) {
    wchar_t self[MAX_PATH];
    GetModuleFileNameW(nullptr, self, MAX_PATH);
    OrbitPcSettings s;
    s.root = root;
    s.dotnet = self;
    s.name = name;
    s.launch_args = mode;
    s.boot_timeout_s = 20;
    s.idle_stop_s = 6;
    s.check_games = false;
    return s;
}

int main(int argc, char** argv) {
    if (argc >= 4 && std::string(argv[1]) == "--fake-vm") return fake_vm(argv[2], fs::path(widen(argv[3])));
    if (argc >= 3 && std::string(argv[1]) == "--sleep") {
        Sleep(static_cast<DWORD>(std::atoi(argv[2])) * 1000);
        return 0;
    }
    if (argc >= 3 && std::string(argv[1]) == "--exit") return std::atoi(argv[2]);
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);

    // ---- a normal run: start, look, act, stop
    {
        const std::string name = "aethertest" + std::to_string(GetCurrentProcessId());
        const fs::path root = make_root("main");
        const OrbitPcSettings s = settings_for(root, name, "--fake-vm " + name + " \"" + root.string() + "\"");
        auto b = make_orbit_backend(s);
        CHECK(b && b->target() == "aether" && b->sandboxed());
        Json info = b->info();
        CHECK(info.at("installed").boolean() && info.get_str("state") == "off");  // nothing starts until an action

        int w = 0, h = 0;
        CHECK(b->screen_size(w, h) && w == 1280 && h == 800);  // starts the machine on the first action
        CHECK(fs::exists(root / "aetherpc.json"));
        Json cfg;
        CHECK(Json::parse([&] { std::string t; read_file(root / "aetherpc.json", t); return t; }(), cfg) && cfg.get_str("name") == name);
        CHECK(count(read_log(root, name), "boot") == 1);

        std::string jpeg, error;
        CHECK(b->capture(0, 0, 1280, 800, 1280, 800, jpeg, error) && jpeg.size() > 300 && static_cast<unsigned char>(jpeg[0]) == 0xFF &&
              static_cast<unsigned char>(jpeg[1]) == 0xD8);
        int px[3] = {0, 0, 0}, pw = 0, ph = 0;
        CHECK(jpeg_pixel(jpeg, 100, 300, px, &pw, &ph) && pw == 1280 && ph == 800 && close_to(px[0], 255) && close_to(px[1], 0) && close_to(px[2], 0));  // left: red
        CHECK(jpeg_pixel(jpeg, 1100, 300, px) && close_to(px[0], 0) && close_to(px[1], 0) && close_to(px[2], 255));                                          // right: blue
        CHECK(jpeg_pixel(jpeg, 640, 3, px) && close_to(px[0], 255) && close_to(px[1], 255) && close_to(px[2], 255));                                         // the white stripe
        CHECK(has(read_log(root, name), "\"op\":\"screen.wait\""));  // waited for the picture to settle first
        // a zoomed region comes out at the size asked, from the right place (the red/blue edge is at x 640)
        CHECK(b->capture(620, 100, 660, 140, 320, 320, jpeg, error));
        CHECK(jpeg_pixel(jpeg, 10, 160, px, &pw, &ph) && pw == 320 && ph == 320 && close_to(px[0], 255) && close_to(px[2], 0));  // x 620: red
        CHECK(jpeg_pixel(jpeg, 100, 160, px) && close_to(px[0], 255) && close_to(px[2], 0));                                      // x 632: red
        CHECK(jpeg_pixel(jpeg, 190, 160, px) && close_to(px[0], 0) && close_to(px[2], 255));                                      // x 643: blue
        CHECK(jpeg_pixel(jpeg, 310, 160, px) && close_to(px[0], 0) && close_to(px[2], 255));                                      // x 658: blue
        CHECK(!b->capture(0, 0, 100, 100, 0, 0, jpeg, error) && !error.empty());

        // input, as orbitvm is told it
        CHECK(b->move(10, 20));
        int cx = 0, cy = 0;
        CHECK(b->cursor(cx, cy) && cx == 10 && cy == 20);
        CHECK(b->click(5, 6, 'r', 2, {}));
        CHECK(!b->click(5, 6, 'l', 1, {0x11}) && has(b->last_error(), "not supported on Aether's PC"));
        CHECK(b->last_error().empty());  // read once
        CHECK(b->scroll(100, 120, 'u', 3, {}) && b->scroll(100, 120, 'r', 2, {}));
        CHECK(b->type_text("hello world"));
        CHECK(b->type_text("h\xC3\xA9llo"));  // no key for it: the clipboard
        CHECK(b->key({0x11, 'S'}, 2));
        CHECK(b->key({0x12, 0x73}, 1));
        CHECK(b->hold_key({0x0D}, 0.5));
        CHECK(!b->hold_key({0x0D}, 3.0) && has(b->last_error(), "more than a second"));
        CHECK(!b->key({0x7C}, 1) && has(b->last_error(), "no key"));
        CHECK(b->drag(10, 10, 110, 60, {}));
        CHECK(b->button('l', true) && b->button('l', false));
        b->release_all();
        const std::string log = read_log(root, name);
        CHECK(has(log, "{\"op\":\"input.move\",\"x\":10,\"y\":20}"));
        CHECK(has(log, "{\"op\":\"input.click\",\"x\":5,\"y\":6,\"button\":\"right\",\"count\":2}"));
        CHECK(has(log, "{\"op\":\"input.scroll\",\"x\":100,\"y\":120,\"dy\":-3,\"dx\":0}"));
        CHECK(has(log, "{\"op\":\"input.scroll\",\"x\":100,\"y\":120,\"dy\":0,\"dx\":2}"));
        CHECK(has(log, "{\"op\":\"input.type\",\"text\":\"hello world\"}"));
        CHECK(has(log, "{\"op\":\"clipboard.set\",\"text\":\"h\xC3\xA9llo\"}"));
        CHECK(count(log, "\"keys\":\"ctrl+s\"") == 2 && count(log, "\"keys\":\"ctrl+v\"") == 1 && count(log, "\"keys\":\"alt+F4\"") == 1);
        CHECK(count(log, "\"keys\":\"Return\"") == 1);                       // the half-second hold is one press
        CHECK(!has(log, "\"keys\":\"ctrl+\"") && count(log, "input.click") == 1);  // the refused modifier click never left
        CHECK(has(log, "{\"op\":\"input.move\",\"x\":110,\"y\":60}"));       // the drag ends where it should
        CHECK(count(log, "input.down") == 2 && count(log, "input.up") == 2 + 3);  // drag + button, then release_all's three
        // the first press of the drag comes after its start point and before its end
        CHECK(log.find("{\"op\":\"input.move\",\"x\":10,\"y\":10}") < log.find("input.down") && log.find("input.down") < log.find("{\"op\":\"input.move\",\"x\":110,\"y\":60}"));

        // the buttons on the page
        CHECK(b->pc_action("bogus") != "");
        CHECK(b->info().get_str("state") == "running" && b->info().at("guest").boolean());
        CHECK(b->pc_action("stop").empty());
        CHECK(wait_for([&] { return has(read_log(root, name), "exit"); }, 5000));
        CHECK(wait_for([&] { return b->info().get_str("state") == "off"; }, 8000));
        CHECK(b->pc_action("stop").empty());  // already off: nothing to do, no error

        // it starts again on the next action
        CHECK(b->screen_size(w, h) && w == 1280);
        CHECK(count(read_log(root, name), "boot") == 2);
        // ... and shuts itself down when idle (this setting is 6 s; the check runs every 5 s)
        CHECK(wait_for([&] { return count(read_log(root, name), "power.stop") >= 2; }, 20000));
        CHECK(wait_for([&] { return b->info().get_str("state") == "off"; }, 8000));
        b.reset();
        std::error_code ec;
        fs::remove_all(root, ec);
    }

    // ---- Aether stops the machine it started when it closes
    {
        const std::string name = "aetherclose" + std::to_string(GetCurrentProcessId());
        const fs::path root = make_root("close");
        const OrbitPcSettings s = settings_for(root, name, "--fake-vm " + name + " \"" + root.string() + "\"");
        auto b = make_orbit_backend(s);
        int w, h;
        CHECK(b->screen_size(w, h));
        b.reset();
        CHECK(has(read_log(root, name), "exit"));
        std::error_code ec;
        fs::remove_all(root, ec);
    }

    // ---- a machine that is already running is used and left running
    {
        const std::string name = "aetherown" + std::to_string(GetCurrentProcessId());
        const fs::path root = make_root("own");
        STARTUPINFOW si{};
        si.cb = sizeof si;
        PROCESS_INFORMATION pi{};
        wchar_t self[MAX_PATH];
        GetModuleFileNameW(nullptr, self, MAX_PATH);
        std::wstring cmd = L"\"" + std::wstring(self) + L"\" --fake-vm " + widen(name) + L" \"" + root.wstring() + L"\"";
        CHECK(CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi));
        OrbitPcSettings s = settings_for(root, name, "--exit 9");  // would fail if it tried to start its own
        auto b = make_orbit_backend(s);
        int w = 0, h = 0;
        CHECK(wait_for([&] { return b->info().get_str("state") == "running"; }, 10000));
        CHECK(b->screen_size(w, h) && w == 1280);
        CHECK(count(read_log(root, name), "boot") == 1);
        b.reset();
        CHECK(!has(read_log(root, name), "exit"));  // not ours: left alone
        CHECK(WaitForSingleObject(pi.hProcess, 0) == WAIT_TIMEOUT);
        TerminateProcess(pi.hProcess, 0);
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
        std::error_code ec;
        fs::remove_all(root, ec);
    }

    // ---- things that go wrong are said in words
    {
        // not installed
        OrbitPcSettings none;
        none.name = "aethernone" + std::to_string(GetCurrentProcessId());
        auto b = make_orbit_backend(none);
        int w, h;
        CHECK(b->info().get_str("state") == "missing" && has(b->info().get_str("why"), "OrbitPC"));
        CHECK(!b->screen_size(w, h) && has(b->last_error(), "OrbitPC"));
        // a start that dies at once
        const fs::path root = make_root("die");
        OrbitPcSettings s = settings_for(root, "aetherdie" + std::to_string(GetCurrentProcessId()), "--exit 3");
        auto d = make_orbit_backend(s);
        CHECK(!d->screen_size(w, h));
        const std::string why = d->last_error();
        CHECK(has(why, "stopped while starting") && has(why, "code 3") && has(why, "orbitvm.log"));
        // a start that never opens the pipe
        s.name = "aetherslow" + std::to_string(GetCurrentProcessId());
        s.launch_args = "--sleep 7";
        s.boot_timeout_s = 3;
        auto sl = make_orbit_backend(s);
        const auto t0 = std::chrono::steady_clock::now();
        CHECK(!sl->screen_size(w, h) && has(sl->last_error(), "did not come up in 3 seconds"));
        const auto took = std::chrono::duration_cast<std::chrono::seconds>(std::chrono::steady_clock::now() - t0).count();
        CHECK(took >= 3 && took <= 6);
        CHECK(!sl->capture(0, 0, 10, 10, 10, 10, *new std::string, *new std::string));
        // Storm's game is running: it never starts
        const fs::path groot = make_root("game");
        wchar_t self[MAX_PATH];
        GetModuleFileNameW(nullptr, self, MAX_PATH);
        const fs::path fake_game = groot / "EuroTrucks2.exe";
        fs::copy_file(self, fake_game, fs::copy_options::overwrite_existing);
        STARTUPINFOW si{};
        si.cb = sizeof si;
        PROCESS_INFORMATION pi{};
        std::wstring cmd = L"\"" + fake_game.wstring() + L"\" --sleep 12";
        CHECK(CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &si, &pi));
        Sleep(800);
        OrbitPcSettings g = settings_for(groot, "aethergame" + std::to_string(GetCurrentProcessId()), "--exit 0");
        g.check_games = true;
        auto gb = make_orbit_backend(g);
        CHECK(!gb->screen_size(w, h));
        const std::string gwhy = gb->last_error();
        CHECK(has(gwhy, "Storm's games") && has(gwhy, "EuroTrucks2.exe"));
        CHECK(has(gb->info().get_str("why"), "EuroTrucks2.exe"));
        CHECK(!fs::exists(groot / "aetherpc.json"));  // it did not even set up
        TerminateProcess(pi.hProcess, 0);
        CloseHandle(pi.hProcess);
        CloseHandle(pi.hThread);
    }

    // ---- finding the folder
    {
        const fs::path data = fs::temp_directory_path() / ("aether_find_" + new_id().substr(0, 6));
        fs::create_directories(data);
        write_file_atomic(data / "aether-pc.json", "{\"root\":\"C:\\\\somewhere\\\\OrbitPC\",\"name\":\"mine\",\"idle_stop_s\":90}");
        const OrbitPcSettings f = orbit_pc_find(data);
        CHECK(f.root == fs::path(L"C:\\somewhere\\OrbitPC") && f.name == "mine" && f.idle_stop_s == 90);
        std::error_code ec;
        fs::remove_all(data, ec);
    }

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed == 0 ? 0 : 1;
}
