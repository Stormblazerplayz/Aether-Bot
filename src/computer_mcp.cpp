#include "computer_mcp.h"

namespace aether {

namespace {

Json error_reply(const Json& id, long long code, const std::string& message) {
    Json out = Json::object();
    out.set("jsonrpc", "2.0");
    out.set("id", id);
    Json e = Json::object();
    e.set("code", code);
    e.set("message", message);
    out.set("error", std::move(e));
    return out;
}

Json result_reply(const Json& id, Json result) {
    Json out = Json::object();
    out.set("jsonrpc", "2.0");
    out.set("id", id);
    out.set("result", std::move(result));
    return out;
}

Json text_block(const std::string& text) {
    Json b = Json::object();
    b.set("type", "text");
    b.set("text", text);
    return b;
}

Json prop(const char* type, const char* description) {
    Json p = Json::object();
    p.set("type", type);
    p.set("description", description);
    return p;
}

Json number_pair(const char* description) {
    Json p = Json::object();
    p.set("type", "array");
    p.set("description", description);
    Json item = Json::object();
    item.set("type", "integer");
    p.set("items", std::move(item));
    p.set("minItems", 2);
    p.set("maxItems", 2);
    return p;
}

}  // namespace

Json computer_mcp_tool() {
    Json tool = Json::object();
    tool.set("name", "computer");
    tool.set("description",
             "Look at the person's screen and use their mouse and keyboard. Every action returns a fresh screenshot. "
             "Coordinates are pixels of the latest screenshot, counted from its top left. Start with action "
             "screenshot. The person is asked before actions, and can press Stop at any time; if a result says "
             "stopped or not allowed, stop and say what is left. At most 40 actions fit in one reply.");
    Json schema = Json::object();
    schema.set("type", "object");
    Json props = Json::object();
    Json action = prop("string", "What to do.");
    Json names = Json::array();
    for (const char* n : {"screenshot", "zoom", "left_click", "right_click", "middle_click", "double_click",
                          "triple_click", "left_click_drag", "mouse_move", "left_mouse_down", "left_mouse_up",
                          "cursor_position", "scroll", "type", "key", "hold_key", "wait"}) {
        names.push(Json(std::string(n)));
    }
    action.set("enum", std::move(names));
    props.set("action", std::move(action));
    props.set("coordinate", number_pair("[x, y] to click, move to, scroll at, or end a drag at."));
    props.set("start_coordinate", number_pair("[x, y] where left_click_drag starts."));
    Json region = Json::object();
    region.set("type", "array");
    region.set("description", "[x0, y0, x1, y1] of the part of the screenshot to look at closely (zoom).");
    Json ri = Json::object();
    ri.set("type", "integer");
    region.set("items", std::move(ri));
    region.set("minItems", 4);
    region.set("maxItems", 4);
    props.set("region", std::move(region));
    props.set("text", prop("string", "Text to type (type); a key or combination such as Return or ctrl+c (key, hold_key); or a modifier held during a click or scroll."));
    Json dir = prop("string", "Scroll direction.");
    Json dirs = Json::array();
    for (const char* d : {"up", "down", "left", "right"}) dirs.push(Json(std::string(d)));
    dir.set("enum", std::move(dirs));
    props.set("scroll_direction", std::move(dir));
    props.set("scroll_amount", prop("integer", "How many notches to scroll (1 to 50)."));
    props.set("duration", prop("number", "Seconds to wait or hold a key (most 30)."));
    props.set("repeat", prop("integer", "How many times to press a key (1 to 100)."));
    schema.set("properties", std::move(props));
    Json required = Json::array();
    required.push(Json(std::string("action")));
    schema.set("required", std::move(required));
    tool.set("inputSchema", std::move(schema));
    return tool;
}

Json notifications_mcp_tool() {
    const ToolSpec* spec = find_tool_spec("notifications");
    Json tool = Json::object();
    tool.set("name", "notifications");
    tool.set("description", spec ? spec->description : std::string("Read the user's recent Windows notifications."));
    Json schema = Json::object();
    schema.set("type", "object");
    Json props = Json::object();
    props.set("minutes", prop("integer", "How far back to look, in minutes (default 30, at most 1440)."));
    props.set("app", prop("string", "Only this app, such as Discord."));
    props.set("limit", prop("integer", "The most notifications to return (default 20, at most 50)."));
    schema.set("properties", std::move(props));
    tool.set("inputSchema", std::move(schema));
    return tool;
}

std::string computer_mcp_config(const std::string& url) {
    Json server = Json::object();
    server.set("type", "http");
    server.set("url", url);
    Json servers = Json::object();
    servers.set(kComputerMcpServer, std::move(server));
    Json out = Json::object();
    out.set("mcpServers", std::move(servers));
    return out.dump();
}

std::optional<Json> computer_mcp_handle(const Json& message, const ComputerMcpRun& run, const McpExtra* extra,
                                        bool with_computer) {
    if (!message.is_object()) return error_reply(Json(), -32600, "The message must be a JSON object.");
    const std::string method = message.get_str("method");
    const Json* id_ptr = message.find("id");
    if (!id_ptr) return std::nullopt;  // a notification: no answer
    const Json id = *id_ptr;
    if (method.empty()) return error_reply(id, -32600, "There is no method.");

    if (method == "initialize") {
        // Echo a version the client names that this server knows; else the newest one it knows.
        const std::string wanted = message.at("params").get_str("protocolVersion");
        std::string version = "2025-06-18";
        for (const char* v : {"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}) {
            if (wanted == v) version = v;
        }
        Json result = Json::object();
        result.set("protocolVersion", version);
        Json caps = Json::object();
        Json tools = Json::object();
        tools.set("listChanged", false);
        caps.set("tools", std::move(tools));
        result.set("capabilities", std::move(caps));
        Json info = Json::object();
        info.set("name", "aether-computer");
        info.set("version", "1");
        result.set("serverInfo", std::move(info));
        return result_reply(id, std::move(result));
    }
    if (method == "ping") return result_reply(id, Json::object());
    if (method == "tools/list") {
        Json result = Json::object();
        Json list = Json::array();
        if (with_computer) list.push(computer_mcp_tool());
        if (extra) list.push(extra->tool);
        result.set("tools", std::move(list));
        return result_reply(id, std::move(result));
    }
    if (method == "tools/call") {
        const Json& params = message.at("params");
        const std::string name = params.get_str("name");
        if (extra && name == extra->tool.get_str("name")) {
            Json input = params.at("arguments");
            if (!input.is_object()) input = Json::object();
            ToolResult r;
            try {
                r = extra->run(input);
            } catch (const std::exception&) {
                r = {false, "That tool failed on this PC."};
            }
            Json result = Json::object();
            Json content = Json::array();
            content.push(text_block(r.text.empty() ? (r.ok ? "Done." : "That did not work.") : r.text));
            result.set("content", std::move(content));
            result.set("isError", !r.ok);
            return result_reply(id, std::move(result));
        }
        if (name != "computer" || !with_computer) {
            return error_reply(id, -32602, "There is no tool called " + name.substr(0, 40) + ".");
        }
        Json input = params.at("arguments");
        if (!input.is_object()) input = Json::object();
        const std::string action = input.get_str("action");
        input.erase("action");
        ToolResult r;
        if (action.empty()) {
            r = {false, "Give an action, such as screenshot."};
        } else {
            try {
                r = run(action, input);
            } catch (const std::exception&) {
                r = {false, "Computer use failed on this PC."};
            }
        }
        Json result = Json::object();
        Json content = Json::array();
        content.push(text_block(r.text.empty() ? (r.ok ? "Done." : "That did not work.") : r.text));
        if (!r.image.empty()) {
            Json img = Json::object();
            img.set("type", "image");
            img.set("data", r.image);
            img.set("mimeType", r.image_type.empty() ? "image/jpeg" : r.image_type);
            content.push(std::move(img));
        }
        result.set("content", std::move(content));
        result.set("isError", !r.ok);
        return result_reply(id, std::move(result));
    }
    return error_reply(id, -32601, "Unknown method.");
}

}  // namespace aether
