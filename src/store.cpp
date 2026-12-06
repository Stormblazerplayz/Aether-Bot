#include "store.h"

#include <algorithm>
#include <utility>

#include "config.h"
#include "messages.h"
#include "proactive.h"
#include "prompts.h"
#include "skills.h"
#include "team.h"
#include "todos.h"
#include "tools.h"
#include "util.h"

namespace aether {

namespace fs = std::filesystem;

static const char* const kExtensions[] = {"png", "jpg", "gif", "webp"};

static bool load_json(const fs::path& path, Json& out) {
    std::string text;
    return read_file(path, text) && Json::parse(text, out);
}

static std::string bot_of(const Json& chat) {
    std::string id = chat.get_str("botId");
    return is_hex_id(id) ? id : config::kLightningBotId;
}

// A bot's Console agent, tidied (console.h). Off, with no agent, when nothing usable is saved.
static Json tidy_console(const Json& saved) {
    Json agent = Json::object();
    agent.set("on", saved.at("on").boolean());
    agent.set("agentId", utf8_prefix(trim(saved.get_str("agentId")), config::kConsoleIdChars));
    agent.set("environmentId", utf8_prefix(trim(saved.get_str("environmentId")), config::kConsoleIdChars));
    agent.set("agentName", clean_line(saved.get_str("agentName"), config::kAgentNameChars));
    return agent;
}

static Json new_bot(const std::string& id, const std::string& name, const std::string& color,
                    const std::string& icon, const std::string& model, const std::string& builtin, bool lightning,
                    bool proactive, Json instructions, Json starters = Json::array(), const std::string& role = {},
                    const std::string& autonomy = {}) {
    Json bot = Json::object();
    bot.set("id", id);
    bot.set("name", name);
    bot.set("color", color);
    bot.set("icon", icon);
    bot.set("model", model);
    bot.set("builtin", builtin);
    bot.set("lightning", lightning);
    bot.set("proactive", proactive);
    bot.set("role", role_for(builtin, role));          // what the bot is for; its default instructions follow it
    bot.set("autonomy", autonomy_for(autonomy));       // how much it decides without asking
    bot.set("instructions", std::move(instructions));
    bot.set("starters", std::move(starters));
    bot.set("notes", Json::array());
    bot.set("skills", Json::array());               // the library skills the bot has turned on (ids)
    bot.set("consoleAgent", tidy_console(Json()));  // off until the person turns it on
    bot.set("created", now_iso());
    return bot;
}

// The skill ids a bot has turned on: valid ids, no repeats, in order, at most kMaxBotSkills. Whether each one is still
// in the library is checked where the skill is used.
static Json tidy_bot_skills(const Json& saved) {
    Json list = Json::array();
    for (const std::string& id : skill_ids_of(saved)) {
        if (list.items().size() < kMaxBotSkills) list.push(id);
    }
    return list;
}

// A saved bot with every field present and valid.
static Json tidy_bot(const Json& saved) {
    std::string id = saved.get_str("id");
    std::string name = trim(saved.get_str("name"));
    std::string color = saved.get_str("color");
    std::string icon = saved.get_str("icon");
    std::string model = saved.get_str("model");
    std::string builtin = id == config::kLightningBotId ? "lightning" : id == config::kClaudeBotId ? "claude" : "";
    // A bot saved before icons existed (or with a name this version does not know) gets its usual one.
    if (!config::is_bot_icon(icon)) {
        icon = builtin == "lightning" ? config::kLightningIcon
               : builtin == "claude"  ? config::kClaudeIcon
                                      : config::kFallbackIcon;
    }
    // Does the bot build on Lightning's way of working? A bot saved before the switch existed does, except the
    // plain Claude bot; Lightning itself is the base and never builds on anything.
    const Json& switch_on = saved.at("lightning");
    const bool lightning =
        builtin == "lightning" ? false : switch_on.is_bool() ? switch_on.boolean() : builtin.empty();
    // Does the bot work ahead of the person? Every bot does, built-ins too, until it is told not to.
    const Json& ahead = saved.at("proactive");
    const bool proactive = ahead.is_bool() ? ahead.boolean() : true;
    const Json& instructions = saved.at("instructions");
    Json starters;
    clean_starters(saved.at("starters"), true, starters);  // a hand-edited list is put right, not refused
    Json bot = new_bot(id, name.empty() ? "Bot" : name, config::is_bot_color(color) ? color : "aqua", icon,
                       config::is_any_model(model) ? model : config::kDefaultModel, builtin, lightning, proactive,
                       instructions.is_string() ? instructions : Json(), std::move(starters),
                       saved.get_str("role"), saved.get_str("autonomy"));
    Json notes = Json::array();
    for (const std::string& note : bot_notes(saved)) notes.push(note);
    bot.set("notes", std::move(notes));
    bot.set("skills", tidy_bot_skills(saved.at("skills")));
    bot.set("consoleAgent", tidy_console(saved.at("consoleAgent")));
    bot.set("created", saved.get_str("created"));
    return bot;
}

// A saved team with every field present and valid, or nothing when it has no usable id. Bot ids that are not ids are
// dropped; the routes check the team when it is saved, so this only keeps a hand-edited file from breaking the list.
static Json tidy_team(const Json& saved) {
    const std::string id = saved.get_str("id");
    if (!is_team_id(id)) return Json();
    Json bots = Json::array();
    for (const Json& item : saved.at("bots").items()) {
        if (item.is_string() && is_hex_id(item.str())) bots.push(item.str());
    }
    Json team = Json::object();
    team.set("id", id);
    team.set("name", trim(saved.get_str("name")));
    team.set("bots", std::move(bots));
    team.set("created", saved.get_str("created"));
    return team;
}

// The bot a team is led by: its first bot, or "" for a team with none.
static std::string lead_of(const Json& team) {
    const std::vector<Json>& bots = team.at("bots").items();
    return bots.empty() ? std::string() : bots.front().str();
}

// A chat's team, or "" for a normal chat (and for a chat saved before teams).
static std::string team_of(const Json& chat) {
    const std::string id = chat.get_str("team");
    return is_team_id(id) ? id : std::string();
}

Store::Store(fs::path root) : root_(std::move(root)) {
    fs::create_directories(root_ / "chats");
    fs::create_directories(root_ / "files");
}

void Store::write_bots(const Json& list) {
    Json file = Json::object();
    file.set("bots", list);
    write_file_atomic(root_ / "bots.json", file.dump());
}

Json Store::bots() {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    const fs::path path = root_ / "bots.json";
    std::error_code ec;
    const bool exists = fs::exists(path, ec);
    std::string text;
    const bool readable = exists && read_file(path, text);
    Json saved;
    const bool parsed = readable && Json::parse(text, saved) && saved.at("bots").is_array();

    Json list = Json::array();
    bool has_lightning = false;
    if (parsed) {
        for (const Json& item : saved.at("bots").items()) {
            if (!is_hex_id(item.get_str("id"))) continue;
            has_lightning = has_lightning || item.get_str("id") == config::kLightningBotId;
            list.push(tidy_bot(item));
        }
    }
    if (!has_lightning) {
        list.items().insert(list.items().begin(),
                            new_bot(config::kLightningBotId, "Lightning", "aqua", config::kLightningIcon,
                                    config::kDefaultModel, "lightning", false, true, Json()));
    }
    if (!parsed) {
        list.push(new_bot(config::kClaudeBotId, "Claude", "blue", config::kClaudeIcon, config::kDefaultModel,
                          "claude", false, true, Json()));
    }
    // A file that is there but cannot be opened right now is left alone.
    if (exists && !readable) return list;
    if (!parsed || !has_lightning) {
        if (readable && !parsed) {
            fs::rename(path, root_ / ("bots.json.damaged-" + new_id().substr(0, 8)), ec);
        }
        write_bots(list);
    }
    return list;
}

std::optional<Json> Store::find_bot(const std::string& id) {
    const Json list = bots();
    for (const Json& bot : list.items()) {
        if (bot.get_str("id") == id) return bot;
    }
    return std::nullopt;
}

Json Store::create_bot(const std::string& name, const std::string& color, const std::string& icon,
                       const std::string& model, bool lightning, bool proactive, Json instructions, Json starters,
                       const std::string& role, const std::string& autonomy) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json list = bots();
    if (list.size() >= config::kMaxBots) throw std::runtime_error("too many bots");
    Json bot = new_bot(new_id(), name, color, icon, model, "", lightning, proactive, std::move(instructions),
                       std::move(starters), role, autonomy);
    list.push(bot);
    write_bots(list);
    return bot;
}

Json Store::update_bot(const std::string& id, const std::function<void(Json&)>& change) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json list = bots();
    for (Json& bot : list.items()) {
        if (bot.get_str("id") != id) continue;
        change(bot);
        Json updated = bot;
        write_bots(list);
        return updated;
    }
    throw NotFound();
}

void Store::delete_bot(const std::string& id) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json list = bots();
    auto& items = list.items();
    auto it = std::find_if(items.begin(), items.end(), [&](const Json& b) { return b.get_str("id") == id; });
    if (it == items.end()) throw NotFound();
    for (const std::string& chat : chats_of_bot(id)) delete_chat(chat);
    items.erase(it);
    write_bots(list);
}

std::vector<std::string> Store::chats_of_bot(const std::string& id) const {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    std::vector<std::string> out;
    const Json rows = list_chats();
    for (const Json& row : rows.items()) {
        if (row.get_str("botId") == id) out.push_back(row.get_str("id"));
    }
    return out;
}

// The teams as the file holds them, tidied. A file that is there but cannot be read right now stops a save (which
// would replace it) and reads as no teams. A file that cannot be parsed is set aside under another name before a
// save, the way bots.json is, so the next save cannot lose it.
Json Store::load_teams(bool writing) const {
    const fs::path path = root_ / "teams.json";
    std::error_code ec;
    if (!fs::exists(path, ec)) return Json::array();
    std::string text;
    if (!read_file(path, text)) {
        if (writing) throw std::runtime_error("cannot read the teams file");
        return Json::array();
    }
    Json saved;
    if (!Json::parse(text, saved) || !saved.is_array()) {
        if (writing) fs::rename(path, root_ / ("teams.json.damaged-" + new_id().substr(0, 8)), ec);
        return Json::array();
    }
    Json list = Json::array();
    for (const Json& item : saved.items()) {
        Json team = tidy_team(item);
        if (!team.is_null()) list.push(std::move(team));
    }
    return list;
}

void Store::write_teams(const Json& list) { write_file_atomic(root_ / "teams.json", list.dump()); }

Json Store::teams() const {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    return load_teams(false);
}

std::optional<Json> Store::find_team(const std::string& id) const {
    const Json list = teams();
    for (const Json& team : list.items()) {
        if (team.get_str("id") == id) return team;
    }
    return std::nullopt;
}

Json Store::create_team(const std::string& name, const std::vector<std::string>& bot_ids) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json list = load_teams(true);
    Json bots = Json::array();
    for (const std::string& id : bot_ids) bots.push(id);
    Json team = Json::object();
    team.set("id", new_team_id());
    team.set("name", name);
    team.set("bots", std::move(bots));
    team.set("created", now_iso());
    list.push(team);
    write_teams(list);
    return team;
}

Json Store::update_team(const std::string& id, const std::function<void(Json&)>& change) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json list = load_teams(true);
    for (Json& team : list.items()) {
        if (team.get_str("id") != id) continue;
        const std::string old_lead = lead_of(team);
        change(team);
        Json updated = team;
        write_teams(list);
        const std::string new_lead = lead_of(updated);
        if (!new_lead.empty() && new_lead != old_lead) {
            // The team's chats now belong to the new lead: their bot and model follow it. They are written straight
            // away, without a new "updated" time, because nothing the person wrote has changed.
            const std::optional<Json> lead = find_bot(new_lead);
            for (const std::string& chat_id : chats_of_team(id)) {
                Json chat;
                if (!load_json(chat_path(chat_id), chat) || !chat.is_object()) continue;
                chat.set("botId", new_lead);
                if (lead) chat.set("model", lead->get_str("model"));
                write_file_atomic(chat_path(chat_id), chat.dump());
            }
        }
        return updated;
    }
    throw NotFound();
}

void Store::delete_team(const std::string& id) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json list = load_teams(true);
    auto& items = list.items();
    auto it = std::find_if(items.begin(), items.end(), [&](const Json& t) { return t.get_str("id") == id; });
    if (it == items.end()) throw NotFound();
    for (const std::string& chat : chats_of_team(id)) delete_chat(chat);
    items.erase(it);
    write_teams(list);
}

std::vector<std::string> Store::chats_of_team(const std::string& id) const {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    std::vector<std::string> out;
    if (!is_team_id(id)) return out;  // a normal chat's "" must never match
    const Json rows = list_chats();
    for (const Json& row : rows.items()) {
        if (row.get_str("team") == id) out.push_back(row.get_str("id"));
    }
    return out;
}

std::optional<Json> Store::team_of_bot(const std::string& bot_id) const {
    const Json list = teams();
    for (const Json& team : list.items()) {
        for (const Json& member : team.at("bots").items()) {
            if (member.is_string() && member.str() == bot_id) return team;
        }
    }
    return std::nullopt;
}

fs::path Store::chat_path(const std::string& id) const {
    if (!is_hex_id(id)) throw NotFound();
    return root_ / "chats" / (id + ".json");
}

fs::path Store::chat_workspace(const std::string& chat_id) const {
    if (!is_hex_id(chat_id)) throw NotFound();
    return root_ / "workspaces" / chat_id;
}

void Store::write_chat(Json& chat) {
    chat.set("updated", now_iso());
    write_file_atomic(chat_path(chat.get_str("id")), chat.dump());
}

Json Store::create_chat(const std::string& bot_id, const std::string& model, const std::string& team) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    std::string stamp = now_iso();
    Json chat = Json::object();
    chat.set("id", new_id());
    chat.set("botId", bot_id);
    chat.set("team", is_team_id(team) ? team : std::string());
    chat.set("title", kNewChatTitle);
    chat.set("model", model);
    chat.set("created", stamp);
    chat.set("updated", stamp);
    chat.set("messages", Json::array());
    chat.set("todos", Json::array());
    chat.set("tasks", Json::array());  // a team chat keeps a record of each task handed to a teammate
    chat.set("consoleSession", "");    // made by the first Lightning turn that uses the Console
    chat.set("skills", Json::array()); // the library skills turned on for this chat (ids, at most three)
    write_chat(chat);
    return chat;
}

Json Store::get_chat(const std::string& id) const {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json chat;
    if (!load_json(chat_path(id), chat) || !chat.is_object() || chat.get_str("id") != id) throw NotFound();
    const Json* messages = chat.find("messages");
    if (!messages || !messages->is_array()) chat.set("messages", Json::array());
    chat.set("botId", bot_of(chat));
    chat.set("team", team_of(chat));                                      // chats before teams have none
    chat.set("todos", todos_to_json(todos_from_json(chat.at("todos"))));  // older chats have none
    chat.set("consoleSession", chat.get_str("consoleSession"));           // and no Console session
    const Json* tasks = chat.find("tasks");
    if (!tasks || !tasks->is_array()) chat.set("tasks", Json::array());   // and no task records (a team's hand-offs)
    const Json* chat_skills = chat.find("skills");
    if (!chat_skills || !chat_skills->is_array()) chat.set("skills", Json::array());  // and no skills turned on
    return chat;
}

Json Store::mutate_chat(const std::string& id, const std::function<void(Json&)>& change) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json chat = get_chat(id);
    change(chat);
    write_chat(chat);
    return chat;
}

Json Store::list_chats() const {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    struct Row {
        std::string updated;
        Json value;
    };
    std::vector<Row> rows;
    std::error_code ec;
    for (const auto& entry : fs::directory_iterator(root_ / "chats", ec)) {
        if (entry.path().extension() != L".json") continue;
        Json chat;
        if (!load_json(entry.path(), chat) || !chat.is_object() || !is_hex_id(chat.get_str("id"))) continue;
        Json row = Json::object();
        row.set("id", chat.get_str("id"));
        row.set("botId", bot_of(chat));
        row.set("team", team_of(chat));
        row.set("title", chat.get_str("title", kNewChatTitle));
        row.set("model", chat.at("model"));
        row.set("updated", chat.get_str("updated"));
        row.set("count", static_cast<long long>(chat.at("messages").size()));
        rows.push_back({chat.get_str("updated"), std::move(row)});
    }
    std::sort(rows.begin(), rows.end(), [](const Row& a, const Row& b) { return a.updated > b.updated; });
    Json out = Json::array();
    for (Row& r : rows) out.push(std::move(r.value));
    return out;
}

void Store::delete_chat(const std::string& id) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json chat = get_chat(id);
    std::vector<std::string> uploads;
    for (const Json& m : chat.at("messages").items()) {
        for (const Json& a : m.at("attachments").items()) uploads.push_back(a.get_str("id"));
    }
    std::error_code ec;
    fs::remove(chat_path(id), ec);
    if (ec) throw std::runtime_error("cannot delete the chat file");
    // The chat's files go with it. Errors are ignored: the chat itself is already gone.
    std::error_code workspace_ec;
    fs::remove_all(chat_workspace(id), workspace_ec);
    for (const std::string& u : uploads) delete_upload(u);
}

std::string Store::save_upload(const std::string& bytes, const std::string& ext) {
    std::string id = new_id();
    write_file_atomic(root_ / "files" / (id + "." + ext), bytes);
    return id;
}

std::optional<fs::path> Store::upload_file(const std::string& id) const {
    if (!is_hex_id(id)) return std::nullopt;
    std::error_code ec;
    for (const char* ext : kExtensions) {
        fs::path p = root_ / "files" / (id + "." + ext);
        if (fs::is_regular_file(p, ec)) return p;
    }
    return std::nullopt;
}

void Store::delete_upload(const std::string& id) {
    if (auto p = upload_file(id)) {
        std::error_code ec;
        fs::remove(*p, ec);
    }
}

}  // namespace aether
