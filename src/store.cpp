#include "store.h"

#include <cctype>

#include <algorithm>

#include "config.h"
#include "history.h"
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

static Json new_bot(const std::string& id, const std::string& name, const std::string& color,
                    const std::string& model, const std::string& builtin, Json instructions) {
    Json bot = Json::object();
    bot.set("id", id);
    bot.set("name", name);
    bot.set("color", color);
    bot.set("model", model);
    bot.set("builtin", builtin);
    bot.set("instructions", std::move(instructions));
    bot.set("created", now_iso());
    return bot;
}

// A saved bot with every field present and valid.
static Json tidy_bot(const Json& saved) {
    std::string id = saved.get_str("id");
    std::string name = trim(saved.get_str("name"));
    std::string color = saved.get_str("color");
    std::string model = saved.get_str("model");
    std::string builtin = id == config::kLightningBotId ? "lightning" : id == config::kClaudeBotId ? "claude" : "";
    const Json& instructions = saved.at("instructions");
    Json bot = new_bot(id, name.empty() ? "Bot" : name, config::is_bot_color(color) ? color : "aqua",
                       config::is_model(model) ? model : config::kDefaultModel, builtin,
                       instructions.is_string() ? instructions : Json());
    bot.set("created", saved.get_str("created"));
    return bot;
}

Store::Store(fs::path root) : root_(std::move(root)) {
    fs::create_directories(root_ / "chats");
    fs::create_directories(root_ / "files");
    fs::create_directories(root_ / "media");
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
            Json bot = tidy_bot(item);
            // The built-in bot was called Lightning; a saved roster from before the rename moves to Aether.
            if (bot.get_str("id") == config::kLightningBotId && bot.get_str("name") == "Lightning") bot.set("name", "Aether");
            list.push(std::move(bot));
        }
    }
    if (!has_lightning) {
        list.items().insert(list.items().begin(), new_bot(config::kLightningBotId, "Aether", "aqua",
                                                          config::kDefaultModel, "lightning", Json()));
    }
    if (!parsed) {
        list.push(new_bot(config::kClaudeBotId, "Claude", "blue", config::kDefaultModel, "claude", Json()));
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

Json Store::create_bot(const std::string& name, const std::string& color, const std::string& model,
                       Json instructions) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json list = bots();
    if (list.size() >= config::kMaxBots) throw std::runtime_error("too many bots");
    Json bot = new_bot(new_id(), name, color, model, "", std::move(instructions));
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

fs::path Store::chat_path(const std::string& id) const {
    if (!is_hex_id(id)) throw NotFound();
    return root_ / "chats" / (id + ".json");
}

void Store::write_chat(Json& chat) {
    chat.set("updated", now_iso());
    write_file_atomic(chat_path(chat.get_str("id")), chat.dump());
}

Json Store::create_chat(const std::string& bot_id, const std::string& model) {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    std::string stamp = now_iso();
    Json chat = Json::object();
    chat.set("id", new_id());
    chat.set("botId", bot_id);
    chat.set("title", kNewChatTitle);
    chat.set("model", model);
    chat.set("created", stamp);
    chat.set("updated", stamp);
    chat.set("messages", Json::array());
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
        if (!chat.get_str("voiceFor").empty()) continue;  // a voice session belongs to its chat, not the list
        Json row = Json::object();
        row.set("id", chat.get_str("id"));
        row.set("botId", bot_of(chat));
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

std::string Store::save_media(const std::string& bytes, const std::string& ext) {
    std::string id = new_id();
    write_file_atomic(root_ / "media" / (id + "." + ext), bytes);
    return id;
}

std::optional<fs::path> Store::media_file(const std::string& id, const std::string& ext) const {
    if (!is_hex_id(id) || ext.empty() || ext.size() > 8) return std::nullopt;
    for (unsigned char c : ext)
        if (!std::isalnum(c)) return std::nullopt;
    std::error_code ec;
    fs::path p = root_ / "media" / (id + "." + ext);
    if (fs::is_regular_file(p, ec)) return p;
    return std::nullopt;
}

void Store::delete_upload(const std::string& id) {
    if (auto p = upload_file(id)) {
        std::error_code ec;
        fs::remove(*p, ec);
    }
}

}  // namespace aether

namespace aether {

bool Store::say_hello(const std::string& id, const std::string& hidden_text, const std::string& hello_text) {
    bool added = false;
    mutate_chat(id, [&](Json& c) {
        std::vector<Json>& messages = c.find("messages")->items();
        if (!messages.empty() || c.at("helloed").truthy()) return;
        const std::string stamp = now_iso();
        Json hidden = Json::object();
        hidden.set("id", new_id());
        hidden.set("role", "user");
        hidden.set("text", hidden_text);
        hidden.set("attachments", Json::array());
        hidden.set("ts", stamp);
        hidden.set("hidden", Json(true));
        messages.push_back(std::move(hidden));
        Json reply = Json::object();
        reply.set("id", new_id());
        reply.set("role", "assistant");
        reply.set("text", hello_text);
        reply.set("ts", stamp);
        messages.push_back(std::move(reply));
        c.set("helloed", Json(true));
        added = true;
    });
    return added;
}

namespace {

// A file-name-safe version of a time stamp ("2026-12-12T22:36:46.123Z" -> "2026-12-12T22-36-46.123Z").
std::string file_stamp() {
    std::string s = now_iso();
    for (char& c : s) {
        if (c == ':') c = '-';
    }
    return s;
}

}  // namespace

Json Store::main_chat() {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json chat;
    bool exists = true;
    try {
        chat = get_chat(config::kMainChatId);
    } catch (const NotFound&) {
        exists = false;
    }
    if (!exists) {
        const std::string stamp = now_iso();
        chat = Json::object();
        chat.set("id", config::kMainChatId);
        chat.set("botId", config::kLightningBotId);
        chat.set("title", "Aether");
        chat.set("model", "");
        chat.set("created", stamp);
        chat.set("updated", stamp);
        chat.set("messages", Json::array());
        chat.set("helloed", Json(false));
        chat.set("merged", Json(false));
        write_chat(chat);
    }
    if (exists && chat.at("messages").items().empty() && chat.at("helloed").truthy()) {
        // An empty chat that still says "hello was said" (an older clear left it so): it gets its hello again.
        chat.set("helloed", Json(false));
        write_chat(chat);
    }
    if (chat.at("merged").truthy()) {
        // Chats merged by an earlier build still carry the old hellos and error messages. This runs once.
        const Json* cleaned = chat.find("cleaned");
        if (cleaned && cleaned->truthy()) return chat;
        std::error_code ec;
        const fs::path backup = root_ / ("backup-chat-before-cleanup-" + file_stamp());
        fs::create_directories(backup, ec);
        fs::copy_file(root_ / "chats" / (std::string(config::kMainChatId) + ".json"), backup / "chat.json",
                      fs::copy_options::overwrite_existing, ec);
        if (ec) return chat;  // no backup, no change: the next launch tries again
        Json cleaned_messages = without_old_noise(chat.at("messages"));
        chat.set("helloed", Json(cleaned_messages.size() > 0));
        chat.set("messages", std::move(cleaned_messages));
        chat.set("cleaned", Json(true));
        write_chat(chat);
        return chat;
    }

    // The one-time merge: every older chat's messages join this chat, sorted by time. Each old file is copied first.
    struct Row {
        std::string ts;
        Json message;
    };
    std::vector<Row> rows;
    for (const Json& m : chat.at("messages").items()) rows.push_back({m.get_str("ts"), m});
    const fs::path backup = root_ / ("backup-chats-" + file_stamp());
    bool copied = false;
    std::error_code ec;
    for (const auto& entry : fs::directory_iterator(root_ / "chats", ec)) {
        if (entry.path().extension() != L".json" || entry.path().stem() == fs::path(config::kMainChatId)) continue;
        Json old;
        if (!load_json(entry.path(), old) || !old.is_object()) continue;
        const Json* messages = old.find("messages");
        if (!messages || !messages->is_array() || messages->size() == 0) continue;
        if (!copied) {
            fs::create_directories(backup, ec);
            copied = true;
        }
        fs::copy_file(entry.path(), backup / entry.path().filename(), fs::copy_options::overwrite_existing, ec);
        for (const Json& m : messages->items()) rows.push_back({m.get_str("ts"), m});
    }
    std::stable_sort(rows.begin(), rows.end(), [](const Row& a, const Row& b) { return a.ts < b.ts; });
    Json all = Json::array();
    for (const Row& r : rows) all.push(r.message);
    Json merged = without_old_noise(all);
    chat.set("helloed", Json(merged.size() > 0));  // a chat that has spoken has had its hello
    chat.set("cleaned", Json(true));
    chat.set("messages", std::move(merged));
    chat.set("merged", Json(true));
    write_chat(chat);
    return chat;
}

Json Store::clear_main_chat() {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    Json chat = main_chat();
    const fs::path dir = root_ / "archive";
    std::error_code ec;
    fs::create_directories(dir, ec);
    write_file_atomic(dir / ("chat-" + file_stamp() + ".json"), chat.dump());
    chat.set("messages", Json::array());
    chat.set("helloed", Json(false));  // an emptied chat gets its hello again, or Aether would never reach out first
    write_chat(chat);
    return chat;
}

void Store::backup_chat_on_start() {
    std::lock_guard<std::recursive_mutex> guard(lock_);
    const fs::path source = root_ / "chats" / (std::string(config::kMainChatId) + ".json");
    std::string text;
    if (!read_file(source, text)) return;
    Json chat;
    if (!Json::parse(text, chat) || chat.at("messages").items().empty()) return;
    std::error_code ec;
    const fs::path dir = root_ / "backups";
    fs::create_directories(dir, ec);
    write_file_atomic(dir / ("chat-" + file_stamp() + ".json"), text);
    std::vector<fs::path> files;
    for (const auto& entry : fs::directory_iterator(dir, ec)) {
        const std::string name = entry.path().filename().string();
        if (name.rfind("chat-", 0) == 0) files.push_back(entry.path());
    }
    std::sort(files.begin(), files.end());
    while (files.size() > 20) {
        fs::remove(files.front(), ec);
        files.erase(files.begin());
    }
}

}  // namespace aether
