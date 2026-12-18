#include "connectors.h"

#include <stdexcept>

#include "util.h"

namespace aether {

namespace {

constexpr size_t kMaxConnectors = 30;
constexpr size_t kMaxName = 40;
constexpr size_t kMaxCommand = 260;
constexpr size_t kMaxArgs = 1000;
constexpr size_t kMaxUrl = 500;

std::string trim_copy(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return {};
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

bool has_control_chars(const std::string& s) {
    for (unsigned char c : s) {
        if (c < 0x20 && c != '\t') return true;
    }
    return false;
}

}  // namespace

Connectors::Connectors(std::filesystem::path dir) : path_(std::move(dir) / "connectors.json") {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
}

void Connectors::load_locked() {
    std::string text;
    if (!std::filesystem::exists(path_)) return;
    Json file;
    if (!read_file(path_, text) || !Json::parse(text, file) || !file.at("connectors").is_array()) {
        // Keep a copy of a file we cannot read, and start an empty list.
        std::error_code ec;
        std::filesystem::rename(path_, path_.string() + ".damaged-" + new_id().substr(0, 8), ec);
        return;
    }
    items_ = file.at("connectors");
}

void Connectors::save_locked() const {
    Json file = Json::object();
    file.set("connectors", items_);
    write_file_atomic(path_, file.dump());
}

Json Connectors::list() const {
    std::lock_guard<std::mutex> guard(lock_);
    Json out = Json::object();
    out.set("connectors", items_);
    return out;
}

Json Connectors::add(const std::string& name, const std::string& command, const std::string& args) {
    Json fields = Json::object();
    fields.set("name", name);
    fields.set("type", "stdio");
    fields.set("command", command);
    fields.set("args", args);
    return add(fields);
}

Json Connectors::add(const Json& fields) {
    std::string name = trim_copy(fields.get_str("name"));
    std::string type = fields.get_str("type", "stdio");
    std::string command = trim_copy(fields.get_str("command"));
    std::string args = trim_copy(fields.get_str("args"));
    std::string url = trim_copy(fields.get_str("url"));
    if (name.empty() || name.size() > kMaxName || has_control_chars(name)) {
        throw std::invalid_argument("Give the server a name of up to 40 letters or numbers.");
    }
    if (type != "stdio" && type != "http" && type != "coreshell") throw std::invalid_argument("A server is either a program or a web address.");
    std::string vault = trim_copy(fields.get_str("vault"));
    if (type == "coreshell") {
        // Coreshell notes, built in: no program or address, only the notes folder
        if (vault.empty() || vault.size() > kMaxCommand || has_control_chars(vault)) {
            throw std::invalid_argument("Give the folder your Coreshell notes are in, up to 260 characters.");
        }
        command.clear();
        args.clear();
        url.clear();
    } else if (type == "stdio") {
        if (command.empty() || command.size() > kMaxCommand || has_control_chars(command)) {
            throw std::invalid_argument("Give the command that starts the server, up to 260 characters.");
        }
        if (args.size() > kMaxArgs || has_control_chars(args)) {
            throw std::invalid_argument("The arguments are too long.");
        }
        url.clear();
    } else {
        bool https = url.rfind("https://", 0) == 0;
        bool http = url.rfind("http://", 0) == 0;
        if ((!https && !http) || url.size() > kMaxUrl || has_control_chars(url) || url.find(' ') != std::string::npos ||
            url.find('@') != std::string::npos) {
            throw std::invalid_argument("Give the web address of the server, starting with https:// (no spaces, no name or password in it).");
        }
        if (http) {
            // Plain http is for servers on this PC only: anything else could be read on the way.
            size_t start = 7, end = url.find_first_of(":/?", start);
            std::string host = url.substr(start, end == std::string::npos ? std::string::npos : end - start);
            if (host != "localhost" && host != "127.0.0.1" && host != "[::1]") {
                throw std::invalid_argument("Use an https:// address. Plain http:// only works for a server on this PC (localhost).");
            }
        }
        command.clear();
        args.clear();
    }

    std::lock_guard<std::mutex> guard(lock_);
    if (items_.size() >= kMaxConnectors) throw std::invalid_argument("That is enough connectors. Remove one first.");

    Json item = Json::object();
    item.set("id", new_id());
    item.set("name", name);
    item.set("type", type);
    item.set("command", command);
    item.set("args", args);
    item.set("url", url);
    if (type == "coreshell") item.set("vault", vault);
    item.set("hasToken", Json(type == "http" && fields.at("hasToken").boolean(false)));
    item.set("enabled", false);  // off until the user turns it on
    item.set("toolModes", Json::object());
    items_.push(item);
    save_locked();
    return item;
}

Json Connectors::get(const std::string& id) const {
    std::lock_guard<std::mutex> guard(lock_);
    for (const Json& it : items_.items()) {
        if (it.get_str("id") == id) return it;
    }
    return Json();
}

void Connectors::set_enabled(const std::string& id, bool on) {
    std::lock_guard<std::mutex> guard(lock_);
    for (Json& it : items_.items()) {
        if (it.get_str("id") == id) {
            it.set("enabled", Json(on));
            save_locked();
            return;
        }
    }
    throw std::invalid_argument("That connector is gone.");
}

void Connectors::set_tool_mode(const std::string& id, const std::string& tool, const std::string& mode) {
    if (tool.empty() || tool.size() > 200) throw std::invalid_argument("That tool has no name.");
    if (!mode.empty() && mode != "allow" && mode != "ask" && mode != "block") {
        throw std::invalid_argument("A tool is allowed, asks first, or is blocked.");
    }
    std::lock_guard<std::mutex> guard(lock_);
    for (Json& it : items_.items()) {
        if (it.get_str("id") != id) continue;
        Json modes = it.at("toolModes").is_object() ? it.at("toolModes") : Json::object();
        if (mode.empty()) modes.erase(tool);
        else modes.set(tool, mode);
        if (modes.size() > 500) throw std::invalid_argument("That is too many tool settings.");
        it.set("toolModes", modes);
        save_locked();
        return;
    }
    throw std::invalid_argument("That connector is gone.");
}

void Connectors::remove(const std::string& id) {
    std::lock_guard<std::mutex> guard(lock_);
    auto& v = items_.items();
    for (auto it = v.begin(); it != v.end(); ++it) {
        if (it->get_str("id") == id) {
            v.erase(it);
            save_locked();
            return;
        }
    }
    throw std::invalid_argument("That connector is gone.");
}

}  // namespace aether
