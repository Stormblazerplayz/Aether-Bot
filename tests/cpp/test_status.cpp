// Tests the status file Nimbus reads: its text, and when it is written (on change, or every 5 seconds).
#include <cstdio>
#include <filesystem>
#include <string>

#include "json.h"
#include "status.h"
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

int main() {
    // The text: busy flag, title and time, as JSON.
    Json busy;
    CHECK(Json::parse(status_text(true, "Trip plan", 1000), busy));
    CHECK(busy.at("busy").boolean(false) == true);
    CHECK(busy.get_str("title") == "Trip plan");
    CHECK(busy.at("updated").integer() == 1000);
    Json idle;
    CHECK(Json::parse(status_text(false, "", 5), idle));
    CHECK(idle.at("busy").boolean(true) == false);
    CHECK(idle.get_str("title").empty());
    Json quoted;
    CHECK(Json::parse(status_text(false, "say \"hi\"\n", 1), quoted));
    CHECK(quoted.get_str("title") == "say \"hi\"\n");  // quotes and new lines survive the round trip

    // The writes: first write always; the same state within 5 seconds is skipped; a change is written at once;
    // after 5 seconds the same state is written again so the time stays fresh.
    const std::filesystem::path dir = std::filesystem::temp_directory_path() / "aether-status-test";
    std::filesystem::create_directories(dir);
    const std::filesystem::path file = dir / "status.json";
    StatusWriter w;
    CHECK(write_status(file, false, "Chat", 10000, w));
    CHECK(!write_status(file, false, "Chat", 12000, w));           // same, within 5 s
    CHECK(write_status(file, true, "Chat", 12500, w));             // busy changed
    CHECK(!write_status(file, true, "Chat", 13000, w));            // same again
    CHECK(write_status(file, true, "Other chat", 13100, w));       // title changed
    CHECK(!write_status(file, true, "Other chat", 16000, w));      // within 5 s of 13100
    CHECK(write_status(file, true, "Other chat", 18200, w));       // 5 s passed: refreshed
    std::string text;
    CHECK(read_file(file, text));
    Json saved;
    CHECK(Json::parse(text, saved));
    CHECK(saved.at("busy").boolean(false) == true);
    CHECK(saved.get_str("title") == "Other chat");
    CHECK(saved.at("updated").integer() == 18200);
    std::filesystem::remove_all(dir);

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
