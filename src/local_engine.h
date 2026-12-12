// Aether's own model: runs a GGUF file with Tide, instead of calling Claude.
//
// It takes the same request the Claude client takes (a Messages API body) and streams text the
// same way, so the chat code does not care which one answered. It also runs a small agent:
// the model may ask for a web search with a <tool_call>, the search runs, and the model reads
// the results before it answers. At most kMaxSearches per reply.
#pragma once

#include <atomic>
#include <cstddef>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "json.h"
#include "todos.h"
#include "upstream.h"

namespace tide {
class Model;
}

namespace aether {

class LocalEngine {
public:
    static constexpr int kMaxSearches = 3;
    static constexpr int kMaxTodoCalls = 8;  // to-do calls the model may make in one reply
    static constexpr int kMaxNewTokens = 1500;
    static constexpr int kMaxReviewRetries = 2;  // the checker may send a reply back this many times

    // Loads the model. Returns false and says why in error if it cannot be used.
    bool load(const std::string& path, bool stream, std::string& error);
    bool loaded() const { return model_ != nullptr; }
    std::string name() const;  // the model's name from its file, for the page

    // Same contract as Upstream::stream: on_text gets each piece, return false to stop.
    std::optional<UpstreamError> stream(const Json& body, const std::function<bool(const std::string&)>& on_text,
                                        const std::function<bool()>& cancelled, Usage& usage);

    // Runs a single short reply, to check the file works.
    std::optional<UpstreamError> ping();

    // The search function (injected so tests need no network). Returns the text the model reads.
    using SearchFn = std::function<std::optional<std::string>(const std::string& query, std::string& error)>;
    void set_search(SearchFn fn) { search_ = std::move(fn); }

    using TodoFn = std::function<TodoReply(const std::string& action, const std::string& text, const std::string& id)>;
    void set_todo(TodoFn fn) { todo_ = std::move(fn); }

    // Tests only: replaces the model's words with these, one character at a time, round by round
    // (a round is one answer, and a new round starts after each search). Empty turns this off.
    void set_script(std::vector<std::string> rounds) { script_ = std::move(rounds); }

    // A seed for sampling. Fixed in tests so the output is repeatable.
    void set_seed(unsigned long long seed) { seed_ = seed; }

    LocalEngine();
    ~LocalEngine();

private:
    std::unique_ptr<tide::Model> model_;
    std::mutex lock_;  // one reply at a time: the model keeps one conversation
    SearchFn search_;
    TodoFn todo_;
    unsigned long long seed_ = 0;
    std::vector<std::string> script_;
    size_t script_round_ = 0;
    size_t script_pos_ = 0;
};

// Pure helpers, exposed for the tests.

// The messages of a Messages API body, as plain role/content pairs. Images become "[image]".
struct PlainMessage {
    std::string role;
    std::string content;
};
std::vector<PlainMessage> plain_messages(const Json& body, std::string* system_out = nullptr);

// How many leading bytes of text are safe to show now. A tail that could still turn into
// "<tool_call>" is held back until the next piece says what it is.
size_t safe_to_emit(const std::string& text);

// The JSON description of the web_search tool, in the form the model's template expects.
std::string web_search_tool_json();

// Reads a tool call's arguments: {"name":"web_search","arguments":{"query":"..."}}.
bool parse_search_call(const std::string& call, std::string& query);
std::string todo_tool_json();
bool parse_todo_call(const std::string& call, std::string& action, std::string& text, std::string& id);

}  // namespace aether
