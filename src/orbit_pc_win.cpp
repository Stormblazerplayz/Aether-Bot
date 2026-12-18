// Aether's own PC on Windows: the link to orbitvm (named pipe + shared screen), starting and stopping the hidden
// machine, and the backend that turns the computer tool's actions into orbitvm's. See orbit_pc.h.
#include "orbit_pc.h"

#ifdef _WIN32

#include <windows.h>
#include <tlhelp32.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <thread>

#include "pc.h"
#include "util.h"

namespace aether {

namespace fs = std::filesystem;

namespace {

constexpr unsigned kScreenMagic = 0x5342524F;  // "ORBS"
constexpr size_t kScreenHeader = 0x10000;

std::string env(const char* name) {
    wchar_t buf[2048];
    const DWORD n = GetEnvironmentVariableW(widen(name).c_str(), buf, 2048);
    return (n > 0 && n < 2048) ? narrow(std::wstring_view(buf, n)) : std::string();
}

bool file_exists(const fs::path& p) {
    std::error_code ec;
    return fs::exists(p, ec);
}

std::vector<std::string> process_names() {
    std::vector<std::string> out;
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return out;
    PROCESSENTRY32W e{};
    e.dwSize = sizeof e;
    for (BOOL ok = Process32FirstW(snap, &e); ok; ok = Process32NextW(snap, &e)) out.push_back(narrow(e.szExeFile));
    CloseHandle(snap);
    return out;
}

// One request to orbitvm on its named pipe: a JSON line out, a JSON line back. A new connection each time (orbitvm
// serves many at once), so a hung request never blocks the next.
class OrbitLink {
public:
    explicit OrbitLink(std::string name) : pipe_(widen("\\\\.\\pipe\\orbitpc-" + name)) {}

    // missing is set when no machine is listening on the pipe at all.
    bool request(Json req, Json& reply, int timeout_ms, std::string& error, bool* missing = nullptr) {
        if (missing) *missing = false;
        req.set("id", static_cast<long long>(++id_));
        const std::string line = req.dump() + "\n";
        HANDLE h = INVALID_HANDLE_VALUE;
        const DWORD start = GetTickCount();
        for (;;) {
            h = CreateFileW(pipe_.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr);
            if (h != INVALID_HANDLE_VALUE) break;
            const DWORD e = GetLastError();
            if (e == ERROR_PIPE_BUSY && GetTickCount() - start < static_cast<DWORD>(timeout_ms)) {
                WaitNamedPipeW(pipe_.c_str(), 200);
                continue;
            }
            if (missing) *missing = e == ERROR_FILE_NOT_FOUND;
            error = e == ERROR_FILE_NOT_FOUND ? "Aether's PC is not running." : "Aether's PC did not answer (error " + std::to_string(e) + ").";
            return false;
        }
        struct Closer {
            HANDLE h;
            ~Closer() { CloseHandle(h); }
        } closer{h};
        DWORD wrote = 0;
        if (!WriteFile(h, line.data(), static_cast<DWORD>(line.size()), &wrote, nullptr) || wrote != line.size()) {
            error = "Aether's PC closed the connection.";
            return false;
        }
        std::string buf;
        for (;;) {
            DWORD avail = 0;
            if (!PeekNamedPipe(h, nullptr, 0, nullptr, &avail, nullptr)) {
                error = "Aether's PC closed the connection.";
                return false;
            }
            if (avail > 0) {
                char tmp[16384];
                DWORD n = 0;
                if (!ReadFile(h, tmp, std::min<DWORD>(avail, sizeof tmp), &n, nullptr) || n == 0) {
                    error = "Aether's PC closed the connection.";
                    return false;
                }
                buf.append(tmp, n);
                const size_t nl = buf.find('\n');
                if (nl != std::string::npos) {
                    std::string text = buf.substr(0, nl);
                    std::string perr;
                    if (!Json::parse(text, reply, &perr) || !reply.is_object()) {
                        error = "Aether's PC sent something that is not JSON.";
                        return false;
                    }
                    if (!reply.at("ok").boolean()) {
                        error = reply.get_str("error", "Aether's PC said no.");
                        return false;
                    }
                    return true;
                }
                continue;
            }
            if (GetTickCount() - start > static_cast<DWORD>(timeout_ms)) {
                error = "Aether's PC took too long to answer.";
                return false;
            }
            Sleep(4);
        }
    }

private:
    std::wstring pipe_;
    std::atomic<long long> id_{0};
};

Json op(const char* name) {
    Json j = Json::object();
    j.set("op", name);
    return j;
}

class OrbitBackend : public CuBackend {
public:
    explicit OrbitBackend(OrbitPcSettings s) : s_(std::move(s)), link_(s_.name) {
        last_use_ = std::chrono::steady_clock::now();
        idle_ = std::thread([this] { idle_main(); });
    }

    ~OrbitBackend() override {
        {
            std::lock_guard<std::mutex> g(idle_m_);
            quit_ = true;
        }
        idle_cv_.notify_all();
        if (idle_.joinable()) idle_.join();
        if (started_by_us_) stop_graceful(20);
        if (proc_) CloseHandle(proc_);
    }

    std::string target() const override { return "aether"; }
    bool sandboxed() const override { return true; }
    std::string last_error() override {
        std::lock_guard<std::mutex> g(err_m_);
        std::string e = std::move(err_);
        err_.clear();
        return e;
    }

    // Cached for 1.5 s: the page asks every 0.7 s.
    Json info() override {
        std::lock_guard<std::mutex> g(info_m_);
        const auto now = std::chrono::steady_clock::now();
        if (info_at_ != std::chrono::steady_clock::time_point() && now - info_at_ < std::chrono::milliseconds(1500)) return info_;
        info_ = compute_info();
        info_at_ = std::chrono::steady_clock::now();
        return info_;
    }

    Json compute_info() {
        Json j = Json::object();
        std::string why;
        const bool installed = check_install(why);
        j.set("installed", installed);
        std::string state = installed ? "off" : "missing";
        if (installed) {
            Json st;
            std::string e;
            if (link_.request(op("status"), st, 700, e)) {
                state = st.get_str("state", "running");
                j.set("guest", st.at("guest").at("connected").boolean());
            } else {
                const std::string game = orbit_running_game(process_names());
                if (!game.empty()) why = "One of Storm's games is running (" + game + "), so Aether's PC stays off until it closes.";
            }
        }
        j.set("state", state);
        j.set("why", why);
        j.set("idle_stop_s", s_.idle_stop_s);
        return j;
    }

    std::string pc_action(const std::string& action) override {
        touch();
        {
            std::lock_guard<std::mutex> g(info_m_);
            info_at_ = {};
        }
        if (action == "stop") {
            Json r;
            std::string e;
            bool missing = false;
            if (!link_.request(op("status"), r, 700, e, &missing)) return missing ? "" : e;
            Json stop = op("power.stop");
            stop.set("graceful", true);
            if (!link_.request(stop, r, 3000, e)) return e;
            return "";
        }
        if (action == "view") {
            if (!ensure()) return take_error();
            const fs::path exe = s_.root / "starxwin" / "StarxView.exe";
            if (!file_exists(exe)) return "The Starx viewer (OrbitPC\\starxwin\\StarxView.exe) is missing.";
            std::wstring cmd = L"\"" + exe.wstring() + L"\" " + widen(s_.name);
            STARTUPINFOW si{};
            si.cb = sizeof si;
            PROCESS_INFORMATION pi{};
            if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, 0, nullptr, exe.parent_path().c_str(), &si, &pi)) {
                return "The viewer would not start.";
            }
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
            return "";
        }
        return "Unknown PC action.";
    }

    bool screen_size(int& w, int& h) override {
        BusyScope busy(this);
        if (!ensure()) return false;
        Json st;
        std::string e;
        if (!link_.request(op("status"), st, 3000, e)) return fail(e);
        w = static_cast<int>(st.at("screen").at("w").integer());
        h = static_cast<int>(st.at("screen").at("h").integer());
        shm_name_ = st.at("screen").get_str("shm");
        if (w <= 0 || h <= 0) return fail("Aether's PC has no screen yet.");
        return true;
    }

    bool capture(int x0, int y0, int x1, int y1, int ow, int oh, std::string& jpeg, std::string& error) override {
        BusyScope busy(this);
        if (!ensure()) {
            error = take_error();
            return false;
        }
        Json r;
        std::string e;
        Json wait = op("screen.wait");  // let a half-drawn picture finish
        wait.set("quiet_ms", 250);
        wait.set("timeout_ms", 2500);
        link_.request(wait, r, 4000, e);
        const std::string name = shm_name_.empty() ? "Local\\orbitpc-" + s_.name + "-screen" : shm_name_;
        HANDLE map = OpenFileMappingW(FILE_MAP_READ, FALSE, widen(name).c_str());
        if (!map) {
            error = "Aether's PC screen could not be opened (error " + std::to_string(GetLastError()) + ").";
            return false;
        }
        const unsigned char* base = static_cast<const unsigned char*>(MapViewOfFile(map, FILE_MAP_READ, 0, 0, 0));
        bool ok = false;
        if (!base) {
            error = "Aether's PC screen could not be read.";
        } else {
            unsigned magic, width, height, stride, format;
            std::memcpy(&magic, base, 4);
            std::memcpy(&width, base + 8, 4);
            std::memcpy(&height, base + 12, 4);
            std::memcpy(&stride, base + 16, 4);
            std::memcpy(&format, base + 20, 4);
            if (magic != kScreenMagic || format != 1 || width == 0 || height == 0 || width > 8192 || height > 8192) {
                error = "Aether's PC screen is not ready yet.";
            } else {
                std::vector<unsigned char> bgr;
                if (!orbit_scale_bgrx(base + kScreenHeader, static_cast<int>(width), static_cast<int>(height), static_cast<int>(stride),
                                      x0, y0, std::min(x1, static_cast<int>(width)), std::min(y1, static_cast<int>(height)), ow, oh, bgr)) {
                    error = "The picture region does not fit Aether's PC screen.";
                } else {
                    int failed = 0;
                    jpeg = pc_encode_jpeg(bgr.data(), ow, oh, &failed);
                    ok = !jpeg.empty();
                    if (!ok) error = "the encoder failed at step " + std::to_string(failed);
                }
            }
            UnmapViewOfFile(base);
        }
        CloseHandle(map);
        return ok;
    }

    bool cursor(int& x, int& y) override {
        x = cx_;
        y = cy_;
        return true;
    }

    bool move(int x, int y) override {
        Json r = op("input.move");
        r.set("x", x);
        r.set("y", y);
        if (!send(r, 3000)) return false;
        cx_ = x;
        cy_ = y;
        return true;
    }

    bool click(int x, int y, char b, int clicks, const std::vector<unsigned short>& mods) override {
        if (!mods.empty()) return fail("Holding a key while clicking is not supported on Aether's PC yet. Click without it.");
        Json r = op("input.click");
        r.set("x", x);
        r.set("y", y);
        r.set("button", b == 'r' ? "right" : b == 'm' ? "middle" : "left");
        r.set("count", clicks);
        if (!send(r, 4000)) return false;
        cx_ = x;
        cy_ = y;
        return true;
    }

    bool button(char which, bool down) override {
        Json r = op(down ? "input.down" : "input.up");
        r.set("button", which == 'r' ? "right" : which == 'm' ? "middle" : "left");
        return send(r, 3000);
    }

    bool drag(int x0, int y0, int x1, int y1, const std::vector<unsigned short>& mods) override {
        if (!mods.empty()) return fail("Holding a key while dragging is not supported on Aether's PC yet.");
        if (!move(x0, y0)) return false;
        Sleep(60);
        if (!button('l', true)) return false;
        bool ok = true;
        for (int i = 1; i <= 5 && ok && !(stopped && stopped()); ++i) {
            Sleep(40);
            ok = move(x0 + (x1 - x0) * i / 5, y0 + (y1 - y0) * i / 5);
        }
        Sleep(60);
        const bool up = button('l', false);  // always let go
        return ok && up;
    }

    bool scroll(int x, int y, char dir, int amount, const std::vector<unsigned short>& mods) override {
        if (!mods.empty()) return fail("Holding a key while scrolling is not supported on Aether's PC yet.");
        Json r = op("input.scroll");
        r.set("x", x);
        r.set("y", y);
        r.set("dy", dir == 'u' ? -amount : dir == 'd' ? amount : 0);
        r.set("dx", dir == 'l' ? -amount : dir == 'r' ? amount : 0);
        if (!send(r, 4000)) return false;
        cx_ = x;
        cy_ = y;
        return true;
    }

    bool type_text(const std::string& text) override {
        const int wait = 5000 + static_cast<int>(text.size()) * 30;
        if (orbit_typable(text)) {
            Json r = op("input.type");
            r.set("text", text);
            return send(r, wait);
        }
        // Characters the machine's keyboard has no key for (accents, emoji ...): through the clipboard.
        Json c = op("clipboard.set");
        c.set("text", text);
        if (!send(c, 8000)) return false;
        Json k = op("input.key");
        k.set("keys", "ctrl+v");
        return send(k, 3000);
    }

    bool key(const std::vector<unsigned short>& vks, int repeat) override {
        std::string combo, e;
        if (!orbit_combo(vks, combo, e)) return fail(e);
        for (int i = 0; i < repeat; ++i) {
            if (stopped && stopped()) return false;
            Json r = op("input.key");
            r.set("keys", combo);
            if (!send(r, 3000)) return false;
        }
        return true;
    }

    bool hold_key(const std::vector<unsigned short>& vks, double seconds) override {
        if (seconds > 1.0) return fail("Holding a key for more than a second is not supported on Aether's PC. Press it, or press it several times.");
        return key(vks, 1);
    }

    std::string own_window_at(int, int) override { return ""; }  // Aether's windows are not on that screen
    bool keyboard_is_own() override { return false; }
    void show(bool, const std::string&) override {}
    void ask(const CuAsk*) override {}

    void release_all() override {
        // Never starts the machine: if it is not running the call just fails.
        for (const char* b : {"left", "right", "middle"}) {
            Json r = op("input.up");
            r.set("button", b);
            Json reply;
            std::string e;
            bool missing = false;
            if (!link_.request(r, reply, 500, e, &missing) && missing) return;
        }
    }

private:
    struct BusyScope {
        OrbitBackend* b;
        explicit BusyScope(OrbitBackend* self) : b(self) { ++b->busy_; }
        ~BusyScope() {
            --b->busy_;
            b->touch();
        }
    };

    bool fail(const std::string& e) {
        std::lock_guard<std::mutex> g(err_m_);
        err_ = e;
        return false;
    }
    std::string take_error() { return last_error(); }
    void touch() {
        std::lock_guard<std::mutex> g(idle_m_);
        last_use_ = std::chrono::steady_clock::now();
    }

    bool send(const Json& req, int timeout_ms) {
        BusyScope busy(this);
        if (!ensure()) return false;
        Json reply;
        std::string e;
        if (!link_.request(req, reply, timeout_ms, e)) return fail(e);
        return true;
    }

    // Whether the machine could start at all, with the reason when it could not.
    bool check_install(std::string& why) const {
        if (s_.root.empty()) {
            why = "Aether's PC runs on Storm's Orbit PC project, and its folder (OrbitPC) was not found on this PC.";
            return false;
        }
        if (!file_exists(s_.root / "out" / "orbitvm.dll")) {
            why = "orbitvm (OrbitPC\\out\\orbitvm.dll) is missing.";
            return false;
        }
        if (!file_exists(s_.root / "guest" / "lite-0.2" / "starx-lite.sqfs") || !file_exists(s_.root / "guest" / "lite-0.2" / "vmlinuz")) {
            why = "The Starx Lite image (OrbitPC\\guest\\lite-0.2) is missing.";
            return false;
        }
        if (s_.launch_args.empty() && !file_exists(s_.dotnet)) {
            why = "dotnet.exe was not found, and orbitvm needs it.";
            return false;
        }
        return true;
    }

    bool status(Json& st, bool* missing = nullptr) {
        std::string e;
        return link_.request(op("status"), st, 1500, e, missing);
    }

    bool launch() {
        std::string why;
        if (!check_install(why)) return fail(why);
        if (s_.check_games) {
            const std::string game = orbit_running_game(process_names());
            if (!game.empty()) {
                return fail("Aether's PC is off because one of Storm's games is running (" + game +
                            "). Do not start it. Tell the person and try again after the game closes.");
            }
        }
        const fs::path cfg = s_.root / "aetherpc.json";
        if (!file_exists(cfg)) write_file_atomic(cfg, orbit_pc_config(s_.name).dump());  // only ever a new file
        const fs::path run_dir = s_.root / "run" / s_.name;
        std::error_code ec;
        fs::create_directories(run_dir, ec);
        std::wstring cmd = L"\"" + s_.dotnet.wstring() + L"\" ";
        if (!s_.launch_args.empty()) {
            cmd += widen(s_.launch_args);
        } else {
            cmd += L"\"" + (s_.root / "out" / "orbitvm.dll").wstring() + L"\" run --config \"" + cfg.wstring() + L"\"";
        }
        STARTUPINFOW si{};
        si.cb = sizeof si;
        si.dwFlags = STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_HIDE;
        PROCESS_INFORMATION pi{};
        if (!CreateProcessW(s_.dotnet.c_str(), cmd.data(), nullptr, nullptr, FALSE,
                            CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP, nullptr, run_dir.c_str(), &si, &pi)) {
            return fail("Aether's PC would not start (error " + std::to_string(GetLastError()) + ").");
        }
        CloseHandle(pi.hThread);
        if (proc_) CloseHandle(proc_);
        proc_ = pi.hProcess;
        started_by_us_ = true;
        return true;
    }

    // Starts the machine if needed and waits until its screen is up. The only place that ever starts it.
    bool ensure() {
        std::lock_guard<std::mutex> boot(boot_m_);
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(s_.boot_timeout_s);
        const auto began = std::chrono::steady_clock::now();
        bool launched = false;
        std::string last_state;
        for (;;) {
            if (stopped && stopped()) return fail("Stopped.");
            Json st;
            bool missing = false;
            if (status(st, &missing)) {
                last_state = st.get_str("state");
                const bool guest = st.at("guest").at("connected").boolean();
                // Up once the guest agent has said hello; the screen alone is enough after 8 s (the agent only adds shell and browser).
                if (last_state == "running" && (guest || std::chrono::steady_clock::now() - began > std::chrono::seconds(8))) {
                    return true;
                }
            } else if (!launched && missing) {
                if (!launch()) return false;
                launched = true;
            } else if (launched && proc_ && WaitForSingleObject(proc_, 0) == WAIT_OBJECT_0) {
                DWORD code = 0;
                GetExitCodeProcess(proc_, &code);
                started_by_us_ = false;
                return fail("Aether's PC stopped while starting (code " + std::to_string(code) + "). Its log is in %LOCALAPPDATA%\\OrbitPC\\" + s_.name + "\\orbitvm.log.");
            }
            if (std::chrono::steady_clock::now() > deadline) {
                return fail("Aether's PC did not come up in " + std::to_string(s_.boot_timeout_s) + " seconds" +
                            (last_state.empty() ? "." : " (it says " + last_state + ")."));
            }
            Sleep(250);
        }
    }

    void stop_graceful(int wait_s) {
        Json r, reply;
        std::string e;
        r = op("power.stop");
        r.set("graceful", true);
        if (!link_.request(r, reply, 2000, e)) return;
        const auto end = std::chrono::steady_clock::now() + std::chrono::seconds(wait_s);
        while (std::chrono::steady_clock::now() < end) {
            Json st;
            bool missing = false;
            if (!status(st, &missing) && missing) break;
            Sleep(250);
        }
        started_by_us_ = false;
    }

    void idle_main() {
        std::unique_lock<std::mutex> lk(idle_m_);
        while (!quit_) {
            idle_cv_.wait_for(lk, std::chrono::seconds(5));
            if (quit_) break;
            if (!started_by_us_ || busy_ > 0) continue;
            const auto idle = std::chrono::steady_clock::now() - last_use_;
            if (idle > std::chrono::seconds(s_.idle_stop_s)) {
                lk.unlock();
                stop_graceful(20);
                lk.lock();
            }
        }
    }

    std::mutex info_m_;
    Json info_;
    std::chrono::steady_clock::time_point info_at_;
    OrbitPcSettings s_;
    OrbitLink link_;
    std::mutex boot_m_, err_m_, idle_m_;
    std::condition_variable idle_cv_;
    std::thread idle_;
    bool quit_ = false;
    std::chrono::steady_clock::time_point last_use_;
    std::atomic<int> busy_{0};
    std::atomic<bool> started_by_us_{false};
    HANDLE proc_ = nullptr;
    std::string err_;
    std::string shm_name_;
    int cx_ = 640, cy_ = 400;
};

}  // namespace

OrbitPcSettings orbit_pc_find(const fs::path& data_dir) {
    OrbitPcSettings s;
    std::string text;
    Json cfg;
    if (read_file(data_dir / "aether-pc.json", text) && Json::parse(text, cfg) && cfg.is_object()) {
        if (!cfg.get_str("root").empty()) s.root = fs::path(widen(cfg.get_str("root")));
        if (!cfg.get_str("name").empty()) s.name = cfg.get_str("name");
        if (cfg.at("idle_stop_s").is_number()) s.idle_stop_s = static_cast<int>(std::clamp<long long>(cfg.at("idle_stop_s").integer(), 30, 86400));
    }
    if (s.root.empty()) {
        const std::string forced = env("AETHER_ORBITPC");
        if (!forced.empty()) s.root = fs::path(widen(forced));
    }
    if (s.root.empty()) {
        const std::string home = env("USERPROFILE");
        if (!home.empty()) {
            const fs::path guess = fs::path(widen(home)) / "Documents" / "Projects" / "OrbitPC";
            if (file_exists(guess / "out" / "orbitvm.dll")) s.root = guess;
        }
    }
    const std::string home = env("USERPROFILE");
    const std::string pf = env("ProgramFiles");
    const fs::path candidates[] = {home.empty() ? fs::path() : fs::path(widen(home)) / ".dotnet" / "dotnet.exe",
                                   pf.empty() ? fs::path() : fs::path(widen(pf)) / "dotnet" / "dotnet.exe"};
    for (const fs::path& c : candidates) {
        if (!c.empty() && file_exists(c)) {
            s.dotnet = c;
            break;
        }
    }
    return s;
}

std::unique_ptr<CuBackend> make_orbit_backend(const OrbitPcSettings& settings) { return std::make_unique<OrbitBackend>(settings); }

}  // namespace aether

#else  // not Windows

namespace aether {
OrbitPcSettings orbit_pc_find(const std::filesystem::path&) { return {}; }
std::unique_ptr<CuBackend> make_orbit_backend(const OrbitPcSettings&) { return nullptr; }
}  // namespace aether

#endif
