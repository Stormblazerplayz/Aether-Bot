#include "work.h"

#include <algorithm>
#include <cctype>
#include <set>

#include "util.h"

namespace aether::work {

namespace {

const char* kStatuses[] = {"idle", "working", "stopped", "finished", "stuck", "failed"};

std::vector<std::string> words_of(const std::string& text) {
    std::vector<std::string> out;
    std::string word;
    for (unsigned char c : text) {
        if (std::isalnum(c) || c >= 0x80) {
            word += static_cast<char>(std::tolower(c));
        } else if (!word.empty()) {
            out.push_back(word);
            word.clear();
        }
    }
    if (!word.empty()) out.push_back(word);
    return out;
}

std::set<std::string> triples(const std::string& text) {
    std::vector<std::string> w = words_of(text);
    std::set<std::string> out;
    if (w.size() < 3) {
        if (!w.empty()) {
            std::string all;
            for (const std::string& x : w) all += x + " ";
            out.insert(all);
        }
        return out;
    }
    for (size_t i = 0; i + 2 < w.size(); ++i) out.insert(w[i] + " " + w[i + 1] + " " + w[i + 2]);
    return out;
}

bool is_tool_line(const std::string& line) {
    std::string t = trim(line);
    return t.size() >= 4 && t.front() == '_' && t.compare(t.size() - 2, 2, "._") == 0;
}

}  // namespace

Json to_json(const State& s) {
    Json j = Json::object();
    j.set("active", s.active);
    j.set("status", s.status);
    j.set("reason", s.reason);
    j.set("goal", s.goal);
    j.set("model", s.model);
    j.set("startedAt", s.started_ms);
    j.set("endsAt", s.ends_ms);
    j.set("steps", static_cast<long long>(s.steps));
    j.set("stalls", static_cast<long long>(s.stalls));
    j.set("errors", static_cast<long long>(s.errors));
    Json notes = Json::array();
    for (const StepNote& n : s.notes) {
        Json o = Json::object();
        o.set("step", static_cast<long long>(n.step));
        o.set("at", n.at_ms);
        o.set("summary", n.summary);
        notes.push(std::move(o));
    }
    j.set("notes", std::move(notes));
    Json recent = Json::array();
    for (const std::string& r : s.recent) recent.push(r);
    j.set("recent", std::move(recent));
    Json queued = Json::array();
    for (const std::string& q : s.queued) queued.push(q);
    j.set("queued", std::move(queued));
    return j;
}

State from_json(const Json& j) {
    State s;
    if (!j.is_object()) return s;
    s.status = j.get_str("status");
    if (std::find(std::begin(kStatuses), std::end(kStatuses), s.status) == std::end(kStatuses)) s.status = "idle";
    s.active = j.at("active").boolean(false) && s.status == "working";
    s.reason = j.get_str("reason");
    s.goal = utf8_prefix(j.get_str("goal"), kMaxGoalChars);
    s.model = j.get_str("model");
    s.started_ms = j.at("startedAt").integer(0);
    s.ends_ms = std::max(0LL, j.at("endsAt").integer(0));
    s.steps = static_cast<int>(std::max(0LL, j.at("steps").integer(0)));
    s.stalls = static_cast<int>(std::max(0LL, j.at("stalls").integer(0)));
    s.errors = static_cast<int>(std::max(0LL, j.at("errors").integer(0)));
    for (const Json& n : j.at("notes").items()) {
        if (!n.is_object()) continue;
        s.notes.push_back({static_cast<int>(n.at("step").integer(0)), n.at("at").integer(0), n.get_str("summary")});
    }
    while (s.notes.size() > kKeptSteps) s.notes.erase(s.notes.begin());
    for (const Json& r : j.at("recent").items())
        if (r.is_string()) s.recent.push_back(r.str());
    while (s.recent.size() > 3) s.recent.erase(s.recent.begin());
    for (const Json& q : j.at("queued").items())
        if (q.is_string() && s.queued.size() < kMaxQueued) s.queued.push_back(q.str());
    if (s.active && s.goal.empty()) {
        s.active = false;
        s.status = "idle";
    }
    return s;
}

long long time_left_ms(const State& s, long long now_ms) {
    if (s.ends_ms <= 0) return -1;
    return std::max(0LL, s.ends_ms - now_ms);
}

bool time_is_up(const State& s, long long now_ms) { return s.ends_ms > 0 && now_ms >= s.ends_ms; }

State on_start_up(State s, long long now_ms) {
    if (s.active && time_is_up(s, now_ms)) {
        s.active = false;
        s.status = "finished";
        s.reason = "The timer ran out while Aether was closed.";
    }
    return s;
}

std::string duration_text(long long ms) {
    long long secs = std::max(0LL, ms / 1000);
    long long h = secs / 3600, m = (secs % 3600) / 60, sec = secs % 60;
    if (h > 0) return std::to_string(h) + " h" + (m ? " " + std::to_string(m) + " min" : "");
    if (m > 0) return std::to_string(m) + " min" + (m < 10 && sec ? " " + std::to_string(sec) + " s" : "");
    return std::to_string(sec) + " s";
}

std::string step_prompt(const State& s, long long now_ms, const std::vector<std::string>& tools) {
    const int step = s.steps + 1;
    std::string p = "[Work mode, step " + std::to_string(step) + "] ";
    p += "You are working on your own on this goal until the user stops you";
    long long left = time_left_ms(s, now_ms);
    p += left >= 0 ? " or the timer ends (" + duration_text(left) + " left).\n" : " (no time limit).\n";
    p += "Goal: " + s.goal + "\n\n";
    if (!s.notes.empty()) {
        p += "Progress so far:\n";
        size_t from = s.notes.size() > 6 ? s.notes.size() - 6 : 0;
        for (size_t i = from; i < s.notes.size(); ++i) {
            p += "- Step " + std::to_string(s.notes[i].step) + ": " + s.notes[i].summary + "\n";
        }
        p += "\n";
    }
    if (step == 1) {
        p += "First write a short plan: the milestones that finish the goal, in order. Then do the first one.\n";
    } else {
        p += "Do the next piece of work now. Build on what is already done; do not redo it.\n";
    }
    if (s.stalls >= kStallsBeforeNewFocus) {
        p += "Your last " + std::to_string(s.stalls) +
             " steps repeated themselves. Stop doing that. Pick a different part of the goal, or check, test or "
             "improve what exists, and say what you are doing differently.\n";
    } else if (s.stalls > 0) {
        p += "Your last step made no clear progress. Try a different way this time.\n";
    }
    p += "Rules: do not ask the user questions; when something is unclear, pick the most sensible choice, say it in "
         "one line and go on. If the user wrote a new message since your last step, do what it says first: a quick question gets "
         "an answer of 1 to 3 sentences that matches what was asked (no lists, no extras, no \"I did not change X because\"), "
         "written before any step work. Check "
         "your work before you call it done. When every milestone is done, keep improving: test, fix, polish.\n";
    if (!tools.empty()) {
        std::string list;
        for (const std::string& t : tools) list += (list.empty() ? "" : ", ") + t;
        p += "Tools you can use: " + list + ". Use them to do real work, not only to describe it.";
        if (std::find(tools.begin(), tools.end(), "notes") != tools.end()) {
            p += " Save what you learn with the notes tool so later steps can use it.";
        }
        p += "\n";
    }
    p += "End your reply with two short lines (one line each, under 20 words):\nProgress: <what this step finished>\nNext: <what the next step will do>";
    return p;
}

double similarity(const std::string& a, const std::string& b) {
    std::set<std::string> x = triples(a), y = triples(b);
    if (x.empty() && y.empty()) return 1.0;
    if (x.empty() || y.empty()) return 0.0;
    size_t shared = 0;
    for (const std::string& t : x) shared += y.count(t);
    return static_cast<double>(shared) / static_cast<double>(x.size() + y.size() - shared);
}

std::string without_tool_lines(const std::string& text) {
    std::string out;
    size_t start = 0;
    while (start <= text.size()) {
        size_t nl = text.find('\n', start);
        std::string line = text.substr(start, nl == std::string::npos ? std::string::npos : nl - start);
        if (!is_tool_line(line)) out += line + "\n";
        if (nl == std::string::npos) break;
        start = nl + 1;
    }
    return trim(out);
}

bool used_tools(const std::string& text) {
    size_t start = 0;
    while (start <= text.size()) {
        size_t nl = text.find('\n', start);
        if (is_tool_line(text.substr(start, nl == std::string::npos ? std::string::npos : nl - start))) return true;
        if (nl == std::string::npos) break;
        start = nl + 1;
    }
    return false;
}

Progress assess(const std::vector<std::string>& recent, const std::string& reply) {
    const std::string words = without_tool_lines(reply);
    if (words_of(words).size() < 4 && !used_tools(reply)) return Progress::Empty;
    for (const std::string& r : recent) {
        if (similarity(r, reply) >= 0.8) return Progress::Repeated;
    }
    return Progress::Moved;
}

std::string summary_of(const std::string& reply) {
    std::string text = without_tool_lines(reply);
    size_t at = std::string::npos;
    // The last "Progress:" line, so a quoted one earlier in the reply does not win.
    for (size_t pos = text.find("Progress:"); pos != std::string::npos; pos = text.find("Progress:", pos + 1)) {
        if (pos == 0 || text[pos - 1] == '\n' || text[pos - 1] == '*' || text[pos - 1] == ' ') at = pos;
    }
    std::string s;
    if (at != std::string::npos) {
        size_t end = text.find('\n', at);
        s = text.substr(at + 9, end == std::string::npos ? std::string::npos : end - at - 9);
    } else {
        s = text;
    }
    std::string clean;
    for (char c : s)
        if (c != '*') clean += c;
    clean = collapse_spaces(clean);
    if (clean.empty()) clean = "(no text)";
    if (utf8_count(clean) > 300) clean = utf8_prefix(clean, 299) + "\xE2\x80\xA6";
    return clean;
}

Progress record_step(State& s, const std::string& reply, long long now_ms) {
    Progress p = assess(s.recent, reply);
    s.steps += 1;
    s.errors = 0;
    s.stalls = p == Progress::Moved ? 0 : s.stalls + 1;
    s.notes.push_back({s.steps, now_ms, summary_of(reply)});
    while (s.notes.size() > kKeptSteps) s.notes.erase(s.notes.begin());
    s.recent.push_back(utf8_prefix(reply, 6000));
    while (s.recent.size() > 3) s.recent.erase(s.recent.begin());
    return p;
}

long long retry_delay_ms(int errors) {
    static const long long kDelays[] = {3000, 10000, 30000, 60000, 120000};
    if (errors <= 0) return 0;
    size_t i = static_cast<size_t>(std::min(errors, 5) - 1);
    return kDelays[i];
}

}  // namespace aether::work
