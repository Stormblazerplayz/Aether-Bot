#include "eta.h"

#include <cctype>

namespace aether::eta {

namespace {

constexpr int64_t kEasternOffsetSeconds = -5 * 3600;  // EST is UTC-5; daylight time is not applied

// Days from 1970-01-01 to a civil date in the Gregorian calendar (Howard Hinnant's method).
int64_t days_from_civil(int64_t year, int64_t month, int64_t day) {
    const int64_t y = month <= 2 ? year - 1 : year;
    const int64_t era = (y >= 0 ? y : y - 399) / 400;
    const int64_t yoe = y - era * 400;
    const int64_t doy = (153 * (month > 2 ? month - 3 : month + 9) + 2) / 5 + day - 1;
    const int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + doe - 719468;
}

// The line with bold, italic, code and quote marks removed, lower-cased, and bullets or spaces cut from the front.
std::string plain_start(const std::string& line) {
    std::string out;
    for (char c : line) {
        if (c == '*' || c == '_' || c == '`' || c == '"' || c == '#') continue;
        out.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(c))));
    }
    size_t i = 0;
    while (i < out.size() && (out[i] == ' ' || out[i] == '\t' || out[i] == '-' || out[i] == '>')) ++i;
    return out.substr(i);
}

std::string rtrim(const std::string& text) {
    size_t end = text.size();
    while (end > 0 && (text[end - 1] == ' ' || text[end - 1] == '\t' || text[end - 1] == '\r' || text[end - 1] == '\n')) --end;
    return text.substr(0, end);
}

}  // namespace

int64_t epoch_utc(int year, int month, int day, int hour, int minute, int second) {
    return days_from_civil(year, month, day) * 86400 + static_cast<int64_t>(hour) * 3600 +
           static_cast<int64_t>(minute) * 60 + second;
}

std::string clock_est(int64_t epoch_seconds) {
    int64_t day_seconds = (epoch_seconds + kEasternOffsetSeconds) % 86400;
    if (day_seconds < 0) day_seconds += 86400;
    const int hours24 = static_cast<int>(day_seconds / 3600);
    const int minutes = static_cast<int>((day_seconds % 3600) / 60);
    int hour12 = hours24 % 12;
    if (hour12 == 0) hour12 = 12;
    std::string out = std::to_string(hour12) + ":";
    if (minutes < 10) out += "0";
    out += std::to_string(minutes);
    out += hours24 < 12 ? " AM EST" : " PM EST";
    return out;
}

bool has_eta_line(const std::string& reply) {
    size_t pos = 0;
    while (pos <= reply.size()) {
        size_t end = reply.find('\n', pos);
        if (end == std::string::npos) end = reply.size();
        const std::string line = plain_start(reply.substr(pos, end - pos));
        if (line.compare(0, 4, "eta:") == 0) {
            for (char c : line)
                if (c >= '0' && c <= '9') return true;
        }
        pos = end + 1;
    }
    return false;
}

std::string eta_line(Work work, int64_t now_epoch, int estimate_minutes) {
    if (work == Work::none) return std::string();
    if (work == Work::finished) return "ETA: done at " + clock_est(now_epoch);
    return "ETA: " + clock_est(now_epoch + static_cast<int64_t>(estimate_minutes) * 60) + " (estimate)";
}

std::string ensure_eta(const std::string& reply, Work work, int64_t now_epoch, int estimate_minutes) {
    if (work == Work::none || has_eta_line(reply)) return reply;
    const std::string line = eta_line(work, now_epoch, estimate_minutes);
    const std::string body = rtrim(reply);
    if (body.empty()) return line;
    return body + "\n\n" + line;
}

std::string rule_text() {
    return "When you start work, or report on work you did, end your reply with one line that starts with \"ETA:\" "
           "and gives the time you expect the work to be finished, in Eastern time (EST) on a 12-hour clock, for example "
           "\"ETA: 7:40 PM EST\". When the work is finished, end with the line \"ETA: done at <time> EST\" instead. "
           "An answer that starts and reports no work gets no ETA line.";
}

}  // namespace aether::eta
