#include "fallback.h"

#include <algorithm>
#include <chrono>
#include <deque>
#include <utility>

#include "config.h"
#include "prompts.h"
#include "util.h"

namespace aether {

namespace {

// Models that cannot answer a chat, whatever their size.
bool cannot_chat(const std::string& name) {
    for (const char* mark : {"embed", "bge-", "minilm", "rerank"}) {
        if (find_ci(name, mark) != std::string_view::npos) return true;
    }
    return false;
}

// Ollama's cloud models are named so ("gpt-oss:120b-cloud", "glm-4.6:cloud"). The model list says so too (see
// InstalledModel::cloud), which is checked as well, but a name is enough to know.
bool cloud_name(const std::string& name) {
    for (const char* tail : {"-cloud", ":cloud"}) {
        const size_t n = std::char_traits<char>::length(tail);
        if (name.size() >= n && find_ci(std::string_view(name).substr(name.size() - n), tail) == 0) return true;
    }
    return false;
}

struct Line {
    std::string role;
    std::string text;
};

// Where a picture was, for a model that cannot see one: it is told, so it does not make up what the picture showed.
const char kOnePicture[] = "[A picture was attached here. This model cannot see pictures, so it was left out.]";

std::string pictures_note(size_t count) {
    if (count == 1) return kOnePicture;
    return "[" + std::to_string(count) + " pictures were attached here. This model cannot see pictures, so they were left out.]";
}

// What a local model is told in place of the web rules: it has no search, so it must say so and not pretend.
const char kNoSearch[] =
    "Web work: this reply has no web search. You are a model on this PC and cannot look anything up, open a page or "
    "check a source. When an answer depends on news, prices, dates, versions or a link, say that you cannot check it "
    "and answer from what you know, with how sure you are. Never write a link, a quote or a number you are not sure "
    "of.";

// The same when the bot can open pages (the read_page tool works whichever model writes the reply): there is no search,
// but a page the person wrote or a link a page listed can still be read.
const char kNoSearchPages[] =
    "Web work: this reply has no web search. You are a model on this PC and cannot look anything up on your own. You "
    "can open a page with read_page, but only an address the person wrote or a link a page you read listed. You can "
    "also send a search or filter form such a page showed, as [form N]: put only the words of the search or the "
    "filter in it, never anything private about the person, and know that a [form N] number belongs to the reply "
    "that showed it. When an answer depends on news, prices, dates, versions or a link, and no page you read says "
    "it, say that you cannot check it and answer from what you know, with how sure you are. Never write a link, a "
    "quote or a number you are not sure of.";

// The words of one message: a plain text, or the text blocks of a list of blocks. A picture is left out, and a note says
// where it was (a message that held only a picture is then not empty, so the turn stays in the conversation).
std::string words_of(const Json& content) {
    if (content.is_string()) return content.str();
    size_t pictures = 0;
    for (const Json& block : content.items()) {
        if (block.get_str("type") == "image") ++pictures;
    }
    std::string text;
    const auto add = [&text](const std::string& piece) {
        if (piece.empty()) return;
        if (!text.empty()) text += "\n";
        text += piece;
    };
    bool noted = false;
    for (const Json& block : content.items()) {
        const std::string type = block.get_str("type");
        if (type == "text") {
            add(block.get_str("text"));
        } else if (type == "image" && !noted) {
            noted = true;  // one note for the pictures of a message, where the first of them was
            add(pictures_note(pictures));
        }
    }
    return text;
}

// The system text for a model on this PC. A request that was made with Claude's search tool carries the web rules, which
// tell the bot how to search, read and cite: they go, and the model is told there is no search. The rules come in two
// forms (with the read_page tool and without), and whichever the request carries is the one that is replaced.
std::string system_for_local(const Json& request) {
    std::string system = request.get_str("system");
    bool searched = false;
    for (const Json& tool : request.at("tools").items()) {
        if (tool.get_str("type").rfind("web_search", 0) == 0) searched = true;
    }
    const std::string forms[] = {web_instructions(true), web_instructions(false)};
    const char* notices[] = {kNoSearchPages, kNoSearch};
    for (size_t i = 0; i < 2; ++i) {
        const size_t at = system.find(forms[i]);
        if (at == std::string::npos) continue;
        system.replace(at, forms[i].size(), notices[i]);
        return system;
    }
    if (searched) {
        // The rules are not there to replace: the tools list says whether the bot can open pages.
        const bool pages = system.find("read_page") != std::string::npos;
        if (!trim(system).empty()) system += "\n\n";
        system += pages ? kNoSearchPages : kNoSearch;
    }
    return system;
}

// A steady clock: it does not jump when the PC's clock is set, so Claude is left alone for the time it was meant to be.
int64_t steady_now_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

}  // namespace

bool is_usage_limit(const UpstreamError& error) { return error.kind == "rate" || error.kind == "credits"; }

std::optional<std::string> pick_fallback_model(const std::vector<InstalledModel>& installed, double total_gb) {
    const InstalledModel* best = nullptr;
    double best_need = 0;
    for (const InstalledModel& model : installed) {
        if (model.name.empty() || cannot_chat(model.name) || model.cloud || cloud_name(model.name)) continue;
        const CatalogModel* known = find_catalog_model(model.name);
        const double need = known ? known->need_gb : estimate_need_gb(model.size);
        if (total_gb <= 0 || fit_for(need, total_gb) != Fit::Great) continue;  // only one that is sure to fit
        if (!best || need > best_need || (need == best_need && model.name < best->name)) {
            best = &model;
            best_need = need;
        }
    }
    if (!best) return std::nullopt;
    return best->name;
}

Json local_request(const Json& request, const std::string& tag) {
    const std::string system = system_for_local(request);
    // The history, as plain text. A message with nothing left is dropped, and the turns that are now side by side with
    // one speaker are joined, so the model sees a plain conversation.
    std::deque<Line> lines;
    for (const Json& message : request.at("messages").items()) {
        const std::string role = message.get_str("role");
        const std::string text = words_of(message.at("content"));
        if ((role != "user" && role != "assistant") || trim(text).empty()) continue;
        if (!lines.empty() && lines.back().role == role) {
            lines.back().text += "\n\n" + text;
        } else {
            lines.push_back({role, text});
        }
    }
    // What the model is given is cut to what it holds: the system text stays whole, and the oldest turns go first. The
    // newest turn always stays, and the history starts with a person's turn.
    const size_t room = kFallbackPromptChars > system.size() ? kFallbackPromptChars - system.size() : 0;
    const size_t limit = std::min(config::kLocalHistoryChars, std::max(kFallbackMinHistoryChars, room));
    size_t total = 0;
    for (const Line& line : lines) total += line.text.size();
    while (total > limit && lines.size() > 1) {
        total -= lines.front().text.size();
        lines.pop_front();
    }
    while (lines.size() > 1 && lines.front().role != "user") lines.pop_front();

    Json messages = Json::array();
    for (const Line& line : lines) {
        Json block = Json::object();
        block.set("type", "text");
        block.set("text", line.text);
        Json content = Json::array();
        content.push(std::move(block));
        Json message = Json::object();
        message.set("role", line.role);
        message.set("content", std::move(content));
        messages.push(std::move(message));
    }
    Json out = Json::object();
    out.set("model", tag);
    out.set("max_tokens", config::kMaxOutputTokens);
    out.set("system", system);
    out.set("messages", std::move(messages));
    return out;
}

int64_t LimitWatch::now() const { return now_ ? now_() : steady_now_ms(); }

bool LimitWatch::trip(const std::string& kind) {
    std::lock_guard<std::mutex> guard(lock_);
    // The pause is read before the clock is asked, so a clock that takes a while (a test's) shows two replies that are
    // both in here at once, if the lock is ever missing: both would read "not cooling" and both would be the first.
    const int64_t before = until_;
    const int64_t at = now();
    const bool first = !(before > 0 && at < before);  // decided under the same lock that sets it, so only one is first
    until_ = at + kLimitCoolMs;
    kind_ = kind;
    return first;
}

bool LimitWatch::cooling() const { return cooling_kind().has_value(); }

std::optional<std::string> LimitWatch::cooling_kind() const {
    std::lock_guard<std::mutex> guard(lock_);
    if (!(until_ > 0 && now() < until_)) return std::nullopt;
    return kind_;
}

std::string LimitWatch::kind() const {
    std::lock_guard<std::mutex> guard(lock_);
    return kind_;
}

void LimitWatch::clear() {
    std::lock_guard<std::mutex> guard(lock_);
    until_ = 0;
    kind_.clear();
}

std::string limit_words(const std::string& kind) {
    return kind == "credits" ? "Claude is out of credits" : "Claude is too busy";
}

Streamer with_fallback(Streamer claude, FallbackHooks hooks) {
    return [claude = std::move(claude), hooks = std::move(hooks)](
               const std::string& key, const Json& request, const std::function<bool(const std::string&)>& on_text,
               const std::function<bool()>& cancelled, Usage& usage) -> std::optional<UpstreamError> {
        // The model on this PC writes the reply. Nothing is said about the switch until its first word arrives: the note
        // on the reply, the notice on the desktop and the pause on Claude all wait for it. A model that fails before it
        // has written anything has carried nothing on, so Claude is asked again next time, and the person is told both
        // halves: that Claude said no, and why the model on this PC could not carry on. `trips` is true when Claude has
        // just said no (the pause starts now) and false when it is already being left alone (the pause runs on).
        const auto carry_on = [&](const std::string& tag, const std::string& kind, bool trips) -> std::optional<UpstreamError> {
            bool switched = false;
            const std::optional<UpstreamError> error = hooks.local(
                key, local_request(request, tag),
                [&](const std::string& piece) {
                    if (!switched && !piece.empty()) {
                        switched = true;
                        const bool first = trips && (!hooks.watch || hooks.watch->trip(kind));
                        if (first && hooks.announce) hooks.announce(tag, kind);
                        if (usage.on_fallback) usage.on_fallback(tag, kind);
                    }
                    return on_text(piece);
                },
                cancelled, usage);
            if (switched) return error;
            if (!error && cancelled()) return error;  // the person pressed Stop before a word: there is nothing to explain
            if (!trips && hooks.watch) hooks.watch->clear();  // Claude was being left alone for this model: ask it first next time
            // The kind stays the local one, so the page can offer Local AI. A model that ends with no word and no error has
            // carried nothing on either, and the person is told so instead of being shown a blank reply.
            UpstreamError both = error ? *error : UpstreamError{"local", "It ended without writing a word."};
            both.message = limit_words(kind) + ", and the model on this PC could not carry on. " + both.message;
            return both;
        };
        // Claude said no a moment ago: the model on this PC answers at once, unless it has gone away since.
        // The limit it said is read together with the question, so the note cannot name another limit than the pause was for.
        if (hooks.watch && hooks.choose && hooks.local) {
            if (const std::optional<std::string> kind = hooks.watch->cooling_kind()) {
                if (const std::optional<std::string> tag = hooks.choose()) {
                    return carry_on(*tag, kind->empty() ? std::string("rate") : *kind, false);
                }
            }
        }
        bool wrote = false;
        const std::optional<UpstreamError> error = claude(
            key, request,
            [&](const std::string& piece) {
                if (!piece.empty()) wrote = true;
                return on_text(piece);
            },
            cancelled, usage);
        if (!error || wrote || !is_usage_limit(*error) || cancelled() || !hooks.choose || !hooks.local) return error;
        const std::optional<std::string> tag = hooks.choose();
        if (!tag) return error;  // nothing to carry on with: the person sees what Claude said
        return carry_on(*tag, error->kind, true);
    };
}

}  // namespace aether
