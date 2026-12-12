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
    CHECK(e.load(argv[1], err));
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
    CHECK(g.usage.input_tokens > 0);
    std::printf("real engine said %lld tokens (%s)\n", g.usage.output_tokens, g.usage.stop_reason.c_str());

    if (g_failed) {
        std::printf("%d of %d checks FAILED\n", g_failed, g_checks);
        return 1;
    }
    std::printf("E2E OK (%d checks)\n", g_checks);
    return 0;
}
