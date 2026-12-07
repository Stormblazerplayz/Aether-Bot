// Small things web.cpp and web_text.cpp share. Not part of the interface other files use.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace aether::webinternal {

inline char lower_char(char c) { return c >= 'A' && c <= 'Z' ? static_cast<char>(c - 'A' + 'a') : c; }
inline bool is_digit(char c) { return c >= '0' && c <= '9'; }
inline bool is_alpha(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
inline bool is_alnum(char c) { return is_digit(c) || is_alpha(c); }

inline int hex_value(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

inline std::string lower_text(std::string_view s) {
    std::string out(s);
    for (char& c : out) c = lower_char(c);
    return out;
}

// prefix must already be lower case.
inline bool starts_with_ci(std::string_view s, std::string_view prefix) {
    if (s.size() < prefix.size()) return false;
    for (size_t i = 0; i < prefix.size(); ++i) {
        if (lower_char(s[i]) != prefix[i]) return false;
    }
    return true;
}

// b must already be lower case.
inline bool equals_ci(std::string_view a, std::string_view b) { return a.size() == b.size() && starts_with_ci(a, b); }

inline bool is_html_space(char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f'; }

inline std::string_view trim_ascii(std::string_view s) {
    while (!s.empty() && is_html_space(s.front())) s.remove_prefix(1);
    while (!s.empty() && is_html_space(s.back())) s.remove_suffix(1);
    return s;
}

// A link whose address is longer than this is not numbered: too long to be worth listing.
inline constexpr size_t kLinkAddressChars = 300;

// True for a character that may reach the bot. Control characters, characters that cannot be seen (zero width, text
// direction tricks, the "tag" characters), private use characters (icon fonts, and the link marks this module adds
// itself) and non-characters are not kept, so a page cannot hide words in a text or fake a link mark.
bool keep_code_point(uint32_t cp);

// A text as one line of words: every kind of white space and every control character becomes one space (never two in a
// row), characters that cannot be seen are left out (see keep_code_point), bad bytes become U+FFFD, and the ends are
// trimmed. A name or a value for a form is compared and shown only in this form, so what the bot reads in a listing is
// what it can write back.
std::string clean_text(std::string_view text);

// What the bot typed into a text box, as one line: like clean_text, except that a zero width joiner, a zero width
// non-joiner and a variation selector stay. In some writing they are part of the words (a Persian word, a name in an
// Indian script) or of the picture (an emoji made of several), so a value without them is another value.
std::string clean_typed(std::string_view text);

// Cuts text to at most max bytes without splitting a character or a link mark. True when it cut.
bool cut_text_safely(std::string& text, size_t max);

}  // namespace aether::webinternal
