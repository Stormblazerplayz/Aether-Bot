// Tests for teams: the rules a team's name and bots must keep (and the exact Console refusal), the team ids, the teams
// file in the data folder (create, reload, change, delete with its team chats), the chats a team owns, the words the
// lead and a teammate are given, the cut of a long answer, and the hand_off tool's checks in a team chat.
#include <filesystem>
#include <optional>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

#include "check.h"
#include "config.h"
#include "json.h"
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
    ctx.handoff = [&record](size_t teammate, const std::string& job) {
        record.jobs.emplace_back(teammate, job);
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
}

// The words the lead and a teammate are given. A teammate's notes show their first line only, or "no notes" when the
// teammate has none.
static void test_team_texts() {
    CHECK(teammate_line("Lead", "Team") ==
          "You answer for Lead in the team Team. Give your part of the work only, in plain words.");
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
    CHECK(ben.ok && ben.text == "Ben answered:\nDone.");
    CHECK(sent.jobs.size() == 1 && sent.jobs[0].first == 1 && sent.jobs[0].second == "Check the dates");

    // A task of 2000 characters goes out whole.
    HandoffRecord longest;
    ToolContext longest_ctx = team_chat_context(longest);
    const std::string task_2000(2000, 'a');
    const ToolResult at_limit = run_block("name: hand_off\nto: Ada\n---\n" + task_2000, longest_ctx);
    CHECK(at_limit.ok && at_limit.text == "Ada answered:\nDone.");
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

// An unknown tool gets the tools its chat has. hand_off is among them only in a team chat, where it works.
static void test_unknown_tool_names() {
    ToolContext chat;
    chat.settings.enabled = true;
    const ToolResult plain = run_block("frobnicate", chat);
    CHECK(!plain.ok);
    CHECK(plain.text == "There is no tool called frobnicate. The tools are: notify, remind, clock, calc, dice, note, "
                        "write_file, read_file, list_files, run_tests.");
    HandoffRecord sent;
    ToolContext team = team_chat_context(sent);
    team.settings.enabled = true;
    const ToolResult in_team = run_block("frobnicate", team);
    CHECK(!in_team.ok);
    CHECK(in_team.text == "There is no tool called frobnicate. The tools are: notify, remind, clock, calc, dice, note, "
                          "write_file, read_file, list_files, run_tests, hand_off.");
    CHECK(sent.jobs.empty());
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
    test_unknown_tool_names();
    std::error_code ec;
    fs::remove_all(dir, ec);
}
