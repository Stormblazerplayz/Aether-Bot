// Small helpers: text encodings, ids, time, files. No dependencies beyond the C++ library and Windows.
#pragma once

#include <cstdint>
#include <filesystem>
#include <functional>
#include <string>
#include <string_view>

namespace aether {

std::wstring widen(std::string_view utf8);
std::string narrow(std::wstring_view wide);

// UTF-8
bool utf8_valid(std::string_view s);
size_t utf8_count(std::string_view s);                          // code points
std::string utf8_prefix(std::string_view s, size_t max_points);  // first max_points code points
uint32_t utf8_next(std::string_view s, size_t& i);              // decodes one code point, advances i
void utf8_append(std::string& out, uint32_t cp);

// Whitespace the way Python's str.split() sees it.
bool is_space_cp(uint32_t cp);
std::string trim(std::string_view s);
std::string rtrim(std::string_view s);
std::string collapse_spaces(std::string_view s);  // words joined by single spaces
// The text without its carriage returns: "\r\n" becomes "\n". A file checked out on Windows may have them.
std::string unix_newlines(std::string_view text);
// Words the way two short texts are compared to see if they say the same: single spaces, ASCII lower case.
std::string same_words(std::string_view text);
// True when the text has at least one letter or digit (or any character outside ASCII) in it: a lone quote or "..." is
// no words.
bool has_words(std::string_view text);

// ASCII case-insensitive search for needle in hay, starting at from. npos if it is not there.
size_t find_ci(std::string_view hay, std::string_view needle, size_t from = 0);
// The longest end of text that could be the start of tag (but is not all of it), ignoring ASCII case.
// A filter holds that much back until the next piece shows whether the tag is coming.
size_t partial_tag_suffix(std::string_view text, std::string_view tag);

bool is_hex_id(std::string_view s);  // exactly 32 lowercase hex digits
std::string random_bytes(size_t count);
std::string new_id();     // 32 hex digits
std::string new_token();  // 32 random bytes, URL-safe base64
std::string now_iso();    // UTC, millisecond precision

std::string base64_encode(std::string_view data);
bool base64_decode(std::string_view text, std::string& out);  // strict: padding required

bool read_file(const std::filesystem::path& path, std::string& out);
// Writes to a temp file, then replaces the target. Antivirus can hold new files for a
// moment, so the replace is retried. Throws std::runtime_error.
void write_file_atomic(const std::filesystem::path& path, std::string_view data);

bool constant_time_equals(std::string_view a, std::string_view b);
std::string env_var(const wchar_t* name);

// Runs fn once on a new thread that nobody waits for. False (and fn is never run) when no thread could be made.
// Use this for every short-lived background thread instead of std::thread(...).detach(): in a MinGW build the C++
// runtime starts detached threads through winpthreads, which reuses its thread records so fast that a thread can be
// lost (it never runs) or start with an empty argument (the program crashes). Windows' own _beginthreadex has no such
// record. As with std::thread, an exception that leaves fn ends the program.
[[nodiscard]] bool run_detached(std::function<void()> fn);
// For tests: the next `count` calls of run_detached fail, as if the system had no thread to give. 0 turns it off.
void fail_detached_for_tests(int count);

}  // namespace aether
