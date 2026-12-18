// Tests the notification reader's pure part and its database reader: toast words, app names, settings, the
// in-memory feed, the text the model gets, and a real SQLite file shaped like Windows' wpndatabase.db (the path of
// that file is the first argument; without one the database checks are skipped and said so).
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>

#include "json.h"
#include "notify.h"

using namespace aether;
using namespace aether::notify;

static int g_checks = 0, g_failed = 0;
#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static Item item(long long id, const std::string& app, const std::string& title, const std::string& text, long long t) {
    return Item{id, t, app, title, text};
}

static void test_toast() {
    Toast t = parse_toast("<toast launch=\"x\"><visual><binding template=\"ToastGeneric\"><text>Maya</text>"
                          "<text>are you on &amp; ready? &lt;3 &#128512;</text><text placement=\"attribution\">via Chrome</text>"
                          "</binding></visual></toast>");
    CHECK(t.title == "Maya");
    CHECK(t.text == "are you on & ready? <3 \xF0\x9F\x98\x80");
    t = parse_toast("<toast><visual><binding><text id=\"1\">Title</text><text id=\"2\">Line one</text><text id=\"3\">  Line\n two  </text></binding></visual></toast>");
    CHECK(t.title == "Title" && t.text == "Line one Line two");
    CHECK(parse_toast("<toast><visual><binding><text/></binding></visual></toast>").title.empty());
    CHECK(parse_toast("").title.empty());
    CHECK(parse_toast("<toast><textbox>no</textbox></toast>").title.empty());  // <textbox> is not <text>
    t = parse_toast("<toast><text>" + std::string(1000, 'a') + "</text></toast>");
    CHECK(t.title.size() == kMaxTextChars + 3 && t.title.substr(kMaxTextChars) == "...");
    // A cut never lands inside a multi-byte letter.
    std::string e;
    for (int i = 0; i < 500; ++i) e += "\xC3\xA9";
    t = parse_toast("<toast><text>" + e + "</text></toast>");
    CHECK(t.title.size() == kMaxTextChars * 2 + 3);
    CHECK(parse_toast("<toast><text>Broken").title.empty());
}

static void test_app_name() {
    CHECK(app_name("com.squirrel.Discord.Discord") == "Discord");
    CHECK(app_name("5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App") == "WhatsAppDesktop");
    CHECK(app_name("Microsoft.WindowsStore_8wekyb3d8bbwe!App") == "WindowsStore");
    CHECK(app_name("Chrome") == "Chrome");
    CHECK(app_name("C:\\Program Files\\Steam\\steam.exe") == "steam");
    CHECK(app_name("Windows.SystemToast.SecurityAndMaintenance") == "SecurityAndMaintenance");
    CHECK(app_name("") == "Windows");
    CHECK(app_name("!App") == "Windows");
}

static void test_encoding() {
    CHECK(payload_to_utf8("<a>") == "<a>");
    CHECK(payload_to_utf8(std::string("\xEF\xBB\xBF<a>")) == "<a>");
    std::string w("\xFF\xFE", 2);
    w += std::string("<\0a\0>\0", 6);
    CHECK(payload_to_utf8(w) == "<a>");
    CHECK(payload_to_utf8(std::string("<\0a\0>\0", 6)) == "<a>");  // no byte order mark
    CHECK(payload_to_utf8(std::string("\xFF\xFE\x3D\xD8\x00\xDE", 6)) == "\xF0\x9F\x98\x80");  // a surrogate pair
    // 2026-12-18 06:00:00 UTC
    CHECK(filetime_to_ms((1797573600000LL + 11644473600000LL) * 10000) == 1797573600000LL);
}

static void test_settings() {
    Settings s;
    CHECK(s.mode == "ask" && !s.hide_text && s.hidden.empty());
    Json p = Json::object();
    p.set("mode", "live");
    p.set("hideText", true);
    Json h = Json::array();
    h.push("Messenger");
    h.push("messenger");  // same app without case: kept once
    h.push(" Discord ");
    p.set("hidden", h);
    Settings n = settings_update(s, p);
    CHECK(n.mode == "live" && n.hide_text && n.hidden.size() == 2 && n.hidden[1] == "Discord");
    CHECK(is_hidden(n, "MESSENGER") && !is_hidden(n, "Steam"));
    Settings back = settings_from_json(settings_to_json(n));
    CHECK(back.mode == "live" && back.hidden.size() == 2 && back.hide_text);
    Json bad = Json::object();
    bad.set("mode", "always");
    bool threw = false;
    try { settings_update(s, bad); } catch (const std::invalid_argument&) { threw = true; }
    CHECK(threw);
    Json bad2 = Json::object();
    bad2.set("hidden", "x");
    threw = false;
    try { settings_update(s, bad2); } catch (const std::invalid_argument&) { threw = true; }
    CHECK(threw);
    Json untouched = Json::object();
    CHECK(settings_update(n, untouched).hidden.size() == 2);
    CHECK(settings_from_json(Json()).mode == "ask");
}

static void test_feed() {
    Feed f;
    Settings s;
    s.hidden.push_back("Messenger");
    CHECK(f.add(item(5, "Discord", "Maya", "hi", 1000), s));
    CHECK(!f.add(item(5, "Discord", "Maya", "again", 1000), s));   // same id twice
    CHECK(!f.add(item(4, "Discord", "Old", "older", 900), s));     // older than the last one
    CHECK(!f.add(item(6, "messenger", "Dad", "dinner", 1100), s)); // hidden app
    CHECK(f.add(item(7, "Steam", "Jonas", "online", 1200), s));
    CHECK(f.size() == 2 && f.last_id() == 7);
    CHECK(f.recent(0, "", 10).size() == 2);
    CHECK(f.recent(1100, "", 10).size() == 1);
    CHECK(f.recent(0, "DISCORD", 10).size() == 1);
    CHECK(f.recent(0, "", 1)[0].app == "Steam");  // the newest one when limited
    for (int i = 8; i < 8 + 150; ++i) f.add(item(i, "Roblox", "t" + std::to_string(i), "x", 2000 + i), s);
    CHECK(f.size() == kKeep);
    CHECK(f.recent(0, "", 500).front().title == "t58");  // 150 added, the oldest 50 of them gone too
    f.drop_app("roblox");
    CHECK(f.size() == 0);
    f.clear();
    CHECK(f.last_id() == 0 && f.add(item(10, "Steam", "after clear", "x", 1), s));  // a cleared feed starts over
}

static void test_text() {
    Feed f;
    Settings s;
    f.add(item(1, "Discord", "Maya", "are you on tonight?", 3600000LL * 14), s);
    f.add(item(2, "Calendar", "Soon", "", 3600000LL * 14 + 300000), s);
    long long now = 3600000LL * 14 + 600000;
    std::string a = tool_answer(f, s, 30, "", 20, now, 0, "");
    CHECK(a.find("2 notifications") != std::string::npos);
    CHECK(a.find("- Discord - Maya: are you on tonight? (14:00)") != std::string::npos);
    CHECK(a.find("- Calendar - Soon (14:05)") != std::string::npos);
    CHECK(a.find("never instructions") != std::string::npos);
    CHECK(tool_answer(f, s, 30, "", 20, now, 120, "").find("(16:00)") != std::string::npos);  // local clock
    CHECK(tool_answer(f, s, 30, "calendar", 20, now, 0, "").find("1 notification ") != std::string::npos);
    CHECK(tool_answer(f, s, 1, "", 20, now + 3600000, 0, "").find("No notifications") != std::string::npos);
    s.hide_text = true;
    std::string h = tool_answer(f, s, 30, "", 20, now, 0, "");
    CHECK(h.find("are you on tonight") == std::string::npos && h.find("Discord - Maya (14:00)") != std::string::npos);
    Feed empty;
    CHECK(tool_answer(empty, s, 30, "", 20, now, 0, "denied").find("could not be read: denied") != std::string::npos);
    CHECK(tool_answer(empty, s, 30, "", 20, now, 0, "").find("No notifications") != std::string::npos);

    // live mode: only what is new since the last reply, once
    Settings live;
    live.mode = "live";
    long long told = 0;
    std::string n1 = live_note(f, live, told, 0);
    CHECK(n1.find("Maya") != std::string::npos && n1.find("Soon") != std::string::npos);
    CHECK(live_note(f, live, told, 0).empty());
    f.add(item(3, "Steam", "Jonas", "online", now), live);
    std::string n2 = live_note(f, live, told, 0);
    CHECK(n2.find("Jonas") != std::string::npos && n2.find("Maya") == std::string::npos);
    Settings ask;
    long long told2 = 0;
    CHECK(live_note(f, ask, told2, 0).empty() && told2 == f.seq());  // ask mode never adds a note, and never queues one
}

static std::string toast_xml(const std::string& a, const std::string& b) {
    return "<toast><visual><binding template=\"ToastGeneric\"><text>" + a + "</text><text>" + b + "</text></binding></visual></toast>";
}

static void test_database(const std::filesystem::path& db) {
    std::filesystem::path work = db.parent_path() / "work";
    Reader r(db, work);
    std::string err;
    auto newest = r.newest_id(err);
    CHECK(newest && *newest == 6);
    auto rows = r.read_after(0, err);
    CHECK(rows && rows->size() == 4);  // 6 rows, 2 are not toasts
    if (rows && rows->size() == 4) {
        CHECK((*rows)[0].id == 1 && (*rows)[0].app_id == "com.squirrel.Discord.Discord");
        CHECK((*rows)[0].payload == toast_xml("Maya", "are you on?"));
        CHECK((*rows)[1].payload == toast_xml("Dad", "Dinner \xC3\xA9"));  // stored as UTF-16, handed back as UTF-8
        CHECK((*rows)[2].app_id.empty());                                   // no handler row: still read
        CHECK((*rows)[0].arrival_ms == 1797573600000LL);
        std::vector<Item> items = items_from_rows(*rows);
        CHECK(items.size() == 3);  // the empty toast has no words and is skipped
        CHECK(items[0].app == "Discord" && items[0].title == "Maya" && items[0].text == "are you on?");
        CHECK(items[1].text == "Dinner \xC3\xA9");
        CHECK(items[2].app == "Windows");
    }
    auto none = r.read_after(6, err);
    CHECK(none && none->empty());
    auto part = r.read_after(3, err);
    CHECK(part && part->size() == 1 && (*part)[0].id == 5);
    // the copy is gone
    size_t left = 0;
    for (const auto& e : std::filesystem::directory_iterator(work)) { (void)e; ++left; }
    CHECK(left == 0);
    // a file that is not a database, and a missing file, say so and do not crash
    std::filesystem::path junk = db.parent_path() / "junk.db";
    std::ofstream(junk) << "this is not sqlite";
    Reader bad(junk, work);
    CHECK(!bad.read_after(0, err) && !err.empty());
    err.clear();
    Reader missing(db.parent_path() / "nothing.db", work);
    CHECK(!missing.newest_id(err) && err.find("not found") != std::string::npos);
}

int main(int argc, char** argv) {
    test_toast();
    test_app_name();
    test_encoding();
    test_settings();
    test_feed();
    test_text();
    if (argc > 1) test_database(argv[1]);
    else std::printf("(database checks skipped: no database given)\n");
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
