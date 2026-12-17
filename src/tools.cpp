#include "tools.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <ctime>
#include <stdexcept>

#include "search.h"
#include "util.h"

namespace aether {

namespace fs = std::filesystem;

namespace {

Json obj_schema(std::initializer_list<std::pair<const char*, Json>> props, std::initializer_list<const char*> required) {
    Json properties = Json::object();
    for (const auto& p : props) properties.set(p.first, p.second);
    Json req = Json::array();
    for (const char* r : required) req.push(std::string(r));
    Json schema = Json::object();
    schema.set("type", "object");
    schema.set("properties", std::move(properties));
    schema.set("required", std::move(req));
    return schema;
}

Json prop(const char* type, const char* description) {
    Json p = Json::object();
    p.set("type", type);
    p.set("description", description);
    return p;
}

Json enum_prop(std::initializer_list<const char*> values, const char* description) {
    Json p = prop("string", description);
    Json list = Json::array();
    for (const char* v : values) list.push(std::string(v));
    p.set("enum", std::move(list));
    return p;
}

std::vector<ToolSpec> make_tools() {
    std::vector<ToolSpec> t;
    t.push_back({"web_search", "Web search", "Look things up on the web. Only the search words leave this PC.",
                 "Search the web for current facts. Use it when the answer may have changed or you are not sure. "
                 "Returns the top results with their links.",
                 obj_schema({{"query", prop("string", "What to search for")}}, {"query"}), false});
    t.push_back({"read_page", "Read web pages", "Open a web page and read its text (no logins, no forms).",
                 "Open a web page and read its text. Use it after a search to read a result in full, or when the "
                 "user gives a link. Pages on this PC or a home network cannot be opened.",
                 obj_schema({{"url", prop("string", "The full address, starting with http:// or https://")}}, {"url"}),
                 false});
    t.push_back({"calculator", "Calculator", "Exact sums: + - * / ^, brackets, sqrt, sin, log and more.",
                 "Work out an arithmetic expression exactly. Supports + - * / % ^, brackets, sqrt, sin, cos, tan, "
                 "asin, acos, atan, log (base 10), ln, exp, abs, round, floor, ceil, min, max, pi and e. "
                 "Angles are in radians.",
                 obj_schema({{"expression", prop("string", "For example: (17.5 * 3) / sqrt(2)")}}, {"expression"}),
                 false});
    t.push_back({"get_time", "Date and time", "Today's date, the time and the weekday on this PC.",
                 "Get the current date, time, weekday and time zone of this PC.", obj_schema({}, {}), false});
    t.push_back({"notes", "Notes", "Notes Aether keeps for you between chats and restarts.",
                 "Keep notes that last between chats and restarts. action save (give title and text; the same title "
                 "replaces that note), list, read (give title), or delete (give title).",
                 obj_schema({{"action", enum_prop({"save", "list", "read", "delete"}, "What to do")},
                             {"title", prop("string", "The note's title")},
                             {"text", prop("string", "The note, for save")}},
                            {"action"}),
                 false});
    t.push_back({"todo", "To-do list", "A to-do list Aether can add to and tick off.",
                 "Keep the user's to-do list. action add (give text), list, done (give id), remove (give id) or "
                 "clear (removes the finished ones).",
                 obj_schema({{"action", enum_prop({"add", "list", "done", "remove", "clear"}, "What to do")},
                             {"text", prop("string", "The to-do, for add")},
                             {"id", prop("string", "The to-do's id, for done or remove")}},
                            {"action"}),
                 false});
    t.push_back({"list_files", "See files", "List the files in the work folder (read only).",
                 "List the files and folders in the work folder, or in a folder inside it. Paths are relative to "
                 "the work folder.",
                 obj_schema({{"path", prop("string", "A folder inside the work folder; empty for the work folder itself")}},
                            {}),
                 false});
    t.push_back({"read_file", "Read files", "Read text files in the work folder (read only).",
                 "Read a text file in the work folder. Long files come in parts: give from_line to read on.",
                 obj_schema({{"path", prop("string", "The file, relative to the work folder")},
                             {"from_line", prop("integer", "The first line to read, counted from 1")}},
                            {"path"}),
                 false});
    t.push_back({"search_files", "Search files", "Find text inside the files of the work folder (read only).",
                 "Search the text files in the work folder (and its sub-folders) for some words, ignoring capitals. "
                 "Returns file:line: text for each match. Use it to find where something is before you read or edit.",
                 obj_schema({{"query", prop("string", "The words to look for")},
                             {"path", prop("string", "A sub-folder to search, relative to the work folder (default: all)")},
                             {"glob", prop("string", "Only file names like this, such as *.cpp or *.js")}},
                            {"query"}),
                 false});
    t.push_back({"plan", "Plan", "Lets Aether write down its steps and tick them off while it works.",
                 "Write or update your plan for the job: a short numbered list, with [x] before steps that are done "
                 "and [ ] before steps still to do. Start a bigger job by calling this once, and call it again as "
                 "steps finish. It keeps you on track and shows the user what is happening.",
                 obj_schema({{"text", prop("string", "The plan, one step per line")}}, {"text"}), false});
    t.push_back({"write_file", "Write files", "Create and change files in the work folder.",
                 "Create or overwrite a text file in the work folder, or add to its end with append true. Folders "
                 "are made as needed.",
                 obj_schema({{"path", prop("string", "The file, relative to the work folder")},
                             {"content", prop("string", "The text to write")},
                             {"append", prop("boolean", "Add to the end instead of replacing the file")}},
                            {"path", "content"}),
                 true});
    t.push_back({"edit_file", "Edit files", "Change part of a file in the work folder (the old copy is kept).",
                 "Change a text file by replacing old_text with new_text. old_text must match the file exactly "
                 "(including spaces and line breaks) and be found exactly once, unless replace_all is true. Read the "
                 "file first. Prefer this to rewriting a whole file.",
                 obj_schema({{"path", prop("string", "The file, relative to the work folder")},
                             {"old_text", prop("string", "The exact text to replace")},
                             {"new_text", prop("string", "The text to put there")},
                             {"replace_all", prop("boolean", "Replace every match instead of requiring one")}},
                            {"path", "old_text", "new_text"}),
                 true});
    t.push_back({"run_command", "Run commands", "Run commands on this PC (cmd.exe, in the work folder, no window).",
                 "Run one command in Windows cmd.exe, in the work folder, and read what it prints. Use it to build, "
                 "test or run code. It has no window and cannot ask questions; it is stopped after timeout_s "
                 "seconds (default 60, at most 600).",
                 obj_schema({{"command", prop("string", "The command line")},
                             {"timeout_s", prop("integer", "Seconds before it is stopped")}},
                            {"command"}),
                 true});
    return t;
}

std::string short_id() { return new_id().substr(0, 6); }

std::string path_text(const fs::path& p) {
#ifdef _WIN32
    return narrow(p.wstring());
#else
    return p.string();
#endif
}

fs::path from_utf8(const std::string& s) {
#ifdef _WIN32
    return fs::path(widen(s));
#else
    return fs::path(s);
#endif
}

bool starts_with(const std::string& s, const char* prefix) { return s.rfind(prefix, 0) == 0; }

std::string lower(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

// ---- the calculator: a small recursive-descent parser over doubles
struct Calc {
    const std::string& s;
    size_t i = 0;
    int depth = 0;
    std::string error;

    void skip() {
        while (i < s.size() && std::isspace(static_cast<unsigned char>(s[i]))) ++i;
    }
    bool eat(char c) {
        skip();
        if (i < s.size() && s[i] == c) {
            ++i;
            return true;
        }
        return false;
    }
    bool fail(const std::string& why) {
        if (error.empty()) error = why;
        return false;
    }
    bool expr(double& out) {
        if (++depth > 60) return fail("The expression is nested too deeply.");
        double v;
        if (!term(v)) return false;
        for (;;) {
            if (eat('+')) {
                double r;
                if (!term(r)) return false;
                v += r;
            } else if (eat('-')) {
                double r;
                if (!term(r)) return false;
                v -= r;
            } else {
                break;
            }
        }
        --depth;
        out = v;
        return true;
    }
    bool term(double& out) {
        double v;
        if (!unary(v)) return false;
        for (;;) {
            skip();
            if (i < s.size() && (s[i] == '*' || s[i] == '/' || s[i] == '%')) {
                char op = s[i++];
                double r;
                if (!unary(r)) return false;
                if (op == '*') v *= r;
                else if (r == 0) return fail("Division by zero.");
                else if (op == '/') v /= r;
                else v = std::fmod(v, r);
            } else {
                break;
            }
        }
        out = v;
        return true;
    }
    bool unary(double& out) {
        if (eat('-')) {
            if (!unary(out)) return false;
            out = -out;
            return true;
        }
        if (eat('+')) return unary(out);
        return power(out);
    }
    bool power(double& out) {
        double base;
        if (!atom(base)) return false;
        if (eat('^')) {
            double e;
            if (!unary(e)) return false;  // right-associative: 2^3^2 = 2^9
            base = std::pow(base, e);
        }
        out = base;
        return true;
    }
    bool atom(double& out) {
        skip();
        if (i >= s.size()) return fail("The expression ends too early.");
        if (eat('(')) {
            if (!expr(out)) return false;
            if (!eat(')')) return fail("A closing bracket is missing.");
            return true;
        }
        char c = s[i];
        if (std::isdigit(static_cast<unsigned char>(c)) || c == '.') {
            size_t start = i;
            while (i < s.size() && (std::isdigit(static_cast<unsigned char>(s[i])) || s[i] == '.' || s[i] == '_')) ++i;
            if (i < s.size() && (s[i] == 'e' || s[i] == 'E') && i + 1 < s.size() &&
                (std::isdigit(static_cast<unsigned char>(s[i + 1])) ||
                 ((s[i + 1] == '-' || s[i + 1] == '+') && i + 2 < s.size() &&
                  std::isdigit(static_cast<unsigned char>(s[i + 2]))))) {
                i += 2;
                while (i < s.size() && std::isdigit(static_cast<unsigned char>(s[i]))) ++i;
            }
            std::string num;
            for (size_t k = start; k < i; ++k)
                if (s[k] != '_') num += s[k];
            if (std::count(num.begin(), num.end(), '.') > 1 || num == ".") return fail("\"" + num + "\" is not a number.");
            out = std::strtod(num.c_str(), nullptr);
            return true;
        }
        if (std::isalpha(static_cast<unsigned char>(c))) {
            size_t start = i;
            while (i < s.size() && std::isalnum(static_cast<unsigned char>(s[i]))) ++i;
            std::string name = lower(s.substr(start, i - start));
            if (name == "pi") {
                out = 3.14159265358979323846;
                return true;
            }
            if (name == "e") {
                out = 2.71828182845904523536;
                return true;
            }
            if (!eat('(')) return fail("Unknown name \"" + name + "\".");
            std::vector<double> args;
            if (!eat(')')) {
                for (;;) {
                    double a;
                    if (!expr(a)) return false;
                    args.push_back(a);
                    if (eat(')')) break;
                    if (!eat(',')) return fail("Expected , or ) after an argument of " + name + ".");
                }
            }
            return call(name, args, out);
        }
        return fail(std::string("Unexpected \"") + c + "\".");
    }
    bool call(const std::string& name, const std::vector<double>& a, double& out) {
        const auto one = [&](double (*f)(double)) {
            if (a.size() != 1) return fail(name + " takes one number.");
            out = f(a[0]);
            return true;
        };
        if (name == "sqrt") {
            if (a.size() == 1 && a[0] < 0) return fail("sqrt of a negative number.");
            return one([](double x) { return std::sqrt(x); });
        }
        if (name == "sin") return one([](double x) { return std::sin(x); });
        if (name == "cos") return one([](double x) { return std::cos(x); });
        if (name == "tan") return one([](double x) { return std::tan(x); });
        if (name == "asin") return one([](double x) { return std::asin(x); });
        if (name == "acos") return one([](double x) { return std::acos(x); });
        if (name == "atan") return one([](double x) { return std::atan(x); });
        if (name == "exp") return one([](double x) { return std::exp(x); });
        if (name == "abs") return one([](double x) { return std::fabs(x); });
        if (name == "floor") return one([](double x) { return std::floor(x); });
        if (name == "ceil") return one([](double x) { return std::ceil(x); });
        if (name == "round") {
            if (a.size() == 2) {
                double f = std::pow(10.0, std::floor(a[1]));
                out = std::round(a[0] * f) / f;
                return true;
            }
            return one([](double x) { return std::round(x); });
        }
        if (name == "log" || name == "ln") {
            if (a.size() == 1 && a[0] <= 0) return fail(name + " of a number that is not above 0.");
            return one(name == "log" ? [](double x) { return std::log10(x); } : [](double x) { return std::log(x); });
        }
        if (name == "min" || name == "max") {
            if (a.empty()) return fail(name + " needs at least one number.");
            out = name == "min" ? *std::min_element(a.begin(), a.end()) : *std::max_element(a.begin(), a.end());
            return true;
        }
        return fail("Unknown function \"" + name + "\".");
    }
};

// One part of a number address the way a resolver reads it: decimal, octal (leading 0) or hex (0x).
bool address_part(const std::string& part, unsigned long long& out) {
    if (part.empty() || part.size() > 12) return false;
    int base = 10;
    size_t from = 0;
    if (part.size() > 1 && part[0] == '0' && (part[1] == 'x' || part[1] == 'X')) {
        base = 16;
        from = 2;
        if (part.size() == 2) return false;
    } else if (part.size() > 1 && part[0] == '0') {
        base = 8;
        from = 1;
    }
    unsigned long long v = 0;
    for (size_t i = from; i < part.size(); ++i) {
        int d = std::isdigit(static_cast<unsigned char>(part[i])) ? part[i] - '0'
                : std::isxdigit(static_cast<unsigned char>(part[i])) ? std::tolower(part[i]) - 'a' + 10
                                                                     : 99;
        if (d >= base) return false;
        v = v * static_cast<unsigned>(base) + static_cast<unsigned>(d);
    }
    out = v;
    return true;
}

bool is_private_host(const std::string& host) {
    std::string h = lower(host);
    while (!h.empty() && h.back() == '.') h.pop_back();  // "localhost." is localhost
    if (h.empty() || h == "localhost" || h.find('[') != std::string::npos || h.find(':') != std::string::npos) return true;
    if (h.size() > 6 && (h.compare(h.size() - 6, 6, ".local") == 0)) return true;
    if (h.size() > 10 && (h.compare(h.size() - 10, 10, ".localhost") == 0)) return true;
    if (h.size() > 9 && h.compare(h.size() - 9, 9, ".internal") == 0) return true;
    if (h.find('.') == std::string::npos) return true;  // a bare name is a machine on the local network
    // A name whose last part starts with a digit is a number address (no real top-level name does), and a
    // resolver reads short forms such as 127.1, 10.1 and 0x7f.0.0.1 as one. Work out which address it is.
    std::string last = h.substr(h.rfind('.') + 1);
    if (last.empty() || !std::isdigit(static_cast<unsigned char>(last[0]))) return false;  // a public name
    std::vector<unsigned long long> parts;
    size_t i = 0;
    for (;;) {
        size_t dot = h.find('.', i);
        unsigned long long v = 0;
        if (!address_part(h.substr(i, dot == std::string::npos ? std::string::npos : dot - i), v)) return true;
        parts.push_back(v);
        if (dot == std::string::npos) break;
        i = dot + 1;
    }
    if (parts.size() > 4) return true;
    unsigned long long value = 0;
    for (size_t k = 0; k + 1 < parts.size(); ++k) {
        if (parts[k] > 255) return true;
        value |= parts[k] << (8 * (3 - k));
    }
    const unsigned long long room = 1ULL << (8 * (5 - parts.size()));  // what the last part may hold
    if (parts.back() >= room) return true;
    value |= parts.back();
    const unsigned a = static_cast<unsigned>(value >> 24), b = static_cast<unsigned>((value >> 16) & 255);
    return a == 0 || a == 10 || a == 127 || (a == 169 && b == 254) || (a == 172 && b >= 16 && b <= 31) ||
           (a == 192 && b == 168) || (a == 100 && b >= 64 && b <= 127) || a >= 224;
}

}  // namespace

const std::vector<ToolSpec>& all_tools() {
    static const std::vector<ToolSpec> tools = make_tools();
    return tools;
}

const ToolSpec* find_tool_spec(const std::string& name) {
    for (const ToolSpec& t : all_tools())
        if (t.name == name) return &t;
    return nullptr;
}

// ---- pure helpers

std::optional<double> calculate(const std::string& expression, std::string& error) {
    if (expression.size() > 500) {
        error = "The expression is longer than 500 characters.";
        return std::nullopt;
    }
    std::string text = expression;
    // Common ways of writing multiply and divide.
    for (size_t at; (at = text.find("\xC3\x97")) != std::string::npos;) text.replace(at, 2, "*");  // ×
    for (size_t at; (at = text.find("\xC3\xB7")) != std::string::npos;) text.replace(at, 2, "/");  // ÷
    for (size_t at; (at = text.find("**")) != std::string::npos;) text.replace(at, 2, "^");
    Calc c{text};
    double v = 0;
    if (!c.expr(v)) {
        error = c.error.empty() ? "That is not an expression I can work out." : c.error;
        return std::nullopt;
    }
    c.skip();
    if (c.i != text.size()) {
        error = std::string("Unexpected \"") + text[c.i] + "\".";
        return std::nullopt;
    }
    if (std::isnan(v)) {
        error = "The result is not a number.";
        return std::nullopt;
    }
    if (std::isinf(v)) {
        error = "The result is too large.";
        return std::nullopt;
    }
    return v;
}

std::string format_number(double value) {
    if (value == 0) return "0";
    char buf[64];
    if (std::fabs(value) < 1e15 && std::floor(value) == value) {
        std::snprintf(buf, sizeof buf, "%.0f", value);
        return buf;
    }
    std::snprintf(buf, sizeof buf, "%.12g", value);
    return buf;
}

std::optional<fs::path> path_inside(const fs::path& folder, const std::string& given, std::string& error) {
    std::string g = trim(given);
    for (char& c : g)
        if (c == '\\') c = '/';
    if (g.size() > 1000) {
        error = "That path is too long.";
        return std::nullopt;
    }
    if (g.find('\0') != std::string::npos || g.find(':') != std::string::npos || (!g.empty() && g[0] == '/')) {
        error = "Give a path inside the work folder, such as notes/plan.txt, not a full path.";
        return std::nullopt;
    }
    fs::path rel = from_utf8(g).lexically_normal();
    for (const fs::path& part : rel) {
        if (part == "..") {
            error = "Paths cannot leave the work folder (no \"..\").";
            return std::nullopt;
        }
    }
    fs::path base = folder.lexically_normal();
    fs::path full = (g.empty() || g == ".") ? base : (base / rel).lexically_normal();
    // Lexically inside; then, for anything that already exists, inside after links are followed too.
    auto mismatch = std::mismatch(base.begin(), base.end(), full.begin(), full.end());
    if (mismatch.first != base.end() && !mismatch.first->empty()) {
        error = "Paths cannot leave the work folder.";
        return std::nullopt;
    }
    // Also for a file that does not exist yet: a folder link inside the work folder must not let a new file
    // be made outside it (weakly_canonical follows the links of the part that exists).
    std::error_code ec;
    fs::path real = fs::weakly_canonical(full, ec);
    fs::path real_base = fs::weakly_canonical(base, ec);
    if (!ec) {
        auto m = std::mismatch(real_base.begin(), real_base.end(), real.begin(), real.end());
        if (m.first != real_base.end() && !m.first->empty()) {
            error = "That path leads outside the work folder.";
            return std::nullopt;
        }
    }
    return full;
}

bool fetchable_url(const std::string& url, std::string& error) {
    if (url.size() > 2000) {
        error = "That address is too long.";
        return false;
    }
    std::string u = trim(url);
    std::string rest;
    if (starts_with(lower(u), "https://")) rest = u.substr(8);
    else if (starts_with(lower(u), "http://")) rest = u.substr(7);
    else {
        error = "Only http:// and https:// addresses can be opened.";
        return false;
    }
    for (char c : u) {
        if (static_cast<unsigned char>(c) <= 0x20) {
            error = "The address has spaces or control characters in it.";
            return false;
        }
    }
    size_t end = rest.find_first_of("/?#");
    std::string authority = rest.substr(0, end);
    if (authority.find('@') != std::string::npos) {
        error = "Addresses with a user name in them are not opened.";
        return false;
    }
    std::string host = authority;
    if (!host.empty() && host[0] != '[') {
        size_t colon = host.find(':');
        if (colon != std::string::npos) host = host.substr(0, colon);
    }
    if (is_private_host(host)) {
        error = "Pages on this PC or on a home network cannot be opened.";
        return false;
    }
    return true;
}

std::string page_text(const std::string& html) {
    std::string low = lower(html);
    std::string title;
    size_t t0 = low.find("<title");
    if (t0 != std::string::npos) {
        size_t gt = low.find('>', t0);
        size_t t1 = gt == std::string::npos ? std::string::npos : low.find("</title", gt);
        if (t1 != std::string::npos) title = html_text(html.substr(gt + 1, t1 - gt - 1));
    }
    // Walk the tags: drop scripts, styles and the head; a block tag starts a new line; a link keeps its address.
    std::string out;
    size_t i = 0;
    const size_t n = html.size();
    std::string pending_href;
    static const char* kSkip[] = {"script", "style", "noscript", "svg", "head", "template", "iframe"};
    static const char* kBlock[] = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section",
                                   "article", "header", "footer", "ul", "ol", "table", "pre", "blockquote", "hr", "dt",
                                   "dd", "main", "nav", "form", "td", "th"};
    while (i < n) {
        if (html[i] != '<') {
            size_t next = html.find('<', i);
            if (next == std::string::npos) next = n;
            out.append(html, i, next - i);
            i = next;
            continue;
        }
        if (low.compare(i, 4, "<!--") == 0) {
            size_t close = low.find("-->", i + 4);
            i = close == std::string::npos ? n : close + 3;
            continue;
        }
        size_t gt = html.find('>', i);
        if (gt == std::string::npos) break;
        std::string tag = low.substr(i + 1, gt - i - 1);
        bool closing = !tag.empty() && tag[0] == '/';
        std::string name;
        for (size_t k = closing ? 1 : 0; k < tag.size() && (std::isalnum(static_cast<unsigned char>(tag[k]))); ++k)
            name += tag[k];
        if (!closing) {
            bool skipped = false;
            for (const char* s : kSkip) {
                if (name == s) {
                    std::string end_tag = std::string("</") + s;
                    size_t close = low.find(end_tag, gt);
                    size_t close_gt = close == std::string::npos ? std::string::npos : low.find('>', close);
                    i = close_gt == std::string::npos ? n : close_gt + 1;
                    skipped = true;
                    break;
                }
            }
            if (skipped) continue;
        }
        for (const char* b : kBlock) {
            if (name == b) {
                out += '\n';
                if (!closing && name == "li") out += "- ";
                break;
            }
        }
        if (name == "a" && !closing) {
            size_t h = tag.find("href=");
            pending_href.clear();
            if (h != std::string::npos) {
                size_t v = h + 5;
                std::string raw = html.substr(i + 1 + v, gt - i - 1 - v);
                char q = raw.empty() ? 0 : raw[0];
                if (q == '"' || q == '\'') {
                    size_t endq = raw.find(q, 1);
                    pending_href = raw.substr(1, endq == std::string::npos ? std::string::npos : endq - 1);
                } else {
                    pending_href = raw.substr(0, raw.find_first_of(" \t\r\n"));
                }
                std::string lh = lower(pending_href);
                if (!starts_with(lh, "http://") && !starts_with(lh, "https://")) pending_href.clear();
            }
        } else if (name == "a" && closing && !pending_href.empty()) {
            out += " (" + html_text(pending_href) + ")";
            pending_href.clear();
        }
        i = gt + 1;
    }
    // Each line: tags gone, entities decoded, spaces collapsed. Empty lines run together.
    std::string text = title.empty() ? std::string() : "Title: " + title + "\n\n";
    size_t start = 0;
    bool blank = true;
    while (start <= out.size()) {
        size_t nl = out.find('\n', start);
        std::string line = html_text(out.substr(start, nl == std::string::npos ? std::string::npos : nl - start));
        if (!line.empty()) {
            text += line + "\n";
            blank = false;
        } else if (!blank) {
            text += "\n";
            blank = true;
        }
        if (nl == std::string::npos) break;
        start = nl + 1;
    }
    return rtrim(text);
}

std::string clip_result(const std::string& text, size_t max_chars) {
    size_t count = utf8_count(text);
    if (count <= max_chars) return text;
    return utf8_prefix(text, max_chars) + "\n\n[" + std::to_string(count - max_chars) +
           " more characters were left out.]";
}

Json anthropic_tools(const std::vector<ToolSpec>& tools) {
    Json out = Json::array();
    for (const ToolSpec& t : tools) {
        Json j = Json::object();
        j.set("name", t.name);
        j.set("description", t.description);
        j.set("input_schema", t.schema);
        out.push(std::move(j));
    }
    return out;
}

Json openai_tools(const std::vector<ToolSpec>& tools) {
    Json out = Json::array();
    for (const ToolSpec& t : tools) {
        Json fn = Json::object();
        fn.set("name", t.name);
        fn.set("description", t.description);
        fn.set("parameters", t.schema);
        Json j = Json::object();
        j.set("type", "function");
        j.set("function", std::move(fn));
        out.push(std::move(j));
    }
    return out;
}

std::string tide_tool_json(const ToolSpec& tool) {
    std::vector<ToolSpec> one{tool};
    return openai_tools(one).items()[0].dump();
}

// ---- the box

ToolBox::ToolBox(fs::path data_dir) : dir_(std::move(data_dir)) {
    search_ = [](const std::string& q, std::string& e) { return web_search(q, e); };
    fetch_ = [](const std::string& u, std::string& e) { return fetch_page(u, e); };
    command_ = [](const std::string& c, const fs::path& f, int t, std::string& e) {
        return run_shell_command(c, f, t, e);
    };
}

void ToolBox::load_locked() const {
    if (loaded_) return;
    loaded_ = true;
    std::string text;
    Json j;
    if (read_file(dir_ / "tools.json", text) && Json::parse(text, j) && j.is_object()) {
        if (j.at("on").is_object()) on_ = j.at("on");
        folder_ = j.get_str("workFolder");
        agent_ = j.at("agent").boolean(false);
        ask_ = j.at("ask").boolean(true);
    }
}

void ToolBox::save_locked() const {
    Json j = Json::object();
    j.set("on", on_);
    j.set("workFolder", folder_);
    j.set("agent", agent_);
    j.set("ask", ask_);
    write_file_atomic(dir_ / "tools.json", j.dump());
}

bool ToolBox::enabled(const std::string& name) const {
    const ToolSpec* spec = find_tool_spec(name);
    if (!spec) return false;
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    const Json& v = on_.at(name);
    return v.is_bool() ? v.boolean(false) : !spec->risky;
}

std::vector<ToolSpec> ToolBox::enabled_tools() const {
    std::vector<ToolSpec> out;
    for (const ToolSpec& t : all_tools())
        if (enabled(t.name)) out.push_back(t);
    return out;
}

fs::path ToolBox::work_folder() const {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    if (!folder_.empty()) return from_utf8(folder_);
    return dir_ / "work";
}

Json ToolBox::settings() const {
    Json list = Json::array();
    for (const ToolSpec& t : all_tools()) {
        Json j = Json::object();
        j.set("name", t.name);
        j.set("label", t.label);
        j.set("about", t.about);
        j.set("risky", t.risky);
        j.set("on", enabled(t.name));
        list.push(std::move(j));
    }
    Json out = Json::object();
    out.set("tools", std::move(list));
    out.set("agent", agent_mode());
    out.set("ask", ask_before_risky());
    out.set("workFolder", path_text(work_folder()));
    out.set("defaultWorkFolder", path_text(dir_ / "work"));
    return out;
}

Json ToolBox::update(const Json& patch) {
    {
        std::lock_guard<std::mutex> guard(lock_);
        load_locked();
        Json next_on = on_;
        std::string next_folder = folder_;
        if (const Json* on = patch.find("on")) {
            if (!on->is_object()) throw std::invalid_argument("The tool switches must be an object.");
            for (const std::string& key : on->keys()) {
                if (!find_tool_spec(key)) throw std::invalid_argument("There is no tool called " + key + ".");
                if (!on->at(key).is_bool()) throw std::invalid_argument("A tool switch must be true or false.");
                next_on.set(key, on->at(key));
            }
        }
        if (const Json* f = patch.find("workFolder")) {
            if (!f->is_string()) throw std::invalid_argument("The work folder must be text.");
            std::string folder = trim(f->str());
            if (folder.size() > 1000) throw std::invalid_argument("That folder path is too long.");
            if (!folder.empty()) {
                fs::path p = from_utf8(folder);
                if (!p.is_absolute()) throw std::invalid_argument("Give the full path of the folder, such as C:\\Projects\\MyApp.");
                std::error_code ec;
                if (!fs::is_directory(p, ec)) throw std::invalid_argument("That folder does not exist on this PC.");
                folder = path_text(p.lexically_normal());
            }
            next_folder = folder;
        }
        bool next_agent = agent_, next_ask = ask_;
        if (const Json* a = patch.find("agent")) {
            if (!a->is_bool()) throw std::invalid_argument("The agent switch must be true or false.");
            next_agent = a->boolean(false);
        }
        if (const Json* a = patch.find("ask")) {
            if (!a->is_bool()) throw std::invalid_argument("The ask switch must be true or false.");
            next_ask = a->boolean(true);
        }
        on_ = next_on;
        folder_ = next_folder;
        agent_ = next_agent;
        ask_ = next_ask;
        try {
            save_locked();
        } catch (const std::exception&) {
            throw std::invalid_argument("The tool settings could not be saved on this PC.");
        }
    }
    return settings();
}

std::string ToolBox::note(const std::string& name, const Json& a) {
    const auto q = [](const std::string& s) { return "\"" + utf8_prefix(collapse_spaces(s), 80) + "\""; };
    if (name == "web_search") return "Searched the web for " + q(a.get_str("query"));
    if (name == "read_page") return "Read " + utf8_prefix(a.get_str("url"), 120);
    if (name == "calculator") return "Worked out " + q(a.get_str("expression"));
    if (name == "get_time") return "Checked the date and time";
    if (name == "notes") {
        std::string act = a.get_str("action");
        if (act == "save") return "Saved the note " + q(a.get_str("title"));
        if (act == "read") return "Read the note " + q(a.get_str("title"));
        if (act == "delete") return "Deleted the note " + q(a.get_str("title"));
        return "Looked at the notes";
    }
    if (name == "todo") {
        std::string act = a.get_str("action");
        if (act == "add") return "Added a to-do: " + q(a.get_str("text"));
        if (act == "done") return "Ticked off a to-do";
        if (act == "remove") return "Removed a to-do";
        if (act == "clear") return "Cleared the finished to-dos";
        return "Looked at the to-do list";
    }
    if (name == "list_files") return "Listed the files in " + q(a.get_str("path").empty() ? "the work folder" : a.get_str("path"));
    if (name == "read_file") return "Read the file " + q(a.get_str("path"));
    if (name == "write_file") return (a.at("append").boolean(false) ? "Added to " : "Wrote ") + q(a.get_str("path"));
    if (name == "edit_file") return "Edited the file " + q(a.get_str("path"));
    if (name == "search_files") return "Searched the files for " + q(a.get_str("query"));
    if (name == "plan") {
        return "Plan: " + utf8_prefix(collapse_spaces(a.get_str("text")), 300);
    }
    if (name == "run_command") return "Command: " + q(a.get_str("command"));
    return "Used the " + name + " tool";
}

ToolResult ToolBox::run(const std::string& name, const Json& args) {
    const ToolSpec* spec = find_tool_spec(name);
    if (!spec) return {false, "There is no tool called " + name + "."};
    if (!enabled(name)) return {false, "The " + spec->label + " tool is switched off in Settings. Do without it."};
    if (!args.is_object()) return {false, "The arguments must be a JSON object."};
    try {
        ToolResult r;
        std::string error;
        if (name == "web_search") {
            std::string query = trim(args.get_str("query"));
            if (query.empty() || utf8_count(query) > 300) return {false, "Give a search of 1 to 300 characters."};
            auto found = search_ ? search_(query, error) : std::nullopt;
            r = found ? ToolResult{true, *found} : ToolResult{false, "Search failed: " + error};
        } else if (name == "read_page") {
            std::string url = trim(args.get_str("url"));
            if (!fetchable_url(url, error)) return {false, error};
            auto found = fetch_ ? fetch_(url, error) : std::nullopt;
            r = found ? ToolResult{true, *found} : ToolResult{false, "The page could not be read: " + error};
        } else if (name == "calculator") {
            auto v = calculate(args.get_str("expression"), error);
            r = v ? ToolResult{true, format_number(*v)} : ToolResult{false, error};
        } else if (name == "get_time") {
            r = run_time();
        } else if (name == "notes") {
            r = run_notes(args);
        } else if (name == "todo") {
            r = run_todo(args);
        } else if (name == "list_files") {
            r = run_list_files(args);
        } else if (name == "read_file") {
            r = run_read_file(args);
        } else if (name == "write_file") {
            if (!approved(*spec, args, r)) return r;
            r = run_write_file(args);
        } else if (name == "edit_file") {
            if (!approved(*spec, args, r)) return r;
            r = run_edit_file(args);
        } else if (name == "search_files") {
            r = run_search_files(args);
        } else if (name == "plan") {
            r = run_plan(args);
        } else if (name == "run_command") {
            std::string command = trim(args.get_str("command"));
            if (command.empty() || command.size() > 4000) return {false, "Give a command of 1 to 4000 characters."};
            if (!approved(*spec, args, r)) return r;
            long long t = args.at("timeout_s").integer(60);
            int timeout = static_cast<int>(std::clamp<long long>(t, 1, 600));
            fs::path folder = work_folder();
            std::error_code ec;
            fs::create_directories(folder, ec);
            auto out = command_ ? command_(command, folder, timeout, error) : std::nullopt;
            r = out ? ToolResult{true, out->empty() ? "(The command printed nothing.)" : *out}
                    : ToolResult{false, "The command could not run: " + error};
        }
        r.text = clip_result(r.text, kMaxResultChars);
        return r;
    } catch (const std::exception&) {
        return {false, "The " + spec->label + " tool failed on this PC."};
    }
}

ToolResult ToolBox::run_time() const {
    long long secs;
    int offset_min;
    if (clock_) {
        std::tie(secs, offset_min) = clock_();
    } else {
        std::time_t now = std::time(nullptr);
        secs = static_cast<long long>(now);
        std::tm local{}, utc{};
#ifdef _WIN32
        localtime_s(&local, &now);
        gmtime_s(&utc, &now);
#else
        localtime_r(&now, &local);
        gmtime_r(&now, &utc);
#endif
        utc.tm_isdst = local.tm_isdst;
        offset_min = static_cast<int>(std::difftime(std::mktime(&local), std::mktime(&utc)) / 60);
    }
    std::time_t shifted = static_cast<std::time_t>(secs + static_cast<long long>(offset_min) * 60);
    std::tm t{};
#ifdef _WIN32
    gmtime_s(&t, &shifted);
#else
    gmtime_r(&shifted, &t);
#endif
    static const char* kDays[] = {"Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"};
    char buf[160];
    int oh = std::abs(offset_min) / 60, om = std::abs(offset_min) % 60;
    std::snprintf(buf, sizeof buf, "%s %04d-%02d-%02d %02d:%02d (UTC%c%02d:%02d)", kDays[t.tm_wday], t.tm_year + 1900,
                  t.tm_mon + 1, t.tm_mday, t.tm_hour, t.tm_min, offset_min < 0 ? '-' : '+', oh, om);
    return {true, buf};
}

ToolResult ToolBox::run_notes(const Json& args) {
    std::lock_guard<std::mutex> guard(notes_lock_);
    const fs::path file = dir_ / "notes.json";
    std::string raw;
    Json doc;
    if (!read_file(file, raw) || !Json::parse(raw, doc) || !doc.at("notes").is_array()) {
        doc = Json::object();
        doc.set("notes", Json::array());
    }
    std::vector<Json>& notes = doc.find("notes")->items();
    const std::string action = args.get_str("action");
    const std::string title = utf8_prefix(collapse_spaces(args.get_str("title")), 100);
    const auto find = [&]() -> std::vector<Json>::iterator {
        std::string want = lower(title);
        return std::find_if(notes.begin(), notes.end(), [&](const Json& n) { return lower(n.get_str("title")) == want; });
    };
    if (action == "list") {
        if (notes.empty()) return {true, "There are no notes yet."};
        std::string out = std::to_string(notes.size()) + (notes.size() == 1 ? " note:\n" : " notes:\n");
        for (const Json& n : notes) out += "- " + n.get_str("title") + " (" + n.get_str("updated").substr(0, 10) + ")\n";
        return {true, rtrim(out)};
    }
    if (title.empty()) return {false, "Give the note's title."};
    auto it = find();
    if (action == "read") {
        if (it == notes.end()) return {false, "There is no note called \"" + title + "\". Use list to see them."};
        return {true, it->get_str("title") + "\n\n" + it->get_str("text")};
    }
    if (action == "delete") {
        if (it == notes.end()) return {false, "There is no note called \"" + title + "\"."};
        notes.erase(it);
        write_file_atomic(file, doc.dump());
        return {true, "Deleted the note \"" + title + "\"."};
    }
    if (action == "save") {
        std::string text = args.get_str("text");
        if (trim(text).empty()) return {false, "Give the note's text."};
        if (utf8_count(text) > 8000) return {false, "A note holds up to 8000 characters. Split it into two notes."};
        if (it == notes.end()) {
            if (notes.size() >= 300) return {false, "There are 300 notes already. Delete one first."};
            Json n = Json::object();
            n.set("title", title);
            notes.push_back(std::move(n));
            it = notes.end() - 1;
        }
        it->set("text", text);
        it->set("updated", now_iso());
        write_file_atomic(file, doc.dump());
        return {true, "Saved the note \"" + title + "\"."};
    }
    return {false, "action must be save, list, read or delete."};
}

ToolResult ToolBox::run_todo(const Json& args) {
    std::lock_guard<std::mutex> guard(notes_lock_);
    const fs::path file = dir_ / "todos.json";
    std::string raw;
    Json doc;
    if (!read_file(file, raw) || !Json::parse(raw, doc) || !doc.at("todos").is_array()) {
        doc = Json::object();
        doc.set("todos", Json::array());
    }
    std::vector<Json>& todos = doc.find("todos")->items();
    const std::string action = args.get_str("action");
    const auto listing = [&]() {
        if (todos.empty()) return std::string("The to-do list is empty.");
        std::string out;
        for (const Json& t : todos)
            out += std::string(t.at("done").boolean(false) ? "[x] " : "[ ] ") + t.get_str("id") + "  " + t.get_str("text") + "\n";
        return rtrim(out);
    };
    if (action == "list") return {true, listing()};
    if (action == "add") {
        std::string text = utf8_prefix(collapse_spaces(args.get_str("text")), 400);
        if (text.empty()) return {false, "Give the to-do's text."};
        if (todos.size() >= 200) return {false, "The list has 200 to-dos. Clear the finished ones first."};
        Json t = Json::object();
        t.set("id", short_id());
        t.set("text", text);
        t.set("done", false);
        t.set("added", now_iso());
        todos.push_back(std::move(t));
        write_file_atomic(file, doc.dump());
        return {true, "Added. The list now:\n" + listing()};
    }
    if (action == "clear") {
        size_t before = todos.size();
        todos.erase(std::remove_if(todos.begin(), todos.end(), [](const Json& t) { return t.at("done").boolean(false); }),
                    todos.end());
        write_file_atomic(file, doc.dump());
        return {true, "Cleared " + std::to_string(before - todos.size()) + " finished to-dos. The list now:\n" + listing()};
    }
    if (action == "done" || action == "remove") {
        std::string id = trim(args.get_str("id"));
        auto it = std::find_if(todos.begin(), todos.end(), [&](const Json& t) { return t.get_str("id") == id; });
        if (id.empty() || it == todos.end()) return {false, "There is no to-do with the id \"" + id + "\". The list:\n" + listing()};
        if (action == "done") it->set("done", true);
        else todos.erase(it);
        write_file_atomic(file, doc.dump());
        return {true, std::string(action == "done" ? "Ticked off." : "Removed.") + " The list now:\n" + listing()};
    }
    return {false, "action must be add, list, done, remove or clear."};
}

ToolResult ToolBox::run_list_files(const Json& args) {
    std::string error;
    fs::path root = work_folder();
    std::error_code ec;
    fs::create_directories(root, ec);
    auto p = path_inside(root, args.get_str("path"), error);
    if (!p) return {false, error};
    if (!fs::is_directory(*p, ec)) return {false, "There is no folder \"" + args.get_str("path") + "\" in the work folder."};
    std::vector<std::pair<std::string, std::string>> entries;  // name, line
    for (fs::directory_iterator it(*p, fs::directory_options::skip_permission_denied, ec), end; !ec && it != end;
         it.increment(ec)) {
        std::string name = path_text(it->path().filename());
        if (it->is_directory(ec)) {
            entries.push_back({name, name + "/"});
        } else {
            auto size = it->file_size(ec);
            entries.push_back({name, name + "  (" + (ec ? std::string("?") : std::to_string(size)) + " bytes)"});
            ec.clear();
        }
        if (entries.size() > 500) break;
    }
    std::sort(entries.begin(), entries.end());
    std::string out = "Work folder: " + path_text(root) + "\n";
    if (entries.empty()) return {true, out + "(empty)"};
    for (size_t i = 0; i < entries.size() && i < 400; ++i) out += entries[i].second + "\n";
    if (entries.size() > 400) out += "[more entries were left out]\n";
    return {true, rtrim(out)};
}

ToolResult ToolBox::run_read_file(const Json& args) {
    std::string error;
    auto p = path_inside(work_folder(), args.get_str("path"), error);
    if (!p) return {false, error};
    std::error_code ec;
    if (!fs::is_regular_file(*p, ec)) return {false, "There is no file \"" + args.get_str("path") + "\" in the work folder."};
    if (fs::file_size(*p, ec) > 20 * 1024 * 1024) return {false, "That file is larger than 20 MB."};
    std::string text;
    if (!read_file(*p, text)) return {false, "That file could not be read."};
    if (text.find('\0') != std::string::npos) return {false, "That is not a text file."};
    if (!utf8_valid(text)) {
        // Probably a Windows code page file: keep the ASCII and mark the rest.
        std::string fixed;
        for (unsigned char c : text) fixed += c < 0x80 ? static_cast<char>(c) : '?';
        text = fixed;
    }
    long long from = std::max<long long>(1, args.at("from_line").integer(1));
    size_t at = 0;
    for (long long line = 1; line < from && at != std::string::npos; ++line) {
        at = text.find('\n', at);
        if (at != std::string::npos) ++at;
    }
    if (at == std::string::npos || at > text.size()) return {false, "The file has fewer than " + std::to_string(from) + " lines."};
    std::string part = text.substr(at);
    const size_t limit = kMaxResultChars - 200;
    if (utf8_count(part) > limit) {
        part = utf8_prefix(part, limit);
        size_t lines = static_cast<size_t>(std::count(part.begin(), part.end(), '\n'));
        part += "\n[The file goes on. Read on with from_line " + std::to_string(from + static_cast<long long>(lines)) + ".]";
    }
    return {true, part};
}

ToolResult ToolBox::run_write_file(const Json& args) {
    std::string error;
    fs::path root = work_folder();
    auto p = path_inside(root, args.get_str("path"), error);
    if (!p) return {false, error};
    if (*p == root.lexically_normal()) return {false, "Give a file name."};
    const Json* content = args.find("content");
    if (!content || !content->is_string()) return {false, "Give the content as text."};
    if (content->str().size() > 2 * 1024 * 1024) return {false, "Write at most 2 MB at a time."};
    std::error_code ec;
    if (fs::is_directory(*p, ec)) return {false, "That is a folder."};
    fs::create_directories(p->parent_path(), ec);
    std::string data = content->str();
    bool append = args.at("append").boolean(false);
    if (append) {
        std::string old;
        if (read_file(*p, old)) data = old + data;
    }
    back_up(*p);
    write_file_atomic(*p, data);
    return {true, std::string(append ? "Added to " : "Wrote ") + path_text(p->lexically_relative(root)) + " (" +
                      std::to_string(data.size()) + " bytes)."};
}


// ---- permission prompts, one-shot agent mode, and the new file tools

bool ToolBox::agent_mode() const {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    return agent_;
}

bool ToolBox::ask_before_risky() const {
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    return ask_;
}

std::string ToolBox::agent_prompt() const {
    if (!agent_mode()) return "";
    std::string tools;
    for (const ToolSpec& t : enabled_tools()) tools += (tools.empty() ? "" : ", ") + t.name;
    return "\n\nONE-SHOT AGENT MODE. The user gives you one message and expects the whole job finished, not a "
           "first draft and not a list of questions. Work like this:\n"
           "1. PLAN: for anything bigger than one step, call the plan tool first with a short numbered list.\n"
           "2. DO: use your tools to do each step for real (look before you change things, then change them). "
           "Do not describe what you would do; do it. Keep going through the steps without asking the user to "
           "continue.\n"
           "3. CHECK: after the work, test it for real (run it, read the file back, look at the output). "
           "Do not say it works because it should.\n"
           "4. FIX: if a check fails, find the cause, fix it and check again. Try a different approach "
           "when the same one fails twice.\n"
           "5. REPORT: finish with a short plain answer: what you did, what you checked and what the result was. "
           "If something could not be done, say so plainly.\n"
           "Ask the user only when the choice is really theirs. Some tools ask the user for permission before "
           "they run; if a call is refused, do not try to get around it: choose another way or say what you "
           "need. You can make up to " + std::to_string(kMaxCallsAgent) + " tool calls in one reply. "
           "Tools you have: " + tools + ". Files live in the work folder only; old copies of changed files "
           "are kept in its .aether-undo folder.";
}

bool dangerous_command(const std::string& command) {
    std::string c;
    for (char ch : command) c += static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    c = collapse_spaces(c);
    static const char* const bad[] = {
        "rm -rf", "rm -r ", "rmdir /s", "rd /s", "del /s", "del /f", "del /q", "erase ", "format ", "diskpart",
        "shutdown", "restart-computer", "stop-computer", "reg delete", "reg add", "bcdedit", "cipher /w",
        "remove-item", "net user", "net localgroup", "taskkill", "stop-process", "git push", "git reset --hard",
        "git clean", "git checkout --", "npm publish", "pip install", "npm install", "npm i ", "winget", "choco ",
        "scoop ", "msiexec", "sc delete", "schtasks", "set-executionpolicy", "invoke-expression", "iex ",
        "invoke-webrequest", "iwr ", "curl ", "wget ", "certutil", "bitsadmin", "-encodedcommand", " -enc ",
        "icacls", "takeown", "mklink", "setx ", "netsh", "> c:\\", ">c:\\", ">> c:\\"};
    for (const char* b : bad)
        if (c.find(b) != std::string::npos) return true;
    return false;
}

// Asks the user (the page shows Allow once / Always / Deny) and waits. True: go ahead. False: refusal says why.
bool ToolBox::approved(const ToolSpec& spec, const Json& args, ToolResult& refusal) {
    if (!spec.risky || !interactive_ || !ask_before_risky()) return true;
    std::string summary, detail;
    bool danger = false;
    if (spec.name == "run_command") {
        summary = "Run a command";
        detail = utf8_prefix(args.get_str("command"), 600);
        danger = dangerous_command(args.get_str("command"));
    } else if (spec.name == "write_file") {
        summary = std::string(args.at("append").boolean(false) ? "Add to the file " : "Write the file ") + args.get_str("path");
        detail = utf8_prefix(args.get_str("content"), 400);
    } else if (spec.name == "edit_file") {
        summary = "Edit the file " + args.get_str("path");
        detail = "Replace:\n" + utf8_prefix(args.get_str("old_text"), 250) + "\n\nWith:\n" + utf8_prefix(args.get_str("new_text"), 250);
    } else {
        summary = "Use " + spec.label;
    }
    auto p = std::make_shared<Pending>();
    p->id = new_id().substr(0, 12);
    p->tool = spec.name;
    p->label = spec.label;
    p->summary = summary;
    p->detail = detail;
    p->danger = danger;
    std::unique_lock<std::mutex> guard(ask_lock_);
    if (!danger && always_.count(spec.name)) return true;
    pending_.push_back(p);
    const bool answered = ask_wake_.wait_for(guard, std::chrono::seconds(kApprovalWaitSeconds), [&] { return p->decision != 0; });
    pending_.erase(std::remove(pending_.begin(), pending_.end(), p), pending_.end());
    if (!answered) p->decision = 3;
    if (p->decision == 2 && !danger) always_.insert(spec.name);
    if (p->decision == 1 || p->decision == 2) return true;
    refusal = {false, "The user said no to this (" + summary + "), or did not answer in time. Do not repeat it. "
                      "Choose another way, or say plainly what you need."};
    return false;
}

Json ToolBox::pending_approvals() const {
    std::lock_guard<std::mutex> guard(ask_lock_);
    Json list = Json::array();
    for (const auto& p : pending_) {
        if (p->decision != 0) continue;
        Json j = Json::object();
        j.set("id", p->id);
        j.set("tool", p->tool);
        j.set("label", p->label);
        j.set("summary", p->summary);
        j.set("detail", p->detail);
        j.set("danger", p->danger);
        list.push(std::move(j));
    }
    return list;
}

bool ToolBox::answer_approval(const std::string& id, const std::string& decision) {
    int d = decision == "once" ? 1 : decision == "always" ? 2 : decision == "deny" ? 3 : 0;
    if (!d) return false;
    std::lock_guard<std::mutex> guard(ask_lock_);
    for (auto& p : pending_) {
        if (p->id == id && p->decision == 0) {
            p->decision = d;
            ask_wake_.notify_all();
            return true;
        }
    }
    return false;
}

void ToolBox::deny_all_pending() {
    std::lock_guard<std::mutex> guard(ask_lock_);
    for (auto& p : pending_)
        if (p->decision == 0) p->decision = 3;
    ask_wake_.notify_all();
}

ToolResult ToolBox::run_plan(const Json& args) {
    std::string text = trim(args.get_str("text"));
    if (text.empty() || utf8_count(text) > 3000) return {false, "Give the plan as 1 to 3000 characters."};
    {
        std::lock_guard<std::mutex> guard(notes_lock_);
        plan_ = text;
    }
    return {true, "Plan saved. Carry on with the next step that is not ticked."};
}

// Keeps the old copy of a file before it is changed, in .aether-undo inside the work folder.
void ToolBox::back_up(const fs::path& file) {
    std::error_code ec;
    if (!fs::is_regular_file(file, ec) || fs::file_size(file, ec) > 8 * 1024 * 1024) return;
    fs::path root = work_folder() / ".aether-undo";
    fs::create_directories(root, ec);
    int n;
    {
        std::lock_guard<std::mutex> guard(notes_lock_);
        n = ++backups_;
    }
    std::string stamp = now_iso().substr(0, 19);
    for (char& ch : stamp)
        if (ch == ':') ch = '-';
    fs::copy_file(file, root / from_utf8(stamp + "-" + std::to_string(n) + "-" + path_text(file.filename())),
                  fs::copy_options::overwrite_existing, ec);
}

ToolResult ToolBox::run_edit_file(const Json& args) {
    std::string error;
    fs::path root = work_folder();
    auto p = path_inside(root, args.get_str("path"), error);
    if (!p) return {false, error};
    const Json* oldt = args.find("old_text");
    const Json* newt = args.find("new_text");
    if (!oldt || !oldt->is_string() || oldt->str().empty()) return {false, "Give old_text, the exact text to replace."};
    if (!newt || !newt->is_string()) return {false, "Give new_text, the text to put there (it may be empty)."};
    std::string data;
    if (!read_file(*p, data)) return {false, "There is no file \"" + args.get_str("path") + "\" in the work folder."};
    // Files with Windows line endings: match the model's \n against \r\n too.
    std::string needle = oldt->str(), repl = newt->str();
    const bool crlf = data.find("\r\n") != std::string::npos;
    auto normalize = [](std::string s) {
        std::string o;
        for (size_t i = 0; i < s.size(); ++i)
            if (!(s[i] == '\r' && i + 1 < s.size() && s[i + 1] == '\n')) o += s[i];
        return o;
    };
    std::string text = crlf ? normalize(data) : data;
    needle = normalize(needle);
    repl = normalize(repl);
    size_t count = 0;
    for (size_t at = text.find(needle); at != std::string::npos; at = text.find(needle, at + needle.size())) ++count;
    if (count == 0) return {false, "old_text was not found. Read the file again and copy the text exactly, including spaces."};
    const bool all = args.at("replace_all").boolean(false);
    if (count > 1 && !all)
        return {false, "old_text was found " + std::to_string(count) + " times. Add more around it so it is found once, or set replace_all."};
    std::string out;
    size_t from = 0;
    for (size_t at = text.find(needle); at != std::string::npos; at = text.find(needle, from)) {
        out.append(text, from, at - from);
        out += repl;
        from = at + needle.size();
        if (!all) break;
    }
    out.append(text, from, std::string::npos);
    if (crlf) {
        std::string o;
        for (char ch : out) {
            if (ch == '\n') o += '\r';
            o += ch;
        }
        out = std::move(o);
    }
    if (out.size() > 2 * 1024 * 1024) return {false, "The file would be over 2 MB."};
    back_up(*p);
    write_file_atomic(*p, out);
    return {true, "Edited " + path_text(p->lexically_relative(root)) + " (" + std::to_string(all ? count : 1) +
                      " change" + (all && count != 1 ? "s" : "") + "). The old copy is in .aether-undo."};
}

namespace {
bool glob_match(const std::string& pat, const std::string& s, size_t pi = 0, size_t si = 0) {
    while (pi < pat.size()) {
        if (pat[pi] == '*') {
            for (size_t k = si; k <= s.size(); ++k)
                if (glob_match(pat, s, pi + 1, k)) return true;
            return false;
        }
        if (si >= s.size()) return false;
        if (pat[pi] != '?' && std::tolower(static_cast<unsigned char>(pat[pi])) != std::tolower(static_cast<unsigned char>(s[si]))) return false;
        ++pi;
        ++si;
    }
    return si == s.size();
}
}  // namespace

ToolResult ToolBox::run_search_files(const Json& args) {
    std::string error;
    fs::path root = work_folder();
    std::error_code ec;
    fs::create_directories(root, ec);
    std::string query = trim(args.get_str("query"));
    if (query.empty() || utf8_count(query) > 200) return {false, "Give words to look for (1 to 200 characters)."};
    auto base = path_inside(root, args.get_str("path"), error);
    if (!base) return {false, error};
    if (!fs::is_directory(*base, ec)) return {false, "There is no folder \"" + args.get_str("path") + "\" in the work folder."};
    const std::string glob = trim(args.get_str("glob"));
    auto lower = [](std::string s) {
        for (char& ch : s) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
        return s;
    };
    const std::string needle = lower(query);
    std::string out;
    int matches = 0, files = 0;
    bool truncated = false;
    for (fs::recursive_directory_iterator it(*base, fs::directory_options::skip_permission_denied, ec), end;
         !ec && it != end; it.increment(ec)) {
        const std::string fname = path_text(it->path().filename());
        if (it->is_directory(ec)) {
            if (fname == ".aether-undo" || fname == ".git" || fname == "node_modules") it.disable_recursion_pending();
            continue;
        }
        if (!it->is_regular_file(ec)) continue;
        if (!glob.empty() && !glob_match(glob, fname)) continue;
        if (++files > 5000) {
            truncated = true;
            break;
        }
        if (it->file_size(ec) > 1024 * 1024) continue;
        std::string data;
        if (!read_file(it->path(), data) || data.find('\0') != std::string::npos) continue;
        int line_no = 0;
        size_t pos = 0;
        while (pos <= data.size()) {
            size_t nl = data.find('\n', pos);
            if (nl == std::string::npos) nl = data.size();
            std::string line = data.substr(pos, nl - pos);
            ++line_no;
            if (lower(line).find(needle) != std::string::npos) {
                out += path_text(it->path().lexically_relative(root)) + ":" + std::to_string(line_no) + ": " +
                       utf8_prefix(trim(line), 160) + "\n";
                if (++matches >= 100) {
                    truncated = true;
                    break;
                }
            }
            pos = nl + 1;
        }
        if (matches >= 100) break;
    }
    if (matches == 0) return {true, "No matches for \"" + query + "\" in " + std::to_string(std::min(files, 5000)) + " files."};
    if (truncated) out += "[more matches were left out; narrow the search]\n";
    return {true, rtrim(out)};
}

}  // namespace aether
