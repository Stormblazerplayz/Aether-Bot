// When Claude's usage limit is reached, a reply goes on with a model on this PC (through Ollama) instead of stopping.
//
// The usage limit is the rate limit (once the retries are used up) and an empty balance or a spending limit. It is not
// an outage: a server error or a lost connection still shows as it is. Only a request that Claude refused before it wrote
// a word is taken up again, so no reply is ever half Claude and half something else.
//
// What is decided here is plain functions, so it is tested without Ollama: which error counts, which installed model to
// carry on with, how the request is made for it, and how long Claude is left alone after it said no.
#pragma once

#include <cstdint>
#include <functional>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "json.h"
#include "local_ai.h"
#include "turn.h"
#include "upstream.h"

namespace aether {

// After a usage limit, Claude is left alone for this long and the local model answers at once. Then Claude is tried
// again, so a limit that has lifted is noticed, and a long timed run does not wait out Claude's retries on every pass.
inline constexpr int64_t kLimitCoolMs = 2 * 60 * 1000;

// A request of this many characters (the system text and the history together) is what a local model is given: its
// memory holds 8192 tokens, and the reply needs room too.
inline constexpr size_t kFallbackPromptChars = 18000;
inline constexpr size_t kFallbackMinHistoryChars = 3000;  // the history keeps at least this much, system text or not

// A Claude error that means "no more for now": kind "rate" or "credits".
bool is_usage_limit(const UpstreamError& error);

// Of the models Ollama has, the one to carry on with: it must fit this PC well (local_ai.h), and the biggest of those
// wins, because a bigger model writes better. A model outside the catalog counts by its file size. Models that cannot
// chat (embedding models) are skipped. The tag as Ollama names it, or nothing if no model fits.
std::optional<std::string> pick_fallback_model(const std::vector<InstalledModel>& installed, double total_gb);

// The request Claude was sent, made for a model on this PC: its tag, the same system text and the text of the history,
// cut to what such a model holds. Images, thinking and web search stay behind: a local model reads text only.
Json local_request(const Json& request, const std::string& tag);

// "Claude said no a moment ago." One of these is shared by everything that asks Claude, so the first usage limit is
// noticed by all of it. The clock is the system clock unless a test gives one.
class LimitWatch {
public:
    explicit LimitWatch(std::function<int64_t()> now_ms = {}) : now_(std::move(now_ms)) {}

    void trip(const std::string& kind);  // Claude said no: leave it alone for kLimitCoolMs
    bool cooling() const;                // is it being left alone right now?
    std::string kind() const;            // "rate" or "credits": what it said
    void clear();                        // forget it: a new key, or the switch was turned on again

private:
    int64_t now() const;

    std::function<int64_t()> now_;
    mutable std::mutex lock_;
    int64_t until_ = 0;
    std::string kind_;
};

struct FallbackHooks {
    // The model to carry on with right now (its tag), or nothing: the switch is off, Ollama is not answering, or no
    // installed model fits. Asked each time, because Ollama may start or stop between two replies.
    std::function<std::optional<std::string>()> choose;
    // Streams a reply from a model on this PC. Gets the request made by local_request.
    Streamer local;
    // Told when Claude's limit has just made the app switch over, once for each limit and not for each reply while the
    // watch is cooling: the model tag and the kind of limit. May be empty.
    std::function<void(const std::string& tag, const std::string& kind)> announce;
    LimitWatch* watch = nullptr;  // may be null: then Claude is tried first every time
};

// A streamer that asks Claude first, and asks the local model instead when Claude says its usage limit is reached before
// a word is written. usage.on_fallback (see upstream.h) is called, on the request's thread, before the local model writes.
Streamer with_fallback(Streamer claude, FallbackHooks hooks);

}  // namespace aether
