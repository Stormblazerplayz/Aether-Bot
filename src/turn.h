// One chat turn: validate, save the user's message, stream the reply, then save the answer.
#pragma once

#include <atomic>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>

#include "json.h"
#include "store.h"
#include "upstream.h"

namespace aether {

struct TurnError {
    int status;
    std::string message;
    std::string code;
};

using CancelFlag = std::shared_ptr<std::atomic<bool>>;

// The chats with a reply in progress. Only one reply per chat at a time.
class ActiveStreams {
public:
    CancelFlag add(const std::string& chat_id);  // nullptr if the chat is busy
    void remove(const std::string& chat_id, const CancelFlag& flag);
    bool cancel(const std::string& chat_id);  // false if nothing was running
    void cancel_all();
    size_t size() const;

private:
    mutable std::mutex lock_;
    std::map<std::string, CancelFlag> flags_;
};

// A note added to the system prompt of every reply the person asks for (not background steps): the live
// Windows notifications. The function may return an empty string. Set once by App; nothing is added when unset.
void set_context_note(std::function<std::string()> fn);

struct Turn {
    std::string chat_id;
    std::string assistant_id;
    std::string model;
    std::string key;
    Json request;  // the Messages API body
    CancelFlag cancel;
};

// get_key returns the saved key (nothing if none) and throws std::runtime_error if it cannot be read.
// Throws TurnError or NotFound.
// hidden: the user's message is kept for the model but never shown (work mode's step requests).
Turn start_turn(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& get_key,
                const std::string& lightning, const std::string& chat_id, const Json& body, bool hidden = false);

// Streams the reply through emit(event), which returns false once the page has gone.
// Always saves what was produced and frees the chat.
void run_turn(Store& store, ActiveStreams& active, const Upstream& upstream, const Turn& turn,
              const std::function<bool(const Json&)>& emit);

}  // namespace aether
