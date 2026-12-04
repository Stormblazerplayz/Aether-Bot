// Runs one chat turn: checks the message, saves it, then streams the bot's passes. A pass is one streamed reply. Its
// tool blocks run, and a timed run or a run with tools sends the bot its next message by itself until the bot is done,
// the time is up, or Stop is pressed (see work.h and tools.h).
#include "turn.h"

#include <chrono>
#include <condition_variable>
#include <deque>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "config.h"
#include "messages.h"
#include "proactive.h"
#include "tools.h"
#include "util.h"
#include "work.h"

namespace aether {

CancelFlag ActiveStreams::add(const std::string& chat_id) {
    std::lock_guard<std::mutex> guard(lock_);
    if (flags_.count(chat_id)) return nullptr;
    auto flag = std::make_shared<std::atomic<bool>>(false);
    flags_[chat_id] = flag;
    return flag;
}

void ActiveStreams::remove(const std::string& chat_id, const CancelFlag& flag) {
    std::lock_guard<std::mutex> guard(lock_);
    auto it = flags_.find(chat_id);
    if (it != flags_.end() && it->second == flag) flags_.erase(it);
}

bool ActiveStreams::cancel(const std::string& chat_id) {
    std::lock_guard<std::mutex> guard(lock_);
    auto it = flags_.find(chat_id);
    if (it == flags_.end()) return false;
    it->second->store(true);
    return true;
}

bool ActiveStreams::contains(const std::string& chat_id) const {
    std::lock_guard<std::mutex> guard(lock_);
    return flags_.count(chat_id) > 0;
}

void ActiveStreams::cancel_all() {
    std::lock_guard<std::mutex> guard(lock_);
    for (auto& entry : flags_) entry.second->store(true);
}

size_t ActiveStreams::size() const {
    std::lock_guard<std::mutex> guard(lock_);
    return flags_.size();
}

namespace {

// Releases the chat unless the turn was handed over successfully.
struct Claim {
    ActiveStreams& active;
    const std::string& chat_id;
    CancelFlag flag;
    bool keep = false;
    ~Claim() {
        if (!keep) active.remove(chat_id, flag);
    }
};

// Frees the chat when a run ends, however it ends. ActiveStreams::remove does nothing once the chat is free.
struct Release {
    ActiveStreams& active;
    const std::string& chat_id;
    const CancelFlag& flag;
    ~Release() { active.remove(chat_id, flag); }
};

// The hidden request an introduction sends: the bot says hello, what it can do, and asks what the job is. It never asks
// for a name or invents a project.
const char kIntroRequest[] =
    "Introduce yourself to me. Say hello, say briefly what you can do here, and ask what my job is. Do not guess my "
    "name, and do not invent a project.";

// The newer events carry "type", and the older ones carry "t". A new event carries both, so the page can read either.
Json event_of(const char* kind) {
    Json event = Json::object();
    event.set("t", kind);
    event.set("type", kind);
    return event;
}

Json usage_json(const Usage& usage) {
    Json u = Json::object();
    u.set("input", usage.input_tokens >= 0 ? Json(usage.input_tokens) : Json());
    u.set("output", usage.output_tokens >= 0 ? Json(usage.output_tokens) : Json());
    u.set("stopReason", usage.stop_reason.empty() ? Json() : Json(usage.stop_reason));
    return u;
}

// Adds a part of the system text, with a blank line between the parts.
void add_part(std::string& system, const std::string& part) {
    if (part.empty()) return;
    if (!system.empty()) system += "\n\n";
    system += part;
}

ImageLoader image_loader(const Store& store) {
    return [&store](const std::string& id) -> std::optional<std::pair<std::string, std::string>> {
        auto found = store.upload_file(id);
        std::string bytes;
        if (!found || !read_file(*found, bytes)) return std::nullopt;
        return std::make_pair(media_type(narrow(found->extension().wstring()).substr(1)), base64_encode(bytes));
    };
}

// The messages of a request, from the chat as it is saved. A local model reads text only and keeps less history.
Json build_messages(const Store& store, const Json& chat, bool local) {
    const ImageLoader load = image_loader(store);
    return local ? build_api_messages(chat.at("messages"), load, 0, config::kLocalHistoryChars)
                 : build_api_messages(chat.at("messages"), load);
}

// Regenerate takes back a message only when it is a reply or a hidden round of a run. The introduction stays.
bool take_back(const Json& message) {
    if (message.get_str("role") == "assistant") return true;
    return message.at("hidden").boolean() && message.get_str("kind") != "intro";
}

// Regenerate takes back the replies at the end of the chat, and the hidden rounds of their runs, down to the message
// they answered. The to-do list goes back to what it was before that run, unless the person has changed it since.
void take_back_replies(Json& chat) {
    std::optional<Json> before;  // the list before the earliest reply taken back
    std::optional<Json> after;   // the list after the latest reply taken back
    while (true) {
        Json* list = chat.find("messages");
        if (!list || list->items().empty() || !take_back(list->items().back())) break;
        const Json& last = list->items().back();
        if (last.get_str("role") == "assistant") {
            if (!after) {
                if (const Json* value = last.find("todoAfter")) after = *value;
            }
            if (const Json* value = last.find("todoBefore")) before = *value;
        }
        list->items().pop_back();
    }
    const Json* messages = chat.find("messages");
    if (!messages || messages->items().empty() || messages->items().back().get_str("role") != "user") {
        throw TurnError{400, "There is no message to answer again.", "bad_request"};
    }
    if (before && after &&
        todos_to_json(todos_from_json(chat.at("todos"))).dump() == todos_to_json(todos_from_json(*after)).dump()) {
        chat.set("todos", todos_to_json(todos_from_json(*before)));
    }
}

// What the person asked for, for the reminder each continuation message carries. Empty when there is no text.
std::string person_task(const Store& store, const std::string& chat_id) {
    try {
        const Json chat = store.get_chat(chat_id);
        const std::vector<Json>& list = chat.at("messages").items();
        for (auto it = list.rbegin(); it != list.rend(); ++it) {
            if (it->get_str("role") == "user" && !it->at("hidden").boolean()) {
                return task_reminder(it->get_str("text"));
            }
        }
    } catch (const NotFound&) {
        // The chat is gone: there is nothing to remind the bot of.
    }
    return {};
}

// The bot's rules end with its to-do list. When the list changed during a run, the next pass is given the new one.
void refresh_todos(Json& request, const TodoList& shown, const TodoList& now) {
    const std::string old_rules = todo_instructions(shown);
    std::string system = request.at("system").str();
    if (system.size() < old_rules.size()) return;
    if (system.compare(system.size() - old_rules.size(), old_rules.size(), old_rules) != 0) return;
    system.erase(system.size() - old_rules.size());
    system += todo_instructions(now);
    request.set("system", system);
}

// The filters a reply goes through, in order: the tool blocks, the progress and done blocks, the done marker, the to-do
// list and the buttons. Each stage cuts its own blocks out of what the stage before it lets through.
class Chain {
public:
    // The text the person may see now.
    std::string feed(std::string_view piece) {
        std::string out = tool_.feed(piece);
        out = progress_.feed(out);
        out = done_.feed(out);
        out = marker_.feed(out);
        out = todo_.feed(out);
        return next_.feed(out);
    }

    // The reply is over. What each stage was holding back goes on through the stages after it, in the same order.
    std::string finish(bool whole) {
        std::string out = tool_.finish(whole);
        out = flush_tag(progress_, out, whole);
        out = flush_tag(done_, out, whole);
        std::string held = marker_.feed(out);
        held += marker_.finish();
        out = flush_tag(todo_, held, whole);
        return flush_tag(next_, out, whole);
    }

    const std::vector<std::string>& tool_blocks() const { return tool_.blocks(); }
    const std::vector<std::string>& progress_blocks() const { return progress_.blocks(); }
    const std::vector<std::string>& done_blocks() const { return done_.blocks(); }
    const std::vector<std::string>& todo_blocks() const { return todo_.blocks(); }
    const std::vector<std::string>& button_blocks() const { return next_.blocks(); }
    int markers() const { return marker_.seen(); }

private:
    // Feeds the piece through one stage and then ends that stage.
    static std::string flush_tag(TagFilter& stage, std::string_view piece, bool whole) {
        std::string out = stage.feed(piece);
        out += stage.finish(whole);
        return out;
    }

    TagFilter tool_ = make_tool_filter();
    TagFilter progress_ = make_progress_filter();
    TagFilter done_ = make_done_filter();
    MarkerFilter marker_ = make_done_marker_filter();
    TagFilter todo_ = make_todo_filter();
    TagFilter next_ = make_next_filter();
};

// The upstream request runs on its own thread, so Stop takes effect at once even while Claude is silent (thinking).
// A stopped request finishes in the background and is dropped.
struct Pump {
    std::mutex lock;
    std::condition_variable wake;
    std::deque<std::string> texts;
    std::atomic<bool> cancel{false};
    bool done = false;
    std::optional<UpstreamError> error;
    Usage usage;
};

// Starts one pass's request on its own thread. The pump collects what the thread reports.
std::shared_ptr<Pump> start_pass(const Streamer& stream, const Turn& turn, const Json& request) {
    auto pump = std::make_shared<Pump>();
    std::thread([pump, stream, key = turn.key, request, local = turn.local] {
        Usage usage;
        std::optional<UpstreamError> error;
        try {
            error = stream(
                key, request,
                [&](const std::string& piece) {
                    {
                        std::lock_guard<std::mutex> guard(pump->lock);
                        pump->texts.push_back(piece);
                    }
                    pump->wake.notify_one();
                    return !pump->cancel.load();
                },
                [&] { return pump->cancel.load(); }, usage);
        } catch (...) {
            error = UpstreamError{local ? "local" : "other",
                                  local ? "Unexpected error while talking to the local model."
                                        : "Unexpected error while talking to Claude."};
        }
        std::lock_guard<std::mutex> guard(pump->lock);
        pump->error = error;
        pump->usage = usage;
        pump->done = true;
        pump->wake.notify_one();
    }).detach();
    return pump;
}

}  // namespace

Turn start_turn(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& get_key,
                const LocalCheck& check_local, const std::string& lightning, const std::string& chat_id,
                const Json& body, const TurnOptions& options) {
    const Json* text_value = body.find("text");
    if (text_value && !text_value->is_string()) throw TurnError{400, "The message must be text.", "bad_request"};
    std::string text = text_value ? trim(text_value->str()) : "";
    if (utf8_count(text) > config::kMaxTextChars) throw TurnError{413, "That message is too long.", "too_large"};
    const bool regenerate = body.at("regenerate").truthy();
    const bool intro = body.at("intro").boolean();
    WorkPlan plan;
    std::string work_problem;
    if (!parse_work_request(body, options.minute_ms, plan, work_problem)) {
        throw TurnError{400, work_problem, "bad_request"};
    }

    const Json& raw = body.at("attachments");
    std::string limit = "Attach up to " + std::to_string(config::kMaxImagesPerMessage) + " images.";
    if (!raw.is_null() && raw.truthy() && !raw.is_array()) throw TurnError{400, limit, "bad_request"};
    if (raw.is_array() && raw.size() > config::kMaxImagesPerMessage) throw TurnError{400, limit, "bad_request"};
    Json attachments = Json::array();
    if (raw.is_array()) {
        for (const Json& item : raw.items()) {
            std::string id = item.get_str("id");
            auto found = store.upload_file(id);
            if (!found) {
                throw TurnError{400, "An attached image is no longer available. Attach it again.", "bad_attachment"};
            }
            Json att = Json::object();
            att.set("id", id);
            att.set("name", clean_name(item.find("name")));
            att.set("mediaType", media_type(narrow(found->extension().wstring()).substr(1)));
            attachments.push(std::move(att));
        }
    }
    if (intro && (regenerate || !text.empty() || attachments.size() > 0)) {
        throw TurnError{400, "An introduction takes no message.", "bad_request"};
    }
    if (!intro && !regenerate && text.empty() && attachments.size() == 0) {
        throw TurnError{400, "Type a message or attach an image.", "bad_request"};
    }

    // Who answers: the chat's model, or its bot's. Decided before anything is saved.
    const Json first_look = store.get_chat(chat_id);  // throws NotFound
    std::optional<Json> bot = store.find_bot(first_look.get_str("botId"));
    if (!bot) bot = store.find_bot(config::kLightningBotId);
    std::string model = first_look.get_str("model");
    if (!config::is_any_model(model)) model = bot ? bot->get_str("model") : config::kDefaultModel;
    const std::filesystem::path workspace = store.chat_workspace(chat_id);  // throws NotFound

    // A bot built on the Console answers through its agent there, with the saved key and no Aether tools.
    bool console_on = false;
    ConsoleAgent console_agent;
    if (bot) {
        const Json& on_console = bot->at("consoleAgent");
        console_on = on_console.at("on").boolean();
        console_agent.agent_id = on_console.get_str("agentId");
        console_agent.environment_id = on_console.get_str("environmentId");
    }
    if (console_on) console_agent.session_id = first_look.get_str("consoleSession");
    if (console_on && attachments.size() > 0) {
        throw TurnError{400, "A bot on the Console cannot see pictures yet. Remove the picture.", "bad_request"};
    }
    const bool local = config::is_local_model(model) && !console_on;
    const bool tools_on = !console_on && options.tools.enabled;

    std::optional<std::string> key;
    if (local) {
        if (attachments.size() > 0) {
            throw TurnError{400, "Local models cannot see pictures yet. Pick a Claude model, or remove the picture.",
                            "bad_request"};
        }
        if (auto problem = check_local(std::string(config::local_tag_of(model)))) throw *problem;
    } else {
        try {
            key = get_key();
        } catch (const std::exception&) {
            throw TurnError{500, "The saved key could not be read on this PC. Save it again.", "key_unreadable"};
        }
        if (!key) throw TurnError{412, "Add your API key in Settings first.", "no_key"};
    }

    Claim claim{active, chat_id, active.add(chat_id)};
    if (!claim.flag) {
        claim.keep = true;  // it belongs to the running turn
        throw TurnError{409, local ? "The model is still answering this chat." : "Claude is still answering this chat.",
                        "busy"};
    }

    Json chat = store.mutate_chat(chat_id, [&](Json& c) {
        if (regenerate) {
            take_back_replies(c);
            return;
        }
        if (intro && c.find("messages")->size() > 0) {
            throw TurnError{409, "This chat already has messages.", "conflict"};
        }
        Json message = Json::object();
        message.set("id", new_id());
        message.set("role", "user");
        message.set("text", intro ? std::string(kIntroRequest) : text);
        message.set("attachments", attachments);
        message.set("ts", now_iso());
        if (intro) {
            message.set("hidden", true);
            message.set("kind", "intro");
            message.set("label", "Introduction");
        }
        c.find("messages")->push(std::move(message));
        if (!intro && c.get_str("title") == kNewChatTitle) {
            c.set("title", !text.empty() ? title_from(text) : "Image: " + attachments.items()[0].get_str("name"));
        }
    });

    const TodoList todos = todos_from_json(chat.at("todos"));
    Json messages = build_messages(store, chat, local);
    if (messages.size() == 0) throw TurnError{400, "There is nothing to send yet.", "bad_request"};
    const std::vector<std::string> notes = bot ? bot_notes(*bot) : std::vector<std::string>();

    // The bot is read now, so an edit to its instructions applies to its older chats too (and an edit to
    // Lightning's reaches every bot built on it). The parts come in this order, and the to-do rules last of all.
    std::optional<Json> lightning_bot = store.find_bot(config::kLightningBotId);
    std::string system = bot ? compose_instructions(*bot, lightning_bot ? *lightning_bot : Json(), lightning)
                             : std::string();
    add_part(system, proactive_instructions(bot ? *bot : Json()));
    if (plan.on) add_part(system, work_instructions(plan, local));
    if (tools_on) add_part(system, tools_instructions(options.tools, local, notes));
    add_part(system, todo_instructions(todos));

    Json request = Json::object();
    request.set("model", local ? std::string(config::local_tag_of(model)) : model);
    request.set("max_tokens", config::kMaxOutputTokens);
    request.set("messages", std::move(messages));
    request.set("system", system);

    claim.keep = true;
    Turn turn;
    turn.chat_id = chat_id;
    turn.assistant_id = new_id();
    turn.model = model;
    turn.key = key ? *key : std::string();
    turn.request = std::move(request);
    turn.cancel = claim.flag;
    turn.local = local;
    turn.todos = todos;
    turn.bot_id = bot ? bot->get_str("id") : std::string();
    turn.bot_name = bot ? bot->get_str("name") : std::string();
    turn.intro = intro;
    turn.console = console_on;
    if (console_on) turn.console_agent = console_agent;
    turn.tools_on = tools_on;
    turn.work = plan;
    turn.workspace = workspace;
    turn.notes = notes;
    return turn;
}

void run_turn(Store& store, ActiveStreams& active, const Streamer& stream, const Turn& turn,
              const TurnOptions& options, const std::function<bool(const Json&)>& emit) {
    bool connected = true;
    const auto send = [&](const Json& event) {
        if (!connected) return;
        if (!emit(event)) {
            // The page went away: treat it like Stop, and keep what was written so far.
            connected = false;
            turn.cancel->store(true);
        }
    };
    const auto now_of = [&options] { return options.now_ms ? options.now_ms() : epoch_ms_now(); };
    const Release release{active, turn.chat_id, turn.cancel};  // frees the chat however the run ends

    WorkRun run(turn.work, now_of());
    run.allow_tools(turn.tools_on);
    const bool timed = turn.work.on;

    ToolContext ctx;
    ctx.settings = options.tools;
    ctx.workspace = turn.workspace;
    ctx.notifier = options.notifier;
    ctx.reminders = options.reminders;
    ctx.store = &store;
    ctx.bot_id = turn.bot_id;
    ctx.bot_name = turn.bot_name;
    ctx.cancel = turn.cancel.get();
    ctx.now_ms = options.now_ms;
    ctx.rng = options.rng;

    const std::string task = person_task(store, turn.chat_id);
    Json request = turn.request;
    TodoList todos = turn.todos;  // the list as the run goes on
    TodoList shown = turn.todos;  // the list the bot's rules show it
    std::string pass_id = turn.assistant_id;
    std::string last_id = turn.assistant_id;
    bool stopped = false;
    std::optional<UpstreamError> error;
    Usage usage;
    bool chat_gone = false;

    if (timed) {
        Json event = event_of("work");
        event.set("work", run.snapshot(now_of()));
        send(event);
    }

    while (true) {
        const int pass = run.pass();
        const bool counted = run.active();  // the messages of a run say which pass they are
        last_id = pass_id;
        Json start = event_of("start");
        start.set("assistantId", pass_id);
        start.set("model", turn.model);
        send(start);

        const std::shared_ptr<Pump> pump = start_pass(stream, turn, request);
        const TodoList before = todos;
        Chain chain;
        bool todos_changed = false;
        size_t todo_applied = 0;
        std::string visible;  // what the person sees of this pass
        const auto show = [&](const std::string& part) {
            if (part.empty()) return;
            visible += part;
            Json delta = Json::object();
            delta.set("t", "delta");
            delta.set("text", part);
            send(delta);
        };
        const auto apply_blocks = [&] {
            const std::vector<std::string>& blocks = chain.todo_blocks();
            while (todo_applied < blocks.size()) {
                todos = parse_todo_block(blocks[todo_applied++], todos);
                todos_changed = true;
                Json event = Json::object();
                event.set("t", "todos");
                event.set("todos", todos_to_json(todos));
                send(event);
            }
        };

        // The reply streams in. The pump is read every 50 ms, so Stop is seen even while the bot is silent.
        std::optional<UpstreamError> pass_error;
        Usage pass_usage;
        bool pass_stopped = false;
        while (true) {
            std::deque<std::string> batch;
            bool done = false;
            {
                std::unique_lock<std::mutex> guard(pump->lock);
                pump->wake.wait_for(guard, std::chrono::milliseconds(50),
                                    [&] { return !pump->texts.empty() || pump->done; });
                batch.swap(pump->texts);
                done = pump->done;
                if (done) {
                    pass_error = pump->error;
                    pass_usage = pump->usage;
                }
            }
            for (const std::string& piece : batch) {
                show(chain.feed(piece));
                apply_blocks();
            }
            if (done) break;
            if (turn.cancel->load()) {
                pass_stopped = true;
                pump->cancel.store(true);
                break;
            }
        }
        stopped = pass_stopped;
        error = pass_error;
        usage = pass_usage;

        // A block that was never closed counts only if the reply ended properly.
        const bool whole = !stopped && !error;
        show(chain.finish(whole));
        apply_blocks();
        if (todos_changed || !chain.button_blocks().empty()) visible = rtrim(visible);

        // What the reply's blocks say, read once the reply is over.
        PassReport report;
        report.text = visible;
        report.stopped = stopped;
        report.list_changed = todos_changed;
        for (const std::string& block : chain.done_blocks()) {
            report.finished = true;
            report.summary = clean_line(block, kDoneSummaryChars);
        }
        if (chain.markers() > 0) report.finished = true;
        for (const std::string& block : chain.progress_blocks()) {
            Progress found;
            if (parse_progress_block(block, found)) {
                report.percent = found.percent;
                report.status = found.status;
            }
        }
        NextList buttons;
        for (const std::string& block : chain.button_blocks()) {
            NextList found = parse_next_block(block);
            if (!found.empty()) buttons = std::move(found);
        }

        Json message = Json::object();
        message.set("id", pass_id);
        message.set("role", "assistant");
        message.set("text", visible);
        message.set("ts", now_iso());
        if (counted) message.set("pass", pass);
        if (whole && !buttons.empty()) message.set("next", next_to_json(buttons));
        if (report.percent >= 0) {
            Json progress = Json::object();
            progress.set("percent", report.percent);
            progress.set("status", report.status);
            message.set("progress", std::move(progress));
        }
        if (todos_changed) {
            message.set("todosChanged", true);
            message.set("todoBefore", todos_to_json(before));  // so Regenerate can put the list back
            message.set("todoAfter", todos_to_json(todos));
        }
        if (stopped) message.set("stopped", true);
        if (!stopped && error) {
            message.set("error", error->message);
            message.set("errorKind", error->kind);
        }
        if (!stopped && !error) message.set("usage", usage_json(usage));

        try {
            store.mutate_chat(turn.chat_id, [&](Json& c) {
                c.find("messages")->push(message);
                if (todos_changed) c.set("todos", todos_to_json(todos));
            });
        } catch (const NotFound&) {
            chat_gone = true;  // the chat was deleted while the reply was being written
        } catch (const std::exception&) {
            if (!stopped) error = UpstreamError{"storage", "The reply could not be saved on this PC."};
        }
        report.failed = error.has_value() && !stopped;

        // The <tool> blocks run once the reply is whole and saved. Each gets a result, even when it is refused.
        const std::vector<std::string>& calls = chain.tool_blocks();
        std::vector<ToolResult> results;
        if (whole && !error && !chat_gone) {
            for (size_t i = 0; i < calls.size(); ++i) {
                ToolResult result;
                ToolCall call;
                std::string problem;
                if (i >= static_cast<size_t>(kMaxToolsPerPass)) {
                    result.label = "tool";
                    result.text = "Only " + std::to_string(kMaxToolsPerPass) + " tools run in one reply, so this one did not run.";
                    result.summary = result.text;
                } else if (!parse_tool_block(calls[i], call, problem)) {
                    result.label = "tool";
                    result.text = problem;
                    result.summary = problem;
                } else if (!turn.tools_on || run.final_pass()) {
                    result.name = call.name;
                    result.label = call.name;
                    result.text = "Tools are off here.";
                    result.summary = result.text;
                } else {
                    result = run_tool(call, ctx);
                }
                results.push_back(result);
                Json event = event_of("tool");
                event.set("pass", pass);
                event.set("name", result.name);
                event.set("label", result.label);
                event.set("ok", result.ok);
                event.set("summary", result.summary);
                send(event);
            }
        }
        if (!results.empty() && !chat_gone) {
            Json used = Json::array();
            for (const ToolResult& result : results) {
                Json item = Json::object();
                item.set("name", result.name);
                item.set("label", result.label);
                item.set("ok", result.ok);
                item.set("summary", result.summary);
                used.push(std::move(item));
            }
            try {
                store.mutate_chat(turn.chat_id, [&](Json& c) {
                    for (Json& item : c.find("messages")->items()) {
                        if (item.get_str("id") == pass_id) {
                            item.set("tools", used);
                            break;
                        }
                    }
                });
            } catch (const NotFound&) {
                chat_gone = true;
            } catch (const std::exception&) {
                // The chips are a nicety: the bot is still given the results in its next message.
            }
        }
        report.tools_asked = static_cast<int>(calls.size());
        for (const ToolResult& result : results) {
            if (result.ok) ++report.tools_ok;
        }
        if (chat_gone) break;

        const Decision decision = run.end_pass(report, now_of());
        if (decision.next == Next::Stop) {
            if (timed) {
                Json event = event_of("work");
                event.set("work", run.outcome(decision.reason, report.summary, now_of()));
                send(event);
                const bool ended_well = decision.reason == "finished" || decision.reason == "time";
                if (ended_well && !turn.work.continuous && options.notifier) {
                    const std::string name = turn.bot_name.empty() ? std::string("The bot") : turn.bot_name;
                    const std::string title = name + (decision.reason == "time" ? " ran out of time" : " finished");
                    const std::string text =
                        report.summary.empty() ? end_reason_text(decision.reason) : report.summary;
                    options.notifier->notify(title, text, "work");
                }
            }
            break;
        }

        // Continue or Final: the app sends the bot its next message by itself, with the results of its tools.
        const bool final_pass = run.final_pass();
        ContinueInfo info;
        info.timer = timed;
        info.pass = run.pass();
        info.elapsed_ms = run.elapsed_ms(now_of());
        info.budget_ms = turn.work.budget_ms();
        info.final_pass = final_pass;
        info.final_reason = run.final_reason();
        info.percent = run.percent();
        info.idle = run.last_idle();
        info.task = task;
        info.results = results.empty() ? std::string() : render_results(results);
        std::string kind;
        std::string label;
        if (final_pass) {
            kind = "final";
            label = "Final pass";
        } else {
            kind = timed ? "timer" : "tools";
            const std::string what = timed ? "Work timer" : "Tool results";
            label = what + " \xC2\xB7 pass " + std::to_string(run.pass());
        }
        Json hidden = Json::object();
        hidden.set("id", new_id());
        hidden.set("role", "user");
        hidden.set("text", continue_message(info));
        hidden.set("attachments", Json::array());
        hidden.set("ts", now_iso());
        hidden.set("hidden", true);
        hidden.set("kind", kind);
        hidden.set("label", label);
        hidden.set("pass", run.pass());
        try {
            store.mutate_chat(turn.chat_id, [&](Json& c) { c.find("messages")->push(hidden); });
        } catch (const NotFound&) {
            chat_gone = true;
            break;
        } catch (const std::exception&) {
            error = UpstreamError{"storage", "The reply could not be saved on this PC."};
            break;
        }
        Json auto_event = event_of("auto");
        auto_event.set("kind", kind);
        auto_event.set("label", label);
        auto_event.set("pass", run.pass());
        send(auto_event);
        if (timed) {
            Json event = event_of("work");
            event.set("work", run.snapshot(now_of()));
            send(event);
        }

        // The next pass is asked with the chat as it is saved now, and with the to-do list it now has.
        try {
            request.set("messages", build_messages(store, store.get_chat(turn.chat_id), turn.local));
        } catch (const NotFound&) {
            chat_gone = true;
            break;
        } catch (const std::exception&) {
            error = UpstreamError{"storage", "The chat could not be read on this PC."};
            break;
        }
        refresh_todos(request, shown, todos);
        shown = todos;
        pass_id = new_id();
    }

    // The run is over. The chat is free before the last event, so the next message is not refused as busy.
    active.remove(turn.chat_id, turn.cancel);
    Json last = Json::object();
    if (stopped) {
        last.set("t", "stopped");
        last.set("assistantId", last_id);
    } else if (error) {
        last.set("t", "error");
        last.set("assistantId", last_id);
        last.set("kind", error->kind);
        last.set("message", error->message);
    } else {
        last.set("t", "done");
        last.set("assistantId", last_id);
        last.set("usage", usage_json(usage));
    }
    send(last);
}

}  // namespace aether
