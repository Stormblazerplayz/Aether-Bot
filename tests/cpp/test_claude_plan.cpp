// Tests for the Claude plan route: the model ids, the prompt sent to Claude Code, the arguments
// and command line for it, the lines it prints and the errors shown. Pure functions only: no
// process is started and no sign-in is needed.
#include <algorithm>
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
        // An image in the newest message cannot be sent, so the request fails with a reason.
        Json request = parse("{\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"image\",\"source\":{}}]}]}");
        claude_plan::Prompt p;
        std::string error;
        CHECK(!claude_plan::build_prompt(request, p, error));
        CHECK(error.find("Images cannot be sent") == 0);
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

    // ---- arguments with an MCP server (computer use through the plan) ----
    {
        std::vector<std::string> none = claude_plan::arguments("m", "s.txt", {}, "", "", {});
        CHECK(none == claude_plan::arguments("m", "s.txt"));  // no config, no change
        std::vector<std::string> a = claude_plan::arguments("m", "s.txt", {}, "", "C:\\d\\mcp.json", {"mcp__aether__computer"});
        const auto at = [&](const std::string& v) { return std::find(a.begin(), a.end(), v) - a.begin(); };
        const long cfg = at("--mcp-config");
        CHECK(cfg < static_cast<long>(a.size()) && a[static_cast<size_t>(cfg) + 1] == "C:\\d\\mcp.json");
        CHECK(a[static_cast<size_t>(cfg) + 2] == "--strict-mcp-config");  // so the list of configs ends there
        CHECK(a[a.size() - 4] == "--allowedTools" && a[a.size() - 3] == "mcp__aether__computer");
        CHECK(a[a.size() - 2] == "--tools" && a[a.size() - 1].empty());  // no built-in tools, last
        std::vector<std::string> b = claude_plan::arguments("m", "s.txt", {"WebSearch", "Read"}, "D:\\w", "C:\\d\\mcp.json",
                                                            {"mcp__aether__computer"});
        CHECK(b[b.size() - 3] == "WebSearch,Read,mcp__aether__computer" && b[b.size() - 2] == "--tools" &&
              b[b.size() - 1] == "WebSearch,Read");
        CHECK(std::find(b.begin(), b.end(), "--add-dir") != b.end());
        CHECK(claude_plan::tool_note("{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_start\",\"content_block\":{\"type\":\"tool_use\",\"name\":\"mcp__aether__computer\"}}}") == "Used the computer");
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
    CHECK(claude_plan::error_for_result("Claude AI usage limit reached").kind == "rate");
    CHECK(claude_plan::error_for_result("API Error: rate limit exceeded").kind == "rate");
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
