#include "status.h"

#include "json.h"
#include "util.h"

namespace aether {

std::string status_text(bool busy, std::string_view chat_title, uint64_t now_ms) {
    Json body = Json::object();
    body.set("busy", Json(busy));
    body.set("title", std::string(chat_title));
    body.set("updated", static_cast<long long>(now_ms));
    return body.dump();
}

bool write_status(const std::filesystem::path& file, bool busy, std::string_view chat_title, uint64_t now_ms,
                  StatusWriter& writer) {
    const std::string key = std::string(busy ? "1" : "0") + "|" + std::string(chat_title);
    const bool changed = key != writer.last_busy_and_title;
    const bool due = now_ms >= writer.last_ms + 5000;
    if (!changed && !due) return false;
    write_file_atomic(file, status_text(busy, chat_title, now_ms));
    writer.last_busy_and_title = key;
    writer.last_ms = now_ms;
    return true;
}

}  // namespace aether
