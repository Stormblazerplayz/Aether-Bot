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

// What a shell command does that needs the person's yes before it runs: "installs software" or "changes a security
// setting". Empty when it does neither. Only the text is read. It errs toward asking: a phrase such as "pip install"
// counts even when the command only prints it.
std::string command_needs_yes(const std::string& command);

// What run_command answers instead of running the command: empty when it may run now (it needs no yes, or confirmed is
// true, which the model sets only after the person has said yes). Otherwise a message for the model saying what to do.
std::string command_refusal(const std::string& command, bool confirmed);

}  // namespace aether::permissions
