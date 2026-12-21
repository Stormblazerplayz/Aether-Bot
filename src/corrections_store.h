// The corrections memory on disk: corrections.json in the data folder, and the picture of each verified correction in
// the corrections folder. One lock covers every read and write, so the Corrections window and an answer being written
// never undo each other's change. A damaged file is copied aside before it is repaired, so nothing is lost.
#pragma once

#include <filesystem>
#include <functional>
#include <optional>
#include <string>

#include "corrections.h"

namespace aether::corrections_store {

std::filesystem::path file_of(const std::filesystem::path& root);      // corrections.json
std::filesystem::path pictures_of(const std::filesystem::path& root);  // corrections/

// The saved board, or an empty one when there is no file yet. Throws std::runtime_error when the file cannot be read.
corrections::Board load(const std::filesystem::path& root);

// Loads, applies change, and saves when change succeeded. Returns what change returned.
corrections::Outcome mutate(const std::filesystem::path& root,
                            const std::function<corrections::Outcome(corrections::Board&)>& change);

// Verifies correction id with a picture (bytes, and ext: png, jpg, gif or webp). The check runs first, so a refused
// picture is never saved. The picture goes to the corrections folder under a new name, and the correction records it.
corrections::Outcome attach_picture(const std::filesystem::path& root, const std::string& id, const std::string& bytes,
                                    const std::string& ext, const std::string& now);

// The saved picture a correction names, when the file is still there.
std::optional<std::filesystem::path> picture_file(const std::filesystem::path& root, const std::string& name);

// The rules text for one answer, at time now. Records the check when there are rules. Empty when there are none.
std::string rules_for_answer(const std::filesystem::path& root, const std::string& now);

}  // namespace aether::corrections_store
