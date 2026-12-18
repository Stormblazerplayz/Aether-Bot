#include "upstream.h"

#include <windows.h>
#include <winhttp.h>

#include <algorithm>
#include <charconv>

#include "config.h"
#include "local_engine.h"
#include "computer.h"
#include "tools.h"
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
    const std::string model = body.get_str("model");
    if (local_route_ && (config::is_local_model_id(model) || config::is_plan_model_id(model))) {
        return local_route_(body, on_text, cancelled, usage);  // reads aetherToolsOnly itself
    }
    if (local_) return local_->stream(body, on_text, cancelled, usage);

    // The computer tool goes only to a reply the person asked for (never a background step), and only on this route.
    const bool no_computer = body.find("aetherNoComputer") != nullptr;
    body.erase("aetherNoComputer");
    std::vector<ToolSpec> specs = tools_ && !body.find("tools") ? tools_->enabled_tools(!no_computer) : std::vector<ToolSpec>{};
    if (const Json* only = body.find("aetherToolsOnly")) {
        // A voice session: only the tools named here (and switched on) are offered, and only these may run.
        std::vector<ToolSpec> kept;
        for (const ToolSpec& spec : specs) {
            for (const Json& name : only->items()) {
                if (name.is_string() && name.str() == spec.name) kept.push_back(spec);
            }
        }
        specs = std::move(kept);
        body.erase("aetherToolsOnly");
    }
    if (!specs.empty()) body.set("tools", anthropic_tools(specs));
    bool computer_on = false;
    for (const ToolSpec& spec : specs) computer_on = computer_on || spec.name == "computer";
    // One reply is one computer-use task: the action count starts again, and the on-screen frame goes when it ends.
    struct ReplyScope {
        const ToolBox* box;
        ~ReplyScope() { if (box) box->end_reply(); }
    } scope{computer_on ? tools_.get() : nullptr};
    if (computer_on) {
        tools_->begin_reply();
        static const char* kNote =
            "You can use the computer tool to look at the person's screen and use their mouse and keyboard. Say in one "
            "short line what you are about to do before you do it. Work in the app they asked about, take a screenshot "
            "to check the result of a step, and stop and ask when something is unclear, looks risky, or asks for a "
            "password, payment or personal details. A small Aether bar sits at the top centre of the screen: never click "
            "it, and Aether's own windows cannot be used. The person can press Stop (or Ctrl+Alt+Space) at any time; if "
            "they do, stop at once and say what is left. At most 40 actions fit in one reply.";
        const Json* sys = body.find("system");
        if (sys && sys->is_string()) {
            body.set("system", sys->str().empty() ? std::string(kNote) : sys->str() + "\n\n" + kNote);
        } else if (sys && sys->is_array()) {
            Json block = Json::object();
            block.set("type", "text");
            block.set("text", kNote);
            body.find("system")->push(std::move(block));
        } else {
            body.set("system", std::string(kNote));
        }
    }
    int calls = 0;
    int computer_calls = 0;
    long long output_total = 0;
    for (;;) {
        Json blocks = Json::array();
        Usage round;
        if (auto error = stream_once(api_key, body, on_text, cancelled, round, blocks)) return error;
        if (usage.input_tokens < 0) usage.input_tokens = round.input_tokens;
        if (round.output_tokens > 0) output_total += round.output_tokens;
        usage.output_tokens = output_total > 0 ? output_total : round.output_tokens;
        usage.stop_reason = round.stop_reason;
        if (cancelled() || round.stop_reason != "tool_use" || specs.empty()) return std::nullopt;

        // Claude asked for tools: run each, tell the reader, and send the results back.
        Json results = Json::array();
        for (const Json& block : blocks.items()) {
            if (block.get_str("type") != "tool_use") continue;
            const std::string name = block.get_str("name");
            const Json& input = block.at("input");
            const bool member = block.get_str("toolset_name") == "computer";  // a member of the computer toolset
            bool offered = false;
            for (const ToolSpec& spec : specs) offered = offered || spec.name == (member ? "computer" : name);
            ToolResult result{false, "Only " + std::to_string(ToolBox::kMaxCallsPerReply) +
                                         " tool calls fit in one reply. Answer with what you have now."};
            if (!offered) {
                result = ToolResult{false, "That tool is not available in this session."};
            } else if (member) {
                // The limit of 40 actions per task is the gate's; they do not count against the 12.
                if (++computer_calls > 60) {
                    result = ToolResult{false, "That is enough computer actions for one reply. Say what is done and stop."};
                } else {
                    if (!on_text("\n\n_" + cu_describe(name, input) + "._\n\n")) {
                        usage.stop_reason = "stopped";
                        return std::nullopt;
                    }
                    result = tools_->run_computer(name, input);
                }
            } else if (calls < ToolBox::kMaxCallsPerReply) {
                ++calls;
                if (!on_text("\n\n_" + ToolBox::note(name, input) + "._\n\n")) {
                    usage.stop_reason = "stopped";
                    return std::nullopt;
                }
                result = tools_->run(name, input);
            }
            if (cancelled()) {
                usage.stop_reason = "stopped";
                return std::nullopt;
            }
            Json r = Json::object();
            r.set("type", "tool_result");
            r.set("tool_use_id", block.get_str("id"));
            if (member) r.set("toolset_name", "computer");
            if (!result.image.empty()) {
                Json content = Json::array();
                Json text = Json::object();
                text.set("type", "text");
                text.set("text", result.text.empty() ? std::string("(empty)") : result.text);
                content.push(std::move(text));
                Json source = Json::object();
                source.set("type", "base64");
                source.set("media_type", result.image_type.empty() ? std::string("image/jpeg") : result.image_type);
                source.set("data", result.image);
                Json image = Json::object();
                image.set("type", "image");
                image.set("source", std::move(source));
                content.push(std::move(image));
                r.set("content", std::move(content));
            } else {
                r.set("content", result.text.empty() ? std::string("(empty)") : result.text);
            }
            if (!result.ok) r.set("is_error", true);
            results.push(std::move(r));
        }
        if (results.size() == 0) return std::nullopt;
        Json assistant = Json::object();
        assistant.set("role", "assistant");
        assistant.set("content", std::move(blocks));
        Json user = Json::object();
        user.set("role", "user");
        user.set("content", std::move(results));
        body.find("messages")->push(std::move(assistant));
        body.find("messages")->push(std::move(user));
        if (computer_on) cu_prune_images(*body.find("messages"), 3);  // only the newest pictures stay
    }
}

std::optional<UpstreamError> Upstream::stream_once(const std::string& api_key, const Json& request,
                                                   const std::function<bool(const std::string&)>& on_text,
                                                   const std::function<bool()>& cancelled, Usage& usage,
                                                   Json& blocks) const {
    Json body = request;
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
        std::vector<Json> parts;           // the content blocks by index
        std::vector<std::string> inputs;   // a tool_use block's input JSON, as it arrives
        const auto at = [&](long long index) -> long long {
            if (index < 0 || index > 64) return -1;
            while (parts.size() <= static_cast<size_t>(index)) {
                parts.push_back(Json());
                inputs.emplace_back();
            }
            return index;
        };
        const auto on_event = [&](const std::string&, const std::string& data) {
            if (failure || stopped || finished) return;
            Json j;
            if (!Json::parse(data, j)) return;
            std::string type = j.get_str("type");
            if (type == "message_start") {
                usage.input_tokens = j.at("message").at("usage").at("input_tokens").integer(-1);
            } else if (type == "content_block_start") {
                long long i = at(j.at("index").integer(-1));
                const Json& block = j.at("content_block");
                if (i >= 0 && (block.get_str("type") == "text" || block.get_str("type") == "tool_use")) {
                    parts[static_cast<size_t>(i)] = block;
                    if (block.get_str("type") == "text") parts[static_cast<size_t>(i)].set("text", "");
                }
            } else if (type == "content_block_delta") {
                const Json& delta = j.at("delta");
                long long i = at(j.at("index").integer(-1));
                if (delta.get_str("type") == "text_delta") {
                    std::string text = delta.get_str("text");
                    if (i >= 0 && parts[static_cast<size_t>(i)].is_object()) {
                        parts[static_cast<size_t>(i)].set("text", parts[static_cast<size_t>(i)].get_str("text") + text);
                    }
                    if (!text.empty() && !on_text(text)) stopped = true;
                } else if (delta.get_str("type") == "input_json_delta" && i >= 0) {
                    if (inputs[static_cast<size_t>(i)].size() < 4 * 1024 * 1024) {
                        inputs[static_cast<size_t>(i)] += delta.get_str("partial_json");
                    }
                }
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
        for (size_t i = 0; i < parts.size(); ++i) {
            if (!parts[i].is_object()) continue;
            if (parts[i].get_str("type") == "tool_use") {
                Json input;
                if (inputs[i].empty() || !Json::parse(inputs[i], input) || !input.is_object()) input = Json::object();
                parts[i].set("input", std::move(input));
            } else if (parts[i].get_str("text").empty()) {
                continue;  // the API refuses an empty text block in a later request
            }
            blocks.push(parts[i]);
        }
        return std::nullopt;
    }
}

std::optional<UpstreamError> Upstream::ping(const std::string& api_key, const std::string& model) const {
    if (local_) return local_->ping();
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
