// One chat turn: validate, save the person's message, run the passes, stream each reply, then save every answer.
//
// A turn is one reply to one message. With a work timer, or with tools whose results the bot is owed, it runs more passes
// after the first (see work.h). Each pass is streamed and saved, its <tool> blocks run, and the app sends the bot its
// next message by itself. Without either, it is one pass, as before.
#pragma once

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "console.h"
#include "json.h"
#include "notify.h"
#include "reminders.h"
#include "settings.h"
#include "skills.h"
#include "store.h"
#include "todos.h"
#include "upstream.h"
#include "web.h"
#include "work.h"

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

// Sends the request and streams the reply text through on_text (false from it means stop).
// Claude (Upstream), a model on this PC (LocalAi) and a Lightning agent (ConsoleStreamer) all fit this shape.
using Streamer = std::function<std::optional<UpstreamError>(
    const std::string& key, const Json& request, const std::function<bool(const std::string&)>& on_text,
    const std::function<bool()>& cancelled, Usage& usage)>;

// What the app gives a reply: the settings and services it may use. Taken from the app when the reply begins.
struct TurnOptions {
    int64_t minute_ms = kMinuteMs;          // how long "a minute" of work time lasts (the tests make it short)
    ToolSettings tools;                     // what the bots may do
    Notifier* notifier = nullptr;           // notices: from tools, from reminders and from the end of a timed run
    Reminders* reminders = nullptr;         // the remind tool
    std::function<int64_t()> now_ms;        // epoch milliseconds; the system clock when empty
    std::function<uint32_t(uint32_t)> rng;  // a number from 0 to n-1 for dice; random when empty
    // A teammate answers through the same kinds of stream as the lead: Claude with the saved key, or a model on this
    // PC. The app fills these in, so the engine never reaches into the app.
    Streamer claude_stream;                               // a teammate on Claude
    Streamer local_stream;                                // a teammate on a model on this PC
    ConsoleDefault console_default;                       // the Console agent that answers every bot, when switched on
    std::function<std::optional<std::string>()> get_key;  // the saved key (nothing if none); throws if unreadable
    const Skills* skills = nullptr;  // the skill library: the skills a bot or a chat holds are read from it
    // Reading web pages (the read_page tool, see web.h). Both are for the tests: web_policy lets a stand-in site on this
    // PC be read, and web_fetch replaces the network. Left alone, a bot reads the real web, and never this PC.
    WebPolicy web_policy;
    WebFetchFn web_fetch;
};

// One teammate in a team chat: its bot, its model, and the instructions it answers with.
struct Teammate {
    std::string id;
    std::string name;
    std::string model;   // as the bot keeps it: a Claude model, or "local:" and an Ollama name
    bool local = false;  // a model on this PC
    std::string system;  // the teammate's own instructions, then the note that it answers for the lead
};

struct Turn {
    std::string chat_id;
    std::string assistant_id;  // the id of the first answer; later passes get their own ids
    std::string model;         // what the chat uses: a Claude model, or "local:" and an Ollama name
    std::string key;           // empty for a local model
    Json request;              // the Messages API body (for a local model, its model is the bare Ollama name)
    CancelFlag cancel;
    bool local = false;
    TodoList todos;            // the chat's list when the reply began

    std::string bot_id;
    std::string bot_name;
    bool intro = false;          // the first message of a new bot: the bot introduces itself
    bool console = false;        // a Lightning turn: the Console agent answers, and no Aether tools are offered
    ConsoleAgent console_agent;  // the Console agent and this chat's session (console turns only)
    bool tools_on = false;       // the bot may use Aether tools in this reply
    bool think = false;          // Claude thinks harder and the thinking summary is shown (Claude replies only)
    bool search = false;         // Claude may search the web in this reply (Claude replies only)
    WorkPlan work;               // the work timer (off unless the person chose one)
    std::filesystem::path workspace;  // this chat's folder for files (made when a tool first needs it)
    std::vector<std::string> notes;   // what the bot saved earlier, in order
    // A team chat: the team's id and name, and its teammates in team order. The lead is the bot above.
    std::string team_id;              // "" for a normal chat
    std::string team_name;
    std::vector<Teammate> teammates;
    // The teammates may write, read and list files in the team's folder (Settings let bots use files). Then each works
    // on its task with those tools, and the lead is told how to run a project. Otherwise a teammate answers once.
    bool teammate_files = false;
};

// For a local model: nothing if Ollama is running and has the model, else why not.
using LocalCheck = std::function<std::optional<TurnError>(const std::string& tag)>;

// Checks the request, saves the person's message (for an intro, a hidden request for the introduction instead), and
// fills in the Turn. get_key returns the saved key (nothing if none) and throws std::runtime_error if it cannot be read;
// it is not asked for when the chat uses a local model. Throws TurnError or NotFound.
Turn start_turn(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& get_key,
                const LocalCheck& check_local, const std::string& lightning, const std::string& chat_id,
                const Json& body, const TurnOptions& options);

// Runs the passes and emits their events through emit, which returns false once the page has gone. The <tool>,
// <progress>, <done>, <todos> and <next> blocks are cut out of the text and become events and chips, and never reach the
// page. A reply with Think on also sends "thought" events (pieces of the thinking summary, which no filter reads), and
// one with Search on sends "search" (the words of a search) and "sources" (the pages found or cited so far). Each pass's
// message keeps them as thought, thoughtMs, searches and sources. Always saves what was produced and frees the chat.
void run_turn(Store& store, ActiveStreams& active, const Streamer& stream, const Turn& turn,
              const TurnOptions& options, const std::function<bool(const Json&)>& emit);

}  // namespace aether
