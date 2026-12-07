// Tests for the threads that come and go. run_detached starts a function once, on a thread of its own, with its own data -
// also when threads come and go in bursts, the way one thread per connection does while a page loads. (The C++ runtime of
// the MinGW build sometimes lost one of those threads, and the page then waited for a file that never came.) The HTTP
// server answers every connection of such a burst, and a connection that gets no thread is dropped, not kept.
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <atomic>
#include <chrono>
#include <cstdio>
#include <memory>
#include <string>
#include <thread>
#include <vector>

#include "check.h"
#include "http.h"
#include "local_ai.h"
#include "tests.h"
#include "upstream.h"
#include "util.h"

using namespace aether;

namespace {

using Clock = std::chrono::steady_clock;

// Waits up to timeout_ms for the condition, looking again every few milliseconds.
template <class Condition>
bool wait_until(Condition condition, int timeout_ms) {
    const auto end = Clock::now() + std::chrono::milliseconds(timeout_ms);
    while (!condition()) {
        if (Clock::now() >= end) return false;
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    return true;
}

long elapsed_ms(Clock::time_point since) {
    return static_cast<long>(std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now() - since).count());
}

// What the threads of one check report. The threads hold it, so it is still there when a thread is late.
struct Tally {
    std::atomic<long> started{0};
    std::atomic<long> finished{0};
    std::atomic<long> wrong{0};
    std::atomic<long> sum{0};
    std::atomic<bool> go{false};
    std::atomic<DWORD> thread_id{0};
};

// True when the function ran on a thread other than the caller's (the checks after this one need threads of their own).
bool check_one_thread() {
    const auto tally = std::make_shared<Tally>();
    const auto token = std::make_shared<int>(7);
    const std::string text(5000, 'x');
    CHECK(run_detached([tally, token, text] {
        tally->sum = *token + static_cast<long>(text.size());
        tally->thread_id = GetCurrentThreadId();
        ++tally->finished;
    }));
    CHECK(wait_until([&] { return tally->finished.load() > 0; }, 5000));
    CHECK(tally->sum == 5007);                                                        // its own data arrived whole
    const bool apart = tally->thread_id != 0 && tally->thread_id != GetCurrentThreadId();
    CHECK(apart);                                                                     // on a thread of its own
    CHECK(wait_until([&] { return token.use_count() == 1; }, 5000));                  // and let go of afterwards
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    CHECK(tally->finished == 1);                                                      // exactly once
    CHECK(!run_detached(std::function<void()>()));                                    // nothing to run is refused
    return apart;
}

void check_threads_at_once() {
    constexpr int kThreads = 64;
    const auto tally = std::make_shared<Tally>();
    const auto seen = std::make_shared<std::vector<std::atomic<int>>>(kThreads);
    for (auto& one : *seen) one = 0;
    int accepted = 0;
    for (int i = 0; i < kThreads; ++i) {
        const bool ok = run_detached([tally, seen, i] {
            ++tally->started;
            const auto give_up = Clock::now() + std::chrono::seconds(20);
            while (!tally->go && Clock::now() < give_up) std::this_thread::sleep_for(std::chrono::milliseconds(1));
            tally->sum += i;
            ++(*seen)[static_cast<size_t>(i)];
            ++tally->finished;
        });
        if (ok) ++accepted;
    }
    CHECK(accepted == kThreads);
    CHECK(wait_until([&] { return tally->started == kThreads; }, 20000));
    tally->go = true;
    CHECK(wait_until([&] { return tally->finished == kThreads; }, 20000));
    CHECK(tally->sum == kThreads * (kThreads - 1) / 2);
    bool each_once = true;
    for (const auto& one : *seen) each_once = each_once && one == 1;
    CHECK(each_once);  // every thread ran, none twice, each with its own number
}

// Short threads that end while the next ones begin, in bursts of six, the way connections come and go as a page loads.
void check_thread_churn() {
    constexpr int kBursts = 3000;
    constexpr int kBurst = 6;
    const auto tally = std::make_shared<Tally>();
    long refused = 0;
    for (int burst = 0; burst < kBursts; ++burst) {
        for (int i = 0; i < kBurst; ++i) {
            const long token = burst * 1000L + i;
            if (run_detached([tally, token, burst, i] {
                    if (token != burst * 1000L + i) ++tally->wrong;
                    ++tally->finished;
                })) {
                ++tally->started;
            } else {
                ++refused;
            }
        }
        std::this_thread::yield();
    }
    CHECK(refused == 0);
    CHECK(tally->started == static_cast<long>(kBursts) * kBurst);
    CHECK(wait_until([&] { return tally->finished == tally->started; }, 10000));  // none was lost
    CHECK(tally->wrong == 0);                                                      // none started with the wrong data
}

void check_refused_threads() {
    const auto tally = std::make_shared<Tally>();
    fail_detached_for_tests(2);
    CHECK(!run_detached([tally] { ++tally->finished; }));
    CHECK(!run_detached([tally] { ++tally->finished; }));
    CHECK(run_detached([tally] { ++tally->finished; }));  // the failures were two, and the next call works again
    CHECK(wait_until([&] { return tally->finished.load() > 0; }, 5000));
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    CHECK(tally->finished == 1);  // a refused function never runs
    fail_detached_for_tests(0);
}

// The number the system gives to the next handle. It climbs when handles are left open: the next one is then numbered after
// all of them, where it would have taken the place of one that was closed. (The count that GetProcessHandleCount gives is
// always 0 under Wine, so the numbers are what can be compared on both.)
uintptr_t next_handle_number() {
    HANDLE probe = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    const uintptr_t number = reinterpret_cast<uintptr_t>(probe);
    if (probe) CloseHandle(probe);
    return number;
}

// A thread that is done gives its handle back: a program that makes a thread for every connection does not collect one open
// handle for each of them.
void check_threads_give_back_their_handles() {
    constexpr int kRuns = 2000;
    constexpr uintptr_t kRoom = 400;  // 100 handles: a few come and go for other reasons while this runs
    const auto tally = std::make_shared<Tally>();
    const uintptr_t before = next_handle_number();
    CHECK(before != 0);
    long refused = 0;
    for (int i = 0; i < kRuns; ++i) {
        if (!run_detached([tally] { ++tally->finished; })) ++refused;
        if (i % 20 == 19) std::this_thread::yield();
    }
    CHECK(refused == 0);
    CHECK(wait_until([&] { return tally->finished == kRuns; }, 20000));
    const uintptr_t after = next_handle_number();
    CHECK(after != 0);
    CHECK(after < before + kRoom);  // a handle left open for each thread would number the next one two thousand places on
    if (after >= before + kRoom) {
        std::printf("   the next handle was number %llu before and %llu after\n", static_cast<unsigned long long>(before),
                    static_cast<unsigned long long>(after));
    }
}

// One request the way the page makes them: connect, ask, read until the server closes. Empty when nothing came back.
std::string ask(unsigned short port, const std::string& path, int timeout_ms = 10000) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return {};
    const DWORD timeout = static_cast<DWORD>(timeout_ms);
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&timeout), sizeof timeout);
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char*>(&timeout), sizeof timeout);
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(port);
    std::string answer;
    if (connect(s, reinterpret_cast<sockaddr*>(&addr), sizeof addr) == 0) {
        const std::string request = "GET " + path + " HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
        send(s, request.data(), static_cast<int>(request.size()), 0);
        char buffer[2048];
        for (;;) {
            const int got = recv(s, buffer, sizeof buffer, 0);
            if (got <= 0) break;
            answer.append(buffer, static_cast<size_t>(got));
        }
    }
    closesocket(s);
    return answer;
}

bool answered_ok(const std::string& answer, const std::string& path) {
    const std::string body = "ok " + path;
    return answer.rfind("HTTP/1.1 200 OK\r\n", 0) == 0 && answer.size() >= body.size() &&
           answer.compare(answer.size() - body.size(), body.size(), body) == 0;
}

bool start_server(HttpServer& server, const std::shared_ptr<std::atomic<long>>& handled) {
    std::string error;
    return server.start(
        [handled](const HttpRequest& req, HttpResponse& res) {
            ++*handled;
            res.send(200, "text/plain; charset=utf-8", "ok " + req.path);
        },
        1 << 20, error);
}

// Eight pages loading at once, each asking again and again: every question is answered, and stopping the server is quick
// because no connection is left waiting for a thread that never came.
void check_server_burst() {
    constexpr int kClients = 8;
    constexpr int kEach = 250;
    WSADATA data;
    WSAStartup(MAKEWORD(2, 2), &data);
    {
        const auto handled = std::make_shared<std::atomic<long>>(0);
        HttpServer server;
        CHECK(start_server(server, handled));
        const unsigned short port = server.port();
        CHECK(port != 0);

        const auto tally = std::make_shared<Tally>();
        for (int client = 0; client < kClients; ++client) {
            CHECK(run_detached([tally, port, client] {
                for (int n = 0; n < kEach; ++n) {
                    const std::string path = "/c" + std::to_string(client) + "/r" + std::to_string(n);
                    if (answered_ok(ask(port, path), path)) ++tally->sum; else ++tally->wrong;
                }
                ++tally->finished;
            }));
        }
        CHECK(wait_until([&] { return tally->finished == kClients; }, 120000));
        CHECK(tally->sum == static_cast<long>(kClients) * kEach);  // every question was answered, with its own words
        CHECK(tally->wrong == 0);
        CHECK(*handled == static_cast<long>(kClients) * kEach);
        const auto before = Clock::now();
        server.stop();
        CHECK(elapsed_ms(before) < 1500);  // a connection left waiting would make stop() wait its full three seconds
    }
    WSACleanup();
}

// A connection that gets no thread is dropped and forgotten; the next one is served as usual.
void check_server_without_threads() {
    WSADATA data;
    WSAStartup(MAKEWORD(2, 2), &data);
    {
        const auto handled = std::make_shared<std::atomic<long>>(0);
        HttpServer server;
        CHECK(start_server(server, handled));
        const unsigned short port = server.port();
        CHECK(answered_ok(ask(port, "/first"), "/first"));

        fail_detached_for_tests(3);
        for (int n = 0; n < 3; ++n) {
            const std::string answer = ask(port, "/dropped" + std::to_string(n), 5000);
            CHECK(answer.find("200 OK") == std::string::npos);  // no answer for a connection that got no thread
        }
        CHECK(*handled == 1);
        fail_detached_for_tests(0);

        CHECK(answered_ok(ask(port, "/after"), "/after"));
        CHECK(*handled == 2);
        const auto before = Clock::now();
        server.stop();
        CHECK(elapsed_ms(before) < 1500);  // the dropped connections were counted out
    }
    WSACleanup();
}

// A model download that gets no thread says so and leaves nothing behind: pressing Get again starts it, instead of being
// told that another download is still running. The stand-in Ollama is an HttpServer of this same program, which also asks
// run_detached for a thread per connection, so the refusal is armed by the stand-in itself, while it answers the "is
// Ollama running?" question: the next thread asked for is then the download's.
void check_model_download_without_a_thread() {
    WSADATA data;
    WSAStartup(MAKEWORD(2, 2), &data);
    {
        const auto pulls = std::make_shared<std::atomic<long>>(0);
        const auto arm = std::make_shared<std::atomic<bool>>(false);
        HttpServer ollama;
        std::string error;
        CHECK(ollama.start(
            [pulls, arm](const HttpRequest& req, HttpResponse& res) {
                if (req.path == "/api/version") {
                    if (arm->exchange(false)) fail_detached_for_tests(1);
                    res.send(200, "application/json", "{\"version\":\"0.5.0\"}");
                } else if (req.path == "/api/pull") {
                    ++*pulls;
                    res.send(200, "application/x-ndjson",
                             "{\"status\":\"pulling manifest\"}\n{\"status\":\"success\"}\n");
                } else {
                    res.send(404, "application/json", "{}");
                }
            },
            1 << 20, error));
        LocalConfig config;
        config.endpoint = ApiEndpoint{"127.0.0.1", ollama.port(), false};
        config.fake_ram_gb = 16;
        LocalAi local(config);

        *arm = true;
        const std::optional<LocalFailure> refused = local.begin_pull("qwen3:4b");
        fail_detached_for_tests(0);
        CHECK(!*arm);  // the stand-in was asked, and armed the refusal
        CHECK(refused.has_value());
        if (refused) {
            if (refused->status != 500) {
                std::printf("   begin_pull said: %d %s %s\n", refused->status, refused->code.c_str(), refused->message.c_str());
            }
            CHECK(refused->status == 500 && refused->code == "internal");
            CHECK(refused->message == "Could not start the download on this PC. Press Get again.");
        }
        CHECK(*pulls == 0);  // nothing was asked of Ollama

        const std::optional<LocalFailure> again = local.begin_pull("qwen3:4b");
        CHECK(!again.has_value());  // not "Another download is still running."
        if (again) std::printf("   begin_pull said: %s\n", again->message.c_str());
        CHECK(wait_until([&] { return *pulls == 1; }, 10000));  // and the download really started
        local.stop();
        ollama.stop();
    }
    WSACleanup();
}

}  // namespace

void test_threads() {
    // The other checks need threads of their own: without them they would wait for one another
    if (!check_one_thread()) return;
    check_threads_at_once();
    check_thread_churn();
    check_refused_threads();
    check_threads_give_back_their_handles();
    check_server_burst();
    check_server_without_threads();
    check_model_download_without_a_thread();
}
