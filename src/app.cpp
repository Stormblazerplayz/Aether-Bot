#include "app.h"

#include <algorithm>
#include <stdexcept>

#include "claude_cli.h"
#include "config.h"
#include "local_engine.h"
#include "messages.h"
#include "ollama.h"
#include "search.h"
#include "gguf_types.h"
#include "history.h"
#include "loopback.h"
#include "util.h"

namespace aether {

namespace {

constexpr const char* kJson = "application/json; charset=utf-8";
constexpr const char* kCsp =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; "
    "base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

void send_json(HttpResponse& res, int status, const Json& body) { res.send(status, kJson, body.dump()); }

void send_error(HttpResponse& res, int status, const std::string& message, const std::string& code) {
    Json body = Json::object();
    body.set("error", message);
    body.set("code", code);
    send_json(res, status, body);
}

void not_found(HttpResponse& res) { send_error(res, 404, "Not found.", "not_found"); }

Json ok_json(bool ok) {
    Json body = Json::object();
    body.set("ok", ok);
    return body;
}

Json has_key_json(bool has) {
    Json body = Json::object();
    body.set("hasKey", has);
    return body;
}

// <prefix><id> or <prefix><id>/<action>; action must be one of allowed.
bool parse_item_route(const std::string& path, std::string_view prefix, std::initializer_list<std::string_view> allowed,
                      std::string& id, std::string& action) {
    if (path.compare(0, prefix.size(), prefix) != 0) return false;
    std::string rest = path.substr(prefix.size());
    size_t slash = rest.find('/');
    id = rest.substr(0, slash);
    action = slash == std::string::npos ? "" : rest.substr(slash + 1);
    if (!is_hex_id(id)) return false;
    return slash == std::string::npos || std::find(allowed.begin(), allowed.end(), action) != allowed.end();
}

bool parse_chat_route(const std::string& path, std::string& id, std::string& action) {
    return parse_item_route(path, "/api/chats/", {"update", "delete", "stop", "messages", "hello"}, id, action);
}

std::string with_unix_newlines(std::string_view text) {
    std::string out;
    out.reserve(text.size());
    for (char c : text) {
        if (c != '\r') out += c;
    }
    return out;
}

// Copies the bot fields present in body onto bot. Returns what is wrong, or "" if all are fine.
std::string apply_bot_fields(const Json& body, Json& bot) {
    if (const Json* v = body.find("name")) {
        std::string name = v->is_string() ? clean_bot_name(v->str()) : std::string();
        if (name.empty()) return "Give the bot a name.";
        bot.set("name", name);
    }
    if (const Json* v = body.find("color")) {
        if (!config::is_bot_color(v->str())) return "Unknown colour.";
        bot.set("color", *v);
    }
    if (const Json* v = body.find("model")) {
        if (!config::is_model(v->str())) return "Unknown model.";
        bot.set("model", *v);
    }
    if (const Json* v = body.find("instructions")) {
        if (v->is_null()) {
            bot.set("instructions", Json());  // back to the built-in text
        } else if (v->is_string() && utf8_count(v->str()) <= config::kMaxInstructionChars) {
            bot.set("instructions", with_unix_newlines(v->str()));
        } else {
            return "Instructions must be text, up to " + std::to_string(config::kMaxInstructionChars) + " characters.";
        }
    }
    return {};
}

}  // namespace

App::App(const std::filesystem::path& data_dir, Assets assets, Upstream upstream)
    : store_(data_dir),
      connectors_(data_dir),
      vault_(data_dir / "api-key.bin"),
      upstream_(std::move(upstream)),
      assets_(std::move(assets)),
      token_(new_token()) {
    upstream_.set_local_route([this](const Json& body, const std::function<bool(const std::string&)>& on_text,
                                     const std::function<bool()>& cancelled, Usage& usage) {
        return route_local(body, on_text, cancelled, usage);
    });
}

std::vector<LocalModel> App::local_models() {
    std::lock_guard<std::mutex> guard(local_lock_);
    const auto now = std::chrono::steady_clock::now();
    if (local_fresh_ && now - local_at_ < std::chrono::seconds(15)) return local_list_;
    const std::filesystem::path folder = store_.root() / "models";
    std::error_code ec;
    std::filesystem::create_directories(folder, ec);  // so the user can see where to put GGUF files
    // The default folders of other projects are looked at only for the real app, not the test
    // stand-in (AETHER_API_BASE), so the tests see exactly the models they set up.
    std::filesystem::path home;
    if (env_var(L"AETHER_API_BASE").empty()) home = std::filesystem::u8path(env_var(L"USERPROFILE"));
    std::vector<LocalModel> list = scan_model_folders(
        model_folders(folder, store_.root() / "model-folders.txt", home));
    std::string error;
    if (auto names = ollama_list(error)) {
        std::vector<LocalModel> more = ollama_entries(*names);
        list.insert(list.end(), more.begin(), more.end());
    }
    local_list_ = list;
    local_at_ = now;
    local_fresh_ = true;
    return list;
}

std::optional<UpstreamError> App::route_local(const Json& body, const std::function<bool(const std::string&)>& on_text,
                                              const std::function<bool()>& cancelled, Usage& usage) {
    const std::string id = body.get_str("model");
    if (config::is_plan_model_id(id)) {
        return claude_plan_stream(id, body, store_.root() / "claude-plan", on_text, cancelled, usage);
    }
    std::optional<LocalModel> found;
    for (const LocalModel& m : local_models()) {
        if (m.id == id) found = m;
    }
    if (!found) return UpstreamError{"local", "That model is not on this PC any more. Pick another in the model list."};
    if (!found->readable) {
        // Tide cannot run this file's number format yet, so the reply says what to do instead of a raw engine message.
        if (found->unreadable_type == kHeaderDamaged) {
            return UpstreamError{"local", "This model file is damaged. Pick another model in the list."};
        }
        return UpstreamError{"local", "This model uses a number format Aether cannot read yet. Pick another model in the list."};
    }
    if (!found->ollama_name.empty()) return ollama_stream(found->ollama_name, body, on_text, cancelled, usage);

    std::shared_ptr<LocalEngine> engine;
    {
        std::lock_guard<std::mutex> guard(engine_lock_);
        if (!engine_ || engine_id_ != id) {
            auto fresh = std::make_shared<LocalEngine>();
            fresh->set_search([](const std::string& query, std::string& error) { return web_search(query, error); });
            std::string path = narrow((std::filesystem::u8path(found->folder) / std::filesystem::u8path(found->file)).wstring());
            std::string error;
            if (!fresh->load(path, false, error)) {
                return UpstreamError{"local", "This model could not be opened: " + error};
            }
            engine_ = fresh;
            engine_id_ = id;
        }
        engine = engine_;
    }
    return engine->stream(body, on_text, cancelled, usage);
}

bool App::start(std::string& error) {
    if (!server_.start([this](const HttpRequest& req, HttpResponse& res) { handle(req, res); }, config::kMaxJsonBytes,
                       error)) {
        return false;
    }
    // Requests are only accepted for these two names. Set before the first request can arrive
    // from a page, since no page knows the port yet.
    std::string port = std::to_string(server_.port());
    hosts_ = {"127.0.0.1:" + port, "localhost:" + port};
    origins_ = {"http://127.0.0.1:" + port, "http://localhost:" + port};
    return true;
}

void App::stop() {
    active_.cancel_all();
    server_.stop();
}

std::string App::url() const { return "http://127.0.0.1:" + std::to_string(server_.port()) + "/"; }

bool App::allowed(const HttpRequest& req, HttpResponse& res, bool api) const {
    const std::string* host = req.header("host");
    std::string host_value = host ? *host : "";
    for (char& c : host_value) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    if (!hosts_.count(host_value)) {
        send_error(res, 403, "This address is not allowed.", "forbidden");
        return false;
    }
    const std::string* origin = req.header("origin");
    if (origin && !origin->empty() && !origins_.count(*origin)) {
        send_error(res, 403, "This page is not allowed to use Aether.", "forbidden");
        return false;
    }
    if (api) {
        const std::string* given = req.header("x-aether-token");
        if (!given || !constant_time_equals(*given, token_)) {
            send_error(res, 403, "Open Aether from its own window.", "forbidden");
            return false;
        }
    }
    return true;
}

void App::handle(const HttpRequest& req, HttpResponse& res) {
    try {
        const std::string& path = req.path;
        if (req.method == "GET") {
            if (path == "/" || path == "/index.html") {
                if (!allowed(req, res, false)) return;
                std::string page = assets_.index_html;
                size_t at = page.find("__TOKEN__");
                if (at != std::string::npos) page.replace(at, 9, token_);
                res.send(200, "text/html; charset=utf-8", page, {{"Content-Security-Policy", kCsp}});
            } else if (path.rfind("/static/", 0) == 0) {
                if (!allowed(req, res, false)) return;
                std::string name = path.substr(8);
                if (name == "styles.css") res.send(200, "text/css; charset=utf-8", assets_.styles_css);
                else if (name == "app.js") res.send(200, "application/javascript; charset=utf-8", assets_.app_js);
                else if (name == "lib.js") res.send(200, "application/javascript; charset=utf-8", assets_.lib_js);
                else not_found(res);
            } else if (path.rfind("/api/", 0) == 0) {
                if (!allowed(req, res, true)) return;
                api_get(req, res);
            } else {
                not_found(res);
            }
        } else if (req.method == "POST") {
            if (path.rfind("/api/", 0) != 0) return not_found(res);
            if (!allowed(req, res, true)) return;
            Json body;
            if (req.body.empty()) {
                body = Json::object();
            } else if (!Json::parse(req.body, body)) {
                return send_error(res, 400, "The request is not valid JSON.", "bad_request");
            }
            if (!body.is_object()) return send_error(res, 400, "The request must be a JSON object.", "bad_request");
            api_post(req, res, body);
        } else {
            send_error(res, 405, "Not allowed.", "bad_request");
        }
    } catch (const NotFound&) {
        send_error(res, 404, "That item no longer exists.", "not_found");
    }
}

std::optional<std::string> App::get_key() {
    // With the local model there is no Claude key; a fixed placeholder marks "ready".
    if (upstream_.is_local()) return std::string("local-model");
    std::lock_guard<std::mutex> guard(key_lock_);
    if (!key_) key_ = vault_.load();
    return key_;
}

Json App::state() {
    bool has_key = false;
    Json key_error;
    try {
        has_key = get_key().has_value();
    } catch (const std::exception&) {
        key_error = "The saved key could not be read on this PC. Save it again.";
    }
    // Models on this PC come first. Claude's models are listed only once a key is saved.
    Json models = Json::array();
    for (const LocalModel& m : local_models()) {
        Json model = Json::object();
        model.set("id", m.id);
        model.set("label", m.label);
        model.set("note", m.note);
        model.set("supported", m.readable);
        models.push(std::move(model));
    }
    // Claude Code on this PC, signed in with the user's plan: no key needed. Not looked for in the
    // test stand-in, so the tests see only the models they set up.
    if (env_var(L"AETHER_API_BASE").empty() && find_claude_cli()) {
        for (const config::Model& m : config::kModels) {
            Json model = Json::object();
            model.set("id", std::string(config::kPlanPrefix) + m.id);
            model.set("label", m.label);
            model.set("note", "Your Claude plan, through Claude Code on this PC");
            models.push(std::move(model));
        }
    }
    if (has_key) {
        for (const config::Model& m : config::kModels) {
            Json model = Json::object();
            model.set("id", m.id);
            model.set("label", m.label);
            model.set("note", m.note);
            models.push(std::move(model));
        }
    }
    Json bots = Json::array();
    const Json roster = store_.bots();
    for (const Json& bot : roster.items()) bots.push(bot_view(bot));
    Json colors = Json::array();
    for (const char* c : config::kBotColors) colors.push(c);
    Json body = Json::object();
    body.set("version", config::kVersion);
    body.set("hasKey", has_key);
    body.set("keyError", std::move(key_error));
    body.set("models", std::move(models));
    body.set("bots", std::move(bots));
    body.set("colors", std::move(colors));
    return body;
}

Json App::bot_view(const Json& bot) const {
    Json out = bot;
    out.set("defaultInstructions",
            bot.get_str("builtin") == "lightning" ? trim(with_unix_newlines(assets_.lightning)) : std::string());
    return out;
}

void App::api_get(const HttpRequest& req, HttpResponse& res) {
    const std::string& path = req.path;
    if (path == "/api/state") return send_json(res, 200, state());
    if (path == "/api/connectors") return send_json(res, 200, connectors_.list());
    if (path == "/api/chat") return send_json(res, 200, store_.main_chat());
    if (path == "/api/audio-level") {
        // How loud this PC is playing right now, 0 to 1. Only a number: nothing is recorded.
        SystemLevel& sound = SystemLevel::instance();
        const float level = sound.level();
        Json body = Json::object();
        body.set("level", Json(static_cast<double>(level)));
        body.set("active", Json(sound.active()));
        return send_json(res, 200, body);
    }
    if (path == "/api/chats") {
        Json body = Json::object();
        body.set("chats", store_.list_chats());
        return send_json(res, 200, body);
    }
    std::string id, action;
    if (parse_chat_route(path, id, action) && action.empty()) return send_json(res, 200, store_.get_chat(id));
    if (path.rfind("/api/uploads/", 0) == 0) {
        auto found = store_.upload_file(path.substr(13));
        std::string bytes;
        if (!found || !read_file(*found, bytes)) return send_error(res, 404, "That image is gone.", "not_found");
        return res.send(200, media_type(narrow(found->extension().wstring()).substr(1)), bytes);
    }
    not_found(res);
}

void App::api_post(const HttpRequest& req, HttpResponse& res, const Json& body) {
    const std::string& path = req.path;
    if (path == "/api/key") return save_key(res, body);
    if (path == "/api/key/clear") {
        std::lock_guard<std::mutex> guard(key_lock_);
        vault_.clear();
        key_.reset();
        return send_json(res, 200, has_key_json(false));
    }
    if (path == "/api/key/test") return test_key(res, body);
    if (path == "/api/bots") return create_bot(res, body);
    if (path == "/api/connectors") return add_connector(res, body);
    if (path == "/api/connectors/remove") return remove_connector(res, body);
    if (path == "/api/chats") return create_chat(res, body);
    if (path == "/api/chat/clear") return clear_chat(res);
    if (path == "/api/uploads") return upload(res, body);
    std::string id, action;
    if (parse_chat_route(path, id, action) && !action.empty()) return chat_action(res, id, action, body);
    if (parse_item_route(path, "/api/bots/", {"update", "delete"}, id, action) && !action.empty()) {
        return bot_action(res, id, action, body);
    }
    not_found(res);
}

void App::clear_chat(HttpResponse& res) {
    try {
        send_json(res, 200, store_.clear_main_chat());
    } catch (const std::exception&) {
        send_error(res, 500, "The chat could not be cleared. Nothing was deleted.", "storage");
    }
}

void App::add_connector(HttpResponse& res, const Json& body) {
    try {
        send_json(res, 200, connectors_.add(body.get_str("name"), body.get_str("command"), body.get_str("args")));
    } catch (const std::invalid_argument& e) {
        send_error(res, 400, e.what(), "bad_request");
    }
}

void App::remove_connector(HttpResponse& res, const Json& body) {
    try {
        connectors_.remove(body.get_str("id"));
        send_json(res, 200, connectors_.list());
    } catch (const std::invalid_argument& e) {
        send_error(res, 404, e.what(), "not_found");
    }
}

void App::create_bot(HttpResponse& res, const Json& body) {
    const Json roster = store_.bots();
    if (roster.size() >= config::kMaxBots) return send_error(res, 400, "That is enough bots.", "bad_request");
    Json bot = Json::object();
    bot.set("color", config::kBotColors[roster.size() % std::size(config::kBotColors)]);
    bot.set("model", config::kDefaultModel);
    bot.set("instructions", "");
    Json fields = body;
    if (!fields.find("name")) fields.set("name", Json());
    std::string problem = apply_bot_fields(fields, bot);
    if (!problem.empty()) return send_error(res, 400, problem, "bad_request");
    send_json(res, 200, bot_view(store_.create_bot(bot.get_str("name"), bot.get_str("color"), bot.get_str("model"),
                                                   bot.at("instructions"))));
}

void App::bot_action(HttpResponse& res, const std::string& bot_id, const std::string& action, const Json& body) {
    if (!store_.find_bot(bot_id)) throw NotFound();
    if (action == "update") {
        Json checked = Json::object();
        std::string problem = apply_bot_fields(body, checked);
        if (!problem.empty()) return send_error(res, 400, problem, "bad_request");
        return send_json(res, 200, bot_view(store_.update_bot(bot_id, [&](Json& bot) {
            for (const std::string& key : checked.keys()) bot.set(key, checked.at(key));
        })));
    }
    if (bot_id == config::kLightningBotId) {
        return send_error(res, 400, "Lightning can't be deleted.", "bad_request");
    }
    const std::vector<std::string> chats = store_.chats_of_bot(bot_id);
    for (const std::string& chat : chats) active_.cancel(chat);
    store_.delete_bot(bot_id);
    Json reply = ok_json(true);
    reply.set("deletedChats", static_cast<long long>(chats.size()));
    send_json(res, 200, reply);
}

void App::create_chat(HttpResponse& res, const Json& body) {
    const Json* wanted_bot = body.find("botId");
    std::optional<Json> bot = store_.find_bot(wanted_bot ? wanted_bot->str() : config::kLightningBotId);
    if (!bot) return send_error(res, 400, "That bot no longer exists.", "bad_request");
    const Json* model = body.find("model");
    std::string m = model ? model->str() : bot->get_str("model");
    if (!config::is_model(m)) return send_error(res, 400, "Unknown model.", "bad_request");
    send_json(res, 200, store_.create_chat(bot->get_str("id"), m));
}

void App::save_key(HttpResponse& res, const Json& body) {
    std::string key = trim(body.get_str("key"));
    bool printable = std::all_of(key.begin(), key.end(), [](char c) { return c > 0x20 && c < 0x7F; });
    if (key.rfind("sk-ant-", 0) != 0 || key.size() < 20 || key.size() > 300 || !printable) {
        return send_error(res, 400, "That does not look like an Anthropic API key. Keys start with sk-ant-.", "bad_key");
    }
    try {
        std::lock_guard<std::mutex> guard(key_lock_);
        vault_.save(key);
        key_ = key;
    } catch (const std::exception&) {
        return send_error(res, 500, "The key could not be saved on this PC.", "key_storage");
    }
    send_json(res, 200, has_key_json(true));
}

void App::test_key(HttpResponse& res, const Json& body) {
    const std::string wanted = body.get_str("model");
    if (config::is_plan_model_id(wanted)) {
        // A Claude plan model needs no key: check only that Claude Code is still on this PC.
        if (!find_claude_cli()) return send_error(res, 404, "Claude Code is not on this PC any more.", "not_found");
        Json ok = ok_json(true);
        ok.set("model", wanted);
        return send_json(res, 200, ok);
    }
    if (config::is_local_model_id(wanted)) {
        // A model on this PC needs no key: check only that it is still there.
        for (const LocalModel& m : local_models()) {
            if (m.id == wanted) {
                Json ok = ok_json(true);
                ok.set("model", wanted);
                return send_json(res, 200, ok);
            }
        }
        return send_error(res, 404, "That model is not on this PC any more.", "not_found");
    }
    std::optional<std::string> key;
    try {
        key = get_key();
    } catch (const std::exception&) {
        return send_error(res, 500, "The saved key could not be read on this PC. Save it again.", "key_unreadable");
    }
    if (!key) return send_error(res, 412, "Add your API key in Settings first.", "no_key");
    std::string model = body.get_str("model");
    if (!config::is_model(model)) {
        std::optional<Json> lightning = store_.find_bot(config::kLightningBotId);
        model = lightning ? lightning->get_str("model") : config::kDefaultModel;
    }
    if (auto error = upstream_.ping(*key, model)) return send_error(res, 502, error->message, error->kind);
    Json ok = ok_json(true);
    ok.set("model", model);
    send_json(res, 200, ok);
}

void App::upload(HttpResponse& res, const Json& body) {
    const Json* data = body.find("data");
    if (!data || !data->is_string()) return send_error(res, 400, "No image data was sent.", "bad_request");
    std::string raw;
    if (!base64_decode(data->str(), raw)) {
        return send_error(res, 400, "The image data is damaged. Attach it again.", "bad_request");
    }
    if (raw.size() > config::kMaxImageBytes) {
        return send_error(res, 413, "Images must be 5 MB or smaller.", "too_large");
    }
    const char* kind = sniff_image(raw);
    if (!kind) return send_error(res, 415, "Only PNG, JPEG, GIF and WEBP images can be attached.", "bad_type");
    Json reply = Json::object();
    reply.set("id", store_.save_upload(raw, kind));
    reply.set("name", clean_name(body.find("name")));
    reply.set("mediaType", media_type(kind));
    send_json(res, 200, reply);
}

void App::chat_action(HttpResponse& res, const std::string& chat_id, const std::string& action, const Json& body) {
    if (action == "messages") {
        Turn turn;
        try {
            turn = start_turn(store_, active_, [this] { return get_key(); }, assets_.lightning, chat_id, body);
        } catch (const TurnError& e) {
            return send_error(res, e.status, e.message, e.code);
        }
        // Run even if the page has already gone, so the turn is saved and the chat freed.
        res.start_stream("application/x-ndjson; charset=utf-8");
        run_turn(store_, active_, upstream_, turn,
                 [&](const Json& event) { return res.write(event.dump() + "\n"); });
        return;
    }
    if (action == "hello") {
        bool added = false;
        try {
            added = store_.say_hello(chat_id, config::kHelloHiddenText, config::kHelloText);
        } catch (const NotFound&) {
            return send_error(res, 404, "That chat is gone.", "not_found");
        }
        if (!added) return send_error(res, 409, "This chat already has messages.", "has_messages");
        return send_json(res, 200, store_.get_chat(chat_id));
    }
    if (action == "update") {
        Json patch = Json::object();
        if (const Json* v = body.find("title")) {
            if (!v->is_string()) return send_error(res, 400, "The title must be text.", "bad_request");
            std::string title = utf8_prefix(collapse_spaces(v->str()), 120);
            patch.set("title", title.empty() ? std::string(kNewChatTitle) : title);
        }
        if (const Json* v = body.find("model")) {
            if (!config::is_model(v->str())) return send_error(res, 400, "Unknown model.", "bad_request");
            patch.set("model", *v);
        }
        return send_json(res, 200, store_.mutate_chat(chat_id, [&](Json& chat) {
            for (const std::string& key : patch.keys()) chat.set(key, patch.at(key));
        }));
    }
    if (action == "delete") {
        active_.cancel(chat_id);
        store_.delete_chat(chat_id);
        return send_json(res, 200, ok_json(true));
    }
    send_json(res, 200, ok_json(active_.cancel(chat_id)));  // stop
}

}  // namespace aether
