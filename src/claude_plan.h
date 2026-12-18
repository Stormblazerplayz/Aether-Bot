// Chat through the Claude Code program on this PC, signed in with the user's own Claude plan.
//
// This file is the pure part (no Windows calls), so it can be tested anywhere: the prompt, the
// command line for the claude program, the lines it prints, and the errors to show. The process
// itself lives in claude_cli.cpp.
//
// Aether never reads, copies or stores the sign-in. The official, unmodified claude program
// keeps it, exactly as it does when run in a terminal.
#pragma once

#include <string>
#include <string_view>
#include <vector>

#include "json.h"
#include "upstream.h"

namespace aether::claude_plan {

// The conversation of a Messages API body as one text: the system text, and the turns as a
// transcript the claude program reads on stdin. A picture is carried as a file (see PromptImage).
struct PromptImage {
    std::string media_type;  // image/png, image/jpeg, image/gif or image/webp
    std::string data;        // base64, as the Messages API carries it
};
struct Prompt {
    std::string system;
    std::string transcript;
    // The pictures of the newest message. The claude program takes text, so each is saved as a file by the caller
    // and the transcript names its place with a marker, {{image:N}}; attach_images turns the markers into paths
    // that Claude Code opens with its Read tool.
    std::vector<PromptImage> images;
};
bool build_prompt(const Json& request, Prompt& out, std::string& error);

// The file extension for a picture's media type ("png", "jpg", "gif", "webp"), or "" for any other type.
std::string image_extension(const std::string& media_type);
// Replaces every {{image:N}} in the transcript with the path of picture N (paths[N]). A marker without a path is
// dropped.
void attach_images(Prompt& prompt, const std::vector<std::string>& paths);

// The arguments for the claude program, without the program itself, in order. No user text is in
// them: the system text is read from system_file and the conversation from stdin. model_id is
// the Messages API id, such as "claude-sonnet-5-5".
std::vector<std::string> arguments(const std::string& model_id, const std::string& system_file);

// The same, letting Claude Code use these of its own tools (such as WebSearch or Read) without asking,
// and reach extra_dir (empty: none). No tools gives the same list as above.
std::vector<std::string> arguments(const std::string& model_id, const std::string& system_file,
                                   const std::vector<std::string>& tools, const std::string& extra_dir);

// The same, plus Aether's own MCP server: mcp_file is the JSON file from mcp_config_json, and mcp_tools the
// "mcp__aether__..." names allowed without asking. Empty mcp_file or mcp_tools: no MCP server.
std::vector<std::string> arguments(const std::string& model_id, const std::string& system_file,
                                   const std::vector<std::string>& tools, const std::string& extra_dir,
                                   const std::string& mcp_file, const std::vector<std::string>& mcp_tools);

// Claude Code's own tools that match Aether's tools that are on (web_search -> WebSearch, and so on).
// Aether's notes, to-do, calculator and time tools have no match and are left out.
std::vector<std::string> plan_tools(const std::vector<std::string>& aether_tools);

// Aether's own tools (threads, notify, notes, todo, sounds, ...) reach Claude Code through a tiny MCP server that
// Aether itself serves on its local address. These are the names Claude Code sees ("mcp__aether__threads") and
// the JSON file that tells it where the server is. The file holds Aether's private token, so it stays in
// Aether's own folder.
inline constexpr const char* kMcpServerName = "aether";
std::vector<std::string> mcp_tool_names(const std::vector<std::string>& aether_tools);
std::string mcp_config_json(const std::string& url, const std::string& token);
// True for the Aether tools that Claude Code already has built in (search, pages, files, commands): they use
// Claude Code's own versions, not this server.
bool is_native_tool(const std::string& aether_tool);

// "Used the X tool" for a tool_use block in the stream-json output, or "" for any other line.
std::string tool_note(const std::string& line);

// Joins a program and its arguments into one Windows command line. Each argument is quoted by
// the MSVC rules. With via_cmd, the line runs through cmd.exe, which a .cmd file needs.
std::wstring command_line(const std::wstring& program, const std::vector<std::wstring>& args, bool via_cmd);

// One argument in the MSVC command-line rules: quoted when it holds a space, tab or quote, and
// an empty argument becomes "".
std::wstring quote_windows_arg(std::wstring_view arg);

// One line of the stream-json output.
struct Piece {
    std::string text;         // a piece of the reply, when set
    bool is_result = false;   // the final line of a run
    bool is_error = false;    // the run failed; result holds the reason
    std::string result;       // the final text, or the error text
    std::string stop_reason;  // "end_turn", "max_tokens", ... on a result
    long long input_tokens = -1;
    long long output_tokens = -1;
};

// False if the line is not a JSON object. Lines that are neither a text piece nor a result give
// an empty Piece.
bool parse_line(const std::string& line, Piece& out);

// The error to show for a failed run, from the text the claude program printed.
UpstreamError error_for_result(const std::string& text);

}  // namespace aether::claude_plan
