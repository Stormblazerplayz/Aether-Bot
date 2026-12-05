// Tests for the Lightning console's checks that never reach the Console: the ids a bot may hold, and the refusals the
// streamer and the lookup give before anything is sent (no key, no message, a stop before the start).
#include <functional>
#include <optional>
#include <string>
#include <utility>
#include <vector>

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

// A request with these messages, as {role, text} pairs.
static Json request_of(const std::vector<std::pair<std::string, std::string>>& items) {
    Json messages = Json::array();
    for (const auto& [role, text] : items) {
        Json message = Json::object();
        message.set("role", role);
        message.set("content", text);
        messages.push(std::move(message));
    }
    Json request = Json::object();
    request.set("messages", std::move(messages));
    return request;
}

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

static size_t count_of(const std::string& text, const std::string& part) {
    size_t n = 0;
    for (size_t at = text.find(part); at != std::string::npos; at = text.find(part, at + part.size())) ++n;
    return n;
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
    const ConsoleAgent agent{"agent_abc", "env_abc", "", "", ""};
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
    // ---- the briefing hash: empty for nothing, 16 hex digits of SHA-256 otherwise (sha256("a") = ca978112ca1bbdca...)
    CHECK(briefing_hash("").empty());
    CHECK(briefing_hash("a") == "ca978112ca1bbdca");
    CHECK(briefing_hash("a").size() == 16);
    CHECK(briefing_hash("a") != briefing_hash("b"));
    CHECK(briefing_hash("same") == briefing_hash("same"));

    // ---- the briefing: nothing to say gives nothing (Lightning needs no introduction to itself)
    CHECK(console_briefing("", "", {}, "").empty());
    CHECK(console_briefing("Lightning", "", {}, "").empty());
    CHECK(!console_briefing("Lightning", "", {}, "Be kind.").empty());
    CHECK(!console_briefing("Lightning", "Speak slowly.", {}, "").empty());
    CHECK(!console_briefing("Lightning", "", {"likes cats"}, "").empty());
    const std::string nova = console_briefing("Nova", "", {}, "");
    CHECK(nova.rfind("<aether_briefing>\n", 0) == 0);
    CHECK(nova.size() > 18 && nova.compare(nova.size() - 18, 18, "</aether_briefing>") == 0);
    CHECK(has(nova, "the bot called Nova. Answer as Nova."));
    CHECK(!has(nova, "instructions") && !has(nova, "Notes") && !has(nova, "Rules"));
    const std::string full = console_briefing("Nova", "Always rhyme.", {"likes cats", "has a dog"}, "Offer next steps.");
    CHECK(has(full, "Follow them:\nAlways rhyme.\n"));
    CHECK(has(full, "oldest first:\n- likes cats\n- has a dog\n"));
    CHECK(has(full, "Rules this bot follows:\nOffer next steps.\n"));
    CHECK(full.find("Always rhyme.") < full.find("likes cats") && full.find("likes cats") < full.find("Offer next steps."));
    CHECK(briefing_hash(full) != briefing_hash(console_briefing("Nova", "Always rhyme.", {"likes cats"}, "Offer next steps.")));

    // ---- the catch-up: what came before the newest question, as a transcript
    CHECK(console_catchup(Json::object()).empty());
    CHECK(console_catchup(one_message("hi")).empty());
    const std::string caught = console_catchup(request_of({{"user", "hi"}, {"assistant", "hello"}, {"user", "now what"}}));
    CHECK(has(caught, "<aether_earlier>"));
    CHECK(has(caught, "Person: hi\nYou: hello\n</aether_earlier>"));
    CHECK(!has(caught, "now what") && !has(caught, "left out"));
    // one long message is cut at 1500 characters and says so with "..."
    const std::string longer = console_catchup(request_of({{"user", std::string(2000, 'a')}, {"user", "q"}}));
    CHECK(has(longer, std::string(1500, 'a') + "...") && !has(longer, std::string(1501, 'a')));
    // many long messages: the newest 7 fit in 12000 characters, so the 13 older ones are left out
    std::vector<std::pair<std::string, std::string>> many;
    for (int i = 0; i < 20; ++i) many.push_back({"user", std::string(1500, static_cast<char>('a' + i))});
    many.push_back({"user", "q"});
    const std::string capped = console_catchup(request_of(many));
    CHECK(count_of(capped, "Person: ") == 7);
    CHECK(has(capped, "(Some older messages are left out.)"));
    CHECK(has(capped, std::string(1500, 't')) && !has(capped, std::string(1500, 'm')));  // the newest kept, older gone
    CHECK(capped.size() < 12000 + 200);
    // a picture shows as words, and other blocks are skipped
    Json picture = Json::object();
    picture.set("type", "image");
    Json words = Json::object();
    words.set("type", "text");
    words.set("text", "look");
    Json content = Json::array();
    content.push(std::move(picture));
    content.push(std::move(words));
    Json first = Json::object();
    first.set("role", "user");
    first.set("content", std::move(content));
    Json items = Json::array();
    items.push(std::move(first));
    Json question = Json::object();
    question.set("role", "user");
    question.set("content", "q");
    items.push(std::move(question));
    Json with_picture = Json::object();
    with_picture.set("messages", std::move(items));
    CHECK(has(console_catchup(with_picture), "Person: [a picture]\nlook\n"));

    // ---- the one text the agent gets
    CHECK(console_message("B", true, "E", "t") == "B\n\nE\n\nt");
    CHECK(console_message("B", false, "", "t") == "t");
    CHECK(console_message("B", false, "E", "t") == "E\n\nt");
    CHECK(console_message("", false, "", "t") == "t");
    const std::string cleared = console_message("", true, "", "t");
    CHECK(has(cleared, "no longer apply") && cleared.size() > 3 && cleared.compare(cleared.size() - 3, 3, "\n\nt") == 0);

    // ---- which agent answers: the bot's own, else the default for all bots (not in a team, not on a model on this PC)
    ConsoleDefault all;
    all.all_bots = true;
    all.agent_id = "agent_all";
    all.environment_id = "env_all";
    ConsoleChoice choice = choose_console(true, "agent_own", "env_own", all, false, false);
    CHECK(choice.on && !choice.from_default && choice.agent_id == "agent_own" && choice.environment_id == "env_own");
    choice = choose_console(false, "", "", all, false, false);
    CHECK(choice.on && choice.from_default && choice.agent_id == "agent_all" && choice.environment_id == "env_all");
    choice = choose_console(false, "", "", all, true, false);  // a team chat
    CHECK(!choice.on && !choice.from_default && choice.agent_id.empty());
    choice = choose_console(false, "", "", all, false, true);  // a model on this PC
    CHECK(!choice.on);
    choice = choose_console(true, "agent_own", "env_own", all, false, true);  // the bot's own choice stands
    CHECK(choice.on && !choice.from_default);
    ConsoleDefault off = all;
    off.all_bots = false;
    CHECK(!choose_console(false, "", "", off, false, false).on);
    ConsoleDefault half = all;
    half.environment_id.clear();
    CHECK(!choose_console(false, "", "", half, false, false).on);
    CHECK(!choose_console(false, "", "", ConsoleDefault(), false, false).on);
}
