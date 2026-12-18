// Computer use: Aether looks at the screen and moves the mouse and keys, through Claude's computer-use tool.
//
// It is off until the person switches the "Computer use" tool on in Settings, and only the Claude API route can use
// it (the others cannot be sent pictures). Every action goes through ComputerUse::run, which decides whether to ask
// first (the person's mode), refuses what is unsafe, runs it on a Backend (the real Windows one, or a stand-in in the
// tests) and sends back a fresh picture of the screen.
//
//  - Modes: ask before every action (default), ask once per task, or always allow. Risky keys (closing windows,
//    deleting, the Windows key) ask even in "always".
//  - Stop: a button on the on-screen bar and in the page, or Ctrl+Alt+Space from any app. After a stop nothing more
//    runs until the person sends their next message.
//  - Aether never clicks or types into its own windows, so it cannot change its own settings or answer its own asks.
//  - At most 40 actions per task.
#pragma once

#include <atomic>
#include <condition_variable>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "json.h"
#include "tools.h"

namespace aether {

struct CuParsed;  // one call's checked arguments (computer.cpp)

// ---- pure helpers (tested with exact numbers)

// The size of the picture the model gets for a screen: the long edge at most 1568 and at most 1.15 million pixels,
// never bigger than the screen.
struct CuScale {
    int screen_w = 0, screen_h = 0;  // real pixels
    int shot_w = 0, shot_h = 0;      // what the model sees; all its coordinates are in this space
};
CuScale cu_scale(int screen_w, int screen_h);
// A point in the model's picture as a screen pixel. False when it is outside the picture.
bool cu_to_screen(const CuScale& s, long long x, long long y, int& sx, int& sy);

// "ctrl+shift+t", "Return", "alt+F4" as Windows virtual-key codes (modifiers first). False with error set for a name
// it does not know, an empty combo or more than 4 keys.
bool cu_parse_key(const std::string& text, std::vector<unsigned short>& vks, std::string& error);

// Why this call needs the person's OK even in "always allow" mode; empty when it does not.
std::string cu_risk(const std::string& action, const Json& input);
// What the person is asked, in words: "Click at (412, 230)".
std::string cu_describe(const std::string& action, const Json& input);
// Whether the action only looks (no change to the screen).
bool cu_is_look(const std::string& action);

// Removes every picture from the tool results in messages except the newest `keep`, so a long task stays small.
void cu_prune_images(Json& messages, int keep);

enum class CuMode { Each, Task, Always };
const char* cu_mode_name(CuMode m);  // "each", "task", "always"
bool cu_mode_from(const std::string& name, CuMode& out);

// ---- the stand-in boundary: everything that touches the real screen, mouse, keyboard and the bar on screen

struct CuAsk {
    std::string id;       // matches the answer
    std::string summary;  // "Click at (412, 230)"
    std::string why;      // the model's reason, or the risk text
    bool risky = false;
};
enum class CuAnswer { Allow, AllowTask, Skip, Stop };

class CuBackend {
public:
    virtual ~CuBackend() = default;
    // Set by ComputerUse: true once the person pressed Stop (loops inside the backend check it).
    std::function<bool()> stopped;
    // Set by ComputerUse: the on-screen bar and the hotkey call these.
    std::function<void(const std::string& id, CuAnswer)> on_answer;
    std::function<void()> on_stop;

    virtual bool screen_size(int& w, int& h) = 0;
    // The rectangle x0,y0,x1,y1 (screen pixels) scaled to out_w x out_h, as a JPEG, with the mouse pointer drawn in.
    virtual bool capture(int x0, int y0, int x1, int y1, int out_w, int out_h, std::string& jpeg, std::string& error) = 0;
    virtual bool cursor(int& x, int& y) = 0;
    virtual bool move(int x, int y) = 0;
    // button: 'l', 'r' or 'm'; clicks 1 to 3; modifiers are virtual keys held during the click.
    virtual bool click(int x, int y, char button, int clicks, const std::vector<unsigned short>& modifiers) = 0;
    virtual bool button(char which, bool down) = 0;  // left_mouse_down / left_mouse_up
    virtual bool drag(int x0, int y0, int x1, int y1, const std::vector<unsigned short>& modifiers) = 0;
    // dir: 'u' 'd' 'l' 'r'
    virtual bool scroll(int x, int y, char dir, int amount, const std::vector<unsigned short>& modifiers) = 0;
    virtual bool type_text(const std::string& utf8) = 0;
    virtual bool key(const std::vector<unsigned short>& vks, int repeat) = 0;
    virtual bool hold_key(const std::vector<unsigned short>& vks, double seconds) = 0;
    // Words when this point on screen belongs to Aether itself (so the click is refused); empty when it is free.
    virtual std::string own_window_at(int x, int y) = 0;
    // True when the window that has the keyboard is one of Aether's.
    virtual bool keyboard_is_own() = 0;
    // The frame and bar on screen. show: while Aether is in control. ask: shows the question and its buttons
    // (nullptr hides them). release_all lets go of any key or mouse button still held.
    virtual void show(bool on, const std::string& line) = 0;
    virtual void ask(const CuAsk* question) = 0;
    virtual void release_all() = 0;

    // ---- where it works (the routing backend has two places: the person's real screen and Aether's own PC)
    // "desktop" (the person's screen) or "aether" (a small virtual PC only Aether uses).
    virtual std::string target() const { return "desktop"; }
    virtual bool set_target(const std::string& t, std::string& error) {
        if (t == "desktop") return true;
        error = "This build has no PC of its own for Aether.";
        return false;
    }
    // True when nothing here can hurt the person's own things (Aether's own PC): risky keys do not force a question.
    virtual bool sandboxed() const { return false; }
    // Facts for the page about Aether's PC: {"installed", "state", "why", ...}. An empty object when there is none.
    virtual Json info() { return Json::object(); }
    // Why the last call failed, in words for the model and the person; empty when there is nothing to add.
    virtual std::string last_error() { return ""; }
    // A button on the page: "view" (open its window) or "stop" (shut it down). Empty on success, else words.
    virtual std::string pc_action(const std::string&) { return "Aether has no PC of its own here."; }
};

// What the model is told on a reply that may use the computer, and the call that adds it to a Messages API body's
// "system" (a string, a list of blocks, or missing).
const char* cu_system_note();
void cu_add_system_note(Json& body);
// Whether the computer tool is aimed at Aether's own PC (the note then says so). Set by ComputerUse.
void cu_set_own_pc(bool own);

// The real Windows backend (Windows only; elsewhere it returns nullptr).
std::unique_ptr<CuBackend> make_windows_backend();

// ---- the gate

class ComputerUse {
public:
    static constexpr int kMaxActions = 40;
    static constexpr int kAskTimeoutS = 300;

    // backend may be null: every call then says the screen is not available.
    ComputerUse(std::filesystem::path data_dir, std::unique_ptr<CuBackend> backend);
    ~ComputerUse();

    // {"mode":"each","active":bool,"stopped":bool,"actions":n,"max":40,"pending":null|{id,summary,why,risky},
    //  "available":bool,"hotkey":"Ctrl+Alt+Space","target":"aether"|"desktop","pc":{installed,state,why,...}}
    Json state() const;
    bool available() const { return backend_ != nullptr; }
    // Applies {"mode": "each"|"task"|"always"} (for the current target) and/or {"target": "aether"|"desktop"}. Throws std::invalid_argument with words the person can read.
    Json update(const Json& patch);
    CuMode mode() const;

    // A new reply starts (a new task): the action count and a Stop from before are cleared.
    void begin_task();
    // The reply is over: the frame goes, held keys are let go.
    void end_task();

    // The page's buttons for Aether's own PC ("view", "stop"). Empty on success, else words.
    std::string pc_action(const std::string& action) { return backend_ ? backend_->pc_action(action) : "Computer use is not available."; }

    // The person's answer to the pending ask (from the page or the bar). False if that ask is gone.
    bool answer(const std::string& id, CuAnswer a);
    // Stop. Safe from any thread; wakes a waiting ask.
    void stop();

    // Runs one action of the computer tool (the member name, such as "left_click", and its input).
    ToolResult run(const std::string& action, const Json& input);

    // Tests only: answer asks directly instead of waiting for a person.
    using AskFn = std::function<CuAnswer(const CuAsk&)>;
    void set_asker(AskFn fn) { asker_ = std::move(fn); }
    // Tests only: no pauses after an action.
    void set_pause_ms(int ms) { pause_ms_ = ms; }

private:
    CuAnswer ask_person(const CuAsk& q);
    ToolResult shot_result(const std::string& text, bool with_image, int x0, int y0, int x1, int y1);
    ToolResult perform(const std::string& action, const CuParsed& p, const CuScale& sc);
    bool is_stopped() const { return stopped_.load(); }
    void save() const;

    std::filesystem::path dir_;
    std::unique_ptr<CuBackend> backend_;
    mutable std::mutex lock_;
    std::condition_variable cv_;
    CuMode mode_ = CuMode::Each;        // the current target's mode
    CuMode modes_[2] = {CuMode::Each, CuMode::Always};  // [0] the real screen, [1] Aether's own PC (nothing real can break there)
    int target_index() const { return backend_ && backend_->target() == "aether" ? 1 : 0; }
    std::atomic<bool> stopped_{false};
    bool active_ = false;
    bool task_allowed_ = false;
    int actions_ = 0;
    int asks_ = 0;
    std::unique_ptr<CuAsk> pending_;
    bool has_answer_ = false;
    CuAnswer answer_ = CuAnswer::Skip;
    std::mutex run_lock_;  // one action at a time
    AskFn asker_;
    int pause_ms_ = 350;
};

}  // namespace aether
