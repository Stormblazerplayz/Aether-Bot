#include "conversation_log.h"

#include <fstream>
#include <string_view>

#include "util.h"

namespace aether {

namespace {

namespace fs = std::filesystem;

Json entry_json(const LogEntry& e) {
    Json j = Json::object();
    j.set("ts", e.ts);
    j.set("chatId", e.chat_id);
    j.set("model", e.model);
    j.set("request", e.request);
    j.set("reply", e.reply);
    j.set("review", e.review);
    j.set("stopReason", e.stop_reason);
    j.set("searches", e.searches);
    return j;
}

}  // namespace

ConversationLog::ConversationLog(fs::path data_dir)
    : dir_(data_dir / "logs"),
      file_(dir_ / "conversations.jsonl"),
      settings_(dir_ / "settings.json") {}

bool ConversationLog::enabled() const {
    std::lock_guard<std::mutex> guard(lock_);
    std::string text;
    Json s;
    // On by default: the log is off only when the user has switched it off.
    if (!read_file(settings_, text) || !Json::parse(text, s)) return true;
    return s.at("enabled").boolean(true);
}

void ConversationLog::set_enabled(bool on) {
    std::lock_guard<std::mutex> guard(lock_);
    fs::create_directories(dir_);
    Json s = Json::object();
    s.set("enabled", on);
    write_file_atomic(settings_, s.dump());
}

bool ConversationLog::append(const LogEntry& entry) {
    if (entry.reply.empty() || !enabled()) return false;
    std::lock_guard<std::mutex> guard(lock_);
    fs::create_directories(dir_);
    std::ofstream out(file_, std::ios::binary | std::ios::app);
    if (!out) return false;
    out << entry_json(entry).dump() << '\n';
    return static_cast<bool>(out);
}

size_t ConversationLog::count_locked() const {
    std::string text;
    if (!read_file(file_, text)) return 0;
    size_t n = 0;
    for (char c : text) {
        if (c == '\n') n++;
    }
    return n;
}

Json ConversationLog::status() const {
    const bool on = enabled();
    std::lock_guard<std::mutex> guard(lock_);
    Json j = Json::object();
    j.set("enabled", on);
    j.set("entries", static_cast<long long>(count_locked()));
    std::error_code ec;
    const auto size = fs::exists(file_, ec) ? fs::file_size(file_, ec) : 0;
    j.set("bytes", static_cast<long long>(ec ? 0 : size));
    j.set("file", "logs/conversations.jsonl");
    return j;
}

size_t ConversationLog::clear() {
    std::lock_guard<std::mutex> guard(lock_);
    const size_t n = count_locked();
    std::error_code ec;
    fs::remove(file_, ec);
    return n;
}

Json ConversationLog::export_training() {
    std::lock_guard<std::mutex> guard(lock_);
    std::string text;
    read_file(file_, text);
    fs::create_directories(dir_);
    const std::string stamp = now_iso();
    std::string name = "training-";
    for (char c : stamp.substr(0, 19)) name += (c == ':' ? '-' : c);
    const fs::path out_path = dir_ / (name + ".jsonl");

    std::string out;
    long long written = 0;
    size_t start = 0;
    while (start < text.size()) {
        size_t nl = text.find('\n', start);
        if (nl == std::string::npos) nl = text.size();
        std::string_view line(text.data() + start, nl - start);
        start = nl + 1;
        Json e;
        if (line.empty() || !Json::parse(line, e)) continue;
        if (e.get_str("request").empty() || e.get_str("reply").empty()) continue;
        Json user = Json::object();
        user.set("role", "user");
        user.set("content", e.get_str("request"));
        Json assistant = Json::object();
        assistant.set("role", "assistant");
        assistant.set("content", e.get_str("reply"));
        Json row = Json::object();
        Json messages = Json::array();
        messages.push(user);
        messages.push(assistant);
        row.set("messages", messages);
        out += row.dump() + "\n";
        written++;
    }
    write_file_atomic(out_path, out);

    Json j = Json::object();
    j.set("path", out_path.string());
    j.set("replies", written);
    return j;
}

}  // namespace aether
