// App-wide settings the server has to enforce, kept in settings.json in the data folder.
//
// That is what the bots' tools may do, and whether every bot answers through one Console agent. Looks and sounds are the page's own business and live in the page.
#pragma once

#include <filesystem>
#include <mutex>
#include <string>

#include "console.h"
#include "json.h"

namespace aether {

inline constexpr int kTestSecondsMin = 5;
inline constexpr int kTestSecondsMax = 600;
inline constexpr size_t kTestCommandChars = 300;

struct ToolSettings {
    bool enabled = true;        // bots may use tools at all
    bool files = true;          // ... and write, read and list files in the chat's workspace folder
    bool tests = false;         // ... and run the test command (off: that runs code a bot wrote, on this PC)
    std::string test_command;   // what "run the tests" means, like: python -m unittest
    int test_seconds = 60;      // a run longer than this is stopped
    bool notifications = true;  // desktop notifications (the app's own toast always shows)
    bool web = true;            // ... and open web pages (read_page): only addresses the bot was really shown (see web.h)
    bool history = true;        // ... and look back through its old chats (search_chats, read_chat; see history.h)
};

// For the page: {enabled, files, tests, testCommand, testSeconds, notifications, web, history}.
Json tool_settings_json(const ToolSettings& settings);

// Saved settings, tidied: wrong types fall back to the defaults, the command is cleaned, the time is kept in
// range, and the tests stay off without a command.
ToolSettings tool_settings_from_json(const Json& value);

// Applies the fields the page sent (any of them may be missing) to settings. False, with the reason, when a field is
// the wrong kind or out of range, or when the tests are switched on without a command; settings is not changed then.
bool apply_tool_settings(const Json& patch, ToolSettings& settings, std::string& problem);

// For the page: {allBots, agentId, environmentId, agentName}.
Json console_default_json(const ConsoleDefault& value);

// Saved settings, tidied: wrong types fall back to the defaults, the ids and name are cleaned, and "all bots" stays
// off unless both ids are acceptable.
ConsoleDefault console_default_from_json(const Json& value);

// Applies the fields the page sent (any of them may be missing). False, with the reason, when a field is the wrong
// kind or too long, or when "all bots" is switched on without a good agent and environment; value is not changed then.
bool apply_console_default(const Json& patch, ConsoleDefault& value, std::string& problem);

class Settings {
public:
    explicit Settings(std::filesystem::path file) : file_(std::move(file)) {}

    ToolSettings tools() const;
    // Validates, saves, and returns the new settings in result. False, with the reason, when the page's fields are
    // not acceptable (nothing is saved then).
    bool update_tools(const Json& patch, ToolSettings& result, std::string& problem);

    ConsoleDefault console_default() const;
    bool update_console_default(const Json& patch, ConsoleDefault& result, std::string& problem);

    // Whether a reply goes on with a model on this PC when Claude's usage limit is reached (see fallback.h). On, unless
    // the person turned it off. The patch is {"on": true or false}; false, with the reason, when it is anything else.
    bool limit_fallback() const;
    bool update_limit_fallback(const Json& patch, bool& result, std::string& problem);

private:
    std::filesystem::path file_;
    mutable std::mutex lock_;
};

}  // namespace aether
