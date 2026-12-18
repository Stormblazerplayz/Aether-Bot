// Tests computer use without a real screen: the picture size and click mapping, key names, which keys are risky, the
// words the person is asked, the picture pruning, the tool definition, and the gate (asks per mode, Skip, Stop, the
// 40-action limit, Aether's own windows, bad arguments) against a stand-in screen that records what it was told to do.
#include <cstdio>
#include <stdexcept>
#include <filesystem>
#include <string>
#include <vector>

#include "computer.h"
#include "computer_mcp.h"
#include "json.h"
#include "tools.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

static Json parse(const char* text) {
    Json j;
    std::string error;
    if (!Json::parse(text, j, &error)) std::printf("bad json in test: %s\n", text);
    return j;
}

// A screen that is only a list of what happened.
class FakeScreen : public CuBackend {
public:
    int w = 1920, h = 1080;
    std::vector<std::string> log;
    std::string own_at;      // when set, every point belongs to Aether and this is the refusal
    bool keyboard_own = false;
    bool shown = false;
    int asks_shown = 0;

    bool screen_size(int& ow, int& oh) override { ow = w; oh = h; return true; }
    bool capture(int x0, int y0, int x1, int y1, int ow, int oh, std::string& jpeg, std::string&) override {
        log.push_back("capture " + std::to_string(x0) + "," + std::to_string(y0) + "," + std::to_string(x1) + "," +
                      std::to_string(y1) + " -> " + std::to_string(ow) + "x" + std::to_string(oh));
        jpeg = "JPEGDATA";
        return true;
    }
    bool cursor(int& x, int& y) override { x = 100; y = 200; return true; }
    bool move(int x, int y) override { log.push_back("move " + std::to_string(x) + "," + std::to_string(y)); return true; }
    bool click(int x, int y, char b, int n, const std::vector<unsigned short>& m) override {
        log.push_back(std::string("click ") + std::to_string(x) + "," + std::to_string(y) + " " + b + " x" + std::to_string(n) + " mods" + std::to_string(m.size()));
        return true;
    }
    bool button(char, bool down) override { log.push_back(down ? "down" : "up"); return true; }
    bool drag(int a, int b, int c, int d, const std::vector<unsigned short>&) override {
        log.push_back("drag " + std::to_string(a) + "," + std::to_string(b) + "->" + std::to_string(c) + "," + std::to_string(d));
        return true;
    }
    bool scroll(int x, int y, char dir, int n, const std::vector<unsigned short>&) override {
        log.push_back(std::string("scroll ") + std::to_string(x) + "," + std::to_string(y) + " " + dir + std::to_string(n));
        return true;
    }
    bool type_text(const std::string& t) override { log.push_back("type " + t); return true; }
    bool key(const std::vector<unsigned short>& v, int r) override {
        std::string s = "key";
        for (auto k : v) s += " " + std::to_string(k);
        log.push_back(s + " x" + std::to_string(r));
        return true;
    }
    bool hold_key(const std::vector<unsigned short>&, double s) override { log.push_back("hold " + std::to_string(static_cast<int>(s))); return true; }
    std::string own_window_at(int, int) override { return own_at; }
    bool keyboard_is_own() override { return keyboard_own; }
    void show(bool on, const std::string&) override { shown = on; }
    void ask(const CuAsk* q) override { if (q) ++asks_shown; }
    void release_all() override { log.push_back("release_all"); }

    int count(const std::string& prefix) const {
        int n = 0;
        for (const auto& l : log) n += l.rfind(prefix, 0) == 0;
        return n;
    }
};

struct Rig {
    fs::path dir;
    FakeScreen* screen = nullptr;
    std::unique_ptr<ComputerUse> cu;
    std::vector<CuAsk> asked;
    CuAnswer reply = CuAnswer::Allow;

    explicit Rig(const std::string& name) {
        dir = fs::temp_directory_path() / ("aether_cu_" + name + "_" + new_id().substr(0, 6));
        fs::create_directories(dir);
        auto s = std::make_unique<FakeScreen>();
        screen = s.get();
        cu = std::make_unique<ComputerUse>(dir, std::move(s));
        cu->set_pause_ms(0);
        cu->set_asker([this](const CuAsk& q) { asked.push_back(q); return reply; });
        cu->begin_task();
    }
    ~Rig() {
        cu.reset();
        std::error_code ec;
        fs::remove_all(dir, ec);
    }
    ToolResult run(const char* action, const char* input = "{}") { return cu->run(action, parse(input)); }
    void mode(const char* m) { Json j = Json::object(); j.set("mode", m); cu->update(j); }
};

static void test_scale() {
    CuScale s = cu_scale(1920, 1080);
    CHECK(s.shot_w == 1429 && s.shot_h == 804);
    s = cu_scale(1280, 720);
    CHECK(s.shot_w == 1280 && s.shot_h == 720);
    s = cu_scale(3840, 2160);
    CHECK(s.shot_w == 1429 && s.shot_h == 804);
    s = cu_scale(1024, 768);
    CHECK(s.shot_w == 1024 && s.shot_h == 768);
    s = cu_scale(0, 0);
    CHECK(s.shot_w == 0);

    CuScale t = cu_scale(1920, 1080);
    int x = -1, y = -1;
    CHECK(cu_to_screen(t, 0, 0, x, y) && x == 0 && y == 0);
    CHECK(cu_to_screen(t, 1428, 803, x, y) && x == 1919 && y == 1079);
    CHECK(cu_to_screen(t, 714, 402, x, y) && x == 960 && y == 540);
    CHECK(!cu_to_screen(t, 1429, 0, x, y));
    CHECK(!cu_to_screen(t, 0, 804, x, y));
    CHECK(!cu_to_screen(t, -1, 5, x, y));
    CuScale same = cu_scale(1280, 720);
    CHECK(cu_to_screen(same, 640, 360, x, y) && x == 640 && y == 360);
}

static void test_keys() {
    std::vector<unsigned short> v;
    std::string e;
    CHECK(cu_parse_key("Return", v, e) && v == std::vector<unsigned short>{0x0D});
    CHECK(cu_parse_key("ctrl+s", v, e) && v == (std::vector<unsigned short>{0x11, 'S'}));
    CHECK(cu_parse_key("Ctrl+Shift+T", v, e) && v == (std::vector<unsigned short>{0x11, 0x10, 'T'}));
    CHECK(cu_parse_key("s+ctrl", v, e) && v == (std::vector<unsigned short>{0x11, 'S'}));  // modifiers go first
    CHECK(cu_parse_key("alt+F4", v, e) && v == (std::vector<unsigned short>{0x12, 0x73}));
    CHECK(cu_parse_key("Page_Down", v, e) && v == std::vector<unsigned short>{0x22});
    CHECK(cu_parse_key("super", v, e) && v == std::vector<unsigned short>{0x5B});
    CHECK(cu_parse_key("5", v, e) && v == std::vector<unsigned short>{'5'});
    CHECK(cu_parse_key("F12", v, e) && v == std::vector<unsigned short>{0x7B});
    CHECK(!cu_parse_key("", v, e) && has(e, "Give the key"));
    CHECK(!cu_parse_key("ctrl+banana", v, e) && has(e, "banana"));
    CHECK(!cu_parse_key("a+b", v, e) && has(e, "one main key"));
    CHECK(!cu_parse_key("ctrl+alt+shift+super+a", v, e));  // 5 keys
    CHECK(!cu_parse_key("F25", v, e));
}

static void test_risk_and_words() {
    CHECK(!cu_risk("key", parse("{\"text\":\"ctrl+s\"}")).empty() == false);
    CHECK(!cu_risk("key", parse("{\"text\":\"alt+F4\"}")).empty());
    CHECK(!cu_risk("key", parse("{\"text\":\"ctrl+w\"}")).empty());
    CHECK(!cu_risk("key", parse("{\"text\":\"Delete\"}")).empty());
    CHECK(!cu_risk("key", parse("{\"text\":\"super\"}")).empty());
    CHECK(!cu_risk("hold_key", parse("{\"text\":\"super\",\"duration\":1}")).empty());
    CHECK(cu_risk("key", parse("{\"text\":\"Return\"}")).empty());
    CHECK(cu_risk("left_click", parse("{\"coordinate\":[1,2]}")).empty());
    CHECK(cu_risk("type", parse("{\"text\":\"delete\"}")).empty());
    CHECK(cu_risk("key", parse("{\"text\":\"???\"}")).empty());  // an unknown key is refused elsewhere

    CHECK(cu_describe("left_click", parse("{\"coordinate\":[412,230]}")) == "Click at (412, 230)");
    CHECK(cu_describe("double_click", parse("{}")) == "Double-click where the mouse is");
    CHECK(cu_describe("screenshot", parse("{}")) == "Look at the screen");
    CHECK(cu_describe("type", parse("{\"text\":\"hi\\nthere\"}")) == "Type \"hi there\"");
    CHECK(cu_describe("key", parse("{\"text\":\"ctrl+s\"}")) == "Press ctrl+s");
    CHECK(cu_describe("scroll", parse("{\"scroll_direction\":\"up\",\"scroll_amount\":5,\"coordinate\":[10,20]}")) == "Scroll up 5 at (10, 20)");
    CHECK(cu_describe("left_click_drag", parse("{\"start_coordinate\":[1,2],\"coordinate\":[3,4]}")) == "Drag from (1, 2) to (3, 4)");
    CHECK(cu_describe("wait", parse("{\"duration\":2}")) == "Wait 2 s");
    std::string longtext(200, 'a');
    CHECK(has(cu_describe("type", parse(("{\"text\":\"" + longtext + "\"}").c_str())), "...\""));
    CHECK(cu_is_look("screenshot") && cu_is_look("zoom") && !cu_is_look("left_click") && !cu_is_look("type"));

    CuMode m;
    CHECK(cu_mode_from("task", m) && m == CuMode::Task);
    CHECK(!cu_mode_from("sometimes", m));
    CHECK(std::string(cu_mode_name(CuMode::Always)) == "always");
}

static void test_tool_definition() {
    ToolSpec spec = *find_tool_spec("computer");
    CHECK(spec.risky);
    Json j = anthropic_tools({spec});
    CHECK(j.size() == 1 && j.items()[0].get_str("type") == "computer_toolset_20260801");
    CHECK(j.items()[0].find("name") == nullptr && j.items()[0].find("display_width_px") == nullptr);

    fs::path dir = fs::temp_directory_path() / ("aether_cu_tools_" + new_id().substr(0, 6));
    fs::create_directories(dir);
    {
        ToolBox box(dir);
        CHECK(!box.enabled("computer"));  // off until switched on, unlike every other tool
        CHECK(box.enabled("calculator"));
        bool listed = false;
        for (const ToolSpec& t : box.enabled_tools(true)) listed = listed || t.name == "computer";
        CHECK(!listed);
        ToolResult off = box.run_computer("screenshot", parse("{}"));
        CHECK(!off.ok && has(off.text, "switched off"));
        Json patch = parse("{\"on\":{\"computer\":true}}");
        box.update(patch);
        CHECK(box.enabled("computer"));
        listed = false;
        bool listed_plain = false;
        for (const ToolSpec& t : box.enabled_tools(true)) listed = listed || t.name == "computer";
        for (const ToolSpec& t : box.enabled_tools()) listed_plain = listed_plain || t.name == "computer";
        CHECK(listed && !listed_plain);  // only the route that asks for it gets it
        CHECK(!box.run_computer("screenshot", parse("{}")).ok);  // not wired
        int begun = 0, ended = 0;
        box.set_computer([](const std::string& a, const Json&) { return ToolResult{true, "did " + a}; }, [&] { ++begun; }, [&] { ++ended; });
        ToolResult r = box.run_computer("left_click", parse("{}"));
        CHECK(r.ok && r.text == "did left_click");
        box.begin_reply();
        box.end_reply();
        CHECK(begun == 1 && ended == 1);
        CHECK(!box.run("computer", parse("{}")).ok);
    }
    {
        ToolBox again(dir);
        CHECK(again.enabled("computer"));  // kept between runs
    }
    std::error_code ec;
    fs::remove_all(dir, ec);
}

static void test_prune() {
    Json messages = parse(
        "[{\"role\":\"user\",\"content\":[{\"type\":\"image\",\"source\":{\"type\":\"base64\",\"data\":\"CHAT\"}}]},"
        "{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"a\",\"content\":[{\"type\":\"text\",\"text\":\"1\"},{\"type\":\"image\",\"source\":{\"data\":\"P1\"}}]}]},"
        "{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"b\",\"content\":[{\"type\":\"image\",\"source\":{\"data\":\"P2\"}}]}]},"
        "{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"c\",\"content\":[{\"type\":\"image\",\"source\":{\"data\":\"P3\"}}]},"
        "{\"type\":\"tool_result\",\"tool_use_id\":\"d\",\"content\":\"plain text result\"}]}]");
    cu_prune_images(messages, 2);
    const std::string dump = messages.dump();
    CHECK(!has(dump, "P1"));                 // the oldest picture is gone
    CHECK(has(dump, "P2") && has(dump, "P3"));
    CHECK(has(dump, "CHAT"));                // a picture the person attached is never touched
    CHECK(has(dump, "an older screenshot was removed"));
    CHECK(has(dump, "plain text result"));
    cu_prune_images(messages, 0);
    CHECK(!has(messages.dump(), "P2") && !has(messages.dump(), "P3") && has(messages.dump(), "CHAT"));
}

static void test_modes() {
    {
        Rig r("each");  // the default: ask before every action
        CHECK(r.cu->mode() == CuMode::Each);
        ToolResult a = r.run("screenshot");
        CHECK(a.ok && !a.image.empty() && a.image_type == "image/jpeg");
        CHECK(a.image == base64_encode("JPEGDATA"));
        CHECK(r.asked.size() == 1 && r.asked[0].summary == "Look at the screen" && !r.asked[0].risky);
        CHECK(r.run("left_click", "{\"coordinate\":[714,402]}").ok);
        CHECK(r.asked.size() == 2 && r.asked[1].summary == "Click at (714, 402)");
        CHECK(r.screen->count("click 960,540 l x1") == 1);
        CHECK(r.run("wait", "{\"duration\":0}").ok);       // waiting and asking where the mouse is need no OK
        CHECK(r.run("cursor_position").ok);
        CHECK(r.asked.size() == 2);
        CHECK(r.screen->shown);
        r.cu->end_task();
        CHECK(!r.screen->shown && r.screen->count("release_all") >= 1);
    }
    {
        Rig r("task");  // ask once, then go
        r.mode("task");
        CHECK(r.run("screenshot").ok);
        CHECK(r.asked.size() == 1 && has(r.asked[0].summary, "for this request"));
        CHECK(r.run("left_click", "{\"coordinate\":[10,10]}").ok);
        CHECK(r.run("type", "{\"text\":\"hello\"}").ok);
        CHECK(r.asked.size() == 1);  // no more asks
        r.cu->begin_task();          // a new request asks again
        CHECK(r.run("screenshot").ok);
        CHECK(r.asked.size() == 2);
        r.reply = CuAnswer::Skip;    // saying no to the plan means the task is still not allowed
        r.cu->begin_task();
        ToolResult no = r.run("screenshot");
        CHECK(!no.ok && has(no.text, "did not allow"));
        CHECK(r.run("screenshot").ok == false);
        CHECK(r.asked.size() == 4);
    }
    {
        Rig r("always");
        r.mode("always");
        CHECK(r.run("screenshot").ok && r.run("left_click", "{\"coordinate\":[1,1]}").ok && r.run("type", "{\"text\":\"x\"}").ok);
        CHECK(r.asked.empty());
        ToolResult risky = r.run("key", "{\"text\":\"alt+F4\"}");  // risky ones still ask
        CHECK(risky.ok && r.asked.size() == 1 && r.asked[0].risky && has(r.asked[0].why, "closes"));
        r.reply = CuAnswer::Skip;
        ToolResult denied = r.run("key", "{\"text\":\"Delete\"}");
        CHECK(!denied.ok && has(denied.text, "risky") && r.screen->count("key") == 1);
        r.reply = CuAnswer::AllowTask;  // "allow this task" never covers a risky step
        CHECK(r.run("key", "{\"text\":\"ctrl+w\"}").ok);
        CHECK(r.run("key", "{\"text\":\"ctrl+w\"}").ok);
        CHECK(r.asked.size() == 4);
    }
    {
        Rig r("each-task");  // "allow this request" in the default mode covers the rest of that request
        r.reply = CuAnswer::AllowTask;
        CHECK(r.run("screenshot").ok && r.asked.size() == 1);
        CHECK(r.run("left_click", "{\"coordinate\":[5,5]}").ok && r.asked.size() == 1);
        r.reply = CuAnswer::Skip;
        CHECK(!r.run("key", "{\"text\":\"alt+F4\"}").ok && r.asked.size() == 2);  // risky still asks
        r.cu->begin_task();                                                        // the next request asks again
        r.reply = CuAnswer::Allow;
        CHECK(r.run("screenshot").ok && r.asked.size() == 3);
        CHECK(r.run("screenshot").ok && r.asked.size() == 4);                      // a plain Allow covers one action only
    }
    {
        Rig r("mode-save");
        r.mode("always");
        ComputerUse again(r.dir, nullptr);
        CHECK(again.mode() == CuMode::Always);  // kept between runs
        bool threw = false;
        try { Json j = Json::object(); j.set("mode", "whenever"); again.update(j); } catch (const std::invalid_argument&) { threw = true; }
        CHECK(threw);
        Json st = again.state();
        CHECK(st.get_str("mode") == "always" && !st.at("available").boolean(true) && st.at("max").integer() == 40);
        CHECK(!again.run("screenshot", parse("{}")).ok);  // no screen: a plain refusal
    }
}

static void test_stop_and_limits() {
    {
        Rig r("stop");
        r.reply = CuAnswer::Stop;
        ToolResult a = r.run("left_click", "{\"coordinate\":[5,5]}");
        CHECK(!a.ok && has(a.text, "pressed Stop"));
        CHECK(r.screen->count("click") == 0);
        r.reply = CuAnswer::Allow;
        CHECK(!r.run("screenshot").ok);  // stays stopped for the rest of the reply
        CHECK(r.screen->count("capture") == 0);
        r.cu->begin_task();              // the person's next message starts fresh
        CHECK(r.run("screenshot").ok);
        r.cu->stop();
        CHECK(r.cu->state().at("stopped").boolean(false));
        CHECK(!r.run("screenshot").ok);
    }
    {
        Rig r("limit");
        r.mode("always");
        for (int i = 0; i < ComputerUse::kMaxActions; ++i) CHECK(r.run("mouse_move", "{\"coordinate\":[3,3]}").ok);
        ToolResult more = r.run("mouse_move", "{\"coordinate\":[3,3]}");
        CHECK(!more.ok && has(more.text, "40 actions"));
        CHECK(r.cu->state().at("actions").integer() == 40);
        r.cu->begin_task();
        CHECK(r.run("mouse_move", "{\"coordinate\":[3,3]}").ok);
    }
    {
        Rig r("stoplate");  // Stop pressed while the person is being asked
        r.mode("always");
        r.cu->set_asker([&r](const CuAsk&) { r.cu->stop(); return CuAnswer::Allow; });
        ToolResult a = r.run("key", "{\"text\":\"alt+F4\"}");
        CHECK(!a.ok && has(a.text, "pressed Stop") && r.screen->count("key") == 0);
    }
}

static void test_refusals() {
    Rig r("refuse");
    r.mode("always");
    // A point outside the picture, a missing point, a bad key: told how to fix it, and nobody is asked.
    ToolResult out = r.run("left_click", "{\"coordinate\":[2000,10]}");
    CHECK(!out.ok && has(out.text, "outside the screen picture") && has(out.text, "1429 by 804"));
    CHECK(!r.run("mouse_move", "{}").ok);
    CHECK(!r.run("left_click", "{\"coordinate\":[\"a\",2]}").ok);
    CHECK(!r.run("key", "{\"text\":\"ctrl+banana\"}").ok);
    CHECK(!r.run("type", "{}").ok);
    CHECK(!r.run("type", ("{\"text\":\"" + std::string(4001, 'x') + "\"}").c_str()).ok);
    CHECK(!r.run("scroll", "{\"scroll_direction\":\"sideways\"}").ok);
    CHECK(!r.run("zoom", "{\"region\":[10,10,5,5]}").ok);
    CHECK(!r.run("zoom", "{\"region\":[0,0,5000,5000,1]}").ok);
    CHECK(!r.run("left_click_drag", "{\"coordinate\":[5,5]}").ok);
    CHECK(!r.run("left_click", "{\"coordinate\":[5,5],\"text\":\"a\"}").ok);  // only modifiers may be held
    CHECK(!r.run("teleport").ok);
    CHECK(r.asked.empty() && r.screen->count("click") == 0 && r.screen->count("type") == 0);

    // Aether's own windows are off limits.
    r.screen->own_at = "That spot belongs to one of Aether's own windows, which Aether cannot use. Work in another app.";
    ToolResult own = r.run("left_click", "{\"coordinate\":[50,50]}");
    CHECK(!own.ok && has(own.text, "own windows") && r.screen->count("click") == 0);
    CHECK(!r.run("left_click", "{}").ok);                        // the mouse is already over Aether
    CHECK(!r.run("left_click_drag", "{\"start_coordinate\":[1,1],\"coordinate\":[9,9]}").ok);
    CHECK(!r.run("scroll", "{\"scroll_direction\":\"down\"}").ok);
    CHECK(r.run("screenshot").ok);                               // looking is fine
    r.screen->own_at.clear();
    r.screen->keyboard_own = true;
    CHECK(!r.run("type", "{\"text\":\"hi\"}").ok && !r.run("key", "{\"text\":\"Return\"}").ok);
    CHECK(r.run("screenshot").ok && r.run("left_click", "{\"coordinate\":[50,50]}").ok);
    CHECK(r.screen->count("type") == 0);
}

static void test_actions() {
    Rig r("actions");
    r.mode("always");
    FakeScreen& s = *r.screen;
    CHECK(r.run("right_click", "{\"coordinate\":[100,100]}").ok && s.count("click 135,135 r x1") == 1);
    CHECK(r.run("double_click", "{\"coordinate\":[100,100],\"text\":\"ctrl\"}").ok && s.count("click 135,135 l x2 mods1") == 1);
    CHECK(r.run("triple_click", "{}").ok && s.count("click 100,200 l x3") == 1);  // where the mouse is
    CHECK(r.run("left_click_drag", "{\"start_coordinate\":[0,0],\"coordinate\":[1428,803]}").ok && s.count("drag 0,0->1919,1079") == 1);
    CHECK(r.run("scroll", "{\"coordinate\":[714,402],\"scroll_direction\":\"down\",\"scroll_amount\":3}").ok && s.count("scroll 960,540 d3") == 1);
    CHECK(r.run("scroll", "{\"scroll_direction\":\"up\",\"scroll_amount\":500}").ok && s.count("scroll 100,200 u50") == 1);  // capped
    CHECK(r.run("type", "{\"text\":\"héllo\\nwörld\"}").ok && s.count("type h") == 1);
    CHECK(r.run("key", "{\"text\":\"ctrl+shift+t\",\"repeat\":3}").ok && s.count("key 17 16 84 x3") == 1);
    CHECK(r.run("key", "{\"text\":\"Return\",\"repeat\":900}").ok && s.count("key 13 x100") == 1);
    CHECK(r.run("hold_key", "{\"text\":\"shift\",\"duration\":0}").ok && s.count("hold 0") == 1);
    CHECK(r.run("left_mouse_down").ok && r.run("left_mouse_up").ok && s.count("down") == 1 && s.count("up") == 1);
    ToolResult pos = r.run("cursor_position");
    CHECK(pos.ok && pos.text == "X=74, Y=148");  // (100,200) on the 1920x1080 screen, in the 1429x804 picture
    // Every acting call hands back a fresh whole-screen picture.
    ToolResult click = r.run("left_click", "{\"coordinate\":[1,1]}");
    CHECK(click.ok && !click.image.empty() && has(click.text, "Here is the screen now"));
    CHECK(s.log.back() == "capture 0,0,1920,1080 -> 1429x804");
    // Zoom: the region comes from the screenshot's space, and the picture is as big as the screenshot allows.
    CHECK(r.run("zoom", "{\"region\":[0,0,714,402]}").ok && s.log.back() == "capture 0,0,960,540 -> 1429x803");
    CHECK(r.run("zoom", "{\"region\":[0,0,1429,100]}").ok && s.log.back() == "capture 0,0,1920,135 -> 1429x100");
    // A small screen is not scaled.
    s.w = 1280;
    s.h = 720;
    CHECK(r.run("screenshot").ok && s.log.back() == "capture 0,0,1280,720 -> 1280x720");
    CHECK(r.run("left_click", "{\"coordinate\":[1279,719]}").ok && s.count("click 1279,719") == 1);
}

// The computer tool as an MCP server for a plan run (Claude Code): the messages it answers, the tool it lists, and how a
// call reaches the gate and comes back with a picture.
static void test_mcp() {
    std::vector<std::string> calls;
    const ComputerMcpRun run = [&](const std::string& action, const Json& input) {
        calls.push_back(action + " " + input.dump());
        if (action == "left_click") return ToolResult{true, "Clicked.", "QUJD", "image/jpeg"};
        return ToolResult{false, "Not allowed."};
    };
    // initialize echoes a version it knows, else the newest it knows
    auto init = computer_mcp_handle(parse("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-03-26\"}}"), run);
    CHECK(init && init->at("id").integer() == 1 && init->at("result").get_str("protocolVersion") == "2025-03-26");
    CHECK(init && init->at("result").at("capabilities").find("tools") != nullptr);
    auto init2 = computer_mcp_handle(parse("{\"id\":\"a\",\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"1999-01-01\"}}"), run);
    CHECK(init2 && init2->at("id").str() == "a" && init2->at("result").get_str("protocolVersion") == "2025-06-18");
    // a notification gets no answer
    CHECK(!computer_mcp_handle(parse("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}"), run));
    // ping, list, unknown
    auto ping = computer_mcp_handle(parse("{\"id\":2,\"method\":\"ping\"}"), run);
    CHECK(ping && ping->find("result") != nullptr);
    auto list = computer_mcp_handle(parse("{\"id\":3,\"method\":\"tools/list\"}"), run);
    CHECK(list && list->at("result").at("tools").size() == 1);
    CHECK(list && list->at("result").at("tools").items()[0].get_str("name") == "computer");
    CHECK(list && list->at("result").at("tools").items()[0].at("inputSchema").at("required").items()[0].str() == "action");
    CHECK(list && list->at("result").at("tools").items()[0].at("inputSchema").at("properties").at("action").at("enum").size() == 17);
    // the notifications tool rides on the same server: listed with the computer, or alone, and called without the computer's gate
    {
        std::string got;
        McpExtra extra;
        extra.tool = notifications_mcp_tool();
        extra.run = [&](const Json& a) {
            got = a.dump();
            return ToolResult{true, "2 notifications"};
        };
        CHECK(extra.tool.get_str("name") == "notifications" && extra.tool.at("inputSchema").at("properties").find("minutes") != nullptr);
        auto both = computer_mcp_handle(parse("{\"id\":30,\"method\":\"tools/list\"}"), run, &extra, true);
        CHECK(both && both->at("result").at("tools").size() == 2);
        auto alone = computer_mcp_handle(parse("{\"id\":31,\"method\":\"tools/list\"}"), run, &extra, false);
        CHECK(alone && alone->at("result").at("tools").size() == 1 && alone->at("result").at("tools").items()[0].get_str("name") == "notifications");
        const size_t before = calls.size();
        auto n = computer_mcp_handle(parse("{\"id\":32,\"method\":\"tools/call\",\"params\":{\"name\":\"notifications\",\"arguments\":{\"minutes\":5}}}"), run, &extra, false);
        CHECK(n && got == "{\"minutes\":5}" && n->at("result").at("content").items()[0].get_str("text") == "2 notifications" && calls.size() == before);
        // without the computer, a call to it is refused and never reaches the gate
        auto no_cu = computer_mcp_handle(parse("{\"id\":33,\"method\":\"tools/call\",\"params\":{\"name\":\"computer\",\"arguments\":{\"action\":\"screenshot\"}}}"), run, &extra, false);
        CHECK(no_cu && no_cu->find("error") != nullptr && calls.size() == before);
        // the notifications tool is not there when no extra is given
        auto no_n = computer_mcp_handle(parse("{\"id\":34,\"method\":\"tools/call\",\"params\":{\"name\":\"notifications\",\"arguments\":{}}}"), run);
        CHECK(no_n && no_n->find("error") != nullptr);
    }
    auto unknown = computer_mcp_handle(parse("{\"id\":4,\"method\":\"resources/list\"}"), run);
    CHECK(unknown && unknown->at("error").at("code").integer() == -32601);
    // a call reaches the gate with the action taken out of the input, and the picture comes back as an image block
    auto call = computer_mcp_handle(parse("{\"id\":5,\"method\":\"tools/call\",\"params\":{\"name\":\"computer\",\"arguments\":{\"action\":\"left_click\",\"coordinate\":[5,6]}}}"), run);
    CHECK(call && calls.size() == 1 && calls[0] == "left_click {\"coordinate\":[5,6]}");
    CHECK(call && !call->at("result").at("isError").boolean(true));
    CHECK(call && call->at("result").at("content").size() == 2);
    CHECK(call && call->at("result").at("content").items()[0].get_str("text") == "Clicked.");
    CHECK(call && call->at("result").at("content").items()[1].get_str("type") == "image");
    CHECK(call && call->at("result").at("content").items()[1].get_str("data") == "QUJD");
    CHECK(call && call->at("result").at("content").items()[1].get_str("mimeType") == "image/jpeg");
    // a refused action is an error result with words (no picture)
    auto refused = computer_mcp_handle(parse("{\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"computer\",\"arguments\":{\"action\":\"key\",\"text\":\"Return\"}}}"), run);
    CHECK(refused && refused->at("result").at("isError").boolean(false) && refused->at("result").at("content").size() == 1);
    // no action, a wrong tool name, a run that throws
    auto none = computer_mcp_handle(parse("{\"id\":7,\"method\":\"tools/call\",\"params\":{\"name\":\"computer\",\"arguments\":{}}}"), run);
    CHECK(none && none->at("result").at("isError").boolean(false) && calls.size() == 2);
    auto wrong = computer_mcp_handle(parse("{\"id\":8,\"method\":\"tools/call\",\"params\":{\"name\":\"bash\",\"arguments\":{}}}"), run);
    CHECK(wrong && wrong->find("error") != nullptr);
    const ComputerMcpRun boom = [](const std::string&, const Json&) -> ToolResult { throw std::runtime_error("x"); };
    auto thrown = computer_mcp_handle(parse("{\"id\":9,\"method\":\"tools/call\",\"params\":{\"name\":\"computer\",\"arguments\":{\"action\":\"screenshot\"}}}"), boom);
    CHECK(thrown && thrown->at("result").at("isError").boolean(false));
    CHECK(computer_mcp_handle(parse("[1]"), run)->find("error") != nullptr);
    // the config for Claude Code, and the system note
    Json cfg = parse(computer_mcp_config("http://127.0.0.1:5/mcp/computer/T").c_str());
    CHECK(cfg.at("mcpServers").at("aether").get_str("type") == "http" &&
          cfg.at("mcpServers").at("aether").get_str("url") == "http://127.0.0.1:5/mcp/computer/T");
    CHECK(std::string(kComputerMcpTool) == "mcp__aether__computer");
    Json body = parse("{\"system\":\"Hi\"}");
    cu_add_system_note(body);
    CHECK(has(body.get_str("system"), "Hi\n\n") && has(body.get_str("system"), "At most 40 actions"));
    Json none_sys = parse("{}");
    cu_add_system_note(none_sys);
    CHECK(has(none_sys.get_str("system"), "computer tool"));
    Json blocks = parse("{\"system\":[{\"type\":\"text\",\"text\":\"Hi\"}]}");
    cu_add_system_note(blocks);
    CHECK(blocks.at("system").size() == 2);
}

int main() {
    test_scale();
    test_keys();
    test_risk_and_words();
    test_tool_definition();
    test_prune();
    test_modes();
    test_stop_and_limits();
    test_refusals();
    test_actions();
    test_mcp();
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed == 0 ? 0 : 1;
}
