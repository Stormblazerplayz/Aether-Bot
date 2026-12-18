// The computer tool as a tiny MCP server (JSON-RPC over HTTP), so a run through Claude Code (the Claude
// plan route) can use the same gate as the Claude API route: the same asks, Stop, own-window fence and
// 40-action limit. Pure: no sockets here. App serves it on a secret loopback path while one plan run is on.
#pragma once

#include <functional>
#include <optional>
#include <string>

#include "json.h"
#include "tools.h"

namespace aether {

// The name the model sees: Claude Code calls MCP tools mcp__<server>__<tool>.
inline constexpr const char* kComputerMcpServer = "aether";
inline constexpr const char* kComputerMcpTool = "mcp__aether__computer";
inline constexpr const char* kNotificationsMcpTool = "mcp__aether__notifications";

// A second tool the same server can carry: the Windows notifications tool (the plan route has no other way to get
// Aether's own tools). It is only listed when the person has switched it on.
struct McpExtra {
    Json tool;                                      // as tools/list shows it
    std::function<ToolResult(const Json&)> run;     // answers a call; gets the arguments
};

// The notifications tool as tools/list shows it.
Json notifications_mcp_tool();

// The tool as tools/list shows it (one tool, "computer", with an action field).
Json computer_mcp_tool();

// The JSON for Claude Code's --mcp-config: one HTTP server at url.
std::string computer_mcp_config(const std::string& url);

// One JSON-RPC message. Returns the reply, or nothing for a notification (answer 202 with no body).
// run is called for tools/call with the action and the other fields as the input.
using ComputerMcpRun = std::function<ToolResult(const std::string& action, const Json& input)>;
// with_computer false leaves the computer tool out of the list and refuses calls to it. extra (may be null) adds a tool.
std::optional<Json> computer_mcp_handle(const Json& message, const ComputerMcpRun& run, const McpExtra* extra = nullptr,
                                        bool with_computer = true);

}  // namespace aether
