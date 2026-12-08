// Work time: how long a bot keeps working on one request.
//
// The person picks a time under the send bar, from one minute to "continuous". A bot that is given time works in
// passes. The first pass answers the message. After that the app sends the bot a short "Work timer" message by
// itself (the thread shows it as a small chip) until the bot says it is finished, the time is up, the passes run out,
// or the person presses Stop. A bot with tools gets their results the same way, with or without a timer.
//
// The bot talks to the app in two plain-text blocks, like the to-do list does, so any model can use them,
// a large one or a small one on this PC. Neither block reaches the page: the filters cut them out of the reply
// while it streams in.
//
//   <progress>45% Writing the tests</progress>      how far along the whole job is (this gives the ETA)
//   <done>One line about what is finished</done>    the whole job is complete and checked
//
// Everything here is plain functions of numbers and text (the clock is passed in), so it is tested to the second.
#pragma once

#include <cstdint>
#include <string>
#include <optional>
#include <string_view>
#include <utility>
#include <vector>

#include "json.h"
#include "todos.h"

namespace aether {

inline constexpr int kWorkMaxMinutes = 480;     // the longest timed run: eight hours
inline constexpr int kWorkMaxPasses = 120;      // passes in one run, however much time is left
inline constexpr int kWorkIdleLimit = 3;        // passes in a row that moved nothing forward end a run
inline constexpr int kToolRounds = 6;           // passes in a row that ask for tools, when there is no timer
inline constexpr size_t kIdleTextChars = 200;   // a pass shorter than this, with nothing else done, moved nothing
inline constexpr size_t kProgressStatusChars = 80;
inline constexpr size_t kDoneSummaryChars = 160;
inline constexpr size_t kTaskReminderChars = 300;
inline constexpr int64_t kMinuteMs = 60000;

// What the person chose for one send.
struct WorkPlan {
    bool on = false;
    bool continuous = false;
    int minutes = 0;                   // for a timed run
    int64_t minute_ms = kMinuteMs;     // how long "a minute" lasts (the tests make it short)
    int64_t budget_ms() const { return on && !continuous ? minutes * minute_ms : 0; }
};

// The "work" field of a message: {"minutes": 5} or {"continuous": true}. Off when it is missing, null or false, or
// when minutes is 0. False, with the reason, when it is not understood or out of range.
bool parse_work_request(const Json& body, int64_t minute_ms, WorkPlan& out, std::string& problem);

// How far along the bot says the job is.
struct Progress {
    int percent = -1;  // 0 to 100; -1 when it has not said
    std::string status;
};

// The words inside a <progress> block: "45% Writing the tests". The number needs its % sign, so "3 of 5 steps" is
// not read as 3%. False when there is no usable number (0 to 100).
bool parse_progress_block(std::string_view block, Progress& out);

// "45 s", "4 min 12 s", "2 min", "1 h 5 min", "3 h".
std::string format_span(int64_t ms);

// When the job should be finished, in epoch milliseconds, or 0 when that is not known yet. With a time budget it is
// never later than the deadline (the bot is told to wrap up by then); without one it needs the bot's progress.
int64_t eta_epoch(int64_t now_ms, int64_t started_ms, int64_t budget_ms, int percent);

// What a pass did, as far as the next step depends on it.
struct PassReport {
    bool finished = false;       // the reply carried <done>
    std::string summary;         // the words inside it
    int tools_asked = 0;         // <tool> blocks in the reply
    int tools_ok = 0;            // of those, how many worked
    bool list_changed = false;   // the to-do list changed
    int percent = -1;            // the last <progress> in the reply
    std::string status;
    std::string text;            // what the person saw
    bool stopped = false;        // the person pressed Stop
    bool failed = false;         // the request failed
};

enum class Next { Stop, Continue, Final };

struct Decision {
    Next next = Next::Stop;
    // For Stop: finished, time, tools, passes, idle, stopped or error. For Final: why the last pass is coming
    // (time or tools).
    std::string reason;
};

// One run: the passes after a message, from the first answer to the last. Not thread safe; the turn owns it.
class WorkRun {
public:
    WorkRun(const WorkPlan& plan, int64_t now_ms);

    const WorkPlan& plan() const { return plan_; }
    int pass() const { return pass_; }                 // the pass in progress, 1 for the first
    bool final_pass() const { return final_; }         // that pass is the wrap-up: no tools, no more after it
    const std::string& final_reason() const { return final_reason_; }
    int64_t started_ms() const { return started_ms_; }
    int64_t elapsed_ms(int64_t now_ms) const { return now_ms - started_ms_; }
    int percent() const { return percent_; }
    const std::string& status() const { return status_; }
    int idle_passes() const { return idle_; }
    bool last_idle() const { return idle_ > 0; }       // the pass that just ended moved nothing
    int passes_done() const { return passes_done_; }
    // Whether the app keeps a run going at all: a timer, or tools whose results the bot is owed.
    bool active() const { return plan_.on || tools_possible_; }
    void allow_tools(bool on) { tools_possible_ = on; }

    // Call once when a pass is over. When the answer is Continue or Final, pass() has moved on to the next.
    Decision end_pass(const PassReport& report, int64_t now_ms);

    // The run as the page and the notch show it: plan, clock, pass, progress, ETA.
    Json snapshot(int64_t now_ms) const;
    // The same, once the run is over, with why it ended.
    Json outcome(const std::string& reason, const std::string& summary, int64_t now_ms) const;

private:
    WorkPlan plan_;
    bool tools_possible_ = false;
    int64_t started_ms_ = 0;
    int64_t pass_started_ms_ = 0;
    int64_t passes_ms_ = 0;
    int pass_ = 1;
    int passes_done_ = 0;
    int tool_rounds_ = 0;
    int idle_ = 0;
    int percent_ = -1;
    std::string status_;
    std::string last_text_;
    bool final_ = false;
    std::string final_reason_;
};

// Why a run ended, in words for the person ("The bot finished", "Time was up", ...).
std::string end_reason_text(const std::string& reason);

// What a bot is told about its work timer: how to use the time to do long, careful, finished work, and how to report
// progress and say it is done. compact is the short form for a small model on this PC.
std::string work_instructions(const WorkPlan& plan, bool compact);

// The message the app sends the bot between passes.
struct ContinueInfo {
    bool timer = false;          // a work timer is on; if not, this message only carries tool results
    int pass = 2;                // the pass about to begin
    int64_t elapsed_ms = 0;
    int64_t budget_ms = 0;       // a timed run's whole time; 0 for a continuous one
    bool final_pass = false;     // the pass about to begin is the last
    std::string final_reason;    // time or tools
    int percent = -1;            // what the bot last reported
    bool idle = false;           // its last pass moved nothing
    std::string task;            // what the person asked, cut
    std::string results;         // what its tools returned, already worded (may be empty)
    // How the to-do list stands (a timed run only). With no list the bot is told to write its plan; a blocked task is
    // left alone, and when only blocked tasks are left the bot is told to finish and say what it needs.
    std::optional<TodoStats> todos;
};
std::string continue_message(const ContinueInfo& info);

// The person's request, trimmed to one short paragraph for the reminder in each continuation message.
std::string task_reminder(std::string_view text);

// ---- the reply filters

inline TagFilter make_progress_filter() { return TagFilter("<progress>", "</progress>", true, true); }
inline TagFilter make_done_filter() { return TagFilter("<done>", "</done>", true, true); }

// Takes whole marker strings (like <done/>) out of text that arrives in pieces, anywhere in a line, in any letter
// case. seen() counts them.
class MarkerFilter {
public:
    explicit MarkerFilter(std::vector<std::string> markers) : markers_(std::move(markers)) {}
    std::string feed(std::string_view piece);
    std::string finish();
    int seen() const { return seen_; }

private:
    std::string pump();
    std::vector<std::string> markers_;
    std::string buf_;
    int seen_ = 0;
};

inline MarkerFilter make_done_marker_filter() { return MarkerFilter({"<done/>", "<done />"}); }

}  // namespace aether
