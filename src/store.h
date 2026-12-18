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

    // The roster, Lightning first. A bot is {id, name, color, model, builtin, instructions, created};
    // instructions null means the built-in text. Built-ins are added if missing, and a damaged
    // bots.json is kept aside under another name rather than overwritten.
    Json bots();
    std::optional<Json> find_bot(const std::string& id);
    Json create_bot(const std::string& name, const std::string& color, const std::string& model, Json instructions);
    Json update_bot(const std::string& id, const std::function<void(Json&)>& change);  // throws NotFound
    void delete_bot(const std::string& id);  // the bot, its chats and their images; throws NotFound
    std::vector<std::string> chats_of_bot(const std::string& id) const;

    Json create_chat(const std::string& bot_id, const std::string& model);
    Json get_chat(const std::string& id) const;  // throws NotFound
    // Loads the chat fresh, lets change(chat) edit it, and saves it. Throws NotFound.
    Json mutate_chat(const std::string& id, const std::function<void(Json&)>& change);
    // Saves the fixed hello of a new chat: a hidden user line (hidden_text) and the bot's hello (hello_text).
    // Returns false, and saves nothing, when the chat already has messages. Throws NotFound.
    bool say_hello(const std::string& id, const std::string& hidden_text, const std::string& hello_text);
    // The one chat the window shows. Created on first use. The messages of every chat saved before are merged
    // into it once, in time order; the old chat files are kept, and a copy of them goes to backup-chats-<time>/.
    Json main_chat();
    // Empties the main chat after keeping its messages in archive/chat-<time>.json. Never deletes data.
    Json clear_main_chat();
    // Copies the chat file into backups/ (once per start, only when it holds messages); the newest 20 are kept.
    void backup_chat_on_start();
    Json list_chats() const;  // newest first
    void delete_chat(const std::string& id);

    std::string save_upload(const std::string& bytes, const std::string& ext);
    std::optional<std::filesystem::path> upload_file(const std::string& id) const;
    // Files Aether sends in the chat (sounds, videos, documents): kept apart from the person's picture uploads.
    std::string save_media(const std::string& bytes, const std::string& ext);
    std::optional<std::filesystem::path> media_file(const std::string& id, const std::string& ext) const;
    void delete_upload(const std::string& id);

private:
    std::filesystem::path chat_path(const std::string& id) const;  // throws NotFound
    void write_chat(Json& chat);
    void write_bots(const Json& list);

    std::filesystem::path root_;
    mutable std::recursive_mutex lock_;
};

}  // namespace aether
