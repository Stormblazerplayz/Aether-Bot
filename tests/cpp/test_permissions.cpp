// Tests the default permissions: connector tools decided by the server's hints, thread actions decided by name, and the
// stricter setting that asks for everything.
#include <cstdio>
#include <string>

#include "permissions.h"

using namespace aether::permissions;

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
    // Connector tools with the stricter setting off: read-only and not-destructive run; destructive or unknown asks.
    CHECK(connector_default(true, Hint::unknown, false) == "allow");
    CHECK(connector_default(true, Hint::not_destructive, false) == "allow");
    CHECK(connector_default(false, Hint::not_destructive, false) == "allow");
    CHECK(connector_default(false, Hint::destructive, false) == "ask");
    CHECK(connector_default(false, Hint::unknown, false) == "ask");
    CHECK(connector_default(true, Hint::destructive, false) == "allow");  // read-only means no change, whatever the hint

    // The stricter setting asks for every connector tool, read-only ones too.
    CHECK(connector_default(true, Hint::unknown, true) == "ask");
    CHECK(connector_default(false, Hint::not_destructive, true) == "ask");
    CHECK(connector_default(false, Hint::destructive, true) == "ask");

    // Thread actions with the stricter setting off: create, model and message run; delete asks; other names ask.
    CHECK(thread_default("create", false) == "allow");
    CHECK(thread_default("model", false) == "allow");
    CHECK(thread_default("message", false) == "allow");
    CHECK(thread_default("delete", false) == "ask");
    CHECK(thread_default("fly", false) == "ask");
    CHECK(thread_default("", false) == "ask");

    // The stricter setting asks for all four thread actions.
    CHECK(thread_default("create", true) == "ask");
    CHECK(thread_default("model", true) == "ask");
    CHECK(thread_default("message", true) == "ask");
    CHECK(thread_default("delete", true) == "ask");

    std::printf("%d of %d checks passed\n", g_checks - g_failed, g_checks);
    std::printf(g_failed ? "PERMISSIONS TESTS FAILED\n" : "PERMISSIONS TESTS OK\n");
    return g_failed ? 1 : 0;
}
