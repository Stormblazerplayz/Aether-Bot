#include "notes_server.h"

#include <algorithm>
#include <chrono>
#include <ctime>

#include "util.h"

namespace aether::mcp {
namespace fs = std::filesystem;

namespace {

constexpr size_t kMaxNoteBytes = 400 * 1024;   // the biggest note that is read, created or grown
constexpr size_t kReadChars = 20000;            // what one read_note hands back
constexpr size_t kMaxScan = 20000;              // notes looked at in one search or listing
constexpr size_t kSearchBytes = 600 * 1024;     // how much of one note a search reads

std::string to_text(const fs::path& p) {
#ifdef _WIN32
    return narrow(p.wstring());
#else
    return p.string();
#endif
}

fs::path from_text(const std::string& s) {
#ifdef _WIN32
    return fs::path(widen(s));
#else
    return fs::path(s);
#endif
}

std::string lower_ascii(std::string s) {
    for (char& c : s)
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    return s;
}

bool ends_with_md(const std::string& s) {
    return s.size() > 3 && lower_ascii(s.substr(s.size() - 3)) == ".md";
}

// A folder or file the vault keeps for itself (.git, .obsidian, .trash, anything hidden).
bool hidden_name(const std::string& name) { return !name.empty() && name[0] == '.'; }

std::string slash(std::string s) {
    for (char& c : s)
        if (c == '\\') c = '/';
    return s;
}

ToolResult fail(const std::string& text) { return {false, text}; }

Json tool_def(const char* name, const char* description, Json properties, std::vector<std::string> required, bool read_only) {
    Json t = Json::object();
    t.set("name", name);
    t.set("description", description);
    Json schema = Json::object();
    schema.set("type", "object");
    schema.set("properties", std::move(properties));
    Json req = Json::array();
    for (const std::string& r : required) req.push(r);
    schema.set("required", req);
    t.set("inputSchema", schema);
    Json ann = Json::object();
    ann.set("readOnlyHint", read_only);
    t.set("annotations", ann);
    return t;
}

Json str_prop(const char* about) {
    Json p = Json::object();
    p.set("type", "string");
    p.set("description", about);
    return p;
}

Json int_prop(const char* about) {
    Json p = Json::object();
    p.set("type", "integer");
    p.set("description", about);
    return p;
}

class NotesTransport : public Transport {
public:
    NotesTransport(fs::path vault, fs::path backup) : vault_(std::move(vault)), backup_(std::move(backup)) {}

    std::optional<Json> request(const Json& message, int, std::string& error) override {
        if (closed_) {
            error = "The notes connector is closed.";
            return std::nullopt;
        }
        const std::string method = message.get_str("method");
        Json reply = Json::object();
        reply.set("jsonrpc", "2.0");
        reply.set("id", message.at("id"));
        if (method == "initialize") {
            Json result = Json::object();
            result.set("protocolVersion", message.at("params").get_str("protocolVersion", "2025-06-18"));
            Json caps = Json::object();
            caps.set("tools", Json::object());
            result.set("capabilities", caps);
            Json info = Json::object();
            info.set("name", "Coreshell notes");
            info.set("version", "1.0");
            result.set("serverInfo", info);
            reply.set("result", result);
        } else if (method == "ping") {
            reply.set("result", Json::object());
        } else if (method == "tools/list") {
            Json result = Json::object();
            result.set("tools", tools());
            reply.set("result", result);
        } else if (method == "tools/call") {
            const Json& params = message.at("params");
            ToolResult r = run(params.get_str("name"), params.at("arguments"));
            Json result = Json::object();
            Json content = Json::array();
            Json part = Json::object();
            part.set("type", "text");
            part.set("text", r.text);
            content.push(part);
            result.set("content", content);
            result.set("isError", !r.ok);
            reply.set("result", result);
        } else {
            Json err = Json::object();
            err.set("code", -32601);
            err.set("message", "Method not found: " + method);
            reply.set("error", err);
        }
        return reply;
    }
    bool notify(const Json&, std::string&) override { return true; }
    void close() override { closed_ = true; }

private:
    static Json tools() {
        Json list = Json::array();
        {
            Json p = Json::object();
            p.set("query", str_prop("Words to look for, in the title, the folder or the text of a note."));
            p.set("limit", int_prop("How many results, 1 to 30 (default 10)."));
            list.push(tool_def("search_notes", "Search Storm's Coreshell notes. Returns the best matching notes with the line that matched.", p, {"query"}, true));
        }
        {
            Json p = Json::object();
            p.set("path", str_prop("The note, such as Projects/Aether or Projects/Aether.md."));
            list.push(tool_def("read_note", "Read one Coreshell note in full.", p, {"path"}, true));
        }
        {
            Json p = Json::object();
            p.set("folder", str_prop("A folder inside the vault, such as Projects. Leave out for the top."));
            list.push(tool_def("list_notes", "List the notes and folders in one Coreshell folder.", p, {}, true));
        }
        {
            Json p = Json::object();
            p.set("path", str_prop("Where the new note goes, such as Ideas/Dev Days.md. It must not exist yet."));
            p.set("content", str_prop("The Markdown text of the note."));
            list.push(tool_def("create_note", "Create a new note in the Coreshell vault. Asks first.", p, {"path", "content"}, false));
        }
        {
            Json p = Json::object();
            p.set("path", str_prop("The note to change."));
            p.set("find", str_prop("Text that is in the note exactly once."));
            p.set("replace", str_prop("What to put there instead."));
            list.push(tool_def("edit_note", "Change one piece of a Coreshell note: the text in find is replaced by replace. A copy of the note is kept. Asks first.", p, {"path", "find", "replace"}, false));
        }
        {
            Json p = Json::object();
            p.set("path", str_prop("The note to add to."));
            p.set("text", str_prop("Markdown to add at the end."));
            list.push(tool_def("append_to_note", "Add text to the end of a Coreshell note. A copy of the note is kept. Asks first.", p, {"path", "text"}, false));
        }
        return list;
    }

    ToolResult run(const std::string& name, const Json& args) {
        if (name == "search_notes") return search(args);
        if (name == "read_note") return read(args);
        if (name == "list_notes") return list(args);
        if (name == "create_note") return create(args);
        if (name == "edit_note") return edit(args);
        if (name == "append_to_note") return append(args);
        return fail("There is no notes tool called " + name + ".");
    }

    // The note's path relative to the vault, with "/" between folders.
    std::string rel_text(const fs::path& p) const {
        std::error_code ec;
        fs::path rel = fs::relative(p, vault_, ec);
        return ec ? to_text(p) : slash(to_text(rel));
    }

    // Every note under folder (a directory in the vault), in path order, never entering a hidden folder.
    std::vector<fs::path> all_notes(const fs::path& folder) const {
        std::vector<fs::path> out;
        std::error_code ec;
        fs::recursive_directory_iterator it(folder, fs::directory_options::skip_permission_denied, ec), end;
        for (; !ec && it != end; it.increment(ec)) {
            std::string name = to_text(it->path().filename());
            if (hidden_name(name)) {
                if (it->is_directory(ec)) it.disable_recursion_pending();
                ec.clear();
                continue;
            }
            if (it->is_regular_file(ec) && ends_with_md(name)) {
                out.push_back(it->path());
                if (out.size() >= kMaxScan) break;
            }
            ec.clear();
        }
        std::sort(out.begin(), out.end());
        return out;
    }

    ToolResult search(const Json& args) {
        std::string query = trim(args.get_str("query"));
        if (query.empty()) return fail("Give some words to search for.");
        long long limit = args.at("limit").is_number() ? args.at("limit").integer(10) : 10;
        limit = std::max<long long>(1, std::min<long long>(30, limit));
        std::vector<std::string> words;
        {
            std::string cur;
            for (char c : lower_ascii(query)) {
                if (c == ' ' || c == '\t') {
                    if (!cur.empty()) words.push_back(cur);
                    cur.clear();
                } else {
                    cur += c;
                }
            }
            if (!cur.empty()) words.push_back(cur);
        }
        if (words.size() > 8) words.resize(8);
        struct Hit {
            int score;
            std::string path, line;
        };
        std::vector<Hit> hits;
        for (const fs::path& p : all_notes(vault_)) {
            const std::string rel = rel_text(p);
            const std::string rel_l = lower_ascii(rel);
            std::string body;
            std::error_code ec;
            if (fs::file_size(p, ec) > kSearchBytes || !read_file(p, body)) body.clear();
            const std::string body_l = lower_ascii(body);
            int score = 0;
            bool all = true;
            std::string first_line;
            for (const std::string& w : words) {
                size_t inpath = rel_l.find(w);
                size_t inbody = body_l.find(w);
                if (inpath == std::string::npos && inbody == std::string::npos) {
                    all = false;
                    break;
                }
                if (inpath != std::string::npos) score += 5;
                size_t pos = 0;
                int count = 0;
                while (count < 20 && (pos = body_l.find(w, pos)) != std::string::npos) {
                    ++count;
                    pos += w.size();
                }
                score += count;
                if (first_line.empty() && inbody != std::string::npos) {
                    size_t a = body.rfind('\n', inbody);
                    a = a == std::string::npos ? 0 : a + 1;
                    size_t b = body.find('\n', inbody);
                    if (b == std::string::npos) b = body.size();
                    first_line = trim(body.substr(a, b - a));
                    if (first_line.size() > 200) first_line = utf8_prefix(first_line, 200) + "...";
                }
            }
            if (all) hits.push_back({score, rel, first_line});
        }
        std::stable_sort(hits.begin(), hits.end(), [](const Hit& a, const Hit& b) { return a.score > b.score; });
        if (hits.empty()) return {true, "No notes match \"" + query + "\"."};
        std::string out = std::to_string(std::min<size_t>(hits.size(), limit)) + " of " + std::to_string(hits.size()) + " notes match:\n";
        for (size_t i = 0; i < hits.size() && i < static_cast<size_t>(limit); ++i) {
            out += "\n" + std::to_string(i + 1) + ". " + hits[i].path;
            if (!hits[i].line.empty()) out += "\n   " + hits[i].line;
        }
        return {true, out};
    }

    // Reads a note that exists; the file's bytes in text.
    std::optional<fs::path> existing(const Json& args, const char* key, std::string& error) const {
        auto p = note_path(vault_, args.get_str(key), error);
        if (!p) return std::nullopt;
        std::error_code ec;
        if (!fs::is_regular_file(*p, ec)) {
            error = "There is no note \"" + args.get_str(key) + "\". Use search_notes or list_notes to find the right name.";
            return std::nullopt;
        }
        return p;
    }

    ToolResult read(const Json& args) {
        std::string error;
        auto p = existing(args, "path", error);
        if (!p) return fail(error);
        std::error_code ec;
        if (fs::file_size(*p, ec) > kMaxNoteBytes * 4) return fail("That note is too big to read here.");
        std::string text;
        if (!read_file(*p, text)) return fail("That note could not be read.");
        if (!utf8_valid(text)) return fail("That note is not text.");
        size_t points = utf8_count(text);
        std::string out = "# " + rel_text(*p) + "\n\n" + (points > kReadChars ? utf8_prefix(text, kReadChars) : text);
        if (points > kReadChars) out += "\n\n[The note goes on: " + std::to_string(points - kReadChars) + " more characters were left out.]";
        return {true, out};
    }

    ToolResult list(const Json& args) {
        std::string given = trim(args.get_str("folder"));
        fs::path folder = vault_;
        if (!given.empty() && given != "." && given != "/") {
            std::string error;
            auto p = path_inside(vault_, given, error);
            if (!p) return fail(error);
            folder = *p;
            for (const fs::path& part : fs::path(rel_text(folder)))
                if (hidden_name(to_text(part))) return fail("That folder is not part of the notes.");
        }
        std::error_code ec;
        if (!fs::is_directory(folder, ec)) return fail("There is no folder \"" + given + "\" in the vault.");
        std::vector<std::string> dirs, notes;
        for (fs::directory_iterator it(folder, fs::directory_options::skip_permission_denied, ec), end; !ec && it != end; it.increment(ec)) {
            std::string name = to_text(it->path().filename());
            if (hidden_name(name)) continue;
            if (it->is_directory(ec)) dirs.push_back(name + "/");
            else if (it->is_regular_file(ec) && ends_with_md(name)) notes.push_back(name);
            ec.clear();
        }
        std::sort(dirs.begin(), dirs.end());
        std::sort(notes.begin(), notes.end());
        std::string out = "Folder: " + (given.empty() ? std::string("(top of the vault)") : slash(given)) + "\n";
        out += "\nFolders (" + std::to_string(dirs.size()) + "):\n";
        for (size_t i = 0; i < dirs.size() && i < 200; ++i) out += "  " + dirs[i] + "\n";
        out += "\nNotes (" + std::to_string(notes.size()) + "):\n";
        for (size_t i = 0; i < notes.size() && i < 200; ++i) out += "  " + notes[i] + "\n";
        if (dirs.size() > 200 || notes.size() > 200) out += "\n(Only the first 200 of each are shown.)\n";
        return {true, out};
    }

    // A copy of the note as it is now, before it changes. False with error set if it cannot be made.
    bool back_up(const fs::path& p, std::string& error) const {
        std::error_code ec;
        fs::create_directories(backup_, ec);
        std::time_t t = std::time(nullptr);
        std::tm tmv{};
#ifdef _WIN32
        gmtime_s(&tmv, &t);
#else
        gmtime_r(&t, &tmv);
#endif
        char stamp[32];
        std::strftime(stamp, sizeof stamp, "%Y%m%d-%H%M%S", &tmv);
        std::string flat = rel_text(p);
        for (char& c : flat)
            if (c == '/') c = '_';
        fs::path target = backup_ / from_text(std::string(stamp) + "-" + new_id().substr(0, 4) + "-" + flat);
        fs::copy_file(p, target, fs::copy_options::skip_existing, ec);
        if (ec) {
            error = "A safety copy of the note could not be made, so it was not changed.";
            return false;
        }
        return true;
    }

    static std::string with_newlines(std::string s, bool crlf) {
        std::string out;
        for (size_t i = 0; i < s.size(); ++i) {
            if (s[i] == '\r' && i + 1 < s.size() && s[i + 1] == '\n') continue;  // re-added below if needed
            if (s[i] == '\n' && crlf) out += '\r';
            out += s[i];
        }
        return out;
    }

    ToolResult save(const fs::path& p, const std::string& data) {
        if (data.size() > kMaxNoteBytes) return fail("That note would be bigger than 400 KB.");
        if (!utf8_valid(data)) return fail("The text is not valid text.");
        try {
            std::error_code ec;
            fs::create_directories(p.parent_path(), ec);
            write_file_atomic(p, data);
        } catch (const std::exception& e) {
            return fail(std::string("The note could not be saved: ") + e.what());
        }
        return {true, ""};
    }

    ToolResult create(const Json& args) {
        std::string error;
        auto p = note_path(vault_, args.get_str("path"), error);
        if (!p) return fail(error);
        std::error_code ec;
        if (fs::exists(*p, ec)) return fail("A note with that name already exists. Use edit_note or append_to_note to change it.");
        const Json* content = args.find("content");
        if (!content || !content->is_string()) return fail("Give the text of the note in content.");
        ToolResult r = save(*p, with_newlines(content->str(), false));
        if (!r.ok) return r;
        return {true, "Created " + rel_text(*p) + "."};
    }

    ToolResult edit(const Json& args) {
        std::string error;
        auto p = existing(args, "path", error);
        if (!p) return fail(error);
        const Json* find = args.find("find");
        const Json* replace = args.find("replace");
        if (!find || !find->is_string() || find->str().empty()) return fail("Give the text to replace in find.");
        if (!replace || !replace->is_string()) return fail("Give the new text in replace (it can be empty).");
        std::string text;
        if (!read_file(*p, text) || !utf8_valid(text)) return fail("That note could not be read as text.");
        const bool crlf = text.find("\r\n") != std::string::npos;
        const std::string f = with_newlines(find->str(), crlf);
        size_t at = text.find(f);
        if (at == std::string::npos) return fail("That text is not in the note. Read the note again and copy the part to change exactly.");
        if (text.find(f, at + 1) != std::string::npos) return fail("That text is in the note more than once. Add a few more words around it so it is only once.");
        if (!back_up(*p, error)) return fail(error);
        text.replace(at, f.size(), with_newlines(replace->str(), crlf));
        ToolResult r = save(*p, text);
        if (!r.ok) return r;
        return {true, "Changed " + rel_text(*p) + ". A copy of the old note is kept."};
    }

    ToolResult append(const Json& args) {
        std::string error;
        auto p = existing(args, "path", error);
        if (!p) return fail(error);
        const Json* add = args.find("text");
        if (!add || !add->is_string() || trim(add->str()).empty()) return fail("Give the text to add in text.");
        std::string text;
        if (!read_file(*p, text) || !utf8_valid(text)) return fail("That note could not be read as text.");
        const bool crlf = text.find("\r\n") != std::string::npos;
        if (!back_up(*p, error)) return fail(error);
        if (!text.empty() && text.back() != '\n') text += crlf ? "\r\n" : "\n";
        text += with_newlines(add->str(), crlf);
        if (text.back() != '\n') text += crlf ? "\r\n" : "\n";
        ToolResult r = save(*p, text);
        if (!r.ok) return r;
        return {true, "Added to " + rel_text(*p) + ". A copy of the old note is kept."};
    }

    fs::path vault_, backup_;
    std::atomic<bool> closed_{false};
};

}  // namespace

std::optional<fs::path> note_path(const fs::path& vault, const std::string& given, std::string& error) {
    std::string g = slash(trim(given));
    if (g.empty()) {
        error = "Give the name of the note, such as Projects/Aether.";
        return std::nullopt;
    }
    if (g[0] == '/') g.erase(0, 1);  // "/Projects/x" means inside the vault too
    size_t slash_at = g.find_last_of('/');
    std::string leaf = slash_at == std::string::npos ? g : g.substr(slash_at + 1);
    if (leaf.empty()) {
        error = "Give the name of a note, not a folder.";
        return std::nullopt;
    }
    if (leaf.find('.') == std::string::npos) g += ".md";
    else if (!ends_with_md(g)) {
        error = "Only Markdown notes (.md) can be used here.";
        return std::nullopt;
    }
    // no hidden folder or file anywhere in the path (.git, .obsidian, .trash)
    size_t start = 0;
    while (start <= g.size()) {
        size_t end = g.find('/', start);
        std::string part = g.substr(start, end == std::string::npos ? std::string::npos : end - start);
        if (hidden_name(part)) {
            error = "That is not part of the notes.";
            return std::nullopt;
        }
        if (end == std::string::npos) break;
        start = end + 1;
    }
    return path_inside(vault, g, error);
}

std::unique_ptr<Transport> make_notes_transport(const fs::path& vault_dir, const fs::path& backup_dir, std::string& error) {
    std::error_code ec;
    if (vault_dir.empty() || !fs::is_directory(vault_dir, ec)) {
        error = "The notes folder was not found: " + to_text(vault_dir);
        return nullptr;
    }
    return std::make_unique<NotesTransport>(vault_dir, backup_dir);
}

fs::path find_coreshell_vault() {
    std::error_code ec0;
    std::string forced = env_var(L"AETHER_NOTES_VAULT");  // tests and odd setups
    if (!forced.empty()) return fs::is_directory(from_text(forced), ec0) ? from_text(forced) : fs::path();
    std::string home = env_var(L"USERPROFILE");
    if (home.empty()) return {};
    const char* candidates[] = {"Documents/Projects/Coreshell/Vault", "Documents/EVO/Evo", "Documents/Projects/Coreshell/vault"};
    for (const char* c : candidates) {
        fs::path p = from_text(home) / fs::path(c);
        std::error_code ec;
        if (fs::is_directory(p, ec)) return p;
    }
    return {};
}

}  // namespace aether::mcp
