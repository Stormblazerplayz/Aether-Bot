// Unit tests for the parts the API tests cannot reach directly. Run: aether_tests.exe
#include <windows.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <exception>
#include <filesystem>
#include <functional>
#include <initializer_list>
#include <iterator>
#include <set>
#include <string>
#include <vector>

#include "config.h"
#include "json.h"
#include "local_ai.h"
#include "messages.h"
#include "proactive.h"
#include "sha256.h"
#include "store.h"
#include "todos.h"
#include "updater.h"
#include "upstream.h"
#include "util.h"
#include "vault.h"
#include "check.h"
#include "tests.h"

using namespace aether;
namespace fs = std::filesystem;

int g_checks = 0;
int g_failed = 0;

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
    CHECK(same_words("  Make\tIT   Harder ") == "make it harder");
    CHECK(same_words("\xC3\x89t\xC3\xA9") == "\xC3\x89t\xC3\xA9");  // only ASCII letters change case
    CHECK(same_words(" \n ").empty());
    CHECK(same_words("AZ  Az aZ az") == "az az az az");  // the first and the last capital fold too
    CHECK(same_words("@[`{") == "@[`{");                  // and the characters next to them do not
    CHECK(has_words("a") && has_words("7") && has_words("...x") && has_words("\xC3\xA9") && has_words("\xE2\x9C\x93"));
    CHECK(!has_words("") && !has_words("  ") && !has_words("...") && !has_words("\"'`") && !has_words("- * _"));
    CHECK(has_words("A") && has_words("Z") && has_words("z") && has_words("0") && has_words("9"));  // both ends of each range
    CHECK(!has_words("@[`{/:"));                                                                    // and just outside them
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

    // A bot that builds on Lightning sends Lightning's instructions, then who it is, then its own, which win.
    Json base = Json::object();  // Lightning's entry in the roster
    base.set("builtin", "lightning");
    base.set("instructions", Json());
    Json custom = Json::object();
    custom.set("builtin", "");
    custom.set("name", "Pirate");
    custom.set("lightning", true);
    custom.set("instructions", "  Talk like a pirate.  ");
    const std::string who =
        "\n\nYou are called \"Pirate\", not Lightning; the text above is Lightning's way of working, which you share.";
    const std::string wins = " Your own instructions follow. Where they differ from the text above, follow your own.";
    CHECK(compose_instructions(custom, base, "  L  ") == "L" + who + wins + "\n\nTalk like a pirate.");
    custom.set("instructions", "");  // nothing of its own: Lightning's text and who it is
    CHECK(compose_instructions(custom, base, "L") == "L" + who);
    custom.set("instructions", Json());  // null is the same for a custom bot: it has no built-in text
    CHECK(compose_instructions(custom, base, "L") == "L" + who);
    // Lightning's owner edited it: the bots built on it follow the edit, not the built-in text.
    base.set("instructions", "  My Lightning.  ");
    CHECK(compose_instructions(custom, base, "L") == "My Lightning." + who);
    // Lightning emptied on purpose: nothing to build on, so only the bot's own instructions.
    base.set("instructions", "");
    custom.set("instructions", "Own.");
    CHECK(compose_instructions(custom, base, "L") == "Own.");
    // If Lightning cannot be found, the built-in text stands in for it.
    CHECK(compose_instructions(custom, Json(), "L") == "L" + who + wins + "\n\nOwn.");
    // The switch off, missing or not a real true/false: the bot's own instructions only.
    custom.set("lightning", false);
    CHECK(compose_instructions(custom, base, "L") == "Own.");
    custom.set("lightning", "yes");
    CHECK(compose_instructions(custom, Json(), "L") == "Own.");
    Json bare = Json::object();
    bare.set("builtin", "");
    bare.set("instructions", "Own.");
    CHECK(compose_instructions(bare, Json(), "L") == "Own.");
    // The plain Claude bot may switch it on like any other.
    Json claude = Json::object();
    claude.set("builtin", "claude");
    claude.set("name", "Claude");
    claude.set("lightning", true);
    claude.set("instructions", Json());
    CHECK(compose_instructions(claude, Json(), "L") == "L\n\nYou are called \"Claude\", not Lightning; the text above is "
                                                       "Lightning's way of working, which you share.");
    // Lightning itself never builds on anything, even if its entry claims so.
    base.set("instructions", Json());
    base.set("lightning", true);
    CHECK(compose_instructions(base, base, "L") == "L");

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
    CHECK(roster.items()[0].get_str("icon") == "bolt");   // Lightning wears the bolt
    CHECK(roster.items()[1].get_str("icon") == "spark");  // plain Claude wears the spark
    // Neither built-in bot builds on Lightning to begin with (Lightning is the base; plain Claude is plain).
    CHECK(roster.items()[0].at("lightning").is_bool() && !roster.items()[0].at("lightning").boolean());
    CHECK(roster.items()[1].at("lightning").is_bool() && !roster.items()[1].at("lightning").boolean());
    std::error_code ec;
    CHECK(fs::exists(dir / "bots.json", ec));

    // Both built-in bots work ahead of the person to begin with.
    CHECK(roster.items()[0].at("proactive").is_bool() && roster.items()[0].at("proactive").boolean());
    CHECK(roster.items()[1].at("proactive").is_bool() && roster.items()[1].at("proactive").boolean());

    Json mine = store.create_bot("Mine", "rose", "palette", "claude-opus-5-5", true, true, Json("Be kind."));
    CHECK(store.bots().size() == 3);
    CHECK(mine.at("lightning").is_bool() && mine.at("lightning").boolean());
    CHECK(mine.at("proactive").is_bool() && mine.at("proactive").boolean());
    CHECK(store.find_bot(mine.get_str("id"))->at("lightning").boolean());
    store.update_bot(mine.get_str("id"), [](Json& b) { b.set("lightning", false); });
    CHECK(!store.find_bot(mine.get_str("id"))->at("lightning").boolean());
    CHECK(store.find_bot(mine.get_str("id"))->at("proactive").boolean());  // the other switch is not touched
    store.update_bot(mine.get_str("id"), [](Json& b) { b.set("lightning", true); });
    store.update_bot(mine.get_str("id"), [](Json& b) { b.set("proactive", false); });
    CHECK(!store.find_bot(mine.get_str("id"))->at("proactive").boolean());
    CHECK(store.find_bot(mine.get_str("id"))->at("lightning").boolean());
    {
        Store again(dir);  // both switches are kept across a restart
        CHECK(!again.find_bot(mine.get_str("id"))->at("proactive").boolean());
        CHECK(again.find_bot(mine.get_str("id"))->at("lightning").boolean());
    }
    store.update_bot(mine.get_str("id"), [](Json& b) { b.set("proactive", true); });
    // The two switches do not get swapped on the way in, whichever way round they are.
    Json calm = store.create_bot("Calm", "aqua", "book", "claude-haiku-5-5", true, false, Json());
    CHECK(calm.at("lightning").boolean() && !calm.at("proactive").boolean());
    CHECK(store.find_bot(calm.get_str("id"))->at("lightning").boolean() && !store.find_bot(calm.get_str("id"))->at("proactive").boolean());
    Json plain = store.create_bot("Plain", "aqua", "book", "claude-haiku-5-5", false, true, Json());
    CHECK(!plain.at("lightning").boolean() && plain.at("proactive").boolean());
    CHECK(!store.find_bot(plain.get_str("id"))->at("lightning").boolean() && store.find_bot(plain.get_str("id"))->at("proactive").boolean());
    store.delete_bot(calm.get_str("id"));
    store.delete_bot(plain.get_str("id"));
    CHECK(store.bots().size() == 3);
    CHECK(mine.get_str("icon") == "palette");
    CHECK(store.find_bot(mine.get_str("id"))->get_str("icon") == "palette");
    CHECK(store.find_bot(mine.get_str("id"))->get_str("instructions") == "Be kind.");
    store.update_bot(mine.get_str("id"), [](Json& b) { b.set("name", "Renamed"); });
    CHECK(store.find_bot(mine.get_str("id"))->get_str("name") == "Renamed");
    CHECK(store.find_bot(mine.get_str("id"))->get_str("icon") == "palette");  // a rename keeps the icon
    store.update_bot(mine.get_str("id"), [](Json& b) { b.set("icon", "rocket"); });
    {
        Store again(dir);  // a fresh start reads it back from bots.json
        CHECK(again.find_bot(mine.get_str("id"))->get_str("icon") == "rocket");
    }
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
    CHECK(roster.items()[0].get_str("icon") == "bolt" && roster.items()[1].get_str("icon") == "spark");

    // A bot saved before icons existed gets "robot"; an icon this version does not know is replaced the
    // same way (the name is exact: capitals, spaces and numbers do not count); a good one is kept.
    write_file_atomic(dir / "bots.json",
                      R"({"bots":[{"id":"00000000000000000000000000000001","name":"Lightning","icon":"palette"},)"
                      R"({"id":"0000000000000000000000000000000a","name":"Old"},)"
                      R"({"id":"0000000000000000000000000000000b","name":"Shouty","icon":"Bolt"},)"
                      R"({"id":"0000000000000000000000000000000c","name":"Spacey","icon":"bolt "},)"
                      R"({"id":"0000000000000000000000000000000d","name":"Number","icon":7},)"
                      R"({"id":"0000000000000000000000000000000e","name":"Keeper","icon":"globe"}]})");
    roster = store.bots();
    CHECK(roster.size() == 6);
    CHECK(roster.items()[0].get_str("icon") == "palette");  // even Lightning may change its icon
    CHECK(roster.items()[1].get_str("icon") == "robot");
    CHECK(roster.items()[2].get_str("icon") == "robot");
    CHECK(roster.items()[3].get_str("icon") == "robot");
    CHECK(roster.items()[4].get_str("icon") == "robot");
    CHECK(roster.items()[5].get_str("icon") == "globe");

    // A bot saved before the Lightning switch existed builds on Lightning, except the plain Claude bot; Lightning
    // itself never does, whatever the file says. An explicit true or false is kept; anything else is the default.
    write_file_atomic(dir / "bots.json",
                      R"({"bots":[{"id":"00000000000000000000000000000001","name":"Lightning","lightning":true},)"
                      R"({"id":"00000000000000000000000000000002","name":"Claude"},)"
                      R"({"id":"0000000000000000000000000000000a","name":"Old"},)"
                      R"({"id":"0000000000000000000000000000000b","name":"Off","lightning":false},)"
                      R"({"id":"0000000000000000000000000000000c","name":"On","lightning":true},)"
                      R"({"id":"0000000000000000000000000000000d","name":"Odd","lightning":"no"},)"
                      R"({"id":"0000000000000000000000000000000e","name":"Number","lightning":0}]})");
    roster = store.bots();
    CHECK(roster.size() == 7);
    CHECK(!roster.items()[0].at("lightning").boolean());                                   // Lightning: never
    CHECK(roster.items()[1].at("lightning").is_bool() && !roster.items()[1].at("lightning").boolean());  // Claude: off
    CHECK(roster.items()[2].at("lightning").is_bool() && roster.items()[2].at("lightning").boolean());   // old: on
    CHECK(roster.items()[3].at("lightning").is_bool() && !roster.items()[3].at("lightning").boolean());  // asked off
    CHECK(roster.items()[4].at("lightning").is_bool() && roster.items()[4].at("lightning").boolean());   // asked on
    CHECK(roster.items()[5].at("lightning").is_bool() && roster.items()[5].at("lightning").boolean());   // odd: default
    CHECK(roster.items()[6].at("lightning").is_bool() && roster.items()[6].at("lightning").boolean());   // odd: default

    // A bot saved before the proactive switch existed works ahead of the person, the built-ins too. An explicit
    // true or false is kept (Lightning may be switched off like any other); anything else is the default.
    write_file_atomic(dir / "bots.json",
                      R"({"bots":[{"id":"00000000000000000000000000000001","name":"Lightning","proactive":false},)"
                      R"({"id":"00000000000000000000000000000002","name":"Claude"},)"
                      R"({"id":"0000000000000000000000000000000a","name":"Old"},)"
                      R"({"id":"0000000000000000000000000000000b","name":"Off","proactive":false},)"
                      R"({"id":"0000000000000000000000000000000c","name":"On","proactive":true},)"
                      R"({"id":"0000000000000000000000000000000d","name":"Odd","proactive":"no"},)"
                      R"({"id":"0000000000000000000000000000000e","name":"Number","proactive":0},)"
                      R"({"id":"0000000000000000000000000000000f","name":"Null","proactive":null}]})");
    roster = store.bots();
    CHECK(roster.size() == 8);
    CHECK(roster.items()[0].at("proactive").is_bool() && !roster.items()[0].at("proactive").boolean());  // asked off
    for (size_t i = 1; i < roster.size(); ++i) CHECK(roster.items()[i].at("proactive").is_bool());       // always a real bool
    CHECK(roster.items()[1].at("proactive").boolean());   // Claude: default on
    CHECK(roster.items()[2].at("proactive").boolean());   // old: default on
    CHECK(!roster.items()[3].at("proactive").boolean());  // asked off
    CHECK(roster.items()[4].at("proactive").boolean());   // asked on
    CHECK(roster.items()[5].at("proactive").boolean());   // odd: default
    CHECK(roster.items()[6].at("proactive").boolean());   // odd: default
    CHECK(roster.items()[7].at("proactive").boolean());   // null: default
    // The Lightning switch is not read from the proactive one, nor the other way round.
    CHECK(roster.items()[2].at("lightning").boolean() && roster.items()[3].at("lightning").boolean());

    // Starter buttons. A new bot has none; the list it is made with, or given later, is kept across a restart; a
    // hand-edited file is put right when it is read (texts cleaned, repeats and extras dropped), never refused.
    for (const Json& bot : roster.items()) CHECK(bot.at("starters").is_array() && bot.at("starters").size() == 0);
    {
        Json two = Json::array();
        two.push("Quiz me on fractions");
        two.push("Explain photosynthesis, then test me");
        Json quizzer = store.create_bot("Quizzer", "blue", "book", "claude-haiku-5-5", false, true, Json("Quiz me."), two);
        CHECK(quizzer.at("starters").is_array() && quizzer.at("starters").size() == 2);
        CHECK(quizzer.at("starters").items()[1].str() == "Explain photosynthesis, then test me");
        Json plain_bot = store.create_bot("Quiet", "blue", "book", "claude-haiku-5-5", false, true, Json());
        CHECK(plain_bot.at("starters").is_array() && plain_bot.at("starters").size() == 0);
        store.update_bot(quizzer.get_str("id"), [](Json& b) {
            Json one = Json::array();
            one.push("Only one now");
            b.set("starters", one);
        });
        {
            Store again(dir);
            const Json back = again.find_bot(quizzer.get_str("id"))->at("starters");
            CHECK(back.is_array() && back.size() == 1 && back.items()[0].str() == "Only one now");
            CHECK(again.find_bot(plain_bot.get_str("id"))->at("starters").size() == 0);
        }
        store.delete_bot(quizzer.get_str("id"));
        store.delete_bot(plain_bot.get_str("id"));
    }
    write_file_atomic(
        dir / "bots.json",
        R"({"bots":[{"id":"00000000000000000000000000000001","name":"Lightning"},)"
        R"({"id":"0000000000000000000000000000000a","name":"Old"},)"
        R"({"id":"0000000000000000000000000000000b","name":"Odd","starters":"nope"},)"
        R"({"id":"0000000000000000000000000000000c","name":"Object","starters":{"a":"b"}},)"
        R"({"id":"0000000000000000000000000000000d","name":"Messy","starters":[1,"  Hello   there ","hello there","","...","One","Two","Three","Four"]},)"
        R"({"id":"0000000000000000000000000000000e","name":"Long","starters":[")" + std::string(100, 'x') + R"("]}]})");
    roster = store.bots();
    CHECK(roster.size() == 6);
    for (const Json& bot : roster.items()) CHECK(bot.at("starters").is_array());
    CHECK(roster.items()[0].at("starters").size() == 0);  // none saved
    CHECK(roster.items()[1].at("starters").size() == 0);  // saved before starters existed
    CHECK(roster.items()[2].at("starters").size() == 0);  // not a list
    CHECK(roster.items()[3].at("starters").size() == 0);  // not a list
    CHECK(roster.items()[4].at("starters").size() == 4);
    CHECK(roster.items()[4].at("starters").size() == 4 && roster.items()[4].at("starters").items()[0].str() == "Hello there");
    CHECK(roster.items()[4].at("starters").size() == 4 && roster.items()[4].at("starters").items()[1].str() == "One");
    CHECK(roster.items()[4].at("starters").size() == 4 && roster.items()[4].at("starters").items()[3].str() == "Three");  // "Four" is one too many
    CHECK(roster.items()[5].at("starters").size() == 1 && roster.items()[5].at("starters").items()[0].str() == std::string(80, 'x'));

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

static void test_bot_icons() {
    constexpr size_t n = std::size(config::kBotIcons);
    CHECK(n == 15);  // the picker offers exactly fifteen
    std::set<std::string> seen;
    for (const char* icon : config::kBotIcons) {
        CHECK(config::is_bot_icon(icon));
        seen.insert(icon);
        // Names are plain lower-case words, so they are safe to store, send and show as they are.
        std::string name = icon;
        CHECK(!name.empty() && name.size() <= 8);
        CHECK(std::all_of(name.begin(), name.end(), [](char c) { return c >= 'a' && c <= 'z'; }));
    }
    CHECK(seen.size() == 15);  // no name twice
    CHECK(std::string(config::kBotIcons[0]) == "bolt");
    CHECK(std::string(config::kBotIcons[1]) == "spark");
    CHECK(std::string(config::kBotIcons[2]) == "robot");  // the first new bot starts here
    CHECK(config::is_bot_icon(config::kLightningIcon));
    CHECK(config::is_bot_icon(config::kClaudeIcon));
    CHECK(config::is_bot_icon(config::kFallbackIcon));
    CHECK(!config::is_bot_icon(""));
    CHECK(!config::is_bot_icon("Bolt"));
    CHECK(!config::is_bot_icon(" bolt"));
    CHECK(!config::is_bot_icon("bolt\n"));
    CHECK(!config::is_bot_icon("bol"));
    CHECK(!config::is_bot_icon("bolts"));
    CHECK(!config::is_bot_icon("../bolt"));
    CHECK(!config::is_bot_icon(std::string("bolt\0", 5)));  // a name with a hidden end mark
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

// ---------------------------------------------------------------- to-do lists

using Shape = std::vector<std::pair<std::string, bool>>;

static Shape shape(const TodoList& list) {
    Shape out;
    for (const TodoItem& item : list) out.emplace_back(item.text, item.done);
    return out;
}

static bool same(const TodoList& list, const Shape& want) { return shape(list) == want; }

static bool ends_with(const std::string& text, const std::string& tail) {
    return text.size() >= tail.size() && text.compare(text.size() - tail.size(), tail.size(), tail) == 0;
}

static void test_todo_blocks() {
    const TodoList none;
    CHECK(same(parse_todo_block("- [ ] Draw the board\n- [x] Read the rules\n", none),
               {{"Draw the board", false}, {"Read the rules", true}}));
    CHECK(same(parse_todo_block("\r\n- [ ] Draw the board\r\n- [x] Read the rules\r\n", none),
               {{"Draw the board", false}, {"Read the rules", true}}));
    CHECK(parse_todo_block("", none).empty());
    CHECK(parse_todo_block("\n\n  \n", none).empty());

    // Every way a small model writes a task.
    CHECK(same(parse_todo_block("* [X] Upper\n+ [ ] Plus\n\xE2\x80\xA2 Bullet\n1. Numbered\n2) Paren\n"
                                "[\xE2\x9C\x93] Tick\n[\xE2\x9C\x94] Heavy\n~~Struck~~\n- ~~Old~~\n**Bold task**\n"
                                "Plain line\n-[x]no space\n\t- [ ] Indented\n",
                                none),
               {{"Upper", true}, {"Plus", false}, {"Bullet", false}, {"Numbered", false}, {"Paren", false},
                {"Tick", true}, {"Heavy", true}, {"Struck", true}, {"Old", true}, {"Bold task", false},
                {"Plain line", false}, {"no space", true}, {"Indented", false}}));
    // Fences, headings and empty boxes are not tasks. A bullet makes a line a task even if it ends in a colon.
    CHECK(same(parse_todo_block("```\n- [ ] Real task\n```\n~~~\n", none), {{"Real task", false}}));
    CHECK(same(parse_todo_block("Tasks:\n- [ ] A\n- Steps:\n", none), {{"A", false}, {"Steps:", false}}));
    CHECK(parse_todo_block("- [ ]\n- [x]   \n-\n- \n---\n***\n___\n===\n\xE2\x80\xA2\n+ \n", none).empty());
    // Spaces inside a task are collapsed, and a task whose words match an earlier one is a repeat.
    CHECK(same(parse_todo_block("- [ ] a  b\n- [x] A B \n- [ ] A\xC2\xA0" "B\n- [ ] c\n", none), {{"a b", false}, {"c", false}}));
    CHECK(same(parse_todo_block("- [ ] Same\n- [x] same  \n- [ ] SAME\n", none), {{"Same", false}}));

    // Limits: 40 tasks, 160 characters each, whole characters only.
    std::string many;
    for (int i = 0; i < 50; ++i) many += "- [ ] task " + std::to_string(i) + "\n";
    TodoList forty = parse_todo_block(many, none);
    CHECK(forty.size() == 40);
    CHECK(forty.back().text == "task 39");
    std::set<std::string> ids;
    for (const TodoItem& t : forty) ids.insert(t.id);
    CHECK(ids.size() == 40);
    for (const TodoItem& t : forty) CHECK(is_hex_id(t.id));
    TodoList long_one = parse_todo_block("- [ ] " + std::string(300, 'x') + "\n", none);
    CHECK(long_one.size() == 1 && long_one[0].text == std::string(160, 'x'));
    std::string accents;
    for (int i = 0; i < 200; ++i) accents += "\xC3\xA9";
    TodoList cut_accents = parse_todo_block("- [ ] " + accents + "\n", none);
    CHECK(cut_accents.size() == 1 && cut_accents[0].text.size() == 320 && utf8_count(cut_accents[0].text) == 160);

    // A task keeps its id while its words stay the same; a new task gets a new one.
    TodoList before = parse_todo_block("- [ ] Draw\n- [ ] Paint\n- [ ] Draw\n", none);
    CHECK(before.size() == 2);
    TodoList after = parse_todo_block("- [x] paint\n- [ ] DRAW  \n- [ ] New\n- [ ] new\n", before);
    CHECK(same(after, {{"paint", true}, {"DRAW", false}, {"New", false}}));
    CHECK(after[0].id == before[1].id);
    CHECK(after[1].id == before[0].id);
    CHECK(after[2].id != before[0].id && after[2].id != before[1].id && is_hex_id(after[2].id));
    TodoList reworded = parse_todo_block("- [ ] Paint the board\n", before);
    CHECK(reworded.size() == 1 && reworded[0].id != before[0].id && reworded[0].id != before[1].id);
    // An id is never given out twice, even when the old list had the same words twice.
    TodoList twins = todos_from_json(parse(R"([{"id":"11111111111111111111111111111111","text":"Twin"},
                                               {"id":"22222222222222222222222222222222","text":"twin"}])"));
    CHECK(twins.size() == 2);
    CHECK(parse_todo_block("- [ ] twin\n", twins)[0].id == twins[0].id);
}

static void test_todo_json() {
    const std::string a = "0123456789abcdef0123456789abcdef";
    TodoList list = todos_from_json(parse(
        R"([{"id":")" + a + R"(","text":"  a \n b ","done":true},{"id":")" + a + R"(","text":"dup id"},{"text":""},5,
            {"text":"c","done":"yes"},{"id":"nope","text":"d"},{"id":"ABCDEF0123456789ABCDEF0123456789","text":"upper id"}])"));
    CHECK(same(list, {{"a b", true}, {"dup id", false}, {"c", false}, {"d", false}, {"upper id", false}}));
    CHECK(list[0].id == a);
    std::set<std::string> ids;
    for (const TodoItem& t : list) {
        ids.insert(t.id);
        CHECK(is_hex_id(t.id));
    }
    CHECK(ids.size() == 5);
    CHECK(todos_from_json(parse("{}")).empty());
    CHECK(todos_from_json(parse("null")).empty());
    CHECK(todos_from_json(parse("\"text\"")).empty());
    std::string fifty = "[";
    for (int i = 0; i < 50; ++i) fifty += std::string(i ? "," : "") + "{\"text\":\"t" + std::to_string(i) + "\"}";
    CHECK(todos_from_json(parse(fifty + "]")).size() == 40);

    // Written out and read back, a list is the same list.
    Json written = todos_to_json(list);
    CHECK(written.is_array() && written.size() == 5);
    CHECK(written.items()[0].get_str("id") == a && written.items()[0].at("done").boolean());
    TodoList again = todos_from_json(written);
    CHECK(again.size() == list.size());
    for (size_t i = 0; i < again.size() && i < list.size(); ++i) {
        CHECK(again[i].id == list[i].id && again[i].text == list[i].text && again[i].done == list[i].done);
    }

    // What the page may send.
    TodoList out;
    std::string problem;
    CHECK(todos_from_page(parse(R"([{"text":"ok","done":false},{"text":"no flag"},{"text":"  ","done":true}])"), out, problem));
    CHECK(same(out, {{"ok", false}, {"no flag", false}}));
    CHECK(todos_from_page(parse("[]"), out, problem) && out.empty());
    for (const char* bad : {"{}", "null", "\"x\"", "[5]", "[\"x\"]", R"([{"done":true}])", R"([{"text":5,"done":false}])",
                            R"([{"text":"a","done":"yes"}])", R"([{"text":"a","done":1}])", R"([{"text":null}])"}) {
        problem.clear();
        CHECK(!todos_from_page(parse(bad), out, problem));
        CHECK(!problem.empty());
    }
    CHECK(!todos_from_page(parse("{}"), out, problem) && problem == "The to-do list must be a list of tasks.");
    CHECK(!todos_from_page(parse("[5]"), out, problem) && problem == "Each task needs text and a done flag.");
    std::string forty_one = "[";
    for (int i = 0; i < 41; ++i) forty_one += std::string(i ? "," : "") + R"({"text":"x","done":false})";
    CHECK(!todos_from_page(parse(forty_one + "]"), out, problem));
    CHECK(problem == "That is too many tasks. A list holds 40 at most.");
    std::string forty = "[";
    for (int i = 0; i < 40; ++i) forty += std::string(i ? "," : "") + R"({"text":"x","done":false})";
    CHECK(todos_from_page(parse(forty + "]"), out, problem) && out.size() == 40);

    // What the bot is told.
    TodoList two = {{"11111111111111111111111111111111", "Draw", false}, {"22222222222222222222222222222222", "Paint", true}};
    CHECK(todo_lines(two) == "- [ ] Draw\n- [x] Paint\n");
    CHECK(todo_lines({}).empty());
    const std::string empty_rules = todo_instructions({});
    const std::string rules = todo_instructions(two);
    CHECK(empty_rules.rfind("To-do list:", 0) == 0 && rules.rfind("To-do list:", 0) == 0);
    CHECK(empty_rules.find("<todos>\n- [ ] First task\n- [x] A finished task\n</todos>") != std::string::npos);
    CHECK(ends_with(empty_rules, "The list right now is empty."));
    CHECK(ends_with(rules, "The list right now:\n- [ ] Draw\n- [x] Paint"));
}

// A task the bot cannot go on with is marked "[!]": it is read, kept, written back and counted, and it is never also done.
static void test_todo_blocked() {
    const TodoList list = parse_todo_block(
        "- [x] Draw the board\n- [!] Pick the final logo (needs your choice)\n- [ ] Paint it\n"
        "- [!] ~~Old idea~~\n  * [!]   Spaces are fine  \n- [x] [!] Both marks\n- [!]\n",
        {});
    CHECK(list.size() == 6);  // the last line, "- [!]", has no words, so it is not a task
    CHECK(list[0].text == "Draw the board" && list[0].done && !list[0].blocked);
    CHECK(list[1].text == "Pick the final logo (needs your choice)" && !list[1].done && list[1].blocked);
    CHECK(list[2].text == "Paint it" && !list[2].done && !list[2].blocked);
    CHECK(list[3].text == "Old idea" && list[3].done && !list[3].blocked);  // crossed out means done, never blocked too
    CHECK(list[4].text == "Spaces are fine" && !list[4].done && list[4].blocked);
    // "[x] [!]": the first box is the mark, and the rest is the task's words. It is done, so it is not blocked.
    CHECK(list[5].text == "[!] Both marks" && list[5].done && !list[5].blocked);

    // The lines the bot is shown, and the same list read back.
    TodoList three = {{"11111111111111111111111111111111", "Draw", false, false},
                      {"22222222222222222222222222222222", "Pick a logo", false, true},
                      {"33333333333333333333333333333333", "Paint", true, false}};
    CHECK(todo_lines(three) == "- [ ] Draw\n- [!] Pick a logo\n- [x] Paint\n");
    const TodoList back = parse_todo_block(todo_lines(three), three);
    CHECK(back.size() == 3 && back[1].blocked && !back[0].blocked && !back[2].blocked);
    CHECK(back[1].id == three[1].id);  // the id stays while the words stay
    // A task unblocked by the bot keeps its id too.
    const TodoList unblocked = parse_todo_block("- [ ] Pick a logo\n", three);
    CHECK(unblocked.size() == 1 && !unblocked[0].blocked && unblocked[0].id == three[1].id);

    // The file and the page: "blocked": true shows only on a blocked task, and a done task is never blocked.
    const Json written = todos_to_json(three);
    CHECK(written.items()[0].find("blocked") == nullptr);
    CHECK(written.items()[1].at("blocked").boolean() && written.items()[1].find("blocked")->is_bool());
    CHECK(written.items()[2].find("blocked") == nullptr);
    const TodoList read = todos_from_json(written);
    CHECK(read.size() == 3 && read[1].blocked && !read[0].blocked && !read[2].blocked);
    const TodoList both_flags = todos_from_json(parse(R"([{"text":"x","done":true,"blocked":true},{"text":"y","blocked":true}])"));
    CHECK(both_flags.size() == 2 && both_flags[0].done && !both_flags[0].blocked && both_flags[1].blocked);
    TodoList sent;
    std::string problem;
    CHECK(todos_from_page(parse(R"([{"text":"a","done":false,"blocked":true},{"text":"b","done":false}])"), sent, problem));
    CHECK(sent.size() == 2 && sent[0].blocked && !sent[1].blocked);
    CHECK(!todos_from_page(parse(R"([{"text":"a","done":false,"blocked":"yes"}])"), sent, problem));
    CHECK(problem == "Each task needs text and a done flag.");

    // read_list_line: the old form still works for <next> buttons, and the new one says "blocked".
    std::string text;
    bool done = true;
    bool blocked = false;
    CHECK(read_list_line("- [!] Wait for the key", 160, text, done, blocked) && text == "Wait for the key" && !done && blocked);
    CHECK(read_list_line("- [ ] Plain", 160, text, done, blocked) && text == "Plain" && !done && !blocked);
    CHECK(read_list_line("- [!] Wait for the key", 160, text, done) && text == "Wait for the key" && !done);

    // How a list stands.
    const TodoStats stats = todo_stats(three);
    CHECK(stats.total == 3 && stats.done == 1 && stats.blocked == 1);
    CHECK(stats.next == "Draw" && stats.first_blocked == "Pick a logo");
    const TodoStats none = todo_stats({});
    CHECK(none.total == 0 && none.done == 0 && none.blocked == 0 && none.next.empty() && none.first_blocked.empty());
    const TodoStats only_blocked = todo_stats({three[1]});
    CHECK(only_blocked.total == 1 && only_blocked.next.empty() && only_blocked.first_blocked == "Pick a logo");
    const TodoStats all_done = todo_stats({three[2]});
    CHECK(all_done.done == 1 && all_done.next.empty() && all_done.blocked == 0);

    // What every bot is told about the marks.
    const std::string rules = todo_instructions(three);
    CHECK(rules.find("Mark a task [!] instead of [ ]") != std::string::npos);
    CHECK(rules.find("write the plan as the list before you start the first step") != std::string::npos);
    CHECK(rules.find("carry on with the first one instead of starting over") != std::string::npos);
    CHECK(ends_with(rules, "The list right now:\n- [ ] Draw\n- [!] Pick a logo\n- [x] Paint"));
}

// ---------------------------------------------------------------- cutting blocks out of a stream

struct Cut {
    std::string shown;
    std::vector<std::string> blocks;
    bool operator==(const Cut& other) const { return shown == other.shown && blocks == other.blocks; }
};

static Cut run_filter(TagFilter filter, const std::vector<std::string>& pieces, bool done) {
    Cut out;
    for (const std::string& piece : pieces) out.shown += filter.feed(piece);
    out.shown += filter.finish(done);
    out.blocks = filter.blocks();
    return out;
}

struct FilterCase {
    const char* name;
    int kind;  // 0 the <todos> filter, 1 the <think> filter, 2 the <next> filter
    std::string text;
    bool done;
    Cut want;
};

static void test_tag_filter() {
    const std::vector<FilterCase> cases = {
        {"block at the end", false, "Here is the plan.\n\n<todos>\n- [ ] A\n- [x] B\n</todos>", true,
         {"Here is the plan.\n\n", {"\n- [ ] A\n- [x] B\n"}}},
        {"block in the middle", false, "Before.\n<todos>\n- [ ] M\n</todos>\nAfter.", true,
         {"Before.\nAfter.", {"\n- [ ] M\n"}}},
        {"block only", false, "<todos>\n- [ ] x\n</todos>", true, {"", {"\n- [ ] x\n"}}},
        {"blank space after the block goes", false, "<todos>\n- [ ] x\n</todos>\n\n\n  Answer", true,
         {"Answer", {"\n- [ ] x\n"}}},
        {"two blocks", false, "One\n<todos>\n- [ ] a\n</todos>\nTwo\n<todos>\n- [ ] b\n</todos>\nEnd", true,
         {"One\nTwo\nEnd", {"\n- [ ] a\n", "\n- [ ] b\n"}}},
        {"a block straight after a block", false, "Plan\n<todos>\n- [ ] a\n</todos><todos>\n- [ ] b\n</todos>", true,
         {"Plan\n", {"\n- [ ] a\n", "\n- [ ] b\n"}}},
        {"text on the line of a block's end", false, "<todos>\n- [ ] a\n</todos> then <todos>not a block</todos>", true,
         {"then <todos>not a block</todos>", {"\n- [ ] a\n"}}},
        {"empty block", false, "Cleared.\n<todos></todos>", true, {"Cleared.\n", {""}}},
        {"upper case tags", false, "<TODOS>\n- [ ] x\n</Todos>", true, {"", {"\n- [ ] x\n"}}},
        {"indented tag still starts a line", false, "  <todos>\n- [ ] x\n</todos>", true, {"  ", {"\n- [ ] x\n"}}},
        {"mention inside a sentence", false, "Use the <todos> tag, like <todos>this</todos> in a sentence.", true,
         {"Use the <todos> tag, like <todos>this</todos> in a sentence.", {}}},
        {"closing tag alone", false, "text </todos> more", true, {"text </todos> more", {}}},
        {"no tags at all", false, "No block here.\nJust two lines.", true, {"No block here.\nJust two lines.", {}}},
        {"half a tag at the end is let go", false, "Hello <tod", true, {"Hello <tod", {}}},
        {"a lone angle bracket", false, "a < b and <", true, {"a < b and <", {}}},
        {"never closed, reply ended", false, "Start\n<todos>\n- [ ] x", true, {"Start\n", {"\n- [ ] x"}}},
        {"never closed, reply stopped", false, "Start\n<todos>\n- [ ] x", false, {"Start\n", {}}},
        {"closing tag cut off, reply ended", false, "Start\n<todos>\n- [ ] x\n</tod", true, {"Start\n", {"\n- [ ] x\n"}}},
        {"thinking is cut anywhere in a line", true, "Well <think>secret</think> done", true, {"Well done", {"secret"}}},
        {"thinking first", true, "<think>secret</think>\n\nAnswer", true, {"Answer", {"secret"}}},
        {"thinking never closed", true, "<think>still going", false, {"", {}}},
        {"a next tag is not a todos tag", false, "<next>\n- x\n</next>", true, {"<next>\n- x\n</next>", {}}},
        {"next block at the end", 2, "Done.\n\n<next>\n- Show me an example\n- Make it harder\n</next>", true,
         {"Done.\n\n", {"\n- Show me an example\n- Make it harder\n"}}},
        {"next block in the middle", 2, "A\n<next>\n- x\n</next>\nB", true, {"A\nB", {"\n- x\n"}}},
        {"next block only", 2, "<next>\n- x\n</next>", true, {"", {"\n- x\n"}}},
        {"blank space after a next block goes", 2, "<next>\n- x\n</next>\n\n  Answer", true, {"Answer", {"\n- x\n"}}},
        {"upper case next tags", 2, "<NEXT>\n- x\n</Next>", true, {"", {"\n- x\n"}}},
        {"empty next block", 2, "Done.\n<next></next>", true, {"Done.\n", {""}}},
        {"two next blocks", 2, "A\n<next>\n- a\n</next>\nB\n<next>\n- b\n</next>\nC", true,
         {"A\nB\nC", {"\n- a\n", "\n- b\n"}}},
        {"next mention inside a sentence", 2, "Use the <next> tag, like <next>this</next> in a sentence.", true,
         {"Use the <next> tag, like <next>this</next> in a sentence.", {}}},
        {"a todos tag is not a next tag", 2, "<todos>\n- [ ] x\n</todos>", true, {"<todos>\n- [ ] x\n</todos>", {}}},
        {"half a next tag at the end is let go", 2, "Hello <ne", true, {"Hello <ne", {}}},
        {"next never closed, reply ended", 2, "Start\n<next>\n- x", true, {"Start\n", {"\n- x"}}},
        {"next never closed, reply stopped", 2, "Start\n<next>\n- x", false, {"Start\n", {}}},
    };
    for (const FilterCase& c : cases) {
        const auto make = [&] {
            return c.kind == 1 ? make_think_filter() : c.kind == 2 ? make_next_filter() : make_todo_filter();
        };
        const Cut whole = run_filter(make(), {c.text}, c.done);
        if (!(whole == c.want)) std::printf("  case '%s': got [%s] and %zu blocks\n", c.name, whole.shown.c_str(), whole.blocks.size());
        CHECK(whole == c.want);
        // Cut in two at every place, in three at every pair of places, and one character at a time.
        size_t bad_two = 0, bad_three = 0;
        std::string first_bad;
        for (size_t i = 0; i <= c.text.size(); ++i) {
            if (!(run_filter(make(), {c.text.substr(0, i), c.text.substr(i)}, c.done) == c.want)) {
                if (bad_two++ == 0) first_bad = "two pieces cut at " + std::to_string(i);
            }
            for (size_t j = i; j <= c.text.size(); ++j) {
                if (!(run_filter(make(), {c.text.substr(0, i), c.text.substr(i, j - i), c.text.substr(j)}, c.done) == c.want)) {
                    if (bad_three++ == 0) first_bad = "three pieces cut at " + std::to_string(i) + " and " + std::to_string(j);
                }
            }
        }
        std::vector<std::string> single;
        for (char ch : c.text) single.push_back(std::string(1, ch));
        const bool one_by_one = run_filter(make(), single, c.done) == c.want;
        if (bad_two || bad_three || !one_by_one) {
            std::printf("  case '%s': %zu bad two-piece cuts, %zu bad three-piece cuts, one by one %s (first: %s)\n", c.name,
                        bad_two, bad_three, one_by_one ? "ok" : "BAD", first_bad.c_str());
        }
        CHECK(bad_two == 0);
        CHECK(bad_three == 0);
        CHECK(one_by_one);
    }
    // Nothing is left over after finishing, so a filter can be asked twice.
    TagFilter filter = make_todo_filter();
    filter.feed("a\n<todos>\n- [ ] x\n</todos>");
    CHECK(filter.finish(true).empty() && filter.finish(true).empty());
    CHECK(filter.blocks().size() == 1);
    TagFilter again = make_next_filter();
    again.feed("a\n<next>\n- x\n</next>");
    CHECK(again.finish(true).empty() && again.finish(true).empty());
    CHECK(again.blocks().size() == 1);
}

// A reply goes through the to-do filter and then, whatever that lets through, the <next> filter (run_turn does it
// the same way). Whatever way the pieces fall, the person sees the same text and both blocks are found.
struct Chain {
    std::string shown;
    std::vector<std::string> todos;
    std::vector<std::string> next;
    bool operator==(const Chain& other) const {
        return shown == other.shown && todos == other.todos && next == other.next;
    }
};

static Chain run_chain(const std::vector<std::string>& pieces, bool done) {
    TagFilter todo = make_todo_filter();
    TagFilter next = make_next_filter();
    Chain out;
    for (const std::string& piece : pieces) out.shown += next.feed(todo.feed(piece));
    out.shown += next.feed(todo.finish(done));
    out.shown += next.finish(done);
    out.todos = todo.blocks();
    out.next = next.blocks();
    return out;
}

struct ChainCase {
    const char* name;
    std::string text;
    bool done;
    Chain want;
};

static void test_both_filters() {
    const std::vector<ChainCase> cases = {
        {"to-dos then next", "Here you go.\n\n<todos>\n- [ ] a\n</todos>\n<next>\n- b\n</next>", true,
         {"Here you go.\n\n", {"\n- [ ] a\n"}, {"\n- b\n"}}},
        {"next then to-dos", "Here you go.\n\n<next>\n- b\n</next>\n<todos>\n- [ ] a\n</todos>", true,
         {"Here you go.\n\n", {"\n- [ ] a\n"}, {"\n- b\n"}}},
        {"on one line after each other", "A\n<todos>\n- [ ] a\n</todos><next>\n- b\n</next>", true,
         {"A\n", {"\n- [ ] a\n"}, {"\n- b\n"}}},
        {"a space between them", "A\n<todos>\n- [ ] a\n</todos> <next>\n- b\n</next>", true,
         {"A\n", {"\n- [ ] a\n"}, {"\n- b\n"}}},
        {"text between them", "A\n<next>\n- b\n</next>\nMiddle\n<todos>\n- [ ] a\n</todos>\nEnd", true,
         {"A\nMiddle\nEnd", {"\n- [ ] a\n"}, {"\n- b\n"}}},
        {"an empty to-do block", "<todos></todos><next>\n- b\n</next>", true, {"", {""}, {"\n- b\n"}}},
        {"only a to-do block", "Plan\n<todos>\n- [ ] a\n</todos>", true, {"Plan\n", {"\n- [ ] a\n"}, {}}},
        {"only a next block", "Answer\n<next>\n- b\n</next>", true, {"Answer\n", {}, {"\n- b\n"}}},
        {"neither", "Just text with <todos> and <next> in a sentence.", true,
         {"Just text with <todos> and <next> in a sentence.", {}, {}}},
        {"a mention then a real block", "Use <next> in text.\n<todos>\n- [ ] a\n</todos>", true,
         {"Use <next> in text.\n", {"\n- [ ] a\n"}, {}}},
        {"next left open, reply ended", "A\n<todos>\n- [ ] a\n</todos>\n<next>\n- b", true,
         {"A\n", {"\n- [ ] a\n"}, {"\n- b"}}},
        {"next left open, reply stopped", "A\n<todos>\n- [ ] a\n</todos>\n<next>\n- b", false,
         {"A\n", {"\n- [ ] a\n"}, {}}},
        {"both blocks cut off, reply stopped", "A\n<next>\n- b\n</next>\n<todos>\n- [ ] a", false,
         {"A\n", {}, {"\n- b\n"}}},
    };
    for (const ChainCase& c : cases) {
        const Chain whole = run_chain({c.text}, c.done);
        if (!(whole == c.want)) {
            std::printf("  case '%s': got [%s], %zu to-do blocks, %zu next blocks\n", c.name, whole.shown.c_str(),
                        whole.todos.size(), whole.next.size());
        }
        CHECK(whole == c.want);
        size_t bad_two = 0, bad_three = 0;
        for (size_t i = 0; i <= c.text.size(); ++i) {
            if (!(run_chain({c.text.substr(0, i), c.text.substr(i)}, c.done) == c.want)) ++bad_two;
            for (size_t j = i; j <= c.text.size(); ++j) {
                if (!(run_chain({c.text.substr(0, i), c.text.substr(i, j - i), c.text.substr(j)}, c.done) == c.want)) {
                    ++bad_three;
                }
            }
        }
        std::vector<std::string> single;
        for (char ch : c.text) single.push_back(std::string(1, ch));
        const bool one_by_one = run_chain(single, c.done) == c.want;
        if (bad_two || bad_three || !one_by_one) {
            std::printf("  case '%s': %zu bad two-piece cuts, %zu bad three-piece cuts, one by one %s\n", c.name, bad_two,
                        bad_three, one_by_one ? "ok" : "BAD");
        }
        CHECK(bad_two == 0);
        CHECK(bad_three == 0);
        CHECK(one_by_one);
    }
}

// ---------------------------------------------------------------- proactive bots

static void test_proactive() {
    // The buttons in a block: one per line.
    CHECK(parse_next_block("\n- Show me an example\n- Make it harder\n") == NextList({"Show me an example", "Make it harder"}));
    CHECK(parse_next_block("\r\n- A\r\n- B\r\n") == NextList({"A", "B"}));
    CHECK(parse_next_block("").empty());
    CHECK(parse_next_block("\n\n  \n").empty());
    // Every way a small model writes a line.
    CHECK(parse_next_block("* Star\n+ Plus\n\xE2\x80\xA2 Bullet\n1. Numbered\n") == NextList({"Star", "Plus", "Bullet", "Numbered"}));
    CHECK(parse_next_block("2) Paren\n**Bold**\nPlain line\n\t- Indented\n") == NextList({"Paren", "Bold", "Plain line", "Indented"}));
    CHECK(parse_next_block("- [ ] Ticked\n- [x] Done\n~~Struck~~\n") == NextList({"Ticked", "Done", "Struck"}));
    // Headings, fences and rules are not buttons.
    CHECK(parse_next_block("Next steps:\n```\n- A\n```\n---\n***\n___\n") == NextList({"A"}));
    // Quotes round a whole line come off; quotes inside the words stay.
    CHECK(parse_next_block("\"Quoted\"\n'Single'\n\xE2\x80\x9C" "Curly\xE2\x80\x9D\n`Code`\n") ==
          NextList({"Quoted", "Single", "Curly", "Code"}));
    CHECK(parse_next_block("- \"Make it harder\"\n- \xC2\xAB" "Guillemets\xC2\xBB\n- \xE2\x80\x98" "Curly single\xE2\x80\x99\n") ==
          NextList({"Make it harder", "Guillemets", "Curly single"}));
    CHECK(parse_next_block("\"a\" and \"b\"\n") == NextList({"\"a\" and \"b\""}));
    CHECK(parse_next_block("It's fine\n'90s music\n\"half\n") == NextList({"It's fine", "'90s music", "\"half"}));
    CHECK(parse_next_block("\"  spaced  \"\n") == NextList({"spaced"}));
    // Lines with no words in them are not buttons.
    CHECK(parse_next_block("\"\n...\n?\n- ok\n>\n") == NextList({"ok"}));
    // At most four, 80 characters each, whole characters only, and a repeat (in any letter case) is dropped.
    CHECK(kMaxNext == 4 && kMaxNextChars == 80);
    CHECK(parse_next_block("- a1\n- a2\n- a3\n- a4\n- a5\n- a6\n") == NextList({"a1", "a2", "a3", "a4"}));
    CHECK(parse_next_block("- a1\n- A1\n- a1\n- a2\n- a3\n- a4\n- a5\n") == NextList({"a1", "a2", "a3", "a4"}));
    CHECK(parse_next_block("- Same\n- same  \n- SAME\n- Other\n") == NextList({"Same", "Other"}));
    CHECK(parse_next_block("- a  b\n- A B\n- a\xC2\xA0" "b\n") == NextList({"a b"}));
    CHECK(parse_next_block("- " + std::string(200, 'x') + "\n") == NextList({std::string(80, 'x')}));
    CHECK(parse_next_block("- " + std::string(79, 'x') + " " + std::string(10, 'y') + "\n") == NextList({std::string(79, 'x')}));  // no stray space
    CHECK(parse_next_block("\"" + std::string(100, 'y') + "\"\n") == NextList({std::string(80, 'y')}));  // quotes go before the cut
    std::string accents;
    for (int i = 0; i < 200; ++i) accents += "\xC3\xA9";
    NextList cut_accents = parse_next_block("- " + accents + "\n");
    CHECK(cut_accents.size() == 1 && cut_accents[0].size() == 160 && utf8_count(cut_accents[0]) == 80);
    // A long line stops at a space when that gives up only a word or so, so a button never ends in half a word.
    CHECK(parse_next_block("- Walk me through the whole plan one small step at a time, and stop after each step so I can check it first\n") ==
          NextList({"Walk me through the whole plan one small step at a time, and stop after each"}));
    CHECK(parse_next_block("- " + std::string(60, 'w') + " " + std::string(30, 'x') + "\n") == NextList({std::string(60, 'w')}));
    CHECK(parse_next_block("- " + std::string(60, 'w') + ", " + std::string(30, 'x') + "\n") == NextList({std::string(60, 'w')}));  // no comma left
    CHECK(parse_next_block("- " + std::string(50, 'w') + " " + std::string(40, 'x') + "\n") ==
          NextList({std::string(50, 'w') + " " + std::string(29, 'x')}));  // a long word is cut where it is
    CHECK(parse_next_block("- " + std::string(70, 'w') + " " + std::string(9, 'x') + " " + std::string(5, 'y') + "\n") ==
          NextList({std::string(70, 'w') + " " + std::string(9, 'x')}));  // the cut falls on a space: all 80 stay
    CHECK(parse_next_block("- " + std::string(65, 'w') + " " + std::string(14, 'x') + "\n") ==
          NextList({std::string(65, 'w') + " " + std::string(14, 'x')}));  // exactly 80: nothing is cut
    std::string accent_word_a;
    std::string accent_word_b;
    for (int i = 0; i < 60; ++i) accent_word_a += "\xC3\xA9";
    for (int i = 0; i < 30; ++i) accent_word_b += "\xC3\xA9";
    CHECK(parse_next_block("- " + accent_word_a + " " + accent_word_b + "\n") == NextList({accent_word_a}));  // whole characters
    // The same words are the same button wherever the cut falls.
    CHECK(parse_next_block("- " + std::string(60, 'w') + " " + std::string(30, 'x') + "\n- " + std::string(60, 'W') + " " +
                           std::string(25, 'z') + "\n") == NextList({std::string(60, 'w')}));
    // Hidden characters never reach a button.
    CHECK(parse_next_block("- a\xE2\x80\xAE" "b\x1b\n- c\xE2\x80\x8B" "d\n") == NextList({"ab", "cd"}));

    Json written = next_to_json({"a", "b"});
    CHECK(written.is_array() && written.size() == 2 && written.items()[0].is_string() && written.items()[1].str() == "b");
    CHECK(next_to_json({}).is_array() && next_to_json({}).size() == 0);

    // What a bot is told. Off only when the switch says so.
    Json bot = Json::object();
    bot.set("proactive", true);
    const std::string rules = proactive_instructions(bot);
    CHECK(rules.rfind("Be proactive:", 0) == 0);
    CHECK(rules.find("<next>\n- Show me an example\n- Make it harder\n</next>") != std::string::npos);
    CHECK(rules.find("<todos>") != std::string::npos);  // it says where the block goes relative to the other one
    CHECK(rules.find("- Notice problems: if you spot a mistake, a risk or something that will not work") != std::string::npos);
    CHECK(rules.find("offer the fix, as one of the next steps when it fits.") != std::string::npos);
    CHECK(rules.find('\r') == std::string::npos);
    CHECK(!rules.empty() && rules.back() != '\n');
    CHECK(rules.size() < 1700);  // small models on this PC read it on every turn
    bot.set("proactive", false);
    CHECK(proactive_instructions(bot).empty());
    for (const Json& other : {Json(), Json("no"), Json("false"), Json(0), Json(1)}) {
        bot.set("proactive", other);
        CHECK(proactive_instructions(bot) == rules);
    }
    CHECK(proactive_instructions(Json::object()) == rules);
    CHECK(proactive_instructions(Json()) == rules);
    // The example in the rules is a block the filter understands.
    TagFilter example = make_next_filter();
    const std::string left = example.feed(rules) + example.finish(true);
    CHECK(example.blocks().size() == 1 && parse_next_block(example.blocks()[0]) == NextList({"Show me an example", "Make it harder"}));
    CHECK(left.find("Show me an example") == std::string::npos && left.find("Never mention the block") != std::string::npos);
}

// ---------------------------------------------------------------- starter buttons

static void test_starters() {
    auto list = [](std::initializer_list<Json> items) {
        Json out = Json::array();
        for (const Json& item : items) out.push(item);
        return out;
    };
    auto texts = [](const Json& out) {
        std::vector<std::string> kept;
        for (const Json& item : out.items()) kept.push_back(item.str());
        return kept;
    };
    using Texts = std::vector<std::string>;
    Json out;
    CHECK(config::kMaxStarters == 4 && config::kMaxStarterChars == 80);

    // A clean list is kept as it is, in its order.
    CHECK(clean_starters(list({"Quiz me on fractions", "Explain photosynthesis, then test me"}), false, out).empty());
    CHECK(out.is_array() && texts(out) == Texts({"Quiz me on fractions", "Explain photosynthesis, then test me"}));
    // No starters is fine, and always gives an array.
    CHECK(clean_starters(list({}), false, out).empty() && out.is_array() && out.size() == 0);
    // Spaces collapse, the ends are trimmed; a colon at the end stays, the space after it does not.
    CHECK(clean_starters(list({"  Quiz   me\t on  fractions  "}), false, out).empty() && texts(out) == Texts({"Quiz me on fractions"}));
    CHECK(clean_starters(list({"Make flashcards from these notes: "}), false, out).empty() &&
          texts(out) == Texts({"Make flashcards from these notes:"}));
    // Blanks and texts with no letter or digit are left out, with no complaint.
    CHECK(clean_starters(list({"", "   ", "...", "?", "ok"}), false, out).empty() && texts(out) == Texts({"ok"}));
    // A repeat (in any letter case, with any spacing) is left out.
    CHECK(clean_starters(list({"Same", "same ", "SAME", "Other", "s a m e", "Same  "}), false, out).empty() &&
          texts(out) == Texts({"Same", "Other", "s a m e"}));
    // Hidden characters never reach a button.
    CHECK(clean_starters(list({"a\xE2\x80\xAE" "b\x1b", "c\xE2\x80\x8B" "d"}), false, out).empty() && texts(out) == Texts({"ab", "cd"}));

    // Four fit; a fifth is refused, and says how many there can be. A repeat or a blank is not counted.
    CHECK(clean_starters(list({"a1", "a2", "a3", "a4"}), false, out).empty() && out.size() == 4);
    CHECK(clean_starters(list({"a1", "a2", "a3", "a4", "a5"}), false, out) == "A bot can have 4 starter buttons at most.");
    CHECK(clean_starters(list({"a1", "a2", "a3", "a4", "A1"}), false, out).empty() && out.size() == 4);
    CHECK(clean_starters(list({"a1", "a2", "a3", "a4", "  ", "..."}), false, out).empty() && out.size() == 4);
    CHECK(clean_starters(list({"a1", "", "a2", "a1", "a3", "a4"}), false, out).empty() && texts(out) == Texts({"a1", "a2", "a3", "a4"}));

    // 80 characters fit, 81 are refused, and nothing is cut. The count is of characters, not bytes.
    CHECK(clean_starters(list({std::string(80, 'x')}), false, out).empty() && texts(out) == Texts({std::string(80, 'x')}));
    CHECK(clean_starters(list({std::string(81, 'x')}), false, out) == "A starter button can have 80 characters at most.");
    CHECK(out.size() == 0);  // a refused list leaves nothing behind
    std::string accents_80;
    for (int i = 0; i < 80; ++i) accents_80 += "\xC3\xA9";
    CHECK(clean_starters(list({accents_80}), false, out).empty() && out.size() == 1 && utf8_count(out.items()[0].str()) == 80);
    CHECK(clean_starters(list({accents_80 + "\xC3\xA9"}), false, out) == "A starter button can have 80 characters at most.");
    // Spaces that are cleaned away do not count toward the 80.
    CHECK(clean_starters(list({std::string(77, 'x') + "      " + "yy"}), false, out).empty() &&
          out.items()[0].str() == std::string(77, 'x') + " yy" && utf8_count(out.items()[0].str()) == 80);
    CHECK(clean_starters(list({std::string(78, 'x') + "      " + "yy"}), false, out) == "A starter button can have 80 characters at most.");  // 81 once cleaned
    CHECK(clean_starters(list({std::string(80, 'x') + "     "}), false, out).empty() && texts(out) == Texts({std::string(80, 'x')}));
    // Words after the 80th character are not quietly cut off: a text that runs over is refused, even when the
    // 80th character ends a word and the next word comes after a space.
    CHECK(clean_starters(list({std::string(80, 'x') + " more"}), false, out) == "A starter button can have 80 characters at most.");
    CHECK(clean_starters(list({std::string(79, 'x') + " y"}), false, out) == "A starter button can have 80 characters at most.");
    CHECK(clean_starters(list({std::string(78, 'x') + " y"}), false, out).empty() && utf8_count(out.items()[0].str()) == 80);

    // What cannot be a list of text is refused.
    CHECK(clean_starters(list({1}), false, out) == "Each starter button must be text.");
    CHECK(clean_starters(list({"ok", Json()}), false, out) == "Each starter button must be text.");
    CHECK(clean_starters(list({"ok", true}), false, out) == "Each starter button must be text.");
    CHECK(clean_starters(Json("Quiz me"), false, out) == "The starter buttons must be a list of text.");
    CHECK(clean_starters(Json(), false, out) == "The starter buttons must be a list of text.");
    CHECK(clean_starters(Json::object(), false, out) == "The starter buttons must be a list of text.");
    CHECK(clean_starters(Json(5), false, out) == "The starter buttons must be a list of text.");
    CHECK(out.is_array() && out.size() == 0);

    // Read from a file, the same things are put right, not refused.
    CHECK(clean_starters(Json("Quiz me"), true, out).empty() && out.is_array() && out.size() == 0);
    CHECK(clean_starters(Json(), true, out).empty() && out.size() == 0);
    CHECK(clean_starters(list({1, "a", Json(), "b", true}), true, out).empty() && texts(out) == Texts({"a", "b"}));
    CHECK(clean_starters(list({std::string(100, 'x')}), true, out).empty() && texts(out) == Texts({std::string(80, 'x')}));
    CHECK(clean_starters(list({"a1", "a2", "a3", "a4", "a5", "a6"}), true, out).empty() && texts(out) == Texts({"a1", "a2", "a3", "a4"}));
    CHECK(clean_starters(list({"  Hello   there ", "hello there", "", "...", "One"}), true, out).empty() && texts(out) == Texts({"Hello there", "One"}));
    // Two long texts that only differ after the 80th character are the same button once cut.
    CHECK(clean_starters(list({std::string(80, 'x') + "1", std::string(80, 'x') + "2"}), true, out).empty() && out.size() == 1);
    std::string accents_100;
    for (int i = 0; i < 100; ++i) accents_100 += "\xC3\xA9";
    CHECK(clean_starters(list({accents_100}), true, out).empty() && out.size() == 1 && out.items()[0].str().size() == 160 &&
          utf8_count(out.items()[0].str()) == 80);  // cut between whole characters
}

// ---------------------------------------------------------------- Local AI

static void test_local_rules() {
    // What fits: at most 55% of the memory is great, at most 65% is "close other apps", more is no.
    CHECK(fit_for(8.7, 16) == Fit::Great);
    CHECK(fit_for(8.9, 16) == Fit::Ok);
    CHECK(fit_for(10.3, 16) == Fit::Ok);
    CHECK(fit_for(10.5, 16) == Fit::No);
    CHECK(fit_for(0, 16) == Fit::Great);
    CHECK(fit_for(5, 0) == Fit::Ok);   // memory unknown: neither a promise nor a refusal
    CHECK(fit_for(5, -1) == Fit::Ok);
    CHECK(std::string(fit_name(Fit::Great)) == "great" && std::string(fit_name(Fit::Ok)) == "ok" &&
          std::string(fit_name(Fit::No)) == "no");
    CHECK(std::abs(budget_gb(16) - 8.8) < 1e-9);
    CHECK(std::abs(budget_gb(0)) < 1e-9);
    CHECK(std::abs(estimate_need_gb(0) - 1.5) < 1e-9);
    CHECK(std::abs(estimate_need_gb(4100000000LL) - 5.805) < 1e-9);

    // The list on offer.
    CHECK(kLocalCatalogSize == 11);
    std::set<std::string> seen;
    double last_need = 0;
    for (const CatalogModel& m : kLocalCatalog) {
        CHECK(config::is_local_tag(m.id));
        CHECK(seen.insert(canonical_tag(m.id)).second);       // no model twice
        CHECK(m.need_gb > last_need);                          // smallest first
        CHECK(m.download_gb < m.need_gb && m.download_gb > 0);
        CHECK(m.label[0] != '\0' && m.note[0] != '\0');
        last_need = m.need_gb;
    }
    // On a 16 GB PC: 7 great, 1 close-other-apps, 3 too big.
    int great = 0, ok = 0, no = 0;
    for (const CatalogModel& m : kLocalCatalog) {
        Fit f = fit_for(m.need_gb, 16);
        great += f == Fit::Great;
        ok += f == Fit::Ok;
        no += f == Fit::No;
    }
    CHECK(great == 7 && ok == 1 && no == 3);
    CHECK(fit_for(find_catalog_model("qwen3:8b")->need_gb, 16) == Fit::Great);
    CHECK(fit_for(find_catalog_model("gemma3:12b")->need_gb, 16) == Fit::Ok);
    CHECK(fit_for(find_catalog_model("qwen3:14b")->need_gb, 16) == Fit::No);

    CHECK(canonical_tag("Qwen3:4B") == "qwen3:4b");
    CHECK(canonical_tag("phi4-mini") == "phi4-mini:latest");
    CHECK(canonical_tag("Phi4-Mini:Latest") == "phi4-mini:latest");
    CHECK(canonical_tag("hf.co/User/Model") == "hf.co/user/model:latest");
    CHECK(canonical_tag("hf.co/user/model:Q4_K_M") == "hf.co/user/model:q4_k_m");
    CHECK(canonical_tag("registry:5000/x") == "registry:5000/x:latest");  // a port is not a version
    CHECK(find_catalog_model("QWEN3:4B") && std::string(find_catalog_model("QWEN3:4B")->id) == "qwen3:4b");
    CHECK(find_catalog_model("phi4-mini:latest") && std::string(find_catalog_model("phi4-mini:latest")->id) == "phi4-mini");
    CHECK(!find_catalog_model("nothing") && !find_catalog_model("") && !find_catalog_model("qwen3"));

    CHECK(recommended_tag(16) == "qwen3:4b");
    CHECK(recommended_tag(64) == "qwen3:4b");
    CHECK(recommended_tag(8) == "qwen3:4b");
    CHECK(recommended_tag(6) == "llama3.2:3b");
    CHECK(recommended_tag(4) == "llama3.2:1b");
    CHECK(recommended_tag(3).empty());
    CHECK(recommended_tag(0).empty());

    // Ollama's words, in the page's.
    CHECK(local_error(500, "model requires more system memory (12.3 GiB) than is available (9.1 GiB)").kind == "local_memory");
    CHECK(local_error(500, "unable to allocate CUDA0 buffer").kind == "local_memory");
    CHECK(local_error(500, "Out of Resources").kind == "local_memory");
    CHECK(local_error(404, "").kind == "local_missing");
    CHECK(local_error(500, "model 'x' not found, try pulling it first").kind == "local_missing");
    CHECK(local_error(500, "Please TRY PULLING it").kind == "local_missing");
    CHECK(local_error(500, "memory and not found").kind == "local_memory");  // memory wins: it is the thing to fix
    UpstreamError plain = local_error(500, "  llama runner\nprocess   has terminated ");
    CHECK(plain.kind == "local" && plain.message == "llama runner process has terminated");
    UpstreamError bare = local_error(502, "");
    CHECK(bare.kind == "local" && bare.message == "Ollama answered with HTTP 502.");
    UpstreamError huge = local_error(500, std::string(600, 'z'));
    CHECK(huge.kind == "local" && utf8_count(huge.message) == 240 && ends_with(huge.message, "\xE2\x80\xA6"));

    CHECK(pull_message("pulling manifest") == "Getting ready");
    CHECK(pull_message("pulling 6a0746a1ec1a") == "Downloading");
    CHECK(pull_message("downloading something") == "Downloading");
    CHECK(pull_message("verifying sha256 digest") == "Checking the download");
    CHECK(pull_message("writing manifest") == "Almost done");
    CHECK(pull_message("removing any unused layers") == "Tidying up");
    CHECK(pull_message("success") == "Done" && pull_message("SUCCESS") == "Done");
    CHECK(pull_message("something odd") == "Working" && pull_message("") == "Working");

    // Model names.
    const std::string eighty(80, 'a');
    for (const std::string& good : std::vector<std::string>{"qwen3:4b", "a", "A", "0", eighty, "hf.co/user/model_x:Q4_K_M",
                                                              "Name@v1+x", "a-b.c"}) {
        CHECK(config::is_local_tag(good));
    }
    for (const char* bad : {"", "-a", ".a", "_a", ":a", "/a", "a..b", "a//b", "a b", "a\n", "a;b", "a\\b", "\xC3\xA9", "a?"}) {
        CHECK(!config::is_local_tag(bad));
    }
    CHECK(!config::is_local_tag(std::string(81, 'a')));
    CHECK(config::is_local_model("local:qwen3:4b") && !config::is_local_model("local:") && !config::is_local_model("qwen3:4b"));
    CHECK(!config::is_local_model("local:../x") && !config::is_local_model("LOCAL:qwen3:4b") && !config::is_local_model("local"));
    CHECK(config::local_tag_of("local:qwen3:4b") == "qwen3:4b");
    CHECK(config::is_any_model("claude-haiku-5-5") && config::is_any_model("local:x") && !config::is_any_model("gpt-4") &&
          !config::is_any_model(""));
}

// Feeds chunked data in the pieces given. False if the decoder said the data is damaged.
static bool decode(const std::vector<std::string>& pieces, std::string& out, bool& finished) {
    ChunkedDecoder decoder;
    out.clear();
    for (const std::string& piece : pieces) {
        if (!decoder.feed(piece, [&](std::string_view data) { out.append(data); })) return false;
    }
    finished = decoder.finished();
    return true;
}

static void test_local_http_pieces() {
    const std::string body = "5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
    std::string out;
    bool finished = false;
    CHECK(decode({body}, out, finished) && out == "hello world" && finished);
    size_t bad = 0;
    for (size_t i = 0; i <= body.size(); ++i) {
        if (!(decode({body.substr(0, i), body.substr(i)}, out, finished) && out == "hello world" && finished)) ++bad;
    }
    CHECK(bad == 0);
    std::vector<std::string> bytes;
    for (char c : body) bytes.push_back(std::string(1, c));
    CHECK(decode(bytes, out, finished) && out == "hello world" && finished);
    // Any odd cut, with a fixed seed so a failure can be repeated.
    uint32_t seed = 12345;
    size_t bad_random = 0;
    for (int round = 0; round < 300; ++round) {
        std::vector<std::string> pieces;
        for (size_t at = 0; at < body.size();) {
            seed = seed * 1664525u + 1013904223u;
            size_t take = 1 + (seed >> 16) % 9;
            pieces.push_back(body.substr(at, take));
            at += take;
        }
        if (!(decode(pieces, out, finished) && out == "hello world" && finished)) ++bad_random;
    }
    CHECK(bad_random == 0);

    CHECK(decode({"5;ext=1\r\nhello\r\n0\r\n\r\n"}, out, finished) && out == "hello" && finished);   // a chunk extension
    CHECK(decode({"A\r\n0123456789\r\n0\r\n\r\n"}, out, finished) && out == "0123456789" && finished);  // capital hex
    CHECK(decode({"a\r\n0123456789\r\n0\r\n\r\n"}, out, finished) && out == "0123456789" && finished);
    CHECK(!decode({"3\n abc\n0\n\n"}, out, finished) && out == " ab");  // data must end with CR LF; the part before it is kept
    CHECK(decode({"0\r\nX-Trailer: 1\r\n\r\n"}, out, finished) && out.empty() && finished);          // a trailer
    CHECK(decode({"0\r\n"}, out, finished) && !finished);                                            // the end is not here yet
    CHECK(decode({"0\r\n", "\r\n"}, out, finished) && finished);
    CHECK(decode({"2\r\nab\r\n0\r\n\r\nSTRAY"}, out, finished) && out == "ab" && finished);        // nothing is expected after
    CHECK(decode({"2\r\nab"}, out, finished) && out == "ab" && !finished);                           // cut off: not finished
    std::string big(4096, 'x');
    std::vector<std::string> slices;
    const std::string wire = "1000\r\n" + big + "\r\n0\r\n\r\n";
    for (size_t at = 0; at < wire.size(); at += 7) slices.push_back(wire.substr(at, 7));
    CHECK(decode(slices, out, finished) && out == big && finished);
    for (const char* damaged : {"zz\r\n", "\r\n", "123456789\r\n", "-1\r\n", "5\r\nhelloXX"}) {
        CHECK(!decode({damaged}, out, finished));
    }
    CHECK(!decode({std::string(100, '1')}, out, finished));  // a size line that never ends

    // One JSON object per line.
    std::vector<std::string> lines;
    const auto grab = [&](const std::string& line) { lines.push_back(line); };
    const std::string text = "one\r\n\r\ntwo\nthree";
    size_t bad_lines = 0;
    for (size_t i = 0; i <= text.size(); ++i) {
        lines.clear();
        LineSplitter splitter;
        splitter.feed(text.substr(0, i), grab);
        splitter.feed(text.substr(i), grab);
        splitter.flush(grab);
        if (lines != std::vector<std::string>{"one", "two", "three"}) ++bad_lines;
    }
    CHECK(bad_lines == 0);
    lines.clear();
    LineSplitter tidy;
    tidy.feed("\n\n  \nx\r", grab);
    tidy.flush(grab);
    CHECK((lines == std::vector<std::string>{"  ", "x"}));
    lines.clear();
    LineSplitter flushed;
    flushed.feed("tail", grab);
    flushed.flush(grab);
    flushed.flush(grab);  // a second flush finds nothing
    CHECK((lines == std::vector<std::string>{"tail"}));
    lines.clear();
    LineSplitter long_line;
    std::string megabyte(1 << 20, 'q');
    long_line.feed(megabyte + "\n", grab);
    CHECK(lines.size() == 1 && lines[0].size() == megabyte.size());
}

static void test_clean_line() {
    CHECK(clean_line("  a \n b  ", 10) == "a b");
    CHECK(clean_line("abcdef", 3) == "abc");
    CHECK(clean_line("abc   def", 4) == "abc");               // cut inside the space: no trailing space is left
    CHECK(clean_line("\xC3\xA9\xC3\xA9\xC3\xA9", 2) == "\xC3\xA9\xC3\xA9");
    CHECK(clean_line("a\xE2\x80\x8B" "b", 10) == "ab");        // zero-width space
    CHECK(clean_line("a\xE2\x80\xAE" "b", 10) == "ab");        // right-to-left override
    CHECK(clean_line("a\x01" "b", 10) == "ab");
    CHECK(clean_line("", 10).empty() && clean_line(" \n\t ", 10).empty());
    // A space is handled before the invisible characters: U+2028 and U+0085 are in both lists, and stay a space.
    // (tests/test_research.js has the same vectors, so the page and the server tidy a line the same way.)
    CHECK(clean_line("a\xE2\x80\xA8" "b", 10) == "a b");       // U+2028 line separator
    CHECK(clean_line("a\xC2\x85" "b", 10) == "a b");            // U+0085 next line
    CHECK(clean_line("a\xC2\xA0\xC2\xA0" "b", 10) == "a b");    // two no-break spaces
    CHECK(clean_line("a \xE2\x80\x8B b", 10) == "a  b");       // a zero-width space is not a space: two stay
    CHECK(clean_line("\xE3\x80\x80" "a\xE3\x80\x80", 10) == "a");  // ideographic spaces at the ends
    CHECK(clean_bot_name("  Pixel\n  bot ") == "Pixel bot");
}

// Pages from a web search. Only an address that is safe to open becomes a link, and a title is one clean line.
static void test_web_sources() {
    std::string url;
    std::string title;
    CHECK(clean_source("https://www.example.com/a?b=1#c", "A  page\n title", url, title));
    CHECK(url == "https://www.example.com/a?b=1#c");
    CHECK(title == "A page title");

    // http works, the scheme may be in capitals, the address is trimmed, and with no title the host is the title
    url.clear();
    title.clear();
    CHECK(clean_source("  HTTP://Example.org  ", "", url, title));
    CHECK(url == "HTTP://Example.org");
    CHECK(title == "example.org");
    CHECK(clean_source("https://example.com", "   ", url, title) && title == "example.com");
    CHECK(clean_source("https://www.example.com/", "\t\n", url, title) && title == "example.com");

    // Other safe shapes: a port, an IPv6 host, a letter that is not ASCII, percent signs, a query and a fragment
    CHECK(clean_source("https://example.com:8443/a", "t", url, title) && url == "https://example.com:8443/a");
    CHECK(clean_source("http://[::1]:8080/x", "", url, title) && title == "[::1]");
    CHECK(clean_source("https://example.com/\xC3\xA9", "t", url, title) && url == "https://example.com/\xC3\xA9");
    CHECK(clean_source("https://example.com/a%20b?q=1&r=2#x", "t", url, title));

    // Anything else is not safe to open, and nothing is changed
    const std::vector<std::string> unsafe = {
        "", "   ", "javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<b>x</b>", "ftp://example.com/a",
        "file:///etc/passwd", "//example.com/a", "example.com/a", "https://", "https:///a", "http://:80/",
        "https://exa mple.com/", "https://example.com/a b", "https://example.com/a\"b", "https://example.com/<b>",
        "https://example.com/a>b", "https://example.com\\evil", "https://user@example.com/",
        "https://user:pw@example.com/", "https://example.com/\x01" "x", "https://example.com/a\x7F",
        "https://example.com/\tx", "https://example.com/a\nb", std::string("https://example.com/a\0b", 23),
        "https://example.com/\xC3\x28", "https://example.com/\xFF"};
    for (const std::string& bad : unsafe) {
        std::string keep_url = "keep";
        std::string keep_title = "keep";
        CHECK(!clean_source(bad, "Title", keep_url, keep_title));
        CHECK(keep_url == "keep" && keep_title == "keep");
    }

    // 2000 characters of address are fine, 2001 are not
    const std::string base = "https://example.com/";
    CHECK(clean_source(base + std::string(1980, 'a'), "t", url, title) && url.size() == 2000);
    CHECK(!clean_source(base + std::string(1981, 'a'), "t", url, title));

    // A title is cut at 160 characters (letters, not bytes), tidied, and stripped of invisible characters
    CHECK(clean_source(base, std::string(200, 'x'), url, title) && title == std::string(160, 'x'));
    std::string accents;
    for (int i = 0; i < 200; ++i) accents += "\xC3\xA9";
    CHECK(clean_source(base, accents, url, title) && utf8_count(title) == 160 && title.size() == 320);
    CHECK(clean_source(base, "a\xE2\x80\x8B" "b\x01 c", url, title) && title == "ab c");

    // The host: lower case, no port, no leading www., and a name made only of "www." and a suffix keeps it
    CHECK(source_host("https://www.Example.org:8080/a?b") == "example.org");
    CHECK(source_host("http://example.com") == "example.com");
    CHECK(source_host("https://example.com?x=1") == "example.com");
    CHECK(source_host("https://example.com#top") == "example.com");
    CHECK(source_host("https://www.com/x") == "www.com");
    CHECK(source_host("https://www.a.b.example.co.uk/") == "a.b.example.co.uk");
    CHECK(source_host("http://[::1]:8080/x") == "[::1]");
    CHECK(source_host("http://[2001:db8::1]/x") == "[2001:db8::1]");
    CHECK(source_host("example.com/a") == "example.com");
    CHECK(source_host("").empty());
}

// One test group: its name (the part after "test_") and the function that runs it.
struct Group {
    const char* name;
    void (*run)();
};

static const Group kGroups[] = {
    {"json", test_json},
    {"util", test_util},
    {"messages", test_messages},
    {"bot_icons", test_bot_icons},
    {"upstream_helpers", test_upstream_helpers},
    {"store_and_vault", test_store_and_vault},
    {"sha256", test_sha256},
    {"versions", test_versions},
    {"urls_and_sources", test_urls_and_sources},
    {"releases", test_releases},
    {"checksums_and_exes", test_checksums_and_exes},
    {"todo_blocks", test_todo_blocks},
    {"todo_json", test_todo_json},
    {"todo_blocked", test_todo_blocked},
    {"tag_filter", test_tag_filter},
    {"both_filters", test_both_filters},
    {"proactive", test_proactive},
    {"starters", test_starters},
    {"local_rules", test_local_rules},
    {"local_http_pieces", test_local_http_pieces},
    {"clean_line", test_clean_line},
    {"web_sources", test_web_sources},
    {"work", test_work},
    {"notify", test_notify},
    {"reminders", test_reminders},
    {"settings", test_settings},
    {"tools", test_tools},
    {"command", test_command},
    {"console", test_console},
    {"engine", test_engine},
    {"team", test_team},
    {"skills", test_skills},
    {"routines", test_routines},
    {"prompts", test_prompts},
    {"fallback", test_fallback},
    {"prefs", test_prefs},
    {"web", test_web},
    {"web_forms", test_web_forms},
    {"history", test_history},
    {"threads", test_threads},
};

// aether_tests.exe runs every group. Names after it (as in "aether_tests.exe tools web_forms") run only those groups,
// which makes a change to one part quick to check. The whole run is the one that counts.
int main(int argc, char** argv) {
    std::set<std::string> chosen;
    for (int i = 1; i < argc; ++i) {
        const std::string name = argv[i];
        bool known = false;
        for (const Group& group : kGroups) known = known || name == group.name;
        if (!known) {
            std::fprintf(stderr, "There is no test group called %s. The groups are:", name.c_str());
            for (const Group& group : kGroups) std::fprintf(stderr, " %s", group.name);
            std::fprintf(stderr, "\n");
            return 2;
        }
        chosen.insert(name);
    }
    for (const Group& group : kGroups) {
        if (chosen.empty() || chosen.count(group.name) != 0) group.run();
    }
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
