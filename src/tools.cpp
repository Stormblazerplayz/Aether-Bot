#include "tools.h"
#include "whats_new.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <ctime>
#include <stdexcept>

#include "config.h"
#include "messages.h"
#include "permissions.h"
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
    t.push_back({"whats_new", "What's new", "What changed in this Aether update (Aether explains it in its own words).",
                 "Get the list of changes in the Aether build that is running and in earlier builds. Use it whenever the "
                 "person asks what is new, what changed, or what an update did. Then explain it in your OWN words: short, "
                 "plain, grouped by what matters to them, with one or two things to try. Never paste the list and never "
                 "invent changes that are not in it. If they ask about something it does not mention, say it is not in "
                 "the change list.",
                 obj_schema({{"builds", prop("integer", "How many builds to read, newest first (default 1, at most 5)")}}, {}),
                 false});
    t.push_back({"notify", "Windows notifications", "Pop up a Windows notification (a toast in the corner of the screen).",
                 "Send a Windows notification, a small toast in the corner of the screen. Use it when the person asked "
                 "to be told something, or when a background job finishes or needs them and they may not be looking "
                 "at this window. A short title and one or two sentences. Never spam: one every few seconds at most.",
                 obj_schema({{"title", prop("string", "A short title (optional)")},
                             {"text", prop("string", "What to tell the person, one or two sentences")}},
                            {"text"}),
                 false});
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
    t.push_back({"threads", "Threads", "Start background threads, switch their model, message them and delete them.",
                 "Manage Aether's own background threads. action list; create (give goal and model); model (give id and "
                 "model); message (give id and text: it goes quietly to the thread); delete (give id: the thread is "
                 "kept in an archive, and the user is asked first unless they allowed it). If a result says the user "
                 "was asked, do not repeat the request; say it is waiting for their answer.",
                 obj_schema({{"action", enum_prop({"list", "create", "model", "message", "delete"}, "What to do")},
                             {"id", prop("string", "The thread's id, such as t1")},
                             {"goal", prop("string", "For create: what the thread should work on")},
                             {"model", prop("string", "For create or model: the model id")},
                             {"text", prop("string", "For message: the words")}},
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
    t.push_back({"write_file", "Write files", "Create and change files in the work folder.",
                 "Create or overwrite a text file in the work folder, or add to its end with append true. Folders "
                 "are made as needed.",
                 obj_schema({{"path", prop("string", "The file, relative to the work folder")},
                             {"content", prop("string", "The text to write")},
                             {"append", prop("boolean", "Add to the end instead of replacing the file")}},
                            {"path", "content"}),
                 true});
    t.push_back({"run_command", "Run commands", "Run commands on this PC (cmd.exe, in the work folder, no window).",
                 "Run one command in Windows cmd.exe, in the work folder, and read what it prints. Use it to build, "
                 "test or run code. It has no window and cannot ask questions; it is stopped after timeout_s "
                 "seconds (default 60, at most 600). A command that installs software or changes a security setting "
                 "is not run until the person has said yes; then pass confirmed as true.",
                 obj_schema({{"command", prop("string", "The command line")},
                             {"timeout_s", prop("integer", "Seconds before it is stopped")},
                             {"confirmed", prop("boolean", "True only after the person has said yes to a command that installs software or changes a security setting")}},
                            {"command"}),
                 true});
    t.push_back({"send_file", "Send files and media", "Show pictures, GIFs, sounds, videos and files from the work folder in the chat.",
                 "Send a file from the work folder into the chat: a picture or GIF (up to 5 MB), a sound, a video, or any "
                 "other file such as a PDF or text file (up to 25 MB). The result gives one line of the form "
                 "![name](/api/...): put that line, exactly as given, in your reply where the file should appear. "
                 "Pictures can be clicked to pin comments on exact spots; sounds and videos play in the chat; other "
                 "files show as a download card. Never put any other address in that form.",
                 obj_schema({{"path", prop("string", "The file, relative to the work folder")},
                             {"name", prop("string", "For a sound: a short name to keep it under in the sound library")},
                             {"tags", prop("string", "For a sound: comma-separated tags, such as \"laser, scifi, short\"")},
                             {"description", prop("string", "For a sound: one line saying what it sounds like")}},
                            {"path"}),
                 false});
    t.push_back({"sound_search", "Sound library", "Find sounds Aether kept before, to reuse them.",
                 "Search the sound library: every sound you made or were given is kept there with a name, tags and a "
                 "description (it also holds all Brawl Bots and Farside sounds and Aether's own interface sounds). Look "
                 "here BEFORE making a new sound, and reuse a fitting one. Each hit shows an id; give the id to "
                 "sound_send to play it in the chat. An empty query lists the newest sounds. Words must all match.",
                 obj_schema({{"query", prop("string", "Words to look for, such as \"explosion\" or \"laser\"")},
                             {"source", prop("string", "Only this source, such as \"Brawl Bots\" or \"Farside\"")},
                             {"limit", prop("integer", "How many hits (default 10, at most 40)")},
                             {"offset", prop("integer", "Skip this many hits, to page through more (default 0)")}},
                            {}),
                 false});
    t.push_back({"corrections", "Corrections",
                 "Keep the person's corrections as rules that every answer checks.",
                 "The person's corrections of Aether. Each one is kept as a rule, and every answer checks the rules before "
                 "it is sent. action list (shows them); add (give view: where it happened, problem: what was wrong, rule: "
                 "what to do from now on); fix (give id and note: what you changed). Only the person can mark a correction "
                 "verified, by attaching a picture in the Corrections window, so never say that one is verified.",
                 obj_schema({{"action", enum_prop({"list", "add", "fix"}, "What to do")},
                             {"view", prop("string", "For add: where it happened, the exact screen or part")},
                             {"problem", prop("string", "For add: what was wrong")},
                             {"rule", prop("string", "For add: the rule to follow from now on")},
                             {"id", prop("string", "For fix: the correction's id, such as C3")},
                             {"note", prop("string", "For fix: what you changed")}},
                            {"action"}),
                 false});
    t.push_back({"sound_send", "Play a library sound", "Put a sound from the library into the chat.",
                 "Send a sound from the sound library into the chat by its id (from sound_search). The result gives one "
                 "line of the form ![name](/api/media/...): put it, exactly as given, in your reply.",
                 obj_schema({{"id", prop("string", "The sound's id from sound_search")}}, {"id"}), false});
    t.push_back({"sound_save", "Save a sound", "Add a sound from the work folder to the sound library.",
                 "Add a sound file from the work folder (wav, mp3, ogg, flac, m4a, aac, opus) to the sound library with a "
                 "name, tags and a description, so it can be found and reused later. Sounds you send with send_file are "
                 "saved automatically; use this for a sound you made but did not send.",
                 obj_schema({{"path", prop("string", "The sound file, relative to the work folder")},
                             {"name", prop("string", "A short name")},
                             {"tags", prop("string", "Comma-separated tags")},
                             {"description", prop("string", "One line saying what it sounds like")}},
                            {"path", "name"}),
                 false});
    t.push_back({"zoom_join", "Join Zoom meetings", "Open a Zoom invitation link in the Zoom app on this PC, as the person who is signed in there.",
                 "Join a Zoom meeting from its invitation link by opening it in the Zoom app on this PC. It joins as the "
                 "person signed in to Zoom, not as a separate bot. Only use it when the user asks you to join a meeting "
                 "and gives the link.",
                 obj_schema({{"link", prop("string", "The invitation link, such as https://zoom.us/j/123456789?pwd=abc")}},
                            {"link"}),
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

std::optional<std::string> zoom_join_url(const std::string& raw, std::string& error) {
    const std::string link = trim(raw);
    const char* bad = "That is not a Zoom meeting link. It looks like https://zoom.us/j/123456789?pwd=...";
    size_t scheme = link.find("://");
    if (link.size() > 600 || scheme == std::string::npos || (link.compare(0, scheme, "https") != 0)) {
        error = bad;
        return std::nullopt;
    }
    size_t host_end = link.find_first_of("/?#", scheme + 3);
    std::string host = link.substr(scheme + 3, host_end == std::string::npos ? std::string::npos : host_end - scheme - 3);
    for (char& c : host) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    auto ends = [&](const std::string& tail) { return host.size() >= tail.size() && host.compare(host.size() - tail.size(), tail.size(), tail) == 0; };
    bool zoom_host = host == "zoom.us" || ends(".zoom.us") || host == "zoomgov.com" || ends(".zoomgov.com");
    for (unsigned char c : host)
        if (!(std::isalnum(c) || c == '.' || c == '-')) zoom_host = false;  // no user@, no port, no odd characters
    if (!zoom_host || host_end == std::string::npos || link[host_end] != '/') {
        error = bad;
        return std::nullopt;
    }
    std::string rest = link.substr(host_end + 1);
    std::string query;
    size_t q = rest.find_first_of("?#");
    if (q != std::string::npos) {
        if (rest[q] == '?') query = rest.substr(q + 1, rest.find('#', q) == std::string::npos ? std::string::npos : rest.find('#', q) - q - 1);
        rest = rest.substr(0, q);
    }
    // /j/<id>  (also /wc/join/<id> and /s/<id>)
    std::string id;
    size_t last = rest.find_last_of('/');
    std::string tail = last == std::string::npos ? rest : rest.substr(last + 1);
    std::string head = last == std::string::npos ? "" : rest.substr(0, last);
    if (head == "j" || head == "wc/join" || head == "s") id = tail;
    if (id.size() < 9 || id.size() > 11 || id.find_first_not_of("0123456789") != std::string::npos) {
        error = bad;
        return std::nullopt;
    }
    std::string pwd;
    for (size_t pos = 0; pos <= query.size();) {
        size_t amp = query.find('&', pos);
        std::string pair = query.substr(pos, amp == std::string::npos ? std::string::npos : amp - pos);
        if (pair.rfind("pwd=", 0) == 0) pwd = pair.substr(4);
        if (amp == std::string::npos) break;
        pos = amp + 1;
    }
    for (unsigned char c : pwd)
        if (!(std::isalnum(c) || c == '.' || c == '-' || c == '_')) {
            error = "That link's password has odd characters. Open the invitation in Zoom yourself.";
            return std::nullopt;
        }
    return "zoommtg://" + host + "/join?action=join&confno=" + id + (pwd.empty() ? "" : "&pwd=" + pwd);
}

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
        // Files from before every tool was on by default (no "v": 2) keep an old "off" for nothing: they start all on.
        if (j.at("v").integer(0) >= 2 && j.at("on").is_object()) on_ = j.at("on");
        folder_ = j.get_str("workFolder");
    }
}

void ToolBox::save_locked() const {
    Json j = Json::object();
    j.set("v", Json(static_cast<long long>(2)));
    j.set("on", on_);
    j.set("workFolder", folder_);
    write_file_atomic(dir_ / "tools.json", j.dump());
}

bool ToolBox::enabled(const std::string& name) const {
    const ToolSpec* spec = find_tool_spec(name);
    if (!spec) return false;
    std::lock_guard<std::mutex> guard(lock_);
    load_locked();
    const Json& v = on_.at(name);
    // Every tool is on until the person switches it off, except the one that opens another program.
    return v.is_bool() ? v.boolean(false) : name != "zoom_join";
}

std::vector<ToolSpec> ToolBox::enabled_tools() const {
    std::vector<ToolSpec> out;
    for (const ToolSpec& t : all_tools())
        if (enabled(t.name)) out.push_back(t);
    if (extra_) {
        for (ToolSpec& t : extra_->list()) out.push_back(std::move(t));
    }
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
        on_ = next_on;
        folder_ = next_folder;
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
    if (name == "whats_new") return "Read what is new in this update";
    if (name == "notify") return "Sent a Windows notification";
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
    if (name == "threads") {
        std::string act = a.get_str("action");
        if (act == "create") return "Started a thread: " + q(a.get_str("goal"));
        if (act == "model") return "Switched the model of thread " + q(a.get_str("id"));
        if (act == "message") return "Messaged thread " + q(a.get_str("id"));
        if (act == "delete") return "Asked to delete thread " + q(a.get_str("id"));
        return "Looked at the threads";
    }
    if (name == "corrections") {
        const std::string act = a.get_str("action");
        if (act == "add") return "Logged a correction";
        if (act == "fix") return "Marked correction " + q(a.get_str("id")) + " fixed";
        return "Looked at the corrections";
    }
    if (name == "list_files") return "Listed the files the files in " + q(a.get_str("path").empty() ? "the work folder" : a.get_str("path"));
    if (name == "read_file") return "Read the file " + q(a.get_str("path"));
    if (name == "write_file") return (a.at("append").boolean(false) ? "Added to " : "Wrote ") + q(a.get_str("path"));
    if (name == "run_command") return "Ran " + q(a.get_str("command"));
    if (name == "zoom_join") return "Opened a Zoom meeting";
    if (name == "send_file") return "Sent " + q(a.get_str("path"));
    if (name == "sound_search") return a.get_str("query").empty() ? "Looked through the sound library" : "Searched the sound library for " + q(a.get_str("query"));
    if (name == "sound_send") return "Played a sound from the library";
    if (name == "sound_save") return "Saved a sound to the library: " + q(a.get_str("name"));
    if (name.rfind("mcp__", 0) == 0) {
        // mcp__<connector>__<tool>
        size_t cut = name.find("__", 5);
        if (cut != std::string::npos) return "Used " + name.substr(cut + 2) + " from " + name.substr(5, cut - 5);
    }
    return "Used the " + name + " tool";
}

ToolResult ToolBox::run(const std::string& name, const Json& args) {
    if (name.rfind("mcp__", 0) == 0) {
        // A connector's tool: the hub checks the connector is on, the tool is not blocked, and asks the person if needed.
        if (!extra_) return {false, "Connectors are not available here."};
        if (!args.is_object()) return {false, "The arguments must be a JSON object."};
        try {
            ToolResult r = extra_->call(name, args);
            r.text = clip_result(r.text, kMaxResultChars);
            return r;
        } catch (const std::exception&) {
            return {false, "That connector tool failed on this PC."};
        }
    }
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
        } else if (name == "whats_new") {
            r = run_whats_new(args);
        } else if (name == "notify") {
            r = run_notify(args);
        } else if (name == "notes") {
            r = run_notes(args);
        } else if (name == "todo") {
            r = run_todo(args);
        } else if (name == "threads") {
            r = agent_ ? agent_(args) : ToolResult{false, "Threads are not available here."};
        } else if (name == "corrections") {
            r = corrections_ ? corrections_(args) : ToolResult{false, "Corrections are not available here."};
        } else if (name == "list_files") {
            r = run_list_files(args);
        } else if (name == "read_file") {
            r = run_read_file(args);
        } else if (name == "write_file") {
            r = run_write_file(args);
        } else if (name == "send_file") {
            r = run_send_file(args);
        } else if (name == "sound_search") {
            r = run_sound_search(args);
        } else if (name == "sound_send") {
            r = run_sound_send(args);
        } else if (name == "sound_save") {
            r = run_sound_save(args);
        } else if (name == "zoom_join") {
            auto url = zoom_join_url(args.get_str("link"), error);
            if (!url) return {false, error};
            r = open_ && open_(*url, error) ? ToolResult{true, "Zoom was asked to join the meeting. The person may need to press Join or allow the microphone in the Zoom window."}
                                           : ToolResult{false, "Zoom could not be opened: " + error};
        } else if (name == "run_command") {
            std::string command = trim(args.get_str("command"));
            if (command.empty() || command.size() > 4000) return {false, "Give a command of 1 to 4000 characters."};
            // An install or a security change waits for the person's yes: the model passes confirmed only after it.
            if (std::string refusal = permissions::command_refusal(command, args.at("confirmed").boolean(false)); !refusal.empty())
                return {false, refusal};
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

namespace {

std::string xml_escape(const std::string& text) {
    std::string out;
    for (char c : text) {
        if (c == '&') out += "&amp;";
        else if (c == '<') out += "&lt;";
        else if (c == '>') out += "&gt;";
        else if (c == '"') out += "&quot;";
        else if (c == '\'') out += "&apos;";
        else out += c;
    }
    return out;
}

std::string base64(const std::string& bytes) {
    static const char* kChars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    size_t i = 0;
    while (i + 2 < bytes.size()) {
        unsigned v = (static_cast<unsigned char>(bytes[i]) << 16) | (static_cast<unsigned char>(bytes[i + 1]) << 8) |
                     static_cast<unsigned char>(bytes[i + 2]);
        out += kChars[(v >> 18) & 63]; out += kChars[(v >> 12) & 63]; out += kChars[(v >> 6) & 63]; out += kChars[v & 63];
        i += 3;
    }
    if (i + 1 == bytes.size()) {
        unsigned v = static_cast<unsigned char>(bytes[i]) << 16;
        out += kChars[(v >> 18) & 63]; out += kChars[(v >> 12) & 63]; out += "==";
    } else if (i + 2 == bytes.size()) {
        unsigned v = (static_cast<unsigned char>(bytes[i]) << 16) | (static_cast<unsigned char>(bytes[i + 1]) << 8);
        out += kChars[(v >> 18) & 63]; out += kChars[(v >> 12) & 63]; out += kChars[(v >> 6) & 63]; out += '=';
    }
    return out;
}

// PowerShell takes -EncodedCommand as base64 of UTF-16LE, so no quoting of the person's words can break it.
std::string utf16le(const std::string& utf8) {
    std::string out;
    for (size_t i = 0; i < utf8.size();) {
        unsigned char c = static_cast<unsigned char>(utf8[i]);
        unsigned cp = c;
        size_t n = 1;
        if (c >= 0xF0 && i + 3 < utf8.size()) { cp = ((c & 7) << 18) | ((utf8[i + 1] & 63) << 12) | ((utf8[i + 2] & 63) << 6) | (utf8[i + 3] & 63); n = 4; }
        else if (c >= 0xE0 && i + 2 < utf8.size()) { cp = ((c & 15) << 12) | ((utf8[i + 1] & 63) << 6) | (utf8[i + 2] & 63); n = 3; }
        else if (c >= 0xC0 && i + 1 < utf8.size()) { cp = ((c & 31) << 6) | (utf8[i + 1] & 63); n = 2; }
        i += n;
        if (cp >= 0x10000) {
            cp -= 0x10000;
            unsigned hi = 0xD800 + (cp >> 10), lo = 0xDC00 + (cp & 0x3FF);
            out += static_cast<char>(hi & 255); out += static_cast<char>(hi >> 8);
            out += static_cast<char>(lo & 255); out += static_cast<char>(lo >> 8);
        } else {
            out += static_cast<char>(cp & 255); out += static_cast<char>(cp >> 8);
        }
    }
    return out;
}

}  // namespace

ToolResult ToolBox::run_notify(const Json& args) {
    std::string text = trim(args.get_str("text"));
    std::string title = trim(args.get_str("title"));
    if (text.empty()) return {false, "The notification has no text."};
    text = utf8_prefix(text, 220);
    title = utf8_prefix(title.empty() ? std::string("Aether") : title, 60);
    if (!command_) return {false, "Notifications are not available here."};
    const auto now = std::chrono::steady_clock::now();
    if (last_notify_.time_since_epoch().count() != 0 && now - last_notify_ < std::chrono::seconds(4))
        return {false, "Too many notifications at once. Wait a few seconds."};
    last_notify_ = now;
    // A toast through Windows' own notification classes, shown under PowerShell's app name (no setup needed).
    const std::string script =
        "$ErrorActionPreference='Stop';"
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null;"
        "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime] | Out-Null;"
        "$x=New-Object Windows.Data.Xml.Dom.XmlDocument;"
        "$x.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>" + xml_escape(title) + "</text><text>" +
        xml_escape(text) + "</text></binding></visual></toast>'.Replace('&apos;',[string][char]39));"
        "$t=New-Object Windows.UI.Notifications.ToastNotification $x;"
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($t)";
    std::string error;
    const std::string command =
        "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand " + base64(utf16le(script));
    fs::path folder = work_folder();
    std::error_code ec;
    fs::create_directories(folder, ec);
    auto out = command_(command, folder, 20, error);
    if (!out) return {false, "The notification could not be sent: " + error};
    if (out->find("Exception") != std::string::npos || out->find("rror") != std::string::npos)
        return {false, "Windows did not show the notification: " + utf8_prefix(*out, 200)};
    return {true, "The notification was shown."};
}

ToolResult ToolBox::run_whats_new(const Json& args) const {
    long long want = args.at("builds").is_number() ? args.at("builds").integer(1) : 1;
    if (want < 1) want = 1;
    if (want > 5) want = 5;
    const std::string all = whats_new::kChanges;
    // Entries are separated by a blank line; they are stored newest first.
    std::string out = std::string("The running build is ") + whats_new::kBuild + ". Changes, newest first:\n\n";
    size_t pos = 0;
    for (long long i = 0; i < want && pos < all.size(); ++i) {
        size_t end = all.find("\n\n", pos);
        out += all.substr(pos, end == std::string::npos ? std::string::npos : end - pos);
        out += "\n\n";
        if (end == std::string::npos) break;
        pos = end + 2;
    }
    return {true, out};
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

std::optional<MediaInfo> media_info(const std::string& raw_ext) {
    std::string ext;
    for (unsigned char c : raw_ext) ext += static_cast<char>(std::tolower(c));
    static const std::pair<const char*, const char*> pictures[] = {
        {"png", "image/png"}, {"jpg", "image/jpeg"}, {"jpeg", "image/jpeg"}, {"gif", "image/gif"}, {"webp", "image/webp"}};
    static const std::pair<const char*, const char*> audio[] = {
        {"mp3", "audio/mpeg"}, {"wav", "audio/wav"}, {"ogg", "audio/ogg"}, {"oga", "audio/ogg"}, {"opus", "audio/ogg"},
        {"m4a", "audio/mp4"}, {"aac", "audio/aac"}, {"flac", "audio/flac"}};
    static const std::pair<const char*, const char*> video[] = {
        {"mp4", "video/mp4"}, {"m4v", "video/mp4"}, {"webm", "video/webm"}, {"ogv", "video/ogg"}, {"mov", "video/quicktime"}};
    // Programs and scripts Windows would run, and pages a browser would run: never sent.
    static const char* const never[] = {"exe", "bat", "cmd", "com", "scr", "msi", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf",
                                        "hta", "lnk", "dll", "jar", "reg", "html", "htm", "svg", "xhtml", "url", "cpl", "inf", "pif"};
    if (ext.empty() || ext.size() > 8) return std::nullopt;
    for (unsigned char c : ext)
        if (!std::isalnum(c)) return std::nullopt;
    for (const char* n : never)
        if (ext == n) return std::nullopt;
    for (const auto& e : pictures) if (ext == e.first) return MediaInfo{"picture", e.second};
    for (const auto& e : audio) if (ext == e.first) return MediaInfo{"audio", e.second};
    for (const auto& e : video) if (ext == e.first) return MediaInfo{"video", e.second};
    return MediaInfo{"file", "application/octet-stream"};
}

static std::vector<std::string> split_tags(const std::string& text) {
    std::vector<std::string> out;
    std::string cur;
    for (char c : text) {
        if (c == ',' || c == ';' || c == '\n') { if (!trim(cur).empty()) out.push_back(trim(cur)); cur.clear(); }
        else cur += c;
    }
    if (!trim(cur).empty()) out.push_back(trim(cur));
    return out;
}

static std::string sound_line(const SoundInfo& s) {
    std::string tags;
    for (const auto& t : s.tags) tags += (tags.empty() ? "" : ", ") + t;
    char len[32] = "";
    if (s.seconds > 0) std::snprintf(len, sizeof len, ", %.1f s", s.seconds);
    return "- " + s.name + " [" + s.source + len + "] id " + s.id + (tags.empty() ? "" : " | tags: " + tags) +
           (s.description.empty() ? "" : " | " + s.description);
}

ToolResult ToolBox::run_sound_search(const Json& args) {
    if (!sounds_) return {false, "The sound library is not available here."};
    long long limit = std::clamp<long long>(args.at("limit").integer(10), 1, 40);
    long long offset = std::max<long long>(args.at("offset").integer(0), 0);
    // Ask for everything that matches so the total is real, then page through it.
    auto all = sounds_->search(args.get_str("query"), args.get_str("source"), static_cast<size_t>(1000000));
    if (all.empty()) return {true, "No sounds match" + std::string(trim(args.get_str("query")).empty() ? "" : " that") +
                                       ". The library holds " + std::to_string(sounds_->count()) + " sounds; try fewer or different words."};
    if (static_cast<size_t>(offset) >= all.size())
        return {true, "Only " + std::to_string(all.size()) + " sounds match; offset " + std::to_string(offset) + " is past the end."};
    const size_t from = static_cast<size_t>(offset);
    const size_t to = std::min(all.size(), from + static_cast<size_t>(limit));
    std::string out = std::to_string(all.size()) + " sound" + (all.size() == 1 ? "" : "s") + " match (the library holds " +
                      std::to_string(sounds_->count()) + "); showing " + std::to_string(from + 1) + " to " + std::to_string(to) +
                      (to < all.size() ? ". Use offset " + std::to_string(to) + " for the next page" : "") +
                      ". Use sound_send with an id to play one:\n";
    for (size_t i = from; i < to; ++i) out += sound_line(all[i]) + "\n";
    return {true, out};
}

ToolResult ToolBox::run_sound_send(const Json& args) {
    if (!sounds_) return {false, "The sound library is not available here."};
    if (!send_file_) return {false, "Sending files is not available here."};
    const std::string id = trim(args.get_str("id"));
    if (!is_hex_id(id)) return {false, "That is not a sound id. Use an id from sound_search."};
    SoundInfo info;
    auto bytes = sounds_->read(id, &info);
    if (!bytes) return {false, "There is no sound with that id in the library."};
    std::string error;
    auto address = send_file_(*bytes, info.ext, false, error);
    if (!address) return {false, "The sound could not be sent: " + error};
    std::string clean;
    for (char c : info.name) clean += (c == '[' || c == ']' || c == '(' || c == ')' || c == '\n' || c == '\r') ? ' ' : c;
    return {true, "The sound is ready. Put this line in your reply, exactly as it is, where it should appear:\n![" + clean + "](" + *address + ")"};
}

ToolResult ToolBox::run_sound_save(const Json& args) {
    if (!sounds_) return {false, "The sound library is not available here."};
    std::string error;
    auto p = path_inside(work_folder(), args.get_str("path"), error);
    if (!p) return {false, error};
    std::error_code ec;
    if (!fs::is_regular_file(*p, ec)) return {false, "There is no file \"" + args.get_str("path") + "\" in the work folder."};
    std::string ext = p->extension().string();
    if (!ext.empty()) ext.erase(0, 1);
    for (char& c : ext) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    if (!SoundLibrary::audio_ext(ext)) return {false, "That is not a sound file (wav, mp3, ogg, flac, m4a, aac or opus)."};
    if (fs::file_size(*p, ec) > SoundLibrary::kMaxBytes) return {false, "Sounds must be 25 MB or smaller."};
    std::string bytes;
    if (!read_file(*p, bytes)) return {false, "That file could not be read."};
    bool added = false;
    auto saved = sounds_->add(bytes, ext, args.get_str("name"), split_tags(args.get_str("tags")), args.get_str("description"),
                              "Made by Aether", error, &added);
    if (!saved) return {false, "The sound could not be saved: " + error};
    return {true, std::string(added ? "Saved" : "That exact sound was already in the library; kept its entry") + ": " + sound_line(*saved)};
}

ToolResult ToolBox::run_send_file(const Json& args) {
    std::string error;
    auto p = path_inside(work_folder(), args.get_str("path"), error);
    if (!p) return {false, error};
    std::error_code ec;
    if (!fs::is_regular_file(*p, ec)) return {false, "There is no file \"" + args.get_str("path") + "\" in the work folder."};
    std::string ext = p->extension().string();
    if (!ext.empty()) ext.erase(0, 1);
    auto info = media_info(ext);
    if (!info) return {false, "Files of that kind (programs, scripts, web pages) cannot be sent."};
    const bool picture = info->kind == "picture";
    const size_t limit = picture ? config::kMaxImageBytes : 25u * 1024 * 1024;
    if (fs::file_size(*p, ec) > limit) return {false, picture ? "Pictures must be 5 MB or smaller." : "Files must be 25 MB or smaller."};
    std::string bytes;
    if (!read_file(*p, bytes)) return {false, "That file could not be read."};
    if (picture) {
        const char* kind = sniff_image(bytes);
        if (!kind) return {false, "That is not really a PNG, JPEG, GIF or WEBP picture."};
        ext = kind;  // what is inside, not what the name says
    }
    for (char& c : ext) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    if (!send_file_) return {false, "Sending files is not available here."};
    auto address = send_file_(bytes, ext, picture, error);
    if (!address) return {false, "The file could not be saved: " + error};
    std::string name = args.get_str("path");
    size_t cut = name.find_last_of("/\\");
    if (cut != std::string::npos) name = name.substr(cut + 1);
    std::string clean;
    for (char c : name) clean += (c == '[' || c == ']' || c == '(' || c == ')' || c == '\n' || c == '\r') ? ' ' : c;
    std::string kept;
    if (info->kind == "audio" && sounds_ && SoundLibrary::audio_ext(ext)) {
        // Every sound Aether makes goes into the library, so it can be found and reused later.
        std::string stem = p->stem().string();
        for (char& c : stem) if (c == '_' || c == '-') c = ' ';
        std::string title = trim(args.get_str("name"));
        std::string err2;
        auto saved = sounds_->add(bytes, ext, title.empty() ? stem : title, split_tags(args.get_str("tags")),
                                  args.get_str("description"), "Made by Aether", err2);
        if (saved) kept = " It is also kept in the sound library as \"" + saved->name + "\" (id " + saved->id + ").";
    }
    return {true, "The " + info->kind + " is ready. Put this line in your reply, exactly as it is, where it should appear:\n![" + clean + "](" + *address + ")" + kept};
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
    write_file_atomic(*p, data);
    return {true, std::string(append ? "Added to " : "Wrote ") + path_text(p->lexically_relative(root)) + " (" +
                      std::to_string(data.size()) + " bytes)."};
}

}  // namespace aether
