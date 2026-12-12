// The user's to-do list, kept in todos.json in the data folder, and the todo tool the local model
// can call. Nothing here leaves this PC.
#pragma once

#include <filesystem>
#include <mutex>
#include <string>

#include "json.h"

namespace aether {

struct TodoReply {
    std::string text;  // what the model is told
    int open = 0;      // to-dos still open after the call
    bool changed = false;  // the call touched the list
};

class Todos {
public:
    explicit Todos(std::filesystem::path dir);

    // {"todos": [ {id, text, done}, ... ], "open": n}
    Json list() const;

    // Adds one. Throws std::invalid_argument with a message the user can read.
    Json add(const std::string& text);

    // Ticks or unticks one. Throws std::invalid_argument if there is no such to-do.
    void set_done(const std::string& id, bool done);

    // Removes one. Throws std::invalid_argument if there is no such to-do.
    void remove(const std::string& id);

    // Removes every to-do. Returns how many were removed.
    size_t clear();

    int open_count() const;

    // Runs one call from the model: action is add, list, done, remove or clear. Never throws.
    TodoReply apply(const std::string& action, const std::string& text, const std::string& id);

private:
    void load_locked();
    void save_locked() const;
    int open_locked() const;

    std::filesystem::path file_;
    mutable std::mutex lock_;
    Json items_;
};

}  // namespace aether
