// Tests for the app settings the server enforces: the tools switches, the test command and its time limit,
// the checks on what the page sends, and the settings file (its defaults, a damaged file, and a save that fails).
#include <filesystem>
#include <string>
#include <system_error>
#include <utility>

#include "check.h"
#include "json.h"
#include "settings.h"
#include "tests.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

namespace {

// {key: value}, the way the page sends a change.
Json patch_of(const char* key, Json value) {
    Json patch = Json::object();
    patch.set(key, std::move(value));
    return patch;
}

// The tools a saved file gives back when it holds only this one field.
ToolSettings saved_with(const char* key, Json value) {
    Json saved = Json::object();
    saved.set(key, std::move(value));
    return tool_settings_from_json(saved);
}

}  // namespace

void test_settings() {
    // ---- the defaults, and how they are shown to the page
    ToolSettings defaults;
    CHECK(defaults.enabled && defaults.files && defaults.notifications);
    CHECK(defaults.web);  // bots may open web pages unless the person turns it off
    CHECK(defaults.history);  // and look back through their old chats
    CHECK(!defaults.tests && defaults.test_command.empty());
    CHECK(defaults.test_seconds == 60);
    Json shown = tool_settings_json(defaults);
    CHECK(shown.keys().size() == 8);
    CHECK(shown.at("enabled").boolean() && shown.at("files").boolean() && shown.at("notifications").boolean());
    CHECK(shown.at("web").is_bool() && shown.at("web").boolean());
    CHECK(shown.at("history").is_bool() && shown.at("history").boolean());
    CHECK(!shown.at("tests").boolean() && shown.get_str("testCommand").empty());
    CHECK(shown.at("testSeconds").integer() == 60);
    CHECK(tool_settings_from_json(Json()).test_seconds == 60);  // not an object: the defaults

    // ---- what a saved file gives back
    Json wrong = Json::object();
    wrong.set("enabled", "no");
    wrong.set("files", 1);
    wrong.set("tests", "yes");
    wrong.set("notifications", Json());
    wrong.set("web", 0);
    wrong.set("history", "yes");
    wrong.set("testSeconds", "30");
    const ToolSettings fallback = tool_settings_from_json(wrong);
    CHECK(fallback.enabled && fallback.files && fallback.notifications);
    CHECK(fallback.web);  // not a true or a false: the default, on
    CHECK(fallback.history);
    CHECK(!fallback.tests && fallback.test_seconds == 60);
    CHECK(saved_with("testSeconds", Json(1)).test_seconds == 5);
    CHECK(saved_with("testSeconds", Json(9999)).test_seconds == 600);
    CHECK(saved_with("testSeconds", Json(120)).test_seconds == 120);
    CHECK(saved_with("testCommand", Json("  python -m unittest  ")).test_command == "python -m unittest");
    CHECK(saved_with("testCommand", Json(5)).test_command.empty());
    CHECK(!saved_with("web", Json(false)).web);  // a saved "off" is read back as off, not forgotten
    CHECK(saved_with("web", Json(true)).web);
    CHECK(!saved_with("history", Json(false)).history);  // saved "off" stays off
    CHECK(saved_with("history", Json(true)).history);
    CHECK(saved_with("history", Json(false)).web);  // and does not touch the other switches
    CHECK(!saved_with("tests", Json(true)).tests);  // no command, so no tests
    Json armed_saved = Json::object();
    armed_saved.set("tests", true);
    armed_saved.set("testCommand", "python -m unittest");
    const ToolSettings armed = tool_settings_from_json(armed_saved);
    CHECK(armed.tests && armed.test_command == "python -m unittest");

    // ---- a change from the page
    ToolSettings current;
    std::string problem;
    CHECK(!apply_tool_settings(Json(true), current, problem));
    CHECK(problem == "The settings must be sent as an object.");
    CHECK(!apply_tool_settings(Json::array(), current, problem));
    CHECK(!apply_tool_settings(patch_of("files", Json("no")), current, problem) && current.files);
    CHECK(problem.find("\"files\"") != std::string::npos);
    CHECK(apply_tool_settings(patch_of("notifications", Json(false)), current, problem) && !current.notifications);
    CHECK(apply_tool_settings(patch_of("enabled", Json(false)), current, problem) && !current.enabled);
    CHECK(apply_tool_settings(Json::object(), current, problem));  // nothing to change is fine
    CHECK(apply_tool_settings(patch_of("theme", Json("dark")), current, problem));  // a key this does not know

    // The web switch: a true or a false, nothing else.
    ToolSettings web_now;
    CHECK(apply_tool_settings(patch_of("web", Json(false)), web_now, problem) && !web_now.web);
    CHECK(web_now.enabled && web_now.files);  // the other switches stay as they were
    CHECK(apply_tool_settings(patch_of("web", Json(true)), web_now, problem) && web_now.web);
    CHECK(!apply_tool_settings(patch_of("web", Json("off")), web_now, problem) && web_now.web);
    CHECK(problem.find("\"web\"") != std::string::npos);
    CHECK(!apply_tool_settings(patch_of("web", Json(0)), web_now, problem) && web_now.web);

    // The history switch: a true or a false, nothing else.
    ToolSettings history_now;
    CHECK(apply_tool_settings(patch_of("history", Json(false)), history_now, problem) && !history_now.history);
    CHECK(history_now.enabled && history_now.files && history_now.web);  // the other switches stay as they were
    CHECK(apply_tool_settings(patch_of("history", Json(true)), history_now, problem) && history_now.history);
    CHECK(!apply_tool_settings(patch_of("history", Json("off")), history_now, problem) && history_now.history);
    CHECK(problem.find("\"history\"") != std::string::npos);
    CHECK(!apply_tool_settings(patch_of("history", Json(0)), history_now, problem) && history_now.history);

    // The time limit: a whole number of seconds from 5 to 600.
    ToolSettings timing;
    CHECK(!apply_tool_settings(patch_of("testSeconds", Json(4)), timing, problem) && timing.test_seconds == 60);
    CHECK(!apply_tool_settings(patch_of("testSeconds", Json(601)), timing, problem));
    CHECK(!apply_tool_settings(patch_of("testSeconds", Json(30.5)), timing, problem));
    CHECK(!apply_tool_settings(patch_of("testSeconds", Json("60")), timing, problem));
    CHECK(apply_tool_settings(patch_of("testSeconds", Json(5)), timing, problem) && timing.test_seconds == 5);
    CHECK(apply_tool_settings(patch_of("testSeconds", Json(600)), timing, problem) && timing.test_seconds == 600);

    // The command: text, at most 300 characters.
    ToolSettings command;
    CHECK(!apply_tool_settings(patch_of("testCommand", Json(5)), command, problem));
    CHECK(!apply_tool_settings(patch_of("testCommand", Json(std::string(301, 'x'))), command, problem));
    CHECK(apply_tool_settings(patch_of("testCommand", Json(std::string(300, 'x'))), command, problem));
    CHECK(command.test_command.size() == 300);

    // Tests need a command. Clearing the command turns them off with it.
    ToolSettings switching;
    CHECK(!apply_tool_settings(patch_of("tests", Json(true)), switching, problem));
    CHECK(problem == "Type the test command first, then switch the tests on.");
    CHECK(!switching.tests);
    Json both = Json::object();
    both.set("tests", true);
    both.set("testCommand", "python -m unittest");
    CHECK(apply_tool_settings(both, switching, problem) && switching.tests);
    CHECK(switching.test_command == "python -m unittest");
    CHECK(apply_tool_settings(patch_of("testCommand", Json("")), switching, problem));
    CHECK(!switching.tests && switching.test_command.empty());

    // Asking for the tests on while the command is cleared is refused, and nothing changes.
    ToolSettings clearing = armed;
    Json clear_and_on = Json::object();
    clear_and_on.set("tests", true);
    clear_and_on.set("testCommand", "");
    CHECK(!apply_tool_settings(clear_and_on, clearing, problem));
    CHECK(clearing.tests && clearing.test_command == "python -m unittest");

    // A refused patch changes nothing, not even the fields before the bad one.
    ToolSettings untouched;
    Json mixed = Json::object();
    mixed.set("enabled", false);
    mixed.set("testSeconds", 4);
    CHECK(!apply_tool_settings(mixed, untouched, problem));
    CHECK(untouched.enabled && untouched.test_seconds == 60);

    // ---- the settings file
    const fs::path dir = fs::temp_directory_path() / ("aether-test-" + new_id());
    {
        Settings settings(dir / "settings.json");
        CHECK(settings.tools().enabled && settings.tools().files);  // no file yet: the defaults
        ToolSettings result;
        CHECK(settings.update_tools(patch_of("files", Json(false)), result, problem));
        CHECK(!result.files && result.enabled);
        CHECK(!settings.tools().files);
        Settings again(dir / "settings.json");  // read back after a restart
        CHECK(!again.tools().files && again.tools().enabled);
    }
    {
        // The web switch is saved, read back after a restart, and can be switched on again.
        Settings settings(dir / "web-settings.json");
        ToolSettings result;
        CHECK(settings.update_tools(patch_of("web", Json(false)), result, problem));
        CHECK(!result.web && result.enabled && result.files);
        Settings again(dir / "web-settings.json");
        CHECK(!again.tools().web && again.tools().files);
        CHECK(again.update_tools(patch_of("web", Json(true)), result, problem) && result.web);
        Settings third(dir / "web-settings.json");
        CHECK(third.tools().web);
    }
    {
        // The history switch is saved, read back after a restart, and can be switched on again.
        Settings settings(dir / "history-settings.json");
        ToolSettings result;
        CHECK(settings.update_tools(patch_of("history", Json(false)), result, problem));
        CHECK(!result.history && result.enabled && result.files && result.web);
        Settings again(dir / "history-settings.json");
        CHECK(!again.tools().history && again.tools().web);
        CHECK(again.update_tools(patch_of("history", Json(true)), result, problem) && result.history);
        Settings third(dir / "history-settings.json");
        CHECK(third.tools().history);
    }
    {
        // Other keys in the file are kept when the tools change.
        write_file_atomic(dir / "settings.json", R"JSON({"theme":"dark","tools":{"enabled":true}})JSON");
        Settings settings(dir / "settings.json");
        ToolSettings result;
        CHECK(settings.update_tools(patch_of("notifications", Json(false)), result, problem));
        std::string text;
        Json file;
        CHECK(read_file(dir / "settings.json", text) && Json::parse(text, file));
        CHECK(file.get_str("theme") == "dark");
        CHECK(file.at("tools").at("enabled").boolean() && !file.at("tools").at("notifications").boolean());
    }
    {
        // A damaged file gives the defaults, and a change saves a good one in its place.
        write_file_atomic(dir / "settings.json", "{oops");
        Settings settings(dir / "settings.json");
        CHECK(settings.tools().files && settings.tools().enabled);
        ToolSettings result;
        CHECK(settings.update_tools(patch_of("files", Json(false)), result, problem));
        CHECK(!settings.tools().files);
    }
    {
        // The save fails (a file is in the way of the folder): the page gets the reason, and nothing changes.
        write_file_atomic(dir / "blocker", "not a folder");
        Settings blocked(dir / "blocker" / "settings.json");
        ToolSettings result;
        CHECK(!blocked.update_tools(patch_of("files", Json(false)), result, problem));
        CHECK(problem == "The settings could not be saved on this PC.");
        CHECK(result.files);
        CHECK(blocked.tools().files);
    }
    std::error_code ec;
    fs::remove_all(dir, ec);
    // ---- the Console agent that answers every bot
    {
        const ConsoleDefault none;
        CHECK(!none.all_bots && none.agent_id.empty());
        CHECK(console_default_json(none).keys().size() == 4);
        CHECK(!console_default_from_json(Json()).all_bots);
        auto good = [](bool on) {
            Json patch = Json::object();
            patch.set("allBots", on);
            patch.set("agentId", "agent_abc");
            patch.set("environmentId", "env_abc");
            patch.set("agentName", "  Lightning  ");
            return patch;
        };
        ConsoleDefault value;
        std::string refusal;
        CHECK(apply_console_default(good(true), value, refusal));
        CHECK(value.all_bots && value.agent_id == "agent_abc" && value.environment_id == "env_abc");
        CHECK(value.agent_name == "Lightning");  // cleaned
        // switching on without an agent or an environment is refused, and nothing changes
        ConsoleDefault before = value;
        CHECK(!apply_console_default(patch_of("agentId", Json("")), value, refusal));
        CHECK(refusal == "Choose an agent first.");
        CHECK(value.agent_id == before.agent_id);
        CHECK(!apply_console_default(patch_of("environmentId", Json("env bad")), value, refusal));
        CHECK(refusal == "An environment id starts with env_, then letters, digits, - or _ (up to 100 of them).");
        CHECK(!apply_console_default(patch_of("agentId", Json("env_abc")), value, refusal));
        CHECK(refusal == "An agent id starts with agent_, then letters, digits, - or _ (up to 100 of them).");
        // wrong kinds and long values
        CHECK(!apply_console_default(patch_of("allBots", Json("yes")), value, refusal));
        CHECK(refusal == "The \"allBots\" setting must be on or off.");
        CHECK(!apply_console_default(patch_of("agentName", Json(5)), value, refusal));
        CHECK(refusal == "The \"agentName\" setting must be text.");
        CHECK(!apply_console_default(patch_of("agentName", Json(std::string(61, 'n'))), value, refusal));
        CHECK(refusal == "That agent name is too long.");
        CHECK(apply_console_default(patch_of("agentName", Json(std::string(60, 'n'))), value, refusal));
        CHECK(!apply_console_default(patch_of("agentId", Json("agent_" + std::string(115, 'a'))), value, refusal));
        CHECK(refusal == "That id is too long.");
        CHECK(!apply_console_default(Json(5), value, refusal));
        // switching off keeps the ids, and ids may be saved while it is off
        CHECK(apply_console_default(patch_of("allBots", Json(false)), value, refusal));
        CHECK(!value.all_bots && value.agent_id == "agent_abc");
        CHECK(apply_console_default(patch_of("agentId", Json("anything")), value, refusal));  // not switched on: kept as typed
        CHECK(!apply_console_default(patch_of("allBots", Json(true)), value, refusal));
        // a saved file with "on" but bad ids comes back switched off
        Json bad = console_default_json(value);
        bad.set("allBots", true);
        CHECK(!console_default_from_json(bad).all_bots);

        // the file: saved, read back after a restart, and a bad file gives the defaults
        const fs::path settings_dir = fs::temp_directory_path() / ("aether-test-" + new_id());
        {
            Settings settings(settings_dir / "settings.json");
            CHECK(!settings.console_default().all_bots);
            ConsoleDefault result;
            CHECK(settings.update_console_default(good(true), result, refusal));
            CHECK(result.all_bots && result.agent_id == "agent_abc");
            ToolSettings tool_result;
            CHECK(settings.update_tools(patch_of("files", Json(false)), tool_result, refusal));  // the two share the file
            Settings again(settings_dir / "settings.json");
            CHECK(again.console_default().all_bots && again.console_default().environment_id == "env_abc");
            CHECK(!again.tools().files);
            CHECK(!again.update_console_default(patch_of("agentId", Json("")), result, refusal));
            CHECK(again.console_default().agent_id == "agent_abc");  // refused: nothing saved
        }
        write_file_atomic(settings_dir / "settings.json", "{not json");
        CHECK(!Settings(settings_dir / "settings.json").console_default().all_bots);
        std::error_code gone;
        fs::remove_all(settings_dir, gone);
    }
}
