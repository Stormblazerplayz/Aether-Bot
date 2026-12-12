// The checker that reads a finished reply before Aether shows it.
//
// It is rule-based on purpose: a small local model judges its own answers poorly, and rules cost
// nothing. The rules catch the failures we see most: an empty reply, a reply cut off at the length
// limit, and a web question answered without searching. A failed search is reported, not retried.
#pragma once

#include <string>

namespace aether {

struct ReviewFacts {
    std::string request;     // the user's last message
    std::string reply;       // the answer text held for this round
    bool searched = false;   // a web search ran earlier in this turn
    bool search_failed = false;
    bool cut_off = false;    // the round stopped at the reply length limit
    bool can_search = true;  // the model was given the web_search tool
    bool todo_touched = false;  // the reply changed the to-do list
    int todo_open = 0;          // to-dos still open after it
};

struct ReviewVerdict {
    bool ok = true;
    bool retry = false;      // worth another pass with a nudge to the model
    std::string problem;     // what is wrong, in plain words for the model
};

ReviewVerdict review_reply(const ReviewFacts& facts);

// The note the model reads before its next pass.
std::string review_nudge(const ReviewVerdict& verdict);

}  // namespace aether
