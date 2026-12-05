// Notifications: what a bot tells the person on purpose (its notify tool, a reminder) and what the app says when long
// work is over.
//
// Every notice goes in a short list the page asks for every second or two (GET /api/notices), which is where the
// in-app toast and the notch come from. The desktop balloon is the window's job and is passed in as a function, so the
// tests (and a window that is never shown) simply have none.
#pragma once

#include <deque>
#include <functional>
#include <mutex>
#include <string>

#include "json.h"

namespace aether {

inline constexpr size_t kMaxNotices = 60;       // the page only needs the recent ones
inline constexpr size_t kNoticeTitleChars = 60;
inline constexpr size_t kNoticeTextChars = 240;

class Notifier {
public:
    using Desktop = std::function<void(const std::string& title, const std::string& text)>;

    // Shown on the desktop as well as in the app. Called on whatever thread notifies, so it must be quick.
    void set_desktop(Desktop show);
    // Off: the app's own toast still shows, the desktop balloon does not.
    void set_desktop_enabled(bool on);
    bool desktop_enabled() const;

    // kind is a short word the page picks an icon and a sound by: "info", "reminder", "work" or "problem".
    // The title and text are cleaned and cut. Returns the notice's id (1, 2, 3, ...).
    long long notify(const std::string& title, const std::string& text, const std::string& kind = "info");

    // {last: id of the newest notice, items: [notices after the id given]}. Pass -1 to get no items, only last (what a
    // page does when it opens: it wants what happens from now on).
    Json since(long long after) const;
    long long last() const;

private:
    mutable std::mutex lock_;
    std::deque<Json> items_;
    long long next_ = 1;
    bool desktop_on_ = true;
    Desktop desktop_;
};

}  // namespace aether
