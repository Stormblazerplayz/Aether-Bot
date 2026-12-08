// Tests for the notices: their ids, the short list the page reads, how each notice is cleaned and cut,
// the kinds the page knows, and the desktop balloon.
#include <string>

#include "check.h"
#include "json.h"
#include "notify.h"
#include "tests.h"

using namespace aether;

void test_notify() {
    // Ids count up from 1, and last() is the newest.
    Notifier notes;
    CHECK(notes.last() == 0);
    CHECK(notes.notify("Hello", "World") == 1);
    CHECK(notes.notify("Second", "Two") == 2);
    CHECK(notes.notify("Third", "Three", "work") == 3);
    CHECK(notes.last() == 3);

    // A page that has just opened asks for no items, only the last id.
    Json opened = notes.since(-1);
    CHECK(opened.at("last").integer() == 3);
    CHECK(opened.at("items").size() == 0);
    // From an id on: only the notices after it.
    Json after_first = notes.since(1);
    CHECK(after_first.at("items").size() == 2);
    CHECK(after_first.at("items").items()[0].at("id").integer() == 2);
    CHECK(notes.since(3).at("items").size() == 0);

    // What a notice holds.
    Json all = notes.since(0);
    CHECK(all.at("items").size() == 3);
    const Json& first = all.at("items").items()[0];
    CHECK(first.at("id").integer() == 1);
    CHECK(first.get_str("title") == "Hello" && first.get_str("text") == "World");
    CHECK(first.get_str("kind") == "info" && !first.get_str("ts").empty());

    // An empty title becomes the app's name. The title and the text are cut to their limits.
    Notifier cleaning;
    CHECK(cleaning.notify("", "x") == 1);
    CHECK(cleaning.notify("   ", "x") == 2);
    CHECK(cleaning.notify(std::string(100, 't'), std::string(300, 'x')) == 3);
    Json cleaned = cleaning.since(0);
    CHECK(cleaned.at("items").items()[0].get_str("title") == "Aether");
    CHECK(cleaned.at("items").items()[1].get_str("title") == "Aether");
    CHECK(cleaned.at("items").items()[2].get_str("title").size() == 60);
    CHECK(cleaned.at("items").items()[2].get_str("text").size() == 240);

    // Only the kinds the page knows are kept. Anything else is an ordinary notice.
    Notifier kinds;
    kinds.notify("a", "b", "reminder");
    kinds.notify("a", "b", "problem");
    kinds.notify("a", "b", "work");
    kinds.notify("a", "b", "shout");
    kinds.notify("a", "b", "");
    Json kind_list = kinds.since(0);
    CHECK(kind_list.at("items").items()[0].get_str("kind") == "reminder");
    CHECK(kind_list.at("items").items()[1].get_str("kind") == "problem");
    CHECK(kind_list.at("items").items()[2].get_str("kind") == "work");
    CHECK(kind_list.at("items").items()[3].get_str("kind") == "info");
    CHECK(kind_list.at("items").items()[4].get_str("kind") == "info");

    // The list keeps the last 60 only.
    Notifier many;
    for (int i = 0; i < 61; ++i) many.notify("Item", "text");
    CHECK(many.last() == 61);
    Json kept = many.since(0);
    CHECK(kept.at("items").size() == kMaxNotices);
    CHECK(kept.at("items").items()[0].at("id").integer() == 2);  // the first one has gone
    CHECK(kept.at("items").items()[59].at("id").integer() == 61);

    // The desktop balloon: once per notice while it is on, and never while it is off.
    Notifier shown;
    CHECK(shown.desktop_enabled());
    int balloons = 0;
    std::string balloon_title;
    shown.set_desktop([&balloons, &balloon_title](const std::string& title, const std::string&) {
        ++balloons;
        balloon_title = title;
    });
    shown.notify("Hi", "There");
    CHECK(balloons == 1 && balloon_title == "Hi");
    shown.set_desktop_enabled(false);
    CHECK(!shown.desktop_enabled());
    shown.notify("Quiet", "Only in the app");
    CHECK(balloons == 1);
    shown.set_desktop_enabled(true);
    shown.notify("", "Blank title");
    CHECK(balloons == 2 && balloon_title == "Aether");

    // The balloon is called outside the lock, so it may ask the notifier things.
    Notifier reentrant;
    long long seen_last = -1;
    reentrant.set_desktop([&reentrant, &seen_last](const std::string&, const std::string&) {
        seen_last = reentrant.last();
    });
    const long long id = reentrant.notify("Again", "Now");
    CHECK(seen_last == id);

    // No balloon set at all: the notice is still kept.
    Notifier plain;
    CHECK(plain.notify("Alone", "Fine") == 1);
    CHECK(plain.since(0).at("items").size() == 1);
}
