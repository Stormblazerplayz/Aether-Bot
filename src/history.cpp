// Looking back through a bot's old chats: see history.h.
#include "history.h"

#include <algorithm>
#include <cstddef>
#include <utility>

#include "util.h"
#include "web.h"

namespace aether {

namespace {

constexpr size_t kCutNoteReserve = 80;  // room kept for the note that says how much of a long message was left out
constexpr size_t kFullIdChars = 32;     // a whole chat id

char lower_char(char c) { return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c; }

// A mark at the end of a word that is not part of it: a quote mark, a comma and the like.
bool edge_mark(char c) {
    switch (c) {
        case '"':
        case '\'':
        case '`':
        case ',':
        case ';':
        case ':':
        case '.':
        case '!':
        case '?':
        case '(':
        case ')':
        case '[':
        case ']':
        case '{':
        case '}':
        case '<':
        case '>':
            return true;
        default:
            return false;
    }
}

std::string clean_word(std::string_view token) {
    size_t begin = 0;
    size_t end = token.size();
    while (begin < end && edge_mark(token[begin])) ++begin;
    while (end > begin && edge_mark(token[end - 1])) --end;
    std::string word(token.substr(begin, end - begin));
    for (char& c : word) c = lower_char(c);
    return utf8_prefix(word, kHistoryWordChars);
}

std::string name_of(const BotNameFn& bot_name, const std::string& id, const char* fallback) {
    std::string name = bot_name && !id.empty() ? bot_name(id) : std::string();
    return name.empty() ? std::string(fallback) : name;
}

bool has_word(std::string_view text, const std::string& word) { return find_ci(text, word) != std::string_view::npos; }

// A short quote of a line: its words with single spaces, from a little before the earliest match of any word (at a word
// start) and on for up to kHistoryQuoteChars characters, with "..." at each end that was cut.
std::string quote_of(std::string_view line, const std::vector<std::string>& words) {
    const std::string text = collapse_spaces(line);
    size_t at = std::string::npos;
    for (const std::string& word : words) {
        const size_t found = find_ci(text, word);
        if (found < at) at = found;  // npos is the largest value, so the earliest match wins
    }
    if (at == std::string::npos) at = 0;
    const size_t point = utf8_count(std::string_view(text).substr(0, at));
    const size_t skip = point > kHistoryQuoteLead ? point - kHistoryQuoteLead : 0;
    size_t from = 0;  // the byte where the quote starts: `skip` characters in
    for (size_t seen = 0; seen < skip && from < text.size(); ++seen) utf8_next(text, from);
    // It starts at a whole word: the rest of a word the cut went through is left out (unless the match is in that word).
    if (from > 0 && text[from - 1] != ' ') {
        const size_t space = text.find(' ', from);
        if (space != std::string::npos && space < at) from = space + 1;
    }
    const std::string window = utf8_prefix(std::string_view(text).substr(from), kHistoryQuoteChars);
    const bool more = from + window.size() < text.size();
    return std::string(from > 0 ? "..." : "") + window + (more ? "..." : "");
}

}  // namespace

std::vector<std::string> history_words(std::string_view query) {
    std::vector<std::string> words;
    const std::string spaced = collapse_spaces(query);
    size_t start = 0;
    while (start <= spaced.size() && words.size() < kHistoryWords) {
        size_t end = spaced.find(' ', start);
        if (end == std::string::npos) end = spaced.size();
        const std::string word = clean_word(std::string_view(spaced).substr(start, end - start));
        if (!word.empty() && std::find(words.begin(), words.end(), word) == words.end()) words.push_back(word);
        start = end + 1;
    }
    return words;
}

std::vector<HistoryLine> history_lines(const Json& chat, const BotNameFn& bot_name) {
    std::vector<HistoryLine> lines;
    const std::string lead = name_of(bot_name, chat.get_str("botId"), "Bot");
    for (const Json& message : chat.at("messages").items()) {
        if (!message.is_object() || message.at("hidden").boolean()) continue;
        const std::string role = message.get_str("role");
        if (role != "user" && role != "assistant") continue;
        std::string text = trim(message.get_str("text"));
        for (const Json& picture : message.at("attachments").items()) {
            const std::string name = collapse_spaces(picture.get_str("name"));
            if (!text.empty()) text += "\n";
            text += name.empty() ? std::string("[image]") : "[image: " + name + "]";
        }
        if (text.empty()) continue;
        HistoryLine line;
        if (role == "user") {
            line.who = "Person";
        } else {
            const std::string from = message.get_str("from");
            line.who = neutralize_control_tags(from.empty() ? lead : name_of(bot_name, from, "Teammate"));
        }
        line.text = neutralize_control_tags(text);
        lines.push_back(std::move(line));
    }
    return lines;
}

bool history_match(const std::string& title, const std::vector<HistoryLine>& lines, const std::vector<std::string>& words,
                   HistoryHit& hit) {
    hit.quotes.clear();
    if (words.empty()) return true;
    // Every word has to be somewhere in the chat: its title, or any one of its lines.
    for (const std::string& word : words) {
        bool found = has_word(title, word);
        for (size_t i = 0; i < lines.size() && !found; ++i) found = has_word(lines[i].text, word);
        if (!found) return false;
    }
    // The lines that hold a word, with how many different words each holds. They are listed latest first, so a stable
    // sort by that number keeps a later line before an earlier one that ties.
    struct Scored {
        size_t index;
        size_t count;
    };
    std::vector<Scored> scored;
    for (size_t i = lines.size(); i-- > 0;) {
        size_t count = 0;
        for (const std::string& word : words) {
            if (has_word(lines[i].text, word)) ++count;
        }
        if (count > 0) scored.push_back({i, count});
    }
    std::stable_sort(scored.begin(), scored.end(), [](const Scored& a, const Scored& b) { return a.count > b.count; });
    if (scored.size() > kHistoryQuotes) scored.resize(kHistoryQuotes);
    std::sort(scored.begin(), scored.end(), [](const Scored& a, const Scored& b) { return a.index < b.index; });
    for (const Scored& pick : scored) {
        hit.quotes.push_back(lines[pick.index].who + ": " + quote_of(lines[pick.index].text, words));
    }
    return true;
}

HistoryRead history_read(const std::vector<HistoryLine>& lines, size_t from) {
    HistoryRead out;
    if (from < 1 || from > lines.size()) return out;
    out.first = from;
    size_t used = 0;  // the characters in out.text so far
    for (size_t i = from - 1; i < lines.size(); ++i) {
        const std::string head = "[" + std::to_string(i + 1) + "] " + lines[i].who + ": ";
        const std::string block = head + lines[i].text + "\n";
        const size_t chars = utf8_count(block);
        if (used + chars <= kHistoryReadChars) {
            out.text += block;
            used += chars;
            out.last = i + 1;
            continue;
        }
        if (used > 0) break;  // this message starts the next part
        // The first message alone is too long: its words are cut, and the note says how much is left out.
        const size_t room = kHistoryReadChars - utf8_count(head) - kCutNoteReserve;
        const size_t left = utf8_count(lines[i].text) - room;
        out.text += head + utf8_prefix(lines[i].text, room) + "\n[Cut here: " + std::to_string(left) +
                    " more characters of this message.]\n";
        out.last = i + 1;
        out.cut = true;
        break;
    }
    return out;
}

std::string history_short_id(const std::string& id) { return id.substr(0, kHistoryIdChars); }

bool history_id_like(std::string_view text) {
    if (text.size() < kHistoryMinIdChars || text.size() > kFullIdChars) return false;
    for (char c : text) {
        const char lower = lower_char(c);
        if (!((lower >= '0' && lower <= '9') || (lower >= 'a' && lower <= 'f'))) return false;
    }
    return true;
}

std::vector<size_t> history_ids_starting(const std::vector<std::string>& ids, std::string_view text) {
    std::vector<size_t> found;
    if (!history_id_like(text)) return found;
    std::string prefix(text);
    for (char& c : prefix) c = lower_char(c);
    for (size_t i = 0; i < ids.size(); ++i) {
        if (ids[i].compare(0, prefix.size(), prefix) == 0) found.push_back(i);
    }
    return found;
}

}  // namespace aether
