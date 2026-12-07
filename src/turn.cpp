// Runs one chat turn: checks the message, saves it, then streams the bot's replies pass by pass.
// After each pass its tool blocks run. A timed run, or one with tools, goes on by itself until the
// bot is done, the time is up, or Stop is pressed (see work.h).
#include "turn.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <exception>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <system_error>
#include <thread>
#include <utility>
#include <vector>

#include "config.h"
#include "console.h"
#include "json.h"
#include "messages.h"
#include "notify.h"
#include "proactive.h"
#include "prompts.h"
#include "reminders.h"
#include "store.h"
#include "team.h"
#include "todos.h"
#include "tools.h"
#include "upstream.h"
#include "util.h"
#include "web.h"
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

// How many of the pages a pass's searches found may be opened afterwards (the list shown under the reply is shorter).
constexpr size_t kMaxFoundUrls = 100;

// Releases the chat unless the turn is handed over to run_turn.
struct Claim {
    ActiveStreams& active;
    const std::string& chat_id;
    CancelFlag flag;
    bool keep;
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

// The hidden request an introduction sends: the bot says hello, what it can do, and asks what the job is.
// It never asks for a name and never invents a project.
const char kIntroRequest[] =
    "Introduce yourself to me. Say hello, say briefly what you can do here, and ask what my job is. Do not guess my "
    "name, and do not invent a project.";

// The newer events carry "type" as well as "t", so a page that reads either one finds them.
Json event_of(const char* kind) {
    Json event = Json::object();
    event.set("t", kind);
    event.set("type", kind);
    return event;
}

Json usage_json(const Usage& usage) {
    Json out = Json::object();
    out.set("input", usage.input_tokens >= 0 ? Json(usage.input_tokens) : Json());
    out.set("output", usage.output_tokens >= 0 ? Json(usage.output_tokens) : Json());
    out.set("stopReason", usage.stop_reason.empty() ? Json() : Json(usage.stop_reason));
    return out;
}

// Adds a part of the system text, with a blank line between the parts.
void add_part(std::string& text, const std::string& part) {
    if (part.empty()) return;
    if (!text.empty()) text += "\n\n";
    text += part;
}

// The media type of an uploaded file, from its extension.
std::string media_of(const std::filesystem::path& file) {
    std::string ext = narrow(file.extension().wstring());
    if (!ext.empty()) ext.erase(0, 1);
    return media_type(ext);
}

ImageLoader image_loader(const Store& store) {
    return [&store](const std::string& id) -> std::optional<std::pair<std::string, std::string>> {
        const std::optional<std::filesystem::path> file = store.upload_file(id);
        std::string bytes;
        if (!file || !read_file(*file, bytes)) return std::nullopt;
        return std::make_pair(media_of(*file), base64_encode(bytes));
    };
}

// The lead's messages from the chat as it is saved: the teammates' answers are left out. Each answer reaches the lead
// in its next message, as a tool result, so the lead does not also read it as one of its own replies.
Json lead_history(const Json& chat) {
    Json messages = Json::array();
    for (const Json& message : chat.at("messages").items()) {
        if (message.get_str("from").empty()) messages.push(message);
    }
    return messages;
}

// The messages of a request, from the chat as it is saved. A local model reads text only and keeps less history.
Json build_messages(const Store& store, const Json& chat, bool local) {
    const ImageLoader load = image_loader(store);
    const Json messages = lead_history(chat);
    if (local) return build_api_messages(messages, load, 0, config::kLocalHistoryChars);
    return build_api_messages(messages, load);
}

// Regenerate takes back a reply, or a hidden round of a run. The introduction stays.
bool take_back(const Json& message) {
    if (message.get_str("role") == "assistant") return true;
    return message.at("hidden").boolean() && message.get_str("kind") != "intro";
}

// Regenerate takes back the replies at the end of the chat, and the hidden rounds between them, down to the message
// they answered. The to-do list goes back to what it was before that run, unless the person has changed it since.
// `none` is what the person is told when the chat has no message of theirs to answer.
void take_back_replies(Json& chat, const char* none) {
    std::optional<Json> before;  // the list before the earliest reply taken back
    std::optional<Json> after;   // the list after the latest reply taken back
    std::vector<std::string> tasks;    // the tasks whose answers are taken back (a team chat's)
    std::vector<std::string> replies;  // the replies taken back: a task they handed off goes too, answered or not
    while (true) {
        Json* list = chat.find("messages");
        if (!list || list->items().empty() || !take_back(list->items().back())) break;
        const Json& last = list->items().back();
        if (!last.get_str("task").empty()) tasks.push_back(last.get_str("task"));
        replies.push_back(last.get_str("id"));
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
        throw TurnError{400, none, "bad_request"};
    }
    if (before && after &&
        todos_to_json(todos_from_json(chat.at("todos"))).dump() == todos_to_json(todos_from_json(*after)).dump()) {
        chat.set("todos", todos_to_json(todos_from_json(*before)));
    }
    remove_tasks(chat, tasks, replies);  // the files the teammates wrote stay in the folder
}

// The name a first message gives its chat: its first line, or the name of its picture when it has no words.
std::string name_from(const std::string& text, const Json& attachments) {
    if (!text.empty()) return title_from(text);
    if (attachments.size() > 0) return "Image: " + attachments.items()[0].get_str("name");
    return kNewChatTitle;
}

// Edit puts new words in the person's last message, after take_back_replies took the answers to it back. The pictures
// the message has stay, and so does its place in the chat. The chat's name follows when the old words made it.
// edit_of, when it is given, is the id of the message the person means: it has to be that message.
void edit_last_message(Json& chat, const std::string& text, const std::string& edit_of) {
    Json* list = chat.find("messages");
    if (!list || list->items().empty()) throw TurnError{400, "There is no message to edit.", "bad_request"};
    Json& last = list->items().back();
    if (last.get_str("role") != "user" || last.at("hidden").boolean()) {
        throw TurnError{400, "There is no message to edit.", "bad_request"};  // the hello of a new bot is not theirs
    }
    // Another window, or a routine, may have written after the message the page was changing: the edit then changes
    // nothing (the chat is not saved), and the page gives the words back to the person.
    if (!edit_of.empty() && last.get_str("id") != edit_of) {
        throw TurnError{409, "The message you were changing is not your last one any more.", "conflict"};
    }
    const Json attachments = last.at("attachments");
    if (text.empty() && attachments.size() == 0) throw TurnError{400, "Type a message or attach an image.", "bad_request"};
    bool first = true;  // no message of the person's comes before it
    for (size_t i = 0; i + 1 < list->items().size(); ++i) {
        const Json& earlier = list->items()[i];
        if (earlier.get_str("role") == "user" && !earlier.at("hidden").boolean()) first = false;
    }
    const std::string before = last.get_str("text");
    last.set("text", text);
    if (text != before) last.set("edited", true);  // the same words again only ask for another answer
    if (first) {
        const std::string title = chat.get_str("title");
        if (title == name_from(before, attachments) || title == kNewChatTitle) {
            chat.set("title", name_from(text, attachments));
        }
    }
}

// What the person asked for, for the reminder each continuation message carries. Empty when there is none.
std::string person_task(const Store& store, const std::string& chat_id) {
    try {
        const Json chat = store.get_chat(chat_id);
        const std::vector<Json>& list = chat.at("messages").items();
        for (auto it = list.rbegin(); it != list.rend(); ++it) {
            if (it->get_str("role") == "user" && !it->at("hidden").boolean()) {
                return task_reminder(it->get_str("text"));
            }
        }
    } catch (const std::exception&) {
        // The chat is gone or unreadable: the reminder is left out.
    }
    return {};
}

// The person's latest message on one line, for a teammate to read as the goal of the project. Empty when there is none.
std::string person_goal(const Store& store, const std::string& chat_id) {
    try {
        const Json chat = store.get_chat(chat_id);
        const std::vector<Json>& list = chat.at("messages").items();
        for (auto it = list.rbegin(); it != list.rend(); ++it) {
            if (it->get_str("role") == "user" && !it->at("hidden").boolean()) {
                return short_line(it->get_str("text"), kProjectGoalChars);
            }
        }
    } catch (const std::exception&) {
        // The chat is gone or unreadable: the goal is left out.
    }
    return {};
}

// The bot's rules end with its to-do list. When the list changed during the run, the next pass gets the new rules.
void refresh_todos(Json& request, const TodoList& shown, const TodoList& now) {
    const std::string old_rules = todo_instructions(shown);
    const std::string new_rules = todo_instructions(now);
    if (old_rules == new_rules) return;
    std::string text = request.at("system").str();
    if (!old_rules.empty()) {
        if (text.size() < old_rules.size() ||
            text.compare(text.size() - old_rules.size(), old_rules.size(), old_rules) != 0) {
            return;
        }
        text.erase(text.size() - old_rules.size());
        if (text.size() >= 2 && text.compare(text.size() - 2, 2, "\n\n") == 0) text.erase(text.size() - 2);
    }
    add_part(text, new_rules);
    request.set("system", text);
}

// The filters a reply goes through, in order: tool, progress, done, the done marker, to-do and next.
// Each stage cuts its own blocks out of what the stage before it let through.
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
        if (whole) held += marker_.finish();  // a reply that was stopped or failed keeps no bit of a marker it was typing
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
    // Feeds the piece through one stage, then ends that stage.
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

// One thing a request reports while it streams, in the order it came: a piece of the reply, a piece of the thinking
// summary, the words of a web search, the pages a search found or the reply cites, or that a model on this PC took the
// reply over because Claude's usage limit was reached (text: the model's tag, why: the kind of limit).
struct Piece {
    enum class Kind { Text, Thought, Search, Sources, Fallback };
    Kind kind = Kind::Text;
    std::string text;
    std::string why;
    std::vector<Source> sources;
};

// The upstream request runs on its own thread, so Stop takes effect at once even while the model is silent. A stopped
// request finishes in the background and its words are dropped.
struct Pump {
    std::mutex lock;
    std::condition_variable wake;
    std::deque<Piece> pieces;
    std::atomic<bool> cancel{false};
    bool done = false;
    std::optional<UpstreamError> error;
    Usage usage;
};

// Starts one pass's request on its own thread. The pump collects what the thread reports. The thinking summary and the
// searches are only collected when the pass asked for them.
std::shared_ptr<Pump> start_pass(const Streamer& stream, const std::string& key, bool local, const Json& request,
                                 bool thoughts = false, bool searches = false) {
    auto pump = std::make_shared<Pump>();
    if (!run_detached([pump, stream, key, request, local, thoughts, searches] {
        Usage usage;
        std::optional<UpstreamError> error;
        const auto push = [&pump](Piece piece) {
            {
                std::lock_guard<std::mutex> guard(pump->lock);
                pump->pieces.push_back(std::move(piece));
            }
            pump->wake.notify_one();
        };
        if (thoughts) {
            usage.on_thought = [&push](const std::string& text) {
                Piece piece;
                piece.kind = Piece::Kind::Thought;
                piece.text = text;
                push(std::move(piece));
            };
        }
        if (searches) {
            usage.on_search = [&push](const std::string& query) {
                Piece piece;
                piece.kind = Piece::Kind::Search;
                piece.text = query;
                push(std::move(piece));
            };
            usage.on_sources = [&push](const std::vector<Source>& found) {
                Piece piece;
                piece.kind = Piece::Kind::Sources;
                piece.sources = found;
                push(std::move(piece));
            };
        }
        if (!local) {
            usage.on_fallback = [&push](const std::string& tag, const std::string& kind) {
                Piece piece;
                piece.kind = Piece::Kind::Fallback;
                piece.text = tag;
                piece.why = kind;
                push(std::move(piece));
            };
        }
        try {
            error = stream(
                key, request,
                [&](const std::string& piece) {
                    Piece text;
                    text.text = piece;
                    push(std::move(text));
                    return !pump->cancel.load();
                },
                [&pump] { return pump->cancel.load(); }, usage);
        } catch (...) {
            error = UpstreamError{local ? "local" : "other",
                                  local ? "Unexpected error while talking to the local model."
                                        : "Unexpected error while talking to Claude."};
        }
        // The callbacks point at this thread's own variables, so they do not outlive it.
        usage.on_thought = nullptr;
        usage.on_search = nullptr;
        usage.on_sources = nullptr;
        usage.on_fallback = nullptr;
        std::lock_guard<std::mutex> guard(pump->lock);
        pump->error = error;
        pump->usage = usage;
        pump->done = true;
        pump->wake.notify_one();
    })) {
        // No thread to be had: the pass ends at once with an error that the turn reports like any other.
        std::lock_guard<std::mutex> guard(pump->lock);
        pump->error = UpstreamError{local ? "local" : "other", "Could not start the request on this PC. Try again."};
        pump->done = true;
        pump->wake.notify_one();
    }
    return pump;
}

// The content of one text message: a single text block, as the Messages API takes it.
Json text_content(const std::string& text) {
    Json block = Json::object();
    block.set("type", "text");
    block.set("text", text);
    Json content = Json::array();
    content.push(std::move(block));
    return content;
}

// The request a teammate answers: its own model and instructions, and the lead's task as the one message. It gets no
// history, no tools and no timer, so it answers once.
Json teammate_request(const Teammate& mate, const std::string& lead_name, const std::string& task,
                      const HandoffRequest& asked) {
    Json message = Json::object();
    message.set("role", "user");
    // A send-back quotes the task and the teammate's earlier answer, because the teammate has no memory of its first
    // try.
    message.set("content", text_content(asked.redo_number > 0
                                            ? sendback_message(lead_name, asked.earlier_task, asked.earlier, task,
                                                               asked.round)
                                            : handoff_message(lead_name, task)));
    Json messages = Json::array();
    messages.push(std::move(message));
    Json request = Json::object();
    request.set("model", mate.local ? std::string(config::local_tag_of(mate.model)) : mate.model);
    request.set("max_tokens", config::kMaxOutputTokens);
    request.set("messages", std::move(messages));
    request.set("system", mate.system);
    return request;
}

// What a teammate's pass said, once it is over.
struct Words {
    std::string text;
    bool stopped = false;
    std::optional<UpstreamError> error;
};

// Collects a teammate's whole answer. Stop is seen at once, as it is in the lead's loop, and the rest is dropped.
Words wait_for_words(const std::shared_ptr<Pump>& pump, const std::atomic<bool>& cancel) {
    Words words;
    while (true) {
        std::deque<Piece> batch;
        bool done = false;
        {
            std::unique_lock<std::mutex> guard(pump->lock);
            pump->wake.wait_for(guard, std::chrono::milliseconds(50),
                                [&] { return !pump->pieces.empty() || pump->done; });
            batch.swap(pump->pieces);
            done = pump->done;
            if (done) words.error = pump->error;
        }
        for (const Piece& piece : batch) {
            if (piece.kind == Piece::Kind::Text) words.text += piece.text;
        }
        if (done) return words;
        if (cancel.load()) {
            pump->cancel.store(true);
            words.stopped = true;
            return words;
        }
    }
}

// What a teammate did for one task.
struct MateWork {
    std::string answer;              // the last words it wrote outside a tool block (empty when it wrote none)
    bool stopped = false;            // Stop was pressed
    std::optional<UpstreamError> error;
    std::vector<ToolResult> tools;   // each tool it ran, in order
};

// One message of a teammate's loop, as the Messages API takes it.
Json mate_message(const char* role, const std::string& text) {
    Json message = Json::object();
    message.set("role", role);
    message.set("content", text_content(text));
    return message;
}

// Runs a teammate on one task. Without file tools it is one message, and its words are the answer. With them it has up
// to kTeammatePasses messages: after each one the tool blocks it wrote run (ctx holds the team's folder), the results go
// back to it as its next message, and the last message has its tools off. on_tool is told about each result as it comes.
// Stop is seen at once, as it is in the lead's loop.
MateWork run_teammate(const Teammate& mate, const Streamer& stream, const std::string& key, Json request, bool tools,
                      ToolContext& ctx, const std::atomic<bool>& cancel,
                      const std::function<void(const ToolResult&)>& on_tool) {
    MateWork work;
    const int limit = tools ? kTeammatePasses : 1;
    Json messages = request.at("messages");
    for (int pass = 1; pass <= limit; ++pass) {
        request.set("messages", messages);
        const std::shared_ptr<Pump> pump = start_pass(stream, key, mate.local, request);
        const Words words = wait_for_words(pump, cancel);
        if (words.stopped) {
            work.stopped = true;
            return work;
        }
        if (words.error) {
            work.error = words.error;
            return work;
        }
        if (!tools) {
            work.answer = trim(words.text);
            return work;
        }
        TagFilter filter = make_tool_filter();
        std::string said = filter.feed(words.text);
        said += filter.finish(true);
        // The words of the latest message are the answer: the last message was asked to say what was made, and words
        // from earlier ones ("I will write the page") say what was planned, not what came of it.
        work.answer = trim(said);
        const std::vector<std::string>& blocks = filter.blocks();
        // No tool asked for, or no tools left: what it said is the answer.
        if (blocks.empty() || pass == limit) return work;

        std::vector<ToolResult> results;
        for (size_t i = 0; i < blocks.size(); ++i) {
            ToolResult result;
            ToolCall call;
            std::string problem;
            if (i >= static_cast<size_t>(kMaxToolsPerPass)) {
                result.label = "tool";
                result.text = "Only " + std::to_string(kMaxToolsPerPass) +
                              " tools run in one message, so this one did not run.";
                result.summary = result.text;
            } else if (!parse_tool_block(blocks[i], call, problem)) {
                result.label = "tool";
                result.text = problem;
                result.summary = problem;
            } else {
                result = run_tool(call, ctx);
            }
            results.push_back(result);
            work.tools.push_back(result);
            on_tool(result);
            if (cancel.load()) {
                work.stopped = true;
                return work;
            }
        }
        messages.push(mate_message("assistant", words.text));
        std::string next = render_results(results) + "\n\n";
        next += pass + 1 == limit ? "That was your last use of tools. Say what you made, in a few lines."
                                  : "Go on with your task. When it is done, say what you made, in a few lines.";
        messages.push(mate_message("user", next));
    }
    return work;
}

// What the bot showed besides its words in one pass: a summary of its thinking, the searches it made and the pages it
// found or cited. It is saved on the pass's message, and each part is sent to the page as it arrives.
struct Extras {
    std::string thought;
    int64_t started_ms = 0;         // when the pass began
    int64_t first_text_ms = -1;     // when its first word arrived
    int64_t thought_ms = 0;         // how long the thinking took: until the first word, else until the pass ended
    std::vector<std::string> queries;
    std::vector<Source> sources;
    std::vector<std::string> found_urls;  // every page a search found (sources keeps only kMaxSources of them)
    std::string fell_to;   // a model on this PC (its tag) wrote this pass because Claude's usage limit was reached
    std::string fell_why;  // which limit: "rate" or "credits"

    // The part of this piece of the summary that is kept (the summary stops at kMaxThoughtChars characters).
    std::string add_thought(const std::string& piece) {
        const size_t have = utf8_count(thought);
        if (have >= config::kMaxThoughtChars) return std::string();
        const std::string kept = utf8_prefix(piece, config::kMaxThoughtChars - have);
        thought += kept;
        return kept;
    }

    // The search words as they are saved, or nothing when they are empty or the pass has made enough searches.
    std::string add_query(const std::string& raw) {
        const std::string query = clean_line(raw, config::kMaxSearchQueryChars);
        if (query.empty() || queries.size() >= config::kMaxSearchQueries) return std::string();
        queries.push_back(query);
        return query;
    }

    // Adds the pages that are safe to show as links, once each. A page the reply cites counts as cited even when the
    // search found it first. Cited pages come first, then the others in the order found, and only kMaxSources stay.
    // True when the list changed.
    bool add_sources(const std::vector<Source>& found) {
        const std::vector<Source> before = sources;
        for (const Source& raw : found) {
            Source clean;
            if (!clean_source(raw.url, raw.title, clean.url, clean.title)) continue;
            clean.cited = raw.cited;
            if (found_urls.size() < kMaxFoundUrls &&
                std::find(found_urls.begin(), found_urls.end(), clean.url) == found_urls.end()) {
                found_urls.push_back(clean.url);
            }
            bool known = false;
            for (Source& have : sources) {
                if (have.url != clean.url) continue;
                known = true;
                if (clean.cited) have.cited = true;
                break;
            }
            if (!known) sources.push_back(std::move(clean));
        }
        std::stable_partition(sources.begin(), sources.end(), [](const Source& s) { return s.cited; });
        if (sources.size() > config::kMaxSources) sources.resize(config::kMaxSources);
        if (sources.size() != before.size()) return true;
        for (size_t i = 0; i < sources.size(); ++i) {
            if (sources[i].url != before[i].url || sources[i].cited != before[i].cited) return true;
        }
        return false;
    }

    void text_arrived(int64_t now) {
        if (first_text_ms < 0) first_text_ms = now;
    }

    // The pass is over: the thinking took until the first word, or until now when no word came.
    void finish(int64_t now) {
        const int64_t until = first_text_ms >= 0 ? first_text_ms : now;
        thought_ms = std::max<int64_t>(0, until - started_ms);
    }

    Json queries_json() const {
        Json out = Json::array();
        for (const std::string& query : queries) out.push(query);
        return out;
    }

    Json sources_json() const {
        Json out = Json::array();
        for (const Source& source : sources) {
            Json item = Json::object();
            item.set("url", source.url);
            item.set("title", source.title);
            item.set("cited", source.cited);
            out.push(std::move(item));
        }
        return out;
    }
};

}  // namespace

Turn start_turn(Store& store, ActiveStreams& active, const std::function<std::optional<std::string>()>& get_key,
                const LocalCheck& check_local, const std::string& lightning, const std::string& chat_id,
                const Json& body, const TurnOptions& options) {
    const Json* text_value = body.find("text");
    if (text_value && !text_value->is_string()) throw TurnError{400, "The message must be text.", "bad_request"};
    const std::string text = text_value ? trim(text_value->str()) : std::string();
    if (utf8_count(text) > config::kMaxTextChars) throw TurnError{413, "That message is too long.", "too_large"};
    const bool regenerate = body.at("regenerate").truthy();
    // Edit puts new words in the last message of the person's and answers it again: it is Regenerate with other words.
    const Json& want_edit = body.at("edit");
    if (!want_edit.is_null() && !want_edit.is_bool()) throw TurnError{400, "Edit must be true or false.", "bad_request"};
    const bool edit = want_edit.boolean();
    if (edit && regenerate) throw TurnError{400, "Edit and regenerate cannot be used together.", "bad_request"};
    // The page names the message it is changing (its id), so that an edit never lands on another one.
    const Json& want_edit_of = body.at("editOf");
    std::string edit_of;
    if (!want_edit_of.is_null()) {
        if (!want_edit_of.is_string() || trim(want_edit_of.str()).empty()) {
            throw TurnError{400, "Edit of must be the id of a message.", "bad_request"};
        }
        if (!edit) throw TurnError{400, "Edit of only goes with edit.", "bad_request"};
        edit_of = want_edit_of.str();
    }
    const bool intro = body.at("intro").boolean();
    // Think and Search are switches on the page. They are checked as they are written; a model on this PC and a Console
    // agent ignore them, as they have no such options.
    const Json& want_think = body.at("think");
    if (!want_think.is_null() && !want_think.is_bool()) {
        throw TurnError{400, "Think must be true or false.", "bad_request"};
    }
    const Json& want_search = body.at("search");
    if (!want_search.is_null() && !want_search.is_bool()) {
        throw TurnError{400, "Search must be true or false.", "bad_request"};
    }
    WorkPlan plan;
    std::string work_problem;
    if (!parse_work_request(body, options.minute_ms, plan, work_problem)) {
        throw TurnError{400, work_problem, "bad_request"};
    }

    const Json& raw = body.at("attachments");
    const std::string limit = "Attach up to " + std::to_string(config::kMaxImagesPerMessage) + " images.";
    if (!raw.is_null() && raw.truthy() && !raw.is_array()) throw TurnError{400, limit, "bad_request"};
    if (raw.is_array() && raw.size() > config::kMaxImagesPerMessage) throw TurnError{400, limit, "bad_request"};
    Json attachments = Json::array();
    if (raw.is_array()) {
        for (const Json& item : raw.items()) {
            const std::string id = item.get_str("id");
            const std::optional<std::filesystem::path> found = store.upload_file(id);
            if (!found) {
                throw TurnError{400, "An attached image is no longer available. Attach it again.", "bad_attachment"};
            }
            Json att = Json::object();
            att.set("id", id);
            att.set("name", clean_name(item.find("name")));
            att.set("mediaType", media_of(*found));
            attachments.push(std::move(att));
        }
    }
    if (intro && (regenerate || edit || !text.empty() || attachments.size() > 0)) {
        throw TurnError{400, "An introduction takes no message.", "bad_request"};
    }
    if (edit && attachments.size() > 0) {
        throw TurnError{400, "An edit changes the words only. The pictures stay.", "bad_request"};
    }
    // An edit with no words is checked against the message it changes: a message with pictures may lose its words.
    if (!intro && !regenerate && !edit && text.empty() && attachments.size() == 0) {
        throw TurnError{400, "Type a message or attach an image.", "bad_request"};
    }

    // Who answers: the chat's model, or its bot's. Decided before anything is saved.
    const Json first_look = store.get_chat(chat_id);  // throws NotFound
    std::optional<Json> bot = store.find_bot(first_look.get_str("botId"));
    if (!bot) bot = store.find_bot(config::kLightningBotId);

    // A team chat is led by its team's first bot, read now: the team may have changed since the chat was last used.
    // Checked here, before the claim, so a team that cannot run refuses the message and holds nothing.
    const std::string team_id = first_look.get_str("team");
    std::optional<Json> team;
    std::vector<Json> members;  // the team's bots, the lead first
    if (!team_id.empty()) {
        team = store.find_team(team_id);
        if (!team) throw TurnError{400, "That team no longer exists.", "bad_request"};
        const Json roster = store.bots();
        const std::string problem = team_problem(team->get_str("name"), team->at("bots"), roster);
        if (!problem.empty()) throw TurnError{400, problem, "bad_request"};
        for (const Json& id : team->at("bots").items()) {
            for (const Json& entry : roster.items()) {
                if (entry.get_str("id") == id.str()) {
                    members.push_back(entry);
                    break;
                }
            }
        }
        bot = members.front();
    }
    std::string model = first_look.get_str("model");
    if (!config::is_any_model(model)) model = bot ? bot->get_str("model") : config::kDefaultModel;
    const std::filesystem::path workspace = store.chat_workspace(chat_id);  // throws NotFound

    // A bot built on the Console answers through its agent there, with the saved key and no Aether tools. So does any bot
    // when the person switched on "all bots" in Settings, except in a team chat and on a model that runs on this PC.
    // The chat's session is kept only for the agent that made it: a different agent starts a new one.
    const Json no_console = Json::object();
    const Json& on_console = bot ? bot->at("consoleAgent") : no_console;
    const ConsoleChoice choice = choose_console(on_console.at("on").boolean(), on_console.get_str("agentId"),
                                                on_console.get_str("environmentId"), options.console_default,
                                                !team_id.empty(), config::is_local_model(model));
    const bool console_on = choice.on;
    ConsoleAgent console_agent;
    if (console_on) {
        console_agent.agent_id = choice.agent_id;
        console_agent.environment_id = choice.environment_id;
        const std::string made_for = first_look.get_str("consoleFor");
        // An edit or Regenerate takes replies back, and the session still remembers them: it starts a new one, which is
        // told the messages that are kept.
        if ((made_for.empty() || made_for == choice.agent_id + "|" + choice.environment_id) && !regenerate && !edit) {
            console_agent.session_id = first_look.get_str("consoleSession");
        }
    }
    if (console_on && attachments.size() > 0) {
        throw TurnError{400, choice.from_default
                                 ? "Your Console agent answers every bot (Settings, Console) and cannot see pictures yet. "
                                   "Remove the picture."
                                 : "A bot on the Console cannot see pictures yet. Remove the picture.",
                        "bad_request"};
    }
    const bool local = config::is_local_model(model) && !console_on;
    // A team's lead always has tools on, so its hand_off blocks run. Other tools still follow Settings.
    const bool tools_on = !console_on && (options.tools.enabled || !team_id.empty());

    std::optional<std::string> key;
    if (local) {
        if (attachments.size() > 0) {
            throw TurnError{400, "Local models cannot see pictures yet. Pick a Claude model, or remove the picture.",
                            "bad_request"};
        }
        if (const std::optional<TurnError> problem = check_local(std::string(config::local_tag_of(model)))) {
            throw *problem;
        }
    } else {
        try {
            key = get_key();
        } catch (const std::exception&) {
            throw TurnError{500, "The saved key could not be read on this PC. Save it again.", "key_unreadable"};
        }
        if (!key) throw TurnError{412, "Add your API key in Settings first.", "no_key"};
    }

    Claim claim{active, chat_id, active.add(chat_id), false};
    if (!claim.flag) {
        claim.keep = true;  // the running turn owns the claim
        const char* busy_text =
            local ? "The model is still answering this chat." : "Claude is still answering this chat.";
        throw TurnError{409, busy_text, "busy"};
    }

    const Json chat = store.mutate_chat(chat_id, [&](Json& c) {
        // A task left "working" by an earlier reply that ended without saving (the app closed) is over now.
        settle_tasks(c);
        if (regenerate || edit) {
            take_back_replies(c, edit ? "There is no message to edit." : "There is no message to answer again.");
            if (edit) edit_last_message(c, text, edit_of);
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
        if (!intro && c.get_str("title") == kNewChatTitle) c.set("title", name_from(text, attachments));
    });

    const TodoList todos = todos_from_json(chat.at("todos"));
    Json messages = build_messages(store, chat, local);
    if (messages.size() == 0) throw TurnError{400, "There is nothing to send yet.", "bad_request"};
    const std::vector<std::string> notes = bot ? bot_notes(*bot) : std::vector<std::string>();

    // The bot is read now, so an edit to its instructions applies to its older chats too (and an edit to Lightning's
    // reaches every bot built on it). The parts come in this order, and the to-do rules last of all.
    const std::optional<Json> lightning_bot = store.find_bot(config::kLightningBotId);
    const Json lightning_entry = lightning_bot ? *lightning_bot : Json();
    std::string system_text = bot ? compose_instructions(*bot, lightning_entry, lightning) : std::string();
    add_part(system_text, proactive_instructions(bot ? *bot : Json()));
    add_part(system_text, autonomy_instructions(bot ? *bot : Json()));
    if (options.skills) {
        const std::vector<Skill> own = bot ? options.skills->pick(skill_ids_of(bot->at("skills"))) : std::vector<Skill>();
        add_part(system_text, skills_block(own, options.skills->pick(skill_ids_of(chat.at("skills")))));
    }
    if (plan.on) add_part(system_text, work_instructions(plan, local));
    if (tools_on) add_part(system_text, tools_instructions(options.tools, local, notes));
    // Search: Claude may search the web a few times while it answers. Only a reply from Claude itself takes it, and only
    // then is the bot told how to work with the web.
    const bool search = want_search.boolean() && !local && !console_on && !intro;
    // With Settings letting bots open web pages, the rules for working with the web also say how to read the pages a
    // search finds and follow their links.
    if (search) add_part(system_text, web_instructions(!console_on && options.tools.enabled && options.tools.web));
    // The teammates keep their own model and instructions, and each answers for the lead. The lead's team block lists
    // them, so it knows whom it can hand a task to and how. The to-do rules stay last.
    std::vector<Teammate> teammates;
    std::vector<TeamMember> listed;
    const std::string lead_name = bot ? bot->get_str("name") : std::string();
    const std::string team_name = team ? team->get_str("name") : std::string();
    for (size_t i = 1; i < members.size(); ++i) {
        const Json& mate = members[i];
        Teammate entry;
        entry.id = mate.get_str("id");
        entry.name = mate.get_str("name");
        const std::string own_model = mate.get_str("model");
        entry.model = config::is_any_model(own_model) ? own_model : std::string(config::kDefaultModel);
        entry.local = config::is_local_model(entry.model);
        entry.system = compose_instructions(mate, lightning_entry, lightning);
        add_part(entry.system, autonomy_instructions(mate));
        if (options.skills) {
            add_part(entry.system, skills_block(options.skills->pick(skill_ids_of(mate.at("skills"))), {}));
        }
        add_part(entry.system, teammate_line(lead_name, team_name));
        listed.push_back(TeamMember{entry.name, bot_instructions(mate, lightning)});
        teammates.push_back(entry);
    }
    // With Settings letting bots use files, the teammates work in the team's folder, and the lead is told how to run a
    // project there. Otherwise a teammate answers once, with no tools, as before.
    const bool teammate_files = team && options.tools.enabled && options.tools.files;
    if (team) add_part(system_text, team_block(team_name, listed, teammate_files));
    if (teammate_files) add_part(system_text, lead_project_block());
    if (team && options.tools.enabled && options.tools.history && !teammates.empty()) {
        add_part(system_text, lead_history_block());
    }
    add_part(system_text, todo_instructions(todos));

    Json request = Json::object();
    request.set("model", local ? std::string(config::local_tag_of(model)) : model);
    request.set("max_tokens", config::kMaxOutputTokens);
    request.set("messages", std::move(messages));
    request.set("system", system_text);
    // Think: Claude thinks as hard as "high" and writes a summary of its thinking, which the page shows above the reply.
    // Only a reply from Claude itself takes it (or Search, above).
    const bool think = want_think.boolean() && !local && !console_on && !intro;
    if (think) {
        Json thinking = Json::object();
        thinking.set("type", "adaptive");
        thinking.set("display", "summarized");
        request.set("thinking", std::move(thinking));
        Json output = Json::object();
        output.set("effort", "high");
        request.set("output_config", std::move(output));
    }
    if (search) {
        Json tool = Json::object();
        tool.set("type", "web_search_20250305");
        tool.set("name", "web_search");
        tool.set("max_uses", config::kSearchesPerReply);
        Json tools = Json::array();
        tools.push(std::move(tool));
        request.set("tools", std::move(tools));
    }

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
    if (console_on && bot) {
        // The agent is told who the bot is: its own instructions (Lightning's built-in text stays out, as the agent is
        // Lightning), its notes and its rules. Sent with the session's first message and again when any of it changes.
        const std::string own = bot_instructions(*bot, lightning);
        const bool lightnings_own = own == trim(lightning) || own == trim(unix_newlines(lightning));
        std::string rules = proactive_instructions(*bot);
        add_part(rules, autonomy_instructions(*bot));
        console_agent.briefing =
            console_briefing(bot->get_str("name"), lightnings_own ? std::string() : console_instructions(own), notes, rules);
        console_agent.briefed = first_look.get_str("consoleBriefing");
    }
    turn.console_agent = console_agent;
    turn.tools_on = tools_on;
    turn.think = think;
    turn.search = search;
    turn.work = plan;
    turn.workspace = workspace;
    turn.notes = notes;
    turn.team_id = team_id;
    turn.team_name = team_name;
    turn.teammates = std::move(teammates);
    turn.teammate_files = teammate_files;
    return turn;
}

void run_turn(Store& store, ActiveStreams& active, const Streamer& stream, const Turn& turn,
              const TurnOptions& options, const std::function<bool(const Json&)>& emit) {
    bool connected = true;
    std::mutex send_lock;  // teammates working at the same time send their events from their own threads
    const auto send = [&](const Json& event) {
        const std::lock_guard<std::mutex> guard(send_lock);
        if (!connected) return;
        if (!emit(event)) {
            // The page has gone: treat it as Stop, and keep what was written so far.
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
    ctx.chat_id = turn.chat_id;
    ctx.cancel = turn.cancel.get();
    ctx.now_ms = options.now_ms;
    ctx.rng = options.rng;
    for (const Teammate& mate : turn.teammates) {
        ctx.teammate_names.push_back(mate.name);
        ctx.teammate_ids.push_back(mate.id);
    }
    // read_page: the pages this reply reads and the addresses it may open. It starts from the chat (what the person
    // wrote, what searches found, what earlier replies showed) and each pass adds its own search sources below. The
    // addresses a read shows are saved on the message that carries its result, so a later reply may open them too.
    std::set<std::string> saved_seen;
    if (turn.tools_on && options.tools.enabled && options.tools.web) {
        ctx.web = std::make_shared<WebSession>(options.web_policy, turn.local);
        ctx.web_fetch = options.web_fetch;
        try {
            ctx.web->seed_from_chat(store.get_chat(turn.chat_id));
        } catch (const std::exception&) {
            // Without the chat the bot can still open what the person writes next and what searches find.
        }
    }

    const std::string task = person_task(store, turn.chat_id);
    Json request = turn.request;
    TodoList todos = turn.todos;  // the list as the run goes on
    TodoList shown = turn.todos;  // the list the bot's rules show it
    std::string pass_id = turn.assistant_id;
    std::string last_id = turn.assistant_id;
    bool stopped = false;
    std::optional<UpstreamError> error;
    Usage usage;
    std::atomic<bool> chat_gone{false};  // teammates working at the same time may both see the chat go

    // A hand_off: the teammate works on the task on this thread, and its answer is saved to the team chat at once. With
    // file tools it may write, read and list files in the team's folder first. The task is kept as a record in the chat
    // from the moment the teammate starts, and the page is told each time the record changes. Stop, or a chat that is
    // gone, ends the reply as a whole: the flag stops the run after this pass's tool blocks.
    std::atomic<bool> handed_off_stopped{false};
    const std::string goal = turn.teammates.empty() ? std::string() : person_goal(store, turn.chat_id);
    // The hand-offs of one message work at the same time, but their records go on the board in block order, whichever
    // teammate starts first. A hand-off waits for its place (asked.order) before it makes its record, and passes the place
    // on when the record is made, or when it gives up before that.
    PlaceLine line;  // how many hand-offs of the message are past their record
    // A model on this PC answers one request at a time, so the teammates that use one take turns (see below). The
    // others work at the same time as ever.
    std::timed_mutex pc_gate;
    const HandoffFn hand_off = [&](const HandoffRequest& asked) -> HandoffOutcome {
        const size_t index = asked.teammate;
        const std::string& job = asked.job;
        HandoffOutcome outcome;
        OwnPlace place(line);
        line.wait_for(asked.order);
        const auto stop = [&]() -> HandoffOutcome {
            outcome.stopped = true;
            handed_off_stopped = true;
            return outcome;
        };
        if (turn.cancel->load() || chat_gone) return stop();
        const Teammate& mate = turn.teammates[index];
        // A Claude teammate needs the saved key: the lead's copy when the lead is on Claude, else read it now.
        std::string key = turn.key;
        if (!mate.local && key.empty()) {
            std::optional<std::string> saved;
            try {
                if (options.get_key) saved = options.get_key();
            } catch (const std::exception&) {
                outcome.problem = "The saved key could not be read on this PC. Save it again.";
                return outcome;
            }
            if (!saved) {
                outcome.problem = "Add your API key in Settings first.";
                return outcome;
            }
            key = *saved;
        }
        const Streamer& mate_stream = mate.local ? options.local_stream : options.claude_stream;
        if (!mate_stream) {
            outcome.problem = "This PC cannot reach the model right now.";
            return outcome;
        }

        // The task's record. A record that cannot be saved does not stop the work; a chat that is gone does.
        const std::string task_id = new_id();
        outcome.task_id = task_id;
        Json task_record =
            new_task(task_id, mate.id, mate.name, job, now_iso(), asked.round, asked.redo_of, turn.assistant_id);
        const auto keep_task = [&]() {
            try {
                store.mutate_chat(turn.chat_id, [&](Json& c) { upsert_task(c, task_record); });
            } catch (const NotFound&) {
                chat_gone = true;
                turn.cancel->store(true);  // the folder went with the chat, so nothing more is written to it
            } catch (const std::exception&) {
                // The record is a nicety: the teammate's answer is still saved below.
            }
            Json event = event_of("task");
            event.set("task", task_record);
            send(event);
        };
        // The record's last state. The page hears of it before the answer, which the "handoff" event carries.
        const auto settle_task = [&](const char* status, const std::string& note) {
            task_record.set("status", status);
            task_record.set("note", note);
            task_record.set("finished", now_iso());
            keep_task();
        };
        // Whatever goes wrong from here on, the record must not stay "working": the board says the teammate failed, and
        // the lead is told so, as it is for any other failure. An answer that was already saved stays as it is (then
        // only the news to the page failed).
        const auto broke = [&]() -> HandoffOutcome {
            if (outcome.answered) return outcome;
            outcome.problem = "The teammate could not finish this task.";
            try {
                settle_task("failed", short_line(outcome.problem, kTaskNoteChars));
            } catch (...) {
                // keep_task saves the record before it tells the page, so the board is right even now
            }
            return outcome;
        };
        try {
            keep_task();
            place.pass();
            if (chat_gone) return stop();

            // The teammate's request: its own model and words, and the lead's task as the one message. With file tools
            // it is also told about the project as it stands now: what was asked, what the others did, and the files
            // there.
            Json mate_request = teammate_request(mate, turn.bot_name, job, asked);
            if (turn.teammate_files) {
                std::string system = mate.system;
                std::vector<ProjectTask> before;
                try {
                    for (ProjectTask& item : project_tasks(store.get_chat(turn.chat_id))) {
                        if (item.id != task_id) before.push_back(std::move(item));
                    }
                } catch (const std::exception&) {
                    // Without the list of earlier tasks the teammate still has the files and the goal.
                }
                std::vector<ProjectFile> files;
                const Json listing = workspace_listing(turn.workspace);
                for (const Json& file : listing.items()) {
                    files.push_back(
                        ProjectFile{file.get_str("path"), static_cast<uint64_t>(file.at("size").integer())});
                }
                add_part(system, teammate_project_block(turn.bot_name, goal, before, files));
                add_part(system, teammate_tools_instructions(mate.local));
                mate_request.set("system", system);
            }
            ToolContext mate_ctx;
            mate_ctx.settings = options.tools;
            mate_ctx.workspace = turn.workspace;
            mate_ctx.store = &store;
            mate_ctx.bot_id = mate.id;
            mate_ctx.bot_name = mate.name;
            mate_ctx.cancel = turn.cancel.get();
            mate_ctx.now_ms = options.now_ms;
            mate_ctx.rng = options.rng;
            mate_ctx.teammate = true;

            std::vector<std::string>& written = outcome.files;  // the files the teammate wrote, each once
            const auto on_tool = [&](const ToolResult& result) {
                Json chip = Json::object();
                chip.set("name", result.name);
                chip.set("label", result.label);
                chip.set("ok", result.ok);
                chip.set("summary", result.summary);
                task_record.find("tools")->push(std::move(chip));
                if (result.ok && !result.path.empty() &&
                    std::find(written.begin(), written.end(), result.path) == written.end()) {
                    written.push_back(result.path);
                    task_record.find("files")->push(result.path);
                }
                keep_task();
            };
            // The record is made (in block order) and the teammate waits here for its turn on the PC. Stop ends the
            // wait.
            std::unique_lock<std::timed_mutex> pc_turn(pc_gate, std::defer_lock);
            if (mate.local) {
                while (!turn.cancel->load() && !chat_gone && !pc_turn.try_lock_for(std::chrono::milliseconds(50))) {
                }
                if (turn.cancel->load() || chat_gone) {
                    settle_task("stopped", "");
                    return stop();
                }
            }
            const MateWork work = run_teammate(mate, mate_stream, key, mate_request, turn.teammate_files, mate_ctx,
                                               *turn.cancel, on_tool);
            if (pc_turn.owns_lock()) pc_turn.unlock();  // the next teammate on the PC may ask now

            if (work.stopped) {
                settle_task("stopped", "");
                return stop();
            }
            if (work.error) {
                settle_task("failed", short_line(work.error->message, kTaskNoteChars));
                outcome.problem = work.error->message;
                return outcome;
            }
            std::string answer = clip_answer(work.answer);
            if (answer.empty()) answer = quiet_answer(outcome.files);
            settle_task("done", short_line(answer, kTaskNoteChars));
            if (chat_gone) return stop();
            Json saved_message = Json::object();
            saved_message.set("id", new_id());
            saved_message.set("role", "assistant");
            saved_message.set("text", answer);
            saved_message.set("from", mate.id);
            saved_message.set("from_name", mate.name);
            saved_message.set("task", task_id);
            if (asked.round > 1) saved_message.set("round", asked.round);
            saved_message.set("created", now_iso());
            if (const Json* chips = task_record.find("tools"); chips && chips->size() > 0) {
                saved_message.set("tools", *chips);
            }
            try {
                store.mutate_chat(turn.chat_id, [&](Json& c) { c.find("messages")->push(saved_message); });
            } catch (const NotFound&) {
                chat_gone = true;  // the chat was deleted while the teammate was answering
                return stop();
            } catch (const std::exception&) {
                outcome.problem = "The answer could not be saved on this PC.";
                return outcome;
            }
            Json event = event_of("handoff");
            event.set("from", mate.id);
            event.set("name", mate.name);
            event.set("text", answer);
            event.set("taskId", task_id);
            if (asked.round > 1) event.set("round", asked.round);
            event.set("tools", *task_record.find("tools"));
            event.set("files", *task_record.find("files"));
            outcome.answered = true;  // the answer is saved: the lead has it even if the page cannot be told
            outcome.answer = answer;
            send(event);
            return outcome;
        } catch (const std::exception&) {
            return broke();
        } catch (...) {
            return broke();
        }
    };
    // Only a team chat has teammates to hand a task to. A normal chat keeps handoff empty, so hand_off
    // answers that it works only in a team chat.
    if (!turn.teammates.empty()) ctx.handoff = hand_off;

    // Only a timed run has a clock to show, so only it sends "work" events. Tool-only runs are followed by their
    // "tool" and "auto" events, and every run starts with "start" as before.
    if (timed) {
        Json event = event_of("work");
        event.set("work", run.snapshot(now_of()));
        send(event);
    }

    while (true) {
        const int pass = run.pass();
        const bool counted = run.active();  // the messages of a run say which pass they are
        ctx.handoffs_pass_left = kHandoffsPerPass;  // each message of the reply may hand off this many tasks
        last_id = pass_id;
        Json start = Json::object();
        start.set("t", "start");
        start.set("assistantId", pass_id);
        start.set("model", turn.model);
        send(start);

        // The pass's clock starts before its request does, so the thinking time never misses the first moments.
        Extras extras;
        extras.started_ms = now_of();
        const std::shared_ptr<Pump> pump = start_pass(stream, turn.key, turn.local, request, turn.think, turn.search);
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
            std::deque<Piece> batch;
            bool done = false;
            {
                std::unique_lock<std::mutex> guard(pump->lock);
                pump->wake.wait_for(guard, std::chrono::milliseconds(50),
                                    [&] { return !pump->pieces.empty() || pump->done; });
                batch.swap(pump->pieces);
                done = pump->done;
                if (done) {
                    pass_error = pump->error;
                    pass_usage = pump->usage;
                }
            }
            for (const Piece& piece : batch) {
                switch (piece.kind) {
                    case Piece::Kind::Text:
                        extras.text_arrived(now_of());
                        show(chain.feed(piece.text));
                        apply_blocks();
                        break;
                    case Piece::Kind::Thought: {
                        // The thinking summary never goes through the filters: whatever it says, no tool runs from it.
                        const std::string kept = extras.add_thought(piece.text);
                        if (kept.empty()) break;
                        Json event = event_of("thought");
                        event.set("text", kept);
                        send(event);
                        break;
                    }
                    case Piece::Kind::Search: {
                        const std::string query = extras.add_query(piece.text);
                        if (query.empty()) break;
                        Json event = event_of("search");
                        event.set("query", query);
                        send(event);
                        break;
                    }
                    case Piece::Kind::Sources:
                        if (extras.add_sources(piece.sources)) {
                            Json event = event_of("sources");
                            event.set("sources", extras.sources_json());
                            send(event);
                        }
                        break;
                    case Piece::Kind::Fallback: {
                        // Claude's limit is reached: the page says so now, and the saved reply keeps it.
                        extras.fell_to = piece.text;
                        extras.fell_why = piece.why;
                        Json event = event_of("fallback");
                        event.set("model", extras.fell_to);
                        event.set("why", extras.fell_why);
                        send(event);
                        break;
                    }
                }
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
        extras.finish(now_of());

        // A block that was never closed counts only if the reply ended properly.
        const bool whole = !stopped && !error;
        show(chain.finish(whole));
        apply_blocks();
        // A reply that had a to-do list or next-step buttons ends at its words, not at the blank lines the blocks left.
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

        // A plain answer is not a run: no timer, no tools asked for, and nothing before it. Only the messages of a run
        // say which pass they are, so an ordinary reply carries no "Pass 1" and no note about how it ended.
        const bool in_run = counted && (timed || pass > 1 || !chain.tool_blocks().empty());

        Json message = Json::object();
        message.set("id", pass_id);
        message.set("role", "assistant");
        message.set("text", visible);
        message.set("ts", now_iso());
        if (in_run) message.set("pass", pass);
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
        if (!extras.thought.empty()) {
            message.set("thought", extras.thought);
            message.set("thoughtMs", static_cast<long long>(extras.thought_ms));
        }
        if (!extras.queries.empty()) message.set("searches", extras.queries_json());
        if (!extras.sources.empty()) message.set("sources", extras.sources_json());
        if (!extras.fell_to.empty()) {
            Json fell = Json::object();
            fell.set("model", extras.fell_to);
            fell.set("why", extras.fell_why);
            message.set("fellBack", std::move(fell));
        }
        // The switches this reply was asked with, so the page can still say so when Claude refused the request.
        if (turn.think) message.set("think", true);
        if (turn.search) message.set("search", true);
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
            if (!stopped) error = UpstreamError{"other", "The reply could not be saved on this PC."};
        }
        report.failed = error.has_value() && !stopped;

        // What this pass's searches found may be opened. A pass that fell back to a model on this PC gets shorter pages.
        if (ctx.web) {
            for (const std::string& url : extras.found_urls) ctx.web->allow(url);
            if (!extras.fell_to.empty()) ctx.web->set_small_model(true);
        }

        // The <tool> blocks run once the reply is whole and saved. Each gets a result, even when it is refused.
        const std::vector<std::string>& calls = chain.tool_blocks();
        std::vector<ToolResult> results;
        if (whole && !error && !chat_gone) {
            // A result is kept for the bot and shown to the page as a chip, in block order.
            const auto give = [&](const ToolResult& result) {
                results.push_back(result);
                Json event = event_of("tool");
                event.set("pass", pass);
                event.set("name", result.name);
                event.set("label", result.label);
                event.set("ok", result.ok);
                event.set("summary", result.summary);
                if (!result.url.empty()) {  // a page that was read: the chip links to it
                    event.set("url", result.url);
                    event.set("title", result.title);
                }
                send(event);
            };
            // Block i runs as a hand_off: it reads fine, is within the limit and tools are on.
            const auto is_hand_off = [&](size_t i, ToolCall& call) {
                std::string problem;
                return i < static_cast<size_t>(kMaxToolsPerPass) && turn.tools_on && !run.final_pass() &&
                       parse_tool_block(calls[i], call, problem) && call.name == "hand_off";
            };
            // Hand-offs that stand next to each other are one batch. They are checked in order (so the limits fall on the
            // same blocks every time), the teammates then work at the same time, and the results are given in block
            // order. A block of any other kind ends the batch and runs after the teammates have finished, so it can read
            // what they wrote.
            const auto hand_off_batch = [&](const std::vector<ToolCall>& batch) {
                std::vector<HandoffPlan> plans;
                for (const ToolCall& block : batch) plans.push_back(plan_hand_off(block, ctx));
                std::vector<HandoffOutcome> outcomes(plans.size());
                const auto work = [&](size_t k) {
                    try {
                        outcomes[k] = ctx.handoff(plans[k].request);
                    } catch (...) {
                        outcomes[k] = HandoffOutcome();
                        outcomes[k].problem = "The teammate could not finish this task.";
                    }
                };
                std::vector<size_t> ready;
                for (size_t k = 0; k < plans.size(); ++k) {
                    if (plans[k].ready) {
                        plans[k].request.order = ready.size();
                        ready.push_back(k);
                    }
                }
                line.reset();
                std::vector<std::thread> workers;
                workers.reserve(ready.size());  // no thread is made before there is room for it in the list
                // However this ends, every worker is joined before the things it uses (plans, outcomes, line) go away.
                struct Joiner {
                    std::vector<std::thread>& threads;
                    void join_all() {
                        for (std::thread& worker : threads) {
                            if (worker.joinable()) worker.join();
                        }
                    }
                    ~Joiner() { join_all(); }
                } joiner{workers};
                std::vector<size_t> waiting;  // no thread to spare for these: they work on this thread, after the first
                for (size_t n = 1; n < ready.size(); ++n) {
                    try {
                        workers.emplace_back(work, ready[n]);
                    } catch (const std::exception&) {  // no thread could be made (a system_error), or no memory for it
                        waiting.push_back(ready[n]);
                    }
                }
                if (!ready.empty()) work(ready[0]);
                for (const size_t k : waiting) work(k);
                joiner.join_all();
                for (size_t k = 0; k < plans.size(); ++k) {
                    give(plans[k].ready ? finish_hand_off(plans[k], outcomes[k], ctx) : plans[k].refused);
                }
            };
            size_t i = 0;
            while (i < calls.size()) {
                ToolCall call;  // parse_tool_block starts every read from an empty call
                if (is_hand_off(i, call)) {
                    std::vector<ToolCall> batch{call};
                    size_t next = i + 1;
                    ToolCall more;
                    while (next < calls.size() && is_hand_off(next, more)) {
                        batch.push_back(more);
                        ++next;
                    }
                    hand_off_batch(batch);
                    i = next;
                    continue;
                }
                ToolResult result;
                std::string problem;
                if (i >= static_cast<size_t>(kMaxToolsPerPass)) {
                    result.label = "tool";
                    result.text = "Only " + std::to_string(kMaxToolsPerPass) +
                                  " tools run in one reply, so this one did not run.";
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
                give(result);
                ++i;
            }
        }
        Json used = Json::array();
        Json seen_now = Json::array();  // the addresses this pass's page reads showed the bot (saved on the next message)
        for (const ToolResult& result : results) {
            if (result.ok) ++report.tools_ok;
            Json item = Json::object();
            item.set("name", result.name);
            item.set("label", result.label);
            item.set("ok", result.ok);
            item.set("summary", result.summary);
            if (!result.url.empty()) {
                item.set("url", result.url);
                item.set("title", result.title);
            }
            used.push(std::move(item));
            for (const std::string& address : result.seen) {
                if (seen_now.size() >= kWebSeenPerRead) break;
                if (saved_seen.insert(address).second) seen_now.push(address);
            }
        }
        // Stop pressed while a teammate was answering, a page was being opened or tests were running ends the reply, as
        // a Stop does at any other time: nothing more is asked of the model.
        if (handed_off_stopped || (!results.empty() && turn.cancel->load())) {
            stopped = true;
            report.stopped = true;
        }
        report.tools_asked = static_cast<int>(calls.size());
        if (chat_gone) break;

        const Decision decision = run.end_pass(report, now_of());
        const bool ends = decision.next == Next::Stop;
        // The last message of a run says why the run ended. A timed run always says; a run that only used tools says
        // when it ended for another reason than being done (it stopped, failed or ran out of rounds), since "finished"
        // is what every answer is.
        const bool says_end = ends && in_run && (timed || decision.reason != "finished");
        if (!results.empty() || says_end) {
            // The pass's message gets its tool chips, and its end note.
            try {
                store.mutate_chat(turn.chat_id, [&](Json& c) {
                    for (Json& item : c.find("messages")->items()) {
                        if (item.get_str("id") != pass_id) continue;
                        if (!results.empty()) {
                            item.set("tools", used);
                            if (seen_now.size() > 0) item.set("seen", seen_now);  // what its page reads showed the bot
                        }
                        if (says_end) {
                            Json ended = Json::object();
                            ended.set("reason", decision.reason);
                            ended.set("text", end_reason_text(decision.reason));
                            if (timed) ended.set("timed", true);  // a timed run is a job: the page offers its thumbs when it finished
                            item.set("ended", std::move(ended));
                        }
                        break;
                    }
                });
            } catch (const NotFound&) {
                chat_gone = true;
            } catch (const std::exception&) {
                // The chips and the end note are a nicety: the bot still gets the results in its next message.
            }
        }
        if (chat_gone) break;

        if (ends) {
            if (timed) {
                Json event = event_of("work");
                event.set("work", run.outcome(decision.reason, report.summary, now_of()));
                send(event);
            }
            // Only a timed run tells the person by a notice when it is finished or out of time.
            const bool ended_well = decision.reason == "finished" || decision.reason == "time";
            if (timed && ended_well && !turn.work.continuous && options.notifier) {
                const std::string name = turn.bot_name.empty() ? std::string("The bot") : turn.bot_name;
                const std::string title =
                    name + (decision.reason == "time" ? " ran out of time" : " finished");
                const std::string text =
                    report.summary.empty() ? end_reason_text(decision.reason) : report.summary;
                options.notifier->notify(title, text, "work");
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
        info.todos = todo_stats(todos);  // the list as the bot just left it (the person's ticks are in it too)
        std::string kind = "final";
        std::string label = "Final pass";
        if (!final_pass) {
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
            error = UpstreamError{"other", "The reply could not be saved on this PC."};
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
            error = UpstreamError{"other", "The chat could not be read on this PC."};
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
