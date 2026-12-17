// Tests the agent board: creating, switching the model of, silently messaging and deleting threads, the permission
// table and pending requests, which threads are due for a step, and the saved form.
#include <cstdio>
#include <string>

#include "agent.h"
#include "json.h"

using namespace aether;
using namespace aether::agent;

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

static const ModelCheck kValid = [](const std::string& m) { return m == "claude-haiku-5-5" || m == "local:gguf:a.gguf"; };

int main() {
    // Defaults: create, model and message are allowed; delete asks.
    Board b;
    CHECK(permission_of(b, "create") == "allow");
    CHECK(permission_of(b, "model") == "allow");
    CHECK(permission_of(b, "message") == "allow");
    CHECK(permission_of(b, "delete") == "ask");
    CHECK(!set_permission(b, "fly", "allow"));
    CHECK(!set_permission(b, "delete", "maybe"));

    // Create: a goal and a real model are needed; the title is the first line.
    CHECK(!create_thread(b, "   ", "claude-haiku-5-5", 1000, kValid).ok);
    CHECK(create_thread(b, "x", "gpt-9", 1000, kValid).error == "That model is not one Aether knows.");
    Result made = create_thread(b, "Summarise my notes\nand list the open to-dos", "claude-haiku-5-5", 1000, kValid);
    CHECK(made.ok && made.id == "t1");
    CHECK(b.threads.size() == 1 && b.threads[0].title == "Summarise my notes");
    CHECK(b.threads[0].goal == "Summarise my notes\nand list the open to-dos");
    CHECK(b.threads[0].status == "active" && b.threads[0].created_ms == 1000);

    // Switch the model.
    CHECK(set_model(b, "t1", "local:gguf:a.gguf", 2000, kValid).ok);
    CHECK(b.threads[0].model == "local:gguf:a.gguf" && b.threads[0].updated_ms == 2000);
    CHECK(!set_model(b, "t1", "nope", 2100, kValid).ok);
    CHECK(b.threads[0].model == "local:gguf:a.gguf");
    CHECK(set_model(b, "t9", "claude-haiku-5-5", 2100, kValid).error == "There is no such thread.");

    // A silent message lands in the inbox and makes no pending request.
    CHECK(message(b, "t1", "", "also check Friday", 3000).ok);
    CHECK(b.threads[0].inbox.size() == 1 && b.threads[0].inbox[0].from == "aether" && !b.threads[0].inbox[0].read);
    CHECK(b.pending.empty());
    CHECK(!message(b, "t1", "you", "  ", 3100).ok);
    for (int i = 0; i < 60; ++i) message(b, "t1", "you", "m" + std::to_string(i), 3200 + i);
    CHECK(b.threads[0].inbox.size() == kMaxInbox);
    CHECK(b.threads[0].inbox.back().text == "m59");

    // Delete asks first: one pending request (even if asked twice), the thread stays.
    Result ask1 = remove(b, "t1", 4000);
    CHECK(!ask1.ok && ask1.asked && ask1.id == "p2");
    CHECK(remove(b, "t1", 4100).id == ask1.id);
    CHECK(b.pending.size() == 1 && b.threads.size() == 1);
    // Denying drops it and keeps the thread.
    CHECK(resolve(b, ask1.id, false, false, 4200, kValid).ok);
    CHECK(b.pending.empty() && b.threads.size() == 1);
    // Approving once deletes into the archive and keeps asking next time.
    Result ask2 = remove(b, "t1", 4300);
    CHECK(resolve(b, ask2.id, true, false, 4400, kValid).ok);
    CHECK(b.threads.empty() && b.archived.size() == 1 && b.archived[0].status == "archived");
    CHECK(b.archived[0].inbox.size() == kMaxInbox);  // nothing was lost
    CHECK(permission_of(b, "delete") == "ask");
    CHECK(!resolve(b, ask2.id, true, false, 4500, kValid).ok);  // already answered

    // "Always" changes the permission.
    CHECK(create_thread(b, "Second", "claude-haiku-5-5", 5000, kValid).ok);
    Result ask3 = remove(b, b.threads[0].id, 5100);
    CHECK(resolve(b, ask3.id, true, true, 5200, kValid).ok);
    CHECK(permission_of(b, "delete") == "allow" && b.archived.size() == 2);
    // Now delete happens at once.
    CHECK(create_thread(b, "Third", "claude-haiku-5-5", 5300, kValid).ok);
    CHECK(remove(b, b.threads[0].id, 5400).ok && b.archived.size() == 3);

    // Permission "ask" on create produces a request and starts nothing until approved.
    CHECK(set_permission(b, "create", "ask"));
    Result want = create_thread(b, "Night job", "claude-haiku-5-5", 6000, kValid);
    CHECK(want.asked && b.threads.empty() && b.pending.size() == 1);
    CHECK(b.pending[0].detail == "Start a thread: Night job");
    CHECK(resolve(b, want.id, true, false, 6100, kValid).ok);
    CHECK(b.threads.size() == 1 && b.threads[0].title == "Night job");
    CHECK(permission_of(b, "create") == "ask");  // one time only

    // Due: only active threads, a minute apart, at most two at a time, longest-waiting first.
    Board d;
    for (int i = 0; i < 4; ++i) create_thread(d, "job " + std::to_string(i), "claude-haiku-5-5", 0, kValid);
    CHECK(due(d, 0).size() == 2 && due(d, 0)[0] == "t1");
    record_step(d, "t1", "did a thing", false, 10000);
    record_step(d, "t2", "did another", false, 20000);
    CHECK(d.threads[0].steps == 1 && d.threads[0].notes[0] == "did a thing");
    std::vector<std::string> now_due = due(d, 30000);  // t3 and t4 never ran
    CHECK(now_due.size() == 2 && now_due[0] == "t3" && now_due[1] == "t4");
    set_status(d, "t3", "paused", 30000);
    now_due = due(d, 30000);
    CHECK(now_due.size() == 1 && now_due[0] == "t4");
    CHECK(due(d, 10000 + kStepGapMs - 1).size() == 1);  // t1 not yet; only t4
    CHECK(!set_status(d, "t3", "flying", 1).ok);

    // Steps: a step that says Done finishes the thread; the step limit finishes it too; failures pause it after 3.
    Board s;
    CHECK(create_thread(s, "Goal one", "claude-haiku-5-5", 0, kValid).ok);
    CHECK(s.running);  // on by default
    set_running(s, false);
    CHECK(!s.running);
    set_running(s, true);
    CHECK(s.running);
    record_failure(s, "t1", "no key", 100);
    record_failure(s, "t1", "no key", 200);
    CHECK(s.threads[0].status == "active" && s.threads[0].errors == 2);
    record_step(s, "t1", "worked", false, 300);
    CHECK(s.threads[0].errors == 0 && s.threads[0].steps == 1);
    record_failure(s, "t1", "net", 400);
    record_failure(s, "t1", "net", 500);
    record_failure(s, "t1", "net", 600);
    CHECK(s.threads[0].status == "paused");
    CHECK(due(s, 99999999).empty());  // paused threads are never due
    set_status(s, "t1", "active", 700);
    record_step(s, "t1", "all set", true, 800);
    CHECK(s.threads[0].status == "done" && s.threads[0].steps == 2);
    CHECK(create_thread(s, "Goal two", "claude-haiku-5-5", 0, kValid).ok);
    for (int i = 0; i < kMaxSteps - 1; ++i) record_step(s, "t2", "step", false, 1000 + i);
    CHECK(s.threads[1].status == "active" && s.threads[1].steps == kMaxSteps - 1);
    record_step(s, "t2", "last", false, 9000);
    CHECK(s.threads[1].status == "done" && s.threads[1].steps == kMaxSteps);
    CHECK(s.threads[1].notes.size() == kMaxNotes);
    // The step prompt: goal, unread messages, recent notes, tools, and the Progress / Done rule.
    Board p;
    create_thread(p, "Tidy the notes", "claude-haiku-5-5", 0, kValid);
    message(p, "t1", "you", "start with Monday", 10);
    record_step(p, "t1", "listed the notes", false, 20);
    message(p, "t1", "you", "now Tuesday", 30);
    const std::string prompt = step_prompt(p.threads[0], {"read_file", "notes"});
    CHECK(prompt.find("Tidy the notes") != std::string::npos);
    CHECK(prompt.find("now Tuesday") != std::string::npos);
    CHECK(prompt.find("start with Monday") == std::string::npos);  // already read
    CHECK(prompt.find("listed the notes") != std::string::npos);
    CHECK(prompt.find("read_file, notes") != std::string::npos);
    CHECK(prompt.find("step 2 of at most 20") != std::string::npos);
    CHECK(reply_says_done("did it\nDone: all notes are tidy"));
    CHECK(!reply_says_done("Progress: not done yet"));
    CHECK(!reply_says_done("I am Done: maybe"));
    // The saved form keeps the new fields.
    set_chat_id(p, "t1", "chat42");
    Board pback = from_json(to_json(p));
    CHECK(pback.threads[0].chat_id == "chat42" && pback.threads[0].steps == 1 && pback.running);
    set_running(p, false);
    CHECK(!from_json(to_json(p)).running);  // an off switch is remembered
    CHECK(from_json(Json::object()).running);  // an old file with no switch means on

    // The caps: 12 threads.
    Board c;
    for (int i = 0; i < 12; ++i) CHECK(create_thread(c, "n" + std::to_string(i), "claude-haiku-5-5", 0, kValid).ok);
    CHECK(!create_thread(c, "one too many", "claude-haiku-5-5", 0, kValid).ok);

    // Saved form round trip, and damaged input falls back to defaults.
    Json j = to_json(b);
    Board back = from_json(j);
    CHECK(back.threads.size() == b.threads.size() && back.archived.size() == 3);
    CHECK(back.counter == b.counter && permission_of(back, "create") == "ask" && permission_of(back, "delete") == "allow");
    CHECK(back.archived[0].inbox.size() == kMaxInbox);
    Json text;
    CHECK(Json::parse(j.dump(), text));
    CHECK(to_json(from_json(text)).dump() == j.dump());
    Board bad = from_json(Json::parse("[1,2]", text) ? text : Json());
    CHECK(bad.threads.empty() && permission_of(bad, "delete") == "ask");

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
