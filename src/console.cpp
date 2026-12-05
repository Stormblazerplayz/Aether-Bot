// The Lightning console: a bot with Lightning answers through an agent made on the Claude Console (a Managed Agent).
//
// Plain HTTPS through WinHTTP, the same way upstream.cpp talks to the Messages API, with the saved key as x-api-key.
// What this file relies on, from the Managed Agents docs (the curl, events and API reference pages):
// - Every request sends x-api-key, anthropic-version 2026-10-21 and anthropic-beta managed-agents-2026-04-01.
//   upstream.cpp sends 2023-06-01 for Messages; the two APIs are versioned separately.
// - GET /v1/agents and GET /v1/environments take limit and answer {"data": [...]}. Each item has id, name and
//   archived_at (null while live). A page is followed by next_page (sent as page=) or, when has_more is true, by
//   last_id (sent as after_id=).
// - POST /v1/sessions takes {"agent": "agent_...", "environment_id": "env_...", "title": "..."} and answers the
//   session, whose id starts with sesn_.
// - POST /v1/sessions/{id}/events takes {"events": [{"type": "user.message", "content": [{"type": "text",
//   "text": "..."}]}]}. An event {"type": "user.interrupt"} stops a running turn.
// - GET /v1/sessions/{id}/events/stream is server-sent events: event: and data: lines, the data a JSON object with
//   "type". It has no replay, so it is opened before the message is sent. With event_deltas[]=agent.message (the
//   brackets percent-encoded) it also sends event_start {event: {type, id}} and event_delta {event_id, delta:
//   {index, content: {type, text}}} while the text is written. The buffered agent.message (content: [{type, text}])
//   comes last and is the record: only the part not yet passed on is sent.
// - A turn ends at session.status_idle, unless stop_reason.type is requires_action (the agent waits for a tool
//   answer this file cannot give), or at session.status_terminated. session.error carries error.message. span.*
//   events and echoes of user.message are not reply text.
// - Errors are {"type": "error", "error": {"type", "message"}, "request_id"}. 404 is a missing object and 409 a
//   conflict. Messages never include the key; the key is scrubbed from them anyway.
//
// The session is made on the chat's first turn and its id is saved with the chat (save_session). Later turns reuse
// it. When the Console no longer knows that session, a new one is made once and the message is sent again.
#include "console.h"

#include <windows.h>
#include <winhttp.h>

#include <algorithm>
#include <cstddef>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "json.h"
#include "sha256.h"
#include "upstream.h"
#include "util.h"

namespace aether {

namespace {

constexpr size_t kMaxIdChars = 100;                 // after the agent_ or env_ prefix
constexpr size_t kMaxSessionIdChars = 200;          // a session id that goes into a URL path
constexpr size_t kMaxAnswer = 4 * 1024 * 1024;      // a whole answer (a page of agents can be large)
constexpr size_t kMaxErrorBody = 64 * 1024;         // an error answer, read for its message
constexpr size_t kNameChars = 60;                   // a name shown in the lookup
constexpr size_t kMaxListed = 200;                  // agents and environments shown, each
constexpr int kPageSize = 50;
constexpr int kMaxPages = 10;

struct Handle {
    HINTERNET h = nullptr;
    Handle() = default;
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() {
        if (h) WinHttpCloseHandle(h);
    }
};

bool id_char(char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
}

// An id that may go into a URL path: letters, digits, - and _ only.
bool safe_id(const std::string& id) {
    if (id.empty() || id.size() > kMaxSessionIdChars) return false;
    for (char c : id) {
        if (!id_char(c)) return false;
    }
    return true;
}

// A Console id: the prefix, then one to kMaxIdChars characters, each of them letters, digits, - or _.
bool console_id(const std::string& id, std::string_view prefix) {
    if (id.size() <= prefix.size() || id.compare(0, prefix.size(), prefix) != 0) return false;
    if (id.size() - prefix.size() > kMaxIdChars) return false;
    for (size_t i = prefix.size(); i < id.size(); ++i) {
        if (!id_char(id[i])) return false;
    }
    return true;
}

UpstreamError network_error(DWORD code) {
    if (code == ERROR_WINHTTP_TIMEOUT) return {"network", "The Console took too long to answer. Try again."};
    return {"network", "Could not reach the Claude Console. Check your internet connection."};
}

// Removes the key from a message, in case a server ever echoed it back.
UpstreamError scrub(UpstreamError e, const std::string& key) {
    if (key.empty()) return e;
    size_t from = 0;
    size_t at = 0;
    while ((at = e.message.find(key, from)) != std::string::npos) {
        e.message.replace(at, key.size(), "(key)");
        from = at + 5;  // past the "(key)" that just replaced it
    }
    return e;
}

// The text with its spaces collapsed, cut to limit characters with a dot-dot-dot when it is longer.
std::string short_text(const std::string& text, size_t limit) {
    std::string t = collapse_spaces(text);
    if (utf8_count(t) <= limit) return t;
    return utf8_prefix(t, limit - 1) + "\xE2\x80\xA6";
}

// The short reason for an answer that is not a success. Never contains the key.
UpstreamError console_error(int status, const std::string& body, const std::string& key) {
    std::string type, message;
    Json j;
    if (Json::parse(body, j)) {
        const Json& error = j.at("error");
        type = error.get_str("type");
        message = error.get_str("message");
    }
    UpstreamError e;
    if (status == 404) {
        e = {"bad_request", "The Console could not find that agent, environment or session."};
    } else if (status == 403) {
        e = {"forbidden", "This key cannot use that Console agent or environment."};
    } else if (status == 409) {
        e = {"other", "The Console is busy with that session. Wait a moment, then try again."};
    } else if (status == 400 || type == "invalid_request_error") {
        const std::string reason = message.empty() ? std::string("no reason given") : message;
        e = {"bad_request", "The Console refused the request: " + short_text(reason, 200)};
    } else {
        e = error_for_type(type, message, status);
    }
    return scrub(std::move(e), key);
}

// One request to the Console, on its own WinHTTP session so its timeouts are its own. Send it, then read the reply.
class ConsoleCall {
public:
    // Opens the request and sends it. A streaming request is read later, with receive() and read().
    bool send(const ApiEndpoint& ep, const std::string& key, const wchar_t* verb, const std::string& path,
              const std::string& body, bool streaming, DWORD& error) {
        const auto failed = [&] {
            error = GetLastError();
            return false;
        };
        const DWORD access = ep.secure ? WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY : WINHTTP_ACCESS_TYPE_NO_PROXY;
        session_.h = WinHttpOpen(L"Aether/1.0", access, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!session_.h) return failed();
        WinHttpSetTimeouts(session_.h, 0, 30000, 30000, streaming ? 600000 : 30000);
        connect_.h = WinHttpConnect(session_.h, widen(ep.host).c_str(), ep.port, 0);
        if (!connect_.h) return failed();
        const std::wstring object = widen(path);
        request_.h = WinHttpOpenRequest(connect_.h, verb, object.c_str(), nullptr, WINHTTP_NO_REFERER,
                                        WINHTTP_DEFAULT_ACCEPT_TYPES, ep.secure ? WINHTTP_FLAG_SECURE : 0);
        if (!request_.h) return failed();
        // Never follow a redirect: the key header must not travel anywhere else.
        DWORD policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        WinHttpSetOption(request_.h, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof policy);
        std::wstring headers = L"content-type: application/json\r\n"
                               L"anthropic-version: 2026-10-21\r\n"
                               L"anthropic-beta: managed-agents-2026-04-01\r\n"
                               L"x-api-key: " +
                               widen(key) + L"\r\n";
        if (streaming) headers += L"accept: text/event-stream\r\n";
        const DWORD size = static_cast<DWORD>(body.size());
        char* data = body.empty() ? nullptr : const_cast<char*>(body.data());
        const BOOL sent =
            WinHttpSendRequest(request_.h, headers.c_str(), static_cast<DWORD>(-1L), data, size, size, 0);
        SecureZeroMemory(headers.data(), headers.size() * sizeof(wchar_t));
        if (!sent) return failed();
        return true;
    }

    // Waits for the status line. False, with the Windows error, when the Console did not answer.
    bool receive(DWORD& error) {
        if (!WinHttpReceiveResponse(request_.h, nullptr)) {
            error = GetLastError();
            return false;
        }
        DWORD code = 0, len = sizeof code;
        if (!WinHttpQueryHeaders(request_.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                 WINHTTP_HEADER_NAME_BY_INDEX, &code, &len, WINHTTP_NO_HEADER_INDEX)) {
            error = GetLastError();
            return false;
        }
        status_ = static_cast<int>(code);
        return true;
    }

    int status() const { return status_; }

    // Appends whatever has arrived. Returns the bytes added, 0 at the end and -1 on error.
    int read(std::string& out, DWORD& error) {
        DWORD available = 0;
        if (!WinHttpQueryDataAvailable(request_.h, &available)) {
            error = GetLastError();
            return -1;
        }
        if (available == 0) return 0;
        char buf[16384];
        DWORD got = 0;
        if (!WinHttpReadData(request_.h, buf, std::min<DWORD>(available, sizeof buf), &got)) {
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

private:
    Handle session_, connect_, request_;
    int status_ = 0;
};

struct Answer {
    int status = 0;
    std::string body;
};

// One request that waits for the whole answer. Only a failure to reach the Console is an error here.
std::optional<UpstreamError> request_answer(const ApiEndpoint& ep, const std::string& key, const wchar_t* verb,
                                            const std::string& path, const std::string& body, Answer& answer) {
    ConsoleCall call;
    DWORD error = 0;
    if (!call.send(ep, key, verb, path, body, false, error) || !call.receive(error)) return network_error(error);
    answer.status = call.status();
    answer.body = call.read_all(kMaxAnswer);
    return std::nullopt;
}

// Percent-encodes a page cursor for the query string.
std::string encode_query(const std::string& text) {
    static constexpr char kHex[] = "0123456789ABCDEF";
    std::string out;
    for (unsigned char c : text) {
        if (id_char(static_cast<char>(c)) || c == '.' || c == '~') {
            out += static_cast<char>(c);
        } else {
            out += '%';
            out += kHex[c >> 4];
            out += kHex[c & 15];
        }
    }
    return out;
}

// The name to show for a listed item: its name, or its id when it has none.
std::string display_name(const Json& item, const std::string& id) {
    const std::string name = short_text(item.get_str("name"), kNameChars);
    return name.empty() ? id : name;
}

// Reads every page of one list (agents or environments) and keeps the live items. False, with the reason, when a
// page fails.
bool list_items(const ApiEndpoint& ep, const std::string& key, const std::string& path,
                std::vector<ConsoleLookup::Item>& items, std::string& problem) {
    std::string cursor_name, cursor;
    for (int page = 0; page < kMaxPages && items.size() < kMaxListed; ++page) {
        std::string target = path + "?limit=" + std::to_string(kPageSize);
        if (!cursor.empty()) target += "&" + cursor_name + "=" + encode_query(cursor);
        Answer answer;
        if (auto error = request_answer(ep, key, L"GET", target, "", answer)) {
            problem = error->message;
            return false;
        }
        if (answer.status != 200) {
            problem = console_error(answer.status, answer.body, key).message;
            return false;
        }
        Json j;
        if (!Json::parse(answer.body, j) || !j.at("data").is_array()) {
            problem = "The Console sent an answer that Aether could not read.";
            return false;
        }
        std::string last_id;
        for (const Json& item : j.at("data").items()) {
            const std::string id = item.get_str("id");
            if (id.empty()) continue;
            last_id = id;
            if (item.at("archived_at").is_null() && items.size() < kMaxListed) {
                items.push_back({id, display_name(item, id)});
            }
        }
        const std::string next = j.get_str("next_page");
        const std::string after = j.get_str("last_id", last_id);
        if (!next.empty()) {
            cursor_name = "page";
            cursor = next;
        } else if (j.at("has_more").boolean() && !after.empty()) {
            cursor_name = "after_id";
            cursor = after;
        } else {
            break;
        }
    }
    return true;
}

// The text of the newest user message in a Messages-style request. Empty when there is none.
std::string last_user_text(const Json& request) {
    const Json& messages = request.at("messages");
    if (!messages.is_array()) return {};
    const auto& items = messages.items();
    for (size_t i = items.size(); i-- > 0;) {
        if (items[i].get_str("role") != "user") continue;
        const Json& content = items[i].at("content");
        if (content.is_string()) return content.str();
        std::string text;
        if (content.is_array()) {
            for (const Json& block : content.items()) {
                if (block.get_str("type") != "text") continue;
                if (!text.empty()) text += '\n';
                text += block.get_str("text");
            }
        }
        return text;
    }
    return {};
}

// The user.message event that carries one piece of text.
Json user_message(const std::string& text) {
    Json block = Json::object();
    block.set("type", "text");
    block.set("text", text);
    Json content = Json::array();
    content.push(std::move(block));
    Json message = Json::object();
    message.set("type", "user.message");
    message.set("content", std::move(content));
    return message;
}

// {"events": [event]}: the body of a send-events call.
std::string events_body(Json event) {
    Json events = Json::array();
    events.push(std::move(event));
    Json body = Json::object();
    body.set("events", std::move(events));
    return body.dump();
}

// Asks the Console to stop the running turn of a session. Best effort: the answer is not needed.
void send_interrupt(const ApiEndpoint& ep, const std::string& key, const std::string& session_id) {
    Json event = Json::object();
    event.set("type", "user.interrupt");
    Answer answer;
    request_answer(ep, key, L"POST", "/v1/sessions/" + session_id + "/events", events_body(std::move(event)), answer);
}

// Makes a session for the agent in its environment. Sets session_id, or says why it could not be made.
std::optional<UpstreamError> create_session(const ApiEndpoint& ep, const std::string& key, const ConsoleAgent& agent,
                                            std::string& session_id) {
    Json body = Json::object();
    body.set("agent", agent.agent_id);
    body.set("environment_id", agent.environment_id);
    body.set("title", "Aether chat");
    Answer answer;
    if (auto error = request_answer(ep, key, L"POST", "/v1/sessions", body.dump(), answer)) return error;
    if (answer.status < 200 || answer.status > 299) return console_error(answer.status, answer.body, key);
    Json j;
    session_id = Json::parse(answer.body, j) ? j.get_str("id") : std::string();
    if (!safe_id(session_id)) {
        session_id.clear();
        return UpstreamError{"other", "The Console did not make a session. Try again."};
    }
    return std::nullopt;
}

// What the stream has said about the turn being read. Text goes to on_text as it arrives.
struct Reply {
    Reply(const std::function<bool(const std::string&)>& callback, const std::string& api_key)
        : on_text(callback), key(api_key) {}

    const std::function<bool(const std::string&)>& on_text;
    const std::string& key;
    std::map<std::string, std::map<size_t, std::string>> previews;  // message id -> content index -> text passed on
    std::string current;                 // the message the last text came from
    bool started = false;                // the turn has begun; an idle before this belongs to an earlier turn
    bool finished = false;               // the turn is over: idle, terminated, or stopped
    bool stopped = false;                // on_text said stop
    std::string stop_reason;             // from the idle or terminated event that ended the turn
    std::optional<UpstreamError> error;  // the first session.error
};

void stop_reply(Reply& reply) {
    reply.stopped = true;
    reply.finished = true;
}

// Passes one piece of reply text on, with a blank line before the text of a new message.
void pass_on(Reply& reply, const std::string& message_id, const std::string& piece) {
    if (piece.empty() || reply.stopped) return;
    if (!reply.current.empty() && reply.current != message_id) {
        if (!reply.on_text("\n\n")) {
            stop_reply(reply);
            return;
        }
    }
    reply.current = message_id;
    if (!reply.on_text(piece)) stop_reply(reply);
}

// Takes the preview of one message out of the reply: the text already passed on, by content index.
std::map<size_t, std::string> take_preview(Reply& reply, const std::string& message_id) {
    const auto found = reply.previews.find(message_id);
    if (found == reply.previews.end()) return {};
    std::map<size_t, std::string> out = std::move(found->second);
    reply.previews.erase(found);
    return out;
}

// Reads one event from the stream (its JSON data) and passes on the reply text in it.
void take_event(Reply& reply, const std::string& data) {
    Json j;
    if (reply.finished || !Json::parse(data, j)) return;
    const std::string type = j.get_str("type");
    if (type == "event_start") {
        reply.started = true;
        reply.previews[j.at("event").get_str("id")];  // a preview has begun for this message
    } else if (type == "event_delta") {
        reply.started = true;
        const std::string id = j.get_str("event_id");
        const Json& delta = j.at("delta");
        const Json& content = delta.at("content");
        const long long index = delta.at("index").integer(-1);
        const std::string piece = content.get_str("type") == "text" ? content.get_str("text") : std::string();
        if (index < 0 || piece.empty()) return;
        reply.previews[id][static_cast<size_t>(index)] += piece;
        pass_on(reply, id, piece);
    } else if (type == "agent.message") {
        reply.started = true;
        const std::string id = j.get_str("id");
        const std::map<size_t, std::string> previewed = take_preview(reply, id);
        const Json& content = j.at("content");
        for (size_t i = 0; content.is_array() && i < content.size(); ++i) {
            const Json& block = content.items()[i];
            if (block.get_str("type") != "text") continue;
            const std::string whole = block.get_str("text");
            std::string_view done;
            const auto sent = previewed.find(i);
            if (sent != previewed.end()) done = sent->second;
            if (done.empty()) {
                pass_on(reply, id, whole);
            } else if (whole.size() > done.size() && whole.compare(0, done.size(), done) == 0) {
                pass_on(reply, id, whole.substr(done.size()));  // only the part the preview did not send
            }
        }
    } else if (type == "span.model_request_end") {
        reply.previews.clear();  // a preview whose message never came is closed here
    } else if (type == "session.error") {
        reply.started = true;
        if (!reply.error) {
            const std::string message = j.at("error").get_str("message");
            const std::string text = message.empty() ? std::string("The Console reported an error. Try again.")
                                                     : "The Console reported an error: " + short_text(message, 200);
            reply.error = scrub(UpstreamError{"other", text}, reply.key);
        }
    } else if (type == "user.message" || type == "session.status_running" || type == "span.model_request_start") {
        reply.started = true;
    } else if (type == "session.status_idle") {
        if (!reply.started) return;  // left over from an earlier turn
        reply.stop_reason = j.at("stop_reason").get_str("type");
        reply.finished = true;
    } else if (type == "session.status_terminated") {
        reply.stop_reason = "terminated";
        reply.finished = true;
    }
}

// Why a turn that finished failed, if it did. The reason it ended and any session.error decide it.
std::optional<UpstreamError> turn_failure(const Reply& reply) {
    const std::string& reason = reply.stop_reason;
    if (reason == "requires_action") {
        return UpstreamError{"other", "The Console agent asked to use a tool, and Aether cannot approve it. "
                                      "The reply was stopped."};
    }
    if (reply.error && reason != "end_turn") return reply.error;
    if (reason == "retries_exhausted") {
        return UpstreamError{"other", "The Console could not finish the reply. Try again."};
    }
    if (reason == "budget_reached") {
        return UpstreamError{"other", "The Console paused the reply at its spending limit."};
    }
    return std::nullopt;
}

// The outcome of one message sent on a session.
struct PassResult {
    std::optional<UpstreamError> error;  // nullopt when the reply finished, or was stopped
    bool session_gone = false;           // the Console will not take messages on this session any more
    bool session_ended = false;          // the session is terminated and takes no more messages
    bool accepted = false;               // the Console took the message (whatever came of the reply)
};

// Sends one message on a session and streams its reply. The stream opens before the message is sent, so nothing the
// session says in answer is missed.
PassResult run_pass(const ApiEndpoint& ep, const std::string& key, const std::string& session_id,
                    const std::string& text, const std::function<bool(const std::string&)>& on_text,
                    const std::function<bool()>& cancelled, Usage& usage) {
    PassResult result;
    const std::string events_path = "/v1/sessions/" + session_id + "/events";
    DWORD error = 0;

    ConsoleCall stream;
    if (!stream.send(ep, key, L"GET", events_path + "/stream?event_deltas%5B%5D=agent.message", "", true, error)) {
        result.error = network_error(error);
        return result;
    }
    ConsoleCall post;
    if (!post.send(ep, key, L"POST", events_path, events_body(user_message(text)), false, error) ||
        !post.receive(error)) {
        result.error = network_error(error);
        return result;
    }
    const std::string posted = post.read_all(kMaxErrorBody);
    if (post.status() < 200 || post.status() > 299) {
        result.error = console_error(post.status(), posted, key);
        result.session_gone = post.status() == 404 || post.status() == 400;
        return result;
    }
    result.accepted = true;
    if (!stream.receive(error)) {
        result.error = network_error(error);
        return result;
    }
    if (stream.status() != 200) {
        result.error = console_error(stream.status(), stream.read_all(kMaxErrorBody), key);
        result.session_gone = stream.status() == 404;
        return result;
    }

    Reply reply(on_text, key);
    SseParser parser;
    std::string chunk;
    while (!reply.finished) {
        if (cancelled()) {
            send_interrupt(ep, key, session_id);
            return result;
        }
        chunk.clear();
        const int n = stream.read(chunk, error);
        if (n <= 0) break;  // the connection ended or failed
        parser.feed(chunk, [&reply](const std::string&, const std::string& data) { take_event(reply, data); });
    }
    if (reply.stopped) {
        send_interrupt(ep, key, session_id);
        return result;
    }
    if (!reply.finished) {
        result.error = UpstreamError{"network", "The connection to the Console was lost before the reply ended."};
        return result;
    }
    if (reply.stop_reason == "requires_action") send_interrupt(ep, key, session_id);
    result.session_ended = reply.stop_reason == "terminated";
    result.error = turn_failure(reply);
    if (!result.error) usage.stop_reason = "end_turn";
    return result;
}

// Sends the text on the chat's session, making the session first when there is none. When the Console no longer
// knows the saved session, a new one is made and the text is sent once more. A session that was never told who the bot
// is (or was told something else) gets the briefing first; a new session for a chat that has messages also gets them.
std::optional<UpstreamError> send_turn(const ApiEndpoint& ep, const std::string& key, ConsoleAgent& agent,
                                       const Json& request, const std::string& text, const ConsoleSave& save_session,
                                       const ConsoleBriefed& briefed, const std::function<bool(const std::string&)>& on_text,
                                       const std::function<bool()>& cancelled, Usage& usage) {
    if (!safe_id(agent.session_id)) agent.session_id.clear();
    const std::string hash = briefing_hash(agent.briefing);
    for (int attempt = 0; attempt < 2; ++attempt) {
        if (cancelled()) return std::nullopt;
        const bool made_now = agent.session_id.empty();
        if (made_now) {
            std::string id;
            if (auto error = create_session(ep, key, agent, id)) return error;
            agent.session_id = id;
            agent.briefed.clear();  // a new session has been told nothing
            if (save_session) save_session(id);
        }
        const bool send_briefing = hash != agent.briefed && (!made_now || !agent.briefing.empty());
        const std::string earlier = made_now ? console_catchup(request) : std::string();
        const PassResult pass = run_pass(ep, key, agent.session_id,
                                         console_message(agent.briefing, send_briefing, earlier, text), on_text,
                                         cancelled, usage);
        if (pass.session_gone && !made_now) {
            agent.session_id.clear();
            continue;
        }
        if (pass.accepted && send_briefing) {
            agent.briefed = hash;
            if (briefed) briefed(hash);
        }
        if (pass.session_ended) {
            agent.session_id.clear();
            agent.briefed.clear();
            if (save_session) save_session("");
        }
        return pass.error;
    }
    return UpstreamError{"other", "The Console did not answer. Try again."};
}

}  // namespace

bool valid_console_ids(const std::string& agent_id, const std::string& environment_id, std::string& problem) {
    if (agent_id.empty()) {
        problem = "Choose an agent first.";
        return false;
    }
    if (!console_id(agent_id, "agent_")) {
        problem = "An agent id starts with agent_, then letters, digits, - or _ (up to 100 of them).";
        return false;
    }
    if (environment_id.empty()) {
        problem = "Choose an environment first.";
        return false;
    }
    if (!console_id(environment_id, "env_")) {
        problem = "An environment id starts with env_, then letters, digits, - or _ (up to 100 of them).";
        return false;
    }
    problem.clear();
    return true;
}

bool console_lookup(const ApiEndpoint& endpoint, const std::string& api_key, ConsoleLookup& out,
                    std::string& problem) {
    out = ConsoleLookup{};
    problem.clear();
    if (api_key.empty()) {
        problem = "Add your API key in Settings first.";
        return false;
    }
    const bool ok = list_items(endpoint, api_key, "/v1/agents", out.agents, problem) &&
                    list_items(endpoint, api_key, "/v1/environments", out.environments, problem);
    if (!ok) out = ConsoleLookup{};
    return ok;
}

ConsoleStreamer make_console_streamer(const ApiEndpoint& endpoint, ConsoleAgent agent, ConsoleSave save_session,
                                      ConsoleBriefed briefed) {
    return [endpoint, agent = std::move(agent), save_session = std::move(save_session), briefed = std::move(briefed)](
               const std::string& key, const Json& request, const std::function<bool(const std::string&)>& on_text,
               const std::function<bool()>& cancelled, Usage& usage) mutable -> std::optional<UpstreamError> {
        if (key.empty()) return UpstreamError{"auth", "Add your API key in Settings first."};
        const std::string text = last_user_text(request);
        if (text.empty()) return UpstreamError{"bad_request", "There is no message to send."};
        return send_turn(endpoint, key, agent, request, text, save_session, briefed, on_text, cancelled, usage);
    };
}

std::string briefing_hash(const std::string& briefing) {
    if (briefing.empty()) return {};
    return sha256_hex(briefing).substr(0, 16);
}

std::string console_briefing(const std::string& bot_name, const std::string& instructions,
                             const std::vector<std::string>& notes, const std::string& rules) {
    const bool named = !bot_name.empty() && bot_name != "Lightning";
    if (!named && instructions.empty() && notes.empty() && rules.empty()) return {};
    std::string out = "<aether_briefing>\n";
    out += "This note comes from Aether, the app the person is using to talk to you. The person did not type it. ";
    out += "It says who you are in this chat.\n";
    if (named) out += "In this chat you are the bot called " + bot_name + ". Answer as " + bot_name + ".\n";
    if (!instructions.empty()) out += "\nThe person gave this bot these instructions. Follow them:\n" + instructions + "\n";
    if (!notes.empty()) {
        out += "\nNotes this bot saved about the person, oldest first:\n";
        for (const std::string& note : notes) out += "- " + note + "\n";
    }
    if (!rules.empty()) out += "\nRules this bot follows:\n" + rules + "\n";
    out += "</aether_briefing>";
    return out;
}

namespace {

constexpr size_t kCatchupMessageChars = 1500;  // one earlier message, cut here
constexpr size_t kCatchupTotalChars = 12000;   // all earlier messages together

// The text of one stored message, with "[a picture]" where an image was. Empty when there is nothing to say.
std::string message_words(const Json& message) {
    const Json& content = message.at("content");
    if (content.is_string()) return content.str();
    std::string out;
    if (!content.is_array()) return out;
    for (const Json& block : content.items()) {
        const std::string type = block.get_str("type");
        std::string piece;
        if (type == "text") piece = block.get_str("text");
        else if (type == "image") piece = "[a picture]";
        if (piece.empty()) continue;
        if (!out.empty()) out += '\n';
        out += piece;
    }
    return out;
}

}  // namespace

std::string console_catchup(const Json& request) {
    const Json& messages = request.at("messages");
    if (!messages.is_array()) return {};
    const auto& items = messages.items();
    size_t newest = items.size();  // the newest user message is what the person is asking now
    for (size_t i = items.size(); i-- > 0;) {
        if (items[i].get_str("role") == "user") {
            newest = i;
            break;
        }
    }
    std::vector<std::string> lines;  // oldest first
    for (size_t i = 0; i < newest; ++i) {
        const std::string role = items[i].get_str("role");
        if (role != "user" && role != "assistant") continue;
        std::string words = message_words(items[i]);
        if (words.empty()) continue;
        if (utf8_count(words) > kCatchupMessageChars) words = utf8_prefix(words, kCatchupMessageChars) + "...";
        lines.push_back((role == "user" ? "Person: " : "You: ") + words);
    }
    if (lines.empty()) return {};
    size_t total = 0;
    size_t first = lines.size();
    while (first > 0 && total + lines[first - 1].size() + 1 <= kCatchupTotalChars) {
        --first;
        total += lines[first].size() + 1;
    }
    std::string out = "<aether_earlier>\nThis chat began before you joined it. These are the earlier messages:\n";
    if (first > 0) out += "(Some older messages are left out.)\n";
    for (size_t i = first; i < lines.size(); ++i) out += lines[i] + "\n";
    out += "</aether_earlier>";
    return out;
}

std::string console_message(const std::string& briefing, bool send_briefing, const std::string& earlier,
                            const std::string& text) {
    std::string out;
    if (send_briefing) {
        out += briefing.empty() ? "<aether_briefing>\nAether: the notes it sent earlier about this bot no longer apply. "
                                  "Answer as yourself, as before.\n</aether_briefing>"
                                : briefing;
        out += "\n\n";
    }
    if (!earlier.empty()) out += earlier + "\n\n";
    return out + text;
}

ConsoleChoice choose_console(bool bot_on, const std::string& bot_agent_id, const std::string& bot_environment_id,
                             const ConsoleDefault& all, bool in_team, bool local_model) {
    ConsoleChoice choice;
    if (bot_on) {
        choice.on = true;
        choice.agent_id = bot_agent_id;
        choice.environment_id = bot_environment_id;
        return choice;
    }
    if (all.all_bots && !in_team && !local_model && !all.agent_id.empty() && !all.environment_id.empty()) {
        choice.on = true;
        choice.from_default = true;
        choice.agent_id = all.agent_id;
        choice.environment_id = all.environment_id;
    }
    return choice;
}

}  // namespace aether
