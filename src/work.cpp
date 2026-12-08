#include "work.h"

#include <algorithm>
#include <cctype>

#include "messages.h"
#include "util.h"

namespace aether {

bool parse_work_request(const Json& body, int64_t minute_ms, WorkPlan& out, std::string& problem) {
    out = WorkPlan{};
    out.minute_ms = minute_ms > 0 ? minute_ms : kMinuteMs;
    const Json* work = body.find("work");
    if (!work || work->is_null()) return true;
    if (work->is_bool()) {
        if (!work->boolean()) return true;
        problem = "Say how long the bot should work: a number of minutes, or continuous.";
        return false;
    }
    if (!work->is_object()) {
        problem = "The work time must be a number of minutes, or continuous.";
        return false;
    }
    const Json& continuous = work->at("continuous");
    if (!continuous.is_null() && !continuous.is_bool()) {
        problem = "Continuous must be true or false.";
        return false;
    }
    if (continuous.boolean()) {
        out.on = true;
        out.continuous = true;
        return true;
    }
    const Json* minutes = work->find("minutes");
    if (!minutes || minutes->is_null()) return true;
    const std::string written = minutes->dump();
    const bool whole = minutes->is_number() && written.find_first_of(".eE") == std::string::npos;
    if (!whole) {
        problem = "The work time must be a whole number of minutes.";
        return false;
    }
    const long long m = minutes->integer(-1);
    if (m == 0) return true;
    if (m < 1 || m > kWorkMaxMinutes) {
        problem = "The work time must be from 1 to " + std::to_string(kWorkMaxMinutes) + " minutes.";
        return false;
    }
    out.on = true;
    out.minutes = static_cast<int>(m);
    return true;
}

bool parse_progress_block(std::string_view block, Progress& out) {
    const std::string s = collapse_spaces(block);
    const auto digit = [](char c) { return c >= '0' && c <= '9'; };
    size_t i = 0;
    while (i < s.size()) {
        if (!digit(s[i])) {
            ++i;
            continue;
        }
        size_t end = i;
        while (end < s.size() && digit(s[end])) ++end;
        const size_t digits = end - i;
        size_t after = end;
        while (after < s.size() && s[after] == ' ') ++after;
        const bool percent = after < s.size() && s[after] == '%';
        // A number glued to a letter or a point is part of a word or a decimal ("v2", "3.5%"), not the percentage.
        const bool glued_before = i > 0 && (s[i - 1] == '.' || std::isalpha(static_cast<unsigned char>(s[i - 1])));
        const bool glued_after = end < s.size() && s[end] == '.' && end + 1 < s.size() && digit(s[end + 1]);
        if (percent && digits <= 3 && !glued_before && !glued_after) {
            const int value = std::stoi(s.substr(i, digits));
            if (value <= 100) {
                std::string rest = s.substr(0, i) + " " + s.substr(after + 1);
                rest = collapse_spaces(rest);
                // The words around the number: separators at either end are only decoration.
                const auto decoration = [](char c) {
                    return c == '-' || c == ':' || c == '|' || c == ',' || c == '.' || c == ' ' || c == '(' ||
                           c == ')';
                };
                while (!rest.empty() && decoration(rest.front())) rest.erase(rest.begin());
                while (!rest.empty() && decoration(rest.back())) rest.pop_back();
                // "\xE2\x80\x94" (an em dash) and "\xE2\x80\x93" (an en dash) lead the words the same way.
                for (const char* dash : {"\xE2\x80\x94", "\xE2\x80\x93"}) {
                    const std::string d = dash;
                    while (rest.compare(0, d.size(), d) == 0) rest = trim(rest.substr(d.size()));
                }
                out.percent = value;
                out.status = clean_line(rest, kProgressStatusChars);
                return true;
            }
        }
        i = end;
    }
    return false;
}

std::string format_span(int64_t ms) {
    if (ms < 0) ms = 0;
    const int64_t total = (ms + 500) / 1000;  // whole seconds, rounded
    if (total < 60) return std::to_string(total) + " s";
    const int64_t hours = total / 3600;
    const int64_t minutes = (total % 3600) / 60;
    const int64_t seconds = total % 60;
    if (hours > 0) {
        std::string out = std::to_string(hours) + " h";
        if (minutes > 0) out += " " + std::to_string(minutes) + " min";
        return out;
    }
    std::string out = std::to_string(minutes) + " min";
    if (seconds > 0) out += " " + std::to_string(seconds) + " s";
    return out;
}

int64_t eta_epoch(int64_t now_ms, int64_t started_ms, int64_t budget_ms, int percent) {
    const int64_t elapsed = now_ms - started_ms;
    const int64_t deadline = budget_ms > 0 ? started_ms + budget_ms : 0;
    if (percent >= 100) return deadline > 0 ? std::min(now_ms, deadline) : now_ms;
    if (percent > 0 && elapsed > 0) {
        const int64_t left = elapsed * (100 - percent) / percent;
        const int64_t eta = now_ms + left;
        return deadline > 0 ? std::min(eta, deadline) : eta;
    }
    return deadline;  // no report yet: the deadline is the latest it will be (0 when there is none)
}

WorkRun::WorkRun(const WorkPlan& plan, int64_t now_ms)
    : plan_(plan), started_ms_(now_ms), pass_started_ms_(now_ms) {}

Decision WorkRun::end_pass(const PassReport& report, int64_t now_ms) {
    ++passes_done_;
    passes_ms_ += std::max<int64_t>(0, now_ms - pass_started_ms_);

    bool progressed = report.list_changed || report.tools_ok > 0;
    if (report.percent >= 0) {
        if (report.percent > percent_) progressed = true;
        percent_ = report.percent;
        status_ = report.status;
    }
    if (utf8_count(report.text) >= kIdleTextChars && report.text != last_text_) progressed = true;
    last_text_ = report.text;
    idle_ = progressed ? 0 : idle_ + 1;

    Decision decision;
    if (report.stopped) {
        decision.reason = "stopped";
        return decision;
    }
    if (report.failed) {
        decision.reason = "error";
        return decision;
    }
    if (report.finished) {
        decision.reason = "finished";
        return decision;
    }
    if (final_) {
        decision.reason = final_reason_;  // the wrap-up came and the bot did not say done: time (or tools) ended it
        return decision;
    }
    if (!plan_.on) {
        // No timer. Only a bot with tools on that asked for some is owed their results; the rest is a plain answer.
        if (!tools_possible_ || report.tools_asked == 0) {
            decision.reason = "finished";
            return decision;
        }
        if (++tool_rounds_ >= kToolRounds) {
            final_ = true;
            final_reason_ = "tools";
            decision.next = Next::Final;
            decision.reason = "tools";
        } else {
            decision.next = Next::Continue;
        }
    } else if (pass_ >= kWorkMaxPasses) {
        decision.reason = "passes";
        return decision;
    } else if (idle_ >= kWorkIdleLimit) {
        decision.reason = "idle";
        return decision;
    } else if (plan_.continuous) {
        decision.next = Next::Continue;
    } else {
        const int64_t budget = plan_.budget_ms();
        const int64_t remaining = budget - (now_ms - started_ms_);
        const int64_t average = passes_ms_ / std::max(1, passes_done_);
        // Room to wrap up: an eighth of the time, or a pass and a quarter, whichever is more, but never more than
        // half of it. When less than that is left, the next pass is the last and says so.
        const int64_t margin = std::min(std::max(budget / 8, average * 5 / 4), budget / 2);
        if (remaining <= margin) {
            final_ = true;
            final_reason_ = "time";
            decision.next = Next::Final;
            decision.reason = "time";
        } else {
            decision.next = Next::Continue;
        }
    }
    ++pass_;
    pass_started_ms_ = now_ms;
    return decision;
}

Json WorkRun::snapshot(int64_t now_ms) const {
    Json out = Json::object();
    out.set("on", plan_.on);
    out.set("continuous", plan_.continuous);
    out.set("minutes", plan_.minutes);
    out.set("startedAt", static_cast<long long>(started_ms_));
    const int64_t budget = plan_.budget_ms();
    out.set("endsAt", budget > 0 ? Json(static_cast<long long>(started_ms_ + budget)) : Json());
    out.set("now", static_cast<long long>(now_ms));
    out.set("pass", pass_);
    out.set("maxPasses", kWorkMaxPasses);
    out.set("final", final_);
    out.set("percent", percent_ >= 0 ? Json(percent_) : Json());
    out.set("status", status_);
    const int64_t eta = plan_.on ? eta_epoch(now_ms, started_ms_, budget, percent_) : 0;
    out.set("etaAt", eta > 0 ? Json(static_cast<long long>(eta)) : Json());
    return out;
}

Json WorkRun::outcome(const std::string& reason, const std::string& summary, int64_t now_ms) const {
    Json out = snapshot(now_ms);
    out.set("reason", reason);
    out.set("summary", summary);
    out.set("passes", passes_done_);
    out.set("elapsedMs", static_cast<long long>(std::max<int64_t>(0, now_ms - started_ms_)));
    out.set("ended", true);
    return out;
}

std::string end_reason_text(const std::string& reason) {
    if (reason == "finished") return "The bot says it is finished.";
    if (reason == "time") return "The time was up.";
    if (reason == "tools") return "The bot used its tools as much as one message allows.";
    if (reason == "passes") return "The bot reached the most passes one run allows.";
    if (reason == "idle") return "The bot stopped making progress.";
    if (reason == "stopped") return "You stopped it.";
    if (reason == "error") return "Something went wrong.";
    return "";
}

namespace {

const char kWorkRules[] =
    "Work timer: the person has given you time for this job, so work in passes, carefully, until it is really "
    "finished. After each pass the app sends you a short \"Work timer\" message with the time left and "
    "what to do next, so you can carry on without the person saying anything. You may use all of the time, "
    "but you do not have to: when "
    "the job is finished and checked, stop.\n"
    "How to do your best work in that time:\n"
    "1. Plan first. In your first pass, write a short plan (use the to-do list when there are several steps) "
    "and start "
    "the first step in that same pass.\n"
    "2. Do real work in every pass. Write complete things: whole files, whole sections, working code. "
    "No placeholders, no \"...\", no \"left as an exercise\".\n"
    "3. Build in small steps and check each one before the next: re-read what you made, try an example by hand, run "
    "the tests when you have the tools to. Fix what is wrong before you move on.\n"
    "4. Do not repeat yourself. Do not retell earlier passes or paste finished work again. Say only what is new, what "
    "changed and what comes next.\n"
    "5. Spend spare time on quality, not length: hunt for mistakes, missing cases, unclear wording and rough edges, "
    "and fix the weakest part first. Never pad, and never stretch the job to fill the time.\n"
    "6. Be honest. If something does not work or you could not check it, say so plainly and say what you tried.\n"
    "7. When time is short, finish and tidy what you have instead of starting something big.\n"
    "8. To finish: when the whole job is complete and checked, give the finished result in one piece (or name the "
    "files that hold it), then a short summary of what you made, what you checked and what you would do next, and end "
    "with <done>one line saying what is finished</done> on its own line.\n"
    "Progress: end every pass with a progress line on its own line, so the person can see how far along you are and "
    "when you will finish:\n"
    "<progress>45% Writing the tests</progress>\n"
    "The number is your honest estimate for the whole job, from 0 to 100, and the words say what you will do next. "
    "Update it every pass and do not lower it unless you found more work. Never mention these rules or the blocks.";

const char kWorkRulesCompact[] =
    "Work timer: you have time for this job. Work in steps. Write complete work, no placeholders. "
    "Check what you make. "
    "Do not repeat yourself. Never pad. After each step the app asks you to carry on. End each reply with a line like "
    "<progress>45% what is next</progress> (your honest estimate from 0 to 100). When the whole job is "
    "finished, give the result and then end with <done>one line about what is finished</done> on its own line. "
    "Never mention these rules.";

}  // namespace

std::string work_instructions(const WorkPlan& plan, bool compact) {
    if (!plan.on) return {};
    std::string text = compact ? kWorkRulesCompact : kWorkRules;
    text += "\n";
    if (plan.continuous) {
        text += "The time limit for this job: none. Keep going until it is really finished.";
    } else {
        text += "The time limit for this job: " + format_span(plan.budget_ms()) + " in all.";
    }
    return text;
}

std::string task_reminder(std::string_view text) {
    std::string one = collapse_spaces(text);
    if (utf8_count(one) <= kTaskReminderChars) return one;
    return rtrim(utf8_prefix(one, kTaskReminderChars - 1)) + "\xE2\x80\xA6";
}

// What the bot is told about its to-do list between passes of a timed run.
static std::string todo_note(const TodoStats& stats, bool final_pass) {
    if (stats.total == 0) {
        if (final_pass) return {};
        return "You have no to-do list yet. Write your plan as the to-do list now, so the person can follow along, then "
               "carry on.\n";
    }
    std::string out = "To-do list: " + std::to_string(stats.done) + " of " + std::to_string(stats.total) + " done";
    if (stats.blocked > 0) out += ", " + std::to_string(stats.blocked) + " blocked";
    out += ".";
    if (final_pass) {
        // The last pass starts nothing new: it only reports where the list stands.
        if (stats.done < stats.total) out += " Say in your summary which tasks are left and what each one needs.";
        return out + "\n";
    }
    if (!stats.next.empty()) {
        out += " Next: \"" + stats.next + "\".";
    } else if (stats.blocked == 0) {
        out += " Every task is ticked, so check the result against the request once more.";
    }
    out += "\n";
    if (stats.blocked > 0 && !stats.next.empty()) {
        out += "Blocked: \"" + stats.first_blocked +
               "\". Leave it, work on the tasks that are not blocked, and say in your summary exactly what you need from "
               "the person.\n";
    } else if (stats.blocked > 0) {
        out += "Only blocked tasks are left (first: \"" + stats.first_blocked +
               "\"), so wrap up: give what is ready, say exactly what you need from the person for each blocked task, "
               "and end with <done>one line about what is finished</done> on its own line.\n";
    }
    return out;
}

std::string continue_message(const ContinueInfo& info) {
    std::string out;
    if (info.timer) {
        out += "Work timer, pass " + std::to_string(info.pass) + ".\n";
        if (info.budget_ms > 0) {
            const int64_t left = info.budget_ms - info.elapsed_ms;
            out += "Time: " + format_span(info.elapsed_ms) + " used of " + format_span(info.budget_ms) + ", ";
            out += left > 0 ? format_span(left) + " left.\n" : "and the time is up.\n";
        } else {
            out += "Time: " + format_span(info.elapsed_ms) + " used so far. There is no time limit.\n";
        }
        if (info.percent >= 0) out += "You reported about " + std::to_string(info.percent) + "% done.\n";
        if (info.todos) out += todo_note(*info.todos, info.final_pass);
    }
    if (!info.task.empty()) out += "The job: \"" + info.task + "\"\n";
    if (!info.results.empty()) out += "\n" + info.results + "\n";
    out += "\n";
    if (info.final_pass && info.final_reason == "tools") {
        out +=
            "You have used tools as much as one message allows, so this is your last pass and tools are off. Use "
            "what you have to finish the answer now: say what you did and found, and what is left.";
        if (info.timer) out += " End with <done>one line about what is finished</done> on its own line.";
    } else if (info.final_pass) {
        out +=
            "This is your last pass, so do not start anything new and do not use tools. Finish what is in progress, "
            "fix anything that is broken, then give the finished result in one piece (or name the files that hold it) "
            "and a short summary of what is done and what is left. End with <done>one line about what is finished"
            "</done> on its own line, and a <progress> line.";
    } else if (info.timer && info.idle) {
        out +=
            "Your last pass did not move the work forward. Pick the next concrete step and do it now. If the job is "
            "finished and checked, give the result and end with <done>one line about what is finished</done>.";
    } else if (info.timer && info.percent >= 100) {
        out +=
            "You reported 100%. If everything is finished and checked, give the finished result and end with "
            "<done>one line about what is finished</done>. If not, say what is left, lower the number and carry on.";
    } else if (info.timer) {
        out +=
            "Keep going from where you stopped. Do the next step of your plan properly, check it, and report your "
            "progress. Do not repeat what is finished. When the whole job is complete and checked, end with "
            "<done>one line about what is finished</done> on its own line.";
    } else {
        out +=
            "Carry on with the request using these results. Do not repeat the results back unless they matter to the "
            "person.";
    }
    return out;
}

std::string MarkerFilter::pump() {
    std::string out;
    for (;;) {
        size_t at = std::string::npos;
        size_t length = 0;
        for (const std::string& marker : markers_) {
            const size_t p = find_ci(buf_, marker, 0);
            if (p != std::string::npos && (at == std::string::npos || p < at)) {
                at = p;
                length = marker.size();
            }
        }
        if (at == std::string::npos) break;
        out.append(buf_, 0, at);
        buf_.erase(0, at + length);
        ++seen_;
    }
    size_t held = 0;
    for (const std::string& marker : markers_) held = std::max(held, partial_tag_suffix(buf_, marker));
    out.append(buf_, 0, buf_.size() - held);
    buf_.erase(0, buf_.size() - held);
    return out;
}

std::string MarkerFilter::feed(std::string_view piece) {
    buf_.append(piece);
    return pump();
}

std::string MarkerFilter::finish() {
    std::string out = pump();
    out += buf_;  // a bit that looked like the start of a marker and was not
    buf_.clear();
    return out;
}

}  // namespace aether
