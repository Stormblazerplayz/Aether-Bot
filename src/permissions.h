// The default permission for an outside tool (a connector such as mail or a calendar) and for Aether's own thread actions.
// Pure: no files and no clock. The stricter setting, "ask me first for everything", arrives as ask_first.
//
// The rule: reversible things run without a question. Things that delete data, spend money, install software or switch
// off security ask. For connector tools the server's own hints decide: a tool it marks read-only, or not destructive,
// runs; a destructive tool, or one with no hint, asks. Nothing is assumed reversible without a hint.
#pragma once

#include <string>

namespace aether::permissions {

// What the server says about a connector tool's effects. No hint is "unknown", and unknown asks.
enum class Hint { unknown, not_destructive, destructive };

// "allow" or "ask" for a connector tool that has no saved choice.
std::string connector_default(bool read_only, Hint hint, bool ask_first);

// "allow" or "ask" for a thread action: create, model and message run; delete asks. Any other name asks.
std::string thread_default(const std::string& action, bool ask_first);

}  // namespace aether::permissions
