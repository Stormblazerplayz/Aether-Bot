// Work mode: Aether keeps working on one goal, step after step, until the user presses Stop or the
// timer runs out. This file is the pure part (no threads, no files, no clock of its own), so it is
// tested on its own: the saved state, the time left, the text each step is asked with, and the check
// that notices a step which made no progress.
//
// The loop that runs the steps lives in App (app.cpp). The state is saved to work.json after every
// step, so a crash or a restart picks the work up where it stopped.
#pragma once

#include <string>
#include <vector>

#include "json.h"

namespace aether::work {

inline constexpr int kMaxGoalChars = 4000;
inline constexpr long long kMaxMinutes = 24 * 60;  // a timer longer than a day is "until I stop"
inline constexpr int kStallsBeforeNewFocus = 2;    // repeated steps before a different part is asked for
inline constexpr int kStallsBeforeStop = 6;        // repeated steps in a row before work stops as stuck
inline constexpr int kErrorsBeforeStop = 6;        // failed steps in a row before work stops
inline constexpr size_t kKeptSteps = 12;           // step summaries kept for the prompt and the page
inline constexpr size_t kMaxQueued = 20;           // messages the user can send while a step runs

struct StepNote {
    int step = 0;
    long long at_ms = 0;
    std::string summary;
};

struct State {
    bool active = false;        // a loop should be running (also across a restart)
    std::string status = "idle";  // idle, working, stopped, finished, stuck, failed
    std::string reason;         // why work ended, in words for the page
    std::string goal;
    std::string model;          // the model the steps use
    long long started_ms = 0;   // ms since 1970
    long long ends_ms = 0;      // 0: until stopped
    int steps = 0;              // steps finished
    int stalls = 0;             // steps in a row that made no progress
    int errors = 0;             // steps in a row that failed
    std::vector<StepNote> notes;          // newest last, at most kKeptSteps
    std::vector<std::string> recent;      // the last steps' reply texts, for the repeat check
    std::vector<std::string> queued;      // messages the user sent during a step, not yet in the chat
};

Json to_json(const State& s);
State from_json(const Json& j);  // anything missing or damaged falls back to "idle"

// Time left in ms (never below 0), or -1 when there is no timer.
long long time_left_ms(const State& s, long long now_ms);
bool time_is_up(const State& s, long long now_ms);

// What a loaded state means at start-up: still active and in time -> keep working; active but the timer
// ran out while Aether was closed -> finished.
State on_start_up(State s, long long now_ms);

// A duration such as "1 h 5 min" or "45 s".
std::string duration_text(long long ms);

// The hidden message that asks for one step. tools: the names of the tools that are on.
std::string step_prompt(const State& s, long long now_ms, const std::vector<std::string>& tools);

// How alike two replies are, 0 to 1: shared word triples over all word triples (Jaccard).
double similarity(const std::string& a, const std::string& b);

// The reply text without the tool lines Aether adds ("_Searched the web for ..._").
std::string without_tool_lines(const std::string& text);
bool used_tools(const std::string& text);

enum class Progress { Moved, Repeated, Empty };
// Empty: almost no words and no tool use. Repeated: at least 80% the same as one of the last replies.
Progress assess(const std::vector<std::string>& recent, const std::string& reply);

// The "Progress:" line of a reply if it has one, else its first words. At most 300 characters.
std::string summary_of(const std::string& reply);

// Records a finished step: summary, repeat check, stall count. Returns what assess said.
Progress record_step(State& s, const std::string& reply, long long now_ms);

// How long to wait after the n-th failed step in a row before trying again.
long long retry_delay_ms(int errors);

}  // namespace aether::work
