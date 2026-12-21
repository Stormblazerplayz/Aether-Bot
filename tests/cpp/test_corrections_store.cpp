// Tests the corrections files: a missing file, a refused change that saves nothing, pictures that are only saved after
// the check passes, the rules written into each answer, damaged and repaired files kept as copies, and eight threads
// adding at once without losing one change.
#include <atomic>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <optional>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "corrections.h"
#include "corrections_store.h"
#include "util.h"

using namespace aether;
using namespace aether::corrections;
namespace store = aether::corrections_store;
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

static const std::string kNow = "2026-12-20T23:05:00.000Z";
static const std::string kLater = "2026-12-20T23:06:00.123Z";

static size_t count_files(const fs::path& folder, const std::string& prefix) {
    size_t n = 0;
    std::error_code ec;
    if (!fs::exists(folder, ec)) return 0;
    for (const auto& entry : fs::directory_iterator(folder, ec)) {
        if (entry.path().filename().string().rfind(prefix, 0) == 0) ++n;
    }
    return n;
}

int main() {
    const fs::path root = fs::temp_directory_path() /
                          ("aether-corrections-test-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
    fs::remove_all(root);
    fs::create_directories(root);

    // ---- no file yet: an empty board, nothing written, no rules to send
    Board empty = store::load(root);
    CHECK(empty.items.empty());
    CHECK(!fs::exists(store::file_of(root)));
    CHECK(store::rules_for_answer(root, kNow).empty());
    CHECK(!fs::exists(store::file_of(root)));  // an answer with no rules writes nothing

    // ---- add through mutate: saved; a refused add saves nothing
    Outcome o = store::mutate(root, [](Board& b) { return add(b, "Settings", "p", "Keep buttons above the footer", kNow); });
    CHECK(o.ok);
    CHECK(o.id == "C1");
    CHECK(fs::exists(store::file_of(root)));
    const auto size_after_add = fs::file_size(store::file_of(root));
    o = store::mutate(root, [](Board& b) { return add(b, "", "p", "r", kNow); });
    CHECK(!o.ok);
    CHECK(fs::file_size(store::file_of(root)) == size_after_add);
    CHECK(store::load(root).items.size() == 1);

    // ---- a picture is only saved after a fix: the open item is refused and no folder is made
    o = store::attach_picture(root, "C1", "PNGDATA", "png", kLater);
    CHECK(!o.ok);
    CHECK(o.error == "Mark C1 fixed before you attach a picture.");
    CHECK(!fs::exists(store::pictures_of(root)));
    o = store::mutate(root, [](Board& b) { return fix(b, "C1", "Moved the Save button above the footer", kNow); });
    CHECK(o.ok);

    // The bytes can be anything, including zero and high bytes: they are stored exactly.
    const std::string bytes = std::string("\x89PNG\r\n\x1a\n", 8) + std::string("\0\xff\x10 binary", 10);
    o = store::attach_picture(root, "C1", bytes, "exe", kLater);  // a type we do not take
    CHECK(!o.ok);
    CHECK(o.error == "Only PNG, JPEG, GIF and WEBP pictures can be attached.");
    CHECK(count_files(store::pictures_of(root), "") == 0);

    o = store::attach_picture(root, "C1", bytes, "png", kLater);
    CHECK(o.ok);
    CHECK(o.id == "C1");
    Board after = store::load(root);
    CHECK(find(after, "C1")->status == "verified");
    CHECK(find(after, "C1")->picture == "C1-20261220230600123.png");
    const fs::path saved = store::pictures_of(root) / "C1-20261220230600123.png";
    CHECK(fs::exists(saved));
    std::string read_back;
    CHECK(read_file(saved, read_back));
    CHECK(read_back == bytes);
    CHECK(store::picture_file(root, "C1-20261220230600123.png").has_value());
    CHECK(!store::picture_file(root, "../corrections.json").has_value());
    CHECK(!store::picture_file(root, "missing.png").has_value());

    // A second picture for the same id and time gets a new name, and the first picture is kept.
    o = store::mutate(root, [](Board& b) { return reopen(b, "C1", kLater); });
    CHECK(o.ok);
    o = store::mutate(root, [](Board& b) { return fix(b, "C1", "Changed it again", kLater); });
    CHECK(o.ok);
    o = store::attach_picture(root, "C1", "SECOND", "png", kLater);
    CHECK(o.ok);
    CHECK(fs::exists(store::pictures_of(root) / "C1-20261220230600123-2.png"));
    CHECK(fs::exists(saved));
    CHECK(count_files(store::pictures_of(root), "C1-") == 2);

    // ---- rules for an answer: the rules are returned and the check is written
    const std::string rules = store::rules_for_answer(root, kLater);
    CHECK(rules.find("- C1 (verified): where: Settings. Rule: Keep buttons above the footer.\n") != std::string::npos);
    Board checked = store::load(root);
    CHECK(checked.checks == 1);
    CHECK(checked.last_check == kLater);
    CHECK(checked.last_rules == 1);

    // ---- a damaged file is kept as a copy and replaced by an empty board
    {
        std::ofstream out(store::file_of(root), std::ios::binary | std::ios::trunc);
        out << "{ this is not json";
    }
    Board damaged = store::load(root);
    CHECK(damaged.items.empty());
    CHECK(count_files(root, "corrections-damaged-") == 1);
    CHECK(store::load(root).items.empty());
    CHECK(count_files(root, "corrections-damaged-") == 1);  // the file is valid now, so no second copy

    // ---- a file with a bad item is repaired: the good item stays, the copy is kept once
    {
        std::ofstream out(store::file_of(root), std::ios::binary | std::ios::trunc);
        out << R"JSON({"counter": 2, "items": [
          {"id": "C1", "view": "Header", "problem": "p", "rule": "Rule A", "status": "open", "log": []},
          {"id": "C2", "view": "", "problem": "p", "rule": "Rule B", "status": "open"}
        ]})JSON";
    }
    Board repaired = store::load(root);
    CHECK(repaired.items.size() == 1);
    CHECK(repaired.repaired == 1);  // this read left one item out, and the repaired file was saved
    CHECK(repaired.counter == 2);
    CHECK(count_files(root, "corrections-repaired-") == 1);
    Board clean = store::load(root);
    CHECK(clean.items.size() == 1);
    CHECK(clean.repaired == 0);  // the saved file reads back with nothing left out
    CHECK(count_files(root, "corrections-repaired-") == 1);  // so no second copy

    // ---- eight threads, fifty adds each: every add is kept, the ids are unique, and the counter ends at 402
    // (C1 from the repaired file, then C3 to C402 from the threads; C2 was left out and its number is not reused).
    {
        std::vector<std::thread> threads;
        std::atomic<int> failures{0};
        for (int t = 0; t < 8; ++t) {
            threads.emplace_back([&root, &failures, t] {
                for (int i = 0; i < 50; ++i) {
                    Outcome r = store::mutate(root, [t, i](Board& b) {
                        return add(b, "Thread " + std::to_string(t), "p", "Rule " + std::to_string(i), now_iso());
                    });
                    if (!r.ok) ++failures;
                }
            });
        }
        for (auto& th : threads) th.join();
        CHECK(failures.load() == 0);
        Board all = store::load(root);
        CHECK(all.items.size() == 401);  // C1 from the file, and the 400 from the threads
        CHECK(all.counter == 402);
        std::set<std::string> ids;
        for (const Item& it : all.items) ids.insert(it.id);
        CHECK(ids.size() == 401);
    }

    fs::remove_all(root);
    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed == 0 ? 0 : 1;
}
