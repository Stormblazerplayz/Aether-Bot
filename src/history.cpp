#include "history.h"

#include <string>

namespace aether {

Json trim_history(const Json& messages, size_t max_chars) {
    const std::vector<Json>& items = messages.items();
    Json out = Json::array();
    if (!messages.is_array() || items.empty()) return out;

    size_t start = items.size();
    size_t total = 0;
    while (start > 0) {
        const size_t size = items[start - 1].get_str("text").size();
        // The newest message is always kept; older ones stop the walk once the limit is reached.
        if (start < items.size() && total + size > max_chars) break;
        total += size;
        --start;
    }
    // A conversation sent to the model starts with the person's message, never with a reply.
    while (start < items.size() && items[start].get_str("role") != "user") ++start;
    for (size_t i = start; i < items.size(); ++i) out.push(items[i]);
    return out;
}

// Messages from the old auto-hello and from failed replies do not belong in the one chat: an old hidden hello, the
// reply it drew, an old "Hello, I am Lightning" greeting, and any assistant message with no text (an error only).
// Their chats are backed up before this runs, so nothing is lost.
static bool starts_with_text(const std::string& text, const char* prefix) {
    const std::string p(prefix);
    return text.size() >= p.size() && text.compare(0, p.size(), p) == 0;
}

Json without_old_noise(const Json& messages) {
    Json kept = Json::array();
    bool after_hidden = false;
    for (const Json& m : messages.items()) {
        const Json* hidden_field = m.find("hidden");
        const bool hidden = hidden_field && hidden_field->truthy();
        const std::string role = m.get_str("role");
        const std::string text = m.get_str("text");
        const bool blank = text.find_first_not_of(" \t\r\n") == std::string::npos;
        bool drop = hidden;
        if (!drop && role == "assistant" && after_hidden) drop = true;
        if (!drop && role == "assistant" && starts_with_text(text, "Hello, I am Lightning")) drop = true;
        if (!drop && role == "assistant" && blank) drop = true;
        after_hidden = hidden;
        if (!drop) kept.push(m);
    }
    return kept;
}

}  // namespace aether
