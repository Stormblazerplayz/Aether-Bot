// Tests Aether's tools on their own: the calculator, the work-folder fence, which addresses may be
// fetched, page text, the switches (and that a switched-off tool is refused), notes, the to-do list and
// the file tools, in a temporary folder. The network and the shell are stand-ins. Runs on any system.
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>

#include "json.h"
#include "tools.h"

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
    // Defaults: every tool is on, Write files and Run commands included (the person can switch them off in Settings).
    CHECK(box.enabled("web_search"));
    CHECK(box.enabled("calculator"));
    CHECK(box.enabled("notes"));
    CHECK(box.enabled("read_file"));
    CHECK(box.enabled("write_file"));
    CHECK(box.enabled("run_command"));
    CHECK(!box.enabled("zoom_join"));  // opens another program: off until switched on
    CHECK(all_tools().size() == 18);
    Json s = box.settings();
    CHECK(s.at("tools").size() == 18);
    CHECK(box.work_folder() == dir / "work");

    // A switched-off tool is refused and never runs.
    Json off = Json::object();
    off.set("write_file", false);
    off.set("run_command", false);
    box.update(args({{"on", off}}));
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
    CHECK(!has_search && list.size() == 17);  // 17 with the corrections tool
    CHECK(anthropic_tools(list).size() == 17);
    CHECK(openai_tools(list).size() == 17);
    CHECK(openai_tools(list).items()[0].get_str("type") == "function");

    // A tools.json from before every tool was on by default (no "v") keeps no old "off": everything starts on.
    fs::path old_dir = dir / "old_format";
    fs::create_directories(old_dir);
    {
        std::ofstream f(old_dir / "tools.json", std::ios::binary);
        f << "{\"on\":{\"write_file\":false,\"web_search\":false},\"workFolder\":\"\"}";
    }
    ToolBox migrated(old_dir);
    CHECK(migrated.enabled("write_file") && migrated.enabled("web_search"));

    // The threads tool is answered by whatever App plugs in; with nothing plugged in it says so.
    fs::create_directories(dir / "threads_box");
    ToolBox tb(dir / "threads_box");
    CHECK(!tb.run("threads", args({{"action", Json("list")}})).ok);
    tb.set_agent([](const Json& a) { return ToolResult{true, "ran " + a.get_str("action")}; });
    ToolResult th = tb.run("threads", args({{"action", Json("create")}, {"goal", Json("x")}}));
    CHECK(th.ok && th.text == "ran create");
    CHECK(ToolBox::note("threads", args({{"action", Json("create")}, {"goal", Json("Tidy notes")}})) == "Started a thread: \"Tidy notes\"");
    CHECK(ToolBox::note("threads", args({{"action", Json("list")}})) == "Looked at the threads");
    tb.update(args({{"on", args({{"threads", Json(false)}})}}));
    CHECK(!tb.run("threads", args({{"action", Json("list")}})).ok);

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

    // Notifications: a hidden PowerShell toast with the words encoded (no quoting can break it), rate limited.
    std::string note_cmd;
    box.set_command([&](const std::string& c, const fs::path&, int, std::string&) {
        note_cmd = c;
        return std::optional<std::string>("");
    });
    ToolResult n1 = box.run("notify", args({{"title", Json("Thread done")}, {"text", Json("It's \"ready\" & <fine>")}}));
    CHECK(n1.ok && note_cmd.find("powershell.exe") == 0 && note_cmd.find("-EncodedCommand ") != std::string::npos &&
          note_cmd.find("-WindowStyle Hidden") != std::string::npos && note_cmd.find("ready") == std::string::npos);
    note_cmd.clear();
    ToolResult n2 = box.run("notify", args({{"text", Json("again")}}));
    CHECK(!n2.ok && has(n2.text, "Too many") && note_cmd.empty());
    CHECK(!box.run("notify", args({{"text", Json("  ")}})).ok);
    box.set_command([&](const std::string& c, const fs::path& folder, int t, std::string&) {
        ran = true;
        seen = folder;
        return std::optional<std::string>("ran " + c + " for " + std::to_string(t));
    });

    // Calculator and time.
    ToolResult c = box.run("calculator", args({{"expression", Json("12 * 12")}}));
    CHECK(c.ok && c.text == "144");
    box.set_clock([] { return std::make_pair(1765584000LL, 60); });  // 2025-12-13 00:00 UTC
    {
        ToolResult w = box.run("whats_new", Json::object());
        CHECK(w.ok && w.text.find("The running build is 2026-12-18") != std::string::npos);
        CHECK(w.text.find("BUILD 2026-12-18") != std::string::npos && w.text.find("BUILD 2026-12-17") == std::string::npos);
        Json two = Json::object();
        two.set("builds", Json(2));
        ToolResult w2 = box.run("whats_new", two);
        CHECK(w2.ok && w2.text.find("BUILD 2026-12-17") != std::string::npos);
        Json many = Json::object();
        many.set("builds", Json(99));
        CHECK(box.run("whats_new", many).ok);
        box.update(args({{"on", args({{"whats_new", Json(false)}})}}));
        CHECK(!box.run("whats_new", Json::object()).ok);
        box.update(args({{"on", args({{"whats_new", Json(true)}})}}));
        CHECK(box.run("whats_new", Json::object()).ok);
    }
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
    CHECK(ToolBox::note("run_command", args({{"command", Json("dir")}})) == "Ran \"dir\"");
}

static void test_zoom(const fs::path& dir) {
    std::string e;
    auto ok = [&](const std::string& link) { return zoom_join_url(link, e); };
    CHECK(ok("https://zoom.us/j/123456789") == std::optional<std::string>("zoommtg://zoom.us/join?action=join&confno=123456789"));
    CHECK(ok("  https://us05web.zoom.us/j/84012345678?pwd=AbC123.x-y_z&from=addon ") ==
          std::optional<std::string>("zoommtg://us05web.zoom.us/join?action=join&confno=84012345678&pwd=AbC123.x-y_z"));
    CHECK(ok("https://ZOOM.US/wc/join/123456789?pwd=a#frag") == std::optional<std::string>("zoommtg://zoom.us/join?action=join&confno=123456789&pwd=a"));
    CHECK(ok("https://company.zoomgov.com/j/1234567890").has_value());
    for (const char* bad : {"http://zoom.us/j/123456789", "https://evil.com/j/123456789", "https://zoom.us.evil.com/j/123456789",
                            "https://evilzoom.us/j/123456789", "https://user@zoom.us/j/123456789", "https://zoom.us:444/j/123456789",
                            "https://zoom.us/j/12345", "https://zoom.us/j/12345678901234", "https://zoom.us/j/12345abc9",
                            "https://zoom.us/x/123456789", "https://zoom.us", "zoommtg://zoom.us/join?confno=123456789",
                            "https://zoom.us/j/123456789?pwd=a%26b", "", "hello"}) {
        CHECK(!ok(bad).has_value());
    }
    // the tool: off by default, asks Zoom to open the converted address, and refuses other addresses
    ToolBox box(dir);
    std::vector<std::string> opened;
    box.set_open([&](const std::string& url, std::string&) { opened.push_back(url); return true; });
    Json link = Json::object();
    link.set("link", "https://zoom.us/j/123456789?pwd=abc");
    CHECK(!box.run("zoom_join", link).ok && opened.empty());  // off
    Json on = Json::object();
    on.set("zoom_join", true);
    Json patch = Json::object();
    patch.set("on", on);
    box.update(patch);
    ToolResult r = box.run("zoom_join", link);
    CHECK(r.ok && opened.size() == 1 && opened[0] == "zoommtg://zoom.us/join?action=join&confno=123456789&pwd=abc");
    Json other = Json::object();
    other.set("link", "https://evil.com/j/123456789");
    CHECK(!box.run("zoom_join", other).ok && opened.size() == 1);
    box.set_open([](const std::string&, std::string& error) { error = "no zoom"; return false; });
    r = box.run("zoom_join", link);
    CHECK(!r.ok && has(r.text, "no zoom"));
    CHECK(ToolBox::note("zoom_join", link) == "Opened a Zoom meeting");
}

static void test_send_file(const fs::path& dir) {
    ToolBox box(dir);
    std::string stored_bytes, stored_ext;
    bool stored_picture = false;
    box.set_send_file([&](const std::string& bytes, const std::string& ext, bool picture, std::string&) {
        stored_bytes = bytes;
        stored_ext = ext;
        stored_picture = picture;
        return std::optional<std::string>(picture ? "/api/uploads/0123456789abcdef0123456789abcdef"
                                                  : "/api/media/fedcba9876543210fedcba9876543210." + ext);
    });
    fs::create_directories(box.work_folder());
    auto put = [&](const char* name, const std::string& data) {
        std::ofstream f(box.work_folder() / name, std::ios::binary);
        f << data;
    };
    const std::string png = std::string("\x89PNG\r\n\x1a\n", 8) + "rest of the picture";
    put("shot (1).png", png);
    put("fake.png", "not a picture");
    put("GIFT.GIF", "GIF89a rest");
    put("song.MP3", "ID3 sound");
    put("clip.mp4", "video bytes");
    put("report.pdf", "%PDF-1.4");
    put("run.exe", "MZ");
    put("page.html", "<script>1</script>");
    put("noext", "plain");
    ToolResult r = box.run("send_file", args({{"path", Json("shot (1).png")}}));
    CHECK(r.ok && has(r.text, "![shot  1 .png](/api/uploads/0123456789abcdef0123456789abcdef)") && has(r.text, "picture"));
    CHECK(stored_bytes == png && stored_ext == "png" && stored_picture);
    r = box.run("send_file", args({{"path", Json("GIFT.GIF")}}));
    CHECK(r.ok && stored_ext == "gif" && stored_picture);  // a GIF is a picture the page can pin
    r = box.run("send_file", args({{"path", Json("song.MP3")}}));
    CHECK(r.ok && has(r.text, "![song.MP3](/api/media/fedcba9876543210fedcba9876543210.mp3)") && has(r.text, "audio") && !stored_picture);
    r = box.run("send_file", args({{"path", Json("clip.mp4")}}));
    CHECK(r.ok && has(r.text, ".mp4)") && has(r.text, "video"));
    r = box.run("send_file", args({{"path", Json("report.pdf")}}));
    CHECK(r.ok && has(r.text, ".pdf)") && has(r.text, "file is ready"));
    CHECK(!box.run("send_file", args({{"path", Json("run.exe")}})).ok);
    CHECK(!box.run("send_file", args({{"path", Json("page.html")}})).ok);
    CHECK(!box.run("send_file", args({{"path", Json("noext")}})).ok);  // no extension: refused
    CHECK(!box.run("send_file", args({{"path", Json("fake.png")}})).ok);
    CHECK(!box.run("send_file", args({{"path", Json("missing.mp3")}})).ok);
    CHECK(!box.run("send_file", args({{"path", Json("../outside.mp3")}})).ok);
    CHECK(!box.run("send_file", args({{"path", Json("C:\\Windows\\x.mp3")}})).ok);
    CHECK(ToolBox::note("send_file", args({{"path", Json("a.png")}})) == "Sent \"a.png\"");

    // what each extension is
    CHECK(media_info("PNG") && media_info("PNG")->kind == "picture" && media_info("png")->type == "image/png");
    CHECK(media_info("ogg")->kind == "audio" && media_info("webm")->kind == "video" && media_info("zip")->kind == "file");
    CHECK(media_info("zip")->type == "application/octet-stream");
    for (const char* bad : {"exe", "BAT", "ps1", "js", "html", "svg", "lnk", "dll", "", "a/b", "toolongextension", "p.ng"}) CHECK(!media_info(bad));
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
    test_zoom(dir);
    fs::remove_all(dir, ec);
    fs::create_directories(dir);
    test_send_file(dir);
    fs::remove_all(dir, ec);
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
