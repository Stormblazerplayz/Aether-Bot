// Tests the look for notes on how the person likes to work: which names count, which are never opened (secrets),
// which folders are skipped, the caps, and the summary lines. Uses a temporary folder tree.
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>

#include "messages.h"
#include "notes_scan.h"

using namespace aether;
using namespace aether::notes_scan;
namespace fs = std::filesystem;

static int g_checks = 0;
static int g_failed = 0;
#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static void put(const fs::path& p, const std::string& text) {
    fs::create_directories(p.parent_path());
    std::ofstream(p, std::ios::binary) << text;
}

static bool has_name(const Result& r, const std::string& name) {
    for (const Found& f : r.found) {
        if (f.name == name) return true;
    }
    return false;
}

int main() {
    // names
    CHECK(is_note_name("CLAUDE.md") && is_note_name("agents.md") && is_note_name("working-preferences.md"));
    CHECK(is_note_name("about-me.txt") && is_note_name("How-I-Work.md"));
    CHECK(!is_note_name("random-notes.md") && !is_note_name("photo.png") && !is_note_name("README.md"));
    CHECK(is_secret_name(".env") && is_secret_name("prod.env") && is_secret_name("passwords.txt") && is_secret_name("id_rsa"));
    CHECK(is_secret_name("server.pem") && is_secret_name("api_key.txt") && is_secret_name("my-secret-preferences.md"));
    CHECK(!is_note_name("password-preferences.md"));  // a secret-looking name is never a note, even with a good word in it
    CHECK(skip_folder("node_modules") && skip_folder(".git") && skip_folder("AppData") && !skip_folder(".claude") && !skip_folder("Projects"));

    const fs::path root = fs::temp_directory_path() / "aether_notes_scan_test";
    std::error_code ec;
    fs::remove_all(root, ec);
    put(root / "CLAUDE.md", "# Rules\n- Keep replies short and plain.\n- Always test before saying it works.\nshort\n");
    put(root / "Projects" / "a" / "AGENTS.md", "I like bold labels and short bullets when you answer me.\n");
    put(root / "node_modules" / "x" / "CLAUDE.md", "- Never found because the folder is skipped entirely.\n");
    put(root / "secrets" / "passwords.md", "hunter2 is my password for everything\n");
    put(root / "Projects" / ".env", "KEY=abc\n");
    put(root / "Projects" / "about-me.md", std::string("\x00\x01\x02binary", 9));
    put(root / "Projects" / "rules.txt", std::string(300 * 1024, 'x'));  // too big
    put(root / "a" / "b" / "c" / "d" / "e" / "CLAUDE.md", "- This one is five folders down, past the depth cap.\n");

    Result r = scan({root});
    CHECK(has_name(r, "CLAUDE.md"));
    CHECK(has_name(r, "AGENTS.md"));
    CHECK(r.found.size() == 2);                      // node_modules, secrets, binary, big, too deep: none of them
    CHECK(!has_name(r, "passwords.md") && !has_name(r, ".env") && !has_name(r, "about-me.md") && !has_name(r, "rules.txt"));
    CHECK(!r.truncated);

    // the file cap
    for (int i = 0; i < 20; ++i) put(root / "many" / ("n" + std::to_string(i)) / "CLAUDE.md", "- note number " + std::to_string(i) + " about my taste\n");
    Limits capped;
    capped.max_files = 5;
    Result r5 = scan({root}, capped);
    CHECK(r5.found.size() == 5 && r5.truncated);
    // the entry cap
    Limits tiny;
    tiny.max_entries = 3;
    Result r3 = scan({root}, tiny);
    CHECK(r3.entries <= 4 && r3.truncated);
    // a missing root is fine
    CHECK(scan({root / "nope"}).found.empty());

    // the excerpt is cut
    put(root / "big" / "CLAUDE.md", std::string(5000, 'a') + "\n");
    Limits lim;
    lim.excerpt_chars = 100;
    Result rb = scan({root / "big"}, lim);
    CHECK(rb.found.size() == 1 && rb.found[0].excerpt.size() == 100);

    // the summary: bullets and short sentences only, headings and tiny lines left out, capped
    Result rs = scan({root / "Projects" / "a"});
    Found f;
    f.excerpt = "# Rules\n- Keep replies short and plain.\n- Always test before saying it works.\nshort\n```\ncode here\n```\n";
    const std::string sum = summarize({f}, 1500);
    CHECK(sum == "- Keep replies short and plain.\n- Always test before saying it works.");
    CHECK(summarize({f}, 20).size() <= 20);
    CHECK(summarize({}, 100).empty());

    // the notes reach the system prompt, cleaned, and only when present
    Json in = Json::object();
    in.set("name", "Storm");
    in.set("notes", "- Keep replies short.\r\n- Test first.\x01");
    Json out;
    std::string error;
    CHECK(clean_profile(in, out, error));
    CHECK(out.get_str("notes") == "- Keep replies short.\n- Test first.");
    CHECK(profile_instructions(out).find("Keep replies short.") != std::string::npos);
    Json none = Json::object();
    none.set("name", "Storm");
    Json clean2;
    CHECK(clean_profile(none, clean2, error));
    CHECK(profile_instructions(clean2).find("Notes the person has") == std::string::npos);
    in.set("notes", std::string(3000, 'n'));
    CHECK(clean_profile(in, out, error) && out.get_str("notes").size() == 2000);

    fs::remove_all(root, ec);
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
