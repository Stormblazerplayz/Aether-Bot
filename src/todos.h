// The to-do list a bot keeps for a chat.
//
// The bot changes the list by ending its reply with a <todos> block, one task per line:
//
//   <todos>
//   - [ ] Draw the board
//   - [x] Pick a colour
//   - [!] Pick the final logo (needs the person's choice)
//   </todos>
//
// [ ] is a task still to do, [x] one that is done, and [!] one that is blocked: it cannot go on until the person gives
// the bot something. The bot carries on with the other tasks and says what it needs.
//
// Plain text works for every model, Claude or a small one on this PC, and the block never
// reaches the page: TagFilter cuts it out of the reply while it streams in.
#pragma once

#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

inline constexpr size_t kMaxTodos = 40;
inline constexpr size_t kMaxTodoChars = 160;

struct TodoItem {
    std::string id;  // 32 hex digits; stays the same while the task's words stay the same
    std::string text;
    bool done = false;
    bool blocked = false;  // waiting for something from the person; a task is never both done and blocked
};

using TodoList = std::vector<TodoItem>;

// The list for the page and the file: id, text and done for every task, and "blocked": true for a blocked one only.
Json todos_to_json(const TodoList& list);

// A saved list, tidied: junk dropped, text cleaned and cut, ids valid and unique, at most kMaxTodos.
TodoList todos_from_json(const Json& value);

// A list sent by the page. False, with the reason, when it is not a list or is too long.
bool todos_from_page(const Json& value, TodoList& out, std::string& problem);

// One line of a list the bot wrote, with its bullet, number or "[ ]" box taken off and the text cleaned and cut to
// max_chars. done says the line was ticked or struck out. False for a blank line, a code fence, a rule or a heading.
bool read_list_line(std::string_view raw, size_t max_chars, std::string& text, bool& done);
// The same, and blocked says the line was marked "[!]".
bool read_list_line(std::string_view raw, size_t max_chars, std::string& text, bool& done, bool& blocked);

// The lines of a <todos> block. "- [ ] text", "- [x] text" and "- [!] text" are the usual form; numbered lines,
// "* " bullets, "[✓]", "~~struck~~" text and plain lines are understood too. A task whose words match
// a task in old keeps that task's id.
TodoList parse_todo_block(std::string_view block, const TodoList& old);

// The list as "- [ ] text" lines (the form the bot writes it in).
std::string todo_lines(const TodoList& list);

// How a list stands: how many tasks, how many are done, how many are blocked, and the words of the first task still to
// do (not done and not blocked) and of the first blocked one. Used for the nudge between work passes and for the page.
struct TodoStats {
    size_t total = 0;
    size_t done = 0;
    size_t blocked = 0;
    std::string next;           // the first task still to do ("" when none is)
    std::string first_blocked;  // the first blocked task ("" when none is)
};
TodoStats todo_stats(const TodoList& list);

// What every bot is told about the list, ending with the list as it is now.
std::string todo_instructions(const TodoList& current);

// Cuts <open>...</open> blocks out of text that arrives in pieces, whatever way the pieces fall.
//   feed(piece)    returns the text that is safe to show now
//   finish(done)   the reply is over: returns text that was held back but is not part of a block.
//                  done = the reply ended normally, so a block that was never closed still counts.
//   blocks()       the inside of each block, in order
//   ended_open()   after finish(): the reply stopped inside a block that was never closed
// line_start_only: the open tag only counts at the start of a line (so "the <todos> tag" in a sentence
// is left alone). trim_after_close: blank space right after a closing tag is dropped.
class TagFilter {
public:
    TagFilter(std::string_view open, std::string_view close, bool line_start_only, bool trim_after_close);

    std::string feed(std::string_view piece);
    std::string finish(bool done);
    const std::vector<std::string>& blocks() const { return blocks_; }
    // After finish(): the reply ended inside a block that was never closed.
    bool ended_open() const { return ended_open_; }

private:
    std::string pump();
    bool blank_before(size_t at) const;

    std::string open_;
    std::string close_;
    bool line_start_only_;
    bool trim_after_close_;
    bool inside_ = false;
    bool line_blank_ = true;  // nothing but spaces so far on the line being written
    bool trimming_ = false;   // just after a closing tag
    bool ended_open_ = false;
    std::string buf_;         // received, not yet decided
    std::string block_;       // the inside of the block being read
    std::vector<std::string> blocks_;
};

// The two filters a reply goes through. Both are cheap to make.
inline TagFilter make_todo_filter() { return TagFilter("<todos>", "</todos>", true, true); }
inline TagFilter make_think_filter() { return TagFilter("<think>", "</think>", false, true); }

}  // namespace aether
