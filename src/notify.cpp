#include "notify.h"

#include "messages.h"
#include "util.h"

namespace aether {

void Notifier::set_desktop(Desktop show) {
    std::lock_guard<std::mutex> guard(lock_);
    desktop_ = std::move(show);
}

void Notifier::set_desktop_enabled(bool on) {
    std::lock_guard<std::mutex> guard(lock_);
    desktop_on_ = on;
}

bool Notifier::desktop_enabled() const {
    std::lock_guard<std::mutex> guard(lock_);
    return desktop_on_;
}

long long Notifier::notify(const std::string& title, const std::string& text, const std::string& kind) {
    std::string clean_title = clean_line(title, kNoticeTitleChars);
    if (clean_title.empty()) clean_title = "Aether";
    const std::string clean_text = clean_line(text, kNoticeTextChars);
    Desktop show;
    long long id = 0;
    {
        std::lock_guard<std::mutex> guard(lock_);
        id = next_++;
        Json item = Json::object();
        item.set("id", id);
        item.set("title", clean_title);
        item.set("text", clean_text);
        item.set("kind", kind);
        item.set("ts", now_iso());
        items_.push_back(std::move(item));
        while (items_.size() > kMaxNotices) items_.pop_front();
        if (desktop_on_) show = desktop_;
    }
    // Outside the lock: the window may take a moment, and may call back.
    if (show) show(clean_title, clean_text);
    return id;
}

Json Notifier::since(long long after) const {
    std::lock_guard<std::mutex> guard(lock_);
    Json out = Json::object();
    Json items = Json::array();
    if (after >= 0) {
        for (const Json& item : items_) {
            if (item.at("id").integer() > after) items.push(item);
        }
    }
    out.set("last", next_ - 1);
    out.set("items", std::move(items));
    return out;
}

long long Notifier::last() const {
    std::lock_guard<std::mutex> guard(lock_);
    return next_ - 1;
}

}  // namespace aether
