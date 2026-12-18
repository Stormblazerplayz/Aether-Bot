#include "notes_scan.h"

#include <algorithm>
#include <cctype>
#include <fstream>
#include <sstream>

#include "util.h"

namespace aether::notes_scan {
namespace fs = std::filesystem;

namespace {

std::string lower(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

bool contains(const std::string& hay, const char* needle) { return hay.find(needle) != std::string::npos; }

bool ends_with(const std::string& s, const char* tail) {
    const std::string t(tail);
    return s.size() >= t.size() && s.compare(s.size() - t.size(), t.size(), t) == 0;
}

// The start of a text file, control characters out. Returns false for a file that is not plain text.
bool read_excerpt(const fs::path& path, size_t chars, std::string& out) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return false;
    std::string raw(chars * 4, '\0');
    in.read(raw.data(), static_cast<std::streamsize>(raw.size()));
    raw.resize(static_cast<size_t>(in.gcount()));
    for (unsigned char c : raw) {
        if (c == 0) return false;  // binary
    }
    std::string clean;
    for (unsigned char c : raw) {
        if (c == '\r') continue;
        if (c == '\n' || c == '\t' || c >= 0x20) clean.push_back(static_cast<char>(c));
    }
    out = utf8_prefix(trim(clean), chars);
    return !out.empty();
}

}  // namespace

bool is_secret_name(const std::string& file_name) {
    const std::string n = lower(file_name);
    static const char* const parts[] = {"password", "passwd", "secret", "credential", "token", "apikey", "api_key", "api-key",
                                        "private", "id_rsa", "id_ed25519", "keychain", "wallet", "seed", "2fa", "recovery"};
    for (const char* p : parts) {
        if (contains(n, p)) return true;
    }
    static const char* const tails[] = {".env", ".pem", ".key", ".pfx", ".p12", ".kdbx", ".ppk", ".crt", ".cer", ".keystore"};
    for (const char* t : tails) {
        if (ends_with(n, t)) return true;
    }
    return n.rfind(".env", 0) == 0;
}

bool is_note_name(const std::string& file_name) {
    const std::string n = lower(file_name);
    if (is_secret_name(n)) return false;
    if (n == "claude.md" || n == "agents.md" || n == "gemini.md" || n == "memory.md" || n == "soul.md") return true;
    if (!ends_with(n, ".md") && !ends_with(n, ".txt")) return false;
    static const char* const hints[] = {"about-me", "about_me", "aboutme", "how-i-work", "how-i-like", "how-storm", "preferences", "my-rules",
                                        "working-style", "work-style", "working-preferences", "how-i-build", "profile", "style-guide", "rules"};
    for (const char* h : hints) {
        if (contains(n, h)) return true;
    }
    return false;
}

bool skip_folder(const std::string& folder_name) {
    const std::string n = lower(folder_name);
    if (n.empty() || n[0] == '.') return n != ".claude";  // hidden folders, except one Claude keeps its notes in
    static const char* const skip[] = {"node_modules", "build", "dist", "out", "target", "bin", "obj", "packages", "venv", "__pycache__",
                                       "windows", "program files", "program files (x86)", "appdata", "$recycle.bin", "system volume information",
                                       "steamapps", "downloads", "pictures", "videos", "music", "onedrive", "vendor", "third_party"};
    for (const char* s : skip) {
        if (n == s) return true;
    }
    return false;
}

Result scan(const std::vector<fs::path>& roots, const Limits& limits) {
    Result result;
    const auto start = std::chrono::steady_clock::now();
    auto over = [&] {
        if (result.entries >= limits.max_entries || std::chrono::steady_clock::now() - start > limits.budget ||
            static_cast<int>(result.found.size()) >= limits.max_files) {
            result.truncated = true;
            return true;
        }
        return false;
    };
    // A breadth-first walk, so notes near the top of a folder are found before deep ones.
    struct Item { fs::path dir; int depth; };
    std::vector<Item> queue;
    for (const fs::path& r : roots) {
        std::error_code ec;
        if (fs::is_directory(r, ec)) queue.push_back({r, 0});
    }
    for (size_t i = 0; i < queue.size() && !over(); ++i) {
        std::error_code ec;
        fs::directory_iterator it(queue[i].dir, fs::directory_options::skip_permission_denied, ec);
        if (ec) continue;
        for (const fs::directory_iterator end; it != end && !over(); it.increment(ec)) {
            if (ec) break;
            ++result.entries;
            const fs::directory_entry& e = *it;
            std::error_code e2;
            const std::string name = narrow(e.path().filename().wstring());
            if (e.is_symlink(e2)) continue;  // links can lead anywhere
            if (e.is_directory(e2)) {
                if (queue[i].depth + 1 <= limits.max_depth && !skip_folder(name)) queue.push_back({e.path(), queue[i].depth + 1});
                continue;
            }
            if (!e.is_regular_file(e2) || !is_note_name(name)) continue;
            const auto size = e.file_size(e2);
            if (e2 || size == 0 || size > limits.max_file_bytes) continue;
            Found f;
            f.path = narrow(e.path().wstring());
            f.name = name;
            f.bytes = size;
            if (!read_excerpt(e.path(), limits.excerpt_chars, f.excerpt)) continue;
            result.found.push_back(std::move(f));
        }
    }
    return result;
}

std::string summarize(const std::vector<Found>& found, size_t max_chars) {
    std::string out;
    for (const Found& f : found) {
        // Take the lines that read like a preference: bullets and short sentences, not headings or code.
        std::istringstream lines(f.excerpt);
        std::string line;
        int kept = 0;
        while (std::getline(lines, line) && kept < 4) {
            line = collapse_spaces(trim(line));
            if (line.empty() || line[0] == '#' || line.rfind("```", 0) == 0 || line.rfind("---", 0) == 0) continue;
            if (line[0] == '-' || line[0] == '*') line = trim(line.substr(1));
            if (utf8_count(line) < 12 || utf8_count(line) > 200) continue;
            if (!out.empty()) out += "\n";
            out += "- " + line;
            ++kept;
            if (utf8_count(out) >= max_chars) return utf8_prefix(out, max_chars);
        }
    }
    return utf8_prefix(out, max_chars);
}

}  // namespace aether::notes_scan
