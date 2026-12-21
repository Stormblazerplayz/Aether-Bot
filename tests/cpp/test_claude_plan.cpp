// Tests for the Claude plan route: the model ids, the prompt sent to Claude Code, the arguments
// and command line for it, the lines it prints and the errors shown. Pure functions only: no
// process is started and no sign-in is needed.
#include <cstdio>
#include <string>
#include <vector>

#include "claude_plan.h"
#include "config.h"
#include "json.h"

using namespace aether;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static Json parse(const std::string& text) {
    Json j;
    if (!Json::parse(text, j)) std::printf("bad test JSON: %s\n", text.c_str());
    return j;
}

int main() {
    // ---- model ids ----
    CHECK(config::is_plan_model_id("claude-plan:claude-sonnet-5-5"));
    CHECK(config::is_plan_model_id("claude-plan:claude-fable-5-2"));
    CHECK(!config::is_plan_model_id("claude-plan:claude-foo"));
    CHECK(!config::is_plan_model_id("claude-plan:"));
    CHECK(!config::is_plan_model_id("claude-sonnet-5-5"));
    CHECK(!config::is_plan_model_id("local:gguf:a.gguf"));
    CHECK(config::is_model("claude-plan:claude-haiku-5-5"));
    CHECK(!config::is_local_model_id("claude-plan:claude-haiku-5-5"));

    // ---- prompt ----
    {
        Json request = parse(
            "{\"system\":\"Be kind.\",\"messages\":["
            "{\"role\":\"user\",\"content\":\"Hi\"},"
            "{\"role\":\"assistant\",\"content\":\"Hello!\"},"
            "{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"Name a fruit\"}]}]}");
        claude_plan::Prompt p;
        std::string error;
        CHECK(claude_plan::build_prompt(request, p, error));
        CHECK(p.system == "Be kind.");
        CHECK(p.transcript ==
              "User: Hi\n\nAssistant: Hello!\n\nUser: Name a fruit\n\n"
              "Write only the next Assistant reply, to the last User message. Do not write any User lines.");
    }
    {
        // An image in an older turn is named, and the request still goes.
        Json request = parse(
            "{\"messages\":["
            "{\"role\":\"user\",\"content\":[{\"type\":\"image\",\"source\":{}},{\"type\":\"text\",\"text\":\"What is this?\"}]},"
            "{\"role\":\"assistant\",\"content\":\"A cat.\"},"
            "{\"role\":\"user\",\"content\":\"Thanks\"}]}");
        claude_plan::Prompt p;
        std::string error;
        CHECK(claude_plan::build_prompt(request, p, error));
        CHECK(p.transcript.find("User: [an image was attached here]\nWhat is this?\n\n") == 0);
        CHECK(p.system.empty());
    }
    {
        // A picture in the newest message is carried as a file: the transcript gets a marker, then the path.
        Json request = parse(
            "{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"Look at this\"},"
            "{\"type\":\"image\",\"source\":{\"type\":\"base64\",\"media_type\":\"image/png\",\"data\":\"aGk=\"}},"
            "{\"type\":\"image\",\"source\":{\"type\":\"base64\",\"media_type\":\"image/jpeg\",\"data\":\"aGk=\"}}]}]}");
        claude_plan::Prompt p;
        std::string error;
        CHECK(claude_plan::build_prompt(request, p, error));
        CHECK(p.images.size() == 2 && p.images[0].media_type == "image/png" && p.images[1].data == "aGk=");
        CHECK(p.transcript.find("{{image:0}}") != std::string::npos && p.transcript.find("{{image:1}}") != std::string::npos);
        claude_plan::attach_images(p, {"C:\\x\\a.png", "C:\\x\\b.jpg"});
        CHECK(p.transcript.find("{{") == std::string::npos);
        CHECK(p.transcript.find("[picture attached: C:\\x\\a.png (open it with the Read tool to look at it)]") != std::string::npos);
        CHECK(p.transcript.find("C:\\x\\b.jpg") != std::string::npos);
        // A picture that could not be saved is dropped, not left as a marker.
        claude_plan::Prompt q;
        CHECK(claude_plan::build_prompt(request, q, error));
        claude_plan::attach_images(q, {"", "C:\\x\\b.jpg"});
        CHECK(q.transcript.find("{{") == std::string::npos && q.transcript.find("b.jpg") != std::string::npos);
        // An image with no data (or an odd type) is only named; the request still goes.
        Json bare = parse("{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"image\",\"source\":{}}]}]}");
        claude_plan::Prompt r;
        CHECK(claude_plan::build_prompt(bare, r, error) && r.images.empty() && r.transcript.find("[an image was attached here]") != std::string::npos);
        CHECK(claude_plan::image_extension("image/webp") == "webp" && claude_plan::image_extension("image/jpeg") == "jpg" &&
              claude_plan::image_extension("text/plain").empty());
    }
    {
        Json empty = parse("{\"messages\":[]}");
        claude_plan::Prompt p;
        std::string error;
        CHECK(!claude_plan::build_prompt(empty, p, error));
        CHECK(error == "There is nothing to send yet.");
        Json blank = parse("{\"messages\":[{\"role\":\"user\",\"content\":\"\"}]}");
        CHECK(!claude_plan::build_prompt(blank, p, error));
    }

    // ---- arguments ----
    {
        std::vector<std::string> a = claude_plan::arguments("claude-sonnet-5-5", "C:\\x\\system-prompt.txt");
        CHECK(a.size() == 15);
        CHECK(a[0] == "-p");
        CHECK(a[2] == "stream-json");
        CHECK(a[4] == "--include-partial-messages");
        CHECK(a[5] == "--model" && a[6] == "claude-sonnet-5-5");
        CHECK(a[7] == "--system-prompt-file" && a[8] == "C:\\x\\system-prompt.txt");
        CHECK(a[12] == "dontAsk");
        CHECK(a[13] == "--tools" && a[14].empty());  // last, so no option is read as a tool name
    }

    // ---- Aether's own tools through its MCP server ----
    {
        CHECK(claude_plan::is_native_tool("web_search") && claude_plan::is_native_tool("run_command"));
        CHECK(!claude_plan::is_native_tool("threads") && !claude_plan::is_native_tool("notify"));
        std::vector<std::string> names = claude_plan::mcp_tool_names({"web_search", "threads", "notify", "read_file", "todo"});
        CHECK(names.size() == 3 && names[0] == "mcp__aether__threads" && names[1] == "mcp__aether__notify" &&
              names[2] == "mcp__aether__todo");
        Json cfg;
        CHECK(Json::parse(claude_plan::mcp_config_json("http://127.0.0.1:5000/mcp", "tok"), cfg));
        const Json& srv = cfg.at("mcpServers").at("aether");
        CHECK(srv.get_str("type") == "http" && srv.get_str("url") == "http://127.0.0.1:5000/mcp" &&
              srv.at("headers").get_str("X-Aether-Token") == "tok");
        // No built-in tools, only Aether's: the server is loaded, the list of built-ins stays empty, the names are allowed.
        std::vector<std::string> a = claude_plan::arguments("claude-sonnet-5-5", "C:\\x\\s.txt", {}, "", "C:\\x\\m.json", names);
        size_t mc = 0, al = 0;
        for (size_t i = 0; i < a.size(); ++i) {
            if (a[i] == "--mcp-config") mc = i;
            if (a[i] == "--allowedTools") al = i;
        }
        CHECK(mc > 0 && a[mc + 1] == "C:\\x\\m.json" && a[mc - 1] == "--strict-mcp-config");
        CHECK(a[mc + 2] == "--no-session-persistence");  // the list option is closed before the next flag
        CHECK(al > 0 && a[al + 1] == "mcp__aether__threads,mcp__aether__notify,mcp__aether__todo");
        CHECK(a[a.size() - 2] == "--tools" && a.back().empty());
        // With built-ins too: both lists, and --tools holds only the built-ins.
        std::vector<std::string> b = claude_plan::arguments("claude-sonnet-5-5", "s", {"WebSearch"}, "", "m.json", names);
        CHECK(b[b.size() - 2] == "--tools" && b.back() == "WebSearch");
        bool joined = false;
        for (const std::string& x : b) joined = joined || x == "WebSearch,mcp__aether__threads,mcp__aether__notify,mcp__aether__todo";
        CHECK(joined);
        // An empty file name or an empty list adds no server.
        CHECK(claude_plan::arguments("m", "s", {}, "", "", names).size() == 15);
        CHECK(claude_plan::arguments("m", "s", {}, "", "m.json", {}).size() == 15);
    }

    // ---- tool lines say what was done, never the name of Claude Code's tools ----
    {
        const auto line = [](const std::string& tool) {
            return "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_start\",\"content_block\":{\"type\":\"tool_use\",\"name\":\"" + tool + "\"}}}";
        };
        CHECK(claude_plan::tool_note(line("Bash")) == "Ran a command");
        CHECK(claude_plan::tool_note(line("Read")) == "Read a file");
        CHECK(claude_plan::tool_note(line("Edit")) == "Edited a file");
        CHECK(claude_plan::tool_note(line("Grep")) == "Searched the files");
        CHECK(claude_plan::tool_note(line("WebSearch")) == "Searched the web");
        CHECK(claude_plan::tool_note(line("SomethingNew")) == "Used a tool");
        CHECK(claude_plan::tool_note(line("mcp__aether__threads")) == "Managed threads");
        CHECK(claude_plan::tool_note(line("mcp__aether__sound_send")) == "Used the sound library");
        CHECK(claude_plan::tool_note(line("Bash")).find("Claude") == std::string::npos);
        CHECK(claude_plan::tool_note("{\"type\":\"result\"}").empty());
    }

    // ---- Windows command lines ----
    CHECK(claude_plan::quote_windows_arg(L"abc") == L"abc");
    CHECK(claude_plan::quote_windows_arg(L"") == L"\"\"");
    CHECK(claude_plan::quote_windows_arg(L"a b") == L"\"a b\"");
    CHECK(claude_plan::quote_windows_arg(L"say \"hi\"") == L"\"say \\\"hi\\\"\"");
    CHECK(claude_plan::quote_windows_arg(L"C:\\dir\\x") == L"C:\\dir\\x");
    CHECK(claude_plan::quote_windows_arg(L"C:\\my dir\\") == L"\"C:\\my dir\\\\\"");
    CHECK(claude_plan::quote_windows_arg(L"x \\\"y") == L"\"x \\\\\\\"y\"");
    CHECK(claude_plan::command_line(L"C:\\a b\\claude.exe", {L"-p", L""}, false) ==
          L"\"C:\\a b\\claude.exe\" -p \"\"");
    CHECK(claude_plan::command_line(L"C:\\a b\\claude.cmd", {L"-p", L""}, true) ==
          L"cmd.exe /d /s /c \"\"C:\\a b\\claude.cmd\" -p \"\"\"");
    CHECK(claude_plan::command_line(L"C:\\c\\claude.exe", {L"--model", L"m"}, false) ==
          L"C:\\c\\claude.exe --model m");

    // ---- stream-json lines ----
    {
        claude_plan::Piece p;
        CHECK(claude_plan::parse_line(
            "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Hel\"}}}",
            p));
        CHECK(p.text == "Hel");
        CHECK(!p.is_result);
    }
    {
        claude_plan::Piece p;
        CHECK(claude_plan::parse_line("{\"type\":\"stream_event\",\"event\":{\"type\":\"message_start\"}}", p));
        CHECK(p.text.empty() && !p.is_result);
    }
    {
        claude_plan::Piece p;
        CHECK(claude_plan::parse_line("{\"type\":\"system\",\"subtype\":\"init\"}", p));
        CHECK(p.text.empty() && !p.is_result);
    }
    {
        // The assistant's full message repeats the streamed text, so it is ignored.
        claude_plan::Piece p;
        CHECK(claude_plan::parse_line("{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Hello\"}]}}", p));
        CHECK(p.text.empty() && !p.is_result);
    }
    {
        claude_plan::Piece p;
        CHECK(claude_plan::parse_line(
            "{\"type\":\"result\",\"is_error\":false,\"subtype\":\"success\",\"result\":\"Hello\","
            "\"stop_reason\":\"end_turn\",\"usage\":{\"input_tokens\":12,\"output_tokens\":3}}",
            p));
        CHECK(p.is_result && !p.is_error);
        CHECK(p.result == "Hello");
        CHECK(p.stop_reason == "end_turn");
        CHECK(p.input_tokens == 12 && p.output_tokens == 3);
    }
    {
        claude_plan::Piece p;
        CHECK(claude_plan::parse_line(
            "{\"type\":\"result\",\"is_error\":true,\"subtype\":\"success\","
            "\"result\":\"Authentication error · Claude Code isn't signed in\"}",
            p));
        CHECK(p.is_result && p.is_error);
    }
    {
        claude_plan::Piece p;
        CHECK(!claude_plan::parse_line("Error: something not JSON", p));
    }

    // ---- errors shown ----
    CHECK(claude_plan::error_for_result("Authentication error · Claude Code isn't signed in").kind == "auth");
    CHECK(claude_plan::error_for_result("Please run /login").kind == "auth");
    CHECK(claude_plan::error_for_result("Claude AI usage limit reached").kind == "plan_out");
    CHECK(claude_plan::error_for_result("5-hour limit reached, resets 3pm").kind == "plan_out");
    CHECK(claude_plan::error_for_result("API Error: rate limit exceeded").kind == "rate");
    CHECK(claude_plan::error_for_result("Rate limit reached").kind == "rate");
    CHECK(claude_plan::error_for_result("Rate limit reached, limit reached").kind == "rate");
    CHECK(claude_plan::error_for_result("You've hit your limit · resets 3pm").kind == "plan_out");
    CHECK(claude_plan::error_for_result("Weekly limit reached ∙ resets Mon 9am").kind == "plan_out");
    CHECK(claude_plan::error_for_result("Opus limit reached").kind == "plan_out");
    CHECK(claude_plan::error_for_result("Context limit reached").kind == "other");
    CHECK(claude_plan::error_for_result("Output limit reached, try a shorter question").kind == "other");
    {
        UpstreamError e = claude_plan::error_for_result("Something odd\n happened  here");
        CHECK(e.kind == "other");
        CHECK(e.message == "Something odd happened here");
        UpstreamError empty = claude_plan::error_for_result("   ");
        CHECK(empty.message == "Claude Code could not answer.");
        UpstreamError long_text = claude_plan::error_for_result(std::string(400, 'a'));
        CHECK(long_text.message.size() == 300);
        CHECK(long_text.message.substr(297) == "...");
    }

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed == 0 ? 0 : 1;
}
