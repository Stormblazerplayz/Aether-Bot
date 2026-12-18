#include "app.h"

#include <algorithm>
#include <ctime>
#include <stdexcept>
#include <thread>

#include "brief.h"
#include "claude_cli.h"
#include "claude_plan.h"
#include "computer.h"
#include "computer_mcp.h"
#include "config.h"
#include "local_engine.h"
#include <chrono>

#include "messages.h"
#include "pc.h"
#include "status.h"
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
    return parse_item_route(path, "/api/chats/", {"update", "delete", "stop", "messages", "hello", "voice", "note"}, id, action);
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
      tools_(std::make_shared<ToolBox>(data_dir)),
      connectors_(data_dir),
      vault_(data_dir / "api-key.bin"),
      upstream_(std::move(upstream)),
      assets_(std::move(assets)),
      token_(new_token()) {
    upstream_.set_tools(tools_);
    tools_->set_agent([this](const Json& args) { return agent_tool(args); });
    tools_->set_notify([this](const Json& args) { return notify_tool(args); });
    {
        std::string saved;
        Json j;
        if (read_file(store_.root() / "notify.json", saved) && Json::parse(saved, j)) notify_settings_ = notify::settings_from_json(j);
    }
    set_context_note([this] { return notify_live_note(); });
    computer_ = std::make_shared<ComputerUse>(data_dir, make_windows_backend());
    {
        std::shared_ptr<ComputerUse> cu = computer_;
        tools_->set_computer([cu](const std::string& action, const Json& input) { return cu->run(action, input); },
                             [cu] { cu->begin_task(); }, [cu] { cu->end_task(); });
    }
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
    // Ollama's models are asked for only by the real app. The test stand-in sees only the models it
    // sets up, and a slow or busy Ollama must not hold up the first page either.
    if (env_var(L"AETHER_API_BASE").empty()) {
        std::string error;
        if (auto names = ollama_list(error)) {
            std::vector<LocalModel> more = ollama_entries(*names);
            list.insert(list.end(), more.begin(), more.end());
        }
    }
    local_list_ = list;
    local_at_ = now;
    local_fresh_ = true;
    return list;
}

std::optional<UpstreamError> App::route_local(const Json& body, const std::function<bool(const std::string&)>& on_text,
                                              const std::function<bool()>& cancelled, Usage& usage) {
    const std::string id = body.get_str("model");
    // A voice session names the only tools it may use; local models get none then (they cannot be held to a list).
    const Json* only = body.find("aetherToolsOnly");
    const auto allowed = [&](const std::string& name) {
        if (!only) return true;
        for (const Json& n : only->items()) {
            if (n.is_string() && n.str() == name) return true;
        }
        return false;
    };
    if (config::is_plan_model_id(id)) {
        std::vector<std::string> on;
        bool files = false;
        for (const ToolSpec& t : tools_->enabled_tools()) {
            if (!allowed(t.name)) continue;
            on.push_back(t.name);
            files = files || t.name == "list_files" || t.name == "read_file" || t.name == "write_file" ||
                    t.name == "run_command";
        }
        // Computer use through the plan: Claude Code gets the computer as a tool of a tiny MCP server on a secret
        // loopback path, so the same gate (asks, Stop, 40 actions) applies. Only to a reply the person asked for.
        const bool wants_computer = allowed("computer") && !body.find("aetherNoComputer") && tools_->enabled("computer") &&
                                    computer_->available();
        // The notifications tool reaches a plan run the same way: it is a second tool of that small server.
        const bool wants_notify = allowed("notifications") && tools_->enabled("notifications");
        std::string token;
        if (wants_computer || wants_notify) {
            std::lock_guard<std::mutex> g(mcp_lock_);
            if (mcp_token_.empty()) {
                mcp_token_ = token = new_token();  // one plan run at a time may use the server
                mcp_with_computer_ = wants_computer;
                mcp_with_notify_ = wants_notify;
            }
        }
        struct Scope {
            App* app;
            bool on;
            bool computer;
            ~Scope() {
                if (!on) return;
                {
                    std::lock_guard<std::mutex> g(app->mcp_lock_);
                    app->mcp_token_.clear();
                }
                if (computer) app->tools_->end_reply();
            }
        } scope{this, !token.empty(), !token.empty() && wants_computer};
        Json request = body;
        std::string mcp_config;
        std::vector<std::string> mcp_tools;
        if (!token.empty()) {
            if (wants_computer) {
                tools_->begin_reply();
                cu_add_system_note(request);
                mcp_tools.push_back(kComputerMcpTool);
            }
            if (wants_notify) mcp_tools.push_back(kNotificationsMcpTool);
            mcp_config = computer_mcp_config(url() + "mcp/computer/" + token);
        }
        request.erase("aetherNoComputer");
        return claude_plan_stream(id, request, store_.root() / "claude-plan", on_text, cancelled, usage,
                                  claude_plan::plan_tools(on), files ? tools_->work_folder() : std::filesystem::path(),
                                  mcp_config, mcp_tools);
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
        if (found->unreadable_type == kUnsupportedArch) {
            return UpstreamError{"local", "Aether's engine cannot run this kind of model yet. Pick another model in "
                                          "the list, or load it in Ollama."};
        }
        return UpstreamError{"local", "This model uses a number format Aether cannot read yet. Pick another model in the list."};
    }
    if (!found->ollama_name.empty()) {
        return ollama_stream(found->ollama_name, body, on_text, cancelled, usage, only ? nullptr : tools_.get());
    }

    std::shared_ptr<LocalEngine> engine;
    const int budget = memory_budget_mb();
    {
        std::lock_guard<std::mutex> guard(engine_lock_);
        if (!engine_ || engine_id_ != id || engine_budget_ != budget) {
            // Only one model is kept: the old one is let go before the new one is read.
            engine_.reset();
            auto fresh = std::make_shared<LocalEngine>();
            std::string path = narrow((std::filesystem::u8path(found->folder) / std::filesystem::u8path(found->file)).wstring());
            std::string error;
            if (!fresh->load(path, false, error, budget)) {
                return UpstreamError{"local", "This model could not be opened: " + error};
            }
            engine_ = fresh;
            engine_id_ = id;
            engine_budget_ = budget;
        }
        engine = engine_;
    }
    const std::vector<LocalEngine::AgentTool> tools = only ? std::vector<LocalEngine::AgentTool>{} : tide_tools();
    return engine->stream(body, on_text, cancelled, usage, &tools);
}

std::vector<LocalEngine::AgentTool> App::tide_tools() {
    std::vector<LocalEngine::AgentTool> out;
    for (const ToolSpec& spec : tools_->enabled_tools()) {
        LocalEngine::AgentTool t;
        t.name = spec.name;
        t.definition = tide_tool_json(spec);
        std::shared_ptr<ToolBox> box = tools_;
        const std::string name = spec.name;
        t.run = [box, name](const Json& args, std::string& error) -> std::optional<std::string> {
            ToolResult r = box->run(name, args);
            if (r.ok) return r.text;
            error = r.text;
            return std::nullopt;
        };
        t.note = [name](const Json& args) { return ToolBox::note(name, args); };
        out.push_back(std::move(t));
    }
    return out;
}

// The memory budgets Settings offers, in MB. 0 is no cap.
static bool allowed_budget(long long mb) {
    return mb == 0 || mb == 2048 || mb == 4096 || mb == 8192 || mb == 12288 || mb == 16384 || mb == 24576 || mb == 32768;
}

int App::memory_budget_mb() {
    std::lock_guard<std::mutex> guard(settings_lock_);
    std::string text;
    Json j;
    if (read_file(store_.root() / "settings.json", text) && Json::parse(text, j) && j.is_object()) {
        long long mb = j.at("memoryBudgetMb").integer(config::kLocalMemoryBudgetMb);
        if (allowed_budget(mb)) return static_cast<int>(mb);
    }
    return config::kLocalMemoryBudgetMb;
}

Json App::settings_json() {
    Json out = Json::object();
    out.set("memoryBudgetMb", static_cast<long long>(memory_budget_mb()));
    out.set("defaultMemoryBudgetMb", static_cast<long long>(config::kLocalMemoryBudgetMb));
    Json brief_fields = brief::to_json(brief_settings());
    brief_fields.erase("lastDate");  // the page does not need it
    out.set("morningBrief", std::move(brief_fields));
    out.set("profile", saved_profile(store_.root() / "settings.json"));
    return out;
}

void App::update_settings(HttpResponse& res, const Json& body) {
    if (const Json* v = body.find("memoryBudgetMb")) {
        if (!v->is_number() || !allowed_budget(v->integer(-1))) {
            return send_error(res, 400, "Pick one of the memory sizes in the list.", "bad_request");
        }
        std::lock_guard<std::mutex> guard(settings_lock_);
        std::string text;
        Json j;
        if (!read_file(store_.root() / "settings.json", text) || !Json::parse(text, j) || !j.is_object()) j = Json::object();
        j.set("memoryBudgetMb", v->integer());
        try {
            write_file_atomic(store_.root() / "settings.json", j.dump());
        } catch (const std::exception&) {
            return send_error(res, 500, "The setting could not be saved on this PC.", "storage");
        }
    }
    if (const Json* v = body.find("profile")) {
        Json clean;
        std::string error;
        if (!clean_profile(*v, clean, error)) return send_error(res, 400, error, "bad_request");
        std::lock_guard<std::mutex> guard(settings_lock_);
        std::string text;
        Json j;
        if (!read_file(store_.root() / "settings.json", text) || !Json::parse(text, j) || !j.is_object()) j = Json::object();
        j.set("profile", std::move(clean));
        try {
            write_file_atomic(store_.root() / "settings.json", j.dump());
        } catch (const std::exception&) {
            return send_error(res, 500, "The setting could not be saved on this PC.", "storage");
        }
    }
    if (const Json* v = body.find("morningBrief")) {
        if (!v->is_object()) return send_error(res, 400, "The morning brief setting is not right.", "bad_request");
        brief::Settings next = brief_settings();  // keeps lastDate
        if (const Json* e = v->find("enabled")) {
            if (!e->is_bool()) return send_error(res, 400, "Turn the morning brief on or off.", "bad_request");
            next.enabled = e->boolean();
        }
        if (const Json* h = v->find("hour")) {
            if (!h->is_number() || h->integer(-1) < 0 || h->integer(-1) > 23) {
                return send_error(res, 400, "The hour must be 0 to 23.", "bad_request");
            }
            next.hour = static_cast<int>(h->integer());
        }
        if (const Json* m = v->find("minute")) {
            if (!m->is_number() || m->integer(-1) < 0 || m->integer(-1) > 59) {
                return send_error(res, 400, "The minute must be 0 to 59.", "bad_request");
            }
            next.minute = static_cast<int>(m->integer());
        }
        std::lock_guard<std::mutex> guard(settings_lock_);
        std::string text;
        Json j;
        if (!read_file(store_.root() / "settings.json", text) || !Json::parse(text, j) || !j.is_object()) j = Json::object();
        j.set("morningBrief", brief::to_json(next));
        try {
            write_file_atomic(store_.root() / "settings.json", j.dump());
        } catch (const std::exception&) {
            return send_error(res, 500, "The setting could not be saved on this PC.", "storage");
        }
    }
    send_json(res, 200, settings_json());
}

brief::Settings App::brief_settings() {
    std::lock_guard<std::mutex> guard(settings_lock_);
    std::string text;
    Json j;
    if (read_file(store_.root() / "settings.json", text) && Json::parse(text, j) && j.is_object()) {
        return brief::from_json(j.at("morningBrief"));
    }
    return brief::Settings();
}

brief::WorkLine App::brief_work_line() {
    std::lock_guard<std::mutex> guard(work_lock_);
    brief::WorkLine line;
    line.present = !work_.goal.empty() && work_.status != "idle";
    line.active = work_.active;
    line.goal = work_.goal;
    line.status = work_.status;
    line.steps = work_.steps;
    return line;
}

brief::ThreadsLine App::brief_threads_line() {
    std::lock_guard<std::mutex> guard(agent_lock_);
    brief::ThreadsLine line;
    for (const agent::Thread& t : agent_board_.threads) {
        if (t.status == "active") ++line.active;
        else if (t.status == "paused") ++line.paused;
        else if (t.status == "done") ++line.done;
        if (line.lines.size() < brief::kMaxThreadLines) {
            line.lines.push_back(t.title + ": " + (t.notes.empty() ? std::string("no steps yet") : t.notes.back()));
        }
    }
    line.needs_you = static_cast<int>(agent_board_.pending.size());
    return line;
}

void App::brief_check() {
    brief::Settings s = brief_settings();
    // Local time, read once for this check.
    const std::time_t t = std::time(nullptr);
    std::tm tm{};
#ifdef _WIN32
    localtime_s(&tm, &t);
#else
    localtime_r(&t, &tm);
#endif
    brief::LocalTime now;
    now.year = tm.tm_year + 1900;
    now.month = tm.tm_mon + 1;
    now.day = tm.tm_mday;
    now.hour = tm.tm_hour;
    now.minute = tm.tm_min;
    now.weekday = tm.tm_wday;

    {
        std::lock_guard<std::mutex> guard(brief_lock_);
        if (brief_day_ == brief::day_key(now)) return;  // already written today in this run
    }
    if (!brief::due(s, now)) return;

    const std::string text = brief::compose(now, brief_work_line(), brief_threads_line());
    try {
        store_.main_chat();  // makes sure the main chat exists
        store_.mutate_chat(config::kMainChatId, [&](Json& c) {
            Json m = Json::object();
            m.set("id", new_id());
            m.set("role", "assistant");
            m.set("text", text);
            m.set("ts", now_iso());
            c.find("messages")->push(std::move(m));
        });
    } catch (const std::exception&) {
        return;  // not written; the next check tries again
    }

    {
        std::lock_guard<std::mutex> guard(brief_lock_);
        brief_day_ = brief::day_key(now);
    }
    // Remember the day in settings.json too, so a restart the same day does not write it twice.
    std::lock_guard<std::mutex> guard(settings_lock_);
    std::string saved;
    Json j;
    if (!read_file(store_.root() / "settings.json", saved) || !Json::parse(saved, j) || !j.is_object()) j = Json::object();
    brief::Settings next = brief::from_json(j.at("morningBrief"));
    next.last_date = brief::day_key(now);
    j.set("morningBrief", brief::to_json(next));
    try {
        write_file_atomic(store_.root() / "settings.json", j.dump());
    } catch (const std::exception&) {
        // The brief is already in the chat; the in-memory day still stops a second one this run.
    }
}

// Nimbus reads status.json. This loop keeps it current: busy while any reply streams, and the main chat's title.
// The file is rewritten only on change, or every 5 seconds (see write_status).
void App::status_loop() {
    StatusWriter writer;
    std::unique_lock<std::mutex> guard(status_lock_);
    while (!status_quit_) {
        guard.unlock();
        publish_status(writer);
        guard.lock();
        status_wake_.wait_for(guard, std::chrono::seconds(1), [this] { return status_quit_ || status_kick_; });
        status_kick_ = false;
    }
}

void App::publish_status(StatusWriter& writer) {
    try {
        // While a reply streams, the title is the one from before it started: reading the chat could wait on the
        // store, and the busy flag must reach the file on time.
        const bool busy = active_.size() > 0;
        if (!busy) status_title_ = store_.main_chat().get_str("title");
        const uint64_t now = static_cast<uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                                       std::chrono::system_clock::now().time_since_epoch()).count());
        write_status(store_.root() / "status.json", busy, status_title_, now, writer);
    } catch (const std::exception&) {
        // A status file that cannot be written must not break Aether.
    }
}

void App::wake_status() {
    {
        std::lock_guard<std::mutex> guard(status_lock_);
        status_kick_ = true;
    }
    status_wake_.notify_all();
}

void App::stop_status() {
    {
        std::lock_guard<std::mutex> guard(status_lock_);
        status_quit_ = true;
    }
    status_wake_.notify_all();
    if (status_thread_.joinable()) status_thread_.join();
}

void App::brief_loop() {
    std::unique_lock<std::mutex> guard(brief_lock_);
    while (!brief_quit_) {
        guard.unlock();
        try {
            brief_check();
        } catch (const std::exception&) {
            // Never let a bad check end the loop; the next check runs in 30 seconds.
        }
        guard.lock();
        brief_wake_.wait_for(guard, std::chrono::seconds(30), [this] { return brief_quit_; });
    }
}

namespace {

long long now_ms() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
        .count();
}

// Errors that waiting cannot fix: work stops at once and says why.
bool fatal_work_error(const std::string& kind) {
    return kind == "auth" || kind == "forbidden" || kind == "model" || kind == "no_key" || kind == "local" ||
           kind == "bad_request" || kind == "key_unreadable";
}

}  // namespace

App::~App() {
    set_context_note(nullptr);
    {
        std::lock_guard<std::mutex> guard(notify_lock_);
        notify_quit_ = true;
    }
    notify_wake_.notify_all();
    if (notify_thread_.joinable()) notify_thread_.join();
    {
        std::lock_guard<std::mutex> guard(agent_lock_);
        agent_quit_ = true;
    }
    agent_wake_.notify_all();
    active_.cancel_all();  // a step in the middle of a reply stops now
    if (agent_thread_.joinable()) agent_thread_.join();
    {
        std::lock_guard<std::mutex> guard(brief_lock_);
        brief_quit_ = true;
    }
    brief_wake_.notify_all();
    if (brief_thread_.joinable()) brief_thread_.join();
    {
        std::lock_guard<std::mutex> guard(work_lock_);
        work_quit_ = true;
    }
    work_wake_.notify_all();
    active_.cancel_all();
    if (work_thread_.joinable()) work_thread_.join();
    stop_status();
    ears_.stop();
    std::vector<std::thread> threads;
    {
        std::lock_guard<std::mutex> guard(hear_lock_);
        hear_state_ = "idle";  // a write-down still running drops its words
        threads.swap(hear_retired_);
        if (hear_thread_.joinable()) threads.push_back(std::move(hear_thread_));
    }
    for (std::thread& t : threads) t.join();
}

std::string App::ears_model(std::string& error) {
    auto names = ollama_list(error);
    if (!names) {
        error = "Aether hears with LFM3 Omni in Ollama, and Ollama is not running. Start Ollama, then try again.";
        return {};
    }
    std::string model = hearing::pick_ears_model(*names);
    if (model.empty()) error = "Aether hears with LFM3 Omni, and Ollama does not have it yet. Run: ollama pull lfm3-omni";
    return model;
}

Json App::hear_json() {
    std::lock_guard<std::mutex> guard(hear_lock_);
    hearing::ClipStatus st = ears_.status();
    // A recording that ended by itself (the speaker stopped, or the minute ran out) is written down now.
    if (hear_state_ == "recording" && !st.recording) hear_finish_locked(true);
    Json j = Json::object();
    j.set("state", hear_state_);
    j.set("id", hear_id_);
    j.set("source", hear_source_);
    j.set("seconds", hear_state_ == "recording" ? st.seconds : hear_seconds_);
    j.set("level", hear_state_ == "recording" ? static_cast<double>(st.level) : 0.0);
    j.set("heardSpeech", st.heard_speech);
    j.set("text", hear_text_);
    j.set("error", hear_error_);
    j.set("model", hear_model_);
    j.set("monitor", hear_monitor_);
    j.set("maxSeconds", static_cast<long long>(hearing::kMaxSeconds));
    return j;
}

void App::hear_start(HttpResponse& res, const Json& body) {
    const std::string source = body.get_str("source").empty() ? "mic" : body.get_str("source");
    if (source != "mic" && source != "system") return send_error(res, 400, "Choose the microphone or this PC's sound.", "bad_request");
    const bool monitor = body.at("monitor").boolean(false);
    const bool auto_stop = !monitor && body.at("auto").boolean(false);
    {
        std::lock_guard<std::mutex> guard(hear_lock_);
        if (hear_state_ == "recording" || hear_state_ == "transcribing") {
            return send_error(res, 409, "Aether is already listening.", "busy");
        }
    }
    std::string error;
    std::string model = monitor ? std::string("monitor") : ears_model(error);  // asked outside the lock: Ollama may take a moment
    if (model.empty()) return send_error(res, 412, error, "no_ears");
    {
        std::lock_guard<std::mutex> guard(hear_lock_);
        if (hear_state_ == "recording" || hear_state_ == "transcribing") {
            return send_error(res, 409, "Aether is already listening.", "busy");
        }
        if (!ears_.start(source, auto_stop, error)) return send_error(res, 503, error, "no_sound");
        hear_state_ = "recording";
        hear_monitor_ = monitor;
        hear_source_ = source;
        hear_model_ = model;
        hear_text_.clear();
        hear_error_.clear();
        hear_seconds_ = 0.0;
        ++hear_id_;
    }
    send_json(res, 200, hear_json());
}

void App::hear_finish_locked(bool keep) {
    if (hear_monitor_) keep = false;  // a level-only recording (Aether is speaking) is thrown away, never written down
    std::vector<int16_t> clip = ears_.stop();
    hear_seconds_ = static_cast<double>(clip.size()) / hearing::kRate;
    if (!keep) {
        hear_state_ = "idle";
        return;
    }
    // Too short or too quiet to hold words: no need to ask the model.
    if (clip.size() < static_cast<size_t>(hearing::kRate * 3 / 10) || hearing::rms(clip.data(), clip.size()) < 0.003f) {
        hear_state_ = "done";
        hear_text_.clear();
        return;
    }
    hear_state_ = "transcribing";
    // An earlier write-down may still be finishing (one that was cancelled): it is kept, not waited for here.
    if (hear_thread_.joinable()) {
        if (hear_done_ && hear_done_->load()) hear_thread_.join();  // finished: returns at once
        else hear_retired_.push_back(std::move(hear_thread_));
    }
    auto done = std::make_shared<std::atomic<bool>>(false);
    hear_done_ = done;
    const long long id = hear_id_;
    const std::string model = hear_model_;
    hear_thread_ = std::thread([this, id, model, done, clip = std::move(clip)]() mutable {
        struct MarkDone {
            std::shared_ptr<std::atomic<bool>> flag;
            ~MarkDone() { flag->store(true); }  // after the lock below is released
        } mark{done};
        std::string error;
        std::string wav = hearing::wav_bytes(clip);
        clip.clear();
        clip.shrink_to_fit();
        auto words = ollama_transcribe(model, wav, error);
        std::lock_guard<std::mutex> guard(hear_lock_);
        if (hear_id_ != id || hear_state_ != "transcribing") return;  // cancelled meanwhile
        if (words) {
            hear_state_ = "done";
            hear_text_ = *words;
        } else {
            hear_state_ = "error";
            hear_error_ = error;
        }
    });
}

void App::hear_stop(HttpResponse& res, bool keep) {
    {
        std::lock_guard<std::mutex> guard(hear_lock_);
        if (hear_state_ == "recording") {
            hear_finish_locked(keep);
        } else if (!keep && hear_state_ == "transcribing") {
            hear_state_ = "idle";  // the words that come back are dropped
        }
    }
    send_json(res, 200, hear_json());
}

void App::work_save_locked() {
    try {
        write_file_atomic(store_.root() / "work.json", work::to_json(work_).dump());
    } catch (const std::exception&) {
        // The loop goes on; the next step tries to save again.
    }
}

void App::work_end_locked(const std::string& status, const std::string& reason) {
    work_.active = false;
    work_.status = status;
    work_.reason = reason;
    work_save_locked();
    work_wake_.notify_all();
}

void App::work_launch_locked() {
    if (work_thread_running_) return;
    if (work_thread_.joinable()) work_thread_.join();  // an earlier loop that has already ended
    work_thread_running_ = true;
    work_thread_ = std::thread([this] { work_loop(); });
}

bool App::work_wait(long long ms) {
    std::unique_lock<std::mutex> guard(work_lock_);
    const long long epoch = work_epoch_;
    work_wake_.wait_for(guard, std::chrono::milliseconds(ms),
                        [&] { return work_quit_ || !work_.active || work_epoch_ != epoch; });
    return !work_quit_ && work_.active && work_epoch_ == epoch;
}

Json App::work_json() {
    std::lock_guard<std::mutex> guard(work_lock_);
    Json j = work::to_json(work_);
    j.erase("recent");
    const long long now = now_ms();
    j.set("now", now);
    j.set("timeLeftMs", work::time_left_ms(work_, now));
    j.set("inStep", work_in_step_);
    j.set("live", work_in_step_ ? work_live_ : std::string());
    return j;
}

void App::work_start(HttpResponse& res, const Json& body) {
    std::string goal = trim(body.get_str("goal"));
    if (goal.empty()) return send_error(res, 400, "Say what Aether should work on.", "bad_request");
    if (utf8_count(goal) > work::kMaxGoalChars) {
        return send_error(res, 400, "Keep the goal under " + std::to_string(work::kMaxGoalChars) + " characters.", "too_large");
    }
    // minutes: 0 means until stopped. seconds is for short test runs.
    long long minutes = body.at("minutes").integer(0);
    long long seconds = body.at("seconds").integer(0);
    if (minutes < 0 || minutes > work::kMaxMinutes || seconds < 0 || seconds > 3600) {
        return send_error(res, 400, "Pick a time from the list.", "bad_request");
    }
    Json chat;
    try {
        chat = store_.main_chat();
    } catch (const std::exception&) {
        return send_error(res, 500, "The chat could not be opened on this PC.", "storage");
    }
    std::string model = chat.get_str("model");
    if (!config::is_model(model)) return send_error(res, 400, "Pick a model first.", "no_model");
    if (!config::is_local_model_id(model) && !config::is_plan_model_id(model)) {
        try {
            if (!get_key()) return send_error(res, 412, "Add your API key in Settings first.", "no_key");
        } catch (const std::exception&) {
            return send_error(res, 500, "The saved key could not be read on this PC. Save it again.", "key_unreadable");
        }
    }
    {
        std::lock_guard<std::mutex> guard(work_lock_);
        if (work_.active) return send_error(res, 409, "Aether is already working. Stop it first.", "busy");
        const long long now = now_ms();
        work::State fresh;
        fresh.active = true;
        fresh.status = "working";
        fresh.goal = goal;
        fresh.model = model;
        fresh.started_ms = now;
        const long long span = seconds > 0 ? seconds * 1000 : minutes * 60000;
        fresh.ends_ms = span > 0 ? now + span : 0;
        work_ = fresh;
        ++work_epoch_;
        work_save_locked();
        work_launch_locked();
    }
    send_json(res, 200, work_json());
}

void App::work_stop(HttpResponse& res) {
    bool in_step = false;
    {
        std::lock_guard<std::mutex> guard(work_lock_);
        if (work_.active) {
            in_step = work_in_step_;
            work_end_locked("stopped", "Stopped by you.");
        }
    }
    // The step being written stops now too; what it wrote so far is kept, marked Stopped.
    if (in_step) active_.cancel(config::kMainChatId);
    send_json(res, 200, work_json());
}

void App::work_say(HttpResponse& res, const Json& body) {
    std::string text = trim(body.get_str("text"));
    if (text.empty()) return send_error(res, 400, "Type a message first.", "bad_request");
    if (utf8_count(text) > config::kMaxTextChars) return send_error(res, 413, "That message is too long.", "too_large");
    {
        std::lock_guard<std::mutex> guard(work_lock_);
        if (!work_.active) return send_error(res, 409, "Aether is not working right now. Send it as a normal message.", "not_working");
        if (work_.queued.size() >= work::kMaxQueued) {
            return send_error(res, 429, "Aether has " + std::to_string(work::kMaxQueued) + " messages waiting already.", "busy");
        }
        work_.queued.push_back(text);
        work_save_locked();
    }
    send_json(res, 200, work_json());
}

void App::work_extend(HttpResponse& res, const Json& body) {
    long long minutes = body.at("minutes").integer(-1);
    if (minutes < 0 || minutes > work::kMaxMinutes) return send_error(res, 400, "Pick a time from the list.", "bad_request");
    {
        std::lock_guard<std::mutex> guard(work_lock_);
        if (!work_.active) return send_error(res, 409, "Aether is not working right now.", "not_working");
        // 0 lifts the timer: work goes on until Stop. Otherwise the time is added to what is left.
        if (minutes == 0) work_.ends_ms = 0;
        else work_.ends_ms = std::max(work_.ends_ms, now_ms()) + minutes * 60000;
        work_save_locked();
    }
    work_wake_.notify_all();
    send_json(res, 200, work_json());
}

void App::work_loop() {
    long long epoch;
    {
        std::lock_guard<std::mutex> guard(work_lock_);
        epoch = work_epoch_;
    }
    for (;;) {
        // 1. Still working? Time left? Messages the user sent meanwhile go into the chat first.
        std::vector<std::string> queued;
        {
            std::lock_guard<std::mutex> guard(work_lock_);
            if (work_quit_ || !work_.active || work_epoch_ != epoch) break;
            if (work::time_is_up(work_, now_ms())) {
                work_end_locked("finished", "Time is up.");
                break;
            }
            queued = work_.queued;
        }
        if (!queued.empty()) {
            try {
                store_.mutate_chat(config::kMainChatId, [&](Json& c) {
                    for (const std::string& text : queued) {
                        Json m = Json::object();
                        m.set("id", new_id());
                        m.set("role", "user");
                        m.set("text", text);
                        m.set("attachments", Json::array());
                        m.set("ts", now_iso());
                        c.find("messages")->push(std::move(m));
                    }
                });
                std::lock_guard<std::mutex> guard(work_lock_);
                work_.queued.erase(work_.queued.begin(),
                                   work_.queued.begin() + static_cast<long>(std::min(queued.size(), work_.queued.size())));
                work_save_locked();
            } catch (const std::exception&) {
                // Kept in the queue; tried again before the next step.
            }
        }

        // 2. Ask for one step.
        std::vector<std::string> tool_names;
        for (const ToolSpec& t : tools_->enabled_tools()) tool_names.push_back(t.name);
        std::string prompt;
        {
            std::lock_guard<std::mutex> guard(work_lock_);
            prompt = work::step_prompt(work_, now_ms(), tool_names);
        }
        Json body = Json::object();
        body.set("text", prompt);
        Turn turn;
        try {
            store_.main_chat();
            turn = start_turn(store_, active_, [this] { return get_key(); }, assets_.lightning, config::kMainChatId,
                              body, true);
        } catch (const TurnError& e) {
            if (e.code == "busy") {  // the user's own message is being answered: wait for it
                if (!work_wait(1000)) break;
                continue;
            }
            std::lock_guard<std::mutex> guard(work_lock_);
            if (work_epoch_ == epoch && work_.active) work_end_locked("failed", e.message);
            break;
        } catch (const std::exception&) {
            std::lock_guard<std::mutex> guard(work_lock_);
            if (work_epoch_ == epoch && work_.active) work_end_locked("failed", "The chat could not be opened on this PC.");
            break;
        }
        {
            std::lock_guard<std::mutex> guard(work_lock_);
            work_in_step_ = true;
            work_live_.clear();
            if (!work_.active || work_quit_ || work_epoch_ != epoch) turn.cancel->store(true);  // stopped meanwhile
        }
        // The timer also ends a step while the model is silent (thinking, loading, or stuck),
        // when no piece arrives to check it on: run_turn notices the cancel within 50 ms.
        bool step_over = false;
        struct StepEnd {  // ends the watchdog even if run_turn throws
            App* app;
            bool& over;
            std::thread& thread;
            ~StepEnd() {
                {
                    std::lock_guard<std::mutex> guard(app->work_lock_);
                    over = true;
                }
                app->work_wake_.notify_all();
                if (thread.joinable()) thread.join();
                app->wake_status();
            }
        };
        std::thread watchdog([&] {
            std::unique_lock<std::mutex> guard(work_lock_);
            while (!step_over) {
                if (work::time_is_up(work_, now_ms())) {
                    turn.cancel->store(true);
                    return;
                }
                work_wake_.wait_for(guard, std::chrono::milliseconds(200));
            }
        });
        std::string final_type, error_kind, error_message;
        {
            StepEnd step_end{this, step_over, watchdog};  // in place: a moved copy would end the watchdog at once
            wake_status();
            run_turn(store_, active_, upstream_, turn, [&](const Json& event) {
                const std::string t = event.get_str("t");
                if (t == "delta") {
                    std::lock_guard<std::mutex> guard(work_lock_);
                    if (work_live_.size() < 2 * 1024 * 1024) work_live_ += event.get_str("text");
                    // The timer ends the run on time: a long step is cut, not waited for.
                    if (work::time_is_up(work_, now_ms())) turn.cancel->store(true);
                } else if (t == "done" || t == "stopped" || t == "error") {
                    final_type = t;
                    error_kind = event.get_str("kind");
                    error_message = event.get_str("message");
                }
                return true;
            });
        }  // the watchdog has stopped before the step's result is read

        // 3. What came of it.
        bool keep_going = true;
        long long wait = 1500;
        {
            std::lock_guard<std::mutex> guard(work_lock_);
            const std::string reply = work_live_;
            work_in_step_ = false;
            work_live_.clear();
            if (work_quit_ || !work_.active || work_epoch_ != epoch) {
                keep_going = false;
            } else if (final_type == "done") {
                work::Progress p = work::record_step(work_, reply, now_ms());
                (void)p;
                if (work_.stalls >= work::kStallsBeforeStop) {
                    work_end_locked("stuck", "The last " + std::to_string(work_.stalls) +
                                                 " steps made no progress, so Aether stopped. Give it a new goal or more detail.");
                    keep_going = false;
                } else {
                    work_save_locked();
                }
            } else if (final_type == "error") {
                work_.errors += 1;
                if (fatal_work_error(error_kind)) {
                    work_end_locked("failed", error_message.empty() ? "The model could not answer." : error_message);
                    keep_going = false;
                } else if (work_.errors >= work::kErrorsBeforeStop) {
                    work_end_locked("failed", "The last " + std::to_string(work_.errors) + " steps failed: " + error_message);
                    keep_going = false;
                } else {
                    wait = work::retry_delay_ms(work_.errors);
                    work_save_locked();
                }
            }
            // "stopped" while still active: the chat was cleared or the reply was cut; the next step goes on.
        }
        if (!keep_going || !work_wait(wait)) break;
    }
    std::lock_guard<std::mutex> guard(work_lock_);
    work_in_step_ = false;
    work_thread_running_ = false;
}

bool App::start(std::string& error) {
    if (!server_.start([this](const HttpRequest& req, HttpResponse& res) { handle(req, res); }, config::kMaxJsonBytes,
                       error)) {
        return false;
    }
    if (!status_thread_.joinable()) status_thread_ = std::thread([this] { status_loop(); });
    // Requests are only accepted for these two names. Set before the first request can arrive
    // from a page, since no page knows the port yet.
    std::string port = std::to_string(server_.port());
    hosts_ = {"127.0.0.1:" + port, "localhost:" + port};
    origins_ = {"http://127.0.0.1:" + port, "http://localhost:" + port};

    // The morning brief: one loop thread, which does nothing until the time comes.
    {
        std::lock_guard<std::mutex> guard(brief_lock_);
        brief_quit_ = false;
    }
    brief_thread_ = std::thread([this] { brief_loop(); });
    {
        std::lock_guard<std::mutex> guard(notify_lock_);
        notify_quit_ = false;
    }
    if (!notify_thread_.joinable()) notify_thread_ = std::thread([this] { notify_loop(); });

    // The agent loop: loads agent.json, then every 5 seconds finds the threads due for a step. (Running the steps with a
    // model is the next piece; until then the due list is only shown, never acted on.)
    {
        std::string saved;
        Json j;
        std::lock_guard<std::mutex> guard(agent_lock_);
        agent_quit_ = false;
        if (read_file(store_.root() / "agent.json", saved) && Json::parse(saved, j)) agent_board_ = agent::from_json(j);
    }
    agent_thread_ = std::thread([this] {
        for (;;) {
            std::vector<std::string> todo;
            {
                std::lock_guard<std::mutex> guard(agent_lock_);
                if (agent_quit_) return;
                agent_due_ = agent::due(agent_board_, static_cast<long long>(now_ms()));
                if (agent_board_.running) todo = agent_due_;  // steps run only while the person has switched them on
            }
            for (const std::string& id : todo) {
                {
                    std::lock_guard<std::mutex> guard(agent_lock_);
                    if (agent_quit_) return;
                }
                agent_run_step(id);
            }
            std::unique_lock<std::mutex> lock(agent_lock_);
            agent_wake_.wait_for(lock, std::chrono::seconds(5), [this] { return agent_quit_; });
        }
    });

    // Work that was going when Aether closed (or crashed) carries on, unless its timer ran out meanwhile.
    std::string saved;
    Json j;
    if (read_file(store_.root() / "work.json", saved) && Json::parse(saved, j)) {
        std::lock_guard<std::mutex> guard(work_lock_);
        const bool was_active = j.at("active").boolean(false);
        work_ = work::on_start_up(work::from_json(j), now_ms());
        if (was_active && !work_.active) work_save_locked();
        if (work_.active) {
            ++work_epoch_;
            work_launch_locked();
        }
    }
    return true;
}

void App::stop() {
    {
        std::lock_guard<std::mutex> guard(work_lock_);
        work_quit_ = true;  // the loop ends, but work stays active so the next start carries on
    }
    work_wake_.notify_all();
    active_.cancel_all();
    server_.stop();
    if (work_thread_.joinable()) work_thread_.join();
    stop_status();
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
                else if (name == "orb.js") res.send(200, "application/javascript; charset=utf-8", assets_.orb_js);
                else not_found(res);
            } else if (path.rfind("/api/", 0) == 0) {
                if (!allowed(req, res, true)) return;
                api_get(req, res);
            } else {
                not_found(res);
            }
        } else if (req.method == "POST") {
            if (path.rfind("/mcp/computer/", 0) == 0) return computer_mcp(req, res);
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

namespace {
// True only on the agent loop's own thread while it runs a step. A thread's step may look at the threads but may not
// start, switch, message or delete any (no thread can spawn more work for itself).
thread_local bool t_in_agent_step = false;
}  // namespace

// The "threads" tool: what the model asks, answered from the board. Asking for permission is not an error.
ToolResult App::agent_tool(const Json& args) {
    const std::string action = args.get_str("action");
    const agent::ModelCheck valid = [](const std::string& m) { return config::is_model(m); };
    const long long now = static_cast<long long>(now_ms());
    std::lock_guard<std::mutex> guard(agent_lock_);
    if (action == "list") {
        std::string out;
        for (const agent::Thread& t : agent_board_.threads) {
            out += t.id + " [" + t.status + ", " + t.model + ", " + std::to_string(t.steps) + " steps] " + t.title + "\n";
        }
        if (out.empty()) out = "There are no threads.";
        if (!agent_board_.pending.empty()) out += std::to_string(agent_board_.pending.size()) + " request(s) are waiting for the user's answer.";
        return {true, out};
    }
    if (t_in_agent_step) return {false, "A thread cannot start, switch, message or delete threads. Ask the user instead."};
    agent::Result r;
    if (action == "create") r = agent::create_thread(agent_board_, args.get_str("goal"), args.get_str("model"), now, valid);
    else if (action == "model") r = agent::set_model(agent_board_, args.get_str("id"), args.get_str("model"), now, valid);
    else if (action == "message") r = agent::message(agent_board_, args.get_str("id"), "aether", args.get_str("text"), now);
    else if (action == "delete") r = agent::remove(agent_board_, args.get_str("id"), now);
    else return {false, "Pick list, create, model, message or delete."};
    if (!r.ok && !r.asked) return {false, r.error};
    try {
        agent_save_locked();
    } catch (const std::exception&) {
        return {false, "The thread list could not be saved on this PC."};
    }
    if (r.asked) return {true, "The user was asked for permission (request " + r.id + "). It is waiting for their answer; do not ask again."};
    return {true, "Done (" + r.id + ")."};
}

Json App::agent_json() {
    std::lock_guard<std::mutex> guard(agent_lock_);
    Json out = agent::to_json(agent_board_);
    Json due = Json::array();
    for (const std::string& id : agent_due_) due.push(id);
    out.set("due", std::move(due));
    out.set("needsYou", static_cast<long long>(agent_board_.pending.size()));  // the only thing that may reach out
    return out;
}

void App::agent_save_locked() {
    write_file_atomic(store_.root() / "agent.json", agent::to_json(agent_board_).dump());
}

// POST /api/agent/<what>: threads (create), model, message, delete, status, permission, resolve.
void App::agent_post(HttpResponse& res, const std::string& path, const Json& body) {
    const agent::ModelCheck valid = [](const std::string& m) { return config::is_model(m); };
    const long long now = static_cast<long long>(now_ms());
    agent::Result r;
    {
        std::lock_guard<std::mutex> guard(agent_lock_);
        const std::string what = path.substr(std::string("/api/agent/").size());
        if (what == "threads") r = agent::create_thread(agent_board_, body.get_str("goal"), body.get_str("model"), now, valid);
        else if (what == "model") r = agent::set_model(agent_board_, body.get_str("id"), body.get_str("model"), now, valid);
        else if (what == "message") r = agent::message(agent_board_, body.get_str("id"), body.get_str("from", "you"), body.get_str("text"), now);
        else if (what == "running") {
            agent::set_running(agent_board_, body.at("on").boolean(false));
            r.ok = true;
        } else if (what == "delete") r = agent::remove(agent_board_, body.get_str("id"), now);
        else if (what == "status") r = agent::set_status(agent_board_, body.get_str("id"), body.get_str("status"), now);
        else if (what == "resolve") r = agent::resolve(agent_board_, body.get_str("id"), body.at("approve").boolean(false), body.at("always").boolean(false), now, valid);
        else if (what == "permission") {
            if (!agent::set_permission(agent_board_, body.get_str("action"), body.get_str("value"))) {
                return send_error(res, 400, "Pick an action and allow or ask.", "bad_request");
            }
            r.ok = true;
        } else {
            return send_error(res, 404, "Not found.", "not_found");
        }
        if (r.ok || r.asked) {
            try {
                agent_save_locked();
            } catch (const std::exception& e) {
                return send_error(res, 500, std::string("The thread list could not be saved: ") + e.what(), "save_failed");
            }
        }
    }
    if (!r.ok && !r.asked) return send_error(res, 400, r.error, "bad_request");
    Json out = agent_json();
    out.set("result", r.id);
    out.set("asked", r.asked);
    send_json(res, 200, out);
}

// One step of one thread: the thread's own saved chat gets a hidden step request, the model answers (with the tools
// that are on), and the board records what came of it. A thread whose chat cannot be used just logs a failed step.
void App::agent_run_step(const std::string& id) {
    struct StepFlag {
        StepFlag() { t_in_agent_step = true; }
        ~StepFlag() { t_in_agent_step = false; }
    } step_flag;
    agent::Thread snapshot;
    {
        std::lock_guard<std::mutex> guard(agent_lock_);
        const agent::Thread* t = agent::find(agent_board_, id);
        if (!t || t->status != "active") return;
        snapshot = *t;
    }
    std::vector<std::string> tool_names;
    for (const ToolSpec& t : tools_->enabled_tools()) tool_names.push_back(t.name);
    const std::string prompt = agent::step_prompt(snapshot, tool_names);
    std::string chat_id = snapshot.chat_id;
    std::string reply, final_type, failure;
    try {
        if (chat_id.empty()) {
            chat_id = store_.create_chat(config::kLightningBotId, snapshot.model).get_str("id");
            std::lock_guard<std::mutex> guard(agent_lock_);
            agent::set_chat_id(agent_board_, id, chat_id);
            agent_save_locked();
        }
        // The thread's model may have been switched since the last step.
        store_.mutate_chat(chat_id, [&](Json& c) { c.set("model", snapshot.model); });
        Json body = Json::object();
        body.set("text", prompt);
        Turn turn = start_turn(store_, active_, [this] { return get_key(); }, assets_.lightning, chat_id, body, true);
        run_turn(store_, active_, upstream_, turn, [&](const Json& event) {
            const std::string t = event.get_str("t");
            if (t == "delta") {
                if (reply.size() < 2 * 1024 * 1024) reply += event.get_str("text");
            } else if (t == "done" || t == "stopped" || t == "error") {
                final_type = t;
                if (t == "error") failure = event.get_str("message");
            }
            return true;
        });
    } catch (const TurnError& e) {
        final_type = "error";
        failure = e.message;
    } catch (const std::exception&) {
        final_type = "error";
        failure = "The thread's chat could not be used.";
    }
    const long long now = static_cast<long long>(now_ms());
    std::lock_guard<std::mutex> guard(agent_lock_);
    if (final_type == "done") {
        agent::record_step(agent_board_, id, work::summary_of(reply), agent::reply_says_done(reply), now);
    } else if (final_type == "stopped") {
        return;  // Aether is closing or the reply was cut: nothing is recorded, the thread is due again soon
    } else {
        agent::record_failure(agent_board_, id, failure.empty() ? "The model did not answer." : failure, now);
    }
    try {
        agent_save_locked();
    } catch (const std::exception&) {
        // Kept in memory; saved with the next change.
    }
}

// Asks the chat's model to introduce Aether. The request is hidden (the chat keeps it for the model, the page never
// shows it). Returns false, with the chat put back to empty, when no model answered.
bool App::live_hello(const std::string& chat_id) {
    bool ok = false;
    try {
        const Json before = store_.get_chat(chat_id);
        if (!before.at("messages").items().empty() || before.at("helloed").truthy()) return false;
        Json body = Json::object();
        body.set("text", hello_prompt(saved_profile(store_.root() / "settings.json")));
        Turn turn = start_turn(store_, active_, [this] { return get_key(); }, assets_.lightning, chat_id, body, true);
        std::string reply, final_type;
        wake_status();
        run_turn(store_, active_, upstream_, turn, [&](const Json& event) {
            const std::string t = event.get_str("t");
            if (t == "delta") {
                if (reply.size() < 64 * 1024) reply += event.get_str("text");
            } else if (t == "done" || t == "stopped" || t == "error") {
                final_type = t;
            }
            return true;
        });
        wake_status();
        ok = final_type == "done" && !trim(reply).empty();
    } catch (const NotFound&) {
        throw;
    } catch (const TurnError&) {
        ok = false;  // no key, a bad request, or the chat is busy: the fixed hello is used instead
    } catch (const std::exception&) {
        ok = false;
    }
    store_.mutate_chat(chat_id, [&](Json& c) {
        if (ok) {
            c.set("helloed", Json(true));
        } else {
            c.find("messages")->items().clear();  // back to empty so the fixed hello can be saved
            c.set("helloed", Json(false));
        }
    });
    return ok;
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
    if (path == "/api/tools") return send_json(res, 200, tools_->settings());
    if (path == "/api/settings") return send_json(res, 200, settings_json());
    if (path == "/api/work") return send_json(res, 200, work_json());
    if (path == "/api/agent") return send_json(res, 200, agent_json());
    if (path == "/api/computer") return send_json(res, 200, computer_->state());
    if (path == "/api/notifications") return send_json(res, 200, notify_json());
    if (path == "/api/hear") return send_json(res, 200, hear_json());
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
    if (path == "/api/tools") {
        try {
            return send_json(res, 200, tools_->update(body));
        } catch (const std::invalid_argument& e) {
            return send_error(res, 400, e.what(), "bad_request");
        }
    }
    if (path == "/api/settings") return update_settings(res, body);
    if (path.rfind("/api/agent/", 0) == 0) return agent_post(res, path, body);
    if (path.rfind("/api/computer/", 0) == 0) return computer_post(res, path, body);
    if (path.rfind("/api/notifications/", 0) == 0) return notify_post(res, path, body);
    if (path == "/api/work/start") return work_start(res, body);
    if (path == "/api/work/stop") return work_stop(res);
    if (path == "/api/work/say") return work_say(res, body);
    if (path == "/api/work/extend") return work_extend(res, body);
    if (path == "/api/hear/start") return hear_start(res, body);
    if (path == "/api/hear/stop") return hear_stop(res, true);
    if (path == "/api/hear/cancel") return hear_stop(res, false);
    if (path == "/api/chats") return create_chat(res, body);
    if (path == "/api/chat/clear") return clear_chat(res);
    if (path == "/api/uploads") return upload(res, body);
    if (path == "/api/pc") return pc_tool(res, body);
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

// The model of a voice session: Haiku 5.5, through the Claude plan, or through the API key when the chat is using the key.
std::string App::voice_model(const std::string& main_model) {
    const bool has_key = get_key().has_value();
    const bool main_on_plan = config::is_plan_model_id(main_model);
    if (has_key && !main_on_plan) return "claude-haiku-5-5";
    return std::string(config::kPlanPrefix) + "claude-haiku-5-5";
}

// The voice call's quick window tools. The page asks (it has Settings' switch and asks the person before a close);
// this runs one small action. A screenshot is saved as an upload so the voice session can look at it.
void App::pc_tool(HttpResponse& res, const Json& body) {
    const std::string action = body.get_str("action");
    PcResult r = pc_run(action, body.get_str("name"), body.get_str("arg"));
    Json out = Json::object();
    out.set("ok", Json(r.ok));
    out.set("text", r.text);
    if (r.ok && !r.image.empty()) {
        const char* kind = sniff_image(r.image);
        if (kind) {
            out.set("id", store_.save_upload(r.image, kind));
            out.set("name", "screen.jpg");
            out.set("mediaType", media_type(kind));
        }
    }
    send_json(res, 200, out);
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
        wake_status();
        run_turn(store_, active_, upstream_, turn,
                 [&](const Json& event) { return res.write(event.dump() + "\n"); });
        wake_status();
        return;
    }
    if (action == "hello") {
        bool added = false;
        try {
            // The page asks for a live hello: the model writes its own short introduction from what the person
            // told the welcome. If no model can answer, the fixed hello below is used instead.
            if (body.at("live").truthy() && live_hello(chat_id)) return send_json(res, 200, store_.get_chat(chat_id));
            added = store_.say_hello(chat_id, config::kHelloHiddenText,
                                     greeting_text(saved_profile(store_.root() / "settings.json"), config::kHelloText));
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
    if (action == "note") {
        // A small system note in the chat ("Voice call started"): shown as a divider, and the model reads it as a line
        // from the person's side, so Aether knows the call happened.
        std::string text = body.get_str("text");
        while (!text.empty() && (text.back() == '\n' || text.back() == ' ')) text.pop_back();
        if (text.empty() || text.size() > 200) return send_error(res, 400, "A note is a short line of text.", "bad_request");
        try {
            Json added = Json::object();
            store_.mutate_chat(chat_id, [&](Json& chat) {
                Json m = Json::object();
                m.set("id", new_id());
                m.set("role", "user");
                m.set("text", text);
                m.set("attachments", Json::array());
                m.set("ts", now_iso());
                m.set("note", Json(true));
                added = m;
                chat.find("messages")->items().push_back(std::move(m));
            });
            return send_json(res, 200, added);
        } catch (const NotFound&) {
            return send_error(res, 404, "That chat is gone.", "not_found");
        }
    }
    if (action == "voice") {
        // The voice session of this chat: one per chat, made on the first call and used again for every later call.
        try {
            const Json main = store_.get_chat(chat_id);
            if (!main.get_str("voiceFor").empty()) return send_error(res, 400, "A voice session has no voice session of its own.", "bad_request");
            std::string voice_id = main.get_str("voiceChatId");
            bool created = false;
            if (voice_id.empty() || !is_hex_id(voice_id)) {
                voice_id.clear();
            } else {
                try {
                    const Json existing = store_.get_chat(voice_id);
                    if (existing.get_str("voiceFor") != chat_id) voice_id.clear();
                } catch (const NotFound&) {
                    voice_id.clear();
                }
            }
            if (voice_id.empty()) {
                voice_id = store_.create_chat(config::kLightningBotId, voice_model(main.get_str("model"))).get_str("id");
                created = true;
                store_.mutate_chat(voice_id, [&](Json& c) {
                    c.set("voiceFor", chat_id);
                    Json only = Json::array();
                    only.push(Json(std::string("web_search")));
                    c.set("toolsOnly", std::move(only));
                    c.set("title", "Voice call");
                });
                store_.mutate_chat(chat_id, [&](Json& c) { c.set("voiceChatId", voice_id); });
            } else {
                // The voice session always runs on Haiku 5.5, whatever the chat uses.
                store_.mutate_chat(voice_id, [&](Json& c) { c.set("model", voice_model(main.get_str("model"))); });
            }
            Json out = Json::object();
            out.set("id", voice_id);
            out.set("created", created);
            return send_json(res, 200, out);
        } catch (const NotFound&) {
            return send_error(res, 404, "That chat is gone.", "not_found");
        }
    }
    if (action == "delete") {
        active_.cancel(chat_id);
        try {
            const std::string voice_id = store_.get_chat(chat_id).get_str("voiceChatId");
            if (is_hex_id(voice_id)) {
                active_.cancel(voice_id);
                store_.delete_chat(voice_id);  // its voice session goes with it
            }
        } catch (const std::exception&) {
            // No voice session, or it is already gone.
        }
        store_.delete_chat(chat_id);
        return send_json(res, 200, ok_json(true));
    }
    computer_->stop();  // the person's Stop also lets go of the mouse and keyboard
    send_json(res, 200, ok_json(active_.cancel(chat_id)));  // stop
}

// POST /mcp/computer/<secret>: the computer tool for a plan run (Claude Code), as MCP over HTTP.
void App::computer_mcp(const HttpRequest& req, HttpResponse& res) {
    if (!allowed(req, res, false)) return;
    const std::string given = req.path.substr(std::string("/mcp/computer/").size());
    bool ok;
    bool with_computer = false, with_notify = false;
    {
        std::lock_guard<std::mutex> g(mcp_lock_);
        ok = !mcp_token_.empty() && constant_time_equals(given, mcp_token_);
        with_computer = mcp_with_computer_;
        with_notify = mcp_with_notify_;
    }
    if (!ok) return not_found(res);
    McpExtra extra;
    if (with_notify) {
        extra.tool = notifications_mcp_tool();
        extra.run = [this](const Json& args) { return tools_->run("notifications", args); };
    }
    const McpExtra* extra_ptr = with_notify ? &extra : nullptr;
    Json message;
    if (!Json::parse(req.body, message)) return send_error(res, 400, "The request is not valid JSON.", "bad_request");
    const ComputerMcpRun run = [this](const std::string& action, const Json& input) {
        return tools_->run_computer(action, input);
    };
    if (message.is_array()) {
        Json out = Json::array();
        for (const Json& m : message.items()) {
            if (std::optional<Json> r = computer_mcp_handle(m, run, extra_ptr, with_computer)) out.push(std::move(*r));
        }
        if (out.size() == 0) return res.send(202, "text/plain", "");
        return send_json(res, 200, out);
    }
    std::optional<Json> reply = computer_mcp_handle(message, run, extra_ptr, with_computer);
    if (!reply) return res.send(202, "text/plain", "");
    send_json(res, 200, *reply);
}

// ---- Windows notifications (see notify.h)

notify::Settings App::notify_settings() {
    std::lock_guard<std::mutex> guard(notify_lock_);
    return notify_settings_;
}

// Polls Windows' notification list every few seconds, but only while the tool is switched on. Turning it on starts
// from the newest row (old notifications are never read); turning it off forgets everything it had seen.
void App::notify_loop() {
    std::unique_ptr<notify::Reader> reader;
    bool was_on = false;
    long long after = 0;
    std::error_code ec;
    std::filesystem::remove_all(store_.root() / "notify-tmp", ec);  // a copy left by a crash
    while (true) {
        {
            std::unique_lock<std::mutex> lock(notify_lock_);
            notify_wake_.wait_for(lock, std::chrono::seconds(3), [this] { return notify_quit_; });
            if (notify_quit_) return;
        }
        if (!tools_->enabled("notifications")) {
            if (was_on) {
                notify_feed_.clear();
                std::lock_guard<std::mutex> lock(notify_lock_);
                notify_error_.clear();
                notify_told_ = 0;
                was_on = false;
            }
            continue;
        }
        if (!reader) reader = std::make_unique<notify::Reader>(notify::Reader::default_db(), store_.root() / "notify-tmp");
        std::string error;
        try {
            if (!was_on) {
                std::optional<long long> newest = reader->newest_id(error);
                std::lock_guard<std::mutex> lock(notify_lock_);
                if (!newest) {
                    notify_error_ = error;
                    continue;
                }
                after = *newest;
                notify_feed_.clear();
                notify_told_ = 0;
                notify_error_.clear();
                was_on = true;
                continue;
            }
            std::optional<std::vector<notify::Row>> rows = reader->read_after(after, error);
            if (!rows) {
                std::lock_guard<std::mutex> lock(notify_lock_);
                notify_error_ = error;
                continue;
            }
            for (const notify::Row& r : *rows) after = std::max(after, r.id);
            const notify::Settings settings = notify_settings();
            for (const notify::Item& it : notify::items_from_rows(*rows)) notify_feed_.add(it, settings);
            std::lock_guard<std::mutex> lock(notify_lock_);
            notify_error_.clear();
        } catch (const std::exception& e) {
            std::lock_guard<std::mutex> lock(notify_lock_);
            notify_error_ = std::string("it failed: ") + e.what();
        }
    }
}

ToolResult App::notify_tool(const Json& args) {
    const notify::Settings settings = notify_settings();
    std::string error;
    {
        std::lock_guard<std::mutex> lock(notify_lock_);
        error = notify_error_;
    }
    const int minutes = static_cast<int>(std::clamp<long long>(args.at("minutes").integer(30), 1, 1440));
    const int limit = static_cast<int>(std::clamp<long long>(args.at("limit").integer(20), 1, 50));
    const std::string app = args.is_object() ? trim(args.get_str("app")) : std::string();
    return {true, notify::tool_answer(notify_feed_, settings, minutes, app, limit, notify::now_ms(),
                                      notify::local_utc_offset_min(), error)};
}

std::string App::notify_live_note() {
    if (!tools_->enabled("notifications")) return std::string();
    const notify::Settings settings = notify_settings();
    std::lock_guard<std::mutex> lock(notify_lock_);
    return notify::live_note(notify_feed_, settings, notify_told_, notify::local_utc_offset_min());
}

Json App::notify_json() {
    const bool on = tools_->enabled("notifications");
    const notify::Settings settings = notify_settings();
    Json out = Json::object();
    out.set("on", on);
    out.set("settings", notify::settings_to_json(settings));
    std::string error;
    {
        std::lock_guard<std::mutex> lock(notify_lock_);
        error = notify_error_;
    }
    out.set("error", on ? error : std::string());
    Json items = Json::array();
    Json apps = Json::array();
    std::vector<std::string> seen;
    if (on) {
        for (const notify::Item& it : notify_feed_.recent(0, "", notify::kKeep)) {
            Json j = Json::object();
            j.set("id", it.id);
            j.set("time", it.time_ms);
            j.set("app", it.app);
            j.set("title", it.title);
            j.set("text", settings.hide_text ? std::string() : it.text);  // hidden words stay hidden on the page too
            items.push(std::move(j));
            bool known = false;
            for (const std::string& a : seen) known = known || a == it.app;
            if (!known) seen.push_back(it.app);
        }
    }
    for (const std::string& h : settings.hidden) {
        bool known = false;
        for (const std::string& a : seen) known = known || a == h;
        if (!known) seen.push_back(h);
    }
    for (const std::string& a : seen) apps.push(a);
    out.set("items", std::move(items));
    out.set("apps", std::move(apps));
    out.set("reader", !notify::Reader::default_db().empty());
    return out;
}

// POST /api/notifications/<what>: settings (mode, hideText, hidden), clear (the feed).
void App::notify_post(HttpResponse& res, const std::string& path, const Json& body) {
    const std::string what = path.substr(std::string("/api/notifications/").size());
    if (what == "clear") {
        notify_feed_.clear();
        return send_json(res, 200, notify_json());
    }
    if (what == "settings") {
        try {
            notify::Settings fresh;
            {
                std::lock_guard<std::mutex> lock(notify_lock_);
                fresh = notify::settings_update(notify_settings_, body);
                notify_settings_ = fresh;
            }
            write_file_atomic(store_.root() / "notify.json", notify::settings_to_json(fresh).dump());
            for (const std::string& h : fresh.hidden) notify_feed_.drop_app(h);  // hidden apps are forgotten at once
        } catch (const std::invalid_argument& e) {
            return send_error(res, 400, e.what(), "bad_request");
        }
        return send_json(res, 200, notify_json());
    }
    not_found(res);
}

// POST /api/computer/<what>: mode (pick when to ask), answer (the page's Allow / Skip / Stop on an ask), stop.
void App::computer_post(HttpResponse& res, const std::string& path, const Json& body) {
    const std::string what = path.substr(std::string("/api/computer/").size());
    if (what == "stop") {
        computer_->stop();
        return send_json(res, 200, computer_->state());
    }
    if (what == "mode") {
        try {
            return send_json(res, 200, computer_->update(body));
        } catch (const std::invalid_argument& e) {
            return send_error(res, 400, e.what(), "bad_request");
        }
    }
    if (what == "answer") {
        const std::string a = body.get_str("answer");
        CuAnswer answer;
        if (a == "allow") answer = CuAnswer::Allow;
        else if (a == "task") answer = CuAnswer::AllowTask;
        else if (a == "skip") answer = CuAnswer::Skip;
        else if (a == "stop") answer = CuAnswer::Stop;
        else return send_error(res, 400, "The answer must be allow, task, skip or stop.", "bad_request");
        if (a == "stop") computer_->stop();
        computer_->answer(body.get_str("id"), answer);  // false: the ask is already gone; nothing to do
        return send_json(res, 200, computer_->state());
    }
    send_error(res, 404, "There is nothing at that address.", "not_found");
}

}  // namespace aether
