#include "routines.h"

#include <algorithm>
#include <chrono>
#include <ctime>
#include <exception>
#include <utility>

#include "util.h"

namespace aether {

namespace {

// Days from 1970-01-01 to a civil date (Howard Hinnant's days_from_civil).
int64_t days_from_civil(int64_t y, int m, int d) {
    y -= m <= 2 ? 1 : 0;
    const int64_t era = (y >= 0 ? y : y - 399) / 400;
    const int64_t yoe = y - era * 400;
    const int64_t doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
    const int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + doe - 719468;
}

// Rounds toward minus infinity for b > 0 (times before 1970 must still land on the right day).
int64_t floor_div(int64_t a, int64_t b) {
    int64_t q = a / b;
    if (a % b < 0) --q;
    return q;
}

// localtime keeps one static buffer, so the calls are made one at a time.
std::mutex& clock_lock() {
    static std::mutex lock;
    return lock;
}

Json schedule_json(const RoutineSchedule& s) {
    Json out = Json::object();
    if (s.daily) {
        out.set("kind", "daily");
        out.set("at", clock_text(s.at));
    } else {
        out.set("kind", "interval");
        out.set("minutes", static_cast<long long>(s.minutes));
    }
    return out;
}

// One routine as the page and the file both see it.
Json routine_json(const Routine& r) {
    Json item = Json::object();
    item.set("id", r.id);
    item.set("name", r.name);
    item.set("botId", r.bot_id);
    item.set("prompt", r.prompt);
    item.set("schedule", schedule_json(r.schedule));
    item.set("enabled", r.enabled);
    item.set("chatId", r.chat_id);
    item.set("nextAt", static_cast<long long>(r.next_ms));
    Json runs = Json::array();
    for (const RoutineRun& run : r.runs) {
        Json entry = Json::object();
        entry.set("at", static_cast<long long>(run.at_ms));
        entry.set("ok", run.ok);
        entry.set("note", run.note);
        runs.push(std::move(entry));
    }
    item.set("runs", std::move(runs));
    return item;
}

}  // namespace

bool parse_clock(std::string_view text, int& minutes) {
    if (text.size() != 5 || text[2] != ':') return false;
    const size_t digits[] = {0, 1, 3, 4};
    for (size_t i : digits) {
        if (text[i] < '0' || text[i] > '9') return false;
    }
    const int hour = (text[0] - '0') * 10 + (text[1] - '0');
    const int minute = (text[3] - '0') * 10 + (text[4] - '0');
    if (hour > 23 || minute > 59) return false;
    minutes = hour * 60 + minute;
    return true;
}

std::string clock_text(int minutes) {
    const int hour = minutes / 60;
    const int minute = minutes % 60;
    std::string out = hour < 10 ? "0" : "";
    out += std::to_string(hour) + ":";
    if (minute < 10) out += "0";
    out += std::to_string(minute);
    return out;
}

int64_t local_offset_ms(int64_t epoch_ms) {
    const std::time_t t = static_cast<std::time_t>(floor_div(epoch_ms, 1000));
    std::tm local{};
    {
        std::lock_guard<std::mutex> guard(clock_lock());
        const std::tm* found = std::localtime(&t);
        if (!found) return 0;
        local = *found;
    }
    // The local wall clock read as if it were UTC, minus the real UTC time, is the offset.
    const int64_t days = days_from_civil(local.tm_year + 1900, local.tm_mon + 1, local.tm_mday);
    const int64_t local_seconds = days * 86400 + local.tm_hour * 3600 + local.tm_min * 60 + local.tm_sec;
    return (local_seconds - static_cast<int64_t>(t)) * 1000;
}

int64_t next_due_ms(const RoutineSchedule& schedule, int64_t now_ms, int64_t offset_ms, int64_t minute_ms) {
    if (!schedule.daily) return now_ms + static_cast<int64_t>(schedule.minutes) * minute_ms;
    const int64_t local = now_ms + offset_ms;
    const int64_t day_start = local - ((local % kDayMs) + kDayMs) % kDayMs;  // local midnight
    int64_t due = day_start + static_cast<int64_t>(schedule.at) * 60000;
    if (due <= local) due += kDayMs;  // today's time has passed (or is now): tomorrow
    return due - offset_ms;
}

std::string clean_routine_name(std::string_view raw) { return trim(collapse_spaces(raw)); }

std::string routine_problem(std::string_view name, std::string_view prompt, const RoutineSchedule& schedule) {
    const std::string title = clean_routine_name(name);
    if (title.empty()) return "A routine needs a name.";
    if (utf8_count(title) > kRoutineNameChars) {
        return "A routine's name can be up to " + std::to_string(kRoutineNameChars) + " characters.";
    }
    const std::string words = trim(prompt);
    if (words.empty()) return "A routine needs a prompt: the words the bot should act on.";
    if (utf8_count(words) > kRoutinePromptChars) {
        return "A routine's prompt can be up to " + std::to_string(kRoutinePromptChars) + " characters.";
    }
    if (schedule.daily) {
        if (schedule.at < 0 || schedule.at > 1439) return "The time must be from 00:00 to 23:59.";
    } else if (schedule.minutes < kRoutineMinutesMin || schedule.minutes > kRoutineMinutesMax) {
        return "A routine can run every " + std::to_string(kRoutineMinutesMin) + " to " +
               std::to_string(kRoutineMinutesMax) + " minutes.";
    }
    return "";
}

Routines::Routines(std::filesystem::path file, int64_t minute_ms)
    : file_(std::move(file)), minute_ms_(minute_ms > 0 ? minute_ms : 60000) {
    items_ = load();
}

std::vector<Routine> Routines::load() const {
    std::vector<Routine> out;
    std::string text;
    Json file;
    if (!read_file(file_, text) || !Json::parse(text, file)) return out;
    const int64_t now = std::chrono::duration_cast<std::chrono::milliseconds>(
                            std::chrono::system_clock::now().time_since_epoch())
                            .count();
    for (const Json& item : file.at("routines").items()) {
        if (!item.is_object()) continue;
        Routine r;
        r.id = item.get_str("id");
        r.bot_id = item.get_str("botId");
        r.name = clean_routine_name(item.get_str("name"));
        r.prompt = trim(item.get_str("prompt"));
        const Json& schedule = item.at("schedule");
        r.schedule.daily = schedule.get_str("kind") != "interval";
        if (r.schedule.daily) {
            int minutes = 0;
            if (!parse_clock(schedule.get_str("at"), minutes)) continue;
            r.schedule.at = minutes;
        } else {
            r.schedule.minutes = static_cast<int>(schedule.at("minutes").integer(0));
        }
        r.enabled = item.at("enabled").boolean(true);
        r.chat_id = item.get_str("chatId");
        if (!is_hex_id(r.chat_id)) r.chat_id.clear();
        r.next_ms = item.at("nextAt").integer(0);
        if (!is_hex_id(r.id) || !is_hex_id(r.bot_id) || !routine_problem(r.name, r.prompt, r.schedule).empty()) continue;
        // A saved time that was never set (or was cleared by hand) waits for its next time. A time in the past is kept:
        // the routine then runs once, as the app opens.
        if (r.enabled && r.next_ms <= 0) r.next_ms = next_due_ms(r.schedule, now, local_offset_ms(now), minute_ms_);
        if (!r.enabled) r.next_ms = 0;
        for (const Json& entry : item.at("runs").items()) {
            if (!entry.is_object() || r.runs.size() >= kRoutineRunsKept) continue;
            RoutineRun run;
            run.at_ms = entry.at("at").integer(0);
            run.ok = entry.at("ok").boolean(false);
            run.note = utf8_prefix(trim(entry.get_str("note")), kRoutineNoteChars);
            r.runs.push_back(std::move(run));
        }
        out.push_back(std::move(r));
        if (out.size() >= kMaxRoutines) break;
    }
    return out;
}

void Routines::save_locked() const {
    Json list = Json::array();
    for (const Routine& r : items_) list.push(routine_json(r));
    Json file = Json::object();
    file.set("routines", std::move(list));
    try {
        write_file_atomic(file_, file.dump());
    } catch (const std::exception&) {
        // The change stays in memory and the next save writes it; a routine is never lost by a failed write here.
    }
}

std::vector<Routine>::iterator Routines::find_locked(const std::string& id) {
    return std::find_if(items_.begin(), items_.end(), [&id](const Routine& r) { return r.id == id; });
}

bool Routines::add(const std::string& name, const std::string& bot_id, const std::string& prompt,
                   const RoutineSchedule& schedule, int64_t now_ms, Routine& out, std::string& problem) {
    problem = routine_problem(name, prompt, schedule);
    if (!problem.empty()) return false;
    if (!is_hex_id(bot_id)) {
        problem = "Choose the bot that runs this routine.";
        return false;
    }
    std::lock_guard<std::mutex> guard(lock_);
    if (items_.size() >= kMaxRoutines) {
        problem = "There are already " + std::to_string(kMaxRoutines) + " routines. Delete one first.";
        return false;
    }
    Routine r;
    r.id = new_id();
    r.name = clean_routine_name(name);
    r.bot_id = bot_id;
    r.prompt = trim(prompt);
    r.schedule = schedule;
    r.enabled = true;
    r.next_ms = next_due_ms(schedule, now_ms, local_offset_ms(now_ms), minute_ms_);
    items_.push_back(r);
    save_locked();
    out = r;
    return true;
}

bool Routines::update(const std::string& id, const std::optional<std::string>& name,
                      const std::optional<std::string>& prompt, const std::optional<RoutineSchedule>& schedule,
                      const std::optional<bool>& enabled, int64_t now_ms, std::string& problem) {
    std::lock_guard<std::mutex> guard(lock_);
    auto it = find_locked(id);
    if (it == items_.end()) {
        problem = "That routine no longer exists.";
        return false;
    }
    Routine next = *it;
    if (name) next.name = clean_routine_name(*name);
    if (prompt) next.prompt = trim(*prompt);
    if (schedule) next.schedule = *schedule;
    problem = routine_problem(next.name, next.prompt, next.schedule);
    if (!problem.empty()) return false;
    const bool switched_on = enabled.has_value() && *enabled && !it->enabled;
    if (enabled) next.enabled = *enabled;
    if (!next.enabled) {
        next.next_ms = 0;
    } else if (schedule || switched_on) {
        next.next_ms = next_due_ms(next.schedule, now_ms, local_offset_ms(now_ms), minute_ms_);
    }
    *it = std::move(next);
    save_locked();
    return true;
}

bool Routines::remove(const std::string& id) {
    std::lock_guard<std::mutex> guard(lock_);
    auto it = find_locked(id);
    if (it == items_.end()) return false;
    items_.erase(it);
    save_locked();
    return true;
}

void Routines::remove_for_bot(const std::string& bot_id) {
    std::lock_guard<std::mutex> guard(lock_);
    const size_t before = items_.size();
    items_.erase(std::remove_if(items_.begin(), items_.end(), [&bot_id](const Routine& r) { return r.bot_id == bot_id; }),
                 items_.end());
    if (items_.size() != before) save_locked();
}

std::optional<Routine> Routines::find(const std::string& id) const {
    std::lock_guard<std::mutex> guard(lock_);
    for (const Routine& r : items_) {
        if (r.id == id) return r;
    }
    return std::nullopt;
}

std::vector<std::string> Routines::due(int64_t now_ms) const {
    std::lock_guard<std::mutex> guard(lock_);
    std::vector<std::pair<int64_t, std::string>> hits;
    for (const Routine& r : items_) {
        if (r.enabled && r.next_ms > 0 && r.next_ms <= now_ms) hits.emplace_back(r.next_ms, r.id);
    }
    std::sort(hits.begin(), hits.end());
    std::vector<std::string> ids;
    for (const auto& hit : hits) ids.push_back(hit.second);
    return ids;
}

void Routines::set_chat(const std::string& id, const std::string& chat_id) {
    std::lock_guard<std::mutex> guard(lock_);
    auto it = find_locked(id);
    if (it == items_.end()) return;
    it->chat_id = chat_id;
    save_locked();
}

void Routines::record_run(const std::string& id, const RoutineRun& run, int64_t now_ms) {
    std::lock_guard<std::mutex> guard(lock_);
    auto it = find_locked(id);
    if (it == items_.end()) return;
    RoutineRun kept = run;
    kept.note = utf8_prefix(trim(run.note), kRoutineNoteChars);
    it->runs.insert(it->runs.begin(), std::move(kept));
    if (it->runs.size() > kRoutineRunsKept) it->runs.resize(kRoutineRunsKept);
    if (it->enabled) it->next_ms = next_due_ms(it->schedule, now_ms, local_offset_ms(now_ms), minute_ms_);
    save_locked();
}

Json Routines::list() const {
    std::lock_guard<std::mutex> guard(lock_);
    Json out = Json::array();
    for (const Routine& r : items_) out.push(routine_json(r));
    return out;
}

size_t Routines::size() const {
    std::lock_guard<std::mutex> guard(lock_);
    return items_.size();
}

}  // namespace aether
