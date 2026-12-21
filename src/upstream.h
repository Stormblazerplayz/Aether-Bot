// The only code that talks to the Anthropic API (HTTPS through WinHTTP).
//
// C++ has no official Anthropic SDK, so this speaks the Messages API directly:
// POST /v1/messages with server-sent events. Errors become short kinds the page knows.
// Error messages never include the API key.
#pragma once

#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

#include "json.h"

namespace aether {

class LocalEngine;
class ToolBox;

struct UpstreamError {
    std::string kind;
    std::string message;
};

struct Usage {
    std::string stop_reason;
    long long input_tokens = -1;  // -1: not reported
    long long output_tokens = -1;
    int tool_uses = 0;  // tool calls the Claude CLI reported in this reply: a reply that ran tools is work (eta.h)
};

struct ApiEndpoint {
    std::string host = "api.anthropic.com";
    unsigned short port = 443;
    bool secure = true;
};

// AETHER_API_BASE can point the app at a stand-in API for testing, but only on this PC:
// anything other than http://127.0.0.1:port or http://localhost:port is ignored.
std::optional<ApiEndpoint> parse_loopback_base(std::string_view url);

UpstreamError error_for_status(int status, std::string_view body);
UpstreamError error_for_type(const std::string& type, const std::string& message, int status);

// Splits a text/event-stream into events. Bytes may arrive split anywhere.
class SseParser {
public:
    void feed(std::string_view chunk,
              const std::function<void(const std::string& event, const std::string& data)>& on_event);

private:
    std::string line_;
    std::string event_;
    std::string data_;
};

class Upstream {
public:
    explicit Upstream(ApiEndpoint endpoint = {}) : endpoint_(std::move(endpoint)) {}

    // Sends every request to a model on this PC instead of to Claude (see local_engine.h).
    void use_local(std::shared_ptr<LocalEngine> engine) { local_ = std::move(engine); }
    bool is_local() const { return local_ != nullptr; }

    // Chooses the backend for a model on this PC (an id from config::is_local_model_id) or a Claude
    // plan model (config::is_plan_model_id). The app sets it; a request for any other model still goes
    // to Claude.
    using LocalRoute = std::function<std::optional<UpstreamError>(
        const Json& body, const std::function<bool(const std::string&)>& on_text,
        const std::function<bool()>& cancelled, Usage& usage)>;
    void set_local_route(LocalRoute route) { local_route_ = std::move(route); }

    // The tools a Claude API model may use (see tools.h). Without it, or with every tool off, a
    // reply is plain text as before.
    void set_tools(std::shared_ptr<ToolBox> tools) { tools_ = std::move(tools); }

    // Streams a reply. body is the request without "stream". on_text receives each piece and
    // returns false to stop. cancelled() is checked between reads and while waiting to retry.
    // Returns nothing on success (or when stopped).
    std::optional<UpstreamError> stream(const std::string& api_key, Json body,
                                        const std::function<bool(const std::string&)>& on_text,
                                        const std::function<bool()>& cancelled, Usage& usage) const;

    // One tiny request to check the key and model.
    std::optional<UpstreamError> ping(const std::string& api_key, const std::string& model) const;

private:
    ApiEndpoint endpoint_;
    // One request to the Messages API. On success, blocks holds the reply's content blocks (text and
    // tool_use) for a following round.
    std::optional<UpstreamError> stream_once(const std::string& api_key, const Json& body,
                                             const std::function<bool(const std::string&)>& on_text,
                                             const std::function<bool()>& cancelled, Usage& usage, Json& blocks) const;

    std::shared_ptr<LocalEngine> local_;
    LocalRoute local_route_;
    std::shared_ptr<ToolBox> tools_;
};

}  // namespace aether
