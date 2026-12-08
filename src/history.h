// Looking back through a bot's old chats (the search_chats and read_chat tools): the words of a search, which chats
// hold them, a short quote around a match, and a chat written out as a transcript. The pieces take a saved chat as JSON
// and know nothing of the store or of who may look, so they can be tested to the digit; tools.cpp decides which chats a
// bot may see and does the refusing.
#pragma once

#include <cstddef>
#include <functional>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

inline constexpr size_t kHistoryWords = 6;           // words in one search; the rest are left out
inline constexpr size_t kHistoryWordChars = 40;      // one word, cut to this
inline constexpr size_t kHistoryResults = 8;         // chats one search lists
inline constexpr size_t kHistoryQuotes = 2;          // quotes shown under each chat
inline constexpr size_t kHistoryQuoteChars = 160;    // the words of one quote (a "..." may be added at each cut end)
inline constexpr size_t kHistoryQuoteLead = 40;      // how many characters of a line come before the match in its quote
inline constexpr size_t kHistoryReadChars = 12000;   // the words of a chat that one read_chat gives back, at most
inline constexpr size_t kHistoryScanChats = 300;     // the newest chats one search looks through, at most
inline constexpr size_t kHistoryIdChars = 8;         // the start of a chat's id that a search shows
inline constexpr size_t kHistoryMinIdChars = 6;      // the least of an id that read_chat takes

// The name of the bot with this id, or "" when there is no such bot.
using BotNameFn = std::function<std::string(const std::string&)>;

// The words of a search, from what the bot wrote: split at spaces, each without the quote marks and punctuation at its
// ends, in lower case (ASCII letters), none twice, at most kHistoryWords of them, each cut to kHistoryWordChars characters.
std::vector<std::string> history_words(std::string_view query);

// One message a person can see in a chat: who wrote it and what it says (a picture is written as "[image: name]").
// Messages the person never sees (the hidden requests and tool results of a run) and messages with no words are left out.
// A teammate's answer in a team chat is the teammate's line. The text has the tags the app reads in a reply made harmless
// (neutralize_control_tags), so a bot that quotes an old chat cannot make its reply hold a working tag.
struct HistoryLine {
    std::string who;
    std::string text;
};
std::vector<HistoryLine> history_lines(const Json& chat, const BotNameFn& bot_name);

// A chat that holds every word (in its title or in its lines; ASCII letters in any case; a word is found inside longer
// words too) is a match. With no words every chat is. quotes are up to kHistoryQuotes lines that hold a word: the lines
// with the most different words first (a later line before an earlier one that ties), then shown in the order they were
// written. Each is "Who: words" with the words of the line around its first match, cut to kHistoryQuoteChars.
struct HistoryHit {
    std::vector<std::string> quotes;
};
bool history_match(const std::string& title, const std::vector<HistoryLine>& lines, const std::vector<std::string>& words,
                   HistoryHit& hit);

// A chat read out as a bot gets it: each message as "[N] Who: words", numbered from 1 in the order of history_lines,
// from message number `from` on, as many as fit in kHistoryReadChars characters. A message that alone is longer than that
// is cut, with a note of how much was left out. `from` must be from 1 to the number of lines.
struct HistoryRead {
    std::string text;       // the messages as written out, one block each
    size_t first = 0;       // the number of the first message in text
    size_t last = 0;        // the number of the last message in text
    bool cut = false;       // the last message was cut (it alone was too long)
};
HistoryRead history_read(const std::vector<HistoryLine>& lines, size_t from);

// The start of a chat's id as a search shows it (kHistoryIdChars characters).
std::string history_short_id(const std::string& id);

// True when the text could be the start of a chat id: kHistoryMinIdChars to 32 hex digits (a whole id), in any case.
bool history_id_like(std::string_view text);

// The chat ids a read_chat reference could mean: the ids that start with the text, when the text looks like the start of
// an id (history_id_like). Returns their indexes, in order; none for any other text.
std::vector<size_t> history_ids_starting(const std::vector<std::string>& ids, std::string_view text);

}  // namespace aether
