#include "mcp.h"

#include <algorithm>
#include <chrono>
#include <deque>
#include <set>

#include "notes_server.h"
#include "util.h"

#ifdef _WIN32
#include <windows.h>
#include <winhttp.h>
#else
#include <fcntl.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace aether::mcp {

// ---------------------------------------------------------------- pure helpers

std::optional<std::vector<std::string>> split_args(const std::string& line, std::string& error) {
    std::vector<std::string> out;
    std::string cur;
    bool have = false;
    char quote = 0;
    for (size_t i = 0; i < line.size(); ++i) {
        char c = line[i];
        if (quote) {
            if (c == '\\' && quote == '"' && i + 1 < line.size() && line[i + 1] == '"') {
                cur += '"';
                ++i;
            } else if (c == quote) {
                quote = 0;
            } else {
                cur += c;
            }
        } else if (c == '"' || c == '\'') {
            quote = c;
            have = true;
        } else if (c == ' ' || c == '\t') {
            if (have || !cur.empty()) out.push_back(cur);
            cur.clear();
            have = false;
        } else {
            cur += c;
        }
    }
    if (quote) {
        error = "A quote in the arguments is never closed.";
        return std::nullopt;
    }
    if (have || !cur.empty()) out.push_back(cur);
    return out;
}

std::string slug(const std::string& name, size_t max_len) {
    std::string out;
    for (unsigned char c : name) {
        if (c >= 'A' && c <= 'Z') c = static_cast<unsigned char>(c - 'A' + 'a');
        if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) out += static_cast<char>(c);
        if (out.size() >= max_len) break;
    }
    return out.empty() ? "server" : out;
}

std::string model_tool_name(const std::string& connector_slug, const std::string& tool) {
    std::string t;
    for (unsigned char c : tool) {
        bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
        t += ok ? static_cast<char>(c) : '_';
    }
    if (t.empty()) t = "tool";
    std::string name = "mcp__" + connector_slug + "__" + t;
    if (name.size() > 64) name.resize(64);
    return name;
}

namespace {

bool is_reply_for(const Json& j, long long id) {
    if (!j.is_object() || !j.at("id").is_number() || j.at("id").integer(-1) != id) return false;
    return j.find("result") != nullptr || j.find("error") != nullptr;
}

std::optional<Json> find_in(const Json& j, long long id) {
    if (j.is_array()) {
        for (const Json& item : j.items())
            if (is_reply_for(item, id)) return item;
        return std::nullopt;
    }
    if (is_reply_for(j, id)) return j;
    return std::nullopt;
}

}  // namespace

std::optional<Json> reply_in_body(const std::string& content_type, const std::string& body, long long id) {
    const bool sse = content_type.find("text/event-stream") != std::string::npos ||
                     body.rfind("data:", 0) == 0 || body.rfind("event:", 0) == 0 || body.rfind(":", 0) == 0;
    if (!sse) {
        Json j;
        if (!Json::parse(body, j)) return std::nullopt;
        return find_in(j, id);
    }
    std::string data;
    auto flush = [&]() -> std::optional<Json> {
        std::optional<Json> found;
        if (!data.empty()) {
            Json j;
            if (Json::parse(data, j)) found = find_in(j, id);
        }
        data.clear();
        return found;
    };
    size_t pos = 0;
    while (pos <= body.size()) {
        size_t nl = body.find('\n', pos);
        std::string line = body.substr(pos, nl == std::string::npos ? std::string::npos : nl - pos);
        pos = nl == std::string::npos ? body.size() + 1 : nl + 1;
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.empty()) {
            if (auto f = flush()) return f;
        } else if (line.rfind("data:", 0) == 0) {
            std::string v = line.substr(5);
            if (!v.empty() && v[0] == ' ') v.erase(0, 1);
            if (!data.empty()) data += '\n';
            data += v;
        }
    }
    return flush();
}

std::string result_text(const Json& result, bool& is_error) {
    is_error = result.at("isError").boolean(false);
    std::string out;
    auto add = [&](const std::string& piece) {
        if (!out.empty()) out += "\n\n";
        out += piece;
    };
    for (const Json& part : result.at("content").items()) {
        const std::string type = part.get_str("type");
        if (type == "text") {
            add(part.get_str("text"));
        } else if (type == "image" || type == "audio") {
            add("[" + type + " " + part.get_str("mimeType", "data") + " left out: Aether shows only text from tools]");
        } else if (type == "resource") {
            const Json& r = part.at("resource");
            if (r.at("text").is_string()) add(r.get_str("text"));
            else add("[resource " + r.get_str("uri") + " left out]");
        } else if (type == "resource_link") {
            add("[link " + part.get_str("name") + ": " + part.get_str("uri") + "]");
        }
    }
    if (out.empty() && result.find("structuredContent")) out = result.at("structuredContent").dump();
    if (out.empty()) out = is_error ? "The tool failed and gave no reason." : "(The tool returned nothing.)";
    return out;
}

std::string args_summary(const Json& arguments, size_t max_chars) {
    std::string out;
    if (arguments.is_object()) {
        for (const std::string& key : arguments.keys()) {
            if (!out.empty()) out += ", ";
            out += key + "=" + arguments.at(key).dump();
        }
    }
    if (out.empty()) return "no arguments";
    if (utf8_count(out) > max_chars) out = utf8_prefix(out, max_chars) + "...";
    return out;
}

// ---------------------------------------------------------------- stdio transport

namespace {

class StdioTransport : public Transport {
public:
    ~StdioTransport() override { close(); }

    bool open(const std::string& command, const std::string& args, std::string& error) {
#ifdef _WIN32
        return open_windows(command, args, error);
#else
        return open_posix(command, args, error);
#endif
    }

    std::optional<Json> request(const Json& message, int timeout_ms, std::string& error) override {
        std::lock_guard<std::mutex> one_at_a_time(request_lock_);
        const long long id = message.at("id").integer(-1);
        if (!write_line(message.dump())) {
            error = stopped_text();
            return std::nullopt;
        }
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
        std::unique_lock<std::mutex> lk(mu_);
        for (;;) {
            while (!inbox_.empty()) {
                Json m = std::move(inbox_.front());
                inbox_.pop_front();
                if (is_reply_for(m, id)) return m;
                if (m.is_object() && m.find("method") && m.at("id").is_number()) {
                    // The server asks something of us. Ping is the only thing a bare client answers.
                    Json reply = Json::object();
                    reply.set("jsonrpc", "2.0");
                    reply.set("id", m.at("id"));
                    if (m.get_str("method") == "ping") {
                        reply.set("result", Json::object());
                    } else {
                        Json err = Json::object();
                        err.set("code", -32601);
                        err.set("message", "Aether does not support " + m.get_str("method"));
                        reply.set("error", err);
                    }
                    lk.unlock();
                    write_line(reply.dump());
                    lk.lock();
                }
            }
            if (eof_ || closed_) {
                error = stopped_text_locked();
                return std::nullopt;
            }
            if (cv_.wait_until(lk, deadline) == std::cv_status::timeout && inbox_.empty()) {
                error = "The server did not answer in " + std::to_string(timeout_ms / 1000) + " seconds.";
                return std::nullopt;
            }
        }
    }

    bool notify(const Json& message, std::string& error) override {
        if (!write_line(message.dump())) {
            error = stopped_text();
            return false;
        }
        return true;
    }

    void close() override {
        {
            std::lock_guard<std::mutex> lk(mu_);
            if (closed_) return;
            closed_ = true;
        }
        cv_.notify_all();
        kill_child();
        if (reader_.joinable() && reader_.get_id() != std::this_thread::get_id()) reader_.join();
        release_handles();
    }

private:
    static bool is_reply_for(const Json& j, long long id) {
        return j.is_object() && j.at("id").is_number() && j.at("id").integer(-1) == id &&
               (j.find("result") != nullptr || j.find("error") != nullptr);
    }

    std::string stopped_text() {
        std::lock_guard<std::mutex> lk(mu_);
        return stopped_text_locked();
    }
    std::string stopped_text_locked() {
        std::string text = "The server stopped.";
        if (!noise_.empty()) text += " It said: " + noise_;
        return text;
    }

    // Called by the reader for each line the server printed.
    void on_line(std::string line) {
        while (!line.empty() && (line.back() == '\r' || line.back() == ' ')) line.pop_back();
        if (line.empty()) return;
        Json j;
        std::lock_guard<std::mutex> lk(mu_);
        if (line[0] == '{' && Json::parse(line, j) && j.is_object()) {
            inbox_.push_back(std::move(j));
        } else {
            // A log line or an error message from the program: keep the last bit for error texts.
            if (!noise_.empty()) noise_ += " | ";
            noise_ += line;
            if (noise_.size() > 400) noise_ = noise_.substr(noise_.size() - 400);
        }
        cv_.notify_all();
    }

    void on_bytes(const char* data, size_t n) {
        pending_.append(data, n);
        size_t from = 0;
        for (;;) {
            size_t nl = pending_.find('\n', from);
            if (nl == std::string::npos) break;
            on_line(pending_.substr(from, nl - from));
            from = nl + 1;
        }
        pending_.erase(0, from);
        if (pending_.size() > kMaxLineBytes) pending_.clear();
    }

    void on_eof() {
        if (!pending_.empty()) on_line(pending_);
        pending_.clear();
        std::lock_guard<std::mutex> lk(mu_);
        eof_ = true;
        cv_.notify_all();
    }

    std::mutex request_lock_;
    std::mutex mu_;
    std::condition_variable cv_;
    std::deque<Json> inbox_;
    std::string noise_;
    std::string pending_;
    bool eof_ = false;
    bool closed_ = false;
    std::mutex write_lock_;
    std::thread reader_;

#ifdef _WIN32
    HANDLE in_write_ = nullptr;
    HANDLE out_read_ = nullptr;
    HANDLE process_ = nullptr;
    HANDLE job_ = nullptr;

    bool open_windows(const std::string& command, const std::string& args, std::string& error) {
        SECURITY_ATTRIBUTES sa{sizeof sa, nullptr, TRUE};
        HANDLE in_read = nullptr, out_write = nullptr;
        if (!CreatePipe(&in_read, &in_write_, &sa, 0) || !CreatePipe(&out_read_, &out_write, &sa, 0)) {
            error = "a pipe could not be made";
            return false;
        }
        SetHandleInformation(in_write_, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(out_read_, HANDLE_FLAG_INHERIT, 0);
        job_ = CreateJobObjectW(nullptr, nullptr);
        if (job_) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(job_, JobObjectExtendedLimitInformation, &info, sizeof info);
        }
        // cmd.exe finds npx.cmd and friends the way the person's own terminal does.
        std::wstring line = L"cmd.exe /d /s /c \"" + widen(command + (args.empty() ? "" : " " + args)) + L"\"";
        std::vector<wchar_t> mutable_line(line.begin(), line.end());
        mutable_line.push_back(L'\0');
        STARTUPINFOW si{};
        si.cb = sizeof si;
        si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
        si.wShowWindow = SW_HIDE;
        si.hStdInput = in_read;
        si.hStdOutput = out_write;
        si.hStdError = out_write;
        PROCESS_INFORMATION pi{};
        BOOL started = CreateProcessW(nullptr, mutable_line.data(), nullptr, nullptr, TRUE,
                                      CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, nullptr, &si, &pi);
        CloseHandle(in_read);
        CloseHandle(out_write);
        if (!started) {
            error = "the program could not be started";
            release_handles();
            return false;
        }
        process_ = pi.hProcess;
        if (job_) AssignProcessToJobObject(job_, pi.hProcess);
        ResumeThread(pi.hThread);
        CloseHandle(pi.hThread);
        reader_ = std::thread([this] {
            char buf[8192];
            for (;;) {
                DWORD got = 0;
                if (!ReadFile(out_read_, buf, sizeof buf, &got, nullptr) || got == 0) break;
                on_bytes(buf, got);
            }
            on_eof();
        });
        return true;
    }

    bool write_line(const std::string& text) {
        std::lock_guard<std::mutex> lk(write_lock_);
        if (!in_write_) return false;
        std::string data = text + "\n";
        size_t done = 0;
        while (done < data.size()) {
            DWORD wrote = 0;
            if (!WriteFile(in_write_, data.data() + done, static_cast<DWORD>(data.size() - done), &wrote, nullptr) ||
                wrote == 0) {
                return false;
            }
            done += wrote;
        }
        return true;
    }

    void kill_child() {
        if (job_) TerminateJobObject(job_, 1);
        else if (process_) TerminateProcess(process_, 1);
    }

    void release_handles() {
        std::lock_guard<std::mutex> lk(write_lock_);
        auto shut = [](HANDLE& h) {
            if (h) CloseHandle(h);
            h = nullptr;
        };
        shut(in_write_);
        shut(out_read_);
        shut(process_);
        shut(job_);
    }
#else
    pid_t pid_ = -1;
    int in_fd_ = -1;
    int out_fd_ = -1;

    bool open_posix(const std::string& command, const std::string& args, std::string& error) {
        std::string problem;
        auto parts = split_args(command + (args.empty() ? "" : " " + args), problem);
        if (!parts || parts->empty()) {
            error = problem.empty() ? "There is no command." : problem;
            return false;
        }
        int in_pipe[2], out_pipe[2];
        if (pipe(in_pipe) != 0 || pipe(out_pipe) != 0) {
            error = "a pipe could not be made";
            return false;
        }
        signal(SIGPIPE, SIG_IGN);
        pid_t pid = fork();
        if (pid < 0) {
            error = "the program could not be started";
            return false;
        }
        if (pid == 0) {
            setpgid(0, 0);
            dup2(in_pipe[0], 0);
            dup2(out_pipe[1], 1);
            dup2(out_pipe[1], 2);
            for (int fd : {in_pipe[0], in_pipe[1], out_pipe[0], out_pipe[1]}) ::close(fd);
            std::vector<char*> argv;
            for (std::string& p : *parts) argv.push_back(p.data());
            argv.push_back(nullptr);
            execvp(argv[0], argv.data());
            const char msg[] = "the program could not be started (not found?)\n";
            if (write(2, msg, sizeof msg - 1) < 0) {}
            _exit(127);
        }
        ::close(in_pipe[0]);
        ::close(out_pipe[1]);
        pid_ = pid;
        in_fd_ = in_pipe[1];
        out_fd_ = out_pipe[0];
        reader_ = std::thread([this] {
            char buf[8192];
            for (;;) {
                ssize_t got = read(out_fd_, buf, sizeof buf);
                if (got <= 0) break;
                on_bytes(buf, static_cast<size_t>(got));
            }
            on_eof();
        });
        return true;
    }

    bool write_line(const std::string& text) {
        std::lock_guard<std::mutex> lk(write_lock_);
        if (in_fd_ < 0) return false;
        std::string data = text + "\n";
        size_t done = 0;
        while (done < data.size()) {
            ssize_t wrote = write(in_fd_, data.data() + done, data.size() - done);
            if (wrote <= 0) return false;
            done += static_cast<size_t>(wrote);
        }
        return true;
    }

    void kill_child() {
        if (pid_ > 0) {
            kill(-pid_, SIGKILL);
            kill(pid_, SIGKILL);
        }
    }

    void release_handles() {
        std::lock_guard<std::mutex> lk(write_lock_);
        if (in_fd_ >= 0) ::close(in_fd_);
        in_fd_ = -1;
        if (out_fd_ >= 0) ::close(out_fd_);
        out_fd_ = -1;
        if (pid_ > 0) {
            int status = 0;
            waitpid(pid_, &status, 0);
            pid_ = -1;
        }
    }
#endif
};

}  // namespace

std::unique_ptr<Transport> make_stdio_transport(const std::string& command, const std::string& args, std::string& error) {
    auto t = std::make_unique<StdioTransport>();
    if (!t->open(command, args, error)) return nullptr;
    return t;
}

// ---------------------------------------------------------------- http transport (Windows)

#ifdef _WIN32
namespace {

class HttpTransport : public Transport {
public:
    ~HttpTransport() override { close(); }

    bool open(const std::string& url, const std::string& token, std::string& error) {
        url_ = widen(url);
        token_ = token;
        URL_COMPONENTS parts{};
        parts.dwStructSize = sizeof parts;
        wchar_t host[256], path[2048], extra[2048];
        parts.lpszHostName = host;
        parts.dwHostNameLength = 256;
        parts.lpszUrlPath = path;
        parts.dwUrlPathLength = 2048;
        parts.lpszExtraInfo = extra;
        parts.dwExtraInfoLength = 2048;
        if (!WinHttpCrackUrl(url_.c_str(), 0, 0, &parts)) {
            error = "That web address could not be read.";
            return false;
        }
        host_.assign(host, parts.dwHostNameLength);
        path_.assign(path, parts.dwUrlPathLength);
        path_.append(extra, parts.dwExtraInfoLength);
        if (path_.empty()) path_ = L"/";
        port_ = parts.nPort;
        secure_ = parts.nScheme == INTERNET_SCHEME_HTTPS;
        if (!secure_ && host_ != L"localhost" && host_ != L"127.0.0.1" && host_ != L"[::1]") {
            error = "Use an https:// address.";
            return false;
        }
        session_ = WinHttpOpen(L"Aether/1.0", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME,
                               WINHTTP_NO_PROXY_BYPASS, 0);
        if (!session_) {
            error = "the network is not available";
            return false;
        }
        return true;
    }

    std::optional<Json> request(const Json& message, int timeout_ms, std::string& error) override {
        std::lock_guard<std::mutex> one_at_a_time(request_lock_);
        const long long id = message.at("id").integer(-1);
        int status = 0;
        std::string type, body;
        if (!post(message, timeout_ms, status, type, body, error)) return std::nullopt;
        if (auto r = reply_in_body(type, body, id)) return r;
        error = "The server answered, but not with a reply Aether could read.";
        return std::nullopt;
    }

    bool notify(const Json& message, std::string& error) override {
        std::lock_guard<std::mutex> one_at_a_time(request_lock_);
        int status = 0;
        std::string type, body;
        return post(message, 15000, status, type, body, error);
    }

    void close() override {
        closed_ = true;
        HINTERNET h = current_.exchange(nullptr);
        if (h) WinHttpCloseHandle(h);  // ends a request that is waiting
        std::lock_guard<std::mutex> lk(request_lock_);
        if (session_) WinHttpCloseHandle(session_);
        session_ = nullptr;
    }

    void set_protocol_version(const std::string& v) override { version_ = v; }

private:
    static std::string query(HINTERNET req, DWORD which, const wchar_t* name = WINHTTP_HEADER_NAME_BY_INDEX) {
        DWORD size = 0;
        WinHttpQueryHeaders(req, which, name, WINHTTP_NO_OUTPUT_BUFFER, &size, WINHTTP_NO_HEADER_INDEX);
        if (size == 0 || size > 8192) return {};
        std::wstring value(size / sizeof(wchar_t) + 1, L'\0');
        if (!WinHttpQueryHeaders(req, which, name, value.data(), &size, WINHTTP_NO_HEADER_INDEX)) return {};
        value.resize(size / sizeof(wchar_t));
        return narrow(value);
    }

    bool post(const Json& message, int timeout_ms, int& status, std::string& type, std::string& body, std::string& error) {
        if (closed_ || !session_) {
            error = "The connection is closed.";
            return false;
        }
        WinHttpSetTimeouts(session_, 8000, 8000, 15000, timeout_ms);
        HINTERNET connect = WinHttpConnect(session_, host_.c_str(), port_, 0);
        if (!connect) {
            error = "The server could not be reached.";
            return false;
        }
        HINTERNET req = WinHttpOpenRequest(connect, L"POST", path_.c_str(), nullptr, WINHTTP_NO_REFERER,
                                           WINHTTP_DEFAULT_ACCEPT_TYPES, secure_ ? WINHTTP_FLAG_SECURE : 0);
        if (!req) {
            WinHttpCloseHandle(connect);
            error = "The server could not be reached.";
            return false;
        }
        current_ = req;
        struct Done {
            HttpTransport* self;
            HINTERNET req, connect;
            ~Done() {
                if (self->current_.exchange(nullptr) == req) WinHttpCloseHandle(req);  // else close() already did
                WinHttpCloseHandle(connect);
            }
        } done{this, req, connect};

        std::wstring headers = L"Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\n";
        if (!session_id_.empty()) headers += L"Mcp-Session-Id: " + widen(session_id_) + L"\r\n";
        if (!version_.empty() && message.get_str("method") != "initialize") {
            headers += L"MCP-Protocol-Version: " + widen(version_) + L"\r\n";
        }
        if (!token_.empty()) headers += L"Authorization: Bearer " + widen(token_) + L"\r\n";
        const std::string payload = message.dump();
        DWORD size = static_cast<DWORD>(payload.size());
        if (!WinHttpSendRequest(req, headers.c_str(), static_cast<DWORD>(-1L), const_cast<char*>(payload.data()), size,
                                size, 0) ||
            !WinHttpReceiveResponse(req, nullptr)) {
            error = closed_ ? "The connection is closed." : "The server did not answer (the connection failed or timed out).";
            return false;
        }
        DWORD code = 0, len = sizeof code;
        WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &code,
                            &len, WINHTTP_NO_HEADER_INDEX);
        status = static_cast<int>(code);
        type = query(req, WINHTTP_QUERY_CONTENT_TYPE);
        std::string sid = query(req, WINHTTP_QUERY_CUSTOM, L"Mcp-Session-Id");
        if (!sid.empty() && sid.size() < 256) session_id_ = sid;
        char buf[16384];
        for (;;) {
            DWORD got = 0;
            if (!WinHttpReadData(req, buf, sizeof buf, &got) || got == 0) break;
            if (body.size() + got > kMaxLineBytes) {
                error = "The server's answer is too big.";
                return false;
            }
            body.append(buf, got);
        }
        if (status == 401 || status == 403) {
            error = "The server wants a sign-in (error " + std::to_string(status) + "). Add its token and try again.";
            return false;
        }
        if (status == 404 && !session_id_.empty()) {
            session_id_.clear();
            error = "The server forgot this session. Switch the connector off and on.";
            return false;
        }
        if (status < 200 || status >= 300) {
            std::string said = body.size() > 200 ? body.substr(0, 200) : body;
            error = "The server answered with error " + std::to_string(status) + (said.empty() ? "." : ": " + said);
            return false;
        }
        return true;
    }

    std::mutex request_lock_;
    std::wstring url_, host_, path_;
    INTERNET_PORT port_ = 443;
    bool secure_ = true;
    std::string token_, session_id_, version_;
    HINTERNET session_ = nullptr;
    std::atomic<HINTERNET> current_{nullptr};
    std::atomic<bool> closed_{false};
};

}  // namespace

std::unique_ptr<Transport> make_http_transport(const std::string& url, const std::string& token, std::string& error) {
    auto t = std::make_unique<HttpTransport>();
    if (!t->open(url, token, error)) return nullptr;
    return t;
}
#else
std::unique_ptr<Transport> make_http_transport(const std::string&, const std::string&, std::string& error) {
    error = "Web-address servers only work on Windows.";
    return nullptr;
}
#endif

// ---------------------------------------------------------------- client

Json Client::message(const char* method, Json params, long long* id_out) {
    Json m = Json::object();
    m.set("jsonrpc", "2.0");
    if (id_out) {
        *id_out = next_id_++;
        m.set("id", *id_out);
    }
    m.set("method", method);
    if (!params.is_null()) m.set("params", std::move(params));
    return m;
}

namespace {

std::string rpc_error_text(const Json& reply) {
    std::string text = reply.at("error").get_str("message");
    return text.empty() ? "The server reported an error." : text;
}

}  // namespace

bool Client::start(std::string& error) {
    Json init = Json::object();
    init.set("protocolVersion", kProtocolVersion);
    init.set("capabilities", Json::object());
    Json info = Json::object();
    info.set("name", "Aether");
    info.set("version", "1.0");
    init.set("clientInfo", info);
    long long id = 0;
    auto reply = t_->request(message("initialize", init, &id), kStartTimeoutMs, error);
    if (!reply) return false;
    if (reply->find("error")) {
        error = "The server refused to start: " + rpc_error_text(*reply);
        return false;
    }
    const Json& result = reply->at("result");
    server_name_ = result.at("serverInfo").get_str("name");
    std::string version = result.get_str("protocolVersion");
    if (!version.empty()) t_->set_protocol_version(version);
    if (!t_->notify(message("notifications/initialized", Json(), nullptr), error)) return false;

    std::string cursor;
    for (int page = 0; page < 20; ++page) {
        Json params = Json::object();
        if (!cursor.empty()) params.set("cursor", cursor);
        auto list = t_->request(message("tools/list", params, &id), kStartTimeoutMs, error);
        if (!list) return false;
        if (list->find("error")) {
            error = "The tool list could not be read: " + rpc_error_text(*list);
            return false;
        }
        for (const Json& t : list->at("result").at("tools").items()) {
            if (tools_.size() >= kMaxTools) break;
            const std::string name = t.get_str("name");
            if (name.empty() || name.size() > 200) continue;
            ToolInfo ti;
            ti.name = name;
            ti.description = t.get_str("description");
            if (ti.description.empty()) ti.description = t.get_str("title");
            ti.schema = t.at("inputSchema").is_object() ? t.at("inputSchema") : Json::object();
            if (ti.schema.get_str("type").empty()) ti.schema.set("type", "object");
            const Json& annotations = t.at("annotations");
            ti.read_only = annotations.at("readOnlyHint").boolean(false);
            if (annotations.is_object() && annotations.at("destructiveHint").is_bool()) {
                ti.hint = annotations.at("destructiveHint").boolean() ? permissions::Hint::destructive : permissions::Hint::not_destructive;
            }
            tools_.push_back(std::move(ti));
        }
        cursor = list->at("result").get_str("nextCursor");
        if (cursor.empty() || tools_.size() >= kMaxTools) break;
    }
    return true;
}

ToolResult Client::call(const std::string& tool, const Json& arguments) {
    Json params = Json::object();
    params.set("name", tool);
    params.set("arguments", arguments.is_object() ? arguments : Json::object());
    long long id = 0;
    std::string error;
    auto reply = t_->request(message("tools/call", params, &id), kCallTimeoutMs, error);
    if (!reply) return {false, "The connector did not answer: " + error};
    if (reply->find("error")) return {false, "The connector said: " + rpc_error_text(*reply)};
    bool is_error = false;
    std::string text = result_text(reply->at("result"), is_error);
    return {!is_error, text};
}

void Client::close() {
    if (t_) t_->close();
}

// ---------------------------------------------------------------- hub

Hub::Hub(Connectors& connectors, TransportFn make) : connectors_(connectors), make_(std::move(make)) {
    if (!make_) {
        make_ = [this](const Json& c, const std::string& token, std::string& error) -> std::unique_ptr<Transport> {
            if (c.get_str("type", "stdio") == "coreshell") {
                return make_notes_transport(std::filesystem::u8path(c.get_str("vault")), notes_backup_, error);
            }
            if (c.get_str("type", "stdio") == "http") return make_http_transport(c.get_str("url"), token, error);
            return make_stdio_transport(c.get_str("command"), c.get_str("args"), error);
        };
    }
}

Hub::~Hub() {
    std::vector<std::shared_ptr<Running>> all;
    {
        std::lock_guard<std::mutex> lk(lock_);
        closing_ = true;
        for (auto& kv : running_) all.push_back(kv.second);
        running_.clear();
    }
    for (auto& r : all)
        if (r->client) r->client->close();  // a start that waits on a dead server ends now
    std::vector<std::thread> threads;
    {
        std::lock_guard<std::mutex> lk(lock_);
        threads.swap(starters_);
    }
    for (auto& t : threads)
        if (t.joinable()) t.join();
}

std::string Hub::fingerprint_of(const Json& c) {
    return c.get_str("type", "stdio") + "|" + c.get_str("command") + "|" + c.get_str("args") + "|" + c.get_str("url") + "|" + c.get_str("vault") + "|" +
           (c.at("hasToken").boolean(false) ? "t" : "n");
}

void Hub::refresh() {
    const Json saved = connectors_.list();
    std::vector<std::shared_ptr<Running>> to_stop;
    std::vector<std::pair<Json, long long>> to_start;
    {
        std::lock_guard<std::mutex> lk(lock_);
        if (closing_) return;
        std::set<std::string> wanted;
        for (const Json& c : saved.at("connectors").items()) {
            if (!c.at("enabled").boolean(false)) continue;
            const std::string id = c.get_str("id");
            wanted.insert(id);
            auto it = running_.find(id);
            const std::string fp = fingerprint_of(c);
            if (it != running_.end() && it->second->fingerprint == fp) continue;
            if (it != running_.end()) {
                to_stop.push_back(it->second);
                running_.erase(it);
            }
            auto r = std::make_shared<Running>();
            r->id = id;
            r->fingerprint = fp;
            r->generation = ++generation_;
            running_[id] = r;
            to_start.emplace_back(c, r->generation);
        }
        for (auto it = running_.begin(); it != running_.end();) {
            if (wanted.count(it->first)) {
                ++it;
            } else {
                to_stop.push_back(it->second);
                it = running_.erase(it);
            }
        }
        starting_ += static_cast<int>(to_start.size());
        for (auto& s : to_start) {
            starters_.emplace_back([this, c = s.first, g = s.second] { start_one(c, g); });
        }
    }
    for (auto& r : to_stop)
        if (r->client) r->client->close();
}

void Hub::stop(const std::string& id) {
    std::shared_ptr<Running> r;
    {
        std::lock_guard<std::mutex> lk(lock_);
        auto it = running_.find(id);
        if (it == running_.end()) return;
        r = it->second;
        running_.erase(it);
    }
    if (r->client) r->client->close();
}

void Hub::start_one(const Json& c, long long generation) {
    const std::string id = c.get_str("id");
    std::string error;
    std::string token = token_ ? token_(id) : std::string();
    auto transport = make_(c, token, error);
    std::shared_ptr<Client> client;
    bool ok = false;
    if (transport) {
        client = std::make_shared<Client>(std::move(transport));
        {
            std::lock_guard<std::mutex> lk(lock_);
            auto it = running_.find(id);
            if (it != running_.end() && it->second->generation == generation) it->second->client = client;
        }
        ok = client->start(error);
    }
    {
        std::lock_guard<std::mutex> lk(lock_);
        auto it = running_.find(id);
        if (it != running_.end() && it->second->generation == generation) {
            it->second->state = ok ? "ready" : "error";
            it->second->error = ok ? "" : error;
            if (!ok) it->second->client.reset();
        }
        --starting_;
    }
    if (!ok && client) client->close();
    idle_.notify_all();
}

void Hub::wait_idle(int timeout_ms) {
    std::unique_lock<std::mutex> lk(lock_);
    idle_.wait_for(lk, std::chrono::milliseconds(timeout_ms), [this] { return starting_ == 0; });
}

std::string Hub::mode_of(const Json& c, const ToolInfo& tool) const {
    const std::string saved = c.at("toolModes").get_str(tool.name);
    if (saved == "allow" || saved == "ask" || saved == "block") return saved;
    return permissions::connector_default(tool.read_only, tool.hint, ask_first_);
}

void Hub::set_ask_first(bool on) {
    std::lock_guard<std::mutex> lk(lock_);
    ask_first_ = on;
}

Json Hub::status() {
    const Json saved = connectors_.list();
    Json out = Json::array();
    std::lock_guard<std::mutex> lk(lock_);
    for (const Json& c : saved.at("connectors").items()) {
        Json item = c;
        auto it = running_.find(c.get_str("id"));
        std::string state = "off";
        std::string error;
        Json tools = Json::array();
        std::string server;
        if (c.at("enabled").boolean(false)) {
            state = it == running_.end() ? "starting" : it->second->state;
            if (it != running_.end()) {
                error = it->second->error;
                if (it->second->state == "ready" && it->second->client) {
                    server = it->second->client->server_name();
                    for (const ToolInfo& t : it->second->client->tools()) {
                        Json j = Json::object();
                        j.set("name", t.name);
                        j.set("description", utf8_prefix(t.description, 300));
                        j.set("mode", mode_of(c, t));
                        j.set("readOnly", Json(t.read_only));
                        tools.push(j);
                    }
                }
            }
        }
        item.set("state", state);
        item.set("error", error);
        item.set("serverName", server);
        item.set("tools", tools);
        out.push(item);
    }
    Json result = Json::object();
    result.set("connectors", out);
    return result;
}

namespace {

struct CatalogEntry {
    std::string model_name;
    std::string connector_id;
    std::string connector_name;
    ToolInfo tool;
    std::string mode;
    std::shared_ptr<Client> client;
};

}  // namespace

// Every tool of every ready connector, with the name the model sees. Built in the saved order so the names
// do not change from one call to the next.
static std::vector<CatalogEntry> catalog_of(const Json& saved,
                                            const std::function<std::shared_ptr<Client>(const std::string&)>& ready,
                                            const std::function<std::string(const Json&, const ToolInfo&)>& mode_of) {
    std::vector<CatalogEntry> out;
    std::set<std::string> slugs, names;
    for (const Json& c : saved.at("connectors").items()) {
        if (!c.at("enabled").boolean(false)) continue;
        std::shared_ptr<Client> client = ready(c.get_str("id"));
        if (!client) continue;
        std::string base = slug(c.get_str("name"));
        std::string s = base;
        for (int n = 2; slugs.count(s); ++n) s = base + std::to_string(n);
        slugs.insert(s);
        for (const ToolInfo& t : client->tools()) {
            std::string name = model_tool_name(s, t.name);
            for (int n = 2; names.count(name); ++n) {
                std::string suffix = "_" + std::to_string(n);
                name = model_tool_name(s, t.name).substr(0, 64 - suffix.size()) + suffix;
            }
            names.insert(name);
            out.push_back({name, c.get_str("id"), c.get_str("name"), t, mode_of(c, t), client});
        }
    }
    return out;
}

std::vector<ToolSpec> Hub::list() {
    const Json saved = connectors_.list();
    std::vector<CatalogEntry> entries;
    {
        std::lock_guard<std::mutex> lk(lock_);
        entries = catalog_of(
            saved,
            [this](const std::string& id) -> std::shared_ptr<Client> {
                auto it = running_.find(id);
                return it != running_.end() && it->second->state == "ready" ? it->second->client : nullptr;
            },
            [this](const Json& c, const ToolInfo& t) { return mode_of(c, t); });
    }
    std::vector<ToolSpec> out;
    for (const CatalogEntry& e : entries) {
        if (e.mode == "block") continue;
        ToolSpec spec;
        spec.name = e.model_name;
        spec.label = e.tool.name;
        spec.about = e.connector_name;
        spec.description = "[" + e.connector_name + "] " + utf8_prefix(e.tool.description, 1500);
        spec.schema = e.tool.schema;
        spec.risky = e.mode == "ask";
        out.push_back(std::move(spec));
    }
    return out;
}

ToolResult Hub::call(const std::string& model_name, const Json& arguments) {
    const Json saved = connectors_.list();
    std::optional<CatalogEntry> found;
    {
        std::lock_guard<std::mutex> lk(lock_);
        for (CatalogEntry& e : catalog_of(
                 saved,
                 [this](const std::string& id) -> std::shared_ptr<Client> {
                     auto it = running_.find(id);
                     return it != running_.end() && it->second->state == "ready" ? it->second->client : nullptr;
                 },
                 [this](const Json& c, const ToolInfo& t) { return mode_of(c, t); })) {
            if (e.model_name == model_name) {
                found = std::move(e);
                break;
            }
        }
    }
    if (!found) return {false, "That connector is not running. It may be switched off in Settings. Do without it."};
    if (found->mode == "block") return {false, "The person blocked this tool in Settings. Do without it."};
    if (found->mode == "ask") {
        bool always = false;
        bool yes = ask_ && ask_(Ask{found->connector_name, found->tool.name, args_summary(arguments)}, always);
        if (!yes) return {false, "The person did not allow this call. Do not try it again; say what you wanted to do and why."};
        if (always) {
            try {
                connectors_.set_tool_mode(found->connector_id, found->tool.name, "allow");
            } catch (const std::exception&) {
            }
        }
    }
    return found->client->call(found->tool.name, arguments);
}

}  // namespace aether::mcp
