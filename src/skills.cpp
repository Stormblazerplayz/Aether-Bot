#include "skills.h"

#include <algorithm>
#include <exception>
#include <set>
#include <utility>

#include "messages.h"
#include "store.h"
#include "util.h"

namespace aether {

namespace {

constexpr size_t kSkillFromChars = 40;

// A character the text never keeps: a control character (a line break and a tab are kept), a zero-width or
// text-direction character, or a lone surrogate-like byte the reader could not decode.
bool dropped_cp(uint32_t cp) {
    if (cp == '\n' || cp == '\t') return false;
    return cp < 0x20 || (cp >= 0x7F && cp <= 0x9F) || (cp >= 0x200B && cp <= 0x200F) ||
           (cp >= 0x2028 && cp <= 0x202E) || (cp >= 0x2066 && cp <= 0x2069) || cp == 0xFEFF || cp == 0xFFFFFFFF;
}

// A space or a tab: the spaces a line may end with.
bool blank_cp(uint32_t cp) { return cp == ' ' || cp == '\t' || (cp != '\n' && is_space_cp(cp)); }

std::string numbered_problem(const char* what, size_t limit) {
    return std::string(what) + " can be up to " + std::to_string(limit) + " characters.";
}

}  // namespace

std::string clean_skill_name(std::string_view raw) { return clean_line(raw, kSkillNameChars); }

std::string clean_skill_text(std::string_view raw) {
    // One pass: line breaks made Unix, characters that are dropped left out.
    std::string kept;
    size_t i = 0;
    while (i < raw.size()) {
        uint32_t cp = utf8_next(raw, i);
        if (cp == '\r') {
            if (i < raw.size() && raw[i] == '\n') ++i;  // CRLF is one break
            cp = '\n';
        }
        if (!dropped_cp(cp)) utf8_append(kept, cp);
    }
    // Then line by line: spaces at the end of a line go, and a run of blank lines becomes one.
    std::string out;
    size_t start = 0;
    int blank_run = 0;
    while (start <= kept.size()) {
        size_t end = kept.find('\n', start);
        const bool last = end == std::string::npos;
        if (last) end = kept.size();
        std::string line = kept.substr(start, end - start);
        // trim the end of the line
        size_t keep = 0;
        size_t j = 0;
        while (j < line.size()) {
            const uint32_t cp = utf8_next(line, j);
            if (!blank_cp(cp)) keep = j;
        }
        line.erase(keep);
        if (line.empty()) {
            ++blank_run;
        } else {
            if (!out.empty()) out += blank_run > 0 ? "\n\n" : "\n";
            out += line;
            blank_run = 0;
        }
        if (last) break;
        start = end + 1;
    }
    // Spaces at the start of the first line are not kept either.
    size_t lead = 0;
    while (lead < out.size() && (out[lead] == ' ' || out[lead] == '\t')) ++lead;
    out.erase(0, lead);
    return out;
}

Skills::Skills(std::filesystem::path file) : file_(std::move(file)) {
    std::string text;
    Json parsed;
    if (!read_file(file_, text) || !Json::parse(text, parsed)) return;
    std::set<std::string> seen_ids;
    std::set<std::string> seen_names;
    for (const Json& item : parsed.at("skills").items()) {
        if (!item.is_object()) continue;
        Skill skill;
        skill.id = item.get_str("id");
        skill.name = clean_skill_name(item.get_str("name"));
        skill.text = clean_skill_text(item.get_str("text"));
        skill.from = clean_line(item.get_str("from"), kSkillFromChars);
        if (!is_hex_id(skill.id) || skill.name.empty() || skill.text.empty()) continue;
        if (utf8_count(skill.text) > kSkillTextChars) continue;
        if (!seen_ids.insert(skill.id).second || !seen_names.insert(same_words(skill.name)).second) continue;
        items_.push_back(std::move(skill));
        if (items_.size() >= kMaxSkills) break;
    }
}

namespace {

Json skill_json(const Skill& skill) {
    Json item = Json::object();
    item.set("id", skill.id);
    item.set("name", skill.name);
    item.set("text", skill.text);
    item.set("from", skill.from);
    return item;
}

}  // namespace

Json Skills::list() const {
    std::lock_guard<std::mutex> guard(lock_);
    Json out = Json::array();
    for (const Skill& skill : items_) out.push(skill_json(skill));
    return out;
}

std::vector<Skill> Skills::all() const {
    std::lock_guard<std::mutex> guard(lock_);
    return items_;
}

std::optional<Skill> Skills::find(const std::string& id) const {
    std::lock_guard<std::mutex> guard(lock_);
    for (const Skill& skill : items_) {
        if (skill.id == id) return skill;
    }
    return std::nullopt;
}

size_t Skills::size() const {
    std::lock_guard<std::mutex> guard(lock_);
    return items_.size();
}

void Skills::save_locked() const {
    Json list = Json::array();
    for (const Skill& skill : items_) list.push(skill_json(skill));
    Json file = Json::object();
    file.set("skills", std::move(list));
    try {
        write_file_atomic(file_, file.dump());
    } catch (const std::exception&) {
        // The skill still works while the app is open; it is only lost if the app closes before the next save.
    }
}

// What is wrong with a skill that is about to be kept (the name and the steps are already cleaned), or "". id is the
// skill being changed, or empty for a new one.
std::string Skills::check_locked(const std::string& id, const std::string& name, const std::string& text) const {
    if (name.empty()) return "Give the skill a name.";
    if (text.empty()) return "Write what the bot should do when it uses this skill.";
    if (utf8_count(text) > kSkillTextChars) return numbered_problem("What the bot should do", kSkillTextChars);
    const std::string same = same_words(name);
    for (const Skill& other : items_) {
        if (other.id != id && same_words(other.name) == same) {
            return "There is already a skill called \"" + other.name + "\".";
        }
    }
    return {};
}

bool Skills::add(const std::string& name, const std::string& text, const std::string& from, Skill& made,
                 std::string& problem) {
    const std::string clean_name = clean_skill_name(name);
    const std::string clean_text = clean_skill_text(text);
    std::lock_guard<std::mutex> guard(lock_);
    problem = check_locked(std::string(), clean_name, clean_text);
    if (!problem.empty()) return false;
    if (items_.size() >= kMaxSkills) {
        problem = "The library has " + std::to_string(kMaxSkills) + " skills, which is the most. Delete one first.";
        return false;
    }
    Skill skill;
    skill.id = new_id();
    skill.name = clean_name;
    skill.text = clean_text;
    skill.from = clean_line(from, kSkillFromChars);
    items_.push_back(skill);
    save_locked();
    made = std::move(skill);
    return true;
}

bool Skills::update(const std::string& id, const std::string* name, const std::string* text, Skill& saved,
                    std::string& problem) {
    std::lock_guard<std::mutex> guard(lock_);
    auto it = std::find_if(items_.begin(), items_.end(), [&](const Skill& s) { return s.id == id; });
    if (it == items_.end()) throw NotFound();
    const std::string next_name = name ? clean_skill_name(*name) : it->name;
    const std::string next_text = text ? clean_skill_text(*text) : it->text;
    problem = check_locked(id, next_name, next_text);
    if (!problem.empty()) return false;
    it->name = next_name;
    it->text = next_text;
    save_locked();
    saved = *it;
    return true;
}

bool Skills::remove(const std::string& id) {
    std::lock_guard<std::mutex> guard(lock_);
    auto it = std::find_if(items_.begin(), items_.end(), [&](const Skill& s) { return s.id == id; });
    if (it == items_.end()) return false;
    items_.erase(it);
    save_locked();
    return true;
}

std::vector<Skill> Skills::pick(const std::vector<std::string>& ids) const {
    std::lock_guard<std::mutex> guard(lock_);
    std::vector<Skill> out;
    std::set<std::string> seen;
    for (const std::string& id : ids) {
        if (!seen.insert(id).second) continue;
        for (const Skill& skill : items_) {
            if (skill.id == id) {
                out.push_back(skill);
                break;
            }
        }
    }
    return out;
}

std::vector<std::string> Skills::known(const std::vector<std::string>& ids) const {
    std::vector<std::string> out;
    for (const Skill& skill : pick(ids)) out.push_back(skill.id);
    return out;
}

std::vector<std::string> skill_ids_of(const Json& value) {
    std::vector<std::string> out;
    std::set<std::string> seen;
    for (const Json& item : value.items()) {
        if (!item.is_string() || !is_hex_id(item.str())) continue;
        if (seen.insert(item.str()).second) out.push_back(item.str());
    }
    return out;
}

std::string skills_block(const std::vector<Skill>& own, const std::vector<Skill>& chat) {
    std::set<std::string> in_chat;
    for (const Skill& skill : chat) in_chat.insert(skill.id);
    std::vector<const Skill*> yours;
    for (const Skill& skill : own) {
        if (!in_chat.count(skill.id)) yours.push_back(&skill);
    }
    if (chat.empty() && yours.empty()) return {};

    std::string out =
        "Skills are saved steps for one kind of task, written by the person you help. Follow a skill's steps whenever "
        "the request fits it. You do not need to say that you are using a skill.";
    if (!chat.empty()) {
        out += "\n\nThe person turned these skills on for this chat. Follow them in every reply here:";
        for (const Skill& skill : chat) out += "\n\n## " + skill.name + "\n" + skill.text;
    }
    if (!yours.empty()) {
        out += "\n\nYour own skills. Use one whenever the request fits it:";
        for (const Skill* skill : yours) out += "\n\n## " + skill->name + "\n" + skill->text;
    }
    return out;
}

}  // namespace aether
