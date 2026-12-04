#include "team.h"

#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "config.h"
#include "util.h"

namespace aether {

namespace {

constexpr std::string_view kTeamIdPrefix = "team_";
constexpr size_t kTeamIdDigits = 12;

// The first line of a bot's own instructions, trimmed. The lead sees it as a short description of the teammate.
std::string first_line(std::string_view instructions) {
    const std::string text = trim(instructions);
    const size_t end = text.find('\n');
    const std::string_view whole(text);
    const std::string_view head = end == std::string::npos ? whole : whole.substr(0, end);
    const std::string line = trim(head);
    return line.empty() ? std::string("no notes") : line;
}

// The name a team knows a bot by: trimmed, with ASCII capitals in lower case. hand_off matches names the same way, so
// two bots whose names give the same key would be one name to the lead. Other letters keep their case.
std::string team_name_key(std::string_view name) {
    std::string key = trim(name);
    for (char& c : key) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return key;
}

}  // namespace

bool is_team_id(std::string_view id) {
    if (id.size() != kTeamIdPrefix.size() + kTeamIdDigits || id.substr(0, kTeamIdPrefix.size()) != kTeamIdPrefix) {
        return false;
    }
    for (char c : id.substr(kTeamIdPrefix.size())) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

std::string new_team_id() { return std::string(kTeamIdPrefix) + new_id().substr(0, kTeamIdDigits); }

std::string team_problem(std::string_view name, const Json& bots, const Json& roster) {
    const std::string clean = trim(name);
    if (clean.empty()) return "Give the team a name.";
    // A tab or a line break would break the rail and the header, so the name is refused rather than cleaned up.
    for (char c : clean) {
        const unsigned char byte = static_cast<unsigned char>(c);
        if (byte < 0x20 || byte == 0x7F) return "The team name cannot contain control characters. Remove them.";
    }
    if (utf8_count(clean) > config::kMaxTeamNameChars) {
        return "The team name can be at most " + std::to_string(config::kMaxTeamNameChars) + " characters. Shorten it.";
    }
    if (!bots.is_array() || bots.size() < config::kMinTeamBots || bots.size() > config::kMaxTeamBots) {
        return "A team needs " + std::to_string(config::kMinTeamBots) + " to " +
               std::to_string(config::kMaxTeamBots) + " bots: the lead and 1 to " +
               std::to_string(config::kMaxTeamBots - 1) + " teammates.";
    }
    std::set<std::string> seen;   // a bot may appear once, so a second copy is refused
    std::set<std::string> names;  // two bots with one name (in any ASCII letter case) cannot share a team
    for (const Json& id : bots.items()) {
        const Json* bot = nullptr;
        if (id.is_string()) {
            for (const Json& entry : roster.items()) {
                if (entry.get_str("id") == id.str()) {
                    bot = &entry;
                    break;
                }
            }
        }
        if (!bot) return "That bot no longer exists. Pick the bots again.";
        if (!seen.insert(id.str()).second) return "Each bot can be in the team only once. Pick each bot once.";
        // A bot that answers through the Console keeps its own session, which a team cannot share.
        if (bot->at("consoleAgent").at("on").boolean()) {
            return bot->get_str("name") +
                   " answers through a Console agent, which cannot join a team. Turn that off first.";
        }
        // The lead and the teammates are told apart by name, so a name may be used once in a team.
        const std::string bot_name = bot->get_str("name");
        if (!names.insert(team_name_key(bot_name)).second) {
            return "Two bots in the team have the same name: " + bot_name + ". Rename one of them first.";
        }
    }
    return {};
}

std::string clip_answer(std::string_view answer) {
    if (utf8_count(answer) <= kHandoffAnswerChars) return std::string(answer);
    return utf8_prefix(answer, kHandoffAnswerChars) + " [cut]";
}

std::string team_block(std::string_view team_name, const std::vector<TeamMember>& teammates) {
    std::string out = "The team is \"" + std::string(team_name) + "\". You lead it. Your teammates are:\n";
    for (const TeamMember& mate : teammates) {
        out += "- " + mate.name + ": " + first_line(mate.instructions) + "\n";
    }
    // The example names the first teammate, so the block shows the exact shape with a real name in it.
    const std::string example = teammates.empty() ? std::string("a teammate") : teammates.front().name;
    out += "\nTo give a teammate part of the job, write a block like this. The to: line names the teammate. The task "
           "goes after the --- line.\n\n";
    out += "<tool>\n";
    out += "name: hand_off\n";
    out += "to: " + example + "\n";
    out += "---\n";
    out += "The task, in full.\n";
    out += "</tool>\n\n";
    out += "The limits:\n";
    out += "- At most " + std::to_string(kHandoffsPerPass) + " tasks in one message, and at most " +
           std::to_string(kHandoffsPerTurn) + " in one reply.\n";
    out += "- A task is at most " + std::to_string(kHandoffTaskChars) + " characters.\n";
    out += "- A teammate answers once, with no tools. Its answer is kept in the team chat and comes back to you in "
           "your next message. An answer over " +
           std::to_string(kHandoffAnswerChars) + " characters is cut.\n";
    out += "- Write a teammate's name exactly as it is listed above.\n\n";
    out += "When the team's work is done, write the final answer for the person in your own words.";
    return out;
}

std::string teammate_line(std::string_view lead_name, std::string_view team_name) {
    return "You answer for " + std::string(lead_name) + " in the team " + std::string(team_name) +
           ". Give your part of the work only, in plain words.";
}

std::string handoff_message(std::string_view lead_name, std::string_view task) {
    return std::string(lead_name) + " hands you this task:\n\n" + std::string(task);
}

}  // namespace aether
