// Teams: a lead bot and 1 to 4 teammates. The person writes to the lead. The lead hands a part of the job to a
// teammate with a hand_off tool block. The teammate works on it with no work timer, and its answer is saved in the
// team chat. The lead reads the answer in its next message and writes the final answer for the person.
//
// The team's chat has one folder, the project folder. When Settings let bots use files, a teammate can write, read and
// list files in it (and use no other tool), so the teammates build on each other's files and the lead and the person
// can read them. Each hand-off is kept in the chat as a task record, which the page shows on the project board.
// With files off in Settings a teammate answers once, with no tools, as it did before.
//
// The rules and the texts the team uses are here, so the store, the routes, the turn engine and the tests agree.
#pragma once

#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

// The lead hands off at most kHandoffsPerPass tasks in one of its messages, and at most kHandoffsPerTurn in the whole
// reply. The second limit stops a lead that keeps handing off over several messages.
inline constexpr int kHandoffsPerPass = 3;
inline constexpr int kHandoffsPerTurn = 6;
inline constexpr size_t kHandoffTaskChars = 2000;    // a longer task is refused, so one request stays small
inline constexpr size_t kHandoffAnswerChars = 4000;  // a longer answer is cut, so one teammate cannot fill the chat

// A weak answer may be sent back with the exact fixes (hand_off with redo: and the task's number). A send-back is a new
// task one round later, and its answer may be sent back too, so one job has at most kSendBacksPerTask send-backs, which
// is kTaskRounds rounds. Only the newest answer of a job can be sent back.
inline constexpr int kSendBacksPerTask = 2;
inline constexpr int kTaskRounds = kSendBacksPerTask + 1;

// Hand-offs of one message are worked on at the same time, but each goes through one step (making its record on the
// board) in the order the lead wrote them. Each has a place (0 is the first). It waits at wait_for(place) until every
// place before it has passed, and passes its own place when it is done with the step, or when it gives up before it,
// so a failed hand-off never keeps the others waiting. reset() starts a new message.
class PlaceLine {
public:
    void reset() {
        {
            const std::lock_guard<std::mutex> guard(lock_);
            passed_ = 0;
        }
        changed_.notify_all();
    }
    void wait_for(size_t place) {
        std::unique_lock<std::mutex> waiting(lock_);
        changed_.wait(waiting, [&] { return passed_ >= place; });
    }
    void pass() {
        {
            const std::lock_guard<std::mutex> guard(lock_);
            ++passed_;
        }
        changed_.notify_all();
    }
    size_t passed() const {
        const std::lock_guard<std::mutex> guard(lock_);
        return passed_;
    }

private:
    mutable std::mutex lock_;
    std::condition_variable changed_;
    size_t passed_ = 0;  // how many places are past the step
};

// One hand-off's own place in a PlaceLine: it passes the place once, however often pass() is called, and passes it on
// when it goes out of scope.
class OwnPlace {
public:
    explicit OwnPlace(PlaceLine& line) : line_(line) {}
    OwnPlace(const OwnPlace&) = delete;
    OwnPlace& operator=(const OwnPlace&) = delete;
    ~OwnPlace() { pass(); }
    void pass() {
        if (passed_) return;
        passed_ = true;
        line_.pass();
    }

private:
    PlaceLine& line_;
    bool passed_ = false;
};

// The project. A teammate with file tools has this many messages for one task: after each one the tools it asked for
// run and the results come back, and the last message has its tools off, so it must say what it made.
inline constexpr int kTeammatePasses = 4;
inline constexpr size_t kMaxTasks = 60;           // the task records a chat keeps (the oldest go first)
inline constexpr size_t kTaskNoteChars = 200;     // the short line the board shows for a task that is over
inline constexpr size_t kProjectGoalChars = 600;  // the person's request, as a teammate is told it
inline constexpr size_t kDigestTasks = 8;         // the latest tasks a teammate is told about
inline constexpr size_t kDigestTaskChars = 160;   // each of those tasks, as it is told
inline constexpr size_t kDigestFiles = 40;        // the files a teammate is told about

// A team's id: "team_" and 12 lowercase hex digits. A team chat keeps the id in its "team" field.
bool is_team_id(std::string_view id);
std::string new_team_id();  // a new id, made from new_id() the same way the other ids are

// What is wrong with a team's name and its bots (the lead first), worded for the person. Empty when all is well.
// roster is the bots the store keeps: every team bot must be in it, and none may have its Console agent switched on.
std::string team_problem(std::string_view name, const Json& bots, const Json& roster);

// An answer as the lead is given it: the first kHandoffAnswerChars characters, then " [cut]" when it was longer.
std::string clip_answer(std::string_view answer);

// A teammate as the lead's system prompt lists it: its name, and its own instructions (only their first line is shown).
struct TeamMember {
    std::string name;
    std::string instructions;
};

// The part of the lead's system prompt about the team: the team name, each teammate, the exact hand_off block, the
// limits, and the line that says the lead writes the final answer itself. project says the teammates may use files, so
// the limits say that a teammate works with file tools instead of answering once with none.
std::string team_block(std::string_view team_name, const std::vector<TeamMember>& teammates, bool project = false);

// The line added to a teammate's system prompt, after its own instructions.
std::string teammate_line(std::string_view lead_name, std::string_view team_name);

// The one message a teammate is asked: the lead's task, under the lead's name.
std::string handoff_message(std::string_view lead_name, std::string_view task);

// The one message a teammate is asked when the lead sends its answer back: the round, the task the answer was for, the
// answer that is sent back, and the exact fixes the lead wrote. The teammate has no memory of its first try, so the
// task and the answer are both quoted whole (the fixes alone would not say what they are fixes to).
std::string sendback_message(std::string_view lead_name, std::string_view task, std::string_view earlier_answer,
                             std::string_view fixes, int round);

// ---- the project

// A text on one line, cut to max_chars characters with "..." at the end when it was longer.
std::string short_line(std::string_view text, size_t max_chars);

// What a teammate's answer says when its last message had no words: nothing at all ("It sent no answer."), or the files
// it wrote ("It wrote a.html, b.css. It sent no other words."; five or more files are counted after the fourth).
std::string quiet_answer(const std::vector<std::string>& files);

// A task as a teammate is told about it: who has it, what it is, how it went, and the files it wrote.
struct ProjectTask {
    std::string id;
    std::string name;    // the teammate
    std::string text;    // the task, as the lead wrote it
    std::string status;  // "working", "done", "failed" or "stopped"
    std::vector<std::string> files;
};

struct ProjectFile {
    std::string path;
    uint64_t size = 0;
};

// The task records saved in a chat (its "tasks" list), oldest first. A record without an id is skipped.
std::vector<ProjectTask> project_tasks(const Json& chat);

// A record for a task that has just begun: status "working", no tools used, no files written. A send-back (round 2 or
// 3) also says its round and the id of the task it sends back ("round" and "redo_of"); a first try has neither field.
// turn_id is the id of the lead's reply that handed the task off ("turn"): taking that reply back takes the task with
// it, even a task that never got an answer. A record made without it (an older chat) has no such field.
Json new_task(const std::string& id, const std::string& teammate_id, const std::string& teammate_name,
              const std::string& text, const std::string& created, int round = 1, const std::string& redo_of = {},
              const std::string& turn_id = {});

// Puts a record in the chat's "tasks" list: it replaces the record with the same id, else it goes at the end. The list
// keeps its newest kMaxTasks records.
void upsert_task(Json& chat, const Json& task);

// Takes the records with these ids out of the chat's "tasks" list, and the records handed off in the replies with the
// ids in reply_ids (a reply taken back by Regenerate takes its tasks with it, answered or not). Ids that are not there
// are ignored.
void remove_tasks(Json& chat, const std::vector<std::string>& ids, const std::vector<std::string>& reply_ids = {});

// Records that are still "working" when no reply is running are left over from a reply that ended without saving (the
// app was closed, or it crashed). They become "stopped". True when a record was changed.
bool settle_tasks(Json& chat);

// The part of the lead's system prompt about the project folder and how to run a project in it. Only when the
// teammates may use files.
std::string lead_project_block();

// The part of the lead's system prompt about looking in a teammate's old chats (search_chats and read_chat with a
// teammate: line). Only for the lead, in the team's own chat, when Settings lets bots look back through old chats.
std::string lead_history_block();

// The part of a teammate's system prompt about the project: the person's request, how to work in the folder, the tasks
// done so far (the latest kDigestTasks), and the files there now (the first kDigestFiles).
std::string teammate_project_block(std::string_view lead_name, std::string_view goal,
                                   const std::vector<ProjectTask>& tasks, const std::vector<ProjectFile>& files);

}  // namespace aether
