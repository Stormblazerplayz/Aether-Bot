// Small helpers: text encodings, ids, time, files. No dependencies beyond the C++ library and Windows.
#pragma once

#include <cstdint>
#include <filesystem>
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

// Brings this app's own window up (restores it if minimized). False when there is none (tests, other systems).
bool raise_own_window();
// Flashes this app's window title and taskbar button until it is in front. False when there is no window.
bool flash_own_window();
// True when this app's own window is the one in front (the user is looking at it). False when another window is, or
// when the window cannot be found. Never changes anything.
bool own_window_in_front();

}  // namespace aether
