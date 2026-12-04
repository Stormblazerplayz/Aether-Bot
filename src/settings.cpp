#include "settings.h"

#include <exception>
#include <utility>

#include "messages.h"
#include "util.h"

namespace aether {

namespace {

// One line, printable characters only. Empty if nothing is left.
std::string clean_command(const Json& value) {
    if (!value.is_string()) return {};
    return clean_line(value.str(), kTestCommandChars);
}

int clamp_seconds(long long seconds) {
    if (seconds < kTestSecondsMin) return kTestSecondsMin;
    if (seconds > kTestSecondsMax) return kTestSecondsMax;
    return static_cast<int>(seconds);
}

}  // namespace

Json tool_settings_json(const ToolSettings& settings) {
    Json out = Json::object();
    out.set("enabled", settings.enabled);
    out.set("files", settings.files);
    out.set("tests", settings.tests);
    out.set("testCommand", settings.test_command);
    out.set("testSeconds", settings.test_seconds);
    out.set("notifications", settings.notifications);
    return out;
}

ToolSettings tool_settings_from_json(const Json& value) {
    ToolSettings settings;
    if (!value.is_object()) return settings;
    const auto flag = [&](const char* key, bool fallback) {
        const Json& v = value.at(key);
        return v.is_bool() ? v.boolean() : fallback;
    };
    settings.enabled = flag("enabled", settings.enabled);
    settings.files = flag("files", settings.files);
    settings.tests = flag("tests", settings.tests);
    settings.notifications = flag("notifications", settings.notifications);
    settings.test_command = clean_command(value.at("testCommand"));
    const Json& seconds = value.at("testSeconds");
    if (seconds.is_number()) settings.test_seconds = clamp_seconds(seconds.integer(settings.test_seconds));
    if (settings.test_command.empty()) settings.tests = false;
    return settings;
}

bool apply_tool_settings(const Json& patch, ToolSettings& settings, std::string& problem) {
    if (!patch.is_object()) {
        problem = "The settings must be sent as an object.";
        return false;
    }
    ToolSettings next = settings;
    const std::pair<const char*, bool*> switches[] = {
        {"enabled", &next.enabled},
        {"files", &next.files},
        {"tests", &next.tests},
        {"notifications", &next.notifications},
    };
    for (const auto& [key, field] : switches) {
        const Json* v = patch.find(key);
        if (!v) continue;
        if (!v->is_bool()) {
            problem = std::string("The \"") + key + "\" setting must be on or off.";
            return false;
        }
        *field = v->boolean();
    }
    if (const Json* v = patch.find("testCommand")) {
        if (!v->is_string()) {
            problem = "The test command must be text.";
            return false;
        }
        if (utf8_count(collapse_spaces(v->str())) > kTestCommandChars) {
            problem = "That test command is too long.";
            return false;
        }
        next.test_command = clean_command(*v);
    }
    if (const Json* v = patch.find("testSeconds")) {
        const std::string written = v->dump();
        if (!v->is_number() || written.find_first_of(".eE") != std::string::npos || v->integer() < kTestSecondsMin ||
            v->integer() > kTestSecondsMax) {
            problem = "The time limit must be from " + std::to_string(kTestSecondsMin) + " to " +
                      std::to_string(kTestSecondsMax) + " seconds.";
            return false;
        }
        next.test_seconds = static_cast<int>(v->integer());
    }
    if (next.tests && next.test_command.empty()) {
        // Asked to switch the tests on with no command: refused. Clearing the command turns them off with it.
        if (patch.at("tests").boolean()) {
            problem = "Type the test command first, then switch the tests on.";
            return false;
        }
        next.tests = false;
    }
    settings = next;
    return true;
}

ToolSettings Settings::tools() const {
    std::lock_guard<std::mutex> guard(lock_);
    std::string text;
    Json file;
    if (!read_file(file_, text) || !Json::parse(text, file)) return ToolSettings();
    return tool_settings_from_json(file.at("tools"));
}

bool Settings::update_tools(const Json& patch, ToolSettings& result, std::string& problem) {
    std::lock_guard<std::mutex> guard(lock_);
    std::string text;
    Json file;
    if (!read_file(file_, text) || !Json::parse(text, file) || !file.is_object()) file = Json::object();
    ToolSettings settings = tool_settings_from_json(file.at("tools"));
    if (!apply_tool_settings(patch, settings, problem)) return false;
    file.set("tools", tool_settings_json(settings));
    try {
        write_file_atomic(file_, file.dump());
    } catch (const std::exception&) {
        problem = "The settings could not be saved on this PC.";
        return false;
    }
    result = settings;
    return true;
}

}  // namespace aether
