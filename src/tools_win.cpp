// The parts of the tools that talk to Windows: opening a web page and running a command.
#include "tools.h"

#include <algorithm>
#include <chrono>

#include "util.h"

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <winhttp.h>
#endif

namespace aether {

#ifdef _WIN32

namespace {

struct Net {
    HINTERNET h = nullptr;
    Net() = default;
    explicit Net(HINTERNET v) : h(v) {}
    Net(const Net&) = delete;
    Net& operator=(const Net&) = delete;
    ~Net() {
        if (h) WinHttpCloseHandle(h);
    }
};

std::string header(HINTERNET req, DWORD which, const wchar_t* name = WINHTTP_HEADER_NAME_BY_INDEX) {
    DWORD size = 0;
    WinHttpQueryHeaders(req, which, name, WINHTTP_NO_OUTPUT_BUFFER, &size, WINHTTP_NO_HEADER_INDEX);
    if (size == 0 || size > 16384) return {};
    std::wstring value(size / sizeof(wchar_t) + 1, L'\0');
    if (!WinHttpQueryHeaders(req, which, name, value.data(), &size, WINHTTP_NO_HEADER_INDEX)) return {};
    value.resize(size / sizeof(wchar_t));
    return narrow(value);
}

// Latin-1 bytes as UTF-8, for a page that is not UTF-8.
std::string latin1_to_utf8(const std::string& s) {
    std::string out;
    for (unsigned char c : s) utf8_append(out, c);
    return out;
}

// Resolves a redirect's Location against the address it came from.
std::string resolve(const std::string& base, const std::string& location) {
    if (location.rfind("http://", 0) == 0 || location.rfind("https://", 0) == 0) return location;
    size_t scheme = base.find("://");
    if (scheme == std::string::npos) return location;
    size_t host_end = base.find('/', scheme + 3);
    std::string origin = base.substr(0, host_end);
    if (location.rfind("//", 0) == 0) return base.substr(0, scheme + 1) + location;
    if (!location.empty() && location[0] == '/') return origin + location;
    std::string dir = host_end == std::string::npos ? origin + "/" : base.substr(0, base.rfind('/') + 1);
    return dir + location;
}

// A name that looks public can still resolve to this PC or the home network, so every address it resolves to is checked.
// If the name does not resolve at all, the request fails on its own.
bool resolves_public(const std::string& host, std::string& error) {
    WSADATA wsa{};
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        error = "the address could not be checked";
        return false;
    }
    addrinfo hints{};
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    addrinfo* list = nullptr;
    bool public_only = true;
    if (getaddrinfo(host.c_str(), "80", &hints, &list) == 0) {
        for (addrinfo* p = list; p && public_only; p = p->ai_next) {
            if (p->ai_family == AF_INET) {
                const auto* sin = reinterpret_cast<const sockaddr_in*>(p->ai_addr);
                if (resolved_address_private(4, reinterpret_cast<const unsigned char*>(&sin->sin_addr))) public_only = false;
            } else if (p->ai_family == AF_INET6) {
                const auto* s6 = reinterpret_cast<const sockaddr_in6*>(p->ai_addr);
                if (resolved_address_private(6, reinterpret_cast<const unsigned char*>(&s6->sin6_addr))) public_only = false;
            }
        }
        freeaddrinfo(list);
    }
    WSACleanup();
    if (!public_only) error = "Pages on this PC or on a home network cannot be opened.";
    return public_only;
}

}  // namespace

std::optional<std::string> fetch_page(const std::string& start_url, std::string& error) {
    std::string url = start_url;
    Net session(WinHttpOpen(L"Mozilla/5.0 (Windows NT 10.0; Win64; x64) Aether/1.0", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                            WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0));
    if (!session.h) {
        error = "the network is not available";
        return std::nullopt;
    }
    WinHttpSetTimeouts(session.h, 8000, 8000, 10000, 15000);
    for (int hop = 0; hop < 6; ++hop) {
        if (!fetchable_url(url, error)) return std::nullopt;
        std::wstring wide = widen(url);
        URL_COMPONENTS parts{};
        parts.dwStructSize = sizeof parts;
        wchar_t host[256], path[4096], extra[4096];
        parts.lpszHostName = host;
        parts.dwHostNameLength = 256;
        parts.lpszUrlPath = path;
        parts.dwUrlPathLength = 4096;
        parts.lpszExtraInfo = extra;
        parts.dwExtraInfoLength = 4096;
        if (!WinHttpCrackUrl(wide.c_str(), 0, 0, &parts)) {
            error = "that address could not be read";
            return std::nullopt;
        }
        if (!resolves_public(narrow(std::wstring(host, parts.dwHostNameLength)), error)) return std::nullopt;
        std::wstring target = std::wstring(path, parts.dwUrlPathLength) + std::wstring(extra, parts.dwExtraInfoLength);
        if (target.empty()) target = L"/";
        const bool secure = parts.nScheme == INTERNET_SCHEME_HTTPS;
        Net connect(WinHttpConnect(session.h, std::wstring(host, parts.dwHostNameLength).c_str(), parts.nPort, 0));
        Net req(connect.h ? WinHttpOpenRequest(connect.h, L"GET", target.c_str(), nullptr, WINHTTP_NO_REFERER,
                                               WINHTTP_DEFAULT_ACCEPT_TYPES, secure ? WINHTTP_FLAG_SECURE : 0)
                          : nullptr);
        if (!req.h) {
            error = "the site could not be reached";
            return std::nullopt;
        }
        // Each redirect is checked here, so a page can never send the fetch to this PC or a home network.
        DWORD policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        WinHttpSetOption(req.h, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof policy);
        DWORD no_cookies = WINHTTP_DISABLE_COOKIES;
        WinHttpSetOption(req.h, WINHTTP_OPTION_DISABLE_FEATURE, &no_cookies, sizeof no_cookies);
        const wchar_t* accept = L"Accept: text/html,text/plain,application/json;q=0.9,*/*;q=0.5\r\n";
        if (!WinHttpSendRequest(req.h, accept, static_cast<DWORD>(-1L), WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
            !WinHttpReceiveResponse(req.h, nullptr)) {
            error = GetLastError() == ERROR_WINHTTP_TIMEOUT ? "the site took too long to answer"
                                                            : "the site could not be reached";
            return std::nullopt;
        }
        DWORD status = 0, len = sizeof status;
        WinHttpQueryHeaders(req.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                            &status, &len, WINHTTP_NO_HEADER_INDEX);
        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
            std::string location = header(req.h, WINHTTP_QUERY_LOCATION);
            if (location.empty()) {
                error = "the site sent a redirect without an address";
                return std::nullopt;
            }
            url = resolve(url, location);
            continue;
        }
        if (status != 200) {
            error = "the site answered with HTTP " + std::to_string(status);
            return std::nullopt;
        }
        std::string type = header(req.h, WINHTTP_QUERY_CONTENT_TYPE);
        for (char& c : type) c = static_cast<char>(tolower(static_cast<unsigned char>(c)));
        const bool html = type.empty() || type.find("html") != std::string::npos;
        const bool text = html || type.find("text/") == 0 || type.find("json") != std::string::npos ||
                          type.find("xml") != std::string::npos;
        if (!text) {
            error = "it is not a text page (" + type.substr(0, type.find(';')) + ")";
            return std::nullopt;
        }
        std::string body;
        for (;;) {
            DWORD avail = 0;
            if (!WinHttpQueryDataAvailable(req.h, &avail) || avail == 0) break;
            if (body.size() > 3 * 1024 * 1024) break;  // enough for any page worth reading
            std::string chunk(std::min<DWORD>(avail, 65536), '\0');
            DWORD got = 0;
            if (!WinHttpReadData(req.h, chunk.data(), static_cast<DWORD>(chunk.size()), &got)) break;
            body.append(chunk.data(), got);
        }
        if (!utf8_valid(body)) body = latin1_to_utf8(body);
        std::string out = html ? page_text(body) : body;
        if (trim(out).empty()) out = "(The page has no readable text. It may need JavaScript, which Aether does not run.)";
        return "Address: " + url + "\n" + out;
    }
    error = "the site redirected too many times";
    return std::nullopt;
}

std::optional<std::string> run_shell_command(const std::string& command, const std::filesystem::path& folder,
                                             int timeout_s, std::string& error) {
    SECURITY_ATTRIBUTES sa{sizeof sa, nullptr, TRUE};
    HANDLE read_end = nullptr, write_end = nullptr;
    if (!CreatePipe(&read_end, &write_end, &sa, 0)) {
        error = "a pipe could not be made";
        return std::nullopt;
    }
    SetHandleInformation(read_end, HANDLE_FLAG_INHERIT, 0);
    HANDLE nul = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, nullptr);

    // A job, so a timeout or Stop ends everything the command started, not just cmd.exe.
    HANDLE job = CreateJobObjectW(nullptr, nullptr);
    if (job) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info, sizeof info);
    }

    // UTF-8 output, and the command as cmd.exe reads it (/s keeps its quotes as typed).
    std::wstring line = L"cmd.exe /d /s /c \"chcp 65001 >nul & " + widen(command) + L"\"";
    std::vector<wchar_t> mutable_line(line.begin(), line.end());
    mutable_line.push_back(L'\0');
    STARTUPINFOW si{};
    si.cb = sizeof si;
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    si.hStdInput = nul;
    si.hStdOutput = write_end;
    si.hStdError = write_end;
    PROCESS_INFORMATION pi{};
    BOOL started = CreateProcessW(nullptr, mutable_line.data(), nullptr, nullptr, TRUE,
                                  CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, folder.c_str(), &si, &pi);
    CloseHandle(write_end);
    if (nul != INVALID_HANDLE_VALUE) CloseHandle(nul);
    if (!started) {
        CloseHandle(read_end);
        if (job) CloseHandle(job);
        error = "cmd.exe could not be started";
        return std::nullopt;
    }
    if (job) AssignProcessToJobObject(job, pi.hProcess);
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);

    std::string out;
    bool timed_out = false;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(timeout_s);
    char buf[8192];
    for (;;) {
        DWORD avail = 0;
        if (!PeekNamedPipe(read_end, nullptr, 0, nullptr, &avail, nullptr)) break;  // closed: the command is done
        if (avail > 0) {
            DWORD got = 0;
            if (!ReadFile(read_end, buf, std::min<DWORD>(avail, sizeof buf), &got, nullptr) || got == 0) break;
            if (out.size() < 256 * 1024) out.append(buf, got);
            continue;
        }
        if (WaitForSingleObject(pi.hProcess, 0) == WAIT_OBJECT_0) {
            // Read what is left; children that still hold the pipe are ended with the job.
            while (PeekNamedPipe(read_end, nullptr, 0, nullptr, &avail, nullptr) && avail > 0) {
                DWORD got = 0;
                if (!ReadFile(read_end, buf, std::min<DWORD>(avail, sizeof buf), &got, nullptr) || got == 0) break;
                if (out.size() < 256 * 1024) out.append(buf, got);
            }
            break;
        }
        if (std::chrono::steady_clock::now() > deadline) {
            timed_out = true;
            break;
        }
        Sleep(20);
    }
    DWORD code = 0;
    if (timed_out) {
        if (job) TerminateJobObject(job, 1);
        TerminateProcess(pi.hProcess, 1);
    }
    WaitForSingleObject(pi.hProcess, 2000);
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hProcess);
    CloseHandle(read_end);
    if (job) CloseHandle(job);  // ends anything the command left running
    if (!utf8_valid(out)) {
        std::string fixed;
        for (unsigned char c : out) fixed += c < 0x80 ? static_cast<char>(c) : '?';
        out = fixed;
    }
    std::string text;
    for (char c : out)
        if (c != '\r') text += c;
    if (timed_out) return text + "\n[Stopped after " + std::to_string(timeout_s) + " seconds.]";
    return text + (text.empty() || text.back() == '\n' ? "" : "\n") + "[Exit code " + std::to_string(code) + "]";
}

#else

std::optional<std::string> fetch_page(const std::string& url, std::string& error) {
    (void)url;
    error = "reading pages is only wired up on Windows";
    return std::nullopt;
}

std::optional<std::string> run_shell_command(const std::string& command, const std::filesystem::path& folder,
                                             int timeout_s, std::string& error) {
    (void)command;
    (void)folder;
    (void)timeout_s;
    error = "running commands is only wired up on Windows";
    return std::nullopt;
}

#endif

}  // namespace aether
