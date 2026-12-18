// Tests the sound library: storing, the same sound only once, search ranking, importing a folder, the bundled
// pack, damaged packs, ids that are not ids, and the three sound tools (including auto-saving sent sounds).
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>

#include "json.h"
#include "soundlib.h"
#include "tools.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

static int g_checks = 0, g_failed = 0;
#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

static void put32(std::string& s, uint32_t v) { for (int i = 0; i < 4; ++i) s += static_cast<char>((v >> (8 * i)) & 255); }
static void put16(std::string& s, uint16_t v) { s += static_cast<char>(v & 255); s += static_cast<char>(v >> 8); }

// A mono 16-bit WAV of `ms` milliseconds at 8000 Hz; `seed` changes the bytes.
static std::string wav(int ms, int seed) {
    const uint32_t rate = 8000, n = rate * static_cast<uint32_t>(ms) / 1000;
    std::string d;
    for (uint32_t i = 0; i < n; ++i) put16(d, static_cast<uint16_t>((i * 37 + static_cast<uint32_t>(seed) * 101) & 0x3fff));
    std::string w = "RIFF";
    put32(w, 36 + static_cast<uint32_t>(d.size()));
    w += "WAVEfmt ";
    put32(w, 16); put16(w, 1); put16(w, 1); put32(w, rate); put32(w, rate * 2); put16(w, 2); put16(w, 16);
    w += "data";
    put32(w, static_cast<uint32_t>(d.size()));
    return w + d;
}

static void write(const fs::path& p, const std::string& bytes) {
    fs::create_directories(p.parent_path());
    std::ofstream(p, std::ios::binary) << bytes;
}

static bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

int main() {
    const fs::path root = fs::temp_directory_path() / ("aether-sounds-" + new_id());
    fs::create_directories(root);
    std::string err;

    // Measuring and ids.
    CHECK(SoundLibrary::wav_seconds(wav(500, 1)) > 0.499 && SoundLibrary::wav_seconds(wav(500, 1)) < 0.501);
    CHECK(SoundLibrary::wav_seconds("not a wav at all, just text that is long enough to be 44 bytes or more!!") == 0);
    CHECK(SoundLibrary::wav_seconds(wav(500, 1).substr(0, 30)) == 0);
    CHECK(SoundLibrary::content_id(wav(100, 1)).size() == 32 && is_hex_id(SoundLibrary::content_id(wav(100, 1))));
    CHECK(SoundLibrary::content_id(wav(100, 1)) != SoundLibrary::content_id(wav(100, 2)));
    CHECK(SoundLibrary::content_id(wav(100, 1)) == SoundLibrary::content_id(wav(100, 1)));
    CHECK(sound_words("Hit, HEAVY! (smash)") == "hit heavy smash");

    {
        SoundLibrary lib(root / "lib");
        CHECK(lib.count() == 0);
        bool added = false;
        auto a = lib.add(wav(300, 1), "WAV", "Laser zap", {"Laser", "scifi", "laser", " "}, "A short blue zap", "Made by Aether", err, &added);
        CHECK(a && added && a->ext == "wav" && a->tags.size() == 2 && a->seconds > 0.29 && a->seconds < 0.31);
        CHECK(fs::exists(root / "lib" / (a->id + ".wav")));
        // The same bytes again: stored once, new tags are merged in.
        auto again = lib.add(wav(300, 1), "wav", "Another name", {"beam"}, "", "Farside", err, &added);
        CHECK(again && !added && again->id == a->id && again->name == "Laser zap" && again->tags.size() == 3);
        CHECK(lib.count() == 1);
        // Refusals.
        CHECK(!lib.add(wav(300, 2), "exe", "x", {}, "", "s", err) && has(err, "not a sound"));
        CHECK(!lib.add("tiny", "wav", "x", {}, "", "s", err) && has(err, "empty"));
        CHECK(!lib.add(std::string(SoundLibrary::kMaxBytes + 1, 'x'), "wav", "big", {}, "", "s", err) && has(err, "25 MB"));
        CHECK(lib.count() == 1);

        lib.add(wav(400, 3), "wav", "Big explosion", {"explosion", "boom", "loud"}, "A huge boom with a long tail", "Brawl Bots", err);
        lib.add(wav(200, 4), "mp3", "Menu click", {"ui", "click"}, "Plays when you press a button and the screen makes an explosion-like pop", "Aether", err);
        lib.add(wav(250, 5), "ogg", "Rain", {"weather", "ambient"}, "Soft rain", "Farside", err);
        CHECK(lib.count() == 4);
        // Ranking: name beats description; all words must match.
        auto r = lib.search("explosion");
        CHECK(r.size() == 2 && r[0].name == "Big explosion" && r[1].name == "Menu click");
        CHECK(lib.search("explosion boom").size() == 1);
        CHECK(lib.search("explosion rain").empty());
        CHECK(lib.search("BOOM!").size() == 1);
        CHECK(lib.search("laser", "Brawl Bots").empty() && lib.search("laser", "made by aether").size() == 1);
        CHECK(lib.search("", "", 2).size() == 2);
        CHECK(lib.search("")[0].name == "Rain");  // newest first
        CHECK(lib.search("farside").size() == 1);  // the source is searchable
        CHECK(lib.search("zzzz").empty());
        auto src = lib.sources();
        CHECK(src.size() == 4 && src["Farside"] == 1);

        // Reading counts a use, and ids that are not ids are refused.
        SoundInfo got;
        auto bytes = lib.read(a->id, &got);
        CHECK(bytes && *bytes == wav(300, 1) && got.uses == 1);
        lib.read(a->id);
        CHECK(lib.info(a->id)->uses == 2);
        CHECK(!lib.read("../../etc/passwd") && !lib.read("") && !lib.file("zz") && !lib.remove("../x"));
        CHECK(!lib.read(std::string(32, 'a')));

        // It survives a restart, and a file that went missing drops out.
        SoundLibrary reopened(root / "lib");
        CHECK(reopened.count() == 4 && reopened.info(a->id)->uses == 2 && reopened.info(a->id)->tags.size() == 3);
        auto rain = reopened.search("rain")[0];
        fs::remove(root / "lib" / (rain.id + ".ogg"));
        SoundLibrary after(root / "lib");
        CHECK(after.count() == 3 && after.search("rain").empty());
        CHECK(after.remove(a->id) && !fs::exists(root / "lib" / (a->id + ".wav")) && after.count() == 2 && !after.remove(a->id));
    }

    // A damaged library.json is ignored, not fatal.
    {
        write(root / "bad" / "library.json", "{ this is not json");
        SoundLibrary bad(root / "bad");
        CHECK(bad.count() == 0);
        CHECK(bad.add(wav(100, 9), "wav", "ok", {}, "", "x", err));
        CHECK(SoundLibrary(root / "bad").count() == 1);
    }

    // Folder import: copies, never moves; folder names and file names become tags; non-audio is skipped.
    {
        const fs::path src = root / "farside" / "audio";
        write(src / "ui" / "menu_click.wav", wav(120, 11));
        write(src / "ui" / "copy_of_click.wav", wav(120, 11));  // the same sound twice
        write(src / "weapons" / "Laser-Rifle.wav", wav(220, 12));
        write(src / "music.mp3", std::string(500, 'm'));
        write(src / "readme.txt", "not a sound");
        write(src / "tiny.wav", "x");
        SoundLibrary lib(root / "lib2");
        std::atomic<bool> stop{false};
        CHECK(lib.import_folder(src, "Farside", &stop) == 3);
        CHECK(lib.count() == 3);
        CHECK(fs::exists(src / "ui" / "menu_click.wav") && fs::exists(src / "music.mp3"));  // originals stay
        auto laser = lib.search("laser weapons");
        CHECK(laser.size() == 1 && laser[0].name == "Laser Rifle" && laser[0].source == "Farside");
        CHECK(lib.search("click ui").size() == 1);
        CHECK(lib.import_folder(src, "Farside") == 0);  // a second run adds nothing
        CHECK(lib.import_folder(root / "nowhere", "x") == 0);
        std::atomic<bool> halt{true};
        SoundLibrary lib3(root / "lib3");
        CHECK(lib3.import_folder(src, "Farside", &halt) == 0);
    }

    // The bundled pack.
    auto pack_of = [&](const std::vector<std::pair<std::string, std::string>>& files) {
        std::string list = "[", blobs;
        for (size_t i = 0; i < files.size(); ++i) {
            list += std::string(i ? "," : "") + "{\"name\":\"" + files[i].first + "\",\"tags\":[\"a\",\"b\"],\"description\":\"d\",\"source\":\"Brawl Bots\",\"ext\":\"wav\",\"size\":" +
                    std::to_string(files[i].second.size()) + "}";
            blobs += files[i].second;
        }
        list += "]";
        char len[16];
        std::snprintf(len, sizeof len, "%08zx", list.size());
        return "AETHSND1\n" + std::string(len) + "\n" + list + blobs;
    };
    {
        SoundLibrary lib(root / "lib4");
        std::string pack = pack_of({{"One", wav(100, 21)}, {"Two", wav(110, 22)}});
        CHECK(lib.import_pack(pack) == 2 && lib.count() == 2);
        CHECK(lib.search("one a b d brawl")[0].name == "One");
        CHECK(lib.import_pack(pack) == 0);  // seeding twice adds nothing
        CHECK(lib.import_pack("") == -1 && lib.import_pack("AETHSND1\nzzzzzzzz\n[]") == -1);
        CHECK(lib.import_pack(pack.substr(0, pack.size() - 10)) == -1);  // cut short
        CHECK(lib.import_pack("AETHSND1\nffffffff\n[]") == -1);          // list longer than the pack
        std::string wrong = pack_of({{"X", wav(100, 23)}});
        wrong.replace(wrong.find("\"size\":") + 7, 1, "9");  // claims more bytes than there are
        CHECK(lib.import_pack(wrong) == -1);
        CHECK(lib.count() == 2);
    }

    // The tools.
    {
        const fs::path data = root / "data";
        auto box = std::make_shared<ToolBox>(data);
        auto lib = std::make_shared<SoundLibrary>(data / "sounds");
        box->set_sounds(lib);
        std::vector<std::string> sent;
        box->set_send_file([&](const std::string& bytes, const std::string& ext, bool picture, std::string&) -> std::optional<std::string> {
            sent.push_back(ext + ":" + std::to_string(bytes.size()) + (picture ? ":pic" : ""));
            return "/api/media/" + SoundLibrary::content_id(bytes) + "." + ext;
        });
        CHECK(box->enabled("sound_search") && box->enabled("sound_send") && box->enabled("sound_save"));

        auto call = [&](const char* name, std::initializer_list<std::pair<const char*, Json>> a) {
            Json j = Json::object();
            for (auto& kv : a) j.set(kv.first, kv.second);
            return box->run(name, j);
        };
        auto r = call("sound_search", {{"query", Json("anything")}});
        CHECK(r.ok && has(r.text, "No sounds match") && has(r.text, "0 sounds"));

        // A sound sent with send_file is kept automatically.
        fs::create_directories(box->work_folder());
        write(box->work_folder() / "boom_2.wav", wav(300, 31));
        r = call("send_file", {{"path", Json("boom_2.wav")}, {"tags", Json("explosion, big")}, {"description", Json("A big boom")}});
        CHECK(r.ok && has(r.text, "![boom_2.wav](/api/media/") && has(r.text, "kept in the sound library as \"boom 2\""));
        CHECK(lib->count() == 1 && lib->search("explosion big boom")[0].source == "Made by Aether");
        // The same file again: still one entry.
        call("send_file", {{"path", Json("boom_2.wav")}});
        CHECK(lib->count() == 1);
        // Pictures and files are not sounds.
        write(box->work_folder() / "note.txt", "hello there, this is a file");
        r = call("send_file", {{"path", Json("note.txt")}});
        CHECK(r.ok && !has(r.text, "sound library") && lib->count() == 1);

        // Search and send.
        r = call("sound_search", {{"query", Json("boom")}});
        CHECK(r.ok && has(r.text, "boom 2") && has(r.text, "Made by Aether") && has(r.text, "tags: explosion, big"));
        const std::string id = lib->search("boom")[0].id;
        sent.clear();
        r = call("sound_send", {{"id", Json(id)}});
        CHECK(r.ok && has(r.text, "![boom 2](/api/media/" + id) && sent.size() == 1 && sent[0].rfind("wav:", 0) == 0);
        CHECK(lib->info(id)->uses == 1);
        CHECK(!call("sound_send", {{"id", Json("../etc")}}).ok);
        CHECK(!call("sound_send", {{"id", Json(std::string(32, 'b'))}}).ok);
        CHECK(!call("sound_send", {}).ok);

        // sound_save from the work folder.
        write(box->work_folder() / "zap.mp3", std::string(400, 'z'));
        r = call("sound_save", {{"path", Json("zap.mp3")}, {"name", Json("Zap")}, {"tags", Json("laser; short")}});
        CHECK(r.ok && has(r.text, "Saved") && lib->search("laser short zap").size() == 1);
        r = call("sound_save", {{"path", Json("zap.mp3")}, {"name", Json("Zap")}});
        CHECK(r.ok && has(r.text, "already in the library") && lib->count() == 2);
        CHECK(!call("sound_save", {{"path", Json("note.txt")}, {"name", Json("n")}}).ok);
        CHECK(!call("sound_save", {{"path", Json("../x.wav")}, {"name", Json("n")}}).ok);
        CHECK(!call("sound_save", {{"path", Json("missing.wav")}, {"name", Json("n")}}).ok);
        // Limit is respected.
        for (int i = 0; i < 6; ++i) lib->add(wav(100, 50 + i), "wav", "Fill " + std::to_string(i), {"fill"}, "", "x", err);
        r = call("sound_search", {{"query", Json("fill")}, {"limit", Json(3)}});
        CHECK(r.ok && has(r.text, "6 sounds match") && has(r.text, "showing 1 to 3") && has(r.text, "offset 3") && has(r.text, "Fill "));
        r = call("sound_search", {{"query", Json("fill")}, {"limit", Json(3)}, {"offset", Json(3)}});
        CHECK(r.ok && has(r.text, "showing 4 to 6") && !has(r.text, "for the next page"));
        r = call("sound_search", {{"query", Json("fill")}, {"offset", Json(50)}});
        CHECK(r.ok && has(r.text, "past the end"));
        // Switching the tool off refuses it.
        Json off = Json::object();
        off.set("sound_search", false);
        Json patch = Json::object();
        patch.set("on", off);
        box->update(patch);
        CHECK(!call("sound_search", {{"query", Json("boom")}}).ok);
        CHECK(ToolBox::note("sound_search", Json::object()) == "Looked through the sound library");
        // Without a library the tools say so.
        ToolBox bare(root / "bare");
        CHECK(!bare.run("sound_send", Json::object()).ok);
    }

    std::error_code ec;
    fs::remove_all(root, ec);
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
