#include "prefs.h"

#include <exception>
#include <utility>

#include "util.h"

namespace aether {

namespace {

constexpr std::string_view kPrefix = "aether.";

bool name_char(char c) {
    return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '-' || c == '_';
}

// What a choice costs against the total: its name and its text.
size_t cost_of(const std::map<std::string, std::string>& table) {
    size_t total = 0;
    for (const auto& [name, text] : table) total += name.size() + text.size();
    return total;
}

}  // namespace

std::string pref_name_problem(std::string_view name) {
    if (name.size() > kPrefNameChars) return "A name can be up to 40 characters.";
    if (name.size() <= kPrefix.size() || name.substr(0, kPrefix.size()) != kPrefix) {
        return "A name starts with \"aether.\" and has a word of its own after it.";
    }
    for (const char c : name.substr(kPrefix.size())) {
        if (!name_char(c)) return "A name uses small letters, digits, dots, dashes and underscores only.";
    }
    return "";
}

PagePrefs::PagePrefs(std::filesystem::path file) : file_(std::move(file)) {
    std::string text;
    Json saved;
    if (!read_file(file_, text) || !Json::parse(text, saved)) return;
    const Json& list = saved.at("prefs");
    if (!list.is_object()) return;
    size_t total = 0;
    for (const std::string& name : list.keys()) {
        const Json& value = list.at(name);
        if (!value.is_string() || !pref_name_problem(name).empty() || value.str().size() > kPrefValueBytes) continue;
        const size_t cost = name.size() + value.str().size();
        if (table_.size() >= kMaxPrefs || total + cost > kPrefsTotalBytes) continue;  // a file edited by hand
        table_[name] = value.str();
        total += cost;
    }
}

Json PagePrefs::all() const {
    std::lock_guard<std::mutex> guard(lock_);
    Json out = Json::object();
    for (const auto& [name, text] : table_) out.set(name, text);
    return out;
}

PrefsResult PagePrefs::update(const Json& patch, size_t& kept, std::string& problem) {
    const Json* changes = patch.is_object() ? patch.find("set") : nullptr;
    if (!changes || !changes->is_object()) {
        problem = "Send the choices as {\"set\": {name: text}}.";
        return PrefsResult::Refused;
    }
    std::lock_guard<std::mutex> guard(lock_);
    std::map<std::string, std::string> next = table_;
    for (const std::string& name : changes->keys()) {
        const std::string wrong = pref_name_problem(name);
        if (!wrong.empty()) {
            problem = wrong;
            return PrefsResult::Refused;
        }
        const Json& value = changes->at(name);
        if (value.is_null()) {
            next.erase(name);
            continue;
        }
        if (!value.is_string()) {
            problem = "A choice is kept as text. Send null to forget one.";
            return PrefsResult::Refused;
        }
        if (value.str().size() > kPrefValueBytes) {
            problem = "That choice is too big to keep.";
            return PrefsResult::Refused;
        }
        next[name] = value.str();
    }
    if (next.size() > kMaxPrefs) {
        problem = "Too many choices are kept. The most is " + std::to_string(kMaxPrefs) + ".";
        return PrefsResult::Refused;
    }
    if (cost_of(next) > kPrefsTotalBytes) {
        problem = "The choices are too big to keep.";
        return PrefsResult::Refused;
    }
    if (next != table_) {
        try {
            write(next);
        } catch (const std::exception&) {
            problem = "Your choices could not be saved on this PC.";
            return PrefsResult::NotSaved;
        }
        table_ = std::move(next);
    }
    kept = table_.size();
    problem.clear();
    return PrefsResult::Kept;
}

void PagePrefs::write(const std::map<std::string, std::string>& table) const {
    Json list = Json::object();
    for (const auto& [name, text] : table) list.set(name, text);
    Json file = Json::object();
    file.set("prefs", std::move(list));
    write_file_atomic(file_, file.dump());
}

}  // namespace aether
