// Proactive bots.
//
// A bot with its "Be proactive" switch on is told to do the whole job, to choose sensible defaults and say what it
// chose, and to look one step ahead. The look-ahead reaches the page as buttons: the bot ends its reply with a
// <next> block of replies the person could send next, one per line:
//
//   <next>
//   - Show me an example
//   - Make it harder
//   </next>
//
// Like the <todos> block it is plain text, so it works for every model, Claude or a small one on this PC, and the
// block never reaches the page: TagFilter cuts it out of the reply while it streams in.
#pragma once

#include <string>
#include <string_view>
#include <vector>

#include "json.h"
#include "todos.h"

namespace aether {

inline constexpr size_t kMaxNext = 4;         // buttons under one reply
inline constexpr size_t kMaxNextChars = 80;   // characters in one button (it is sent as a message when pressed)

using NextList = std::vector<std::string>;

// The buttons in a <next> block: one per line, bullets, numbers and quotes taken off, text cleaned and cut to
// kMaxNextChars (at a space, when that gives up only a word or so), repeats (in any letter case) dropped, kMaxNext
// at most.
NextList parse_next_block(std::string_view block);

// A saved list of buttons: an array of strings.
Json next_to_json(const NextList& list);

// What a bot is told to be proactive, ending with how to offer next steps. Empty when its "proactive" switch is
// off. A bot without the switch (or no bot at all) counts as on, the way a saved bot without it is read.
std::string proactive_instructions(const Json& bot);

// The filter a reply goes through after the to-do filter. The open tag only counts at the start of a line.
inline TagFilter make_next_filter() { return TagFilter("<next>", "</next>", true, true); }

}  // namespace aether
