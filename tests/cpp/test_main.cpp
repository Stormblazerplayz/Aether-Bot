// Unit tests for the parts the API tests cannot reach directly. Run: aether_tests.exe
#include <windows.h>

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <string>
#include <vector>

#include "config.h"
#include "json.h"
#include "messages.h"
#include "sha256.h"
#include "store.h"
#include "updater.h"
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
}

static void test_bots(const fs::path& dir) {
    Store store(dir);
    Json roster = store.bots();
    CHECK(roster.size() == 2);
    CHECK(roster.items()[0].get_str("name") == "Lightning" && roster.items()[0].get_str("builtin") == "lightning");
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

static std::string fake_pe(uint16_t machine, uint16_t flags) {
    std::string h(0x100, '\0');
    h[0] = 'M';
    h[1] = 'Z';
    h[0x3C] = static_cast<char>(0x80);  // the PE header starts at 0x80
    std::memcpy(&h[0x80], "PE\0\0", 4);
    h[0x84] = static_cast<char>(machine & 0xFF);
    h[0x85] = static_cast<char>(machine >> 8);
    h[0x96] = static_cast<char>(flags & 0xFF);
    h[0x97] = static_cast<char>(flags >> 8);
    return h;
}

static void test_sha256() {
    // Reference values from Python's hashlib and the FIPS 180-4 examples.
    CHECK(sha256_hex("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    CHECK(sha256_hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    CHECK(sha256_hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") ==
          "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    CHECK(sha256_hex("The quick brown fox jumps over the lazy dog") ==
          "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592");
    // Lengths around the 55/56 and 63/64 byte padding edges.
    struct Case {
        size_t length;
        const char* hex;
    };
    const Case cases[] = {
        {1, "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb"},
        {55, "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318"},
        {56, "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"},
        {63, "7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34"},
        {64, "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"},
        {65, "635361c48bb9eab14198e76ea8ab7f1a41685d6ad62aa9146d301d4f17eb0ae0"},
        {119, "31eba51c313a5c08226adf18d4a359cfdfd8d2e816b13f4af952f7ea6584dcfb"},
        {120, "2f3d335432c70b580af0e8e1b3674a7c020d683aa5f73aaaedfdc55af904c21c"},
        {127, "c57e9278af78fa3cab38667bef4ce29d783787a2f731d4e12200270f0c32320a"},
        {128, "6836cf13bac400e9105071cd6af47084dfacad4e5e302c94bfed24e013afb73e"},
        {129, "c12cb024a2e5551cca0e08fce8f1c5e314555cc3fef6329ee994a3db752166ae"},
        {1000, "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3"},
    };
    for (const Case& c : cases) CHECK(sha256_hex(std::string(c.length, 'a')) == c.hex);
    // A million bytes, fed in pieces of every awkward size, must give the same answer.
    const std::string million(1000000, 'a');
    const char* million_hex = "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0";
    CHECK(sha256_hex(million) == million_hex);
    for (size_t piece : {size_t(1), size_t(3), size_t(63), size_t(64), size_t(65), size_t(4096), size_t(99999)}) {
        Sha256 hash;
        for (size_t at = 0; at < million.size(); at += piece) {
            hash.update(million.data() + at, std::min(piece, million.size() - at));
        }
        CHECK(hash.hex() == million_hex);
    }
}

static void test_versions() {
    auto v = parse_version("1.2.3");
    CHECK(v && v->major == 1 && v->minor == 2 && v->patch == 3);
    v = parse_version("v10.20.30");
    CHECK(v && v->major == 10 && v->minor == 20 && v->patch == 30);
    v = parse_version("V0.0.1");
    CHECK(v && version_string(*v) == "0.0.1");
    for (const char* bad : {"", "v", "1", "1.2", "1.2.3.4", "1.2.3-beta", "1.2.3 ", " 1.2.3", "a.b.c", "1..3", "1.2.",
                            "1.2.-3", "1.2.3+build", "1234567890.0.0", "latest", "v1.2.x"}) {
        CHECK(!parse_version(bad));
    }
    const auto cmp = [](const char* a, const char* b) { return compare_versions(*parse_version(a), *parse_version(b)); };
    CHECK(cmp("1.0.0", "1.0.1") == -1);
    CHECK(cmp("1.0.1", "1.0.0") == 1);
    CHECK(cmp("1.0.0", "v1.0.0") == 0);
    CHECK(cmp("1.10.0", "1.9.9") == 1);   // numbers, not text
    CHECK(cmp("2.0.0", "1.99.99") == 1);
    CHECK(cmp("1.2.3", "1.3.0") == -1);
    CHECK(cmp("0.9.9", "1.0.0") == -1);
    CHECK(std::string(config::kVersion) == version_string(*parse_version(config::kVersion)));
}

static void test_urls_and_sources() {
    auto u = parse_url("https://api.github.com/repos/o/r/releases/latest");
    CHECK(u && u->secure && u->host == "api.github.com" && u->port == 443 && u->target == "/repos/o/r/releases/latest");
    u = parse_url("HTTP://127.0.0.1:8080/a?b=1#frag");
    CHECK(u && !u->secure && u->host == "127.0.0.1" && u->port == 8080 && u->target == "/a?b=1");
    u = parse_url("https://objects.githubusercontent.com");
    CHECK(u && u->target == "/");
    u = parse_url("https://host?x=1");
    CHECK(u && u->target == "/?x=1");
    u = parse_url("http://example.com");
    CHECK(u && u->port == 80);
    for (const char* bad : {"", "ftp://x/", "https://", "https:///x", "https://user@host/", "https://host:0/",
                            "https://host:99999/", "https://host:/", "https://exa mple.com/", "https://host/a b",
                            "javascript:alert(1)", "//github.com/x", "https://[::1]/", "https://host/\\evil"}) {
        CHECK(!parse_url(bad));
    }

    UpdateSource github;  // the real thing
    const auto allowed = [](const UpdateSource& source, const char* text) {
        auto url = parse_url(text);
        return url && download_allowed(*url, source);
    };
    CHECK(allowed(github, "https://api.github.com/repos/o/r/releases/latest"));
    CHECK(allowed(github, "https://github.com/o/r/releases/download/v1/Aether.exe"));
    CHECK(allowed(github, "https://objects.githubusercontent.com/x?sig=1"));
    CHECK(allowed(github, "https://release-assets.githubusercontent.com/x"));
    CHECK(!allowed(github, "http://github.com/x"));                  // not encrypted
    CHECK(!allowed(github, "https://github.com:8443/x"));            // odd port
    CHECK(!allowed(github, "https://evilgithub.com/x"));
    CHECK(!allowed(github, "https://github.com.evil.com/x"));
    CHECK(!allowed(github, "https://notgithubusercontent.com/x"));
    CHECK(!allowed(github, "https://githubusercontent.com/x"));      // only its sub-domains
    CHECK(!allowed(github, "http://127.0.0.1:5000/x"));
    CHECK(!allowed(github, "https://raw.example.com/github.com"));

    auto stand_in = parse_update_base("http://127.0.0.1:5000");
    CHECK(stand_in && !stand_in->secure && stand_in->port == 5000);
    CHECK(parse_update_base("http://localhost:5000/"));
    for (const char* bad : {"", "https://127.0.0.1:5000", "http://example.com:5000", "http://127.0.0.1", "http://0.0.0.0:5000",
                            "http://127.0.0.1.evil.com:5000"}) {
        CHECK(!parse_update_base(bad));
    }
    CHECK(allowed(*stand_in, "http://127.0.0.1:5000/download/Aether.exe"));
    CHECK(!allowed(*stand_in, "http://127.0.0.1:5001/download/Aether.exe"));  // another port on this PC
    CHECK(!allowed(*stand_in, "https://github.com/o/r/releases/download/v1/Aether.exe"));  // the stand-in stays on its own
}

static std::string release_json(const std::string& tag, const std::string& extra = "", const std::string& assets = "") {
    const std::string exe =
        R"({"name":"Aether.exe","browser_download_url":"https://github.com/o/r/releases/download/v1.2.3/Aether.exe","size":3725584)";
    const std::string sum =
        R"({"name":"Aether.exe.sha256","browser_download_url":"https://github.com/o/r/releases/download/v1.2.3/Aether.exe.sha256","size":82})";
    return R"({"tag_name":")" + tag + R"(","draft":false,"prerelease":false,"body":"Fixes.\r\nMore.",)" +
           R"("html_url":"https://github.com/o/r/releases/tag/v1.2.3",)" + extra + R"("assets":[)" +
           (assets.empty() ? exe + "}," + sum : assets) + "]}";
}

static void test_releases() {
    std::string why;
    auto info = parse_release(parse(release_json("v1.2.3")), why);
    CHECK(info.has_value());
    if (info) {
        CHECK(info->tag == "v1.2.3" && version_string(info->version) == "1.2.3");
        CHECK(info->notes == "Fixes.\nMore.");
        CHECK(info->page_url == "https://github.com/o/r/releases/tag/v1.2.3");
        CHECK(info->exe_url == "https://github.com/o/r/releases/download/v1.2.3/Aether.exe");
        CHECK(info->exe_size == 3725584);
        CHECK(info->sha256_url == "https://github.com/o/r/releases/download/v1.2.3/Aether.exe.sha256");
        CHECK(info->digest.empty() && info->problem.empty());
    }

    // Never offered: drafts, pre-releases, tags that are not versions, junk.
    CHECK(!parse_release(parse(R"({"tag_name":"v1.2.3","draft":true,"assets":[]})"), why));
    CHECK(!parse_release(parse(R"({"tag_name":"v1.2.3","prerelease":true,"assets":[]})"), why));
    CHECK(!parse_release(parse(release_json("nightly")), why));
    CHECK(!parse_release(parse(release_json("v1.2.3-beta")), why));
    CHECK(!why.empty());
    CHECK(!parse_release(parse("[]"), why));
    CHECK(!parse_release(parse("{}"), why));

    // Newer but not installable yet: reported, with the reason.
    info = parse_release(parse(R"({"tag_name":"v1.2.3","assets":null})"), why);
    CHECK(info && info->problem.find("not uploaded yet") != std::string::npos);
    info = parse_release(parse(R"({"tag_name":"v1.2.3","assets":[{"name":"Other.zip","browser_download_url":"https://github.com/x"}]})"), why);
    CHECK(info && info->problem.find("not uploaded yet") != std::string::npos);
    info = parse_release(
        parse(release_json("v1.2.3", "", R"({"name":"Aether.exe","browser_download_url":"https://github.com/o/r/Aether.exe","size":9})")),
        why);
    CHECK(info && info->problem.find("no checksum") != std::string::npos);

    // GitHub's own digest is enough on its own, and is normalised.
    const std::string upper(64, 'A');
    info = parse_release(
        parse(release_json("v1.2.3", "",
                           R"({"name":"Aether.exe","browser_download_url":"https://github.com/o/r/Aether.exe","size":9,"digest":"sha256:)" +
                               upper + R"("})")),
        why);
    CHECK(info && info->problem.empty() && info->digest == std::string(64, 'a'));
    info = parse_release(
        parse(release_json("v1.2.3", "",
                           R"({"name":"Aether.exe","browser_download_url":"https://github.com/o/r/Aether.exe","size":9,"digest":"sha256:abc"})")),
        why);
    CHECK(info && info->digest.empty() && !info->problem.empty());  // a short digest is not trusted

    // The release page is only kept if it is on github.com; long notes are cut.
    info = parse_release(parse(R"({"tag_name":"1.2.3","html_url":"https://evil.example/x","body":")" + std::string(5000, 'x') +
                               R"(","assets":[]})"),
                         why);
    CHECK(info && info->page_url.empty() && utf8_count(info->notes) == 1200 && info->tag == "1.2.3");
}

static void test_checksums_and_exes() {
    const std::string hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    CHECK(parse_checksum(hash + "  Aether.exe\n", "Aether.exe") == hash);
    CHECK(parse_checksum(hash + " *Aether.exe\r\n", "Aether.exe") == hash);
    CHECK(parse_checksum(hash, "Aether.exe") == hash);
    CHECK(parse_checksum("\xEF\xBB\xBF\n\n  " + hash + "\n", "Aether.exe") == hash);
    std::string shouting = hash;
    for (char& c : shouting) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    CHECK(parse_checksum(shouting + "  Aether.exe", "Aether.exe") == hash);
    CHECK(!parse_checksum(hash + "  Other.exe\n", "Aether.exe"));        // someone else's checksum
    CHECK(!parse_checksum(hash.substr(1) + "  Aether.exe\n", "Aether.exe"));
    CHECK(!parse_checksum(hash + "0  Aether.exe\n", "Aether.exe"));
    CHECK(!parse_checksum("g" + hash.substr(1), "Aether.exe"));
    CHECK(!parse_checksum("", "Aether.exe"));
    CHECK(!parse_checksum("not a checksum\n", "Aether.exe"));

    CHECK(looks_like_x64_exe(fake_pe(0x8664, 0x0022)));
    CHECK(!looks_like_x64_exe(fake_pe(0x014c, 0x0022)));  // 32-bit
    CHECK(!looks_like_x64_exe(fake_pe(0xAA64, 0x0022)));  // ARM
    CHECK(!looks_like_x64_exe(fake_pe(0x8664, 0x2022)));  // a DLL
    CHECK(!looks_like_x64_exe(fake_pe(0x8664, 0x0000)));  // not executable
    std::string no_mz = fake_pe(0x8664, 0x0022);
    no_mz[0] = 'Z';
    CHECK(!looks_like_x64_exe(no_mz));
    std::string no_pe = fake_pe(0x8664, 0x0022);
    no_pe[0x80] = 'X';
    CHECK(!looks_like_x64_exe(no_pe));
    CHECK(!looks_like_x64_exe(fake_pe(0x8664, 0x0022).substr(0, 0x90)));  // cut short
    CHECK(!looks_like_x64_exe(""));
    CHECK(!looks_like_x64_exe("<html>not found</html>"));
    // This very program is a 64-bit Windows exe.
    std::wstring me(32768, L'\0');
    me.resize(GetModuleFileNameW(nullptr, me.data(), static_cast<DWORD>(me.size())));
    std::string bytes;
    CHECK(read_file(fs::path(me), bytes) && looks_like_x64_exe(bytes.substr(0, 4096)));
}

int main() {
    test_json();
    test_util();
    test_messages();
    test_upstream_helpers();
    test_store_and_vault();
    test_sha256();
    test_versions();
    test_urls_and_sources();
    test_releases();
    test_checksums_and_exes();
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
