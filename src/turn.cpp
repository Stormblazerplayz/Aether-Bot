#include "turn.h"

#include <chrono>
#include <condition_variable>
#include <deque>
#include <thread>

#include "config.h"
#include "messages.h"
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

// The hidden message an introduction sends: the bot greets the person first. It is saved in the chat marked "hidden"
// so the page does not show it, and it stays in the history so the reply that follows it has the message it answers.
const char kIntroRequest[] =
    "Say a short, friendly hello. Say that you are Aether and that you can help with questions, writing, planning "
    "and code. Then offer to help. Do not ask me a question, do not guess my name and do not invent a project.";

Turn start_turn(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& get_key,
                const std::string& lightning, const std::string& chat_id, const Json& body) {
    const Json* text_value = body.find("text");
    if (text_value && !text_value->is_string()) throw TurnError{400, "The message must be text.", "bad_request"};
    std::string text = text_value ? trim(text_value->str()) : "";
    if (utf8_count(text) > config::kMaxTextChars) throw TurnError{413, "That message is too long.", "too_large"};
    bool regenerate = body.at("regenerate").truthy();
    const bool intro = body.at("intro").truthy();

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
        throw TurnError{400, "An introduction takes no message of its own.", "bad_request"};
    }
    if (!regenerate && !intro && text.empty() && attachments.size() == 0) {
        throw TurnError{400, "Type a message or attach an image.", "bad_request"};
    }

    // The model this turn will use, worked out the same way as below.
    Json current = store.get_chat(chat_id);
    std::string chosen = current.get_str("model");
    if (!config::is_model(chosen)) {
        std::optional<Json> owner = store.find_bot(current.get_str("botId"));
        if (!owner) owner = store.find_bot(config::kLightningBotId);
        chosen = owner ? owner->get_str("model") : config::kDefaultModel;
    }

    // A model on this PC, or a Claude model run through Claude Code, needs no saved key; only a
    // Claude API model reads it.
    std::optional<std::string> key;
    if (config::is_local_model_id(chosen) || config::is_plan_model_id(chosen)) {
        key = std::string("local-model");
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
        throw TurnError{409, "Claude is still answering this chat.", "busy"};
    }

    Json chat = store.mutate_chat(chat_id, [&](Json& c) {
        std::vector<Json>& messages = c.find("messages")->items();
        if (regenerate) {
            if (!messages.empty() && messages.back().get_str("role") == "assistant") messages.pop_back();
            if (messages.empty() || messages.back().get_str("role") != "user") {
                throw TurnError{400, "There is no message to answer again.", "bad_request"};
            }
            return;
        }
        if (intro) {
            // Only a chat that has never been spoken in gets a hello, and it is not the title's first words.
            if (!messages.empty()) throw TurnError{409, "This chat already has messages.", "has_messages"};
            Json hello = Json::object();
            hello.set("id", new_id());
            hello.set("role", "user");
            hello.set("text", std::string(kIntroRequest));
            hello.set("attachments", Json::array());
            hello.set("ts", now_iso());
            hello.set("hidden", Json(true));
            messages.push_back(std::move(hello));
            return;
        }
        Json message = Json::object();
        message.set("id", new_id());
        message.set("role", "user");
        message.set("text", text);
        message.set("attachments", attachments);
        message.set("ts", now_iso());
        messages.push_back(std::move(message));
        if (c.get_str("title") == kNewChatTitle) {
            c.set("title", !text.empty() ? title_from(text) : "Image: " + attachments.items()[0].get_str("name"));
        }
    });

    // The bot is read now, so an edit to its instructions applies to its older chats too.
    std::optional<Json> bot = store.find_bot(chat.get_str("botId"));
    if (!bot) bot = store.find_bot(config::kLightningBotId);
    std::string model = chat.get_str("model");
    if (!config::is_model(model)) model = bot ? bot->get_str("model") : config::kDefaultModel;

    ImageLoader load = [&](const std::string& id) -> std::optional<std::pair<std::string, std::string>> {
        auto found = store.upload_file(id);
        std::string bytes;
        if (!found || !read_file(*found, bytes)) return std::nullopt;
        return std::make_pair(media_type(narrow(found->extension().wstring()).substr(1)), base64_encode(bytes));
    };
    Json messages = build_api_messages(chat.at("messages"), load);
    if (messages.size() == 0) throw TurnError{400, "There is nothing to send yet.", "bad_request"};

    Json request = Json::object();
    request.set("model", model);
    request.set("max_tokens", config::kMaxOutputTokens);
    request.set("messages", std::move(messages));
    std::string system = bot ? bot_instructions(*bot, lightning) : std::string();
    if (!system.empty()) request.set("system", system);

    claim.keep = true;
    return Turn{chat_id, new_id(), model, *key, std::move(request), claim.flag};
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

void run_turn(Store& store, ActiveStreams& active, const Upstream& upstream, const Turn& turn,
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
    std::thread([pump, upstream, key = turn.key, request = turn.request] {
        Usage usage;
        std::optional<UpstreamError> error;
        try {
            error = upstream.stream(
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
            error = UpstreamError{"other", "Unexpected error while talking to Claude."};
        }
        std::lock_guard<std::mutex> guard(pump->lock);
        pump->error = error;
        pump->usage = usage;
        pump->done = true;
        pump->wake.notify_one();
    }).detach();

    std::string text;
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
            text += piece;
            Json delta = Json::object();
            delta.set("t", "delta");
            delta.set("text", piece);
            send(delta);
        }
        if (done) break;
        if (turn.cancel->load()) {
            stopped = true;
            pump->cancel.store(true);
            break;
        }
    }

    Json message = Json::object();
    message.set("id", turn.assistant_id);
    message.set("role", "assistant");
    message.set("text", text);
    message.set("ts", now_iso());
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
        store.mutate_chat(turn.chat_id, [&](Json& c) { c.find("messages")->push(message); });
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
