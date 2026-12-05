// Tests for the chat turn engine: the checks on a message, what is saved, the passes of a reply through its filters,
// tools and work timer, Stop, and Regenerate. The model is a scripted stand-in, so nothing leaves this PC.
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <optional>
#include <string>
#include <system_error>
#include <thread>
#include <vector>

#include "check.h"
#include "config.h"
#include "json.h"
#include "notify.h"
#include "store.h"
#include "tests.h"
#include "turn.h"
#include "upstream.h"
#include "util.h"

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
}

void test_engine() {
    const std::filesystem::path dir = std::filesystem::temp_directory_path() / ("aether-test-engine-" + new_id());
    std::filesystem::create_directories(dir);
    {
        Store store(dir);
        check_validation(store);
        check_busy_and_intro(store);
        check_console_and_local(store);
        check_work_parsing(store);
        check_filters(store);
        check_tools(store);
        check_timed_runs(store);
        check_stop(store);
        check_regenerate(store);
        check_next_choice(store);
    }
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
}
