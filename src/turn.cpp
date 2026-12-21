#include "turn.h"

#include <cmath>
#include <cstdlib>

#include <chrono>
#include <condition_variable>
#include <deque>
#include <thread>

#include "agent.h"
#include "config.h"
#include "eta.h"
#include "history.h"
#include "corrections_store.h"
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

Turn start_turn(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& get_key,
                const std::string& lightning, const std::string& chat_id, const Json& body, bool hidden) {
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
            // Pins the person dropped on the image: where (percent from the left and top) and what they said.
            if (item.at("pins").is_array()) {
                Json pins = Json::array();
                for (const Json& p : item.at("pins").items()) {
                    if (pins.size() >= 10) break;
                    if (!p.at("x").is_number() || !p.at("y").is_number()) continue;
                    auto pct = [](const Json& v) {
                        // Json keeps whole numbers and fractions apart; its text form reads either one.
                        double raw = std::strtod(v.dump().c_str(), nullptr);
                        raw = raw < 0 ? 0 : raw > 100 ? 100 : raw;
                        return std::round(raw * 10) / 10;
                    };
                    Json pin = Json::object();
                    pin.set("x", Json(pct(p.at("x"))));
                    pin.set("y", Json(pct(p.at("y"))));
                    pin.set("note", utf8_prefix(trim(p.get_str("note")), 300));
                    pins.push(std::move(pin));
                }
                if (pins.size() > 0) att.set("pins", std::move(pins));
            }
            attachments.push(std::move(att));
        }
    }
    if (!regenerate && text.empty() && attachments.size() == 0) {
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
        throw TurnError{409, "Aether is still answering this chat.", "busy"};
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
        Json message = Json::object();
        message.set("id", new_id());
        message.set("role", "user");
        message.set("text", text);
        message.set("attachments", attachments);
        message.set("ts", now_iso());
        if (hidden) message.set("hidden", true);
        messages.push_back(std::move(message));
        if (!hidden && c.get_str("title") == kNewChatTitle) {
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
    // Only the newest part of the chat that fits the limit is sent; the cut is never a reply first.
    const size_t history_chars =
        config::is_local_model_id(model) ? config::kMaxLocalHistoryChars : config::kMaxHistoryChars;
    Json messages = build_api_messages(trim_history(chat.at("messages"), history_chars), load);
    if (messages.size() == 0) throw TurnError{400, "There is nothing to send yet.", "bad_request"};

    Json request = Json::object();
    request.set("model", model);
    request.set("max_tokens", config::kMaxOutputTokens);
    request.set("messages", std::move(messages));
    const bool voice = !chat.get_str("voiceFor").empty();
    std::string system = voice ? voice_instructions() : (bot ? bot_instructions(*bot, lightning) : std::string());
    if (voice) {
        // A voice session may use only the tools its chat names (web search). The list is checked again where tools run.
        Json only = Json::array();
        for (const Json& name : chat.at("toolsOnly").items()) only.push(name);
        request.set("aetherToolsOnly", std::move(only));
    }
    if (!voice) {
        const std::string directives = reply_directive_instructions(claude_model_label(model));
        system = system.empty() ? directives : system + "\n\n" + directives;
    }
    // Every reply that starts or reports work ends with an ETA line in Eastern time (eta.h). Settings can turn this off.
    if (!voice && saved_flag(store.root() / "settings.json", "etaOnWork", true)) {
        const std::string eta_rule = eta::rule_text();
        system = system.empty() ? eta_rule : system + "\n\n" + eta_rule;
    }
    if (!voice && (config::is_plan_model_id(model) || config::is_local_model_id(model))) {
        // These models cannot call the whats_new tool, so the change list comes with the question.
        std::string latest;
        const Json& all_messages = chat.at("messages");
        for (size_t i = all_messages.size(); i-- > 0;) {
            if (all_messages.items()[i].get_str("role") == "user" && !all_messages.items()[i].at("hidden").is_bool()) {
                latest = all_messages.items()[i].get_str("text");
                break;
            }
        }
        const std::string news = whats_new_context(latest);
        if (!news.empty()) system = system.empty() ? news : system + "\n\n" + news;
    }
    const std::string own = saved_system_prompt(store.root() / "settings.json");
    if (!own.empty()) system = system.empty() ? own : system + "\n\n" + own;
    const std::string about = profile_instructions(saved_profile(store.root() / "settings.json"));
    if (!about.empty()) system = system.empty() ? about : system + "\n\n" + about;
    // The person's corrections, kept as rules: every answer and every hand-off checks them first (corrections.h). A
    // damaged corrections file must never stop an answer, so a failure here sends the answer without the rules.
    try {
        const std::string rules = corrections_store::rules_for_answer(store.root(), now_iso());
        if (!rules.empty()) system = system.empty() ? rules : system + "\n\n" + rules;
    } catch (const std::exception&) {
        // Nothing to send: the answer goes out as it would without the corrections memory.
    }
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

    // The reply may hold [[react:NAME]] or [[no_reply]]: they are taken out of the text and acted on.
    std::string reaction;
    std::string switch_to;
    bool silent = false;
    if (!stopped && !error) {
        const ReplyDirectives found = parse_reply_directives(text);
        if (found.silent || !found.reaction.empty() || found.text != text) {
            reaction = found.reaction;
            silent = found.silent || (found.text.empty() && !found.reaction.empty());
            text = found.text;
            // Never leave the person with nothing: a silent reply needs a reaction to show; otherwise say a few words.
            if (silent && reaction.empty() && text.empty()) { silent = false; text = "Okay, nothing more to add on that. Ask me anything else."; }
        }
        if (!found.model.empty() && !turn.request.find("aetherToolsOnly")) switch_to = switch_model_id(turn.model, found.model);
    }

    // A reply that ran tools is work, so it ends with its ETA line when the model left that line out (eta.h).
    if (!stopped && !error && saved_flag(store.root() / "settings.json", "etaOnWork", true)) {
        const eta::Work work = usage.tool_uses == 0 ? eta::Work::none
                               : (agent::reply_says_done(text) ? eta::Work::finished : eta::Work::started);
        const int64_t now_s =
            std::chrono::duration_cast<std::chrono::seconds>(std::chrono::system_clock::now().time_since_epoch()).count();
        text = eta::ensure_eta(text, work, now_s, eta::kDefaultEstimateMinutes);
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
        store.mutate_chat(turn.chat_id, [&](Json& c) {
            std::vector<Json>& all = c.find("messages")->items();
            if (!reaction.empty()) {
                // The emoji goes on the person's latest message (not on a call note).
                for (size_t k = all.size(); k-- > 0;) {
                    if (all[k].get_str("role") == "user" && !all[k].at("note").truthy()) {
                        all[k].set("reaction", reaction);
                        break;
                    }
                }
            }
            if (!silent) all.push_back(message);
            if (!switch_to.empty()) {
                c.set("model", switch_to);
                Json note = Json::object();
                note.set("id", new_id());
                note.set("role", "user");
                note.set("note", true);
                note.set("text", "Aether switched to " + claude_model_label(switch_to));
                note.set("ts", now_iso());
                all.push_back(std::move(note));
            }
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
        if (!reaction.empty()) last.set("reaction", reaction);
        if (silent) last.set("silent", Json(true));
        if (!switch_to.empty()) last.set("model", switch_to);
    }
    send(last);
}

}  // namespace aether
