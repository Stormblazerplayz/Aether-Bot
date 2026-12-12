#include "ollama.h"

#include <windows.h>
#include <winhttp.h>

#include <algorithm>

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

std::optional<UpstreamError> ollama_stream(const std::string& ollama_name, const Json& request,
                                           const std::function<bool(const std::string&)>& on_text,
                                           const std::function<bool()>& cancelled, Usage& usage) {
    const std::string body = ollama_chat_body(request, ollama_name).dump();
    Call call;
    if (!call.open("POST", "/api/chat", body, 1000, 600000)) return kNotRunning;

    if (call.status != 200) {
        std::string text;
        while (text.size() < 65536) {
            int n = call.read(text);
            if (n <= 0) break;
        }
        std::string message = "Ollama could not run this model.";
        Json j;
        if (Json::parse(text, j) && j.get_str("error").size()) message = j.get_str("error");
        return UpstreamError{"model", message};
    }

    std::string pending;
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
            if (!piece.text.empty() && !on_text(piece.text)) {
                stopped = true;
                usage.stop_reason = "stopped";
                return;
            }
            if (piece.done) {
                usage.stop_reason = piece.done_reason == "length" ? "max_tokens" : "end_turn";
                usage.input_tokens = piece.prompt_tokens;
                usage.output_tokens = piece.output_tokens;
            }
        });
    }
    if (failure) return failure;
    if (stopped) usage.stop_reason = "stopped";
    return std::nullopt;
}

}  // namespace aether
