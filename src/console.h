// Lightning on the Claude Console: a bot with this on answers through an agent made in the Console (a Managed Agent),
// instead of through the Messages API. The person makes the agent on the Console (named Lightning, or any name) and
// gives the bot its ids. The conversation lives in a session on the Console, made the first time the chat is used and
// kept in the chat (consoleSession). The person's saved key is the only key used. Sessions are billed by Anthropic on
// top of tokens.
#pragma once

#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "json.h"
#include "upstream.h"

namespace aether {

struct ConsoleAgent {
    std::string agent_id;        // the agent made on the Console
    std::string environment_id;  // where its sessions run
    std::string session_id;      // this chat's session; empty until the first turn makes it
};

// True when both ids are acceptable: the right prefix, then letters, digits, - or _ only, and not too long. False, with
// the reason, otherwise.
bool valid_console_ids(const std::string& agent_id, const std::string& environment_id, std::string& problem);

struct ConsoleLookup {
    struct Item {
        std::string id;
        std::string name;
    };
    std::vector<Item> agents;
    std::vector<Item> environments;
};

// The agents and environments this key can use. Changes nothing on the Console. False, with the reason, when the
// Console cannot be reached or refuses the key.
bool console_lookup(const ApiEndpoint& endpoint, const std::string& api_key, ConsoleLookup& out, std::string& problem);

// Called with the session's id when the streamer makes the session.
using ConsoleSave = std::function<void(const std::string& session_id)>;

// The same shape as Streamer in turn.h. Sends the newest user message in request to the agent's session and passes the
// agent's words through on_text as they arrive. Makes the session on the first call (its id goes to save_session) and
// reuses it after that. Returns why it failed, when it did.
using ConsoleStreamer = std::function<std::optional<UpstreamError>(
    const std::string& key, const Json& request, const std::function<bool(const std::string&)>& on_text,
    const std::function<bool()>& cancelled, Usage& usage)>;

ConsoleStreamer make_console_streamer(const ApiEndpoint& endpoint, ConsoleAgent agent, ConsoleSave save_session);

}  // namespace aether
