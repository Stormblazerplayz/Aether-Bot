// Tests work mode's pure part: the saved state, the timer, start-up after a restart, the text each step is
// asked with, the repeat check that notices a step which made no progress, and the retry waits. Runs on any
// system. The loop itself (threads, Stop, the real chat) is tested end to end in tests/test_api.py.
#include <cstdio>
#include <string>

#include "json.h"
#include "work.h"

using namespace aether;
using namespace aether::work;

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

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

static State working(long long started, long long ends) {
    State s;
    s.active = true;
    s.status = "working";
    s.goal = "Write a guide to the planets";
    s.model = "claude-test";
    s.started_ms = started;
    s.ends_ms = ends;
    return s;
}

static void test_json() {
    State s = working(1000, 61000);
    s.steps = 3;
    s.stalls = 1;
    s.errors = 2;
    s.notes = {{1, 2000, "Planned"}, {2, 3000, "Wrote Mercury"}, {3, 4000, "Wrote Venus"}};
    s.recent = {"a", "b"};
    s.queued = {"also do Pluto"};
    State back = from_json(to_json(s));
    CHECK(back.active && back.status == "working");
    CHECK(back.goal == s.goal && back.model == "claude-test");
    CHECK(back.started_ms == 1000 && back.ends_ms == 61000);
    CHECK(back.steps == 3 && back.stalls == 1 && back.errors == 2);
    CHECK(back.notes.size() == 3 && back.notes[2].summary == "Wrote Venus" && back.notes[2].step == 3);
    CHECK(back.recent.size() == 2 && back.queued.size() == 1 && back.queued[0] == "also do Pluto");

    // Damaged or odd files fall back to idle instead of starting work.
    CHECK(from_json(Json()).status == "idle");
    Json bad = to_json(s);
    bad.set("status", "dancing");
    CHECK(!from_json(bad).active && from_json(bad).status == "idle");
    Json no_goal = to_json(s);
    no_goal.set("goal", "");
    CHECK(!from_json(no_goal).active);
    Json stopped = to_json(s);
    stopped.set("status", "stopped");
    CHECK(!from_json(stopped).active);  // only "working" can be active
    Json negative = to_json(s);
    negative.set("endsAt", -5LL);
    negative.set("steps", -2LL);
    CHECK(from_json(negative).ends_ms == 0 && from_json(negative).steps == 0);

    // At most kKeptSteps notes and 3 recent replies survive a load.
    Json many = to_json(s);
    Json notes = Json::array();
    for (int i = 0; i < 30; ++i) {
        Json n = Json::object();
        n.set("step", static_cast<long long>(i + 1));
        n.set("summary", "step " + std::to_string(i + 1));
        notes.push(n);
    }
    many.set("notes", notes);
    State trimmed = from_json(many);
    CHECK(trimmed.notes.size() == kKeptSteps && trimmed.notes.back().step == 30);
}

static void test_timer() {
    State s = working(0, 180000);  // a 3-minute run
    CHECK(time_left_ms(s, 0) == 180000);
    CHECK(time_left_ms(s, 179999) == 1);
    CHECK(time_left_ms(s, 500000) == 0);
    CHECK(!time_is_up(s, 179999));
    CHECK(time_is_up(s, 180000));
    State open = working(0, 0);
    CHECK(time_left_ms(open, 99999999) == -1);
    CHECK(!time_is_up(open, 99999999));

    // Restart: in time -> keeps working; the timer ran out while closed -> finished, not resumed.
    CHECK(on_start_up(s, 60000).active);
    State late = on_start_up(s, 200000);
    CHECK(!late.active && late.status == "finished" && has(late.reason, "while Aether was closed"));
    CHECK(on_start_up(open, 99999999).active);

    CHECK(duration_text(45000) == "45 s");
    CHECK(duration_text(150000) == "2 min 30 s");
    CHECK(duration_text(30 * 60000) == "30 min");
    CHECK(duration_text(3600000 + 5 * 60000) == "1 h 5 min");
    CHECK(duration_text(2 * 3600000) == "2 h");
}

static void test_prompt() {
    State s = working(0, 180000);
    std::string first = step_prompt(s, 60000, {"web_search", "notes"});
    CHECK(first.rfind("[Work mode, step 1] ", 0) == 0);
    CHECK(has(first, "Goal: Write a guide to the planets"));
    CHECK(has(first, "(2 min left)"));
    CHECK(has(first, "short plan"));
    CHECK(has(first, "Tools you can use: web_search, notes."));
    CHECK(has(first, "notes tool"));
    CHECK(has(first, "Progress: <what this step finished>"));
    CHECK(has(first, "a quick question gets an answer of 1 to 3 sentences"));
    CHECK(!has(first, "Progress so far"));

    s.steps = 2;
    s.notes = {{1, 1, "Planned 8 planets"}, {2, 2, "Wrote Mercury"}};
    std::string third = step_prompt(s, 60000, {});
    CHECK(third.rfind("[Work mode, step 3] ", 0) == 0);
    CHECK(has(third, "- Step 2: Wrote Mercury"));
    CHECK(has(third, "next piece of work"));
    CHECK(!has(third, "Tools you can use"));
    CHECK(!has(third, "repeated themselves"));

    s.stalls = 1;
    CHECK(has(step_prompt(s, 0, {}), "no clear progress"));
    s.stalls = kStallsBeforeNewFocus;
    CHECK(has(step_prompt(s, 0, {}), "repeated themselves"));

    State open = working(0, 0);
    CHECK(has(step_prompt(open, 5, {}), "(no time limit)"));
}

static void test_progress() {
    const std::string a = "I wrote the Mercury section with its size, its orbit and its very long days.\nProgress: Mercury done\nNext: Venus";
    const std::string b = "I wrote the Venus section about its thick clouds, its heat and its slow backwards spin.\nProgress: Venus done\nNext: Earth";
    CHECK(similarity(a, a) == 1.0);
    CHECK(similarity(a, b) < 0.3);
    CHECK(similarity("", "") == 1.0);
    CHECK(similarity("one two three", "") == 0.0);

    CHECK(assess({}, a) == Progress::Moved);
    CHECK(assess({a}, b) == Progress::Moved);
    CHECK(assess({b, a}, a) == Progress::Repeated);
    CHECK(assess({}, "ok") == Progress::Empty);
    CHECK(assess({}, "   ") == Progress::Empty);
    // A short reply that used a tool still counts as work.
    CHECK(assess({}, "_Searched the web for \"Venus\"._\n\nDone.") == Progress::Moved);

    CHECK(without_tool_lines("_Read the note \"Plan\"._\nHello there\n_Ran \"dir\"._") == "Hello there");
    CHECK(used_tools("text\n_Worked out \"2+2\"._\n"));
    CHECK(!used_tools("plain _emphasis_ text"));

    CHECK(summary_of(a) == "Mercury done");
    CHECK(summary_of("**Progress:** Wrote the intro\nNext: more") == "Wrote the intro");
    CHECK(summary_of("Just text without the lines") == "Just text without the lines");
    CHECK(summary_of("") == "(no text)");
    CHECK(summary_of(std::string(1000, 'x')).size() <= 302);

    // record_step: counts, stalls on repeats, resets on progress, keeps 3 recent replies.
    State s = working(0, 0);
    s.errors = 3;
    CHECK(record_step(s, a, 10) == Progress::Moved);
    CHECK(s.steps == 1 && s.stalls == 0 && s.errors == 0 && s.notes.back().summary == "Mercury done");
    CHECK(record_step(s, a, 20) == Progress::Repeated && s.stalls == 1);
    CHECK(record_step(s, a, 30) == Progress::Repeated && s.stalls == 2);
    CHECK(record_step(s, b, 40) == Progress::Moved && s.stalls == 0);
    CHECK(s.recent.size() == 3 && s.steps == 4);
    for (int i = 0; i < kStallsBeforeStop; ++i) record_step(s, "ok", 50 + i);
    CHECK(s.stalls == kStallsBeforeStop);  // the loop stops as stuck at this count

    CHECK(retry_delay_ms(0) == 0);
    CHECK(retry_delay_ms(1) == 3000);
    CHECK(retry_delay_ms(3) == 30000);
    CHECK(retry_delay_ms(9) == 120000);
}

int main() {
    test_json();
    test_timer();
    test_prompt();
    test_progress();
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
