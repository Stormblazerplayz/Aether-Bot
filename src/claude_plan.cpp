#include "claude_plan.h"

namespace aether::claude_plan {

std::string image_extension(const std::string& t) {
    if (t == "image/png") return "png";
    if (t == "image/jpeg" || t == "image/jpg") return "jpg";
    if (t == "image/gif") return "gif";
    if (t == "image/webp") return "webp";
    return std::string();
}

void attach_images(Prompt& prompt, const std::vector<std::string>& paths) {
    std::string out;
    const std::string& t = prompt.transcript;
    size_t at = 0;
    while (at < t.size()) {
        const size_t open = t.find("{{image:", at);
        if (open == std::string::npos) { out += t.substr(at); break; }
        const size_t close = t.find("}}", open);
        if (close == std::string::npos) { out += t.substr(at); break; }
        out += t.substr(at, open - at);
        const std::string num = t.substr(open + 8, close - open - 8);
        size_t n = 0;
        bool digits = !num.empty() && num.size() < 6;
        for (char c : num) { if (c < '0' || c > '9') digits = false; else n = n * 10 + static_cast<size_t>(c - '0'); }
        if (digits && n < paths.size()) out += "[picture attached: " + paths[n] + " (open it with the Read tool to look at it)]";
        at = close + 2;
    }
    prompt.transcript = out;
}

namespace {

// The text of one message's content: a string, or the text blocks joined by new lines. An image
// block is named, since the claude program takes text only.
std::string content_text(const Json& content, bool& has_image, std::vector<PromptImage>* images = nullptr) {
    if (content.is_string()) return content.str();
    std::string out;
    if (!content.is_array()) return out;
    for (const Json& block : content.items()) {
        const std::string type = block.get_str("type");
        std::string piece;
        if (type == "text") {
            piece = block.get_str("text");
        } else if (type == "image") {
            has_image = true;
            const Json& source = block.at("source");
            if (images && !source.get_str("data").empty() && !image_extension(source.get_str("media_type")).empty()) {
                images->push_back({source.get_str("media_type"), source.get_str("data")});
                piece = "{{image:" + std::to_string(images->size() - 1) + "}}";
            } else {
                piece = "[an image was attached here]";
            }
        }
        if (piece.empty()) continue;
        if (!out.empty()) out += "\n";
        out += piece;
    }
    return out;
}

// Spaces and line breaks run together, and the ends are trimmed.
std::string collapse(const std::string& text) {
    std::string out;
    bool space = true;  // true at the start, so leading spaces are dropped
    for (char c : text) {
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            space = true;
            continue;
        }
        if (space && !out.empty()) out += ' ';
        space = false;
        out += c;
    }
    return out;
}

// At most limit bytes, cut back to a whole UTF-8 character, with "..." when cut.
std::string shorten(const std::string& text, size_t limit) {
    if (text.size() <= limit) return text;
    size_t cut = limit - 3;
    while (cut > 0 && (static_cast<unsigned char>(text[cut]) & 0xC0) == 0x80) --cut;
    return text.substr(0, cut) + "...";
}

}  // namespace

bool build_prompt(const Json& request, Prompt& out, std::string& error) {
    out = Prompt{};
    bool ignored = false;
    out.system = content_text(request.at("system"), ignored);

    const std::vector<Json>& messages = request.at("messages").items();
    if (messages.empty()) {
        error = "There is nothing to send yet.";
        return false;
    }
    for (size_t i = 0; i < messages.size(); ++i) {
        const Json& m = messages[i];
        bool has_image = false;
        // Only the newest message carries real pictures; an older one is already named in its text.
        std::string text = content_text(m.at("content"), has_image, i + 1 == messages.size() ? &out.images : nullptr);
        if (text.empty()) continue;
        out.transcript += (m.get_str("role") == "assistant" ? "Assistant: " : "User: ") + text + "\n\n";
    }
    if (out.transcript.empty()) {
        error = "There is nothing to send yet.";
        return false;
    }
    out.transcript +=
        "Write only the next Assistant reply, to the last User message. Do not write any User lines.";
    return true;
}

std::vector<std::string> arguments(const std::string& model_id, const std::string& system_file) {
    // --tools takes a list of values, so it is last: no option after it could be read as one of
    // them. An empty list means no built-in tools. The run also loads no MCP servers, saves no
    // session file, and never stops to ask for a permission.
    return {"-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--model",
            model_id,
            "--system-prompt-file",
            system_file,
            "--strict-mcp-config",
            "--no-session-persistence",
            "--permission-mode",
            "dontAsk",
            "--tools",
            ""};
}

std::vector<std::string> arguments(const std::string& model_id, const std::string& system_file,
                                   const std::vector<std::string>& tools, const std::string& extra_dir) {
    return arguments(model_id, system_file, tools, extra_dir, std::string(), {});
}

std::vector<std::string> arguments(const std::string& model_id, const std::string& system_file,
                                   const std::vector<std::string>& tools, const std::string& extra_dir,
                                   const std::string& mcp_file, const std::vector<std::string>& mcp_tools) {
    std::vector<std::string> args = arguments(model_id, system_file);
    const bool mcp = !mcp_file.empty() && !mcp_tools.empty();
    if (tools.empty() && !mcp) return args;
    if (mcp) {
        // Right after --strict-mcp-config, before an option that is not a list: only this server is loaded.
        for (size_t i = 0; i < args.size(); ++i) {
            if (args[i] == "--no-session-persistence") {
                args.insert(args.begin() + static_cast<std::ptrdiff_t>(i), {"--mcp-config", mcp_file});
                break;
            }
        }
    }
    args.pop_back();  // the empty tool list
    args.pop_back();  // --tools
    std::string joined;
    for (const std::string& t : tools) joined += (joined.empty() ? "" : ",") + t;
    std::string allowed = joined;
    if (mcp) {
        for (const std::string& t : mcp_tools) allowed += (allowed.empty() ? "" : ",") + t;
    }
    if (!extra_dir.empty()) {
        args.push_back("--add-dir");
        args.push_back(extra_dir);
    }
    // Pre-approved, so they run without a question nobody could answer; anything else stays refused.
    args.push_back("--allowedTools");
    args.push_back(allowed);
    args.push_back("--tools");  // Claude Code's built-in tools only; an empty list means none
    args.push_back(joined);
    return args;
}

bool is_native_tool(const std::string& a) {
    return a == "web_search" || a == "read_page" || a == "list_files" || a == "read_file" || a == "write_file" ||
           a == "run_command";
}

std::vector<std::string> mcp_tool_names(const std::vector<std::string>& aether_tools) {
    std::vector<std::string> out;
    for (const std::string& a : aether_tools) {
        if (!is_native_tool(a)) out.push_back(std::string("mcp__") + kMcpServerName + "__" + a);
    }
    return out;
}

std::string mcp_config_json(const std::string& url, const std::string& token) {
    Json headers = Json::object();
    headers.set("X-Aether-Token", token);
    Json server = Json::object();
    server.set("type", "http");
    server.set("url", url);
    server.set("headers", std::move(headers));
    Json servers = Json::object();
    servers.set(kMcpServerName, std::move(server));
    Json root = Json::object();
    root.set("mcpServers", std::move(servers));
    return root.dump();
}

std::vector<std::string> plan_tools(const std::vector<std::string>& aether_tools) {
    std::vector<std::string> out;
    const auto add = [&](const char* t) {
        for (const std::string& have : out)
            if (have == t) return;
        out.push_back(t);
    };
    for (const std::string& a : aether_tools) {
        if (a == "web_search") add("WebSearch");
        else if (a == "read_page") add("WebFetch");
        else if (a == "list_files") { add("Glob"); add("Grep"); }
        else if (a == "read_file") { add("Read"); add("Grep"); }
        else if (a == "write_file") { add("Write"); add("Edit"); }
        else if (a == "run_command") add("Bash");
    }
    return out;
}

std::string tool_note(const std::string& line) {
    Json j;
    if (!Json::parse(line, j) || j.get_str("type") != "stream_event") return {};
    const Json& event = j.at("event");
    if (event.get_str("type") != "content_block_start") return {};
    const Json& block = event.at("content_block");
    if (block.get_str("type") != "tool_use") return {};
    const std::string name = block.get_str("name");
    if (name.empty() || name.size() > 64) return {};
    // Plain words about what was done, in Aether's own voice: the person never sees Claude Code's tool names.
    const std::string own = std::string("mcp__") + kMcpServerName + "__";
    if (name.compare(0, own.size(), own) == 0) {
        const std::string t = name.substr(own.size());
        if (t == "threads") return "Managed threads";
        if (t == "notify") return "Sent a Windows notification";
        if (t == "notes") return "Used your notes";
        if (t == "todo") return "Updated the to-do list";
        if (t == "whats_new") return "Read what is new in this update";
        if (t == "calculator") return "Worked out a sum";
        if (t == "get_time") return "Checked the date and time";
        if (t == "send_file") return "Sent a file";
        if (t.compare(0, 6, "sound_") == 0) return "Used the sound library";
        return "Used the " + t + " tool";
    }
    if (name == "Bash") return "Ran a command";
    if (name == "Read") return "Read a file";
    if (name == "Write") return "Wrote a file";
    if (name == "Edit" || name == "MultiEdit" || name == "NotebookEdit") return "Edited a file";
    if (name == "Glob" || name == "Grep") return "Searched the files";
    if (name == "WebSearch") return "Searched the web";
    if (name == "WebFetch") return "Read a web page";
    return "Used a tool";
}

std::wstring quote_windows_arg(std::wstring_view arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\"") == std::wstring_view::npos) return std::wstring(arg);
    // The MSVC rules: a quote gets a backslash in front, and backslashes before a quote or the end
    // are doubled.
    std::wstring out = L"\"";
    size_t backslashes = 0;
    for (wchar_t c : arg) {
        if (c == L'\\') {
            ++backslashes;
            continue;
        }
        if (c == L'"') {
            out.append(backslashes * 2 + 1, L'\\');
            out += L'"';
        } else {
            out.append(backslashes, L'\\');
            out += c;
        }
        backslashes = 0;
    }
    out.append(backslashes * 2, L'\\');
    out += L'"';
    return out;
}

std::wstring command_line(const std::wstring& program, const std::vector<std::wstring>& args, bool via_cmd) {
    std::wstring line = via_cmd ? L"cmd.exe /d /s /c \"" : L"";
    line += quote_windows_arg(program);
    for (const std::wstring& a : args) {
        line += L' ';
        line += quote_windows_arg(a);
    }
    if (via_cmd) line += L'"';
    return line;
}

bool parse_line(const std::string& line, Piece& out) {
    Json j;
    if (!Json::parse(line, j) || !j.is_object()) return false;
    const std::string type = j.get_str("type");
    if (type == "stream_event") {
        const Json& event = j.at("event");
        if (event.get_str("type") != "content_block_delta") return true;
        const Json& delta = event.at("delta");
        if (delta.get_str("type") == "text_delta") out.text = delta.get_str("text");
    } else if (type == "result") {
        out.is_result = true;
        out.is_error = j.at("is_error").boolean(false);
        out.result = j.get_str("result");
        out.stop_reason = j.get_str("stop_reason");
        out.input_tokens = j.at("usage").at("input_tokens").integer(-1);
        out.output_tokens = j.at("usage").at("output_tokens").integer(-1);
    }
    return true;
}

UpstreamError error_for_result(const std::string& text) {
    const auto has = [&](const char* s) { return text.find(s) != std::string::npos; };
    if (has("signed in") || has("Not logged in") || has("/login") || has("Authentication error") ||
        has("Invalid API key")) {
        return {"auth",
                "Claude Code is not signed in on this PC. Open a terminal, run claude, type /login, then try again."};
    }
    // A rate limit is a short wait and never switches to the API key, even when the same line says "limit reached".
    // A used-up plan says so, and the reply may then go to the API key (plan_out.h). ASCII lowercase for the match.
    std::string low = text;
    for (char& c : low) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    const auto low_has = [&](const char* s) { return low.find(s) != std::string::npos; };
    if (low_has("rate limit")) {
        return {"rate", "Your Claude plan's limit is reached for now. Wait a while, or pick another model."};
    }
    // "limit reached" also comes with other limits (a context or output limit), so it counts as a used-up plan only with a
    // word that names the plan or its window. "hit your limit" is the plan's own wording.
    const bool plan_words = low_has("resets") || low_has("5-hour") || low_has("weekly") || low_has("opus") ||
                            low_has("sonnet") || low_has("claude ai") || low_has("plan");
    if (low_has("usage limit") || low_has("hit your limit") || (low_has("limit reached") && plan_words)) {
        return {"plan_out", "Your Claude plan's limit is reached for now. Wait a while, or pick another model."};
    }
    std::string message = collapse(text);
    if (message.empty()) message = "Claude Code could not answer.";
    return {"other", shorten(message, 300)};
}

}  // namespace aether::claude_plan
