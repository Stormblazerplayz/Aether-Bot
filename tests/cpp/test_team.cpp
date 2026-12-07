// Tests for teams: the rules a team's name and bots must keep (and the exact Console refusal), the team ids, the teams
// file in the data folder (create, reload, change, delete with its team chats), the chats a team owns, the words the
// lead and a teammate are given, the cut of a long answer, the hand_off tool's checks in a team chat, and the project
// the team builds (the task records kept in the chat, the digest a teammate reads, and the files a hand-off reports).
#include <atomic>
#include <chrono>
#include <filesystem>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <system_error>
#include <thread>
#include <utility>
#include <vector>

#include "check.h"
#include "config.h"
#include "json.h"
#include "prompts.h"
#include "store.h"
#include "team.h"
#include "tests.h"
#include "tools.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

namespace {

// A list of bot ids, the way a team keeps its bots: the lead first.
Json bot_list(const std::vector<std::string>& ids) {
    Json list = Json::array();
    for (const std::string& id : ids) list.push(id);
    return list;
}

// The text repeated count times.
std::string repeat(const std::string& text, size_t count) {
    std::string out;
    for (size_t i = 0; i < count; ++i) out += text;
    return out;
}

// Switches a bot's Console agent on or off, the way the bot keeps it.
void set_console(Store& store, const std::string& bot_id, bool on) {
    store.update_bot(bot_id, [on](Json& bot) {
        Json agent = bot.at("consoleAgent");
        agent.set("on", on);
        bot.set("consoleAgent", agent);
    });
}

// True when the call throws NotFound.
template <typename Call>
bool not_found(Call call) {
    try {
        call();
    } catch (const NotFound&) {
        return true;
    }
    return false;
}

// The jobs a team chat's hand_off gave out: the teammate's index (0 is the first teammate) and the job.
struct HandoffRecord {
    std::vector<std::pair<size_t, std::string>> jobs;
};

// A team chat's tools, with the teammates Ada and Ben. Each teammate answers "Done." and the record keeps the job.
ToolContext team_chat_context(HandoffRecord& record) {
    ToolContext ctx;
    ctx.teammate_names = {"Ada", "Ben"};
    ctx.handoff = [&record](const HandoffRequest& asked) {
        record.jobs.emplace_back(asked.teammate, asked.job);
        HandoffOutcome outcome;
        outcome.answered = true;
        outcome.answer = "Done.";
        return outcome;
    };
    return ctx;
}

// Reads a block the way the lead's reply is read, then runs it.
ToolResult run_block(const std::string& block, ToolContext& ctx) {
    ToolCall call;
    std::string problem;
    CHECK(parse_tool_block(block, call, problem));
    return run_tool(call, ctx);
}

}  // namespace

// The name is trimmed, then 1 to 40 characters (characters, not bytes), and it has no control characters.
static void test_team_names(const Json& bots, const Json& roster) {
    CHECK(team_problem(std::string(40, 'a'), bots, roster).empty());
    CHECK(!team_problem(std::string(41, 'a'), bots, roster).empty());
    CHECK(!team_problem("", bots, roster).empty());
    CHECK(!team_problem("   ", bots, roster).empty());
    // The spaces at the ends are trimmed first, so 40 letters with a space at each end still fit.
    CHECK(team_problem("  " + std::string(40, 'a') + "  ", bots, roster).empty());
    CHECK(!team_problem("  " + std::string(41, 'a') + "  ", bots, roster).empty());
    CHECK(team_problem(repeat("\xC3\xA9", 40), bots, roster).empty());  // 40 letters, which is 80 bytes
    CHECK(!team_problem(repeat("\xC3\xA9", 41), bots, roster).empty());
    CHECK(!team_problem("Ada\tteam", bots, roster).empty());
    CHECK(!team_problem("Ada\nteam", bots, roster).empty());
    CHECK(!team_problem(std::string("Ada\x01team"), bots, roster).empty());
}

// Two to five bots, each on the roster once, and none with its Console agent switched on.
static void test_team_rules(Store& store) {
    const std::string lightning = config::kLightningBotId;
    const std::string claude = config::kClaudeBotId;
    const std::string ada = store.create_bot("Ada", "aqua", "robot", config::kDefaultModel, false, true, Json())
                                .get_str("id");
    const std::string ben = store.create_bot("Ben", "blue", "robot", config::kDefaultModel, false, true, Json())
                                .get_str("id");
    const std::string cy = store.create_bot("Cy", "green", "robot", config::kDefaultModel, false, true, Json())
                               .get_str("id");
    const std::string dee = store.create_bot("Dee", "rose", "robot", config::kDefaultModel, false, true, Json())
                                .get_str("id");
    const Json roster = store.bots();  // Lightning, Claude and the four above
    CHECK(roster.size() == 6);

    test_team_names(bot_list({lightning, ada}), roster);

    CHECK(!team_problem("Team", bot_list({}), roster).empty());
    CHECK(!team_problem("Team", bot_list({lightning}), roster).empty());
    CHECK(team_problem("Team", bot_list({lightning, ada}), roster).empty());
    CHECK(team_problem("Team", bot_list({lightning, claude, ada, ben, cy}), roster).empty());
    CHECK(!team_problem("Team", bot_list({lightning, claude, ada, ben, cy, dee}), roster).empty());

    // A bot may be in the team once. The same bot twice is refused, whatever the count.
    CHECK(!team_problem("Team", bot_list({ada, ada}), roster).empty());
    CHECK(!team_problem("Team", bot_list({lightning, ada, ada}), roster).empty());

    // A bot that is not on the roster is refused, and so is an entry that is not a bot id.
    const std::string nobody = "f" + std::string(31, '0');  // a well-formed id that no bot has
    CHECK(!team_problem("Team", bot_list({lightning, nobody}), roster).empty());
    Json not_an_id = bot_list({lightning});
    not_an_id.push(Json(5));
    CHECK(!team_problem("Team", not_an_id, roster).empty());

    // A bot whose Console agent is on cannot join, as the lead or as a teammate. The words are exact.
    set_console(store, ben, true);
    const Json with_console = store.bots();
    const std::string refused_words =
        "Ben answers through a Console agent, which cannot join a team. Turn that off first.";
    CHECK(team_problem("Team", bot_list({lightning, ben}), with_console) == refused_words);
    CHECK(team_problem("Team", bot_list({ben, lightning}), with_console) == refused_words);
    set_console(store, ben, false);
    CHECK(team_problem("Team", bot_list({lightning, ben}), store.bots()).empty());

    // Two bots with one name cannot share a team, in any ASCII letter case. The name in the words is the later bot's.
    auto make = [&store](const char* name) {
        return store.create_bot(name, "aqua", "robot", config::kDefaultModel, false, true, Json()).get_str("id");
    };
    const std::string ada_twin = make("ada");
    const Json twins = store.bots();
    const std::string same = "Two bots in the team have the same name: ";
    CHECK(team_problem("Team", bot_list({ada, ada_twin}), twins) == same + "ada. Rename one of them first.");
    CHECK(team_problem("Team", bot_list({ada_twin, ada}), twins) == same + "Ada. Rename one of them first.");
    CHECK(team_problem("Team", bot_list({lightning, ada, ada_twin}), twins) == same + "ada. Rename one of them first.");
    CHECK(team_problem("Team", bot_list({lightning, ada, ben}), twins).empty());

    // Only ASCII capitals match, as hand_off matches them: an accented capital is another letter from its small form.
    const std::string big_e = make("\xC3\x89" "mile");   // Emile with a capital E-acute
    const std::string small_e = make("\xC3\xA9" "mile");  // emile with a small e-acute
    CHECK(team_problem("Team", bot_list({big_e, small_e}), store.bots()).empty());
}

// A team id is "team_" and 12 lowercase hex digits. A new one is always such an id, and two are never the same.
static void test_team_ids() {
    CHECK(is_team_id("team_0123456789ab"));
    CHECK(!is_team_id("team_0123456789a"));   // 11 digits
    CHECK(!is_team_id("team_0123456789abc"));  // 13 digits
    CHECK(!is_team_id("team_0123456789AB"));   // capitals
    CHECK(!is_team_id("chat_0123456789ab"));
    CHECK(!is_team_id("00000000000000000000000000000001"));  // a bot id
    CHECK(!is_team_id(""));
    const std::string made = new_team_id();
    CHECK(is_team_id(made) && made != new_team_id());
}

// The teams file: a team is made, read back after a restart, changed, and deleted with its team chats and their files.
// A normal chat has "" in its team field, and so does a chat saved before teams existed.
static void test_team_store(const fs::path& root) {
    Store store(root);
    const std::string lead = config::kLightningBotId;
    const std::string ada = store.create_bot("Ada", "aqua", "robot", config::kDefaultModel, false, true, Json())
                                .get_str("id");

    const Json made = store.create_team("Ada team", {lead, ada});
    const std::string team_id = made.get_str("id");
    CHECK(is_team_id(team_id) && made.get_str("name") == "Ada team");
    CHECK(made.at("bots").size() == 2 && made.at("bots").items()[0].str() == lead);
    CHECK(made.at("bots").items()[1].str() == ada && !made.get_str("created").empty());
    std::error_code ec;
    CHECK(fs::exists(root / "teams.json", ec));

    // A team chat belongs to the lead's bot and carries the team id. A normal chat carries "".
    const std::string team_chat = store.create_chat(lead, config::kDefaultModel, team_id).get_str("id");
    const std::string normal_chat = store.create_chat(lead, config::kDefaultModel).get_str("id");
    CHECK(store.get_chat(team_chat).get_str("team") == team_id && store.get_chat(team_chat).get_str("botId") == lead);
    CHECK(store.get_chat(normal_chat).get_str("team").empty());
    CHECK(store.chats_of_team(team_id) == std::vector<std::string>{team_chat});
    const std::optional<Json> their_team = store.team_of_bot(ada);
    CHECK(their_team && their_team->get_str("id") == team_id);
    CHECK(!store.team_of_bot(config::kClaudeBotId));

    {
        Store again(root);  // read back from teams.json after a restart
        const std::optional<Json> found = again.find_team(team_id);
        CHECK(found && found->get_str("name") == "Ada team" && found->at("bots").size() == 2);
        CHECK(again.teams().size() == 1);
        CHECK(again.get_chat(team_chat).get_str("team") == team_id);
    }

    // A change is saved: the name is new after a restart, and the bots stay as they were.
    const Json renamed = store.update_team(team_id, [](Json& team) { team.set("name", "Renamed team"); });
    CHECK(renamed.get_str("name") == "Renamed team" && renamed.get_str("id") == team_id);
    {
        Store again(root);
        const std::optional<Json> saved = again.find_team(team_id);
        CHECK(saved && saved->get_str("name") == "Renamed team" && saved->at("bots").size() == 2);
    }

    // A new lead takes over the team's chats: their bot and model become the new lead's.
    const std::string ben =
        store.create_bot("Ben", "blue", "robot", "claude-opus-5-5", false, true, Json()).get_str("id");
    store.update_team(team_id, [&](Json& team) { team.set("bots", bot_list({ben, lead})); });
    CHECK(store.get_chat(team_chat).get_str("botId") == ben);
    CHECK(store.get_chat(team_chat).get_str("model") == "claude-opus-5-5");
    CHECK(store.get_chat(normal_chat).get_str("botId") == lead);

    // Deleting the team deletes its team chats and their files. The normal chat and the bots stay.
    const fs::path files = store.chat_workspace(team_chat);
    fs::create_directories(files, ec);
    write_file_atomic(files / "notes.txt", "kept until the team goes");
    store.delete_team(team_id);
    CHECK(store.teams().size() == 0 && !store.find_team(team_id));
    CHECK(store.chats_of_team(team_id).empty());
    CHECK(not_found([&] { store.get_chat(team_chat); }));
    CHECK(!fs::exists(files, ec));
    CHECK(store.get_chat(normal_chat).get_str("id") == normal_chat);
    CHECK(store.find_bot(ada).has_value() && store.find_bot(ben).has_value());
    CHECK(not_found([&] { store.delete_team(team_id); }));  // and a second delete finds nothing
    CHECK(not_found([&] { store.update_team(team_id, [](Json&) {}); }));
    {
        Store again(root);
        CHECK(again.teams().size() == 0);
    }

    // A chat saved before teams has no team field, and a team field that is not an id reads as "".
    const std::string old_chat = "0123456789abcdef0123456789abcdef";
    Json saved_before = Json::object();
    saved_before.set("id", old_chat);
    saved_before.set("botId", lead);
    saved_before.set("title", "Older chat");
    saved_before.set("model", config::kDefaultModel);
    saved_before.set("messages", Json::array());
    write_file_atomic(root / "chats" / (old_chat + ".json"), saved_before.dump());
    CHECK(store.get_chat(old_chat).get_str("team").empty());
    saved_before.set("team", "not-a-team");
    write_file_atomic(root / "chats" / (old_chat + ".json"), saved_before.dump());
    CHECK(store.get_chat(old_chat).get_str("team").empty());

    // The tasks of a project: a new chat starts with none, a chat saved before projects has none, and a tasks field
    // that is not a list reads as none.
    CHECK(store.get_chat(normal_chat).at("tasks").is_array() && store.get_chat(normal_chat).at("tasks").size() == 0);
    CHECK(store.get_chat(old_chat).at("tasks").is_array() && store.get_chat(old_chat).at("tasks").size() == 0);
    saved_before.set("tasks", "oops");
    write_file_atomic(root / "chats" / (old_chat + ".json"), saved_before.dump());
    CHECK(store.get_chat(old_chat).at("tasks").is_array() && store.get_chat(old_chat).at("tasks").size() == 0);
}

// The words the lead and a teammate are given. A teammate's notes show their first line only, or "no notes" when the
// teammate has none.
static void test_team_texts() {
    CHECK(teammate_line("Lead", "Team") ==
          "You answer for Lead in the team Team. Give your part of the work only, in plain words. The person is not in "
          "this conversation, so you cannot ask them anything. Where a rule above says to ask, check in or confirm a "
          "plan, do not wait: choose the sensible option and say what you chose in one line. The three stops stay: for "
          "spending money, deleting or overwriting something that belongs to the person and that you did not make in this "
          "job, or sending anything as them, take the step only if the person already asked for that exact step, and "
          "otherwise say in your answer which step needs their yes, because Lead reads it and can ask. If you cannot go on "
          "without something, say so in your answer too.");
    // The teammate's stops are the bot's stops (prompts.cpp), in the same words: a teammate must not be told to hold back
    // from a file it made itself in this job, and the two texts must not drift apart.
    const std::string deleting = "deleting or overwriting something that belongs to the person and that you did not make in this job";
    CHECK(autonomy_instructions(Json()).find(deleting) != std::string::npos);
    CHECK(teammate_line("Lead", "Team").find(deleting) != std::string::npos);
    CHECK(teammate_line("Lead", "Team").find("the person's things") == std::string::npos);  // the old, wider wording
    // A teammate with the project's file tools has several messages for its task, so its line must not say it answers once.
    CHECK(teammate_line("Lead", "Team").find("answer once") == std::string::npos);
    CHECK(handoff_message("Lead", "Check the sums") == "Lead hands you this task:\n\nCheck the sums");

    const std::string block =
        team_block("Team", {TeamMember{"Ada", "Checks sums.\nSecond line."}, TeamMember{"Ben", "  "}});
    CHECK(block.find("- Ada: Checks sums.\n") != std::string::npos);
    CHECK(block.find("Second line") == std::string::npos);
    CHECK(block.find("- Ben: no notes\n") != std::string::npos);
    CHECK(block.find("name: hand_off\nto: Ada\n---\n") != std::string::npos);
    const std::string last_line =
        "When the team's work is done, write the final answer for the person in your own words.";
    CHECK(block.find(last_line) != std::string::npos);
}

// An answer of 4000 characters or fewer is kept whole. A longer one is cut to 4000 characters, then " [cut]" follows.
static void test_clip_answer() {
    CHECK(clip_answer("").empty());
    CHECK(clip_answer("A short answer.") == "A short answer.");
    CHECK(clip_answer(std::string(4000, 'a')) == std::string(4000, 'a'));
    CHECK(clip_answer(std::string(4001, 'a')) == std::string(4000, 'a') + " [cut]");
    CHECK(clip_answer(repeat("\xC3\xA9", 4000)) == repeat("\xC3\xA9", 4000));  // characters, not bytes
    CHECK(clip_answer(repeat("\xC3\xA9", 4001)) == repeat("\xC3\xA9", 4000) + " [cut]");
}

// hand_off in a team chat. The to: line must name a teammate, in any case. A task of 2000 characters goes out, and 2001
// is refused before any job is sent. The lead may hand off 3 tasks in one message and 6 in one reply.
static void test_hand_off_in_team() {
    HandoffRecord sent;
    ToolContext ctx = team_chat_context(sent);
    // Without a name, or with a name that is not a teammate, nothing is sent and no count goes down.
    const ToolResult no_name = run_block("name: hand_off\n---\nCheck the sums", ctx);
    CHECK(no_name.name == "hand_off" && !no_name.ok);
    CHECK(no_name.text == "Name the teammate on a to: line.");
    const ToolResult unknown = run_block("name: hand_off\nto: Cy\n---\nCheck the sums", ctx);
    CHECK(!unknown.ok && unknown.text == "There is no teammate called Cy. Teammates: Ada, Ben.");
    CHECK(sent.jobs.empty());
    CHECK(ctx.handoffs_pass_left == kHandoffsPerPass && ctx.handoffs_reply_left == kHandoffsPerTurn);

    // The name matches in any case, and the job goes to that teammate. Ben is the second teammate, index 1.
    const ToolResult ben = run_block("name: hand_off\nTO: ben\n---\nCheck the dates", ctx);
    CHECK(ben.ok && ben.text == "Ben answered:\nDone.\nThis was task 1.");
    CHECK(sent.jobs.size() == 1 && sent.jobs[0].first == 1 && sent.jobs[0].second == "Check the dates");

    // A task of 2000 characters goes out whole.
    HandoffRecord longest;
    ToolContext longest_ctx = team_chat_context(longest);
    const std::string task_2000(2000, 'a');
    const ToolResult at_limit = run_block("name: hand_off\nto: Ada\n---\n" + task_2000, longest_ctx);
    CHECK(at_limit.ok && at_limit.text == "Ada answered:\nDone.\nThis was task 1.");
    CHECK(longest.jobs.size() == 1 && longest.jobs[0].second == task_2000);

    // 2001 characters are refused, and no job is sent for them.
    HandoffRecord over_sent;
    ToolContext over_ctx = team_chat_context(over_sent);
    const std::string task_2001(2001, 'a');
    const ToolResult over = run_block("name: hand_off\nto: Ada\n---\n" + task_2001, over_ctx);
    CHECK(!over.ok && over.text == "The task is longer than 2000 characters. Make it shorter.");
    CHECK(over_sent.jobs.empty());

    // The limit counts characters, not bytes: 2000 letters with an accent (4000 bytes) fit, and 2001 do not.
    HandoffRecord accents;
    ToolContext accent_ctx = team_chat_context(accents);
    const std::string accents_2000 = repeat("\xC3\xA9", 2000);
    const ToolResult accented = run_block("name: hand_off\nto: Ada\n---\n" + accents_2000, accent_ctx);
    CHECK(accented.ok && accents.jobs.size() == 1);
    ToolContext accent_over_ctx = team_chat_context(accents);
    const std::string accents_2001 = repeat("\xC3\xA9", 2001);
    const ToolResult accented_over = run_block("name: hand_off\nto: Ada\n---\n" + accents_2001, accent_over_ctx);
    CHECK(!accented_over.ok && accents.jobs.size() == 1);

    // The lead may hand off 3 tasks in one message and 6 in one reply. The reply's count is checked first.
    HandoffRecord capped;
    ToolContext pass_full = team_chat_context(capped);
    pass_full.handoffs_pass_left = 0;
    const ToolResult pass_refused = run_block("name: hand_off\nto: Ada\n---\nCheck the sums", pass_full);
    const std::string pass_words =
        "You can hand off at most 3 tasks in one message. Do the rest in your next message.";
    CHECK(!pass_refused.ok && pass_refused.text == pass_words);
    ToolContext reply_full = team_chat_context(capped);
    reply_full.handoffs_pass_left = 0;
    reply_full.handoffs_reply_left = 0;
    const ToolResult reply_refused = run_block("name: hand_off\nto: Ada\n---\nCheck the sums", reply_full);
    CHECK(!reply_refused.ok && reply_refused.text == "You can hand off at most 6 tasks in one reply.");
    CHECK(capped.jobs.empty());
}

// The files a teammate wrote are told to the lead after the teammate's words, in every case: when it answered, when it
// was stopped, and when it could not answer. With no files the words are as they were.
static void test_hand_off_files_line() {
    const auto outcome_for = [](bool answered, bool stopped, std::vector<std::string> files) {
        HandoffOutcome outcome;
        outcome.answered = answered;
        outcome.stopped = stopped;
        outcome.answer = answered ? "Made two files." : "";
        outcome.problem = answered || stopped ? "" : "The model was not reachable.";
        outcome.files = std::move(files);
        return outcome;
    };
    const auto run_with = [&](const HandoffOutcome& outcome) {
        ToolContext ctx;
        ctx.teammate_names = {"Ada", "Ben"};
        ctx.handoff = [&outcome](const HandoffRequest&) { return outcome; };
        return run_block("name: hand_off\nto: Ada\n---\nBuild the page", ctx);
    };
    const ToolResult done = run_with(outcome_for(true, false, {"index.html", "css/style.css"}));
    CHECK(done.ok && done.text == "Ada answered:\nMade two files.\nFiles Ada wrote: index.html, css/style.css.\nThis was task 1.");
    CHECK(done.summary == "Ada answered.");
    const ToolResult stopped = run_with(outcome_for(false, true, {"index.html"}));
    CHECK(!stopped.ok && stopped.text == "Ada was stopped before it answered.\nFiles Ada wrote: index.html.");
    const ToolResult failed = run_with(outcome_for(false, false, {"a.txt", "b.txt"}));
    CHECK(!failed.ok &&
          failed.text == "Ada could not answer: The model was not reachable.\nFiles Ada wrote: a.txt, b.txt.");
    const ToolResult none = run_with(outcome_for(true, false, {}));
    CHECK(none.ok && none.text == "Ada answered:\nMade two files.\nThis was task 1.");
    const ToolResult none_failed = run_with(outcome_for(false, false, {}));
    CHECK(!none_failed.ok && none_failed.text == "Ada could not answer: The model was not reachable.");
}

// A team chat whose teammates answer from a script: each hand-off is kept, gets the task id "task-N" (N counts the
// hand-offs) and the next answer in the list ("Answer N." when the list is used up). A line that starts with "fail"
// is a teammate that could not answer.
namespace {

struct Scripted {
    std::vector<HandoffRequest> asked;
    std::vector<std::string> answers;
};

ToolContext scripted_context(Scripted& script) {
    ToolContext ctx;
    ctx.teammate_names = {"Ada", "Ben"};
    ctx.handoff = [&script](const HandoffRequest& request) {
        script.asked.push_back(request);
        const size_t n = script.asked.size();
        HandoffOutcome outcome;
        outcome.task_id = "task-" + std::to_string(n);
        const std::string said = n <= script.answers.size() ? script.answers[n - 1] : "Answer " + std::to_string(n) + ".";
        if (said.rfind("fail", 0) == 0) {
            outcome.problem = said;
        } else {
            outcome.answered = true;
            outcome.answer = said;
        }
        return outcome;
    };
    return ctx;
}

}  // namespace

// Every answer is numbered 1, 2, 3 in the order the lead is given the results. A task that was stopped or failed gets
// no number and no line, so the numbers have no gaps.
static void test_hand_off_numbers() {
    Scripted script;
    script.answers = {"First.", "fail: the model was not reachable", "Third."};
    ToolContext ctx = scripted_context(script);
    const ToolResult one = run_block("name: hand_off\nto: Ada\n---\nPart one", ctx);
    CHECK(one.ok && one.text == "Ada answered:\nFirst.\nThis was task 1.");
    const ToolResult failed = run_block("name: hand_off\nto: Ben\n---\nPart two", ctx);
    CHECK(!failed.ok && failed.text == "Ben could not answer: fail: the model was not reachable");
    CHECK(failed.text.find("This was task") == std::string::npos);
    const ToolResult three = run_block("name: hand_off\nto: Ben\n---\nPart three", ctx);
    CHECK(three.ok && three.text == "Ben answered:\nThird.\nThis was task 2.");  // the failed one took no number
    CHECK(ctx.handoff_log.size() == 2 && ctx.handoff_log[0].number == 1 && ctx.handoff_log[1].number == 2);
    CHECK(ctx.handoff_log[0].task_id == "task-1" && ctx.handoff_log[1].task_id == "task-3");
    CHECK(ctx.handoff_log[0].teammate == 0 && ctx.handoff_log[1].teammate == 1);
    CHECK(ctx.handoff_log[0].round == 1 && ctx.handoff_log[0].sent_back_as == 0);
    CHECK(ctx.handoffs_reply_left == kHandoffsPerTurn - 3);  // all three reached a teammate
    // A normal hand-off never carries a send-back's fields.
    CHECK(script.asked[0].redo_number == 0 && script.asked[0].round == 1 && script.asked[0].redo_of.empty());
    CHECK(script.asked[0].earlier.empty() && script.asked[0].earlier_task.empty());
    CHECK(ctx.handoff_log[0].task == "Part one" && ctx.handoff_log[1].task == "Part three");  // each keeps its own task
}

// redo: N sends task N's answer back to the same teammate with the lead's fixes. The round counts up to 3, and the
// third answer cannot be sent back. Each send-back is a hand-off, so it spends the message's and the reply's counts.
static void test_send_back() {
    Scripted script;
    script.answers = {"First try.", "Second try.", "Third try."};
    ToolContext ctx = scripted_context(script);
    CHECK(run_block("name: hand_off\nto: Ada\n---\nWrite the intro", ctx).ok);
    const int reply_before = ctx.handoffs_reply_left;
    const int pass_before = ctx.handoffs_pass_left;

    // Round 2: no to: line is needed, the request quotes the first answer, and the teammate is Ada (index 0).
    const ToolResult second = run_block("name: hand_off\nredo: 1\n---\nMake it shorter", ctx);
    CHECK(second.ok && second.text == "Ada answered:\nSecond try.\nThis was task 2, round 2 of 3.");
    CHECK(second.label == "hand_off Ada, round 2");
    CHECK(script.asked.size() == 2);
    const HandoffRequest& again = script.asked[1];
    CHECK(again.teammate == 0 && again.job == "Make it shorter" && again.round == 2);
    CHECK(again.redo_number == 1 && again.redo_of == "task-1" && again.earlier == "First try.");
    CHECK(again.earlier_task == "Write the intro");  // the task the first answer was for, not the fixes
    CHECK(ctx.handoffs_reply_left == reply_before - 1 && ctx.handoffs_pass_left == pass_before - 1);
    CHECK(ctx.handoff_log.size() == 2 && ctx.handoff_log[0].sent_back_as == 2 && ctx.handoff_log[1].round == 2);
    // A send-back stands for the job it sends back, so it keeps that job's task (the fixes are not a task).
    CHECK(ctx.handoff_log[0].task == "Write the intro" && ctx.handoff_log[1].task == "Write the intro");

    // Task 1 was sent back once: its send-back, task 2, is the one to send back now.
    const ToolResult twice = run_block("name: hand_off\nredo: 1\n---\nAgain", ctx);
    CHECK(!twice.ok && twice.text == "Task 1 was already sent back, as task 2. Send back task 2 instead, or use its answer.");
    CHECK(script.asked.size() == 2 && ctx.handoffs_reply_left == reply_before - 1);  // nothing was spent

    // Round 3 is the last: the lead is told so, and a send-back of it is refused.
    const ToolResult third = run_block("name: hand_off\nredo: 2\n---\nOne more fix", ctx);
    CHECK(third.ok && third.text == "Ada answered:\nThird try.\nThis was task 3, round 3 of 3. It cannot be sent back again.");
    CHECK(script.asked[2].round == 3 && script.asked[2].redo_of == "task-2" && script.asked[2].earlier == "Second try.");
    // Round 3 quotes the job's first task, not the round 2 fixes, so the task never drifts from what was asked.
    CHECK(script.asked[2].earlier_task == "Write the intro" && script.asked[2].job == "One more fix");
    CHECK(ctx.handoff_log[2].task == "Write the intro");
    ctx.handoffs_pass_left = kHandoffsPerPass;  // the next message of the reply
    const int spent = ctx.handoffs_reply_left;
    const ToolResult fourth = run_block("name: hand_off\nredo: 3\n---\nAnd another", ctx);
    CHECK(!fourth.ok && fourth.text == "Task 3 is on round 3 of 3, so it cannot be sent back again. Use its answer as it is, "
                                       "or do that part yourself.");
    CHECK(script.asked.size() == 3 && ctx.handoffs_reply_left == spent);
}

// The words of every refusal of a send-back, and what each leaves untouched.
static void test_send_back_refusals() {
    Scripted script;
    ToolContext fresh = scripted_context(script);
    // Nothing has been answered yet, so there is nothing to send back.
    const ToolResult none = run_block("name: hand_off\nredo: 1\n---\nFix it", fresh);
    CHECK(!none.ok && none.text == "There is no task 1 to send back: no task has been answered yet in this reply.");
    CHECK(script.asked.empty() && fresh.handoffs_reply_left == kHandoffsPerTurn);

    ToolContext ctx = scripted_context(script);
    CHECK(run_block("name: hand_off\nto: Ada\n---\nPart one", ctx).ok);
    CHECK(run_block("name: hand_off\nto: Ben\n---\nPart two", ctx).ok);
    const size_t sent = script.asked.size();
    const int left = ctx.handoffs_reply_left;
    const std::string how = "redo: must be the number of an earlier task, like redo: 1.";
    for (const char* bad : {"abc", "0", "-1", "1.5", "12345", "1 2", "#1"}) {
        const ToolResult r = run_block(std::string("name: hand_off\nredo: ") + bad + "\n---\nFix it", ctx);
        CHECK(!r.ok && r.text == how);
    }
    const ToolResult unknown = run_block("name: hand_off\nredo: 9\n---\nFix it", ctx);
    CHECK(!unknown.ok && unknown.text == "There is no task 9 to send back. The tasks so far: 1, 2.");
    // The number is shown as a number: leading zeros do not change which task it is.
    const ToolResult zeros = run_block("name: hand_off\nredo: 0001\n---\nFix it", ctx);
    CHECK(zeros.ok && zeros.text.find("This was task 3, round 2 of 3.") != std::string::npos);
    CHECK(script.asked.back().redo_number == 1 && script.asked.back().teammate == 0);
    const size_t after_zeros = script.asked.size();
    const int left_after_zeros = ctx.handoffs_reply_left;

    // A to: line is allowed when it names the task's teammate (in any case), and refused when it names another one.
    ctx.handoffs_pass_left = kHandoffsPerPass;  // the next message of the reply
    const ToolResult same = run_block("name: hand_off\nredo: 2\nto: BEN\n---\nFix it", ctx);
    CHECK(same.ok && script.asked.back().teammate == 1 && script.asked.back().redo_number == 2);
    const ToolResult other = run_block("name: hand_off\nredo: 3\nto: Ben\n---\nFix it", ctx);  // task 3 is Ada's
    CHECK(!other.ok && other.text == "Task 3 is Ada's, so it goes back to Ada. Leave out the to: line.");

    // The fixes are needed, and they are at most as long as a task.
    const ToolResult empty = run_block("name: hand_off\nredo: 4\n---\n   ", ctx);
    CHECK(!empty.ok && empty.text == "Write the fixes after the --- line.");
    CHECK(run_block("name: hand_off\nto: Ada\n---\n   ", ctx).text == "Write the task after the --- line.");
    const ToolResult long_fixes = run_block("name: hand_off\nredo: 4\n---\n" + std::string(2001, 'a'), ctx);
    CHECK(!long_fixes.ok && long_fixes.text == "The fixes are longer than 2000 characters. Make them shorter.");
    CHECK(run_block("name: hand_off\nto: Ada\n---\n" + std::string(2001, 'a'), ctx).text ==
          "The task is longer than 2000 characters. Make it shorter.");
    // None of the refusals above sent a job or spent a count.
    CHECK(script.asked.size() == after_zeros + 1 && sent + 2 == script.asked.size());
    CHECK(ctx.handoffs_reply_left == left_after_zeros - 1 && left - 2 == ctx.handoffs_reply_left);

    // The limits come first, as they do for a new task.
    ToolContext full = scripted_context(script);
    CHECK(run_block("name: hand_off\nto: Ada\n---\nPart one", full).ok);
    full.handoffs_pass_left = 0;
    const ToolResult message_full = run_block("name: hand_off\nredo: 1\n---\nFix it", full);
    CHECK(!message_full.ok &&
          message_full.text == "You can hand off at most 3 tasks in one message. Do the rest in your next message.");
    full.handoffs_reply_left = 0;
    const ToolResult reply_full = run_block("name: hand_off\nredo: 1\n---\nFix it", full);
    CHECK(!reply_full.ok && reply_full.text == "You can hand off at most 6 tasks in one reply.");
    // Outside a team chat there is nothing to send back to.
    ToolContext alone;
    const ToolResult lonely = run_block("name: hand_off\nredo: 1\n---\nFix it", alone);
    CHECK(!lonely.ok && lonely.text == "hand_off works only in a team chat.");
}

// A send-back that got no answer leaves the task as it was, so the lead may send it back again. Two send-backs of one
// task in the same message are checked in order: the first is taken, the second is refused.
static void test_send_back_failure_and_batch() {
    Scripted script;
    script.answers = {"First try.", "fail: no model", "Second try."};
    ToolContext ctx = scripted_context(script);
    CHECK(run_block("name: hand_off\nto: Ada\n---\nPart one", ctx).ok);
    const ToolResult failed = run_block("name: hand_off\nredo: 1\n---\nFix it", ctx);
    CHECK(!failed.ok && failed.text == "Ada could not answer: fail: no model");
    CHECK(ctx.handoff_log.size() == 1 && ctx.handoff_log[0].sent_back_as == 0);
    const ToolResult retry = run_block("name: hand_off\nredo: 1\n---\nFix it again", ctx);
    CHECK(retry.ok && retry.text == "Ada answered:\nSecond try.\nThis was task 2, round 2 of 3.");
    CHECK(ctx.handoff_log[0].sent_back_as == 2);

    // plan_hand_off and finish_hand_off, the two halves the turn engine uses to run a message's hand-offs together.
    Scripted other;
    ToolContext batch = scripted_context(other);
    CHECK(run_block("name: hand_off\nto: Ada\n---\nPart one", batch).ok);
    CHECK(run_block("name: hand_off\nto: Ben\n---\nPart two", batch).ok);
    const auto read = [](const std::string& block) {
        ToolCall call;
        std::string problem;
        CHECK(parse_tool_block(block, call, problem));
        return call;
    };
    batch.handoffs_pass_left = kHandoffsPerPass;  // a new message of the reply
    const int pass_left = batch.handoffs_pass_left;
    const HandoffPlan first = plan_hand_off(read("name: hand_off\nredo: 1\n---\nFix one"), batch);
    const HandoffPlan again = plan_hand_off(read("name: hand_off\nredo: 1\n---\nFix one, differently"), batch);
    const HandoffPlan fresh = plan_hand_off(read("name: hand_off\nto: Ben\n---\nPart three"), batch);
    CHECK(first.ready && first.name == "Ada" && first.request.redo_number == 1 && first.request.round == 2);
    CHECK(first.request.earlier_task == "Part one" && first.request.job == "Fix one");
    CHECK(!again.ready && again.refused.name == "hand_off" && !again.refused.ok &&
          again.refused.text == "Task 1 is already being sent back in this message.");
    CHECK(fresh.ready && fresh.name == "Ben" && fresh.request.redo_number == 0 && fresh.request.earlier_task.empty());
    CHECK(batch.handoffs_pass_left == pass_left - 2);  // the refused one spent nothing
    // Finished in block order, the answers are numbered in block order, whichever finished first.
    HandoffOutcome one;
    one.answered = true;
    one.answer = "Fixed one.";
    one.task_id = "t-fix";
    HandoffOutcome three;
    three.answered = true;
    three.answer = "Part three done.";
    three.task_id = "t-three";
    const ToolResult done_one = finish_hand_off(first, one, batch);
    const ToolResult done_three = finish_hand_off(fresh, three, batch);
    CHECK(done_one.text == "Ada answered:\nFixed one.\nThis was task 3, round 2 of 3.");
    CHECK(done_three.text == "Ben answered:\nPart three done.\nThis was task 4.");
    CHECK(batch.handoff_log.size() == 4 && batch.handoff_log[0].sent_back_as == 3);
    // The send-back's entry keeps the job's first task, the new task its own.
    CHECK(batch.handoff_log[2].task == "Part one" && batch.handoff_log[3].task == "Part three");
}

// A teammate's turn that throws is a task that could not be finished, not a tool that went wrong: the lead is told
// which teammate failed, the numbers keep no gap, and a send-back that was being made gives its task back, so the
// lead may send it again (the tool's own guard would have left it "taken" for good).
static void test_hand_off_that_throws() {
    int calls = 0;
    int throws_on = 2;
    ToolContext ctx;
    ctx.teammate_names = {"Ada", "Ben"};
    ctx.handoff = [&](const HandoffRequest&) -> HandoffOutcome {
        ++calls;
        if (calls == throws_on) throw std::runtime_error("the model went away");
        HandoffOutcome outcome;
        outcome.task_id = "task-" + std::to_string(calls);
        outcome.answered = true;
        outcome.answer = "Try " + std::to_string(calls) + ".";
        return outcome;
    };
    CHECK(run_block("name: hand_off\nto: Ada\n---\nPart one", ctx).ok);
    const int reply_left = ctx.handoffs_reply_left;

    // The send-back throws: the lead reads that Ada could not answer (not "the tool could not finish"), the try counts
    // as a hand-off made, the log keeps task 1 only, and task 1 is free to be sent back again.
    const ToolResult broke = run_block("name: hand_off\nredo: 1\n---\nFix it", ctx);
    CHECK(!broke.ok && broke.text == "Ada could not answer: The teammate could not finish this task.");
    CHECK(broke.label == "hand_off Ada, round 2" && broke.text.find("This was task") == std::string::npos);
    CHECK(ctx.handoff_log.size() == 1 && ctx.handoff_log[0].sent_back_as == 0);
    CHECK(calls == 2 && ctx.handoffs_reply_left == reply_left - 1);  // it reached a teammate, so it was counted
    const ToolResult again = run_block("name: hand_off\nredo: 1\n---\nFix it again", ctx);
    CHECK(again.ok && again.text == "Ada answered:\nTry 3.\nThis was task 2, round 2 of 3.");
    CHECK(ctx.handoff_log.size() == 2 && ctx.handoff_log[0].sent_back_as == 2 && ctx.handoff_log[1].round == 2);

    // A new task that throws gets no number, and the next answer is numbered as if it never happened. This is a new
    // message of the lead (the first one has made the three hand-offs a message may make).
    ctx.handoffs_pass_left = kHandoffsPerPass;
    throws_on = calls + 1;
    const ToolResult lost = run_block("name: hand_off\nto: Ben\n---\nPart two", ctx);
    CHECK(!lost.ok && lost.text == "Ben could not answer: The teammate could not finish this task.");
    CHECK(ctx.handoff_log.size() == 2);
    const ToolResult next = run_block("name: hand_off\nto: Ben\n---\nPart two, again", ctx);
    CHECK(next.ok && next.text == "Ben answered:\nTry 5.\nThis was task 3.");
    CHECK(ctx.handoff_log.size() == 3 && ctx.handoff_log[2].number == 3);
    CHECK(ctx.handoff_log[2].task == "Part two, again");
}

// The message a teammate gets for a send-back, the fields of its board record, and what the lead's prompt says.
static void test_send_back_texts() {
    // The teammate has no memory of its first try, so the message holds everything: the task, the answer, the fixes.
    CHECK(sendback_message("Lead", "Write the date.", "Old answer.", "Fix the date.", 2) ==
          "Lead sends your answer back (round 2 of 3).\n\nThe task was:\nWrite the date.\n\nYour earlier answer:\n"
          "Old answer.\n\nWhat needs to change:\nFix the date.\n\n"
          "Do the task again with these changes, then say what you made.");
    CHECK(sendback_message("Lead", "T", "A", "B", 3).find("(round 3 of 3)") != std::string::npos);
    // Each part is in the message once, in this order, so a teammate reads the task first and the fixes last.
    const std::string whole = sendback_message("Lead", "TASK-WORDS", "ANSWER-WORDS", "FIX-WORDS", 2);
    const size_t at_task = whole.find("TASK-WORDS");
    const size_t at_answer = whole.find("ANSWER-WORDS");
    const size_t at_fix = whole.find("FIX-WORDS");
    CHECK(at_task != std::string::npos && at_task < at_answer && at_answer < at_fix);
    CHECK(whole.find("TASK-WORDS", at_task + 1) == std::string::npos);
    CHECK(whole.find("FIX-WORDS", at_fix + 1) == std::string::npos);

    const Json first = new_task("t1", "bot", "Ada", "Write it", "2026-12-07T10:00:00Z");
    CHECK(first.find("round") == nullptr && first.find("redo_of") == nullptr);  // a first try carries neither field
    const Json second = new_task("t2", "bot", "Ada", "Make it shorter", "2026-12-07T10:05:00Z", 2, "t1");
    CHECK(second.at("round").integer() == 2 && second.get_str("redo_of") == "t1" && second.get_str("status") == "working");
    CHECK(second.get_str("text") == "Make it shorter" && second.at("tools").size() == 0);
    const Json explicit_one = new_task("t3", "bot", "Ada", "x", "2026-12-07T10:00:00Z", 1, "ignored");
    CHECK(explicit_one.find("round") == nullptr && explicit_one.find("redo_of") == nullptr);
    // The reply that handed the task off is kept, so taking that reply back takes the task too.
    CHECK(first.find("turn") == nullptr && second.find("turn") == nullptr);
    const Json handed = new_task("t4", "bot", "Ada", "x", "2026-12-07T10:00:00Z", 2, "t1", "reply-9");
    CHECK(handed.get_str("turn") == "reply-9" && handed.get_str("redo_of") == "t1");
    CHECK(handed.at("round").integer() == 2);
    CHECK(new_task("t5", "bot", "Ada", "x", "2026-12-07T10:00:00Z", 1, {}, "reply-9").get_str("turn") == "reply-9");

    const std::string block = team_block("Team", {TeamMember{"Ada", "Checks sums."}}, true);
    CHECK(block.find("worked on at the same time") != std::string::npos);
    CHECK(block.find("A part that builds on another goes in a later message.") != std::string::npos);
    CHECK(block.find("This was task 1.") != std::string::npos);
    CHECK(block.find("redo: and that number in place of to:") != std::string::npos);
    CHECK(block.find("at most 2 times") != std::string::npos);
    CHECK(kTaskRounds == kSendBacksPerTask + 1 && kSendBacksPerTask == 2);
}

// An unknown tool gets the tools its chat has. hand_off is among them only in a team chat, where it works.
static void test_unknown_tool_names() {
    ToolContext chat;
    chat.settings.enabled = true;
    const ToolResult plain = run_block("frobnicate", chat);
    CHECK(!plain.ok);
    CHECK(plain.text == "There is no tool called frobnicate. The tools are: notify, remind, clock, calc, dice, note, "
                        "write_file, read_file, list_files, run_tests, read_page, search_chats, read_chat.");
    HandoffRecord sent;
    ToolContext team = team_chat_context(sent);
    team.settings.enabled = true;
    const ToolResult in_team = run_block("frobnicate", team);
    CHECK(!in_team.ok);
    CHECK(in_team.text == "There is no tool called frobnicate. The tools are: notify, remind, clock, calc, dice, note, "
                          "write_file, read_file, list_files, run_tests, read_page, search_chats, read_chat, hand_off.");
    CHECK(sent.jobs.empty());
}

// A line cut for the board and the digest: one line, single spaces, cut to the limit in characters with "..." at the
// end (the dots count in the limit), and no dangling space before the dots.
static void test_short_line() {
    CHECK(short_line("", 160).empty());
    CHECK(short_line("  Make   the\nmap\t now  ", 160) == "Make the map now");
    CHECK(short_line(std::string(160, 'a'), 160) == std::string(160, 'a'));
    CHECK(short_line(std::string(161, 'a'), 160) == std::string(157, 'a') + "...");
    CHECK(short_line(repeat("\xC3\xA9", 160), 160) == repeat("\xC3\xA9", 160));  // characters, not bytes
    CHECK(short_line(repeat("\xC3\xA9", 161), 160) == repeat("\xC3\xA9", 157) + "...");
    CHECK(short_line("abcd efgh ijkl", 8) == "abcd...");  // the space before the dots is dropped
    CHECK(short_line("abcdefghij", 4) == "a...");
    CHECK(short_line("abcdefghij", 3) == "abc");  // no room for the dots
    CHECK(short_line("abcdefghij", 0).empty());
}

static void test_quiet_answer() {
    CHECK(quiet_answer({}) == "It sent no answer.");
    CHECK(quiet_answer({"quiet.txt"}) == "It wrote quiet.txt. It sent no other words.");
    CHECK(quiet_answer({"index.html", "style.css"}) == "It wrote index.html, style.css. It sent no other words.");
    CHECK(quiet_answer({"a", "b", "c", "d"}) == "It wrote a, b, c, d. It sent no other words.");
    CHECK(quiet_answer({"a", "b", "c", "d", "e"}) == "It wrote a, b, c, d and 1 more. It sent no other words.");
    CHECK(quiet_answer({"a", "b", "c", "d", "e", "f", "g"}) == "It wrote a, b, c, d and 3 more. It sent no other words.");
}

// A task record's id, only (the other fields do not matter to the list).
static Json record(const std::string& id, const std::string& status = "working") {
    Json task = new_task(id, "bot", "Ada", "Task " + id, "2026-12-05T10:00:00Z");
    task.set("status", status);
    return task;
}

static std::vector<std::string> ids_of(const Json& chat) {
    std::vector<std::string> out;
    for (const Json& item : chat.at("tasks").items()) out.push_back(item.get_str("id"));
    return out;
}

// The task records a team chat keeps: a new one is "working" with nothing yet, upsert replaces by id or adds (60 at
// most, the newest), remove takes some out, settle turns "working" into "stopped", and the list is read back tidily.
static void test_task_records() {
    const Json fresh = new_task("t1", "bot-id", "Ada", "Write the story", "2026-12-05T10:00:00Z");
    CHECK(fresh.get_str("id") == "t1" && fresh.get_str("to") == "bot-id" && fresh.get_str("name") == "Ada");
    CHECK(fresh.get_str("text") == "Write the story" && fresh.get_str("status") == "working");
    CHECK(fresh.get_str("created") == "2026-12-05T10:00:00Z" && fresh.get_str("note").empty());
    CHECK(fresh.at("tools").is_array() && fresh.at("tools").size() == 0);
    CHECK(fresh.at("files").is_array() && fresh.at("files").size() == 0);

    // Upsert: a chat with no tasks field gets one; the same id replaces the record, a new id goes on the end.
    Json chat = Json::object();
    upsert_task(chat, record("t1"));
    CHECK(ids_of(chat) == std::vector<std::string>{"t1"});
    upsert_task(chat, record("t2"));
    Json finished = record("t1", "done");
    finished.set("note", "Finished.");
    upsert_task(chat, finished);
    CHECK(ids_of(chat) == (std::vector<std::string>{"t1", "t2"}));
    CHECK(chat.at("tasks").items()[0].get_str("status") == "done" && chat.at("tasks").items()[0].get_str("note") == "Finished.");
    CHECK(chat.at("tasks").items()[1].get_str("status") == "working");
    // A tasks field that is not a list is replaced.
    Json odd = Json::object();
    odd.set("tasks", "oops");
    upsert_task(odd, record("t1"));
    CHECK(ids_of(odd) == std::vector<std::string>{"t1"});

    // Sixty at most: the oldest go first.
    Json many = Json::object();
    for (int i = 1; i <= 61; ++i) upsert_task(many, record("t" + std::to_string(i)));
    const std::vector<std::string> kept = ids_of(many);
    CHECK(kept.size() == 60 && kept.front() == "t2" && kept.back() == "t61");
    upsert_task(many, record("t2", "done"));  // a record that is kept can still be changed
    CHECK(ids_of(many).size() == 60 && many.at("tasks").items()[0].get_str("status") == "done");

    // Remove: the ids given go, the rest stay in order; nothing happens for ids that are not there.
    Json three = Json::object();
    for (const char* id : {"a", "b", "c"}) upsert_task(three, record(id));
    remove_tasks(three, {"b", "zzz"});
    CHECK(ids_of(three) == (std::vector<std::string>{"a", "c"}));
    remove_tasks(three, {});
    CHECK(ids_of(three) == (std::vector<std::string>{"a", "c"}));
    remove_tasks(three, {"a", "c"});
    CHECK(ids_of(three).empty());
    Json none = Json::object();
    remove_tasks(none, {"a"});  // no tasks field: nothing to do, and none is made
    CHECK(none.find("tasks") == nullptr);

    // Remove by reply: the records handed off in a reply that is taken back go, answered or not. A record with no
    // reply (an older chat) goes only by its own id, and a reply that handed nothing off takes nothing.
    Json replies = Json::object();
    for (const char* id : {"a", "b", "c", "d", "e"}) {
        Json made = record(id, id == std::string("b") ? "failed" : "done");
        if (id != std::string("d")) made.set("turn", id == std::string("e") ? "r2" : "r1");
        upsert_task(replies, made);
    }
    remove_tasks(replies, {}, {"nothing"});
    CHECK(ids_of(replies) == (std::vector<std::string>{"a", "b", "c", "d", "e"}));
    remove_tasks(replies, {"c"}, {"r2"});  // both ways at once
    CHECK(ids_of(replies) == (std::vector<std::string>{"a", "b", "d"}));
    remove_tasks(replies, {}, {"r1", ""});  // an empty reply id never matches a record that has no reply
    CHECK(ids_of(replies) == (std::vector<std::string>{"d"}));
    remove_tasks(replies, {}, {});
    CHECK(ids_of(replies) == (std::vector<std::string>{"d"}));

    // Settle: only "working" changes, to "stopped". The answer says whether anything changed.
    Json run = Json::object();
    upsert_task(run, record("w", "working"));
    upsert_task(run, record("d", "done"));
    upsert_task(run, record("f", "failed"));
    upsert_task(run, record("s", "stopped"));
    CHECK(settle_tasks(run));
    CHECK(run.at("tasks").items()[0].get_str("status") == "stopped" && run.at("tasks").items()[1].get_str("status") == "done");
    CHECK(run.at("tasks").items()[2].get_str("status") == "failed" && run.at("tasks").items()[3].get_str("status") == "stopped");
    CHECK(!settle_tasks(run));
    Json bare = Json::object();
    CHECK(!settle_tasks(bare) && bare.find("tasks") == nullptr);

    // Reading the list back: records with no id are skipped, files that are not text are skipped.
    Json saved = Json::object();
    Json list = Json::array();
    Json good = record("g", "done");
    Json files = Json::array();
    files.push("a.txt");
    files.push(Json(7));
    files.push("sub/b.txt");
    good.set("files", files);
    list.push(good);
    list.push(Json::object());  // no id
    list.push(Json("not an object"));
    saved.set("tasks", list);
    const std::vector<ProjectTask> read = project_tasks(saved);
    CHECK(read.size() == 1 && read[0].id == "g" && read[0].name == "Ada" && read[0].text == "Task g");
    CHECK(read[0].status == "done" && read[0].files == (std::vector<std::string>{"a.txt", "sub/b.txt"}));
    CHECK(project_tasks(Json::object()).empty());
}

// What the lead is told when teammates may use files, and what the lead's team block says about them.
static void test_project_lead_text() {
    const std::vector<TeamMember> mates = {TeamMember{"Ada", "Writes."}};
    const std::string plain = team_block("Crew", mates, false);
    CHECK(plain == team_block("Crew", mates));  // the default is the old text
    CHECK(plain.find("- A teammate answers once, with no tools. Its answer is kept in the team chat and comes back to "
                     "you in your next message. An answer over 4000 characters is cut.\n") != std::string::npos);
    CHECK(plain.find("project folder") == std::string::npos);
    const std::string project = team_block("Crew", mates, true);
    CHECK(project.find("- A teammate works on its task by itself and may write, read and list files in the project "
                       "folder. Its answer is kept in the team chat and comes back to you in your next message, with "
                       "the names of the files it wrote. An answer over 4000 characters is cut.\n") != std::string::npos);
    CHECK(project.find("answers once") == std::string::npos);
    // Everything else in the block is the same in both.
    const size_t cut_plain = plain.find("- A teammate answers once");
    const size_t cut_project = project.find("- A teammate works on its task");
    CHECK(cut_plain != std::string::npos && cut_plain == cut_project);
    CHECK(plain.substr(0, cut_plain) == project.substr(0, cut_project));
    CHECK(plain.substr(plain.find("- Write a teammate's name")) == project.substr(project.find("- Write a teammate's name")));

    const std::string lead = lead_project_block();
    CHECK(lead.rfind("The project folder: this chat has one folder, and the whole team shares it.", 0) == 0);
    CHECK(lead.find("Before your final answer, read the important files with read_file") != std::string::npos);
    CHECK(lead.find("A step that builds on a teammate's file goes in a later message, after that file exists.") != std::string::npos);
    CHECK(lead.find("In the final answer, tell the person what was made, the file names, and how to use it.") != std::string::npos);
}

static ProjectTask task_of(const std::string& name, const std::string& text, const std::string& status,
                           std::vector<std::string> files = {}) {
    ProjectTask task;
    task.id = "id-" + name;
    task.name = name;
    task.text = text;
    task.status = status;
    task.files = std::move(files);
    return task;
}

// The digest a teammate reads at the start of its task, to the word.
static void test_teammate_project_block() {
    const std::string top =
        "The project. Ada leads this team, and the team shares one folder. Everything you make goes in that folder, so "
        "your teammates can use it and the person can open it.\n";
    const std::string how =
        "\nHow to work in the folder:\n"
        "- Make each file with write_file: the path field, then --- and the whole file. Give the finished file, not a "
        "sketch, and do not paste the file into your answer.\n"
        "- Read what your teammates wrote with read_file before you build on it, and keep their file names and the "
        "things they promised.\n"
        "- Use plain file names such as index.html or story.txt. A file can be 200000 bytes, and the folder holds 60 "
        "files.\n"
        "- When your task is done, answer in a few lines: what you made, the file names, and what the next teammate "
        "needs to know.\n";
    // Nothing yet: no goal line, no list of tasks, an empty folder.
    CHECK(teammate_project_block("Ada", "", {}, {}) == top + how + "\nThe folder is empty so far.");
    CHECK(teammate_project_block("Ada", "   \n ", {}, {}) == top + how + "\nThe folder is empty so far.");

    // The person's words, tasks in every state, and files.
    const std::vector<ProjectTask> tasks = {
        task_of("Ben", "Write the questions in questions.txt", "done", {"questions.txt"}),
        task_of("Cy", "Draw the board", "failed"),
        task_of("Dee", "Add  sounds\nand music", "stopped"),
        task_of("Eve", "Test it", "working"),
        task_of("Fay", "Make the menu", "done", {"menu.html", "css/menu.css"}),
    };
    const std::vector<ProjectFile> files = {{"questions.txt", 120}, {"index.html", 2048}};
    const std::string full = teammate_project_block("Ada", "Make a quiz game", tasks, files);
    const std::string want =
        top + "The person asked: Make a quiz game\n" + how +
        "\nDone so far:\n"
        "- Ben (done): Write the questions in questions.txt Files: questions.txt.\n"
        "- Cy (could not finish): Draw the board\n"
        "- Dee (stopped): Add sounds and music\n"
        "- Eve (working): Test it\n"
        "- Fay (done): Make the menu Files: menu.html, css/menu.css.\n"
        "\nFiles in the folder now:\n"
        "- questions.txt (120 bytes)\n"
        "- index.html (2048 bytes)";
    CHECK(full == want);

    // The goal is cut at 600 characters, and a task's words at 160.
    const std::string long_goal(601, 'g');
    CHECK(teammate_project_block("Ada", long_goal, {}, {}).find("The person asked: " + std::string(597, 'g') + "...\n") !=
          std::string::npos);
    const std::string cut_task =
        teammate_project_block("Ada", "", {task_of("Ben", std::string(161, 'x'), "done")}, {});
    CHECK(cut_task.find("- Ben (done): " + std::string(157, 'x') + "...\n") != std::string::npos);

    // Only the newest 8 tasks are shown, in order.
    std::vector<ProjectTask> ten;
    for (int i = 1; i <= 10; ++i) ten.push_back(task_of("N" + std::to_string(i), "step", "done"));
    const std::string recent = teammate_project_block("Ada", "", ten, {});
    CHECK(recent.find("- N1 (") == std::string::npos && recent.find("- N2 (") == std::string::npos);
    const size_t at3 = recent.find("- N3 (done): step\n");
    const size_t at10 = recent.find("- N10 (done): step\n");
    CHECK(at3 != std::string::npos && at10 != std::string::npos && at3 < at10);

    // Forty files are listed, then "and N more". The list does not end with a line break.
    std::vector<ProjectFile> many;
    for (int i = 1; i <= 45; ++i) many.push_back({"f" + std::to_string(i) + ".txt", static_cast<uint64_t>(i)});
    const std::string listed = teammate_project_block("Ada", "", {}, many);
    CHECK(listed.find("- f40.txt (40 bytes)\n") != std::string::npos && listed.find("f41.txt") == std::string::npos);
    CHECK(listed.compare(listed.size() - 12, 12, "- and 5 more") == 0 && listed.back() != '\n');
}

// The line the hand-offs of one message go through: whichever teammate gets going first, the step is passed in the
// order of the places. Threads only record what they saw; the checks run here after they are joined.
static void test_place_line() {
    using namespace std::chrono_literals;
    {
        // Four teammates start together and the first one is the slowest to get going. The last place is asked first.
        PlaceLine line;
        std::mutex lock;
        std::vector<size_t> order;
        std::vector<std::thread> threads;
        for (const size_t place : std::vector<size_t>{3, 2, 1, 0}) {
            threads.emplace_back([&line, &lock, &order, place] {
                OwnPlace mine(line);
                if (place == 0) std::this_thread::sleep_for(250ms);
                line.wait_for(place);
                {
                    const std::lock_guard<std::mutex> guard(lock);
                    order.push_back(place);
                }
                mine.pass();
            });
        }
        for (std::thread& thread : threads) thread.join();
        CHECK((order == std::vector<size_t>{0, 1, 2, 3}));
        CHECK(line.passed() == 4);
    }
    {
        // Place 1 keeps waiting while place 0 has not passed, and goes on when place 0 gives up without a record.
        PlaceLine line;
        std::atomic<bool> through{false};
        std::thread second([&line, &through] {
            OwnPlace mine(line);
            line.wait_for(1);
            through = true;
        });
        std::this_thread::sleep_for(150ms);
        CHECK(!through.load());
        CHECK(line.passed() == 0);
        {
            OwnPlace first(line);  // it never calls pass(): leaving passes the place on
        }
        second.join();
        CHECK(through.load());
        CHECK(line.passed() == 2);
    }
    {
        // A place passes once, however often it is asked to, and leaving does not pass it again.
        PlaceLine line;
        {
            OwnPlace first(line);
            first.pass();
            first.pass();
            CHECK(line.passed() == 1);
        }
        CHECK(line.passed() == 1);
        // Place 2 is not let through by the one place that passed.
        std::atomic<bool> through{false};
        std::thread third([&line, &through] {
            line.wait_for(2);
            through = true;
        });
        std::this_thread::sleep_for(150ms);
        CHECK(!through.load());
        line.pass();
        third.join();
        CHECK(through.load());
    }
    {
        // Place 0 never waits, and a new message starts the count again.
        PlaceLine line;
        line.wait_for(0);
        line.pass();
        line.pass();
        CHECK(line.passed() == 2);
        line.reset();
        CHECK(line.passed() == 0);
        line.wait_for(0);
    }
}

void test_team() {
    const fs::path dir = fs::temp_directory_path() / ("aether-test-team-" + new_id());
    {
        Store store(dir / "rules");
        test_team_rules(store);
    }
    test_team_ids();
    test_team_store(dir / "store");
    test_team_texts();
    test_clip_answer();
    test_hand_off_in_team();
    test_hand_off_files_line();
    test_hand_off_numbers();
    test_send_back();
    test_send_back_refusals();
    test_send_back_failure_and_batch();
    test_hand_off_that_throws();
    test_send_back_texts();
    test_unknown_tool_names();
    test_short_line();
    test_quiet_answer();
    test_task_records();
    test_project_lead_text();
    test_teammate_project_block();
    test_place_line();
    std::error_code ec;
    fs::remove_all(dir, ec);
}
