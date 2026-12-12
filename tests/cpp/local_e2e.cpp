// End-to-end checks of Aether's local agent with a real (tiny, random-weight) engine file.
// Usage: local_e2e MODEL.gguf      (Linux build; needs the tiny test models from engine/tests)
#include <cstdio>
#include <string>
#include <vector>

#include "json.h"
#include "local_engine.h"
#include "util.h"

using namespace aether;

static int g_checks = 0, g_failed = 0;
#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static Json body(const char* text) {
    Json j;
    Json::parse(text, j);
    return j;
}

struct Run {
    std::string text;
    std::optional<UpstreamError> error;
    Usage usage;
};

static Run run(LocalEngine& e, const Json& b, size_t cancel_after = 0) {
    Run r;
    size_t pieces = 0;
    r.error = e.stream(
        b,
        [&](const std::string& p) {
            r.text += p;
            pieces++;
            return true;
        },
        [&] { return cancel_after && pieces >= cancel_after; }, r.usage);
    return r;
}

static const char kCall[] = "<tool_call>\n{\"name\": \"web_search\", \"arguments\": {\"query\": \"rain\"}}\n</tool_call>";

int main(int argc, char** argv) {
    if (argc < 2) {
        std::printf("usage: local_e2e MODEL.gguf\n");
        return 2;
    }
    LocalEngine e;
    e.set_seed(7);
    std::string err;
    CHECK(e.load(argv[1], false, err));
    if (!err.empty()) std::printf("load: %s\n", err.c_str());
    // Scripted runs have a large budget, so the whole script is read; the real run is capped at 12.
    const Json req = body(R"({"system":"Be brief.","messages":[{"role":"user","content":"Is it raining?"}],"max_tokens":1000})");
    const Json small = body(R"({"system":"Be brief.","messages":[{"role":"user","content":"Is it raining?"}],"max_tokens":12})");

    int searches = 0;
    e.set_search([&](const std::string& q, std::string&) -> std::optional<std::string> {
        searches++;
        return q == "rain" ? std::optional<std::string>("1. Rain report") : std::nullopt;
    });

    // 1. A tool call runs one search and the answer after it is shown; the call itself is not.
    e.set_script({std::string("Let me look.") + kCall, "It is 3 mm."});
    Run a = run(e, req);
    CHECK(!a.error);
    CHECK(a.text == "Let me look.\n\n_Searched the web for \"rain\"._\n\nIt is 3 mm.");
    CHECK(searches == 1);
    CHECK(a.usage.stop_reason == "end_turn");

    // 2. Three searches at most: the fourth call is dropped and never shown.
    searches = 0;
    e.set_script({kCall, kCall, kCall, std::string("x") + kCall + "tail"});
    Run b = run(e, req);
    CHECK(!b.error);
    CHECK(searches == 3);
    CHECK(b.text.find("<tool_call>") == std::string::npos);
    CHECK(b.text.find("tail") == std::string::npos);

    // 3. A failed search still lets the model answer.
    searches = 0;
    e.set_search([&](const std::string&, std::string& error) -> std::optional<std::string> {
        searches++;
        error = "offline";
        return std::nullopt;
    });
    e.set_script({std::string(kCall), "Sorry, no news."});
    Run c = run(e, req);
    CHECK(!c.error && searches == 1);
    CHECK(c.text == "\n\n_Searched the web for \"rain\"._\n\nSorry, no news.");

    // 3b. A connector tool runs with the arguments the model gave, and the model reads its answer.
    {
        static const char kLookup[] = "<tool_call>\n{\"name\": \"lookup\", \"arguments\": {\"day\": \"today\"}}\n</tool_call>";
        static const char kBad[] = "<tool_call>\n{\"name\": \"nope\", \"arguments\": {}}\n</tool_call>";
        int lookups = 0;
        Json seen;
        bool fail_next = false;
        e.set_tools({LocalEngine::AgentTool{
            "lookup",
            "{\"type\":\"function\",\"function\":{\"name\":\"lookup\",\"description\":\"Look up a day\","
            "\"parameters\":{\"type\":\"object\",\"properties\":{\"day\":{\"type\":\"string\"}}}}}",
            [&](const Json& args, std::string& error) -> std::optional<std::string> {
                lookups++;
                seen = args;
                if (fail_next) {
                    error = "calendar offline";
                    return std::nullopt;
                }
                return std::string("Dentist at 9");
            }}});
        e.set_script({std::string(kLookup), "You see the dentist at 9."});
        Run h = run(e, req);
        CHECK(!h.error);
        CHECK(lookups == 1);
        CHECK(seen.get_str("day") == "today");
        CHECK(h.text == "\n\n_Used the lookup tool._\n\nYou see the dentist at 9.");

        // A tool that fails still lets the model answer.
        fail_next = true;
        e.set_script({std::string(kLookup), "The calendar is down."});
        Run i = run(e, req);
        CHECK(!i.error && lookups == 2);
        CHECK(i.text == "\n\n_Used the lookup tool._\n\nThe calendar is down.");

        // A name nobody registered is dropped, never shown, and runs nothing.
        e.set_script({std::string(kBad), "after"});
        Run j = run(e, req);
        CHECK(!j.error && lookups == 2);
        CHECK(j.text.find("<tool_call>") == std::string::npos);
        CHECK(j.text.find("nope") == std::string::npos);
        e.set_tools({});
    }

    // 3c. A web search with an empty query is dropped as before: no search runs, nothing is shown.
    {
        static const char kEmpty[] = "<tool_call>\n{\"name\": \"web_search\", \"arguments\": {\"query\": \"\"}}\n</tool_call>";
        searches = 0;
        e.set_script({std::string(kEmpty), "after"});
        Run k = run(e, req);
        CHECK(!k.error && searches == 0);
        CHECK(k.text.find("Searched") == std::string::npos);
        CHECK(k.text.find("<tool_call>") == std::string::npos);
    }

    // 4. Stop stops at once, and says so.
    e.set_script({"abcdefghijklmnop"});
    Run d = run(e, req, 3);
    CHECK(!d.error);
    CHECK(d.usage.stop_reason == "stopped");
    CHECK(d.text.size() == 3);

    // 5. A text with a partial "<tool" at the very end is passed on in full.
    e.set_script({"ends with <tool"});
    Run f = run(e, req);
    CHECK(f.text == "ends with <tool");

    // 6. The real engine: runs, stops within the budget, and every piece is valid UTF-8.
    e.set_script({});
    e.set_search(nullptr);
    Run g = run(e, small);
    CHECK(!g.error);
    CHECK(g.usage.output_tokens <= 12 && g.usage.output_tokens >= 0);
    CHECK(utf8_valid(g.text));
    // parse_tool_call: any name, arguments must be an object, names 1 to 64 characters.
    std::string nm;
    Json ar;
    CHECK(parse_tool_call(R"({"name":"lookup","arguments":{"day":"x"}})", nm, ar) && nm == "lookup" && ar.get_str("day") == "x");
    CHECK(!parse_tool_call(R"({"name":"","arguments":{}})", nm, ar));
    CHECK(!parse_tool_call(R"({"name":"x","arguments":[1]})", nm, ar));
    CHECK(!parse_tool_call(R"({"arguments":{}})", nm, ar));
    CHECK(!parse_tool_call(R"({"name":")" + std::string(65, 'a') + R"(","arguments":{}})", nm, ar));
    CHECK(!parse_search_call(R"({"name":"lookup","arguments":{"query":"x"}})", nm));
    CHECK(g.usage.input_tokens > 0);
    std::printf("real engine said %lld tokens (%s)\n", g.usage.output_tokens, g.usage.stop_reason.c_str());

    if (g_failed) {
        std::printf("%d of %d checks FAILED\n", g_failed, g_checks);
        return 1;
    }
    std::printf("E2E OK (%d checks)\n", g_checks);
    return 0;
}
