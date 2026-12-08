// Tests for the routines: the clock and the schedule arithmetic (exact numbers, with the zone offset passed in so the
// machine's own zone does not matter), what a routine may hold, and the saved list: add, change, run history, removal,
// and the file it is kept in, including a hand-edited file with bad entries.
#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

#include "check.h"
#include "json.h"
#include "routines.h"
#include "tests.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

namespace {

constexpr int64_t kMinute = 60000;
constexpr int64_t kHour = 60 * kMinute;

RoutineSchedule daily_at(int minutes) {
    RoutineSchedule s;
    s.daily = true;
    s.at = minutes;
    return s;
}

RoutineSchedule every(int minutes) {
    RoutineSchedule s;
    s.daily = false;
    s.minutes = minutes;
    return s;
}

std::string repeat(const std::string& part, size_t times) {
    std::string out;
    for (size_t i = 0; i < times; ++i) out += part;
    return out;
}

bool has(const std::vector<std::string>& ids, const std::string& id) {
    return std::find(ids.begin(), ids.end(), id) != ids.end();
}

// One saved entry in the shape the file uses, for a test that writes the file by hand.
Json saved_entry(const std::string& id, const std::string& name, const std::string& bot_id, const std::string& at,
                 Json runs = Json::array()) {
    Json schedule = Json::object();
    schedule.set("kind", "daily");
    schedule.set("at", at);
    Json item = Json::object();
    item.set("id", id);
    item.set("name", name);
    item.set("botId", bot_id);
    item.set("prompt", "Do it");
    item.set("schedule", std::move(schedule));
    item.set("enabled", true);
    item.set("nextAt", 0LL);
    item.set("runs", std::move(runs));
    return item;
}

// The entry in a list() result with this id, or nullptr.
const Json* entry_for(const Json& list, const std::string& id) {
    for (const Json& item : list.items()) {
        if (item.get_str("id") == id) return &item;
    }
    return nullptr;
}

}  // namespace

void test_routines() {
    // ---- the clock: "HH:MM", from 00:00 to 23:59
    {
        int m = -1;
        CHECK(parse_clock("07:30", m) && m == 450);
        CHECK(parse_clock("00:00", m) && m == 0);
        CHECK(parse_clock("23:59", m) && m == 1439);
        m = -1;
        CHECK(!parse_clock("24:00", m) && m == -1);
        CHECK(!parse_clock("7:30", m));
        CHECK(!parse_clock("07:60", m));
        CHECK(!parse_clock("07-30", m));
        CHECK(!parse_clock("0a:30", m));
        CHECK(!parse_clock("07:300", m));
        CHECK(!parse_clock("", m));
        CHECK(clock_text(450) == "07:30");
        CHECK(clock_text(0) == "00:00");
        CHECK(clock_text(65) == "01:05");
        CHECK(clock_text(1439) == "23:59");
        const int64_t zone = local_offset_ms(0);
        CHECK(zone >= -14 * kHour && zone <= 14 * kHour);
    }

    // ---- when a schedule is next due. The zone offset is passed in, so these numbers hold on any machine.
    {
        const RoutineSchedule seven_thirty = daily_at(450);
        CHECK(next_due_ms(seven_thirty, 0, 0, kMinute) == 27000000);           // 00:00 UTC: 07:30 is still ahead today
        CHECK(next_due_ms(seven_thirty, 26999999, 0, kMinute) == 27000000);    // one millisecond before 07:30
        CHECK(next_due_ms(seven_thirty, 27000000, 0, kMinute) == 113400000);   // exactly 07:30: tomorrow's 07:30
        CHECK(next_due_ms(seven_thirty, 111600000, 0, kMinute) == 113400000);  // 07:00 on day two: 07:30 that day
        CHECK(next_due_ms(seven_thirty, -1, 0, kMinute) == 27000000);          // just before 1970 (negative times)
        CHECK(next_due_ms(seven_thirty, 0, kHour, kMinute) == 23400000);       // UTC+1: 07:30 local is 06:30 UTC
        CHECK(next_due_ms(seven_thirty, 0, -5 * kHour, kMinute) == 45000000);  // UTC-5: 07:30 local is 12:30 UTC
        CHECK(next_due_ms(daily_at(0), 1, 0, kMinute) == kDayMs);              // just after midnight: tomorrow's
        CHECK(next_due_ms(daily_at(1439), 0, 0, kMinute) == 86340000);         // 23:59
        CHECK(next_due_ms(every(60), 1000, 0, 1000) == 61000);                 // an interval adds its minutes
        CHECK(next_due_ms(every(15), 0, 0, kMinute) == 900000);
        CHECK(next_due_ms(every(1440), 0, 0, kMinute) == kDayMs);
    }

    // ---- what a routine may hold
    {
        const RoutineSchedule daily = daily_at(450);
        CHECK(routine_problem("Morning news", "Summarize the news.", daily).empty());
        CHECK(routine_problem("", "Do it", daily) == "A routine needs a name.");
        CHECK(routine_problem("   ", "Do it", daily) == "A routine needs a name.");
        CHECK(routine_problem(repeat("a", 60), "Do it", daily).empty());
        CHECK(routine_problem(repeat("a", 61), "Do it", daily) == "A routine's name can be up to 60 characters.");
        CHECK(routine_problem(repeat("\xC3\xA9", 60), "Do it", daily).empty());  // 60 letters, 120 bytes
        CHECK(routine_problem(repeat("\xC3\xA9", 61), "Do it", daily) == "A routine's name can be up to 60 characters.");
        CHECK(routine_problem("Name", "", daily) == "A routine needs a prompt: the words the bot should act on.");
        CHECK(routine_problem("Name", "   ", daily) == "A routine needs a prompt: the words the bot should act on.");
        CHECK(routine_problem("Name", repeat("p", 2000), daily).empty());
        CHECK(routine_problem("Name", repeat("p", 2001), daily) == "A routine's prompt can be up to 2000 characters.");
        CHECK(routine_problem("Name", "Do it", daily_at(1439)).empty());
        CHECK(routine_problem("Name", "Do it", daily_at(1440)) == "The time must be from 00:00 to 23:59.");
        CHECK(routine_problem("Name", "Do it", every(15)).empty());
        CHECK(routine_problem("Name", "Do it", every(1440)).empty());
        CHECK(routine_problem("Name", "Do it", every(14)) == "A routine can run every 15 to 1440 minutes.");
        CHECK(routine_problem("Name", "Do it", every(1441)) == "A routine can run every 15 to 1440 minutes.");
        CHECK(clean_routine_name("  Morning   news ") == "Morning news");
    }

    // ---- the saved list
    const fs::path dir = fs::temp_directory_path() / ("aether-test-routines-" + new_id());
    std::error_code ec;
    fs::remove_all(dir, ec);
    fs::create_directories(dir, ec);
    const std::string bot = new_id();
    const std::string chat = new_id();
    const int64_t now = 100000;
    std::string problem;
    {
        Routines routines(dir / "routines.json", 1000);  // a minute is one second here
        Routine made;
        CHECK(!routines.add("Name", "not-a-bot", "Do it", every(60), now, made, problem));
        CHECK(problem == "Choose the bot that runs this routine.");
        CHECK(!routines.add("", bot, "Do it", every(60), now, made, problem));
        CHECK(problem == "A routine needs a name.");
        CHECK(routines.size() == 0);

        CHECK(routines.add("Every hour", bot, "  Check the inbox  ", every(60), now, made, problem));
        CHECK(problem.empty());
        CHECK(is_hex_id(made.id));
        CHECK(made.name == "Every hour" && made.prompt == "Check the inbox");
        CHECK(made.enabled && made.next_ms == 160000);  // now + 60 minutes at 1000 ms each
        CHECK(made.chat_id.empty() && made.runs.empty());
        const std::string hourly = made.id;
        CHECK(routines.size() == 1);
        CHECK(routines.find(hourly).has_value() && routines.find(hourly)->next_ms == 160000);
        CHECK(!routines.find("0123456789abcdef0123456789abcdef").has_value());

        Routine morning;
        CHECK(routines.add("Morning", bot, "Summarize the news", daily_at(450), now, morning, problem));
        const int64_t zone = local_offset_ms(now);
        CHECK(((morning.next_ms + zone) % kDayMs + kDayMs) % kDayMs == 27000000);  // 07:30 on the local clock
        CHECK(morning.next_ms > now && morning.next_ms <= now + kDayMs);

        // fill up to the limit of 20; one more is refused
        Routine filler;
        for (int i = 2; i < 20; ++i) {
            CHECK(routines.add("Routine " + std::to_string(i), bot, "Do it", every(60), now, filler, problem));
        }
        CHECK(routines.size() == 20);
        CHECK(!routines.add("One too many", bot, "Do it", every(60), now, filler, problem));
        CHECK(problem == "There are already 20 routines. Delete one first.");
        CHECK(routines.size() == 20);

        // changes
        CHECK(routines.update(hourly, std::string("Hourly check"), std::nullopt, std::nullopt, std::nullopt, now, problem));
        CHECK(routines.find(hourly)->name == "Hourly check");
        CHECK(routines.find(hourly)->next_ms == 160000);  // a name change keeps the time
        CHECK(!routines.update(hourly, std::string(""), std::nullopt, std::nullopt, std::nullopt, now, problem));
        CHECK(problem == "A routine needs a name.");
        CHECK(routines.find(hourly)->name == "Hourly check");  // a refused change changes nothing
        CHECK(!routines.update("missing", std::string("x"), std::nullopt, std::nullopt, std::nullopt, now, problem));
        CHECK(problem == "That routine no longer exists.");
        CHECK(!routines.update(hourly, std::nullopt, std::nullopt, every(10), std::nullopt, now, problem));
        CHECK(problem == "A routine can run every 15 to 1440 minutes.");
        CHECK(routines.find(hourly)->schedule.minutes == 60);
        CHECK(routines.update(hourly, std::nullopt, std::nullopt, every(30), std::nullopt, 10000, problem));
        CHECK(routines.find(hourly)->next_ms == 40000);  // 10000 + 30 minutes at 1000 ms

        // pause and resume
        CHECK(routines.update(hourly, std::nullopt, std::nullopt, std::nullopt, false, 20000, problem));
        CHECK(!routines.find(hourly)->enabled && routines.find(hourly)->next_ms == 0);
        CHECK(!has(routines.due(999999999999LL), hourly));  // paused: never due
        CHECK(routines.update(hourly, std::nullopt, std::nullopt, std::nullopt, true, 50000, problem));
        CHECK(routines.find(hourly)->next_ms == 80000);  // resumed: 30 minutes after 50000
        CHECK(!has(routines.due(79999), hourly));
        CHECK(has(routines.due(80000), hourly));

        // run history: newest first, ten kept, notes cut to 300 characters
        RoutineRun first;
        first.at_ms = 80000;
        first.ok = true;
        first.note = "Done";
        routines.record_run(hourly, first, 80000);
        CHECK(routines.find(hourly)->runs.size() == 1);
        CHECK(routines.find(hourly)->runs[0].note == "Done" && routines.find(hourly)->runs[0].ok);
        CHECK(routines.find(hourly)->next_ms == 110000);  // recorded at 80000: 30 minutes later
        for (int i = 2; i <= 12; ++i) {
            RoutineRun more;
            more.at_ms = 80000 + i;
            more.ok = i % 2 == 0;
            more.note = "Run " + std::to_string(i);
            routines.record_run(hourly, more, 80000 + i);
        }
        const std::vector<RoutineRun> history = routines.find(hourly)->runs;
        CHECK(history.size() == 10);
        CHECK(history[0].note == "Run 12" && history[0].ok);  // the newest, and even, so ok
        CHECK(history[9].note == "Run 3" && !history[9].ok);  // the oldest kept, and odd, so not ok
        CHECK(routines.find(hourly)->next_ms == 80012 + 30000);
        RoutineRun long_note;
        long_note.at_ms = 90000;
        long_note.ok = false;
        long_note.note = repeat("n", 400);
        routines.record_run(hourly, long_note, 90000);
        CHECK(routines.find(hourly)->runs[0].note.size() == kRoutineNoteChars);
        CHECK(routines.find(hourly)->runs.size() == 10);

        routines.set_chat(hourly, chat);
        CHECK(routines.find(hourly)->chat_id == chat);

        // the list the page sees
        const Json listed = routines.list();
        CHECK(listed.items().size() == 20);
        const Json* hourly_json = entry_for(listed, hourly);
        CHECK(hourly_json && hourly_json->get_str("name") == "Hourly check");
        CHECK(hourly_json && hourly_json->get_str("botId") == bot);
        CHECK(hourly_json && hourly_json->get_str("chatId") == chat);
        CHECK(hourly_json && hourly_json->at("schedule").get_str("kind") == "interval");
        CHECK(hourly_json && hourly_json->at("schedule").at("minutes").integer(0) == 30);
        CHECK(hourly_json && hourly_json->at("runs").items().size() == 10);
        CHECK(hourly_json && hourly_json->at("enabled").boolean(false));
        CHECK(hourly_json && hourly_json->at("nextAt").integer(0) == 120000);
        const Json* morning_json = entry_for(listed, morning.id);
        CHECK(morning_json && morning_json->at("schedule").get_str("kind") == "daily");
        CHECK(morning_json && morning_json->at("schedule").get_str("at") == "07:30");

        // removal
        CHECK(routines.remove(morning.id));
        CHECK(!routines.remove(morning.id));
        CHECK(!routines.find(morning.id).has_value());
        CHECK(routines.size() == 19);
        Routine other;
        const std::string other_bot = new_id();
        CHECK(routines.add("Other bot", other_bot, "Do it", every(60), now, other, problem));
        CHECK(routines.size() == 20);
        routines.remove_for_bot(bot);  // this bot's 19 routines go; the other bot's stays
        CHECK(routines.size() == 1);
        CHECK(routines.find(other.id).has_value());
    }

    // ---- the file: a reopened list has the same routines, a paused one stays paused, and a due one runs once
    {
        const fs::path file = dir / "reopen" / "routines.json";
        fs::create_directories(file.parent_path(), ec);
        Routine hourly;
        Routine morning;
        {
            Routines first(file, 1000);
            CHECK(first.add("Hourly", bot, "Check the inbox", every(60), now, hourly, problem));
            CHECK(first.add("Morning", bot, "Summarize the news", daily_at(450), now, morning, problem));
            first.set_chat(hourly.id, chat);
            CHECK(first.update(morning.id, std::nullopt, std::nullopt, std::nullopt, false, now, problem));
        }
        CHECK(fs::exists(file));
        Routines second(file, 1000);
        CHECK(second.size() == 2);
        const std::optional<Routine> a = second.find(hourly.id);
        const std::optional<Routine> b = second.find(morning.id);
        CHECK(a.has_value() && a->name == "Hourly" && a->prompt == "Check the inbox");
        CHECK(a.has_value() && a->chat_id == chat && a->next_ms == hourly.next_ms);
        CHECK(b.has_value() && !b->enabled && b->next_ms == 0);
        CHECK(has(second.due(hourly.next_ms), hourly.id));       // due at its time
        CHECK(has(second.due(now + 10 * kDayMs), hourly.id));   // came due while closed: runs once on open
        CHECK(!has(second.due(now + 10 * kDayMs), morning.id)); // paused stays out
    }

    // ---- a hand-edited file: the bad entries are skipped, a broken file gives an empty list
    {
        const fs::path file = dir / "edited" / "routines.json";
        fs::create_directories(file.parent_path(), ec);
        const std::string good = new_id();
        Json list = Json::array();
        Json history = Json::array();  // twelve runs; the first note is too long
        for (int i = 0; i < 12; ++i) {
            Json run = Json::object();
            run.set("at", static_cast<long long>(1000 + i));
            run.set("ok", i % 2 == 0);
            run.set("note", i == 0 ? repeat("n", 400) : "Run " + std::to_string(i));
            history.push(std::move(run));
        }
        list.push(saved_entry(good, "Good", bot, "07:30", std::move(history)));
        list.push(saved_entry(new_id(), "Bad time", bot, "25:00"));
        list.push(saved_entry("not-hex", "Bad id", bot, "07:30"));
        list.push(saved_entry(new_id(), "Bad bot", "not-hex", "07:30"));
        Json file_json = Json::object();
        file_json.set("routines", std::move(list));
        write_file_atomic(file, file_json.dump());
        Routines edited(file, 1000);
        const Json shown = edited.list();
        CHECK(edited.size() == 1);
        CHECK(shown.items().size() == 1 && shown.items()[0].get_str("id") == good);
        CHECK(shown.items().size() == 1 && shown.items()[0].at("nextAt").integer(0) > 0);  // enabled: gets its next time
        CHECK(shown.items().size() == 1 && shown.items()[0].at("runs").items().size() == 10);  // ten kept on load
        CHECK(shown.items().size() == 1 && shown.items()[0].at("runs").items()[0].get_str("note").size() == kRoutineNoteChars);
        CHECK(shown.items().size() == 1 && shown.items()[0].at("runs").items()[9].get_str("note") == "Run 9");

        const fs::path broken = dir / "broken" / "routines.json";
        fs::create_directories(broken.parent_path(), ec);
        write_file_atomic(broken, "{ not json");
        Routines none(broken, 1000);
        CHECK(none.size() == 0);
    }

    fs::remove_all(dir, ec);
}
