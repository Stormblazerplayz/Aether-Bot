#include "ollama.h"

#include <windows.h>
#include <winhttp.h>

#include <algorithm>

#include "hearing.h"
#include "local_models.h"
#include "util.h"

namespace aether {

namespace {

constexpr unsigned short kPort = 11434;
constexpr size_t kMaxListBytes = 1024 * 1024;

struct Handle {
    HINTERNET h = nullptr;
    Handle() = default;
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() {
        if (h) WinHttpCloseHandle(h);
    }
};

const UpstreamError kNotRunning{"local", "Ollama is not running on this PC. Start Ollama, then try again."};

// One request to 127.0.0.1:11434. Returns false with error set when it cannot connect or send.
struct Call {
    Handle session, connect, request;
    int status = 0;

    bool open(const char* verb, const char* path, const std::string& body, DWORD resolve_ms, DWORD receive_ms) {
        session.h = WinHttpOpen(L"Aether/1.0", WINHTTP_ACCESS_TYPE_NO_PROXY, WINHTTP_NO_PROXY_NAME,
                                WINHTTP_NO_PROXY_BYPASS, 0);
        if (!session.h) return false;
        WinHttpSetTimeouts(session.h, resolve_ms, 2000, 5000, receive_ms);
        connect.h = WinHttpConnect(session.h, L"127.0.0.1", kPort, 0);
        if (!connect.h) return false;
        request.h = WinHttpOpenRequest(connect.h, widen(verb).c_str(), widen(path).c_str(), nullptr,
                                       WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, 0);
        if (!request.h) return false;
        std::wstring headers = L"content-type: application/json\r\n";
        DWORD size = static_cast<DWORD>(body.size());
        if (!WinHttpSendRequest(request.h, headers.c_str(), static_cast<DWORD>(-1L),
                                body.empty() ? nullptr : const_cast<char*>(body.data()), size, size, 0)) {
            return false;
        }
        if (!WinHttpReceiveResponse(request.h, nullptr)) return false;
        DWORD code = 0, len = sizeof code;
        if (!WinHttpQueryHeaders(request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                 WINHTTP_HEADER_NAME_BY_INDEX, &code, &len, WINHTTP_NO_HEADER_INDEX)) {
            return false;
        }
        status = static_cast<int>(code);
        return true;
    }

    // Appends what has arrived. Returns bytes read, 0 at the end, -1 on error.
    int read(std::string& out) {
        DWORD available = 0;
        if (!WinHttpQueryDataAvailable(request.h, &available)) return -1;
        if (available == 0) return 0;
        std::string buf(std::min<DWORD>(available, 16384), '\0');
        DWORD got = 0;
        if (!WinHttpReadData(request.h, buf.data(), static_cast<DWORD>(buf.size()), &got)) return -1;
        out.append(buf.data(), got);
        return static_cast<int>(got);
    }
};

}  // namespace

std::optional<std::vector<std::string>> ollama_list(std::string& error) {
    Call call;
    if (!call.open("GET", "/api/tags", "", 500, 2000)) {
        error = kNotRunning.message;
        return std::nullopt;
    }
    std::string text;
    while (text.size() < kMaxListBytes) {
        int n = call.read(text);
        if (n <= 0) break;
    }
    if (call.status != 200) {
        error = "Ollama answered with an error.";
        return std::nullopt;
    }
    return parse_ollama_tags(text);
}

std::optional<std::string> ollama_transcribe(const std::string& model, const std::string& wav, std::string& error) {
    Call call;
    if (!call.open("POST", "/api/chat", hearing::transcribe_body(model, wav).dump(), 500, 120000)) {
        error = kNotRunning.message;
        return std::nullopt;
    }
    std::string text;
    while (text.size() < kMaxListBytes) {
        int n = call.read(text);
        if (n < 0) {
            error = "Ollama stopped answering while it listened.";
            return std::nullopt;
        }
        if (n == 0) break;
    }
    if (call.status == 404) {
        error = "Ollama does not have " + model + " any more. Run: ollama pull lfm3-omni";
        return std::nullopt;
    }
    return hearing::parse_transcript(text, error);
}

std::optional<UpstreamError> ollama_stream(const std::string& ollama_name, const Json& request,
                                           const std::function<bool(const std::string&)>& on_text,
                                           const std::function<bool()>& cancelled, Usage& usage, ToolBox* tools) {
    Json body = ollama_chat_body(request, ollama_name);
    std::vector<ToolSpec> specs = tools ? tools->enabled_tools() : std::vector<ToolSpec>{};
    if (!specs.empty()) body.set("tools", openai_tools(specs));
    int calls_made = 0;
    long long prompt_total = -1, output_total = 0;

    for (int round = 0;; ++round) {
        Call call;
        if (!call.open("POST", "/api/chat", body.dump(), 1000, 600000)) return kNotRunning;

        if (call.status != 200) {
            std::string text;
            while (text.size() < 65536) {
                int n = call.read(text);
                if (n <= 0) break;
            }
            std::string message = "Ollama could not run this model.";
            Json j;
            if (Json::parse(text, j) && j.get_str("error").size()) message = j.get_str("error");
            // A model without tool support: ask again without tools.
            if (body.find("tools") && message.find("does not support tools") != std::string::npos) {
                body.erase("tools");
                --round;
                continue;
            }
            return UpstreamError{"model", message};
        }

        std::string pending;
        std::string said;  // this round's words, for the next round's history
        Json asked = Json::array();
        bool stopped = false;
        std::optional<UpstreamError> failure;
        while (!stopped && !failure) {
            if (cancelled && cancelled()) {
                usage.stop_reason = "stopped";
                return std::nullopt;
            }
            std::string chunk;
            int n = call.read(chunk);
            if (n < 0) return UpstreamError{"network", "Lost the connection to Ollama. Try again."};
            if (n == 0) break;
            split_lines(pending, chunk, [&](const std::string& line) {
                if (stopped || failure) return;
                OllamaPiece piece;
                if (!parse_ollama_line(line, piece)) return;
                if (!piece.error.empty()) {
                    failure = UpstreamError{"model", piece.error};
                    return;
                }
                for (const Json& c : piece.tool_calls.items()) asked.push(c);
                if (!piece.text.empty()) {
                    said += piece.text;
                    if (!on_text(piece.text)) {
                        stopped = true;
                        usage.stop_reason = "stopped";
                        return;
                    }
                }
                if (piece.done) {
                    usage.stop_reason = piece.done_reason == "length" ? "max_tokens" : "end_turn";
                    if (prompt_total < 0) prompt_total = piece.prompt_tokens;
                    if (piece.output_tokens > 0) output_total += piece.output_tokens;
                }
            });
        }
        if (failure) return failure;
        if (stopped) {
            usage.stop_reason = "stopped";
            return std::nullopt;
        }
        usage.input_tokens = prompt_total;
        usage.output_tokens = output_total;
        if (asked.size() == 0 || !tools || calls_made >= (tools ? tools->max_calls() : ToolBox::kMaxCallsPerReply)) return std::nullopt;

        // Run what the model asked for, tell the reader, and let the model read the results.
        Json assistant = Json::object();
        assistant.set("role", "assistant");
        assistant.set("content", said);
        assistant.set("tool_calls", asked);
        body.find("messages")->push(std::move(assistant));
        for (const Json& c : asked.items()) {
            const std::string name = c.at("function").get_str("name");
            Json args = c.at("function").at("arguments");
            if (args.is_string()) {
                Json parsed;
                args = Json::parse(args.str(), parsed) && parsed.is_object() ? parsed : Json::object();
            }
            if (!args.is_object()) args = Json::object();
            ToolResult result{false, "Only " + std::to_string((tools ? tools->max_calls() : ToolBox::kMaxCallsPerReply)) +
                                         " tool calls fit in one reply. Answer with what you have."};
            if (calls_made < (tools ? tools->max_calls() : ToolBox::kMaxCallsPerReply)) {
                ++calls_made;
                if (!on_text("\n\n_" + ToolBox::note(name, args) + "._\n\n")) {
                    usage.stop_reason = "stopped";
                    return std::nullopt;
                }
                result = tools->run(name, args);
            }
            if (cancelled && cancelled()) {
                usage.stop_reason = "stopped";
                return std::nullopt;
            }
            Json tool = Json::object();
            tool.set("role", "tool");
            tool.set("tool_name", name);
            tool.set("content", result.ok ? result.text : "Error: " + result.text);
            body.find("messages")->push(std::move(tool));
        }
    }
}

}  // namespace aether
