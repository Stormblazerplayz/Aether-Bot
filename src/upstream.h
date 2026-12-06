// The only code that talks to the Anthropic API (HTTPS through WinHTTP).
//
// C++ has no official Anthropic SDK, so this speaks the Messages API directly:
// POST /v1/messages with server-sent events. Errors become short kinds the page knows.
// Error messages never include the API key.
#pragma once

#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "json.h"

namespace aether {

struct UpstreamError {
    std::string kind;
    std::string message;
};

// A page the bot found on the web, or cited in its answer.
struct Source {
    std::string url;
    std::string title;
    bool cited = false;  // the answer points at it (not only found by the search)
};

// What a request reports besides its text. The callbacks are set by the caller before the request and are called on
// the request's thread, in the order things arrive. A request that has none of them set simply skips that part.
struct Usage {
    std::string stop_reason;
    long long input_tokens = -1;  // -1: not reported
    long long output_tokens = -1;
    std::function<void(const std::string&)> on_thought;            // a piece of the thinking summary
    std::function<void(const std::string&)> on_search;             // the words of one web search the model made
    std::function<void(const std::vector<Source>&)> on_sources;    // pages a search found, or the answer cites
    // Claude's usage limit was reached and a model on this PC (its Ollama tag) writes the reply instead; kind is "rate"
    // or "credits" (see fallback.h). Called before the first word.
    std::function<void(const std::string& tag, const std::string& kind)> on_fallback;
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

    // Where the Messages API is (a stand-in on this PC in tests). The Console's agents are reached the same way.
    const ApiEndpoint& endpoint() const { return endpoint_; }

    // Streams a reply. body is the request without "stream". on_text receives each piece and
    // returns false to stop. cancelled() is checked between reads and while waiting to retry.
    // Returns nothing on success (or when stopped). Text from different blocks (before and after a web search)
    // arrives as one text, with a blank line between. The thinking summary, the web searches the model made and the
    // pages they found go to the callbacks in usage, when those are set (see Usage).
    std::optional<UpstreamError> stream(const std::string& api_key, Json body,
                                        const std::function<bool(const std::string&)>& on_text,
                                        const std::function<bool()>& cancelled, Usage& usage) const;

    // One tiny request to check the key and model.
    std::optional<UpstreamError> ping(const std::string& api_key, const std::string& model) const;

private:
    ApiEndpoint endpoint_;
};

}  // namespace aether
