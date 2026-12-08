#include "app.h"

#include <algorithm>
#include <charconv>
#include <chrono>
#include <exception>
#include <initializer_list>
#include <string_view>
#include <system_error>
#include <thread>

#include <windows.h>

#include "config.h"
#include "console.h"
#include "messages.h"
#include "proactive.h"
#include "prompts.h"
#include "team.h"
#include "todos.h"
#include "tools.h"
#include "util.h"
#include "work.h"

namespace aether {

namespace {

constexpr const char* kJson = "application/json; charset=utf-8";
constexpr const char* kScript = "application/javascript; charset=utf-8";
constexpr const char* kStyle = "text/css; charset=utf-8";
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

// The notes as a list of text, the way the bot file and the page hold them.
Json notes_json(const std::vector<std::string>& notes) {
    Json list = Json::array();
    for (const std::string& note : notes) list.push(note);
    return list;
}

Json has_key_json(bool has) {
    Json body = Json::object();
    body.set("hasKey", has);
    return body;
}

// <prefix><id> or <prefix><id>/<action>; action must be one of allowed.
bool parse_item_route(const std::string& path, std::string_view prefix,
                      std::initializer_list<std::string_view> allowed, std::string& id, std::string& action) {
    if (path.compare(0, prefix.size(), prefix) != 0) return false;
    std::string rest = path.substr(prefix.size());
    size_t slash = rest.find('/');
    id = rest.substr(0, slash);
    action = slash == std::string::npos ? "" : rest.substr(slash + 1);
    if (!is_hex_id(id)) return false;
    return slash == std::string::npos || std::find(allowed.begin(), allowed.end(), action) != allowed.end();
}

bool parse_chat_route(const std::string& path, std::string& id, std::string& action) {
    return parse_item_route(path, "/api/chats/",
                            {"update", "delete", "stop", "messages", "todos", "files", "skills", "rate"}, id, action);
}

// /api/skills/<skill id>/update or /delete. The action is required here.
bool parse_skill_route(const std::string& path, std::string& id, std::string& action) {
    return parse_item_route(path, "/api/skills/", {"update", "delete"}, id, action) && !action.empty();
}

// The bot's or chat's skill list with one skill taken out (a list that held no such id comes back as it was).
Json without_skill(const Json& list, const std::string& skill_id) {
    Json out = Json::array();
    for (const Json& item : list.items()) {
        if (!(item.is_string() && item.str() == skill_id)) out.push(item);
    }
    return out;
}

// /api/chats/<chat id>/file/<path in the chat's folder>. file is the path as the page sent it (not yet cleaned).
bool parse_file_route(const std::string& path, std::string& id, std::string& file) {
    const std::string_view prefix = "/api/chats/";
    if (path.compare(0, prefix.size(), prefix) != 0) return false;
    const std::string rest = path.substr(prefix.size());
    const size_t slash = rest.find('/');
    if (slash == std::string::npos) return false;
    id = rest.substr(0, slash);
    if (!is_hex_id(id)) return false;
    const std::string_view word = "file/";
    if (rest.compare(slash + 1, word.size(), word) != 0) return false;
    file = rest.substr(slash + 1 + word.size());
    return true;
}

// /api/teams/<team id>/<action>, where the action is update, delete or chats.
bool parse_team_route(const std::string& path, std::string& id, std::string& action) {
    const std::string_view prefix = "/api/teams/";
    if (path.compare(0, prefix.size(), prefix) != 0) return false;
    const std::string rest = path.substr(prefix.size());
    const size_t slash = rest.find('/');
    if (slash == std::string::npos) return false;
    id = rest.substr(0, slash);
    action = rest.substr(slash + 1);
    if (!is_team_id(id)) return false;
    return action == "update" || action == "delete" || action == "chats";
}

// The number after "after=" in a raw query string, such as "after=12". -1 when there is none or it is not a number,
// which asks for the newest notice only.
long long after_from_query(std::string_view query) {
    size_t start = 0;
    while (start <= query.size()) {
        size_t end = query.find('&', start);
        if (end == std::string_view::npos) end = query.size();
        const std::string_view pair = query.substr(start, end - start);
        if (pair.rfind("after=", 0) == 0) {
            const std::string_view digits = pair.substr(6);
            long long value = -1;
            const std::from_chars_result parsed = std::from_chars(digits.data(), digits.data() + digits.size(), value);
            if (parsed.ec != std::errc() || parsed.ptr != digits.data() + digits.size()) return -1;
            return value;
        }
        start = end + 1;
    }
    return -1;
}

// A Console agent or environment as the page lists it.
Json named_item(const ConsoleLookup::Item& item) {
    Json row = Json::object();
    row.set("id", item.id);
    row.set("name", item.name);
    return row;
}

// A bot's Console settings before anything is saved: off, with no agent.
Json console_defaults() {
    Json agent = Json::object();
    agent.set("on", false);
    agent.set("agentId", "");
    agent.set("environmentId", "");
    agent.set("agentName", "");
    return agent;
}

// Copies the Console fields present in body onto agent, which holds what the bot has saved (or a new bot's defaults).
// A field that is not sent keeps its value. With the switch on, the ids must be ones the Console can have.
// Returns what is wrong, or "" if all is fine.
std::string apply_console_agent(const Json& body, Json& agent) {
    if (const Json* v = body.find("on")) {
        if (!v->is_bool()) return "Say whether this bot answers through the Console (true or false).";
        agent.set("on", *v);
    }
    if (const Json* v = body.find("agentId")) {
        if (!v->is_string() || utf8_count(v->str()) > config::kConsoleIdChars) {
            return "The agent id must be text, up to 120 characters.";
        }
        agent.set("agentId", trim(v->str()));
    }
    if (const Json* v = body.find("environmentId")) {
        if (!v->is_string() || utf8_count(v->str()) > config::kConsoleIdChars) {
            return "The environment id must be text, up to 120 characters.";
        }
        agent.set("environmentId", trim(v->str()));
    }
    if (const Json* v = body.find("agentName")) {
        if (!v->is_string()) return "The agent name must be text.";
        agent.set("agentName", clean_line(v->str(), config::kAgentNameChars));
    }
    if (agent.at("on").boolean()) {
        std::string problem;
        if (!valid_console_ids(agent.get_str("agentId"), agent.get_str("environmentId"), problem)) return problem;
    }
    return {};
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
    if (const Json* v = body.find("icon")) {
        if (!v->is_string() || !config::is_bot_icon(v->str())) return "Unknown icon.";
        bot.set("icon", *v);
    }
    if (const Json* v = body.find("model")) {
        if (!config::is_any_model(v->str())) return "Unknown model.";
        bot.set("model", *v);
    }
    if (const Json* v = body.find("lightning")) {
        if (!v->is_bool()) return "Say whether this bot builds on Lightning (true or false).";
        bot.set("lightning", *v);
    }
    if (const Json* v = body.find("proactive")) {
        if (!v->is_bool()) return "Say whether this bot is proactive (true or false).";
        bot.set("proactive", *v);
    }
    if (const Json* v = body.find("role")) {
        if (!v->is_string() || !is_role(v->str())) return "Unknown role.";
        bot.set("role", *v);
    }
    if (const Json* v = body.find("autonomy")) {
        if (!v->is_string() || !is_autonomy(v->str())) return "Unknown autonomy level.";
        bot.set("autonomy", *v);
    }
    if (const Json* v = body.find("instructions")) {
        if (v->is_null()) {
            bot.set("instructions", Json());  // back to the built-in text
        } else if (v->is_string() && utf8_count(v->str()) <= config::kMaxInstructionChars) {
            bot.set("instructions", unix_newlines(v->str()));
        } else {
            return "Instructions must be text, up to " + std::to_string(config::kMaxInstructionChars) + " characters.";
        }
    }
    if (const Json* v = body.find("starters")) {
        Json starters;
        const std::string problem = clean_starters(*v, false, starters);
        if (!problem.empty()) return problem;
        bot.set("starters", std::move(starters));
    }
    if (const Json* v = body.find("consoleAgent")) {
        if (!v->is_object()) return "The Console settings must be an object.";
        Json agent = bot.at("consoleAgent");
        if (!agent.is_object()) agent = console_defaults();
        std::string problem = apply_console_agent(*v, agent);
        if (!problem.empty()) return problem;
        bot.set("consoleAgent", std::move(agent));
    }
    return {};
}

// A routine's schedule as the page sends it. A time that is not HH:MM, or a count of minutes that is not a whole number,
// is kept as a value the rules refuse, so routine_problem says what is wrong.
RoutineSchedule schedule_from_json(const Json& value) {
    RoutineSchedule out;
    out.daily = value.get_str("kind") != "interval";
    if (out.daily) {
        int minutes = -1;
        if (!parse_clock(value.get_str("at"), minutes)) minutes = -1;
        out.at = minutes;
    } else {
        out.minutes = static_cast<int>(std::clamp(value.at("minutes").integer(0), 0LL, 100000LL));
    }
    return out;
}

}  // namespace

App::App(const std::filesystem::path& data_dir, Assets assets, Upstream upstream, UpdaterConfig updates,
         LocalConfig local, int64_t minute_ms)
    : store_(data_dir),
      vault_(data_dir / "api-key.bin"),
      upstream_(std::move(upstream)),
      updater_(std::move(updates), data_dir),
      local_(std::move(local)),
      settings_(data_dir / "settings.json"),
      prefs_(data_dir / "prefs.json"),
      skills_(data_dir / "skills.json"),
      minute_ms_(minute_ms > 0 ? minute_ms : kMinuteMs),
      reminders_(data_dir / "reminders.json", notifier_, minute_ms_),
      routines_(data_dir / "routines.json", minute_ms_),
      assets_(std::move(assets)),
      token_(new_token()) {
    notifier_.set_desktop_enabled(settings_.tools().notifications);
}

bool App::start(std::string& error) {
    updater_.start();
    if (!server_.start([this](const HttpRequest& req, HttpResponse& res) { handle(req, res); }, config::kMaxJsonBytes,
                       error)) {
        updater_.stop();
        return false;
    }
    // Requests are only accepted for these two names. Set before the first request can arrive
    // from a page, since no page knows the port yet.
    std::string port = std::to_string(server_.port());
    hosts_ = {"127.0.0.1:" + port, "localhost:" + port};
    origins_ = {"http://127.0.0.1:" + port, "http://localhost:" + port};
    reminders_.start();  // a reminder that came due while the app was closed fires now
    start_routines();    // a routine that came due while the app was closed runs once now
    return true;
}

App::~App() { stop_routines(); }

void App::stop() {
    updater_.stop();
    local_.stop();
    reminders_.stop();
    stop_routines();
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
                if (name == "styles.css") res.send(200, kStyle, assets_.styles_css);
                else if (name == "app.js") res.send(200, kScript, assets_.app_js);
                else if (name == "lib.js") res.send(200, kScript, assets_.lib_js);
                else if (name == "icons.js") res.send(200, kScript, assets_.icons_js);
                else if (name == "sounds.js") res.send(200, kScript, assets_.sounds_js);
                else if (name == "orb.js") res.send(200, kScript, assets_.orb_js);
                else if (name == "work.js") res.send(200, kScript, assets_.work_js);
                else if (name == "effects.js") res.send(200, kScript, assets_.effects_js);
                else if (name == "effects.css") res.send(200, kStyle, assets_.effects_css);
                else if (name == "teams.js") res.send(200, kScript, assets_.teams_js);
                else if (name == "teams.css") res.send(200, kStyle, assets_.teams_css);
                else if (name == "research.js") res.send(200, kScript, assets_.research_js);
                else if (name == "voice.js") res.send(200, kScript, assets_.voice_js);
                else if (name == "companions.js") res.send(200, kScript, assets_.companions_js);
                else if (name == "memory.js") res.send(200, kScript, assets_.memory_js);
                else if (name == "agent.js") res.send(200, kScript, assets_.agent_js);
                else if (name == "demos.js") res.send(200, kScript, assets_.demos_js);
                else if (name == "share.js") res.send(200, kScript, assets_.share_js);
                else if (name == "skills.js") res.send(200, kScript, assets_.skills_js);
                else if (name == "routines.js") res.send(200, kScript, assets_.routines_js);
                else if (name == "prompts.js") res.send(200, kScript, assets_.prompts_js);
                else if (name == "jobs.js") res.send(200, kScript, assets_.jobs_js);
                else if (name == "prefs.js") res.send(200, kScript, assets_.prefs_js);
                else if (name == "palette.js") res.send(200, kScript, assets_.palette_js);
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
    Json models = Json::array();
    for (const config::Model& m : config::kModels) {
        Json model = Json::object();
        model.set("id", m.id);
        model.set("label", m.label);
        model.set("note", m.note);
        models.push(std::move(model));
    }
    Json bots = Json::array();
    const Json roster = store_.bots();
    for (const Json& bot : roster.items()) bots.push(bot_view(bot));
    Json colors = Json::array();
    for (const char* c : config::kBotColors) colors.push(c);
    Json icons = Json::array();
    for (const char* i : config::kBotIcons) icons.push(i);
    Json body = Json::object();
    body.set("version", config::kVersion);
    body.set("hasKey", has_key);
    body.set("keyError", std::move(key_error));
    body.set("models", std::move(models));
    body.set("bots", std::move(bots));
    Json roles_list = Json::array();
    for (const Role& role : roles()) {
        Json item = Json::object();
        item.set("id", role.id);
        item.set("label", role.label);
        item.set("blurb", role.blurb);
        item.set("defaultInstructions", role_default(role.id));
        roles_list.push(std::move(item));
    }
    body.set("roles", std::move(roles_list));
    Json levels = Json::array();
    for (const AutonomyLevel& level : autonomy_levels()) {
        Json item = Json::object();
        item.set("id", level.id);
        item.set("label", level.label);
        item.set("blurb", level.blurb);
        levels.push(std::move(item));
    }
    body.set("autonomyLevels", std::move(levels));
    body.set("defaultAutonomy", kDefaultAutonomy);
    body.set("teams", store_.teams());
    body.set("skills", skills_.list());
    Json limits = Json::object();
    limits.set("maxSkills", static_cast<long long>(kMaxSkills));
    limits.set("maxBot", static_cast<long long>(kMaxBotSkills));
    limits.set("maxChat", static_cast<long long>(kMaxChatSkills));
    limits.set("nameChars", static_cast<long long>(kSkillNameChars));
    limits.set("textChars", static_cast<long long>(kSkillTextChars));
    body.set("skillLimits", std::move(limits));
    body.set("routines", routines_.list());
    Json routine_limits = Json::object();
    routine_limits.set("maxRoutines", static_cast<long long>(kMaxRoutines));
    routine_limits.set("nameChars", static_cast<long long>(kRoutineNameChars));
    routine_limits.set("promptChars", static_cast<long long>(kRoutinePromptChars));
    routine_limits.set("minutesMin", static_cast<long long>(kRoutineMinutesMin));
    routine_limits.set("minutesMax", static_cast<long long>(kRoutineMinutesMax));
    routine_limits.set("runsKept", static_cast<long long>(kRoutineRunsKept));
    body.set("routineLimits", std::move(routine_limits));
    body.set("colors", std::move(colors));
    body.set("icons", std::move(icons));
    body.set("update", updater_.status());
    body.set("consoleDefault", console_default_json(settings_.console_default()));
    body.set("limitFallback", settings_.limit_fallback());
    return body;
}

// A bot as the page sees it: its saved fields, and what its instructions are while it has none of its own
// (instructions null), so the page can show that text and put it back.
Json App::bot_view(const Json& bot) const {
    Json out = bot;
    out.set("defaultInstructions", default_instructions(bot, assets_.lightning));
    return out;
}

void App::api_get(const HttpRequest& req, HttpResponse& res) {
    const std::string& path = req.path;
    if (path == "/api/state") return send_json(res, 200, state());
    if (path == "/api/update") return send_json(res, 200, updater_.status());
    if (path == "/api/local") return send_json(res, 200, local_.status());
    if (path == "/api/tools") return send_json(res, 200, tool_settings_json(settings_.tools()));
    if (path == "/api/notices") return send_json(res, 200, notifier_.since(after_from_query(req.query)));
    if (path == "/api/reminders") return send_json(res, 200, reminders_.list());
    if (path == "/api/routines") return send_json(res, 200, routines_reply());
    if (path == "/api/console/lookup") return find_console(res);
    if (path == "/api/console/default") return send_json(res, 200, console_default_json(settings_.console_default()));
    if (path == "/api/fallback") return send_json(res, 200, fallback_status());
    if (path == "/api/prefs") {
        Json body = Json::object();
        body.set("prefs", prefs_.all());
        return send_json(res, 200, body);
    }
    if (path == "/api/teams") {
        Json body = Json::object();
        body.set("teams", store_.teams());
        return send_json(res, 200, body);
    }
    if (path == "/api/chats") {
        Json body = Json::object();
        body.set("chats", store_.list_chats());
        return send_json(res, 200, body);
    }
    std::string id, action;
    std::string file;
    if (parse_file_route(path, id, file)) {
        store_.get_chat(id);  // a chat that is gone has no files to show
        std::string text, problem;
        const int status = read_workspace_text(store_.chat_workspace(id), file, text, problem);
        if (status != 200) {
            const char* code = status == 404   ? "not_found"
                               : status == 413 ? "too_large"
                               : status == 415 ? "bad_type"
                                               : "bad_request";
            return send_error(res, status, problem, code);
        }
        return res.send(200, "text/plain; charset=utf-8", text);
    }
    if (parse_chat_route(path, id, action)) {
        if (action.empty()) {
            Json chat = store_.get_chat(id);
            // A task that says "working" while no run is going was cut off (the app closed, or the page left): the
            // page is told it stopped. The saved chat is settled the next time a run starts.
            if (!active_.contains(id)) settle_tasks(chat);
            return send_json(res, 200, chat);
        }
        if (action == "files") {
            store_.get_chat(id);  // a chat that is gone has no files to list
            return send_json(res, 200, workspace_listing(store_.chat_workspace(id)));
        }
    }
    // /api/bots/<id>/notes: the one action this route allows. A bot's own address is not a route here.
    if (parse_item_route(path, "/api/bots/", {"notes"}, id, action) && !action.empty()) {
        const std::optional<Json> bot = store_.find_bot(id);
        if (!bot) throw NotFound();
        Json body = Json::object();
        body.set("notes", notes_json(bot_notes(*bot)));
        return send_json(res, 200, body);
    }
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
    if (path == "/api/skills") return create_skill(res, body);
    if (path == "/api/routines") return create_routine(res, body);
    std::string routine_id;
    std::string routine_verb;
    if (parse_item_route(path, "/api/routines/", {"update", "delete", "run"}, routine_id, routine_verb) &&
        !routine_verb.empty()) {
        return routine_action(res, routine_id, routine_verb, body);
    }
    std::string skill_id;
    std::string skill_verb;
    if (parse_skill_route(path, skill_id, skill_verb)) return skill_action(res, skill_id, skill_verb, body);
    if (path == "/api/key") return save_key(res, body);
    if (path == "/api/key/clear") {
        std::lock_guard<std::mutex> guard(key_lock_);
        vault_.clear();
        key_.reset();
        limit_watch_.clear();
        return send_json(res, 200, has_key_json(false));
    }
    if (path == "/api/key/test") return test_key(res, body);
    if (path == "/api/tools") return save_tools(res, body);
    if (path == "/api/console/default") return save_console_default(res, body);
    if (path == "/api/fallback") return save_fallback(res, body);
    if (path == "/api/prefs") return save_prefs(res, body);
    if (path == "/api/bots") return create_bot(res, body);
    if (path == "/api/chats") return create_chat(res, body);
    if (path == "/api/teams") return create_team(res, body);
    if (path == "/api/uploads") return upload(res, body);
    if (path == "/api/update/check") {
        if (!updater_.check_now()) {
            return send_error(res, 409, "Updates are switched off in this mode.", "updates_off");
        }
        return send_json(res, 200, updater_.status());
    }
    if (path == "/api/update/settings") {
        const Json* automatic = body.find("auto");
        if (!automatic || !automatic->is_bool()) {
            return send_error(res, 400, "Say whether to check for updates automatically (true or false).",
                              "bad_request");
        }
        updater_.set_auto(automatic->boolean());
        return send_json(res, 200, updater_.status());
    }
    if (path == "/api/update/install") return install_update(res);
    if (path.rfind("/api/local/", 0) == 0) return local_action(res, path.substr(11), body);
    std::string id, action;
    if (parse_chat_route(path, id, action) && !action.empty()) return chat_action(res, id, action, body);
    if (parse_team_route(path, id, action)) return team_action(res, id, action, body);
    if (parse_item_route(path, "/api/bots/", {"update", "delete", "forget", "notes"}, id, action) &&
        !action.empty()) {
        return bot_action(res, id, action, body);
    }
    not_found(res);
}

void App::create_bot(HttpResponse& res, const Json& body) {
    const Json roster = store_.bots();
    if (roster.size() >= config::kMaxBots) return send_error(res, 400, "That is enough bots.", "bad_request");
    Json bot = Json::object();
    bot.set("color", config::kBotColors[roster.size() % std::size(config::kBotColors)]);
    bot.set("icon", config::kBotIcons[roster.size() % std::size(config::kBotIcons)]);
    bot.set("model", config::kDefaultModel);
    bot.set("lightning", true);  // a new bot builds on Lightning unless it says otherwise
    bot.set("proactive", true);  // and works ahead of the person unless it says otherwise
    bot.set("role", "helper");   // a helper that decides the small things itself unless it says otherwise
    bot.set("autonomy", kDefaultAutonomy);
    bot.set("instructions", Json());     // no words of its own: it follows the default of its role (none on Lightning)
    bot.set("starters", Json::array());  // none: the empty page shows the usual buttons
    bot.set("consoleAgent", console_defaults());
    Json fields = body;
    if (!fields.find("name")) fields.set("name", Json());
    std::string problem = apply_bot_fields(fields, bot);
    if (!problem.empty()) return send_error(res, 400, problem, "bad_request");
    Json created = store_.create_bot(bot.get_str("name"), bot.get_str("color"), bot.get_str("icon"),
                                     bot.get_str("model"), bot.at("lightning").boolean(),
                                     bot.at("proactive").boolean(), bot.at("instructions"), bot.at("starters"),
                                     bot.get_str("role"), bot.get_str("autonomy"));
    // The store makes the bot with the Console off; the settings the page sent are saved once the bot exists.
    if (body.find("consoleAgent")) {
        const Json agent = bot.at("consoleAgent");
        created = store_.update_bot(created.get_str("id"), [&](Json& saved) { saved.set("consoleAgent", agent); });
    }
    send_json(res, 200, bot_view(created));
}

void App::bot_action(HttpResponse& res, const std::string& bot_id, const std::string& action, const Json& body) {
    std::optional<Json> current = store_.find_bot(bot_id);
    if (!current) throw NotFound();
    if (action == "update") {
        // The Console settings start from what the bot has saved, so a field the page leaves out keeps its value.
        Json checked = Json::object();
        checked.set("consoleAgent", current->at("consoleAgent"));
        std::string problem = apply_bot_fields(body, checked);
        if (!problem.empty()) return send_error(res, 400, problem, "bad_request");
        // The bot's skills: ids from the library, at most kMaxBotSkills of them.
        if (const Json* ids = body.find("skills")) {
            if (!ids->is_array()) return send_error(res, 400, "Send the bot's skills as a list.", "bad_request");
            const std::vector<std::string> wanted = skill_ids_of(*ids);
            if (wanted.size() > kMaxBotSkills) {
                return send_error(res, 400, "A bot can have up to " + std::to_string(kMaxBotSkills) + " skills turned on.",
                                  "bad_request");
            }
            if (skills_.known(wanted).size() != wanted.size()) {
                return send_error(res, 400, "One of those skills is not in the library.", "bad_request");
            }
            Json list = Json::array();
            for (const std::string& id : wanted) list.push(id);
            checked.set("skills", std::move(list));
        }
        // A Console bot gets no Aether tools, so it cannot hand work to a teammate or lead a team.
        if (checked.at("consoleAgent").at("on").boolean() && store_.team_of_bot(bot_id)) {
            const Json* named = checked.find("name");
            const std::string name = named ? named->str() : current->get_str("name");
            const std::string message =
                name + " answers through a Console agent, which cannot join a team. Turn that off first.";
            return send_error(res, 400, message, "bad_request");
        }
        const Json* builds_on = checked.find("lightning");
        if (bot_id == config::kLightningBotId && builds_on && builds_on->boolean()) {
            return send_error(res, 400, "Lightning is the base the other bots build on. It can't build on itself.",
                              "bad_request");
        }
        const Json* wanted_role = checked.find("role");
        if (bot_id == config::kLightningBotId && wanted_role && wanted_role->str() != "builder") {
            return send_error(res, 400, "Lightning is the builder. Its role can't change.", "bad_request");
        }
        // A new name must not clash with another bot's name in a team this bot is in: the lead and the teammates are
        // told apart by name. The team rules run on the roster as it will be once the name is saved.
        if (const Json* named = checked.find("name")) {
            const std::string renamed = named->str();
            const Json all = store_.bots();
            Json roster = Json::array();
            for (const Json& entry : all.items()) {
                Json copy = entry;
                if (copy.get_str("id") == bot_id) copy.set("name", renamed);
                roster.push(copy);
            }
            const Json teams = store_.teams();
            for (const Json& team : teams.items()) {
                bool member = false;
                for (const Json& id : team.at("bots").items()) {
                    if (id.is_string() && id.str() == bot_id) member = true;
                }
                if (!member) continue;
                const std::string clash = team_problem(team.get_str("name"), team.at("bots"), roster);
                if (!clash.empty()) return send_error(res, 400, clash, "bad_request");
            }
        }
        return send_json(res, 200, bot_view(store_.update_bot(bot_id, [&](Json& bot) {
            for (const std::string& key : checked.keys()) bot.set(key, checked.at(key));
        })));
    }
    if (action == "forget") {
        store_.update_bot(bot_id, [](Json& bot) { bot.set("notes", Json::array()); });
        return send_json(res, 200, ok_json(true));
    }
    if (action == "notes") {
        NoteChange change;
        const std::string problem = read_note_change(body, change);
        if (!problem.empty()) return send_error(res, 400, problem, "bad_request");
        // Changed while the store holds the bot, so a note the bot writes in a chat at the same moment is not lost.
        NoteOutcome outcome = NoteOutcome::Done;
        std::string why;
        const Json saved = store_.update_bot(bot_id, [&](Json& bot) {
            std::vector<std::string> notes = bot_notes(bot);
            outcome = apply_note_change(notes, change, why);
            if (outcome == NoteOutcome::Done) bot.set("notes", notes_json(notes));
        });
        Json reply = Json::object();
        int status = 200;
        if (outcome == NoteOutcome::Done) {
            reply.set("ok", true);
        } else {
            status = outcome == NoteOutcome::Changed ? 409 : 400;
            reply.set("error", why);
            reply.set("code", outcome == NoteOutcome::Changed ? "conflict" : "bad_request");
        }
        // The notes as they are now go back with a change that went through, and with one made on old notes (so the
        // person sees the real ones). A change that was only not allowed leaves the notes as the person saw them.
        if (outcome != NoteOutcome::Refused) reply.set("notes", notes_json(bot_notes(saved)));
        return send_json(res, status, reply);
    }
    if (bot_id == config::kLightningBotId) {
        return send_error(res, 400, "Lightning can't be deleted.", "bad_request");
    }
    // A team member cannot be deleted under the team: the team keeps its place for the bot until it is taken out.
    if (store_.team_of_bot(bot_id)) {
        return send_error(res, 409, current->get_str("name") + " is in a team. Take it out of the team first.",
                          "conflict");
    }
    const std::vector<std::string> chats = store_.chats_of_bot(bot_id);
    for (const std::string& chat : chats) active_.cancel(chat);
    store_.delete_bot(bot_id);
    routines_.remove_for_bot(bot_id);  // its routines go with it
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
    if (!config::is_any_model(m)) return send_error(res, 400, "Unknown model.", "bad_request");
    send_json(res, 200, store_.create_chat(bot->get_str("id"), m));
}

// A new team: its name and its bots, the lead first. team_problem holds the rules; the store writes the team.
void App::create_team(HttpResponse& res, const Json& body) {
    const Json* name_field = body.find("name");
    const std::string name = name_field && name_field->is_string() ? trim(name_field->str()) : std::string();
    const Json& bots = body.at("bots");
    const std::string problem = team_problem(name, bots, store_.bots());
    if (!problem.empty()) return send_error(res, 400, problem, "bad_request");
    std::vector<std::string> ids;
    for (const Json& id : bots.items()) ids.push_back(id.str());
    send_json(res, 200, store_.create_team(name, ids));
}

// The whole library, as the page keeps it.
Json App::skills_reply() const {
    Json reply = Json::object();
    reply.set("skills", skills_.list());
    return reply;
}

// A new skill from the page's name and steps. The library's rules (name, steps, the limit) say what is wrong with it.
void App::create_skill(HttpResponse& res, const Json& body) {
    const Json* name_field = body.find("name");
    const Json* text_field = body.find("text");
    if ((name_field && !name_field->is_string()) || (text_field && !text_field->is_string())) {
        return send_error(res, 400, "The name and the steps must be text.", "bad_request");
    }
    const std::string name = name_field ? name_field->str() : std::string();
    const std::string text = text_field ? text_field->str() : std::string();
    Skill made;
    std::string problem;
    if (!skills_.add(name, text, "", made, problem)) return send_error(res, 400, problem, "bad_request");
    send_json(res, 200, skills_reply());
}

// A skill's own routes: update (its name or steps, the fields given) and delete. Deleting takes the skill out of every
// bot and chat that held it. Throws NotFound for a skill that is not in the library.
void App::skill_action(HttpResponse& res, const std::string& skill_id, const std::string& action, const Json& body) {
    if (action == "update") {
        const Json* name_field = body.find("name");
        const Json* text_field = body.find("text");
        if ((name_field && !name_field->is_string()) || (text_field && !text_field->is_string())) {
            return send_error(res, 400, "The name and the steps must be text.", "bad_request");
        }
        const std::string name = name_field ? name_field->str() : std::string();
        const std::string text = text_field ? text_field->str() : std::string();
        const std::string* name_ptr = name_field ? &name : nullptr;
        const std::string* text_ptr = text_field ? &text : nullptr;
        Skill saved;
        std::string problem;
        if (!skills_.update(skill_id, name_ptr, text_ptr, saved, problem)) {
            return send_error(res, 400, problem, "bad_request");
        }
        return send_json(res, 200, skills_reply());
    }
    if (action == "delete") {
        if (!skills_.remove(skill_id)) throw NotFound();
        const Json all_bots = store_.bots();
        for (const Json& bot : all_bots.items()) {
            const std::vector<std::string> held = skill_ids_of(bot.at("skills"));
            if (std::find(held.begin(), held.end(), skill_id) == held.end()) continue;
            store_.update_bot(bot.get_str("id"), [&](Json& saved) {
                saved.set("skills", without_skill(saved.at("skills"), skill_id));
            });
        }
        const Json all_chats = store_.list_chats();
        for (const Json& chat : all_chats.items()) {
            const std::vector<std::string> held = skill_ids_of(chat.at("skills"));
            if (std::find(held.begin(), held.end(), skill_id) == held.end()) continue;
            store_.mutate_chat(chat.get_str("id"), [&](Json& saved) {
                saved.set("skills", without_skill(saved.at("skills"), skill_id));
            });
        }
        return send_json(res, 200, skills_reply());
    }
    not_found(res);
}

// A team's own routes: update (its name and bots), delete (with its team chats), and chats (a new chat, led by the
// team's first bot).
// The routines as the page keeps them.
Json App::routines_reply() const {
    Json reply = Json::object();
    reply.set("routines", routines_.list());
    return reply;
}

// A new routine from the page. The routine's rules (name, prompt, time, the limit) say what is wrong with it.
void App::create_routine(HttpResponse& res, const Json& body) {
    const Json* name_field = body.find("name");
    const Json* prompt_field = body.find("prompt");
    const Json* bot_field = body.find("botId");
    const Json* schedule_field = body.find("schedule");
    if ((name_field && !name_field->is_string()) || (prompt_field && !prompt_field->is_string()) ||
        (bot_field && !bot_field->is_string())) {
        return send_error(res, 400, "The name, the prompt and the bot must be text.", "bad_request");
    }
    if (!schedule_field || !schedule_field->is_object()) {
        return send_error(res, 400, "Choose when the routine runs.", "bad_request");
    }
    const std::string kind = schedule_field->get_str("kind");
    if (kind != "daily" && kind != "interval") {
        return send_error(res, 400, "Choose every day at a time, or every so many minutes.", "bad_request");
    }
    const std::string bot_id = bot_field ? bot_field->str() : std::string();
    if (!store_.find_bot(bot_id)) return send_error(res, 400, "Choose the bot that runs this routine.", "bad_request");
    Routine made;
    std::string problem;
    if (!routines_.add(name_field ? name_field->str() : std::string(), bot_id,
                       prompt_field ? prompt_field->str() : std::string(), schedule_from_json(*schedule_field),
                       epoch_ms_now(), made, problem)) {
        return send_error(res, 400, problem, "bad_request");
    }
    send_json(res, 200, routines_reply());
}

// A routine's own routes: update (the fields given), delete, and run now. Throws NotFound for a routine that is gone.
void App::routine_action(HttpResponse& res, const std::string& routine_id, const std::string& action, const Json& body) {
    if (action == "update") {
        std::optional<std::string> name;
        std::optional<std::string> prompt;
        std::optional<RoutineSchedule> schedule;
        std::optional<bool> enabled;
        if (const Json* v = body.find("name")) {
            if (!v->is_string()) return send_error(res, 400, "The name must be text.", "bad_request");
            name = v->str();
        }
        if (const Json* v = body.find("prompt")) {
            if (!v->is_string()) return send_error(res, 400, "The prompt must be text.", "bad_request");
            prompt = v->str();
        }
        if (const Json* v = body.find("schedule")) {
            const std::string kind = v->is_object() ? v->get_str("kind") : std::string();
            if (kind != "daily" && kind != "interval") {
                return send_error(res, 400, "Choose every day at a time, or every so many minutes.", "bad_request");
            }
            schedule = schedule_from_json(*v);
        }
        if (const Json* v = body.find("enabled")) {
            if (!v->is_bool()) return send_error(res, 400, "Say whether the routine is on (true or false).", "bad_request");
            enabled = v->boolean();
        }
        std::string problem;
        if (!routines_.update(routine_id, name, prompt, schedule, enabled, epoch_ms_now(), problem)) {
            if (!routines_.find(routine_id)) throw NotFound();
            return send_error(res, 400, problem, "bad_request");
        }
        return send_json(res, 200, routines_reply());
    }
    if (action == "delete") {
        if (!routines_.remove(routine_id)) throw NotFound();
        return send_json(res, 200, routines_reply());
    }
    if (action == "run") {
        if (!routines_.find(routine_id)) throw NotFound();
        std::string problem;
        if (!run_routine(routine_id, problem)) return send_error(res, 409, problem, "conflict");
        return send_json(res, 200, routines_reply());
    }
    not_found(res);
}

// Runs a routine once. A routine that is already running is refused; any other run is kept on the routine, however it
// ends.
bool App::run_routine(const std::string& routine_id, std::string& problem) {
    {
        std::lock_guard<std::mutex> guard(routine_lock_);
        if (!routine_busy_.insert(routine_id).second) {
            problem = "This routine is already running.";
            return false;
        }
    }
    const bool ran = run_routine_turn(routine_id, problem);
    std::lock_guard<std::mutex> guard(routine_lock_);
    routine_busy_.erase(routine_id);
    return ran;
}

// One run: a turn in the routine's own chat, which is made the first time (and again if that chat was deleted). The
// bot's reply becomes the run's note (the record keeps only its start). A run that cannot start is kept with its reason.
bool App::run_routine_turn(const std::string& routine_id, std::string& problem) {
    const std::optional<Routine> routine = routines_.find(routine_id);
    if (!routine) {
        problem = "That routine no longer exists.";
        return false;
    }
    RoutineRun run;
    run.at_ms = epoch_ms_now();
    auto fail = [&](const std::string& why) {
        run.ok = false;
        run.note = why;
        routines_.record_run(routine_id, run, epoch_ms_now());
        problem = why;
        return false;
    };
    std::string chat_id = routine->chat_id;
    if (!chat_id.empty()) {
        try {
            store_.get_chat(chat_id);
        } catch (const NotFound&) {
            chat_id.clear();  // the chat was deleted: this run makes a new one
        }
    }
    if (chat_id.empty()) {
        const std::optional<Json> bot = store_.find_bot(routine->bot_id);
        if (!bot) return fail("The bot for this routine is gone.");
        const std::string model = bot->get_str("model");
        if (!config::is_any_model(model)) return fail("The bot's model is not available.");
        chat_id = store_.create_chat(routine->bot_id, model).get_str("id");
        store_.mutate_chat(chat_id, [&](Json& saved) { saved.set("title", routine->name); });
        routines_.set_chat(routine_id, chat_id);
    }
    Json body = Json::object();
    body.set("text", routine->prompt);
    const TurnOptions options = turn_options();
    Turn turn;
    try {
        turn = start_turn(store_, active_, [this] { return get_key(); },
                          [this](const std::string& tag) { return check_local_model(tag); }, assets_.lightning, chat_id,
                          body, options);
    } catch (const TurnError& e) {
        return fail(e.message);
    } catch (const NotFound&) {
        return fail("The routine's chat is gone.");
    } catch (const std::exception&) {
        return fail("The saved key could not be read on this PC. Save it again.");
    }
    constexpr size_t kReplyScanBytes = 4096;  // the start of the reply is all the note keeps
    std::string reply;
    std::string ended;  // "done", "stopped" or "error": the run's last event
    std::string why;    // the message of an error
    run_turn(store_, active_, streamer_for(turn, chat_id), turn, options, [&](const Json& event) {
        const std::string kind = event.get_str("t");
        if (kind == "delta" && reply.size() < kReplyScanBytes) reply += event.get_str("text");
        if (kind == "done" || kind == "stopped" || kind == "error") {
            ended = kind;
            why = event.get_str("message");
        }
        return true;
    });
    run.ok = ended == "done";
    if (run.ok) {
        run.note = trim(reply);
        if (run.note.empty()) run.note = "The bot finished without a written reply.";
    } else if (ended == "stopped") {
        run.note = "The run was stopped before it finished.";
    } else {
        run.note = why.empty() ? "The run did not finish." : why;
    }
    routines_.record_run(routine_id, run, epoch_ms_now());
    const std::string title = (run.ok ? "Routine finished: " : "Routine did not finish: ") + routine->name;
    notifier_.notify(utf8_prefix(title, kNoticeTitleChars), utf8_prefix(run.note, kNoticeTextChars), "info");
    return true;
}

// The routine thread: every second it runs each routine that is due, one after another, and then waits. A routine that
// is busy with a Run now is still due, so it is tried again on a later second.
void App::routine_loop() {
    for (;;) {
        for (const std::string& id : routines_.due(epoch_ms_now())) {
            {
                std::lock_guard<std::mutex> guard(routine_lock_);
                if (routine_stop_) return;
            }
            std::string problem;
            run_routine(id, problem);
        }
        std::unique_lock<std::mutex> lock(routine_lock_);
        if (routine_wake_.wait_for(lock, std::chrono::seconds(1), [this] { return routine_stop_; })) return;
    }
}

void App::start_routines() {
    routine_thread_ = std::thread([this] { routine_loop(); });
}

void App::stop_routines() {
    {
        std::lock_guard<std::mutex> guard(routine_lock_);
        routine_stop_ = true;
    }
    routine_wake_.notify_all();
    active_.cancel_all();  // a run in progress ends now, so the thread can stop
    if (routine_thread_.joinable()) routine_thread_.join();
}

void App::team_action(HttpResponse& res, const std::string& team_id, const std::string& action, const Json& body) {
    std::optional<Json> current = store_.find_team(team_id);
    if (!current) throw NotFound();
    if (action == "update") {
        std::string name = current->get_str("name");
        if (const Json* field = body.find("name")) name = field->is_string() ? trim(field->str()) : std::string();
        Json bots = current->at("bots");
        if (const Json* field = body.find("bots")) bots = *field;
        const std::string problem = team_problem(name, bots, store_.bots());
        if (!problem.empty()) return send_error(res, 400, problem, "bad_request");
        return send_json(res, 200, store_.update_team(team_id, [&](Json& team) {
            team.set("name", name);
            team.set("bots", bots);
        }));
    }
    if (action == "delete") {
        // A reply still being written in one of the team's chats would lose its chat, so the person stops it first.
        const std::vector<std::string> chats = store_.chats_of_team(team_id);
        for (const std::string& chat : chats) {
            if (active_.contains(chat)) {
                return send_error(res, 409, "A reply is still running in this team. Stop it first.", "busy");
            }
        }
        store_.delete_team(team_id);
        Json reply = ok_json(true);
        reply.set("deletedChats", static_cast<long long>(chats.size()));
        return send_json(res, 200, reply);
    }
    // action is chats: a new chat, led by the team's first bot and on that bot's model.
    const std::string problem = team_problem(current->get_str("name"), current->at("bots"), store_.bots());
    if (!problem.empty()) return send_error(res, 400, problem, "bad_request");
    const std::string lead_id = current->at("bots").items().front().str();
    const std::optional<Json> lead = store_.find_bot(lead_id);
    if (!lead) throw NotFound();
    send_json(res, 200, store_.create_chat(lead_id, lead->get_str("model"), team_id));
}

void App::install_update(HttpResponse& res) {
    if (!updater_.status().at("ready").boolean()) {
        return send_error(res, 409, "There is no update ready to install.", "no_update");
    }
    if (active_.size() > 0) {
        return send_error(res, 409, "A reply is still being written. Wait for it to finish, then restart.", "busy");
    }
    std::string error = updater_.install();
    if (!error.empty()) return send_error(res, 500, error, "update_failed");
    send_json(res, 200, ok_json(true));
    // The page gets its answer first; then this copy closes and the new one takes over.
    std::function<void()> quit = quit_;
    if (quit) {
        // With no thread to be had the answer has still been sent, so this copy closes right away.
        if (!run_detached([quit] {
                Sleep(500);
                quit();
            })) {
            quit();
        }
    }
}

// For a local model: is Ollama running, and does it have the model? Said before anything is saved.
std::optional<TurnError> App::check_local_model(const std::string& tag) {
    if (!local_.engine_running()) {
        if (!local_.engine_installed()) {
            return TurnError{409, "Ollama is not installed on this PC. Open Settings, then Local AI, to get it.",
                             "local_off"};
        }
        return TurnError{409, "Ollama is not running. Open Settings, then Local AI, to start it.", "local_off"};
    }
    auto have = local_.installed();
    if (!have) {
        return TurnError{409, "Ollama is not answering. Open Settings, then Local AI, to check it.", "local_off"};
    }
    const std::string wanted = canonical_tag(tag);
    for (const InstalledModel& m : *have) {
        if (canonical_tag(m.name) == wanted) return std::nullopt;
    }
    return TurnError{409, "That model is not installed. Open Settings, then Local AI, to get it.", "local_missing"};
}

void App::local_action(HttpResponse& res, const std::string& action, const Json& body) {
    std::optional<LocalFailure> failure;
    std::string tag = trim(body.get_str("model"));
    if (tag.rfind(config::kLocalPrefix, 0) == 0) tag.erase(0, config::kLocalPrefix.size());
    if (action == "pull") {
        failure = local_.begin_pull(tag);
    } else if (action == "cancel") {
        local_.cancel_pull();
    } else if (action == "remove") {
        failure = local_.remove_model(tag);
    } else if (action == "start") {
        failure = local_.start_engine();
    } else if (action == "unload") {
        failure = local_.unload_all();
    } else {
        return not_found(res);
    }
    if (failure) return send_error(res, failure->status, failure->message, failure->code);
    send_json(res, 200, local_.status());
}

void App::save_key(HttpResponse& res, const Json& body) {
    std::string key = trim(body.get_str("key"));
    bool printable = std::all_of(key.begin(), key.end(), [](char c) { return c > 0x20 && c < 0x7F; });
    if (key.rfind("sk-ant-", 0) != 0 || key.size() < 20 || key.size() > 300 || !printable) {
        return send_error(res, 400, "That does not look like an Anthropic API key. Keys start with sk-ant-.",
                          "bad_key");
    }
    try {
        std::lock_guard<std::mutex> guard(key_lock_);
        vault_.save(key);
        key_ = key;
    } catch (const std::exception&) {
        return send_error(res, 500, "The key could not be saved on this PC.", "key_storage");
    }
    limit_watch_.clear();  // a new key may have credits the old one had not
    send_json(res, 200, has_key_json(true));
}

void App::test_key(HttpResponse& res, const Json& body) {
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

void App::save_tools(HttpResponse& res, const Json& body) {
    ToolSettings saved;
    std::string problem;
    if (!settings_.update_tools(body, saved, problem)) return send_error(res, 400, problem, "bad_request");
    notifier_.set_desktop_enabled(saved.notifications);
    send_json(res, 200, tool_settings_json(saved));
}

// The Console agent that answers every bot, when the person switched that on.
void App::save_console_default(HttpResponse& res, const Json& body) {
    ConsoleDefault saved;
    std::string problem;
    if (!settings_.update_console_default(body, saved, problem)) return send_error(res, 400, problem, "bad_request");
    send_json(res, 200, console_default_json(saved));
}

// The agents and environments this key can use, for the Lightning settings to choose from.
void App::find_console(HttpResponse& res) {
    std::optional<std::string> key;
    try {
        key = get_key();
    } catch (const std::exception&) {
        return send_error(res, 500, "The saved key could not be read on this PC. Save it again.", "key_unreadable");
    }
    if (!key) return send_error(res, 400, "Add your API key in Settings first.", "no_key");
    ConsoleLookup found;
    std::string problem;
    if (!console_lookup(upstream_.endpoint(), *key, found, problem)) return send_error(res, 502, problem, "console");
    Json agents = Json::array();
    for (const ConsoleLookup::Item& item : found.agents) agents.push(named_item(item));
    Json environments = Json::array();
    for (const ConsoleLookup::Item& item : found.environments) environments.push(named_item(item));
    Json body = Json::object();
    body.set("agents", std::move(agents));
    body.set("environments", std::move(environments));
    send_json(res, 200, body);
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

// What a reply may use, as it is when the reply begins: the work-time unit, the tool settings, and the notices and
// reminders the tools write to.
TurnOptions App::turn_options() {
    TurnOptions options;
    options.minute_ms = minute_ms_;
    options.tools = settings_.tools();
    options.console_default = settings_.console_default();
    options.notifier = &notifier_;
    options.reminders = &reminders_;
    options.skills = &skills_;
    options.web_policy = web_policy_;
    // A teammate answers the same way the lead does: Claude with the saved key (and a model on this PC when Claude's
    // usage limit is reached), or a model on this PC.
    options.claude_stream = claude_streamer();
    options.local_stream = [this](const std::string& /*key*/, const Json& request,
                                  const std::function<bool(const std::string&)>& on_text,
                                  const std::function<bool()>& cancelled, Usage& usage) {
        return local_.chat(request, on_text, cancelled, usage);
    };
    options.get_key = [this] { return get_key(); };
    return options;
}

// The streamer for one reply. A Lightning turn goes to the Console agent, which keeps its session in the chat.
// Claude and a model on this PC are asked in the same way; only the place differs.
Streamer App::streamer_for(const Turn& turn, const std::string& chat_id) {
    if (turn.console) {
        // The session belongs to the agent that made it: the chat remembers which, so another agent starts afresh. A new
        // session has been told nothing yet, so the briefing it was last given is forgotten with the old one.
        const std::string made_for = turn.console_agent.agent_id + "|" + turn.console_agent.environment_id;
        ConsoleSave save = [this, chat_id, made_for](const std::string& session_id) {
            try {
                store_.mutate_chat(chat_id, [&](Json& chat) {
                    chat.set("consoleSession", session_id);
                    chat.set("consoleFor", session_id.empty() ? std::string() : made_for);
                    chat.set("consoleBriefing", "");
                });
            } catch (const std::exception&) {
                // The chat was deleted while the reply was being written, so there is no session to keep.
            }
        };
        ConsoleBriefed briefed = [this, chat_id](const std::string& hash) {
            try {
                store_.mutate_chat(chat_id, [&](Json& chat) { chat.set("consoleBriefing", hash); });
            } catch (const std::exception&) {
                // The chat was deleted while the reply was being written.
            }
        };
        return make_console_streamer(upstream_.endpoint(), turn.console_agent, std::move(save), std::move(briefed));
    }
    if (turn.local) {
        return [this](const std::string& /*key*/, const Json& request,
                      const std::function<bool(const std::string&)>& on_text,
                      const std::function<bool()>& cancelled, Usage& usage) {
            return local_.chat(request, on_text, cancelled, usage);
        };
    }
    return claude_streamer();
}

// Claude with the saved key. When its usage limit is reached before a word is written, a model on this PC writes the
// reply instead (see fallback.h).
Streamer App::claude_streamer() {
    Streamer claude = [this](const std::string& key, const Json& request,
                             const std::function<bool(const std::string&)>& on_text,
                             const std::function<bool()>& cancelled, Usage& usage) {
        return upstream_.stream(key, request, on_text, cancelled, usage);
    };
    return with_fallback(std::move(claude), fallback_hooks());
}

// The model on this PC that would carry on right now, if there is one: the switch is on, Ollama answers, and an
// installed model fits this PC well. Asked each time, because Ollama may start or stop between two replies.
std::optional<std::string> App::fallback_choice() {
    if (!settings_.limit_fallback()) return std::nullopt;
    const std::optional<std::vector<InstalledModel>> models = local_.installed();
    if (!models) return std::nullopt;
    return pick_fallback_model(*models, local_.ram().total_gb);
}

FallbackHooks App::fallback_hooks() {
    FallbackHooks hooks;
    hooks.choose = [this] { return fallback_choice(); };
    hooks.local = [this](const std::string& /*key*/, const Json& request,
                         const std::function<bool(const std::string&)>& on_text,
                         const std::function<bool()>& cancelled, Usage& usage) {
        return local_.chat(request, on_text, cancelled, usage);
    };
    hooks.announce = [this](const std::string& tag, const std::string& kind) {
        const CatalogModel* known = find_catalog_model(tag);
        const std::string name = known ? known->label : tag;
        notifier_.notify("Using this PC for now",
                         limit_words(kind) + ", so " + name + " on this PC is answering for now.", "info");
    };
    hooks.watch = &limit_watch_;
    return hooks;
}

// What Settings shows under the switch: is it on, would it work right now, and with which model.
Json App::fallback_status() {
    Json out = Json::object();
    const bool on = settings_.limit_fallback();
    std::string reason, note, model, label;
    const bool running = local_.engine_running();
    std::optional<std::vector<InstalledModel>> models;
    if (running) models = local_.installed();
    if (!running && !local_.engine_installed()) {
        reason = "no_ollama";
        note = "Ollama is not installed on this PC. Get it in Local AI first.";
    } else if (!running) {
        reason = "stopped";
        note = "Ollama is not running. Start it in Local AI so it can carry on.";
    } else if (!models) {
        reason = "stopped";
        note = "Ollama is not answering. Check it in Local AI.";
    } else if (const std::optional<std::string> tag = pick_fallback_model(*models, local_.ram().total_gb); !tag) {
        reason = "no_model";
        note = "No model that fits this PC well is installed. Get one in Local AI.";
    } else {
        model = *tag;
        const CatalogModel* known = find_catalog_model(model);
        label = known ? known->label : model;
    }
    out.set("on", on);
    out.set("ready", on && !model.empty());
    out.set("model", model);
    out.set("label", label);
    out.set("reason", reason);
    out.set("note", note);
    const std::optional<std::string> pause = limit_watch_.cooling_kind();  // one read: "cooling" and "limit" agree
    out.set("cooling", pause.has_value());
    out.set("limit", pause ? *pause : std::string());
    return out;
}

// The page's own choices (the words typed and not sent, the sliders and switches): kept in prefs.json so they are
// still there after a restart, when the page is served from another port.
void App::save_prefs(HttpResponse& res, const Json& body) {
    size_t kept = 0;
    std::string problem;
    switch (prefs_.update(body, kept, problem)) {
        case PrefsResult::Refused: return send_error(res, 400, problem, "bad_request");
        case PrefsResult::NotSaved: return send_error(res, 500, problem, "not_saved");
        case PrefsResult::Kept: break;
    }
    Json ok = ok_json(true);
    ok.set("count", static_cast<long long>(kept));
    send_json(res, 200, ok);
}

// Carry on with a model on this PC when Claude's usage limit is reached: on or off.
void App::save_fallback(HttpResponse& res, const Json& body) {
    bool on = true;
    std::string problem;
    if (!settings_.update_limit_fallback(body, on, problem)) return send_error(res, 400, problem, "bad_request");
    limit_watch_.clear();  // whichever way it was switched, Claude is asked again first
    send_json(res, 200, fallback_status());
}

void App::chat_action(HttpResponse& res, const std::string& chat_id, const std::string& action, const Json& body) {
    if (action == "skills") {
        // The skills turned on for this chat: ids from the library, at most kMaxChatSkills of them.
        const Json* ids = body.find("ids");
        if (!ids || !ids->is_array()) return send_error(res, 400, "Send the chat's skills as a list.", "bad_request");
        const std::vector<std::string> wanted = skill_ids_of(*ids);
        if (wanted.size() > kMaxChatSkills) {
            return send_error(res, 400, "A chat can have up to " + std::to_string(kMaxChatSkills) + " skills turned on.",
                              "bad_request");
        }
        if (skills_.known(wanted).size() != wanted.size()) {
            return send_error(res, 400, "One of those skills is not in the library.", "bad_request");
        }
        Json list = Json::array();
        for (const std::string& id : wanted) list.push(id);
        return send_json(res, 200, store_.mutate_chat(chat_id, [&](Json& chat) { chat.set("skills", list); }));
    }
    if (action == "messages") {
        // The fields this route reads are checked here. start_turn checks the text, the chat's state and the key.
        const Json* intro = body.find("intro");
        if (intro && !intro->is_bool() && !intro->is_null()) {
            return send_error(res, 400, "Say whether this is the introduction (true or false).", "bad_request");
        }
        WorkPlan plan;
        std::string problem;
        if (!parse_work_request(body, minute_ms_, plan, problem)) return send_error(res, 400, problem, "bad_request");
        const TurnOptions options = turn_options();
        Turn turn;
        try {
            turn = start_turn(store_, active_, [this] { return get_key(); },
                              [this](const std::string& tag) { return check_local_model(tag); }, assets_.lightning,
                              chat_id, body, options);
        } catch (const TurnError& e) {
            return send_error(res, e.status, e.message, e.code);
        }
        const Streamer streamer = streamer_for(turn, chat_id);
        // Run even if the page has already gone, so the turn is saved and the chat freed.
        res.start_stream("application/x-ndjson; charset=utf-8");
        run_turn(store_, active_, streamer, turn, options,
                 [&](const Json& event) { return res.write(event.dump() + "\n"); });
        return;
    }
    if (action == "update") {
        Json patch = Json::object();
        if (const Json* v = body.find("title")) {
            if (!v->is_string()) return send_error(res, 400, "The title must be text.", "bad_request");
            std::string title = utf8_prefix(collapse_spaces(v->str()), 120);
            patch.set("title", title.empty() ? std::string(kNewChatTitle) : title);
        }
        if (const Json* v = body.find("model")) {
            if (!config::is_any_model(v->str())) return send_error(res, 400, "Unknown model.", "bad_request");
            patch.set("model", *v);
        }
        return send_json(res, 200, store_.mutate_chat(chat_id, [&](Json& chat) {
            for (const std::string& key : patch.keys()) chat.set(key, patch.at(key));
        }));
    }
    if (action == "todos") {
        TodoList list;
        std::string problem;
        if (!todos_from_page(body.at("todos"), list, problem)) return send_error(res, 400, problem, "bad_request");
        if (active_.contains(chat_id)) {
            return send_error(res, 409, "The bot is writing. Change the list when it is done.", "busy");
        }
        Json saved = store_.mutate_chat(chat_id, [&](Json& chat) { chat.set("todos", todos_to_json(list)); });
        Json reply = Json::object();
        reply.set("todos", saved.at("todos"));
        return send_json(res, 200, reply);
    }
    if (action == "rate") {
        // A thumb on the reply a job ended with, kept with that reply. "" takes it back. Only a bot's own reply can be rated.
        const std::string message_id = body.get_str("message");
        const Json* rating = body.find("rating");
        const bool known = rating && rating->is_string() &&
                           (rating->str().empty() || rating->str() == "up" || rating->str() == "down");
        if (message_id.empty() || !known) {
            return send_error(res, 400, "Say which reply, and how it went: \"up\", \"down\", or \"\" to take it back.",
                              "bad_request");
        }
        std::string found;  // "" when there is no such reply, "other" for one that is not a bot's, else "ok"
        store_.mutate_chat(chat_id, [&](Json& chat) {
            const Json* list = chat.find("messages");
            if (!list) return;
            for (Json& item : chat.find("messages")->items()) {
                if (item.get_str("id") != message_id) continue;
                if (item.get_str("role") != "assistant" || item.at("hidden").boolean()) {
                    found = "other";
                    return;
                }
                if (rating->str().empty()) {
                    item.erase("rating");
                } else {
                    item.set("rating", rating->str());
                }
                found = "ok";
                return;
            }
        });
        if (found.empty()) return send_error(res, 404, "That reply is not in this chat.", "not_found");
        if (found != "ok") return send_error(res, 400, "Only a bot's reply can be rated.", "bad_request");
        Json reply = Json::object();
        reply.set("message", message_id);
        reply.set("rating", rating->str());
        return send_json(res, 200, reply);
    }
    if (action == "delete") {
        active_.cancel(chat_id);
        store_.delete_chat(chat_id);
        return send_json(res, 200, ok_json(true));
    }
    if (action == "stop") return send_json(res, 200, ok_json(active_.cancel(chat_id)));
    not_found(res);
}

}  // namespace aether
