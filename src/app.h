// The app's local server: the page and its API.
//
// Every request must carry the right Host header. Every API call must also carry the
// session token, which is written into the page itself. A web page on another site
// cannot read it, and cross-site requests are refused.
#pragma once

#include <chrono>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <vector>
#include <optional>
#include <set>
#include <string>

#include "connectors.h"
#include "http.h"
#include "json.h"
#include "local_models.h"
#include "store.h"
#include "turn.h"
#include "upstream.h"
#include "vault.h"

namespace aether {

struct Assets {
    std::string index_html;
    std::string styles_css;
    std::string app_js;
    std::string lib_js;
    std::string lightning;  // the Lightning instructions
};

class App {
public:
    App(const std::filesystem::path& data_dir, Assets assets, Upstream upstream);

    bool start(std::string& error);
    void stop();  // cancels replies in progress and stops the server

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
    void create_bot(HttpResponse& res, const Json& body);
    void add_connector(HttpResponse& res, const Json& body);
    void remove_connector(HttpResponse& res, const Json& body);
    void bot_action(HttpResponse& res, const std::string& bot_id, const std::string& action, const Json& body);
    void create_chat(HttpResponse& res, const Json& body);
    void clear_chat(HttpResponse& res);
    Json bot_view(const Json& bot) const;  // a bot as the page sees it
    Json state();
    std::optional<std::string> get_key();  // throws if the saved key cannot be read
    std::vector<LocalModel> local_models();  // the models on this PC, looked up at most every 15 seconds
    std::optional<UpstreamError> route_local(const Json& body, const std::function<bool(const std::string&)>& on_text,
                                             const std::function<bool()>& cancelled, Usage& usage);

    Store store_;
    Connectors connectors_;
    KeyVault vault_;
    Upstream upstream_;
    Assets assets_;
    std::string token_;
    std::set<std::string> hosts_;
    std::set<std::string> origins_;
    ActiveStreams active_;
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
};

}  // namespace aether
