// Tests for the skill library: the words a skill is kept with, the limits, the file it is kept in, and the part of a
// bot's system text that carries the skills.
#include <algorithm>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include "check.h"
#include "skills.h"
#include "store.h"
#include "tests.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

namespace {

fs::path scratch_dir(const std::string& name) {
    fs::path dir = fs::temp_directory_path() / ("aether-skills-" + name);
    std::error_code ignore;
    fs::remove_all(dir, ignore);
    fs::create_directories(dir);
    return dir;
}

bool throws_not_found(Skills& skills, const std::string& id) {
    Skill saved;
    std::string problem;
    try {
        skills.update(id, nullptr, nullptr, saved, problem);
    } catch (const NotFound&) {
        return true;
    }
    return false;
}

}  // namespace

void test_skills() {
    // ---- the words a skill is kept with
    CHECK(clean_skill_text("a  \r\n\r\n\r\nb  ") == "a\n\nb");   // CRLF is one break, blank lines become one, line ends trimmed
    CHECK(clean_skill_text("   x") == "x");                       // spaces at the start go
    CHECK(clean_skill_text("a\x01" "b") == "ab");                 // a control character is dropped
    CHECK(clean_skill_text("a\tb") == "a\tb");                    // a tab is kept
    CHECK(clean_skill_text("   \n  ") == "");                     // only spaces is nothing
    CHECK(clean_skill_name("  Quiz   me  ") == "Quiz me");

    // ---- the library, kept in a file
    const fs::path dir = scratch_dir("library");
    const fs::path file = dir / "skills.json";
    Skills skills(file);
    CHECK(skills.size() == 0);
    CHECK(skills.list().items().empty());

    Skill quiz;
    std::string problem;
    CHECK(skills.add("Quiz me", "Ask one question at a time.\nWait for my answer.", "", quiz, problem));
    CHECK(problem.empty());
    CHECK(quiz.id.size() == 32 && is_hex_id(quiz.id));
    CHECK(quiz.name == "Quiz me");
    CHECK(quiz.text == "Ask one question at a time.\nWait for my answer.");
    CHECK(quiz.from.empty());
    CHECK(skills.size() == 1);

    // the same name in other capitals and spacing is taken
    Skill again;
    CHECK(!skills.add("  quiz   ME ", "Other steps.", "", again, problem));
    CHECK(problem == "There is already a skill called \"Quiz me\".");
    // an empty name and empty steps are refused, with the reason
    CHECK(!skills.add("   ", "Steps.", "", again, problem) && problem == "Give the skill a name.");
    CHECK(!skills.add("Blank", " \n ", "", again, problem) &&
          problem == "Write what the bot should do when it uses this skill.");
    CHECK(skills.size() == 1);

    // a skill saved by a bot keeps the bot's name
    Skill from_bot;
    CHECK(skills.add("Summarise", "Give three short points.", "Study Buddy", from_bot, problem));
    CHECK(from_bot.from == "Study Buddy");

    // the text at its limit is kept, and one character more is refused
    Skill long_one;
    CHECK(skills.add("Long", std::string(kSkillTextChars, 'x'), "", long_one, problem));
    CHECK(utf8_count(long_one.text) == kSkillTextChars);
    CHECK(!skills.add("Too long", std::string(kSkillTextChars + 1, 'x'), "", again, problem));
    CHECK(problem == "What the bot should do can be up to 2000 characters.");

    // the file holds what was kept, and a new library reads it back
    Skills reread(file);
    CHECK(reread.size() == 3);
    CHECK(reread.find(quiz.id).has_value() && reread.find(quiz.id)->text == quiz.text);
    CHECK(reread.find(from_bot.id).has_value() && reread.find(from_bot.id)->from == "Study Buddy");
    CHECK(!reread.find("00000000000000000000000000000000").has_value());

    // update: a name can change while the steps stay, and a taken name is refused
    Skill saved;
    std::string new_name = "Quiz me well";
    CHECK(skills.update(quiz.id, &new_name, nullptr, saved, problem));
    CHECK(saved.name == "Quiz me well" && saved.text == quiz.text);
    std::string taken = "SUMMARISE";
    CHECK(!skills.update(quiz.id, &taken, nullptr, saved, problem));
    CHECK(problem == "There is already a skill called \"Summarise\".");
    CHECK(throws_not_found(skills, "00000000000000000000000000000000"));

    // remove: once only
    CHECK(skills.remove(from_bot.id));
    CHECK(!skills.remove(from_bot.id));
    CHECK(skills.size() == 2);

    // a file that is not JSON gives an empty library, and nothing crashes
    {
        std::ofstream out(file, std::ios::binary | std::ios::trunc);
        out << "{not json";
    }
    Skills broken(file);
    CHECK(broken.size() == 0);

    // the library holds at most 30 skills
    const fs::path full_dir = scratch_dir("full");
    Skills full(full_dir / "skills.json");
    for (int i = 1; i <= 30; ++i) {
        Skill made;
        CHECK(full.add("Skill " + std::to_string(i), "Steps " + std::to_string(i) + ".", "", made, problem));
    }
    CHECK(full.size() == 30);
    Skill extra;
    CHECK(!full.add("Skill 31", "Steps 31.", "", extra, problem));
    CHECK(problem == "The library has 30 skills, which is the most. Delete one first.");

    // ---- which skills a chat or bot holds
    std::vector<std::string> wanted = {quiz.id, quiz.id, "not-an-id-but-32-chars-long-here!!", long_one.id};
    std::vector<std::string> known_ids = skills.known(wanted);
    CHECK(known_ids.size() == 2 && known_ids[0] == quiz.id && known_ids[1] == long_one.id);
    std::vector<Skill> picked = skills.pick({long_one.id, quiz.id, long_one.id});
    CHECK(picked.size() == 2 && picked[0].id == long_one.id && picked[1].id == quiz.id);

    // ids in a JSON array: strings only, valid ids only, no repeats, in order
    Json ids = Json::array();
    ids.push(Json(quiz.id));
    ids.push(Json(5));
    ids.push(Json(std::string("nope")));
    ids.push(Json(quiz.id));
    ids.push(Json(long_one.id));
    std::vector<std::string> parsed_ids = skill_ids_of(ids);
    CHECK(parsed_ids.size() == 2 && parsed_ids[0] == quiz.id && parsed_ids[1] == long_one.id);
    CHECK(skill_ids_of(Json::object()).empty());

    // ---- the part of a system text that carries the skills
    CHECK(skills_block({}, {}).empty());
    const std::string block = skills_block({quiz, from_bot}, {quiz});
    // a skill in both lists is told once, as one for this chat
    const auto count_of = [](const std::string& text, const std::string& part) {
        size_t n = 0;
        for (size_t at = text.find(part); at != std::string::npos; at = text.find(part, at + part.size())) ++n;
        return n;
    };
    CHECK(count_of(block, "## Quiz me\n") == 1);
    CHECK(count_of(block, "## Summarise\n") == 1);
    CHECK(block.find("turned these skills on for this chat") != std::string::npos);
    CHECK(block.find("Your own skills") != std::string::npos);
    CHECK(block.find("Give three short points.") != std::string::npos);
    const std::string only_bot = skills_block({from_bot}, {});
    CHECK(only_bot.find("turned these skills on for this chat") == std::string::npos);
    CHECK(only_bot.find("Your own skills") != std::string::npos);

    std::error_code ignore;
    fs::remove_all(dir, ignore);
    fs::remove_all(full_dir, ignore);
}
