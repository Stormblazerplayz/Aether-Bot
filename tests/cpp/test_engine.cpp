// Tests for the chat turn engine: the checks on a message, what is saved, the passes of a reply through its filters,
// tools and work timer, Stop, and Regenerate. The model is a scripted stand-in, so nothing leaves this PC.
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <atomic>
#include <functional>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <system_error>
#include <thread>
#include <vector>

#include "check.h"
#include "config.h"
#include "json.h"
#include "notify.h"
#include "proactive.h"
#include "prompts.h"
#include "store.h"
#include "todos.h"
#include "tests.h"
#include "turn.h"
#include "upstream.h"
#include "util.h"
#include "web.h"

using namespace aether;

static const char kKey[] = "sk-ant-test-0123456789abcdefghij";
static const char kMissingChat[] = "00000000000000000000000000000099";
static const char kFileId[] = "0123456789abcdef0123456789abcdef";

static const std::function<std::optional<std::string>()> kWithKey = [] {
    return std::optional<std::string>(std::string(kKey));
};
static const std::function<std::optional<std::string>()> kNoKey = [] { return std::optional<std::string>(); };
static const LocalCheck kLocalReady = [](const std::string&) -> std::optional<TurnError> { return std::nullopt; };

// What the stand-in model says. There is one reply per pass, and the last one repeats when the passes run past them.
// Each reply arrives one character at a time, as a real stream does. After each pass the clock moves on by step_ms.
struct Script {
    std::vector<std::string> replies;
    int64_t* clock = nullptr;
    int64_t step_ms = 0;
    int calls = 0;
};

static Streamer scripted(Script& script) {
    return [&script](const std::string&, const Json&, const std::function<bool(const std::string&)>& on_text,
                     const std::function<bool()>&, Usage& usage) -> std::optional<UpstreamError> {
        const size_t index = std::min(static_cast<size_t>(script.calls), script.replies.size() - 1);
        ++script.calls;
        for (const char c : script.replies[index]) {
            if (!on_text(std::string(1, c))) break;
        }
        usage.stop_reason = "end_turn";
        usage.input_tokens = 12;
        usage.output_tokens = 4;
        if (script.clock) *script.clock += script.step_ms;
        return std::nullopt;
    };
}

// A model that does not answer until Stop is pressed.
static Streamer waits_for_stop() {
    return [](const std::string&, const Json&, const std::function<bool(const std::string&)>&,
              const std::function<bool()>& cancelled, Usage&) -> std::optional<UpstreamError> {
        while (!cancelled()) std::this_thread::sleep_for(std::chrono::milliseconds(1));
        return std::nullopt;
    };
}

static Json body_of(const std::string& text) {
    Json body;
    CHECK(Json::parse(text, body));
    return body;
}

static Json text_body(const std::string& text) {
    Json body = Json::object();
    body.set("text", text);
    return body;
}

static std::string make_bot(Store& store) {
    return store.create_bot("Tester", "aqua", "robot", config::kDefaultModel, false, true, Json()).get_str("id");
}

static std::string make_chat(Store& store, const std::string& bot_id, const char* model = config::kDefaultModel) {
    return store.create_chat(bot_id, model).get_str("id");
}

// The options a test uses: a minute of work lasts a minute, the clock is the test's own, and notices go to notifier.
static TurnOptions options_for(int64_t& clock, Notifier& notifier) {
    TurnOptions options;
    options.minute_ms = 60000;
    options.notifier = &notifier;
    options.now_ms = [&clock] { return clock; };
    return options;
}

// Starts a turn and frees the chat again, for the checks that only look at what start_turn returns.
static Turn start_only(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& key,
                       const LocalCheck& local_check, const std::string& chat, const Json& body,
                       const TurnOptions& options) {
    Turn turn = start_turn(store, active, key, local_check, "", chat, body, options);
    active.remove(chat, turn.cancel);
    return turn;
}

struct Refusal {
    int status = 0;
    std::string message;
    std::string code;
};

// The status start_turn refuses the body with, or 0 when it is accepted (the chat is then freed again).
static Refusal refusal_of(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& key,
                          const LocalCheck& local_check, const std::string& chat, const Json& body,
                          const TurnOptions& options) {
    Refusal out;
    try {
        start_only(store, active, key, local_check, chat, body, options);
    } catch (const TurnError& error) {
        out.status = error.status;
        out.message = error.message;
        out.code = error.code;
    }
    return out;
}

// Runs a turn and returns every event it emits, in order.
static std::vector<Json> run_collect(Store& store, ActiveStreams& active, const Streamer& stream, const Turn& turn,
                                     const TurnOptions& options) {
    std::vector<Json> events;
    run_turn(store, active, stream, turn, options, [&events](const Json& event) {
        events.push_back(event);
        return true;
    });
    return events;
}

static std::vector<Json> of_kind(const std::vector<Json>& events, const std::string& kind) {
    std::vector<Json> out;
    for (const Json& event : events) {
        if (event.get_str("t") == kind) out.push_back(event);
    }
    return out;
}

static std::vector<Json> messages_of(Store& store, const std::string& chat) {
    return store.get_chat(chat).at("messages").items();
}

static void check_validation(Store& store) {
    const std::string bot = make_bot(store);
    const std::string chat = make_chat(store, bot);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);

    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": 5}"), options).status == 400);
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"  \"}"),
                     options).status == 400);
    const Refusal long_text =
        refusal_of(store, active, kWithKey, kLocalReady, chat, text_body(std::string(60001, 'a')), options);
    CHECK(long_text.status == 413);
    CHECK(long_text.message == "That message is too long.");
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat,
                     body_of("{\"text\": \"hi\", \"work\": {\"minutes\": 481}}"), options).status == 400);
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat,
                     body_of("{\"text\": \"hi\", \"work\": {\"minutes\": 2.5}}"), options).status == 400);
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"hi\", \"work\": true}"),
                     options).status == 400);
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"intro\": true, \"text\": \"hi\"}"),
                     options).status == 400);
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"hi\", \"attachments\": \"x\"}"),
                     options).status == 400);
    const std::string missing_file = "{\"text\": \"\", \"attachments\": [{\"id\": \"" + std::string(kFileId) +
                                     "\", \"name\": \"a.png\"}]}";
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of(missing_file), options).status == 400);
    CHECK(refusal_of(store, active, kNoKey, kLocalReady, chat, body_of("{\"text\": \"hi\"}"), options).status == 412);
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"hi\"}"), options).status == 0);

    bool missing = false;
    try {
        start_only(store, active, kWithKey, kLocalReady, kMissingChat, body_of("{\"text\": \"hi\"}"), options);
    } catch (const NotFound&) {
        missing = true;
    }
    CHECK(missing);

    // Regenerate needs a message to answer again
    const std::string empty_chat = make_chat(store, bot);
    const Refusal nothing =
        refusal_of(store, active, kWithKey, kLocalReady, empty_chat, body_of("{\"regenerate\": true}"), options);
    CHECK(nothing.status == 400);
    CHECK(nothing.message == "There is no message to answer again.");
}

static void check_busy_and_intro(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    Script script;
    script.replies = {"Hello."};
    const Streamer stream = scripted(script);

    // A second message while a reply runs is refused with 409, and the running reply is not disturbed
    const std::string chat = make_chat(store, bot);
    const Turn first = start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"one\"}"),
                                  options);
    CHECK(active.contains(chat));
    const Refusal busy =
        refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"two\"}"), options);
    CHECK(busy.status == 409);
    CHECK(busy.message == "Claude is still answering this chat.");
    CHECK(active.contains(chat));
    const std::vector<Json> first_events = run_collect(store, active, stream, first, options);
    CHECK(!active.contains(chat));
    CHECK(of_kind(first_events, "done").size() == 1);
    CHECK(messages_of(store, chat).size() == 2);

    // An introduction: one hidden request for the bot to answer, and a chat that has messages refuses it
    const std::string intro_chat = make_chat(store, bot);
    const Turn intro =
        start_turn(store, active, kWithKey, kLocalReady, "", intro_chat, body_of("{\"intro\": true}"), options);
    CHECK(intro.intro);
    CHECK(intro.request.at("messages").size() == 1);
    const std::vector<Json> stored = messages_of(store, intro_chat);
    CHECK(stored.size() == 1 && stored[0].at("hidden").boolean());
    CHECK(stored.size() == 1 && stored[0].get_str("kind") == "intro");
    CHECK(stored.size() == 1 && stored[0].get_str("label") == "Introduction");
    CHECK(stored.size() == 1 && stored[0].get_str("role") == "user");
    Script intro_script;
    intro_script.replies = {"Hello. I can help with writing."};
    const Streamer intro_stream = scripted(intro_script);
    run_collect(store, active, intro_stream, intro, options);
    const Refusal again =
        refusal_of(store, active, kWithKey, kLocalReady, intro_chat, body_of("{\"intro\": true}"), options);
    CHECK(again.status == 409);
    CHECK(again.message == "This chat already has messages.");
}

static void check_console_and_local(Store& store) {
    // A bot built on the Console answers through its agent, with no Aether tools
    const std::string console_bot = make_bot(store);
    store.update_bot(console_bot, [](Json& saved) {
        Json console = Json::object();
        console.set("on", true);
        console.set("agentId", "agent_abc");
        console.set("environmentId", "env_abc");
        console.set("agentName", "Lightning");
        saved.set("consoleAgent", console);
    });
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    const std::string chat = make_chat(store, console_bot);
    const Turn turn =
        start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"Hi\"}"), options);
    CHECK(turn.console);
    CHECK(!turn.tools_on);
    CHECK(!turn.local);
    CHECK(turn.console_agent.agent_id == "agent_abc");
    CHECK(turn.console_agent.environment_id == "env_abc");
    CHECK(turn.console_agent.session_id.empty());
    active.remove(chat, turn.cancel);

    // A local model needs no key; when it is not ready, the turn is refused with the reason
    const std::string plain_bot = make_bot(store);
    const std::string local_chat = make_chat(store, plain_bot, "local:qwen3:4b");
    const Turn local_turn =
        start_turn(store, active, kNoKey, kLocalReady, "", local_chat, body_of("{\"text\": \"Hi\"}"), options);
    CHECK(local_turn.local);
    CHECK(local_turn.key.empty());
    CHECK(local_turn.request.get_str("model") == "qwen3:4b");
    active.remove(local_chat, local_turn.cancel);
    const LocalCheck not_running = [](const std::string&) -> std::optional<TurnError> {
        return TurnError{503, "Ollama is not running.", "local_off"};
    };
    const Refusal off =
        refusal_of(store, active, kNoKey, not_running, local_chat, body_of("{\"text\": \"Hi\"}"), options);
    CHECK(off.status == 503);
    CHECK(off.message == "Ollama is not running.");
}

// True when the text holds the part.
static bool has_part(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

// True when both parts are in the text and the first comes before the second.
static bool in_order(const std::string& text, const std::string& first, const std::string& second) {
    const size_t a = text.find(first);
    const size_t b = text.find(second);
    return a != std::string::npos && b != std::string::npos && a < b;
}

// The Console agent's briefing a bot's turn would send, or "" when it is not a Console turn.
static std::string briefing_of(const Turn& turn) { return turn.console ? turn.console_agent.briefing : std::string(); }

// What a bot is told before a chat: the words it follows (its own, else the default of its role), then the proactive
// rules, then the rules of its autonomy level, and the to-do rules last. A teammate and a Console briefing carry the
// level too.
static void check_prompts_in_turn(Store& store) {
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    const auto start = [&](const std::string& bot_id) {
        const std::string chat = make_chat(store, bot_id);
        return start_only(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"hi\"}"), options);
    };
    const auto make = [&](const std::string& name, bool lightning, Json instructions, const std::string& role,
                          const std::string& autonomy) {
        return store.create_bot(name, "aqua", "robot", config::kDefaultModel, lightning, true, std::move(instructions),
                                Json::array(), role, autonomy).get_str("id");
    };
    const std::string proactive = proactive_instructions(Json());
    const std::string todo_rules = "To-do list: this chat has a to-do list";
    const std::string big_stuff = "Autonomy: Big stuff only.\n";
    const std::string ask_often = "Autonomy: Ask often.\n";
    const std::string full_rules = "Autonomy: Full.\n";

    // No words of its own: the default of its role, whole and first, then the proactive rules, then the level, and the
    // to-do rules last. The level is said once.
    const std::string helper = make("Helper", false, Json(), "helper", "");
    const std::string helper_text = start(helper).request.get_str("system");
    CHECK(helper_text.rfind(role_default("helper"), 0) == 0);
    CHECK(has_part(helper_text, "- You have only the tools Aether lists for you further down."));
    CHECK(!has_part(helper_text, "your own environment gives you"));
    CHECK(in_order(helper_text, role_default("helper"), proactive));
    CHECK(in_order(helper_text, proactive, big_stuff));
    CHECK(in_order(helper_text, big_stuff, todo_rules));
    CHECK(helper_text.find("Autonomy:", helper_text.find(big_stuff) + 1) == std::string::npos);

    // Its own words win over its role's default, and each level says its own thing and no other.
    const std::string asker = make("Asker", false, Json("Own words."), "coder", "ask");
    const std::string ask_text = start(asker).request.get_str("system");
    CHECK(ask_text.rfind("Own words.\n\n", 0) == 0);
    CHECK(!has_part(ask_text, role_default("coder")));
    CHECK(has_part(ask_text, ask_often));
    CHECK(!has_part(ask_text, "Autonomy: Big stuff only.") && !has_part(ask_text, "Autonomy: Full."));
    const std::string doer = make("Doer", false, Json(), "coder", "full");
    const std::string full_text = start(doer).request.get_str("system");
    CHECK(full_text.rfind(role_default("coder"), 0) == 0);
    CHECK(has_part(full_text, full_rules));
    CHECK(!has_part(full_text, "Autonomy: Ask often.") && !has_part(full_text, "Autonomy: Big stuff only."));

    // The three stops are in every chat, at every level, and with the proactive rules switched off.
    store.update_bot(doer, [](Json& saved) { saved.set("proactive", false); });
    for (const std::string& id : {helper, asker, doer}) {
        const std::string text = start(id).request.get_str("system");
        CHECK(has_part(text, "spending money (buying, subscribing or paid services)"));
        CHECK(has_part(text, "deleting or overwriting something that belongs to the person"));
        CHECK(has_part(text, "sending anything as the person"));
        CHECK(has_part(text, "go ahead only when the person has already asked for that exact step"));
    }
    const std::string quiet_text = start(doer).request.get_str("system");
    CHECK(!has_part(quiet_text, proactive));  // switched off
    CHECK(has_part(quiet_text, full_rules));  // the level stays

    // The web rules go only on a reply that has the search tool: after the level, before the to-do rules, and not with
    // Search off or on a model that runs on this PC. With Settings letting bots open pages (the default) they are the
    // rules that also tell how to read a page; with Web off in Settings they are the rules for search alone.
    const std::string web = web_instructions(true);
    const std::string web_plain = web_instructions(false);
    CHECK(web != web_plain);
    const auto start_with = [&](const std::string& bot_id, const std::string& extra) {
        const std::string chat = make_chat(store, bot_id);
        return start_only(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"hi\"" + extra + "}"), options);
    };
    const std::string searching = start_with(helper, ", \"search\": true").request.get_str("system");
    CHECK(has_part(searching, web));
    CHECK(!has_part(searching, web_plain));
    CHECK(in_order(searching, big_stuff, web));
    CHECK(in_order(searching, web, todo_rules));
    for (const bool tools_on : {true, false}) {
        TurnOptions variant = options;
        variant.tools.enabled = tools_on;
        variant.tools.web = false;  // Web off in Settings: search is the same, but the bot has no page tool
        const std::string chat = make_chat(store, helper);
        const std::string text = start_only(store, active, kWithKey, kLocalReady, chat,
                                            body_of("{\"text\": \"hi\", \"search\": true}"), variant)
                                     .request.get_str("system");
        CHECK(has_part(text, web_plain) && !has_part(text, web));
        CHECK(!has_part(text, "read_page"));
    }
    {
        TurnOptions no_tools = options;
        no_tools.tools.enabled = false;  // tools off in Settings: no read_page, so no rules about reading pages either
        const std::string chat = make_chat(store, helper);
        const std::string text = start_only(store, active, kWithKey, kLocalReady, chat,
                                            body_of("{\"text\": \"hi\", \"search\": true}"), no_tools)
                                     .request.get_str("system");
        CHECK(has_part(text, web_plain) && !has_part(text, web) && !has_part(text, "read_page"));
    }
    CHECK(has_part(searching, "- read_page:"));  // the tools list offers it, so the rules are not talking about a tool it lacks
    CHECK(!has_part(start_with(helper, ", \"search\": false").request.get_str("system"), "Web work:"));
    CHECK(!has_part(start_with(helper, "").request.get_str("system"), "Web work:"));
    const std::string local_chat = make_chat(store, helper, "local:qwen3:4b");
    const Turn local_turn = start_only(store, active, kWithKey, kLocalReady, local_chat,
                                       body_of("{\"text\": \"hi\", \"search\": true}"), options);
    CHECK(local_turn.local && !has_part(local_turn.request.get_str("system"), "Web work:"));

    // A bot built on Lightning has Lightning's text, then who it is, as before, and then the level. No role default.
    const std::string pal = make("Pal", true, Json(), "coder", "");
    const std::string pal_text = start(pal).request.get_str("system");
    CHECK(in_order(pal_text, "You are Lightning", "You are called \"Pal\", not Lightning"));
    CHECK(in_order(pal_text, "You are called \"Pal\", not Lightning", big_stuff));
    CHECK(!has_part(pal_text, role_default("coder")));

    // Plain Claude has no words at all: the proactive rules come first, then the level.
    const std::string plain = start(config::kClaudeBotId).request.get_str("system");
    CHECK(plain.rfind(proactive, 0) == 0);
    CHECK(plain.find(big_stuff) == proactive.size() + 2);

    // A teammate answers for its lead with its own words and its own level, then the line that it answers for the lead.
    const std::string lead = make("Boss", false, Json(), "lead", "balanced");
    const std::string mate = make("Mia", false, Json(), "tutor", "ask");
    const std::string team = store.create_team("Crew", {lead, mate}).get_str("id");
    const std::string team_chat = store.create_chat(lead, config::kDefaultModel, team).get_str("id");
    const Turn team_turn =
        start_only(store, active, kWithKey, kLocalReady, team_chat, body_of("{\"text\": \"hi\"}"), options);
    CHECK(team_turn.teammates.size() == 1);
    if (team_turn.teammates.size() == 1) {
        const std::string& mate_text = team_turn.teammates[0].system;
        CHECK(mate_text.rfind(role_default("tutor"), 0) == 0);
        CHECK(in_order(mate_text, role_default("tutor"), ask_often));
        CHECK(in_order(mate_text, ask_often, "You answer for Boss in the team Crew."));
        CHECK(!has_part(mate_text, big_stuff));  // the teammate's level, not the lead's
    }
    // The lead has its own level, and its team block lists each teammate by the first line of its words, its role.
    const std::string lead_text = team_turn.request.get_str("system");
    CHECK(lead_text.rfind(role_default("lead"), 0) == 0);
    CHECK(in_order(lead_text, big_stuff, "The team is \"Crew\". You lead it."));
    CHECK(in_order(lead_text, "- Mia: You are a tutor:", todo_rules));

    // The Console briefing carries the bot's words (its role's default too), the level and the three stops.
    const std::string remote = make("Remote", false, Json(), "writer", "full");
    store.update_bot(remote, [](Json& saved) {
        Json console = Json::object();
        console.set("on", true);
        console.set("agentId", "agent_abc");
        console.set("environmentId", "env_abc");
        console.set("agentName", "Lightning");
        saved.set("consoleAgent", console);
    });
    const std::string remote_briefing = briefing_of(start(remote));
    CHECK(!remote_briefing.empty());
    // (the agent has its own environment's tools, so the line that lists Aether's tools is swapped, see console_instructions)
    const std::string writer_for_agent = console_instructions(role_default("writer"));
    CHECK(writer_for_agent != role_default("writer"));
    CHECK(in_order(remote_briefing, writer_for_agent, "Rules this bot follows:"));
    CHECK(in_order(remote_briefing, "Rules this bot follows:", full_rules));
    CHECK(has_part(remote_briefing, "spending money (buying, subscribing or paid services)"));
    // The agent is not told it has only the tools Aether lists: it has the ones its own environment gives it.
    CHECK(!has_part(remote_briefing, "You have only the tools Aether lists"));
    CHECK(has_part(remote_briefing, "- You have the tools your own environment gives you, and no others."));
    CHECK(in_order(remote_briefing, "The person gave this bot these instructions.", "- You have the tools your own environment gives you"));
    CHECK(!has_part(remote_briefing, big_stuff));

    // Lightning is the agent itself: its own shipped text is not told back to it, but its level is.
    const std::string shipped = default_instructions(store.find_bot(config::kLightningBotId).value(), "");
    CHECK(has_part(shipped, "You are Lightning"));
    store.update_bot(config::kLightningBotId, [](Json& saved) {
        Json console = Json::object();
        console.set("on", true);
        console.set("agentId", "agent_abc");
        console.set("environmentId", "env_abc");
        console.set("agentName", "Lightning");
        saved.set("consoleAgent", console);
    });
    const std::string lightning_chat = make_chat(store, config::kLightningBotId);
    const Turn lightning_turn = start_turn(store, active, kWithKey, kLocalReady, shipped, lightning_chat,
                                           body_of("{\"text\": \"hi\"}"), options);
    active.remove(lightning_chat, lightning_turn.cancel);
    store.update_bot(config::kLightningBotId, [](Json& saved) {
        Json console = Json::object();
        console.set("on", false);
        saved.set("consoleAgent", console);
    });
    const std::string lightning_briefing = briefing_of(lightning_turn);
    CHECK(!lightning_briefing.empty());
    CHECK(has_part(lightning_briefing, big_stuff));
    CHECK(!has_part(lightning_briefing, "You are Lightning"));
    CHECK(!has_part(lightning_briefing, "The person gave this bot these instructions."));
}

static void check_work_parsing(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    const std::string chat = make_chat(store, bot);

    const Turn timed = start_only(store, active, kWithKey, kLocalReady, chat,
                                  body_of("{\"text\": \"a\", \"work\": {\"minutes\": 5}}"), options);
    CHECK(timed.work.on);
    CHECK(!timed.work.continuous);
    CHECK(timed.work.minutes == 5);
    CHECK(timed.work.budget_ms() == 5 * 60000);
    CHECK(timed.tools_on);
    CHECK(timed.request.get_str("system").find("The time limit for this job: 5 min") != std::string::npos);

    const Turn forever = start_only(store, active, kWithKey, kLocalReady, chat,
                                    body_of("{\"text\": \"b\", \"work\": {\"continuous\": true}}"), options);
    CHECK(forever.work.on);
    CHECK(forever.work.continuous);
    CHECK(forever.work.budget_ms() == 0);

    const Turn zero = start_only(store, active, kWithKey, kLocalReady, chat,
                                 body_of("{\"text\": \"c\", \"work\": {\"minutes\": 0}}"), options);
    CHECK(!zero.work.on);
    CHECK(zero.request.get_str("system").find("The time limit for this job") == std::string::npos);
    const Turn none = start_only(store, active, kWithKey, kLocalReady, chat,
                                 body_of("{\"text\": \"d\", \"work\": null}"), options);
    CHECK(!none.work.on);
}

static void check_filters(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    const std::string chat = make_chat(store, bot);
    Script script;
    script.replies = {"Hello there.\n<progress>45% Writing the draft</progress>\n<todos>\n- [ ] Draw the board\n"
                      "</todos>\n<next>\n- Show me an example\n</next>\n<done>Draft is written</done>\n"};
    const Streamer stream = scripted(script);
    const Turn turn =
        start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"Plan it\"}"), options);
    const std::vector<Json> events = run_collect(store, active, stream, turn, options);

    // none of the blocks reach the page
    std::string shown;
    for (const Json& event : of_kind(events, "delta")) shown += event.get_str("text");
    CHECK(shown.find("Hello there.") != std::string::npos);
    CHECK(shown.find('<') == std::string::npos);
    CHECK(shown.find("Draft is written") == std::string::npos);
    CHECK(shown.find("Show me an example") == std::string::npos);

    // the to-do list is sent as its own event, and saved on the chat
    const std::vector<Json> todo_events = of_kind(events, "todos");
    CHECK(todo_events.size() == 1);
    CHECK(todo_events.size() == 1 && todo_events[0].at("todos").size() == 1);
    CHECK(todo_events.size() == 1 && todo_events[0].at("todos").items()[0].get_str("text") == "Draw the board");
    CHECK(store.get_chat(chat).at("todos").size() == 1);

    // the saved reply has its words, its progress and its buttons, and none of the blocks
    const std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 2);
    if (stored.size() == 2) {
        const Json& reply = stored[1];
        CHECK(reply.get_str("text").find('<') == std::string::npos);
        CHECK(reply.get_str("text").find("Hello there.") != std::string::npos);
        CHECK(reply.at("progress").at("percent").integer() == 45);
        CHECK(reply.at("progress").get_str("status") == "Writing the draft");
        CHECK(reply.at("next").size() == 1);
        CHECK(reply.at("next").items()[0].str() == "Show me an example");
        CHECK(reply.at("todosChanged").boolean());
        CHECK(reply.get_str("id") == turn.assistant_id);
        // A plain answer is not a run: it does not say which pass it is, nor that "the bot says it is finished"
        CHECK(reply.find("pass") == nullptr);
        CHECK(reply.find("ended") == nullptr);
    }
    CHECK(of_kind(events, "done").size() == 1);
    CHECK(!active.contains(chat));
}

static void check_tools(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    TurnOptions options = options_for(clock, notifier);

    // A calculation: the tool runs, its result goes to the bot in a second pass, and the bot answers
    const std::string chat = make_chat(store, bot);
    Script script;
    script.replies = {"Let me check.\n<tool>\ncalc\n2+2*3\n</tool>\n", "The answer is 8."};
    const Streamer stream = scripted(script);
    const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                 body_of("{\"text\": \"What is 2+2*3?\"}"), options);
    const std::vector<Json> events = run_collect(store, active, stream, turn, options);
    CHECK(script.calls == 2);
    const std::vector<Json> tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) {
        CHECK(tools[0].get_str("name") == "calc");
        CHECK(tools[0].at("ok").boolean());
        CHECK(tools[0].get_str("summary") == "2+2*3 = 8");
    }
    const std::vector<Json> autos = of_kind(events, "auto");
    CHECK(autos.size() == 1);
    if (autos.size() == 1) {
        CHECK(autos[0].get_str("kind") == "tools");
        CHECK(autos[0].at("pass").integer() == 2);
    }
    CHECK(of_kind(events, "start").size() == 2);
    CHECK(of_kind(events, "done").size() == 1);
    // the first reply, the hidden results, then the answer: the reply carries its tool chip
    const std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 4);
    if (stored.size() == 4) {
        CHECK(stored[1].at("tools").size() == 1);
        CHECK(stored[2].at("hidden").boolean());
        CHECK(stored[2].get_str("kind") == "tools");
        // A run that used a tool says which pass each reply is; it ended because it was done, which every answer is, so
        // no reply says so
        CHECK(stored[1].at("pass").integer() == 1);
        CHECK(stored[3].at("pass").integer() == 2);
        CHECK(stored[1].find("ended") == nullptr);
        CHECK(stored[3].find("ended") == nullptr);
    }

    // Tools off: the block is cut out and refused, and the reply is a single pass
    TurnOptions quiet_options = options_for(clock, notifier);
    quiet_options.tools.enabled = false;
    const std::string quiet_chat = make_chat(store, bot);
    Script quiet_script;
    quiet_script.replies = {"Let me add.\n<tool>\ncalc\n2+2*3\n</tool>\n"};
    const Streamer quiet_stream = scripted(quiet_script);
    const Turn quiet = start_turn(store, active, kWithKey, kLocalReady, "", quiet_chat,
                                  body_of("{\"text\": \"Add\"}"), quiet_options);
    CHECK(!quiet.tools_on);
    const std::vector<Json> refused_events = run_collect(store, active, quiet_stream, quiet, quiet_options);
    CHECK(quiet_script.calls == 1);
    const std::vector<Json> refused = of_kind(refused_events, "tool");
    CHECK(refused.size() == 1);
    if (refused.size() == 1) {
        CHECK(!refused[0].at("ok").boolean());
        CHECK(refused[0].get_str("summary") == "Tools are off here.");
    }
    CHECK(of_kind(refused_events, "auto").empty());
    const std::vector<Json> refused_stored = messages_of(store, quiet_chat);
    CHECK(refused_stored.size() == 2);
    if (refused_stored.size() == 2) {
        CHECK(refused_stored[1].find("pass") == nullptr);
        CHECK(refused_stored[1].find("ended") == nullptr);
    }

    // Tools only, no timer: six rounds of results, then the wrap-up pass with tools off
    const std::string loop_chat = make_chat(store, bot);
    Script loop_script;
    loop_script.replies = {"Checking.\n<tool>\ncalc\n1+1\n</tool>\n"};
    const Streamer loop_stream = scripted(loop_script);
    const Turn loop = start_turn(store, active, kWithKey, kLocalReady, "", loop_chat,
                                 body_of("{\"text\": \"Keep checking\"}"), options);
    const std::vector<Json> loop_events = run_collect(store, active, loop_stream, loop, options);
    CHECK(loop_script.calls == 7);
    CHECK(of_kind(loop_events, "start").size() == 7);
    const std::vector<Json> loop_autos = of_kind(loop_events, "auto");
    CHECK(loop_autos.size() == 6);
    if (loop_autos.size() == 6) {
        CHECK(loop_autos[0].get_str("kind") == "tools");
        CHECK(loop_autos[5].get_str("kind") == "final");
        CHECK(loop_autos[5].get_str("label") == "Final pass");
    }
    const std::vector<Json> loop_tools = of_kind(loop_events, "tool");
    CHECK(loop_tools.size() == 7);
    if (loop_tools.size() == 7) {
        CHECK(loop_tools[6].at("pass").integer() == 7);
        CHECK(!loop_tools[6].at("ok").boolean());
        CHECK(loop_tools[6].get_str("summary") == "Tools are off here.");
    }
    CHECK(of_kind(loop_events, "done").size() == 1);
    const std::vector<Json> loop_stored = messages_of(store, loop_chat);
    CHECK(!loop_stored.empty() && loop_stored.back().get_str("role") == "assistant");
    if (!loop_stored.empty()) {
        const Json& last = loop_stored.back();
        CHECK(last.at("pass").integer() == 7);
        const Json* ended = last.find("ended");
        CHECK(ended != nullptr);
        if (ended != nullptr) {
            CHECK(ended->get_str("reason") == "tools");
            CHECK(!ended->get_str("text").empty());
            CHECK(ended->find("timed") == nullptr);  // out of rounds is not a timed job's end
        }
    }
}

static void check_timed_runs(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);

    // Nothing new is said for three passes in a row: the run ends as idle
    const std::string idle_chat = make_chat(store, bot);
    Script idle_script;
    idle_script.replies = {"Still on it."};
    const Streamer idle_stream = scripted(idle_script);
    const Turn idle_turn = start_turn(store, active, kWithKey, kLocalReady, "", idle_chat,
                                      body_of("{\"text\": \"Keep going\", \"work\": {\"minutes\": 1}}"), options);
    const std::vector<Json> idle_events = run_collect(store, active, idle_stream, idle_turn, options);
    CHECK(idle_script.calls == 3);
    CHECK(of_kind(idle_events, "start").size() == 3);
    CHECK(of_kind(idle_events, "auto").size() == 2);
    CHECK(of_kind(idle_events, "work").size() == 4);
    const std::vector<Json> idle_work = of_kind(idle_events, "work");
    if (!idle_work.empty()) CHECK(idle_work[0].at("work").at("on").boolean());
    const Json idle_outcome = of_kind(idle_events, "work").empty() ? Json::object()
                                                                    : of_kind(idle_events, "work").back().at("work");
    CHECK(idle_outcome.get_str("reason") == "idle");
    CHECK(idle_outcome.at("passes").integer() == 3);
    CHECK(idle_outcome.at("ended").boolean());
    const std::vector<Json> idle_stored = messages_of(store, idle_chat);
    CHECK(!idle_stored.empty() && idle_stored.back().at("ended").get_str("reason") == "idle");
    CHECK(!idle_stored.empty() && idle_stored.back().at("ended").at("timed").boolean());

    // The bot says it is done: the run ends after one pass, and the person is told
    const std::string done_chat = make_chat(store, bot);
    Script done_script;
    done_script.replies = {"Draft written.\n<done>Draft is written</done>"};
    const Streamer done_stream = scripted(done_script);
    const Turn done_turn = start_turn(store, active, kWithKey, kLocalReady, "", done_chat,
                                      body_of("{\"text\": \"Write it\", \"work\": {\"minutes\": 2}}"), options);
    const long long done_before = notifier.last();
    const std::vector<Json> done_events = run_collect(store, active, done_stream, done_turn, options);
    CHECK(done_script.calls == 1);
    const std::vector<Json> done_work = of_kind(done_events, "work");
    CHECK(!done_work.empty());
    const Json done_outcome = done_work.empty() ? Json::object() : done_work.back().at("work");
    CHECK(done_outcome.get_str("reason") == "finished");
    CHECK(done_outcome.get_str("summary") == "Draft is written");
    CHECK(done_outcome.at("passes").integer() == 1);
    // The reply a timed run finished with says so, and that the run was timed: that is what makes it a finished job
    const std::vector<Json> done_stored = messages_of(store, done_chat);
    CHECK(done_stored.size() == 2);
    if (done_stored.size() == 2) {
        CHECK(done_stored[1].at("pass").integer() == 1);
        CHECK(done_stored[1].at("ended").get_str("reason") == "finished");
        CHECK(done_stored[1].at("ended").at("timed").boolean());
    }
    bool told = false;
    const Json done_notices = notifier.since(done_before);
    for (const Json& item : done_notices.at("items").items()) {
        if (item.get_str("kind") == "work" && item.get_str("title") == "Tester finished") {
            told = item.get_str("text") == "Draft is written";
        }
    }
    CHECK(told);

    // The clock moves 20 s a pass against a one minute run: a timer pass, the wrap-up, then the end (time)
    const std::string time_chat = make_chat(store, bot);
    Script time_script;
    time_script.replies = {"Working on the first part."};
    time_script.clock = &clock;
    time_script.step_ms = 20000;
    const Streamer time_stream = scripted(time_script);
    const Turn time_turn = start_turn(store, active, kWithKey, kLocalReady, "", time_chat,
                                      body_of("{\"text\": \"Long job\", \"work\": {\"minutes\": 1}}"), options);
    const long long time_before = notifier.last();
    const std::vector<Json> time_events = run_collect(store, active, time_stream, time_turn, options);
    CHECK(time_script.calls == 3);
    const std::vector<Json> time_autos = of_kind(time_events, "auto");
    CHECK(time_autos.size() == 2);
    if (time_autos.size() == 2) {
        CHECK(time_autos[0].get_str("kind") == "timer");
        CHECK(time_autos[1].get_str("kind") == "final");
    }
    const std::vector<Json> time_work = of_kind(time_events, "work");
    const Json time_outcome = time_work.empty() ? Json::object() : time_work.back().at("work");
    CHECK(time_outcome.get_str("reason") == "time");
    CHECK(time_outcome.at("passes").integer() == 3);
    bool ran_out = false;
    const Json time_notices = notifier.since(time_before);
    for (const Json& item : time_notices.at("items").items()) {
        if (item.get_str("kind") == "work" && item.get_str("title") == "Tester ran out of time") ran_out = true;
    }
    CHECK(ran_out);
    const std::vector<Json> time_stored = messages_of(store, time_chat);
    CHECK(time_stored.size() == 6);
    if (time_stored.size() == 6) {
        CHECK(time_stored[2].get_str("kind") == "timer");
        CHECK(time_stored[4].get_str("kind") == "final");
        CHECK(time_stored[5].at("ended").get_str("reason") == "time");
        CHECK(time_stored[5].at("ended").at("timed").boolean());
        CHECK(time_stored[1].find("ended") == nullptr);  // only the last reply of a run says how it ended
    }
}

static void check_stop(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    const std::string chat = make_chat(store, bot);
    const Turn turn =
        start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"Stop me\"}"), options);
    turn.cancel->store(true);  // Stop is pressed before the first word
    const Streamer stream = waits_for_stop();
    const std::vector<Json> events = run_collect(store, active, stream, turn, options);
    CHECK(of_kind(events, "stopped").size() == 1);
    CHECK(of_kind(events, "done").empty());
    CHECK(!active.contains(chat));
    const std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 2);
    CHECK(stored.size() == 2 && stored[1].at("stopped").boolean());
}

static void check_regenerate(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    const std::string chat = make_chat(store, bot);

    // The first answer adds a to-do list; Regenerate takes the answer back, and the list with it
    Script first;
    first.replies = {"Here is the plan.\n<todos>\n- [ ] Draw the board\n</todos>\n"};
    const Streamer first_stream = scripted(first);
    const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                 body_of("{\"text\": \"Plan the board\"}"), options);
    run_collect(store, active, first_stream, turn, options);
    CHECK(store.get_chat(chat).at("todos").size() == 1);

    const Turn again = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                  body_of("{\"regenerate\": true}"), options);
    CHECK(again.todos.empty());
    CHECK(store.get_chat(chat).at("todos").size() == 0);
    CHECK(messages_of(store, chat).size() == 1);

    Script second;
    second.replies = {"A different plan."};
    const Streamer second_stream = scripted(second);
    const std::vector<Json> events = run_collect(store, active, second_stream, again, options);
    CHECK(of_kind(events, "done").size() == 1);
    CHECK(messages_of(store, chat).size() == 2);
    CHECK(store.get_chat(chat).at("todos").size() == 0);
}

// The words and the pictures of the person's last message, as the request sends them to the model.
static std::string last_words_of(const Turn& turn) {
    const Json& messages = turn.request.at("messages");
    std::string words;
    if (messages.size() == 0) return words;
    for (const Json& block : messages.items().back().at("content").items()) {
        if (block.get_str("type") == "text") words += block.get_str("text");
    }
    return words;
}

static size_t pictures_of(const Turn& turn) {
    const Json& messages = turn.request.at("messages");
    size_t count = 0;
    if (messages.size() == 0) return count;
    for (const Json& block : messages.items().back().at("content").items()) {
        if (block.get_str("type") == "image") ++count;
    }
    return count;
}

// Edit puts new words in the person's last message and answers it again. It takes the replies to the old words back as
// Regenerate does (and the to-do list they made), keeps the pictures, and renames the chat when the old words had named
// it. A refused edit changes nothing, not even the file.
static void check_edit(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    const std::string picture = store.save_upload("abc", "png");

    // A chat with an answer that made a to-do list
    const std::string chat = make_chat(store, bot);
    Script first;
    first.replies = {"Here is the plan.\n<todos>\n- [ ] Draw the board\n</todos>\n"};
    const Streamer first_stream = scripted(first);
    const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                 body_of("{\"text\": \"Plan the board\"}"), options);
    run_collect(store, active, first_stream, turn, options);
    CHECK(store.get_chat(chat).get_str("title") == "Plan the board");
    CHECK(store.get_chat(chat).at("todos").size() == 1);
    CHECK(messages_of(store, chat).size() == 2);

    // Every refusal says why, and the saved chat is exactly as it was
    const std::string saved = store.get_chat(chat).dump();
    const auto refused = [&](const std::string& body, int status, const std::string& message,
                             const std::string& code = "bad_request") {
        const Refusal got = refusal_of(store, active, kWithKey, kLocalReady, chat, body_of(body), options);
        CHECK(got.status == status);
        CHECK(got.message == message);
        CHECK(got.code == code);
        CHECK(store.get_chat(chat).dump() == saved);
        CHECK(!active.contains(chat));
    };
    refused("{\"edit\": \"yes\", \"text\": \"x\"}", 400, "Edit must be true or false.");
    refused("{\"edit\": 1, \"text\": \"x\"}", 400, "Edit must be true or false.");
    refused("{\"edit\": true, \"regenerate\": true, \"text\": \"x\"}", 400,
            "Edit and regenerate cannot be used together.");
    refused("{\"edit\": true, \"text\": \"x\", \"attachments\": [{\"id\": \"" + picture + "\", \"name\": \"a.png\"}]}",
            400, "An edit changes the words only. The pictures stay.");
    refused("{\"edit\": true}", 400, "Type a message or attach an image.");
    refused("{\"edit\": true, \"text\": \"   \"}", 400, "Type a message or attach an image.");
    refused("{\"edit\": true, \"intro\": true}", 400, "An introduction takes no message.");
    // The edit flag off is an ordinary message, and a message with the edit flag off needs words as ever
    refused("{\"edit\": false}", 400, "Type a message or attach an image.");

    // The page names the message it is changing, and the engine holds it to that: the words of one message never
    // replace another's. A name that is not an id is a bad request; the id of any message but the last one of the
    // person's is a conflict. Either way the answer, the to-do list and the file are untouched.
    const std::string mine = messages_of(store, chat)[0].get_str("id");
    const std::string answer = messages_of(store, chat)[1].get_str("id");
    CHECK(!mine.empty() && !answer.empty() && mine != answer);
    const std::string moved = "The message you were changing is not your last one any more.";
    refused("{\"edit\": true, \"text\": \"x\", \"editOf\": 5}", 400, "Edit of must be the id of a message.");
    refused("{\"edit\": true, \"text\": \"x\", \"editOf\": true}", 400, "Edit of must be the id of a message.");
    refused("{\"edit\": true, \"text\": \"x\", \"editOf\": \"\"}", 400, "Edit of must be the id of a message.");
    refused("{\"edit\": true, \"text\": \"x\", \"editOf\": \"   \"}", 400, "Edit of must be the id of a message.");
    refused("{\"edit\": true, \"text\": \"x\", \"editOf\": [\"" + mine + "\"]}", 400,
            "Edit of must be the id of a message.");
    refused("{\"text\": \"x\", \"editOf\": \"" + mine + "\"}", 400, "Edit of only goes with edit.");
    refused("{\"edit\": false, \"text\": \"x\", \"editOf\": \"" + mine + "\"}", 400, "Edit of only goes with edit.");
    refused("{\"edit\": true, \"text\": \"x\", \"editOf\": \"" + answer + "\"}", 409, moved, "conflict");
    refused("{\"edit\": true, \"text\": \"x\", \"editOf\": \"no-such-message\"}", 409, moved, "conflict");

    // A good edit: the words are replaced, the answer and the list it made are gone, the model is sent the new words
    const Turn again = start_turn(
        store, active, kWithKey, kLocalReady, "", chat,
        body_of("{\"edit\": true, \"editOf\": \"" + mine + "\", \"text\": \"  Plan the whole garden  \"}"), options);
    CHECK(again.todos.empty());
    CHECK(store.get_chat(chat).at("todos").size() == 0);
    CHECK(again.request.at("messages").size() == 1);
    CHECK(last_words_of(again) == "Plan the whole garden");
    CHECK(again.request.dump().find("Plan the board") == std::string::npos);
    CHECK(again.request.dump().find("Here is the plan") == std::string::npos);
    std::vector<Json> now = messages_of(store, chat);
    CHECK(now.size() == 1);
    if (now.size() == 1) {
        CHECK(now[0].get_str("role") == "user");
        CHECK(now[0].get_str("text") == "Plan the whole garden");
        CHECK(now[0].at("edited").boolean());
        CHECK(now[0].get_str("id") == mine);  // the message keeps its place and its id
    }
    CHECK(store.get_chat(chat).get_str("title") == "Plan the whole garden");
    Script second;
    second.replies = {"A garden plan."};
    const Streamer second_stream = scripted(second);
    const std::vector<Json> events = run_collect(store, active, second_stream, again, options);
    CHECK(of_kind(events, "done").size() == 1);
    now = messages_of(store, chat);
    CHECK(now.size() == 2);
    if (now.size() == 2) {
        CHECK(now[0].at("edited").boolean());
        CHECK(now[1].get_str("role") == "assistant");
        CHECK(now[1].get_str("text") == "A garden plan.");
    }

    // The same words again only ask for another answer: no "edited" mark, and the answer is taken back
    const std::string same_chat = make_chat(store, bot);
    Script plain;
    plain.replies = {"Hi."};
    const Streamer plain_stream = scripted(plain);
    run_collect(store, active, plain_stream,
                start_turn(store, active, kWithKey, kLocalReady, "", same_chat, body_of("{\"text\": \"Hello there\"}"), options),
                options);
    const Turn same = start_turn(store, active, kWithKey, kLocalReady, "", same_chat,
                                 body_of("{\"edit\": true, \"text\": \"Hello there\"}"), options);
    now = messages_of(store, same_chat);
    CHECK(now.size() == 1);
    if (now.size() == 1) CHECK(now[0].find("edited") == nullptr);
    CHECK(last_words_of(same) == "Hello there");
    run_collect(store, active, plain_stream, same, options);

    // Only the last message is changed, and the name the first one gave the chat stays
    const std::string long_chat = make_chat(store, bot);
    for (const char* words : {"First question", "Second question"}) {
        const Turn sent = start_turn(store, active, kWithKey, kLocalReady, "", long_chat,
                                     body_of(std::string("{\"text\": \"") + words + "\"}"), options);
        run_collect(store, active, plain_stream, sent, options);
    }
    CHECK(messages_of(store, long_chat).size() == 4);
    // The first question is not the one to change: naming it is refused, and nothing is touched
    const std::string first_question = messages_of(store, long_chat)[0].get_str("id");
    const std::string long_saved = store.get_chat(long_chat).dump();
    const Refusal older = refusal_of(
        store, active, kWithKey, kLocalReady, long_chat,
        body_of("{\"edit\": true, \"text\": \"x\", \"editOf\": \"" + first_question + "\"}"), options);
    CHECK(older.status == 409);
    CHECK(older.code == "conflict");
    CHECK(older.message == "The message you were changing is not your last one any more.");
    CHECK(store.get_chat(long_chat).dump() == long_saved);
    CHECK(!active.contains(long_chat));
    const std::string second_question = messages_of(store, long_chat)[2].get_str("id");
    const Turn later = start_turn(
        store, active, kWithKey, kLocalReady, "", long_chat,
        body_of("{\"edit\": true, \"editOf\": \"" + second_question + "\", \"text\": \"A better second question\"}"),
        options);
    now = messages_of(store, long_chat);
    CHECK(now.size() == 3);
    if (now.size() == 3) {
        CHECK(now[0].get_str("text") == "First question" && now[0].find("edited") == nullptr);
        CHECK(now[1].get_str("role") == "assistant");
        CHECK(now[2].get_str("text") == "A better second question" && now[2].at("edited").boolean());
    }
    CHECK(store.get_chat(long_chat).get_str("title") == "First question");
    CHECK(later.request.at("messages").size() == 3);
    CHECK(last_words_of(later) == "A better second question");
    run_collect(store, active, plain_stream, later, options);

    // A later message with the very same words as the one that named the chat does not rename it when it is changed:
    // only the first message of the person's gives the chat its name.
    const std::string twin_chat = make_chat(store, bot);
    for (int sends = 0; sends < 2; ++sends) {
        const Turn sent = start_turn(store, active, kWithKey, kLocalReady, "", twin_chat,
                                     body_of("{\"text\": \"Same words\"}"), options);
        run_collect(store, active, plain_stream, sent, options);
    }
    CHECK(messages_of(store, twin_chat).size() == 4);
    CHECK(store.get_chat(twin_chat).get_str("title") == "Same words");
    const Turn twin = start_turn(store, active, kWithKey, kLocalReady, "", twin_chat,
                                 body_of("{\"edit\": true, \"text\": \"Other words\"}"), options);
    now = messages_of(store, twin_chat);
    CHECK(now.size() == 3);
    if (now.size() == 3) {
        CHECK(now[0].get_str("text") == "Same words" && now[0].find("edited") == nullptr);
        CHECK(now[2].get_str("text") == "Other words" && now[2].at("edited").boolean());
    }
    CHECK(store.get_chat(twin_chat).get_str("title") == "Same words");
    run_collect(store, active, plain_stream, twin, options);

    // A name the person chose is theirs: the new words do not replace it
    const std::string named_chat = make_chat(store, bot);
    run_collect(store, active, plain_stream,
                start_turn(store, active, kWithKey, kLocalReady, "", named_chat, body_of("{\"text\": \"Old words\"}"), options),
                options);
    store.mutate_chat(named_chat, [](Json& c) { c.set("title", "My own name"); });
    start_only(store, active, kWithKey, kLocalReady, named_chat, body_of("{\"edit\": true, \"text\": \"New words\"}"),
               options);
    CHECK(store.get_chat(named_chat).get_str("title") == "My own name");
    CHECK(messages_of(store, named_chat).size() == 1);

    // A first message that gave no name (only marks) gives one now
    const std::string marks_chat = make_chat(store, bot);
    run_collect(store, active, plain_stream,
                start_turn(store, active, kWithKey, kLocalReady, "", marks_chat, body_of("{\"text\": \"---\"}"), options),
                options);
    CHECK(store.get_chat(marks_chat).get_str("title") == kNewChatTitle);
    start_only(store, active, kWithKey, kLocalReady, marks_chat, body_of("{\"edit\": true, \"text\": \"Real words\"}"),
               options);
    CHECK(store.get_chat(marks_chat).get_str("title") == "Real words");

    // The pictures of the message stay: the words change, and the model still sees them
    const std::string picture_chat = make_chat(store, bot);
    const std::string with_picture =
        "{\"text\": \"What is this?\", \"attachments\": [{\"id\": \"" + picture + "\", \"name\": \"cat.png\"}]}";
    const Turn sent_picture =
        start_turn(store, active, kWithKey, kLocalReady, "", picture_chat, body_of(with_picture), options);
    CHECK(pictures_of(sent_picture) == 1);
    run_collect(store, active, plain_stream, sent_picture, options);
    const Turn picture_edit = start_turn(store, active, kWithKey, kLocalReady, "", picture_chat,
                                         body_of("{\"edit\": true, \"text\": \"What animal is this?\"}"), options);
    CHECK(pictures_of(picture_edit) == 1);
    CHECK(last_words_of(picture_edit) == "What animal is this?");
    now = messages_of(store, picture_chat);
    CHECK(now.size() == 1);
    if (now.size() == 1) {
        CHECK(now[0].at("attachments").size() == 1);
        CHECK(now[0].at("attachments").size() == 1 && now[0].at("attachments").items()[0].get_str("id") == picture);
        CHECK(now[0].at("attachments").size() == 1 && now[0].at("attachments").items()[0].get_str("name") == "cat.png");
    }
    CHECK(store.get_chat(picture_chat).get_str("title") == "What animal is this?");
    run_collect(store, active, plain_stream, picture_edit, options);
    // A message with a picture may lose its words, and the chat is then named by the picture
    const Turn no_words = start_turn(store, active, kWithKey, kLocalReady, "", picture_chat,
                                     body_of("{\"edit\": true}"), options);
    CHECK(last_words_of(no_words).empty());
    CHECK(pictures_of(no_words) == 1);
    now = messages_of(store, picture_chat);
    CHECK(now.size() == 1);
    if (now.size() == 1) CHECK(now[0].get_str("text").empty());
    CHECK(store.get_chat(picture_chat).get_str("title") == "Image: cat.png");
    run_collect(store, active, plain_stream, no_words, options);

    // Nothing to edit: an empty chat, and a chat whose only message is the hidden hello of a bot
    const std::string empty_chat = make_chat(store, bot);
    const Refusal none =
        refusal_of(store, active, kWithKey, kLocalReady, empty_chat, body_of("{\"edit\": true, \"text\": \"x\"}"), options);
    CHECK(none.status == 400);
    CHECK(none.message == "There is no message to edit.");
    const std::string hello_chat = make_chat(store, bot);
    run_collect(store, active, plain_stream,
                start_turn(store, active, kWithKey, kLocalReady, "", hello_chat, body_of("{\"intro\": true}"), options),
                options);
    const std::string hello_saved = store.get_chat(hello_chat).dump();
    const Refusal hello =
        refusal_of(store, active, kWithKey, kLocalReady, hello_chat, body_of("{\"edit\": true, \"text\": \"x\"}"), options);
    CHECK(hello.status == 400);
    CHECK(hello.message == "There is no message to edit.");
    CHECK(store.get_chat(hello_chat).dump() == hello_saved);
    CHECK(messages_of(store, hello_chat).size() == 2);

    // A reply still running is not cut short by an edit
    const std::string busy_chat = make_chat(store, bot);
    const Turn running = start_turn(store, active, kWithKey, kLocalReady, "", busy_chat,
                                    body_of("{\"text\": \"One\"}"), options);
    const Refusal busy =
        refusal_of(store, active, kWithKey, kLocalReady, busy_chat, body_of("{\"edit\": true, \"text\": \"Two\"}"), options);
    CHECK(busy.status == 409);
    CHECK(busy.message == "Claude is still answering this chat.");
    CHECK(active.contains(busy_chat));
    CHECK(messages_of(store, busy_chat).size() == 1 && messages_of(store, busy_chat)[0].get_str("text") == "One");
    run_collect(store, active, plain_stream, running, options);
    CHECK(messages_of(store, busy_chat).size() == 2);
}

// Writes its words, then waits as a model does until the turn lets it go (Stop). It never finishes on its own, so the
// turn always sees the Stop before the reply ends. The wait is bounded, so a broken test fails instead of hanging.
static Streamer writes_then_waits(const std::string& words) {
    return [words](const std::string&, const Json&, const std::function<bool(const std::string&)>& on_text,
                   const std::function<bool()>& cancelled, Usage&) -> std::optional<UpstreamError> {
        for (const char c : words) {
            if (!on_text(std::string(1, c))) break;
        }
        for (int waited = 0; waited < 5000 && !cancelled(); ++waited) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        return std::nullopt;
    };
}

// Like writes_then_waits, but the words reach the turn in one piece, so what the turn makes of them does not depend on
// how a thread happened to cut them (the turn reads what the request has written every 50 ms or as it arrives).
static Streamer writes_once_then_waits(const std::string& words) {
    return [words](const std::string&, const Json&, const std::function<bool(const std::string&)>& on_text,
                   const std::function<bool()>& cancelled, Usage&) -> std::optional<UpstreamError> {
        on_text(words);
        for (int waited = 0; waited < 5000 && !cancelled(); ++waited) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        return std::nullopt;
    };
}

// Runs a turn whose reply is cut off by Stop. Stop is pressed from the event sink once the visible text ends with
// `shown`, so Stop always comes after those words have been shown. The test has no timing to race.
static std::vector<Json> run_until_shown(Store& store, ActiveStreams& active, const Streamer& stream, const Turn& turn,
                                         const TurnOptions& options, const std::string& shown) {
    std::vector<Json> events;
    std::string seen;
    run_turn(store, active, stream, turn, options, [&events, &seen, &turn, &shown](const Json& event) {
        events.push_back(event);
        if (event.get_str("t") == "delta") {
            seen += event.get_str("text");
            if (seen.size() >= shown.size() && seen.compare(seen.size() - shown.size(), shown.size(), shown) == 0) {
                turn.cancel->store(true);
            }
        }
        return true;
    });
    return events;
}

// The buttons of a reply. A reply with two finished <next> blocks keeps the last one's lines. A reply that is stopped
// keeps no buttons, and a block it never finished does not change its words.
static void check_next_choice(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);

    const std::string chat = make_chat(store, bot);
    Script script;
    script.replies = {"First part.\n<next>\n- Not this one\n</next>\nSecond part.\n<next>\n- Show me an example\n"
                      "- Make it harder\n</next>\n"};
    const Streamer stream = scripted(script);
    const Turn turn =
        start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"Two blocks\"}"), options);
    run_collect(store, active, stream, turn, options);
    const std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 2);
    if (stored.size() == 2) {
        const Json* next = stored[1].find("next");
        CHECK(next != nullptr && next->size() == 2);
        if (next != nullptr && next->size() == 2) {
            CHECK(next->items()[0].str() == "Show me an example");
            CHECK(next->items()[1].str() == "Make it harder");
        }
        CHECK(stored[1].get_str("text").find('<') == std::string::npos);
    }

    // Stop comes after the words, with a block still open: no buttons are saved and the words stay as they are
    const std::string stopped_chat = make_chat(store, bot);
    const Turn halted = start_turn(store, active, kWithKey, kLocalReady, "", stopped_chat,
                                   body_of("{\"text\": \"Stop in a block\"}"), options);
    const std::vector<Json> events =
        run_until_shown(store, active, writes_then_waits("Start\n<next>\n- Never shown"), halted, options, "Start\n");
    CHECK(of_kind(events, "stopped").size() == 1);
    const std::vector<Json> kept = messages_of(store, stopped_chat);
    CHECK(kept.size() == 2);
    if (kept.size() == 2) {
        CHECK(kept[1].at("stopped").boolean());
        CHECK(kept[1].find("next") == nullptr);
        CHECK(kept[1].get_str("text") == "Start\n");
    }

    // Stop comes after a block that was closed: a stopped reply is offered no choices, so none is saved
    const std::string closed_chat = make_chat(store, bot);
    const Turn closed = start_turn(store, active, kWithKey, kLocalReady, "", closed_chat,
                                   body_of("{\"text\": \"Stop after a block\"}"), options);
    const std::vector<Json> closed_events =
        run_until_shown(store, active, writes_then_waits("Ready.\n<next>\n- Never shown\n</next>\nMore"), closed,
                        options, "Ready.\nMore");
    CHECK(of_kind(closed_events, "stopped").size() == 1);
    const std::vector<Json> closed_kept = messages_of(store, closed_chat);
    CHECK(closed_kept.size() == 2);
    if (closed_kept.size() == 2) {
        CHECK(closed_kept[1].at("stopped").boolean());
        CHECK(closed_kept[1].find("next") == nullptr);
        CHECK(closed_kept[1].get_str("text") == "Ready.\nMore");
    }

    // Stop comes while the reply is in the middle of a tag's name, of the done marker, or just after a "<": the letters
    // held back were never shown, so a stopped reply does not keep them. The words come in one piece, so the result does
    // not depend on where a thread would have cut them (the char-by-char test above can fall inside a tag, and then
    // used to save "Start\n<ne" now and then).
    for (const char* tail : {"<ne", "<done/", "<", "<done /"}) {
        const std::string cut_chat = make_chat(store, bot);
        const Turn cut = start_turn(store, active, kWithKey, kLocalReady, "", cut_chat,
                                    body_of("{\"text\": \"Stop in a tag\"}"), options);
        const std::vector<Json> cut_events = run_until_shown(
            store, active, writes_once_then_waits(std::string("Start\n") + tail), cut, options, "Start\n");
        CHECK(of_kind(cut_events, "stopped").size() == 1);
        const std::vector<Json> cut_kept = messages_of(store, cut_chat);
        CHECK(cut_kept.size() == 2);
        if (cut_kept.size() == 2) {
            CHECK(cut_kept[1].at("stopped").boolean());
            CHECK(cut_kept[1].get_str("text") == "Start\n");
        }
    }

    // A reply that ended properly keeps them: the letters were text after all.
    for (const char* tail : {"<ne", "<done/"}) {
        const std::string whole_chat = make_chat(store, bot);
        Script whole_script;
        whole_script.replies = {std::string("Start\n") + tail};
        const Streamer whole_stream = scripted(whole_script);
        const Turn whole = start_turn(store, active, kWithKey, kLocalReady, "", whole_chat,
                                      body_of("{\"text\": \"End in a tag\"}"), options);
        run_collect(store, active, whole_stream, whole, options);
        const std::vector<Json> whole_kept = messages_of(store, whole_chat);
        CHECK(whole_kept.size() == 2);
        if (whole_kept.size() == 2) CHECK(whole_kept[1].get_str("text") == std::string("Start\n") + tail);
    }
}

// A stand-in for Claude that reports its thinking, its web searches and the pages they found through the callbacks in
// Usage, as the real stream does, and keeps what each request looked like. `act` says what one request reports: its
// number (from 0), the way to say words, and the Usage with its callbacks. A callback the turn did not ask for is empty,
// so `act` calls it only when it is set, as the real stream does. Do not use it where a reply is stopped: a stopped
// request may still be running when the test ends, and it must not reach the test's own variables.
struct Reports {
    using Say = std::function<bool(const std::string&)>;
    std::vector<Json> requests;
    std::vector<bool> thought_hook;  // whether each request was given a way to report thoughts
    std::vector<bool> search_hook;   // and a way to report searches and pages
    std::function<void(int, const Say&, Usage&)> act;
    int calls = 0;
};

static Streamer reporting(Reports& reports) {
    return [&reports](const std::string&, const Json& request, const Reports::Say& on_text,
                      const std::function<bool()>&, Usage& usage) -> std::optional<UpstreamError> {
        const int number = reports.calls++;
        reports.requests.push_back(request);
        reports.thought_hook.push_back(static_cast<bool>(usage.on_thought));
        reports.search_hook.push_back(static_cast<bool>(usage.on_search) && static_cast<bool>(usage.on_sources));
        if (reports.act) reports.act(number, on_text, usage);
        usage.stop_reason = "end_turn";
        usage.input_tokens = 12;
        usage.output_tokens = 4;
        return std::nullopt;
    };
}

static Source page(const char* url, const char* title, bool cited = false) { return Source{url, title, cited}; }

// The words the person saw, in order.
static std::string spoken(const std::vector<Json>& events) {
    std::string words;
    for (const Json& event : of_kind(events, "delta")) words += event.get_str("text");
    return words;
}

// Where the first event of a kind is in the list, or -1.
static int first_of(const std::vector<Json>& events, const std::string& kind) {
    for (size_t i = 0; i < events.size(); ++i) {
        if (events[i].get_str("t") == kind) return static_cast<int>(i);
    }
    return -1;
}

// Think. The request asks for adaptive thinking with a summary at high effort. The summary reaches the page as "thought"
// events before the words, and is saved with how long the thinking took. No word of it is ever run as a tool, kept as a
// to-do list or offered as a button, whatever it says.
static void check_think(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);

    const std::string tricky =
        "Maybe <tool>\ncalc\n1+1\n</tool> and <todos>\n- [ ] Sneak\n</todos> <next>\n- Sneaky\n</next>.";
    Reports reports;
    reports.act = [&clock, &tricky](int, const Reports::Say& say, Usage& usage) {
        if (usage.on_thought) usage.on_thought("Let me think. ");
        if (usage.on_thought) usage.on_thought(tricky);
        clock += 7000;  // the thinking took 7 s
        say("Because of ");
        say("scattering.");
    };
    const Streamer stream = reporting(reports);
    const std::string chat = make_chat(store, bot);
    const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                 body_of("{\"text\": \"Why is the sky blue?\", \"think\": true}"), options);
    CHECK(turn.think);
    CHECK(!turn.search);
    CHECK(turn.request.at("thinking").get_str("type") == "adaptive");
    CHECK(turn.request.at("thinking").get_str("display") == "summarized");
    CHECK(turn.request.at("output_config").get_str("effort") == "high");
    CHECK(turn.request.find("tools") == nullptr);
    // The writing takes 5 s more (the clock moves when the first word is shown), and the thinking time must not count it.
    std::vector<Json> events;
    bool writing = false;
    run_turn(store, active, stream, turn, options, [&](const Json& event) {
        events.push_back(event);
        if (event.get_str("t") == "delta" && !writing) {
            writing = true;
            clock += 5000;
        }
        return true;
    });
    CHECK(reports.calls == 1);
    CHECK(reports.thought_hook.size() == 1 && reports.thought_hook[0]);
    CHECK(reports.search_hook.size() == 1 && !reports.search_hook[0]);
    const std::vector<Json> thoughts = of_kind(events, "thought");
    CHECK(thoughts.size() == 2);
    if (thoughts.size() == 2) {
        CHECK(thoughts[0].get_str("text") == "Let me think. ");
        CHECK(thoughts[1].get_str("text") == tricky);
        CHECK(thoughts[1].get_str("type") == "thought");
    }
    CHECK(first_of(events, "thought") >= 0 && first_of(events, "thought") < first_of(events, "delta"));
    CHECK(spoken(events) == "Because of scattering.");
    CHECK(of_kind(events, "tool").empty());
    CHECK(of_kind(events, "todos").empty());
    CHECK(of_kind(events, "search").empty() && of_kind(events, "sources").empty());
    CHECK(of_kind(events, "done").size() == 1);
    CHECK(store.get_chat(chat).at("todos").size() == 0);
    const std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 2);
    if (stored.size() == 2) {
        CHECK(stored[1].get_str("text") == "Because of scattering.");
        CHECK(stored[1].get_str("thought") == "Let me think. " + tricky);
        CHECK(stored[1].at("thoughtMs").integer(-1) == 7000);
        CHECK(stored[1].find("next") == nullptr);
        CHECK(stored[1].find("searches") == nullptr && stored[1].find("sources") == nullptr);
        // the reply remembers the switches it was asked with: Think here, and not Search
        CHECK(stored[1].find("think") != nullptr && stored[1].at("think").boolean());
        CHECK(stored[1].find("search") == nullptr);
    }

    // Think off: nothing is asked for and nothing is hooked up, and a stream that reports thoughts anyway has none kept.
    Reports quiet;
    quiet.act = [](int, const Reports::Say& say, Usage& usage) {
        if (usage.on_thought) usage.on_thought("Never kept.");
        say("Plain answer.");
    };
    const Streamer quiet_stream = reporting(quiet);
    const std::string quiet_chat = make_chat(store, bot);
    const Turn off =
        start_turn(store, active, kWithKey, kLocalReady, "", quiet_chat, body_of("{\"text\": \"Hello\"}"), options);
    CHECK(!off.think && !off.search);
    CHECK(off.request.find("thinking") == nullptr);
    CHECK(off.request.find("output_config") == nullptr);
    CHECK(off.request.find("tools") == nullptr);
    const std::vector<Json> quiet_events = run_collect(store, active, quiet_stream, off, options);
    CHECK(quiet.thought_hook.size() == 1 && !quiet.thought_hook[0]);
    CHECK(quiet.search_hook.size() == 1 && !quiet.search_hook[0]);
    CHECK(of_kind(quiet_events, "thought").empty());
    const std::vector<Json> quiet_stored = messages_of(store, quiet_chat);
    CHECK(quiet_stored.size() == 2);
    if (quiet_stored.size() == 2) {
        CHECK(quiet_stored[1].get_str("text") == "Plain answer.");
        CHECK(quiet_stored[1].find("thought") == nullptr && quiet_stored[1].find("thoughtMs") == nullptr);
        CHECK(quiet_stored[1].find("think") == nullptr && quiet_stored[1].find("search") == nullptr);
    }

    // false, null and a missing field all mean off
    for (const char* text : {"{\"text\": \"a\", \"think\": false}", "{\"text\": \"a\", \"think\": null}",
                             "{\"text\": \"a\", \"search\": false, \"think\": false}"}) {
        const Turn same = start_only(store, active, kWithKey, kLocalReady, make_chat(store, bot), body_of(text),
                                     options);
        CHECK(!same.think && !same.search);
        CHECK(same.request.find("thinking") == nullptr && same.request.find("tools") == nullptr);
    }
}

// Search. The request offers the web search tool (3 searches at most). The words of each search and the pages found or
// cited reach the page, and are saved on the reply. Only addresses that are safe to open are kept, once each, with the
// cited pages first.
static void check_search(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);

    Reports reports;
    reports.act = [](int, const Reports::Say& say, Usage& usage) {
        say("Let me look. ");
        if (usage.on_search) usage.on_search("who won the match");
        if (usage.on_sources) {
            usage.on_sources(std::vector<Source>{page("https://example.com/a", "Result A"),
                                                 page("javascript:alert(1)", "Bad"),
                                                 page("https://example.com/b", "")});
        }
        say("The home team won.");
        if (usage.on_sources) {
            usage.on_sources(std::vector<Source>{page("https://example.com/b", "Cited B", true),
                                                 page("https://example.com/a", "A again"),
                                                 page("https://example.com/c", "Result C")});
            // the same page again changes nothing, so nothing is sent
            usage.on_sources(std::vector<Source>{page("https://example.com/b", "Cited B", true)});
        }
    };
    const Streamer stream = reporting(reports);
    const std::string chat = make_chat(store, bot);
    const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                 body_of("{\"text\": \"Who won?\", \"search\": true}"), options);
    CHECK(turn.search);
    CHECK(!turn.think);
    CHECK(turn.request.find("thinking") == nullptr);
    CHECK(turn.request.at("tools").size() == 1);
    if (turn.request.at("tools").size() == 1) {
        const Json& tool = turn.request.at("tools").items()[0];
        CHECK(tool.get_str("type") == "web_search_20250305");
        CHECK(tool.get_str("name") == "web_search");
        CHECK(tool.at("max_uses").integer(-1) == 3);
    }
    const std::vector<Json> events = run_collect(store, active, stream, turn, options);
    CHECK(reports.search_hook.size() == 1 && reports.search_hook[0]);
    CHECK(reports.thought_hook.size() == 1 && !reports.thought_hook[0]);
    CHECK(spoken(events) == "Let me look. The home team won.");
    const std::vector<Json> searches = of_kind(events, "search");
    CHECK(searches.size() == 1);
    if (searches.size() == 1) CHECK(searches[0].get_str("query") == "who won the match");
    const std::vector<Json> lists = of_kind(events, "sources");
    CHECK(lists.size() == 2);
    if (lists.size() == 2) {
        const std::vector<Json>& first = lists[0].at("sources").items();
        CHECK(first.size() == 2);
        if (first.size() == 2) {
            CHECK(first[0].get_str("url") == "https://example.com/a" && first[0].get_str("title") == "Result A");
            CHECK(first[1].get_str("url") == "https://example.com/b" && first[1].get_str("title") == "example.com");
            CHECK(!first[0].at("cited").boolean() && !first[1].at("cited").boolean());
        }
        const std::vector<Json>& second = lists[1].at("sources").items();
        CHECK(second.size() == 3);
        if (second.size() == 3) {
            CHECK(second[0].get_str("url") == "https://example.com/b" && second[0].at("cited").boolean());
            CHECK(second[1].get_str("url") == "https://example.com/a" && !second[1].at("cited").boolean());
            CHECK(second[2].get_str("url") == "https://example.com/c" && second[2].get_str("title") == "Result C");
        }
    }
    CHECK(of_kind(events, "thought").empty());
    const std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 2);
    if (stored.size() == 2) {
        CHECK(stored[1].get_str("text") == "Let me look. The home team won.");
        CHECK(stored[1].at("searches").size() == 1);
        CHECK(stored[1].at("searches").size() == 1 && stored[1].at("searches").items()[0].str() == "who won the match");
        CHECK(stored[1].at("sources").size() == 3);
        if (stored[1].at("sources").size() == 3) {
            CHECK(stored[1].at("sources").items()[0].get_str("url") == "https://example.com/b");
            CHECK(stored[1].at("sources").items()[0].at("cited").boolean());
        }
        CHECK(stored[1].find("thought") == nullptr);
        CHECK(stored[1].find("search") != nullptr && stored[1].at("search").boolean());
        CHECK(stored[1].find("think") == nullptr);
    }

    // Think and Search together: both go in the request, and the reply keeps both
    Reports both;
    both.act = [](int, const Reports::Say& say, Usage& usage) {
        if (usage.on_thought) usage.on_thought("Search first.");
        if (usage.on_search) usage.on_search("latest news");
        if (usage.on_sources) usage.on_sources(std::vector<Source>{page("https://news.example.org/x", "News")});
        say("Here is the news.");
    };
    const Streamer both_stream = reporting(both);
    const std::string both_chat = make_chat(store, bot);
    const Turn both_turn = start_turn(store, active, kWithKey, kLocalReady, "", both_chat,
                                      body_of("{\"text\": \"News?\", \"think\": true, \"search\": true}"), options);
    CHECK(both_turn.think && both_turn.search);
    CHECK(both_turn.request.find("thinking") != nullptr && both_turn.request.at("tools").size() == 1);
    run_collect(store, active, both_stream, both_turn, options);
    CHECK(both.thought_hook.size() == 1 && both.thought_hook[0] && both.search_hook[0]);
    const std::vector<Json> both_stored = messages_of(store, both_chat);
    CHECK(both_stored.size() == 2);
    if (both_stored.size() == 2) {
        CHECK(both_stored[1].get_str("thought") == "Search first.");
        CHECK(both_stored[1].at("searches").size() == 1 && both_stored[1].at("sources").size() == 1);
        CHECK(both_stored[1].at("think").boolean() && both_stored[1].at("search").boolean());
    }
}

// The limits: at most 6 searches are kept (each cut at 200 characters, with its spaces tidied), at most 10 pages, a thinking
// summary stops at 20000 characters and is never cut in the middle of a letter, and a page with an unsafe or very long
// address is dropped.
static void check_think_and_search_limits(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);

    Reports reports;
    reports.act = [](int, const Reports::Say& say, Usage& usage) {
        usage.on_search(std::string(300, 'q'));
        usage.on_search("   ");
        usage.on_search("  spaced   out  ");
        for (int i = 3; i <= 7; ++i) usage.on_search("query " + std::to_string(i));
        // nothing here is safe to open, so nothing is kept or sent
        usage.on_sources(std::vector<Source>{page("javascript:alert(1)", "x"), page("ftp://example.com/a", "x"),
                                             page("https://user@example.com/", "x"),
                                             page("https://example.com/a b", "x")});
        std::vector<Source> many;
        many.push_back(Source{"https://example.com/" + std::string(1981, 'x'), "Too long", false});  // 2001 characters
        for (int i = 1; i <= 12; ++i) many.push_back(page(("https://example.com/p" + std::to_string(i)).c_str(), "P"));
        usage.on_sources(many);
        usage.on_sources(std::vector<Source>{page("https://example.com/p12", "P", true)});
        say("Done.");
    };
    const Streamer stream = reporting(reports);
    const std::string chat = make_chat(store, bot);
    const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                 body_of("{\"text\": \"Search a lot\", \"search\": true}"), options);
    const std::vector<Json> events = run_collect(store, active, stream, turn, options);
    const std::vector<Json> searches = of_kind(events, "search");
    CHECK(searches.size() == 6);
    const std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 2);
    if (stored.size() == 2) {
        const std::vector<Json>& queries = stored[1].at("searches").items();
        CHECK(queries.size() == 6);
        if (queries.size() == 6) {
            CHECK(queries[0].str() == std::string(200, 'q'));
            CHECK(queries[1].str() == "spaced out");
            CHECK(queries[2].str() == "query 3" && queries[5].str() == "query 6");
        }
        const std::vector<Json>& pages = stored[1].at("sources").items();
        CHECK(pages.size() == 10);
        if (pages.size() == 10) {
            CHECK(pages[0].get_str("url") == "https://example.com/p12" && pages[0].at("cited").boolean());
            CHECK(pages[1].get_str("url") == "https://example.com/p1");
            CHECK(pages[9].get_str("url") == "https://example.com/p9");
        }
    }
    // the unsafe list sent nothing; then the first real list and the cited change: 2 events
    CHECK(of_kind(events, "sources").size() == 2);

    // A thinking summary of any length: it is cut at 20000 characters, and a piece is cut between letters
    const size_t cap = config::kMaxThoughtChars;
    Reports long_reports;
    long_reports.act = [cap](int, const Reports::Say& say, Usage& usage) {
        usage.on_thought(std::string(cap - 10, 'a'));
        std::string accents;
        for (int i = 0; i < 30; ++i) accents += "\xC3\xA9";  // 30 letters of 2 bytes each
        usage.on_thought(accents);
        usage.on_thought("more");
        say("Done thinking.");
    };
    const Streamer long_stream = reporting(long_reports);
    const std::string long_chat = make_chat(store, bot);
    const Turn long_turn = start_turn(store, active, kWithKey, kLocalReady, "", long_chat,
                                      body_of("{\"text\": \"Think long\", \"think\": true}"), options);
    const std::vector<Json> long_events = run_collect(store, active, long_stream, long_turn, options);
    const std::vector<Json> long_thoughts = of_kind(long_events, "thought");
    CHECK(long_thoughts.size() == 2);
    if (long_thoughts.size() == 2) {
        CHECK(long_thoughts[0].get_str("text").size() == cap - 10);
        CHECK(utf8_count(long_thoughts[1].get_str("text")) == 10);
        CHECK(long_thoughts[1].get_str("text").size() == 20);
    }
    const std::vector<Json> long_stored = messages_of(store, long_chat);
    CHECK(long_stored.size() == 2);
    if (long_stored.size() == 2) {
        CHECK(utf8_count(long_stored[1].get_str("thought")) == cap);
        CHECK(long_stored[1].get_str("thought").size() == cap - 10 + 20);
        CHECK(long_stored[1].get_str("text") == "Done thinking.");
    }
}

// A model on this PC, a Console agent and an introduction ignore both switches (they have no such options). A message
// that does not write them as true or false is refused, and nothing of it is saved.
static void check_think_and_search_unavailable(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    const char* both_on = "{\"text\": \"Hi\", \"think\": true, \"search\": true}";

    const Turn local = start_only(store, active, kNoKey, kLocalReady, make_chat(store, bot, "local:qwen3:4b"),
                                  body_of(both_on), options);
    CHECK(local.local && !local.think && !local.search);
    CHECK(local.request.find("thinking") == nullptr && local.request.find("output_config") == nullptr);
    CHECK(local.request.find("tools") == nullptr);

    const std::string console_bot = make_bot(store);
    store.update_bot(console_bot, [](Json& saved) {
        Json console = Json::object();
        console.set("on", true);
        console.set("agentId", "agent_abc");
        console.set("environmentId", "env_abc");
        console.set("agentName", "Lightning");
        saved.set("consoleAgent", console);
    });
    const Turn console =
        start_only(store, active, kWithKey, kLocalReady, make_chat(store, console_bot), body_of(both_on), options);
    CHECK(console.console && !console.think && !console.search);
    CHECK(console.request.find("thinking") == nullptr && console.request.find("tools") == nullptr);

    const Turn intro = start_only(store, active, kWithKey, kLocalReady, make_chat(store, bot),
                                  body_of("{\"intro\": true, \"think\": true, \"search\": true}"), options);
    CHECK(intro.intro && !intro.think && !intro.search);
    CHECK(intro.request.find("thinking") == nullptr && intro.request.find("tools") == nullptr);

    const std::string chat = make_chat(store, bot);
    const Refusal bad_think = refusal_of(store, active, kWithKey, kLocalReady, chat,
                                         body_of("{\"text\": \"hi\", \"think\": \"yes\"}"), options);
    CHECK(bad_think.status == 400 && bad_think.message == "Think must be true or false.");
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"hi\", \"think\": 1}"),
                     options).message == "Think must be true or false.");
    const Refusal bad_search = refusal_of(store, active, kWithKey, kLocalReady, chat,
                                          body_of("{\"text\": \"hi\", \"search\": \"on\"}"), options);
    CHECK(bad_search.status == 400 && bad_search.message == "Search must be true or false.");
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat, body_of("{\"text\": \"hi\", \"search\": []}"),
                     options).status == 400);
    CHECK(messages_of(store, chat).empty());  // nothing was saved for a refused message
    CHECK(refusal_of(store, active, kWithKey, kLocalReady, chat,
                     body_of("{\"text\": \"hi\", \"think\": null, \"search\": null}"), options).status == 0);
}

// A team chat: the lead thinks and searches, and its teammate answers once without either (as before).
static void check_think_and_search_team(Store& store) {
    const std::string lead = store.create_bot("Lead", "aqua", "robot", config::kDefaultModel, false, true, Json())
                                 .get_str("id");
    const std::string ada = store.create_bot("Ada", "blue", "book", config::kDefaultModel, false, true, Json())
                                .get_str("id");
    const std::string team = store.create_team("Crew", {lead, ada}).get_str("id");
    const std::string chat = store.create_chat(lead, config::kDefaultModel, team).get_str("id");
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    TurnOptions options = options_for(clock, notifier);

    Reports reports;
    reports.act = [](int number, const Reports::Say& say, Usage& usage) {
        if (number == 0) {
            if (usage.on_thought) usage.on_thought("Ask Ada.");
            say("Asking.\n<tool>\nname: hand_off\nto: Ada\n---\nCheck the sums\n</tool>\n");
        } else if (number == 1) {
            say("The sums are right.");  // Ada: her request has no way to report thoughts or searches
        } else {
            if (usage.on_thought) usage.on_thought("Ada agrees.");
            say("Ada says the sums are right.");
        }
    };
    options.claude_stream = reporting(reports);
    const Streamer stream = reporting(reports);
    const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                 body_of("{\"text\": \"Check it\", \"think\": true, \"search\": true}"), options);
    CHECK(turn.think && turn.search);
    const std::vector<Json> events = run_collect(store, active, stream, turn, options);
    CHECK(reports.calls == 3);
    CHECK(of_kind(events, "handoff").size() == 1);
    CHECK(reports.requests.size() == 3);
    if (reports.requests.size() == 3) {
        CHECK(reports.requests[0].find("thinking") != nullptr && reports.requests[0].at("tools").size() == 1);
        CHECK(reports.requests[1].find("thinking") == nullptr && reports.requests[1].find("tools") == nullptr);
        CHECK(reports.requests[1].find("output_config") == nullptr);
        CHECK(reports.requests[2].find("thinking") != nullptr && reports.requests[2].at("tools").size() == 1);
        CHECK(reports.thought_hook[0] && !reports.thought_hook[1] && reports.thought_hook[2]);
        CHECK(reports.search_hook[0] && !reports.search_hook[1] && reports.search_hook[2]);
    }
    CHECK(of_kind(events, "thought").size() == 2);
    CHECK(of_kind(events, "done").size() == 1);
}

// A team chat for the checks below: a lead on Claude, and a teammate for each (name, model) pair. Returns the chat's
// id.
static std::string make_team_chat(Store& store, const std::vector<std::pair<std::string, std::string>>& mates,
                                  const std::string& lead_model = config::kDefaultModel) {
    std::vector<std::string> members;
    members.push_back(store.create_bot("Lead", "aqua", "robot", lead_model, false, true, Json()).get_str("id"));
    for (const auto& mate : mates) {
        members.push_back(store.create_bot(mate.first, "blue", "book", mate.second, false, true, Json()).get_str("id"));
    }
    const std::string team = store.create_team("Crew", members).get_str("id");
    return store.create_chat(members[0], lead_model, team).get_str("id");
}

// A teammate's hand-off, one block, as the lead writes it.
static std::string hand_off_block(const std::string& to, const std::string& task) {
    return "<tool>\nname: hand_off\nto: " + to + "\n---\n" + task + "\n</tool>\n";
}

// What the board kept: a task's name and status, in the order of the chat's task list.
static std::vector<std::string> board_of(Store& store, const std::string& chat) {
    std::vector<std::string> board;
    const Json saved = store.get_chat(chat);
    const Json* tasks = saved.find("tasks");
    if (!tasks) return board;
    for (const Json& task : tasks->items()) board.push_back(task.get_str("name") + ":" + task.get_str("status"));
    return board;
}

// An event sink that fails while a teammate works must not leave the task "working" on the board, and must not end the
// reply: the task is settled as failed, the lead is told so (as it is for any other failure), and the reply finishes.
// When only the news of an answer fails, the answer is already saved, so the task stays done and the lead has it.
static void check_team_event_failures(Store& store) {
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const std::string failed_words = "could not answer: The teammate could not finish this task.";

    // The page fails the moment the teammate's task begins: its model is never asked. It makes no difference what the
    // page threw: an exception, or a thing that is not one (the second time round, a plain number).
    for (const bool plain_number : {false, true}) {
        const std::string chat = make_team_chat(store, {{"Ada", config::kDefaultModel}});
        Reports reports;
        reports.act = [](int number, const Reports::Say& say, Usage&) {
            say(number == 0 ? "Asking.\n" + hand_off_block("Ada", "Check the sums") : "I did it myself.");
        };
        TurnOptions options = options_for(clock, notifier);
        options.claude_stream = reporting(reports);
        const Streamer stream = reporting(reports);
        const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                     body_of("{\"text\": \"Check it\"}"), options);
        std::vector<Json> events;
        bool thrown = false;
        run_turn(store, active, stream, turn, options, [&](const Json& event) -> bool {
            if (!thrown && event.get_str("t") == "task" && event.at("task").get_str("status") == "working") {
                thrown = true;
                if (plain_number) throw 42;
                throw std::runtime_error("the page went away");
            }
            events.push_back(event);
            return true;
        });
        CHECK(thrown);
        CHECK(reports.calls == 2);  // the lead twice; Ada's model was never asked
        CHECK(board_of(store, chat) == std::vector<std::string>({"Ada:failed"}));
        const Json record = store.get_chat(chat).at("tasks").items()[0];
        CHECK(record.get_str("note") == "The teammate could not finish this task.");
        CHECK(!record.get_str("finished").empty());
        // The page hears of the failed record, not of a working one.
        const std::vector<Json> told = of_kind(events, "task");
        CHECK(told.size() == 1 && told[0].at("task").get_str("status") == "failed");
        CHECK(of_kind(events, "handoff").empty());
        const std::vector<Json> tools = of_kind(events, "tool");
        CHECK(tools.size() == 1 && tools[0].get_str("name") == "hand_off" && !tools[0].at("ok").boolean());
        CHECK(reports.requests.back().dump().find("Ada " + failed_words) != std::string::npos);
        CHECK(of_kind(events, "done").size() == 1);
    }

    // The page fails on the news of the answer: the answer is saved and the task is done, and the lead gets the answer.
    {
        const std::string chat = make_team_chat(store, {{"Ada", config::kDefaultModel}});
        Reports reports;
        reports.act = [](int number, const Reports::Say& say, Usage&) {
            if (number == 0) say("Asking.\n" + hand_off_block("Ada", "Check the sums"));
            else if (number == 1) say("The sums are right.");  // Ada
            else say("Ada says the sums are right.");
        };
        TurnOptions options = options_for(clock, notifier);
        options.claude_stream = reporting(reports);
        const Streamer stream = reporting(reports);
        const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                     body_of("{\"text\": \"Check it\"}"), options);
        std::vector<Json> events;
        bool thrown = false;
        run_turn(store, active, stream, turn, options, [&](const Json& event) -> bool {
            if (!thrown && event.get_str("t") == "handoff") {
                thrown = true;
                throw std::runtime_error("the page went away");
            }
            events.push_back(event);
            return true;
        });
        CHECK(thrown);
        CHECK(reports.calls == 3);
        CHECK(board_of(store, chat) == std::vector<std::string>({"Ada:done"}));
        int saved_answers = 0;
        for (const Json& message : messages_of(store, chat)) {
            if (message.get_str("from_name") == "Ada" && message.get_str("text") == "The sums are right.") {
                ++saved_answers;
            }
        }
        CHECK(saved_answers == 1);
        CHECK(of_kind(events, "handoff").empty());  // the page never heard of it, but the lead did
        const std::vector<Json> tools = of_kind(events, "tool");
        CHECK(tools.size() == 1 && tools[0].at("ok").boolean());
        CHECK(reports.requests.back().dump().find("Ada answered:\\nThe sums are right.\\nThis was task 1.") !=
              std::string::npos);
        CHECK(of_kind(events, "done").size() == 1);
    }

    // Two teammates at the same time, the second on its own thread: only the second one's page fails. The first is
    // done, the second is failed, and the lead reads both results in block order.
    {
        const std::string chat =
            make_team_chat(store, {{"Ada", config::kDefaultModel}, {"Ben", config::kDefaultModel}});
        Reports reports;
        reports.act = [](int number, const Reports::Say& say, Usage&) {
            if (number == 0) {
                say("Asking both.\n" + hand_off_block("Ada", "Check the sums") +
                    hand_off_block("Ben", "Check the dates"));
            } else if (number == 1) {
                say("The sums are right.");  // Ada: Ben's model is never asked
            } else {
                say("Ada's part is in.");
            }
        };
        TurnOptions options = options_for(clock, notifier);
        options.claude_stream = reporting(reports);
        const Streamer stream = reporting(reports);
        const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                     body_of("{\"text\": \"Check both\"}"), options);
        std::vector<Json> events;
        bool thrown = false;
        run_turn(store, active, stream, turn, options, [&](const Json& event) -> bool {
            if (!thrown && event.get_str("t") == "task" && event.at("task").get_str("name") == "Ben" &&
                event.at("task").get_str("status") == "working") {
                thrown = true;
                throw std::runtime_error("the page went away");
            }
            events.push_back(event);
            return true;
        });
        CHECK(thrown);
        CHECK(reports.calls == 3);
        CHECK(board_of(store, chat) == std::vector<std::string>({"Ada:done", "Ben:failed"}));
        const std::vector<Json> tools = of_kind(events, "tool");
        CHECK(tools.size() == 2 && tools[0].at("ok").boolean() && !tools[1].at("ok").boolean());
        const std::string told = reports.requests.back().dump();
        CHECK(told.find("Ada answered:\\nThe sums are right.\\nThis was task 1.") != std::string::npos);
        CHECK(told.find("Ben " + failed_words) != std::string::npos);
        CHECK(told.find("Ada answered") < told.find("Ben could not answer"));
        CHECK(of_kind(events, "done").size() == 1);
    }
}

// A teammate on Claude needs the saved key. A lead on Claude lends its own, but a lead on a model on this PC has none,
// so each teammate reads the key for itself. A key that is not saved, or cannot be read, fails that task alone, in
// words the person can act on, and the lead is told so. Whatever the key reader throws, even a thing that is not an
// exception, one teammate's failure does not end the reply or stop the program, and the teammate beside it finishes.
static void check_team_key_failures(Store& store) {
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const std::string local = "local:qwen3:4b";

    struct Case {
        std::function<std::optional<std::string>()> get_key;
        std::string words;
    };
    const std::vector<Case> cases = {
        {[] { return std::optional<std::string>(); }, "Add your API key in Settings first."},
        {[]() -> std::optional<std::string> { throw std::runtime_error("the store is locked"); },
         "The saved key could not be read on this PC. Save it again."},
    };
    for (const Case& one : cases) {
        const std::string chat = make_team_chat(store, {{"Ada", config::kDefaultModel}}, local);
        Reports reports;
        reports.act = [](int number, const Reports::Say& say, Usage&) {
            say(number == 0 ? "Asking.\n" + hand_off_block("Ada", "Check the sums") : "I did it myself.");
        };
        TurnOptions options = options_for(clock, notifier);
        options.claude_stream = reporting(reports);
        options.get_key = one.get_key;
        const Streamer stream = reporting(reports);
        const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                     body_of("{\"text\": \"Check it\"}"), options);
        const std::vector<Json> events = run_collect(store, active, stream, turn, options);
        CHECK(reports.calls == 2);  // the lead twice; Ada's model was never asked
        CHECK(board_of(store, chat).empty());  // the task never got as far as a record
        CHECK(reports.requests.back().dump().find("Ada could not answer: " + one.words) != std::string::npos);
        const std::vector<Json> tools = of_kind(events, "tool");
        CHECK(tools.size() == 1 && tools[0].get_str("name") == "hand_off" && !tools[0].at("ok").boolean());
        CHECK(of_kind(events, "handoff").empty() && of_kind(events, "done").size() == 1);
    }

    // Two teammates at the same time, the second reading the key on its own thread, where the reader throws a plain
    // number: the first answers, the second is a failed task, the lead reads both in block order, the reply finishes.
    {
        const std::string chat =
            make_team_chat(store, {{"Ada", config::kDefaultModel}, {"Ben", config::kDefaultModel}}, local);
        Reports reports;
        reports.act = [](int number, const Reports::Say& say, Usage&) {
            if (number == 0) {
                say("Asking both.\n" + hand_off_block("Ada", "Check the sums") +
                    hand_off_block("Ben", "Check the dates"));
            } else if (number == 1) {
                say("The sums are right.");  // Ada: Ben's model is never asked
            } else {
                say("Ada's part is in.");
            }
        };
        std::atomic<int> reads{0};
        TurnOptions options = options_for(clock, notifier);
        options.claude_stream = reporting(reports);
        options.get_key = [&reads]() -> std::optional<std::string> {
            if (++reads == 2) throw 42;
            return std::string("sk-test");
        };
        const Streamer stream = reporting(reports);
        const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                     body_of("{\"text\": \"Check both\"}"), options);
        const std::vector<Json> events = run_collect(store, active, stream, turn, options);
        CHECK(reads == 2 && reports.calls == 3);
        CHECK(board_of(store, chat) == std::vector<std::string>({"Ada:done"}));
        const std::string told = reports.requests.back().dump();
        CHECK(told.find("Ada answered:\\nThe sums are right.\\nThis was task 1.") != std::string::npos);
        CHECK(told.find("Ben could not answer: The teammate could not finish this task.") != std::string::npos);
        CHECK(told.find("Ada answered") < told.find("Ben could not answer"));
        const std::vector<Json> tools = of_kind(events, "tool");
        CHECK(tools.size() == 2 && tools[0].at("ok").boolean() && !tools[1].at("ok").boolean());
        CHECK(of_kind(events, "handoff").size() == 1 && of_kind(events, "done").size() == 1);
    }
}

// Teammates on a model on this PC take turns, because that model answers one request at a time; Stop ends the wait of
// the ones that have not had their turn. (Teammates on Claude work at the same time: the API tests show that.)
static void check_team_local_turns(Store& store) {
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const std::string local = "local:qwen3:4b";

    // Two local teammates in one message: never two requests at the model at once, and both answer.
    {
        const std::string chat = make_team_chat(store, {{"Ada", local}, {"Ben", local}});
        Reports reports;
        reports.act = [](int number, const Reports::Say& say, Usage&) {
            say(number == 0 ? "Asking both.\n" + hand_off_block("Ada", "Check the sums") +
                                  hand_off_block("Ben", "Check the dates")
                            : "Both parts are in.");
        };
        std::atomic<int> inside{0};
        std::atomic<int> most{0};
        std::atomic<int> asked{0};
        TurnOptions options = options_for(clock, notifier);
        options.local_stream = [&](const std::string&, const Json& request, const Reports::Say& on_text,
                                   const std::function<bool()>&, Usage& usage) -> std::optional<UpstreamError> {
            const int now = ++inside;
            int seen = most.load();
            while (now > seen && !most.compare_exchange_weak(seen, now)) {
            }
            ++asked;
            // Long enough for the other teammate to try to start while this one is at the model.
            std::this_thread::sleep_for(std::chrono::milliseconds(150));
            // Only the message tells which task this is: the instructions list the other tasks on the board too.
            const bool dates = request.at("messages").dump().find("Check the dates") != std::string::npos;
            on_text(dates ? "The dates are fine." : "The sums are right.");
            usage.stop_reason = "end_turn";
            --inside;
            return std::nullopt;
        };
        const Streamer stream = reporting(reports);
        const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                     body_of("{\"text\": \"Check both\"}"), options);
        const std::vector<Json> events = run_collect(store, active, stream, turn, options);
        CHECK(asked == 2 && most == 1);
        CHECK(board_of(store, chat) == std::vector<std::string>({"Ada:done", "Ben:done"}));
        const std::string told = reports.requests.back().dump();
        CHECK(told.find("Ada answered:\\nThe sums are right.\\nThis was task 1.") != std::string::npos);
        CHECK(told.find("Ben answered:\\nThe dates are fine.\\nThis was task 2.") != std::string::npos);
        CHECK(of_kind(events, "handoff").size() == 2 && of_kind(events, "done").size() == 1);
    }

    // Stop while the first one is at the model: the other has made its record and is waiting for its turn. Both end
    // stopped, the model is asked once, and the lead gets no second message.
    {
        const std::string chat = make_team_chat(store, {{"Ada", local}, {"Ben", local}});
        Reports reports;
        reports.act = [](int, const Reports::Say& say, Usage&) {
            say("Asking both.\n" + hand_off_block("Ada", "Check the sums") + hand_off_block("Ben", "Check the dates"));
        };
        CancelFlag cancel;
        std::atomic<int> asked{0};
        TurnOptions options = options_for(clock, notifier);
        options.local_stream = [&](const std::string&, const Json&, const Reports::Say&,
                                   const std::function<bool()>& cancelled, Usage&) -> std::optional<UpstreamError> {
            ++asked;
            // Both records are on the board before Stop comes, so the second teammate is at its wait.
            for (int waited = 0; waited < 5000 && board_of(store, chat).size() < 2; ++waited) {
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            cancel->store(true);
            while (!cancelled()) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            return std::nullopt;
        };
        const Streamer stream = reporting(reports);
        const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                     body_of("{\"text\": \"Check both\"}"), options);
        cancel = turn.cancel;
        const std::vector<Json> events = run_collect(store, active, stream, turn, options);
        CHECK(asked == 1);
        CHECK(board_of(store, chat) == std::vector<std::string>({"Ada:stopped", "Ben:stopped"}));
        CHECK(of_kind(events, "handoff").empty());
        CHECK(reports.calls == 1);
        CHECK(!events.empty() && events.back().get_str("t") == "stopped");
    }
}

// Thinking over several passes and in odd moments: each pass of a tool run or a timed run keeps its own thoughts and
// their time, Stop keeps what was thought so far, and the thinking is shown but never remembered (it is not sent back to
// the bot, and Regenerate takes it away with the reply).
static void check_think_in_runs(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);

    // A tool run: two passes, two sets of thoughts, and Think stays on for the second request
    Reports tooling;
    tooling.act = [](int number, const Reports::Say& say, Usage& usage) {
        if (number == 0) {
            if (usage.on_thought) usage.on_thought("First thoughts.");
            say("Checking.\n<tool>\ncalc\n2+2\n</tool>\n");
        } else {
            if (usage.on_thought) usage.on_thought("Second thoughts.");
            say("It is 4.");
        }
    };
    const Streamer tool_stream = reporting(tooling);
    const std::string tool_chat = make_chat(store, bot);
    const Turn tool_turn = start_turn(store, active, kWithKey, kLocalReady, "", tool_chat,
                                      body_of("{\"text\": \"What is 2+2?\", \"think\": true}"), options);
    const std::vector<Json> tool_events = run_collect(store, active, tool_stream, tool_turn, options);
    CHECK(tooling.calls == 2);
    CHECK(of_kind(tool_events, "thought").size() == 2);
    CHECK(tooling.requests.size() == 2 && tooling.requests[1].at("thinking").get_str("display") == "summarized");
    const std::vector<Json> tool_stored = messages_of(store, tool_chat);
    CHECK(tool_stored.size() == 4);
    if (tool_stored.size() == 4) {
        CHECK(tool_stored[1].get_str("thought") == "First thoughts.");
        CHECK(tool_stored[3].get_str("thought") == "Second thoughts.");
        CHECK(tool_stored[2].find("thought") == nullptr);
    }

    // A timed run: the clock moves 20 s inside each thinking spell, so each of the 3 passes thought for exactly 20000 ms
    clock = 1000;
    Reports timed;
    timed.act = [&clock](int number, const Reports::Say& say, Usage& usage) {
        if (usage.on_thought) usage.on_thought("Pass " + std::to_string(number + 1) + " thinking.");
        clock += 20000;
        say("Part " + std::to_string(number + 1) + ".");
    };
    const Streamer timed_stream = reporting(timed);
    const std::string timed_chat = make_chat(store, bot);
    const Turn timed_turn =
        start_turn(store, active, kWithKey, kLocalReady, "", timed_chat,
                   body_of("{\"text\": \"Long job\", \"work\": {\"minutes\": 1}, \"think\": true}"), options);
    run_collect(store, active, timed_stream, timed_turn, options);
    CHECK(timed.calls == 3);
    const std::vector<Json> timed_stored = messages_of(store, timed_chat);
    CHECK(timed_stored.size() == 6);
    if (timed_stored.size() == 6) {
        for (const size_t at : {1, 3, 5}) {
            const std::string number = std::to_string(at / 2 + 1);
            CHECK(timed_stored[at].get_str("thought") == "Pass " + number + " thinking.");
            CHECK(timed_stored[at].at("thoughtMs").integer(-1) == 20000);
        }
    }

    // Stop comes while the bot is still thinking: what was thought so far stays on the stopped reply, with the time until
    // Stop (the event sink moves the clock, so the number is exact). This stream keeps nothing of the test's.
    clock = 1000;
    const std::string stop_chat = make_chat(store, bot);
    const Turn halted = start_turn(store, active, kWithKey, kLocalReady, "", stop_chat,
                                   body_of("{\"text\": \"Stop while thinking\", \"think\": true}"), options);
    const Streamer thinker = [](const std::string&, const Json&, const std::function<bool(const std::string&)>&,
                                const std::function<bool()>& cancelled, Usage& usage) -> std::optional<UpstreamError> {
        if (usage.on_thought) usage.on_thought("Hmm. ");
        for (int waited = 0; waited < 5000 && !cancelled(); ++waited) {
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        return std::nullopt;
    };
    std::vector<Json> stop_events;
    run_turn(store, active, thinker, halted, options, [&](const Json& event) {
        stop_events.push_back(event);
        if (event.get_str("t") == "thought") {
            clock += 4000;
            halted.cancel->store(true);
        }
        return true;
    });
    CHECK(of_kind(stop_events, "stopped").size() == 1);
    CHECK(of_kind(stop_events, "thought").size() == 1);
    const std::vector<Json> stop_stored = messages_of(store, stop_chat);
    CHECK(stop_stored.size() == 2);
    if (stop_stored.size() == 2) {
        CHECK(stop_stored[1].at("stopped").boolean());
        CHECK(stop_stored[1].get_str("thought") == "Hmm. ");
        CHECK(stop_stored[1].at("thoughtMs").integer(-1) == 4000);
        CHECK(stop_stored[1].get_str("text").empty());
    }

    // Shown, not remembered: the next requests never carry a thought, and Regenerate removes it with the reply
    clock = 1000;
    Reports memory;
    memory.act = [](int number, const Reports::Say& say, Usage& usage) {
        if (usage.on_thought) usage.on_thought(std::string("SECRET-THOUGHT-") + static_cast<char>('A' + number));
        say("Answer " + std::to_string(number + 1) + ".");
    };
    const Streamer memory_stream = reporting(memory);
    const std::string memory_chat = make_chat(store, bot);
    for (const char* text : {"{\"text\": \"First\", \"think\": true}", "{\"text\": \"Second\", \"think\": true}"}) {
        const Turn each = start_turn(store, active, kWithKey, kLocalReady, "", memory_chat, body_of(text), options);
        run_collect(store, active, memory_stream, each, options);
    }
    CHECK(memory.requests.size() == 2);
    if (memory.requests.size() == 2) {
        CHECK(memory.requests[1].dump().find("SECRET-THOUGHT") == std::string::npos);
        CHECK(memory.requests[1].dump().find("Answer 1.") != std::string::npos);
    }
    const Turn again = start_turn(store, active, kWithKey, kLocalReady, "", memory_chat,
                                  body_of("{\"regenerate\": true, \"think\": true}"), options);
    CHECK(messages_of(store, memory_chat).size() == 3);  // the second answer, with its thought, is gone
    run_collect(store, active, memory_stream, again, options);
    CHECK(memory.requests.size() == 3);
    if (memory.requests.size() == 3) CHECK(memory.requests[2].dump().find("SECRET-THOUGHT") == std::string::npos);
    const std::vector<Json> memory_stored = messages_of(store, memory_chat);
    CHECK(memory_stored.size() == 4);
    if (memory_stored.size() == 4) {
        CHECK(memory_stored[1].get_str("thought") == "SECRET-THOUGHT-A");
        CHECK(memory_stored[3].get_str("thought") == "SECRET-THOUGHT-C");
    }
}

// Claude's usage limit: when a model on this PC carries on, the page is told before the first word, and the saved reply
// keeps which model wrote it and which limit it was. A reply Claude wrote has no such note, and a reply that was a local
// model's from the start is not given the way to report one.
static void check_fallback_note(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    std::vector<bool> hook_given;
    Reports reports;
    reports.act = [&hook_given](int number, const Reports::Say& say, Usage& usage) {
        hook_given.push_back(static_cast<bool>(usage.on_fallback));
        if (number == 0 && usage.on_fallback) usage.on_fallback("qwen3:4b", "credits");
        say(number == 0 ? "From the model on this PC." : "From Claude.");
    };
    const Streamer stream = reporting(reports);

    const std::string chat = make_chat(store, bot);
    const Turn first = start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"hello\"}"), options);
    const std::vector<Json> events = run_collect(store, active, stream, first, options);
    const std::vector<Json> notes = of_kind(events, "fallback");
    CHECK(notes.size() == 1);
    if (notes.size() == 1) {
        CHECK(notes[0].get_str("model") == "qwen3:4b" && notes[0].get_str("why") == "credits");
    }
    CHECK(first_of(events, "fallback") >= 0 && first_of(events, "fallback") < first_of(events, "delta"));
    CHECK(spoken(events) == "From the model on this PC.");
    CHECK(of_kind(events, "done").size() == 1 && of_kind(events, "error").empty());
    std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 2);
    if (stored.size() == 2) {
        const Json* fell = stored[1].find("fellBack");
        CHECK(fell != nullptr);
        if (fell) CHECK(fell->get_str("model") == "qwen3:4b" && fell->get_str("why") == "credits");
        CHECK(stored[1].get_str("text") == "From the model on this PC.");
    }

    // The next reply is Claude's: no note, and none saved.
    const Turn second = start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"again\"}"), options);
    const std::vector<Json> again = run_collect(store, active, stream, second, options);
    CHECK(of_kind(again, "fallback").empty());
    CHECK(spoken(again) == "From Claude.");
    stored = messages_of(store, chat);
    CHECK(stored.size() == 4);
    if (stored.size() == 4) CHECK(stored[3].find("fellBack") == nullptr);

    // A reply that a local model was chosen for has nothing to fall back from.
    const std::string local_chat = make_chat(store, bot, "local:qwen3:4b");
    const Turn local = start_turn(store, active, kNoKey, kLocalReady, "", local_chat, body_of("{\"text\": \"hi\"}"), options);
    CHECK(local.local);
    const std::vector<Json> local_events = run_collect(store, active, stream, local, options);
    CHECK(of_kind(local_events, "fallback").empty());
    CHECK(hook_given.size() == 3 && hook_given[0] && hook_given[1] && !hook_given[2]);
    const std::vector<Json> local_stored = messages_of(store, local_chat);
    CHECK(local_stored.size() == 2);
    if (local_stored.size() == 2) CHECK(local_stored[1].find("fellBack") == nullptr);
}

// ---- reading web pages (read_page)

namespace {

// A stand-in for the web: pages by address, and every address that was really fetched.
struct EngineSite {
    std::map<std::string, WebFetch> pages;
    std::vector<std::string> asked;

    void html(const std::string& url, const std::string& body) {
        WebFetch page;
        page.ok = true;
        page.status = 200;
        page.final_url = url;
        page.content_type = "text/html";
        page.body = body;
        pages[url] = page;
    }
    WebFetchFn fn() {
        return [this](const std::string& url, const WebPolicy&, const std::atomic<bool>*) {
            asked.push_back(url);
            WebFetch missing;
            missing.problem = "That page was not found (error 404).";
            WebAddress address;
            std::string problem;
            if (!parse_web_address(url, address, problem)) return missing;
            const auto it = pages.find(address_text(address));
            return it == pages.end() ? missing : it->second;
        };
    }
};

}  // namespace

// One reply that reads a page: the bot says what it will do, asks for a page, and answers once the page came back.
static std::function<void(int, const Reports::Say&, Usage&)> reads_then_answers(const std::string& block) {
    return [block](int pass, const Reports::Say& say, Usage&) {
        if (pass == 0) {
            say("Let me read it.\n<tool>\n" + block + "\n</tool>\n");
        } else {
            say("Done reading.");
        }
    };
}

static void check_web_pages(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    EngineSite site;
    site.html("https://example.com/", "<title>Home</title><h1>Welcome</h1><p>See <a href='/docs'>the docs</a>.</p>");
    site.html("https://example.com/docs", "<title>Docs</title><p>All about the docs.</p>");
    site.html("https://news.example/story", "<title>The story</title><p>The home team won 3 to 1.</p>");
    std::string big;
    for (int i = 0; i < 60; ++i) {
        big += "<p>Paragraph number " + std::to_string(i) +
               " has some filler words to take up room in the page so it is long enough to split. " +
               std::string(60, 'z') + "</p>";
    }
    site.html("https://example.com/big", "<title>Big</title>" + big);
    TurnOptions options = options_for(clock, notifier);
    options.web_fetch = site.fn();

    // The person writes an address and the bot reads it: the chip says which page, the page's words go to the bot in the
    // next pass, and the addresses the page showed are saved with those words.
    Reports reports;
    reports.act = reads_then_answers("read_page\nhttps://example.com/");
    Streamer stream = reporting(reports);
    const std::string chat = make_chat(store, bot);
    const Turn turn = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                 body_of("{\"text\": \"What is on https://example.com/ ?\"}"), options);
    CHECK(turn.tools_on);
    std::vector<Json> events = run_collect(store, active, stream, turn, options);
    CHECK(reports.calls == 2);
    CHECK(has_part(reports.requests[0].get_str("system"), "- read_page: open a web page and read it as plain text."));
    CHECK(!has_part(reports.requests[0].get_str("system"), "Web work:"));  // no search, so no web rules
    std::vector<Json> tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) {
        CHECK(tools[0].get_str("name") == "read_page" && tools[0].at("ok").boolean());
        CHECK(tools[0].get_str("label") == "read_page example.com" && tools[0].get_str("summary") == "Read example.com");
        CHECK(tools[0].get_str("url") == "https://example.com/" && tools[0].get_str("title") == "Home");
    }
    std::vector<Json> stored = messages_of(store, chat);
    CHECK(stored.size() == 4);
    if (stored.size() == 4) {
        const Json& chips = stored[1].at("tools");
        CHECK(chips.size() == 1);
        if (chips.size() == 1) {
            const Json& chip = chips.items()[0];
            CHECK(chip.get_str("name") == "read_page" && chip.at("ok").boolean());
            CHECK(chip.get_str("label") == "read_page example.com" && chip.get_str("summary") == "Read example.com");
            CHECK(chip.get_str("url") == "https://example.com/" && chip.get_str("title") == "Home");
        }
        const Json& hidden = stored[2];
        CHECK(hidden.at("hidden").boolean() && hidden.get_str("kind") == "tools");
        CHECK(has_part(hidden.get_str("text"), "[1] read_page example.com: ok\nPage: Home\nAddress: https://example.com/\n"));
        CHECK(has_part(hidden.get_str("text"), "See the docs [link 1]."));
        // What the page showed is saved with the reply that read it (so every way a run can end keeps it), not with the
        // hidden message that carries the page's words on.
        const Json& seen = stored[1].at("seen");
        CHECK(seen.size() == 2);
        if (seen.size() == 2) {
            CHECK(seen.items()[0].str() == "https://example.com/");
            CHECK(seen.items()[1].str() == "https://example.com/docs");
        }
        CHECK(hidden.find("seen") == nullptr);
        CHECK(stored[0].find("seen") == nullptr && stored[3].find("seen") == nullptr);
    }
    CHECK(site.asked.size() == 1);

    // A later reply in the same chat may open what that page showed (the docs address), but link numbers belong to one
    // reply: "link 1" now names nothing.
    Reports later;
    later.act = reads_then_answers("name: read_page\nurl: https://example.com/docs");
    stream = reporting(later);
    const Turn second = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                   body_of("{\"text\": \"And the docs page?\"}"), options);
    events = run_collect(store, active, stream, second, options);
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) {
        CHECK(tools[0].at("ok").boolean() && tools[0].get_str("url") == "https://example.com/docs");
        CHECK(tools[0].get_str("title") == "Docs" && tools[0].get_str("label") == "read_page example.com/docs");
    }
    CHECK(site.asked.size() == 2 && site.asked[1] == "https://example.com/docs");
    Reports numbers;
    numbers.act = reads_then_answers("name: read_page\nlink: 1");
    stream = reporting(numbers);
    const Turn third = start_turn(store, active, kWithKey, kLocalReady, "", chat,
                                  body_of("{\"text\": \"Open link 1 again\"}"), options);
    events = run_collect(store, active, stream, third, options);
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) {
        CHECK(!tools[0].at("ok").boolean() && tools[0].find("url") == nullptr);
        CHECK(has_part(tools[0].get_str("summary"), "No page has been read yet, so there are no link numbers"));
        CHECK(tools[0].get_str("label") == "read_page link 1");
    }
    CHECK(site.asked.size() == 2);

    // An address nobody showed the bot is turned down before anything is fetched, and nothing is saved as seen.
    const std::string loose_chat = make_chat(store, bot);
    Reports loose;
    loose.act = reads_then_answers("read_page\nhttps://evil.example/steal?data=1");
    stream = reporting(loose);
    const Turn refused = start_turn(store, active, kWithKey, kLocalReady, "", loose_chat,
                                    body_of("{\"text\": \"Hello\"}"), options);
    events = run_collect(store, active, stream, refused, options);
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) {
        CHECK(!tools[0].at("ok").boolean() && tools[0].find("url") == nullptr && tools[0].find("title") == nullptr);
        CHECK(has_part(tools[0].get_str("summary"), "was not given by the person, found by a search or shown on a page you read"));
        CHECK(!has_part(tools[0].get_str("summary"), "evil.example"));
    }
    stored = messages_of(store, loose_chat);
    CHECK(stored.size() == 4);
    if (stored.size() == 4) CHECK(stored[1].find("seen") == nullptr && stored[2].find("seen") == nullptr);
    CHECK(site.asked.size() == 2);

    // A page a search found may be opened in the same reply, and the web rules then teach the pages form.
    const std::string search_chat = make_chat(store, bot);
    Reports found;
    found.act = [](int pass, const Reports::Say& say, Usage& usage) {
        if (pass != 0) {
            say("The home team won.");
            return;
        }
        say("Let me look.\n");
        if (usage.on_search) usage.on_search("who won the match");
        if (usage.on_sources) usage.on_sources(std::vector<Source>{page("https://news.example/story", "The story")});
        say("<tool>\nread_page\nhttps://news.example/story\n</tool>\n");
    };
    stream = reporting(found);
    const Turn searching = start_turn(store, active, kWithKey, kLocalReady, "", search_chat,
                                      body_of("{\"text\": \"Who won?\", \"search\": true}"), options);
    CHECK(searching.search && searching.tools_on);
    events = run_collect(store, active, stream, searching, options);
    CHECK(found.calls == 2);
    CHECK(has_part(found.requests[0].get_str("system"), web_instructions(true)));
    CHECK(!has_part(found.requests[0].get_str("system"), web_instructions(false)));
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) {
        CHECK(tools[0].at("ok").boolean() && tools[0].get_str("url") == "https://news.example/story");
        CHECK(tools[0].get_str("title") == "The story" && tools[0].get_str("summary") == "Read news.example/story");
    }
    CHECK(site.asked.size() == 3 && site.asked[2] == "https://news.example/story");

    // The Web switch off in Settings: the bot is not told about the tool, and a block for it is turned down.
    TurnOptions off = options_for(clock, notifier);
    off.tools.web = false;
    off.web_fetch = site.fn();
    const std::string off_chat = make_chat(store, bot);
    Reports off_reports;
    off_reports.act = reads_then_answers("read_page\nhttps://example.com/");
    stream = reporting(off_reports);
    const Turn switched_off = start_turn(store, active, kWithKey, kLocalReady, "", off_chat,
                                         body_of("{\"text\": \"Read https://example.com/\"}"), off);
    CHECK(switched_off.tools_on);
    events = run_collect(store, active, stream, switched_off, off);
    CHECK(!has_part(off_reports.requests[0].get_str("system"), "read_page"));
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) {
        CHECK(!tools[0].at("ok").boolean() && tools[0].get_str("summary") == "Reading web pages is off in Settings.");
        CHECK(tools[0].find("url") == nullptr);
    }
    CHECK(site.asked.size() == 3);
    // With the search on but the web switch off, the plain rules are sent (the bot cannot open what a search finds).
    Reports off_search;
    off_search.act = [](int, const Reports::Say& say, Usage&) { say("No pages for me."); };
    stream = reporting(off_search);
    const Turn off_searching = start_turn(store, active, kWithKey, kLocalReady, "", make_chat(store, bot),
                                          body_of("{\"text\": \"Who won?\", \"search\": true}"), off);
    run_collect(store, active, stream, off_searching, off);
    CHECK(has_part(off_search.requests[0].get_str("system"), web_instructions(false)));
    CHECK(!has_part(off_search.requests[0].get_str("system"), "read_page"));

    // A model on this PC reads smaller parts of a page than Claude does (the same page is two parts for Claude).
    const std::string local_chat = make_chat(store, bot, "local:qwen3:4b");
    Reports local;
    local.act = reads_then_answers("read_page\nhttps://example.com/big");
    stream = reporting(local);
    const Turn on_pc = start_turn(store, active, kNoKey, kLocalReady, "", local_chat,
                                  body_of("{\"text\": \"Read https://example.com/big\"}"), options);
    CHECK(on_pc.local && on_pc.tools_on);
    events = run_collect(store, active, stream, on_pc, options);
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) CHECK(tools[0].get_str("summary") == "Read example.com/big (part 1 of 4)");
    const std::string claude_chat = make_chat(store, bot);
    Reports claude;
    claude.act = reads_then_answers("read_page\nhttps://example.com/big");
    stream = reporting(claude);
    const Turn on_claude = start_turn(store, active, kWithKey, kLocalReady, "", claude_chat,
                                      body_of("{\"text\": \"Read https://example.com/big\"}"), options);
    events = run_collect(store, active, stream, on_claude, options);
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) CHECK(tools[0].get_str("summary") == "Read example.com/big (part 1 of 2)");

    // A reply that fell back to a model on this PC (Claude's usage limit) reads the pages after that smaller too.
    const std::string fell_chat = make_chat(store, bot);
    Reports fell;
    fell.act = [](int pass, const Reports::Say& say, Usage& usage) {
        if (pass != 0) {
            say("Done reading.");
            return;
        }
        if (usage.on_fallback) usage.on_fallback("qwen3:4b", "rate");
        say("Let me read it.\n<tool>\nread_page\nhttps://example.com/big\n</tool>\n");
    };
    stream = reporting(fell);
    const Turn limited = start_turn(store, active, kWithKey, kLocalReady, "", fell_chat,
                                    body_of("{\"text\": \"Read https://example.com/big\"}"), options);
    events = run_collect(store, active, stream, limited, options);
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) CHECK(tools[0].get_str("summary") == "Read example.com/big (part 1 of 4)");

    // A search can find more pages than the reply lists as sources (kMaxSources). The bot may still open any of the first
    // kMaxFoundUrls pages it found, listed or not, and no others.
    for (int i = 0; i < 120; ++i) {
        const std::string n = std::to_string(i);
        site.html("https://found.example/p" + n, "<title>Found " + n + "</title><p>Result number " + n + ".</p>");
    }
    const std::string crowded_chat = make_chat(store, bot);
    Reports crowd;
    crowd.act = [](int pass, const Reports::Say& say, Usage& usage) {
        if (pass != 0) {
            say("That is what I found.");
            return;
        }
        say("Let me look.\n");
        if (usage.on_search) usage.on_search("lots of pages");
        if (usage.on_sources) {
            std::vector<Source> results;
            for (int i = 0; i < 120; ++i) {
                const std::string n = std::to_string(i);
                results.push_back(Source{"https://found.example/p" + n, "Found " + n, false});
            }
            usage.on_sources(results);
        }
        say("<tool>\nread_page\nhttps://found.example/p99\n</tool>\n"
            "<tool>\nread_page\nhttps://found.example/p100\n</tool>\n"
            "<tool>\nread_page\nhttps://found.example/p11\n</tool>\n");
    };
    stream = reporting(crowd);
    const size_t asked_before = site.asked.size();
    const Turn crowded = start_turn(store, active, kWithKey, kLocalReady, "", crowded_chat,
                                    body_of("{\"text\": \"Find me pages\", \"search\": true}"), options);
    events = run_collect(store, active, stream, crowded, options);
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 3);
    if (tools.size() == 3) {
        CHECK(tools[0].at("ok").boolean() && tools[0].get_str("url") == "https://found.example/p99");  // the 100th found
        CHECK(!tools[1].at("ok").boolean() && tools[1].find("url") == nullptr);  // the 101st is more than is kept
        CHECK(has_part(tools[1].get_str("summary"),
                       "was not given by the person, found by a search or shown on a page you read"));
        CHECK(tools[2].at("ok").boolean() && tools[2].get_str("url") == "https://found.example/p11");  // found, not listed
    }
    CHECK(site.asked.size() == asked_before + 2);
    stored = messages_of(store, crowded_chat);
    CHECK(stored.size() >= 2);
    if (stored.size() >= 2) CHECK(stored[1].at("sources").size() == config::kMaxSources);

    // A run that ends right after a page was read (Stop pressed while the next page loads) saves no message for the pages'
    // words, yet what the pages showed stays on the reply, so a later reply in the chat may open it.
    const std::string halted_chat = make_chat(store, bot);
    Reports halted_reports;
    halted_reports.act = [](int pass, const Reports::Say& say, Usage&) {
        if (pass == 0) {
            say("Let me read both.\n<tool>\nread_page\nhttps://example.com/\n</tool>\n"
                "<tool>\nread_page\nhttps://example.com/docs\n</tool>\n");
        } else {
            say("Done reading.");
        }
    };
    stream = reporting(halted_reports);
    const Turn halted = start_turn(store, active, kWithKey, kLocalReady, "", halted_chat,
                                   body_of("{\"text\": \"What is on https://example.com/ ?\"}"), options);
    TurnOptions stopping = options;
    stopping.web_fetch = [&site, &halted](const std::string& url, const WebPolicy& policy, const std::atomic<bool>* cancel) {
        WebFetch got = site.fn()(url, policy, cancel);
        if (url == "https://example.com/docs") halted.cancel->store(true);  // Stop is pressed while the second page loads
        return got;
    };
    events = run_collect(store, active, stream, halted, stopping);
    CHECK(halted_reports.calls == 1);  // nothing more was asked of the model
    stored = messages_of(store, halted_chat);
    CHECK(stored.size() == 2);  // no hidden message carries the page words on
    if (stored.size() == 2) {
        CHECK(stored[1].at("tools").size() == 2);
        const Json& shown = stored[1].at("seen");
        CHECK(shown.size() == 2);
        if (shown.size() == 2) {
            CHECK(shown.items()[0].str() == "https://example.com/");
            CHECK(shown.items()[1].str() == "https://example.com/docs");
        }
    }
    Reports resumed;
    resumed.act = reads_then_answers("read_page\nhttps://example.com/docs");
    stream = reporting(resumed);
    const Turn after = start_turn(store, active, kWithKey, kLocalReady, "", halted_chat,
                                  body_of("{\"text\": \"Carry on with the docs\"}"), options);
    events = run_collect(store, active, stream, after, options);
    tools = of_kind(events, "tool");
    CHECK(tools.size() == 1);
    if (tools.size() == 1) {
        CHECK(tools[0].at("ok").boolean() && tools[0].get_str("url") == "https://example.com/docs");
    }
}

// A turn that can get no thread for its request ends with an error a person can read, the model is never asked, the chat
// is free again, and the next message is answered as usual.
static void check_turn_without_a_thread(Store& store) {
    const std::string bot = make_bot(store);
    ActiveStreams active;
    int64_t clock = 1000;
    Notifier notifier;
    const TurnOptions options = options_for(clock, notifier);
    Script script;
    script.replies = {"Hello."};
    const Streamer stream = scripted(script);
    const std::string message = "Could not start the request on this PC. Try again.";

    const std::string chat = make_chat(store, bot);
    const Turn turn =
        start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"one\"}"), options);
    // A turn that waits for a request that never started would wait for ever: Stop is pressed for it after ten seconds
    std::atomic<bool> finished{false};
    std::thread watchdog([&] {
        for (int waited = 0; waited < 1000 && !finished; ++waited) std::this_thread::sleep_for(std::chrono::milliseconds(10));
        if (!finished) *turn.cancel = true;
    });
    fail_detached_for_tests(1);
    const std::vector<Json> events = run_collect(store, active, stream, turn, options);
    fail_detached_for_tests(0);
    finished = true;
    watchdog.join();
    CHECK(script.calls == 0);
    const std::vector<Json> errors = of_kind(events, "error");
    CHECK(errors.size() == 1);
    if (errors.size() == 1) {
        CHECK(errors[0].get_str("message") == message);
        CHECK(errors[0].get_str("kind") == "other");
    }
    CHECK(of_kind(events, "done").empty());
    CHECK(!active.contains(chat));

    const Turn again =
        start_turn(store, active, kWithKey, kLocalReady, "", chat, body_of("{\"text\": \"two\"}"), options);
    const std::vector<Json> second = run_collect(store, active, stream, again, options);
    CHECK(script.calls == 1);
    CHECK(of_kind(second, "done").size() == 1 && of_kind(second, "error").empty());

    // The same on a local model: the error says the request could not start, and is a local one
    const std::string local_chat = make_chat(store, bot, "local:qwen3:4b");
    const Turn local_turn =
        start_turn(store, active, kNoKey, kLocalReady, "", local_chat, body_of("{\"text\": \"Hi\"}"), options);
    fail_detached_for_tests(1);
    const std::vector<Json> local_events = run_collect(store, active, stream, local_turn, options);
    fail_detached_for_tests(0);
    CHECK(script.calls == 1);
    const std::vector<Json> local_errors = of_kind(local_events, "error");
    CHECK(local_errors.size() == 1);
    if (local_errors.size() == 1) {
        CHECK(local_errors[0].get_str("message") == message);
        CHECK(local_errors[0].get_str("kind") == "local");
    }
    CHECK(!active.contains(local_chat));
}

void test_engine() {
    const std::filesystem::path dir = std::filesystem::temp_directory_path() / ("aether-test-engine-" + new_id());
    std::filesystem::create_directories(dir);
    {
        Store store(dir);
        check_validation(store);
        check_busy_and_intro(store);
        check_console_and_local(store);
        check_prompts_in_turn(store);
        check_work_parsing(store);
        check_filters(store);
        check_tools(store);
        check_web_pages(store);
        check_timed_runs(store);
        check_stop(store);
        check_regenerate(store);
        check_edit(store);
        check_next_choice(store);
        check_think(store);
        check_search(store);
        check_think_and_search_limits(store);
        check_think_and_search_unavailable(store);
        check_think_and_search_team(store);
        check_team_event_failures(store);
        check_team_key_failures(store);
        check_team_local_turns(store);
        check_think_in_runs(store);
        check_fallback_note(store);
        check_turn_without_a_thread(store);
    }
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
}
