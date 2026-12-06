// Tests for the page's own choices (src/prefs.h): the rules for a name, what a change may hold, the limits, and the
// saved file (it comes back after a restart, a damaged one is put right, and a save that fails changes nothing).
#include <filesystem>
#include <string>
#include <system_error>
#include <utility>

#include "check.h"
#include "json.h"
#include "prefs.h"
#include "tests.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

namespace {

// {"set": {name: value}}, the way the page sends one change.
Json set_of(const std::string& name, Json value) {
    Json inner = Json::object();
    inner.set(name, std::move(value));
    Json patch = Json::object();
    patch.set("set", std::move(inner));
    return patch;
}

// What the engine says about a change: whether it was kept, and the reason when not.
struct Answer {
    PrefsResult result = PrefsResult::Refused;
    bool ok = false;  // kept
    size_t kept = 0;
    std::string problem;
};

Answer send(PagePrefs& prefs, const Json& patch) {
    Answer answer;
    answer.result = prefs.update(patch, answer.kept, answer.problem);
    answer.ok = answer.result == PrefsResult::Kept;
    return answer;
}

}  // namespace

void test_prefs() {
    // ---- the rules for a name
    CHECK(pref_name_problem("aether.draft.v1").empty());
    CHECK(pref_name_problem("aether.sound").empty());
    CHECK(pref_name_problem("aether.a").empty());
    CHECK(pref_name_problem("aether.under_score-dash.9").empty());
    CHECK(!pref_name_problem("").empty());
    CHECK(!pref_name_problem("aether.").empty());  // a prefix and nothing more
    CHECK(!pref_name_problem("aether").empty());
    CHECK(!pref_name_problem("draft").empty());
    CHECK(!pref_name_problem("Aether.draft").empty());  // small letters only
    CHECK(!pref_name_problem("aether.Draft").empty());
    CHECK(!pref_name_problem("aether.dra ft").empty());
    CHECK(!pref_name_problem("aether.dra/ft").empty());
    CHECK(!pref_name_problem("aether.dr\xC3\xA9").empty());
    CHECK(pref_name_problem("aether." + std::string(33, 'a')).empty());   // 40 characters: the most
    CHECK(!pref_name_problem("aether." + std::string(34, 'a')).empty());  // 41

    const fs::path dir = fs::temp_directory_path() / ("aether-test-" + new_id());
    const fs::path file = dir / "prefs.json";

    // ---- a change from the page, kept and read back
    {
        PagePrefs prefs(file);
        CHECK(prefs.all().is_object() && prefs.all().keys().empty());  // no file yet: nothing kept
        Answer first = send(prefs, set_of("aether.work.v1", Json("45")));
        CHECK(first.ok && first.kept == 1 && first.problem.empty());
        CHECK(prefs.all().get_str("aether.work.v1") == "45");
        CHECK(fs::exists(file));
        Json both = Json::object();
        Json inner = Json::object();
        inner.set("aether.research.v1", "{\"think\":true}");
        inner.set("aether.work.v1", "90");  // a name that is there is replaced
        both.set("set", std::move(inner));
        Answer second = send(prefs, both);
        CHECK(second.ok && second.kept == 2);
        CHECK(prefs.all().get_str("aether.work.v1") == "90");
        CHECK(prefs.all().get_str("aether.research.v1") == "{\"think\":true}");

        // Text that is awkward to write down comes back exactly: quotes, line breaks, a backslash, an emoji.
        const std::string awkward = "line one\nline \"two\" \\ \xF0\x9F\x9A\x80 \xC3\xA9 \t end";
        CHECK(send(prefs, set_of("aether.draft.v1", Json(awkward))).ok);
        CHECK(prefs.all().get_str("aether.draft.v1") == awkward);

        // A name that is sent with null is forgotten; one that was never there is no trouble.
        Answer forgot = send(prefs, set_of("aether.research.v1", Json()));
        CHECK(forgot.ok && forgot.kept == 2 && prefs.all().find("aether.research.v1") == nullptr);
        CHECK(send(prefs, set_of("aether.never.there", Json())).ok);
        CHECK(prefs.all().keys().size() == 2);
        CHECK(send(prefs, set_of("aether.empty.text", Json(""))).ok);  // empty text is a value, not a forgetting
        CHECK(prefs.all().find("aether.empty.text") != nullptr && prefs.all().get_str("aether.empty.text").empty());
    }
    {
        // Read back after a restart.
        PagePrefs again(file);
        CHECK(again.all().keys().size() == 3);
        CHECK(again.all().get_str("aether.work.v1") == "90");
        CHECK(again.all().get_str("aether.draft.v1") == "line one\nline \"two\" \\ \xF0\x9F\x9A\x80 \xC3\xA9 \t end");
        CHECK(again.all().find("aether.research.v1") == nullptr);
    }

    // ---- what a change may hold: all of it or none of it
    {
        PagePrefs prefs(dir / "rules.json");
        CHECK(send(prefs, set_of("aether.keep", Json("kept"))).ok);
        const std::string wrong_shape = "Send the choices as {\"set\": {name: text}}.";
        for (const Json& patch : {Json(true), Json("text"), Json::array(), Json::object(), Json(5)}) {
            Answer a = send(prefs, patch);
            CHECK(a.result == PrefsResult::Refused && a.problem == wrong_shape);
        }
        Json no_object = Json::object();
        no_object.set("set", Json::array());
        CHECK(!send(prefs, no_object).ok);
        no_object.set("set", Json("aether.x"));
        CHECK(!send(prefs, no_object).ok);
        Json other_field = Json::object();
        other_field.set("prefs", Json::object());  // not "set"
        CHECK(!send(prefs, other_field).ok);

        // A change with nothing in it is fine.
        Json empty = Json::object();
        empty.set("set", Json::object());
        Answer nothing = send(prefs, empty);
        CHECK(nothing.ok && nothing.kept == 1);

        // A name the rules refuse: the reason is the name's own reason.
        Answer bad_name = send(prefs, set_of("draft", Json("x")));
        CHECK(bad_name.result == PrefsResult::Refused && bad_name.problem == pref_name_problem("draft"));
        CHECK(!send(prefs, set_of("aether.Big", Json("x"))).ok);
        CHECK(!send(prefs, set_of(std::string("aether.") + std::string(40, 'a'), Json("x"))).ok);

        // A value that is not text (or null) is refused.
        for (const Json& value : {Json(5), Json(true), Json::object(), Json::array(), Json(1.5)}) {
            Answer a = send(prefs, set_of("aether.keep", value));
            CHECK(a.result == PrefsResult::Refused && a.problem == "A choice is kept as text. Send null to forget one.");
        }
        CHECK(prefs.all().get_str("aether.keep") == "kept");  // none of those changed anything

        // One bad entry spoils the whole change: the good one before it is not kept.
        Json mixed_inner = Json::object();
        mixed_inner.set("aether.fine", "yes");
        mixed_inner.set("aether.bad", Json(7));
        Json mixed = Json::object();
        mixed.set("set", std::move(mixed_inner));
        CHECK(!send(prefs, mixed).ok);
        CHECK(prefs.all().find("aether.fine") == nullptr);
        CHECK(prefs.all().keys().size() == 1);
    }

    // ---- the limits: one choice, all of them, and how many
    {
        PagePrefs prefs(dir / "limits.json");
        CHECK(send(prefs, set_of("aether.one", Json(std::string(kPrefValueBytes, 'x')))).ok);  // the most for one
        Answer too_big = send(prefs, set_of("aether.two", Json(std::string(kPrefValueBytes + 1, 'x'))));
        CHECK(too_big.result == PrefsResult::Refused && too_big.problem == "That choice is too big to keep.");
        CHECK(prefs.all().find("aether.two") == nullptr);
        // 1,000,000 + 999,000 and their names fit in 2,000,000; another 1,000 does not.
        CHECK(send(prefs, set_of("aether.two", Json(std::string(999000, 'y')))).ok);
        Answer too_much = send(prefs, set_of("aether.three", Json(std::string(1000, 'z'))));
        CHECK(too_much.result == PrefsResult::Refused && too_much.problem == "The choices are too big to keep.");
        CHECK(prefs.all().find("aether.three") == nullptr);
        // Making one smaller makes room.
        CHECK(send(prefs, set_of("aether.two", Json(std::string(10, 'y')))).ok);
        CHECK(send(prefs, set_of("aether.three", Json(std::string(1000, 'z')))).ok);
        CHECK(prefs.all().keys().size() == 3);
    }
    {
        PagePrefs prefs(dir / "many.json");
        for (size_t n = 0; n < kMaxPrefs; ++n) {
            CHECK(send(prefs, set_of("aether.k" + std::to_string(n), Json("v"))).ok);
        }
        CHECK(prefs.all().keys().size() == kMaxPrefs);
        Answer one_more = send(prefs, set_of("aether.extra", Json("v")));
        CHECK(one_more.result == PrefsResult::Refused && one_more.problem == "Too many choices are kept. The most is 24.");
        CHECK(send(prefs, set_of("aether.k3", Json("changed"))).ok);  // a name that is there can still change
        CHECK(prefs.all().get_str("aether.k3") == "changed");
        // Forgetting one and adding another in the same change is fine.
        Json swap_inner = Json::object();
        swap_inner.set("aether.k4", Json());
        swap_inner.set("aether.extra", "v");
        Json swap = Json::object();
        swap.set("set", std::move(swap_inner));
        Answer swapped = send(prefs, swap);
        CHECK(swapped.ok && swapped.kept == kMaxPrefs);
        CHECK(prefs.all().find("aether.k4") == nullptr && prefs.all().get_str("aether.extra") == "v");
    }

    // ---- the file: no write when nothing changed
    {
        PagePrefs prefs(dir / "quiet.json");
        CHECK(send(prefs, set_of("aether.same", Json("1"))).ok);
        std::error_code ec;
        fs::remove(dir / "quiet.json", ec);
        CHECK(send(prefs, set_of("aether.same", Json("1"))).ok);  // the same text again
        CHECK(!fs::exists(dir / "quiet.json"));
        CHECK(send(prefs, set_of("aether.same", Json("2"))).ok);  // a different one writes
        CHECK(fs::exists(dir / "quiet.json"));
    }

    // ---- the file: damaged, edited by hand, or too big
    {
        write_file_atomic(dir / "damaged.json", "{oops");
        PagePrefs prefs(dir / "damaged.json");
        CHECK(prefs.all().keys().empty());
        CHECK(send(prefs, set_of("aether.fresh", Json("1"))).ok);  // a change saves a good file in its place
        PagePrefs again(dir / "damaged.json");
        CHECK(again.all().get_str("aether.fresh") == "1");
    }
    {
        write_file_atomic(dir / "shape.json", R"JSON({"prefs":["aether.a"]})JSON");
        CHECK(PagePrefs(dir / "shape.json").all().keys().empty());
        write_file_atomic(dir / "shape2.json", R"JSON(["aether.a"])JSON");
        CHECK(PagePrefs(dir / "shape2.json").all().keys().empty());
        write_file_atomic(dir / "shape3.json", "");
        CHECK(PagePrefs(dir / "shape3.json").all().keys().empty());
    }
    {
        // Entries the rules refuse are left out when the file is read; the good ones stay.
        Json list = Json::object();
        list.set("aether.ok", "fine");
        list.set("bad name", "2");
        list.set("aether.number", 5);
        list.set("aether.null", Json());
        list.set("Aether.upper", "3");
        list.set("aether.big", std::string(kPrefValueBytes + 1, 'x'));
        list.set("aether.also.ok", "");
        Json saved = Json::object();
        saved.set("prefs", std::move(list));
        write_file_atomic(dir / "tidy.json", saved.dump());
        PagePrefs prefs(dir / "tidy.json");
        CHECK(prefs.all().keys().size() == 2);
        CHECK(prefs.all().get_str("aether.ok") == "fine" && prefs.all().find("aether.also.ok") != nullptr);
    }
    {
        // A file with more than the most is cut to the most (the first ones stay).
        Json list = Json::object();
        for (size_t n = 0; n < kMaxPrefs + 6; ++n) list.set("aether.n" + std::to_string(n), "v");
        Json saved = Json::object();
        saved.set("prefs", std::move(list));
        write_file_atomic(dir / "toomany.json", saved.dump());
        PagePrefs prefs(dir / "toomany.json");
        CHECK(prefs.all().keys().size() == kMaxPrefs);
        CHECK(prefs.all().find("aether.n0") != nullptr && prefs.all().find("aether.n23") != nullptr);
        CHECK(prefs.all().find("aether.n24") == nullptr);
    }
    {
        // A file that is too big in all keeps what fits.
        Json list = Json::object();
        list.set("aether.a", std::string(kPrefValueBytes, 'a'));
        list.set("aether.b", std::string(kPrefValueBytes, 'b'));
        list.set("aether.c", "small");
        Json saved = Json::object();
        saved.set("prefs", std::move(list));
        write_file_atomic(dir / "huge.json", saved.dump());
        PagePrefs prefs(dir / "huge.json");
        CHECK(prefs.all().find("aether.a") != nullptr);
        CHECK(prefs.all().find("aether.b") == nullptr);  // 2,000,000 and its name would not fit
        CHECK(prefs.all().get_str("aether.c") == "small");
    }

    // ---- the save fails (a file is in the way of the folder): the page gets the reason, and nothing changes
    {
        write_file_atomic(dir / "blocker", "not a folder");
        PagePrefs blocked(dir / "blocker" / "prefs.json");
        Answer a = send(blocked, set_of("aether.x", Json("1")));
        CHECK(a.result == PrefsResult::NotSaved && a.problem == "Your choices could not be saved on this PC.");
        CHECK(blocked.all().keys().empty());
        // The same file can be written once the way is clear: nothing was half done.
        std::error_code clear;
        fs::remove(dir / "blocker", clear);
        CHECK(send(blocked, set_of("aether.x", Json("1"))).ok);
        CHECK(blocked.all().get_str("aether.x") == "1");
    }

    std::error_code ec;
    fs::remove_all(dir, ec);
}
