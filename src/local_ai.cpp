#include "local_ai.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <map>
#include <thread>
#include <utility>

#include "config.h"
#include "todos.h"
#include "util.h"

namespace aether {

namespace fs = std::filesystem;

// ---------------------------------------------------------------- what fits
Fit fit_for(double need_gb, double total_gb) {
    if (total_gb <= 0) return Fit::Ok;  // memory unknown: neither promise nor refuse
    if (need_gb <= total_gb * kFitGreat) return Fit::Great;
    if (need_gb <= total_gb * kFitOk) return Fit::Ok;
    return Fit::No;
}

const char* fit_name(Fit fit) {
    switch (fit) {
        case Fit::Great: return "great";
        case Fit::Ok: return "ok";
        default: return "no";
    }
}

double budget_gb(double total_gb) { return total_gb * kFitGreat; }

// A file's size, plus room for 8192 tokens of memory and the program itself.
double estimate_need_gb(long long file_bytes) {
    double gb = static_cast<double>(file_bytes) / 1e9;
    return gb * 1.05 + 1.5;
}

static std::string lower_ascii(std::string_view text) {
    std::string out(text);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::string canonical_tag(std::string_view tag) {
    std::string out = lower_ascii(tag);
    size_t slash = out.rfind('/');
    size_t colon = out.find(':', slash == std::string::npos ? 0 : slash);
    if (colon == std::string::npos) out += ":latest";
    return out;
}

const CatalogModel* find_catalog_model(std::string_view tag) {
    const std::string wanted = canonical_tag(tag);
    for (const CatalogModel& m : kLocalCatalog) {
        if (canonical_tag(m.id) == wanted) return &m;
    }
    return nullptr;
}

std::string recommended_tag(double total_gb) {
    for (const char* id : {"qwen3:4b", "llama3.2:3b", "llama3.2:1b"}) {
        const CatalogModel* m = find_catalog_model(id);
        if (m && fit_for(m->need_gb, total_gb) == Fit::Great) return id;
    }
    return {};
}

static std::string brief(const std::string& text, size_t limit = 240) {
    std::string t = collapse_spaces(text);
    if (utf8_count(t) <= limit) return t;
    return utf8_prefix(t, limit - 1) + "\xE2\x80\xA6";
}

static bool mentions(const std::string& text, const char* word) {
    return lower_ascii(text).find(word) != std::string::npos;
}

UpstreamError local_error(int http_status, std::string_view message) {
    const std::string text(message);
    if (mentions(text, "memory") || mentions(text, "out of resources") || mentions(text, "unable to allocate")) {
        return {"local_memory",
                "This PC does not have enough free memory for that model right now. Close other apps, or pick a smaller model."};
    }
    if (http_status == 404 || mentions(text, "not found") || mentions(text, "try pulling")) {
        return {"local_missing", "That model is not installed. Open Settings, then Local AI, to get it."};
    }
    if (!text.empty()) return {"local", brief(text)};
    return {"local", "Ollama answered with HTTP " + std::to_string(http_status) + "."};
}

std::string pull_message(std::string_view status) {
    std::string s = lower_ascii(status);
    if (s.find("manifest") != std::string::npos && s.find("writing") == std::string::npos) return "Getting ready";
    if (s.find("verifying") != std::string::npos) return "Checking the download";
    if (s.find("writing") != std::string::npos) return "Almost done";
    if (s.find("removing") != std::string::npos) return "Tidying up";
    if (s == "success") return "Done";
    if (s.rfind("pulling", 0) == 0 || s.find("download") != std::string::npos) return "Downloading";
    return "Working";
}

// ---------------------------------------------------------------- plain HTTP pieces
bool ChunkedDecoder::feed(std::string_view in, const std::function<void(std::string_view)>& emit) {
    size_t i = 0;
    while (i < in.size()) {
        switch (state_) {
            case State::Size: {
                char c = in[i++];
                if (c != '\n') {
                    line_ += c;
                    if (line_.size() > 64) return false;
                    break;
                }
                if (!line_.empty() && line_.back() == '\r') line_.pop_back();
                std::string hex = trim(line_.substr(0, line_.find(';')));
                line_.clear();
                if (hex.empty() || hex.size() > 8) return false;
                size_t value = 0;
                for (char h : hex) {
                    int digit = h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10
                              : h >= 'A' && h <= 'F' ? h - 'A' + 10 : -1;
                    if (digit < 0) return false;
                    value = value * 16 + static_cast<size_t>(digit);
                }
                if (value == 0) {
                    state_ = State::Trailer;
                } else {
                    remaining_ = value;
                    state_ = State::Data;
                }
                break;
            }
            case State::Data: {
                size_t take = std::min(remaining_, in.size() - i);
                emit(in.substr(i, take));
                i += take;
                remaining_ -= take;
                if (remaining_ == 0) state_ = State::DataEnd;
                break;
            }
            case State::DataEnd: {
                char c = in[i++];
                if (c == '\r') break;
                if (c != '\n') return false;
                state_ = State::Size;
                break;
            }
            case State::Trailer: {
                char c = in[i++];
                if (c != '\n') {
                    if (c != '\r') line_ += c;
                    if (line_.size() > 4096) return false;
                    break;
                }
                const bool blank = line_.empty();
                line_.clear();
                if (blank) state_ = State::Done;
                break;
            }
            case State::Done:
                return true;  // nothing more is expected; ignore the rest
        }
    }
    return true;
}

void LineSplitter::feed(std::string_view in, const std::function<void(const std::string&)>& on_line) {
    for (char c : in) {
        if (c != '\n') {
            line_ += c;
            continue;
        }
        if (!line_.empty() && line_.back() == '\r') line_.pop_back();
        std::string done = std::move(line_);
        line_.clear();
        if (!done.empty()) on_line(done);
    }
}

void LineSplitter::flush(const std::function<void(const std::string&)>& on_line) {
    std::string rest = std::move(line_);
    line_.clear();
    if (!rest.empty() && rest.back() == '\r') rest.pop_back();
    if (!rest.empty()) on_line(rest);
}

namespace {

// What exchange() returns when there is no HTTP status.
constexpr int kRefused = 0;     // nothing is listening
constexpr int kLost = -1;       // the connection broke
constexpr int kTimeout = -2;    // nothing arrived for too long
constexpr int kCancelled = -3;  // the caller said stop

void start_winsock() {
    static std::once_flag once;
    std::call_once(once, [] {
        WSADATA data;
        WSAStartup(MAKEWORD(2, 2), &data);
    });
}

struct Socket {
    SOCKET s;
    ~Socket() {
        if (s != INVALID_SOCKET) closesocket(s);
    }
};

bool wait_for(SOCKET s, bool for_write, int ms) {
    fd_set set;
    FD_ZERO(&set);
    FD_SET(s, &set);
    timeval tv{ms / 1000, (ms % 1000) * 1000};
    int ready = for_write ? select(0, nullptr, &set, nullptr, &tv) : select(0, &set, nullptr, nullptr, &tv);
    return ready > 0;
}

std::string header_value(const std::string& head, const char* name) {
    const std::string wanted = lower_ascii(name) + ":";
    size_t start = head.find("\r\n");
    while (start != std::string::npos && start + 2 < head.size()) {
        start += 2;
        size_t end = head.find("\r\n", start);
        std::string line = head.substr(start, end == std::string::npos ? std::string::npos : end - start);
        if (lower_ascii(line).rfind(wanted, 0) == 0) return trim(line.substr(wanted.size()));
        start = end;
    }
    return {};
}

// One HTTP/1.1 request to Ollama on this PC. The body arrives in on_body (chunked data already
// decoded); returning false from it stops reading. Returns the HTTP status, or kRefused, kLost,
// kTimeout or kCancelled. idle_ms is how long the line may stay silent. Closing the socket is
// all it takes to end a reply: Ollama stops writing it when the client goes away.
int exchange(const ApiEndpoint& endpoint, const char* method, const std::string& path, const std::string& body,
             int connect_ms, int idle_ms, const std::function<bool(std::string_view)>& on_body,
             const std::function<bool()>& cancelled) {
    start_winsock();
    Socket sock{::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)};
    if (sock.s == INVALID_SOCKET) return kLost;
    u_long nonblocking = 1;
    ioctlsocket(sock.s, FIONBIO, &nonblocking);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(endpoint.port);
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);  // this PC only, whatever name was given
    if (connect(sock.s, reinterpret_cast<sockaddr*>(&address), sizeof address) == SOCKET_ERROR) {
        if (WSAGetLastError() != WSAEWOULDBLOCK) return kRefused;
        fd_set writable, failed;
        FD_ZERO(&writable);
        FD_ZERO(&failed);
        FD_SET(sock.s, &writable);
        FD_SET(sock.s, &failed);
        timeval tv{connect_ms / 1000, (connect_ms % 1000) * 1000};
        int ready = select(0, nullptr, &writable, &failed, &tv);
        if (ready <= 0 || FD_ISSET(sock.s, &failed) || !FD_ISSET(sock.s, &writable)) return kRefused;
    }

    std::string request = std::string(method) + " " + path + " HTTP/1.1\r\nHost: 127.0.0.1:" +
                          std::to_string(endpoint.port) + "\r\nUser-Agent: Aether\r\nAccept: */*\r\nConnection: close\r\n";
    if (!body.empty()) {
        request += "Content-Type: application/json\r\nContent-Length: " + std::to_string(body.size()) + "\r\n";
    }
    request += "\r\n" + body;
    size_t sent = 0;
    while (sent < request.size()) {
        if (cancelled()) return kCancelled;
        int n = send(sock.s, request.data() + sent, static_cast<int>(std::min<size_t>(request.size() - sent, 65536)), 0);
        if (n == SOCKET_ERROR) {
            if (WSAGetLastError() == WSAEWOULDBLOCK) {
                wait_for(sock.s, true, 100);
                continue;
            }
            return kLost;
        }
        sent += static_cast<size_t>(n);
    }

    std::string head;
    bool have_head = false, chunked = false;
    long long length = -1, got = 0;
    int status = 0;
    ChunkedDecoder decoder;
    ULONGLONG last_data = GetTickCount64();
    char buffer[16384];
    for (;;) {
        if (cancelled()) return kCancelled;
        if (!wait_for(sock.s, false, 100)) {
            if (GetTickCount64() - last_data > static_cast<ULONGLONG>(idle_ms)) return kTimeout;
            continue;
        }
        int n = recv(sock.s, buffer, sizeof buffer, 0);
        if (n == SOCKET_ERROR) {
            if (WSAGetLastError() == WSAEWOULDBLOCK) continue;
            return kLost;
        }
        if (n == 0) {  // the other side closed
            if (!have_head) return kLost;
            if (chunked) return decoder.finished() ? status : kLost;
            return length >= 0 && got < length ? kLost : status;
        }
        last_data = GetTickCount64();
        std::string_view piece(buffer, static_cast<size_t>(n));
        std::string rest;
        if (!have_head) {
            head.append(piece);
            size_t end = head.find("\r\n\r\n");
            if (end == std::string::npos) {
                if (head.size() > 65536) return kLost;
                continue;
            }
            rest = head.substr(end + 4);
            head.resize(end);
            size_t space = head.find(' ');
            status = space == std::string::npos ? 0 : std::atoi(head.c_str() + space + 1);
            if (status < 100) return kLost;
            chunked = lower_ascii(header_value(head, "transfer-encoding")).find("chunked") != std::string::npos;
            const std::string declared = header_value(head, "content-length");
            if (!declared.empty()) length = std::atoll(declared.c_str());
            have_head = true;
            piece = rest;
            if (piece.empty()) {
                if (!chunked && length == 0) return status;
                continue;
            }
        }
        bool keep_going = true;
        if (chunked) {
            if (!decoder.feed(piece, [&](std::string_view data) {
                    if (keep_going && !on_body(data)) keep_going = false;
                })) {
                return kLost;
            }
            if (!keep_going || decoder.finished()) return status;
        } else {
            got += static_cast<long long>(piece.size());
            if (!on_body(piece)) return status;
            if (length >= 0 && got >= length) return status;
        }
    }
}

constexpr size_t kMaxReplyBytes = 8 * 1024 * 1024;

std::string find_ollama_exe() {
    std::string forced = env_var(L"AETHER_OLLAMA_EXE");
    std::error_code ec;
    if (!forced.empty()) {
        fs::path path(widen(forced));
        return fs::is_regular_file(path, ec) ? narrow(path.wstring()) : std::string();
    }
    std::vector<fs::path> places;
    std::string local = env_var(L"LOCALAPPDATA");
    if (!local.empty()) places.push_back(fs::path(widen(local)) / "Programs" / "Ollama" / "ollama.exe");
    std::string program_files = env_var(L"ProgramFiles");
    if (!program_files.empty()) places.push_back(fs::path(widen(program_files)) / "Ollama" / "ollama.exe");
    for (const fs::path& place : places) {
        if (fs::is_regular_file(place, ec)) return narrow(place.wstring());
    }
    wchar_t found[MAX_PATH];
    DWORD n = SearchPathW(nullptr, L"ollama.exe", nullptr, MAX_PATH, found, nullptr);
    if (n > 0 && n < MAX_PATH) return narrow(std::wstring(found, n));
    return {};
}

// The messages Ollama is sent: the system text, then every turn as plain text.
Json ollama_messages(const Json& request) {
    Json out = Json::array();
    const std::string system = request.get_str("system");
    const auto add = [&](const std::string& role, const std::string& text) {
        Json message = Json::object();
        message.set("role", role);
        message.set("content", text);
        out.push(std::move(message));
    };
    if (!system.empty()) add("system", system);
    for (const Json& m : request.at("messages").items()) {
        std::string text;
        const Json& content = m.at("content");
        if (content.is_string()) {
            text = content.str();
        } else {
            for (const Json& block : content.items()) {
                if (block.get_str("type") != "text") continue;
                if (!text.empty()) text += "\n";
                text += block.get_str("text");
            }
        }
        add(m.get_str("role"), text);
    }
    return out;
}

std::string friendly_pull_error(const std::string& raw) {
    if (mentions(raw, "does not exist") || mentions(raw, "not found") || mentions(raw, "file does not exist")) {
        return "Ollama has no model with that name. Check the spelling.";
    }
    if (mentions(raw, "no space left") || mentions(raw, "not enough space") || mentions(raw, "disk")) {
        return "There is not enough free disk space for this model.";
    }
    if (mentions(raw, "eof") || mentions(raw, "connection") || mentions(raw, "timeout") || mentions(raw, "reset")) {
        return "The download was interrupted. Press Get again: it carries on where it stopped.";
    }
    return brief(raw.empty() ? std::string("The download did not finish.") : raw);
}

}  // namespace

// ---------------------------------------------------------------- the engine
struct LocalAi::PullJob {
    std::mutex lock;
    std::string model;
    std::string status = "pulling";  // pulling, done, error or idle (cancelled)
    std::string message = "Getting ready";
    std::string error;
    long long done = 0;
    long long total = 0;
    std::map<std::string, std::pair<long long, long long>> layers;  // digest -> (done, total)
    std::atomic<bool> cancel{false};
};

LocalAi::LocalAi(LocalConfig config) : config_(std::move(config)) {}

std::string LocalAi::call(const char* method, const std::string& path, const std::string& body, int& code,
                          int idle_ms) const {
    std::string out;
    code = exchange(config_.endpoint, method, path, body, 1500, idle_ms,
                    [&](std::string_view piece) {
                        if (out.size() < kMaxReplyBytes) out.append(piece);
                        return true;
                    },
                    [] { return false; });
    return out;
}

RamInfo LocalAi::ram() const {
    if (config_.fake_ram_gb > 0) return {config_.fake_ram_gb, config_.fake_ram_gb / 2};
    MEMORYSTATUSEX m{};
    m.dwLength = sizeof m;
    if (!GlobalMemoryStatusEx(&m)) return {};
    const double gib = 1024.0 * 1024.0 * 1024.0;
    return {static_cast<double>(m.ullTotalPhys) / gib, static_cast<double>(m.ullAvailPhys) / gib};
}

bool LocalAi::engine_installed() const { return !find_ollama_exe().empty(); }

bool LocalAi::engine_running() const {
    int code = 0;
    call("GET", "/api/version", "", code, 2500);
    return code == 200;
}

// One entry of Ollama's model list. A cloud model says where it really runs (remote_host or remote_model), and its file
// is only a few bytes long.
static InstalledModel installed_from(const Json& m, std::string name) {
    InstalledModel model;
    model.name = std::move(name);
    model.size = m.at("size").integer();
    model.cloud = !m.get_str("remote_host").empty() || !m.get_str("remote_model").empty();
    return model;
}

std::vector<InstalledModel> LocalAi::models_at(const std::string& path) const {
    std::vector<InstalledModel> out;
    int code = 0;
    const std::string body = call("GET", path, "", code);
    Json j;
    if (code != 200 || !Json::parse(body, j)) return out;
    for (const Json& m : j.at("models").items()) {
        std::string name = m.get_str("name");
        if (name.empty()) name = m.get_str("model");
        if (name.empty()) continue;
        out.push_back(installed_from(m, std::move(name)));
    }
    return out;
}

std::optional<std::vector<InstalledModel>> LocalAi::installed() const {
    int code = 0;
    const std::string body = call("GET", "/api/tags", "", code);
    Json j;
    if (code != 200 || !Json::parse(body, j)) return std::nullopt;
    std::vector<InstalledModel> out;
    for (const Json& m : j.at("models").items()) {
        std::string name = m.get_str("name");
        if (name.empty()) name = m.get_str("model");
        if (!name.empty()) out.push_back(installed_from(m, std::move(name)));
    }
    return out;
}

static double round1(double x) { return std::round(x * 10) / 10; }

Json LocalAi::status() {
    int code = 0;
    const std::string version_body = call("GET", "/api/version", "", code, 2500);
    const bool running = code == 200;
    std::string version;
    if (running) {
        Json v;
        if (Json::parse(version_body, v)) version = v.get_str("version");
    }
    const bool found = running || !find_ollama_exe().empty();

    Json engine = Json::object();
    engine.set("state", running ? "running" : found ? "stopped" : "missing");
    engine.set("version", version);

    const RamInfo mem = ram();
    Json ram_json = Json::object();
    ram_json.set("totalGb", round1(mem.total_gb));
    ram_json.set("freeGb", round1(mem.free_gb));
    ram_json.set("budgetGb", round1(budget_gb(mem.total_gb)));

    std::vector<InstalledModel> have = running ? models_at("/api/tags") : std::vector<InstalledModel>();
    std::vector<InstalledModel> loaded = running ? models_at("/api/ps") : std::vector<InstalledModel>();
    const std::string recommended = recommended_tag(mem.total_gb);

    Json models = Json::array();
    std::vector<bool> listed(have.size(), false);
    for (const CatalogModel& c : kLocalCatalog) {
        bool installed = false;
        for (size_t i = 0; i < have.size(); ++i) {
            if (canonical_tag(have[i].name) == canonical_tag(c.id)) {
                installed = true;
                listed[i] = true;
            }
        }
        Json row = Json::object();
        row.set("id", c.id);
        row.set("label", c.label);
        row.set("note", c.note);
        row.set("installed", installed);
        row.set("fit", fit_name(fit_for(c.need_gb, mem.total_gb)));
        row.set("recommended", recommended == c.id);
        row.set("needGb", c.need_gb);
        row.set("downloadGb", c.download_gb);
        models.push(std::move(row));
    }
    for (size_t i = 0; i < have.size(); ++i) {  // models the person got some other way
        if (listed[i]) continue;
        const double need = estimate_need_gb(have[i].size);
        Json row = Json::object();
        row.set("id", have[i].name);
        row.set("label", have[i].name);
        row.set("note", "Already on this PC.");
        row.set("installed", true);
        row.set("fit", fit_name(fit_for(need, mem.total_gb)));
        row.set("recommended", false);
        row.set("needGb", round1(need));
        row.set("downloadGb", round1(static_cast<double>(have[i].size) / 1e9));
        models.push(std::move(row));
    }

    Json in_memory = Json::array();
    for (const InstalledModel& m : loaded) {
        const CatalogModel* c = find_catalog_model(m.name);
        Json row = Json::object();
        row.set("id", m.name);
        row.set("label", c ? c->label : m.name.c_str());
        in_memory.push(std::move(row));
    }

    Json pull = Json::object();
    std::shared_ptr<PullJob> job;
    {
        std::lock_guard<std::mutex> guard(lock_);
        job = pull_;
    }
    if (job) {
        std::lock_guard<std::mutex> guard(job->lock);
        pull.set("status", job->status);
        pull.set("model", job->model);
        pull.set("message", job->message);
        pull.set("error", job->error);
        pull.set("done", job->done);
        pull.set("total", job->total);
    } else {
        pull.set("status", "idle");
        pull.set("model", "");
        pull.set("message", "");
        pull.set("error", "");
        pull.set("done", 0);
        pull.set("total", 0);
    }

    Json body = Json::object();
    body.set("engine", std::move(engine));
    body.set("ram", std::move(ram_json));
    body.set("models", std::move(models));
    body.set("loaded", std::move(in_memory));
    body.set("pull", std::move(pull));
    return body;
}

std::optional<LocalFailure> LocalAi::begin_pull(const std::string& tag) {
    if (!config::is_local_tag(tag)) return LocalFailure{400, "That is not a model name Ollama can use.", "bad_request"};
    if (!engine_running()) {
        return LocalFailure{409, "Ollama is not running. Start it first.", "local_off"};
    }
    const RamInfo mem = ram();
    if (const CatalogModel* c = find_catalog_model(tag)) {
        if (fit_for(c->need_gb, mem.total_gb) == Fit::No) {
            return LocalFailure{400, std::string(c->label) + " needs more memory than this PC can spare.", "local_memory"};
        }
    }
    auto job = std::make_shared<PullJob>();
    job->model = tag;
    {
        std::lock_guard<std::mutex> guard(lock_);
        if (pull_) {
            std::lock_guard<std::mutex> inner(pull_->lock);
            if (pull_->status == "pulling") return LocalFailure{409, "Another download is still running.", "busy"};
        }
        pull_ = job;
    }
    // A model whose files alone would not run here is stopped as soon as its size is known.
    const double limit_bytes = mem.total_gb > 0 ? mem.total_gb * kFitOk * 1024.0 * 1024.0 * 1024.0 : 0;
    const ApiEndpoint endpoint = config_.endpoint;
    if (!run_detached([job, endpoint, limit_bytes, total_gb = mem.total_gb] {
        Json body = Json::object();
        body.set("model", job->model);
        body.set("name", job->model);
        body.set("stream", true);
        LineSplitter lines;
        bool success = false, too_big = false;
        std::string failure;
        const auto on_line = [&](const std::string& line) {
            Json j;
            if (!Json::parse(line, j)) return;
            if (const Json* e = j.find("error")) {
                failure = friendly_pull_error(e->str());
                return;
            }
            const std::string step = j.get_str("status");
            std::lock_guard<std::mutex> guard(job->lock);
            job->message = pull_message(step);
            const std::string digest = j.get_str("digest");
            if (!digest.empty()) {
                auto& layer = job->layers[digest];
                const Json* total = j.find("total");
                const Json* done = j.find("completed");
                if (total && total->is_number()) layer.second = total->integer();
                if (done && done->is_number()) layer.first = done->integer();
                job->done = 0;
                job->total = 0;
                for (const auto& entry : job->layers) {
                    job->done += entry.second.first;
                    job->total += entry.second.second;
                }
                if (limit_bytes > 0 && static_cast<double>(job->total) > limit_bytes) too_big = true;
            }
            if (step == "success") success = true;
        };
        const int code = exchange(
            endpoint, "POST", "/api/pull", body.dump(), 2000, 180000,
            [&](std::string_view piece) {
                lines.feed(piece, on_line);
                return failure.empty() && !too_big;
            },
            [&] { return job->cancel.load(); });
        lines.flush(on_line);

        std::lock_guard<std::mutex> guard(job->lock);
        if (job->cancel.load()) {
            job->status = "idle";
            job->message = "";
        } else if (too_big) {
            char text[160];
            std::snprintf(text, sizeof text,
                          "That model is about %.0f GB, which is too big for this PC's %.0f GB of memory. Pick a smaller one.",
                          static_cast<double>(job->total) / 1e9, total_gb);
            job->status = "error";
            job->error = text;
        } else if (!failure.empty()) {
            job->status = "error";
            job->error = failure;
        } else if (success) {
            job->status = "done";
            job->message = "Done";
        } else if (code == kRefused || code == kLost || code == kTimeout) {
            job->status = "error";
            job->error = "Ollama stopped answering. Check that it is still running, then press Get again.";
        } else if (code >= 400) {
            job->status = "error";
            job->error = "Ollama answered with HTTP " + std::to_string(code) + ".";
        } else {
            job->status = "error";
            job->error = "The download stopped before it finished. Press Get again: it carries on where it stopped.";
        }
    })) {
        // No thread to be had: nothing was started, so the next press of Get begins again from a clean slate.
        std::lock_guard<std::mutex> guard(lock_);
        if (pull_ == job) pull_.reset();
        return LocalFailure{500, "Could not start the download on this PC. Press Get again.", "internal"};
    }
    return std::nullopt;
}

void LocalAi::cancel_pull() {
    std::shared_ptr<PullJob> job;
    {
        std::lock_guard<std::mutex> guard(lock_);
        job = pull_;
    }
    if (job) job->cancel.store(true);
}

void LocalAi::stop() { cancel_pull(); }

std::optional<LocalFailure> LocalAi::remove_model(const std::string& tag) {
    if (!config::is_local_tag(tag)) return LocalFailure{400, "That is not a model name Ollama can use.", "bad_request"};
    if (!engine_running()) return LocalFailure{409, "Ollama is not running. Start it first.", "local_off"};
    Json body = Json::object();
    body.set("model", tag);
    body.set("name", tag);
    int code = 0;
    const std::string reply = call("DELETE", "/api/delete", body.dump(), code, 30000);
    if (code == 200) return std::nullopt;
    if (code == 404) return LocalFailure{404, "That model is not installed.", "local_missing"};
    Json j;
    std::string why = Json::parse(reply, j) ? j.get_str("error") : std::string();
    return LocalFailure{500, why.empty() ? "Ollama could not remove that model." : brief(why), "local"};
}

std::optional<LocalFailure> LocalAi::start_engine() {
    if (engine_running()) return std::nullopt;
    const std::string exe = find_ollama_exe();
    if (exe.empty()) {
        return LocalFailure{404, "Ollama is not installed on this PC. Install it first, then press Check again.", "local_off"};
    }
    std::wstring command = L"\"" + widen(exe) + L"\" serve";
    STARTUPINFOW startup{};
    startup.cb = sizeof startup;
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(nullptr, command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &startup,
                        &process)) {
        return LocalFailure{500, "Ollama could not be started. Open it from the Start menu instead.", "local_off"};
    }
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    for (int waited = 0; waited < 12000; waited += 250) {
        if (engine_running()) return std::nullopt;
        Sleep(250);
    }
    return LocalFailure{504, "Ollama was started but is not answering yet. Wait a moment, then press Check again.",
                        "local_off"};
}

std::optional<LocalFailure> LocalAi::unload_all() {
    if (!engine_running()) return LocalFailure{409, "Ollama is not running.", "local_off"};
    for (const InstalledModel& m : models_at("/api/ps")) {
        Json body = Json::object();
        body.set("model", m.name);
        body.set("keep_alive", 0);
        int code = 0;
        call("POST", "/api/generate", body.dump(), code, 15000);
    }
    for (int waited = 0; waited < 3000; waited += 150) {
        if (models_at("/api/ps").empty()) break;
        Sleep(150);
    }
    return std::nullopt;
}

std::optional<UpstreamError> LocalAi::chat(const Json& request, const std::function<bool(const std::string&)>& on_text,
                                           const std::function<bool()>& cancelled, Usage& usage) const {
    Json options = Json::object();
    options.set("num_ctx", config::kLocalContext);
    options.set("num_predict", config::kLocalMaxReply);
    Json body = Json::object();
    body.set("model", request.get_str("model"));
    body.set("messages", ollama_messages(request));
    body.set("stream", true);
    body.set("think", false);  // the page shows answers, not thoughts; thinking is slow on a PC without a big GPU
    body.set("options", std::move(options));
    body.set("keep_alive", "5m");
    const std::string payload = body.dump();

    LineSplitter lines;
    TagFilter think = make_think_filter();
    std::optional<UpstreamError> failure;
    bool finished = false, stopped = false;
    const auto show = [&](const std::string& text) {
        if (!text.empty() && !stopped && !on_text(text)) stopped = true;
    };
    const auto on_line = [&](const std::string& line) {
        if (failure || stopped || finished) return;
        Json j;
        if (!Json::parse(line, j)) return;
        if (const Json* e = j.find("error")) {
            failure = local_error(500, e->str());
            return;
        }
        show(think.feed(j.at("message").get_str("content")));
        if (j.at("done").boolean()) {
            finished = true;
            const Json& in = j.at("prompt_eval_count");
            const Json& out = j.at("eval_count");
            if (in.is_number()) usage.input_tokens = in.integer();
            if (out.is_number()) usage.output_tokens = out.integer();
            usage.stop_reason = j.get_str("done_reason") == "length" ? "max_tokens" : "end_turn";
        }
    };

    std::string error_body;
    int code = exchange(
        config_.endpoint, "POST", "/api/chat", payload, 2000, 600000,
        [&](std::string_view piece) {
            if (!stopped && !failure && !finished) {
                // A refusal arrives as one plain JSON body, which the line reader handles as a line.
                lines.feed(piece, on_line);
                if (error_body.size() < 65536) error_body.append(piece);
            }
            return !stopped && !failure && !finished;
        },
        cancelled);
    if (code == kCancelled || stopped) return std::nullopt;
    if (failure) return failure;
    if (code == kRefused) {
        return UpstreamError{"local_off", "Ollama is not running. Open Settings, then Local AI, to start it."};
    }
    if (code == kTimeout || code == kLost) {
        return UpstreamError{"local", "Ollama stopped answering before the reply was finished. It may have run out of memory."};
    }
    if (code != 200) {
        Json j;
        std::string why = Json::parse(error_body, j) ? j.get_str("error") : std::string();
        return local_error(code, why);
    }
    lines.flush(on_line);
    if (failure) return failure;
    show(think.finish(finished));
    if (stopped) return std::nullopt;
    if (!finished) {
        return UpstreamError{"local", "Ollama stopped answering before the reply was finished. It may have run out of memory."};
    }
    return std::nullopt;
}

}  // namespace aether
