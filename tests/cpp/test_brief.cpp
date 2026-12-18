// Tests the morning brief's pure part: the weekday, when a brief is due, one brief a day, the saved
// settings (including bad values), and the text of the brief. Runs on any system (no threads, no files,
// no clock): the App's loop and the chat write are checked by hand on Windows, see the PR.
#include <cstdio>
#include <string>

#include "brief.h"
#include "json.h"

using namespace aether;
using namespace aether::brief;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

static LocalTime at(int year, int month, int day, int hour, int minute) {
    LocalTime t;
    t.year = year;
    t.month = month;
    t.day = day;
    t.hour = hour;
    t.minute = minute;
    t.weekday = weekday_of(year, month, day);
    return t;
}

static void test_calendar() {
    CHECK(weekday_of(1970, 1, 1) == 4);    // Thursday
    CHECK(weekday_of(2026, 12, 13) == 0);  // Sunday
    CHECK(weekday_of(2024, 2, 29) == 4);   // leap day, Thursday
    CHECK(weekday_of(2000, 3, 1) == 3);    // Wednesday
    CHECK(date_text(at(2026, 12, 13, 0, 0)) == "Sunday, 13 December 2026");
    CHECK(date_text(at(2024, 2, 29, 0, 0)) == "Thursday, 29 February 2024");
    CHECK(day_key(at(2026, 1, 5, 0, 0)) == "2026-01-05");
    CHECK(valid_time(0, 0) && valid_time(23, 59));
    CHECK(!valid_time(24, 0) && !valid_time(8, 60) && !valid_time(-1, 0));
}

static void test_due() {
    Settings s;  // on, 08:00, never sent
    CHECK(!due(s, at(2026, 12, 13, 7, 59)));
    CHECK(due(s, at(2026, 12, 13, 8, 0)));       // exactly the time: due
    CHECK(due(s, at(2026, 12, 13, 13, 45)));     // later the same day, e.g. first start-up after 08:00
    CHECK(!due(s, at(2026, 12, 14, 7, 0)));  // next day, before 08:00 (not yet sent that day)

    s.last_date = "2026-12-13";
    CHECK(!due(s, at(2026, 12, 13, 9, 0)));  // already written today
    CHECK(due(s, at(2026, 12, 14, 8, 0)));   // written again the next day

    Settings off;
    off.enabled = false;
    CHECK(!due(off, at(2026, 12, 13, 9, 0)));

    Settings evening;
    evening.hour = 23;
    evening.minute = 30;
    CHECK(!due(evening, at(2026, 12, 13, 23, 29)));
    CHECK(due(evening, at(2026, 12, 13, 23, 30)));

    Settings bad;
    bad.hour = 25;
    CHECK(!due(bad, at(2026, 12, 13, 23, 59)));  // a damaged time never fires
}

static void test_days() {
    CHECK(day_enabled(kAllDays, 0) && day_enabled(kAllDays, 6));
    CHECK(!day_enabled(kAllDays, 7) && !day_enabled(kAllDays, -1));
    Settings weekdays;
    weekdays.days = 0b0111110;  // Monday to Friday
    CHECK(!due(weekdays, at(2026, 12, 13, 9, 0)));  // Sunday
    CHECK(due(weekdays, at(2026, 12, 14, 9, 0)));   // Monday
    CHECK(due(weekdays, at(2026, 12, 18, 9, 0)));   // Friday
    CHECK(!due(weekdays, at(2026, 12, 19, 9, 0)));  // Saturday
    CHECK(!due(weekdays, at(2026, 12, 14, 7, 59))); // right day, too early
    Settings none;
    none.days = 0;
    CHECK(!due(none, at(2026, 12, 14, 9, 0)));      // no days, never fires

    Json saved = Json::object();
    Json list = Json::array();
    list.push(Json(1));
    list.push(Json(5));
    saved.set("days", std::move(list));
    Settings s = from_json(saved);
    CHECK(s.days == ((1 << 1) | (1 << 5)));
    Json out = to_json(s);
    CHECK(out.at("days").items().size() == 2 && out.at("days").items()[1].integer() == 5);
    CHECK(from_json(to_json(s)).days == s.days);

    CHECK(from_json(Json::object()).days == kAllDays);  // nothing saved: every day
    Json empty = Json::object();
    empty.set("days", Json::array());
    CHECK(from_json(empty).days == 0);                  // an empty list is a real choice
    Json bad = Json::object();
    Json badlist = Json::array();
    badlist.push(Json(2));
    badlist.push(Json(9));
    bad.set("days", std::move(badlist));
    CHECK(from_json(bad).days == kAllDays);             // a bad entry: the list is ignored
    Json wrong = Json::object();
    wrong.set("days", Json("monday"));
    CHECK(from_json(wrong).days == kAllDays);
}

static void test_settings() {
    Json j = Json::object();
    Settings d = from_json(j);  // nothing saved yet
    CHECK(d.enabled && d.hour == 8 && d.minute == 0 && d.last_date.empty());

    Json saved = Json::object();
    saved.set("enabled", Json(false));
    saved.set("hour", Json(6));
    saved.set("minute", Json(45));
    saved.set("lastDate", Json("2026-12-12"));
    Settings s = from_json(saved);
    CHECK(!s.enabled && s.hour == 6 && s.minute == 45 && s.last_date == "2026-12-12");

    Json wrong = Json::object();
    wrong.set("enabled", Json("yes"));   // not a bool: keeps the default
    wrong.set("hour", Json(99));         // out of range: keeps the default
    wrong.set("minute", Json(-5));       // out of range: keeps the default
    Settings w = from_json(wrong);
    CHECK(w.enabled && w.hour == 8 && w.minute == 0);

    CHECK(from_json(Json("not an object")).enabled);  // a damaged file falls back to on

    Settings round = from_json(to_json(s));
    CHECK(round.enabled == s.enabled && round.hour == s.hour && round.minute == s.minute &&
          round.last_date == s.last_date);
    Json out = to_json(s);
    CHECK(out.at("hour").integer() == 6 && out.at("lastDate").str() == "2026-12-12");
}

static void test_text() {
    const LocalTime now = at(2026, 12, 13, 8, 0);

    WorkLine none;
    std::string a = compose(now, none);
    CHECK(has(a, "Good morning. It is Sunday, 13 December 2026."));
    CHECK(has(a, "No work is left unfinished."));
    CHECK(has(a, "Calendar, mail and weather are not in it."));
    CHECK(!has(a, "Press Keep working"));

    WorkLine stopped;
    stopped.present = true;
    stopped.goal = "Plan the trip";
    stopped.status = "stopped";
    stopped.steps = 4;
    std::string b = compose(now, stopped);
    CHECK(has(b, "Unfinished work: \"Plan the trip\" was stopped after 4 steps. Press Keep working to carry on."));

    WorkLine one = stopped;
    one.status = "stuck";
    one.steps = 1;
    CHECK(has(compose(now, one), "\"Plan the trip\" got stuck after 1 step."));

    WorkLine running = stopped;
    running.active = true;
    running.status = "working";
    running.steps = 2;
    CHECK(has(compose(now, running), "Work is still running on \"Plan the trip\" after 2 steps."));

    WorkLine finished = stopped;
    finished.status = "finished";
    CHECK(has(compose(now, finished), "No work is left unfinished."));

    WorkLine lines = stopped;
    lines.goal = "First line\nSecond line\tend";
    CHECK(has(compose(now, lines), "\"First line Second line end\""));

    WorkLine huge = stopped;
    huge.goal = std::string(5000, 'x');
    std::string c = compose(now, huge);
    CHECK(c.size() <= 1200);
    CHECK(has(c, std::string(197, 'x') + "..."));
    CHECK(!has(c, std::string(201, 'x')));
}

int main() {
    test_calendar();
    test_due();
    test_days();
    test_settings();
    test_text();
    // Threads in the brief: none -> nothing added; counts, a line each, and the waiting requests.
    {
        brief::LocalTime t2;
        brief::WorkLine none2;
        const std::string plain = compose(t2, none2, brief::ThreadsLine{});
        CHECK(!has(plain, "Threads:") && !has(plain, "your answer"));
        brief::ThreadsLine tl;
        tl.active = 2;
        tl.paused = 1;
        tl.done = 3;
        tl.needs_you = 1;
        tl.lines = {"Tidy notes: listed Monday", "Watch the folder: no steps yet", "c: 1", "d: 2", "e: not shown"};
        const std::string with = compose(t2, none2, tl);
        CHECK(has(with, "Threads: 2 running, 1 paused, 3 finished."));
        CHECK(has(with, "\nTidy notes: listed Monday"));
        CHECK(has(with, "\nd: 2") && !has(with, "e: not shown"));  // at most 4 lines
        CHECK(has(with, "1 request needs your answer before Aether can go on."));
        tl.needs_you = 2;
        CHECK(has(compose(t2, none2, tl), "2 requests need your answer"));
        CHECK(with.size() <= 1200);
    }
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
