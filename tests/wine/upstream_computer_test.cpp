// Runs Upstream::stream (the Claude API loop) against tests/wine/fake_computer_api.py: the computer tool is offered as
// Claude's own toolset, a call to one of its members (left_click, screenshot ...) runs through ToolBox::run_computer,
// the result goes back with toolset_name and a picture, old pictures are dropped, and a background step or a switched-off
// tool never gets it. The fake API writes every request it got to a file; run.sh checks that file.
#include <windows.h>

#include <cstdio>
#include <filesystem>
#include <string>
#include <vector>

#include "computer.h"
#include "json.h"
#include "tools.h"
#include "local_engine.h"
#include "upstream.h"
#include "util.h"

using namespace aether;
namespace fs = std::filesystem;

static int g_checks = 0, g_failed = 0;
#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

// The model engine on this PC is not part of this test; Upstream only names it.
namespace aether {
std::optional<UpstreamError> LocalEngine::ping() { return UpstreamError{"local", "not in this test"}; }
std::optional<UpstreamError> LocalEngine::stream(const Json&, const std::function<bool(const std::string&)>&, const std::function<bool()>&,
                                                 Usage&, const std::vector<AgentTool>*) {
    return UpstreamError{"local", "not in this test"};
}
}  // namespace aether

static Json request(const std::string& text) {
    Json body = Json::object();
    body.set("model", "claude-sonnet-5-5");
    body.set("max_tokens", 1000);
    body.set("system", "You are Aether.");
    Json msgs = Json::array();
    Json m = Json::object();
    m.set("role", "user");
    m.set("content", text);
    msgs.push(std::move(m));
    body.set("messages", std::move(msgs));
    return body;
}

static void set_on(ToolBox& box, const char* name, bool on) {
    Json flags = Json::object();
    flags.set(name, on);
    Json patch = Json::object();
    patch.set("on", flags);
    box.update(patch);
}

int wmain(int argc, wchar_t** argv) {
    if (argc < 2) return 2;
    const unsigned short port = static_cast<unsigned short>(_wtoi(argv[1]));
    fs::path dir = fs::temp_directory_path() / ("aether_up_" + new_id().substr(0, 6));
    fs::create_directories(dir);
    ApiEndpoint ep;
    ep.host = "127.0.0.1";
    ep.port = port;
    ep.secure = false;
    auto box = std::make_shared<ToolBox>(dir);
    int begun = 0, ended = 0;
    std::vector<std::string> ran;
    box->set_computer(
        [&](const std::string& action, const Json& input) {
            ran.push_back(action + " " + input.dump());
            ToolResult r{true, "OK. Here is the screen now.", base64_encode("FAKEJPEG-" + std::to_string(ran.size())), "image/jpeg"};
            return r;
        },
        [&] { ++begun; }, [&] { ++ended; });
    Upstream up(ep);
    up.set_tools(box);
    Usage usage;
    std::string text;
    const auto on_text = [&](const std::string& t) { text += t; return true; };
    const auto never = [] { return false; };

    // 1. computer use off (the default): the model is told nothing about it, and the scripted reply is plain text.
    auto err = up.stream("key", request("[plain] hello"), on_text, never, usage);
    CHECK(!err);
    CHECK(text.find("plain answer") != std::string::npos);
    CHECK(begun == 0 && ended == 0 && ran.empty());

    // 2. on: the scripted API asks for 6 computer actions, then answers.
    set_on(*box, "computer", true);
    text.clear();
    Usage usage2;
    err = up.stream("key", request("[computer] do it"), on_text, never, usage2);
    CHECK(!err);
    CHECK(text.find("All done.") != std::string::npos);
    CHECK(ran.size() == 6);
    CHECK(!ran.empty() && ran[0] == "left_click {\"coordinate\":[5,6]}");
    CHECK(begun == 1 && ended == 1);  // one reply is one task
    CHECK(text.find("Click at (5, 6)") != std::string::npos);  // the person is told what is happening

    // 3. a background step (aetherNoComputer) never gets it, even though it is on.
    text.clear();
    begun = ended = 0;
    ran.clear();
    Json bg = request("[computer] background");
    bg.set("aetherNoComputer", true);
    Usage usage3;
    err = up.stream("key", std::move(bg), on_text, never, usage3);
    CHECK(!err && begun == 0 && ended == 0 && ran.empty());  // the model's calls are refused, nothing runs

    // 4. off again: the same script runs nothing.
    set_on(*box, "computer", false);
    text.clear();
    Usage usage4;
    err = up.stream("key", request("[computer] again"), on_text, never, usage4);
    CHECK(!err && ran.empty() && begun == 0);

    std::printf("%d checks, %d failed\n", g_checks, g_failed);
    std::error_code ec;
    fs::remove_all(dir, ec);
    return g_failed == 0 ? 0 : 1;
}
