// Turning a page's bytes into text a bot can read: the character set, the clean-up, HTML into plain words with numbered
// links, and cutting the text into parts. Nothing here touches the network.
#include <windows.h>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <map>
#include <set>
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

namespace {

// A zero width joiner or non-joiner, or a variation selector: nobody sees it, but in some writing and in emoji it is
// part of what is written.
bool is_joiner_or_selector(uint32_t cp) {
    return cp == 0x200C || cp == 0x200D || (cp >= 0xFE00 && cp <= 0xFE0F) || (cp >= 0xE0100 && cp <= 0xE01EF);
}

std::string one_line_of(std::string_view text, bool keep_joiners) {
    std::string out;
    bool space = true;  // nothing written yet, or a space was: no second one
    size_t i = 0;
    while (i < text.size()) {
        uint32_t cp = utf8_next(text, i);
        if (cp == 0xFFFFFFFF) cp = 0xFFFD;
        if (cp <= 0x20 || cp == 0x7F || is_space_cp(cp)) {
            if (!space) out += ' ';
            space = true;
            continue;
        }
        if (!(keep_joiners && is_joiner_or_selector(cp)) && !keep_code_point(cp)) {
            continue;  // not shown to anyone, so not one of the words
        }
        utf8_append(out, cp);
        space = false;
    }
    while (!out.empty() && out.back() == ' ') out.pop_back();
    return out;
}

}  // namespace

std::string webinternal::clean_text(std::string_view text) { return one_line_of(text, false); }

std::string webinternal::clean_typed(std::string_view text) { return one_line_of(text, true); }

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
    // What a form and its fields are made of.
    std::string name, value, action, method, placeholder, id, for_id, autocomplete, label, formmethod;
    bool has_href = false;
    bool has_formaction = false;  // a button that sends to an address of its own (formaction="...")
    bool has_value = false;
    bool hidden = false;
    bool checked = false;
    bool selected = false;
    bool multiple = false;
    bool disabled = false;
    bool readonly = false;
    bool has_form_attr = false;  // form="...": the field says it belongs to a form elsewhere on the page
    bool self_closing = false;   // "<svg/>": a slash right before the ">"
};

// The bit of each attribute that only the tags of a form have read (the first nine bits belong to the ones every tag has).
constexpr unsigned kBitName = 1u << 9;
constexpr unsigned kBitValue = 1u << 10;
constexpr unsigned kBitAction = 1u << 11;
constexpr unsigned kBitMethod = 1u << 12;
constexpr unsigned kBitPlaceholder = 1u << 13;
constexpr unsigned kBitId = 1u << 14;
constexpr unsigned kBitFor = 1u << 15;
constexpr unsigned kBitAutocomplete = 1u << 16;
constexpr unsigned kBitChecked = 1u << 17;
constexpr unsigned kBitSelected = 1u << 18;
constexpr unsigned kBitMultiple = 1u << 19;
constexpr unsigned kBitDisabled = 1u << 20;
constexpr unsigned kBitReadonly = 1u << 21;
constexpr unsigned kBitForm = 1u << 22;
constexpr unsigned kBitLabel = 1u << 23;
constexpr unsigned kBitFormAction = 1u << 24;
constexpr unsigned kBitFormMethod = 1u << 25;

bool is_void_element(std::string_view n) {
    static const char* const names[] = {"area", "base", "br",    "col",   "embed", "hr",    "img",
                                        "input", "link", "meta", "param", "source", "track", "wbr"};
    for (const char* v : names) {
        if (n == v) return true;
    }
    return false;
}

// Elements whose content is not the page's words (or is only there for a browser that cannot show the real thing). (A
// <select> is not one of them: its choices are read for the form it is in, but are not part of the page's text.)
bool is_skipped_element(std::string_view n) {
    static const char* const names[] = {"svg",    "template", "iframe",   "object",   "canvas",
                                        "video",  "audio",    "noembed",  "noframes", "datalist",
                                        "math"};
    for (const char* v : names) {
        if (n == v) return true;
    }
    return false;
}

// Tags whose name, value and the like are read, for the forms.
bool is_formish_element(std::string_view n) {
    return n == "form" || n == "input" || n == "select" || n == "option" || n == "optgroup" || n == "textarea" ||
           n == "button" || n == "label" || n == "fieldset";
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

// A form's place in the text: the letter f and the form's number (from 1) between the link marks.
std::string form_mark(int number) { return std::string(kLinkOpen) + "f" + std::to_string(number) + kLinkClose; }

// ---------------------------------------------------------------- what a form asks for

// The words a field's label or a choice is shown with: one line, at most kWebFormLabelChars characters.
std::string cut_label(std::string_view text) {
    std::string s = collapse_spaces(text);
    if (utf8_count(s) > kWebFormLabelChars) s = utf8_prefix(s, kWebFormLabelChars - 3) + "...";
    return s;
}

// What a date or time box is written like.
std::string date_shape(std::string_view type) {
    if (type == "date") return "YYYY-MM-DD";
    if (type == "time") return "HH:MM";
    if (type == "month") return "YYYY-MM";
    if (type == "week") return "YYYY-Www";
    if (type == "datetime-local") return "YYYY-MM-DDTHH:MM";
    return std::string();
}

// A word of an autocomplete attribute that names something about the person: a name, an email address, a login, an
// address, a phone number, a card, a birthday.
bool private_autocomplete(std::string_view value) {
    static const char* const words[] = {
        "name", "honorific-prefix", "given-name", "additional-name", "family-name", "honorific-suffix", "nickname",
        "email", "username", "new-password", "current-password", "one-time-code", "street-address", "address-line1",
        "address-line2", "address-line3", "address-level1", "address-level2", "address-level3", "address-level4",
        "postal-code", "cc-name", "cc-given-name", "cc-additional-name", "cc-family-name", "cc-number", "cc-exp",
        "cc-exp-month", "cc-exp-year", "cc-csc", "cc-type", "bday", "bday-day", "bday-month", "bday-year", "sex",
        "tel", "tel-country-code", "tel-national", "tel-area-code", "tel-local", "tel-local-prefix",
        "tel-local-suffix", "tel-extension", "impp"};
    const std::string lower = lower_text(value);
    size_t i = 0;
    while (i < lower.size()) {
        while (i < lower.size() && is_html_space(lower[i])) ++i;
        size_t j = i;
        while (j < lower.size() && !is_html_space(lower[j])) ++j;
        const std::string_view word = std::string_view(lower).substr(i, j - i);
        for (const char* w : words) {
            if (word == w) return true;
        }
        i = j;
    }
    return false;
}

// A field name that asks for a secret: a password, a security token, a card or an account number. The long words are
// looked for anywhere in the name ("userPassword", "csrfmiddlewaretoken"); the short ones only as a word of their own
// ("pin", "otp", "ssn", "cvv", "pwd"), so "shipping" and "passengers" stay what they are.
bool private_name(std::string_view name) {
    static const char* const inside[] = {"password", "passwd", "passcode", "secret",     "token",   "csrf",
                                         "xsrf",     "viewstate", "eventvalidation", "creditcard", "cardnumber",
                                         "apikey",   "api_key", "api-key", "sessionid", "session_id"};
    const std::string lower = lower_text(name);
    for (const char* w : inside) {
        if (lower.find(w) != std::string::npos) return true;
    }
    static const char* const alone[] = {"pwd", "pin", "otp", "ssn", "cvv", "cvc"};
    size_t i = 0;
    while (i < lower.size()) {
        while (i < lower.size() && !is_alpha(lower[i])) ++i;
        size_t j = i;
        while (j < lower.size() && is_alpha(lower[j])) ++j;
        const std::string_view word = std::string_view(lower).substr(i, j - i);
        for (const char* w : alone) {
            if (word == w) return true;
        }
        i = j;
    }
    return false;
}

// Why a form is not used when the choice the page itself made (a menu's selected choice, a radio button or a box that
// is checked) is past the choices that are kept: sending it without that choice would not be what a browser sends.
std::string lost_choice_problem() {
    return "the page has picked a choice past the first " + std::to_string(kWebFormOptions) + " of a long list";
}

class HtmlText {
public:
    explicit HtmlText(const WebAddress& base) : base_(base) {}

    void run(std::string_view s);

    std::string text;
    std::string title;
    std::vector<std::string> links;
    std::vector<WebForm> forms;
    bool scripts = false;
    bool cut = false;

private:
    // A control of a form as the page wrote it, before its label is known and before it becomes a field.
    struct RawControl {
        std::string tag;   // "input", "select", "textarea" or "button"
        std::string type;  // an input's type (lower case, "text" when it has none or one that is not known), or a button's
        std::string name, value, id, hint, autocomplete;  // hint: its aria-label, else its title, else its placeholder
        std::string wrapped;  // the words of the <label> it sits in
        std::string words;    // a button's own words: between its tags, or the value of its input, or a picture's alt
        bool has_value = false;
        bool checked = false;
        bool readonly = false;
        bool multiple = false;
        bool own_address = false;  // a button that names an address of its own (formaction)
        std::string own_method;    // ... and a method of its own (formmethod, lower case)
        std::vector<WebFormOption> options;  // a menu's choices
        size_t more_options = 0;
    };
    struct RawForm {
        std::string name, action, problem;  // problem: found from the form's own tag (its method and its address)
        std::vector<RawControl> controls;
        bool overflow = false;     // it had more controls than are kept
        bool oversize = false;     // a name or a value was too long to be kept as it was
        bool lost_choice = false;  // the page's own choice in a menu was past the choices that are kept
    };
    static constexpr size_t kNoForm = static_cast<size_t>(-1);
    static constexpr size_t kMaxControls = 200;  // controls kept for one form

    // forms
    void open_form(const Attrs& a);
    void close_form();
    RawControl* collect(const Attrs& a, const char* tag);
    void add_input(const Attrs& a);
    void add_button(const Attrs& a);
    void finish_button();
    void add_textarea(const Attrs& a);
    void open_label(const Attrs& a);
    void close_label();
    void begin_select(const Attrs& a);
    void select_tag(const std::string& name, const Attrs& a);
    void select_close(const std::string& name);
    void select_text(std::string_view raw);
    void finish_option();
    void end_select();
    void open_fieldset(const Attrs& a);
    void close_fieldset();
    void enter_fieldset(const Attrs& a);
    void leave_fieldset();
    void add_hidden_input(const Attrs& a);
    bool disabled_here(const Attrs& a) const { return a.disabled || disabled_fieldsets_ > 0; }
    static bool sends_form(const RawControl& c);
    static std::string button_label(const RawControl& c);
    void finish_forms();
    WebForm make_form(const RawForm& raw) const;
    std::string control_problem(const RawForm& raw) const;
    std::string label_of(const RawControl& c) const;

    std::vector<RawForm> forms_raw_;
    size_t cur_form_ = kNoForm;  // the form being read (an index of forms_raw_), when it is one that is kept
    bool form_open_ = false;     // inside a <form> (kept or not)
    bool forms_dropped_ = false;  // a form past the ones that are kept was met, and the page's words say so
    std::vector<char> fieldsets_;  // the <fieldset>s that are open: 1 for one that is disabled
    int disabled_fieldsets_ = 0;   // how many of them are disabled: every control inside one is switched off
    std::map<std::string, std::string> label_by_id_;  // <label for="id"> -> its words
    bool label_open_ = false;
    std::string label_for_;
    std::string label_buf_;
    size_t label_form_ = kNoForm;
    size_t label_control_ = kNoForm;
    bool button_open_ = false;  // inside a <button> that sends: its words are kept for the button
    size_t button_form_ = kNoForm;
    size_t button_control_ = kNoForm;
    std::string button_buf_;
    bool in_select_ = false;
    size_t select_control_ = kNoForm;  // the menu's place in the form being read, when the menu is one that is kept
    bool in_option_ = false;
    bool option_disabled_ = false;
    bool option_selected_ = false;
    bool option_has_value_ = false;
    bool group_disabled_ = false;
    std::string option_text_, option_value_, option_label_;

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
    // hidden: what is skipped is hidden from the person (not an element whose content is not part of the page at all),
    // so a hidden box in it still goes with its form.
    void begin_skip(const std::string& name, bool hidden = false) {
        skip_name_ = name;
        skip_depth_ = 1;
        skip_hidden_ = hidden;
        skip_fieldsets_ = fieldsets_.size();
    }

    WebAddress base_;
    const WebAddress original_base_ = base_;
    bool base_set_ = false;
    bool in_head_ = false;
    bool pending_space_ = false;
    bool word_gap_ = false;  // a gap between words (a space, a line break, the end of a block) came after the last letter
    bool done_ = false;
    int pre_depth_ = 0;
    int cells_ = 0;
    std::vector<int> lists_;  // 0 for a bulleted list, else the number the next item gets
    std::string skip_name_;
    int skip_depth_ = 0;
    bool skip_hidden_ = false;
    size_t skip_fieldsets_ = 0;  // how many fieldsets were open where the skipped part began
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
    const bool formish = is_formish_element(name);  // only these tags have their name, value ... read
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
        else if (formish) {
            if (attribute == "name") bit = kBitName;
            else if (attribute == "value") bit = kBitValue;
            else if (attribute == "action") bit = kBitAction;
            else if (attribute == "method") bit = kBitMethod;
            else if (attribute == "placeholder") bit = kBitPlaceholder;
            else if (attribute == "id") bit = kBitId;
            else if (attribute == "for") bit = kBitFor;
            else if (attribute == "autocomplete") bit = kBitAutocomplete;
            else if (attribute == "checked") bit = kBitChecked;
            else if (attribute == "selected") bit = kBitSelected;
            else if (attribute == "multiple") bit = kBitMultiple;
            else if (attribute == "disabled") bit = kBitDisabled;
            else if (attribute == "readonly") bit = kBitReadonly;
            else if (attribute == "form") bit = kBitForm;
            else if (attribute == "label") bit = kBitLabel;
            else if (attribute == "formaction") bit = kBitFormAction;
            else if (attribute == "formmethod") bit = kBitFormMethod;
        }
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
            case kBitName: attrs.name = limited(300); break;
            case kBitValue:
                attrs.value = limited(8000);
                attrs.has_value = true;
                break;
            case kBitAction: attrs.action = limited(kWebAddressChars + 200, true); break;
            case kBitMethod: attrs.method = limited(20); break;
            case kBitPlaceholder: attrs.placeholder = limited(400); break;
            case kBitId: attrs.id = limited(200); break;
            case kBitFor: attrs.for_id = limited(200); break;
            case kBitAutocomplete: attrs.autocomplete = limited(200); break;
            case kBitChecked: attrs.checked = true; break;
            case kBitSelected: attrs.selected = true; break;
            case kBitMultiple: attrs.multiple = true; break;
            case kBitDisabled: attrs.disabled = true; break;
            case kBitReadonly: attrs.readonly = true; break;
            case kBitForm: attrs.has_form_attr = true; break;
            case kBitLabel: attrs.label = limited(400); break;
            case kBitFormAction: attrs.has_formaction = true; break;
            case kBitFormMethod: attrs.formmethod = limited(20); break;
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
                    } else if (name == "textarea") {
                        // A box for words is part of its form (and makes the form one Aether does not send).
                        if (in_select_) end_select();
                        if (!attrs.hidden && !hidden_style(attrs.style)) add_textarea(attrs);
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
    end_select();
    close_label();
    finish_forms();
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
    if (in_select_) {  // the words of a menu's choices are not the page's words
        select_text(raw);
        return;
    }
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
        word_gap_ = true;
        return;
    }
    if (pre_depth_ > 0 && cp == '\n') {
        const size_t k = text.size();
        if (!(k >= 2 && text[k - 1] == '\n' && text[k - 2] == '\n')) text += '\n';
        word_gap_ = true;
        return;
    }
    if (cp == ' ' || cp == '\t' || cp == '\n' || cp == '\r' || cp == '\f' || is_space_cp(cp)) {
        pending_space_ = true;
        word_gap_ = true;
        return;
    }
    if (!keep_code_point(cp)) return;
    const bool apart = word_gap_;  // the words of a label or a button are one space apart wherever the page keeps them apart
    word_gap_ = false;
    flush_space();
    utf8_append(text, cp);
    if (anchor_open_) anchor_has_text_ = true;
    if (label_open_ && label_buf_.size() < 600) {  // the words of a <label> are kept for the field they name
        if (apart && !label_buf_.empty()) label_buf_ += ' ';
        utf8_append(label_buf_, cp);
    }
    if (button_open_ && button_buf_.size() < 300) {  // and the words of a button, for the button
        if (apart && !button_buf_.empty()) button_buf_ += ' ';
        utf8_append(button_buf_, cp);
    }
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
    word_gap_ = true;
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
    word_gap_ = true;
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
        // A fieldset inside a part that is only hidden still switches off the boxes inside it, as in a browser.
        if (name == "fieldset" && skip_hidden_) enter_fieldset(a);
        if (name == skip_name_ && !is_void_element(name)) {
            ++skip_depth_;
        } else if (name == "input" && skip_hidden_) {
            add_hidden_input(a);
        }
        return;
    }
    if (in_select_) {
        select_tag(name, a);  // inside a menu only its choices count
        return;
    }
    if (a.hidden || hidden_style(a.style)) {
        if (!is_void_element(name)) {
            begin_skip(name, true);
            if (name == "fieldset") enter_fieldset(a);  // its own disabled mark counts for the boxes inside it
            return;
        }
        // A hidden box that holds a value for the form still goes with it, as in a browser.
        if (name == "input") {
            add_hidden_input(a);
            return;
        }
        // A hidden picture or rule shows nothing. (A hidden <meta>, <base> or <link> still does what it does.)
        if (name != "meta" && name != "base" && name != "link") return;
    }
    if (name == "select") {
        begin_select(a);
        return;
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
    } else if (name == "form") {
        open_form(a);
    } else if (name == "input") {
        add_input(a);
    } else if (name == "button") {
        add_button(a);
    } else if (name == "label") {
        open_label(a);
    } else if (name == "fieldset") {
        open_fieldset(a);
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
            word_gap_ = true;  // each cell is a column of its own: the words of two cells are two words in a label or a button too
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
        if (name == "fieldset" && skip_hidden_) leave_fieldset();
        if (name == skip_name_ && --skip_depth_ <= 0) {
            // A fieldset that was opened in the skipped part and never closed ends with it, as in a browser.
            while (fieldsets_.size() > skip_fieldsets_) leave_fieldset();
            skip_name_.clear();
            skip_depth_ = 0;
            skip_hidden_ = false;
        }
        return;
    }
    if (in_select_) {
        select_close(name);
        return;
    }
    if (name == "head") {
        in_head_ = false;
    } else if (name == "a") {
        close_anchor();
    } else if (name == "form") {
        close_form();
    } else if (name == "label") {
        close_label();
    } else if (name == "button") {
        finish_button();
    } else if (name == "fieldset") {
        close_fieldset();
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

// ---------------------------------------------------------------- forms

void HtmlText::open_form(const Attrs& a) {
    block_break(1);
    if (form_open_) return;  // a <form> inside a form is left out, as in a browser: its fields belong to the outer one
    form_open_ = true;
    cur_form_ = kNoForm;
    if (forms_raw_.size() >= kWebFormsPerPage) {
        // More forms than are kept: its fields are left out. The page's words say so once, where the first of them is.
        if (!forms_dropped_) {
            forms_dropped_ = true;
            text += "(Aether keeps the first " + std::to_string(kWebFormsPerPage) +
                    " forms of a page. This form and the ones after it are left out.)";
            block_break(1);
        }
        return;
    }
    RawForm raw;
    raw.name = cut_label(a.aria_label.empty() ? a.title : a.aria_label);

    // How it sends: a form with no method, or one that is not known, sends with GET.
    const std::string method = lower_text(trim_ascii(a.method));
    if (method == "post") {
        raw.problem = "it sends with POST";
    } else if (method == "dialog") {
        raw.problem = "it is not a search";
    }

    // Where it sends: a form with no address sends to its own page. Only the same site is ever used.
    const std::string given(trim_ascii(a.action));
    const std::string target = given.empty() ? address_text(original_base_) : resolve_link(base_, given);
    WebAddress address;
    std::string why;
    if (!raw.problem.empty()) {
        // already one Aether does not send
    } else if (target.empty() || !parse_web_address(target, address, why)) {
        raw.problem = "it has no address Aether can open";
    } else if (!web_same_site(original_base_, address)) {
        raw.problem = "it sends to another site";
    } else {
        raw.action = address_text(address);
    }
    forms_raw_.push_back(std::move(raw));
    cur_form_ = forms_raw_.size() - 1;
    text += form_mark(static_cast<int>(forms_raw_.size()));
    block_break(1);
}

void HtmlText::close_form() {
    block_break(1);
    close_label();
    finish_button();
    form_open_ = false;
    cur_form_ = kNoForm;
}

// A new control for the form being read. Null when there is no such form, when the control says it belongs to a form
// elsewhere (form="..."), or when the form cannot take it (the form is then marked, so it is not used half read).
HtmlText::RawControl* HtmlText::collect(const Attrs& a, const char* tag) {
    if (cur_form_ == kNoForm || a.has_form_attr) return nullptr;
    RawForm& form = forms_raw_[cur_form_];
    if (form.controls.size() >= kMaxControls) {
        form.overflow = true;
        return nullptr;
    }
    if (utf8_count(a.name) > kWebFormNameChars || utf8_count(a.value) > kWebFormHiddenChars) {
        form.oversize = true;
        return nullptr;
    }
    form.controls.emplace_back();
    RawControl& c = form.controls.back();
    c.tag = tag;
    c.name = a.name;
    c.value = a.value;
    c.has_value = a.has_value;
    c.id = std::string(trim_ascii(a.id));
    c.autocomplete = a.autocomplete;
    c.own_address = a.has_formaction;
    c.own_method = lower_text(trim_ascii(a.formmethod));
    c.hint = cut_label(!a.aria_label.empty() ? a.aria_label : (!a.title.empty() ? a.title : a.placeholder));
    // The first control inside a <label> that has no "for" is the one the label names.
    if (label_open_ && label_for_.empty() && label_control_ == kNoForm) {
        label_form_ = cur_form_;
        label_control_ = form.controls.size() - 1;
    }
    return &c;
}

void HtmlText::add_input(const Attrs& a) {
    if (cur_form_ == kNoForm || disabled_here(a)) return;
    static const char* const types[] = {"button", "checkbox", "color",  "date",   "datetime-local", "email",
                                        "file",   "hidden",   "image",  "month",  "number",         "password",
                                        "radio",  "range",    "reset",  "search", "submit",         "tel",
                                        "text",   "time",     "url",    "week"};
    std::string type = lower_text(trim_ascii(a.type));
    bool known = false;
    for (const char* t : types) {
        if (type == t) known = true;
    }
    if (!known) type = "text";  // a type that is not known is a line of text, as in a browser
    RawControl* c = collect(a, "input");
    if (!c) return;
    c->type = type;
    c->checked = a.checked;
    c->readonly = a.readonly;
    if (type == "submit" && a.has_value) c->words = cut_label(a.value);  // what the box says on it
    if (type == "image") c->words = cut_label(a.alt);
}

void HtmlText::add_button(const Attrs& a) {
    finish_button();  // a button inside a button ends the first, as in a browser
    if (cur_form_ == kNoForm || disabled_here(a)) return;
    std::string type = lower_text(trim_ascii(a.type));
    if (type != "button" && type != "reset") type = "submit";  // a button sends unless it says it does not
    RawControl* c = collect(a, "button");
    if (!c) return;
    c->type = type;
    if (type != "submit") return;  // only a button that sends is one the bot can choose
    button_open_ = true;
    button_form_ = cur_form_;
    button_control_ = forms_raw_[cur_form_].controls.size() - 1;
    button_buf_.clear();
}

// The words between <button> and </button> are the words of the button.
void HtmlText::finish_button() {
    if (!button_open_) return;
    button_open_ = false;
    if (button_form_ < forms_raw_.size() && button_control_ < forms_raw_[button_form_].controls.size()) {
        forms_raw_[button_form_].controls[button_control_].words = cut_label(button_buf_);
    }
    button_buf_.clear();
}

void HtmlText::add_textarea(const Attrs& a) {
    if (cur_form_ == kNoForm || disabled_here(a)) return;
    RawControl* c = collect(a, "textarea");
    if (c) c->type = "textarea";
}

// A box with type "hidden" that sits where nobody sees it (inside an element that is hidden, or with the hidden mark
// of its own) still goes with its form, as in a browser. Its value is never shown to the bot, so this carries no words
// to it.
void HtmlText::add_hidden_input(const Attrs& a) {
    if (cur_form_ == kNoForm || disabled_here(a)) return;
    if (lower_text(trim_ascii(a.type)) != "hidden") return;  // any other box that is hidden is left out
    RawControl* c = collect(a, "input");
    if (c) c->type = "hidden";
}

// <fieldset disabled> switches off every control inside it, however deep, until its end tag. (The one exception a
// browser makes, the controls inside the fieldset's first <legend>, is not made: they are switched off too.)
void HtmlText::open_fieldset(const Attrs& a) {
    block_break(1);
    enter_fieldset(a);
}

void HtmlText::close_fieldset() {
    block_break(1);
    leave_fieldset();
}

void HtmlText::enter_fieldset(const Attrs& a) {
    fieldsets_.push_back(a.disabled ? 1 : 0);
    if (a.disabled) ++disabled_fieldsets_;
}

// Ends the fieldset that was opened last. (An end tag with no start tag ends none.)
void HtmlText::leave_fieldset() {
    if (fieldsets_.empty()) return;
    if (fieldsets_.back() != 0) --disabled_fieldsets_;
    fieldsets_.pop_back();
}

// A control that sends the form when it is pressed: a button that submits, or a picture or a "submit" box.
bool HtmlText::sends_form(const RawControl& c) {
    return (c.tag == "button" && c.type == "submit") || (c.tag == "input" && (c.type == "submit" || c.type == "image"));
}

// What a button is called to the bot: its own words, else its title or aria-label, else its value or its name.
std::string HtmlText::button_label(const RawControl& c) {
    for (const std::string* words : {&c.words, &c.hint, &c.value, &c.name}) {
        const std::string label = cut_label(*words);
        if (!label.empty()) return label;
    }
    return std::string();
}

void HtmlText::open_label(const Attrs& a) {
    if (label_open_) return;  // labels do not nest
    label_open_ = true;
    label_for_ = std::string(trim_ascii(a.for_id));
    label_buf_.clear();
    label_form_ = kNoForm;
    label_control_ = kNoForm;
}

void HtmlText::close_label() {
    if (!label_open_) return;
    label_open_ = false;
    const std::string words = cut_label(label_buf_);
    if (words.empty()) return;
    if (!label_for_.empty()) {
        if (label_by_id_.size() < 300) label_by_id_.emplace(label_for_, words);  // the first label of an id is the one used
    } else if (label_form_ != kNoForm && label_form_ < forms_raw_.size() && label_control_ != kNoForm &&
               label_control_ < forms_raw_[label_form_].controls.size()) {
        forms_raw_[label_form_].controls[label_control_].wrapped = words;
    }
}

void HtmlText::begin_select(const Attrs& a) {
    in_select_ = true;
    in_option_ = false;
    group_disabled_ = false;
    select_control_ = kNoForm;
    if (cur_form_ == kNoForm || disabled_here(a)) return;
    RawControl* c = collect(a, "select");
    if (!c) return;
    c->type = "select";
    c->multiple = a.multiple;
    select_control_ = forms_raw_[cur_form_].controls.size() - 1;
}

void HtmlText::select_tag(const std::string& name, const Attrs& a) {
    if (name == "option") {
        finish_option();
        in_option_ = true;
        option_text_.clear();
        option_value_ = a.value;
        option_has_value_ = a.has_value;
        option_label_ = a.label;
        option_selected_ = a.selected;
        // A choice that is disabled or hidden is not offered to anyone.
        option_disabled_ = a.disabled || group_disabled_ || a.hidden || hidden_style(a.style);
    } else if (name == "optgroup") {
        finish_option();
        group_disabled_ = a.disabled || a.hidden || hidden_style(a.style);
    } else if (name == "select" || name == "input" || name == "textarea" || name == "button" || name == "form") {
        end_select();  // these cannot be in a menu: it is over, and the tag is read as if it came after it
        open_tag(name, a);
    }
}

void HtmlText::select_close(const std::string& name) {
    if (name == "option") {
        finish_option();
    } else if (name == "optgroup") {
        finish_option();
        group_disabled_ = false;
    } else if (name == "select") {
        end_select();
    } else if (name == "form") {
        end_select();
        close_form();
    }
}

void HtmlText::select_text(std::string_view raw) {
    if (!in_option_ || option_text_.size() > 1200) return;
    option_text_ += decode_attribute(raw);
}

void HtmlText::finish_option() {
    if (!in_option_) return;
    in_option_ = false;
    if (select_control_ == kNoForm || option_disabled_ || cur_form_ == kNoForm) return;
    RawForm& form = forms_raw_[cur_form_];
    if (select_control_ >= form.controls.size()) return;
    RawControl& menu = form.controls[select_control_];
    const std::string words = collapse_spaces(option_text_);
    const std::string given_label = collapse_spaces(option_label_);
    WebFormOption o;
    o.value = option_has_value_ ? option_value_ : words;
    if (utf8_count(o.value) > kWebFormHiddenChars) {
        form.oversize = true;
        return;
    }
    o.label = cut_label(given_label.empty() ? words : given_label);
    if (o.label == o.value) o.label.clear();  // with no other words, the value is what is shown
    o.selected = option_selected_;
    if (menu.options.size() >= kWebFormOptions) {
        ++menu.more_options;
        if (o.selected) form.lost_choice = true;  // the page's own choice is one that is not kept
        return;
    }
    menu.options.push_back(std::move(o));
}

void HtmlText::end_select() {
    if (!in_select_) return;
    finish_option();
    in_select_ = false;
    select_control_ = kNoForm;
    group_disabled_ = false;
}

// The words a field is shown with: the label that names it, else its own aria-label, title or placeholder.
std::string HtmlText::label_of(const RawControl& c) const {
    if (!c.id.empty()) {
        const auto found = label_by_id_.find(c.id);
        if (found != label_by_id_.end()) return found->second;
    }
    if (!c.wrapped.empty()) return c.wrapped;
    return c.hint;
}

// Why a form's controls make it one Aether does not send, in plain words; empty when they do not.
std::string HtmlText::control_problem(const RawForm& raw) const {
    if (raw.overflow) return "it has too many fields";
    if (raw.oversize) return "a name or a value in it is too long";
    if (raw.lost_choice) return lost_choice_problem();
    for (const RawControl& c : raw.controls) {
        if (c.tag == "textarea") return "it has a box for a longer message";
        if (c.tag == "input") {
            if (c.type == "password") return "it asks for a password";
            if (c.type == "file") return "it asks for a file";
            if (c.type == "email" || c.type == "tel") return "it asks for an email address or a phone number";
        }
        if (!c.autocomplete.empty() && private_autocomplete(c.autocomplete)) return "it asks for personal details";
        if (!c.name.empty() && private_name(c.name)) return "it asks for something private";
    }
    // The first button that sends is the one pressed, and it may send somewhere else or some other way than its form
    // does (formaction, formmethod). Aether sends a form only to the address and the way the form itself names.
    for (const RawControl& c : raw.controls) {
        if (!sends_form(c)) continue;
        if (c.own_address) return "its button sends to an address of its own";
        if (c.own_method == "post") return "its button sends with POST";
        if (c.own_method == "dialog") return "its button is not a search";
        break;
    }
    return std::string();
}

WebForm HtmlText::make_form(const RawForm& raw) const {
    WebForm f;
    f.name = raw.name;
    f.action = raw.action;
    f.problem = raw.problem.empty() ? control_problem(raw) : raw.problem;
    if (!f.problem.empty()) return f;  // not sent, so its fields are not kept

    std::map<std::string, int> boxes;  // how many check boxes have each name
    for (const RawControl& c : raw.controls) {
        if (c.tag == "input" && c.type == "checkbox" && !c.name.empty()) ++boxes[c.name];
    }
    std::map<std::string, size_t> group_at;  // "r" or "c" and a name -> the field made of those radio buttons or boxes
    bool lost_choice = false;  // a radio button or a box the page checked is past the choices that are kept
    const auto add_choice = [&](WebFormField& field, const RawControl& c, bool radio) {
        if (field.options.size() >= kWebFormOptions) {
            ++field.more_options;
            if (c.checked) lost_choice = true;
            return;
        }
        WebFormOption o;
        o.value = c.has_value ? c.value : std::string("on");
        o.label = cut_label(label_of(c));
        if (o.label == o.value) o.label.clear();
        o.selected = c.checked;
        if (radio && o.selected) {
            for (WebFormOption& other : field.options) other.selected = false;  // the last one that is checked wins
        }
        field.options.push_back(std::move(o));
    };
    const auto group_field = [&](const std::string& key, const RawControl& c, WebFieldKind kind) -> WebFormField& {
        const auto found = group_at.find(key);
        if (found != group_at.end()) return f.fields[found->second];
        WebFormField g;
        g.name = c.name;
        g.kind = kind;
        g.group = true;
        f.fields.push_back(std::move(g));
        group_at[key] = f.fields.size() - 1;
        return f.fields.back();
    };

    for (const RawControl& c : raw.controls) {
        // The buttons that send the form the way it sends itself: the one pressed sends its name and value with the
        // rest. (The first is the one pressed when nothing else is chosen, and control_problem has seen to it that it
        // is one of these.)
        if (sends_form(c)) {
            if (c.own_address || c.own_method == "post" || c.own_method == "dialog") {
                ++f.other_buttons;  // it sends somewhere else or some other way: it cannot be pressed
            } else if (f.buttons.size() >= kWebFormButtons) {
                ++f.more_buttons;
            } else {
                WebFormButton b;
                b.label = button_label(c);
                if ((c.tag == "button" || c.type == "submit") && !c.name.empty()) {  // a picture sends its place, not a value
                    b.name = c.name;
                    b.value = c.value;
                }
                f.buttons.push_back(std::move(b));
            }
            continue;
        }
        if (c.tag == "button" || c.tag == "textarea") continue;
        if (c.tag == "input" && (c.type == "button" || c.type == "reset")) continue;
        // nothing is sent without a name, nor one nobody can read
        if (c.name.empty() || clean_text(c.name).empty()) continue;

        if (c.tag == "select") {
            if (c.options.empty()) continue;
            WebFormField s;
            s.name = c.name;
            s.kind = c.multiple ? WebFieldKind::Multi : WebFieldKind::Choice;
            s.label = cut_label(label_of(c));
            s.options = c.options;
            s.more_options = c.more_options;
            if (!c.multiple) {  // one is chosen: the last the page marked, else the first
                size_t chosen = 0;
                for (size_t k = 0; k < s.options.size(); ++k) {
                    if (s.options[k].selected) chosen = k;
                }
                for (size_t k = 0; k < s.options.size(); ++k) s.options[k].selected = k == chosen;
            }
            f.fields.push_back(std::move(s));
            continue;
        }
        if (c.type == "checkbox") {
            if (boxes[c.name] >= 2) {
                add_choice(group_field("c" + c.name, c, WebFieldKind::Multi), c, false);
            } else {
                WebFormField box;
                box.name = c.name;
                box.kind = WebFieldKind::Check;
                box.label = cut_label(label_of(c));
                box.value = c.has_value ? c.value : std::string("on");
                box.on = c.checked;
                f.fields.push_back(std::move(box));
            }
            continue;
        }
        if (c.type == "radio") {
            add_choice(group_field("r" + c.name, c, WebFieldKind::Choice), c, true);
            continue;
        }
        WebFormField t;
        t.name = c.name;
        t.value = c.value;
        if (c.type == "hidden" || c.readonly) {
            t.kind = WebFieldKind::Hidden;  // the page's own, whatever the person or the bot would write
        } else {
            t.label = cut_label(label_of(c));
            if (c.type == "number" || c.type == "range") {
                t.kind = WebFieldKind::Number;
            } else if (!date_shape(c.type).empty()) {
                t.kind = WebFieldKind::Date;
                t.shape = date_shape(c.type);
            }
        }
        f.fields.push_back(std::move(t));
    }
    if (lost_choice) {
        f.problem = lost_choice_problem();
    } else if (f.fields.size() > kWebFormFields) {
        f.problem = "it has more than " + std::to_string(kWebFormFields) + " fields";
    }
    if (!f.problem.empty()) {
        f.fields.clear();
        f.buttons.clear();
        f.more_buttons = 0;
        f.other_buttons = 0;
        return f;
    }
    // A name that more than one field has (names are told apart without regard to letter case): a line the bot writes
    // for that name goes to the first of them, so each later one keeps the value the page gives it, and is marked.
    std::set<std::string> named;
    for (WebFormField& field : f.fields) {
        if (field.kind == WebFieldKind::Hidden) continue;  // the page's own: a field the bot may set with its name wins
        if (!named.insert(lower_text(clean_text(field.name))).second) field.shadowed = true;
    }
    return f;
}

void HtmlText::finish_forms() {
    finish_button();
    forms.clear();
    for (const RawForm& raw : forms_raw_) forms.push_back(make_form(raw));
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
        doc.forms = std::move(converter.forms);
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
