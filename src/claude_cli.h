// Finds the Claude Code program on this PC and runs one chat turn through it, signed in with the
// user's own Claude plan. The pure parts (the prompt, the arguments, the lines) are in
// claude_plan.h. Nothing here reads or copies the sign-in: the program keeps it.
#pragma once

#include <filesystem>
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "json.h"
#include "upstream.h"

namespace aether {

struct ClaudeCli {
    std::filesystem::path path;
    bool is_cmd = false;  // a .cmd shim (npm), which must run through cmd.exe
};

// The native claude.exe, or the npm claude.cmd, if one is installed. Nothing is started.
std::optional<ClaudeCli> find_claude_cli();

// Where Aether's own MCP server is, and which of its tools Claude Code may use (their Aether names).
struct PlanMcp {
    std::string url;    // http://127.0.0.1:port/mcp
    std::string token;  // Aether's private token for its own server
    std::vector<std::string> tools;
};

// Streams a reply from Claude Code for a Messages API body. model_id is "claude-plan:<model>".
// work_dir is a folder of Aether's that the program runs in and that holds the system prompt.
// Same contract as Upstream::stream: on_text gets each piece and returns false to stop, and
// cancelled() is checked between reads.
std::optional<UpstreamError> claude_plan_stream(const std::string& model_id, const Json& request,
                                                const std::filesystem::path& work_dir,
                                                const std::function<bool(const std::string&)>& on_text,
                                                const std::function<bool()>& cancelled, Usage& usage,
                                                const std::vector<std::string>& tools = {},
                                                const std::filesystem::path& tool_dir = {},
                                                const PlanMcp* mcp = nullptr);

}  // namespace aether
