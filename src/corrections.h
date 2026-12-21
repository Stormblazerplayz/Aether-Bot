// The corrections memory: every correction the person makes becomes a rule, kept with the view it came from, the
// problem, a status (open, fixed or verified with a picture) and a short log. Every answer checks the rules first
// (rules_for_prompt goes into the system prompt).
//
// This is the pure part (no files, no clock of its own), so it is tested on its own. corrections_store.cpp keeps it in
// corrections.json under one lock and saves the pictures.
//
// Rules: a correction is never deleted, only reopened. "Fixed" needs a note saying what changed. "Verified" needs a
// picture, so it can only be set by the person in the Corrections window, never by a fix alone. Text is one line,
// with control characters removed and broken UTF-8 replaced, and a field that is too long is refused, never cut.
#pragma once

#include <cstddef>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether::corrections {

inline constexpr size_t kMaxItems = 2000;       // corrections kept
inline constexpr size_t kMaxView = 200;         // characters (code points) for where it happened
inline constexpr size_t kMaxProblem = 400;      // for what was wrong
inline constexpr size_t kMaxRule = 300;         // for the rule to follow
inline constexpr size_t kMaxNote = 400;         // for what was changed
inline constexpr size_t kMaxLog = 30;           // log lines kept per correction
inline constexpr size_t kPromptRules = 40;      // rules sent with each answer, at most
inline constexpr size_t kPromptChars = 6000;    // bytes of rules sent with each answer, at most

struct Item {
    std::string id;                 // "C1", "C2", ...
    std::string created;            // ISO time (UTC) when it was logged
    std::string view;               // where it happened: the exact screen or part
    std::string problem;            // what was wrong
    std::string rule;               // the rule to follow from now on
    std::string status = "open";    // open, fixed or verified
    std::string fix;                // what was changed (set by fix)
    std::string picture;            // the file in the corrections folder that verified it, or empty
    std::string updated;            // ISO time of the last change
    std::vector<std::string> log;   // newest last: "<time> <what happened>"
    long long seq = 0;              // the number after the C, for ordering
};

struct Board {
    std::vector<Item> items;        // in the order they were logged
    long long counter = 0;          // the last number used for an id
    long long checks = 0;           // answers that checked the rules
    std::string last_check;         // ISO time of the last check
    long long last_rules = 0;       // rules the last check sent
    long long repaired = 0;         // items left out or changed when the saved file was read (see from_json)
};

struct Outcome {
    bool ok = false;
    std::string error;              // in words for the person, when !ok
    std::string id;                 // the correction it touched, when ok
};

enum class Fit { Ok, Empty, TooLong };

// Keeps text on one line: control characters become spaces, broken UTF-8 becomes '?', runs of spaces collapse and the
// ends are trimmed. Ok when something is left and it is at most max characters; nothing is cut.
Fit clean_line(std::string_view in, size_t max, std::string& out);
// The same cleaning with no length limit, for text read back from a saved file.
std::string clean_text(std::string_view in);

Json to_json(const Board& b);
// A saved board, read leniently: an item that cannot be used is left out and counted in repaired, a verified item
// without a valid picture becomes fixed, and the counter is raised to the newest id.
Board from_json(const Json& j);

Outcome add(Board& b, std::string_view view, std::string_view problem, std::string_view rule, const std::string& now);
Outcome fix(Board& b, const std::string& id, std::string_view note, const std::string& now);
Outcome verify(Board& b, const std::string& id, const std::string& picture, const std::string& now);
Outcome reopen(Board& b, const std::string& id, const std::string& now);

const Item* find(const Board& b, const std::string& id);
bool valid_id(std::string_view id);              // "C" and 1 to 9 digits
bool valid_picture_name(std::string_view name);  // 1 to 120 of letters, digits, "-", "_", "."; ends in .png, .jpg, .gif or .webp
size_t count_status(const Board& b, const std::string& status);

// The text put in the system prompt for one answer: the rules, open ones first, then fixed, then verified, newest first
// inside each group, capped at kPromptRules and kPromptChars. ids (when given) gets the id of each rule it contains.
// Empty when there are no rules.
std::string rules_for_prompt(const Board& b, std::vector<std::string>* ids = nullptr);

// Records one check: the answer that had rules_sent rules to check, at time now.
void note_check(Board& b, const std::string& now, long long rules_sent);

}  // namespace aether::corrections
