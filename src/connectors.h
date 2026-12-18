// The connectors Aether knows about: a list kept in connectors.json in the data folder.
//
// A connector is an MCP server: a program Aether starts ("stdio": command and args) or a web address
// ("http": url). It starts switched off. The list only stores them; mcp.h starts and talks to them.
// A bearer token for an http server is not kept here: App keeps it in the encrypted vault, and the
// list only says whether there is one (hasToken). Per tool, toolModes holds "allow", "ask" or "block".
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

    // Adds a stdio server. Throws std::invalid_argument with a message the user can read.
    Json add(const std::string& name, const std::string& command, const std::string& args);
    // Adds a server from {name, type: "stdio"|"http", command, args, url, hasToken}.
    Json add(const Json& fields);

    // One saved connector (a null Json if there is none).
    Json get(const std::string& id) const;
    // Switches a connector on or off. Throws std::invalid_argument if there is no such connector.
    void set_enabled(const std::string& id, bool on);
    // Sets what happens when the model calls a tool: "allow", "ask" or "block"; "" goes back to the default.
    void set_tool_mode(const std::string& id, const std::string& tool, const std::string& mode);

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
