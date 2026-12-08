// Tests for carrying on with a model on this PC when Claude's usage limit is reached: which Claude errors count, which
// installed model is picked, how the request is made for it, how long Claude is left alone, and the streamer that ties
// them together. The two models are scripted stand-ins, so nothing leaves this PC.
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <initializer_list>
#include <optional>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "check.h"
#include "config.h"
#include "fallback.h"
#include "json.h"
#include "local_ai.h"
#include "prompts.h"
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

    CHECK(limit_words("credits") == "Claude is out of credits");
    CHECK(limit_words("rate") == "Claude is too busy");
    CHECK(limit_words("") == "Claude is too busy");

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

    // Ollama's cloud models run on Ollama's servers, not on this PC, and a reply must not leave it. Their files are a few
    // bytes long, so by size alone they would fit best of all: they are skipped by name and by what the list says.
    CHECK(pick_fallback_model({installed("gpt-oss:120b-cloud", 0.0000004)}, 16) == std::nullopt);
    CHECK(pick_fallback_model({installed("glm-4.6:cloud", 0.0000004)}, 16) == std::nullopt);
    CHECK(pick_fallback_model({installed("Kimi-K2:1T-CLOUD", 0.0000004)}, 16) == std::nullopt);
    InstalledModel remote = installed("mystery:7b", 4.1);
    remote.cloud = true;  // not named like one, but the list says where it runs
    CHECK(pick_fallback_model({remote}, 16) == std::nullopt);
    pick = pick_fallback_model({installed("aaa-cloud", 0.0000004), remote, installed("qwen3:4b", 2.5)}, 16);
    CHECK(pick && *pick == "qwen3:4b");  // a real model on this PC is still found beside them
    // A name that only has "cloud" in it somewhere is an ordinary model.
    pick = pick_fallback_model({installed("cloudy:7b", 4.1)}, 16);
    CHECK(pick && *pick == "cloudy:7b");
    pick = pick_fallback_model({installed("cloud-llama:7b", 4.1)}, 16);
    CHECK(pick && *pick == "cloud-llama:7b");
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

// The request of a reply that had no search: no tools, no thinking.
Json plain_request(const std::string& system, Json messages) {
    Json request = Json::object();
    request.set("model", "claude-opus-5-5");
    request.set("max_tokens", 64000);
    request.set("system", system);
    request.set("messages", std::move(messages));
    return request;
}

std::string text_of(const Json& m) { return m.at("content").items().at(0).get_str("text"); }

const char kPictureNote[] = "[A picture was attached here. This model cannot see pictures, so it was left out.]";

std::string marked(const char* marker, size_t length) {
    std::string text = marker;
    text.append(length - text.size(), 'x');
    return text;
}

void check_request() {
    Json messages = Json::array();
    messages.push(message("user", blocks({image_block(), text_block("first")})));
    messages.push(message("assistant", Json("answer")));  // a plain string, not a list of blocks
    messages.push(message("user", blocks({image_block()})));  // only a picture: a local model is told it was there
    messages.push(message("user", blocks({text_block("second")})));
    messages.push(message("user", blocks({text_block("third")})));
    const Json out = local_request(claude_request("You are a helper.", std::move(messages)), "qwen3:4b");
    CHECK(out.get_str("model") == "qwen3:4b");
    // The bot's own words come first and whole. The request was made with Claude's search tool, which this model has not,
    // so it is told so (see check_search_rules).
    CHECK(out.get_str("system").rfind("You are a helper.", 0) == 0);
    CHECK(contains(out.get_str("system"), "has no web search"));
    CHECK(out.at("max_tokens").integer(0) == config::kMaxOutputTokens);
    // Thinking, effort and web search are Claude's own and stay behind.
    CHECK(out.find("thinking") == nullptr && out.find("output_config") == nullptr && out.find("tools") == nullptr);
    CHECK(out.at("messages").size() == 3);
    if (out.at("messages").size() == 3) {
        const std::vector<Json>& list = out.at("messages").items();
        // The picture is left out, and a note says where it was.
        CHECK(list[0].get_str("role") == "user" && text_of(list[0]) == std::string(kPictureNote) + "\nfirst");
        CHECK(list[1].get_str("role") == "assistant" && text_of(list[1]) == "answer");
        // The turn that held only a picture is the note, and the three that were then side by side are one turn.
        CHECK(list[2].get_str("role") == "user" &&
              text_of(list[2]) == std::string(kPictureNote) + "\n\nsecond\n\nthird");
        for (const Json& m : list) {
            CHECK(m.at("content").is_array() && m.at("content").size() == 1);
            CHECK(m.at("content").items().at(0).get_str("type") == "text");
        }
    }

    // Text blocks of one message are put together, with the note where the picture was.
    messages = Json::array();
    messages.push(message("user", blocks({text_block("one"), image_block(), text_block("two")})));
    const Json joined = local_request(plain_request("", std::move(messages)), "llama3.2:3b");
    CHECK(joined.at("messages").size() == 1);
    if (joined.at("messages").size() == 1) {
        CHECK(text_of(joined.at("messages").items()[0]) == "one\n" + std::string(kPictureNote) + "\ntwo");
    }
    CHECK(joined.get_str("system") == "");  // no search tool, no web rules: nothing is added

    // Pictures: one note for the pictures of a message, saying how many, where the first of them was.
    messages = Json::array();
    messages.push(message("user", blocks({image_block(), text_block("look"), image_block(), image_block()})));
    const Json several = local_request(plain_request("", std::move(messages)), "qwen3:4b");
    CHECK(several.at("messages").size() == 1);
    if (several.at("messages").size() == 1) {
        CHECK(text_of(several.at("messages").items()[0]) ==
              "[3 pictures were attached here. This model cannot see pictures, so they were left out.]\nlook");
    }
    // A picture alone is still a turn: the model is asked about it, and says it cannot see it.
    messages = Json::array();
    messages.push(message("user", blocks({text_block("hi")})));
    messages.push(message("assistant", Json("hello")));
    messages.push(message("user", blocks({image_block()})));
    const Json only = local_request(plain_request("", std::move(messages)), "qwen3:4b");
    CHECK(only.at("messages").size() == 3);
    if (only.at("messages").size() == 3) {
        CHECK(only.at("messages").items()[2].get_str("role") == "user");
        CHECK(text_of(only.at("messages").items()[2]) == kPictureNote);
    }
    messages = Json::array();
    messages.push(message("user", blocks({image_block()})));
    const Json lone = local_request(plain_request("", std::move(messages)), "qwen3:4b");
    CHECK(lone.at("messages").size() == 1);
    if (lone.at("messages").size() == 1) CHECK(text_of(lone.at("messages").items()[0]) == kPictureNote);
    // A message with nothing in it at all (no text, no picture) still goes.
    messages = Json::array();
    messages.push(message("user", blocks({text_block("hi")})));
    messages.push(message("assistant", blocks({text_block("")})));
    messages.push(message("user", blocks({text_block("again")})));
    const Json blank = local_request(plain_request("", std::move(messages)), "qwen3:4b");
    CHECK(blank.at("messages").size() == 1);
    if (blank.at("messages").size() == 1) CHECK(text_of(blank.at("messages").items()[0]) == "hi\n\nagain");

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
    Json out = local_request(plain_request(std::string(1000, 's'), long_history()), "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u2]", "[a2]", "[u3]"}));
    CHECK(out.get_str("system").size() == 1000);  // the system text is never cut

    // No system text: 18000 characters of room, so one turn goes (16000) and the history starts at [a1], so [a1] goes too.
    out = local_request(plain_request("", long_history()), "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u2]", "[a2]", "[u3]"}));

    // A long system text (17000) leaves 1000, but the history keeps at least 3000 and the newest turn always stays: the
    // turns go one at a time while there is more than one, down to [u3] alone (4000).
    out = local_request(plain_request(std::string(17000, 's'), long_history()), "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u3]"}));
    CHECK(out.get_str("system").size() == 17000);
    CHECK(text_of(out.at("messages").items().at(0)).size() == 4000);  // the newest turn is whole
    // A system text longer than the whole allowance leaves no room at all, and the same rule holds.
    out = local_request(plain_request(std::string(25000, 's'), long_history()), "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u3]"}));

    // The edge: a system text of 2000 leaves 16000. A history of exactly 16000 is kept whole, and one character more
    // loses its oldest turn (and then the assistant turn that would have led).
    out = local_request(plain_request(std::string(2000, 's'), history_of({{"[u1]", 4000},
                                                                          {"[a1]", 4000},
                                                                          {"[u2]", 4000},
                                                                          {"[a2]", 3000},
                                                                          {"[u3]", 1000}})),
                        "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u1]", "[a1]", "[u2]", "[a2]", "[u3]"}));
    out = local_request(plain_request(std::string(2000, 's'), history_of({{"[u1]", 4000},
                                                                          {"[a1]", 4000},
                                                                          {"[u2]", 4000},
                                                                          {"[a2]", 3000},
                                                                          {"[u3]", 1001}})),
                        "qwen3:4b");
    CHECK((starts_of(out) == std::vector<std::string>{"[u2]", "[a2]", "[u3]"}));

    // The limit is never above what a local model's own history may hold.
    CHECK(config::kLocalHistoryChars == 20000);
}

// ---- the web rules

size_t count_of(const std::string& hay, const std::string& needle) {
    size_t n = 0;
    for (size_t at = hay.find(needle); at != std::string::npos; at = hay.find(needle, at + needle.size())) ++n;
    return n;
}

void check_search_rules() {
    const std::string rules = web_instructions();
    CHECK(contains(rules, "Search in rounds") && contains(rules, "searches in one reply"));  // what a model with search gets
    const std::string head = "You are a helper.\n\n";
    const std::string tail = "\n\nTo-do rules.";
    Json messages = Json::array();
    messages.push(message("user", blocks({text_block("hi")})));

    // A request made with Claude's search tool carries the web rules. A model on this PC has no search, so the rules give
    // way, in the same place, to one line that says so.
    Json out = local_request(claude_request(head + rules + tail, messages), "qwen3:4b");
    std::string system = out.get_str("system");
    CHECK(system.rfind(head, 0) == 0);
    CHECK(system.size() > tail.size() && system.compare(system.size() - tail.size(), tail.size(), tail) == 0);
    CHECK(!contains(system, "Search in rounds") && !contains(system, "searches in one reply"));
    CHECK(!contains(system, "Use it for anything that can change"));
    CHECK(count_of(system, "has no web search") == 1);
    CHECK(contains(system, "cannot look anything up") && contains(system, "Never write a link, a quote or a number"));

    // The tool without the rules in the text: the line is added at the end.
    out = local_request(claude_request("Be kind.", messages), "qwen3:4b");
    system = out.get_str("system");
    CHECK(system.rfind("Be kind.\n\n", 0) == 0 && count_of(system, "has no web search") == 1);
    // An empty system text: just the line, with no blank lines in front of it.
    out = local_request(claude_request("", messages), "qwen3:4b");
    CHECK(out.get_str("system").rfind("Web work: this reply has no web search", 0) == 0);
    // Some other tool is not a search: nothing is added.
    Json other = plain_request("Be kind.", messages);
    Json tool = Json::object();
    tool.set("type", "computer_use");
    Json tools = Json::array();
    tools.push(std::move(tool));
    other.set("tools", std::move(tools));
    CHECK(local_request(other, "qwen3:4b").get_str("system") == "Be kind.");

    // A reply that had no search: its system text goes as it is.
    out = local_request(plain_request("Be kind.", messages), "qwen3:4b");
    CHECK(out.get_str("system") == "Be kind.");
    out = local_request(plain_request("", messages), "qwen3:4b");
    CHECK(out.get_str("system") == "");
    // The rules never reach a model on this PC, even when a request carries them without the tool.
    out = local_request(plain_request(head + rules + tail, messages), "qwen3:4b");
    CHECK(!contains(out.get_str("system"), "Search in rounds") && count_of(out.get_str("system"), "has no web search") == 1);

    // The bot can also open pages (the read_page tool works whichever model writes the reply): the pages form of the
    // rules gives way to a notice that still allows a page the person wrote or a page listed, in the same place.
    const std::string page_rules = web_instructions(true);
    CHECK(page_rules != rules && contains(page_rules, "read_page"));
    for (const bool with_tool : {true, false}) {
        const Json request = with_tool ? claude_request(head + page_rules + tail, messages)
                                       : plain_request(head + page_rules + tail, messages);
        out = local_request(request, "qwen3:4b");
        system = out.get_str("system");
        CHECK(system.rfind(head, 0) == 0);
        CHECK(system.size() > tail.size() && system.compare(system.size() - tail.size(), tail.size(), tail) == 0);
        CHECK(!contains(system, "Search in rounds") && !contains(system, "A search finds sources and read_page opens"));
        CHECK(!contains(system, "A reply can open 40 pages at most."));
        CHECK(count_of(system, "Web work:") == 1 && count_of(system, "has no web search") == 1);
        CHECK(contains(system, "You can open a page with read_page, but only an address the person wrote or a link a page "
                               "you read listed."));
        CHECK(!contains(system, "cannot look anything up, open a page or check a source"));  // the notice without pages
        CHECK(contains(system, "Never write a link, a quote or a number you are not sure of."));
        // A form such a page showed can be sent, and the notice says what may go into it.
        CHECK(contains(system,
                       "You can also send a search or filter form such a page showed, as [form N]: put only the words "
                       "of the search or the filter in it, never anything private about the person, and know that a "
                       "[form N] number belongs to the reply that showed it."));
    }
    // With the tool and no rules in the text, the tools list in the text says which notice: read_page is named there.
    out = local_request(claude_request("Be kind. Tools: calc, read_page.", messages), "qwen3:4b");
    system = out.get_str("system");
    CHECK(system.rfind("Be kind. Tools: calc, read_page.\n\n", 0) == 0 && count_of(system, "has no web search") == 1);
    CHECK(contains(system, "You can open a page with read_page") && !contains(system, "open a page or check a source"));
    out = local_request(claude_request("Be kind. Tools: calc.", messages), "qwen3:4b");
    CHECK(contains(out.get_str("system"), "cannot look anything up, open a page or check a source"));
    CHECK(!contains(out.get_str("system"), "You can open a page with read_page"));
    // A reply that had no search keeps its text: the pages rules cannot be there without the search tool in a real
    // request, and nothing is added when there is no search tool and no rules.
    out = local_request(plain_request("Be kind. Tools: calc, read_page.", messages), "qwen3:4b");
    CHECK(out.get_str("system") == "Be kind. Tools: calc, read_page.");
}

// ---- how long Claude is left alone

void check_watch() {
    CHECK(kLimitCoolMs == 120000);
    int64_t clock = 5000000;
    LimitWatch watch([&clock] { return clock; });
    CHECK(!watch.cooling());
    CHECK(watch.kind().empty());
    CHECK(!watch.cooling_kind().has_value());  // never tripped: nothing to say
    CHECK(watch.trip("rate"));  // the first no: this is the one that tells the person
    CHECK(watch.cooling());
    CHECK(watch.kind() == "rate");
    CHECK(watch.cooling_kind() == std::optional<std::string>("rate"));  // while it is being left alone: the limit it said
    clock += kLimitCoolMs - 1;
    CHECK(watch.cooling());  // one millisecond to go
    CHECK(!watch.trip("rate"));  // said again while it is being left alone: not the first (and two more minutes from now)
    clock += 1;
    CHECK(watch.cooling());
    clock += kLimitCoolMs - 1;
    CHECK(!watch.cooling());  // the two minutes (from the last no) are over: Claude is asked again
    CHECK(!watch.cooling_kind().has_value());     // over means nothing to say, although kind() still holds the last limit
    CHECK(watch.kind() == "rate");
    CHECK(watch.trip("credits"));  // and a no after that is a new limit, so it is the first again
    CHECK(watch.cooling() && watch.kind() == "credits");
    CHECK(watch.cooling_kind() == std::optional<std::string>("credits"));
    clock += 60000;
    CHECK(!watch.trip("rate"));  // said no again: two more minutes from now
    clock += kLimitCoolMs - 1;
    CHECK(watch.cooling());
    watch.clear();
    CHECK(!watch.cooling());
    CHECK(watch.kind().empty());
    CHECK(!watch.cooling_kind().has_value());
    watch.clear();  // clearing nothing is fine
    CHECK(!watch.cooling());
    // The default clock is a steady one: a new watch has not been tripped, and one that was is cooling right after.
    LimitWatch real;
    CHECK(!real.cooling());
    CHECK(real.trip("rate"));
    CHECK(real.cooling());
    CHECK(!real.trip("credits"));
    CHECK(real.kind() == "credits");
    // A clock that starts at nothing still works: a watch is "not tripped" by never having been, not by the time.
    int64_t zero = 0;
    LimitWatch early([&zero] { return zero; });
    CHECK(!early.cooling());
    CHECK(early.trip("rate") && early.cooling());
    zero = kLimitCoolMs;
    CHECK(!early.cooling());
}

// ---- the streamer

struct Rig {
    // What Claude does
    std::optional<UpstreamError> claude_error;
    bool claude_writes_first = false;  // writes a few words and then fails
    int claude_calls = 0;
    // What the local model does
    std::optional<UpstreamError> local_error;
    bool local_writes_first = false;  // writes a few words before it fails
    bool local_silent = false;        // writes nothing and ends without an error
    std::function<void()> inside_local;  // run once as the local model starts, before it writes
    std::function<void()> inside_choose;  // run once as the hooks are asked which model to carry on with
    int local_calls = 0;
    Json local_request_seen;
    // What the hooks were asked
    std::optional<std::string> pick = std::string("qwen3:4b");
    int chooses = 0;
    std::vector<std::string> announced;
    // What the request's own callback heard
    std::vector<std::string> fell;
    size_t words_at_fell = std::string::npos;  // how many words the reply had when its note came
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
                if (inside_choose) {
                    const std::function<void()> run = std::move(inside_choose);
                    inside_choose = nullptr;
                    run();
                }
                return pick;
            };
        }
        if (hooks_local) {
            hooks.local = [this](const std::string&, const Json& request, const Say& on_text,
                                 const std::function<bool()>&, Usage& usage) -> std::optional<UpstreamError> {
                ++local_calls;
                local_request_seen = request;
                if (inside_local) {
                    const std::function<void()> run = std::move(inside_local);
                    inside_local = nullptr;
                    run();
                }
                if (local_silent) return std::nullopt;
                if (local_writes_first) on_text("Loc");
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
        words_at_fell = std::string::npos;
        Usage usage;
        usage.on_fallback = [this](const std::string& tag, const std::string& kind) {
            fell.push_back(tag + ":" + kind);
            words_at_fell = words.size();
        };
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
        CHECK(rig.local_request_seen.get_str("system").rfind("You are a helper.", 0) == 0);
        CHECK(contains(rig.local_request_seen.get_str("system"), "has no web search"));  // the request had Claude's search
        CHECK(rig.local_request_seen.at("messages").size() == 1);
        CHECK(rig.words_at_fell == 0);  // the note came before the first word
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
    // 13. The local model fails too, before it has written a word: nothing was carried on, so nothing is said about a
    // switch (no note, no notice) and Claude is not left alone. The error is the local one, with what Claude said in front.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        rig.local_error = UpstreamError{"local", "The local model stopped."};
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "local");
        CHECK(error && error->message == "Claude is too busy, and the model on this PC could not carry on. The local model stopped.");
        CHECK(rig.local_calls == 1 && rig.words.empty());
        CHECK(rig.fell.empty() && rig.announced.empty() && !watch.cooling() && watch.kind().empty());
        // The next reply asks Claude first, and when it answers, it answers.
        rig.claude_error.reset();
        CHECK(!rig.ask(stream) && rig.words == "Claude says hi." && rig.claude_calls == 2 && rig.local_calls == 1);
        // An empty balance says so.
        rig.claude_error = UpstreamError{"credits", "Out of credits."};
        const std::optional<UpstreamError> broke = rig.ask(stream);
        CHECK(broke && broke->message == "Claude is out of credits, and the model on this PC could not carry on. The local model stopped.");
        CHECK(rig.fell.empty() && rig.announced.empty() && !watch.cooling());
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
    // 16. The local model writes some words and then fails: the switch was made (it had begun), so the note and the notice
    // are there and Claude is left alone, and the error is the local one as it is.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        rig.local_writes_first = true;
        rig.local_error = UpstreamError{"local", "The local model stopped."};
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "local" && error->message == "The local model stopped.");
        CHECK(rig.words == "Loc" && rig.words_at_fell == 0);
        CHECK((rig.fell == std::vector<std::string>{"qwen3:4b:rate"}));
        CHECK((rig.announced == std::vector<std::string>{"qwen3:4b:rate"}));
        CHECK(watch.cooling() && watch.kind() == "rate");
    }
    // 17. While Claude is being left alone, the local model fails before a word: the pause is forgotten, so Claude is asked
    // first next time, and the error says which limit it was.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"credits", "Out of credits."};
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream) && watch.cooling() && rig.claude_calls == 1);
        rig.local_error = UpstreamError{"local_off", "Ollama is not running."};  // it went away between two replies
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "local_off");
        CHECK(error && error->message == "Claude is out of credits, and the model on this PC could not carry on. Ollama is not running.");
        CHECK(rig.claude_calls == 1 && rig.local_calls == 2);  // Claude was not asked: it had just said no
        CHECK(rig.fell.empty() && rig.announced.size() == 1);   // the one notice was for the first reply
        CHECK(!watch.cooling() && watch.kind().empty());
        rig.claude_error.reset();
        CHECK(!rig.ask(stream) && rig.words == "Claude says hi." && rig.claude_calls == 2);
    }
    // 18. A local model that ends without a word and without an error has carried nothing on either: no note, no pause,
    // and the person is told both halves instead of being shown a blank reply.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        rig.local_silent = true;
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "local");
        CHECK(error && error->message == "Claude is too busy, and the model on this PC could not carry on. It ended without writing a word.");
        CHECK(rig.words.empty() && rig.local_calls == 1);
        CHECK(rig.fell.empty() && rig.announced.empty() && !watch.cooling());
    }
    // 18b. The same silence after the person pressed Stop has nothing to explain: no error.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        rig.local_silent = true;
        rig.inside_local = [&rig] { rig.cancelled = true; };  // Stop is pressed as the model on this PC starts
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream) && rig.words.empty() && rig.local_calls == 1);
        CHECK(rig.fell.empty() && rig.announced.empty() && !watch.cooling());
    }
    // 18c. While Claude is being left alone, a silent model forgets the pause too, and the error names the limit it was.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        watch.trip("credits");
        rig.local_silent = true;
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "local");
        CHECK(error && error->message == "Claude is out of credits, and the model on this PC could not carry on. It ended without writing a word.");
        CHECK(rig.claude_calls == 0 && rig.local_calls == 1 && !watch.cooling());
    }
    // 18d. While Claude is being left alone, Stop pressed before the model on this PC writes a word is no error, and it is
    // no news about Claude either: the pause runs on, with the limit it was. (Only a model that failed forgets the pause.)
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        watch.trip("credits");
        rig.local_silent = true;
        rig.inside_local = [&rig] { rig.cancelled = true; };  // Stop is pressed as the model on this PC starts
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream) && rig.words.empty());
        CHECK(rig.claude_calls == 0 && rig.local_calls == 1);
        CHECK(rig.fell.empty() && rig.announced.empty());
        CHECK(watch.cooling() && watch.kind() == "credits");
    }
    // 18e. While Claude is being left alone, the model on this PC fails and Stop is pressed as it fails: the person asked
    // to stop, but the model did fail, so the error is still told (both halves) and the pause is forgotten, as in 17.
    // (Stop only silences a model that ended without a word and without an error.)
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        watch.trip("credits");
        rig.local_error = UpstreamError{"local", "The local model stopped."};
        rig.inside_local = [&rig] { rig.cancelled = true; };  // Stop is pressed as the model on this PC starts
        const Streamer stream = rig.build();
        const std::optional<UpstreamError> error = rig.ask(stream);
        CHECK(error && error->kind == "local");
        CHECK(error && error->message == "Claude is out of credits, and the model on this PC could not carry on. The local model stopped.");
        CHECK(rig.claude_calls == 0 && rig.local_calls == 1 && rig.words.empty());
        CHECK(rig.fell.empty() && rig.announced.empty());
        CHECK(!watch.cooling() && watch.kind().empty());
    }
    // 18f. While Claude is being left alone, another reply forgets the pause (its local model failed) just as this one asks
    // which model to carry on with: this one still carries on, and its note names the limit the pause was for ("credits"),
    // not a default. The question and the limit are read together, so no other reply can come between them.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        watch.trip("credits");
        rig.inside_choose = [&watch] { watch.clear(); };
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream) && rig.words == "Local says hi.");
        CHECK(rig.claude_calls == 0 && rig.local_calls == 1 && rig.chooses == 1);
        CHECK((rig.fell == std::vector<std::string>{"qwen3:4b:credits"}));
        CHECK(rig.announced.empty());  // the person was told by the reply that met the limit, not by this one
    }
    // 19. Two replies meet the limit together (the second is asked while the first model is still starting): both are
    // answered by the model on this PC and both carry the note, but the person is told once, by whoever wrote first.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig first, second;
        first.watch = &watch;
        second.watch = &watch;
        first.claude_error = UpstreamError{"rate", "Rate limit reached."};
        second.claude_error = UpstreamError{"rate", "Rate limit reached."};
        const Streamer other = second.build();
        first.inside_local = [&] { CHECK(!second.ask(other)); };
        const Streamer stream = first.build();
        CHECK(!first.ask(stream));
        CHECK(first.words == "Local says hi." && second.words == "Local says hi.");
        CHECK(first.claude_calls == 1 && second.claude_calls == 1);  // neither knew yet that Claude had said no
        CHECK((first.fell == std::vector<std::string>{"qwen3:4b:rate"}));
        CHECK((second.fell == std::vector<std::string>{"qwen3:4b:rate"}));
        CHECK(first.announced.size() + second.announced.size() == 1);
        CHECK(second.announced.size() == 1);  // the second wrote its first word before the first did
        CHECK(watch.cooling());
    }
    // 19b. Replies that meet the limit on different threads at the same moment: exactly one of them is told it came first,
    // every time. The clock takes a couple of milliseconds, as a slow one could, and the watch reads the pause before it
    // asks the clock: with no lock every thread would be inside at once and read "not cooling", so all eight would be the
    // first, in the very first round, on any number of cores. The rounds are few because each waits for eight turns of
    // that clock.
    {
        constexpr int kThreads = 8;
        int wrong_rounds = 0;
        for (int round = 0; round < 25; ++round) {
            LimitWatch watch([] {
                std::this_thread::sleep_for(std::chrono::milliseconds(2));
                return int64_t{7000000};
            });
            std::atomic<int> ready{0};
            std::atomic<bool> go{false};
            std::atomic<int> firsts{0};
            std::vector<std::thread> threads;
            for (int i = 0; i < kThreads; ++i) {
                threads.emplace_back([&] {
                    ++ready;
                    while (!go.load()) std::this_thread::yield();
                    if (watch.trip("rate")) ++firsts;
                });
            }
            while (ready.load() < kThreads) std::this_thread::yield();
            go = true;
            for (std::thread& thread : threads) thread.join();
            if (firsts.load() != 1 || !watch.cooling()) ++wrong_rounds;
        }
        CHECK(wrong_rounds == 0);
    }
    // 20. A reply that goes straight to the local model (Claude is being left alone) does not start the two minutes again:
    // they run from the first no, so Claude is tried again when they are over, even in a long talk.
    {
        LimitWatch watch([&clock] { return clock; });
        Rig rig;
        rig.watch = &watch;
        rig.claude_error = UpstreamError{"rate", "Rate limit reached."};
        const Streamer stream = rig.build();
        CHECK(!rig.ask(stream));  // the first no, at this moment
        for (int i = 0; i < 5; ++i) {
            clock += kLimitCoolMs / 5 - 1;
            CHECK(!rig.ask(stream) && rig.words == "Local says hi.");
        }
        CHECK(rig.claude_calls == 1 && watch.cooling());
        clock += 5;  // a little more than the two minutes since the first no
        rig.claude_error.reset();
        CHECK(!rig.ask(stream) && rig.words == "Claude says hi." && rig.claude_calls == 2);
    }
}

}  // namespace

void test_fallback() {
    check_errors();
    check_pick();
    check_request();
    check_trimming();
    check_search_rules();
    check_watch();
    check_streamer();
}
