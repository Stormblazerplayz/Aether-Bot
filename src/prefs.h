// The page's own choices that have to survive a restart: the words typed and not sent, the work-time slider, the Think
// and Search switches, the voice and sound settings, and the first-time hellos that are still waiting.
//
// The page cannot keep these itself. Aether serves its page from a port that is different at every start, and a browser
// keeps its local storage for each address, so what the page saved last time is out of reach this time. The page sends
// each choice here instead, as text under a name that starts with "aether.", and asks for all of them when it opens.
// They are kept in prefs.json in the data folder. The engine does not read them: it only keeps them safe.
#pragma once

#include <cstddef>
#include <filesystem>
#include <map>
#include <mutex>
#include <string>
#include <string_view>

#include "json.h"

namespace aether {

inline constexpr size_t kPrefNameChars = 40;         // a name like "aether.draft.v1"
inline constexpr size_t kPrefValueBytes = 1000000;   // one choice; the words typed for every chat make the biggest
inline constexpr size_t kPrefsTotalBytes = 2000000;  // all of them together, names included
inline constexpr size_t kMaxPrefs = 24;

// "" when this can be the name of a choice: "aether." and then small letters, digits, dots, dashes or underscores, at
// most kPrefNameChars in all. Else the sentence that says what is wrong.
std::string pref_name_problem(std::string_view name);

// What came of a change: kept, refused because of what it holds (the page must not send it again as it is), or not
// saved because the file could not be written (the page may try again).
enum class PrefsResult { Kept, Refused, NotSaved };

class PagePrefs {
public:
    // Reads the saved file now. A file that is missing or damaged gives no choices; a choice in it that the rules above
    // refuse is left out.
    explicit PagePrefs(std::filesystem::path file);

    // Every choice, as {name: text}.
    Json all() const;

    // The page's change: {"set": {name: text}}, where a null forgets the name. All of it or none of it. Refused, with the
    // reason in problem, when anything is not acceptable (a name, something that is not text, a choice that is too big,
    // too many choices, too much in all); NotSaved when the file cannot be written. Nothing is changed in either case.
    // kept is how many choices there are afterwards.
    PrefsResult update(const Json& patch, size_t& kept, std::string& problem);

private:
    void write(const std::map<std::string, std::string>& table) const;  // throws std::exception

    std::filesystem::path file_;
    mutable std::mutex lock_;
    std::map<std::string, std::string> table_;
};

}  // namespace aether
