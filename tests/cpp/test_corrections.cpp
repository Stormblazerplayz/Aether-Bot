// Tests the corrections memory: cleaning text, adding, fixing, verifying with a picture, reopening, the rules sent with
// each answer, saved-file repair, and the id and picture-name rules. Prints every failed check and a count at the end.
#include <cstdio>
#include <string>
#include <vector>

#include "corrections.h"
#include "json.h"

using namespace aether;
using namespace aether::corrections;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static const std::string kNow = "2026-12-20T23:05:00.000Z";
static const std::string kLater = "2026-12-20T23:06:00.000Z";
static const std::string kPicture = "C1-20261220230600000.png";

static std::string repeat(const std::string& s, size_t n) {
    std::string r;
    for (size_t i = 0; i < n; ++i) r += s;
    return r;
}

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

int main() {
    // ---- clean_line: one line, control characters, broken UTF-8, lengths
    std::string out;
    CHECK(clean_line("  hello   world \n", 200, out) == Fit::Ok);
    CHECK(out == "hello world");
    CHECK(clean_line("a\tb\x01" "c", 200, out) == Fit::Ok);
    CHECK(out == "a b c");
    CHECK(clean_line("caf\xC3\xA9", 200, out) == Fit::Ok);
    CHECK(out == "caf\xC3\xA9");
    CHECK(clean_line("\xC3", 200, out) == Fit::Ok);  // a lone lead byte
    CHECK(out == "?");
    CHECK(clean_line("\xC0\xAF", 200, out) == Fit::Ok);  // overlong
    CHECK(out == "??");
    CHECK(clean_line("\xED\xA0\x80", 200, out) == Fit::Ok);  // a surrogate
    CHECK(out == "???");
    CHECK(clean_line(" \n\t ", 200, out) == Fit::Empty);
    CHECK(out.empty());
    CHECK(clean_line(std::string(200, 'a'), 200, out) == Fit::Ok);
    CHECK(clean_line(std::string(201, 'a'), 200, out) == Fit::TooLong);
    CHECK(clean_line(repeat("\xC3\xA9", 200), 200, out) == Fit::Ok);  // 200 characters, 400 bytes
    CHECK(out.size() == 400);
    CHECK(clean_line(repeat("\xC3\xA9", 201), 200, out) == Fit::TooLong);
    CHECK(clean_text(std::string(300, 'x')).size() == 300);  // no limit when reading back
    CHECK(clean_text("  a \x02 b  ") == "a b");

    // ---- add: validation, nothing saved on error, ids C1 and C2, the log
    Board b;
    Outcome o = add(b, "", "p", "r", kNow);
    CHECK(!o.ok);
    CHECK(o.error == "Write where it happened first.");
    o = add(b, "Settings", "", "r", kNow);
    CHECK(!o.ok);
    CHECK(o.error == "Write what was wrong first.");
    o = add(b, "Settings", "p", "   ", kNow);
    CHECK(!o.ok);
    CHECK(o.error == "Write the rule first.");
    o = add(b, repeat("v", 201), "p", "r", kNow);
    CHECK(!o.ok);
    CHECK(o.error == "Where it happened is longer than 200 characters. Shorten it. Nothing was saved.");
    o = add(b, "Settings", repeat("p", 401), "r", kNow);
    CHECK(!o.ok);
    CHECK(o.error == "What was wrong is longer than 400 characters. Shorten it. Nothing was saved.");
    o = add(b, "Settings", "p", repeat("r", 301), kNow);
    CHECK(!o.ok);
    CHECK(o.error == "The rule is longer than 300 characters. Shorten it. Nothing was saved.");
    CHECK(b.items.empty());
    CHECK(b.counter == 0);

    o = add(b, "Settings > Connectors", "Save button under the footer", "Keep main buttons above the footer", kNow);
    CHECK(o.ok);
    CHECK(o.id == "C1");
    CHECK(b.counter == 1);
    CHECK(b.items.size() == 1);
    CHECK(b.items[0].status == "open");
    CHECK(b.items[0].log.size() == 1);
    CHECK(b.items[0].log[0] == kNow + " logged");
    o = add(b, "Threads window", "Start did nothing", "Show a line under Start when the goal is empty.", kLater);
    CHECK(o.ok);
    CHECK(o.id == "C2");
    CHECK(b.counter == 2);
    CHECK(count_status(b, "open") == 2);

    // ---- fix: needs a real id and a note; the note is kept
    o = fix(b, "C9", "x", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "There is no correction C9.");
    o = fix(b, "nope", "x", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "There is no correction nope.");
    o = fix(b, "C1", "   ", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "Write what you changed first.");
    CHECK(find(b, "C1")->status == "open");
    o = fix(b, "C1", "Moved the Save button above the footer.", kLater);
    CHECK(o.ok);
    CHECK(o.id == "C1");
    CHECK(find(b, "C1")->status == "fixed");
    CHECK(find(b, "C1")->fix == "Moved the Save button above the footer.");
    CHECK(find(b, "C1")->log.size() == 2);
    CHECK(count_status(b, "fixed") == 1);

    // ---- verify: only after fixed, with a valid picture name; then it is verified for good
    o = verify(b, "C2", "C2-1.png", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "Mark C2 fixed before you attach a picture.");
    o = verify(b, "C1", "../evil.png", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "That picture file name is not valid.");
    CHECK(find(b, "C1")->status == "fixed");
    o = verify(b, "C1", kPicture, kLater);
    CHECK(o.ok);
    CHECK(find(b, "C1")->status == "verified");
    CHECK(find(b, "C1")->picture == kPicture);
    CHECK(find(b, "C1")->log.size() == 3);
    CHECK(find(b, "C1")->log[2] == kLater + " verified with picture " + kPicture);
    o = verify(b, "C1", "C1-2.png", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "C1 is verified already.");
    o = fix(b, "C1", "again", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "C1 is verified already. Reopen it before you change the fix.");
    CHECK(count_status(b, "verified") == 1);

    // ---- reopen: a verified or fixed correction goes back to open; the picture stays as history
    o = reopen(b, "C2", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "C2 is open already.");
    o = reopen(b, "C1", kLater);
    CHECK(o.ok);
    CHECK(find(b, "C1")->status == "open");
    CHECK(find(b, "C1")->picture == kPicture);
    CHECK(find(b, "C1")->log.size() == 4);
    CHECK(count_status(b, "open") == 2);
    CHECK(count_status(b, "verified") == 0);

    // ---- rules_for_prompt: open first, then fixed, then verified; newest first inside a group
    std::vector<std::string> ids;
    Board empty;
    CHECK(rules_for_prompt(empty, &ids).empty());
    CHECK(ids.empty());

    Board r;
    add(r, "Settings", "p1", "Rule one", kNow);            // C1
    add(r, "Threads window", "p2", "Rule two", kNow);      // C2
    add(r, "Design page", "p3", "Rule three!", kNow);      // C3
    add(r, "Header", "p4", "Rule four", kNow);             // C4
    fix(r, "C3", "Changed it", kNow);
    fix(r, "C1", "Changed it", kNow);
    verify(r, "C1", kPicture, kNow);
    std::string text = rules_for_prompt(r, &ids);
    // C1 is verified and C3 is fixed, so the open ones (C4, C2) come first, then C3, then C1.
    CHECK(ids == std::vector<std::string>({"C4", "C2", "C3", "C1"}));
    CHECK(has(text, "- C4 (open): where: Header. Rule: Rule four.\n"));
    CHECK(has(text, "- C2 (open): where: Threads window. Rule: Rule two.\n"));
    CHECK(has(text, "- C3 (fixed): where: Design page. Rule: Rule three!\n"));  // no second full stop added
    CHECK(has(text, "- C1 (verified): where: Settings. Rule: Rule one.\n"));
    CHECK(text.find("- C4") < text.find("- C2"));
    CHECK(text.find("- C2") < text.find("- C3"));
    CHECK(text.find("- C3") < text.find("- C1"));
    CHECK(has(text, "Do not mention this list unless the person asks about it."));
    CHECK(has(text, "Each one is a permanent rule."));
    // The text has one header line and one line per rule.
    size_t newlines = 0;
    for (char ch : text) {
        if (ch == '\n') ++newlines;
    }
    CHECK(newlines == 1 + ids.size());

    // A rule that is already a sentence keeps one full stop; a view with no full stop gets one.
    Board stops;
    add(stops, "Dialog", "p", "Say it plainly?", kNow);
    rules_for_prompt(stops, &ids);
    CHECK(ids.size() == 1);
    CHECK(has(rules_for_prompt(stops), "Rule: Say it plainly?\n"));
    CHECK(has(rules_for_prompt(stops), "where: Dialog. Rule"));

    // The count cap: 45 rules, the newest 40 are sent (C45 down to C6).
    Board many;
    for (int i = 0; i < 45; ++i) add(many, "Screen " + std::to_string(i), "problem", "Rule number " + std::to_string(i), kNow);
    rules_for_prompt(many, &ids);
    CHECK(ids.size() == kPromptRules);
    CHECK(kPromptRules == 40);
    CHECK(ids.front() == "C45");
    CHECK(ids.back() == "C6");

    // The size cap: long rules stop before the 40 limit, and every line that is sent is whole.
    Board big;
    for (int i = 0; i < 30; ++i) {
        add(big, repeat("v", 200), "problem", repeat("r", 290), kNow);
    }
    std::string big_text = rules_for_prompt(big, &ids);
    CHECK(big_text.size() <= kPromptChars);
    CHECK(!ids.empty());
    CHECK(ids.size() < 30);
    CHECK(ids.size() < kPromptRules);
    CHECK(ids.front() == "C30");
    size_t big_newlines = 0;
    for (char ch : big_text) {
        if (ch == '\n') ++big_newlines;
    }
    CHECK(big_newlines == 1 + ids.size());
    // One more line would not have fitted: the next rule is 332 bytes (its line), so the sent text plus it is over the cap.
    const std::string next_line = "- C" + std::to_string(30 - ids.size()) + " (open): where: " + repeat("v", 200) + ". Rule: " +
                                  repeat("r", 290) + ".\n";
    CHECK(big_text.size() + next_line.size() > kPromptChars);

    // ---- note_check: counts the answers that had rules
    Board c;
    note_check(c, kNow, 3);
    CHECK(c.checks == 1);
    CHECK(c.last_check == kNow);
    CHECK(c.last_rules == 3);
    note_check(c, kLater, 0);
    CHECK(c.checks == 2);
    CHECK(c.last_check == kLater);
    CHECK(c.last_rules == 0);

    // ---- to_json and from_json: a round trip through the text the file holds
    Board rt = r;
    note_check(rt, kLater, 4);
    std::string saved = to_json(rt).dump();
    Json parsed;
    CHECK(Json::parse(saved, parsed));
    Board back = from_json(parsed);
    CHECK(back.items.size() == 4);
    CHECK(back.counter == 4);
    CHECK(back.checks == 1);
    CHECK(back.last_check == kLater);
    CHECK(back.last_rules == 4);
    CHECK(back.repaired == 0);
    CHECK(find(back, "C1")->status == "verified");
    CHECK(find(back, "C1")->picture == kPicture);
    CHECK(find(back, "C3")->fix == "Changed it");
    CHECK(rules_for_prompt(back) == rules_for_prompt(r));

    // ---- from_json repairs: bad items are left out and counted, and a verified item with no picture becomes fixed
    const std::string damaged = R"JSON({"counter": 2, "checks": 5, "lastCheck": "x", "lastRules": 2, "items": [
      {"id": "C1", "view": "A", "problem": "p", "rule": "R1", "status": "open", "log": ["t logged"]},
      {"id": "C2", "view": "B", "problem": "p", "rule": "R2", "status": "bogus"},
      {"id": "C3", "view": "", "problem": "p", "rule": "R3", "status": "open"},
      {"id": "C4", "view": "D", "problem": "p", "rule": "R4", "status": "verified", "picture": ""},
      {"id": "C1", "view": "dup", "problem": "p", "rule": "dup", "status": "open"},
      {"id": "C7", "view": "E", "problem": "p", "rule": "R7", "status": "fixed", "picture": "../x.png"},
      {"id": "Cx", "view": "F", "rule": "R8", "status": "open"},
      "not an object"
    ]})JSON";
    Json dj;
    CHECK(Json::parse(damaged, dj));
    Board fixed = from_json(dj);
    CHECK(fixed.items.size() == 3);
    CHECK(fixed.repaired == 7);
    CHECK(fixed.counter == 7);  // raised to the newest id left
    CHECK(fixed.items[0].id == "C1");
    CHECK(fixed.items[0].log.size() == 1);
    CHECK(fixed.items[1].id == "C4");
    CHECK(fixed.items[1].status == "fixed");
    CHECK(fixed.items[1].picture.empty());
    CHECK(fixed.items[2].id == "C7");
    CHECK(fixed.items[2].status == "fixed");
    CHECK(fixed.items[2].picture.empty());

    Json not_object(5);
    Board bad = from_json(not_object);
    CHECK(bad.items.empty());
    CHECK(bad.repaired == 1);
    Board none = from_json(Json::object());
    CHECK(none.items.empty());
    CHECK(none.repaired == 0);

    // ---- ids and picture names
    CHECK(valid_id("C1"));
    CHECK(valid_id("C123456789"));
    CHECK(!valid_id("C1234567890"));
    CHECK(!valid_id("C"));
    CHECK(!valid_id("c1"));
    CHECK(!valid_id("C01"));
    CHECK(!valid_id("C0"));
    CHECK(!valid_id("C1a"));
    CHECK(!valid_id(""));
    CHECK(valid_picture_name(kPicture));
    CHECK(valid_picture_name("a.jpg"));
    CHECK(valid_picture_name("a.gif"));
    CHECK(valid_picture_name("a.webp"));
    CHECK(!valid_picture_name("C1.PNG"));
    CHECK(!valid_picture_name("C1.exe"));
    CHECK(!valid_picture_name("../C1.png"));
    CHECK(!valid_picture_name("a..b.png"));
    CHECK(!valid_picture_name(".png"));
    CHECK(!valid_picture_name("a/b.png"));
    CHECK(!valid_picture_name("a b.png"));
    CHECK(!valid_picture_name("png"));
    CHECK(!valid_picture_name(std::string(121, 'a') + ".png"));

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed == 0 ? 0 : 1;
}
