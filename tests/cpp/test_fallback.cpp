// Tests for carrying on with a model on this PC when Claude's usage limit is reached: which Claude errors count, which
// installed model is picked, how the request is made for it, how long Claude is left alone, and the streamer that ties
// them together. The two models are scripted stand-ins, so nothing leaves this PC.
#include <cstdint>
#include <functional>
#include <initializer_list>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "check.h"
#include "config.h"
#include "fallback.h"
#include "json.h"
#include "local_ai.h"
#include "tests.h"
#include "turn.h"
#include "upstream.h"

using namespace aether;

namespace {

using Say = std::function<bool(const std::string&)>;

bool contains(const std::string& hay, const std::string& needle) { return hay.find(needle) != std::string::npos; }

// ---- which errors count

void check_errors() {
    const UpstreamError credits = error_for_type(
        "invalid_request_error",
        "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase "
        "credits.",
        400);
    CHECK(credits.kind == "credits");
    CHECK(contains(credits.message, "usage limit is reached"));
    CHECK(contains(credits.message, "Plans & Billing"));
    CHECK(error_for_type("invalid_request_error",
                         "You have reached your specified API usage limits. You will regain access on 2026-01-01 at "
                         "00:00 UTC.",
                         400)
              .kind == "credits");
    CHECK(error_for_type("invalid_request_error", "YOUR CREDIT BALANCE IS TOO LOW", 400).kind == "credits");
    CHECK(error_for_type("", "Your credit balance is too low", 422).kind == "credits");
    CHECK(error_for_status(400,
                           R"({"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is )"
                           R"(too low to access the Anthropic API."}})")
              .kind == "credits");
    // Any other refusal of the request is still the person's to fix, not a limit.
    CHECK(error_for_type("invalid_request_error", "too many images", 400).kind == "bad_request");
    CHECK(error_for_type("invalid_request_error", "", 400).kind == "bad_request");
    CHECK(error_for_type("invalid_request_error", "messages: credit card numbers are not allowed", 400).kind ==
          "bad_request");
    CHECK(error_for_type("", "too many images", 422).kind == "bad_request");
    // The rest keep their kinds.
    CHECK(error_for_status(429, "").kind == "rate");
    CHECK(error_for_status(401, "").kind == "auth");
    CHECK(error_for_status(500, "").kind == "server");
    CHECK(error_for_status(529, "").kind == "server");
    CHECK(error_for_status(413, "").kind == "too_large");

    // Only the rate limit and the empty balance are "no more for now".
    CHECK(is_usage_limit(UpstreamError{"rate", "x"}));
    CHECK(is_usage_limit(UpstreamError{"credits", "x"}));
    for (const char* kind : {"auth", "forbidden", "model", "too_large", "bad_request", "server", "other", "local", ""}) {
        CHECK(!is_usage_limit(UpstreamError{kind, "x"}));
    }
}

// ---- which installed model carries on

InstalledModel installed(const char* name, double gigabytes) {
    InstalledModel m;
    m.name = name;
    m.size = static_cast<long long>(gigabytes * 1e9);
    return m;
}

void check_pick() {
    // On a 16 GB PC a model fits well up to 8.8 GB of memory (55%). The catalog says what each one needs: qwen3:4b 4.0,
    // qwen3:8b 6.7, gemma3:12b 10.0 (fits, but not well). A model the catalog does not know counts by its file: 4.1 GB
    // is 4.1 * 1.05 + 1.5 = 5.805 GB.
    std::vector<InstalledModel> models = {installed("qwen3:4b", 2.5), installed("qwen3:8b", 5.2),
                                          installed("gemma3:12b", 8.1), installed("nomic-embed-text", 0.27)};
    std::optional<std::string> pick = pick_fallback_model(models, 16);
    CHECK(pick && *pick == "qwen3:8b");  // the biggest of those that fit well
    // The embedding model needs only 1.8 GB, so it fits best of all, but it cannot chat.
    CHECK(pick_fallback_model({installed("nomic-embed-text", 0.27)}, 16) == std::nullopt);
    CHECK(pick_fallback_model({installed("bge-m3", 1.2), installed("all-minilm", 0.05), installed("bge-reranker", 1)},
                              16) == std::nullopt);

    // A model outside the catalog counts by its size, and can win.
    models = {installed("qwen3:4b", 2.5), installed("mistral:7b-custom", 4.1)};
    pick = pick_fallback_model(models, 16);
    CHECK(pick && *pick == "mistral:7b-custom");
    // On 8 GB the limit is 4.4 GB: the custom model (5.805) is too big, and qwen3:4b (4.0) fits.
    pick = pick_fallback_model(models, 8);
    CHECK(pick && *pick == "qwen3:4b");
    // gemma3:4b needs 4.7 GB: 58.75% of 8 GB, which fits, but not well enough.
    CHECK(pick_fallback_model({installed("gemma3:4b", 3.3)}, 8) == std::nullopt);
    // On 4 GB only 2.2 GB is allowed, which is llama3.2:1b (1.9) and nothing else.
    pick = pick_fallback_model({installed("llama3.2:1b", 1.3), installed("qwen3:4b", 2.5)}, 4);
    CHECK(pick && *pick == "llama3.2:1b");
    CHECK(pick_fallback_model({installed("qwen3:4b", 2.5)}, 4) == std::nullopt);
    // Memory that is not known is no promise: nothing is picked.
    CHECK(pick_fallback_model(models, 0) == std::nullopt);
    CHECK(pick_fallback_model({}, 16) == std::nullopt);
    // Two models that need the same: the name decides, so the pick does not depend on the order Ollama lists them.
    pick = pick_fallback_model({installed("zeta-model", 4.1), installed("alpha-model", 4.1)}, 16);
    CHECK(pick && *pick == "alpha-model");
    pick = pick_fallback_model({installed("alpha-model", 4.1), installed("zeta-model", 4.1)}, 16);
    CHECK(pick && *pick == "alpha-model");
    // The catalog lookup ignores case ("Qwen3:8B" is the catalog's qwen3:8b, which needs 6.7 GB).
    pick = pick_fallback_model({installed("Qwen3:8B", 5.2), installed("qwen3:4b", 2.5)}, 16);
    CHECK(pick && *pick == "Qwen3:8B");
    // An empty name is skipped.
    CHECK(pick_fallback_model({installed("", 1)}, 16) == std::nullopt);
}

// ---- the request a local model is given

Json text_block(const std::string& text) {
    Json block = Json::object();
    block.set("type", "text");
    block.set("text", text);
    return block;
}

Json image_block() {
    Json source = Json::object();
    source.set("type", "base64");
    source.set("media_type", "image/png");
    source.set("data", "AAAA");
    Json block = Json::object();
    block.set("type", "image");
    block.set("source", std::move(source));
    return block;
}

Json message(const char* role, Json content) {
    Json m = Json::object();
    m.set("role", role);
    m.set("content", std::move(content));
    return m;
}

Json blocks(std::initializer_list<Json> list) {
    Json out = Json::array();
    for (const Json& b : list) out.push(b);
    return out;
}

Json claude_request(const std::string& system, Json messages) {
    Json request = Json::object();
    request.set("model", "claude-opus-5-5");
    request.set("max_tokens", 64000);
    request.set("system", system);
    request.set("messages", std::move(messages));
    Json thinking = Json::object();
    thinking.set("type", "adaptive");
    request.set("thinking", std::move(thinking));
    Json effort = Json::object();
    effort.set("effort", "high");
    request.set("output_config", std::move(effort));
    Json tool = Json::object();
    tool.set("type", "web_search_20260209");
    Json tools = Json::array();
    tools.push(std::move(tool));
    request.set("tools", std::move(tools));
    return request;
}

std::string text_of(const Json& m) { return m.at("content").items().at(0).get_str("text"); }

std::string marked(const char* marker, size_t length) {
    std::string text = marker;
    text.append(length - text.size(), 'x');
    return text;
}

void check_request() {
    Json messages = Json::array();
    messages.push(message("user", blocks({image_block(), text_block("first")})));
    messages.push(message("assistant", Json("answer")));  // a plain string, not a list of blocks
    messages.push(message("user", blocks({image_block()})));  // only an image: nothing for a local model to read
    messages.push(message("user", blocks({text_block("second")})));
    messages.push(message("user", blocks({text_block("third")})));
    const Json out = local_request(claude_request("You are a helper.", std::move(messages)), "qwen3:4b");
    CHECK(out.get_str("model") == "qwen3:4b");
    CHECK(out.get_str("system") == "You are a helper.");
    CHECK(out.at("max_tokens").integer(0) == config::kMaxOutputTokens);
    // Thinking, effort and web search are Claude's own and stay behind.
    CHECK(out.find("thinking") == nullptr && out.find("output_config") == nullptr && out.find("tools") == nullptr);
    CHECK(out.at("messages").size() == 3);
    if (out.at("messages").size() == 3) {
        const std::vector<Json>& list = out.at("messages").items();
        CHECK(list[0].get_str("role") == "user" && text_of(list[0]) == "first");  // the image is left out
        CHECK(list[1].get_str("role") == "assistant" && text_of(list[1]) == "answer");
        // The empty message went, and the two that were then side by side are one turn.
        CHECK(list[2].get_str("role") == "user" && text_of(list[2]) == "second\n\nthird");
        for (const Json& m : list) {
            CHECK(m.at("content").is_array() && m.at("content").size() == 1);
            CHECK(m.at("content").items().at(0).get_str("type") == "text");
        }
    }

    // Text blocks of one message are put together.
    messages = Json::array();
    messages.push(message("user", blocks({text_block("one"), image_block(), text_block("two")})));
    const Json joined = local_request(claude_request("", std::move(messages)), "llama3.2:3b");
    CHECK(joined.at("messages").size() == 1);
    if (joined.at("messages").size() == 1) CHECK(text_of(joined.at("messages").items()[0]) == "one\ntwo");
    CHECK(joined.get_str("system") == "");

    // Nothing to say: no messages at all, and a model still gets asked about nothing rather than the call failing.
    const Json none = local_request(claude_request("s", Json::array()), "qwen3:4b");
    CHECK(none.at("messages").size() == 0);

    // A history that starts with the bot's own words begins with the person's turn.
    messages = Json::array();
    messages.push(message("assistant", Json("Hello, I am your helper.")));
    messages.push(message("user", blocks({text_block("hi")})));
    const Json lead = local_request(claude_request("s", std::move(messages)), "qwen3:4b");
    CHECK(lead.at("messages").size() == 1);
    if (lead.at("messages").size() == 1) CHECK(lead.at("messages").items()[0].get_str("role") == "user");
}

// Five turns of 4000 characters each, newest last, as [u1] a1 u2 a2 u3.
Json long_history() {
    Json messages = Json::array();
    messages.push(message("user", blocks({text_block(marked("[u1]", 4000))})));
    messages.push(message("assistant", blocks({text_block(marked("[a1]", 4000))})));
    messages.push(message("user", blocks({text_block(marked("[u2]", 4000))})));
    messages.push(message("assistant", blocks({text_block(marked("[a2]", 4000))})));
    messages.push(message("user", blocks({text_block(marked("[u3]", 4000))})));
    return messages;
}

// A history from (marker, length) pairs, newest last. A marker that begins "[u" is a person's turn, the rest are the bot's.
Json history_of(std::initializer_list<std::pair<const char*, size_t>> turns) {
    Json messages = Json::array();
    for (const auto& turn : turns) {
        const bool person = std::string(turn.first).rfind("[u", 0) == 0;
        messages.push(message(person ? "user" : "assistant", blocks({text_block(marked(turn.first, turn.second))})));
    }
    return messages;
}

std::vector<std::string> starts_of(const Json& request) {
    std::vector<std::string> out;
    for (const Json& m : request.at("messages").items()) out.push_back(text_of(m).substr(0, 4));
    return out;
}

void check_trimming() {
    CHECK(kFallbackPromptChars == 18000 && kFallbackMinHistoryChars == 3000);
    // A short system text leaves 18000 - 1000 = 17000 characters for the history. The five turns are 20000: the oldest
    // goes (16000 left), and then the history starts with the assistant's turn, which goes too, so a person's turn is
    // first. What is kept: [u2] [a2] [u3] = 12000.
    Json out = local_request(claude_request(std::string(1000, 's'), long_history()), "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u2]", "[a2]", "[u3]"}));
    CHECK(out.get_str("system").size() == 1000);  // the system text is never cut

    // No system text: 18000 characters of room, so one turn goes (16000) and the history starts at [a1], so [a1] goes too.
    out = local_request(claude_request("", long_history()), "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u2]", "[a2]", "[u3]"}));

    // A long system text (17000) leaves 1000, but the history keeps at least 3000 and the newest turn always stays: the
    // turns go one at a time while there is more than one, down to [u3] alone (4000).
    out = local_request(claude_request(std::string(17000, 's'), long_history()), "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u3]"}));
    CHECK(out.get_str("system").size() == 17000);
    CHECK(text_of(out.at("messages").items().at(0)).size() == 4000);  // the newest turn is whole
    // A system text longer than the whole allowance leaves no room at all, and the same rule holds.
    out = local_request(claude_request(std::string(25000, 's'), long_history()), "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u3]"}));

    // The edge: a system text of 2000 leaves 16000. A history of exactly 16000 is kept whole, and one character more
    // loses its oldest turn (and then the assistant turn that would have led).
    out = local_request(claude_request(std::string(2000, 's'), history_of({{"[u1]", 4000},
                                                                          {"[a1]", 4000},
                                                                          {"[u2]", 4000},
                                                                          {"[a2]", 3000},
                                                                          {"[u3]", 1000}})),
                        "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u1]", "[a1]", "[u2]", "[a2]", "[u3]"}));
    out = local_request(claude_request(std::string(2000, 's'), history_of({{"[u1]", 4000},
                                                                          {"[a1]", 4000},
                                                                          {"[u2]", 4000},
                                                                          {"[a2]", 3000},
                                                                          {"[u3]", 1001}})),
                        "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u2]", "[a2]", "[u3]"}));

    // The limit is never above what a local model's own history may hold.
    CHECK(config::kLocalHistoryChars == 20000);
}

// ---- how long Claude is left alone

void check_watch() {
    CHECK(kLimitCoolMs == 120000);
    int64_t clock = 5000000;
    LimitWatch watch([&clock] { return clock; });
    CHECK(!watch.cooling());
    CHECK(watch.kind().empty());
    watch.trip("rate");
    CHECK(watch.cooling());
    CHECK(watch.kind() == "rate");
    clock += kLimitCoolMs - 1;
    CHECK(watch.cooling());  // one millisecond to go
    clock += 1;
    CHECK(!watch.cooling());  // the two minutes are over: Claude is asked again
    watch.trip("credits");
    CHECK(watch.cooling() && watch.kind() == "credits");
    clock += 60000;
    watch.trip("rate");  // said no again: two more minutes from now
    clock += kLimitCoolMs - 1;
    CHECK(watch.cooling());
    watch.clear();
    CHECK(!watch.cooling());
    CHECK(watch.kind().empty());
    watch.clear();  // clearing nothing is fine
    CHECK(!watch.cooling());
    // The system clock is the default: a new watch has not been tripped, and one that was is cooling right after.
    LimitWatch real;
    CHECK(!real.cooling());
    real.trip("rate");
    CHECK(real.cooling());
}

// ---- the streamer

struct Rig {
    // What Claude does
    std::optional<UpstreamError> claude_error;
    bool claude_writes_first = false;  // writes a few words and then fails
    int claude_calls = 0;
    // What the local model does
    std::optional<UpstreamError> local_error;
    int local_calls = 0;
    Json local_request_seen;
    // What the hooks were asked
    std::optional<std::string> pick = std::string("qwen3:4b");
    int chooses = 0;
    std::vector<std::string> announced;
    // What the request's own callback heard
    std::vector<std::string> fell;
    std::string words;
    std::optional<UpstreamError> result;
    bool cancelled = false;
    bool hooks_local = true;
    bool hooks_choose = true;
    bool with_watch = true;
    LimitWatch* watch = nullptr;

    Streamer build() {
        Streamer claude = [this](const std::string&, const Json&, const Say& on_text, const std::function<bool()>&,
                                 Usage& usage) -> std::optional<UpstreamError> {
            ++claude_calls;
            if (claude_writes_first) on_text("Hel");
            if (claude_error) return claude_error;
            on_text("Claude says hi.");
            usage.stop_reason = "end_turn";
            return std::nullopt;
        };
        FallbackHooks hooks;
        if (hooks_choose) {
            hooks.choose = [this]() -> std::optional<std::string> {
                ++chooses;
                return pick;
            };
        }
        if (hooks_local) {
            hooks.local = [this](const std::string&, const Json& request, const Say& on_text,
                                 const std::function<bool()>&, Usage& usage) -> std::optional<UpstreamError> {
                ++local_calls;
                local_request_seen = request;
                if (local_error) return local_error;
                on_text("Local says hi.");
                usage.stop_reason = "end_turn";
                usage.input_tokens = 5;
                usage.output_tokens = 6;
                return std::nullopt;
            };
        }
        hooks.announce = [this](const std::string& tag, const std::string& kind) { announced.push_back(tag + ":" + kind); };
        if (with_watch) hooks.watch = watch;
        return with_fallback(std::move(claude), std::move(hooks));
    }

    // One reply: returns its error, and keeps the words and the notes it made.
    std::optional<UpstreamError> ask(const Streamer& stream) {
        words.clear();
        fell.clear();
        Usage usage;
        usage.on_fallback = [this](const std::string& tag, const std::string& kind) { fell.push_back(tag + ":" + kind); };
        Json messages = Json::array();
        messages.push(message("user", blocks({text_block("Hello")})));
        result = stream(
            "sk-ant-test", claude_request("You are a helper.", std::move(messages)),
            [this](const std::string& piece) {
                words += piece;
                return true;
            },
            [this] { return cancelled; }, usage);
        return result;
    }
};

void check_streamer() {
    int64_t clock = 9000000;
    // 1. Claude answers: nothing else is asked or told.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream));
        CHECK(rig.words == "Claude says hi.");
        CHECK(rig.claude_calls == 1 && rig.local_calls == 0 && rig.chooses == 0);
        CHECK(rig.fell.empty() && rig.announced.empty() && !watch.cooling());
    }
    // 2. The rate limit: a local model writes the reply, and says so once. Then Claude is left alone for two minutes.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream));
        CHECK(rig.words == "Local says hi.");
        CHECK(rig.claude_calls == 1 && rig.local_calls == 1 && rig.chooses == 1);
        CHECK((rig.fell == std::vector<std::string>{"qwen3:4b:rate"}));
        CHECK((rig.announced == std::vector<std::string>{"qwen3:4b:rate"}));
        CHECK(watch.cooling() && watch.kind() == "rate");
        // The local model got the request made for it.
        CHECK(rig.local_request_seen.get_str("model") == "qwen3:4b");
        CHECK(rig.local_request_seen.get_str("system") == "You are a helper.");
        CHECK(rig.local_request_seen.at("messages").size() == 1);
        CHECK(rig.local_request_seen.find("thinking") == nullptr && rig.local_request_seen.find("tools") == nullptr);
        // 3. The next reply goes straight to the local model, with no new note on the desktop.
        CHECK(!rig.ask(stream));
        CHECK(rig.words == "Local says hi.");
        CHECK(rig.claude_calls == 1 && rig.local_calls == 2);
        CHECK((rig.fell == std::vector<std::string>{"qwen3:4b:rate"}));
        CHECK(rig.announced.size() == 1);
        // 4. After the two minutes Claude is asked again, and when it answers, it answers.
        clock += kLimitCoolMs;
        rig.claude_error.reset();
        CHECK(!rig.ask(stream));
        CHECK(rig.words == "Claude says hi.");
        CHECK(rig.claude_calls == 2 && rig.local_calls == 2 && rig.fell.empty());
        // 5. And if it says no again, the note is made again, because the limit is a new one.
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        CHECK(!rig.ask(stream));
        CHECK(rig.words == "Local says hi.");
        CHECK(rig.claude_calls == 3 && rig.local_calls == 3 && rig.announced.size() == 2);
        // 6. Clearing the watch (a new key, or the switch turned on again) asks Claude first.
        watch.clear();
        rig.claude_error.reset();
        CHECK(!rig.ask(stream));
        CHECK(rig.words == "Claude says hi." && rig.claude_calls == 4);
    }
    // 7. An empty balance is the same, and says which limit it was.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"credits", "Out of credits."};
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream));
        CHECK(rig.words == "Local says hi.");
        CHECK((rig.fell == std::vector<std::string>{"qwen3:4b:credits"}));
        CHECK((rig.announced == std::vector<std::string>{"qwen3:4b:credits"}));
        CHECK(watch.kind() == "credits");
        // While cooling, the note says what Claude said when it said no.
        CHECK(!rig.ask(stream));
        CHECK((rig.fell == std::vector<std::string>{"qwen3:4b:credits"}));
    }
    // 8. Every other error shows as it is, and nothing local is asked.
    for (const char* kind : {"auth", "forbidden", "model", "too_large", "bad_request", "server", "other"}) {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{kind, "That did not work."};
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == kind && error->message == "That did not work.");
        CHECK(rig.local_calls == 0 && rig.chooses == 0 && rig.fell.empty() && rig.announced.empty());
        CHECK(!watch.cooling());
    }
    // 9. Claude wrote some words before it failed: the error shows, and the reply is never half and half.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_writes_first = true;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "rate");
        CHECK(rig.words == "Hel");
        CHECK(rig.local_calls == 0 && rig.chooses == 0 && rig.fell.empty() && !watch.cooling());
    }
    // 10. Stop was pressed: nothing new is started.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.cancelled = true;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "rate");
        CHECK(rig.local_calls == 0 && !watch.cooling());
    }
    // 11. No model to carry on with (Ollama is off, nothing fits, or the switch is off): Claude's own words show, and
    // Claude is asked again next time instead of being left alone.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.pick.reset();
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "rate" && error->message == "Rate limit reached.");
        CHECK(rig.chooses == 1 && rig.local_calls == 0 && rig.fell.empty() && rig.announced.empty());
        CHECK(!watch.cooling());
        CHECK(rig.ask(stream) && rig.claude_calls == 2);
    }
    // 12. The model goes away while Claude is being left alone: Claude is tried first after all.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream) && rig.local_calls == 1);
        rig.pick.reset();  // Ollama was closed
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "rate");
        CHECK(rig.claude_calls == 2 && rig.local_calls == 1);
        rig.claude_error.reset();  // and Claude has recovered
        CHECK(!rig.ask(stream) && rig.words == "Claude says hi.");
    }
    // 13. The local model fails too: its error is the one that shows.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        rig.local_error = UpstreamError{"local", "The local model stopped."};
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "local" && error->message == "The local model stopped.");
        CHECK(rig.local_calls == 1);
    }
    // 14. Without the hooks it needs, a usage limit simply shows.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        rig.hooks_local = false;
        const Streamer no_local = rig.build();
        const std::optional<UpstreamError> error = rig.ask(no_local);
        CHECK(error && error->kind == "rate" && rig.local_calls == 0);
        Rig other;
        other.watch = &watch;
        other.claude_error = UpstreamError{"rate", "Rate limit reached."};
        other.hooks_choose = false;
        const Streamer no_choice = other.build();
        const std::optional<UpstreamError> again = other.ask(no_choice);
        CHECK(again && again->kind == "rate" && other.local_calls == 0);
    }
    // 15. A request with no callback for the note still works.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        const Streamer stream = rig.build();
        Usage usage;  // on_fallback is empty
        std::string words;
        const std::optional<UpstreamError> error = stream(
            "k", claude_request("s", Json::array()),
            [&words](const std::string& piece) {
                words += piece;
                return true;
            },
            [] { return false; }, usage);
        CHECK(!error && words == "Local says hi." && usage.output_tokens == 6);
    }
}

}  // namespace

void test_fallback() {
    check_errors();
    check_pick();
    check_request();
    check_trimming();
    check_watch();
    check_streamer();
}
