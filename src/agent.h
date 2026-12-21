// The agent board: threads Aether can start, switch the model of, message silently and delete, the permission table that
// says which of those it may do on its own, and the log of what it did, with what undoing each entry takes back. This is
// the pure part (no threads, no files, no clock of its own), so it is tested on its own. App (app.cpp) saves it to
// agent.json and runs the loop that picks due threads.
//
// Rules: delete never destroys anything (the thread moves to `archived`), a model must be a real model id, sizes are
// capped, and an action whose permission is "ask" becomes a pending request instead of happening. A pending request
// is the only thing that may ever reach out to the user. An allowed action runs at once and goes into the log, where
// the person can take it back.
#pragma once

#include <functional>
#include <string>
#include <vector>

#include "json.h"

namespace aether::agent {

inline constexpr size_t kMaxActive = 12;         // active or paused threads at once
inline constexpr size_t kMaxArchived = 200;      // archived threads kept
inline constexpr size_t kMaxInbox = 50;          // messages kept per thread
inline constexpr size_t kMaxPending = 20;        // unanswered requests kept
inline constexpr size_t kMaxActivity = 50;       // log entries kept
inline constexpr size_t kMaxText = 4000;         // goal and message length
inline constexpr size_t kMaxNotes = 12;          // step notes kept per thread
inline constexpr size_t kMaxDue = 2;             // threads stepped in one tick
inline constexpr long long kStepGapMs = 60000;   // least time between two steps of one thread
inline constexpr int kMaxSteps = 20;             // steps one thread may take before it is marked done (a spending guard)
inline constexpr int kErrorsBeforePause = 3;     // failed steps in a row before a thread pauses

struct Message {
    long long at_ms = 0;
    std::string from;   // "aether", "you" or a thread name
    std::string text;
    bool read = false;
};

struct Thread {
    std::string id;
    std::string title;
    std::string goal;
    std::string model;
    std::string status = "active";  // active, paused, done, archived
    long long created_ms = 0;
    long long updated_ms = 0;
    long long last_step_ms = 0;
    int steps = 0;
    int errors = 0;           // failed steps in a row
    std::string chat_id;      // the saved chat its steps run in (made on the first step)
    std::vector<Message> inbox;
    std::vector<std::string> notes;  // newest last
};

struct Pending {
    std::string id;
    std::string action;     // create, model, message, delete
    std::string thread_id;  // empty for create
    std::string detail;     // words for the person: what and why
    std::string goal;       // create: the goal to start
    std::string model;      // create or model: the model asked for
    long long at_ms = 0;
};

// One thing Aether did, for the log. Undo takes it back: "archive" (a new thread goes back to the archive), "restore" (an
// archived thread comes back), "model" and "status" (the old value is put back), "message" (the quiet message is taken
// out). An empty undo means it cannot be taken back.
struct Activity {
    std::string id;         // "a12"
    long long at_ms = 0;    // when it happened; for "message" this is the message's own time, which is how it is found
    std::string text;       // plain words for the person
    std::string thread_id;
    std::string undo;       // "", "archive", "restore", "model", "status" or "message"
    std::string previous;   // the value before: a model, a status, or for "message" the text of the message
    bool undone = false;
};

struct Board {
    std::vector<Thread> threads;
    std::vector<Thread> archived;
    std::vector<Pending> pending;
    // "allow" or "ask" per action. Missing means the default from permissions.h (delete asks, the rest allow).
    std::vector<std::pair<std::string, std::string>> permissions;
    std::vector<Activity> activity;  // oldest first, at most kMaxActivity
    int activity_counter = 0;        // for the log's ids, kept apart so thread and request ids never move
    int counter = 0;  // for ids
    bool running = true;  // steps run on their own while this is on (on by default; the step caps still hold)
    bool ask_first = false;  // the stricter setting: every action asks. App sets it from Settings, so it is not saved here
};

struct Result {
    bool ok = false;
    bool asked = false;       // the action is waiting for permission
    std::string error;        // set when !ok && !asked
    std::string id;           // the thread id, or the pending request id when asked
};

Json to_json(const Board& b);        // what the page shows: the permissions as they are in effect now
Json to_saved_json(const Board& b);  // what agent.json keeps: only the choices made, never the defaults or the stricter setting
Board from_json(const Json& j);      // anything missing or damaged falls back to empty / defaults

bool is_action(const std::string& action);
std::string permission_of(const Board& b, const std::string& action);  // "allow" or "ask"
bool set_permission(Board& b, const std::string& action, const std::string& value);
void set_ask_first(Board& b, bool on);  // the stricter setting: every action asks until it is turned off

using ModelCheck = std::function<bool(const std::string&)>;

// Each returns ok, or asked with the pending id, or an error in words for the person.
Result create_thread(Board& b, const std::string& goal, const std::string& model, long long now, const ModelCheck& valid);
Result set_model(Board& b, const std::string& id, const std::string& model, long long now, const ModelCheck& valid);
Result message(Board& b, const std::string& id, const std::string& from, const std::string& text, long long now);
Result remove(Board& b, const std::string& id, long long now);  // moves to archived
Result set_status(Board& b, const std::string& id, const std::string& status, long long now);  // pause, resume, done

// Answers a pending request: approve runs it (always: and stops asking for that action); deny drops it.
Result resolve(Board& b, const std::string& pending_id, bool approve, bool always, long long now, const ModelCheck& valid);

// Takes back one logged action. Fails in words when it is already undone, cannot be undone, or its thread has gone.
Result undo(Board& b, const std::string& activity_id, long long now);

// Active threads due for a step: at most kMaxDue, longest-waiting first.
std::vector<std::string> due(const Board& b, long long now);
// A finished step: its note, step count, and a thread that reached kMaxSteps (or said it is done) becomes done.
void record_step(Board& b, const std::string& id, const std::string& note, bool finished, long long now);
// A failed step: counts it, and pauses the thread after kErrorsBeforePause in a row.
void record_failure(Board& b, const std::string& id, const std::string& why, long long now);
void set_chat_id(Board& b, const std::string& id, const std::string& chat_id);
void set_running(Board& b, bool on);

// The hidden message that asks one thread for one step. tools: the names of the tools that are on.
std::string step_prompt(const Thread& t, const std::vector<std::string>& tools);
// True when the reply says the goal is done: a line that starts with "Done:".
bool reply_says_done(const std::string& reply);

const Thread* find(const Board& b, const std::string& id);

}  // namespace aether::agent
