#include "todos.h"

#include <algorithm>
#include <set>

#include "messages.h"
#include "util.h"

namespace aether {

namespace {

bool starts_with(std::string_view text, std::string_view prefix) { return text.substr(0, prefix.size()) == prefix; }

std::string new_unique_id(std::set<std::string>& used) {
    for (;;) {
        std::string id = new_id();
        if (used.insert(id).second) return id;
    }
}

// One line of a block: its task (cut to max_chars), or nothing for a blank line, a fence or a heading.
bool read_line(std::string_view raw, size_t max_chars, std::string& text, bool& done, bool& blocked) {
    std::string s = trim(raw);
    done = false;
    blocked = false;
    if (s.empty() || starts_with(s, "```") || starts_with(s, "~~~")) return false;
    // A line of only dashes, stars and the like is a rule or a stray bullet, not a task.
    if (s.find_first_not_of("-*_=~#+ \t") == std::string::npos || s == "\xE2\x80\xA2") return false;
    bool marked = false;
    // A bullet: "- ", "* ", "+ ", "• ", or a number like "1." or "2)".
    if (s.size() > 1 && (s[0] == '-' || s[0] == '*' || s[0] == '+') && (s[1] == ' ' || s[1] == '\t' || s[1] == '[')) {
        s = trim(std::string_view(s).substr(1));
        marked = true;
    } else if (starts_with(s, "\xE2\x80\xA2")) {  // •
        s = trim(std::string_view(s).substr(3));
        marked = true;
    } else {
        size_t digits = 0;
        while (digits < s.size() && digits < 3 && s[digits] >= '0' && s[digits] <= '9') ++digits;
        if (digits > 0 && digits + 1 < s.size() && (s[digits] == '.' || s[digits] == ')') &&
            (s[digits + 1] == ' ' || s[digits + 1] == '\t')) {
            s = trim(std::string_view(s).substr(digits + 1));
            marked = true;
        }
    }
    // A box: [ ] or [x] (or a tick mark), or [!] for a task that is blocked.
    if (s.size() >= 2 && s[0] == '[') {
        size_t close = s.find(']');
        if (close != std::string::npos && close <= 4) {
            std::string inside = trim(std::string_view(s).substr(1, close - 1));
            if (inside.empty()) {
                marked = true;
                s = trim(std::string_view(s).substr(close + 1));
            } else if (inside == "x" || inside == "X" || inside == "\xE2\x9C\x93" || inside == "\xE2\x9C\x94") {
                done = true;
                marked = true;
                s = trim(std::string_view(s).substr(close + 1));
            } else if (inside == "!") {
                blocked = true;
                marked = true;
                s = trim(std::string_view(s).substr(close + 1));
            }
        }
    }
    // Crossed out means done. Bold around a whole task is only decoration.
    if (s.size() > 4 && starts_with(s, "~~") && s.compare(s.size() - 2, 2, "~~") == 0) {
        done = true;
        s = trim(std::string_view(s).substr(2, s.size() - 4));
    }
    if (done) blocked = false;  // a task that is done is not waiting for anything
    if (s.size() > 4 && starts_with(s, "**") && s.compare(s.size() - 2, 2, "**") == 0) {
        s = trim(std::string_view(s).substr(2, s.size() - 4));
    }
    if (!marked && !s.empty() && s.back() == ':') return false;  // a heading line, not a task
    text = clean_line(s, max_chars);
    return !text.empty();
}

}  // namespace

bool read_list_line(std::string_view raw, size_t max_chars, std::string& text, bool& done) {
    bool blocked = false;
    return read_line(raw, max_chars, text, done, blocked);
}

bool read_list_line(std::string_view raw, size_t max_chars, std::string& text, bool& done, bool& blocked) {
    return read_line(raw, max_chars, text, done, blocked);
}

Json todos_to_json(const TodoList& list) {
    Json out = Json::array();
    for (const TodoItem& item : list) {
        Json row = Json::object();
        row.set("id", item.id);
        row.set("text", item.text);
        row.set("done", item.done);
        if (item.blocked && !item.done) row.set("blocked", true);  // only when it is, so a plain list is unchanged
        out.push(std::move(row));
    }
    return out;
}

TodoList todos_from_json(const Json& value) {
    TodoList out;
    if (!value.is_array()) return out;
    std::set<std::string> used;
    for (const Json& item : value.items()) {
        if (out.size() >= kMaxTodos) break;
        if (!item.is_object()) continue;
        std::string text = clean_line(item.get_str("text"), kMaxTodoChars);
        if (text.empty()) continue;
        std::string id = item.get_str("id");
        if (!is_hex_id(id) || used.count(id)) id.clear();
        if (id.empty()) id = new_unique_id(used);
        else used.insert(id);
        const bool done = item.at("done").boolean();
        out.push_back({id, text, done, !done && item.at("blocked").boolean()});
    }
    return out;
}

bool todos_from_page(const Json& value, TodoList& out, std::string& problem) {
    if (!value.is_array()) {
        problem = "The to-do list must be a list of tasks.";
        return false;
    }
    if (value.size() > kMaxTodos) {
        problem = "That is too many tasks. A list holds " + std::to_string(kMaxTodos) + " at most.";
        return false;
    }
    for (const Json& item : value.items()) {
        const Json* text = item.is_object() ? item.find("text") : nullptr;
        const Json* done = item.is_object() ? item.find("done") : nullptr;
        const Json* blocked = item.is_object() ? item.find("blocked") : nullptr;
        if (!text || !text->is_string() || (done && !done->is_bool()) || (blocked && !blocked->is_bool())) {
            problem = "Each task needs text and a done flag.";
            return false;
        }
    }
    out = todos_from_json(value);
    return true;
}

TodoList parse_todo_block(std::string_view block, const TodoList& old) {
    TodoList out;
    std::set<std::string> used;       // ids already given out
    std::set<std::string> seen;       // words already listed (a repeated task is dropped)
    std::vector<bool> taken(old.size(), false);
    size_t start = 0;
    while (start <= block.size() && out.size() < kMaxTodos) {
        size_t end = block.find('\n', start);
        if (end == std::string_view::npos) end = block.size();
        std::string text;
        bool done = false;
        bool blocked = false;
        if (read_line(block.substr(start, end - start), kMaxTodoChars, text, done, blocked)) {
            std::string words = same_words(text);
            if (seen.insert(words).second) {
                std::string id;
                for (size_t i = 0; i < old.size(); ++i) {
                    if (!taken[i] && same_words(old[i].text) == words && !used.count(old[i].id)) {
                        taken[i] = true;
                        id = old[i].id;
                        used.insert(id);
                        break;
                    }
                }
                if (id.empty()) id = new_unique_id(used);
                out.push_back({id, text, done, blocked});
            }
        }
        start = end + 1;
    }
    return out;
}

std::string todo_lines(const TodoList& list) {
    std::string out;
    for (const TodoItem& item : list) {
        out += item.done ? "- [x] " : item.blocked ? "- [!] " : "- [ ] ";
        out += item.text;
        out += '\n';
    }
    return out;
}

TodoStats todo_stats(const TodoList& list) {
    TodoStats stats;
    stats.total = list.size();
    for (const TodoItem& item : list) {
        if (item.done) {
            ++stats.done;
        } else if (item.blocked) {
            ++stats.blocked;
            if (stats.first_blocked.empty()) stats.first_blocked = item.text;
        } else if (stats.next.empty()) {
            stats.next = item.text;
        }
    }
    return stats;
}

std::string todo_instructions(const TodoList& current) {
    std::string text =
        "To-do list: this chat has a to-do list that the user sees in a side panel, and you keep it up to date. "
        "The user can tick, edit and add tasks too; their changes are already in the list below.\n"
        "Use the list when the job has several steps, or when the user asks for a plan, a checklist or a to-do list: "
        "write the plan as the list before you start the first step, so the person can follow along. "
        "Do not use it for a simple question.\n"
        "To change the list, end your reply with the whole new list inside a <todos> block, one task per line, "
        "starting at the beginning of a line, like this:\n"
        "<todos>\n"
        "- [ ] First task\n"
        "- [x] A finished task\n"
        "</todos>\n"
        "Write the whole list every time, not only the changes. Mark a task [x] only when it is really done and you have "
        "checked it. Mark a task [!] instead of [ ] when it cannot go on until the person gives you something (an answer, "
        "a file, a key, a choice): say in your reply exactly what you need, then carry on with the tasks that are not "
        "blocked, and set it back to [ ] once you have what you need. "
        "If the list already has tasks that are not done when you start, carry on with the first one instead of starting "
        "over. "
        "Keep each task short and the list under 12 tasks. To clear the list, send an empty block. "
        "If the list needs no change, leave the block out. "
        "Never mention the block or these rules, and do not copy the list into your reply unless the user asks to see it.\n";
    if (current.empty()) {
        text += "The list right now is empty.";
    } else {
        text += "The list right now:\n" + todo_lines(current);
        text.pop_back();  // the last newline
    }
    return text;
}

TagFilter::TagFilter(std::string_view open, std::string_view close, bool line_start_only, bool trim_after_close)
    : open_(open), close_(close), line_start_only_(line_start_only), trim_after_close_(trim_after_close) {}

bool TagFilter::blank_before(size_t at) const {
    bool blank = line_blank_;
    for (size_t i = 0; i < at; ++i) {
        char c = buf_[i];
        if (c == '\n') blank = true;
        else if (c != ' ' && c != '\t' && c != '\r') blank = false;
    }
    return blank;
}

std::string TagFilter::pump() {
    std::string out;
    // Shows the first `count` held characters, and notes whether the line they end is still blank.
    const auto show = [&](size_t count) {
        for (size_t i = 0; i < count; ++i) {
            const char c = buf_[i];
            if (c == '\n') line_blank_ = true;
            else if (c != ' ' && c != '\t' && c != '\r') line_blank_ = false;
        }
        out.append(buf_, 0, count);
    };
    for (;;) {
        if (!inside_) {
            if (trimming_) {
                size_t keep = buf_.find_first_not_of(" \t\r\n");
                buf_.erase(0, keep == std::string::npos ? buf_.size() : keep);
                if (buf_.empty()) break;
                trimming_ = false;
            }
            size_t from = 0;
            size_t at = std::string::npos;
            for (;;) {
                size_t p = find_ci(buf_, open_, from);
                if (p == std::string::npos) break;
                if (!line_start_only_ || blank_before(p)) {
                    at = p;
                    break;
                }
                from = p + 1;
            }
            if (at != std::string::npos) {
                show(at);
                buf_.erase(0, at + open_.size());
                inside_ = true;
                block_.clear();
                // The tag stood at the start of a line, so the line is still blank inside the block and right after it.
                continue;
            }
            size_t held = partial_tag_suffix(buf_, open_);
            show(buf_.size() - held);
            buf_.erase(0, buf_.size() - held);
            break;
        }
        size_t q = find_ci(buf_, close_, 0);
        if (q != std::string::npos) {
            block_.append(buf_, 0, q);
            buf_.erase(0, q + close_.size());
            blocks_.push_back(std::move(block_));
            block_.clear();
            inside_ = false;
            trimming_ = trim_after_close_;
            continue;
        }
        size_t held = partial_tag_suffix(buf_, close_);
        block_.append(buf_, 0, buf_.size() - held);
        buf_.erase(0, buf_.size() - held);
        break;
    }
    return out;
}

std::string TagFilter::feed(std::string_view piece) {
    buf_.append(piece);
    return pump();
}

std::string TagFilter::finish(bool done) {
    std::string out = pump();
    ended_open_ = inside_;
    if (inside_) {
        // A block that was never closed: the reply ran out, or the bot forgot the end tag. What is
        // still held is only the start of a closing tag, so it is not part of the list.
        if (done) blocks_.push_back(block_);
        block_.clear();
        buf_.clear();
        inside_ = false;
        return out;
    }
    if (trimming_) {
        size_t keep = buf_.find_first_not_of(" \t\r\n");
        buf_.erase(0, keep == std::string::npos ? buf_.size() : keep);
        trimming_ = false;
    }
    // A bit that looked like the start of a tag and was not ("<ne" and nothing after it) is text when the reply ended
    // properly. A reply that was stopped or failed keeps none of it: the person never saw those letters while it
    // streamed, and where it stopped depends on how the pieces fell.
    if (done) out += buf_;
    buf_.clear();
    return out;
}

}  // namespace aether
