// Turning a page's bytes into text a bot can read: the character set, the clean-up, HTML into plain words with numbered
// links, and cutting the text into parts. Nothing here touches the network.
#include <windows.h>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <map>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "util.h"
#include "web.h"
#include "web_internal.h"

namespace aether {

using namespace webinternal;

// ---------------------------------------------------------------- which characters are kept

bool webinternal::keep_code_point(uint32_t cp) {
    if (cp == '\n' || cp == '\t') return true;
    if (cp < 0x20 || cp == 0x7F) return false;
    if (cp >= 0x80 && cp < 0xA0) return false;           // C1 controls
    if (cp == 0xAD) return false;                        // soft hyphen
    if (cp >= 0x200B && cp <= 0x200F) return false;      // zero width characters, direction marks
    if (cp >= 0x202A && cp <= 0x202E) return false;      // text direction overrides
    if (cp >= 0x2060 && cp <= 0x206F) return false;      // word joiner, invisible operators, direction isolates
    if (cp >= 0xD800 && cp <= 0xDFFF) return false;      // halves of surrogate pairs
    if (cp >= 0xE000 && cp <= 0xF8FF) return false;      // private use: icon fonts, and this module's own link marks
    if (cp >= 0xFDD0 && cp <= 0xFDEF) return false;      // non-characters
    if (cp >= 0xFE00 && cp <= 0xFE0F) return false;      // variation selectors
    if (cp == 0xFEFF) return false;                      // byte order mark, zero width no-break space
    if (cp >= 0xFFF9 && cp <= 0xFFFB) return false;      // annotation marks
    if ((cp & 0xFFFE) == 0xFFFE) return false;           // the last two code points of every plane
    if (cp >= 0xE0000) return false;                     // "tag" characters, more variation selectors, private use
    return true;
}

bool webinternal::cut_text_safely(std::string& text, size_t max) {
    if (text.size() <= max) return false;
    size_t cut = max;
    while (cut > 0 && (static_cast<unsigned char>(text[cut]) & 0xC0) == 0x80) --cut;  // not inside a character
    if (cut > 0) {
        const size_t open = text.rfind(kLinkOpen, cut - 1);  // ... and not inside a link mark
        if (open != std::string::npos) {
            const size_t close = text.find(kLinkClose, open + 3);
            if (close == std::string::npos || close >= cut) cut = open;
        }
    }
    text.resize(cut);
    return true;
}

namespace {

// ---------------------------------------------------------------- character sets

enum class Coding { Utf8, Utf16Le, Utf16Be, Page };

struct Encoding {
    Coding coding = Coding::Utf8;
    UINT page = 0;
};

struct NamedCharset {
    const char* name;
    UINT page;
};

// Names pages use, and the Windows code page that reads each. (Browsers read iso-8859-1 as windows-1252 and iso-8859-9
// as windows-1254, so this does too.)
const NamedCharset kCharsets[] = {
    {"us-ascii", 1252},     {"ascii", 1252},          {"iso-8859-1", 1252},   {"latin1", 1252},
    {"latin-1", 1252},      {"l1", 1252},             {"windows-1252", 1252}, {"cp1252", 1252},
    {"iso-8859-15", 28605}, {"iso-8859-2", 28592},    {"iso-8859-3", 28593},  {"iso-8859-4", 28594},
    {"iso-8859-5", 28595},  {"iso-8859-6", 28596},    {"iso-8859-7", 28597},  {"iso-8859-8", 28598},
    {"iso-8859-9", 1254},   {"iso-8859-13", 28603},   {"windows-1250", 1250}, {"windows-1251", 1251},
    {"windows-1253", 1253}, {"windows-1254", 1254},   {"windows-1255", 1255}, {"windows-1256", 1256},
    {"windows-1257", 1257}, {"windows-1258", 1258},   {"koi8-r", 20866},      {"koi8-u", 21866},
    {"shift_jis", 932},     {"shift-jis", 932},       {"sjis", 932},          {"x-sjis", 932},
    {"ms932", 932},         {"windows-31j", 932},     {"euc-jp", 51932},      {"iso-2022-jp", 50220},
    {"gbk", 936},           {"gb2312", 936},          {"gb18030", 54936},     {"big5", 950},
    {"big5-hkscs", 950},    {"euc-kr", 949},          {"ks_c_5601-1987", 949}, {"windows-874", 874},
    {"tis-620", 874},       {"iso-8859-11", 874},
    // Other spellings pages use for the same sets.
    {"iso8859-1", 1252},    {"iso_8859-1", 1252},     {"iso88591", 1252},
    {"iso8859-2", 28592},   {"iso_8859-2", 28592},    {"latin2", 28592},      {"iso8859-5", 28595},
    {"iso_8859-5", 28595},  {"iso8859-7", 28597},     {"iso_8859-7", 28597},  {"iso8859-9", 1254},
    {"iso_8859-9", 1254},   {"latin5", 1254},         {"iso8859-15", 28605},  {"iso_8859-15", 28605},
    {"latin9", 28605},      {"cp1250", 1250},         {"cp1251", 1251},       {"cp1253", 1253},
    {"cp1254", 1254},       {"cp1255", 1255},         {"cp1256", 1256},       {"cp1257", 1257},
    {"cp1258", 1258},       {"win-1250", 1250},       {"win-1251", 1251},     {"win-1252", 1252},
    {"x-cp1251", 1251},     {"x-cp1252", 1252},       {"x-windows-1251", 1251}, {"x-gbk", 936},
    {"cp936", 936},         {"ms936", 936},           {"gb_2312-80", 936},    {"euc_kr", 949},
    {"euckr", 949},         {"cp949", 949},           {"ks_c_5601", 949},     {"cp950", 950},
    {"euc_jp", 51932},      {"eucjp", 51932},         {"cp932", 932},
    {"cp874", 874},         {"koi8r", 20866},         {"koi8-ru", 21866},
};

bool find_charset(std::string_view name, Encoding& out) {
    std::string n = lower_text(trim_ascii(name));
    while (!n.empty() && (n.front() == '"' || n.front() == '\'')) n.erase(n.begin());
    while (!n.empty() && (n.back() == '"' || n.back() == '\'' || n.back() == ';')) n.pop_back();
    if (n.empty()) return false;
    if (n == "utf-8" || n == "utf8") {
        out = Encoding{Coding::Utf8, 0};
        return true;
    }
    if (n == "utf-16" || n == "utf-16le") {
        out = Encoding{Coding::Utf16Le, 0};
        return true;
    }
    if (n == "utf-16be") {
        out = Encoding{Coding::Utf16Be, 0};
        return true;
    }
    for (const NamedCharset& c : kCharsets) {
        if (n == c.name) {
            out = Encoding{Coding::Page, c.page};
            return true;
        }
    }
    return false;
}

// The name a page gives itself in its first bytes: <meta charset=x>, <meta ... content="text/html; charset=x"> or an XML
// declaration.
std::string sniff_charset(std::string_view body) {
    const std::string_view head = body.substr(0, 4096);
    const auto token_after = [&](size_t from) -> std::string {
        size_t j = from;
        while (j < head.size() && is_html_space(head[j])) ++j;
        if (j >= head.size() || head[j] != '=') return {};
        ++j;
        while (j < head.size() && is_html_space(head[j])) ++j;
        if (j < head.size() && (head[j] == '"' || head[j] == '\'')) ++j;
        size_t k = j;
        while (k < head.size() && (is_alnum(head[k]) || head[k] == '_' || head[k] == '-' || head[k] == ':' ||
                                   head[k] == '.')) {
            ++k;
        }
        return std::string(head.substr(j, k - j));
    };
    for (size_t at = find_ci(head, "charset"); at != std::string_view::npos; at = find_ci(head, "charset", at + 7)) {
        std::string found = token_after(at + 7);
        if (!found.empty()) return found;
    }
    if (starts_with_ci(head, "<?xml")) {
        const size_t at = find_ci(head, "encoding");
        if (at != std::string_view::npos) return token_after(at + 8);
    }
    return {};
}

// UTF-8 text with the characters worth keeping: bad bytes become U+FFFD, line ends become \n, and nothing the bot should
// not be shown is left.
std::string clean_utf8(std::string_view text) {
    std::string out;
    out.reserve(text.size());
    size_t i = 0;
    while (i < text.size()) {
        const unsigned char c = static_cast<unsigned char>(text[i]);
        if (c < 0x80) {
            ++i;
            if (c == '\r') {
                if (i < text.size() && text[i] == '\n') ++i;
                out += '\n';
            } else if (c == '\n' || c == '\t' || (c >= 0x20 && c != 0x7F)) {
                out += static_cast<char>(c);
            }
            continue;
        }
        uint32_t cp = utf8_next(text, i);
        if (cp == 0xFFFFFFFF) cp = 0xFFFD;
        if (keep_code_point(cp)) utf8_append(out, cp);
    }
    return out;
}

std::string utf16_to_utf8(std::string_view bytes, bool big_endian) {
    std::string out;
    const size_t units = bytes.size() / 2;
    const auto unit = [&](size_t k) -> uint32_t {
        const uint32_t a = static_cast<unsigned char>(bytes[k * 2]);
        const uint32_t b = static_cast<unsigned char>(bytes[k * 2 + 1]);
        return big_endian ? (a << 8) | b : (b << 8) | a;
    };
    for (size_t k = 0; k < units; ++k) {
        uint32_t u = unit(k);
        if (u >= 0xD800 && u <= 0xDBFF) {
            const uint32_t next = k + 1 < units ? unit(k + 1) : 0;
            if (next >= 0xDC00 && next <= 0xDFFF) {
                u = 0x10000 + ((u - 0xD800) << 10) + (next - 0xDC00);
                ++k;
            } else {
                u = 0xFFFD;
            }
        } else if (u >= 0xDC00 && u <= 0xDFFF) {
            u = 0xFFFD;
        }
        utf8_append(out, u);
    }
    return out;
}

std::string page_to_utf8(std::string_view bytes, UINT page) {
    if (bytes.empty()) return {};
    for (const UINT tryout : {page, static_cast<UINT>(1252)}) {
        const int n = MultiByteToWideChar(tryout, 0, bytes.data(), static_cast<int>(bytes.size()), nullptr, 0);
        if (n <= 0) continue;
        std::wstring wide(static_cast<size_t>(n), L'\0');
        MultiByteToWideChar(tryout, 0, bytes.data(), static_cast<int>(bytes.size()), wide.data(), n);
        return narrow(wide);
    }
    return std::string(bytes);
}

// ---------------------------------------------------------------- tidy lines

// No spaces at the end of a line, at most one blank line in a row, none at the start or the end.
std::string tidy_lines(std::string_view text) {
    std::string out;
    out.reserve(text.size());
    bool started = false;
    bool blank = false;
    size_t i = 0;
    while (i <= text.size()) {
        size_t end = text.find('\n', i);
        if (end == std::string_view::npos) end = text.size();
        std::string_view line = text.substr(i, end - i);
        while (!line.empty() && (line.back() == ' ' || line.back() == '\t')) line.remove_suffix(1);
        if (line.empty()) {
            if (started) blank = true;
        } else {
            if (started) out += blank ? "\n\n" : "\n";
            out += line;
            started = true;
            blank = false;
        }
        i = end + 1;
    }
    return out;
}

// ---------------------------------------------------------------- HTML entities

const std::map<std::string_view, uint32_t>& named_entities() {
    static const std::map<std::string_view, uint32_t> table = {
        {"amp", 38},      {"lt", 60},       {"gt", 62},       {"quot", 34},     {"apos", 39},     {"nbsp", 160},
        {"iexcl", 161},   {"cent", 162},    {"pound", 163},   {"curren", 164},  {"yen", 165},     {"brvbar", 166},
        {"sect", 167},    {"uml", 168},     {"copy", 169},    {"ordf", 170},    {"laquo", 171},   {"not", 172},
        {"shy", 173},     {"reg", 174},     {"macr", 175},    {"deg", 176},     {"plusmn", 177},  {"sup2", 178},
        {"sup3", 179},    {"acute", 180},   {"micro", 181},   {"para", 182},    {"middot", 183},  {"cedil", 184},
        {"sup1", 185},    {"ordm", 186},    {"raquo", 187},   {"frac14", 188},  {"frac12", 189},  {"frac34", 190},
        {"iquest", 191},  {"Agrave", 192},  {"Aacute", 193},  {"Acirc", 194},   {"Atilde", 195},  {"Auml", 196},
        {"Aring", 197},   {"AElig", 198},   {"Ccedil", 199},  {"Egrave", 200},  {"Eacute", 201},  {"Ecirc", 202},
        {"Euml", 203},    {"Igrave", 204},  {"Iacute", 205},  {"Icirc", 206},   {"Iuml", 207},    {"ETH", 208},
        {"Ntilde", 209},  {"Ograve", 210},  {"Oacute", 211},  {"Ocirc", 212},   {"Otilde", 213},  {"Ouml", 214},
        {"times", 215},   {"Oslash", 216},  {"Ugrave", 217},  {"Uacute", 218},  {"Ucirc", 219},   {"Uuml", 220},
        {"Yacute", 221},  {"THORN", 222},   {"szlig", 223},   {"agrave", 224},  {"aacute", 225},  {"acirc", 226},
        {"atilde", 227},  {"auml", 228},    {"aring", 229},   {"aelig", 230},   {"ccedil", 231},  {"egrave", 232},
        {"eacute", 233},  {"ecirc", 234},   {"euml", 235},    {"igrave", 236},  {"iacute", 237},  {"icirc", 238},
        {"iuml", 239},    {"eth", 240},     {"ntilde", 241},  {"ograve", 242},  {"oacute", 243},  {"ocirc", 244},
        {"otilde", 245},  {"ouml", 246},    {"divide", 247},  {"oslash", 248},  {"ugrave", 249},  {"uacute", 250},
        {"ucirc", 251},   {"uuml", 252},    {"yacute", 253},  {"thorn", 254},   {"yuml", 255},    {"OElig", 338},
        {"oelig", 339},   {"Scaron", 352},  {"scaron", 353},  {"Yuml", 376},    {"fnof", 402},    {"circ", 710},
        {"tilde", 732},   {"ensp", 8194},   {"emsp", 8195},   {"thinsp", 8201}, {"zwnj", 8204},   {"zwj", 8205},
        {"lrm", 8206},    {"rlm", 8207},    {"ndash", 8211},  {"mdash", 8212},  {"lsquo", 8216},  {"rsquo", 8217},
        {"sbquo", 8218},  {"ldquo", 8220},  {"rdquo", 8221},  {"bdquo", 8222},  {"dagger", 8224}, {"Dagger", 8225},
        {"bull", 8226},   {"hellip", 8230}, {"permil", 8240}, {"prime", 8242},  {"Prime", 8243},  {"lsaquo", 8249},
        {"rsaquo", 8250}, {"oline", 8254},  {"frasl", 8260},  {"euro", 8364},   {"trade", 8482},  {"larr", 8592},
        {"uarr", 8593},   {"rarr", 8594},   {"darr", 8595},   {"harr", 8596},   {"rArr", 8658},   {"hArr", 8660},
        {"forall", 8704}, {"part", 8706},   {"exist", 8707},  {"empty", 8709},  {"nabla", 8711},  {"isin", 8712},
        {"notin", 8713},  {"ni", 8715},     {"prod", 8719},   {"sum", 8721},    {"minus", 8722},  {"lowast", 8727},
        {"radic", 8730},  {"prop", 8733},   {"infin", 8734},  {"ang", 8736},    {"and", 8743},    {"or", 8744},
        {"cap", 8745},    {"cup", 8746},    {"int", 8747},    {"there4", 8756}, {"sim", 8764},    {"cong", 8773},
        {"asymp", 8776},  {"ne", 8800},     {"equiv", 8801},  {"le", 8804},     {"ge", 8805},     {"sub", 8834},
        {"sup", 8835},    {"sube", 8838},   {"supe", 8839},   {"oplus", 8853},  {"otimes", 8855}, {"perp", 8869},
        {"sdot", 8901},   {"lceil", 8968},  {"rceil", 8969},  {"lfloor", 8970}, {"rfloor", 8971}, {"loz", 9674},
        {"spades", 9824}, {"clubs", 9827},  {"hearts", 9829}, {"diams", 9830},  {"check", 10003}, {"alpha", 945},
        {"beta", 946},    {"gamma", 947},   {"delta", 948},   {"epsilon", 949}, {"zeta", 950},    {"eta", 951},
        {"theta", 952},   {"iota", 953},    {"kappa", 954},   {"lambda", 955},  {"mu", 956},      {"nu", 957},
        {"xi", 958},      {"omicron", 959}, {"pi", 960},      {"rho", 961},     {"sigmaf", 962},  {"sigma", 963},
        {"tau", 964},     {"upsilon", 965}, {"phi", 966},     {"chi", 967},     {"psi", 968},     {"omega", 969},
        {"Alpha", 913},   {"Beta", 914},    {"Gamma", 915},   {"Delta", 916},   {"Epsilon", 917}, {"Zeta", 918},
        {"Eta", 919},     {"Theta", 920},   {"Iota", 921},    {"Kappa", 922},   {"Lambda", 923},  {"Mu", 924},
        {"Nu", 925},      {"Xi", 926},      {"Omicron", 927}, {"Pi", 928},      {"Rho", 929},     {"Sigma", 931},
        {"Tau", 932},     {"Upsilon", 933}, {"Phi", 934},     {"Chi", 935},     {"Psi", 936},     {"Omega", 937},
    };
    return table;
}

// What a numeric reference between 0x80 and 0x9F means: browsers read it as a Windows-1252 character.
uint32_t windows_1252_high(uint32_t value) {
    static const uint32_t table[32] = {0x20AC, 0xFFFD, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021,
                                       0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0xFFFD, 0x017D, 0xFFFD,
                                       0xFFFD, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
                                       0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0xFFFD, 0x017E, 0x0178};
    return table[value - 0x80];
}

// Reads one entity at s[i] ('&'). Returns the bytes it takes and the character in cp, or 0 when it is no entity.
size_t parse_entity(std::string_view s, size_t i, uint32_t* cp) {
    size_t j = i + 1;
    if (j >= s.size()) return 0;
    if (s[j] == '#') {
        ++j;
        bool hex = false;
        if (j < s.size() && (s[j] == 'x' || s[j] == 'X')) {
            hex = true;
            ++j;
        }
        uint32_t value = 0;
        size_t digits = 0;
        while (j < s.size()) {
            const int d = hex ? hex_value(s[j]) : (is_digit(s[j]) ? s[j] - '0' : -1);
            if (d < 0) break;
            if (value <= 0x10FFFF) value = value * (hex ? 16u : 10u) + static_cast<uint32_t>(d);
            ++j;
            ++digits;
        }
        if (digits == 0) return 0;
        if (j < s.size() && s[j] == ';') ++j;
        if (value >= 0x80 && value <= 0x9F) value = windows_1252_high(value);
        if (value == 0 || value > 0x10FFFF || (value >= 0xD800 && value <= 0xDFFF)) value = 0xFFFD;
        *cp = value;
        return j - i;
    }
    size_t k = j;
    while (k < s.size() && k - j < 32 && is_alnum(s[k])) ++k;
    if (k == j) return 0;
    const std::string_view name = s.substr(j, k - j);
    const bool semicolon = k < s.size() && s[k] == ';';
    const auto found = named_entities().find(name);
    if (found == named_entities().end()) return 0;
    if (!semicolon) {  // only the oldest few may do without it, and only when no letter or "=" follows
        const bool old = name == "amp" || name == "lt" || name == "gt" || name == "quot" || name == "nbsp" ||
                         name == "copy" || name == "reg";
        if (!old || (k < s.size() && s[k] == '=')) return 0;
    }
    *cp = found->second;
    return k + (semicolon ? 1 : 0) - i;
}

// An attribute's value with its entities read and only the characters worth keeping. Tabs and line ends are spaces,
// except in an address (drop_breaks), where a browser drops them: "ht\ntp://x" is "http://x".
std::string decode_attribute(std::string_view raw, bool drop_breaks = false) {
    std::string out;
    size_t i = 0;
    while (i < raw.size()) {
        uint32_t cp = 0;
        if (raw[i] == '&') {
            const size_t used = parse_entity(raw, i, &cp);
            if (used) {
                i += used;
                if (cp == 0xA0) cp = ' ';
                if (drop_breaks && (cp == '\n' || cp == '\t')) continue;
                if (keep_code_point(cp)) utf8_append(out, cp);
                continue;
            }
        }
        cp = utf8_next(raw, i);
        if (cp == 0xFFFFFFFF) cp = 0xFFFD;
        if (cp == '\n' || cp == '\t') {
            if (drop_breaks) continue;
            cp = ' ';
        }
        if (keep_code_point(cp)) utf8_append(out, cp);
    }
    return out;
}

// ---------------------------------------------------------------- HTML into text

struct Attrs {
    std::string href, alt, title, aria_label, style, content, http_equiv, type;
    bool has_href = false;
    bool hidden = false;
    bool self_closing = false;  // "<svg/>": a slash right before the ">"
};

bool is_void_element(std::string_view n) {
    static const char* const names[] = {"area", "base", "br",    "col",   "embed", "hr",    "img",
                                        "input", "link", "meta", "param", "source", "track", "wbr"};
    for (const char* v : names) {
        if (n == v) return true;
    }
    return false;
}

// Elements whose content is not the page's words (or is only there for a browser that cannot show the real thing).
bool is_skipped_element(std::string_view n) {
    static const char* const names[] = {"svg",    "template", "iframe",   "object",   "canvas",
                                        "video",  "audio",    "select",   "noembed",  "noframes",
                                        "datalist", "math"};
    for (const char* v : names) {
        if (n == v) return true;
    }
    return false;
}

bool is_block_element(std::string_view n) {
    static const char* const names[] = {"address", "article", "aside",   "blockquote", "caption", "center", "dd",
                                        "details", "dialog",  "dir",     "div",        "dl",      "dt",     "fieldset",
                                        "figcaption", "figure", "footer", "form",      "header",  "hgroup", "main",
                                        "menu",    "nav",     "section", "summary",    "table",   "tbody",  "tfoot",
                                        "thead"};
    for (const char* v : names) {
        if (n == v) return true;
    }
    return false;
}

int heading_level(std::string_view n) {
    if (n.size() == 2 && n[0] == 'h' && n[1] >= '1' && n[1] <= '6') return n[1] - '0';
    return 0;
}

// Text nobody can see: an element that says it is hidden, or that is styled not to be shown.
// CSS comments are nothing and "\64isplay" is "display", as in a browser, so neither can hide the words from this check.
bool hidden_style(std::string_view style) {
    std::string squeezed;
    size_t i = 0;
    while (i < style.size()) {
        const char c = style[i];
        if (c == '/' && i + 1 < style.size() && style[i + 1] == '*') {
            const size_t end = style.find("*/", i + 2);
            if (end == std::string_view::npos) break;  // a comment left open runs to the end
            i = end + 2;
            continue;
        }
        if (c == '\\') {
            size_t j = i + 1;
            uint32_t value = 0;
            size_t digits = 0;
            while (j < style.size() && digits < 6 && hex_value(style[j]) >= 0) {
                value = value * 16 + static_cast<uint32_t>(hex_value(style[j]));
                ++j;
                ++digits;
            }
            if (digits > 0) {
                if (j < style.size() && is_html_space(style[j])) ++j;  // one space ends an escape
                squeezed += value > 0 && value < 0x80 ? lower_char(static_cast<char>(value)) : '?';
            } else if (j < style.size()) {
                if (!is_html_space(style[j])) squeezed += lower_char(style[j]);
                ++j;
            }
            i = j;
            continue;
        }
        if (!is_html_space(c)) squeezed += lower_char(c);
        ++i;
    }
    return squeezed.find("display:none") != std::string::npos || squeezed.find("visibility:hidden") != std::string::npos;
}

// Where the comment that starts at s[i] ("<!--") ends: "<!-->" and "<!--->" are empty comments, and "-->" or "--!>" ends
// any other. Returns the end of the text when it is never closed.
size_t comment_end(std::string_view s, size_t i) {
    size_t j = i + 4;
    if (j < s.size() && s[j] == '>') return j + 1;
    if (j + 1 < s.size() && s[j] == '-' && s[j + 1] == '>') return j + 2;
    for (;;) {
        const size_t dashes = s.find("--", j);
        if (dashes == std::string_view::npos) return s.size();
        size_t k = dashes + 2;
        while (k < s.size() && s[k] == '-') ++k;  // "--->" ends at its ">" too
        if (k < s.size() && s[k] == '>') return k + 1;
        if (k + 1 < s.size() && s[k] == '!' && s[k + 1] == '>') return k + 2;
        j = k;
    }
}

// An address without its scheme, short enough to read in a line.
std::string short_address(const std::string& address) {
    std::string s = address;
    if (starts_with_ci(s, "https://")) s.erase(0, 8);
    else if (starts_with_ci(s, "http://")) s.erase(0, 7);
    if (!s.empty() && s.back() == '/') s.pop_back();
    if (utf8_count(s) > 60) s = utf8_prefix(s, 57) + "...";
    return s;
}

std::string link_mark(int number) { return std::string(kLinkOpen) + std::to_string(number) + kLinkClose; }

class HtmlText {
public:
    explicit HtmlText(const WebAddress& base) : base_(base) {}

    void run(std::string_view s);

    std::string text;
    std::string title;
    std::vector<std::string> links;
    bool scripts = false;
    bool cut = false;

private:
    // reading tags
    static size_t parse_tag(std::string_view s, size_t i, std::string& name, Attrs& attrs, bool& closing, bool& ended);
    void open_tag(const std::string& name, const Attrs& a);
    void close_tag(const std::string& name);
    void text_run(std::string_view raw);
    void take_title(std::string_view raw);

    // writing text
    void accept(uint32_t cp);
    void put_text(std::string_view utf8);
    void flush_space();
    void block_break(int newlines);
    void line_break();
    void insert_mark(int number);

    // links
    int link_index(const std::string& address);
    void open_anchor(const Attrs& a);
    void close_anchor();
    void image(const Attrs& a);
    void meta_refresh(const Attrs& a);

    bool skipping() const { return !skip_name_.empty(); }
    void begin_skip(const std::string& name) {
        skip_name_ = name;
        skip_depth_ = 1;
    }

    WebAddress base_;
    const WebAddress original_base_ = base_;
    bool base_set_ = false;
    bool in_head_ = false;
    bool pending_space_ = false;
    bool done_ = false;
    int pre_depth_ = 0;
    int cells_ = 0;
    std::vector<int> lists_;  // 0 for a bulleted list, else the number the next item gets
    std::string skip_name_;
    int skip_depth_ = 0;
    bool anchor_open_ = false;
    int anchor_link_ = 0;
    bool anchor_has_text_ = false;
    size_t anchor_start_ = 0;
    std::string anchor_label_;
    std::map<std::string, int> link_of_;
};

size_t HtmlText::parse_tag(std::string_view s, size_t i, std::string& name, Attrs& attrs, bool& closing, bool& ended) {
    const size_t n = s.size();
    size_t j = i + 1;
    closing = false;
    ended = false;
    if (j < n && s[j] == '/') {
        closing = true;
        ++j;
    }
    const size_t name_start = j;
    while (j < n && !is_html_space(s[j]) && s[j] != '/' && s[j] != '>') ++j;
    name = lower_text(s.substr(name_start, j - name_start));
    unsigned taken = 0;  // one bit per attribute read: when a name is written twice, the first counts, as in a browser
    while (j < n) {
        bool slash = false;
        while (j < n && (is_html_space(s[j]) || s[j] == '/')) {
            slash = s[j] == '/';
            ++j;
        }
        if (j >= n) break;
        if (s[j] == '>') {
            ended = true;
            attrs.self_closing = slash && !closing;
            return j + 1;
        }
        const size_t name_at = j;
        while (j < n && !is_html_space(s[j]) && s[j] != '=' && s[j] != '>' && s[j] != '/') ++j;
        const std::string attribute = lower_text(s.substr(name_at, j - name_at));
        if (attribute.empty()) {  // a stray "="
            ++j;
            continue;
        }
        while (j < n && is_html_space(s[j])) ++j;
        std::string_view value;
        if (j < n && s[j] == '=') {
            ++j;
            while (j < n && is_html_space(s[j])) ++j;
            if (j < n && (s[j] == '"' || s[j] == '\'')) {
                const char quote = s[j++];
                const size_t value_at = j;
                while (j < n && s[j] != quote) ++j;
                value = s.substr(value_at, j - value_at);
                if (j < n) ++j;
            } else {
                const size_t value_at = j;
                while (j < n && !is_html_space(s[j]) && s[j] != '>') ++j;
                value = s.substr(value_at, j - value_at);
            }
        }
        if (closing) continue;
        unsigned bit = 0;
        if (attribute == "href") bit = 1;
        else if (attribute == "alt") bit = 2;
        else if (attribute == "title") bit = 4;
        else if (attribute == "aria-label") bit = 8;
        else if (attribute == "style") bit = 16;
        else if (attribute == "content") bit = 32;
        else if (attribute == "http-equiv") bit = 64;
        else if (attribute == "type") bit = 128;
        else if (attribute == "hidden") bit = 256;
        if (bit == 0 || (taken & bit) != 0) continue;
        taken |= bit;
        const auto limited = [&](size_t max, bool drop_breaks = false) {
            return decode_attribute(value.substr(0, max), drop_breaks);
        };
        switch (bit) {
            case 1:
                attrs.href = limited(kWebAddressChars + 200, true);
                attrs.has_href = true;
                break;
            case 2: attrs.alt = limited(400); break;
            case 4: attrs.title = limited(400); break;
            case 8: attrs.aria_label = limited(400); break;
            case 16: attrs.style = decode_attribute(value); break;  // all of it: padding must not push "display:none" out
            case 32: attrs.content = limited(1000, true); break;
            case 64: attrs.http_equiv = limited(40); break;
            case 128: attrs.type = limited(100); break;
            case 256: attrs.hidden = true; break;
            default: break;
        }
    }
    return n;  // a tag that never ends (a page cut short, or a quote left open) is dropped with the rest of the page
}

void HtmlText::run(std::string_view s) {
    const size_t n = s.size();
    size_t i = 0;
    while (i < n && !done_) {
        if (s[i] != '<') {
            const size_t next = s.find('<', i);
            const size_t end = next == std::string_view::npos ? n : next;
            text_run(s.substr(i, end - i));
            i = end;
            continue;
        }
        const char d = i + 1 < n ? s[i + 1] : '\0';
        if (d == '!') {  // a comment, <!DOCTYPE>, <![CDATA[
            if (s.compare(i, 4, "<!--") == 0) {
                i = comment_end(s, i);
            } else {
                const size_t end = s.find('>', i + 2);
                i = end == std::string_view::npos ? n : end + 1;
            }
        } else if (d == '?') {
            const size_t end = s.find('>', i + 2);
            i = end == std::string_view::npos ? n : end + 1;
        } else if (d == '/' && !(i + 2 < n && is_alpha(s[i + 2]))) {  // "</" and no name: skipped like a comment
            const size_t end = s.find('>', i + 2);
            i = end == std::string_view::npos ? n : end + 1;
        } else if (is_alpha(d) || d == '/') {
            std::string name;
            Attrs attrs;
            bool closing = false;
            bool ended = false;
            const size_t next = parse_tag(s, i, name, attrs, closing, ended);
            if (!ended) {
                i = n;
            } else if (closing) {
                close_tag(name);
                i = next;
            } else if (name == "script" || name == "style" || name == "textarea" || name == "title" ||
                       name == "xmp") {
                // The text up to the matching end tag is not HTML. Only a <title> is read.
                const size_t close = find_ci(s, "</" + name, next);
                const std::string_view raw = s.substr(next, (close == std::string_view::npos ? n : close) - next);
                if (!skipping()) {
                    if (name == "title") {
                        take_title(raw);
                    } else if (name == "script") {
                        const std::string type = lower_text(trim_ascii(attrs.type));
                        if (type.empty() || type.find("javascript") != std::string::npos ||
                            type.find("ecmascript") != std::string::npos || type == "module") {
                            scripts = true;
                        }
                    }
                }
                if (close == std::string_view::npos) {
                    i = n;
                } else {
                    const size_t gt = s.find('>', close);
                    i = gt == std::string_view::npos ? n : gt + 1;
                }
            } else {
                open_tag(name, attrs);
                i = next;
            }
        } else {  // a "<" that starts nothing: it is text
            text_run(s.substr(i, 1));
            ++i;
        }
    }
    close_anchor();
    if (cut_text_safely(text, kWebMaxTextChars)) cut = true;
    text = tidy_lines(text);
}

void HtmlText::take_title(std::string_view raw) {
    if (!title.empty()) return;
    std::string t = collapse_spaces(decode_attribute(raw));
    if (utf8_count(t) > kWebTitleChars) t = utf8_prefix(t, kWebTitleChars - 3) + "...";
    title = std::move(t);
}

void HtmlText::text_run(std::string_view raw) {
    if (skipping()) return;
    if (in_head_) {
        if (trim_ascii(raw).empty()) return;
        in_head_ = false;  // words before any <body>: the page's body has begun
    }
    size_t i = 0;
    while (i < raw.size() && !done_) {
        uint32_t cp = 0;
        if (raw[i] == '&') {
            const size_t used = parse_entity(raw, i, &cp);
            if (used) {
                i += used;
                accept(cp);
                continue;
            }
        }
        cp = utf8_next(raw, i);
        if (cp == 0xFFFFFFFF) cp = 0xFFFD;
        accept(cp);
    }
}

void HtmlText::accept(uint32_t cp) {
    if (text.size() > kWebMaxTextChars + 64) {
        cut = true;
        done_ = true;
        return;
    }
    if (pre_depth_ > 0 && (cp == ' ' || cp == '\t')) {
        text += static_cast<char>(cp);
        return;
    }
    if (pre_depth_ > 0 && cp == '\n') {
        const size_t k = text.size();
        if (!(k >= 2 && text[k - 1] == '\n' && text[k - 2] == '\n')) text += '\n';
        return;
    }
    if (cp == ' ' || cp == '\t' || cp == '\n' || cp == '\r' || cp == '\f' || is_space_cp(cp)) {
        pending_space_ = true;
        return;
    }
    if (!keep_code_point(cp)) return;
    flush_space();
    utf8_append(text, cp);
    if (anchor_open_) anchor_has_text_ = true;
}

void HtmlText::put_text(std::string_view utf8) {
    size_t i = 0;
    while (i < utf8.size()) {
        uint32_t cp = utf8_next(utf8, i);
        if (cp == 0xFFFFFFFF) cp = 0xFFFD;
        accept(cp);
    }
}

void HtmlText::flush_space() {
    if (pending_space_ && !text.empty() && text.back() != '\n' && text.back() != ' ') text += ' ';
    pending_space_ = false;
}

void HtmlText::block_break(int newlines) {
    pending_space_ = false;
    while (!text.empty() && text.back() == ' ') text.pop_back();
    if (text.empty()) return;
    int have = 0;
    for (size_t k = text.size(); k > 0 && text[k - 1] == '\n' && have < 2; --k) ++have;
    while (have < newlines) {
        text += '\n';
        ++have;
    }
}

void HtmlText::line_break() {
    pending_space_ = false;
    while (!text.empty() && text.back() == ' ') text.pop_back();
    if (text.empty()) return;
    const size_t k = text.size();
    const int have = (text[k - 1] == '\n' ? 1 : 0) + (k >= 2 && text[k - 1] == '\n' && text[k - 2] == '\n' ? 1 : 0);
    if (have < 2) text += '\n';
}

// The mark goes right after the link's last word, not after the line ends that follow it.
void HtmlText::insert_mark(int number) {
    size_t pos = text.size();
    while (pos > anchor_start_ && (text[pos - 1] == '\n' || text[pos - 1] == ' ')) --pos;
    text.insert(pos, link_mark(number));
}

int HtmlText::link_index(const std::string& address) {
    const auto found = link_of_.find(address);
    if (found != link_of_.end()) return found->second;
    if (links.size() >= kWebLinksPerPage) return 0;
    links.push_back(address);
    link_of_[address] = static_cast<int>(links.size());
    return static_cast<int>(links.size());
}

void HtmlText::open_anchor(const Attrs& a) {
    if (anchor_open_) close_anchor();
    anchor_open_ = true;
    anchor_link_ = 0;
    anchor_has_text_ = false;
    anchor_start_ = text.size();
    anchor_label_ = collapse_spaces(a.aria_label.empty() ? a.title : a.aria_label);
    if (a.has_href) {
        const std::string address = resolve_link(base_, a.href);
        if (!address.empty() && address.size() <= kLinkAddressChars) anchor_link_ = link_index(address);
    }
}

void HtmlText::close_anchor() {
    if (!anchor_open_) return;
    anchor_open_ = false;
    if (anchor_link_ <= 0) return;
    if (!anchor_has_text_) {
        const std::string label = anchor_label_.empty() ? short_address(links[static_cast<size_t>(anchor_link_) - 1])
                                                        : anchor_label_;
        anchor_open_ = true;  // so the label counts as the link's own words
        put_text(label);
        anchor_open_ = false;
    }
    insert_mark(anchor_link_);
}

void HtmlText::image(const Attrs& a) {
    std::string alt = collapse_spaces(a.alt);
    if (utf8_count(alt) > 120) alt = utf8_prefix(alt, 117) + "...";
    if (alt.empty()) return;
    if (anchor_open_) {
        put_text(alt);
    } else {
        put_text("[image: " + alt + "]");
    }
}

// <meta http-equiv="refresh" content="0; url=..."> sends a browser on without a script. The bot is shown where.
void HtmlText::meta_refresh(const Attrs& a) {
    if (!equals_ci(trim_ascii(a.http_equiv), "refresh") || a.content.empty()) return;
    const std::string_view content = a.content;
    const size_t at = find_ci(content, "url");
    if (at == std::string_view::npos) return;
    size_t j = at + 3;
    while (j < content.size() && is_html_space(content[j])) ++j;
    if (j >= content.size() || content[j] != '=') return;
    ++j;
    while (j < content.size() && is_html_space(content[j])) ++j;
    std::string_view ref = trim_ascii(content.substr(j));
    while (!ref.empty() && (ref.front() == '"' || ref.front() == '\'')) ref.remove_prefix(1);
    while (!ref.empty() && (ref.back() == '"' || ref.back() == '\'')) ref.remove_suffix(1);
    const std::string address = resolve_link(base_, ref);
    if (address.empty() || address.size() > kLinkAddressChars) return;
    const int number = link_index(address);
    if (number <= 0) return;
    block_break(1);
    anchor_start_ = text.size();
    put_text("This page sends the reader on to another address: " + short_address(address));
    insert_mark(number);
    block_break(1);
}

void HtmlText::open_tag(const std::string& name, const Attrs& a) {
    // "<svg/>" and "<math/>" are complete in themselves (inside them a slash ends a tag), so nothing follows to skip.
    if (a.self_closing && (name == "svg" || name == "math")) return;
    if (skipping()) {
        if (name == skip_name_ && !is_void_element(name)) ++skip_depth_;
        return;
    }
    if (a.hidden || hidden_style(a.style)) {
        if (!is_void_element(name)) {
            begin_skip(name);
            return;
        }
        // A hidden picture or rule shows nothing. (A hidden <meta>, <base> or <link> still does what it does.)
        if (name != "meta" && name != "base" && name != "link") return;
    }
    if (is_skipped_element(name)) {
        begin_skip(name);
        return;
    }
    if (name == "head") {
        in_head_ = true;
        return;
    }
    if (name == "body") {
        in_head_ = false;
        return;
    }
    if (name == "base") {
        if (a.has_href && !base_set_) {
            const std::string address = resolve_link(original_base_, a.href);
            WebAddress parsed;
            std::string problem;
            if (!address.empty() && parse_web_address(address, parsed, problem)) {
                base_ = parsed;
                base_set_ = true;
            }
        }
        return;
    }
    if (name == "meta") {
        meta_refresh(a);
        return;
    }
    if (in_head_) {
        // A tag that only belongs in the body ends the head, as in a browser.
        if (name == "link" || name == "noscript" || name == "script" || name == "style") return;
        in_head_ = false;
    }
    if (name == "a") {
        open_anchor(a);
    } else if (name == "img") {
        image(a);
    } else if (name == "br") {
        line_break();
    } else if (name == "hr") {
        block_break(1);
        text += "---";
        block_break(1);
    } else if (const int level = heading_level(name)) {
        block_break(2);
        text.append(static_cast<size_t>(level), '#');
        text += ' ';
        pending_space_ = false;
    } else if (name == "p") {
        block_break(2);
    } else if (name == "pre") {
        block_break(2);
        ++pre_depth_;
    } else if (name == "ul" || name == "ol") {
        block_break(1);
        if (lists_.size() < 8) lists_.push_back(name == "ol" ? 1 : 0);
    } else if (name == "li") {
        block_break(1);
        const size_t depth = lists_.empty() ? 0 : lists_.size() - 1;
        text.append(depth * 2, ' ');
        if (!lists_.empty() && lists_.back() > 0) {
            text += std::to_string(lists_.back()++) + ". ";
        } else {
            text += "- ";
        }
        pending_space_ = false;
    } else if (name == "tr") {
        block_break(1);
        cells_ = 0;
    } else if (name == "td" || name == "th") {
        if (cells_ > 0) {
            pending_space_ = false;
            while (!text.empty() && text.back() == ' ') text.pop_back();
            text += " | ";
        }
        ++cells_;
    } else if (is_block_element(name)) {
        block_break(1);
    }
}

void HtmlText::close_tag(const std::string& name) {
    if (skipping()) {
        if (name == skip_name_ && --skip_depth_ <= 0) {
            skip_name_.clear();
            skip_depth_ = 0;
        }
        return;
    }
    if (name == "head") {
        in_head_ = false;
    } else if (name == "a") {
        close_anchor();
    } else if (heading_level(name) || name == "p" || name == "li" || name == "tr" || is_block_element(name)) {
        block_break(1);
    } else if (name == "pre") {
        if (pre_depth_ > 0) --pre_depth_;
        block_break(2);
    } else if (name == "ul" || name == "ol") {
        if (!lists_.empty()) lists_.pop_back();
        block_break(1);
    }
}

}  // namespace

// ---------------------------------------------------------------- public: decoding and reading

std::string decode_web_text(std::string_view body, std::string_view charset, bool html) {
    Encoding enc;
    bool known = false;
    size_t skip = 0;
    if (body.size() >= 3 && std::memcmp(body.data(), "\xEF\xBB\xBF", 3) == 0) {
        enc = Encoding{Coding::Utf8, 0};
        known = true;
        skip = 3;
    } else if (body.size() >= 2 && static_cast<unsigned char>(body[0]) == 0xFF &&
               static_cast<unsigned char>(body[1]) == 0xFE) {
        enc = Encoding{Coding::Utf16Le, 0};
        known = true;
        skip = 2;
    } else if (body.size() >= 2 && static_cast<unsigned char>(body[0]) == 0xFE &&
               static_cast<unsigned char>(body[1]) == 0xFF) {
        enc = Encoding{Coding::Utf16Be, 0};
        known = true;
        skip = 2;
    }
    if (!known) known = find_charset(charset, enc);
    if (!known && html) {
        known = find_charset(sniff_charset(body), enc);
        // A <meta> that says "utf-16" was itself read as plain ASCII, so the page cannot be UTF-16: browsers read it as UTF-8.
        if (known && (enc.coding == Coding::Utf16Le || enc.coding == Coding::Utf16Be)) enc = Encoding{Coding::Utf8, 0};
    }
    body.remove_prefix(skip);
    if (!known) {
        // No name: UTF-8 when the bytes are UTF-8, else the Western Windows set old pages use.
        enc = utf8_valid(body) ? Encoding{Coding::Utf8, 0} : Encoding{Coding::Page, 1252};
    }
    switch (enc.coding) {
        case Coding::Utf16Le: return clean_utf8(utf16_to_utf8(body, false));
        case Coding::Utf16Be: return clean_utf8(utf16_to_utf8(body, true));
        case Coding::Page: return clean_utf8(page_to_utf8(body, enc.page));
        case Coding::Utf8: break;
    }
    return clean_utf8(body);
}

WebDoc read_web_body(std::string_view body, std::string_view content_type, std::string_view charset,
                     const WebAddress& base, bool body_was_cut) {
    WebDoc doc;
    const std::string media = lower_text(trim_ascii(content_type));
    const bool html = media == "text/html" || media == "application/xhtml+xml";
    const std::string decoded = decode_web_text(body, charset, html);
    doc.html = html;
    if (html) {
        HtmlText converter(base);
        converter.run(decoded);
        doc.title = std::move(converter.title);
        doc.text = std::move(converter.text);
        doc.links = std::move(converter.links);
        doc.scripts = converter.scripts;
        doc.cut = converter.cut;
    } else {
        doc.text = tidy_lines(decoded);
        if (cut_text_safely(doc.text, kWebMaxTextChars)) doc.cut = true;
    }
    if (body_was_cut) doc.cut = true;
    return doc;
}

// ---------------------------------------------------------------- parts

std::vector<WebPart> split_web_text(const std::string& text, size_t limit) {
    std::vector<WebPart> parts;
    if (limit == 0) limit = 1;
    const size_t n = text.size();
    size_t begin = 0;
    while (begin < n) {
        while (begin < n && text[begin] == '\n') ++begin;
        if (begin >= n) break;
        // limit characters on from begin
        size_t end = begin;
        for (size_t count = 0; end < n && count < limit; ++count) {
            ++end;
            while (end < n && (static_cast<unsigned char>(text[end]) & 0xC0) == 0x80) ++end;
        }
        if (end < n) {
            // More follows: end the part at a line end, else at a space, if one is not too far back.
            const size_t floor_at = begin + (end - begin) * 6 / 10;
            size_t k = end;
            while (k > floor_at && text[k - 1] != '\n') --k;
            if (k > floor_at) {
                end = k;
            } else {
                k = end;
                while (k > floor_at && text[k - 1] != ' ') --k;
                if (k > floor_at) end = k;
            }
        }
        // Never end inside a link mark.
        const size_t open = end > begin ? text.rfind(kLinkOpen, end - 1) : std::string::npos;
        if (open != std::string::npos && open >= begin) {
            const size_t close = text.find(kLinkClose, open + 3);
            if (close == std::string::npos || close + 3 > end) {
                if (open > begin) {
                    end = open;
                } else {
                    end = close == std::string::npos ? n : close + 3;
                }
            }
        }
        size_t last = end;
        while (last > begin && (text[last - 1] == '\n' || text[last - 1] == ' ')) --last;
        if (last > begin) parts.push_back(WebPart{begin, last});
        begin = end;
    }
    return parts;
}

}  // namespace aether
