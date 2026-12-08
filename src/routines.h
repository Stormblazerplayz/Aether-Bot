// Routines: a saved prompt that a bot runs on a schedule while Aether is open ("every day at 07:30", "every 60 minutes").
// They are kept in routines.json in the data folder, so they survive a restart. A routine that came due while the app
// was closed runs once when the app opens again, and then goes back to its schedule. Each run is written in the
// routine's own chat, and the last runs are kept on the routine for the Settings list.
#pragma once

#include <cstdint>
#include <filesystem>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

inline constexpr size_t kMaxRoutines = 20;
inline constexpr size_t kRoutineNameChars = 60;
inline constexpr size_t kRoutinePromptChars = 2000;
inline constexpr size_t kRoutineRunsKept = 10;     // newest first
inline constexpr size_t kRoutineNoteChars = 300;   // what a run says about itself
inline constexpr int kRoutineMinutesMin = 15;      // an interval routine: 15 minutes to a day
inline constexpr int kRoutineMinutesMax = 1440;
inline constexpr int64_t kDayMs = 86400000;

struct RoutineSchedule {
    bool daily = true;   // true: every day at `at`; false: every `minutes` minutes
    int at = 0;          // daily: minutes after local midnight, 0 to 1439
    int minutes = 60;    // interval: 15 to 1440
};

struct RoutineRun {
    int64_t at_ms = 0;   // epoch milliseconds when the run began
    bool ok = false;
    std::string note;    // the start of the bot's reply, or why the run did not finish
};

struct Routine {
    std::string id;
    std::string name;
    std::string bot_id;
    std::string prompt;
    RoutineSchedule schedule;
    bool enabled = true;
    std::string chat_id;            // the chat its runs are written in; "" until the first run makes it
    int64_t next_ms = 0;            // when it is due next, epoch milliseconds; 0 while paused
    std::vector<RoutineRun> runs;   // newest first, at most kRoutineRunsKept
};

// "HH:MM" to minutes after local midnight. False unless it is exactly that form, from 00:00 to 23:59.
bool parse_clock(std::string_view text, int& minutes);
std::string clock_text(int minutes);  // 0 -> "00:00", 450 -> "07:30"

// The PC's offset from UTC at that moment, in milliseconds (positive east of Greenwich). Daylight saving is included.
int64_t local_offset_ms(int64_t epoch_ms);

// The next moment strictly after now_ms that the schedule is due. A daily routine uses the local clock, with offset_ms
// as the offset from UTC. An interval routine adds its minutes, each of minute_ms long (the tests make a minute short).
int64_t next_due_ms(const RoutineSchedule& schedule, int64_t now_ms, int64_t offset_ms, int64_t minute_ms);

// The name as it is kept: words joined by single spaces.
std::string clean_routine_name(std::string_view raw);

// "" when a routine with this name, prompt and schedule can be kept, else the sentence that says why not.
std::string routine_problem(std::string_view name, std::string_view prompt, const RoutineSchedule& schedule);

class Routines {
public:
    // minute_ms is how long "a minute" of an interval lasts (the tests make it short). Reads the saved file now.
    explicit Routines(std::filesystem::path file, int64_t minute_ms = 60000);

    // Adds an enabled routine that is due at its first time after now_ms. False, with the reason, when it cannot be kept.
    bool add(const std::string& name, const std::string& bot_id, const std::string& prompt, const RoutineSchedule& schedule,
             int64_t now_ms, Routine& out, std::string& problem);

    // Changes the fields given. A schedule or a switch on recomputes when it is next due. False, with the reason, on error.
    bool update(const std::string& id, const std::optional<std::string>& name, const std::optional<std::string>& prompt,
                const std::optional<RoutineSchedule>& schedule, const std::optional<bool>& enabled, int64_t now_ms,
                std::string& problem);

    bool remove(const std::string& id);
    void remove_for_bot(const std::string& bot_id);       // a bot was deleted: its routines go with it
    std::optional<Routine> find(const std::string& id) const;
    std::vector<std::string> due(int64_t now_ms) const;   // ids enabled and due by now_ms, soonest first
    void set_chat(const std::string& id, const std::string& chat_id);

    // Keeps a run at the top of the routine's history and sets its next time from now_ms.
    void record_run(const std::string& id, const RoutineRun& run, int64_t now_ms);

    Json list() const;  // [{id, name, botId, prompt, schedule, enabled, chatId, nextAt, runs}]
    size_t size() const;

private:
    std::vector<Routine> load() const;
    void save_locked() const;
    std::vector<Routine>::iterator find_locked(const std::string& id);

    std::filesystem::path file_;
    int64_t minute_ms_;
    mutable std::mutex lock_;
    std::vector<Routine> items_;
};

}  // namespace aether
