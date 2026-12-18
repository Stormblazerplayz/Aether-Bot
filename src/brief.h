// The morning brief: once a day, at the time the user picks, Aether writes a short note into the main
// chat. The note uses only what this PC already knows (the date and the work that was left unfinished).
// It never calls a model and never reaches the internet, so it costs nothing and runs offline.
//
// This file is the pure part: no clock, no files, no threads. The App gives it the local time and the
// saved settings, and it says whether a brief is due and what the brief says. Tested in
// tests/cpp/test_brief.cpp.
#pragma once

#include <string>
#include <vector>

#include "json.h"

namespace aether::brief {

// Defaults: on, at 08:00 local time.
inline constexpr int kDefaultHour = 8;
inline constexpr int kDefaultMinute = 0;
inline constexpr int kAllDays = 127;  // every day of the week

struct Settings {
    bool enabled = true;
    int hour = kDefaultHour;     // 0 to 23
    int minute = kDefaultMinute; // 0 to 59
    std::string last_date;       // "YYYY-MM-DD" of the last brief written; empty when none
    int days = kAllDays;         // which weekdays get a brief: bit 0 = Sunday ... bit 6 = Saturday
};

struct LocalTime {
    int year = 1970;
    int month = 1;   // 1 to 12
    int day = 1;     // 1 to 31
    int hour = 0;    // 0 to 23
    int minute = 0;  // 0 to 59
    int weekday = 4; // 0 = Sunday ... 6 = Saturday (1 Jan 1970 was a Thursday)
};

// What the brief says about the work mode. active: a goal is running now. A stopped, stuck or failed
// goal counts as unfinished.
struct WorkLine {
    bool present = false;  // there is a goal at all
    bool active = false;
    std::string goal;
    std::string status;    // idle, working, stopped, finished, stuck, failed
    int steps = 0;
};

// What the brief says about Aether's own threads: counts, a line each for the busiest, and the requests that wait
// for the user (the only thing that is ever worth interrupting for).
struct ThreadsLine {
    int active = 0;
    int paused = 0;
    int done = 0;
    int needs_you = 0;
    std::vector<std::string> lines;  // "title: last note", newest work first, shown up to kMaxThreadLines
};
inline constexpr size_t kMaxThreadLines = 4;

bool valid_time(int hour, int minute);

// True when the weekday (0 = Sunday ... 6 = Saturday) is switched on in the days mask.
bool day_enabled(int days, int weekday);

// True when the brief should be written now: it is switched on, today is one of the chosen days, the
// time has come today and no brief was written today yet.
bool due(const Settings& s, const LocalTime& now);

// The date in words, e.g. "Sunday, 13 December 2026".
std::string date_text(const LocalTime& now);

// "YYYY-MM-DD".
std::string day_key(const LocalTime& now);

// Day of the week (0 = Sunday) for a date, by the proleptic Gregorian calendar.
int weekday_of(int year, int month, int day);

// The whole brief, as chat text. Plain words, no list markers, at most 1200 characters.
std::string compose(const LocalTime& now, const WorkLine& work, const ThreadsLine& threads = {});

// Settings from the "morningBrief" object in settings.json. A missing or damaged field falls back to
// the default; an hour or minute out of range also falls back.
Settings from_json(const Json& j);
Json to_json(const Settings& s);

}  // namespace aether::brief
