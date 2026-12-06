// When Claude's usage limit is reached, a reply goes on with a model on this PC (through Ollama) instead of stopping.
//
// The usage limit is the rate limit (once the retries are used up) and an empty balance or a spending limit. It is not
// an outage: a server error or a lost connection still shows as it is. Only a request that Claude refused before it wrote
// a word is taken up again, so no reply is ever half Claude and half something else.
//
// The switch is made known (the note on the reply, the notice on the desktop, the pause on Claude) when the model on this
// PC writes its first word, not before: a model that fails without writing has carried nothing on, so nothing is said
// about it, Claude is asked again next time, and the person is told both halves of what went wrong.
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
// chat (embedding models) are skipped, and so are Ollama's cloud models: they run on Ollama's servers, not on this PC,
// and a reply must not leave it. The tag as Ollama names it, or nothing if no model fits.
std::optional<std::string> pick_fallback_model(const std::vector<InstalledModel>& installed, double total_gb);

// The request Claude was sent, made for a model on this PC: its tag, the same system text and the text of the history,
// cut to what such a model holds. Thinking and web search stay behind: a local model reads text only and has no search,
// so the web rules in the system text give way to a line that says so, and a picture in the history becomes a note that
// it was left out (a turn that held only a picture stays, as that note).
Json local_request(const Json& request, const std::string& tag);

// What Claude said, in a few words for a note: "Claude is out of credits" or "Claude is too busy".
std::string limit_words(const std::string& kind);

// "Claude said no a moment ago." One of these is shared by everything that asks Claude, so the first usage limit is
// noticed by all of it. The clock is a steady one (it does not jump when the PC's clock is set) unless a test gives one.
class LimitWatch {
public:
    explicit LimitWatch(std::function<int64_t()> now_ms = {}) : now_(std::move(now_ms)) {}

    // Claude said no: leave it alone for kLimitCoolMs from now. True when it was not being left alone already, so of two
    // replies that meet the limit together, exactly one is the first and tells the person.
    bool trip(const std::string& kind);
    bool cooling() const;       // is it being left alone right now?
    // What it said ("rate" or "credits") when it is being left alone right now, and nothing when it is not. One read under
    // one lock, so a reply that asks "is it being left alone?" and then "which limit?" cannot be answered by two different
    // moments (another reply may clear the pause between the two questions).
    std::optional<std::string> cooling_kind() const;
    std::string kind() const;   // "rate" or "credits": what it said last (kept after the pause ends, until it is cleared)
    void clear();               // forget it: a new key, the switch was turned on again, or the local model failed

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
    // Told when Claude's limit has made the app switch over, once for each limit and not for each reply while the watch
    // is cooling, and only when the model on this PC has written its first word: the model tag and the kind of limit.
    // May be empty.
    std::function<void(const std::string& tag, const std::string& kind)> announce;
    LimitWatch* watch = nullptr;  // may be null: then Claude is tried first every time
};

// A streamer that asks Claude first, and asks the local model instead when Claude says its usage limit is reached before
// a word is written. usage.on_fallback (see upstream.h) is called, on the request's thread, just before the first word
// of the local model goes out. If the local model fails before it writes anything, the person gets its error with
// Claude's limit in front of it, and Claude is asked again next time.
Streamer with_fallback(Streamer claude, FallbackHooks hooks);

}  // namespace aether
