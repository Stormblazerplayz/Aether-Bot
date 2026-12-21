// Tests the ETA line: the Eastern clock with exact numbers, the line for each work state, detection of an ETA line that
// is already there, and the fix-up of a reply.
#include <cstdint>
#include <cstdio>
#include <string>

#include "eta.h"

using namespace aether::eta;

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
    // Known epoch values (UTC).
    CHECK(epoch_utc(1970, 1, 1, 0, 0, 0) == 0);
    CHECK(epoch_utc(2000, 3, 1, 0, 0, 0) == 951868800);
    CHECK(epoch_utc(2026, 1, 1, 0, 0, 0) == 1767225600);

    // The Eastern clock, 12-hour, exact. Dec 21 00:10:49 UTC is 7:10 PM on Dec 20 in Eastern time.
    CHECK(clock_est(epoch_utc(2026, 12, 21, 0, 10, 49)) == "7:10 PM EST");
    CHECK(clock_est(epoch_utc(2026, 12, 21, 4, 30, 0)) == "11:30 PM EST");
    CHECK(clock_est(epoch_utc(2026, 12, 21, 4, 59, 59)) == "11:59 PM EST");
    CHECK(clock_est(epoch_utc(2026, 12, 21, 5, 0, 0)) == "12:00 AM EST");
    CHECK(clock_est(epoch_utc(2026, 12, 21, 12, 0, 0)) == "7:00 AM EST");
    CHECK(clock_est(epoch_utc(2026, 12, 21, 16, 59, 59)) == "11:59 AM EST");
    CHECK(clock_est(epoch_utc(2026, 12, 21, 17, 5, 0)) == "12:05 PM EST");
    CHECK(clock_est(0) == "7:00 PM EST");  // 1970-01-01 00:00 UTC is the evening before in Eastern time

    const int64_t now = epoch_utc(2026, 12, 21, 0, 10, 49);  // 7:10 PM EST

    // The line for each work state.
    CHECK(eta_line(Work::none, now, 30).empty());
    CHECK(eta_line(Work::started, now, 30) == "ETA: 7:40 PM EST (estimate)");
    CHECK(eta_line(Work::finished, now, 30) == "ETA: done at 7:10 PM EST");
    CHECK(eta_line(Work::started, now, 45) == "ETA: 7:55 PM EST (estimate)");
    // The estimate crosses midnight: 04:45 UTC is 11:45 PM; plus 30 minutes is 12:15 AM.
    CHECK(eta_line(Work::started, epoch_utc(2026, 12, 21, 4, 45, 0), 30) == "ETA: 12:15 AM EST (estimate)");

    // Detection of an ETA line that is already in the reply.
    CHECK(has_eta_line("Done.\n\nETA: 7:40 PM EST"));
    CHECK(has_eta_line("**ETA:** 7:40 PM EST"));
    CHECK(has_eta_line("eta: 11:05 am est"));
    CHECK(has_eta_line("Built it.\n- ETA: 9:00 AM EST"));
    CHECK(!has_eta_line("eta: soon"));
    CHECK(!has_eta_line("The ETA is 7:40 PM EST."));
    CHECK(!has_eta_line("Read the ETA: 7:40"));
    CHECK(!has_eta_line(""));

    // The fix-up: a line is added when the work needs one and the reply has none.
    CHECK(ensure_eta("Built the page.", Work::started, now, 30) == "Built the page.\n\nETA: 7:40 PM EST (estimate)");
    CHECK(ensure_eta("Built it.  \n\n", Work::finished, now, 30) == "Built it.\n\nETA: done at 7:10 PM EST");
    CHECK(ensure_eta("", Work::started, now, 30) == "ETA: 7:40 PM EST (estimate)");
    CHECK(ensure_eta("Still going.", Work::started, now, 45) == "Still going.\n\nETA: 7:55 PM EST (estimate)");
    // A reply that already has its line, or has no work, is left exactly as it is.
    CHECK(ensure_eta("Built the page.\n\nETA: 8:00 PM EST", Work::started, now, 30) == "Built the page.\n\nETA: 8:00 PM EST");
    CHECK(ensure_eta("Just a fact.", Work::none, now, 30) == "Just a fact.");

    // The rule text the default system prompt carries.
    CHECK(rule_text().find("ETA:") != std::string::npos);
    CHECK(rule_text().find("12-hour") != std::string::npos);
    CHECK(rule_text().find("EST") != std::string::npos);

    std::printf("%d of %d checks passed\n", g_checks - g_failed, g_checks);
    std::printf(g_failed ? "ETA TESTS FAILED\n" : "ETA TESTS OK\n");
    return g_failed ? 1 : 0;
}
