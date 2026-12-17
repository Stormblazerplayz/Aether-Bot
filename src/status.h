// The small status file Nimbus reads: whether Aether is answering right now, and the title of its main chat.
// The file is written only when busy or the title changes, or at most every few seconds, so an idle app costs nothing.
#pragma once

#include <cstdint>
#include <filesystem>
#include <string>
#include <string_view>

namespace aether {

// What the last write held, so the next call knows whether anything changed.
struct StatusWriter {
    std::string last_busy_and_title;  // "busy|title" of the last write
    uint64_t last_ms = 0;             // when the file was last written
};

// The file's text: {"busy":true|false,"title":"...","updated":<ms since 1970>}.
std::string status_text(bool busy, std::string_view chat_title, uint64_t now_ms);

// Writes the file when busy or the title changed since the last write, or when at least 5 seconds have passed.
// Returns true if it wrote. A write that fails throws, like the other settings writes.
bool write_status(const std::filesystem::path& file, bool busy, std::string_view chat_title, uint64_t now_ms,
                  StatusWriter& writer);

}  // namespace aether
