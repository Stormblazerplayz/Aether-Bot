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
#include "todos.h"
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
    bool contains(const std::string& chat_id) const;  // a reply is being written
    void cancel_all();
    size_t size() const;

private:
    mutable std::mutex lock_;
    std::map<std::string, CancelFlag> flags_;
};

struct Turn {
    std::string chat_id;
    std::string assistant_id;
    std::string model;  // what the chat uses: a Claude model, or "local:" and an Ollama name
    std::string key;    // empty for a local model
    Json request;       // the Messages API body (for a local model, its model is the bare Ollama name)
    CancelFlag cancel;
    bool local = false;
    TodoList todos;  // the chat's list when the reply began
};

// Sends the request and streams the reply text through on_text (false from it means stop).
// Claude (Upstream) and a model on this PC (LocalAi) both fit this shape.
using Streamer = std::function<std::optional<UpstreamError>(
    const std::string& key, const Json& request, const std::function<bool(const std::string&)>& on_text,
    const std::function<bool()>& cancelled, Usage& usage)>;

// For a local model: nothing if Ollama is running and has the model, else why not.
using LocalCheck = std::function<std::optional<TurnError>(const std::string& tag)>;

// get_key returns the saved key (nothing if none) and throws std::runtime_error if it cannot be read.
// It is not asked for when the chat uses a local model. Throws TurnError or NotFound.
Turn start_turn(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& get_key,
                const LocalCheck& check_local, const std::string& lightning, const std::string& chat_id,
                const Json& body);

// Streams the reply through emit(event), which returns false once the page has gone.
// The <todos> block is cut out of the text and becomes a "todos" event.
// Always saves what was produced and frees the chat.
void run_turn(Store& store, ActiveStreams& active, const Streamer& stream, const Turn& turn,
              const std::function<bool(const Json&)>& emit);

}  // namespace aether
