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
#include "upstream.h"

namespace tide {
class Model;
}

namespace aether {

class LocalEngine {
public:
    // Tools besides web_search (for example a connector's). definition is one tool in the form
    // web_search_tool_json() gives. run gets the call's arguments and returns the text the model
    // reads, or sets error and returns nothing. A name may not be "web_search" or repeat another.
    struct AgentTool {
        std::string name;
        std::string definition;
        std::function<std::optional<std::string>(const Json& arguments, std::string& error)> run;
        std::function<std::string(const Json& arguments)> note;  // the line shown in the chat; optional
    };
    static constexpr int kMaxSearches = 3;      // with only the built-in web search
    static constexpr int kMaxToolCalls = 12;    // with the tools the app passes in
    static constexpr int kMaxNewTokens = 1500;
    static constexpr int kContextTokens = 8192; // the longest conversation kept, if the model allows it

    // Loads the model. Returns false and says why in error if it cannot be used. memory_budget_mb caps
    // the RAM the weights use (0: no cap); below it the rest is read again from the file as needed.
    bool load(const std::string& path, bool stream, std::string& error, int memory_budget_mb = -1);
    bool loaded() const { return model_ != nullptr; }
    std::string name() const;  // the model's name from its file, for the page

    // Same contract as Upstream::stream: on_text gets each piece, return false to stop.
    // tools, when given, are the only tools the model is told about (web search included, if it is
    // one of them); without it the built-in web search and set_tools' tools are used.
    std::optional<UpstreamError> stream(const Json& body, const std::function<bool(const std::string&)>& on_text,
                                        const std::function<bool()>& cancelled, Usage& usage,
                                        const std::vector<AgentTool>* tools = nullptr);

    // Runs a single short reply, to check the file works.
    std::optional<UpstreamError> ping();

    // The search function (injected so tests need no network). Returns the text the model reads.
    using SearchFn = std::function<std::optional<std::string>(const std::string& query, std::string& error)>;
    void set_search(SearchFn fn) { search_ = std::move(fn); }

    void set_tools(std::vector<AgentTool> tools) { extra_tools_ = std::move(tools); }

    // Tests only: replaces the model's words with these, one character at a time, round by round
    // (a round is one answer, and a new round starts after each search). Empty turns this off.
    void set_script(std::vector<std::string> rounds) { script_ = std::move(rounds); }

    // A seed for sampling. Fixed in tests so the output is repeatable.
    void set_seed(unsigned long long seed) { seed_ = seed; }

    LocalEngine();
    ~LocalEngine();

private:
    const AgentTool* find_tool(const std::vector<AgentTool>& list, const std::string& name) const;

    std::unique_ptr<tide::Model> model_;
    std::mutex lock_;  // one reply at a time: the model keeps one conversation
    SearchFn search_;
    std::vector<AgentTool> extra_tools_;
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

// Reads any tool call: its name (1 to 64 characters) and its arguments, which must be an object.
bool parse_tool_call(const std::string& call, std::string& name, Json& arguments);

// How many of the oldest messages to leave out so the rest fits: count(i) gives the tokens of the
// conversation without its first i messages (the system message is never one of them). Keeps at
// least the last message. Returns the number to drop, or -1 if even the last message alone is too long.
int messages_to_drop(size_t message_count, const std::function<size_t(size_t dropped)>& count, size_t limit);

}  // namespace aether
