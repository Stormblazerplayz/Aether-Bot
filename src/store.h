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

    // The roster, Lightning first. A bot is {id, name, color, icon, model, builtin, lightning, proactive, role,
    // autonomy, instructions, starters, notes, consoleAgent, created}. instructions null means the bot's default text
    // (prompts.h: Lightning's shipped text, or the default of its role; none for a bot built on Lightning). role is
    // what the bot is for (helper when it has none; Lightning is the builder, plain Claude is plain). autonomy is how
    // much it decides without asking ("balanced" when it has none). starters are the buttons of its empty chat page
    // (up to config::kMaxStarters texts; none means the usual ones). lightning says whether the bot builds on
    // Lightning's way of working (on for a bot saved without it, except the plain Claude bot, and never for Lightning
    // itself). proactive says whether the bot works ahead of the person and offers next steps (on for every bot saved
    // without it). Built-ins are added if missing, and a damaged bots.json is kept aside under another name rather
    // than overwritten.
    Json bots();
    std::optional<Json> find_bot(const std::string& id);
    Json create_bot(const std::string& name, const std::string& color, const std::string& icon,
                    const std::string& model, bool lightning, bool proactive, Json instructions,
                    Json starters = Json::array(), const std::string& role = {}, const std::string& autonomy = {});
    Json update_bot(const std::string& id, const std::function<void(Json&)>& change);  // throws NotFound
    void delete_bot(const std::string& id);  // the bot, its chats and their images; throws NotFound
    std::vector<std::string> chats_of_bot(const std::string& id) const;

    // Teams, kept in teams.json as a list of {id, name, bots, created}. bots are bot ids, the lead first. A team that
    // cannot be read right now is not replaced by a save (see store.cpp).
    Json teams() const;
    std::optional<Json> find_team(const std::string& id) const;
    Json create_team(const std::string& name, const std::vector<std::string>& bot_ids);
    // Changes the team with change(team). When the lead changes, the team's chats take the new lead's bot and model
    // (without a new "updated" time). Throws NotFound.
    Json update_team(const std::string& id, const std::function<void(Json&)>& change);
    void delete_team(const std::string& id);  // the team, its team chats and their files; throws NotFound
    std::vector<std::string> chats_of_team(const std::string& id) const;
    std::optional<Json> team_of_bot(const std::string& bot_id) const;  // the team the bot is in, if any

    // team is the team's id for a team chat, or "" for a normal one.
    Json create_chat(const std::string& bot_id, const std::string& model, const std::string& team = "");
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
    Json load_teams(bool writing) const;  // teams.json as saved and tidied (store.cpp explains the damaged cases)
    void write_teams(const Json& list);

    std::filesystem::path root_;
    mutable std::recursive_mutex lock_;
};

}  // namespace aether
