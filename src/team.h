// Teams: a lead bot and 1 to 4 teammates. The person writes to the lead. The lead hands a part of the job to a
// teammate with a hand_off tool block. The teammate answers once, with no tools and no work timer, and its answer is
// saved in the team chat. The lead reads the answer in its next message and writes the final answer for the person.
//
// The rules and the texts the team uses are here, so the store, the routes, the turn engine and the tests agree.
#pragma once

#include <cstddef>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

// The lead hands off at most kHandoffsPerPass tasks in one of its messages, and at most kHandoffsPerTurn in the whole
// reply. The second limit stops a lead that keeps handing off over several messages.
inline constexpr int kHandoffsPerPass = 3;
inline constexpr int kHandoffsPerTurn = 6;
inline constexpr size_t kHandoffTaskChars = 2000;    // a longer task is refused, so one request stays small
inline constexpr size_t kHandoffAnswerChars = 4000;  // a longer answer is cut, so one teammate cannot fill the chat

// A team's id: "team_" and 12 lowercase hex digits. A team chat keeps the id in its "team" field.
bool is_team_id(std::string_view id);
std::string new_team_id();  // a new id, made from new_id() the same way the other ids are

// What is wrong with a team's name and its bots (the lead first), worded for the person. Empty when all is well.
// roster is the bots the store keeps: every team bot must be in it, and none may have its Console agent switched on.
std::string team_problem(std::string_view name, const Json& bots, const Json& roster);

// An answer as the lead is given it: the first kHandoffAnswerChars characters, then " [cut]" when it was longer.
std::string clip_answer(std::string_view answer);

// A teammate as the lead's system prompt lists it: its name, and its own instructions (only their first line is shown).
struct TeamMember {
    std::string name;
    std::string instructions;
};

// The part of the lead's system prompt about the team: the team name, each teammate, the exact hand_off block, the
// limits, and the line that says the lead writes the final answer itself.
std::string team_block(std::string_view team_name, const std::vector<TeamMember>& teammates);

// The line added to a teammate's system prompt, after its own instructions.
std::string teammate_line(std::string_view lead_name, std::string_view team_name);

// The one message a teammate is asked: the lead's task, under the lead's name.
std::string handoff_message(std::string_view lead_name, std::string_view task);

}  // namespace aether
