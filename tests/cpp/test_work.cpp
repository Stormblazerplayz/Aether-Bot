// Tests for the work-time engine: the request a message carries, the progress and time figures, the pass decisions,
// the messages a bot is sent between passes, and the reply filters. The clock is passed in, so nothing here waits.
#include <string>
#include <utility>

#include "check.h"
#include "json.h"
#include "tests.h"
#include "util.h"
#include "work.h"

using namespace aether;

namespace {

bool starts_with(const std::string& text, const std::string& head) {
    return text.compare(0, head.size(), head) == 0;
}

bool ends_with(const std::string& text, const std::string& tail) {
    return text.size() >= tail.size() && text.compare(text.size() - tail.size(), tail.size(), tail) == 0;
}

// A message body whose "work" field is the given value.
Json with_work(Json work) {
    Json body = Json::object();
    body.set("work", std::move(work));
    return body;
}

// A message body whose "work" field is {key: value}.
Json work_field(const char* key, Json value) {
    Json work = Json::object();
    work.set(key, std::move(value));
    return with_work(std::move(work));
}

// The plan a message asks for, or false with the reason. A minute is 1000 ms in these tests.
bool request(const Json& body, WorkPlan& plan, std::string& problem) {
    return parse_work_request(body, 1000, plan, problem);
}

// A timed run of some minutes, a minute being 1000 ms.
WorkPlan timed_plan(int minutes) {
    WorkPlan plan;
    plan.on = true;
    plan.minutes = minutes;
    plan.minute_ms = 1000;
    return plan;
}

// A run with no time limit.
WorkPlan continuous_plan() {
    WorkPlan plan;
    plan.on = true;
    plan.continuous = true;
    plan.minute_ms = 1000;
    return plan;
}

// The report of a pass, with only its words filled in.
PassReport pass_text(const std::string& text) {
    PassReport report;
    report.text = text;
    return report;
}

}  // namespace

void test_work() {
    // ---- the request a message carries
    WorkPlan plan;
    std::string problem;
    CHECK(request(Json::object(), plan, problem) && !plan.on);
    CHECK(request(with_work(Json()), plan, problem) && !plan.on);
    CHECK(request(with_work(Json(false)), plan, problem) && !plan.on);
    CHECK(!request(with_work(Json(true)), plan, problem) && !problem.empty());
    CHECK(!request(with_work(Json(5)), plan, problem));
    CHECK(!request(with_work(Json("5")), plan, problem));
    CHECK(request(work_field("minutes", Json(5)), plan, problem));
    CHECK(plan.on && !plan.continuous && plan.minutes == 5);
    CHECK(plan.budget_ms() == 5000);
    CHECK(request(work_field("minutes", Json(480)), plan, problem) && plan.minutes == 480);
    CHECK(!request(work_field("minutes", Json(481)), plan, problem) && problem.find("480") != std::string::npos);
    CHECK(!request(work_field("minutes", Json(-1)), plan, problem));
    CHECK(!request(work_field("minutes", Json(2.5)), plan, problem));
    CHECK(!request(work_field("minutes", Json("5")), plan, problem));
    CHECK(request(work_field("minutes", Json(0)), plan, problem) && !plan.on);
    CHECK(request(work_field("minutes", Json()), plan, problem) && !plan.on);
    CHECK(request(work_field("continuous", Json(true)), plan, problem));
    CHECK(plan.on && plan.continuous && plan.budget_ms() == 0);
    CHECK(!request(work_field("continuous", Json("yes")), plan, problem));
    CHECK(request(work_field("continuous", Json(false)), plan, problem) && !plan.on);
    CHECK(parse_work_request(Json::object(), 0, plan, problem) && plan.minute_ms == kMinuteMs);

    // ---- the progress words
    Progress reported;
    CHECK(parse_progress_block("45% Writing the tests", reported));
    CHECK(reported.percent == 45 && reported.status == "Writing the tests");
    CHECK(parse_progress_block("100%", reported) && reported.percent == 100 && reported.status.empty());
    CHECK(parse_progress_block("0% Starting", reported) && reported.percent == 0);
    CHECK(parse_progress_block("- 45% - writing", reported) && reported.status == "writing");
    CHECK(parse_progress_block("45% \xE2\x80\x94 Writing", reported) && reported.status == "Writing");
    CHECK(parse_progress_block("v2 is 50%", reported) && reported.percent == 50);
    CHECK(reported.status == "v2 is");
    CHECK(!parse_progress_block("3 of 5 steps", reported));
    CHECK(!parse_progress_block("120%", reported));
    CHECK(!parse_progress_block("1234% done", reported));
    CHECK(!parse_progress_block("3.5% sure", reported));
    CHECK(parse_progress_block(std::string("45% ") + std::string(100, 'x'), reported));
    CHECK(reported.status.size() == 80);

    // ---- times in words
    CHECK(format_span(45000) == "45 s");
    CHECK(format_span(252000) == "4 min 12 s");
    CHECK(format_span(3600000) == "1 h");
    CHECK(format_span(3900000) == "1 h 5 min");
    CHECK(format_span(3630000) == "1 h");  // no seconds once there are hours
    CHECK(format_span(10800000) == "3 h");
    CHECK(format_span(120000) == "2 min");
    CHECK(format_span(59999) == "1 min");
    CHECK(format_span(500) == "1 s");  // half a second rounds up
    CHECK(format_span(499) == "0 s");
    CHECK(format_span(-5) == "0 s");

    // ---- when the job should be done
    CHECK(eta_epoch(20000, 0, 0, 50) == 40000);  // half done after 20 s: 20 s more
    CHECK(eta_epoch(10000, 0, 60000, 25) == 40000);
    CHECK(eta_epoch(10000, 0, 60000, 10) == 60000);  // a slow estimate is held to the deadline
    CHECK(eta_epoch(10000, 0, 60000, -1) == 60000);  // no report yet: the deadline
    CHECK(eta_epoch(10000, 0, 0, -1) == 0);          // no report and no deadline: not known
    CHECK(eta_epoch(5000, 0, 0, 100) == 5000);
    CHECK(eta_epoch(90000, 0, 60000, 100) == 60000);
    CHECK(eta_epoch(0, 0, 0, 50) == 0);  // nothing has elapsed yet

    // ---- the pass decisions: a timed run of two minutes (2000 ms)
    {
        // Every pass moves the work on, so only the clock decides. The wrap-up room here is 625 ms
        // (a pass and a quarter).
        WorkRun run(timed_plan(2), 0);
        CHECK(run.active() && run.pass() == 1 && !run.final_pass());
        PassReport moved = pass_text("");
        moved.list_changed = true;
        CHECK(run.end_pass(moved, 500).next == Next::Continue && run.pass() == 2);
        CHECK(run.end_pass(moved, 1000).next == Next::Continue && run.pass() == 3);
        // At 1500 ms there are 500 ms left, which is less than the wrap-up room.
        Decision wrap = run.end_pass(moved, 1500);
        CHECK(wrap.next == Next::Final && wrap.reason == "time");
        CHECK(run.final_pass() && run.final_reason() == "time" && run.pass() == 4);
        // The wrap-up pass is the last, whatever it says.
        Decision after_wrap = run.end_pass(pass_text("Wrapping up."), 1700);
        CHECK(after_wrap.next == Next::Stop && after_wrap.reason == "time");
    }
    {
        // The bot says it is finished, so the run stops with that reason.
        WorkRun run(timed_plan(2), 0);
        PassReport done = pass_text("All done.");
        done.finished = true;
        CHECK(run.end_pass(done, 300).reason == "finished");
        // Pressing Stop, and a failed request, each end the run at once.
        WorkRun stopped(timed_plan(2), 0);
        PassReport halted = pass_text("");
        halted.stopped = true;
        CHECK(stopped.end_pass(halted, 100).reason == "stopped");
        WorkRun failed(timed_plan(2), 0);
        PassReport broke = pass_text("");
        broke.failed = true;
        CHECK(failed.end_pass(broke, 100).reason == "error");
    }
    {
        // Passes that move nothing: the third one in a row ends the run.
        WorkRun run(timed_plan(10), 0);
        PassReport same = pass_text("Same answer.");
        Decision first = run.end_pass(same, 100);
        CHECK(first.next == Next::Continue && run.idle_passes() == 1 && run.last_idle());
        CHECK(run.end_pass(same, 200).next == Next::Continue && run.idle_passes() == 2);
        CHECK(run.end_pass(same, 300).reason == "idle");
    }
    {
        // A new percentage counts as progress, and it resets the count.
        WorkRun run(timed_plan(10), 0);
        PassReport same = pass_text("Same answer.");
        run.end_pass(same, 100);
        run.end_pass(same, 200);
        PassReport reported_more = same;
        reported_more.percent = 40;
        reported_more.status = "Halfway";
        Decision next = run.end_pass(reported_more, 300);
        CHECK(next.next == Next::Continue && run.idle_passes() == 0);
        CHECK(run.percent() == 40 && run.status() == "Halfway");
    }
    {
        // A pass of at least 200 characters that differs from the last one moves the work on.
        WorkRun run(timed_plan(10), 0);
        PassReport long_pass = pass_text(std::string(200, 'a'));
        run.end_pass(long_pass, 100);
        CHECK(run.idle_passes() == 0);
        run.end_pass(long_pass, 200);  // the same words again do not
        CHECK(run.idle_passes() == 1);
    }
    {
        // Counted in characters, not bytes: 199 two-byte letters are still short.
        WorkRun run(timed_plan(10), 0);
        std::string letters;
        for (int i = 0; i < 199; ++i) letters += "\xC3\xA9";
        run.end_pass(pass_text(letters), 100);
        CHECK(run.idle_passes() == 1);
    }
    {
        // A continuous run has no clock: it goes on until the pass cap, which ends the 120th pass.
        WorkRun run(continuous_plan(), 0);
        PassReport moved = pass_text("");
        moved.list_changed = true;
        int continued = 0;
        Decision last{};
        for (int i = 0; i < kWorkMaxPasses; ++i) {
            last = run.end_pass(moved, (i + 1) * 10);
            if (last.next == Next::Continue) ++continued;
        }
        CHECK(continued == kWorkMaxPasses - 1);
        CHECK(last.next == Next::Stop && last.reason == "passes");
        CHECK(run.passes_done() == kWorkMaxPasses);
    }
    {
        // No timer and no tools: the first plain answer is the whole job.
        WorkPlan none;
        WorkRun plain(none, 0);
        CHECK(!plain.active());
        CHECK(plain.end_pass(pass_text("Here is the answer."), 50).reason == "finished");
    }
    {
        // Tools on, no timer: the bot is owed its results, round after round. The sixth round is the last.
        WorkPlan none;
        WorkRun tools(none, 0);
        tools.allow_tools(true);
        CHECK(tools.active());
        PassReport asked = pass_text("Checking.");
        asked.tools_asked = 1;
        asked.tools_ok = 1;
        for (int i = 0; i < 5; ++i) CHECK(tools.end_pass(asked, (i + 1) * 10).next == Next::Continue);
        Decision last_round = tools.end_pass(asked, 60);
        CHECK(last_round.next == Next::Final && last_round.reason == "tools");
        CHECK(tools.final_pass() && tools.final_reason() == "tools");
        CHECK(tools.end_pass(pass_text("Done with the tools."), 70).reason == "tools");
    }
    {
        // Tools asked for while tools are off, or tools on with none asked: a plain answer ends the run.
        WorkPlan none;
        WorkRun off(none, 0);
        PassReport asked = pass_text("Here.");
        asked.tools_asked = 2;
        CHECK(off.end_pass(asked, 10).reason == "finished");
        WorkRun on(none, 0);
        on.allow_tools(true);
        CHECK(on.end_pass(pass_text("Plain answer."), 10).reason == "finished");
    }

    // ---- what the page and the notch are told
    {
        WorkRun run(timed_plan(5), 1000);  // started at 1000 ms, five minutes of 1000 ms each: the deadline is 6000
        Json before = run.snapshot(2000);
        CHECK(before.keys().size() == 12);
        CHECK(before.at("on").boolean() && !before.at("continuous").boolean());
        CHECK(before.at("minutes").integer() == 5 && before.at("startedAt").integer() == 1000);
        CHECK(before.at("endsAt").integer() == 6000 && before.at("now").integer() == 2000);
        CHECK(before.at("pass").integer() == 1 && before.at("maxPasses").integer() == kWorkMaxPasses);
        CHECK(!before.at("final").boolean() && before.at("percent").is_null());
        CHECK(before.at("etaAt").integer() == 6000);  // no report yet: the deadline
        PassReport halfway = pass_text("Halfway through the tests.");
        halfway.percent = 50;
        halfway.status = "Writing the tests";
        run.end_pass(halfway, 2000);
        Json after = run.snapshot(2000);
        CHECK(after.at("pass").integer() == 2 && after.at("percent").integer() == 50);
        CHECK(after.at("status").str() == "Writing the tests");
        CHECK(after.at("etaAt").integer() == 3000);  // half done after one second: one more second
        Json finished = run.outcome("time", "Tests written.", 6000);
        CHECK(finished.keys().size() == 17);
        CHECK(finished.at("reason").str() == "time" && finished.at("summary").str() == "Tests written.");
        CHECK(finished.at("passes").integer() == 1 && finished.at("elapsedMs").integer() == 5000);
        CHECK(finished.at("ended").boolean());
    }
    {
        // With no plan there is no clock to show.
        WorkPlan none;
        WorkRun off(none, 0);
        Json snap = off.snapshot(100);
        CHECK(!snap.at("on").boolean() && snap.at("endsAt").is_null() && snap.at("etaAt").is_null());
    }
    CHECK(end_reason_text("finished") == "The bot says it is finished.");
    CHECK(end_reason_text("time") == "The time was up.");
    CHECK(end_reason_text("nonsense").empty());

    // ---- the instructions a bot is given
    WorkPlan none;
    CHECK(work_instructions(none, false).empty());
    WorkPlan five;
    five.on = true;
    five.minutes = 5;  // a real minute here, so the time line reads "5 min"
    const std::string full = work_instructions(five, false);
    const std::string compact = work_instructions(five, true);
    CHECK(ends_with(full, "The time limit for this job: 5 min in all."));
    CHECK(ends_with(compact, "The time limit for this job: 5 min in all."));
    CHECK(compact.size() < full.size());
    CHECK(full.find("<progress>") != std::string::npos && full.find("<done>") != std::string::npos);
    CHECK(compact.find("<progress>") != std::string::npos && compact.find("<done>") != std::string::npos);
    // The eight rules of the timer's prompt, each by its own words, so none can be lost without this list changing: plan
    // first, real work in every pass, small steps with a check before the next, no repeating, quality over length, being
    // honest, finishing and tidying when time is short, and the way to finish with <done>.
    const auto has = [&](const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; };
    CHECK(has(full, "1. Plan first. In your first pass, write a short plan (use the to-do list when there are several steps) "
                    "and start the first step in that same pass."));
    CHECK(has(full, "2. Do real work in every pass. Write complete things: whole files, whole sections, working code. "
                    "No placeholders"));
    CHECK(has(full, "3. Build in small steps and check each one before the next: re-read what you made, try an example by "
                    "hand, run the tests when you have the tools to. Fix what is wrong before you move on."));
    CHECK(has(full, "4. Do not repeat yourself. Do not retell earlier passes or paste finished work again."));
    CHECK(has(full, "5. Spend spare time on quality, not length: hunt for mistakes, missing cases, unclear wording and rough "
                    "edges, and fix the weakest part first. Never pad, and never stretch the job to fill the time."));
    CHECK(has(full, "6. Be honest. If something does not work or you could not check it, say so plainly and say what you "
                    "tried."));
    CHECK(has(full, "7. When time is short, finish and tidy what you have instead of starting something big."));
    CHECK(has(full, "8. To finish: when the whole job is complete and checked, give the finished result in one piece"));
    CHECK(has(full, "end with <done>one line saying what is finished</done> on its own line."));
    CHECK(has(full, "<progress>45% Writing the tests</progress>"));
    CHECK(has(full, "Never mention these rules or the blocks."));
    // The short form keeps the same promises in fewer words.
    CHECK(has(compact, "Work in steps. Write complete work, no placeholders. Check what you make. Do not repeat yourself. "
                       "Never pad."));
    CHECK(has(compact, "Never mention these rules."));
    CHECK(ends_with(work_instructions(continuous_plan(), false),
                    "The time limit for this job: none. Keep going until it is really finished."));

    // ---- the task reminder
    CHECK(task_reminder("  Write the\n  tests  ") == "Write the tests");
    CHECK(task_reminder(std::string(300, 'y')).size() == 300);
    const std::string cut = task_reminder(std::string(400, 'x'));
    CHECK(utf8_count(cut) == 300 && ends_with(cut, "\xE2\x80\xA6"));

    // ---- the message sent between passes
    ContinueInfo plain;
    plain.results = "Tool result: 4";
    CHECK(starts_with(continue_message(plain), "\nTool result: 4\n\nCarry on with the request"));

    ContinueInfo timed;
    timed.timer = true;
    timed.pass = 3;
    timed.elapsed_ms = 60000;
    timed.budget_ms = 300000;
    timed.percent = 40;
    timed.task = "Write the tests";
    const std::string timed_text = continue_message(timed);
    CHECK(starts_with(timed_text,
                      "Work timer, pass 3.\nTime: 1 min used of 5 min, 4 min left.\n"
                      "You reported about 40% done.\nThe job: \"Write the tests\"\n\n"));
    CHECK(timed_text.find("Keep going from where you stopped.") != std::string::npos);

    ContinueInfo late = timed;
    late.elapsed_ms = 400000;
    CHECK(continue_message(late).find("Time: 6 min 40 s used of 5 min, and the time is up.\n") != std::string::npos);

    ContinueInfo open_ended;
    open_ended.timer = true;
    open_ended.elapsed_ms = 90000;
    CHECK(continue_message(open_ended).find("Time: 1 min 30 s used so far. There is no time limit.\n") !=
          std::string::npos);

    ContinueInfo stuck = timed;
    stuck.idle = true;
    CHECK(continue_message(stuck).find("did not move the work forward") != std::string::npos);

    ContinueInfo full_marks = timed;
    full_marks.percent = 100;
    CHECK(continue_message(full_marks).find("You reported 100%.") != std::string::npos);

    ContinueInfo last_timed = timed;
    last_timed.final_pass = true;
    last_timed.final_reason = "time";
    const std::string wrap = continue_message(last_timed);
    CHECK(wrap.find("This is your last pass, so do not start anything new") != std::string::npos);
    CHECK(ends_with(wrap, "and a <progress> line."));

    ContinueInfo tools_last = timed;
    tools_last.final_pass = true;
    tools_last.final_reason = "tools";
    CHECK(ends_with(continue_message(tools_last),
                    "End with <done>one line about what is finished</done> on its own line."));
    ContinueInfo tools_plain;
    tools_plain.final_pass = true;
    tools_plain.final_reason = "tools";
    CHECK(continue_message(tools_plain).find("<done>") == std::string::npos);  // no timer: no done line asked for

    // ---- the to-do list in that message (a timed run only; with no list known there is no line at all)
    CHECK(timed_text.find("to-do list") == std::string::npos && timed_text.find("To-do list") == std::string::npos);
    ContinueInfo no_list = timed;
    no_list.todos = TodoStats{};
    CHECK(continue_message(no_list).find(
              "You reported about 40% done.\nYou have no to-do list yet. Write your plan as the to-do list now, so the "
              "person can follow along, then carry on.\nThe job:") != std::string::npos);
    ContinueInfo no_list_last = last_timed;  // the last pass starts nothing new, so it does not ask for a plan
    no_list_last.todos = TodoStats{};
    CHECK(continue_message(no_list_last).find("to-do list") == std::string::npos);

    TodoStats half;
    half.total = 5;
    half.done = 2;
    half.next = "Write the tests";
    ContinueInfo going = timed;
    going.todos = half;
    const std::string going_text = continue_message(going);
    CHECK(going_text.find("You reported about 40% done.\nTo-do list: 2 of 5 done. Next: \"Write the tests\".\nThe job:") !=
          std::string::npos);
    CHECK(going_text.find("blocked") == std::string::npos);

    TodoStats stuck_on_one = half;
    stuck_on_one.blocked = 1;
    stuck_on_one.first_blocked = "Pick the logo";
    ContinueInfo working_round = timed;
    working_round.todos = stuck_on_one;
    CHECK(continue_message(working_round).find(
              "To-do list: 2 of 5 done, 1 blocked. Next: \"Write the tests\".\nBlocked: \"Pick the logo\". Leave it, work on "
              "the tasks that are not blocked, and say in your summary exactly what you need from the person.\nThe job:") !=
          std::string::npos);

    TodoStats only_blocked_left;
    only_blocked_left.total = 3;
    only_blocked_left.done = 2;
    only_blocked_left.blocked = 1;
    only_blocked_left.first_blocked = "Pick the logo";
    ContinueInfo wrap_up = timed;
    wrap_up.todos = only_blocked_left;
    CHECK(continue_message(wrap_up).find(
              "To-do list: 2 of 3 done, 1 blocked.\nOnly blocked tasks are left (first: \"Pick the logo\"), so wrap up: "
              "give what is ready, say exactly what you need from the person for each blocked task, and end with "
              "<done>one line about what is finished</done> on its own line.\nThe job:") != std::string::npos);

    TodoStats all_ticked;
    all_ticked.total = 3;
    all_ticked.done = 3;
    ContinueInfo ticked = timed;
    ticked.todos = all_ticked;
    CHECK(continue_message(ticked).find(
              "To-do list: 3 of 3 done. Every task is ticked, so check the result against the request once more.\n") !=
          std::string::npos);

    ContinueInfo last_with_list = last_timed;
    last_with_list.todos = stuck_on_one;
    CHECK(continue_message(last_with_list).find(
              "To-do list: 2 of 5 done, 1 blocked. Say in your summary which tasks are left and what each one needs.\n") !=
          std::string::npos);
    CHECK(continue_message(last_with_list).find("Next:") == std::string::npos);
    last_with_list.todos = all_ticked;
    CHECK(continue_message(last_with_list).find("To-do list: 3 of 3 done.\n") != std::string::npos);
    CHECK(continue_message(last_with_list).find("Say in your summary which tasks are left") == std::string::npos);

    ContinueInfo tools_with_list;  // no timer: the message only carries tool results, and no list line
    tools_with_list.results = "Tool result: 4";
    tools_with_list.todos = stuck_on_one;
    CHECK(continue_message(tools_with_list).find("To-do list") == std::string::npos);

    // ---- the reply filters: whole markers, anywhere in the text
    MarkerFilter marks = make_done_marker_filter();
    CHECK(marks.feed("Hi<done/>there") == "Hithere");
    CHECK(marks.seen() == 1);
    CHECK(marks.feed("A<DONE />B") == "AB");
    CHECK(marks.seen() == 2);
    MarkerFilter twice = make_done_marker_filter();
    CHECK(twice.feed("<done/>a<done />b") == "ab" && twice.seen() == 2);
    MarkerFilter split = make_done_marker_filter();
    CHECK(split.feed("x<done") == "x");  // held back: it may be the start of a marker
    CHECK(split.feed("/>y") == "y");
    CHECK(split.seen() == 1);
    CHECK(split.finish().empty());
    MarkerFilter broken = make_done_marker_filter();
    CHECK(broken.feed("x<done") == "x");
    CHECK(broken.finish() == "<done");  // never completed: it is text after all
    CHECK(broken.seen() == 0);

    // ---- the reply filters: blocks, which come in pieces
    TagFilter progress_filter = make_progress_filter();
    std::string shown_text = progress_filter.feed("Hello\n<progress>45% Writing</progress>\nBye");
    shown_text += progress_filter.finish(true);
    CHECK(shown_text == "Hello\nBye");
    CHECK(progress_filter.blocks().size() == 1);
    Progress from_block;
    CHECK(!progress_filter.blocks().empty() && parse_progress_block(progress_filter.blocks()[0], from_block));
    CHECK(from_block.percent == 45 && from_block.status == "Writing");

    TagFilter mid_line = make_progress_filter();  // the tag only counts at the start of a line
    CHECK(mid_line.feed("Say <progress>50%</progress>") == "Say <progress>50%</progress>");
    CHECK(mid_line.blocks().empty());

    TagFilter split_block = make_progress_filter();
    std::string pieces = split_block.feed("Hello\n<prog");
    pieces += split_block.feed("ress>45%</progress>\nBye");
    pieces += split_block.finish(true);
    CHECK(pieces == "Hello\nBye");
    CHECK(split_block.blocks().size() == 1 && split_block.blocks()[0] == "45%");

    TagFilter done_block = make_done_filter();
    std::string done_text = done_block.feed("Ok\n<done>Finished the tests</done>\n");
    done_text += done_block.finish(true);
    CHECK(done_text == "Ok\n");
    CHECK(done_block.blocks().size() == 1 && done_block.blocks()[0] == "Finished the tests");

    TagFilter unclosed = make_progress_filter();  // the reply ends inside the block
    std::string cut_off = unclosed.feed("Ok\n<progress>45% half");
    cut_off += unclosed.finish(true);
    CHECK(cut_off == "Ok\n");
    CHECK(unclosed.ended_open());
    CHECK(unclosed.blocks().size() == 1 && unclosed.blocks()[0] == "45% half");

    // A reply that was stopped or failed in the middle of a tag's name keeps none of the letters the filter held back: the
    // person never saw them, and where a stop falls depends on how the pieces came. One that ended properly keeps them,
    // since they were text after all.
    TagFilter stopped_in_tag = make_progress_filter();
    std::string stopped_text = stopped_in_tag.feed("Ok\n<prog");
    CHECK(stopped_text == "Ok\n");
    stopped_text += stopped_in_tag.finish(false);
    CHECK(stopped_text == "Ok\n");
    CHECK(stopped_in_tag.blocks().empty() && !stopped_in_tag.ended_open());
    TagFilter ended_in_tag = make_progress_filter();
    std::string ended_text = ended_in_tag.feed("Ok\n<prog");
    ended_text += ended_in_tag.finish(true);
    CHECK(ended_text == "Ok\n<prog");
    TagFilter stopped_in_block = make_progress_filter();  // stopped inside a block: its words are not saved as one
    std::string stopped_block = stopped_in_block.feed("Ok\n<progress>45% ha");
    stopped_block += stopped_in_block.finish(false);
    CHECK(stopped_block == "Ok\n");
    CHECK(stopped_in_block.ended_open() && stopped_in_block.blocks().empty());
}
