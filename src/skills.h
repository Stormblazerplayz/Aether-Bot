// Skills: saved instructions for one kind of task ("Quiz me", "Explain it simply"). The person keeps a library of them
// in skills.json in the data folder. A skill reaches a bot in three ways:
//   - the person turns it on for a chat (the chat keeps up to kMaxChatSkills of them),
//   - the person turns it on for a bot (the bot keeps up to kMaxBotSkills of them, and brings them to every chat),
//   - the bot saves one itself with the save_skill tool, when the person walks it through a task and asks it to remember.
// Either way the skill's words are added to the system text of the reply (skills_block), so any model can follow them.
#pragma once

#include <filesystem>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

inline constexpr size_t kMaxSkills = 30;        // in the library
inline constexpr size_t kSkillNameChars = 40;
inline constexpr size_t kSkillTextChars = 2000;
inline constexpr size_t kMaxChatSkills = 3;     // turned on for one chat
inline constexpr size_t kMaxBotSkills = 6;      // turned on for one bot

struct Skill {
    std::string id;    // 32 hex digits
    std::string name;  // one line, at most kSkillNameChars characters
    std::string text;  // the steps, at most kSkillTextChars characters, line breaks kept
    std::string from;  // the bot that saved it with save_skill; empty for one the person wrote
};

// A name as it is kept: one line, single spaces, at most kSkillNameChars characters.
std::string clean_skill_name(std::string_view raw);

// The steps as they are kept: Unix line breaks, no control characters except line breaks and tabs, no blank lines at
// the start or end, spaces at the end of a line dropped, and no more than one blank line in a row.
std::string clean_skill_text(std::string_view raw);

// What the library keeps in a file and hands to the page: [{id, name, text, from}] in the order the skills were made.
class Skills {
public:
    explicit Skills(std::filesystem::path file);

    Json list() const;
    std::vector<Skill> all() const;
    std::optional<Skill> find(const std::string& id) const;
    size_t size() const;

    // Makes a skill. False, with the reason (worded for the person), when the name or the steps will not do or the
    // library is full. made is the saved skill when it worked. from is the bot's name when a bot saved it.
    bool add(const std::string& name, const std::string& text, const std::string& from, Skill& made,
             std::string& problem);

    // Changes the fields that are given (a null pointer keeps what the skill has). False, with the reason, when the
    // new words will not do. Throws NotFound when there is no such skill.
    bool update(const std::string& id, const std::string* name, const std::string* text, Skill& saved,
                std::string& problem);

    // False when there was no such skill.
    bool remove(const std::string& id);

    // The skills for these ids, in the order given, with ids that are not in the library and repeats left out.
    std::vector<Skill> pick(const std::vector<std::string>& ids) const;
    // The same ids, kept in order, with ids that are not in the library and repeats left out.
    std::vector<std::string> known(const std::vector<std::string>& ids) const;

private:
    void save_locked() const;
    std::string check_locked(const std::string& id, const std::string& name, const std::string& text) const;

    std::filesystem::path file_;
    mutable std::mutex lock_;
    std::vector<Skill> items_;
};

// The ids in a JSON array of strings (anything else is skipped), in order, without repeats.
std::vector<std::string> skill_ids_of(const Json& value);

// The part of a bot's system text that carries skills. chat holds the skills the person turned on for this chat, own
// the skills turned on for the bot (a skill in both is only told once, as one for the chat). Empty when there are none.
std::string skills_block(const std::vector<Skill>& own, const std::vector<Skill>& chat);

}  // namespace aether
