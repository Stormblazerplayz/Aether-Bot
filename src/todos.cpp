#include "todos.h"

#include <stdexcept>

#include "util.h"

namespace aether {

namespace {

constexpr size_t kMaxTodos = 200;
constexpr size_t kMaxText = 200;

std::string trimmed(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return {};
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

bool has_control(const std::string& s) {
    for (unsigned char c : s) {
        if (c < 0x20 && c != '\t') return true;
    }
    return false;
}

}  // namespace

Todos::Todos(std::filesystem::path dir) : file_(dir / "todos.json") {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
}

void Todos::load_locked() {
    std::string text;
    Json j;
    if (read_file(file_, text) && Json::parse(text, j) && j.at("todos").is_array()) {
        items_ = j.at("todos");
    } else {
        items_ = Json::array();
    }
}

void Todos::save_locked() const {
    Json j = Json::object();
    j.set("todos", items_);
    write_file_atomic(file_, j.dump());
}

int Todos::open_locked() const {
    int n = 0;
    for (const Json& t : items_.items()) {
        if (!t.at("done").boolean()) n++;
    }
    return n;
}

Json Todos::list() const {
    std::lock_guard<std::mutex> guard(lock_);
    Json j = Json::object();
    j.set("todos", items_);
    j.set("open", open_locked());
    return j;
}

int Todos::open_count() const {
    std::lock_guard<std::mutex> guard(lock_);
    return open_locked();
}

Json Todos::add(const std::string& raw) {
    const std::string text = trimmed(raw);
    if (text.empty()) throw std::invalid_argument("Write what the to-do is.");
    if (text.size() > kMaxText) throw std::invalid_argument("A to-do can be up to 200 characters.");
    if (has_control(text)) throw std::invalid_argument("A to-do cannot hold control characters.");
    std::lock_guard<std::mutex> guard(lock_);
    if (items_.items().size() >= kMaxTodos) throw std::invalid_argument("The list is full. Remove some to-dos first.");
    Json t = Json::object();
    t.set("id", new_id());
    t.set("text", text);
    t.set("done", false);
    t.set("added", now_iso());
    items_.push(t);
    save_locked();
    return t;
}

void Todos::set_done(const std::string& id, bool done) {
    std::lock_guard<std::mutex> guard(lock_);
    for (Json& t : items_.items()) {
        if (t.get_str("id") != id) continue;
        t.set("done", done);
        save_locked();
        return;
    }
    throw std::invalid_argument("There is no to-do with that id.");
}

void Todos::remove(const std::string& id) {
    std::lock_guard<std::mutex> guard(lock_);
    auto& items = items_.items();
    for (auto it = items.begin(); it != items.end(); ++it) {
        if (it->get_str("id") != id) continue;
        items.erase(it);
        save_locked();
        return;
    }
    throw std::invalid_argument("There is no to-do with that id.");
}

size_t Todos::clear() {
    std::lock_guard<std::mutex> guard(lock_);
    const size_t n = items_.items().size();
    items_ = Json::array();
    save_locked();
    return n;
}

TodoReply Todos::apply(const std::string& action, const std::string& text, const std::string& id) {
    TodoReply r;
    try {
        if (action == "add") {
            Json t = add(text);
            r.text = "Added to the to-do list: " + t.get_str("text") + " (id " + t.get_str("id") + ").";
            r.changed = true;
        } else if (action == "done") {
            set_done(id, true);
            r.text = "Marked done.";
            r.changed = true;
        } else if (action == "remove") {
            remove(id);
            r.text = "Removed.";
            r.changed = true;
        } else if (action == "clear") {
            r.text = "Cleared " + std::to_string(clear()) + " to-dos.";
            r.changed = true;
        } else if (action == "list") {
            const Json all = list();
            std::string out;
            for (const Json& t : all.at("todos").items()) {
                out += (t.at("done").boolean() ? "[x] " : "[ ] ") + t.get_str("text") + " (id " + t.get_str("id") + ")\n";
            }
            r.text = out.empty() ? "The to-do list is empty." : out;
        } else {
            r.text = "Unknown action. Use add, list, done, remove or clear.";
        }
    } catch (const std::invalid_argument& e) {
        r.text = e.what();
    } catch (const std::exception&) {
        r.text = "The to-do list could not be saved on this PC.";
    }
    r.open = open_count();
    return r;
}

}  // namespace aether
