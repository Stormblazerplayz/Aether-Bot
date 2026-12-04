// Tests for the Lightning console's checks that never reach the Console: the ids a bot may hold, and the refusals the
// streamer and the lookup give before anything is sent (no key, no message, a stop before the start).
#include <functional>
#include <optional>
#include <string>

#include "check.h"
#include "console.h"
#include "json.h"
#include "tests.h"
#include "upstream.h"

using namespace aether;

// A Messages-style request with one user message.
static Json one_message(const std::string& text) {
    Json message = Json::object();
    message.set("role", "user");
    message.set("content", text);
    Json messages = Json::array();
    messages.push(std::move(message));
    Json request = Json::object();
    request.set("messages", std::move(messages));
    return request;
}

void test_console() {
    std::string problem;

    // a valid pair, with an empty problem
    CHECK(valid_console_ids("agent_011CZxAbc123Def456", "env_011CZxAbc123Def456", problem));
    CHECK(problem.empty());
    // hyphens and underscores are allowed after the prefix
    CHECK(valid_console_ids("agent_a-b_C9", "env_x-y_Z", problem));
    CHECK(problem.empty());

    // the size limit: 100 characters after the prefix are fine, 101 are not
    const std::string hundred(100, 'a');
    CHECK(valid_console_ids("agent_" + hundred, "env_" + hundred, problem));
    CHECK(!valid_console_ids("agent_" + std::string(101, 'a'), "env_x", problem));
    CHECK(problem == "An agent id starts with agent_, then letters, digits, - or _ (up to 100 of them).");
    CHECK(!valid_console_ids("agent_x", "env_" + std::string(101, 'a'), problem));
    CHECK(problem == "An environment id starts with env_, then letters, digits, - or _ (up to 100 of them).");

    // wrong prefix: an agent id starts with agent_, an environment id with env_
    CHECK(!valid_console_ids("env_011CZxAbc", "env_011CZxAbc", problem));
    CHECK(!valid_console_ids("agent_011CZxAbc", "agent_011CZxAbc", problem));
    CHECK(!valid_console_ids("agnt_011CZxAbc", "env_011CZxAbc", problem));
    CHECK(!valid_console_ids("Agent_011CZxAbc", "env_011CZxAbc", problem));
    CHECK(!problem.empty());

    // bad characters: punctuation, a space, a dot, a slash, a letter with an accent, a line break
    CHECK(!valid_console_ids("agent_abc!", "env_abc", problem));
    CHECK(!valid_console_ids("agent_ab c", "env_abc", problem));
    CHECK(!valid_console_ids("agent_abc", "env_ab.c", problem));
    CHECK(!valid_console_ids("agent_abc", "env_ab/c", problem));
    CHECK(!valid_console_ids("agent_a\xC3\xA9", "env_abc", problem));
    CHECK(!valid_console_ids("agent_abc\n", "env_abc", problem));

    // empty ids: nothing at all, or nothing after the prefix
    CHECK(!valid_console_ids("", "env_abc", problem));
    CHECK(problem == "Choose an agent first.");
    CHECK(!valid_console_ids("agent_abc", "", problem));
    CHECK(problem == "Choose an environment first.");
    CHECK(!valid_console_ids("agent_", "env_abc", problem));
    CHECK(!valid_console_ids("agent_abc", "env_", problem));
    CHECK(!valid_console_ids("", "", problem));

    // the streamer and the lookup refuse before they reach the Console: the endpoint below is never contacted
    const ApiEndpoint offline{"127.0.0.1", 9, false};
    const ConsoleAgent agent{"agent_abc", "env_abc", ""};
    int saved = 0;
    int texts = 0;
    ConsoleStreamer streamer = make_console_streamer(offline, agent, [&saved](const std::string&) { ++saved; });
    const auto on_text = [&texts](const std::string&) {
        ++texts;
        return true;
    };
    const auto keep_going = [] { return false; };
    const auto stopped = [] { return true; };
    Usage usage;

    // no key: "Add your API key in Settings first.", and nothing is sent
    std::optional<UpstreamError> failed = streamer("", one_message("hi"), on_text, keep_going, usage);
    CHECK(failed && failed->kind == "auth");
    CHECK(failed && failed->message == "Add your API key in Settings first.");
    CHECK(saved == 0 && texts == 0);

    // a request with no user text: refused, and nothing is sent
    failed = streamer("sk-ant-test-0123456789abcdefghij", Json::object(), on_text, keep_going, usage);
    CHECK(failed && failed->kind == "bad_request");
    CHECK(saved == 0 && texts == 0);

    // Stop before the turn starts: no failure, and nothing is sent
    failed = streamer("sk-ant-test-0123456789abcdefghij", one_message("hi"), on_text, stopped, usage);
    CHECK(!failed);
    CHECK(saved == 0 && texts == 0);

    // the lookup without a key: refused with the same words, and the lists stay empty
    ConsoleLookup found;
    std::string lookup_problem;
    CHECK(!console_lookup(offline, "", found, lookup_problem));
    CHECK(lookup_problem == "Add your API key in Settings first.");
    CHECK(found.agents.empty() && found.environments.empty());
}
