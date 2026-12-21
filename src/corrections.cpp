#include "corrections.h"

#include <algorithm>
#include <stdexcept>

namespace aether::corrections {

namespace {

// Bytes of the UTF-8 sequence that starts at s[i], or 0 when it is broken (bad lead byte, short, overlong, surrogate).
size_t sequence_length(std::string_view s, size_t i) {
    const unsigned char c = static_cast<unsigned char>(s[i]);
    if (c < 0x80) return 1;
    size_t n = 0;
    unsigned char second_lo = 0x80;  // allowed range of the second byte
    unsigned char second_hi = 0xBF;
    if (c >= 0xC2 && c <= 0xDF) {
        n = 2;
    } else if (c >= 0xE0 && c <= 0xEF) {
        n = 3;
        if (c == 0xE0) second_lo = 0xA0;  // no overlong forms
        if (c == 0xED) second_hi = 0x9F;  // no surrogates
    } else if (c >= 0xF0 && c <= 0xF4) {
        n = 4;
        if (c == 0xF0) second_lo = 0x90;
        if (c == 0xF4) second_hi = 0x8F;
    } else {
        return 0;
    }
    if (i + n > s.size()) return 0;
    for (size_t k = 1; k < n; ++k) {
        const unsigned char d = static_cast<unsigned char>(s[i + k]);
        const unsigned char lo = k == 1 ? second_lo : static_cast<unsigned char>(0x80);
        const unsigned char hi = k == 1 ? second_hi : static_cast<unsigned char>(0xBF);
        if (d < lo || d > hi) return 0;
    }
    return n;
}

// One line of valid text: control characters become spaces, broken bytes become '?', runs of spaces collapse, the
// ends are trimmed. Nothing is cut here.
std::string tidy(std::string_view in) {
    std::string text;
    text.reserve(in.size());
    for (size_t i = 0; i < in.size();) {
        const unsigned char c = static_cast<unsigned char>(in[i]);
        if (c < 0x20 || c == 0x7F) {
            text.push_back(' ');
            ++i;
        } else if (c < 0x80) {
            text.push_back(static_cast<char>(c));
            ++i;
        } else {
            const size_t n = sequence_length(in, i);
            if (n == 0) {
                text.push_back('?');
                ++i;
            } else {
                text.append(in.substr(i, n));
                i += n;
            }
        }
    }
    std::string out;
    out.reserve(text.size());
    bool last_was_space = true;  // leading spaces are dropped
    for (char ch : text) {
        if (ch == ' ') {
            if (!last_was_space) {
                out.push_back(' ');
                last_was_space = true;
            }
        } else {
            out.push_back(ch);
            last_was_space = false;
        }
    }
    while (!out.empty() && out.back() == ' ') out.pop_back();
    return out;
}

size_t code_points(std::string_view s) {
    size_t n = 0;
    for (char ch : s) {
        if ((static_cast<unsigned char>(ch) & 0xC0) != 0x80) ++n;
    }
    return n;
}

bool is_status(const std::string& s) { return s == "open" || s == "fixed" || s == "verified"; }

// The text ending a sentence: a full stop is added unless it already ends one.
std::string as_sentence(const std::string& s) {
    if (!s.empty() && (s.back() == '.' || s.back() == '!' || s.back() == '?')) return s;
    return s + ".";
}

void push_log(Item& it, const std::string& line) {
    it.log.push_back(line);
    while (it.log.size() > kMaxLog) it.log.erase(it.log.begin());
}

Item* find_mut(Board& b, const std::string& id) {
    for (Item& it : b.items) {
        if (it.id == id) return &it;
    }
    return nullptr;
}

Outcome fail(std::string message) {
    Outcome o;
    o.error = std::move(message);
    return o;
}

// Takes one field of a request. Ok, or an error in words for the person; out is only meaningful when true.
bool take(std::string_view in, size_t max, const char* empty_words, const char* long_label, std::string& out,
          std::string& error) {
    switch (clean_line(in, max, out)) {
        case Fit::Ok:
            return true;
        case Fit::Empty:
            error = empty_words;
            return false;
        case Fit::TooLong:
            break;
    }
    error = std::string(long_label) + " is longer than " + std::to_string(max) + " characters. Shorten it. Nothing was saved.";
    return false;
}

Json item_json(const Item& it) {
    Json j = Json::object();
    j.set("id", it.id);
    j.set("created", it.created);
    j.set("view", it.view);
    j.set("problem", it.problem);
    j.set("rule", it.rule);
    j.set("status", it.status);
    j.set("fix", it.fix);
    j.set("picture", it.picture);
    j.set("updated", it.updated);
    Json log = Json::array();
    for (const std::string& line : it.log) log.push(Json(line));
    j.set("log", std::move(log));
    return j;
}

// One saved item. False when it cannot be used at all. repairs counts what was changed to keep it.
bool item_from_json(const Json& raw, Item& it, long long& repairs) {
    if (!raw.is_object()) return false;
    const std::string id = raw.get_str("id");
    if (!valid_id(id)) return false;
    it.id = id;
    it.seq = std::stoll(id.substr(1));
    it.view = clean_text(raw.get_str("view"));
    it.rule = clean_text(raw.get_str("rule"));
    if (it.view.empty() || it.rule.empty()) return false;
    const std::string status = raw.get_str("status");
    if (!is_status(status)) return false;
    it.status = status;
    it.problem = clean_text(raw.get_str("problem"));
    it.created = clean_text(raw.get_str("created"));
    it.updated = clean_text(raw.get_str("updated"));
    it.fix = clean_text(raw.get_str("fix"));
    const std::string picture = raw.get_str("picture");
    if (valid_picture_name(picture)) {
        it.picture = picture;
    } else {
        it.picture.clear();
        if (!picture.empty()) ++repairs;
    }
    if (it.status == "verified" && it.picture.empty()) {
        it.status = "fixed";  // verified needs its picture; without one it is only fixed
        ++repairs;
    }
    const Json& log = raw.at("log");
    if (log.is_array()) {
        for (const Json& line : log.items()) {
            if (line.is_string()) it.log.push_back(clean_text(line.str()));
        }
        while (it.log.size() > kMaxLog) it.log.erase(it.log.begin());
    }
    return true;
}

}  // namespace

Fit clean_line(std::string_view in, size_t max, std::string& out) {
    out = tidy(in);
    if (out.empty()) return Fit::Empty;
    if (code_points(out) > max) return Fit::TooLong;
    return Fit::Ok;
}

std::string clean_text(std::string_view in) { return tidy(in); }

Json to_json(const Board& b) {
    Json j = Json::object();
    j.set("counter", b.counter);
    j.set("checks", b.checks);
    j.set("lastCheck", b.last_check);
    j.set("lastRules", b.last_rules);
    Json list = Json::array();
    for (const Item& it : b.items) list.push(item_json(it));
    j.set("items", std::move(list));
    return j;
}

Board from_json(const Json& j) {
    Board b;
    if (!j.is_object()) {
        b.repaired = 1;
        return b;
    }
    b.counter = std::max<long long>(0, j.at("counter").integer(0));
    b.checks = std::max<long long>(0, j.at("checks").integer(0));
    b.last_check = clean_text(j.get_str("lastCheck"));
    b.last_rules = std::max<long long>(0, j.at("lastRules").integer(0));
    const Json& list = j.at("items");
    if (list.is_array()) {
        for (const Json& raw : list.items()) {
            Item it;
            if (!item_from_json(raw, it, b.repaired) || find(b, it.id)) {
                ++b.repaired;
                continue;
            }
            b.items.push_back(std::move(it));
        }
    } else if (!list.is_null()) {
        ++b.repaired;
    }
    for (const Item& it : b.items) b.counter = std::max(b.counter, it.seq);
    return b;
}

Outcome add(Board& b, std::string_view view, std::string_view problem, std::string_view rule, const std::string& now) {
    if (b.items.size() >= kMaxItems) {
        return fail("The list is full (" + std::to_string(kMaxItems) + " corrections). Nothing was saved.");
    }
    if (b.counter >= 999999999) return fail("The correction numbers have run out. Nothing was saved.");
    Item it;
    Outcome o;
    if (!take(view, kMaxView, "Write where it happened first.", "Where it happened", it.view, o.error)) return o;
    if (!take(problem, kMaxProblem, "Write what was wrong first.", "What was wrong", it.problem, o.error)) return o;
    if (!take(rule, kMaxRule, "Write the rule first.", "The rule", it.rule, o.error)) return o;
    it.seq = b.counter + 1;
    it.id = "C" + std::to_string(it.seq);
    it.created = now;
    it.updated = now;
    it.status = "open";
    push_log(it, now + " logged");
    b.counter = it.seq;
    o.ok = true;
    o.id = it.id;
    b.items.push_back(std::move(it));
    return o;
}

Outcome fix(Board& b, const std::string& id, std::string_view note, const std::string& now) {
    Item* it = valid_id(id) ? find_mut(b, id) : nullptr;
    if (!it) return fail("There is no correction " + id + ".");
    if (it->status == "verified") return fail(id + " is verified already. Reopen it before you change the fix.");
    std::string text;
    Outcome o;
    if (!take(note, kMaxNote, "Write what you changed first.", "What you changed", text, o.error)) return o;
    it->status = "fixed";
    it->fix = text;
    it->updated = now;
    push_log(*it, now + " fixed: " + text);
    o.ok = true;
    o.id = id;
    return o;
}

Outcome verify(Board& b, const std::string& id, const std::string& picture, const std::string& now) {
    Item* it = valid_id(id) ? find_mut(b, id) : nullptr;
    if (!it) return fail("There is no correction " + id + ".");
    if (it->status == "verified") return fail(id + " is verified already.");
    if (it->status != "fixed") return fail("Mark " + id + " fixed before you attach a picture.");
    if (!valid_picture_name(picture)) return fail("That picture file name is not valid.");
    it->status = "verified";
    it->picture = picture;
    it->updated = now;
    push_log(*it, now + " verified with picture " + picture);
    Outcome o;
    o.ok = true;
    o.id = id;
    return o;
}

Outcome reopen(Board& b, const std::string& id, const std::string& now) {
    Item* it = valid_id(id) ? find_mut(b, id) : nullptr;
    if (!it) return fail("There is no correction " + id + ".");
    if (it->status == "open") return fail(id + " is open already.");
    it->status = "open";
    it->updated = now;
    push_log(*it, now + " reopened");
    Outcome o;
    o.ok = true;
    o.id = id;
    return o;
}

const Item* find(const Board& b, const std::string& id) {
    for (const Item& it : b.items) {
        if (it.id == id) return &it;
    }
    return nullptr;
}

bool valid_id(std::string_view id) {
    if (id.size() < 2 || id.size() > 10 || id[0] != 'C' || id[1] == '0') return false;
    for (size_t i = 1; i < id.size(); ++i) {
        if (id[i] < '0' || id[i] > '9') return false;
    }
    return true;
}

bool valid_picture_name(std::string_view name) {
    if (name.empty() || name.size() > 120 || name[0] == '.') return false;
    if (name.find("..") != std::string_view::npos) return false;
    for (char c : name) {
        const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.';
        if (!ok) return false;
    }
    for (std::string_view ext : {".png", ".jpg", ".gif", ".webp"}) {
        if (name.size() > ext.size() && name.substr(name.size() - ext.size()) == ext) return true;
    }
    return false;
}

size_t count_status(const Board& b, const std::string& status) {
    size_t n = 0;
    for (const Item& it : b.items) {
        if (it.status == status) ++n;
    }
    return n;
}

std::string rules_for_prompt(const Board& b, std::vector<std::string>* ids) {
    if (ids) ids->clear();
    auto rank = [](const Item* it) { return it->status == "open" ? 0 : (it->status == "fixed" ? 1 : 2); };
    std::vector<const Item*> order;
    order.reserve(b.items.size());
    for (const Item& it : b.items) order.push_back(&it);
    std::stable_sort(order.begin(), order.end(), [&rank](const Item* x, const Item* y) {
        if (rank(x) != rank(y)) return rank(x) < rank(y);
        return x->seq > y->seq;  // newest first inside a group
    });
    const std::string head =
        "Corrections the person has made. Each one is a permanent rule. Before you send an answer or a hand-off, check it "
        "against every rule below, and fix it first if it breaks one. Do not mention this list unless the person asks about "
        "it.\n";
    std::string lines;
    size_t count = 0;
    for (const Item* it : order) {
        if (count >= kPromptRules) break;
        const std::string line =
            "- " + it->id + " (" + it->status + "): where: " + as_sentence(it->view) + " Rule: " + as_sentence(it->rule) + "\n";
        if (head.size() + lines.size() + line.size() > kPromptChars) break;
        lines += line;
        if (ids) ids->push_back(it->id);
        ++count;
    }
    if (count == 0) return std::string();
    return head + lines;
}

void note_check(Board& b, const std::string& now, long long rules_sent) {
    b.checks += 1;
    b.last_check = now;
    b.last_rules = rules_sent;
}

}  // namespace aether::corrections
