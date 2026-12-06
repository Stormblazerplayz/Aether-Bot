#include "upstream.h"

#include <windows.h>
#include <winhttp.h>

#include <algorithm>
#include <charconv>
#include <map>
#include <utility>

#include "util.h"

namespace aether {

std::optional<ApiEndpoint> parse_loopback_base(std::string_view url) {
    constexpr std::string_view scheme = "http://";
    if (url.substr(0, scheme.size()) != scheme) return std::nullopt;
    url.remove_prefix(scheme.size());
    if (!url.empty() && url.back() == '/') url.remove_suffix(1);
    size_t colon = url.rfind(':');
    if (colon == std::string_view::npos) return std::nullopt;
    std::string_view host = url.substr(0, colon);
    std::string_view port = url.substr(colon + 1);
    if (host != "127.0.0.1" && host != "localhost") return std::nullopt;
    unsigned value = 0;
    auto r = std::from_chars(port.data(), port.data() + port.size(), value);
    if (port.empty() || r.ec != std::errc() || r.ptr != port.data() + port.size() || value == 0 || value > 65535) {
        return std::nullopt;
    }
    return ApiEndpoint{std::string(host), static_cast<unsigned short>(value), false};
}

static std::string short_text(const std::string& text, size_t limit = 300) {
    std::string t = collapse_spaces(text);
    if (utf8_count(t) <= limit) return t;
    return utf8_prefix(t, limit - 1) + "\xE2\x80\xA6";
}

UpstreamError error_for_type(const std::string& type, const std::string& message, int status) {
    const auto is = [&](const char* t, int s) { return type == t || (type.empty() && status == s); };
    if (is("authentication_error", 401)) return {"auth", "Claude rejected this API key. Check it in Settings."};
    if (is("permission_error", 403)) return {"forbidden", "This key is not allowed to use that model."};
    if (is("not_found_error", 404)) return {"model", "That model is not available to this key."};
    if (is("rate_limit_error", 429)) return {"rate", "Rate limit reached. Wait a moment, then try again."};
    if (is("request_too_large", 413)) {
        return {"too_large", "This chat is too large for one request. Start a new chat or remove some images."};
    }
    if (is("invalid_request_error", 400) || (type.empty() && status == 422)) {
        // An empty balance and a spending limit come as a plain refusal of the request, but they are a usage limit: the
        // same request works again once credits are added or the limit resets.
        if (find_ci(message, "credit balance") != std::string_view::npos ||
            find_ci(message, "usage limit") != std::string_view::npos) {
            return {"credits",
                    "Claude's usage limit is reached: this account is out of credits, or a spending limit is set. "
                    "Check Plans & Billing at console.anthropic.com."};
        }
        return {"bad_request", short_text("Claude refused the request: " + (message.empty() ? "no reason given" : message))};
    }
    if (type == "overloaded_error" || type == "api_error" || (type.empty() && status >= 500)) {
        return {"server", "Claude is busy or unavailable right now. Try again shortly."};
    }
    if (!message.empty()) return {"other", short_text(message)};
    return {"other", "Claude answered with HTTP " + std::to_string(status) + "."};
}

UpstreamError error_for_status(int status, std::string_view body) {
    std::string type, message;
    Json j;
    if (Json::parse(body, j)) {
        const Json& error = j.at("error");
        type = error.get_str("type");
        message = error.get_str("message");
    }
    return error_for_type(type, message, status);
}

void SseParser::feed(std::string_view chunk,
                     const std::function<void(const std::string&, const std::string&)>& on_event) {
    for (char c : chunk) {
        if (c != '\n') {
            line_ += c;
            continue;
        }
        if (!line_.empty() && line_.back() == '\r') line_.pop_back();
        if (line_.empty()) {
            if (!data_.empty()) {
                data_.pop_back();  // the last newline
                on_event(event_, data_);
            }
            event_.clear();
            data_.clear();
        } else if (line_[0] != ':') {
            size_t colon = line_.find(':');
            std::string field = line_.substr(0, colon);
            std::string value = colon == std::string::npos ? "" : line_.substr(colon + 1);
            if (!value.empty() && value[0] == ' ') value.erase(0, 1);
            if (field == "event") event_ = value;
            if (field == "data") data_ += value + '\n';
        }
        line_.clear();
    }
}

namespace {

struct Handle {
    HINTERNET h = nullptr;
    Handle() = default;
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() {
        if (h) WinHttpCloseHandle(h);
    }
};

UpstreamError network_error(DWORD code) {
    if (code == ERROR_WINHTTP_TIMEOUT) return {"network", "Claude took too long to answer. Try again."};
    return {"network", "Could not reach the Claude API. Check your internet connection."};
}

// One request and its response. Errors are reported through GetLastError codes.
struct Exchange {
    Handle session, connect, request;
    int status = 0;
    long long retry_after = -1;  // seconds

    bool open(const ApiEndpoint& ep, const std::string& key, const std::string& body, bool streaming, DWORD& error) {
        const auto failed = [&] {
            error = GetLastError();
            return false;
        };
        session.h = WinHttpOpen(L"Aether/1.0", ep.secure ? WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY : WINHTTP_ACCESS_TYPE_NO_PROXY,
                                WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!session.h) return failed();
        // resolve, connect, send, receive (per read)
        WinHttpSetTimeouts(session.h, 0, 30000, 60000, streaming ? 600000 : 30000);
        connect.h = WinHttpConnect(session.h, widen(ep.host).c_str(), ep.port, 0);
        if (!connect.h) return failed();
        request.h = WinHttpOpenRequest(connect.h, L"POST", L"/v1/messages", nullptr, WINHTTP_NO_REFERER,
                                       WINHTTP_DEFAULT_ACCEPT_TYPES, ep.secure ? WINHTTP_FLAG_SECURE : 0);
        if (!request.h) return failed();
        // Never follow a redirect: the key header must not travel anywhere else.
        DWORD policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        WinHttpSetOption(request.h, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof policy);
        std::wstring headers = L"content-type: application/json\r\nanthropic-version: 2023-06-01\r\nx-api-key: " +
                               widen(key) + L"\r\n";
        if (streaming) headers += L"accept: text/event-stream\r\n";
        DWORD size = static_cast<DWORD>(body.size());
        BOOL sent = WinHttpSendRequest(request.h, headers.c_str(), static_cast<DWORD>(-1L),
                                       const_cast<char*>(body.data()), size, size, 0);
        SecureZeroMemory(headers.data(), headers.size() * sizeof(wchar_t));
        if (!sent) return failed();
        if (!WinHttpReceiveResponse(request.h, nullptr)) return failed();
        DWORD code = 0, len = sizeof code;
        if (!WinHttpQueryHeaders(request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                 WINHTTP_HEADER_NAME_BY_INDEX, &code, &len, WINHTTP_NO_HEADER_INDEX)) {
            return failed();
        }
        status = static_cast<int>(code);
        wchar_t value[32];
        DWORD value_len = sizeof value;
        if (WinHttpQueryHeaders(request.h, WINHTTP_QUERY_CUSTOM, L"retry-after", value, &value_len,
                                WINHTTP_NO_HEADER_INDEX)) {
            wchar_t* end = nullptr;
            long long seconds = wcstoll(value, &end, 10);
            if (end != value && seconds >= 0) retry_after = seconds;
        }
        return true;
    }

    // Appends whatever has arrived. Returns bytes read, 0 at the end, -1 on error.
    int read(std::string& out, DWORD& error) {
        DWORD available = 0;
        if (!WinHttpQueryDataAvailable(request.h, &available)) {
            error = GetLastError();
            return -1;
        }
        if (available == 0) return 0;
        char buf[16384];
        DWORD got = 0;
        if (!WinHttpReadData(request.h, buf, std::min<DWORD>(available, sizeof buf), &got)) {
            error = GetLastError();
            return -1;
        }
        out.append(buf, got);
        return static_cast<int>(got);
    }

    std::string read_all(size_t cap) {
        std::string body;
        DWORD error = 0;
        while (body.size() < cap && read(body, error) > 0) {
        }
        return body;
    }
};

bool retryable_status(int s) { return s == 429 || s == 500 || s == 502 || s == 503 || s == 529; }

// Waits before a retry; returns false if cancelled meanwhile.
bool wait_to_retry(int attempt, long long retry_after, const std::function<bool()>& cancelled) {
    long long ms = retry_after >= 0 ? std::min(retry_after, 20LL) * 1000 : 500LL << attempt;
    for (long long waited = 0; waited < ms; waited += 50) {
        if (cancelled()) return false;
        Sleep(50);
    }
    return !cancelled();
}

// Removes the key from a message, in case a server ever echoed it back.
UpstreamError scrub(UpstreamError e, const std::string& key) {
    size_t at;
    while (!key.empty() && (at = e.message.find(key)) != std::string::npos) e.message.replace(at, key.size(), "(key)");
    return e;
}

constexpr int kRetries = 2;

}  // namespace

std::optional<UpstreamError> Upstream::stream(const std::string& api_key, Json body,
                                              const std::function<bool(const std::string&)>& on_text,
                                              const std::function<bool()>& cancelled, Usage& usage) const {
    body.set("stream", true);
    const std::string payload = body.dump();
    for (int attempt = 0;; ++attempt) {
        if (cancelled()) return std::nullopt;
        Exchange ex;
        DWORD error = 0;
        if (!ex.open(endpoint_, api_key, payload, true, error)) {
            // Failures to connect are worth another try; timeouts are not.
            if (attempt < kRetries && error != ERROR_WINHTTP_TIMEOUT) {
                if (!wait_to_retry(attempt, -1, cancelled)) return std::nullopt;
                continue;
            }
            return network_error(error);
        }
        if (ex.status != 200) {
            std::string text = ex.read_all(64 * 1024);
            if (attempt < kRetries && retryable_status(ex.status)) {
                if (!wait_to_retry(attempt, ex.retry_after, cancelled)) return std::nullopt;
                continue;
            }
            return scrub(error_for_status(ex.status, text), api_key);
        }

        SseParser parser;
        std::optional<UpstreamError> failure;
        bool finished = false, stopped = false;
        // The blocks of the reply that are open, by index. The words of a web search stream in as pieces of JSON, so
        // they are collected until their block ends.
        struct OpenBlock {
            bool search = false;
            std::string input;
        };
        std::map<long long, OpenBlock> open;
        bool had_text = false;       // some text has been sent on
        bool new_paragraph = false;  // text that follows a search starts on a new paragraph
        char last_char = 0;
        const auto on_event = [&](const std::string&, const std::string& data) {
            if (failure || stopped || finished) return;
            Json j;
            if (!Json::parse(data, j)) return;
            std::string type = j.get_str("type");
            if (type == "message_start") {
                usage.input_tokens = j.at("message").at("usage").at("input_tokens").integer(-1);
            } else if (type == "content_block_start") {
                const Json& block = j.at("content_block");
                const std::string kind = block.get_str("type");
                OpenBlock& entry = open[j.at("index").integer(-1)];
                entry.search = kind == "server_tool_use" && block.get_str("name") == "web_search";
                if (kind == "server_tool_use" || kind == "web_search_tool_result") new_paragraph = had_text;
                if (kind == "web_search_tool_result" && usage.on_sources && block.at("content").is_array()) {
                    // A failed search has an error object here instead of a list: it finds nothing.
                    std::vector<Source> found;
                    for (const Json& item : block.at("content").items()) {
                        if (item.get_str("type") != "web_search_result" || item.get_str("url").empty()) continue;
                        found.push_back(Source{item.get_str("url"), item.get_str("title"), false});
                    }
                    if (!found.empty()) usage.on_sources(found);
                }
            } else if (type == "content_block_delta") {
                const Json& delta = j.at("delta");
                const std::string kind = delta.get_str("type");
                if (kind == "text_delta") {
                    std::string text = delta.get_str("text");
                    if (text.empty()) return;
                    if (new_paragraph && last_char != '\n' && text.front() != '\n') text.insert(0, "\n\n");
                    new_paragraph = false;
                    had_text = true;
                    last_char = text.back();
                    if (!on_text(text)) stopped = true;
                } else if (kind == "thinking_delta") {
                    std::string text = delta.get_str("thinking");
                    if (!text.empty() && usage.on_thought) usage.on_thought(text);
                } else if (kind == "input_json_delta") {
                    const auto it = open.find(j.at("index").integer(-1));
                    if (it != open.end() && it->second.search && it->second.input.size() < 8192) {
                        it->second.input += delta.get_str("partial_json");
                    }
                } else if (kind == "citations_delta") {
                    const Json& citation = delta.at("citation");
                    if (usage.on_sources && !citation.get_str("url").empty()) {
                        usage.on_sources({Source{citation.get_str("url"), citation.get_str("title"), true}});
                    }
                }
            } else if (type == "content_block_stop") {
                const auto it = open.find(j.at("index").integer(-1));
                if (it == open.end()) return;
                if (it->second.search && usage.on_search) {
                    Json input;
                    if (Json::parse(it->second.input, input)) {
                        const std::string query = input.get_str("query");
                        if (!query.empty()) usage.on_search(query);
                    }
                }
                open.erase(it);
            } else if (type == "message_delta") {
                std::string reason = j.at("delta").get_str("stop_reason");
                if (!reason.empty()) usage.stop_reason = reason;
                const Json& out = j.at("usage").at("output_tokens");
                if (out.is_number()) usage.output_tokens = out.integer();
            } else if (type == "message_stop") {
                finished = true;
            } else if (type == "error") {
                const Json& e = j.at("error");
                failure = scrub(error_for_type(e.get_str("type"), e.get_str("message"), 500), api_key);
            }
        };

        std::string chunk;
        while (!finished) {
            if (cancelled()) return std::nullopt;
            chunk.clear();
            int n = ex.read(chunk, error);
            if (n < 0) return UpstreamError{"network", "The connection to Claude was lost before the reply was finished."};
            if (n == 0) break;
            parser.feed(chunk, on_event);
            if (failure) return failure;
            if (stopped) return std::nullopt;
        }
        if (!finished) return UpstreamError{"network", "The connection to Claude was lost before the reply was finished."};
        return std::nullopt;
    }
}

std::optional<UpstreamError> Upstream::ping(const std::string& api_key, const std::string& model) const {
    Json message = Json::object();
    message.set("role", "user");
    message.set("content", "Reply with the word OK.");
    Json messages = Json::array();
    messages.push(std::move(message));
    Json body = Json::object();
    body.set("model", model);
    body.set("max_tokens", 16);
    body.set("messages", std::move(messages));

    Exchange ex;
    DWORD error = 0;
    if (!ex.open(endpoint_, api_key, body.dump(), false, error)) return network_error(error);
    if (ex.status != 200) return scrub(error_for_status(ex.status, ex.read_all(64 * 1024)), api_key);
    return std::nullopt;
}

}  // namespace aether
