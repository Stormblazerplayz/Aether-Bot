#include "brief.h"

#include "util.h"

#include <cstdio>

namespace aether::brief {

namespace {

const char* kWeekdays[] = {"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"};
const char* kMonths[] = {"January", "February", "March",     "April",   "May",      "June",
                         "July",    "August",   "September", "October", "November", "December"};

constexpr size_t kMaxBriefChars = 1200;
constexpr size_t kMaxGoalChars = 200;

std::string clip_goal(const std::string& goal) {
    // The goal is shown in one line: newlines become spaces, and a long goal is cut with "...".
    std::string out;
    for (char c : goal) out += (c == '\n' || c == '\r' || c == '\t') ? ' ' : c;
    if (out.size() > kMaxGoalChars) out = out.substr(0, kMaxGoalChars - 3) + "...";
    return out;
}

}  // namespace

bool valid_time(int hour, int minute) { return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59; }

int weekday_of(int year, int month, int day) {
    // Sakamoto's method: 0 = Sunday.
    static const int t[] = {0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4};
    if (month < 3) year -= 1;
    return (year + year / 4 - year / 100 + year / 400 + t[month - 1] + day) % 7;
}

std::string day_key(const LocalTime& now) {
    char buf[16];
    std::snprintf(buf, sizeof buf, "%04d-%02d-%02d", now.year, now.month, now.day);
    return buf;
}

std::string date_text(const LocalTime& now) {
    const int wd = now.weekday >= 0 && now.weekday <= 6 ? now.weekday : 0;
    const int mo = now.month >= 1 && now.month <= 12 ? now.month : 1;
    return std::string(kWeekdays[wd]) + ", " + std::to_string(now.day) + " " + kMonths[mo - 1] + " " +
           std::to_string(now.year);
}

bool day_enabled(int days, int weekday) {
    if (weekday < 0 || weekday > 6) return false;
    return (days & (1 << weekday)) != 0;
}

bool due(const Settings& s, const LocalTime& now) {
    if (!s.enabled || !valid_time(s.hour, s.minute)) return false;
    if (!day_enabled(s.days, now.weekday)) return false;  // not one of the chosen days
    if (s.last_date == day_key(now)) return false;  // one brief a day
    return now.hour * 60 + now.minute >= s.hour * 60 + s.minute;
}

std::string compose(const LocalTime& now, const WorkLine& work, const ThreadsLine& threads) {
    std::string text = "Good morning. It is " + date_text(now) + ".\n\n";

    if (!work.present || work.goal.empty()) {
        text += "No work is left unfinished.";
    } else if (work.active) {
        text += "Work is still running on \"" + clip_goal(work.goal) + "\" after " + std::to_string(work.steps) +
                (work.steps == 1 ? " step." : " steps.");
    } else if (work.status == "stopped" || work.status == "stuck" || work.status == "failed") {
        std::string how = work.status == "stopped" ? "was stopped" : work.status == "stuck" ? "got stuck" : "failed";
        text += "Unfinished work: \"" + clip_goal(work.goal) + "\" " + how + " after " + std::to_string(work.steps) +
                (work.steps == 1 ? " step." : " steps.") + " Press Keep working to carry on.";
    } else {
        text += "No work is left unfinished.";
    }

    if (threads.active + threads.paused + threads.done > 0) {
        text += "\n\nThreads: " + std::to_string(threads.active) + " running, " + std::to_string(threads.paused) + " paused, " +
                std::to_string(threads.done) + " finished.";
        for (size_t i = 0; i < threads.lines.size() && i < kMaxThreadLines; ++i) {
            text += "\n" + utf8_prefix(threads.lines[i], 120);
        }
    }
    if (threads.needs_you > 0) {
        text += "\n\n" + std::to_string(threads.needs_you) + (threads.needs_you == 1 ? " request needs" : " requests need") +
                " your answer before Aether can go on.";
    }

    text += "\n\nThis brief uses only what this PC already knows. Calendar, mail and weather are not in it. "
            "You can turn it off or change the time in Settings.";

    if (text.size() > kMaxBriefChars) text = text.substr(0, kMaxBriefChars - 3) + "...";
    return text;
}

Settings from_json(const Json& j) {
    Settings s;
    if (!j.is_object()) return s;
    if (j.at("enabled").is_bool()) s.enabled = j.at("enabled").boolean(s.enabled);
    if (j.at("hour").is_number()) {
        const long long h = j.at("hour").integer(-1);
        if (h >= 0 && h <= 23) s.hour = static_cast<int>(h);
    }
    if (j.at("minute").is_number()) {
        const long long m = j.at("minute").integer(-1);
        if (m >= 0 && m <= 59) s.minute = static_cast<int>(m);
    }
    if (j.at("lastDate").is_string()) s.last_date = j.at("lastDate").str();
    const Json& d = j.at("days");
    if (d.is_array()) {
        // A list of weekday numbers, 0 = Sunday. One bad entry means the whole list is ignored (every day).
        int mask = 0;
        bool ok = true;
        for (const Json& item : d.items()) {
            const long long n = item.is_number() ? item.integer(-1) : -1;
            if (n < 0 || n > 6) { ok = false; break; }
            mask |= 1 << static_cast<int>(n);
        }
        if (ok) s.days = mask;  // an empty list is allowed: no brief on any day
    }
    return s;
}

Json to_json(const Settings& s) {
    Json j = Json::object();
    j.set("enabled", Json(s.enabled));
    j.set("hour", Json(s.hour));
    j.set("minute", Json(s.minute));
    j.set("lastDate", Json(s.last_date));
    Json days = Json::array();
    for (int w = 0; w < 7; ++w) {
        if (day_enabled(s.days, w)) days.push(Json(w));
    }
    j.set("days", std::move(days));
    return j;
}

}  // namespace aether::brief
