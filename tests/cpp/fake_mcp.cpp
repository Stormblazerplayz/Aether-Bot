// A tiny MCP server for the tests: speaks newline-delimited JSON-RPC on stdin/stdout.
// Tools: echo (read-only), write (changes things), fail (isError), slow (3 s), words (text + image + link).
// Flags: --crash (print an error and exit before answering), --pages (list tools in two pages),
//        --noise (print a log line that is not JSON first), --ping (ask the client ping before each call's reply).
#include <chrono>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <string>
#include <thread>

#include "json.h"

using namespace aether;

static void send(const Json& j) {
    std::string line = j.dump();
    std::fwrite(line.data(), 1, line.size(), stdout);
    std::fputc('\n', stdout);
    std::fflush(stdout);
}

static Json reply(const Json& id, Json result) {
    Json r = Json::object();
    r.set("jsonrpc", "2.0");
    r.set("id", id);
    r.set("result", std::move(result));
    return r;
}

static Json text_result(const std::string& text, bool error = false) {
    Json part = Json::object();
    part.set("type", "text");
    part.set("text", text);
    Json content = Json::array();
    content.push(part);
    Json r = Json::object();
    r.set("content", content);
    if (error) r.set("isError", true);
    return r;
}

static Json tool(const char* name, const char* description, bool read_only, bool hint) {
    Json t = Json::object();
    t.set("name", name);
    t.set("description", description);
    Json schema = Json::object();
    schema.set("type", "object");
    Json props = Json::object();
    Json text = Json::object();
    text.set("type", "string");
    props.set("text", text);
    schema.set("properties", props);
    t.set("inputSchema", schema);
    if (hint) {
        Json ann = Json::object();
        ann.set("readOnlyHint", read_only);
        t.set("annotations", ann);
    }
    return t;
}

int main(int argc, char** argv) {
    bool pages = false, noise = false, ping = false;
    for (int i = 1; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--crash")) {
            std::fprintf(stderr, "fake server: cannot open its config\n");
            return 3;
        }
        if (!std::strcmp(argv[i], "--pages")) pages = true;
        if (!std::strcmp(argv[i], "--noise")) noise = true;
        if (!std::strcmp(argv[i], "--ping")) ping = true;
    }
    if (noise) {
        std::puts("fake server starting up (this line is not JSON)");
        std::fflush(stdout);
    }
    std::string line;
    while (std::getline(std::cin, line)) {
        Json m;
        if (!Json::parse(line, m) || !m.is_object()) continue;
        const std::string method = m.get_str("method");
        const Json id = m.at("id");
        if (method == "initialize") {
            Json r = Json::object();
            r.set("protocolVersion", "2025-06-18");
            r.set("capabilities", Json::object());
            Json info = Json::object();
            info.set("name", "FakeServer");
            info.set("version", "0.1");
            r.set("serverInfo", info);
            send(reply(id, r));
        } else if (method == "tools/list") {
            Json tools = Json::array();
            const std::string cursor = m.at("params").get_str("cursor");
            if (!pages || cursor.empty()) {
                tools.push(tool("echo", "Repeats the text.", true, true));
                tools.push(tool("write", "Writes something somewhere.", false, true));
            }
            if (!pages || !cursor.empty()) {
                tools.push(tool("fail", "Always fails.", false, false));
                tools.push(tool("slow", "Takes three seconds.", true, true));
                tools.push(tool("words", "Text, an image and a link.", true, true));
            }
            Json r = Json::object();
            r.set("tools", tools);
            if (pages && cursor.empty()) r.set("nextCursor", "p2");
            send(reply(id, r));
        } else if (method == "tools/call") {
            const std::string name = m.at("params").get_str("name");
            const Json& args = m.at("params").at("arguments");
            if (ping) {
                Json p = Json::object();
                p.set("jsonrpc", "2.0");
                p.set("id", 9000);
                p.set("method", "ping");
                send(p);
            }
            if (name == "echo") send(reply(id, text_result("echo:" + args.get_str("text"))));
            else if (name == "write") send(reply(id, text_result("wrote:" + args.get_str("text"))));
            else if (name == "fail") send(reply(id, text_result("it broke", true)));
            else if (name == "slow") {
                std::this_thread::sleep_for(std::chrono::seconds(3));
                send(reply(id, text_result("late")));
            } else if (name == "words") {
                Json content = Json::array();
                Json a = Json::object();
                a.set("type", "text");
                a.set("text", "first");
                Json b = Json::object();
                b.set("type", "image");
                b.set("mimeType", "image/png");
                b.set("data", "AAAA");
                Json c = Json::object();
                c.set("type", "resource_link");
                c.set("name", "doc");
                c.set("uri", "file:///doc");
                content.push(a);
                content.push(b);
                content.push(c);
                Json r = Json::object();
                r.set("content", content);
                send(reply(id, r));
            } else {
                Json e = Json::object();
                e.set("jsonrpc", "2.0");
                e.set("id", id);
                Json err = Json::object();
                err.set("code", -32602);
                err.set("message", "Unknown tool: " + name);
                e.set("error", err);
                send(e);
            }
        }
        // notifications and pings from the client need no answer
    }
    return 0;
}
