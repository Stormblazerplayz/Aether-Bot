// Tools a bot can use while it answers: show a notification, set a reminder, tell the time, calculate, roll dice, keep a
// note, write, read and list files in the chat's own folder, run the person's tests, and open web pages.
//
// A bot calls a tool the way it keeps the to-do list: with a block of plain text at the start of a line, so every
// model can do it, Claude or a small one on this PC.
//
//   <tool>
//   name: write_file
//   path: hello.py
//   ---
//   print("hello")
//   </tool>
//
// The lines before --- are fields (field: value); what follows --- is the text (a file's words, a note). Tools with one
// plain argument can skip the fields:   <tool>\ncalc\n2+2*3\n</tool>   A block that starts with { is read as JSON.
//
// The block never reaches the page: TagFilter cuts it out of the reply while it streams in. The app runs it when the
// reply is over and sends the bot the result in its next message (see turn.cpp).
#pragma once

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "json.h"
#include "notify.h"
#include "reminders.h"
#include "settings.h"
#include "store.h"
#include "team.h"
#include "todos.h"
#include "web.h"

namespace aether {

inline constexpr int kMaxToolsPerPass = 8;             // blocks run from one reply; the rest are turned down
inline constexpr size_t kMaxFileBytes = 200000;        // one file in the chat's folder
inline constexpr size_t kMaxWorkspaceFiles = 60;
inline constexpr size_t kMaxWorkspaceBytes = 5 * 1024 * 1024;
inline constexpr size_t kMaxReadChars = 20000;         // read_file hands back this much at most
inline constexpr size_t kMaxListed = 200;
inline constexpr size_t kMaxPathChars = 120;
inline constexpr size_t kMaxNameChars = 64;            // one part of a path
inline constexpr int kMaxPathDepth = 4;                // folders deep
inline constexpr size_t kToolOutputChars = 6000;       // what a test run hands back at most
inline constexpr size_t kToolOutputHead = 1500;        // ... of which this many from the start, the rest from the end
inline constexpr int kNotifiesPerRun = 5;              // a bot cannot flood the desktop
inline constexpr size_t kMaxNotes = 30;
inline constexpr size_t kNoteChars = 200;
inline constexpr size_t kMaxExpressionChars = 200;
inline constexpr int kMaxDice = 100;
inline constexpr int kMaxDiceSides = 1000;

// ---- reading a tool block

struct ToolCall {
    std::string name;                                   // lowercase
    std::vector<std::pair<std::string, std::string>> args;  // the fields, in order, keys lowercase
    std::string body;                                   // the text after ---, or the lines that are not fields

    std::string arg(std::string_view key) const;        // empty when it is missing
    bool has(std::string_view key) const;
};

// False, with the reason (worded for the bot), when the block cannot be read as a tool call.
bool parse_tool_block(std::string_view block, ToolCall& out, std::string& problem);

// ---- running tools

struct ToolResult {
    std::string name;     // the tool, as asked
    std::string label;    // short, for the chip: "notify", "write_file hello.py"
    bool ok = false;
    std::string text;     // what the bot is told
    std::string summary;  // one short line for the person
    std::string path;     // write_file, when the file was written: its cleaned path in the folder
    // read_page, when a page was read: its address (after redirects) and title for the chip, and the addresses the bot
    // was shown by it (the turn engine saves them, so a later reply may open them too). For a form that was sent the
    // address is the one the form sent to, with its words in it, even when the site then sent the reader on.
    std::string url;
    std::string title;
    std::vector<std::string> seen;
};

// What the lead asked a teammate to do: a new task, or a send-back of an earlier answer with the lead's fixes.
struct HandoffRequest {
    size_t teammate = 0;    // index in the team (0 is the first teammate, after the lead)
    std::string job;        // the task as the lead wrote it; for a send-back, the fixes
    int round = 1;          // 1 for a new task; a send-back is one round after the task it sends back
    int redo_number = 0;    // a send-back: the number of the task it sends back (0 for a new task)
    std::string redo_of;    // a send-back: the board id of that task
    std::string earlier;    // a send-back: the answer that is sent back, as the lead was given it
    std::string earlier_task;  // a send-back: the task that answer was for, as the lead first wrote it (not the fixes)
    size_t order = 0;       // its place among the hand-offs of one message that start together (0 is the first)
};

// What a hand_off got back: the teammate's answer, or why there is none. Stop and a failed answer both come back here,
// so the lead's tool result can say which it was.
struct HandoffOutcome {
    bool answered = false;  // the teammate answered; answer holds its text, already cut to the limit
    bool stopped = false;   // Stop was pressed before the teammate answered
    std::string answer;
    std::string problem;    // why the teammate did not answer, worded for the bot
    std::vector<std::string> files;  // the files the teammate wrote while it worked, in order, each once
    std::string task_id;    // the board record of the task, when one was made
};

// Gives a job to a teammate in the team. Set in a team chat only. It may be called from several threads at once: the
// tasks the lead hands off in one message are worked on at the same time.
using HandoffFn = std::function<HandoffOutcome(const HandoffRequest&)>;

// One answered hand-off of this reply, numbered from 1 in the order the lead was given the results. The lead sends an
// answer back by number (redo: N). Only a task that was answered has an entry, so every entry has an answer.
struct HandoffEntry {
    int number = 0;
    size_t teammate = 0;
    std::string task_id;
    std::string task;        // the task as the lead first wrote it (a send-back keeps the task it sends back)
    std::string answer;      // as the lead was given it
    int round = 1;
    // 0: not sent back yet. -1: a send-back of it is being worked on right now (a second one is refused). Above 0: the
    // number of the send-back that followed.
    int sent_back_as = 0;
};

struct ToolContext {
    ToolSettings settings;
    std::filesystem::path workspace;  // this chat's folder; made when a tool first needs it
    Notifier* notifier = nullptr;
    Reminders* reminders = nullptr;
    Store* store = nullptr;
    std::string bot_id;
    std::string bot_name;
    std::string chat_id;              // the chat being answered: search_chats and read_chat never look in it
    const std::atomic<bool>* cancel = nullptr;      // Stop was pressed: end a test run at once
    std::function<int64_t()> now_ms;                // epoch milliseconds (the system clock when empty)
    std::function<uint32_t(uint32_t)> rng;          // a number from 0 to n-1 (random when empty)
    int notifies_left = kNotifiesPerRun;
    // A team chat only: the hand_off tool. handoff gives a job to a teammate, and the names are the teammates in
    // team order. The two counts are the hand-offs this message and this reply may still make.
    HandoffFn handoff;
    std::vector<std::string> teammate_names;
    std::vector<std::string> teammate_ids;  // their bot ids, in the same order (empty outside a team chat)
    int handoffs_pass_left = kHandoffsPerPass;
    int handoffs_reply_left = kHandoffsPerTurn;
    std::vector<HandoffEntry> handoff_log;  // this reply's hand-offs that reached a teammate, in numbered order
    // A teammate's own context while it works on a task: it may write, read and list files in the team's folder, and
    // every other tool is turned down.
    bool teammate = false;
    // read_page: the pages this reply has read and the addresses it may open (see web.h), shared by all its passes. The
    // turn engine makes it; without one the tool says it is not available. web_fetch gets a page (the real fetch when
    // empty; the tests give their own).
    std::shared_ptr<WebSession> web;
    WebFetchFn web_fetch;
};

ToolResult run_tool(const ToolCall& call, ToolContext& ctx);

// A hand_off split in two, so the turn engine can run the hand-offs of one message at the same time and still give the
// results in block order. plan_hand_off checks the block in order and spends the reply's and the message's counts; a
// refused block has its result ready. finish_hand_off turns a teammate's outcome into the lead's result, numbers the task
// and adds it to ctx.handoff_log. run_tool does both for a hand_off block, with ctx.handoff in between.
struct HandoffPlan {
    bool ready = false;      // the block is fine: request says what to give out
    ToolResult refused;      // when it is not ready: the result the lead is given
    HandoffRequest request;
    std::string name;        // the teammate, as the team lists it
};
HandoffPlan plan_hand_off(const ToolCall& call, ToolContext& ctx);
ToolResult finish_hand_off(const HandoffPlan& plan, const HandoffOutcome& outcome, ToolContext& ctx);

// The results as the bot reads them in its next message.
std::string render_results(const std::vector<ToolResult>& results);

// What a bot is told about its tools. Empty when tools are off. notes are what it saved earlier (shown to it in every
// chat). compact is the short form for a small model on this PC.
std::string tools_instructions(const ToolSettings& settings, bool compact, const std::vector<std::string>& notes);

// What a teammate is told about its tools while it works on a task: write_file, read_file and list_files in the team's
// folder, and how many messages it has. compact is the short form for a small model on this PC.
std::string teammate_tools_instructions(bool compact);

// The notes saved on a bot (tidied).
std::vector<std::string> bot_notes(const Json& bot);

// ---- the notes as a person changes them (Memory, in the bot editor): add one, edit one, delete one

enum class NoteChangeKind { Add, Edit, Remove };

struct NoteChange {
    NoteChangeKind kind = NoteChangeKind::Add;
    size_t index = 0;  // Edit and Remove: which note, counting from 0 (the oldest)
    std::string was;   // Edit and Remove: the words the person saw there, so a note that changed meanwhile is not hit
    std::string text;  // Add and Edit: the new words, cleaned the way notes are kept, never cut
};

// Reads a change from a request body: {"change": "add" | "edit" | "remove", "text": ..., "index": ..., "was": ...}.
// "text" is for add and edit; "index" and "was" are for edit and remove. Strict, like the rest of the API: nothing is
// cut or guessed, so a note over kNoteChars is refused, not shortened. Returns "" when it reads fine, else what is
// wrong, in plain words.
std::string read_note_change(const Json& body, NoteChange& out);

enum class NoteOutcome {
    Done,     // the notes were changed
    Refused,  // the change is not allowed: the notes are full, or the words are already a note
    Changed   // the notes are not the way the person saw them: the bot wrote or forgot something meanwhile
};

// Applies the change to notes (as bot_notes gives them). Unless the outcome is Done the notes are as they were and
// problem says what is wrong. A repeat is a note with the same words in another letter case or with other spacing.
NoteOutcome apply_note_change(std::vector<std::string>& notes, const NoteChange& change, std::string& problem);

inline TagFilter make_tool_filter() { return TagFilter("<tool>", "</tool>", true, true); }

// ---- the pieces, public so they can be tested to the digit

// The value of an arithmetic expression (+ - * / % ^ **, brackets, pi, e, sqrt abs round floor ceil sin cos tan ln log
// log2 min max pow). False, with the reason, when it is not understood.
bool calculate(std::string_view expression, double& value, std::string& problem);
std::string format_number(double value);  // up to 12 significant digits, no trailing zeros, no exponent for whole numbers

// "2d6+3", "d20", "4d6-1". text says every die and the total.
bool roll_dice(std::string_view spec, const std::function<uint32_t(uint32_t)>& rng, std::string& text,
               std::string& problem);

// "Friday 4 December 2026, 14:05:09 (UTC+00:00)".
std::string format_clock(int64_t epoch_ms, int utc_offset_minutes);
int local_utc_offset_minutes();

// A path the bot gave, made safe: forward slashes, plain characters, at most four folders deep, nothing that leaves the
// folder. clean is the tidied path. False, with the reason, when it is not allowed.
bool clean_workspace_path(std::string_view raw, std::string& clean, std::string& problem);

// Where a cleaned path lives inside the folder. Empty path when it would leave the folder (a link, a junction).
std::filesystem::path workspace_target(const std::filesystem::path& workspace, const std::string& clean);

// The folder's files for the page: [{path, size}], at most kMaxListed, sorted.
Json workspace_listing(const std::filesystem::path& workspace);

// One file of the folder, whole, for the page to show. The answer is the status the page gets: 200 (text is the file),
// 400 (the path is not allowed, or it is a folder), 404 (there is no such file), 413 (bigger than kMaxFileBytes) or 415
// (not plain text). Unless it is 200, problem says what is wrong, worded for the person.
int read_workspace_text(const std::filesystem::path& workspace, std::string_view raw_path, std::string& text,
                        std::string& problem);

struct CommandResult {
    bool started = false;     // false: the command could not be started (problem says why)
    bool timed_out = false;
    bool cancelled = false;
    unsigned long exit_code = 0;
    int64_t elapsed_ms = 0;
    std::string problem;
};

// Runs a command line in cwd with no window and no input, collecting what it prints (output is cleaned to plain UTF-8,
// at most about 64 KB kept). Stops it, and everything it started, after timeout_ms or when cancel becomes true.
CommandResult run_command(const std::wstring& command_line, const std::filesystem::path& cwd, int64_t timeout_ms,
                          const std::atomic<bool>* cancel, std::string& output);

// A long output cut to limit characters: the start, a note, and the end (where a failure usually is).
std::string cut_output(const std::string& text, size_t limit, size_t head);

}  // namespace aether
