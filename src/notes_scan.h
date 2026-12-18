// A read-only look for notes on this PC about how the person likes to work (CLAUDE.md, AGENTS.md, preference and
// "about me" notes, vault notes). It only reads small text files, never secrets, and stops at a time and size cap.
#pragma once

#include <chrono>
#include <filesystem>
#include <string>
#include <vector>

namespace aether::notes_scan {

struct Limits {
    int max_entries = 6000;        // folder entries looked at
    int max_depth = 4;             // folders below each root
    int max_files = 12;            // notes kept
    size_t max_file_bytes = 200 * 1024;   // a bigger file is skipped
    size_t excerpt_chars = 700;    // what is kept of each note
    std::chrono::milliseconds budget{8000};
};

struct Found {
    std::string path;      // full path (UTF-8)
    std::string name;      // file name
    std::string excerpt;   // the start of the note, plain text
    unsigned long long bytes = 0;
};

struct Result {
    std::vector<Found> found;
    int entries = 0;
    bool truncated = false;   // stopped by a cap
};

// True for names that may hold secrets or are not notes at all: never opened.
bool is_secret_name(const std::string& file_name);
// True for a file name that looks like a note about how the person works.
bool is_note_name(const std::string& file_name);
// True for a folder that is never entered (build output, packages, hidden folders, system folders).
bool skip_folder(const std::string& folder_name);

Result scan(const std::vector<std::filesystem::path>& roots, const Limits& limits = Limits());

// The notes as short lines for the "About you" text: bullets taken from each note, at most max_chars characters.
std::string summarize(const std::vector<Found>& found, size_t max_chars);

}  // namespace aether::notes_scan
