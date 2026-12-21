#include "corrections_store.h"

#include <mutex>
#include <stdexcept>
#include <vector>

#include "json.h"
#include "util.h"

namespace fs = std::filesystem;

namespace aether::corrections_store {

namespace {

std::mutex& lock_of() {
    static std::mutex m;
    return m;
}

bool supported_ext(const std::string& ext) { return ext == "png" || ext == "jpg" || ext == "gif" || ext == "webp"; }

// The digits of an ISO time: 2026-12-20T23:05:00.123Z -> 20261220230500123.
std::string digits_of(const std::string& stamp) {
    std::string out;
    for (char c : stamp) {
        if (c >= '0' && c <= '9') out.push_back(c);
    }
    return out;
}

// Copies the text of a damaged or repaired file aside, so the person can still read what was there.
void keep_copy(const fs::path& root, const std::string& text, const std::string& why) {
    const fs::path copy = root / ("corrections-" + why + "-" + digits_of(now_iso()) + ".json");
    write_file_atomic(copy, text);
}

void save_locked(const fs::path& root, const corrections::Board& board) {
    write_file_atomic(file_of(root), corrections::to_json(board).dump());
}

// Reads the file. Called with the lock held. A file that does not parse is copied aside and an empty board is saved;
// a file with items that had to be left out or changed is copied aside and saved in its repaired form.
corrections::Board load_locked(const fs::path& root) {
    const fs::path file = file_of(root);
    if (!fs::exists(file)) return corrections::Board();
    std::string text;
    if (!read_file(file, text)) throw std::runtime_error("The corrections file could not be read. Nothing was changed.");
    Json parsed;
    if (!Json::parse(text, parsed)) {
        keep_copy(root, text, "damaged");
        corrections::Board empty;
        empty.repaired = 1;
        save_locked(root, empty);
        return empty;
    }
    corrections::Board board = corrections::from_json(parsed);
    if (board.repaired > 0) {
        keep_copy(root, text, "repaired");
        save_locked(root, board);
    }
    return board;
}

}  // namespace

fs::path file_of(const fs::path& root) { return root / "corrections.json"; }

fs::path pictures_of(const fs::path& root) { return root / "corrections"; }

corrections::Board load(const fs::path& root) {
    std::lock_guard<std::mutex> guard(lock_of());
    return load_locked(root);
}

corrections::Outcome mutate(const fs::path& root, const std::function<corrections::Outcome(corrections::Board&)>& change) {
    std::lock_guard<std::mutex> guard(lock_of());
    corrections::Board board = load_locked(root);
    corrections::Outcome outcome = change(board);
    if (outcome.ok) save_locked(root, board);  // a refused change saves nothing
    return outcome;
}

corrections::Outcome attach_picture(const fs::path& root, const std::string& id, const std::string& bytes,
                                    const std::string& ext, const std::string& now) {
    std::lock_guard<std::mutex> guard(lock_of());
    corrections::Outcome refused;
    if (!supported_ext(ext)) {
        refused.error = "Only PNG, JPEG, GIF and WEBP pictures can be attached.";
        return refused;
    }
    corrections::Board board = load_locked(root);
    // The name is the id, the time and a number when that name is already taken, so an older picture is never replaced.
    const std::string base = id + "-" + digits_of(now);
    std::string name = base + "." + ext;
    for (int n = 2; fs::exists(pictures_of(root) / name); ++n) {
        name = base + "-" + std::to_string(n) + "." + ext;
    }
    corrections::Board trial = board;
    corrections::Outcome outcome = corrections::verify(trial, id, name, now);
    if (!outcome.ok) return outcome;  // the check failed, so nothing is written
    fs::create_directories(pictures_of(root));
    write_file_atomic(pictures_of(root) / name, bytes);  // the picture first, so a verified item always has its file
    save_locked(root, trial);
    return outcome;
}

std::optional<fs::path> picture_file(const fs::path& root, const std::string& name) {
    if (!corrections::valid_picture_name(name)) return std::nullopt;
    const fs::path file = pictures_of(root) / name;
    if (!fs::exists(file)) return std::nullopt;
    return file;
}

std::string rules_for_answer(const fs::path& root, const std::string& now) {
    std::lock_guard<std::mutex> guard(lock_of());
    corrections::Board board = load_locked(root);
    std::vector<std::string> ids;
    const std::string text = corrections::rules_for_prompt(board, &ids);
    if (text.empty()) return text;
    corrections::note_check(board, now, static_cast<long long>(ids.size()));
    save_locked(root, board);
    return text;
}

}  // namespace aether::corrections_store
