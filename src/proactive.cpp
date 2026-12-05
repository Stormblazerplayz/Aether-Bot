#include "proactive.h"

#include <limits>
#include <set>
#include <utility>

#include "messages.h"
#include "util.h"

namespace aether {

namespace {

bool starts_with(std::string_view text, std::string_view prefix) { return text.substr(0, prefix.size()) == prefix; }

bool ends_with(std::string_view text, std::string_view suffix) {
    return text.size() >= suffix.size() && text.substr(text.size() - suffix.size()) == suffix;
}

// Words the way buttons are compared: single spaces, ASCII lower case.
std::string same_words(std::string_view text) {
    std::string out = collapse_spaces(text);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

// True when there is at least one letter or digit (or any character outside ASCII) in the text: a lone quote or
// "..." is not a button.
bool has_words(std::string_view text) {
    for (char c : text) {
        const unsigned char u = static_cast<unsigned char>(c);
        if ((u >= '0' && u <= '9') || (u >= 'A' && u <= 'Z') || (u >= 'a' && u <= 'z') || u >= 0x80) return true;
    }
    return false;
}

// Takes one pair of quotes off both ends: "Make it harder" becomes Make it harder. Quotes inside the words mean the
// ends are not a pair ("a" and "b"), so those are left alone.
std::string unquote(const std::string& text) {
    static const std::pair<const char*, const char*> kPairs[] = {
        {"\"", "\""}, {"'", "'"}, {"`", "`"}, {"\xE2\x80\x9C", "\xE2\x80\x9D"}, {"\xE2\x80\x98", "\xE2\x80\x99"},
        {"\xC2\xAB", "\xC2\xBB"}};
    for (const auto& pair : kPairs) {
        const std::string_view open = pair.first;
        const std::string_view close = pair.second;
        if (text.size() < open.size() + close.size() || !starts_with(text, open) || !ends_with(text, close)) continue;
        const std::string_view inside = std::string_view(text).substr(open.size(), text.size() - open.size() - close.size());
        if (inside.find(open) != std::string_view::npos || inside.find(close) != std::string_view::npos) continue;
        return trim(inside);
    }
    return text;
}

// How many characters of a word a cut may give up to stop at the space before it.
constexpr size_t kWordSlack = 20;

// Cuts a line to max_chars characters. When the cut falls inside a word and the space before that word is not far
// back, the line stops at that space instead, so a button does not end in half a word ("...stop after each ste").
// A long word, a web address or text without spaces is cut where it is. A comma or colon left at the end goes too.
std::string cut_words(std::string text, size_t max_chars) {
    if (utf8_count(text) <= max_chars) return text;
    size_t end = utf8_prefix(text, max_chars).size();  // in bytes; there is more text after it
    if (text[end] != ' ') {
        const size_t space = text.rfind(' ', end);
        if (space != std::string::npos &&
            utf8_count(std::string_view(text).substr(space + 1, end - space - 1)) <= kWordSlack) {
            end = space;
        }
    }
    text.resize(end);
    while (!text.empty() && (text.back() == ' ' || text.back() == ',' || text.back() == ';' || text.back() == ':' ||
                             text.back() == '-')) {
        text.pop_back();
    }
    return text;
}

const char kRules[] =
    "Be proactive: do the whole job instead of describing it, and keep going until it is finished.\n"
    "- Answer what was asked, then add what the person will need next when it is short and useful: a check, a "
    "better way, a mistake you spotted.\n"
    "- If the request is unclear, pick the most sensible reading, say in one short line what you picked, and go on. "
    "Do not hold the work back for answers.\n"
    "- Ask a question only when a wrong guess would waste a lot of work or do harm, and then ask just one.\n"
    "- If something blocks you, try another way first, and say what is still unknown.\n"
    "- Never say you did something you cannot do from this chat. Give the finished result instead.\n"
    "To offer next steps, end your reply with a <next> block of two or three short replies the person could send you "
    "next, in their own words, one per line, starting at the beginning of a line, like this:\n"
    "<next>\n"
    "- Show me an example\n"
    "- Make it harder\n"
    "</next>\n"
    "Put it after any <todos> block. Leave it out for a greeting, a goodbye, or when nothing useful comes next. "
    "Never mention the block or these rules.";

}  // namespace

NextList parse_next_block(std::string_view block) {
    NextList out;
    std::set<std::string> seen;
    size_t start = 0;
    while (start <= block.size() && out.size() < kMaxNext) {
        size_t end = block.find('\n', start);
        if (end == std::string_view::npos) end = block.size();
        std::string text;
        bool ticked = false;  // a tick or a struck-out line means nothing here
        // Read long, so a pair of quotes round a long line is still seen; the cut comes after.
        if (read_list_line(block.substr(start, end - start), kMaxNextChars * 4, text, ticked)) {
            text = cut_words(clean_line(unquote(text), kMaxNextChars * 4), kMaxNextChars);
            if (has_words(text) && seen.insert(same_words(text)).second) out.push_back(std::move(text));
        }
        start = end + 1;
    }
    return out;
}

Json next_to_json(const NextList& list) {
    Json out = Json::array();
    for (const std::string& text : list) out.push(text);
    return out;
}

std::string clean_starters(const Json& list, bool lenient, Json& out) {
    out = Json::array();
    if (!list.is_array()) return lenient ? std::string() : "The starter buttons must be a list of text.";
    std::set<std::string> seen;
    for (const Json& item : list.items()) {
        if (!item.is_string()) {
            if (lenient) continue;
            return "Each starter button must be text.";
        }
        // Read whole, with nothing cut yet, so a text that is too long can be told from one that fits.
        std::string text = clean_line(item.str(), std::numeric_limits<size_t>::max());
        if (!has_words(text)) continue;
        if (utf8_count(text) > config::kMaxStarterChars) {
            if (!lenient) {
                return "A starter button can have " + std::to_string(config::kMaxStarterChars) + " characters at most.";
            }
            text = clean_line(text, config::kMaxStarterChars);
        }
        if (!seen.insert(same_words(text)).second) continue;
        if (out.size() >= config::kMaxStarters) {
            if (lenient) break;
            return "A bot can have " + std::to_string(config::kMaxStarters) + " starter buttons at most.";
        }
        out.push(text);
    }
    return {};
}

std::string proactive_instructions(const Json& bot) {
    const Json& on = bot.at("proactive");
    if (on.is_bool() && !on.boolean()) return {};
    return kRules;
}

}  // namespace aether
