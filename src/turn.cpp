#include "turn.h"

#include <chrono>
#include <condition_variable>
#include <deque>
#include <thread>

#include "config.h"
#include "messages.h"
#include "proactive.h"
#include "util.h"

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

}  // namespace

Turn start_turn(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& get_key,
                const LocalCheck& check_local, const std::string& lightning, const std::string& chat_id,
                const Json& body) {
    const Json* text_value = body.find("text");
    if (text_value && !text_value->is_string()) throw TurnError{400, "The message must be text.", "bad_request"};
    std::string text = text_value ? trim(text_value->str()) : "";
    if (utf8_count(text) > config::kMaxTextChars) throw TurnError{413, "That message is too long.", "too_large"};
    bool regenerate = body.at("regenerate").truthy();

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
    if (!regenerate && text.empty() && attachments.size() == 0) {
        throw TurnError{400, "Type a message or attach an image.", "bad_request"};
    }

    // Who answers: the chat's model, or its bot's. Decided before anything is saved.
    const Json first_look = store.get_chat(chat_id);  // throws NotFound
    std::optional<Json> bot = store.find_bot(first_look.get_str("botId"));
    if (!bot) bot = store.find_bot(config::kLightningBotId);
    std::string model = first_look.get_str("model");
    if (!config::is_any_model(model)) model = bot ? bot->get_str("model") : config::kDefaultModel;
    const bool local = config::is_local_model(model);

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
        const auto messages = [&]() -> std::vector<Json>& { return c.find("messages")->items(); };
        if (regenerate) {
            if (!messages().empty() && messages().back().get_str("role") == "assistant") {
                // Take back what that reply did to the to-do list, unless the person has changed it since.
                const Json* before = messages().back().find("todoBefore");
                const Json* after = messages().back().find("todoAfter");
                bool restore = false;
                Json restored;
                if (before && after) {
                    restored = todos_to_json(todos_from_json(*before));
                    restore = todos_to_json(todos_from_json(c.at("todos"))).dump() ==
                              todos_to_json(todos_from_json(*after)).dump();
                }
                messages().pop_back();
                if (restore) c.set("todos", std::move(restored));
            }
            if (messages().empty() || messages().back().get_str("role") != "user") {
                throw TurnError{400, "There is no message to answer again.", "bad_request"};
            }
            return;
        }
        Json message = Json::object();
        message.set("id", new_id());
        message.set("role", "user");
        message.set("text", text);
        message.set("attachments", attachments);
        message.set("ts", now_iso());
        messages().push_back(std::move(message));
        if (c.get_str("title") == kNewChatTitle) {
            c.set("title", !text.empty() ? title_from(text) : "Image: " + attachments.items()[0].get_str("name"));
        }
    });

    ImageLoader load = [&](const std::string& id) -> std::optional<std::pair<std::string, std::string>> {
        auto found = store.upload_file(id);
        std::string bytes;
        if (!found || !read_file(*found, bytes)) return std::nullopt;
        return std::make_pair(media_type(narrow(found->extension().wstring()).substr(1)), base64_encode(bytes));
    };
    // A local model reads text only (older pictures become a note), and holds far less in mind.
    Json messages = local ? build_api_messages(chat.at("messages"), load, 0, config::kLocalHistoryChars)
                          : build_api_messages(chat.at("messages"), load);
    if (messages.size() == 0) throw TurnError{400, "There is nothing to send yet.", "bad_request"};

    const TodoList todos = todos_from_json(chat.at("todos"));
    Json request = Json::object();
    request.set("model", local ? std::string(config::local_tag_of(model)) : model);
    request.set("max_tokens", config::kMaxOutputTokens);
    request.set("messages", std::move(messages));
    // The bot is read now, so an edit to its instructions applies to its older chats too (and an edit to
    // Lightning's reaches every bot built on it).
    const std::optional<Json> lightning_bot = store.find_bot(config::kLightningBotId);
    std::string system = bot ? compose_instructions(*bot, lightning_bot ? *lightning_bot : Json(), lightning)
                             : std::string();
    // Then, for a bot that works ahead of the person, how to do that, and the to-do rules last of all.
    const std::string proactive = proactive_instructions(bot ? *bot : Json());
    if (!proactive.empty()) {
        if (!system.empty()) system += "\n\n";
        system += proactive;
    }
    if (!system.empty()) system += "\n\n";
    system += todo_instructions(todos);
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
    return turn;
}

namespace {

// The upstream request runs on its own thread, so Stop takes effect at once even while
// Claude is silent (thinking). A stopped request finishes in the background and is dropped.
struct Pump {
    std::mutex lock;
    std::condition_variable wake;
    std::deque<std::string> texts;
    std::atomic<bool> cancel{false};
    bool done = false;
    std::optional<UpstreamError> error;
    Usage usage;
};

}  // namespace

void run_turn(Store& store, ActiveStreams& active, const Streamer& stream, const Turn& turn,
              const std::function<bool(const Json&)>& emit) {
    bool connected = true;
    const auto send = [&](const Json& event) {
        if (!connected) return;
        if (!emit(event)) {
            // The page went away: treat it like Stop, and keep what was written so far.
            connected = false;
            turn.cancel->store(true);
        }
    };

    Json start = Json::object();
    start.set("t", "start");
    start.set("assistantId", turn.assistant_id);
    start.set("model", turn.model);
    send(start);

    auto pump = std::make_shared<Pump>();
    std::thread([pump, stream, key = turn.key, request = turn.request, local = turn.local] {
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
        } catch (const std::exception&) {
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

    // What the person sees is the reply without its <todos> block, which becomes the list instead, and without its
    // <next> block, which becomes the buttons under the reply. What the to-do filter lets through goes on to the
    // next filter, so the two blocks can come in either order.
    TagFilter todo_filter = make_todo_filter();
    TagFilter next_filter = make_next_filter();
    TodoList todos = turn.todos;
    bool todos_changed = false;
    size_t blocks_applied = 0;
    std::string text;
    const auto show = [&](const std::string& visible) {
        if (visible.empty()) return;
        text += visible;
        Json delta = Json::object();
        delta.set("t", "delta");
        delta.set("text", visible);
        send(delta);
    };
    const auto apply_blocks = [&] {
        while (blocks_applied < todo_filter.blocks().size()) {
            todos = parse_todo_block(todo_filter.blocks()[blocks_applied++], todos);
            todos_changed = true;
            Json event = Json::object();
            event.set("t", "todos");
            event.set("todos", todos_to_json(todos));
            send(event);
        }
    };

    std::optional<UpstreamError> error;
    Usage usage;
    bool stopped = false;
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
                error = pump->error;
                usage = pump->usage;
            }
        }
        for (const std::string& piece : batch) {
            show(next_filter.feed(todo_filter.feed(piece)));
            apply_blocks();
        }
        if (done) break;
        if (turn.cancel->load()) {
            stopped = true;
            pump->cancel.store(true);
            break;
        }
    }
    // A block that was never closed counts only if the reply ended properly.
    const bool whole = !stopped && !error;
    std::string rest = next_filter.feed(todo_filter.finish(whole));
    rest += next_filter.finish(whole);
    show(rest);
    apply_blocks();
    if (todos_changed || !next_filter.blocks().empty()) text = rtrim(text);

    // The buttons: the last <next> block that offered any. A reply that was stopped or failed offers none.
    NextList next;
    for (const std::string& block : next_filter.blocks()) {
        NextList found = parse_next_block(block);
        if (!found.empty()) next = std::move(found);
    }

    Json message = Json::object();
    message.set("id", turn.assistant_id);
    message.set("role", "assistant");
    message.set("text", text);
    message.set("ts", now_iso());
    if (whole && !next.empty()) message.set("next", next_to_json(next));
    if (todos_changed) {
        message.set("todosChanged", true);
        message.set("todoBefore", todos_to_json(turn.todos));  // so Regenerate can put the list back
        message.set("todoAfter", todos_to_json(todos));
    }
    if (stopped) message.set("stopped", true);
    if (!stopped && error) {
        message.set("error", error->message);
        message.set("errorKind", error->kind);
    }
    if (!stopped && !error) {
        Json u = Json::object();
        u.set("input", usage.input_tokens >= 0 ? Json(usage.input_tokens) : Json());
        u.set("output", usage.output_tokens >= 0 ? Json(usage.output_tokens) : Json());
        u.set("stopReason", usage.stop_reason.empty() ? Json() : Json(usage.stop_reason));
        message.set("usage", std::move(u));
    }
    try {
        store.mutate_chat(turn.chat_id, [&](Json& c) {
            c.find("messages")->push(message);
            if (todos_changed) c.set("todos", todos_to_json(todos));
        });
    } catch (const NotFound&) {
        // The chat was deleted while the reply was being written.
    } catch (const std::exception&) {
        if (!stopped) error = UpstreamError{"storage", "The reply could not be saved on this PC."};
    }
    active.remove(turn.chat_id, turn.cancel);

    Json last = Json::object();
    if (stopped) {
        last.set("t", "stopped");
        last.set("assistantId", turn.assistant_id);
    } else if (error) {
        last.set("t", "error");
        last.set("assistantId", turn.assistant_id);
        last.set("kind", error->kind);
        last.set("message", error->message);
    } else {
        last.set("t", "done");
        last.set("assistantId", turn.assistant_id);
        last.set("usage", message.at("usage"));
    }
    send(last);
}

}  // namespace aether
