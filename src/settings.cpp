#include "settings.h"

#include <exception>
#include <utility>

#include "config.h"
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
    out.set("web", settings.web);
    out.set("history", settings.history);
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
    settings.web = flag("web", settings.web);
    settings.history = flag("history", settings.history);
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
        {"web", &next.web},
        {"history", &next.history},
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

Json console_default_json(const ConsoleDefault& value) {
    Json out = Json::object();
    out.set("allBots", value.all_bots);
    out.set("agentId", value.agent_id);
    out.set("environmentId", value.environment_id);
    out.set("agentName", value.agent_name);
    return out;
}

ConsoleDefault console_default_from_json(const Json& value) {
    ConsoleDefault out;
    if (!value.is_object()) return out;
    out.agent_id = clean_line(value.get_str("agentId"), config::kConsoleIdChars);
    out.environment_id = clean_line(value.get_str("environmentId"), config::kConsoleIdChars);
    out.agent_name = clean_line(value.get_str("agentName"), config::kAgentNameChars);
    std::string problem;
    out.all_bots = value.at("allBots").boolean() && valid_console_ids(out.agent_id, out.environment_id, problem);
    return out;
}

bool apply_console_default(const Json& patch, ConsoleDefault& value, std::string& problem) {
    if (!patch.is_object()) {
        problem = "The settings must be an object.";
        return false;
    }
    ConsoleDefault next = value;
    if (const Json* v = patch.find("allBots")) {
        if (!v->is_bool()) {
            problem = "The \"allBots\" setting must be on or off.";
            return false;
        }
        next.all_bots = v->boolean();
    }
    const std::pair<const char*, std::string*> texts[] = {
        {"agentId", &next.agent_id}, {"environmentId", &next.environment_id}, {"agentName", &next.agent_name}};
    for (const auto& [key, field] : texts) {
        const Json* v = patch.find(key);
        if (!v) continue;
        if (!v->is_string()) {
            problem = std::string("The \"") + key + "\" setting must be text.";
            return false;
        }
        const bool name = std::string(key) == "agentName";
        const size_t limit = name ? config::kAgentNameChars : config::kConsoleIdChars;
        if (utf8_count(collapse_spaces(v->str())) > limit) {
            problem = name ? "That agent name is too long." : "That id is too long.";
            return false;
        }
        *field = clean_line(v->str(), limit);
    }
    if (next.all_bots && !valid_console_ids(next.agent_id, next.environment_id, problem)) return false;
    problem.clear();
    value = next;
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

ConsoleDefault Settings::console_default() const {
    std::lock_guard<std::mutex> guard(lock_);
    std::string text;
    Json file;
    if (!read_file(file_, text) || !Json::parse(text, file)) return ConsoleDefault();
    return console_default_from_json(file.at("console"));
}

bool Settings::update_console_default(const Json& patch, ConsoleDefault& result, std::string& problem) {
    std::lock_guard<std::mutex> guard(lock_);
    std::string text;
    Json file;
    if (!read_file(file_, text) || !Json::parse(text, file) || !file.is_object()) file = Json::object();
    ConsoleDefault value = console_default_from_json(file.at("console"));
    if (!apply_console_default(patch, value, problem)) return false;
    file.set("console", console_default_json(value));
    try {
        write_file_atomic(file_, file.dump());
    } catch (const std::exception&) {
        problem = "The settings could not be saved on this PC.";
        return false;
    }
    result = value;
    return true;
}

bool Settings::limit_fallback() const {
    std::lock_guard<std::mutex> guard(lock_);
    std::string text;
    Json file;
    if (!read_file(file_, text) || !Json::parse(text, file)) return true;
    const Json& on = file.at("limitFallback");
    return on.is_bool() ? on.boolean() : true;
}

bool Settings::update_limit_fallback(const Json& patch, bool& result, std::string& problem) {
    const Json* on = patch.is_object() ? patch.find("on") : nullptr;
    if (!on || !on->is_bool()) {
        problem = "Say whether to carry on with a model on this PC (\"on\": true or false).";
        return false;
    }
    std::lock_guard<std::mutex> guard(lock_);
    std::string text;
    Json file;
    if (!read_file(file_, text) || !Json::parse(text, file) || !file.is_object()) file = Json::object();
    file.set("limitFallback", on->boolean());
    try {
        write_file_atomic(file_, file.dump());
    } catch (const std::exception&) {
        problem = "The settings could not be saved on this PC.";
        return false;
    }
    result = on->boolean();
    return true;
}

}  // namespace aether
