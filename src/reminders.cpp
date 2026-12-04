#include "reminders.h"

#include <algorithm>
#include <chrono>
#include <exception>
#include <utility>

#include "messages.h"
#include "util.h"

namespace aether {

int64_t epoch_ms_now() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
        .count();
}

Reminders::Reminders(std::filesystem::path file, Notifier& notifier, int64_t minute_ms)
    : file_(std::move(file)), notifier_(notifier), minute_ms_(minute_ms > 0 ? minute_ms : 60000) {
    // Read now, so a reminder added before start() is saved with the ones already waiting, not in place of them.
    items_ = load();
}

Reminders::~Reminders() { stop(); }

std::vector<Reminder> Reminders::load() const {
    std::vector<Reminder> out;
    std::string text;
    Json file;
    if (!read_file(file_, text) || !Json::parse(text, file)) return out;
    for (const Json& item : file.at("reminders").items()) {
        if (!item.is_object()) continue;
        Reminder r;
        r.id = item.get_str("id");
        r.text = clean_line(item.get_str("text"), kReminderTextChars);
        r.from = clean_line(item.get_str("from"), kReminderFromChars);
        r.due_ms = item.at("due").integer(0);
        if (!is_hex_id(r.id) || r.text.empty() || r.due_ms <= 0) continue;
        out.push_back(std::move(r));
        if (out.size() >= kMaxReminders) break;
    }
    return out;
}

void Reminders::save_locked() const {
    Json list = Json::array();
    for (const Reminder& r : items_) {
        Json item = Json::object();
        item.set("id", r.id);
        item.set("text", r.text);
        item.set("from", r.from);
        item.set("due", static_cast<long long>(r.due_ms));
        list.push(std::move(item));
    }
    Json file = Json::object();
    file.set("reminders", std::move(list));
    try {
        write_file_atomic(file_, file.dump());
    } catch (const std::exception&) {
        // The reminder still fires this time; it is only lost if the app closes before then.
    }
}

void Reminders::start() {
    std::lock_guard<std::mutex> guard(lock_);
    if (running_) return;
    items_ = load();
    // The new thread waits for this lock, so it sees running_ set. If the thread cannot start, nothing is running.
    thread_ = std::thread([this] { loop(); });
    running_ = true;
}

void Reminders::stop() {
    {
        std::lock_guard<std::mutex> guard(lock_);
        if (!running_) return;
        running_ = false;
    }
    wake_.notify_all();
    if (thread_.joinable()) thread_.join();
}

void Reminders::loop() {
    std::unique_lock<std::mutex> guard(lock_);
    while (running_) {
        guard.unlock();
        fire_due(epoch_ms_now());
        guard.lock();
        if (!running_) break;
        wake_.wait_for(guard, std::chrono::milliseconds(200));
    }
}

size_t Reminders::fire_due(int64_t now_ms) {
    const auto is_due = [now_ms](const Reminder& r) { return r.due_ms <= now_ms; };
    std::vector<Reminder> due;
    {
        std::lock_guard<std::mutex> guard(lock_);
        if (std::none_of(items_.begin(), items_.end(), is_due)) return 0;
        std::vector<Reminder> keep;
        for (Reminder& r : items_) (is_due(r) ? due : keep).push_back(std::move(r));
        items_ = std::move(keep);
        save_locked();  // forgotten before it is shown, so it can never show twice
    }
    std::sort(due.begin(), due.end(), [](const Reminder& a, const Reminder& b) { return a.due_ms < b.due_ms; });
    for (const Reminder& r : due) {
        notifier_.notify(r.from.empty() ? "Reminder" : "Reminder from " + r.from, r.text, "reminder");
    }
    return due.size();
}

bool Reminders::add(const std::string& text, long long minutes, const std::string& from, std::string& problem) {
    const std::string clean = clean_line(text, kReminderTextChars);
    if (clean.empty()) {
        problem = "A reminder needs words to remind the person of.";
        return false;
    }
    if (minutes < 1 || minutes > kReminderMinutesMax) {
        problem = "A reminder can be from 1 to " + std::to_string(kReminderMinutesMax) + " minutes away.";
        return false;
    }
    std::lock_guard<std::mutex> guard(lock_);
    if (items_.size() >= kMaxReminders) {
        problem = "There are already " + std::to_string(kMaxReminders) + " reminders waiting.";
        return false;
    }
    Reminder r;
    r.id = new_id();
    r.text = clean;
    r.from = clean_line(from, kReminderFromChars);
    r.due_ms = epoch_ms_now() + minutes * minute_ms_;
    items_.push_back(std::move(r));
    save_locked();
    wake_.notify_all();
    return true;
}

size_t Reminders::pending() const {
    std::lock_guard<std::mutex> guard(lock_);
    return items_.size();
}

Json Reminders::list() const {
    std::vector<Reminder> sorted;
    {
        std::lock_guard<std::mutex> guard(lock_);
        sorted = items_;
    }
    std::sort(sorted.begin(), sorted.end(), [](const Reminder& a, const Reminder& b) { return a.due_ms < b.due_ms; });
    Json out = Json::array();
    for (const Reminder& r : sorted) {
        Json item = Json::object();
        item.set("id", r.id);
        item.set("text", r.text);
        item.set("from", r.from);
        item.set("dueAt", static_cast<long long>(r.due_ms));
        out.push(std::move(item));
    }
    return out;
}

}  // namespace aether
