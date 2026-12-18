#include "http.h"

#include <ws2tcpip.h>

#include <algorithm>
#include <atomic>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <set>
#include <thread>

namespace aether {

namespace {

constexpr size_t kMaxHeaderBytes = 32 * 1024;

const char* reason(int status) {
    switch (status) {
        case 200: return "OK";
        case 400: return "Bad Request";
        case 403: return "Forbidden";
        case 404: return "Not Found";
        case 405: return "Method Not Allowed";
        case 409: return "Conflict";
        case 411: return "Length Required";
        case 412: return "Precondition Failed";
        case 413: return "Payload Too Large";
        case 415: return "Unsupported Media Type";
        case 500: return "Internal Server Error";
        case 502: return "Bad Gateway";
        default: return "Status";
    }
}

// A reply is sent in pieces of at most 16 KB. On some Windows PCs a loopback send of more than 64 KB at once is
// lost about a third of the time while several connections are busy (the page waits for app.js for ever; the
// browser then reports a reset). Pieces of 16 KB or less were never lost in 432 tries on such a PC.
constexpr size_t kSendPiece = 16 * 1024;

bool send_all(SOCKET s, std::string_view data) {
    while (!data.empty()) {
        int chunk = static_cast<int>(std::min<size_t>(data.size(), kSendPiece));
        int n = ::send(s, data.data(), chunk, 0);
        if (n <= 0) return false;
        data.remove_prefix(static_cast<size_t>(n));
    }
    return true;
}

std::string lower(std::string_view s) {
    std::string out(s);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::string_view strip(std::string_view s) {
    while (!s.empty() && (s.front() == ' ' || s.front() == '\t')) s.remove_prefix(1);
    while (!s.empty() && (s.back() == ' ' || s.back() == '\t')) s.remove_suffix(1);
    return s;
}

int hex_value(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

bool percent_decode(std::string_view in, std::string& out) {
    out.clear();
    for (size_t i = 0; i < in.size(); ++i) {
        char c = in[i];
        if (c == '%') {
            if (i + 2 >= in.size()) return false;
            int hi = hex_value(in[i + 1]), lo = hex_value(in[i + 2]);
            if (hi < 0 || lo < 0) return false;
            c = static_cast<char>(hi * 16 + lo);
            i += 2;
        }
        if (c == '\0') return false;
        out += c;
    }
    return true;
}

}  // namespace

const std::string* HttpRequest::header(std::string_view name) const {
    for (const auto& h : headers) {
        if (h.first == name) return &h.second;
    }
    return nullptr;
}

std::string HttpResponse::head(int status, std::string_view type,
                               const std::vector<std::pair<std::string, std::string>>& extra) const {
    std::string h = "HTTP/1.1 " + std::to_string(status) + " " + reason(status) + "\r\n";
    h += "Server: Aether\r\nContent-Type: " + std::string(type) + "\r\n";
    h += "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n";
    h += "Connection: close\r\n";
    for (const auto& e : extra) h += e.first + ": " + e.second + "\r\n";
    return h;
}

void HttpResponse::send(int status, std::string_view type, std::string_view body,
                        const std::vector<std::pair<std::string, std::string>>& extra) {
    if (started_) return;
    started_ = true;
    std::string out = head(status, type, extra) + "Content-Length: " + std::to_string(body.size()) + "\r\n\r\n";
    out += body;
    broken_ = !send_all(socket_, out);
}

bool HttpResponse::start_stream(std::string_view type) {
    if (started_) return false;
    started_ = true;
    broken_ = !send_all(socket_, head(200, type, {}) + "\r\n");
    return !broken_;
}

bool HttpResponse::write(std::string_view data) {
    if (!started_ || broken_) return false;
    broken_ = !send_all(socket_, data);
    return !broken_;
}

// ---------------------------------------------------------------- server

struct HttpServer::State {
    Handler handler;
    size_t max_body = 0;
    SOCKET listener = INVALID_SOCKET;
    std::thread acceptor;
    std::atomic<bool> stopping{false};
    std::mutex lock;
    std::condition_variable idle;
    int connections = 0;
    std::set<SOCKET> reading;  // sockets still waiting for a request; closed on stop
};

namespace {

enum class ReadResult { Ok, Closed, Rejected };

// Reads one request. Sends the error itself when it rejects something.
ReadResult read_request(SOCKET s, size_t max_body, HttpRequest& req) {
    std::string data;
    size_t header_end = std::string::npos;
    char buf[8192];
    while (header_end == std::string::npos) {
        int n = recv(s, buf, sizeof buf, 0);
        if (n <= 0) return ReadResult::Closed;
        data.append(buf, static_cast<size_t>(n));
        header_end = data.find("\r\n\r\n");
        if (header_end == std::string::npos && data.size() > kMaxHeaderBytes) break;
    }
    HttpResponse res(s);
    const auto reject = [&](int status, const char* message) {
        res.send(status, "application/json; charset=utf-8",
                 std::string("{\"error\":\"") + message + "\",\"code\":\"bad_request\"}");
        return ReadResult::Rejected;
    };
    if (header_end == std::string::npos || header_end > kMaxHeaderBytes) return reject(400, "Bad request.");

    std::string_view head(data.data(), header_end);
    size_t line_end = head.find("\r\n");
    std::string_view request_line = head.substr(0, line_end);
    size_t sp1 = request_line.find(' ');
    size_t sp2 = request_line.rfind(' ');
    if (sp1 == std::string_view::npos || sp2 == sp1) return reject(400, "Bad request.");
    req.method = std::string(request_line.substr(0, sp1));
    std::string_view target = request_line.substr(sp1 + 1, sp2 - sp1 - 1);
    if (target.empty() || target[0] != '/' || request_line.substr(sp2 + 1).substr(0, 7) != "HTTP/1.") {
        return reject(400, "Bad request.");
    }
    size_t q = target.find('?');
    if (q != std::string_view::npos) {
        req.query = std::string(target.substr(q + 1));
        target = target.substr(0, q);
    }
    if (!percent_decode(target, req.path)) return reject(400, "Bad request.");

    int hosts = 0;
    size_t pos = line_end == std::string_view::npos ? head.size() : line_end + 2;
    while (pos < head.size()) {
        size_t end = head.find("\r\n", pos);
        if (end == std::string_view::npos) end = head.size();
        std::string_view line = head.substr(pos, end - pos);
        pos = end + 2;
        size_t colon = line.find(':');
        if (colon == std::string_view::npos || colon == 0) return reject(400, "Bad request.");
        std::string name = lower(line.substr(0, colon));
        if (name == "host") ++hosts;
        req.headers.emplace_back(std::move(name), std::string(strip(line.substr(colon + 1))));
    }
    if (hosts > 1) return reject(400, "Bad request.");
    if (req.header("transfer-encoding")) return reject(411, "A content length is required.");

    unsigned long long length = 0;
    if (const std::string* value = req.header("content-length")) {
        auto r = std::from_chars(value->data(), value->data() + value->size(), length);
        if (value->empty() || r.ec != std::errc() || r.ptr != value->data() + value->size()) {
            return reject(400, "Bad request.");
        }
    }
    std::string body = data.substr(header_end + 4);
    if (length > max_body) {
        reject(413, "That is too large to send.");
        // Let the client finish sending (within reason) so it can read the answer.
        unsigned long long left = std::min<unsigned long long>(length, 64ull << 20) -
                                  std::min<unsigned long long>(body.size(), length);
        while (left > 0) {
            int n = recv(s, buf, sizeof buf, 0);
            if (n <= 0) break;
            left -= std::min<unsigned long long>(left, static_cast<unsigned long long>(n));
        }
        return ReadResult::Rejected;
    }
    while (body.size() < length) {
        int n = recv(s, buf, sizeof buf, 0);
        if (n <= 0) return ReadResult::Closed;
        body.append(buf, static_cast<size_t>(n));
    }
    body.resize(static_cast<size_t>(length));
    req.body = std::move(body);
    return ReadResult::Ok;
}

}  // namespace

HttpServer::~HttpServer() { stop(); }

bool HttpServer::start(Handler handler, size_t max_body, std::string& error, unsigned short preferred_port) {
    static const bool winsock_ready = [] {
        WSADATA data;
        return WSAStartup(MAKEWORD(2, 2), &data) == 0;
    }();
    if (!winsock_ready) {
        error = "Windows networking is not available.";
        return false;
    }
    auto state = std::make_shared<State>();
    state->handler = std::move(handler);
    state->max_body = max_body;
    // The page's storage (settings, welcome choices) belongs to the address, port included, so the same port is tried
    // first on every launch; a busy port falls back to any free one.
    sockaddr_in addr{};
    bool bound = false;
    for (const unsigned short want : {preferred_port, static_cast<unsigned short>(0)}) {
        if (want == 0 && bound) break;
        state->listener = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (state->listener == INVALID_SOCKET) {
            error = "Could not create a socket.";
            return false;
        }
        BOOL exclusive = TRUE;  // no other program may share this port
        setsockopt(state->listener, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char*>(&exclusive),
                   sizeof exclusive);
        addr = sockaddr_in{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        addr.sin_port = htons(want);
        int len = sizeof addr;
        if (bind(state->listener, reinterpret_cast<sockaddr*>(&addr), sizeof addr) == 0 &&
            listen(state->listener, SOMAXCONN) == 0 &&
            getsockname(state->listener, reinterpret_cast<sockaddr*>(&addr), &len) == 0) {
            bound = true;
            break;
        }
        closesocket(state->listener);
        state->listener = INVALID_SOCKET;
        if (want == 0) break;
    }
    if (!bound) {
        error = "Could not listen on this PC.";
        return false;
    }
    port_ = ntohs(addr.sin_port);

    state->acceptor = std::thread([state] {
        while (!state->stopping) {
            SOCKET client = accept(state->listener, nullptr, nullptr);
            if (client == INVALID_SOCKET) {
                if (state->stopping) break;
                Sleep(20);
                continue;
            }
            DWORD timeout = 30000;
            setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&timeout), sizeof timeout);
            setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&timeout), sizeof timeout);
            {
                std::lock_guard<std::mutex> guard(state->lock);
                ++state->connections;
                state->reading.insert(client);
            }
            std::thread([state, client] {
                try {
                    HttpRequest req;
                    ReadResult result = read_request(client, state->max_body, req);
                    {
                        std::lock_guard<std::mutex> guard(state->lock);
                        state->reading.erase(client);
                    }
                    if (result == ReadResult::Ok) {
                        HttpResponse res(client);
                        try {
                            state->handler(req, res);
                        } catch (const std::exception&) {
                            res.send(500, "application/json; charset=utf-8",
                                     "{\"error\":\"Something went wrong on this PC. Try again.\",\"code\":\"internal\"}");
                        }
                    }
                } catch (const std::exception&) {
                    // Out of memory or similar: drop this connection.
                }
                // Say the reply is finished, then wait briefly for the client to read it and hang up. Closing
                // straight away can send a reset (WSAECONNRESET on the client) while the reply is still in flight.
                shutdown(client, SD_SEND);
                DWORD linger_ms = 500;
                setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&linger_ms), sizeof linger_ms);
                char drain[512];
                while (recv(client, drain, sizeof drain, 0) > 0) {
                }
                std::lock_guard<std::mutex> guard(state->lock);
                state->reading.erase(client);
                closesocket(client);
                --state->connections;
                state->idle.notify_all();
            }).detach();
        }
    });
    state_ = std::move(state);
    return true;
}

void HttpServer::stop() {
    if (!state_) return;
    std::shared_ptr<State> state = std::move(state_);
    state->stopping = true;
    closesocket(state->listener);
    if (state->acceptor.joinable()) state->acceptor.join();
    std::unique_lock<std::mutex> guard(state->lock);
    for (SOCKET s : state->reading) shutdown(s, SD_BOTH);
    state->idle.wait_for(guard, std::chrono::seconds(3), [&] { return state->connections == 0; });
}

}  // namespace aether
