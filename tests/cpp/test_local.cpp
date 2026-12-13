// Tests for Aether's local agent: message layout, streaming safety, tool calls and search parsing.
// Pure functions only, so these run without a model or a network. Build: see tests/cpp/README in CMake.
#include <cstdio>
#include <string>

#include "json.h"
#include "local_engine.h"
#include "search.h"

using namespace aether;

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

static Json parse(const char* text) {
    Json j;
    Json::parse(text, j);
    return j;
}

static void test_messages() {
    Json body = parse(R"({"system":[{"type":"text","text":"Be kind."},{"type":"text","text":"Be brief."}],
        "messages":[{"role":"user","content":"hi"},
                    {"role":"assistant","content":[{"type":"text","text":"yo"}]},
                    {"role":"user","content":[{"type":"image","source":{}},{"type":"text","text":"look"}]},
                    {"role":"tool","content":"x"}]})");
    std::string system;
    auto m = plain_messages(body, &system);
    CHECK(system == "Be kind.\nBe brief.");
    CHECK(m.size() == 4);
    CHECK(m[0].role == "user" && m[0].content == "hi");
    CHECK(m[1].role == "assistant" && m[1].content == "yo");
    CHECK(m[2].content == "[image]\nlook");
    CHECK(m[3].role == "user");  // unknown roles are treated as the user's words
    Json plain = parse(R"({"system":"Plain.","messages":[]})");
    std::string s2;
    CHECK(plain_messages(plain, &s2).empty() && s2 == "Plain.");
}

static void test_safe_to_emit() {
    CHECK(safe_to_emit("hello") == 5);
    CHECK(safe_to_emit("abc<tool") == 3);       // could become <tool_call>: wait
    CHECK(safe_to_emit("abc<") == 3);
    CHECK(safe_to_emit("a < b") == 5);          // a lone < that cannot become the tag is shown
    CHECK(safe_to_emit("<tool_call") == 0);     // ten of eleven characters: wait
    CHECK(safe_to_emit("") == 0);
    CHECK(safe_to_emit("ok\xE2\x82") == 2);     // half of a three-byte character waits
    CHECK(safe_to_emit("ok\xE2\x82\xAC") == 5); // a whole euro sign goes out
    CHECK(safe_to_emit("\xF0\x9F\x98") == 0);   // half of a four-byte character waits
}

static void test_tool_call() {
    std::string q;
    CHECK(parse_search_call(R"({"name":"web_search","arguments":{"query":"rain in Leeds"}})", q) && q == "rain in Leeds");
    CHECK(!parse_search_call(R"({"name":"calc","arguments":{"query":"x"}})", q));
    CHECK(!parse_search_call(R"({"name":"web_search","arguments":{"query":""}})", q));
    CHECK(!parse_search_call(R"({"name":"web_search","arguments":"x"})", q));
    CHECK(!parse_search_call("not json", q));
    CHECK(!parse_search_call(R"({"name":"web_search","arguments":{"query":")" + std::string(301, 'a') + R"("}})", q));
    CHECK(web_search_tool_json().find("\"name\":\"web_search\"") != std::string::npos);
    Json tool = parse(web_search_tool_json().c_str());
    CHECK(tool.at("function").get_str("name") == "web_search");
}

static void test_search_parsing() {
    CHECK(percent_decode("a%20b+c%3Fd") == "a b c?d");
    CHECK(percent_decode("100%") == "100%");        // a lone percent sign stays
    CHECK(html_text("<b>Hi</b> &amp; &#39;x&#39;") == "Hi & 'x'");
    CHECK(html_text("  a \n\t b  ") == "a b");
    CHECK(html_text("&#x41;&#66;") == "AB");

    const char* page =
        "<div class=\"result\"><h2><a rel=\"nofollow\" class=\"result__a\" "
        "href=\"//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;rb=x\">Example &amp; <b>Co</b></a></h2>"
        "<a class=\"result__snippet\" href=\"x\">First <b>snippet</b> here.</a></div>"
        "<div class=\"result\"><a class=\"result__a\" href=\"https://second.test/\">Second</a>"
        "<td class=\"result__snippet\">Second text.</td></div>"
        "<a class=\"result__a\" href=\"ftp://bad.test/\">Bad</a>";
    auto hits = parse_search_html(page, 5);
    CHECK(hits.size() == 2);
    if (hits.size() == 2) {
        CHECK(hits[0].url == "https://example.com/a?b=1");
        CHECK(hits[0].title == "Example & Co");
        CHECK(hits[0].snippet == "First snippet here.");
        CHECK(hits[1].url == "https://second.test/");
        CHECK(hits[1].title == "Second");
        CHECK(hits[1].snippet == "Second text.");
    }
    CHECK(parse_search_html(page, 1).size() == 1);
    CHECK(parse_search_html("<html>nothing</html>", 5).empty());

    std::vector<SearchHit> two = {{"A", "https://a.test", "sa"}, {"B", "https://b.test", ""}};
    CHECK(format_hits(two, 1000) == "1. A\n   https://a.test\n   sa\n2. B\n   https://b.test\n");
    CHECK(format_hits(two, 30) == "1. A\n   https://a.test\n   sa\n");   // second result does not fit
    CHECK(format_hits({}, 100) == "No results.");
}

// The context fit: 10 messages of 100 tokens each, plus 50 for the system message.
static void test_drop() {
    auto count = [](size_t dropped) { return static_cast<size_t>(50 + (10 - dropped) * 100); };
    CHECK(messages_to_drop(10, count, 1050) == 0);   // all fit
    CHECK(messages_to_drop(10, count, 1049) == 1);   // one too many
    CHECK(messages_to_drop(10, count, 551) == 5);
    CHECK(messages_to_drop(10, count, 150) == 9);    // only the newest message is left
    CHECK(messages_to_drop(10, count, 149) == -1);   // even the newest alone is too long
    CHECK(messages_to_drop(1, count, 10) == -1);
}

int main() {
    test_drop();
    test_messages();
    test_safe_to_emit();
    test_tool_call();
    test_search_parsing();
    if (g_failed) {
        std::printf("%d of %d checks FAILED\n", g_failed, g_checks);
        return 1;
    }
    std::printf("LOCAL OK (%d checks)\n", g_checks);
    return 0;
}
