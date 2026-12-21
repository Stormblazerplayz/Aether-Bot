// The app's local server: the page and its API.
//
// Every request must carry the right Host header. Every API call must also carry the
// session token, which is written into the page itself. A web page on another site
// cannot read it, and cross-site requests are refused.
#pragma once

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <thread>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <vector>
#include <optional>
#include <set>
#include <string>

#include "notes_scan.h"
#include "brief.h"
#include "connectors.h"
#include "hearing.h"
#include "http.h"
#include "json.h"
#include "local_engine.h"
#include "local_models.h"
#include "mcp.h"
#include "soundlib.h"
#include "store.h"
#include "tools.h"
#include "turn.h"
#include "agent.h"
#include "status.h"
#include "upstream.h"
#include "vault.h"
#include "work.h"

namespace aether {

struct Assets {
    std::string index_html;
    std::string styles_css;
    std::string app_js;
    std::string lib_js;
    std::string lightning;  // the Lightning instructions
    std::string orb_js;     // the blue dot's waves
    std::string sound_pack; // the sounds the library starts with (Brawl Bots + Aether's own), see tools/build_sound_pack.py
    std::string look_js;    // themes, orb choice and the hand-drawn pen lines
};

class App {
public:
    App(const std::filesystem::path& data_dir, Assets assets, Upstream upstream);
    ~App();

    bool start(std::string& error);
    void stop();  // cancels replies in progress and stops the server

    std::string url() const;  // http://127.0.0.1:port/
    // The Preview Lab: a folder of plain web files served at /lab/ straight from disk, so a new feature can be
    // tried by saving a file (no rebuild). Empty or missing folder = no Lab.
    void set_lab_dir(const std::filesystem::path& dir) { lab_dir_ = dir; }
    const std::filesystem::path& data_dir() const { return store_.root(); }

    // The host keeps one session token across core swaps so the page that is open keeps working. Call before start().
    void set_token(const std::string& token) { if (!token.empty()) token_ = token; }
    const std::string& token() const { return token_; }
    size_t busy() const { return active_.size(); }  // replies being written right now
    // Where "swap the core" requests go (the host). The page's update button calls POST /api/core/swap.
    void set_swap_handler(std::function<void(const std::string&)> fn) { swap_handler_ = std::move(fn); }
    void set_core_id(std::string id) { core_id_ = std::move(id); }

private:
    void seed_coreshell(const std::filesystem::path& data_dir);
    void seed_sounds(const std::filesystem::path& data_dir);
    void sounds_get(const HttpRequest& req, HttpResponse& res);
    void sounds_post(HttpResponse& res, const std::string& path, const Json& body);
    Json sounds_json(const std::string& query, const std::string& source, size_t limit);
    void handle(const HttpRequest& req, HttpResponse& res);
    void serve_lab(const HttpRequest& req, HttpResponse& res);
    void serve_lab_models(const HttpRequest& req, HttpResponse& res);
    std::mutex models_lock_;
    bool lab_ready() const;
    bool allowed(const HttpRequest& req, HttpResponse& res, bool api) const;
    void api_get(const HttpRequest& req, HttpResponse& res);
    void handle_mcp(const HttpRequest& req, HttpResponse& res);  // Aether's own tools, for Claude Code on the plan route
    void api_post(const HttpRequest& req, HttpResponse& res, const Json& body);
    void chat_action(HttpResponse& res, const std::string& chat_id, const std::string& action, const Json& body);
    void upload(HttpResponse& res, const Json& body);
    void pc_tool(HttpResponse& res, const Json& body);
    std::string voice_model(const std::string& main_model);
    void save_key(HttpResponse& res, const Json& body);
    void test_key(HttpResponse& res, const Json& body);
    void create_bot(HttpResponse& res, const Json& body);
    void add_connector(HttpResponse& res, const Json& body);
    void remove_connector(HttpResponse& res, const Json& body);
    void connector_action(HttpResponse& res, const std::string& what, const Json& body);
    Json connector_asks();
    bool ask_person(const mcp::Ask& ask, bool& always);  // blocks until the person answers (or 2 minutes pass)
    std::string connector_token(const std::string& id);
    void bot_action(HttpResponse& res, const std::string& bot_id, const std::string& action, const Json& body);
    void create_chat(HttpResponse& res, const Json& body);
    void clear_chat(HttpResponse& res);
    bool live_hello(const std::string& chat_id);
    Json bot_view(const Json& bot) const;  // a bot as the page sees it
    Json state();
    std::optional<std::string> get_key();  // throws if the saved key cannot be read
    std::vector<LocalModel> local_models();  // the models on this PC, looked up at most every 15 seconds
    // Work mode (see work.h): one loop thread that asks for step after step in the main chat.
    Json work_json();
    void work_start(HttpResponse& res, const Json& body);
    void work_stop(HttpResponse& res);
    void work_say(HttpResponse& res, const Json& body);
    void work_extend(HttpResponse& res, const Json& body);
    void work_save_locked();
    void work_launch_locked();  // starts the loop thread (the old one, if any, has ended)
    void work_loop();
    void status_loop();
    void publish_status(StatusWriter& writer);
    void stop_status();
    void wake_status();  // publish now: a reply started or ended
    bool work_wait(long long ms);  // false when work stopped or Aether is closing meanwhile
    void work_end_locked(const std::string& status, const std::string& reason);
    // Hearing (see hearing.h): one clip at a time, written down by LFM3 Omni in Ollama.
    Json hear_json();
    void hear_start(HttpResponse& res, const Json& body);
    void hear_stop(HttpResponse& res, bool keep);
    void hear_finish_locked(bool keep);  // the recording ended: write it down in the background (or drop it)
    std::string ears_model(std::string& error);  // the Ollama name of the hearing model, looked up when asked

    Json settings_json();                 // GET /api/settings
    void update_settings(HttpResponse& res, const Json& body);
    // Morning brief (see brief.h): a loop thread that checks every 30 seconds and writes the brief into the main chat.
    brief::Settings brief_settings();     // from settings.json, the defaults when missing
    brief::WorkLine brief_work_line();    // the work mode's goal and state, for the brief
    void brief_loop();
    brief::ThreadsLine brief_threads_line();
    void brief_check();                   // writes today's brief when it is due
    std::mutex brief_lock_;
    std::condition_variable brief_wake_;
    std::thread brief_thread_;
    // The agent board: threads Aether starts and manages (agent.h). One loop thread picks the threads due for a step.
    agent::Board agent_board_;
    std::mutex agent_lock_;
    std::condition_variable agent_wake_;
    std::thread agent_thread_;
    bool agent_quit_ = false;
    std::vector<std::string> agent_due_;   // the threads the loop found due on its last tick
    Json agent_json();
    ToolResult agent_tool(const Json& args);
    void agent_save_locked();
    void agent_run_step(const std::string& id);  // one model step of one thread, in its own saved chat
    void agent_post(HttpResponse& res, const std::string& path, const Json& body);
    // The corrections memory (corrections.h): the window's routes and the corrections tool. Files: corrections_store.h.
    Json corrections_json();
    ToolResult corrections_tool(const Json& args);
    void corrections_post(HttpResponse& res, const std::string& path, const Json& body);
    void corrections_picture(HttpResponse& res, const std::string& id);
    bool brief_quit_ = false;             // Aether is closing
    std::string brief_day_;               // the day a brief was last written this run ("YYYY-MM-DD")
    int memory_budget_mb();               // RAM cap for a model on this PC, from settings.json
    std::vector<LocalEngine::AgentTool> tide_tools();  // the tools that are on, for Tide
    std::optional<UpstreamError> route_local(const Json& body, const std::function<bool(const std::string&)>& on_text,
                                             const std::function<bool()>& cancelled, Usage& usage);

    Store store_;
    std::shared_ptr<ToolBox> tools_;
    std::shared_ptr<SoundLibrary> sounds_;  // every sound Aether has made or been given, found by name and tags
    std::thread sounds_thread_;             // first-run seeding or a folder the person added
    std::atomic<bool> sounds_stop_{false};
    std::atomic<bool> sounds_busy_{false};
    std::mutex sounds_lock_;
    // The look for notes on how the person likes to work (first run): one background scan at a time.
    std::thread notes_scan_thread_;
    std::mutex notes_scan_lock_;
    bool notes_scan_running_ = false;
    bool notes_scan_done_ = false;
    notes_scan::Result notes_scan_result_;
    long long notes_scan_ms_ = 0;
    void notes_scan_start(HttpResponse& res);
    void notes_scan_get(HttpResponse& res);
    Connectors connectors_;
    std::shared_ptr<mcp::Hub> hub_;  // the connectors' servers; its tools reach the model through tools_
    struct PendingAsk {
        std::string id;
        mcp::Ask ask;
        int answer = 0;  // 0 waiting, 1 allowed, 2 refused
        bool always = false;
    };
    std::vector<PendingAsk> asks_;
    std::mutex asks_lock_;
    std::condition_variable asks_wake_;
    bool asks_quit_ = false;
    KeyVault vault_;
    Upstream upstream_;
    Assets assets_;
    std::string token_;
    std::filesystem::path lab_dir_;
    std::function<void(const std::string&)> swap_handler_;
    std::string core_id_;
    std::set<std::string> hosts_;
    std::set<std::string> origins_;
    ActiveStreams active_;
    std::thread status_thread_;           // keeps status.json current for Nimbus, about once a second
    bool status_quit_ = false;            // Aether is closing
    bool status_kick_ = false;            // a reply started or ended: write status.json now
    std::string status_title_;            // the main chat's title as of the last idle moment
    std::mutex status_lock_;
    std::condition_variable status_wake_;
    std::mutex key_lock_;
    std::optional<std::string> key_;
    HttpServer server_;
    std::mutex local_lock_;
    std::vector<LocalModel> local_list_;
    std::chrono::steady_clock::time_point local_at_{};
    bool local_fresh_ = false;
    std::mutex engine_lock_;  // one GGUF model is kept loaded at a time
    std::shared_ptr<LocalEngine> engine_;
    std::string engine_id_;
    int engine_budget_ = -1;           // the memory budget engine_ was loaded with
    std::mutex settings_lock_;

    std::mutex work_lock_;
    std::condition_variable work_wake_;
    work::State work_;
    std::thread work_thread_;
    bool work_thread_running_ = false;
    bool work_quit_ = false;        // Aether is closing: the loop ends, but work stays active for the next start
    bool work_in_step_ = false;     // a step's reply is being written now
    std::string work_live_;         // that reply so far
    long long work_epoch_ = 0;      // counts starts, so a loop from an earlier start never acts on a later one

    std::mutex hear_lock_;
    hearing::Recorder ears_;
    std::string hear_state_ = "idle";  // idle, recording, transcribing, done, error
    std::string hear_source_;
    std::string hear_text_, hear_error_, hear_model_;
    bool hear_monitor_ = false;        // a level-only recording (while Aether speaks): never written down
    long long hear_id_ = 0;            // counts clips, so the page knows a result is new
    double hear_seconds_ = 0.0;        // of the clip being written down
    std::thread hear_thread_;
    std::shared_ptr<std::atomic<bool>> hear_done_;  // set by hear_thread_ as its very last step
    std::vector<std::thread> hear_retired_;  // earlier write-downs, joined when Aether closes, never under the lock
};

}  // namespace aether
