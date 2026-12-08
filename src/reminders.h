// Reminders a bot sets for the person ("remind me in 10 minutes"). They are kept in a file, so a reminder survives
// closing the app, and a background thread shows each one as a notice when its time comes. A reminder that came due
// while the app was closed shows as soon as the app opens again.
#pragma once

#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "json.h"
#include "notify.h"

namespace aether {

inline constexpr size_t kMaxReminders = 20;          // waiting at once
inline constexpr int kReminderMinutesMax = 1440;     // a day
inline constexpr size_t kReminderTextChars = 160;
inline constexpr size_t kReminderFromChars = 40;

struct Reminder {
    std::string id;
    std::string text;
    std::string from;   // the bot that set it
    int64_t due_ms = 0; // epoch milliseconds
};

class Reminders {
public:
    // minute_ms is how long "a minute" lasts (the tests make it short).
    Reminders(std::filesystem::path file, Notifier& notifier, int64_t minute_ms = 60000);
    ~Reminders();
    Reminders(const Reminders&) = delete;
    Reminders& operator=(const Reminders&) = delete;

    void start();  // reads the saved reminders and starts the thread
    void stop();

    // Sets one. False, with the reason, when the text is empty, the minutes are out of range or too many are waiting.
    bool add(const std::string& text, long long minutes, const std::string& from, std::string& problem);
    size_t pending() const;
    Json list() const;  // [{id, text, from, dueAt}] soonest first

    // Shows every reminder due by now_ms and forgets it. Returns how many. (The thread calls this; the tests do too.)
    size_t fire_due(int64_t now_ms);

private:
    void loop();
    void save_locked() const;
    std::vector<Reminder> load() const;

    std::filesystem::path file_;
    Notifier& notifier_;
    int64_t minute_ms_;
    mutable std::mutex lock_;
    std::condition_variable wake_;
    std::vector<Reminder> items_;
    bool running_ = false;
    std::thread thread_;
};

// Epoch milliseconds now.
int64_t epoch_ms_now();

}  // namespace aether
