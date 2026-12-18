// Computer use: the gate (asks, refusals, the 40-action limit) and the pure helpers. The Windows screen, mouse and
// keyboard live in computer_win.cpp.
#include "computer.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <set>
#include <stdexcept>
#include <thread>

#include "util.h"

namespace aether {

namespace fs = std::filesystem;

// ---- scale

CuScale cu_scale(int w, int h) {
    CuScale s;
    s.screen_w = w;
    s.screen_h = h;
    if (w <= 0 || h <= 0) return s;
    const double longest = static_cast<double>(std::max(w, h));
    const double f = std::min({1.0, 1568.0 / longest, std::sqrt(1150000.0 / (static_cast<double>(w) * h))});
    s.shot_w = std::max(1, static_cast<int>(std::floor(w * f)));
    s.shot_h = std::max(1, static_cast<int>(std::floor(h * f)));
    return s;
}

bool cu_to_screen(const CuScale& s, long long x, long long y, int& sx, int& sy) {
    if (s.shot_w <= 0 || s.shot_h <= 0 || x < 0 || y < 0 || x >= s.shot_w || y >= s.shot_h) return false;
    sx = std::min(s.screen_w - 1, static_cast<int>((static_cast<double>(x) + 0.5) * s.screen_w / s.shot_w));
    sy = std::min(s.screen_h - 1, static_cast<int>((static_cast<double>(y) + 0.5) * s.screen_h / s.shot_h));
    return true;
}

// ---- keys

namespace {

constexpr unsigned short kCtrl = 0x11, kAlt = 0x12, kShift = 0x10, kWin = 0x5B, kDelete = 0x2E;

std::string lower(std::string s) {
    for (char& c : s) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return s;
}

bool is_modifier(unsigned short vk) { return vk == kCtrl || vk == kAlt || vk == kShift || vk == kWin; }

bool key_code(const std::string& raw, unsigned short& vk) {
    const std::string k = lower(raw);
    static const struct {
        const char* name;
        unsigned short vk;
    } kNames[] = {
        {"ctrl", kCtrl}, {"control", kCtrl}, {"alt", kAlt}, {"option", kAlt}, {"shift", kShift},
        {"super", kWin}, {"win", kWin}, {"windows", kWin}, {"meta", kWin}, {"cmd", kWin}, {"command", kWin},
        {"return", 0x0D}, {"enter", 0x0D}, {"kp_enter", 0x0D}, {"escape", 0x1B}, {"esc", 0x1B}, {"tab", 0x09},
        {"backspace", 0x08}, {"delete", kDelete}, {"del", kDelete}, {"insert", 0x2D}, {"space", 0x20},
        {"left", 0x25}, {"up", 0x26}, {"right", 0x27}, {"down", 0x28}, {"home", 0x24}, {"end", 0x23},
        {"pageup", 0x21}, {"page_up", 0x21}, {"prior", 0x21}, {"pagedown", 0x22}, {"page_down", 0x22},
        {"next", 0x22}, {"capslock", 0x14}, {"caps_lock", 0x14}, {"minus", 0xBD}, {"equal", 0xBB},
        {"plus", 0xBB}, {"comma", 0xBC}, {"period", 0xBE}, {"slash", 0xBF}, {"semicolon", 0xBA},
        {"print", 0x2C}, {"printscreen", 0x2C},
    };
    for (const auto& n : kNames) {
        if (k == n.name) {
            vk = n.vk;
            return true;
        }
    }
    if (k.size() == 1) {
        const char c = k[0];
        if (c >= 'a' && c <= 'z') {
            vk = static_cast<unsigned short>(c - 'a' + 'A');
            return true;
        }
        if (c >= '0' && c <= '9') {
            vk = static_cast<unsigned short>(c);
            return true;
        }
        switch (c) {
            case '-': vk = 0xBD; return true;
            case '=': vk = 0xBB; return true;
            case ',': vk = 0xBC; return true;
            case '.': vk = 0xBE; return true;
            case '/': vk = 0xBF; return true;
            case ';': vk = 0xBA; return true;
            case '\'': vk = 0xDE; return true;
            case '[': vk = 0xDB; return true;
            case ']': vk = 0xDD; return true;
            case '\\': vk = 0xDC; return true;
            case '`': vk = 0xC0; return true;
            default: break;
        }
    }
    if (k.size() >= 2 && k.size() <= 3 && k[0] == 'f') {
        int n = 0;
        for (size_t i = 1; i < k.size(); ++i) {
            if (k[i] < '0' || k[i] > '9') return false;
            n = n * 10 + (k[i] - '0');
        }
        if (n >= 1 && n <= 24) {
            vk = static_cast<unsigned short>(0x70 + n - 1);
            return true;
        }
    }
    return false;
}

}  // namespace

bool cu_parse_key(const std::string& text, std::vector<unsigned short>& vks, std::string& error) {
    vks.clear();
    const std::string t = trim(text);
    if (t.empty()) {
        error = "Give the key to press, such as Return or ctrl+s.";
        return false;
    }
    std::vector<std::string> parts;
    std::string cur;
    for (size_t i = 0; i < t.size(); ++i) {
        // A lone "+" key is written "plus"; "ctrl++" is not supported.
        if (t[i] == '+' && !cur.empty()) {
            parts.push_back(cur);
            cur.clear();
        } else {
            cur += t[i];
        }
    }
    if (!cur.empty()) parts.push_back(cur);
    if (parts.empty() || parts.size() > 4) {
        error = "A key combination has 1 to 4 keys joined with +, such as ctrl+shift+t.";
        return false;
    }
    std::vector<unsigned short> mods, rest;
    for (const std::string& p : parts) {
        unsigned short vk = 0;
        if (!key_code(p, vk)) {
            error = "I do not know the key \"" + utf8_prefix(p, 20) + "\". Use names like Return, Escape, Tab, Up, F5, ctrl, alt, shift.";
            return false;
        }
        (is_modifier(vk) ? mods : rest).push_back(vk);
    }
    if (rest.size() > 1) {
        error = "Press one main key at a time (with modifiers such as ctrl or shift).";
        return false;
    }
    vks = mods;
    vks.insert(vks.end(), rest.begin(), rest.end());
    return true;
}

// ---- risk and words

namespace {

bool get_point(const Json& input, const char* name, long long& x, long long& y) {
    const Json* p = input.find(name);
    if (!p || !p->is_array() || p->size() != 2) return false;
    if (!p->items()[0].is_number() || !p->items()[1].is_number()) return false;
    x = p->items()[0].integer();
    y = p->items()[1].integer();
    return true;
}

std::string point_text(const Json& input, const char* name) {
    long long x, y;
    if (!get_point(input, name, x, y)) return "";
    return "(" + std::to_string(x) + ", " + std::to_string(y) + ")";
}

std::string seconds_text(double s) {
    char buf[32];
    if (s == std::floor(s)) std::snprintf(buf, sizeof buf, "%d s", static_cast<int>(s));
    else std::snprintf(buf, sizeof buf, "%.1f s", s);
    return buf;
}

}  // namespace

std::string cu_risk(const std::string& action, const Json& input) {
    if (action != "key" && action != "hold_key") return "";
    std::vector<unsigned short> vks;
    std::string error;
    if (!cu_parse_key(input.get_str("text"), vks, error)) return "";
    const std::set<unsigned short> keys(vks.begin(), vks.end());
    const auto has = [&](unsigned short v) { return keys.count(v) > 0; };
    if (has(kWin)) return "The Windows key can open menus and change things outside the app you are watching.";
    if (has(kDelete)) return "Delete can remove files or text.";
    if (has(kAlt) && has(0x73)) return "Alt+F4 closes the window, and anything not saved is lost.";  // F4
    if (has(kCtrl) && (has('W') || has('Q'))) return "This closes a window or tab, and anything not saved is lost.";
    if (has(kCtrl) && has(kShift) && has('W')) return "This closes the whole window, and anything not saved is lost.";
    return "";
}

bool cu_is_look(const std::string& a) { return a == "screenshot" || a == "zoom" || a == "cursor_position" || a == "wait"; }

std::string cu_describe(const std::string& a, const Json& in) {
    const std::string at = point_text(in, "coordinate");
    const std::string where = at.empty() ? std::string(" where the mouse is") : " at " + at;
    if (a == "screenshot") return "Look at the screen";
    if (a == "zoom") return "Zoom in on part of the screen";
    if (a == "left_click") return "Click" + where;
    if (a == "right_click") return "Right-click" + where;
    if (a == "middle_click") return "Middle-click" + where;
    if (a == "double_click") return "Double-click" + where;
    if (a == "triple_click") return "Triple-click" + where;
    if (a == "mouse_move") return "Move the mouse to " + (at.empty() ? std::string("a point") : at);
    if (a == "left_click_drag") return "Drag from " + point_text(in, "start_coordinate") + " to " + at;
    if (a == "left_mouse_down") return "Hold the left mouse button down";
    if (a == "left_mouse_up") return "Let go of the left mouse button";
    if (a == "cursor_position") return "Check where the mouse is";
    if (a == "scroll") {
        const long long n = in.at("scroll_amount").integer(3);
        return "Scroll " + in.get_str("scroll_direction", "down") + " " + std::to_string(n) + (at.empty() ? "" : " at " + at);
    }
    if (a == "type") {
        std::string t = collapse_spaces(in.get_str("text"));
        return "Type \"" + utf8_prefix(t, 60) + (utf8_count(t) > 60 ? "...\"" : "\"");
    }
    if (a == "key") return "Press " + utf8_prefix(in.get_str("text"), 40);
    if (a == "hold_key") return "Hold " + utf8_prefix(in.get_str("text"), 40) + " for " + seconds_text(in.at("duration").number(1));
    if (a == "wait") return "Wait " + seconds_text(in.at("duration").number(1));
    return "Use the computer (" + utf8_prefix(a, 30) + ")";
}

// ---- old pictures

void cu_prune_images(Json& messages, int keep) {
    if (!messages.is_array()) return;
    std::vector<Json*> pictures;  // oldest first
    for (Json& m : messages.items()) {
        Json* content = m.find("content");
        if (!content || !content->is_array()) continue;
        for (Json& block : content->items()) {
            if (block.get_str("type") != "tool_result") continue;
            Json* inner = block.find("content");
            if (!inner || !inner->is_array()) continue;
            for (Json& part : inner->items()) {
                if (part.get_str("type") == "image") pictures.push_back(&part);
            }
        }
    }
    const int drop = static_cast<int>(pictures.size()) - std::max(0, keep);
    for (int i = 0; i < drop; ++i) {
        Json text = Json::object();
        text.set("type", "text");
        text.set("text", "(an older screenshot was removed to keep this small)");
        *pictures[static_cast<size_t>(i)] = std::move(text);
    }
}

const char* cu_mode_name(CuMode m) {
    switch (m) {
        case CuMode::Each: return "each";
        case CuMode::Task: return "task";
        case CuMode::Always: return "always";
    }
    return "each";
}

bool cu_mode_from(const std::string& n, CuMode& out) {
    if (n == "each") out = CuMode::Each;
    else if (n == "task") out = CuMode::Task;
    else if (n == "always") out = CuMode::Always;
    else return false;
    return true;
}

// ---- the gate

namespace {

const char* kStoppedText =
    "The person pressed Stop. Do not use the computer again in this reply. Tell them you stopped, and what is left.";

ToolResult fail(const std::string& text) { return {false, text, "", ""}; }

std::vector<unsigned short> modifier_keys(const std::string& text, std::string& error) {
    std::vector<unsigned short> out;
    if (trim(text).empty()) return out;
    std::vector<unsigned short> vks;
    if (!cu_parse_key(text, vks, error)) return out;
    for (unsigned short v : vks) {
        if (!is_modifier(v)) {
            error = "Only shift, ctrl, alt and super can be held during a click.";
            return {};
        }
        out.push_back(v);
    }
    return out;
}

}  // namespace

ComputerUse::ComputerUse(fs::path data_dir, std::unique_ptr<CuBackend> backend)
    : dir_(std::move(data_dir)), backend_(std::move(backend)) {
    std::string text;
    Json j;
    std::string want_target;
    if (read_file(dir_ / "computer.json", text) && Json::parse(text, j) && j.is_object()) {
        CuMode m;
        if (cu_mode_from(j.get_str("mode"), m)) modes_[0] = m;
        if (cu_mode_from(j.get_str("pc_mode"), m)) modes_[1] = m;
        want_target = j.get_str("target");
    }
    if (backend_) {
        backend_->stopped = [this] { return stopped_.load(); };
        backend_->on_answer = [this](const std::string& id, CuAnswer a) { answer(id, a); };
        backend_->on_stop = [this] { stop(); };
        // Aether's own PC is the home for computer use when it can run; the real screen only when the person picks it.
        if (want_target.empty()) want_target = backend_->info().at("installed").boolean() ? "aether" : "desktop";
        std::string ignored;
        if (!backend_->set_target(want_target, ignored)) backend_->set_target("desktop", ignored);
    }
    mode_ = modes_[target_index()];
    cu_set_own_pc(backend_ && backend_->target() == "aether");
}

ComputerUse::~ComputerUse() {
    stopped_ = true;
    cv_.notify_all();
    std::lock_guard<std::mutex> one(run_lock_);  // an action in progress ends first
    if (backend_) {
        backend_->release_all();
        backend_->show(false, "");
        backend_->ask(nullptr);
    }
}

void ComputerUse::save() const {
    Json j = Json::object();
    j.set("mode", cu_mode_name(modes_[0]));
    j.set("pc_mode", cu_mode_name(modes_[1]));
    if (backend_) j.set("target", backend_->target());
    write_file_atomic(dir_ / "computer.json", j.dump());
}

CuMode ComputerUse::mode() const {
    std::lock_guard<std::mutex> g(lock_);
    return mode_;
}

Json ComputerUse::state() const {
    // The machine's facts are asked before the lock: they may talk to the machine (a short wait).
    Json pc = backend_ ? backend_->info() : Json::object();
    const std::string target = backend_ ? backend_->target() : "desktop";
    std::lock_guard<std::mutex> g(lock_);
    Json j = Json::object();
    j.set("target", target);
    j.set("pc", std::move(pc));
    j.set("mode", cu_mode_name(mode_));
    j.set("available", backend_ != nullptr);
    j.set("active", active_);
    j.set("stopped", stopped_.load());
    j.set("actions", actions_);
    j.set("max", kMaxActions);
    j.set("hotkey", "Ctrl+Alt+Space");
    if (pending_) {
        Json p = Json::object();
        p.set("id", pending_->id);
        p.set("summary", pending_->summary);
        p.set("why", pending_->why);
        p.set("risky", pending_->risky);
        j.set("pending", std::move(p));
    } else {
        j.set("pending", Json());
    }
    return j;
}

Json ComputerUse::update(const Json& patch) {
    if (const Json* t = patch.find("target")) {
        std::string error = "Pick Aether's own PC or your real screen.";
        std::lock_guard<std::mutex> one(run_lock_);  // never in the middle of an action
        if (!t->is_string() || !backend_ || !backend_->set_target(t->str(), error)) throw std::invalid_argument(error);
        {
            std::lock_guard<std::mutex> g(lock_);
            mode_ = modes_[target_index()];
            task_allowed_ = false;
            save();
        }
        cu_set_own_pc(backend_->target() == "aether");
    }
    if (const Json* m = patch.find("mode")) {
        CuMode mode;
        if (!m->is_string() || !cu_mode_from(m->str(), mode)) {
            throw std::invalid_argument("Pick one of: ask before every action, ask once per task, or always allow.");
        }
        std::lock_guard<std::mutex> g(lock_);
        mode_ = mode;
        modes_[target_index()] = mode;
        task_allowed_ = false;
        save();
    }
    return state();
}

void ComputerUse::begin_task() {
    std::lock_guard<std::mutex> g(lock_);
    stopped_ = false;
    actions_ = 0;
    asks_ = 0;
    task_allowed_ = false;
}

void ComputerUse::end_task() {
    {
        std::lock_guard<std::mutex> g(lock_);
        active_ = false;
        pending_.reset();
    }
    cv_.notify_all();
    std::lock_guard<std::mutex> one(run_lock_);  // never in the middle of an action
    if (backend_) {
        backend_->release_all();
        backend_->ask(nullptr);
        backend_->show(false, "");
    }
}

bool ComputerUse::answer(const std::string& id, CuAnswer a) {
    {
        std::lock_guard<std::mutex> g(lock_);
        if (!pending_ || pending_->id != id || has_answer_) return false;
        has_answer_ = true;
        answer_ = a;
    }
    cv_.notify_all();
    return true;
}

void ComputerUse::stop() {
    stopped_ = true;
    cv_.notify_all();
    if (backend_) backend_->release_all();
}

CuAnswer ComputerUse::ask_person(const CuAsk& q) {
    if (asker_) return asker_(q);
    {
        std::lock_guard<std::mutex> g(lock_);
        pending_ = std::make_unique<CuAsk>(q);
        has_answer_ = false;
    }
    if (backend_) backend_->ask(&q);
    std::unique_lock<std::mutex> g(lock_);
    const bool got = cv_.wait_for(g, std::chrono::seconds(kAskTimeoutS), [&] { return has_answer_ || stopped_.load(); });
    CuAnswer a = CuAnswer::Skip;
    if (stopped_.load()) a = CuAnswer::Stop;
    else if (got && has_answer_) a = answer_;
    pending_.reset();
    has_answer_ = false;
    g.unlock();
    if (backend_) backend_->ask(nullptr);
    return a;
}

ToolResult ComputerUse::shot_result(const std::string& text, bool with_image, int x0, int y0, int x1, int y1) {
    ToolResult r{true, text, "", ""};
    if (!with_image) return r;
    int sw = 0, sh = 0;
    if (!backend_->screen_size(sw, sh)) {
        const std::string why = backend_->last_error();
        return fail(why.empty() ? "The screen could not be read." : why);
    }
    const CuScale sc = cu_scale(sw, sh);
    int ow = sc.shot_w, oh = sc.shot_h;
    if (x1 > x0 && y1 > y0 && !(x0 == 0 && y0 == 0 && x1 == sw && y1 == sh)) {
        const double f = std::min(static_cast<double>(sc.shot_w) / (x1 - x0), static_cast<double>(sc.shot_h) / (y1 - y0));
        ow = std::max(1, static_cast<int>(std::floor((x1 - x0) * f + 1e-6)));
        oh = std::max(1, static_cast<int>(std::floor((y1 - y0) * f + 1e-6)));
    } else {
        x0 = 0, y0 = 0, x1 = sw, y1 = sh;
    }
    std::string jpeg, error;
    if (!backend_->capture(x0, y0, x1, y1, ow, oh, jpeg, error) || jpeg.empty()) {
        return fail("The screen picture could not be made" + (error.empty() ? std::string(".") : ": " + error));
    }
    r.image = base64_encode(jpeg);
    r.image_type = "image/jpeg";
    return r;
}

// ---- one call's arguments, checked

struct CuParsed {
    int px[2] = {0, 0}, py[2] = {0, 0};  // screen points (the click, or the drag's start and end)
    int points = 0;
    bool has_point = false;
    int rect[4] = {0, 0, 0, 0};  // zoom, in screen pixels
    char dir = 'd';
    int amount = 3;
    std::string text;
    std::vector<unsigned short> vks, mods;
    double seconds = 1;
    int repeat = 1;
    bool needs_keyboard = false;
};

namespace {

// "" when fine, else words for the model.
std::string need_point(const Json& in, const char* name, const CuScale& sc, int& sx, int& sy) {
    long long x, y;
    if (!get_point(in, name, x, y)) return std::string("Give ") + name + " as [x, y].";
    if (!cu_to_screen(sc, x, y, sx, sy)) {
        return "The point (" + std::to_string(x) + ", " + std::to_string(y) + ") is outside the screen picture, which is " +
               std::to_string(sc.shot_w) + " by " + std::to_string(sc.shot_h) + ".";
    }
    return "";
}

std::string parse_call(const std::string& a, const Json& in, const CuScale& sc, CuParsed& p) {
    std::string error;
    const bool click = a == "left_click" || a == "right_click" || a == "middle_click" || a == "double_click" || a == "triple_click";
    if (click || a == "mouse_move" || a == "scroll") {
        if (in.find("coordinate") && !in.at("coordinate").is_null()) {
            if (std::string bad = need_point(in, "coordinate", sc, p.px[0], p.py[0]); !bad.empty()) return bad;
            p.has_point = true;
            p.points = 1;
        } else if (a == "mouse_move") {
            return "Give coordinate as [x, y].";
        }
        if (click || a == "scroll") {
            p.mods = modifier_keys(in.get_str("text"), error);
            if (!error.empty()) return error;
        }
    }
    if (a == "left_click_drag") {
        if (std::string bad = need_point(in, "start_coordinate", sc, p.px[0], p.py[0]); !bad.empty()) return bad;
        if (std::string bad = need_point(in, "coordinate", sc, p.px[1], p.py[1]); !bad.empty()) return bad;
        p.points = 2;
        p.mods = modifier_keys(in.get_str("text"), error);
        if (!error.empty()) return error;
    }
    if (a == "scroll") {
        const std::string d = in.get_str("scroll_direction", "down");
        if (d != "up" && d != "down" && d != "left" && d != "right") return "scroll_direction must be up, down, left or right.";
        p.dir = d[0];
        p.amount = static_cast<int>(std::clamp<long long>(in.at("scroll_amount").integer(3), 1, 50));
    }
    if (a == "zoom") {
        const Json* r = in.find("region");
        if (!r || !r->is_array() || r->size() != 4) return "Give region as [x0, y0, x1, y1].";
        long long v[4];
        for (int i = 0; i < 4; ++i) {
            if (!r->items()[static_cast<size_t>(i)].is_number()) return "Give region as four numbers.";
            v[i] = r->items()[static_cast<size_t>(i)].integer();
        }
        if (v[2] <= v[0] || v[3] <= v[1]) return "The region's bottom right must be below and right of its top left.";
        // The far corner may sit on the picture's edge.
        const long long x1 = std::min<long long>(v[2], sc.shot_w), y1 = std::min<long long>(v[3], sc.shot_h);
        int ax, ay, bx, by;
        if (!cu_to_screen(sc, v[0], v[1], ax, ay) || !cu_to_screen(sc, x1 - 1, y1 - 1, bx, by)) {
            return "The region is outside the screen picture, which is " + std::to_string(sc.shot_w) + " by " + std::to_string(sc.shot_h) + ".";
        }
        // Whole pixels at the screen's scale: from the first pixel's start to the last pixel's end.
        p.rect[0] = static_cast<int>(std::floor(static_cast<double>(v[0]) * sc.screen_w / sc.shot_w));
        p.rect[1] = static_cast<int>(std::floor(static_cast<double>(v[1]) * sc.screen_h / sc.shot_h));
        p.rect[2] = std::min(sc.screen_w, static_cast<int>(std::ceil(static_cast<double>(x1) * sc.screen_w / sc.shot_w)));
        p.rect[3] = std::min(sc.screen_h, static_cast<int>(std::ceil(static_cast<double>(y1) * sc.screen_h / sc.shot_h)));
        if (p.rect[2] <= p.rect[0] || p.rect[3] <= p.rect[1]) return "That region is too small to zoom into.";
    }
    if (a == "type") {
        p.text = in.get_str("text");
        if (p.text.empty()) return "Give the text to type.";
        if (utf8_count(p.text) > 4000) return "Type at most 4000 characters at a time.";
        p.needs_keyboard = true;
    }
    if (a == "key" || a == "hold_key") {
        if (!cu_parse_key(in.get_str("text"), p.vks, error)) return error;
        p.needs_keyboard = true;
        p.repeat = static_cast<int>(std::clamp<long long>(in.at("repeat").integer(1), 1, 100));
    }
    if (a == "hold_key" || a == "wait") {
        p.seconds = std::clamp(in.at("duration").number(1), 0.0, 30.0);  // 30 s is the most Aether waits or holds
    }
    return "";
}

}  // namespace

static std::atomic<bool> g_own_pc{false};
void cu_set_own_pc(bool own) { g_own_pc = own; }

const char* cu_system_note() {
    if (g_own_pc.load()) {
        return "You have a small computer of your own: a Linux desktop (Starx) with Firefox, a terminal and a file manager, "
               "1280 by 800, that only you use. The computer tool shows its screen and uses its mouse and keyboard. "
               "Nothing you do there changes the person's PC, files or accounts. Say in one short line what you are about "
               "to do before you do it, take a screenshot to check the result of a step, and stop and ask when something "
               "is unclear or asks for a password, payment or personal details. Firefox may start on its own Terms of Use "
               "page: the person must accept that, never you. The person can press Stop at any time; if they do, stop at "
               "once and say what is left. At most 40 actions fit in one reply.";
    }
    return "You can use the computer tool to look at the person's screen and use their mouse and keyboard. Say in one "
           "short line what you are about to do before you do it. Work in the app they asked about, take a screenshot "
           "to check the result of a step, and stop and ask when something is unclear, looks risky, or asks for a "
           "password, payment or personal details. A small Aether bar sits at the top centre of the screen: never click "
           "it, and Aether's own windows cannot be used. The person can press Stop (or Ctrl+Alt+Space) at any time; if "
           "they do, stop at once and say what is left. At most 40 actions fit in one reply.";
}

void cu_add_system_note(Json& body) {
    const std::string note = cu_system_note();
    const Json* sys = body.find("system");
    if (sys && sys->is_string()) {
        body.set("system", sys->str().empty() ? note : sys->str() + "\n\n" + note);
    } else if (sys && sys->is_array()) {
        Json block = Json::object();
        block.set("type", "text");
        block.set("text", note);
        body.find("system")->push(std::move(block));
    } else {
        body.set("system", note);
    }
}

ToolResult ComputerUse::run(const std::string& action, const Json& input) {
    std::lock_guard<std::mutex> one(run_lock_);
    if (!backend_) return fail("Computer use is not available on this PC.");
    if (stopped_.load()) return fail(kStoppedText);
    int sw = 0, sh = 0;
    if (!backend_->screen_size(sw, sh) || sw <= 0 || sh <= 0) {
        const std::string why = backend_->last_error();
        return fail(why.empty() ? "The screen could not be read." : why);
    }
    const CuScale sc = cu_scale(sw, sh);
    if (!input.is_object()) return fail("The arguments must be a JSON object.");

    static const std::set<std::string> kKnown = {
        "screenshot", "zoom", "left_click", "right_click", "middle_click", "double_click", "triple_click",
        "left_click_drag", "mouse_move", "left_mouse_down", "left_mouse_up", "cursor_position", "scroll", "type",
        "key", "hold_key", "wait"};
    if (!kKnown.count(action)) return fail("There is no computer action called " + utf8_prefix(action, 30) + ".");

    {
        std::lock_guard<std::mutex> g(lock_);
        if (actions_ >= kMaxActions) {
            return fail(std::to_string(kMaxActions) +
                        " actions are the most for one task. Stop here, say what is done and what is left, and let the "
                        "person ask again to go on.");
        }
    }

    // Check the arguments first, so the person is never asked about a call that could not run anyway.
    CuParsed p;
    if (std::string bad = parse_call(action, input, sc, p); !bad.empty()) return fail(bad);
    // Aether never touches its own windows (so it cannot change its own settings or answer its own questions).
    if (p.needs_keyboard && backend_->keyboard_is_own()) {
        return fail("Aether's own window has the keyboard. Switch to the app you want to work in first; Aether's own windows are off limits.");
    }
    for (int i = 0; i < p.points; ++i) {
        const std::string own = backend_->own_window_at(p.px[i], p.py[i]);
        if (!own.empty()) return fail(own);
    }

    // Ask when the person's mode or the risk says so.
    // On Aether's own PC nothing real can break, so no key is risky there.
    const std::string risk = backend_->sandboxed() ? std::string() : cu_risk(action, input);
    const std::string describe = cu_describe(action, input);
    CuMode mode_now;
    bool allowed_now;
    {
        std::lock_guard<std::mutex> g(lock_);
        mode_now = mode_;
        allowed_now = task_allowed_;
    }
    const bool quiet = action == "wait" || action == "cursor_position";
    bool need = !risk.empty();
    if (!need && !quiet && mode_now != CuMode::Always && !allowed_now) need = true;  // "allow this request" covers the rest
    if (need) {
        CuAsk q;
        q.id = new_id().substr(0, 8);
        q.risky = !risk.empty();
        q.summary = (mode_now == CuMode::Task && !allowed_now && risk.empty())
                        ? "Let Aether use the mouse and keyboard for this request? First: " + describe
                        : describe;
        q.why = q.risky ? risk : "";
        const CuAnswer a = ask_person(q);
        if (a == CuAnswer::Stop || stopped_.load()) {
            stopped_ = true;
            return fail(kStoppedText);
        }
        if (a == CuAnswer::Skip) {
            return fail("The person did not allow this action" + std::string(q.risky ? " (it looked risky)" : "") +
                        ". Do not repeat it. Say what you wanted to do and ask them what to do instead.");
        }
        if (a == CuAnswer::AllowTask || (a == CuAnswer::Allow && mode_now == CuMode::Task && !q.risky)) {
            if (!q.risky) {
                std::lock_guard<std::mutex> g(lock_);
                task_allowed_ = true;
            }
        }
    }

    {
        std::lock_guard<std::mutex> g(lock_);
        active_ = true;
        ++actions_;
    }
    backend_->show(true, backend_->sandboxed() ? "Aether is using its own PC" : "Aether is using your computer");
    ToolResult r = perform(action, p, sc);
    if (stopped_.load()) return fail(kStoppedText);
    if (!r.ok) {
        const std::string why = backend_->last_error();
        if (!why.empty()) r.text += " " + why;
    }
    return r;
}

ToolResult ComputerUse::perform(const std::string& a, const CuParsed& p, const CuScale& sc) {
    CuBackend& b = *backend_;
    const auto sleep_ms = [&](int ms) {
        for (int t = 0; t < ms && !stopped_.load(); t += 25) std::this_thread::sleep_for(std::chrono::milliseconds(std::min(25, ms - t)));
    };
    const auto done = [&](const std::string& text) {
        sleep_ms(pause_ms_);
        if (stopped_.load()) return fail(kStoppedText);
        return shot_result(text + " Here is the screen now.", true, 0, 0, 0, 0);
    };
    if (a == "screenshot") {
        return shot_result(std::string(backend_->sandboxed() ? "Screenshot of Aether's PC, " : "Screenshot of the main screen, ") + std::to_string(sc.shot_w) + " by " + std::to_string(sc.shot_h) + ".", true, 0, 0, 0, 0);
    }
    if (a == "zoom") return shot_result("Zoomed in. Coordinates stay in the full screenshot's space.", true, p.rect[0], p.rect[1], p.rect[2], p.rect[3]);
    if (a == "cursor_position") {
        int x = 0, y = 0;
        if (!b.cursor(x, y)) return fail("The mouse position could not be read.");
        const int mx = std::clamp(static_cast<int>(static_cast<double>(x) * sc.shot_w / sc.screen_w), 0, sc.shot_w - 1);
        const int my = std::clamp(static_cast<int>(static_cast<double>(y) * sc.shot_h / sc.screen_h), 0, sc.shot_h - 1);
        return {true, "X=" + std::to_string(mx) + ", Y=" + std::to_string(my), "", ""};
    }
    if (a == "wait") {
        sleep_ms(static_cast<int>(p.seconds * 1000));
        return done("Waited " + seconds_text(p.seconds) + ".");
    }
    if (a == "mouse_move") {
        if (!b.move(p.px[0], p.py[0])) return fail("The mouse could not be moved.");
        return done("Moved the mouse.");
    }
    if (a == "left_mouse_down" || a == "left_mouse_up") {
        int x = 0, y = 0;
        if (a == "left_mouse_down" && b.cursor(x, y)) {
            const std::string own = b.own_window_at(x, y);
            if (!own.empty()) return fail(own);
        }
        if (!b.button('l', a == "left_mouse_down")) return fail("The mouse button could not be used.");
        return done(a == "left_mouse_down" ? "The left mouse button is held down." : "The left mouse button is up.");
    }
    if (a == "left_click" || a == "right_click" || a == "middle_click" || a == "double_click" || a == "triple_click") {
        const char button = a == "right_click" ? 'r' : a == "middle_click" ? 'm' : 'l';
        const int clicks = a == "double_click" ? 2 : a == "triple_click" ? 3 : 1;
        int x = p.px[0], y = p.py[0];
        if (!p.has_point) {
            if (!b.cursor(x, y)) return fail("The mouse position could not be read.");
            const std::string own = b.own_window_at(x, y);
            if (!own.empty()) return fail(own);
        }
        if (!b.click(x, y, button, clicks, p.mods)) return fail("The click could not be sent.");
        return done("Clicked.");
    }
    if (a == "left_click_drag") {
        if (!b.drag(p.px[0], p.py[0], p.px[1], p.py[1], p.mods)) return fail("The drag could not be sent.");
        return done("Dragged.");
    }
    if (a == "scroll") {
        int x = p.px[0], y = p.py[0];
        if (!p.has_point && !b.cursor(x, y)) return fail("The mouse position could not be read.");
        if (!p.has_point) {
            const std::string own = b.own_window_at(x, y);
            if (!own.empty()) return fail(own);
        }
        if (!b.scroll(x, y, p.dir, p.amount, p.mods)) return fail("The scroll could not be sent.");
        return done("Scrolled.");
    }
    if (a == "type") {
        if (!b.type_text(p.text)) return fail("The text could not be typed.");
        return done("Typed.");
    }
    if (a == "key") {
        if (!b.key(p.vks, p.repeat)) return fail("The key could not be pressed.");
        return done("Pressed.");
    }
    if (a == "hold_key") {
        if (!b.hold_key(p.vks, p.seconds)) return fail("The key could not be held.");
        return done("Held the key.");
    }
    return fail("That action is not supported.");
}

}  // namespace aether
