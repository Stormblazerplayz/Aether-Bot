#include "agent.h"

#include <algorithm>

#include "util.h"

namespace aether::agent {

namespace {

const char* const kActions[] = {"create", "model", "message", "delete"};

std::string default_permission(const std::string& action) { return action == "delete" ? "ask" : "allow"; }

std::string clip(const std::string& text, size_t max_points) { return utf8_prefix(trim(text), max_points); }

// A short title from the goal: its first line, at most 60 characters.
std::string title_of(const std::string& goal) {
    std::string first = goal.substr(0, goal.find('\n'));
    first = collapse_spaces(first);
    return utf8_prefix(first, 60);
}

std::string next_id(Board& b) { return "t" + std::to_string(++b.counter); }

Thread* find_mut(Board& b, const std::string& id) {
    for (Thread& t : b.threads)
        if (t.id == id) return &t;
    return nullptr;
}

size_t live_count(const Board& b) { return b.threads.size(); }

Result fail(const std::string& why) {
    Result r;
    r.error = why;
    return r;
}

Result ask(Board& b, Pending p, long long now) {
    if (b.pending.size() >= kMaxPending) return fail("Too many requests are waiting for an answer.");
    p.id = "p" + std::to_string(++b.counter);
    p.at_ms = now;
    Result r;
    r.asked = true;
    r.id = p.id;
    b.pending.push_back(std::move(p));
    return r;
}

Json thread_json(const Thread& t) {
    Json o = Json::object();
    o.set("id", t.id);
    o.set("title", t.title);
    o.set("goal", t.goal);
    o.set("model", t.model);
    o.set("status", t.status);
    o.set("created", t.created_ms);
    o.set("updated", t.updated_ms);
    o.set("lastStep", t.last_step_ms);
    o.set("steps", t.steps);
    o.set("errors", t.errors);
    o.set("chatId", t.chat_id);
    Json inbox = Json::array();
    for (const Message& m : t.inbox) {
        Json mj = Json::object();
        mj.set("at", m.at_ms);
        mj.set("from", m.from);
        mj.set("text", m.text);
        mj.set("read", m.read);
        inbox.push(std::move(mj));
    }
    o.set("inbox", std::move(inbox));
    Json notes = Json::array();
    for (const std::string& n : t.notes) notes.push(n);
    o.set("notes", std::move(notes));
    return o;
}

Thread thread_from(const Json& o) {
    Thread t;
    t.id = o.get_str("id");
    t.title = o.get_str("title");
    t.goal = o.get_str("goal");
    t.model = o.get_str("model");
    t.status = o.get_str("status", "active");
    if (t.status != "active" && t.status != "paused" && t.status != "done" && t.status != "archived") t.status = "paused";
    t.created_ms = o.at("created").integer();
    t.updated_ms = o.at("updated").integer();
    t.last_step_ms = o.at("lastStep").integer();
    t.steps = static_cast<int>(o.at("steps").integer());
    t.errors = static_cast<int>(o.at("errors").integer());
    t.chat_id = o.get_str("chatId");
    for (const Json& m : o.at("inbox").items()) {
        Message msg;
        msg.at_ms = m.at("at").integer();
        msg.from = m.get_str("from");
        msg.text = m.get_str("text");
        msg.read = m.at("read").boolean(false);
        t.inbox.push_back(std::move(msg));
    }
    for (const Json& n : o.at("notes").items())
        if (n.is_string()) t.notes.push_back(n.str());
    return t;
}

}  // namespace

bool is_action(const std::string& action) {
    for (const char* a : kActions)
        if (action == a) return true;
    return false;
}

std::string permission_of(const Board& b, const std::string& action) {
    for (const auto& [name, value] : b.permissions)
        if (name == action) return value;
    return default_permission(action);
}

bool set_permission(Board& b, const std::string& action, const std::string& value) {
    if (!is_action(action) || (value != "allow" && value != "ask")) return false;
    for (auto& [name, v] : b.permissions) {
        if (name == action) {
            v = value;
            return true;
        }
    }
    b.permissions.emplace_back(action, value);
    return true;
}

Json to_json(const Board& b) {
    Json o = Json::object();
    Json threads = Json::array();
    for (const Thread& t : b.threads) threads.push(thread_json(t));
    o.set("threads", std::move(threads));
    Json archived = Json::array();
    for (const Thread& t : b.archived) archived.push(thread_json(t));
    o.set("archived", std::move(archived));
    Json pending = Json::array();
    for (const Pending& p : b.pending) {
        Json pj = Json::object();
        pj.set("id", p.id);
        pj.set("action", p.action);
        pj.set("threadId", p.thread_id);
        pj.set("detail", p.detail);
        pj.set("goal", p.goal);
        pj.set("model", p.model);
        pj.set("at", p.at_ms);
        pending.push(std::move(pj));
    }
    o.set("pending", std::move(pending));
    Json perms = Json::object();
    for (const char* a : kActions) perms.set(a, permission_of(b, a));
    o.set("permissions", std::move(perms));
    o.set("counter", b.counter);
    o.set("running", b.running);
    return o;
}

Board from_json(const Json& j) {
    Board b;
    if (!j.is_object()) return b;
    for (const Json& t : j.at("threads").items()) {
        Thread th = thread_from(t);
        if (!th.id.empty() && b.threads.size() < kMaxActive) b.threads.push_back(std::move(th));
    }
    for (const Json& t : j.at("archived").items()) {
        Thread th = thread_from(t);
        if (!th.id.empty() && b.archived.size() < kMaxArchived) b.archived.push_back(std::move(th));
    }
    for (const Json& p : j.at("pending").items()) {
        Pending pe;
        pe.id = p.get_str("id");
        pe.action = p.get_str("action");
        pe.thread_id = p.get_str("threadId");
        pe.detail = p.get_str("detail");
        pe.goal = p.get_str("goal");
        pe.model = p.get_str("model");
        pe.at_ms = p.at("at").integer();
        if (!pe.id.empty() && is_action(pe.action) && b.pending.size() < kMaxPending) b.pending.push_back(std::move(pe));
    }
    const Json& perms = j.at("permissions");
    if (perms.is_object())
        for (const std::string& key : perms.keys()) set_permission(b, key, perms.at(key).str());
    b.counter = static_cast<int>(j.at("counter").integer());
    b.running = j.at("running").boolean(false);
    return b;
}

const Thread* find(const Board& b, const std::string& id) {
    for (const Thread& t : b.threads)
        if (t.id == id) return &t;
    return nullptr;
}

Result create_thread(Board& b, const std::string& goal_in, const std::string& model, long long now, const ModelCheck& valid) {
    const std::string goal = clip(goal_in, kMaxText);
    if (goal.empty()) return fail("A thread needs a goal.");
    if (!valid(model)) return fail("That model is not one Aether knows.");
    if (live_count(b) >= kMaxActive) return fail("There are already " + std::to_string(kMaxActive) + " threads. Finish or delete one first.");
    if (permission_of(b, "create") == "ask") {
        Pending p;
        p.action = "create";
        p.goal = goal;
        p.model = model;
        p.detail = "Start a thread: " + title_of(goal);
        return ask(b, std::move(p), now);
    }
    Thread t;
    t.id = next_id(b);
    t.title = title_of(goal);
    t.goal = goal;
    t.model = model;
    t.created_ms = t.updated_ms = now;
    Result r;
    r.ok = true;
    r.id = t.id;
    b.threads.push_back(std::move(t));
    return r;
}

Result set_model(Board& b, const std::string& id, const std::string& model, long long now, const ModelCheck& valid) {
    Thread* t = find_mut(b, id);
    if (!t) return fail("There is no such thread.");
    if (!valid(model)) return fail("That model is not one Aether knows.");
    if (permission_of(b, "model") == "ask") {
        Pending p;
        p.action = "model";
        p.thread_id = id;
        p.model = model;
        p.detail = "Switch \"" + t->title + "\" to " + model;
        return ask(b, std::move(p), now);
    }
    t->model = model;
    t->updated_ms = now;
    Result r;
    r.ok = true;
    r.id = id;
    return r;
}

Result message(Board& b, const std::string& id, const std::string& from, const std::string& text_in, long long now) {
    Thread* t = find_mut(b, id);
    if (!t) return fail("There is no such thread.");
    const std::string text = clip(text_in, kMaxText);
    if (text.empty()) return fail("A message needs some words.");
    if (permission_of(b, "message") == "ask") {
        Pending p;
        p.action = "message";
        p.thread_id = id;
        p.goal = text;
        p.detail = "Send a message to \"" + t->title + "\"";
        return ask(b, std::move(p), now);
    }
    // Silent: it goes to the thread's inbox. It never reaches the user.
    Message m;
    m.at_ms = now;
    m.from = clip(from.empty() ? "aether" : from, 40);
    m.text = text;
    t->inbox.push_back(std::move(m));
    while (t->inbox.size() > kMaxInbox) t->inbox.erase(t->inbox.begin());
    t->updated_ms = now;
    Result r;
    r.ok = true;
    r.id = id;
    return r;
}

Result remove(Board& b, const std::string& id, long long now) {
    Thread* t = find_mut(b, id);
    if (!t) return fail("There is no such thread.");
    if (permission_of(b, "delete") == "ask") {
        Pending p;
        p.action = "delete";
        p.thread_id = id;
        p.detail = "Delete \"" + t->title + "\" (it is kept in the archive)";
        // One request per thread is enough.
        for (const Pending& q : b.pending) {
            if (q.action == "delete" && q.thread_id == id) {
                Result r;
                r.asked = true;
                r.id = q.id;
                return r;
            }
        }
        return ask(b, std::move(p), now);
    }
    Thread gone = std::move(*t);
    b.threads.erase(b.threads.begin() + (t - b.threads.data()));
    gone.status = "archived";
    gone.updated_ms = now;
    b.archived.push_back(std::move(gone));
    while (b.archived.size() > kMaxArchived) b.archived.erase(b.archived.begin());
    // Requests about a thread that is gone are dropped.
    b.pending.erase(std::remove_if(b.pending.begin(), b.pending.end(), [&](const Pending& p) { return p.thread_id == id; }),
                    b.pending.end());
    Result r;
    r.ok = true;
    r.id = id;
    return r;
}

Result set_status(Board& b, const std::string& id, const std::string& status, long long now) {
    Thread* t = find_mut(b, id);
    if (!t) return fail("There is no such thread.");
    if (status != "active" && status != "paused" && status != "done") return fail("A thread can be active, paused or done.");
    t->status = status;
    t->updated_ms = now;
    Result r;
    r.ok = true;
    r.id = id;
    return r;
}

Result resolve(Board& b, const std::string& pending_id, bool approve, bool always, long long now, const ModelCheck& valid) {
    auto it = std::find_if(b.pending.begin(), b.pending.end(), [&](const Pending& p) { return p.id == pending_id; });
    if (it == b.pending.end()) return fail("That request is not waiting any more.");
    const Pending p = *it;
    b.pending.erase(it);
    if (!approve) {
        Result r;
        r.ok = true;
        r.id = pending_id;
        return r;
    }
    // Approved: run it with the action allowed for this one time (or from now on).
    const std::string before = permission_of(b, p.action);
    set_permission(b, p.action, "allow");
    Result r;
    if (p.action == "create") r = create_thread(b, p.goal, p.model, now, valid);
    else if (p.action == "model") r = set_model(b, p.thread_id, p.model, now, valid);
    else if (p.action == "message") r = message(b, p.thread_id, "you", p.goal, now);
    else r = remove(b, p.thread_id, now);
    if (!always) set_permission(b, p.action, before);
    return r;
}

std::vector<std::string> due(const Board& b, long long now) {
    std::vector<const Thread*> ready;
    for (const Thread& t : b.threads)
        if (t.status == "active" && (t.steps == 0 || now >= t.last_step_ms + kStepGapMs)) ready.push_back(&t);  // a new thread starts at once
    std::sort(ready.begin(), ready.end(), [](const Thread* a, const Thread* c) { return a->last_step_ms < c->last_step_ms; });
    std::vector<std::string> out;
    for (const Thread* t : ready) {
        if (out.size() >= kMaxDue) break;
        out.push_back(t->id);
    }
    return out;
}

void record_step(Board& b, const std::string& id, const std::string& note, bool finished, long long now) {
    Thread* t = find_mut(b, id);
    if (!t) return;
    ++t->steps;
    t->errors = 0;
    t->last_step_ms = now;
    t->updated_ms = now;
    for (Message& m : t->inbox) m.read = true;
    const std::string n = clip(note, 300);
    if (!n.empty()) t->notes.push_back(n);
    if (finished) {
        t->status = "done";
    } else if (t->steps >= kMaxSteps) {
        t->status = "done";
        t->notes.push_back("Stopped after " + std::to_string(kMaxSteps) + " steps (the limit for one thread).");
    }
    while (t->notes.size() > kMaxNotes) t->notes.erase(t->notes.begin());
}

void record_failure(Board& b, const std::string& id, const std::string& why, long long now) {
    Thread* t = find_mut(b, id);
    if (!t) return;
    ++t->errors;
    t->last_step_ms = now;
    t->updated_ms = now;
    t->notes.push_back("A step failed: " + clip(why, 200));
    if (t->errors >= kErrorsBeforePause) {
        t->status = "paused";
        t->notes.push_back("Paused after " + std::to_string(kErrorsBeforePause) + " failed steps in a row.");
    }
    while (t->notes.size() > kMaxNotes) t->notes.erase(t->notes.begin());
}

void set_chat_id(Board& b, const std::string& id, const std::string& chat_id) {
    if (Thread* t = find_mut(b, id)) t->chat_id = chat_id;
}

void set_running(Board& b, bool on) { b.running = on; }

std::string step_prompt(const Thread& t, const std::vector<std::string>& tools) {
    std::string out = "You are a background thread of Aether, named \"" + t.title + "\". Nobody is watching this chat live.\n\n";
    out += "Your goal:\n" + t.goal + "\n\n";
    std::string unread;
    for (const Message& m : t.inbox)
        if (!m.read) unread += "- from " + m.from + ": " + m.text + "\n";
    if (!unread.empty()) out += "Messages for you since your last step:\n" + unread + "\n";
    if (!t.notes.empty()) {
        out += "What you did in your last steps:\n";
        const size_t from = t.notes.size() > 4 ? t.notes.size() - 4 : 0;
        for (size_t i = from; i < t.notes.size(); ++i) out += "- " + t.notes[i] + "\n";
        out += "\n";
    }
    out += "Tools you may use now:";
    if (tools.empty()) out += " none";
    for (size_t i = 0; i < tools.size(); ++i) out += (i ? ", " : " ") + tools[i];
    out += ".\n\nThis is step " + std::to_string(t.steps + 1) + " of at most " + std::to_string(kMaxSteps) + ". ";
    out += "Do ONE small step toward the goal. Do not repeat an earlier step. If you need something you may not do, say what you need. ";
    out += "End your reply with one line that starts with \"Progress:\" saying what you did. ";
    out += "If the goal is complete, start that line with \"Done:\" instead.";
    return out;
}

bool reply_says_done(const std::string& reply) {
    size_t pos = 0;
    while (pos <= reply.size()) {
        size_t end = reply.find('\n', pos);
        if (end == std::string::npos) end = reply.size();
        const std::string line = trim(reply.substr(pos, end - pos));
        if (line.rfind("Done:", 0) == 0) return true;
        pos = end + 1;
    }
    return false;
}

}  // namespace aether::agent
