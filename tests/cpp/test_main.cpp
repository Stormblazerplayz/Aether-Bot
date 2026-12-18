// Unit tests for the parts the API tests cannot reach directly. Run: aether_tests.exe
#include <windows.h>

#include <cstdio>
#include <filesystem>
#include <string>
#include <vector>

#include "config.h"
#include "connectors.h"
#include "json.h"
#include "messages.h"
#include "store.h"
#include "history.h"
#include "upstream.h"
#include "util.h"
#include "vault.h"

using namespace aether;
namespace fs = std::filesystem;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                         \
    do {                                                                    \
        ++g_checks;                                                         \
        if (!(cond)) {                                                      \
            ++g_failed;                                                     \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);     \
        }                                                                   \
    } while (0)

static Json parse(const std::string& text) {
    Json j;
    CHECK(Json::parse(text, j));
    return j;
}

static bool rejects(const std::string& text) {
    Json j;
    return !Json::parse(text, j);
}

static void test_json() {
    Json j = parse(R"({"a":1,"b":[true,false,null,-2.5e2],"c":"x\n\"\u00e9\ud83d\ude80","d":{}})");
    CHECK(j.at("a").integer() == 1);
    CHECK(j.at("b").size() == 4);
    CHECK(j.at("b").items()[3].integer() == -250);
    CHECK(j.get_str("c") == "x\n\"\xC3\xA9\xF0\x9F\x9A\x80");
    CHECK(j.at("d").is_object());
    CHECK(j.at("missing").is_null());
    CHECK(parse(j.dump()).dump() == j.dump());
    CHECK(parse("9223372036854775807").integer() == 9223372036854775807LL);
    CHECK(parse("  \"\\u0000\"  ").str().size() == 1);
    CHECK(Json("\x01").dump() == "\"\\u0001\"");
    CHECK(Json(1.5).dump() == "1.5");
    CHECK(parse("\xEF\xBB\xBF{}").is_object());
    CHECK(rejects(""));
    CHECK(rejects("{"));
    CHECK(rejects("[1,]"));
    CHECK(rejects("{a:1}"));
    CHECK(rejects("{\"a\":1} x"));
    CHECK(rejects("01"));
    CHECK(rejects("1."));
    CHECK(rejects("\"abc"));
    CHECK(rejects("\"\x01\""));
    CHECK(rejects("\"\xC3\x28\""));  // invalid UTF-8
    CHECK(rejects("tru"));
    CHECK(rejects(std::string(100, '[') + std::string(100, ']')));
    CHECK(!rejects(std::string(30, '[') + std::string(30, ']')));
    // A repeated key keeps the last value.
    CHECK(parse(R"({"k":1,"k":2})").at("k").integer() == 2);
}

static void test_util() {
    CHECK(trim("  \xE2\x80\x83hi there \n") == "hi there");
    CHECK(trim(" \n ").empty());
    CHECK(collapse_spaces("  a \t b\r\n  c  ") == "a b c");
    CHECK(utf8_count("h\xC3\xA9\xF0\x9F\x9A\x80") == 3);
    CHECK(utf8_prefix("h\xC3\xA9llo", 2) == "h\xC3\xA9");
    CHECK(utf8_valid("ok \xE2\x9C\x93"));
    CHECK(!utf8_valid("\xED\xA0\x80"));  // a surrogate
    CHECK(!utf8_valid("\xC0\xAF"));      // overlong
    CHECK(base64_encode("") == "");
    CHECK(base64_encode("f") == "Zg==");
    CHECK(base64_encode("foobar") == "Zm9vYmFy");
    std::string out;
    CHECK(base64_decode("Zm9vYg==", out) && out == "foob");
    CHECK(!base64_decode("Zg=", out));
    CHECK(!base64_decode("Z===", out));
    CHECK(!base64_decode("Zg==Zg==", out));
    CHECK(!base64_decode("Zm9v\n", out));
    std::string id = new_id();
    CHECK(is_hex_id(id) && id != new_id());
    CHECK(!is_hex_id("../" + std::string(29, 'a')));
    CHECK(new_token().size() == 43);
    CHECK(now_iso().size() == 29);
    CHECK(constant_time_equals("abc", "abc") && !constant_time_equals("abc", "abd") && !constant_time_equals("a", "ab"));
}

static Json msg(const char* role, const std::string& text, std::vector<std::string> images = {}) {
    Json m = Json::object();
    m.set("role", role);
    m.set("text", text);
    Json atts = Json::array();
    for (const std::string& name : images) {
        Json a = Json::object();
        a.set("id", name);
        a.set("name", name);
        atts.push(a);
    }
    m.set("attachments", atts);
    return m;
}

static size_t count_blocks(const Json& api, const std::string& type) {
    size_t n = 0;
    for (const Json& m : api.items()) {
        for (const Json& b : m.at("content").items()) {
            if (b.get_str("type") == type) ++n;
        }
    }
    return n;
}

static void test_messages() {
    CHECK(std::string(sniff_image("\x89PNG\r\n\x1a\n....")) == "png");
    CHECK(std::string(sniff_image("\xff\xd8\xff\xe0")) == "jpg");
    CHECK(std::string(sniff_image("GIF89a..")) == "gif");
    CHECK(std::string(sniff_image(std::string("RIFF\0\0\0\0WEBP", 12))) == "webp");
    CHECK(sniff_image("hello") == nullptr);
    CHECK(sniff_image("") == nullptr);
    CHECK(media_type("jpg") == "image/jpeg" && media_type("png") == "image/png");

    CHECK(title_from("## Hello world\nmore") == "Hello world");
    CHECK(title_from("\n\n  > - quoted") == "quoted");
    CHECK(title_from("   ") == "New chat");
    CHECK(title_from("C# language") == "C# language");
    std::string long_title = title_from(std::string(80, 'a'));
    CHECK(utf8_count(long_title) == 48 && long_title.substr(47) == "\xE2\x80\xA6");

    Json bad_name("a\nb\x1b\xE2\x80\xAEg");
    CHECK(clean_name(&bad_name) == "abg");
    CHECK(clean_name(nullptr) == "image");
    Json long_name(std::string(200, 'n'));
    CHECK(clean_name(&long_name).size() == 80);

    ImageLoader load = [](const std::string& id) -> std::optional<std::pair<std::string, std::string>> {
        if (id == "gone") return std::nullopt;
        return std::make_pair(std::string("image/png"), std::string("QUJD"));
    };
    Json history = Json::array();
    history.push(msg("user", "one", {"i1"}));
    history.push(msg("assistant", "answer one"));
    history.push(msg("user", "two"));
    history.push(msg("assistant", ""));  // an error or empty reply is left out
    history.push(msg("user", "three", {"gone"}));
    Json api = build_api_messages(history, load);
    CHECK(api.size() == 3);
    CHECK(api.items()[0].get_str("role") == "user");
    CHECK(api.items()[1].get_str("role") == "assistant");
    // "two" and "three" are joined into one user turn.
    CHECK(api.items()[2].at("content").size() == 3);
    CHECK(api.items()[2].at("content").items()[2].get_str("text") == "[image no longer available: gone]");
    CHECK(count_blocks(api, "image") == 1);

    // A message Claude refused keeps its words but never sends its images again.
    for (const char* kind : {"bad_request", "too_large", "rate"}) {
        Json refused = Json::array();
        refused.push(msg("user", "look at this", {"i9"}));
        Json reply = msg("assistant", "");
        reply.set("error", "no");
        reply.set("errorKind", kind);
        refused.push(reply);
        refused.push(msg("user", "never mind"));
        Json sent = build_api_messages(refused, load);
        bool passing = std::string(kind) == "rate";  // a passing problem: send them again
        CHECK(count_blocks(sent, "image") == (passing ? 1 : 0));
        CHECK(sent.size() == 1);
        const Json& content = sent.items()[0].at("content");
        CHECK(content.items()[passing ? 1 : 0].get_str("text") == "look at this");
        CHECK(content.items().back().get_str("text") == "never mind");
        if (!passing) {
            CHECK(content.items()[1].get_str("text") == "[image left out because Claude refused that message: i9]");
        }
    }

    // Only the last N user messages send images again.
    Json many = Json::array();
    for (int i = 0; i < 6; ++i) {
        many.push(msg("user", "u" + std::to_string(i), {"img" + std::to_string(i)}));
        many.push(msg("assistant", "a" + std::to_string(i)));
    }
    Json trimmed = build_api_messages(many, load, 2);
    CHECK(count_blocks(trimmed, "image") == 2);
    CHECK(trimmed.items()[0].at("content").items()[1].get_str("text") ==
          "[image from an earlier message left out: img0]");

    // Old turns go when the text is too long, and the first turn stays a user turn.
    Json big = Json::array();
    for (int i = 0; i < 5; ++i) {
        big.push(msg("user", std::string(100, 'u')));
        big.push(msg("assistant", std::string(100, 'a')));
    }
    big.push(msg("user", "last"));
    Json cut = build_api_messages(big, load, 4, 450);
    CHECK(cut.items()[0].get_str("role") == "user");
    CHECK(cut.size() == 5);
    CHECK(cut.items().back().at("content").items()[0].get_str("text") == "last");

    Json bot = Json::object();
    bot.set("builtin", "lightning");
    bot.set("instructions", Json());
    CHECK(bot_instructions(bot, "  L  ") == "L");
    bot.set("instructions", "  be brief  ");
    CHECK(bot_instructions(bot, "L") == "be brief");
    bot.set("instructions", "");
    CHECK(bot_instructions(bot, "L").empty());  // emptied on purpose, not the built-in text
    bot.set("builtin", "claude");
    bot.set("instructions", Json());
    CHECK(bot_instructions(bot, "L").empty());

    CHECK(clean_bot_name("  My \n bot\t ") == "My bot");
    CHECK(clean_bot_name("a\xE2\x80\xAEg\x1b") == "ag");
    CHECK(clean_bot_name(" \n ").empty());
    CHECK(utf8_count(clean_bot_name(std::string(90, 'n'))) == 40);

    // What's new: only a question about changes brings the change list along (for models without tools).
    CHECK(!whats_new_context("hello there").empty() == false);
    CHECK(!whats_new_context("What's new in this update?").empty());
    CHECK(!whats_new_context("whats new").empty());
    CHECK(!whats_new_context("what changed?").empty());
    CHECK(!whats_new_context("What\xE2\x80\x99s new").empty());  // a curly apostrophe
    CHECK(whats_new_context("update my todo list").empty());
    const std::string news = whats_new_context("what's new");
    CHECK(news.find("BUILD 2026-12-18") != std::string::npos && news.find("BUILD 2026-12-17") == std::string::npos);
    CHECK(news.find("own words") != std::string::npos);
}

static void test_bots(const fs::path& dir) {
    Store store(dir);
    Json roster = store.bots();
    CHECK(roster.size() == 2);
    CHECK(roster.items()[0].get_str("name") == "Aether" && roster.items()[0].get_str("builtin") == "lightning");
    CHECK(roster.items()[0].get_str("id") == config::kLightningBotId);
    CHECK(roster.items()[0].at("instructions").is_null());
    CHECK(roster.items()[1].get_str("builtin") == "claude");
    std::error_code ec;
    CHECK(fs::exists(dir / "bots.json", ec));

    Json mine = store.create_bot("Mine", "rose", "claude-opus-5-5", Json("Be kind."));
    CHECK(store.bots().size() == 3);
    CHECK(store.find_bot(mine.get_str("id"))->get_str("instructions") == "Be kind.");
    store.update_bot(mine.get_str("id"), [](Json& b) { b.set("name", "Renamed"); });
    CHECK(store.find_bot(mine.get_str("id"))->get_str("name") == "Renamed");
    CHECK(!store.find_bot("f" + std::string(31, '0')));

    Json chat = store.create_chat(mine.get_str("id"), "claude-opus-5-5");
    Json other = store.create_chat(config::kLightningBotId, "claude-haiku-5-5");
    CHECK(store.chats_of_bot(mine.get_str("id")) == std::vector<std::string>{chat.get_str("id")});
    store.delete_bot(mine.get_str("id"));
    CHECK(store.bots().size() == 2);
    CHECK(store.list_chats().size() == 1);
    CHECK(store.list_chats().items()[0].get_str("id") == other.get_str("id"));

    // A deleted built-in Claude stays deleted; Lightning always comes back, first.
    store.delete_bot(config::kClaudeBotId);
    CHECK(store.bots().size() == 1);
    write_file_atomic(dir / "bots.json", R"({"bots":[{"id":"00000000000000000000000000000002","name":""}]})");
    roster = store.bots();
    CHECK(roster.size() == 2 && roster.items()[0].get_str("id") == config::kLightningBotId);
    CHECK(roster.items()[1].get_str("name") == "Bot" && roster.items()[1].get_str("model") == "claude-haiku-5-5");

    // A damaged file is kept aside, not overwritten.
    write_file_atomic(dir / "bots.json", "{oops");
    CHECK(store.bots().size() == 2);
    int kept = 0;
    for (const auto& entry : fs::directory_iterator(dir)) {
        if (entry.path().filename().wstring().rfind(L"bots.json.damaged-", 0) == 0) {
            std::string text;
            CHECK(read_file(entry.path(), text) && text == "{oops");
            ++kept;
        }
    }
    CHECK(kept == 1);
    store.delete_chat(other.get_str("id"));
}

static void test_upstream_helpers() {
    CHECK(parse_loopback_base("http://127.0.0.1:5000").has_value());
    CHECK(parse_loopback_base("http://localhost:5000/").has_value());
    CHECK(!parse_loopback_base("https://127.0.0.1:5000"));
    CHECK(!parse_loopback_base("http://evil.example:5000"));
    CHECK(!parse_loopback_base("http://127.0.0.1.evil.example:5000"));
    CHECK(!parse_loopback_base("http://127.0.0.1:5000@evil.example:80"));
    CHECK(!parse_loopback_base("http://127.0.0.1:0"));
    CHECK(!parse_loopback_base("http://127.0.0.1:70000"));
    CHECK(!parse_loopback_base("http://127.0.0.1"));

    CHECK(error_for_status(401, "").kind == "auth");
    CHECK(error_for_status(403, "").kind == "forbidden");
    CHECK(error_for_status(404, "not json").kind == "model");
    CHECK(error_for_status(429, "").kind == "rate");
    CHECK(error_for_status(413, "").kind == "too_large");
    CHECK(error_for_status(529, "").kind == "server");
    CHECK(error_for_status(500, "").kind == "server");
    UpstreamError bad = error_for_status(400, R"({"type":"error","error":{"type":"invalid_request_error","message":"too many images"}})");
    CHECK(bad.kind == "bad_request" && bad.message == "Claude refused the request: too many images");
    CHECK(error_for_type("overloaded_error", "x", 500).kind == "server");
    CHECK(error_for_status(418, "").kind == "other");

    // Events survive being split anywhere, with comments and CRLF.
    std::string stream =
        ": comment\r\nevent: a\r\ndata: {\"x\":1}\r\n\r\ndata: one\ndata: two\n\nevent: empty\n\ndata:three\n\n";
    for (size_t step : {size_t(1), size_t(3), size_t(7), stream.size()}) {
        SseParser parser;
        std::vector<std::string> seen;
        for (size_t i = 0; i < stream.size(); i += step) {
            parser.feed(std::string_view(stream).substr(i, step),
                        [&](const std::string& event, const std::string& data) { seen.push_back(event + "|" + data); });
        }
        CHECK(seen.size() == 3);
        if (seen.size() == 3) {
            CHECK(seen[0] == "a|{\"x\":1}");
            CHECK(seen[1] == "|one\ntwo");
            CHECK(seen[2] == "|three");
        }
    }
}

static void test_store_and_vault() {
    fs::path dir = fs::temp_directory_path() / ("aether-test-" + new_id());
    {
        Store store(dir);
        Json a = store.create_chat(config::kLightningBotId, "claude-haiku-5-5");
        Sleep(5);
        Json b = store.create_chat(config::kClaudeBotId, "claude-haiku-5-5");
        CHECK(store.list_chats().size() == 2);
        CHECK(store.list_chats().items()[0].get_str("id") == b.get_str("id"));
        std::string up = store.save_upload("abc", "png");
        CHECK(store.upload_file(up).has_value());
        CHECK(!store.upload_file("../../etc"));
        Sleep(5);
        store.mutate_chat(a.get_str("id"), [&](Json& chat) {
            Json att = Json::object();
            att.set("id", up);
            Json atts = Json::array();
            atts.push(att);
            Json m = Json::object();
            m.set("role", "user");
            m.set("attachments", atts);
            chat.find("messages")->push(m);
        });
        CHECK(store.list_chats().items()[0].get_str("id") == a.get_str("id"));  // newest first
        store.delete_chat(a.get_str("id"));
        CHECK(!store.upload_file(up));
        bool missing = false;
        try {
            store.get_chat(a.get_str("id"));
        } catch (const NotFound&) {
            missing = true;
        }
        CHECK(missing);
        bool traversal = false;
        try {
            store.get_chat("..\\settings");
        } catch (const NotFound&) {
            traversal = true;
        }
        CHECK(traversal);

        // The key is stored encrypted, and reads back only through DPAPI.
        KeyVault vault(dir / "api-key.bin");
        CHECK(!vault.has_key() && !vault.load());
        const std::string key = "sk-ant-test-roundtrip-only-0123456789";
        vault.save(key);
        std::string raw;
        CHECK(read_file(dir / "api-key.bin", raw));
        CHECK(raw.find("sk-ant") == std::string::npos && raw.find("roundtrip") == std::string::npos);
        CHECK(vault.load() == key);
        write_file_atomic(dir / "api-key.bin", "garbage");
        bool unreadable = false;
        try {
            vault.load();
        } catch (const std::exception&) {
            unreadable = true;
        }
        CHECK(unreadable);
        vault.clear();
        CHECK(!vault.has_key());
    }
    std::error_code ec;
    fs::remove_all(dir, ec);

    fs::path bots_dir = fs::temp_directory_path() / ("aether-test-" + new_id());
    test_bots(bots_dir);
    fs::remove_all(bots_dir, ec);
}

static void test_connectors(const fs::path& dir) {
    fs::create_directories(dir);
    {
        Connectors c(dir);
        CHECK(c.list().at("connectors").size() == 0);
        Json item = c.add("  Notes  ", "npx", "-y notes-server");
        CHECK(item.get_str("name") == "Notes");
        CHECK(item.get_str("command") == "npx");
        CHECK(item.get_str("args") == "-y notes-server");
        CHECK(item.get_str("id").size() == 32);
        CHECK(item.at("enabled").boolean(true) == false);
        bool blocked = false;
        try { c.add("", "npx", ""); } catch (const std::invalid_argument&) { blocked = true; }
        CHECK(blocked);
        blocked = false;
        try { c.add("x", "bad\ncommand", ""); } catch (const std::invalid_argument&) { blocked = true; }
        CHECK(blocked);
    }
    {
        // Saved to disk: a new object sees the same list.
        Connectors c(dir);
        CHECK(c.list().at("connectors").size() == 1);
        std::string id = c.list().at("connectors").items()[0].get_str("id");
        c.remove(id);
        bool missing = false;
        try { c.remove(id); } catch (const std::invalid_argument&) { missing = true; }
        CHECK(missing);
    }
    {
        Connectors c(dir);
        CHECK(c.list().at("connectors").size() == 0);
    }
}

// A new chat's hello: fixed text, saved once, as a hidden line and the bot's reply.
static void test_hello(const fs::path& dir) {
    Store store(dir);
    Json chat = store.create_chat(config::kLightningBotId, config::kDefaultModel);
    const std::string id = chat.get_str("id");
    CHECK(store.say_hello(id, config::kHelloHiddenText, config::kHelloText));
    Json saved = store.get_chat(id);
    CHECK(saved.at("messages").size() == 2);
    CHECK(saved.at("messages").items()[0].get_str("role") == "user");
    CHECK(saved.at("messages").items()[0].get_str("text") == config::kHelloHiddenText);
    CHECK(saved.at("messages").items()[0].at("hidden").truthy());
    CHECK(saved.at("messages").items()[1].get_str("role") == "assistant");
    CHECK(saved.at("messages").items()[1].get_str("text") == config::kHelloText);
    CHECK(!saved.at("messages").items()[1].at("hidden").truthy());
    CHECK(saved.get_str("title") == kNewChatTitle);  // the hello does not name the chat

    // A second hello is refused and nothing is added.
    CHECK(!store.say_hello(id, config::kHelloHiddenText, config::kHelloText));
    CHECK(store.get_chat(id).at("messages").size() == 2);

    // A chat that does not exist is reported as missing.
    bool missing = false;
    try {
        store.say_hello("0123456789abcdef0123456789abcdef", config::kHelloHiddenText, config::kHelloText);
    } catch (const NotFound&) {
        missing = true;
    }
    CHECK(missing);
}

// The one chat: old chats merge into it once, in time order; a backup is kept; clearing archives first.
static void test_main_chat(const fs::path& dir) {
    Store store(dir);
    Json a = store.create_chat(config::kLightningBotId, config::kDefaultModel);
    Json b = store.create_chat(config::kClaudeBotId, config::kDefaultModel);
    store.mutate_chat(b.get_str("id"), [](Json& c) {
        Json m = Json::object();
        m.set("id", new_id());
        m.set("role", "assistant");
        m.set("text", "second");
        m.set("ts", "2026-12-02T10:00:00.000Z");
        m.set("attachments", Json::array());
        c.find("messages")->push(std::move(m));
    });
    store.mutate_chat(a.get_str("id"), [](Json& c) {
        Json m = Json::object();
        m.set("id", new_id());
        m.set("role", "user");
        m.set("text", "first");
        m.set("ts", "2026-12-01T10:00:00.000Z");
        m.set("attachments", Json::array());
        c.find("messages")->push(std::move(m));
    });

    Json main = store.main_chat();
    CHECK(main.get_str("id") == config::kMainChatId);
    CHECK(main.at("messages").size() == 2);
    CHECK(main.at("messages").size() == 2 && main.at("messages").items()[0].get_str("text") == "first");
    CHECK(main.at("messages").size() == 2 && main.at("messages").items()[1].get_str("text") == "second");
    CHECK(main.at("helloed").truthy());  // a chat that has spoken has had its hello

    // The merge happens once: a second look does not add the messages again.
    CHECK(store.main_chat().at("messages").size() == 2);

    // A backup copy of the old chats is kept beside them.
    bool backup = false;
    std::error_code ec;
    for (const auto& entry : fs::directory_iterator(dir, ec)) {
        if (entry.path().filename().string().rfind("backup-chats-", 0) == 0) backup = true;
    }
    CHECK(backup);

    // The hello is not said again once the chat has messages.
    CHECK(!store.say_hello(config::kMainChatId, config::kHelloHiddenText, config::kHelloText));

    // Clearing empties the chat, keeps its messages in archive/, and the old chat files are still there.
    Json cleared = store.clear_main_chat();
    CHECK(cleared.at("messages").size() == 0);
    bool archived = false;
    for (const auto& entry : fs::directory_iterator(dir / "archive", ec)) {
        if (entry.path().extension() == L".json") archived = true;
    }
    CHECK(archived);
    // An empty chat left with helloed=true by an older build is repaired on load.
    {
        Json stale = store.main_chat();
        stale.set("helloed", Json(true));
        store.mutate_chat(config::kMainChatId, [&](Json& c) { c.set("helloed", Json(true)); });
        CHECK(!store.main_chat().at("helloed").truthy());
    }
    // An emptied chat says hello again (Aether reaches out first), once.
    CHECK(store.say_hello(config::kMainChatId, config::kHelloHiddenText, config::kHelloText));
    CHECK(!store.say_hello(config::kMainChatId, config::kHelloHiddenText, config::kHelloText));
    CHECK(store.get_chat(a.get_str("id")).at("messages").size() == 1);

    // Every start keeps a copy of a chat that has messages (so no update can lose one); an empty chat makes no copy.
    {
        const fs::path backups = dir / "backups";
        int before = 0;
        for (const auto& e : fs::directory_iterator(backups, ec)) before += e.path().filename().string().rfind("chat-", 0) == 0;
        store.backup_chat_on_start();
        int after = 0;
        for (const auto& e : fs::directory_iterator(backups, ec)) after += e.path().filename().string().rfind("chat-", 0) == 0;
        CHECK(after == before + 1);
        store.clear_main_chat();
        store.backup_chat_on_start();
        int empty = 0;
        for (const auto& e : fs::directory_iterator(backups, ec)) empty += e.path().filename().string().rfind("chat-", 0) == 0;
        CHECK(empty == after);
    }
}

int main() {
    test_json();
    test_util();
    test_messages();
    test_upstream_helpers();
    test_store_and_vault();
    {
        fs::path dir = fs::temp_directory_path() / ("aether-conn-" + new_id());
        test_connectors(dir);
        std::error_code ec;
        fs::remove_all(dir, ec);
    }
    {
        fs::path dir = fs::temp_directory_path() / ("aether-hello-" + new_id());
        test_hello(dir);
        std::error_code ec;
        fs::remove_all(dir, ec);
    }
    {
        fs::path dir = fs::temp_directory_path() / ("aether-main-" + new_id());
        test_main_chat(dir);
        std::error_code ec;
        fs::remove_all(dir, ec);
    }
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
