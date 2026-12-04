// Tests for the reminders: what a bot may set, the file they are kept in, when they fire, and the background
// thread that fires them. A minute is made short (1000 ms) where the thread runs, so that test takes a second or two.
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <string>
#include <system_error>
#include <thread>

#include "check.h"
#include "json.h"
#include "notify.h"
#include "reminders.h"
#include "tests.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

namespace {

// Waits, for up to about five seconds, until the notifier has a notice.
bool wait_for_notice(const Notifier& notes) {
    for (int i = 0; i < 100; ++i) {
        if (notes.since(0).at("items").size() > 0) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    return false;
}

}  // namespace

void test_reminders() {
    const fs::path dir = fs::temp_directory_path() / ("aether-test-" + new_id());
    std::string problem;

    // ---- what a bot may set
    {
        Notifier notes;
        Reminders reminders(dir / "reminders.json", notes);  // a minute is 60 seconds here
        CHECK(!reminders.add("Stretch", 0, "", problem) && problem.find("1 to 1440") != std::string::npos);
        CHECK(!reminders.add("Stretch", 1441, "", problem));
        CHECK(!reminders.add("   ", 5, "", problem) && problem.find("words") != std::string::npos);
        CHECK(reminders.add("Stretch", 1440, "", problem));
        CHECK(reminders.add("Stand up", 1, "Bot", problem));
        CHECK(reminders.pending() == 2);
        for (int i = 0; i < 18; ++i) CHECK(reminders.add("Item " + std::to_string(i), 5, "", problem));
        CHECK(reminders.pending() == 20);
        CHECK(!reminders.add("One too many", 5, "", problem));
        CHECK(problem == "There are already 20 reminders waiting.");
    }
    {
        // Long text and a long bot name are cut to their limits.
        Notifier notes;
        Reminders reminders(dir / "tidy.json", notes);
        CHECK(reminders.add(std::string(300, 'r'), 5, std::string(60, 'f'), problem));
        Json listed = reminders.list();
        CHECK(listed.items()[0].get_str("text").size() == 160);
        CHECK(listed.items()[0].get_str("from").size() == 40);
    }
    {
        // A minute is the reminders' own length of time: with 1000 ms, two minutes is two seconds.
        Notifier notes;
        Reminders reminders(dir / "scale.json", notes, 1000);
        const int64_t before = epoch_ms_now();
        CHECK(reminders.add("Two minutes", 2, "", problem));
        const int64_t after = epoch_ms_now();
        Json listed = reminders.list();
        const int64_t due = listed.items()[0].at("dueAt").integer();
        CHECK(due >= before + 2000 && due <= after + 2000);
    }
    {
        // A fired reminder is shown once, in the order of its time, with the bot's name when it has one.
        Notifier notes;
        Reminders reminders(dir / "order.json", notes);
        CHECK(reminders.add("Second one", 2, "", problem));
        CHECK(reminders.add("First one", 1, "Bot", problem));
        Json order = reminders.list();
        CHECK(order.items()[0].get_str("text") == "First one");  // soonest first
        CHECK(order.items()[0].get_str("from") == "Bot");
        const int64_t last_due = order.items()[1].at("dueAt").integer();
        CHECK(reminders.fire_due(last_due) == 2);
        Json shown = notes.since(0);
        CHECK(shown.at("items").size() == 2);
        CHECK(shown.at("items").items()[0].get_str("title") == "Reminder from Bot");
        CHECK(shown.at("items").items()[0].get_str("text") == "First one");
        CHECK(shown.at("items").items()[1].get_str("title") == "Reminder");
        CHECK(shown.at("items").items()[1].get_str("text") == "Second one");
        CHECK(shown.at("items").items()[1].get_str("kind") == "reminder");
        CHECK(reminders.pending() == 0);
    }
    {
        // Due exactly on its time: a millisecond early it waits, on the time it is shown, and never twice.
        Notifier notes;
        Reminders reminders(dir / "due.json", notes);
        CHECK(reminders.add("Call back", 1, "", problem));
        Json listed = reminders.list();
        const int64_t due = listed.items()[0].at("dueAt").integer();
        CHECK(reminders.fire_due(due - 1) == 0);
        CHECK(reminders.pending() == 1);
        CHECK(reminders.fire_due(due) == 1);
        CHECK(reminders.pending() == 0);
        CHECK(reminders.fire_due(due + 1000000) == 0);
        CHECK(notes.last() == 1);
    }
    {
        // A reminder survives closing the app: a new object reads it back. Adding before the thread starts keeps the
        // ones already saved.
        Notifier notes;
        Reminders first(dir / "keep.json", notes);
        CHECK(first.add("Keep me", 5, "Bot", problem));
        Reminders second(dir / "keep.json", notes);
        CHECK(second.pending() == 1);
        CHECK(second.add("And me", 6, "", problem));
        Reminders third(dir / "keep.json", notes);
        CHECK(third.pending() == 2);
        Json kept = third.list();
        CHECK(kept.items()[0].get_str("text") == "Keep me" && kept.items()[0].get_str("from") == "Bot");
    }
    {
        // A damaged file gives nothing. In a good file, the bad entries are dropped and the good ones kept.
        write_file_atomic(dir / "damaged.json", "{oops");
        Notifier notes;
        Reminders broken(dir / "damaged.json", notes);
        CHECK(broken.pending() == 0);
        write_file_atomic(dir / "mixed.json", R"JSON({"reminders":[
            {"id":"bad","text":"no real id","from":"","due":5},
            {"id":"0123456789abcdef0123456789abcdef","text":"   ","from":"","due":5},
            {"id":"0123456789abcdef0123456789abcdef","text":"never due","from":"","due":0},
            {"id":"fedcba9876543210fedcba9876543210","text":"good one","from":"Bot","due":5}]})JSON");
        Reminders mixed(dir / "mixed.json", notes);
        CHECK(mixed.pending() == 1);
        Json kept = mixed.list();
        CHECK(kept.items()[0].get_str("text") == "good one");
    }
    {
        // A reminder that came due while the app was closed shows as soon as the app starts.
        write_file_atomic(dir / "overdue.json", R"JSON({"reminders":[
            {"id":"0123456789abcdef0123456789abcdef","text":"Missed","from":"","due":5}]})JSON");
        Notifier notes;
        Reminders overdue(dir / "overdue.json", notes, 1000);
        overdue.start();
        CHECK(wait_for_notice(notes));
        overdue.stop();
        overdue.stop();  // stopping twice is harmless
        CHECK(overdue.pending() == 0);
        Json shown = notes.since(0);
        CHECK(shown.at("items").size() == 1);
        CHECK(shown.at("items").items()[0].get_str("text") == "Missed");
    }
    {
        // The thread shows a reminder when its minute comes (one second here), then the thread stops cleanly.
        Notifier notes;
        Reminders soon(dir / "soon.json", notes, 1000);
        CHECK(soon.add("Soon", 1, "Bot", problem));
        soon.start();
        soon.start();  // already running: nothing more starts
        CHECK(wait_for_notice(notes));
        soon.stop();
        CHECK(soon.pending() == 0);
        Json shown = notes.since(0);
        CHECK(shown.at("items").size() == 1);
        CHECK(shown.at("items").items()[0].get_str("title") == "Reminder from Bot");
    }
    {
        // The folder is blocked by a file, so the save fails. The reminder is still set, and it still fires.
        write_file_atomic(dir / "blocker", "not a folder");
        Notifier notes;
        Reminders stuck(dir / "blocker" / "reminders.json", notes);
        CHECK(stuck.add("Still set", 1, "", problem));
        CHECK(stuck.pending() == 1);
        CHECK(stuck.fire_due(epoch_ms_now() + 3600000) == 1);
    }
    std::error_code ec;
    fs::remove_all(dir, ec);
}
