// Tests the connectors' MCP client: argument splitting, names, reading replies, results, the client
// and the hub with stand-in servers, permission asks, and (with aether_fake_mcp next to this program)
// a real child program talking over its standard input and output. Runs on Windows and Linux.
#include <atomic>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <functional>
#include <string>
#include <thread>

#include "connectors.h"
#include "json.h"
#include "mcp.h"
#include "notes_server.h"
#include "tools.h"
#include "util.h"

using namespace aether;
using namespace aether::mcp;
namespace fs = std::filesystem;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

static Json obj(std::initializer_list<std::pair<const char*, Json>> list) {
    Json j = Json::object();
    for (const auto& kv : list) j.set(kv.first, kv.second);
    return j;
}

// ---- a server that lives in this process
class MockTransport : public Transport {
public:
    std::vector<std::string> methods;
    std::atomic<int> calls{0};
    bool fail_init = false;
    std::vector<Json> tools;
    std::string version_seen;

    MockTransport() {
        tools.push_back(obj({{"name", "look"}, {"description", "Reads."}, {"annotations", obj({{"readOnlyHint", true}})}}));
        tools.push_back(obj({{"name", "change"}, {"description", "Changes."}}));
        tools.push_back(obj({{"name", "very.odd name!"}, {"description", "Odd."}}));
    }
    std::optional<Json> request(const Json& m, int, std::string& error) override {
        const std::string method = m.get_str("method");
        methods.push_back(method);
        Json r = obj({{"jsonrpc", "2.0"}, {"id", m.at("id")}});
        if (method == "initialize") {
            if (fail_init) {
                r.set("error", obj({{"code", -1}, {"message", "no thanks"}}));
            } else {
                r.set("result", obj({{"protocolVersion", "2025-03-26"}, {"serverInfo", obj({{"name", "Mock"}})}}));
            }
        } else if (method == "tools/list") {
            Json list = Json::array();
            for (const Json& t : tools) list.push(t);
            r.set("result", obj({{"tools", list}}));
        } else if (method == "tools/call") {
            ++calls;
            Json part = obj({{"type", "text"}, {"text", "ran " + m.at("params").get_str("name") + " " + m.at("params").at("arguments").dump()}});
            Json content = Json::array();
            content.push(part);
            r.set("result", obj({{"content", content}}));
        } else {
            error = "unexpected " + method;
            return std::nullopt;
        }
        return r;
    }
    bool notify(const Json& m, std::string&) override {
        methods.push_back(m.get_str("method"));
        return true;
    }
    void close() override { closed = true; }
    void set_protocol_version(const std::string& v) override { version_seen = v; }
    std::atomic<bool> closed{false};
};

static void test_pure() {
    std::string err;
    auto a = split_args("node server.js --flag \"two words\" 'x y' \"a\\\"b\" C:\\tools\\x.exe", err);
    CHECK(a && a->size() == 7);
    if (a && a->size() == 7) {
        CHECK((*a)[0] == "node" && (*a)[1] == "server.js" && (*a)[2] == "--flag");
        CHECK((*a)[3] == "two words" && (*a)[4] == "x y" && (*a)[5] == "a\"b" && (*a)[6] == "C:\\tools\\x.exe");
    }
    auto b = split_args("a \"b\\\"c\" C:\\tools\\x.exe \"\"", err);
    CHECK(b && b->size() == 4 && (*b)[1] == "b\"c" && (*b)[2] == "C:\\tools\\x.exe" && (*b)[3] == "");
    CHECK(!split_args("a \"unclosed", err) && has(err, "quote"));
    auto none = split_args("   ", err);
    CHECK(none && none->empty());

    CHECK(slug("My Notes!") == "mynotes");
    CHECK(slug("***") == "server");
    CHECK(slug(std::string(50, 'a')).size() == 20);
    CHECK(model_tool_name("notes", "add_item") == "mcp__notes__add_item");
    CHECK(model_tool_name("notes", "very.odd name!") == "mcp__notes__very_odd_name_");
    CHECK(model_tool_name("n", std::string(200, 'x')).size() == 64);
    CHECK(model_tool_name("n", "") == "mcp__n__tool");

    // replies: plain JSON, SSE, wrong id, batch, junk
    const std::string plain = "{\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{\"x\":1}}";
    CHECK(reply_in_body("application/json", plain, 7).has_value());
    CHECK(!reply_in_body("application/json", plain, 8).has_value());
    CHECK(!reply_in_body("application/json", "not json", 7).has_value());
    CHECK(!reply_in_body("application/json", "{\"id\":7,\"method\":\"ping\"}", 7).has_value());  // a request, not a reply
    CHECK(reply_in_body("application/json", "[{\"id\":1,\"result\":{}},{\"id\":2,\"result\":{\"k\":2}}]", 2).has_value());
    const std::string sse =
        "event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\r\n\r\n"
        ": a comment\r\nevent: message\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":3,\r\ndata: \"result\":{\"ok\":true}}\r\n\r\n";
    auto r = reply_in_body("text/event-stream", sse, 3);
    CHECK(r && r->at("result").at("ok").boolean(false));
    CHECK(!reply_in_body("text/event-stream", sse, 4).has_value());
    CHECK(reply_in_body("text/plain", "data: {\"id\":5,\"result\":{}}\n\n", 5).has_value());  // wrong type, SSE body
    CHECK(reply_in_body("text/event-stream", "data: {\"id\":5,\"result\":{}}", 5).has_value());  // no closing blank line

    bool is_error = true;
    Json ok;
    Json::parse("{\"content\":[{\"type\":\"text\",\"text\":\"a\"},{\"type\":\"image\",\"mimeType\":\"image/png\",\"data\":\"AA\"},"
                "{\"type\":\"resource\",\"resource\":{\"uri\":\"u\",\"text\":\"inside\"}},{\"type\":\"resource_link\",\"name\":\"d\",\"uri\":\"file:///d\"}]}",
                ok);
    std::string text = result_text(ok, is_error);
    CHECK(!is_error && has(text, "a\n\n[image image/png left out") && has(text, "inside") && has(text, "[link d: file:///d]"));
    Json bad;
    Json::parse("{\"isError\":true,\"content\":[{\"type\":\"text\",\"text\":\"it broke\"}]}", bad);
    CHECK(result_text(bad, is_error) == "it broke" && is_error);
    Json empty;
    Json::parse("{\"content\":[]}", empty);
    CHECK(has(result_text(empty, is_error), "returned nothing") && !is_error);
    Json empty_err;
    Json::parse("{\"isError\":true}", empty_err);
    CHECK(has(result_text(empty_err, is_error), "gave no reason") && is_error);
    Json structured;
    Json::parse("{\"structuredContent\":{\"n\":3}}", structured);
    CHECK(result_text(structured, is_error) == "{\"n\":3}");

    CHECK(args_summary(Json::object()) == "no arguments");
    CHECK(args_summary(obj({{"a", 1}, {"b", "x"}})) == "a=1, b=\"x\"");
    CHECK(utf8_count(args_summary(obj({{"a", std::string(500, 'z')}}), 50)) == 53);
}

static void test_client() {
    auto mock = std::make_unique<MockTransport>();
    MockTransport* m = mock.get();
    Client client(std::move(mock));
    std::string err;
    CHECK(client.start(err));
    CHECK(client.server_name() == "Mock");
    CHECK(m->version_seen == "2025-03-26");
    CHECK(m->methods.size() == 3 && m->methods[0] == "initialize" && m->methods[1] == "notifications/initialized" &&
          m->methods[2] == "tools/list");
    CHECK(client.tools().size() == 3);
    CHECK(client.tools()[0].read_only && !client.tools()[1].read_only);
    CHECK(client.tools()[1].schema.get_str("type") == "object");  // a missing schema becomes an empty object schema
    ToolResult r = client.call("look", obj({{"q", "x"}}));
    CHECK(r.ok && r.text == "ran look {\"q\":\"x\"}");
    CHECK(client.call("look", Json("not an object")).text == "ran look {}");

    auto bad = std::make_unique<MockTransport>();
    bad->fail_init = true;
    Client refused(std::move(bad));
    CHECK(!refused.start(err) && has(err, "no thanks"));
}

static std::unique_ptr<Transport> mock_factory(const Json&, const std::string&, std::string&) {
    return std::make_unique<MockTransport>();
}

static void test_hub(const fs::path& dir) {
    fs::create_directories(dir);
    Connectors saved(dir);
    Json a = saved.add("My Notes", "x", "");
    Json b = saved.add("My-Notes", "y", "");  // same slug as the first
    Json c = saved.add("Off", "z", "");
    std::vector<std::string> asked;
    bool answer = true, always = false;
    {
        Hub hub(saved, mock_factory);
        hub.set_asker([&](const Ask& ask, bool& al) {
            asked.push_back(ask.connector + "/" + ask.tool + "/" + ask.summary);
            al = always;
            return answer;
        });
        hub.refresh();
        hub.wait_idle(5000);
        CHECK(hub.list().empty());  // nothing is on yet
        saved.set_enabled(a.get_str("id"), true);
        saved.set_enabled(b.get_str("id"), true);
        hub.refresh();
        hub.wait_idle(5000);
        std::vector<ToolSpec> tools = hub.list();
        CHECK(tools.size() == 6);
        if (tools.size() == 6) {
            CHECK(tools[0].name == "mcp__mynotes__look" && tools[1].name == "mcp__mynotes__change");
            CHECK(tools[2].name == "mcp__mynotes__very_odd_name_");
            CHECK(tools[3].name == "mcp__mynotes2__look");  // the second connector with that name gets a number
            CHECK(!tools[0].risky && tools[1].risky);
            CHECK(has(tools[0].description, "[My Notes] Reads."));
            CHECK(tools[0].schema.get_str("type") == "object");
        }

        // read-only runs without asking; the other asks
        ToolResult r = hub.call("mcp__mynotes__look", obj({{"q", 1}}));
        CHECK(r.ok && asked.empty());
        answer = false;
        r = hub.call("mcp__mynotes__change", obj({{"what", "all"}}));
        CHECK(!r.ok && has(r.text, "did not allow") && asked.size() == 1);
        CHECK(asked[0] == "My Notes/change/what=\"all\"");
        answer = true;
        r = hub.call("mcp__mynotes__change", obj({{"what", "all"}}));
        CHECK(r.ok && asked.size() == 2);
        always = true;  // "always allow" is remembered
        r = hub.call("mcp__mynotes__change", Json::object());
        CHECK(r.ok && asked.size() == 3);
        r = hub.call("mcp__mynotes__change", Json::object());
        CHECK(r.ok && asked.size() == 3);  // no question this time
        CHECK(saved.get(a.get_str("id")).at("toolModes").get_str("change") == "allow");

        // block hides the tool and refuses the call
        saved.set_tool_mode(a.get_str("id"), "look", "block");
        CHECK(hub.list().size() == 5);
        r = hub.call("mcp__mynotes__look", Json::object());
        CHECK(!r.ok && has(r.text, "blocked"));
        saved.set_tool_mode(a.get_str("id"), "look", "");  // back to the default
        CHECK(hub.list().size() == 6);
        bool refused = false;
        try { saved.set_tool_mode(a.get_str("id"), "look", "sometimes"); } catch (const std::invalid_argument&) { refused = true; }
        CHECK(refused);

        // unknown / switched-off tools
        CHECK(!hub.call("mcp__off__look", Json::object()).ok);
        CHECK(!hub.call("mcp__mynotes__nothing", Json::object()).ok);

        // through the ToolBox, as the model routes see it
        auto box_dir = dir / "box";
        fs::create_directories(box_dir);
        ToolBox box(box_dir);
        auto shared = std::shared_ptr<ExtraTools>(&hub, [](ExtraTools*) {});
        box.set_extra(shared);
        bool seen = false;
        for (const ToolSpec& t : box.enabled_tools()) seen = seen || t.name == "mcp__mynotes__look";
        CHECK(seen);
        ToolResult viaBox = box.run("mcp__mynotes__look", obj({{"q", 2}}));
        CHECK(viaBox.ok && has(viaBox.text, "ran look"));
        CHECK(!box.run("mcp__mynotes__look", Json("x")).ok);
        CHECK(ToolBox::note("mcp__mynotes__look", Json::object()) == "Used look from mynotes");
        { ToolBox bare(dir / "box"); CHECK(!bare.run("mcp__x__y", Json::object()).ok); }
        box.set_extra(nullptr);
        CHECK(!box.run("mcp__mynotes__look", Json::object()).ok);

        // status
        Json st = hub.status();
        CHECK(st.at("connectors").size() == 3);
        const Json& first = st.at("connectors").items()[0];
        CHECK(first.get_str("state") == "ready" && first.get_str("serverName") == "Mock" && first.at("tools").size() == 3);
        CHECK(first.at("tools").items()[0].get_str("mode") == "allow");
        CHECK(st.at("connectors").items()[2].get_str("state") == "off");

        // switching off stops it
        saved.set_enabled(b.get_str("id"), false);
        hub.refresh();
        CHECK(hub.list().size() == 3);
    }
}

static void test_hub_failure(const fs::path& dir) {
    fs::create_directories(dir);
    Connectors saved(dir);
    Json a = saved.add("Broken", "x", "");
    saved.set_enabled(a.get_str("id"), true);
    Hub hub(saved, [](const Json&, const std::string&, std::string& error) -> std::unique_ptr<Transport> {
        error = "the program could not be started";
        return nullptr;
    });
    hub.refresh();
    hub.wait_idle(5000);
    Json st = hub.status();
    CHECK(st.at("connectors").items()[0].get_str("state") == "error");
    CHECK(has(st.at("connectors").items()[0].get_str("error"), "could not be started"));
    CHECK(hub.list().empty());
    // No asker: a tool that changes things is refused, never run.
    hub.stop(a.get_str("id"));
}

static void test_connector_list(const fs::path& dir) {
    fs::create_directories(dir);
    Connectors c(dir);
    Json web = c.add(obj({{"name", "Web"}, {"type", "http"}, {"url", "https://example.com/mcp"}, {"hasToken", true}}));
    CHECK(web.get_str("type") == "http" && web.at("hasToken").boolean(false) && web.get_str("command").empty());
    Json local = c.add(obj({{"name", "Local"}, {"type", "http"}, {"url", "http://localhost:8123/mcp"}}));
    CHECK(local.get_str("url") == "http://localhost:8123/mcp");
    for (const char* bad : {"http://example.com/mcp", "ftp://x/y", "https://user:pw@example.com/", "https://a b.com/", "", "example.com"}) {
        bool refused = false;
        try { c.add(obj({{"name", "X"}, {"type", "http"}, {"url", bad}})); } catch (const std::invalid_argument&) { refused = true; }
        CHECK(refused);
    }
    bool refused = false;
    try { c.add(obj({{"name", "X"}, {"type", "carrier-pigeon"}})); } catch (const std::invalid_argument&) { refused = true; }
    CHECK(refused);
    c.set_enabled(web.get_str("id"), true);
    c.set_tool_mode(web.get_str("id"), "t", "ask");
    Connectors again(dir);  // saved on disk
    Json got = again.get(web.get_str("id"));
    CHECK(got.at("enabled").boolean(false) && got.at("toolModes").get_str("t") == "ask");
    CHECK(again.get("nope").is_null());
}

// ---- a real child program
static std::string quote(const fs::path& p) { return "\"" + p.string() + "\""; }

static void test_stdio(const fs::path& exe_dir, const fs::path& work) {
#ifdef _WIN32
    const fs::path fake = exe_dir / "aether_fake_mcp.exe";
#else
    const fs::path fake = exe_dir / "aether_fake_mcp";
#endif
    if (!fs::exists(fake)) {
        std::printf("SKIP real child program tests: %s is missing\n", fake.string().c_str());
        return;
    }
    std::string err;
    {
        auto t = make_stdio_transport(quote(fake), "--noise --ping --pages", err);
        CHECK(t != nullptr);
        if (t) {
            Client client(std::move(t));
            CHECK(client.start(err));
            CHECK(client.server_name() == "FakeServer");
            CHECK(client.tools().size() == 5);  // two pages
            ToolResult r = client.call("echo", obj({{"text", "hi there"}}));
            CHECK(r.ok && r.text == "echo:hi there");  // the server's ping on the way was answered
            r = client.call("fail", Json::object());
            CHECK(!r.ok && r.text == "it broke");
            r = client.call("nothing", Json::object());
            CHECK(!r.ok && has(r.text, "Unknown tool"));
            r = client.call("words", Json::object());
            CHECK(r.ok && has(r.text, "first\n\n[image image/png left out") && has(r.text, "[link doc: file:///doc]"));
            // two calls at once each get their own answer
            ToolResult one, two;
            std::thread t1([&] { one = client.call("echo", obj({{"text", "one"}})); });
            std::thread t2([&] { two = client.call("echo", obj({{"text", "two"}})); });
            t1.join();
            t2.join();
            CHECK(one.text == "echo:one" && two.text == "echo:two");
            client.close();
            r = client.call("echo", obj({{"text", "late"}}));
            CHECK(!r.ok);  // a closed connection fails cleanly
        }
    }
    {
        // the time limit of one request
        auto t = make_stdio_transport(quote(fake), "", err);
        CHECK(t != nullptr);
        if (t) {
            Json init = obj({{"jsonrpc", "2.0"}, {"id", 1}, {"method", "initialize"}, {"params", obj({{"protocolVersion", kProtocolVersion}})}});
            CHECK(t->request(init, 5000, err).has_value());
            Json call = obj({{"jsonrpc", "2.0"}, {"id", 2}, {"method", "tools/call"},
                             {"params", obj({{"name", "slow"}, {"arguments", Json::object()}})}});
            auto t0 = std::chrono::steady_clock::now();
            auto r = t->request(call, 500, err);
            auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
            CHECK(!r.has_value() && has(err, "did not answer") && ms >= 450 && ms < 2500);
            t->close();
        }
    }
    {
        // a program that dies on start: the error says what it printed
        auto t = make_stdio_transport(quote(fake), "--crash", err);
        CHECK(t != nullptr);
        if (t) {
            Client client(std::move(t));
            CHECK(!client.start(err) && has(err, "stopped") && has(err, "cannot open its config"));
        }
    }
    {
        // a program that does not exist
        auto t = make_stdio_transport("aether-no-such-program-xyz", "", err);
        if (t) {
            Client client(std::move(t));
            CHECK(!client.start(err) && has(err, "stopped"));
        }
    }
    {
        // the hub, end to end, with a switch on and off
        fs::create_directories(work);
        Connectors saved(work);
        Json item = saved.add("Fake", quote(fake), "");
        saved.set_enabled(item.get_str("id"), true);
        {
            Hub hub(saved);
            hub.set_asker([](const Ask&, bool&) { return true; });
            hub.refresh();
            hub.wait_idle(20000);
            std::vector<ToolSpec> tools = hub.list();
            CHECK(tools.size() == 5);
            ToolResult r = hub.call("mcp__fake__write", obj({{"text", "x"}}));
            CHECK(r.ok && r.text == "wrote:x");
            saved.set_enabled(item.get_str("id"), false);
            hub.refresh();
            CHECK(hub.list().empty());
            saved.set_enabled(item.get_str("id"), true);
            hub.refresh();
            hub.wait_idle(20000);
            CHECK(hub.list().size() == 5);
        }  // the program is stopped when the hub goes
    }
}

// aether_mcp_tests --http <base url> : the web transport against tests/mcp_http_server.js (run by tests/mcp_http_check.js).
static int run_http(const std::string& base) {
    std::string err;
    for (const char* path : {"/json", "/sse"}) {
        auto t = make_http_transport(base + path, "secret-token", err);
        CHECK(t != nullptr);
        if (!t) continue;
        Client client(std::move(t));
        CHECK(client.start(err));
        CHECK(client.server_name() == "HttpFake" && client.tools().size() == 1 && client.tools()[0].read_only);
        ToolResult r = client.call("echo", obj({{"text", "hi"}}));
        CHECK(r.ok && r.text == std::string("echo:hi via ") + (path + 1));
        r = client.call("echo", obj({{"text", "again"}}));  // the session id and version are sent again
        CHECK(r.ok && has(r.text, "echo:again"));
        client.close();
        CHECK(!client.call("echo", Json::object()).ok);
    }
    {
        auto t = make_http_transport(base + "/json", "wrong", err);
        CHECK(t != nullptr);
        Client client(std::move(t));
        CHECK(!client.start(err) && has(err, "sign-in") && has(err, "401"));
    }
    {
        auto t = make_http_transport(base + "/forbidden", "", err);
        CHECK(t != nullptr);
        Client client(std::move(t));
        CHECK(!client.start(err) && has(err, "401"));
    }
    {
        auto t = make_http_transport("http://127.0.0.1:1/json", "", err);  // nothing listens there
        CHECK(t != nullptr);
        Client client(std::move(t));
        CHECK(!client.start(err) && !err.empty());
    }
    {
        auto t = make_http_transport("http://example.com/mcp", "", err);  // plain http off this PC
        CHECK(t == nullptr && has(err, "https"));
    }
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}

// ---- Coreshell notes, built in: a vault made here (with CRLF notes, hidden folders and a name with spaces)
static std::string slurp(const fs::path& p) {
    std::string s;
    read_file(p, s);
    return s;
}
static void put(const fs::path& p, const std::string& data) {
    fs::create_directories(p.parent_path());
    write_file_atomic(p, data);
}
static int count_files(const fs::path& dir) {
    int n = 0;
    std::error_code ec;
    if (!fs::exists(dir, ec)) return 0;
    for (auto& e : fs::directory_iterator(dir, ec)) n += e.is_regular_file() ? 1 : 0;
    return n;
}

static void test_notes(const fs::path& root) {
    fs::path vault = root / "vault", data = root / "data";
    put(vault / "Projects" / "Aether.md", "# Aether\r\nChat app for Storm.\r\nZoom is planned.\r\n");
    put(vault / "Projects" / "Farside.md", "# Farside\nA C++ game. Aether is not part of it.\n");
    put(vault / "Ideas" / "Dev Days.md", "A 2D game developer sim.\n");
    put(vault / "Home.md", "Welcome. See [[Aether]].\n");
    put(vault / ".git" / "config.md", "secret git thing\n");
    put(vault / ".obsidian" / "app.md", "hidden settings\n");
    put(vault / "Projects" / "notes.txt", "not a markdown note\n");
    put(root / "outside.md", "outside the vault\n");

    std::string error;
    CHECK(note_path(vault, "Projects/Aether", error).has_value());
    CHECK(note_path(vault, "Projects\\Aether.md", error).has_value());
    CHECK(note_path(vault, "/Projects/Aether.md", error).has_value());
    CHECK(!note_path(vault, "../outside.md", error).has_value());
    CHECK(!note_path(vault, ".git/config.md", error).has_value());
    CHECK(!note_path(vault, ".obsidian/app", error).has_value());
    CHECK(!note_path(vault, "Projects/notes.txt", error).has_value() && has(error, "Markdown"));
    CHECK(!note_path(vault, "C:/Windows/x.md", error).has_value());
    CHECK(!note_path(vault, "Projects/", error).has_value());
    CHECK(!note_path(vault, "", error).has_value());

    Connectors connectors(data);
    Hub hub(connectors);
    hub.set_notes_backup(data / "notes-backup");
    int asked = 0;
    bool answer = true;
    std::string last_tool;
    hub.set_asker([&](const Ask& ask, bool&) {
        ++asked;
        last_tool = ask.tool;
        return answer;
    });
    bool refused = false;
    try {
        connectors.add(obj({{"name", "Coreshell notes"}, {"type", "coreshell"}}));
    } catch (const std::invalid_argument&) {
        refused = true;
    }
    CHECK(refused);  // a notes connector needs its folder
    Json item = connectors.add(obj({{"name", "Coreshell notes"}, {"type", "coreshell"}, {"vault", vault.u8string()}}));
    CHECK(item.get_str("type") == "coreshell" && item.get_str("vault") == vault.u8string() && item.get_str("command").empty());
    connectors.set_enabled(item.get_str("id"), true);
    hub.refresh();
    hub.wait_idle(5000);
    Json status = hub.status();
    CHECK(status.at("connectors").items()[0].get_str("state") == "ready");
    CHECK(status.at("connectors").items()[0].at("tools").size() == 6);

    std::string search, read, list, create, edit, append;
    for (const ToolSpec& t : hub.list()) {
        if (has(t.name, "__search_notes")) search = t.name;
        if (has(t.name, "__read_note")) read = t.name;
        if (has(t.name, "__list_notes")) list = t.name;
        if (has(t.name, "__create_note")) create = t.name;
        if (has(t.name, "__edit_note")) edit = t.name;
        if (has(t.name, "__append_to_note")) append = t.name;
    }
    CHECK(!search.empty() && !read.empty() && !list.empty() && !create.empty() && !edit.empty() && !append.empty());
    CHECK(has(search, "coreshellnotes"));

    // reading and searching never ask
    ToolResult r = hub.call(search, obj({{"query", "aether"}}));
    CHECK(r.ok && has(r.text, "3 of 3 notes match") && has(r.text, "Projects/Aether.md") && has(r.text, "Home.md"));
    CHECK(r.text.find("Projects/Aether.md") < r.text.find("Projects/Farside.md"));  // the title match comes first
    CHECK(has(r.text, "   Welcome. See [[Aether]]."));  // the line that matched
    r = hub.call(search, obj({{"query", "secret git"}}));
    CHECK(r.ok && has(r.text, "No notes match"));  // .git is never searched
    r = hub.call(search, obj({{"query", "hidden settings"}}));
    CHECK(r.ok && has(r.text, "No notes match"));
    r = hub.call(search, obj({{"query", "zoom storm"}}));
    CHECK(r.ok && has(r.text, "1 of 1 notes match") && has(r.text, "Projects/Aether.md"));  // every word must be there
    r = hub.call(search, obj({{"query", "   "}}));
    CHECK(!r.ok);
    r = hub.call(read, obj({{"path", "Projects/Aether"}}));
    CHECK(r.ok && has(r.text, "# Projects/Aether.md") && has(r.text, "Chat app for Storm."));
    r = hub.call(read, obj({{"path", "Ideas/Dev Days"}}));
    CHECK(r.ok && has(r.text, "A 2D game developer sim."));  // a name with a space
    r = hub.call(read, obj({{"path", "../outside.md"}}));
    CHECK(!r.ok && !has(r.text, "outside the vault"));
    r = hub.call(read, obj({{"path", ".git/config.md"}}));
    CHECK(!r.ok && !has(r.text, "secret"));
    r = hub.call(read, obj({{"path", "Nope"}}));
    CHECK(!r.ok && has(r.text, "There is no note"));
    r = hub.call(list, obj({}));
    CHECK(r.ok && has(r.text, "Projects/") && has(r.text, "Ideas/") && has(r.text, "Home.md") && !has(r.text, ".git") && !has(r.text, ".obsidian"));
    r = hub.call(list, obj({{"folder", "Projects"}}));
    CHECK(r.ok && has(r.text, "Aether.md") && has(r.text, "Farside.md") && !has(r.text, "notes.txt"));
    r = hub.call(list, obj({{"folder", ".git"}}));
    CHECK(!r.ok);
    r = hub.call(list, obj({{"folder", "../"}}));
    CHECK(!r.ok);
    CHECK(asked == 0);

    // changes ask first; a "no" changes nothing
    answer = false;
    r = hub.call(create, obj({{"path", "Ideas/New"}, {"content", "x"}}));
    CHECK(!r.ok && asked == 1 && last_tool == "create_note" && !fs::exists(vault / "Ideas" / "New.md"));
    r = hub.call(edit, obj({{"path", "Home"}, {"find", "Welcome"}, {"replace", "Hi"}}));
    CHECK(!r.ok && asked == 2 && slurp(vault / "Home.md") == "Welcome. See [[Aether]].\n");
    answer = true;

    r = hub.call(create, obj({{"path", "Ideas/New idea"}, {"content", "Line one\nLine two\n"}}));
    CHECK(r.ok && asked == 3 && slurp(vault / "Ideas" / "New idea.md") == "Line one\nLine two\n");
    r = hub.call(create, obj({{"path", "Ideas/New idea"}, {"content", "again"}}));
    CHECK(!r.ok && has(r.text, "already exists") && slurp(vault / "Ideas" / "New idea.md") == "Line one\nLine two\n");
    r = hub.call(create, obj({{"path", "Deep/er/Folder/Note"}, {"content", "deep"}}));
    CHECK(r.ok && slurp(vault / "Deep" / "er" / "Folder" / "Note.md") == "deep");
    r = hub.call(create, obj({{"path", "../escape"}, {"content", "x"}}));
    CHECK(!r.ok && !fs::exists(root / "escape.md"));
    r = hub.call(create, obj({{"path", ".obsidian/evil"}, {"content", "x"}}));
    CHECK(!r.ok && !fs::exists(vault / ".obsidian" / "evil.md"));
    r = hub.call(create, obj({{"path", "run.bat"}, {"content", "x"}}));
    CHECK(!r.ok);
    r = hub.call(create, obj({{"path", "Big"}, {"content", std::string(500 * 1024, 'a')}}));
    CHECK(!r.ok && !fs::exists(vault / "Big.md"));

    // edit: exactly once, line endings kept, a copy kept
    CHECK(count_files(data / "notes-backup") == 0);
    r = hub.call(edit, obj({{"path", "Projects/Aether"}, {"find", "Zoom is planned.\nDone"}, {"replace", "x"}}));
    CHECK(!r.ok && has(r.text, "not in the note"));
    r = hub.call(edit, obj({{"path", "Projects/Aether"}, {"find", "a"}, {"replace", "b"}}));
    CHECK(!r.ok && has(r.text, "more than once"));
    CHECK(slurp(vault / "Projects" / "Aether.md") == "# Aether\r\nChat app for Storm.\r\nZoom is planned.\r\n" && count_files(data / "notes-backup") == 0);
    r = hub.call(edit, obj({{"path", "Projects/Aether"}, {"find", "Chat app for Storm.\nZoom is planned."}, {"replace", "Chat app for Storm.\nZoom works now.\nSo do notes."}}));
    CHECK(r.ok && slurp(vault / "Projects" / "Aether.md") == "# Aether\r\nChat app for Storm.\r\nZoom works now.\r\nSo do notes.\r\n");
    CHECK(count_files(data / "notes-backup") == 1);
    {
        std::string old;
        for (auto& e : fs::directory_iterator(data / "notes-backup")) old = slurp(e.path());
        CHECK(old == "# Aether\r\nChat app for Storm.\r\nZoom is planned.\r\n");
    }
    r = hub.call(edit, obj({{"path", "Home"}, {"find", ""}, {"replace", "x"}}));
    CHECK(!r.ok);

    // append: a new line first when the note does not end in one
    put(vault / "NoEnd.md", "last line");
    r = hub.call(append, obj({{"path", "NoEnd"}, {"text", "added"}}));
    CHECK(r.ok && slurp(vault / "NoEnd.md") == "last line\nadded\n");
    r = hub.call(append, obj({{"path", "Home"}, {"text", "  "}}));
    CHECK(!r.ok);
    r = hub.call(append, obj({{"path", "Missing"}, {"text", "x"}}));
    CHECK(!r.ok && !fs::exists(vault / "Missing.md"));
    CHECK(count_files(data / "notes-backup") == 2);

    // a change in the middle of the vault never touches the hidden folders or the file outside
    CHECK(slurp(vault / ".git" / "config.md") == "secret git thing\n" && slurp(root / "outside.md") == "outside the vault\n");

    // a vault that is not there is a start error in words
    Connectors c2(root / "data2");
    Hub hub2(c2);
    Json missing = c2.add(obj({{"name", "Gone"}, {"type", "coreshell"}, {"vault", (root / "no-such-folder").u8string()}}));
    c2.set_enabled(missing.get_str("id"), true);
    hub2.refresh();
    hub2.wait_idle(5000);
    Json st = hub2.status();
    CHECK(st.at("connectors").items()[0].get_str("state") == "error" && has(st.at("connectors").items()[0].get_str("error"), "not found"));
}

int main(int argc, char** argv) {
    if (argc >= 3 && std::string(argv[1]) == "--http") return run_http(argv[2]);
    fs::path exe_dir = fs::absolute(fs::path(argv[0])).parent_path();
    fs::path root = fs::temp_directory_path() / ("aether-mcp-" + new_id());
    test_pure();
    test_client();
    test_hub(root / "hub");
    test_hub_failure(root / "fail");
    test_connector_list(root / "list");
    test_stdio(exe_dir, root / "stdio");
    test_notes(root / "notes");
    std::error_code ec;
    fs::remove_all(root, ec);
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
