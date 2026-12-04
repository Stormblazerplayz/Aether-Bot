// Bots, chats and uploaded images, kept as JSON and image files in the data folder.
// Every change is a read-modify-write under one lock, so a reply that finishes after a
// rename or a bot edit does not undo it.
#pragma once

#include <filesystem>
#include <functional>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

#include "json.h"

namespace aether {

inline constexpr const char* kNewChatTitle = "New chat";

struct NotFound : std::runtime_error {
    NotFound() : std::runtime_error("not found") {}
};

class Store {
public:
    explicit Store(std::filesystem::path root);

    const std::filesystem::path& root() const { return root_; }

    // The roster, Lightning first. A bot is {id, name, color, icon, model, builtin, lightning, proactive,
    // instructions, created}; instructions null means the built-in text; lightning says whether the bot builds on
    // Lightning's way of working (on for a bot saved without it, except the plain Claude bot, and never for Lightning
    // itself); proactive says whether the bot works ahead of the person and offers next steps (on for every bot saved
    // without it). Built-ins are added if missing, and a damaged bots.json is kept aside under another name rather
    // than overwritten.
    Json bots();
    std::optional<Json> find_bot(const std::string& id);
    Json create_bot(const std::string& name, const std::string& color, const std::string& icon,
                    const std::string& model, bool lightning, bool proactive, Json instructions);
    Json update_bot(const std::string& id, const std::function<void(Json&)>& change);  // throws NotFound
    void delete_bot(const std::string& id);  // the bot, its chats and their images; throws NotFound
    std::vector<std::string> chats_of_bot(const std::string& id) const;

    Json create_chat(const std::string& bot_id, const std::string& model);
    Json get_chat(const std::string& id) const;  // throws NotFound
    // Loads the chat fresh, lets change(chat) edit it, and saves it. Throws NotFound.
    Json mutate_chat(const std::string& id, const std::function<void(Json&)>& change);
    Json list_chats() const;  // newest first
    void delete_chat(const std::string& id);
    // The folder a chat's files live in (workspaces/<chat id>). Not created here. Throws NotFound for a bad id.
    std::filesystem::path chat_workspace(const std::string& chat_id) const;

    std::string save_upload(const std::string& bytes, const std::string& ext);
    std::optional<std::filesystem::path> upload_file(const std::string& id) const;
    void delete_upload(const std::string& id);

private:
    std::filesystem::path chat_path(const std::string& id) const;  // throws NotFound
    void write_chat(Json& chat);
    void write_bots(const Json& list);

    std::filesystem::path root_;
    mutable std::recursive_mutex lock_;
};

}  // namespace aether
