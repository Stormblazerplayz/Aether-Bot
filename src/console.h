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
    std::string briefing;        // who the bot is (its name, instructions, notes), told to the agent; empty when nothing to tell
    std::string briefed;         // the hash of the briefing this chat's session was last told (empty when never)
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

// Called with the hash of the briefing the session has just been told ("" when it was told to forget it).
using ConsoleBriefed = std::function<void(const std::string& hash)>;

// With a briefing, the agent is told who the bot is: in the session's first message, and again whenever the briefing
// has changed since (agent.briefed holds what the session was last told; briefed is called after the Console took
// the message). A session made for a chat that already has messages also gets those, as a short catch-up.
ConsoleStreamer make_console_streamer(const ApiEndpoint& endpoint, ConsoleAgent agent, ConsoleSave save_session,
                                      ConsoleBriefed briefed = nullptr);

// The first 16 hex digits of the briefing's SHA-256, or "" for an empty briefing.
std::string briefing_hash(const std::string& briefing);

// What the agent is told about the bot that is answering through it: a bot called name, with its own instructions and
// notes (oldest first) and the rules it follows. Empty when there is nothing to say: no instructions, no notes, no
// rules, and the name is empty or "Lightning" (the agent already is Lightning).
std::string console_briefing(const std::string& bot_name, const std::string& instructions,
                             const std::vector<std::string>& notes, const std::string& rules);

// The messages before the newest user message of a Messages-style request, as a short transcript for an agent that
// has not seen them. Each message is cut at 1500 characters and the whole at 12000 (the newest are kept, and the
// block says when older ones were left out). A picture shows as "[a picture]". Empty when there is nothing earlier.
std::string console_catchup(const Json& request);

// The one text sent to the agent: the briefing (when send_briefing and it is not empty), then the earlier messages
// (when not empty), then what the person wrote.
std::string console_message(const std::string& briefing, bool send_briefing, const std::string& earlier,
                            const std::string& text);

// Which agent answers a chat. A bot with its own Console agent switched on always uses it. Otherwise, when the person
// has switched on "all bots", the default agent answers - except in a team chat and on a model that runs on this PC,
// which keep their own way.
struct ConsoleDefault {
    bool all_bots = false;
    std::string agent_id;
    std::string environment_id;
    std::string agent_name;
};

struct ConsoleChoice {
    bool on = false;
    bool from_default = false;
    std::string agent_id;
    std::string environment_id;
};

ConsoleChoice choose_console(bool bot_on, const std::string& bot_agent_id, const std::string& bot_environment_id,
                             const ConsoleDefault& all, bool in_team, bool local_model);

}  // namespace aether
