#include "fallback.h"

#include <algorithm>
#include <chrono>
#include <deque>
#include <utility>

#include "config.h"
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

struct Line {
    std::string role;
    std::string text;
};

// The words of one message: a plain text, or the text blocks of a list of blocks (images and the rest are left out).
std::string words_of(const Json& content) {
    if (content.is_string()) return content.str();
    std::string text;
    for (const Json& block : content.items()) {
        if (block.get_str("type") != "text") continue;
        const std::string piece = block.get_str("text");
        if (piece.empty()) continue;
        if (!text.empty()) text += "\n";
        text += piece;
    }
    return text;
}

int64_t system_now_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
        .count();
}

}  // namespace

bool is_usage_limit(const UpstreamError& error) { return error.kind == "rate" || error.kind == "credits"; }

std::optional<std::string> pick_fallback_model(const std::vector<InstalledModel>& installed, double total_gb) {
    const InstalledModel* best = nullptr;
    double best_need = 0;
    for (const InstalledModel& model : installed) {
        if (model.name.empty() || cannot_chat(model.name)) continue;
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
    const std::string system = request.get_str("system");
    // The history, as plain text. A message with nothing left (it held only an image) is dropped, and the turns that
    // are now side by side with one speaker are joined, so the model sees a plain conversation.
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

int64_t LimitWatch::now() const { return now_ ? now_() : system_now_ms(); }

void LimitWatch::trip(const std::string& kind) {
    std::lock_guard<std::mutex> guard(lock_);
    until_ = now() + kLimitCoolMs;
    kind_ = kind;
}

bool LimitWatch::cooling() const {
    std::lock_guard<std::mutex> guard(lock_);
    return until_ > 0 && now() < until_;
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

Streamer with_fallback(Streamer claude, FallbackHooks hooks) {
    return [claude = std::move(claude), hooks = std::move(hooks)](
               const std::string& key, const Json& request, const std::function<bool(const std::string&)>& on_text,
               const std::function<bool()>& cancelled, Usage& usage) -> std::optional<UpstreamError> {
        const auto carry_on = [&](const std::string& tag, const std::string& kind) {
            if (usage.on_fallback) usage.on_fallback(tag, kind);
            return hooks.local(key, local_request(request, tag), on_text, cancelled, usage);
        };
        // Claude said no a moment ago: the local model answers at once, unless it has gone away since.
        if (hooks.watch && hooks.watch->cooling() && hooks.choose) {
            if (const std::optional<std::string> tag = hooks.choose()) return carry_on(*tag, hooks.watch->kind());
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
        const bool first = !hooks.watch || !hooks.watch->cooling();
        if (hooks.watch) hooks.watch->trip(error->kind);
        if (first && hooks.announce) hooks.announce(*tag, error->kind);
        return carry_on(*tag, error->kind);
    };
}

}  // namespace aether
