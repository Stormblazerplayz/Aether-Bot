// Tests Aether's tools on their own: the calculator, the work-folder fence, which addresses may be
// fetched, page text, the switches (and that a switched-off tool is refused), notes, the to-do list and
// the file tools, in a temporary folder. The network and the shell are stand-ins. Runs on any system.
#include <cstdio>
#include <filesystem>
#include <chrono>
#include <fstream>
#include <string>
#include <thread>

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

static Json args(std::initializer_list<std::pair<const char*, Json>> list) {
    Json j = Json::object();
    for (const auto& kv : list) j.set(kv.first, kv.second);
    return j;
}

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

static std::string calc(const std::string& e) {
    std::string error;
    auto v = calculate(e, error);
    return v ? format_number(*v) : "ERR";
}

static void test_calculator() {
    CHECK(calc("1 + 2 * 3") == "7");
    CHECK(calc("(1 + 2) * 3") == "9");
    CHECK(calc("2 ^ 3 ^ 2") == "512");  // right-associative
    CHECK(calc("-2 ^ 2") == "-4");
    CHECK(calc("10 / 4") == "2.5");
    CHECK(calc("7 % 3") == "1");
    CHECK(calc("sqrt(16) + abs(-3)") == "7");
    CHECK(calc("max(2, 9, 4) - min(5, 1)") == "8");
    CHECK(calc("round(2.5) + floor(1.9) + ceil(1.1)") == "6");
    CHECK(calc("log(1000)") == "3");
    CHECK(calc("ln(e)") == "1");
    CHECK(calc("pi") == "3.141592654" || has(calc("pi"), "3.14159"));
    CHECK(calc("6 × 7") == "42");
    CHECK(calc("8 ÷ 2") == "4");
    CHECK(calc("2 ** 10") == "1024");
    CHECK(calc("1e3 + 1") == "1001");
    CHECK(calc("0.1 + 0.2") == "0.3");
    std::string error;
    CHECK(!calculate("1 / 0", error) && !error.empty());
    CHECK(!calculate("2 +", error));
    CHECK(!calculate("hello", error));
    CHECK(!calculate("(1 + 2", error));
    CHECK(!calculate("", error));
    CHECK(!calculate("sqrt(-1)", error));
}

static void test_paths() {
    std::string error;
    fs::path root = fs::temp_directory_path() / "aether-tools-root";
    auto ok = path_inside(root, "notes/a.txt", error);
    CHECK(ok && *ok == (root / "notes" / "a.txt").lexically_normal());
    auto self = path_inside(root, "", error);
    CHECK(self && *self == root.lexically_normal());
    CHECK(path_inside(root, "a/../b.txt", error).has_value());
    CHECK(!path_inside(root, "../outside.txt", error));
    CHECK(!path_inside(root, "a/../../outside.txt", error));
    CHECK(!path_inside(root, "/etc/passwd", error));
    CHECK(!path_inside(root, "C:\\Windows\\win.ini", error));
    CHECK(!path_inside(root, "C:file.txt", error));

    // A folder link inside the work folder that leads out of it: a file that does not exist yet must not be
    // made through it. (Skipped where this account may not make links.)
    fs::path home = fs::temp_directory_path() / "aether-tools-fence";
    std::error_code ec;
    fs::remove_all(home, ec);
    fs::create_directories(home / "work" / "real", ec);
    fs::create_directories(home / "outside", ec);
    fs::create_directory_symlink(home / "outside", home / "work" / "link", ec);
    if (!ec) {
        CHECK(!path_inside(home / "work", "link/new.txt", error));
        CHECK(!path_inside(home / "work", "link", error));
        CHECK(path_inside(home / "work", "real/new.txt", error).has_value());
    }
    fs::remove_all(home, ec);
}

static void test_urls() {
    std::string error;
    CHECK(fetchable_url("https://example.com/page", error));
    CHECK(fetchable_url("http://en.wikipedia.org/wiki/Moon", error));
    CHECK(!fetchable_url("ftp://example.com/", error));
    CHECK(!fetchable_url("file:///C:/secret.txt", error));
    CHECK(!fetchable_url("http://localhost:8080/", error));
    CHECK(!fetchable_url("http://127.0.0.1/", error));
    CHECK(!fetchable_url("http://192.168.1.1/", error));
    CHECK(!fetchable_url("http://10.0.0.5/", error));
    CHECK(!fetchable_url("http://172.16.0.1/", error));
    CHECK(!fetchable_url("http://169.254.169.254/latest/", error));
    CHECK(!fetchable_url("http://router/", error));
    CHECK(!fetchable_url("http://user:pw@example.com/", error));
    CHECK(!fetchable_url("http://[::1]/", error));
    CHECK(!fetchable_url("example.com", error));
    // Short and odd spellings of this PC and of home addresses are refused too.
    CHECK(!fetchable_url("http://127.1/", error));
    CHECK(!fetchable_url("http://localhost./", error));
    CHECK(!fetchable_url("http://0x7f.0.0.1/", error));
    CHECK(!fetchable_url("http://0177.0.0.1/", error));
    CHECK(!fetchable_url("http://10.1/", error));
    CHECK(!fetchable_url("http://192.168.1/", error));
    CHECK(!fetchable_url("http://127.0.0.1./", error));
    CHECK(!fetchable_url("http://1.2.3.4.5/", error));
    CHECK(!fetchable_url("http://999.1.1.1/", error));
    CHECK(fetchable_url("http://8.8.8.8/", error));
    CHECK(fetchable_url("http://example.com./", error));
    CHECK(fetchable_url("http://93.184.216.34/", error));
}

static void test_page_text() {
    std::string html =
        "<html><head><title>Moon facts</title><style>p{color:red}</style><script>alert('x')</script></head>"
        "<body><h1>The Moon</h1><p>It is 384,400 km away &amp; drifts 3.8 cm a year.</p>"
        "<a href=\"https://nasa.gov/moon\">NASA page</a></body></html>";
    std::string text = page_text(html);
    CHECK(text.rfind("Title: Moon facts\n", 0) == 0);
    CHECK(has(text, "384,400 km away & drifts"));
    CHECK(has(text, "NASA page (https://nasa.gov/moon)"));
    CHECK(!has(text, "alert"));
    CHECK(!has(text, "color:red"));
    CHECK(!has(text, "<p>"));

    std::string long_text(500, 'a');
    std::string clipped = clip_result(long_text, 100);
    CHECK(clipped.size() > 100 && clipped.substr(0, 100) == std::string(100, 'a') && has(clipped, "400"));
    CHECK(clip_result("short", 100) == "short");
}

static void test_toolbox(const fs::path& dir) {
    ToolBox box(dir);
    // Defaults: safe tools on, the two that change things off.
    CHECK(box.enabled("web_search"));
    CHECK(box.enabled("calculator"));
    CHECK(box.enabled("notes"));
    CHECK(box.enabled("read_file"));
    CHECK(!box.enabled("write_file"));
    CHECK(!box.enabled("run_command"));
    CHECK(all_tools().size() == 13);
    Json s = box.settings();
    CHECK(s.at("tools").size() == 13);
    CHECK(box.work_folder() == dir / "work");

    // A switched-off tool is refused and never runs.
    bool ran = false;
    box.set_command([&](const std::string&, const fs::path&, int, std::string&) {
        ran = true;
        return std::optional<std::string>("hi");
    });
    ToolResult refused = box.run("run_command", args({{"command", Json("echo hi")}}));
    CHECK(!refused.ok && has(refused.text, "switched off") && !ran);
    ToolResult refused_write = box.run("write_file", args({{"path", Json("a.txt")}, {"content", Json("x")}}));
    CHECK(!refused_write.ok);
    CHECK(!fs::exists(dir / "work" / "a.txt"));
    CHECK(!box.run("no_such_tool", Json::object()).ok);

    // Switches persist in tools.json and a second ToolBox reads them.
    Json on = Json::object();
    on.set("write_file", true);
    on.set("run_command", true);
    on.set("web_search", false);
    box.update(args({{"on", on}}));
    CHECK(box.enabled("write_file") && box.enabled("run_command") && !box.enabled("web_search"));
    ToolBox again(dir);
    CHECK(again.enabled("write_file") && !again.enabled("web_search"));
    std::vector<ToolSpec> list = again.enabled_tools();
    bool has_search = false;
    for (const ToolSpec& t : list) has_search = has_search || t.name == "web_search";
    CHECK(!has_search && list.size() == 11);
    CHECK(anthropic_tools(list).size() == 11);
    CHECK(openai_tools(list).size() == 11);
    CHECK(openai_tools(list).items()[0].get_str("type") == "function");

    // Bad switches are refused and change nothing.
    bool threw = false;
    try {
        Json bad = Json::object();
        bad.set("teleport", true);
        box.update(args({{"on", bad}}));
    } catch (const std::invalid_argument&) {
        threw = true;
    }
    CHECK(threw);
    threw = false;
    try {
        box.update(args({{"workFolder", Json("relative/folder")}}));
    } catch (const std::invalid_argument&) {
        threw = true;
    }
    CHECK(threw);
    threw = false;
    try {
        box.update(args({{"workFolder", Json((dir / "missing").string())}}));
    } catch (const std::invalid_argument&) {
        threw = true;
    }
    CHECK(threw);

    // Commands go to the injected shell, in the work folder.
    fs::path seen;
    box.set_command([&](const std::string& c, const fs::path& folder, int t, std::string&) {
        ran = true;
        seen = folder;
        return std::optional<std::string>("ran " + c + " for " + std::to_string(t));
    });
    ToolResult cmd = box.run("run_command", args({{"command", Json("dir")}, {"timeout_s", Json(5)}}));
    CHECK(cmd.ok && cmd.text == "ran dir for 5" && seen == box.work_folder());

    // Calculator and time.
    ToolResult c = box.run("calculator", args({{"expression", Json("12 * 12")}}));
    CHECK(c.ok && c.text == "144");
    box.set_clock([] { return std::make_pair(1765584000LL, 60); });  // 2025-12-13 00:00 UTC
    ToolResult t = box.run("get_time", Json::object());
    CHECK(t.ok && t.text == "Saturday 2025-12-13 01:00 (UTC+01:00)");

    // Search and read_page use the stand-ins; read_page checks the address first.
    box.update(args({{"on", args({{"web_search", Json(true)}})}}));
    box.set_search([](const std::string& q, std::string&) { return std::optional<std::string>("results for " + q); });
    int fetches = 0;
    box.set_fetch([&](const std::string& u, std::string&) {
        ++fetches;
        return std::optional<std::string>("page " + u);
    });
    CHECK(box.run("web_search", args({{"query", Json("moon")}})).text == "results for moon");
    CHECK(!box.run("web_search", args({{"query", Json("  ")}})).ok);
    CHECK(box.run("read_page", args({{"url", Json("https://example.com/")}})).text == "page https://example.com/");
    CHECK(!box.run("read_page", args({{"url", Json("http://127.0.0.1:5000/")}})).ok);
    CHECK(fetches == 1);

    // Notes: save, list, read (any case), replace, delete.
    CHECK(box.run("notes", args({{"action", Json("save")}, {"title", Json("Plan")}, {"text", Json("step one")}})).ok);
    CHECK(box.run("notes", args({{"action", Json("save")}, {"title", Json("Ideas")}, {"text", Json("rockets")}})).ok);
    ToolResult notes = box.run("notes", args({{"action", Json("list")}}));
    CHECK(notes.ok && has(notes.text, "Plan") && has(notes.text, "Ideas"));
    CHECK(box.run("notes", args({{"action", Json("read")}, {"title", Json("plan")}})).text == "Plan\n\nstep one");
    box.run("notes", args({{"action", Json("save")}, {"title", Json("Plan")}, {"text", Json("step two")}}));
    CHECK(box.run("notes", args({{"action", Json("read")}, {"title", Json("Plan")}})).text == "Plan\n\nstep two");
    CHECK(box.run("notes", args({{"action", Json("delete")}, {"title", Json("Ideas")}})).ok);
    CHECK(!box.run("notes", args({{"action", Json("read")}, {"title", Json("Ideas")}})).ok);
    CHECK(fs::exists(dir / "notes.json"));

    // To-do: add, done, clear, remove, ids.
    ToolResult added = box.run("todo", args({{"action", Json("add")}, {"text", Json("Write the intro")}}));
    CHECK(added.ok && has(added.text, "[ ] ") && has(added.text, "Write the intro"));
    box.run("todo", args({{"action", Json("add")}, {"text", Json("Check facts")}}));
    Json doc;
    std::string raw;
    {
        std::ifstream in(dir / "todos.json", std::ios::binary);
        raw.assign(std::istreambuf_iterator<char>(in), {});
    }
    CHECK(Json::parse(raw, doc) && doc.at("todos").size() == 2);
    std::string first = doc.at("todos").items()[0].get_str("id");
    CHECK(first.size() == 6);
    ToolResult done = box.run("todo", args({{"action", Json("done")}, {"id", Json(first)}}));
    CHECK(done.ok && has(done.text, "[x] " + first));
    ToolResult cleared = box.run("todo", args({{"action", Json("clear")}}));
    CHECK(cleared.ok && has(cleared.text, "Cleared 1") && !has(cleared.text, "Write the intro"));
    CHECK(!box.run("todo", args({{"action", Json("done")}, {"id", Json("zzzzzz")}})).ok);

    // Files: write, append, read, list, and the fence.
    CHECK(box.run("write_file", args({{"path", Json("docs/plan.md")}, {"content", Json("# Plan\n")}})).ok);
    CHECK(box.run("write_file", args({{"path", Json("docs/plan.md")}, {"content", Json("- one\n")}, {"append", Json(true)}})).ok);
    ToolResult read = box.run("read_file", args({{"path", Json("docs/plan.md")}}));
    CHECK(read.ok && has(read.text, "# Plan\n- one"));
    ToolResult listed = box.run("list_files", args({{"path", Json("")}}));
    CHECK(listed.ok && has(listed.text, "docs"));
    CHECK(!box.run("read_file", args({{"path", Json("../tools.json")}})).ok);
    CHECK(!box.run("write_file", args({{"path", Json("../escape.txt")}, {"content", Json("x")}})).ok);
    CHECK(!fs::exists(dir / "escape.txt"));
    CHECK(!box.run("read_file", args({{"path", Json("nope.txt")}})).ok);

    // Switching a tool off takes effect on the next call.
    box.update(args({{"on", args({{"read_file", Json(false)}})}}));
    CHECK(!box.run("read_file", args({{"path", Json("docs/plan.md")}})).ok);

    // The chat notes.
    CHECK(ToolBox::note("web_search", args({{"query", Json("moon")}})) == "Searched the web for \"moon\"");
    CHECK(ToolBox::note("run_command", args({{"command", Json("dir")}})) == "Command: \"dir\"");
}

static void test_agent(const fs::path& dir) {
    ToolBox box(dir);
    Json on = Json::object();
    on.set("write_file", true);
    on.set("edit_file", true);
    on.set("run_command", true);
    box.update(args({{"on", on}}));
    box.set_command([](const std::string& c, const fs::path&, int, std::string&) -> std::optional<std::string> { return "ran " + c; });

    // New tools exist; edit_file is risky, search_files and plan are not.
    CHECK(find_tool_spec("edit_file") && find_tool_spec("edit_file")->risky);
    CHECK(find_tool_spec("search_files") && !find_tool_spec("search_files")->risky);
    CHECK(find_tool_spec("plan") && !find_tool_spec("plan")->risky);

    // edit_file: exact, once, keeps an old copy, handles \r\n files, refuses wrong or repeated text.
    CHECK(box.run("write_file", args({{"path", "a.txt"}, {"content", "one\ntwo\nthree\ntwo\n"}})).ok);
    ToolResult e = box.run("edit_file", args({{"path", "a.txt"}, {"old_text", "one"}, {"new_text", "ONE"}}));
    CHECK(e.ok && has(e.text, ".aether-undo"));
    CHECK(box.run("read_file", args({{"path", "a.txt"}})).text.find("ONE") != std::string::npos);
    CHECK(!box.run("edit_file", args({{"path", "a.txt"}, {"old_text", "two"}, {"new_text", "2"}})).ok);  // twice
    CHECK(box.run("edit_file", args({{"path", "a.txt"}, {"old_text", "two"}, {"new_text", "2"}, {"replace_all", true}})).ok);
    CHECK(!box.run("edit_file", args({{"path", "a.txt"}, {"old_text", "nope"}, {"new_text", "x"}})).ok);
    CHECK(!box.run("edit_file", args({{"path", "../a.txt"}, {"old_text", "a"}, {"new_text", "b"}})).ok);
    CHECK(!box.run("edit_file", args({{"path", "missing.txt"}, {"old_text", "a"}, {"new_text", "b"}})).ok);
    CHECK(box.run("write_file", args({{"path", "crlf.txt"}, {"content", "a\r\nb\r\nc\r\n"}})).ok);
    CHECK(box.run("edit_file", args({{"path", "crlf.txt"}, {"old_text", "a\nb"}, {"new_text", "x\ny"}})).ok);
    std::string crlf;
    read_file(box.work_folder() / "crlf.txt", crlf);
    CHECK(crlf == "x\r\ny\r\nc\r\n");
    size_t kept = 0;
    for (const auto& f : fs::directory_iterator(box.work_folder() / ".aether-undo")) kept += f.path().filename().string().find("crlf.txt") != std::string::npos;
    CHECK(kept == 1);  // the old copy of crlf.txt is really there

    // search_files: case-insensitive, file:line, glob and sub-folder filters, skips the undo folder.
    CHECK(box.run("write_file", args({{"path", "src/m.cpp"}, {"content", "int Main() {}\n// TODO later\n"}})).ok);
    CHECK(box.run("write_file", args({{"path", "src/n.js"}, {"content", "// todo js\n"}})).ok);
    ToolResult s = box.run("search_files", args({{"query", "todo"}}));
    CHECK(s.ok && (has(s.text, "src\\m.cpp:2") || has(s.text, "src/m.cpp:2")));
    CHECK(has(s.text, "n.js:1"));
    ToolResult g = box.run("search_files", args({{"query", "todo"}, {"glob", "*.cpp"}}));
    CHECK(g.ok && has(g.text, "m.cpp") && !has(g.text, "n.js"));
    CHECK(has(box.run("search_files", args({{"query", "zzzz-nothing"}})).text, "No matches"));
    CHECK(!has(box.run("search_files", args({{"query", "ONE"}})).text, ".aether-undo"));
    CHECK(!box.run("search_files", args({{"query", "x"}, {"path", ".."}})).ok);

    // plan
    CHECK(box.run("plan", args({{"text", "1. [ ] a\n2. [ ] b"}})).ok);
    CHECK(has(ToolBox::note("plan", args({{"text", "1. [x] a\n2. [ ] b"}})), "Plan: 1. [x] a 2. [ ] b"));
    CHECK(!box.run("plan", args({{"text", ""}})).ok);

    // agent mode: off by default, bigger call limit and a prompt when on.
    CHECK(!box.agent_mode() && box.max_calls() == ToolBox::kMaxCallsPerReply && box.agent_prompt().empty());
    box.update(args({{"agent", true}}));
    CHECK(box.agent_mode() && box.max_calls() == ToolBox::kMaxCallsAgent && has(box.agent_prompt(), "ONE-SHOT"));
    CHECK(has(box.agent_prompt(), "PLAN") && has(box.agent_prompt(), "CHECK") && has(box.agent_prompt(), "FIX"));
    CHECK(ToolBox(dir).agent_mode());  // kept in tools.json
    CHECK(!box.update(args({{"agent", false}})).at("agent").boolean(true));
    bool refused = false;
    try { box.update(args({{"agent", "yes"}})); } catch (const std::invalid_argument&) { refused = true; }
    CHECK(refused);
    CHECK(box.ask_before_risky());

    // dangerous commands
    CHECK(dangerous_command("git push origin main") && dangerous_command("RMDIR /S /Q C:\\x") &&
          dangerous_command("npm install left-pad") && dangerous_command("shutdown /s"));
    CHECK(!dangerous_command("cmake --build build") && !dangerous_command("dir") && !dangerous_command("node test.js"));

    // permission prompts: only when the app is interactive. A call waits for the answer.
    CHECK(box.run("run_command", args({{"command", "echo hi"}})).ok);  // not interactive: no question
    box.set_interactive(true);
    auto ask = [&](const char* tool, Json a, const char* decision) {
        ToolResult result;
        std::thread t([&] { result = box.run(tool, a); });
        std::string id;
        for (int i = 0; i < 400 && id.empty(); ++i) {
            Json list = box.pending_approvals();
            if (list.size()) id = list.items()[0].get_str("id");
            else std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        CHECK(!id.empty());
        if (!id.empty()) CHECK(box.answer_approval(id, decision));
        t.join();
        return result;
    };
    ToolResult denied = ask("run_command", args({{"command", "echo no"}}), "deny");
    CHECK(!denied.ok && has(denied.text, "said no"));
    CHECK(ask("run_command", args({{"command", "echo yes"}}), "once").ok);
    CHECK(box.pending_approvals().size() == 0);
    CHECK(!box.answer_approval("nope", "once") && !box.answer_approval("x", "maybe"));
    CHECK(ask("write_file", args({{"path", "ask.txt"}, {"content", "hi"}}), "always").ok);
    CHECK(box.run("write_file", args({{"path", "ask2.txt"}, {"content", "hi"}})).ok);  // "always" kept: no question
    // a dangerous command still asks after "always", and "always" is not offered for it
    CHECK(ask("run_command", args({{"command", "git push"}}), "once").ok);
    ToolResult again = ask("run_command", args({{"command", "git push"}}), "deny");
    CHECK(!again.ok);
    // Stop denies a waiting question
    ToolResult stopped;
    std::thread t([&] { stopped = box.run("run_command", args({{"command", "echo later"}})); });
    for (int i = 0; i < 400 && box.pending_approvals().size() == 0; ++i) std::this_thread::sleep_for(std::chrono::milliseconds(10));
    box.deny_all_pending();
    t.join();
    CHECK(!stopped.ok);
    // with "ask" off nothing is asked
    box.update(args({{"ask", false}}));
    CHECK(box.run("run_command", args({{"command", "git push"}})).ok);
}

int main() {
    test_calculator();
    test_paths();
    test_urls();
    test_page_text();
    fs::path dir = fs::temp_directory_path() / ("aether-tools-test-" + std::to_string(std::rand()) + "-" +
                                               std::to_string(reinterpret_cast<uintptr_t>(&g_checks) & 0xffff));
    std::error_code ec;
    fs::remove_all(dir, ec);
    fs::create_directories(dir);
    test_toolbox(dir);
    fs::remove_all(dir, ec);
    fs::create_directories(dir);
    test_agent(dir);
    fs::remove_all(dir, ec);
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
