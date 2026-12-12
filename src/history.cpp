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

}  // namespace aether
