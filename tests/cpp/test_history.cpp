// Tests the history cut on in-memory chats. Runs on any system.
#include <cstdio>
#include <string>

#include "history.h"
#include "json.h"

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

static Json msg(const char* role, const std::string& text) {
    Json m = Json::object();
    m.set("role", role);
    m.set("text", text);
    return m;
}

static Json chat(std::initializer_list<Json> list) {
    Json arr = Json::array();
    for (const Json& m : list) arr.push(m);
    return arr;
}

// ---- without_old_noise: the leftovers of earlier builds leave the one chat, the rest stays in order.
static Json hidden_msg(const char* role, const std::string& text) {
    Json m = msg(role, text);
    m.set("hidden", Json(true));
    return m;
}

static void test_old_noise() {
    Json input = Json::array();
    input.push(hidden_msg("user", "Say hello."));                                   // old auto-hello: drop
    input.push(msg("assistant", "Hello, I am Lightning. What is your job?"));      // its reply: drop
    input.push(msg("user", "hi"));                                                 // a real message: keep
    input.push(msg("assistant", "Hi! What can I do?"));                            // a real reply: keep
    input.push(msg("assistant", "   "));                                           // error only: drop
    input.push(msg("assistant", "Hello, I am Lightning again."));                  // old greeting: drop
    input.push(msg("user", "Plan my week"));                                       // keep
    input.push(msg("assistant", "Here is a plan."));                               // keep, not after a hidden one
    Json out = without_old_noise(input);
    CHECK(out.items().size() == 4);
    CHECK(out.items()[0].get_str("text") == "hi");
    CHECK(out.items()[1].get_str("text") == "Hi! What can I do?");
    CHECK(out.items()[2].get_str("text") == "Plan my week");
    CHECK(out.items()[3].get_str("text") == "Here is a plan.");
    CHECK(without_old_noise(Json::array()).items().empty());
    CHECK(without_old_noise(out).items().size() == 4);  // running it again changes nothing
}

int main() {
    test_old_noise();
    // Everything fits: nothing is cut.
    Json small = chat({msg("user", "aa"), msg("assistant", "bb"), msg("user", "cc")});
    CHECK(trim_history(small, 100).size() == 3);

    // Only the newest messages that fit are kept: 2 + 2 + 2 = 6 bytes fit in 6, the older one is dropped.
    Json five = chat({msg("user", "11"), msg("assistant", "22"), msg("user", "33"), msg("assistant", "44"), msg("user", "55")});
    Json cut = trim_history(five, 6);
    CHECK(cut.size() == 3);
    CHECK(cut.size() == 3 && cut.items()[0].get_str("text") == "33");
    CHECK(cut.size() == 3 && cut.items()[2].get_str("text") == "55");

    // A cut that would start with a reply moves on to the next person's message.
    Json reply_first = chat({msg("user", "aaaa"), msg("assistant", "bb"), msg("user", "cc")});
    Json moved = trim_history(reply_first, 4);  // "bb" + "cc" = 4 fits, but it starts with a reply
    CHECK(moved.size() == 1);
    CHECK(moved.size() == 1 && moved.items()[0].get_str("text") == "cc");

    // The newest message is kept even when it alone is over the limit.
    Json huge = chat({msg("user", "old"), msg("user", "0123456789")});
    Json kept = trim_history(huge, 3);
    CHECK(kept.size() == 1);
    CHECK(kept.size() == 1 && kept.items()[0].get_str("text") == "0123456789");

    // Nothing in, nothing out.
    CHECK(trim_history(Json::array(), 10).size() == 0);

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
