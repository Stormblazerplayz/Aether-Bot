#include "claude_plan.h"

namespace aether::claude_plan {

namespace {

// The text of one message's content: a string, or the text blocks joined by new lines. An image
// block is named, since the claude program takes text only.
std::string content_text(const Json& content, bool& has_image) {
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
            piece = "[an image was attached here]";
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
        std::string text = content_text(m.at("content"), has_image);
        // An older image is named in the text; only the newest message may not carry one.
        if (has_image && i + 1 == messages.size()) {
            error = "Images cannot be sent through your Claude plan yet. Pick a Claude API model for images.";
            return false;
        }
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
    if (has("usage limit") || has("rate limit") || has("limit reached")) {
        return {"rate", "Your Claude plan's limit is reached for now. Wait a while, or pick another model."};
    }
    std::string message = collapse(text);
    if (message.empty()) message = "Claude Code could not answer.";
    return {"other", shorten(message, 300)};
}

}  // namespace aether::claude_plan
