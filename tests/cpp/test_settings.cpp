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
    CHECK(!defaults.tests && defaults.test_command.empty());
    CHECK(defaults.test_seconds == 60);
    Json shown = tool_settings_json(defaults);
    CHECK(shown.keys().size() == 6);
    CHECK(shown.at("enabled").boolean() && shown.at("files").boolean() && shown.at("notifications").boolean());
    CHECK(!shown.at("tests").boolean() && shown.get_str("testCommand").empty());
    CHECK(shown.at("testSeconds").integer() == 60);
    CHECK(tool_settings_from_json(Json()).test_seconds == 60);  // not an object: the defaults

    // ---- what a saved file gives back
    Json wrong = Json::object();
    wrong.set("enabled", "no");
    wrong.set("files", 1);
    wrong.set("tests", "yes");
    wrong.set("notifications", Json());
    wrong.set("testSeconds", "30");
    const ToolSettings fallback = tool_settings_from_json(wrong);
    CHECK(fallback.enabled && fallback.files && fallback.notifications);
    CHECK(!fallback.tests && fallback.test_seconds == 60);
    CHECK(saved_with("testSeconds", Json(1)).test_seconds == 5);
    CHECK(saved_with("testSeconds", Json(9999)).test_seconds == 600);
    CHECK(saved_with("testSeconds", Json(120)).test_seconds == 120);
    CHECK(saved_with("testCommand", Json("  python -m unittest  ")).test_command == "python -m unittest");
    CHECK(saved_with("testCommand", Json(5)).test_command.empty());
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
}
