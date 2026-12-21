// The ETA line on replies that start or report work. Pure: no clock of its own and no files, so it is tested on its own.
//
// Times are Eastern Standard Time (EST), a fixed UTC-5 with no daylight saving, on a 12-hour clock: "7:10 PM EST".
// A reply that ran tools or ended a thread step gets its line when the model left it out (ensure_eta). A reply with no
// work gets nothing added.
#pragma once

#include <cstdint>
#include <string>

namespace aether::eta {

// The estimate used for an ETA line that has to be added to work that is not finished yet.
inline constexpr int kDefaultEstimateMinutes = 30;

enum class Work { none, started, finished };

// Seconds since 1970-01-01 UTC for a calendar date and time given in UTC.
int64_t epoch_utc(int year, int month, int day, int hour, int minute, int second);

// The Eastern clock for a moment, 12-hour: "7:10 PM EST". Hours are never 0; minutes always have two digits.
std::string clock_est(int64_t epoch_seconds);

// True when a line of the reply starts with "ETA:" (any letter case, after bold marks, bullets or quotes) and has a digit
// in it, so "ETA: soon" does not count as an ETA line.
bool has_eta_line(const std::string& reply);

// "ETA: done at 7:10 PM EST" for finished work, "ETA: 7:40 PM EST (estimate)" for started work, and "" for no work.
std::string eta_line(Work work, int64_t now_epoch, int estimate_minutes);

// The reply with its trailing spaces cut, then a blank line and the ETA line, when the work needs one and the reply has
// none. A reply that already has an ETA line, or has no work, comes back unchanged.
std::string ensure_eta(const std::string& reply, Work work, int64_t now_epoch, int estimate_minutes);

// The rule the default system prompt carries, so the model writes the line itself.
std::string rule_text();

}  // namespace aether::eta
