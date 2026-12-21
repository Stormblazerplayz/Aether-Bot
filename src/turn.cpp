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
    // Claude API model reads it. A Claude plan reply can go to the API key instead (plan_out.h): the setting "api"
    // does it from the start, and the "Use the API key" button (viaApi) does it once.
    const bool plan_chosen = config::is_plan_model_id(chosen);
    const plan_out::Choice choice =
        plan_out::choice_or_default(saved_text(store.root() / "settings.json", "whenPlanRunsOut", ""));
    const std::string api_model =
        plan_out::api_model_or_default(saved_text(store.root() / "settings.json", "apiModel", ""));
    const bool once_api = body.at("viaApi").truthy();
    const bool via_api = plan_chosen && plan_out::starts_on_api(choice, once_api);
    std::optional<std::string> key;
    std::string fallback_key;  // the saved key, kept for a plan reply that runs out (ask and switch)
    if (config::is_local_model_id(chosen) || (plan_chosen && !via_api)) {
        key = std::string("local-model");
        if (plan_chosen && (choice == plan_out::Choice::ask || choice == plan_out::Choice::switch_over)) {
            try {
                if (std::optional<std::string> saved = get_key()) fallback_key = *saved;
            } catch (const std::exception&) {
                // No readable key: a plan reply that runs out then just says so.
            }
        }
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
    const std::string chat_model = model;
    if (via_api) model = api_model;  // the reply goes to the API key with the API model (see above)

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
    const plan_out::After if_plan_out =
        plan_chosen && !via_api ? plan_out::after_plan_out(choice) : plan_out::After::show_error;
    // The line above the reply when it goes to the API key: why, and with which model (plan_out.h).
    const std::string api_line =
        plan_out::api_reply_note(plan_chosen && via_api, once_api, choice, claude_model_label(api_model));
    return Turn{chat_id, new_id(), model, *key, std::move(request), claim.flag, chat_model,
                if_plan_out, fallback_key, api_model, api_line};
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
    std::atomic<size_t> pieces{0};  // text pieces sent so far: a plan reply may go on with the API key only before any
    std::string fallback_note;      // set when a plan reply goes on with the API key; shown above the reply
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
    if (!turn.api_note.empty()) {
        // The reply goes to the API key: the line above the reply says so.
        Json note = Json::object();
        note.set("t", "note");
        note.set("text", turn.api_note);
        send(note);
    }

    auto pump = std::make_shared<Pump>();
    std::thread([pump, upstream, key = turn.key, request = turn.request, fallback = turn.if_plan_out,
                 fallback_key = turn.api_key, api_model = turn.api_model] {
        Usage usage;
        // One request to Claude. Text pieces reach the page as they come, and a stop ends the request.
        const auto attempt = [&](const std::string& use_key, const Json& use_request) -> std::optional<UpstreamError> {
            try {
                return upstream.stream(
                    use_key, use_request,
                    [&](const std::string& piece) {
                        {
                            std::lock_guard<std::mutex> guard(pump->lock);
                            pump->texts.push_back(piece);
                        }
                        pump->pieces.fetch_add(1);
                        pump->wake.notify_one();
                        return !pump->cancel.load();
                    },
                    [&] { return pump->cancel.load(); }, usage);
            } catch (const std::exception&) {
                return UpstreamError{"other", "Unexpected error while talking to Claude."};
            }
        };
        std::optional<UpstreamError> error = attempt(key, request);
        // The plan is used up before any text came, and the setting is "switch": the same question goes to the API key.
        if (error && error->kind == "plan_out" && fallback == plan_out::After::switch_to_api && !fallback_key.empty() &&
            pump->pieces.load() == 0 && !pump->cancel.load()) {
            {
                std::lock_guard<std::mutex> guard(pump->lock);
                pump->fallback_note = plan_out::api_switch_note(claude_model_label(api_model));
            }
            pump->wake.notify_one();
            Json api_request = request;
            api_request.set("model", api_model);
            error = attempt(fallback_key, api_request);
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
    std::string fallback_note;  // the note of a plan reply that went on with the API key (the thread sets it)
    while (true) {
        std::deque<std::string> batch;
        bool done = false;
        std::string new_note;
        {
            std::unique_lock<std::mutex> guard(pump->lock);
            pump->wake.wait_for(guard, std::chrono::milliseconds(50), [&] {
                return !pump->texts.empty() || pump->done || (fallback_note.empty() && !pump->fallback_note.empty());
            });
            batch.swap(pump->texts);
            done = pump->done;
            if (done) {
                error = pump->error;
                usage = pump->usage;
            }
            if (fallback_note.empty() && !pump->fallback_note.empty()) {
                fallback_note = pump->fallback_note;
                new_note = fallback_note;
            }
        }
        if (!new_note.empty()) {
            Json note = Json::object();
            note.set("t", "note");
            note.set("text", new_note);
            send(note);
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
        if (!found.model.empty() && !turn.request.find("aetherToolsOnly")) switch_to = switch_model_id(turn.chat_model, found.model);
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
    // The line above the reply: only when it goes to the API key for a plan (start_turn, and the fallback above).
    const std::string reply_note = !turn.api_note.empty() ? turn.api_note : fallback_note;
    if (!reply_note.empty()) message.set("apiNote", reply_note);
    if (!stopped && error) {
        message.set("error", error->message);
        message.set("errorKind", error->kind);
        // A used-up plan with a saved key: the page offers to answer with the key for this one reply.
        if (error->kind == "plan_out" && turn.if_plan_out == plan_out::After::offer_api && !turn.api_key.empty()) {
            message.set("offerApi", Json(true));
        }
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
        if (error->kind == "plan_out" && message.at("offerApi").truthy()) last.set("offerApi", Json(true));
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
