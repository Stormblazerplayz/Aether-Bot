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
#include "plan_out.h"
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

struct Turn {
    std::string chat_id;
    std::string assistant_id;
    std::string model;  // the model this reply runs on: an API model when the reply goes to the API key
    std::string key;
    Json request;  // the Messages API body
    CancelFlag cancel;
    // Only for a Claude plan reply (plan_out.h). The chat's own model, what to do when the plan is used up, the saved
    // API key that may answer in its place (empty when there is none), and the API model used with it.
    std::string chat_model;
    plan_out::After if_plan_out = plan_out::After::show_error;
    std::string api_key;
    std::string api_model;
    // The line above the reply when it goes to the API key (plan_out.h). Empty when the reply goes to the plan.
    std::string api_note;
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
