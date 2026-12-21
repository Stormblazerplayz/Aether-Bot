// MCP (Model Context Protocol) client: lets Aether use tools that other programs offer.
//
// A connector is either a program Aether starts and talks to over its standard input and output
// ("stdio"), or a web address that takes JSON-RPC posts ("http", the Streamable HTTP transport).
// The Hub keeps every switched-on connector running, lists their tools for the model (named
// mcp__<connector>__<tool>) and runs the calls. A tool that is not marked read-only asks the
// person first, unless they chose "always allow" for it.
//
// The protocol parts (names, arguments, result text, reading a reply) are plain functions so the
// tests need no network and no child program.
#pragma once

#include <atomic>
#include <condition_variable>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "connectors.h"
#include "json.h"
#include "permissions.h"
#include "tools.h"

namespace aether::mcp {

constexpr const char* kProtocolVersion = "2025-06-18";
constexpr int kStartTimeoutMs = 30000;   // initialize + the tool list
constexpr int kCallTimeoutMs = 120000;   // one tool call
constexpr size_t kMaxTools = 200;        // per connector
constexpr size_t kMaxLineBytes = 8 * 1024 * 1024;

// ---- pure helpers

// "node server.js --flag \"two words\"" -> {"node","server.js","--flag","two words"}. Quotes group, a
// backslash before a quote keeps it. Nothing (and error set) for an unclosed quote.
std::optional<std::vector<std::string>> split_args(const std::string& line, std::string& error);

// Letters, digits and "_" only, lower case, at most max_len. Empty names become "server".
std::string slug(const std::string& name, size_t max_len = 20);

// The name the model sees: mcp__<slug>__<tool>, only [a-zA-Z0-9_-], at most 64 characters.
std::string model_tool_name(const std::string& connector_slug, const std::string& tool);

// Finds the reply with this id in a response body: plain JSON, or Server-Sent Events whose "data:" lines
// hold JSON. Nothing if there is none.
std::optional<Json> reply_in_body(const std::string& content_type, const std::string& body, long long id);

// The text of a tools/call result: its text parts joined by blank lines (other parts become a short
// note). is_error is set when the server says the call failed.
std::string result_text(const Json& result, bool& is_error);

// A one-line summary of the arguments for the permission question ("a=1, b=\"x\"").
std::string args_summary(const Json& arguments, size_t max_chars = 160);

// ---- transports

class Transport {
public:
    virtual ~Transport() = default;
    // Sends a request and waits for the reply with the same id. Nothing (and error set) on a timeout or when the
    // connection is gone. Server pings are answered on the way.
    virtual std::optional<Json> request(const Json& message, int timeout_ms, std::string& error) = 0;
    // Sends a message that gets no reply (a notification).
    virtual bool notify(const Json& message, std::string& error) = 0;
    virtual void close() = 0;  // safe to call from another thread while a request waits: the request fails
    // The protocol version the server chose; an http transport sends it with every later request.
    virtual void set_protocol_version(const std::string&) {}
};

// Starts a program (command and a line of arguments) with no window and talks newline-delimited JSON.
std::unique_ptr<Transport> make_stdio_transport(const std::string& command, const std::string& args, std::string& error);
// Posts to an address. token, if not empty, goes in an Authorization: Bearer header. Windows only.
std::unique_ptr<Transport> make_http_transport(const std::string& url, const std::string& token, std::string& error);

// ---- client

struct ToolInfo {
    std::string name;         // the server's own name
    std::string description;
    Json schema = Json::object();
    bool read_only = false;   // the server's readOnlyHint
    permissions::Hint hint = permissions::Hint::unknown;  // the server's destructiveHint: a tool asks unless it says not destructive
};

class Client {
public:
    explicit Client(std::unique_ptr<Transport> transport) : t_(std::move(transport)) {}
    ~Client() { close(); }

    // initialize, then the tool list. False with error set in words the person can read.
    bool start(std::string& error);
    const std::vector<ToolInfo>& tools() const { return tools_; }
    std::string server_name() const { return server_name_; }
    // Calls a tool. ok false: text says what went wrong.
    ToolResult call(const std::string& tool, const Json& arguments);
    void close();

private:
    Json message(const char* method, Json params, long long* id_out);

    std::unique_ptr<Transport> t_;
    std::vector<ToolInfo> tools_;
    std::string server_name_;
    std::atomic<long long> next_id_{1};
};

// ---- hub

// What the person is asked before a tool that changes things runs.
struct Ask {
    std::string connector;
    std::string tool;
    std::string summary;  // the arguments in one line
};

class Hub : public ExtraTools {
public:
    // connectors is the saved list (it outlives the Hub). make_transport is a seam for tests: it builds the
    // transport for one connector (type, command, args, url, token); the default starts real ones.
    using TransportFn = std::function<std::unique_ptr<Transport>(const Json& connector, const std::string& token,
                                                                 std::string& error)>;
    using TokenFn = std::function<std::string(const std::string& id)>;
    // Returns true to allow the call; may wait for the person. always is set when they chose "always".
    using AskFn = std::function<bool(const Ask& ask, bool& always)>;

    Hub(Connectors& connectors, TransportFn make = nullptr);
    ~Hub();

    void set_token_source(TokenFn fn) { token_ = std::move(fn); }
    void set_asker(AskFn fn) { ask_ = std::move(fn); }
    // Where the built-in notes connector keeps a copy of a note before it changes it.
    void set_notes_backup(std::filesystem::path dir) { notes_backup_ = std::move(dir); }
    // The stricter setting: every connector tool asks until it is turned off. mode_of reads it.
    void set_ask_first(bool on);

    // Brings the running servers in line with the saved list: starts the ones switched on, stops the rest.
    // Starting happens on background threads; this returns at once.
    void refresh();
    // Stops one server now (used before it is removed).
    void stop(const std::string& id);

    // For Settings: {"connectors":[{... saved fields ..., state, error, serverName, tools:[{name,description,mode,readOnly}]}]}
    Json status();
    // Waits (tests) until every starting server has either started or failed.
    void wait_idle(int timeout_ms);

    // ExtraTools: the tools of the servers that are ready, and a call by model name.
    std::vector<ToolSpec> list() override;
    ToolResult call(const std::string& model_name, const Json& arguments) override;

private:
    struct Running {
        std::string id;
        std::shared_ptr<Client> client;
        std::string state = "starting";  // starting, ready, error
        std::string error;
        std::string fingerprint;         // what it was started with; a change restarts it
        long long generation = 0;
    };

    void start_one(const Json& connector, long long generation);
    static std::string fingerprint_of(const Json& connector);
    std::string mode_of(const Json& connector, const ToolInfo& tool) const;

    Connectors& connectors_;
    TransportFn make_;
    TokenFn token_;
    AskFn ask_;
    bool ask_first_ = false;  // the stricter setting; read under lock_ by mode_of
    std::filesystem::path notes_backup_;
    std::mutex lock_;
    std::condition_variable idle_;
    std::map<std::string, std::shared_ptr<Running>> running_;
    std::vector<std::thread> starters_;
    std::atomic<int> starting_{0};
    long long generation_ = 0;
    bool closing_ = false;
};

}  // namespace aether::mcp
