// Aether's own PC: the pure helpers, the routing backend and (Windows only) the link to orbitvm. See orbit_pc.h.
#include "orbit_pc.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <mutex>
#include <set>
#include <thread>

#include "pc.h"
#include "util.h"

namespace aether {

namespace fs = std::filesystem;

// ---- pure helpers

std::string orbit_key_name(unsigned short vk) {
    if (vk >= 'A' && vk <= 'Z') return std::string(1, static_cast<char>(vk - 'A' + 'a'));
    if (vk >= '0' && vk <= '9') return std::string(1, static_cast<char>(vk));
    if (vk >= 0x70 && vk <= 0x7B) return "F" + std::to_string(vk - 0x70 + 1);  // orbitvm has F1 to F12
    switch (vk) {
        case 0x11: return "ctrl";
        case 0x10: return "shift";
        case 0x12: return "alt";
        case 0x5B: return "super";
        case 0x0D: return "Return";
        case 0x1B: return "Escape";
        case 0x09: return "Tab";
        case 0x08: return "BackSpace";
        case 0x2E: return "Delete";
        case 0x2D: return "Insert";
        case 0x20: return "space";
        case 0x25: return "Left";
        case 0x26: return "Up";
        case 0x27: return "Right";
        case 0x28: return "Down";
        case 0x24: return "Home";
        case 0x23: return "End";
        case 0x21: return "Prior";
        case 0x22: return "Next";
        case 0x14: return "Caps_Lock";
        case 0x2C: return "Print";
        case 0xBD: return "minus";
        case 0xBB: return "equal";
        case 0xBC: return "comma";
        case 0xBE: return "period";
        case 0xBF: return "slash";
        case 0xBA: return "semicolon";
        case 0xDE: return "apostrophe";
        case 0xDB: return "bracketleft";
        case 0xDD: return "bracketright";
        case 0xDC: return "backslash";
        case 0xC0: return "grave";
        default: return "";
    }
}

bool orbit_combo(const std::vector<unsigned short>& vks, std::string& combo, std::string& error) {
    combo.clear();
    if (vks.empty()) {
        error = "There is no key to press.";
        return false;
    }
    for (unsigned short vk : vks) {
        const std::string name = orbit_key_name(vk);
        if (name.empty()) {
            error = "Aether's PC has no key for that one (it knows letters, digits, F1 to F12, arrows, Return, Escape, Tab and the usual punctuation).";
            return false;
        }
        if (!combo.empty()) combo += '+';
        combo += name;
    }
    return true;
}

bool orbit_typable(const std::string& utf8) {
    for (unsigned char c : utf8) {
        if (c == '\n' || c == '\t') continue;
        if (c < 0x20 || c > 0x7E) return false;  // includes every byte of a multi-byte character
    }
    return true;
}

bool orbit_scale_bgrx(const unsigned char* src, int src_w, int src_h, int stride, int x0, int y0, int x1, int y1, int ow, int oh,
                      std::vector<unsigned char>& bgr) {
    if (!src || src_w <= 0 || src_h <= 0 || stride < src_w * 4 || ow <= 0 || oh <= 0) return false;
    if (x0 < 0 || y0 < 0 || x1 > src_w || y1 > src_h || x1 <= x0 || y1 <= y0) return false;
    const size_t row = (static_cast<size_t>(ow) * 3 + 3) & ~static_cast<size_t>(3);
    bgr.assign(row * static_cast<size_t>(oh), 0);
    const double fx = static_cast<double>(x1 - x0) / ow, fy = static_cast<double>(y1 - y0) / oh;
    for (int oy = 0; oy < oh; ++oy) {
        const int sy0 = std::min(y1 - 1, y0 + static_cast<int>(std::floor(oy * fy)));
        const int sy1 = std::min(y1, std::max(sy0 + 1, y0 + static_cast<int>(std::ceil((oy + 1) * fy))));
        unsigned char* out = bgr.data() + row * static_cast<size_t>(oy);
        for (int ox = 0; ox < ow; ++ox) {
            const int sx0 = std::min(x1 - 1, x0 + static_cast<int>(std::floor(ox * fx)));
            const int sx1 = std::min(x1, std::max(sx0 + 1, x0 + static_cast<int>(std::ceil((ox + 1) * fx))));
            unsigned long b = 0, g = 0, r = 0;
            for (int sy = sy0; sy < sy1; ++sy) {
                const unsigned char* p = src + static_cast<size_t>(sy) * stride + static_cast<size_t>(sx0) * 4;
                for (int sx = sx0; sx < sx1; ++sx, p += 4) {
                    b += p[0];
                    g += p[1];
                    r += p[2];
                }
            }
            const unsigned long n = static_cast<unsigned long>(sy1 - sy0) * static_cast<unsigned long>(sx1 - sx0);
            out[ox * 3 + 0] = static_cast<unsigned char>((b + n / 2) / n);
            out[ox * 3 + 1] = static_cast<unsigned char>((g + n / 2) / n);
            out[ox * 3 + 2] = static_cast<unsigned char>((r + n / 2) / n);
        }
    }
    return true;
}

std::string orbit_running_game(const std::vector<std::string>& process_names) {
    // The same list orbitvm uses to leave Storm's games alone.
    static const char* kGames[] = {"eurotrucks2", "amtrucks", "robloxplayerbeta", "robloxplayer", "minecraft.windows", "javaw",
                                   "gta5", "cyberpunk2077", "fortniteclient-win64-shipping", "league of legends",
                                   "valorant-win64-shipping", "farsiderunner"};
    for (const std::string& raw : process_names) {
        std::string n = raw;
        for (char& c : n) {
            if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
        }
        if (n.size() > 4 && n.compare(n.size() - 4, 4, ".exe") == 0) n.resize(n.size() - 4);
        for (const char* g : kGames) {
            if (n == g) return raw;
        }
    }
    return "";
}

Json orbit_pc_config(const std::string& name) {
    Json c = Json::object();
    c.set("name", name);
    c.set("ram_mb", 1536);
    Json screen = Json::object();
    screen.set("w", 1280);
    screen.set("h", 800);
    c.set("screen", std::move(screen));
    c.set("kernel", "guest/lite-0.2/vmlinuz");
    c.set("initrd", "guest/lite-0.2/initrd.img");
    c.set("system_disk", "guest/lite-0.2/starx-lite.sqfs");
    Json disk = Json::object();
    disk.set("path", "machine/" + name + "-data.img");
    disk.set("size_gb", 40);
    c.set("data_disk", std::move(disk));
    Json desks = Json::array();
    Json d = Json::object();
    d.set("n", 1);
    d.set("bot", "Aether");
    desks.push(std::move(d));
    c.set("desktops", std::move(desks));
    c.set("cpus", 2);
    c.set("idle_sleep_s", 300);
    // 4500000 is this PC's clock rate (the same fix Orbit's and Squall's machines carry); no animations or screen blanking,
    // so a picture is never half-drawn.
    c.set("cmdline_extra", "tsc_early_khz=4500000 starx.blank=0 starx.anim=0");
    return c;
}

// ---- the routing backend

namespace {

class RoutedBackend : public CuBackend {
public:
    RoutedBackend(std::unique_ptr<CuBackend> desk, std::unique_ptr<CuBackend> pc, const std::string& target)
        : desk_(std::move(desk)), pc_(std::move(pc)) {
        target_ = (target == "aether" && pc_) ? 1 : 0;
        for (CuBackend* b : {desk_.get(), pc_.get()}) {
            if (!b) continue;
            b->stopped = [this] { return stopped && stopped(); };
            b->on_answer = [this](const std::string& id, CuAnswer a) {
                if (on_answer) on_answer(id, a);
            };
            b->on_stop = [this] {
                if (on_stop) on_stop();
            };
        }
    }

    std::string target() const override { return target_ == 1 ? "aether" : "desktop"; }
    bool set_target(const std::string& t, std::string& error) override {
        if (t == "desktop") {
            switch_to(0);
            return true;
        }
        if (t == "aether") {
            if (!pc_) {
                error = "Aether's own PC is not available here.";
                return false;
            }
            switch_to(1);
            return true;
        }
        error = "Pick Aether's own PC or your real screen.";
        return false;
    }
    bool sandboxed() const override { return target_ == 1; }
    Json info() override {
        Json j = pc_ ? pc_->info() : Json::object();
        if (!pc_) {
            j.set("installed", false);
            j.set("state", "missing");
            j.set("why", "Aether's own PC needs Windows.");
        }
        return j;
    }
    std::string last_error() override { return cur().last_error(); }
    std::string pc_action(const std::string& a) override { return pc_ ? pc_->pc_action(a) : "Aether has no PC of its own here."; }

    bool screen_size(int& w, int& h) override { return cur().screen_size(w, h); }
    bool capture(int x0, int y0, int x1, int y1, int ow, int oh, std::string& jpeg, std::string& error) override {
        return cur().capture(x0, y0, x1, y1, ow, oh, jpeg, error);
    }
    bool cursor(int& x, int& y) override { return cur().cursor(x, y); }
    bool move(int x, int y) override { return cur().move(x, y); }
    bool click(int x, int y, char b, int n, const std::vector<unsigned short>& m) override { return cur().click(x, y, b, n, m); }
    bool button(char which, bool down) override { return cur().button(which, down); }
    bool drag(int x0, int y0, int x1, int y1, const std::vector<unsigned short>& m) override { return cur().drag(x0, y0, x1, y1, m); }
    bool scroll(int x, int y, char dir, int amount, const std::vector<unsigned short>& m) override {
        return cur().scroll(x, y, dir, amount, m);
    }
    bool type_text(const std::string& t) override { return cur().type_text(t); }
    bool key(const std::vector<unsigned short>& vks, int repeat) override { return cur().key(vks, repeat); }
    bool hold_key(const std::vector<unsigned short>& vks, double seconds) override { return cur().hold_key(vks, seconds); }
    std::string own_window_at(int x, int y) override { return cur().own_window_at(x, y); }
    bool keyboard_is_own() override { return cur().keyboard_is_own(); }
    // Aether's own PC needs no frame or bar on the person's real screen: its questions show in the Aether window.
    void show(bool on, const std::string& line) override {
        if (target_ == 0 && desk_) desk_->show(on, line);
        if (!on && target_ == 1 && desk_) desk_->show(false, line);
    }
    void ask(const CuAsk* q) override {
        if (target_ == 0 && desk_) desk_->ask(q);
        if (!q && desk_) desk_->ask(nullptr);
    }
    void release_all() override {
        if (desk_) desk_->release_all();
        if (pc_) pc_->release_all();
    }

private:
    CuBackend& cur() { return target_ == 1 ? *pc_ : *desk_; }
    const CuBackend& cur() const { return target_ == 1 ? *pc_ : *desk_; }
    void switch_to(int t) {
        if (t == target_) return;
        release_all();
        if (desk_) {
            desk_->show(false, "");
            desk_->ask(nullptr);
        }
        target_ = t;
    }

    std::unique_ptr<CuBackend> desk_, pc_;
    std::atomic<int> target_{0};
};

}  // namespace

std::unique_ptr<CuBackend> make_routed_backend(std::unique_ptr<CuBackend> desk, std::unique_ptr<CuBackend> pc,
                                               const std::string& target) {
    if (!desk && !pc) return nullptr;
    if (!desk) {  // a stand-in screen for "desktop" keeps cur() safe
        struct Nothing : CuBackend {
            bool screen_size(int&, int&) override { return false; }
            bool capture(int, int, int, int, int, int, std::string&, std::string& e) override { e = "no screen"; return false; }
            bool cursor(int&, int&) override { return false; }
            bool move(int, int) override { return false; }
            bool click(int, int, char, int, const std::vector<unsigned short>&) override { return false; }
            bool button(char, bool) override { return false; }
            bool drag(int, int, int, int, const std::vector<unsigned short>&) override { return false; }
            bool scroll(int, int, char, int, const std::vector<unsigned short>&) override { return false; }
            bool type_text(const std::string&) override { return false; }
            bool key(const std::vector<unsigned short>&, int) override { return false; }
            bool hold_key(const std::vector<unsigned short>&, double) override { return false; }
            std::string own_window_at(int, int) override { return ""; }
            bool keyboard_is_own() override { return false; }
            void show(bool, const std::string&) override {}
            void ask(const CuAsk*) override {}
            void release_all() override {}
        };
        desk = std::make_unique<Nothing>();
    }
    return std::make_unique<RoutedBackend>(std::move(desk), std::move(pc), target);
}

}  // namespace aether
