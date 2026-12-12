#include "turn_review.h"

#include <cctype>

namespace aether {

namespace {

std::string lower(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

// Words that mean the user wants something current or from the web.
bool asks_for_web(const std::string& request) {
    static const char* const kWords[] = {"search", "look up", "lookup", "google", "latest", "news",
                                         "today", "right now", "current", "weather", "price"};
    const std::string text = lower(request);
    for (const char* w : kWords) {
        if (text.find(w) != std::string::npos) return true;
    }
    return false;
}

bool blank(const std::string& s) {
    for (char c : s) {
        if (!std::isspace(static_cast<unsigned char>(c))) return false;
    }
    return true;
}

}  // namespace

ReviewVerdict review_reply(const ReviewFacts& facts) {
    if (blank(facts.reply)) {
        return {false, true, "Your reply was empty. Answer the user's last message."};
    }
    if (facts.cut_off) {
        return {false, true, "Your reply was cut off at the length limit. Finish the answer in fewer words."};
    }
    if (facts.can_search && !facts.searched && asks_for_web(facts.request)) {
        return {false, true,
                "The user asked for something current or from the web. Call the web_search tool first, "
                "then answer from its results."};
    }
    if (facts.search_failed) {
        return {false, false, "The web search failed, so the answer must say that it could not check."};
    }
    if (facts.todo_touched && facts.todo_open > 0) {
        return {false, false, "Some to-dos are still open. Say which are left."};
    }
    return {};
}

std::string review_nudge(const ReviewVerdict& verdict) {
    return "Checker: " + verdict.problem;
}

}  // namespace aether
