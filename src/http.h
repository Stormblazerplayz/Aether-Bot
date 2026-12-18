// A small HTTP server for the app's own page. It listens on 127.0.0.1 only, one request
// per connection, one thread per connection.
#pragma once

#include <winsock2.h>

#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace aether {

struct HttpRequest {
    std::string method;
    std::string path;   // percent-decoded
    std::string query;  // as sent
    std::vector<std::pair<std::string, std::string>> headers;  // names lower-cased
    std::string body;

    const std::string* header(std::string_view name) const;
};

class HttpResponse {
public:
    explicit HttpResponse(SOCKET s) : socket_(s) {}

    void send(int status, std::string_view type, std::string_view body,
              const std::vector<std::pair<std::string, std::string>>& extra = {});
    // A body of unknown length: the connection closes when it ends.
    bool start_stream(std::string_view type);
    bool write(std::string_view data);  // false once the client has gone
    bool started() const { return started_; }

private:
    std::string head(int status, std::string_view type,
                     const std::vector<std::pair<std::string, std::string>>& extra) const;

    SOCKET socket_;
    bool started_ = false;
    bool broken_ = false;
};

class HttpServer {
public:
    using Handler = std::function<void(const HttpRequest&, HttpResponse&)>;

    HttpServer() = default;
    ~HttpServer();
    HttpServer(const HttpServer&) = delete;
    HttpServer& operator=(const HttpServer&) = delete;

    bool start(Handler handler, size_t max_body, std::string& error, unsigned short preferred_port = 0);
    unsigned short port() const { return port_; }
    // Stops accepting and waits briefly for requests in progress.
    void stop();

private:
    struct State;
    std::shared_ptr<State> state_;
    unsigned short port_ = 0;
};

}  // namespace aether
