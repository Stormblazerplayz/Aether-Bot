// Tests the About you answers: the cleaned profile, the system prompt lines, the greeting, and the saved
// settings file. Runs anywhere (no window, no network); the settings file is a temporary folder.
#include <cstdio>
#include <filesystem>
#include <string>

#include "config.h"
#include "json.h"
#include "messages.h"
#include "pc.h"
#include "util.h"

using namespace aether;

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

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

static Json profile(const std::string& name, const std::string& use, const std::string& style) {
    Json p = Json::object();
    p.set("name", name);
    p.set("use", use);
    p.set("style", style);
    return p;
}

int main() {
    // Cleaning: trimmed, spaces collapsed, control characters out, length capped, bad style refused.
    Json clean;
    std::string error;
    CHECK(clean_profile(profile("  Sam\t\x01 Lee  ", "homework", "short"), clean, error));
    CHECK(clean.get_str("name") == "Sam Lee");
    CHECK(clean.get_str("use") == "homework");
    CHECK(clean.get_str("style") == "short");
    CHECK(clean_profile(profile(std::string(60, 'n'), std::string(120, 'u'), ""), clean, error));
    CHECK(clean.get_str("name").size() == 40);
    CHECK(clean.get_str("use").size() == 80);
    CHECK(clean.get_str("style").empty());
    CHECK(!clean_profile(profile("Sam", "", "loud"), clean, error));
    CHECK(error == "Pick short, detailed or casual replies.");
    CHECK(!clean_profile(Json::array(), clean, error));

    // The system prompt lines: nothing for an empty profile; each answer shows up in its own words.
    CHECK(profile_instructions(Json()).empty());
    CHECK(profile_instructions(profile("", "", "")).empty());
    const std::string lines = profile_instructions(profile("Sam", "coding", "casual"));
    CHECK(has(lines, "called Sam"));
    CHECK(has(lines, "mainly use Aether for: coding"));
    CHECK(has(lines, "casual, friendly tone"));
    CHECK(has(profile_instructions(profile("", "", "short")), "short, plain replies"));
    CHECK(has(profile_instructions(profile("", "", "detailed")), "detailed replies"));

    // The greeting: the default text when there is no name; a personal one when there is.
    CHECK(greeting_text(Json(), config::kHelloText) == config::kHelloText);
    CHECK(greeting_text(profile("", "school", "short"), config::kHelloText) == config::kHelloText);
    const std::string hi = greeting_text(profile("Sam", "coding", ""), config::kHelloText);
    CHECK(has(hi, "Hi Sam, I am Aether."));
    CHECK(has(hi, "You told me what you want help with"));
    CHECK(has(hi, "coding"));
    CHECK(!has(hi, "mostly use me for"));
    const std::string hp = hello_prompt(profile("Sam", "coding", "short"));
    CHECK(has(hp, "Sam"));
    CHECK(has(hp, "coding"));
    CHECK(has(hp, "Aether"));
    CHECK(greeting_text(profile("Sam", "", ""), config::kHelloText) == "Hi Sam, I am Aether. Just tell me what you need.");

    // The saved file: the profile round-trips through settings.json, and a missing or broken file gives nothing.
    const std::filesystem::path dir = std::filesystem::temp_directory_path() / "aether-profile-test";
    std::filesystem::create_directories(dir);
    const std::filesystem::path file = dir / "settings.json";
    CHECK(saved_profile(file).is_object() == false);  // no file yet
    write_file_atomic(file, "{\"memoryBudgetMb\": 512}");
    CHECK(!saved_profile(file).is_object());  // a file without a profile
    write_file_atomic(file, "{\"profile\": {\"name\": \"Ana\", \"use\": \"writing\", \"style\": \"detailed\"}}");
    CHECK(saved_profile(file).get_str("name") == "Ana");
    CHECK(saved_profile(file).get_str("style") == "detailed");
    write_file_atomic(file, "not json");
    CHECK(!saved_profile(file).is_object());
    // The person's own system prompt: trimmed, empty when missing, not mixed up with the profile.
    CHECK(saved_system_prompt(file).empty());  // broken file
    write_file_atomic(file, "{\"profile\": {\"name\": \"Ana\"}}");
    CHECK(saved_system_prompt(file).empty());
    write_file_atomic(file, "{\"systemPrompt\": \"  Answer like a pirate.\\nNever use lists.  \", \"profile\": {\"name\": \"Ana\"}}");
    CHECK(saved_system_prompt(file) == "Answer like a pirate.\nNever use lists.");
    CHECK(saved_profile(file).get_str("name") == "Ana");
    write_file_atomic(file, "{\"systemPrompt\": 5}");
    CHECK(saved_system_prompt(file).empty());
    std::filesystem::remove_all(dir);

    // Reply directives: [[react:NAME]] and [[no_reply]] come out of the text and are acted on.
    {
        const ReplyDirectives a = parse_reply_directives("[[react:laugh]] Congrats on the new time!");
        CHECK(a.reaction == "laugh" && !a.silent && a.text == "Congrats on the new time!");
        const ReplyDirectives b = parse_reply_directives("[[react:thumbsup]][[no_reply]]");
        CHECK(b.reaction == "thumbsup" && b.silent && b.text.empty());
        const ReplyDirectives c = parse_reply_directives("  [[ NO_REPLY ]]\n");
        CHECK(c.silent && c.reaction.empty() && c.text.empty());
        const ReplyDirectives m = parse_reply_directives("Let me think.[[model:Opus]]");
        CHECK(m.model == "opus" && m.text == "Let me think.");
        CHECK(switch_model_id("claude-sonnet-5-5", "opus") == "claude-opus-5-5");
        CHECK(switch_model_id("claude-plan:claude-sonnet-5-5", "haiku") == "claude-plan:claude-haiku-5-5");
        CHECK(switch_model_id("claude-opus-5-5", "opus").empty());
        CHECK(switch_model_id("local:something", "opus").empty());
        CHECK(claude_model_label("claude-plan:claude-opus-5-5") == "Opus 5.5");
        const ReplyDirectives d = parse_reply_directives("[[react:skull]] Hello");
        CHECK(d.reaction.empty() && d.text == "Hello");  // an unknown emoji is dropped, the words stay
        const ReplyDirectives e = parse_reply_directives("Use [[wiki links]] like this. Array[[1]] stays.");
        CHECK(!e.silent && e.reaction.empty() && e.text == "Use [[wiki links]] like this. Array[[1]] stays.");
        CHECK(parse_reply_directives("").text.empty());
        CHECK(reply_directive_instructions().find("[[no_reply]]") != std::string::npos);
        CHECK(voice_instructions().find("[[mute_mic]]") != std::string::npos && voice_instructions().find("ONLY when the person asks") != std::string::npos);
    }

    // The window tools' pure parts: safe names, aliases and where a window goes.
    {
        CHECK(pc_safe_app_name("notepad") && pc_safe_app_name("Google Chrome") && pc_safe_app_name("vlc.exe"));
        CHECK(!pc_safe_app_name("") && !pc_safe_app_name("C:\\Windows\\notepad") && !pc_safe_app_name("notepad /c calc"));
        CHECK(!pc_safe_app_name("http://evil.example") && !pc_safe_app_name("..\\x") && !pc_safe_app_name("a;b") && !pc_safe_app_name(std::string(41, 'a')));
        CHECK(!pc_safe_app_name("...") && !pc_safe_app_name("a..b"));
        CHECK(pc_app_alias("calculator") == "calc" && pc_app_alias("paint") == "mspaint" && pc_app_alias("chrome") == "chrome");
        const PcRect work{0, 0, 1920, 1040};
        PcRect r;
        CHECK(pc_snap_rect(work, "left", r) && r.left == 0 && r.right == 960 && r.top == 0 && r.bottom == 1040);
        CHECK(pc_snap_rect(work, "Right", r) && r.left == 960 && r.right == 1920);
        CHECK(pc_snap_rect(work, "top", r) && r.top == 0 && r.bottom == 520 && r.right == 1920);
        CHECK(pc_snap_rect(work, "bottom", r) && r.top == 520 && r.bottom == 1040);
        CHECK(pc_snap_rect(work, "center", r) && r.width() == 1152 && r.height() == 624 && r.left == 384 && r.top == 208);
        CHECK(pc_snap_rect(work, "800x600", r) && r.width() == 800 && r.height() == 600 && r.left == 560 && r.top == 220);
        CHECK(pc_snap_rect(work, "800 x 600", r) && r.width() == 800);
        CHECK(pc_snap_rect(work, "5000x5000", r) && r.width() == 1920 && r.height() == 1040);  // never bigger than the monitor
        CHECK(!pc_snap_rect(work, "sideways", r) && !pc_snap_rect(work, "800x", r) && !pc_snap_rect(work, "0x0", r) && !pc_snap_rect(work, "", r));
        const PcRect second{1920, 0, 3840, 1080};  // a second monitor to the right keeps its own coordinates
        CHECK(pc_snap_rect(second, "left", r) && r.left == 1920 && r.right == 2880);
        CHECK(pc_snap_rect(second, "right", r) && r.left == 2880 && r.right == 3840);
        CHECK(!pc_snap_rect(PcRect{0, 0, 0, 0}, "left", r));
        CHECK(pc_run("list", "", "").ok);
        CHECK(!pc_run("explode", "", "").ok);
        CHECK(!pc_run("open", "C:\\Windows\\System32\\cmd", "").ok);  // a path is refused before anything starts
        CHECK(!pc_run("open", "no such app anywhere 12345", "").ok);
        CHECK(!pc_run("minimize", "no such window anywhere 12345", "").ok);
        CHECK(!pc_run("close", "", "").ok);
        {
            // A small gradient picture goes through the JPEG encoder: it must come out as a real JPEG.
            const int w = 64, h = 48, stride = (w * 3 + 3) & ~3;
            std::string px(static_cast<size_t>(stride * h), '\0');
            for (int y = 0; y < h; ++y)
                for (int x = 0; x < w; ++x) {
                    px[static_cast<size_t>(y * stride + x * 3)] = static_cast<char>(x * 4);
                    px[static_cast<size_t>(y * stride + x * 3 + 1)] = static_cast<char>(y * 5);
                    px[static_cast<size_t>(y * stride + x * 3 + 2)] = static_cast<char>(200);
                }
            int failed = 0;
            const std::string jpg = pc_encode_jpeg(reinterpret_cast<const unsigned char*>(px.data()), w, h, &failed);
            std::printf("  jpeg: %zu bytes, failed step %d\n", jpg.size(), failed);
            CHECK(jpg.size() > 300 && static_cast<unsigned char>(jpg[0]) == 0xFF && static_cast<unsigned char>(jpg[1]) == 0xD8);
            CHECK(static_cast<unsigned char>(jpg[jpg.size() - 2]) == 0xFF && static_cast<unsigned char>(jpg[jpg.size() - 1]) == 0xD9);
        }
        const PcResult shot = pc_run("look", "", "");
        std::printf("  look under this environment: ok=%d bytes=%zu (%s)\n", shot.ok ? 1 : 0, shot.image.size(), shot.text.c_str());
    }

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
