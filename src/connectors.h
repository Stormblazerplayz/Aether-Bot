// The connectors Aether knows about: a list kept in connectors.json in the data folder.
//
// This step only stores the list. A connector is not started and nothing it names is run.
// Secrets are not kept here yet: they will go in the encrypted vault when a connector needs one.
#pragma once

#include <filesystem>
#include <mutex>
#include <string>

#include "json.h"

namespace aether {

class Connectors {
public:
    explicit Connectors(std::filesystem::path dir);

    // {"connectors": [ {id, name, command, args, enabled}, ... ]}
    Json list() const;

    // Adds a custom server. Throws std::invalid_argument with a message the user can read.
    Json add(const std::string& name, const std::string& command, const std::string& args);

    // Removes one. Throws std::invalid_argument if there is no such connector.
    void remove(const std::string& id);

private:
    void load_locked();
    void save_locked() const;

    std::filesystem::path path_;
    mutable std::mutex lock_;
    Json items_ = Json::array();
};

}  // namespace aether
