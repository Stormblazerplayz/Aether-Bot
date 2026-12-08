// The app's local server: the page and its API.
//
// Every request must carry the right Host header. Every API call must also carry the
// session token, which is written into the page itself. A web page on another site
// cannot read it, and cross-site requests are refused.
#pragma once

#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <functional>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <thread>

#include "fallback.h"
#include "http.h"
#include "json.h"
#include "local_ai.h"
#include "notify.h"
#include "prefs.h"
#include "reminders.h"
#include "routines.h"
#include "settings.h"
#include "skills.h"
#include "store.h"
#include "turn.h"
#include "updater.h"
#include "upstream.h"
#include "vault.h"
#include "work.h"

namespace aether {

struct Assets {
    std::string index_html;
    std::string styles_css;
    std::string app_js;
    std::string lib_js;
    std::string icons_js;     // the bot icons (drawn in the browser)
    std::string lightning;    // the Lightning instructions
    std::string sounds_js;    // the sound effects (made in the browser)
    std::string orb_js;       // the orb at the top of a bot's chat
    std::string work_js;      // the work timer's sums, as the page does them
    std::string effects_js;   // the sidebar animations
    std::string effects_css;  // ... and their styles
    std::string teams_js;     // the team editor and the team cards
    std::string teams_css;    // ... and their styles
    std::string research_js;  // the Think and Search switches, and what a reply shows besides its words
    std::string voice_js;     // Read aloud: what is said, and the Voice settings
    std::string companions_js;  // the ready-made bots and the rules for starter buttons
    std::string memory_js;      // the rules for a bot's notes, as the page checks them while a person types
    std::string agent_js;       // the Console agent for every bot: what the page suggests, and which chats it answers
    std::string demos_js;       // the fixed example conversations on the empty page (read-only, nothing is sent)
    std::string share_js;       // a bot as a file, and a file read back into the bot editor (never keys or chats)
    std::string skills_js;      // the rules for saved skills (limits, sentences, on and off) as the page checks them
    std::string routines_js;    // the rules for routines (names, prompts, times, the limits) as the page checks them
    std::string prompts_js;     // a bot's words in the editor: the size meter, the default, and what Save sends
    std::string jobs_js;        // a bot's job on the page: how the to-do list stands, and tasks waiting on the person
    std::string prefs_js;       // the page's side of its saved choices: kept here in the engine, so they outlast a restart
    std::string palette_js;     // the Ctrl+K search box: what a search finds and in what order, copy a chat, edit a message
};

class App {
public:
    // minute_ms is how long "a minute" of work time lasts (the tests make it short).
    App(const std::filesystem::path& data_dir, Assets assets, Upstream upstream, UpdaterConfig updates = {},
        LocalConfig local = {}, int64_t minute_ms = kMinuteMs);
    ~App();

    bool start(std::string& error);
    void stop();  // cancels replies in progress and stops the server

    // Called (on another thread) when an update has been started and this copy should close.
    void set_quit_handler(std::function<void()> quit) { quit_ = std::move(quit); }

    // Called for each notice that should also show on the desktop. Set it before start(), so that a reminder which
    // came due while the app was closed is shown as well.
    void set_desktop_notifier(Notifier::Desktop show) { notifier_.set_desktop(std::move(show)); }

    // Tests only (AETHER_WEB_ALLOW_LOCAL): lets a bot read a stand-in site on this PC. Set it before start().
    void set_web_policy(WebPolicy policy) { web_policy_ = policy; }

    std::string url() const;  // http://127.0.0.1:port/
    const std::filesystem::path& data_dir() const { return store_.root(); }

private:
    void handle(const HttpRequest& req, HttpResponse& res);
    bool allowed(const HttpRequest& req, HttpResponse& res, bool api) const;
    void api_get(const HttpRequest& req, HttpResponse& res);
    void api_post(const HttpRequest& req, HttpResponse& res, const Json& body);
    void chat_action(HttpResponse& res, const std::string& chat_id, const std::string& action, const Json& body);
    void upload(HttpResponse& res, const Json& body);
    void save_key(HttpResponse& res, const Json& body);
    void test_key(HttpResponse& res, const Json& body);
    void save_tools(HttpResponse& res, const Json& body);
    void save_console_default(HttpResponse& res, const Json& body);
    void save_fallback(HttpResponse& res, const Json& body);
    void save_prefs(HttpResponse& res, const Json& body);  // the page's own choices (prefs.h)
    void find_console(HttpResponse& res);
    void create_bot(HttpResponse& res, const Json& body);
    void bot_action(HttpResponse& res, const std::string& bot_id, const std::string& action, const Json& body);
    void create_chat(HttpResponse& res, const Json& body);
    void create_team(HttpResponse& res, const Json& body);
    void create_skill(HttpResponse& res, const Json& body);
    void skill_action(HttpResponse& res, const std::string& skill_id, const std::string& action, const Json& body);
    Json skills_reply() const;  // the whole library, as the page keeps it
    void create_routine(HttpResponse& res, const Json& body);
    void routine_action(HttpResponse& res, const std::string& routine_id, const std::string& action, const Json& body);
    Json routines_reply() const;  // the whole list of routines, as the page keeps it
    bool run_routine(const std::string& routine_id, std::string& problem);      // refused while it is running
    bool run_routine_turn(const std::string& routine_id, std::string& problem);  // one run, kept on the routine
    void routine_loop();   // the thread: runs each routine that is due
    void start_routines();
    void stop_routines();  // stops the thread, cancelling a run in progress
    void team_action(HttpResponse& res, const std::string& team_id, const std::string& action, const Json& body);
    void install_update(HttpResponse& res);
    void local_action(HttpResponse& res, const std::string& action, const Json& body);
    std::optional<TurnError> check_local_model(const std::string& tag);
    Json bot_view(const Json& bot) const;  // a bot as the page sees it
    Json state();
    std::optional<std::string> get_key();  // throws if the saved key cannot be read
    TurnOptions turn_options();            // what a reply may use, as it is when the reply begins
    Streamer streamer_for(const Turn& turn, const std::string& chat_id);
    // Claude's usage limit and a model on this PC (fallback.h): which model would carry on right now, the hooks that
    // make a streamer carry on with it, and what the Settings page shows about it.
    std::optional<std::string> fallback_choice();
    FallbackHooks fallback_hooks();
    Streamer claude_streamer();  // Claude, and a model on this PC when its usage limit is reached
    Json fallback_status();

    Store store_;
    KeyVault vault_;
    Upstream upstream_;
    Updater updater_;
    LocalAi local_;
    Notifier notifier_;
    Settings settings_;
    PagePrefs prefs_;
    Skills skills_;
    int64_t minute_ms_;
    WebPolicy web_policy_;
    Reminders reminders_;
    Routines routines_;
    std::mutex routine_lock_;                // guards routine_busy_ and routine_stop_
    std::condition_variable routine_wake_;
    std::set<std::string> routine_busy_;     // the routines running now (a scheduled run or Run now)
    bool routine_stop_ = false;
    std::thread routine_thread_;
    std::function<void()> quit_;
    Assets assets_;
    std::string token_;
    std::set<std::string> hosts_;
    std::set<std::string> origins_;
    ActiveStreams active_;
    LimitWatch limit_watch_;  // "Claude said no a moment ago", shared by every reply and teammate
    std::mutex key_lock_;
    std::optional<std::string> key_;
    HttpServer server_;
};

}  // namespace aether
