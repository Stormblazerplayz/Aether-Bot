#include "updater.h"

#include <windows.h>
#include <shellapi.h>
#include <winhttp.h>

#include <algorithm>
#include <charconv>
#include <chrono>
#include <cstdint>
#include <system_error>

#include "config.h"
#include "sha256.h"
#include "upstream.h"
#include "util.h"

namespace fs = std::filesystem;

namespace aether {

// ------------------------------------------------------------------ versions and addresses

std::optional<Version> parse_version(std::string_view text) {
    if (!text.empty() && (text.front() == 'v' || text.front() == 'V')) text.remove_prefix(1);
    int parts[3] = {0, 0, 0};
    for (int i = 0; i < 3; ++i) {
        size_t digits = 0;
        while (digits < text.size() && text[digits] >= '0' && text[digits] <= '9') ++digits;
        if (digits == 0 || digits > 9) return std::nullopt;
        std::from_chars(text.data(), text.data() + digits, parts[i]);
        text.remove_prefix(digits);
        if (i < 2) {
            if (text.empty() || text.front() != '.') return std::nullopt;
            text.remove_prefix(1);
        }
    }
    if (!text.empty()) return std::nullopt;
    return Version{parts[0], parts[1], parts[2]};
}

int compare_versions(const Version& a, const Version& b) {
    if (a.major != b.major) return a.major < b.major ? -1 : 1;
    if (a.minor != b.minor) return a.minor < b.minor ? -1 : 1;
    if (a.patch != b.patch) return a.patch < b.patch ? -1 : 1;
    return 0;
}

std::string version_string(const Version& v) {
    return std::to_string(v.major) + "." + std::to_string(v.minor) + "." + std::to_string(v.patch);
}

std::optional<Url> parse_url(std::string_view text) {
    Url url;
    const auto starts_with = [&](std::string_view prefix) {  // schemes are not case sensitive
        if (text.size() < prefix.size()) return false;
        for (size_t i = 0; i < prefix.size(); ++i) {
            char c = text[i];
            if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
            if (c != prefix[i]) return false;
        }
        return true;
    };
    if (starts_with("https://")) {
        url.secure = true;
        text.remove_prefix(8);
    } else if (starts_with("http://")) {
        url.secure = false;
        text.remove_prefix(7);
    } else {
        return std::nullopt;
    }
    for (char c : text) {
        if (static_cast<unsigned char>(c) <= 0x20 || c == 0x7F || c == '\\') return std::nullopt;
    }
    const size_t end = text.find_first_of("/?#");
    std::string_view authority = text.substr(0, end);
    std::string_view rest = end == std::string_view::npos ? std::string_view() : text.substr(end);
    const size_t hash = rest.find('#');
    if (hash != std::string_view::npos) rest = rest.substr(0, hash);
    if (authority.empty() || authority.find('@') != std::string_view::npos) return std::nullopt;

    std::string_view host = authority;
    unsigned port = url.secure ? 443 : 80;
    const size_t colon = authority.rfind(':');
    if (colon != std::string_view::npos) {
        host = authority.substr(0, colon);
        std::string_view digits = authority.substr(colon + 1);
        unsigned value = 0;
        auto parsed = std::from_chars(digits.data(), digits.data() + digits.size(), value);
        if (digits.empty() || parsed.ec != std::errc() || parsed.ptr != digits.data() + digits.size() || value == 0 ||
            value > 65535) {
            return std::nullopt;
        }
        port = value;
    }
    if (host.empty()) return std::nullopt;
    for (char c : host) {
        const bool plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' ||
                           c == '-';
        if (!plain) return std::nullopt;
    }
    url.host.assign(host);
    for (char& c : url.host) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    url.port = static_cast<unsigned short>(port);
    if (rest.empty()) {
        url.target = "/";
    } else if (rest.front() == '/') {
        url.target.assign(rest);
    } else {
        url.target = "/" + std::string(rest);
    }
    return url;
}

std::optional<UpdateSource> parse_update_base(std::string_view url) {
    std::optional<ApiEndpoint> endpoint = parse_loopback_base(url);
    if (!endpoint) return std::nullopt;
    UpdateSource source;
    source.secure = false;
    source.host = endpoint->host;
    source.port = endpoint->port;
    return source;
}

namespace {

bool github_host(std::string_view host) {
    if (host == "api.github.com" || host == "github.com") return true;
    constexpr std::string_view suffix = ".githubusercontent.com";
    return host.size() > suffix.size() && host.substr(host.size() - suffix.size()) == suffix;
}

}  // namespace

bool download_allowed(const Url& url, const UpdateSource& source) {
    if (source.secure) return url.secure && url.port == 443 && github_host(url.host);
    return !url.secure && url.host == source.host && url.port == source.port;
}

// ------------------------------------------------------------------ release answers

namespace {

bool is_hex64(std::string_view text) {
    if (text.size() != 64) return false;
    for (char c : text) {
        const bool hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
        if (!hex) return false;
    }
    return true;
}

std::string lower(std::string_view text) {
    std::string out(text);
    for (char& c : out) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    return out;
}

std::string clean_notes(const std::string& raw) {
    std::string text;
    for (char c : raw) {
        if (c != '\r') text += c;
    }
    text = trim(text);
    if (utf8_count(text) > 1200) text = utf8_prefix(text, 1199) + "\xE2\x80\xA6";
    return text;
}

}  // namespace

std::optional<ReleaseInfo> parse_release(const Json& release, std::string& why_not) {
    if (!release.is_object()) {
        why_not = "GitHub's answer was not understood.";
        return std::nullopt;
    }
    if (release.at("draft").boolean() || release.at("prerelease").boolean()) {
        why_not = "The newest release is a draft or a pre-release, so it was skipped.";
        return std::nullopt;
    }
    std::optional<Version> version = parse_version(release.get_str("tag_name"));
    if (!version) {
        why_not = "The newest release is not numbered like 1.2.3, so it was skipped.";
        return std::nullopt;
    }
    ReleaseInfo info;
    info.tag = release.get_str("tag_name");
    info.version = *version;
    info.notes = clean_notes(release.get_str("body"));
    const std::string page = release.get_str("html_url");
    if (page.rfind("https://github.com/", 0) == 0 && page.size() < 400) info.page_url = page;

    for (const Json& asset : release.at("assets").items()) {
        const std::string name = asset.get_str("name");
        const std::string url = asset.get_str("browser_download_url");
        if (name == "Aether.exe") {
            info.exe_url = url;
            info.exe_size = asset.at("size").integer(-1);
            const std::string digest = asset.get_str("digest");
            if (digest.rfind("sha256:", 0) == 0 && is_hex64(std::string_view(digest).substr(7))) {
                info.digest = lower(std::string_view(digest).substr(7));
            }
        } else if (name == "Aether.exe.sha256") {
            info.sha256_url = url;
        }
    }
    const std::string label = version_string(info.version);
    if (info.exe_url.empty()) {
        info.problem = "Version " + label + " is on GitHub, but its Aether.exe is not uploaded yet.";
    } else if (info.sha256_url.empty() && info.digest.empty()) {
        info.problem = "Version " + label + " has no checksum file, so Aether will not install it.";
    }
    return info;
}

std::optional<std::string> parse_checksum(std::string_view text, std::string_view file_name) {
    if (text.substr(0, 3) == "\xEF\xBB\xBF") text.remove_prefix(3);
    size_t i = 0;
    while (i < text.size() && (text[i] == ' ' || text[i] == '\t' || text[i] == '\r' || text[i] == '\n')) ++i;
    size_t end = i;
    while (end < text.size() && text[end] != ' ' && text[end] != '\t' && text[end] != '\r' && text[end] != '\n') ++end;
    std::string_view word = text.substr(i, end - i);
    if (!is_hex64(word)) return std::nullopt;
    // The rest of the line may name the file ("*" marks binary mode). It must be this file.
    size_t line_end = text.find_first_of("\r\n", end);
    std::string name = trim(text.substr(end, line_end == std::string_view::npos ? std::string_view::npos : line_end - end));
    if (!name.empty() && name[0] == '*') name.erase(0, 1);
    if (!name.empty() && name != file_name) return std::nullopt;
    return lower(word);
}

bool looks_like_x64_exe(std::string_view h) {
    const auto u16 = [&](size_t at) -> uint32_t {
        return static_cast<uint32_t>(static_cast<uint8_t>(h[at])) |
               (static_cast<uint32_t>(static_cast<uint8_t>(h[at + 1])) << 8);
    };
    const auto u32 = [&](size_t at) -> uint32_t { return u16(at) | (u16(at + 2) << 16); };
    if (h.size() < 0x40 || h[0] != 'M' || h[1] != 'Z') return false;
    const uint32_t pe = u32(0x3C);
    if (pe < 0x40 || static_cast<size_t>(pe) + 26 > h.size()) return false;
    if (h.compare(pe, 4, std::string_view("PE\0\0", 4)) != 0) return false;
    if (u16(pe + 4) != 0x8664) return false;  // x64
    const uint32_t flags = u16(pe + 22);
    return (flags & 0x0002) != 0 && (flags & 0x2000) == 0;  // runs on its own, and is not a DLL
}

// ------------------------------------------------------------------ files

namespace {

struct File {
    HANDLE h = INVALID_HANDLE_VALUE;
    File() = default;
    File(const File&) = delete;
    File& operator=(const File&) = delete;
    ~File() { close(); }

    bool open_write(const fs::path& path) {
        h = CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        return h != INVALID_HANDLE_VALUE;
    }
    bool open_read(const fs::path& path) {
        h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL,
                        nullptr);
        return h != INVALID_HANDLE_VALUE;
    }
    bool write(const char* data, size_t size) {
        while (size > 0) {
            DWORD written = 0;
            DWORD chunk = static_cast<DWORD>(std::min<size_t>(size, 1u << 20));
            if (!WriteFile(h, data, chunk, &written, nullptr) || written == 0) return false;
            data += written;
            size -= written;
        }
        return true;
    }
    void close() {
        if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
        h = INVALID_HANDLE_VALUE;
    }
};

bool file_sha256(const fs::path& path, std::string& hex) {
    File file;
    if (!file.open_read(path)) return false;
    Sha256 hash;
    static thread_local char buffer[65536];
    for (;;) {
        DWORD got = 0;
        if (!ReadFile(file.h, buffer, sizeof buffer, &got, nullptr)) return false;
        if (got == 0) break;
        hash.update(buffer, got);
    }
    hex = hash.hex();
    return true;
}

std::string file_head(const fs::path& path, size_t count) {
    File file;
    if (!file.open_read(path)) return {};
    std::string head(count, '\0');
    DWORD got = 0;
    if (!ReadFile(file.h, head.data(), static_cast<DWORD>(count), &got, nullptr)) return {};
    head.resize(got);
    return head;
}

fs::path current_exe() {
    std::wstring path(32768, L'\0');
    DWORD n = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
    path.resize(n);
    return fs::path(path);
}

// Names the updater writes itself: Aether-1.2.3.exe. Anything else in staged.json is ignored.
bool staged_name_ok(const std::string& name) {
    if (name.size() < 12 || name.rfind("Aether-", 0) != 0 || name.compare(name.size() - 4, 4, ".exe") != 0) return false;
    for (char c : name) {
        const bool plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' ||
                           c == '-';
        if (!plain) return false;
    }
    return true;
}

// ------------------------------------------------------------------ talking to GitHub

constexpr size_t kMaxExeBytes = 200u * 1024u * 1024u;
constexpr size_t kMinExeBytes = 100u * 1024u;
constexpr DWORD kStartCheckMs = 30000;

struct Handle {
    HINTERNET h = nullptr;
    Handle() = default;
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    ~Handle() {
        if (h) WinHttpCloseHandle(h);
    }
};

struct Fetched {
    bool ok = false;    // status 200 and the whole body went to the sink
    int status = 0;     // the last answer's status, 0 if none
    std::string error;  // friendly text for a failure that is not just a status
    long long length = -1;
};

std::string network_text(DWORD code) {
    if (code == ERROR_WINHTTP_TIMEOUT) return "GitHub took too long to answer. Try again later.";
    return "Could not reach GitHub. Check your internet connection.";
}

std::wstring location_header(HINTERNET request) {
    DWORD bytes = 0;
    WinHttpQueryHeaders(request, WINHTTP_QUERY_LOCATION, WINHTTP_HEADER_NAME_BY_INDEX, WINHTTP_NO_OUTPUT_BUFFER, &bytes,
                        WINHTTP_NO_HEADER_INDEX);
    if (GetLastError() != ERROR_INSUFFICIENT_BUFFER || bytes == 0 || bytes > 64 * 1024) return {};
    std::wstring value(bytes / sizeof(wchar_t) + 1, L'\0');
    if (!WinHttpQueryHeaders(request, WINHTTP_QUERY_LOCATION, WINHTTP_HEADER_NAME_BY_INDEX, value.data(), &bytes,
                             WINHTTP_NO_HEADER_INDEX)) {
        return {};
    }
    value.resize(bytes / sizeof(wchar_t));
    return value;
}

// GET with redirects followed by hand: every address, the first and each redirect, must pass
// download_allowed. The body goes to sink in pieces; sink returns false to stop.
Fetched fetch(const UpdateSource& source, Url url, const std::wstring& accept, size_t cap,
              const std::function<bool(const char*, size_t)>& sink, const std::atomic<bool>& cancel) {
    Fetched out;
    for (int hop = 0; hop <= 5; ++hop) {
        if (!download_allowed(url, source)) {
            out.error = "The update points somewhere Aether will not download from, so it was ignored.";
            return out;
        }
        Handle session, connect, request;
        const std::wstring agent = L"Aether/" + widen(config::kVersion);
        session.h = WinHttpOpen(agent.c_str(),
                                url.secure ? WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY : WINHTTP_ACCESS_TYPE_NO_PROXY,
                                WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
        if (!session.h) {
            out.error = network_text(GetLastError());
            return out;
        }
        WinHttpSetTimeouts(session.h, 10000, 15000, 30000, 30000);
        connect.h = WinHttpConnect(session.h, widen(url.host).c_str(), url.port, 0);
        if (!connect.h) {
            out.error = network_text(GetLastError());
            return out;
        }
        request.h = WinHttpOpenRequest(connect.h, L"GET", widen(url.target).c_str(), nullptr, WINHTTP_NO_REFERER,
                                       WINHTTP_DEFAULT_ACCEPT_TYPES, url.secure ? WINHTTP_FLAG_SECURE : 0);
        if (!request.h) {
            out.error = network_text(GetLastError());
            return out;
        }
        DWORD policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        WinHttpSetOption(request.h, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof policy);
        const std::wstring headers = L"accept: " + accept + L"\r\nx-github-api-version: 2022-11-28\r\n";
        if (!WinHttpSendRequest(request.h, headers.c_str(), static_cast<DWORD>(-1L), WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
            !WinHttpReceiveResponse(request.h, nullptr)) {
            out.error = network_text(GetLastError());
            return out;
        }
        DWORD status = 0, size = sizeof status;
        if (!WinHttpQueryHeaders(request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                 WINHTTP_HEADER_NAME_BY_INDEX, &status, &size, WINHTTP_NO_HEADER_INDEX)) {
            out.error = network_text(GetLastError());
            return out;
        }
        out.status = static_cast<int>(status);

        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
            const std::string where = narrow(location_header(request.h));
            std::optional<Url> next = parse_url(where);
            if (!next && !where.empty() && where[0] == '/') {  // a path on the same host
                next = parse_url(std::string(url.secure ? "https://" : "http://") + url.host + ":" +
                                 std::to_string(url.port) + where);
            }
            if (!next) {
                out.error = "GitHub sent an address Aether did not understand.";
                return out;
            }
            url = *next;
            continue;
        }
        if (status != 200) return out;

        DWORD length = 0;
        size = sizeof length;
        if (WinHttpQueryHeaders(request.h, WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER,
                                WINHTTP_HEADER_NAME_BY_INDEX, &length, &size, WINHTTP_NO_HEADER_INDEX)) {
            out.length = length;
        }
        std::string chunk(65536, '\0');
        size_t total = 0;
        for (;;) {
            if (cancel) {
                out.error = "Stopped.";
                return out;
            }
            DWORD available = 0;
            if (!WinHttpQueryDataAvailable(request.h, &available)) {
                out.error = network_text(GetLastError());
                return out;
            }
            if (available == 0) break;
            DWORD got = 0;
            if (!WinHttpReadData(request.h, chunk.data(), std::min<DWORD>(available, static_cast<DWORD>(chunk.size())),
                                 &got)) {
                out.error = network_text(GetLastError());
                return out;
            }
            if (got == 0) break;
            total += got;
            if (total > cap) {
                out.error = "The download was bigger than Aether expects, so it was stopped.";
                return out;
            }
            if (!sink(chunk.data(), got)) {
                out.error = "The download could not be saved on this PC.";
                return out;
            }
        }
        if (out.length >= 0 && static_cast<long long>(total) != out.length) {
            out.error = "The download was cut short. Try again.";
            return out;
        }
        out.ok = true;
        return out;
    }
    out.error = "GitHub sent too many redirects.";
    return out;
}

// ------------------------------------------------------------------ starting the new exe

// Starts the downloaded exe with --expect-version: it must exit 0 straight away. Then we know
// it runs on this PC and is the version it claims to be.
std::string start_check(const fs::path& exe, const std::string& version) {
    std::wstring command = L"\"" + exe.wstring() + L"\" --expect-version " + widen(version);
    STARTUPINFOW startup{};
    startup.cb = sizeof startup;
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr,
                        &startup, &process)) {
        return "The downloaded update could not be started (Windows error " + std::to_string(GetLastError()) +
               "). Antivirus may have blocked it.";
    }
    CloseHandle(process.hThread);
    std::string problem;
    if (WaitForSingleObject(process.hProcess, kStartCheckMs) != WAIT_OBJECT_0) {
        TerminateProcess(process.hProcess, 1);
        problem = "The downloaded update did not start in time, so it was not installed.";
    } else {
        DWORD code = 1;
        GetExitCodeProcess(process.hProcess, &code);
        if (code != 0) problem = "The downloaded update did not pass its start-up check, so it was not installed.";
    }
    CloseHandle(process.hProcess);
    return problem;
}

std::wstring quote_arg(const std::wstring& arg) {
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == std::wstring::npos) return arg;
    std::wstring out = L"\"";
    for (size_t i = 0;; ++i) {
        size_t backslashes = 0;
        while (i < arg.size() && arg[i] == L'\\') {
            ++i;
            ++backslashes;
        }
        if (i == arg.size()) {
            out.append(backslashes * 2, L'\\');
            break;
        }
        if (arg[i] == L'"') {
            out.append(backslashes * 2 + 1, L'\\');
            out.push_back(L'"');
        } else {
            out.append(backslashes, L'\\');
            out.push_back(arg[i]);
        }
    }
    out.push_back(L'"');
    return out;
}

// The command line this run was started with, plus --after-update <this pid>.
std::wstring relaunch_command(const fs::path& exe) {
    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    std::wstring command = quote_arg(exe.wstring());
    for (int i = 1; argv && i < argc; ++i) {
        std::wstring arg = argv[i];
        if (arg == L"--after-update" && i + 1 < argc) {  // from an earlier update
            ++i;
            continue;
        }
        command += L" " + quote_arg(arg);
    }
    if (argv) LocalFree(argv);
    command += L" --after-update " + std::to_wstring(GetCurrentProcessId());
    return command;
}

// Replaces the running exe with the staged one and starts it. A running exe cannot be
// overwritten on Windows, but it can be renamed: the old one steps aside as Aether.exe.old,
// the new one is copied in, and if anything goes wrong the old one is put back.
// Returns what went wrong; discard is set when the staged file itself is no good.
std::string apply_staged(const fs::path& staged, const std::string& sha256, bool& discard) {
    discard = false;
    std::string have;
    if (!file_sha256(staged, have) || have != sha256) {
        discard = true;
        return "The downloaded update was damaged on this PC, so it was thrown away. Check for updates again.";
    }
    const fs::path exe = current_exe();
    fs::path old = exe;
    old += L".old";
    DeleteFileW(old.c_str());
    if (GetFileAttributesW(old.c_str()) != INVALID_FILE_ATTRIBUTES) {  // still in use by an earlier run
        old = exe;
        old += L".old" + std::to_wstring(GetTickCount());
    }
    if (!MoveFileExW(exe.c_str(), old.c_str(), 0)) {
        return "Aether cannot replace itself where it is stored (Windows error " + std::to_string(GetLastError()) +
               "). Move Aether.exe to a folder you own, such as Documents, or download the new version from GitHub.";
    }
    const auto put_back = [&] {
        DeleteFileW(exe.c_str());
        MoveFileExW(old.c_str(), exe.c_str(), MOVEFILE_REPLACE_EXISTING);
    };
    if (!CopyFileW(staged.c_str(), exe.c_str(), TRUE)) {
        const DWORD error = GetLastError();
        put_back();
        return "The update could not be copied into place (Windows error " + std::to_string(error) +
               "). The old version is still there.";
    }
    if (!file_sha256(exe, have) || have != sha256) {
        put_back();
        return "The copied update did not match its checksum, so the old version was put back.";
    }
    std::wstring command = relaunch_command(exe);
    STARTUPINFOW startup{};
    startup.cb = sizeof startup;
    PROCESS_INFORMATION process{};
    if (!CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &startup, &process)) {
        const DWORD error = GetLastError();
        put_back();
        return "The new version could not be started (Windows error " + std::to_string(error) +
               "), so the old version was put back.";
    }
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return {};
}

void discard_staged_files(const fs::path& dir) {
    std::error_code ec;
    std::string text;
    Json staged;
    if (read_file(dir / "staged.json", text) && Json::parse(text, staged)) {
        const std::string file = staged.get_str("file");
        if (staged_name_ok(file)) fs::remove(dir / file, ec);
    }
    fs::remove(dir / "staged.json", ec);
}

}  // namespace

void wait_for_process_exit(unsigned long pid, unsigned long timeout_ms) {
    HANDLE process = OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(pid));
    if (!process) return;  // already gone
    WaitForSingleObject(process, static_cast<DWORD>(timeout_ms));
    CloseHandle(process);
}

void remove_old_exes() {
    const fs::path exe = current_exe();
    const std::wstring prefix = exe.filename().wstring() + L".old";
    std::error_code ec;
    for (fs::directory_iterator it(exe.parent_path(), ec), end; !ec && it != end; it.increment(ec)) {
        const std::wstring name = it->path().filename().wstring();
        if (name.compare(0, prefix.size(), prefix) == 0) DeleteFileW(it->path().c_str());  // may still be in use: fine
    }
}

bool apply_pending_update(const fs::path& data_dir) {
    const fs::path dir = data_dir / "update";
    std::string text;
    Json staged;
    if (!read_file(dir / "staged.json", text) || !Json::parse(text, staged)) return false;
    std::optional<Version> version = parse_version(staged.get_str("version"));
    std::optional<Version> current = parse_version(config::kVersion);
    const std::string file = staged.get_str("file");
    const std::string sha = staged.get_str("sha256");
    if (!version || !current || compare_versions(*version, *current) <= 0 || !staged_name_ok(file) ||
        !is_hex64(sha)) {
        discard_staged_files(dir);  // old news, or not something the updater wrote
        return false;
    }
    bool discard = false;
    std::string error = apply_staged(dir / file, lower(sha), discard);
    if (error.empty()) {
        discard_staged_files(dir);
        return true;
    }
    discard_staged_files(dir);  // never try the same file twice at start-up
    try {
        write_file_atomic(dir / "apply-error.txt", "The last update could not be installed. " + error);
    } catch (const std::exception&) {
    }
    return false;
}

// ------------------------------------------------------------------ the updater

Updater::Updater(UpdaterConfig config, const fs::path& data_dir)
    : cfg_(std::move(config)), dir_(data_dir / "update"), current_(config::kVersion) {
    load();
}

Updater::~Updater() {
    stop();
    if (worker_.joinable()) worker_.join();
}

void Updater::load() {
    std::error_code ec;
    std::string text;
    Json j;
    if (read_file(dir_ / "settings.json", text) && Json::parse(text, j)) auto_ = j.at("auto").boolean(true);

    // Half-finished downloads from a run that was cut off.
    for (fs::directory_iterator it(dir_, ec), end; !ec && it != end; it.increment(ec)) {
        if (it->path().extension() == ".part") fs::remove(it->path(), ec);
    }

    if (read_file(dir_ / "staged.json", text) && Json::parse(text, j)) {
        std::optional<Version> version = parse_version(j.get_str("version"));
        std::optional<Version> current = parse_version(current_);
        const std::string file = j.get_str("file");
        const std::string sha = j.get_str("sha256");
        if (version && current && compare_versions(*version, *current) > 0 && staged_name_ok(file) && is_hex64(sha) &&
            fs::exists(dir_ / file, ec)) {
            staged_ = {version_string(*version), file, lower(sha)};
            latest_ = staged_.version;
            notes_ = j.get_str("notes");
            page_url_ = j.get_str("pageUrl");
        } else {
            discard_staged_files(dir_);
        }
    }
    if (read_file(dir_ / "apply-error.txt", text)) {
        message_ = text;
        result_ = "error";
        fs::remove(dir_ / "apply-error.txt", ec);
    }
    if (!cfg_.enabled) result_ = "off";
}

void Updater::save_settings() const {
    Json j = Json::object();
    j.set("auto", auto_);
    try {
        write_file_atomic(dir_ / "settings.json", j.dump());
    } catch (const std::exception&) {
        // The choice still holds until Aether closes.
    }
}

void Updater::start() {
    std::lock_guard<std::mutex> lock(m_);
    if (!cfg_.enabled || started_) return;
    started_ = true;
    worker_ = std::thread([this] { loop(); });
}

void Updater::stop() {
    cancel_ = true;
    std::lock_guard<std::mutex> lock(m_);
    cv_.notify_all();
}

bool Updater::check_now() {
    std::lock_guard<std::mutex> lock(m_);
    if (!cfg_.enabled || !started_) return false;
    if (!activity_.empty()) return true;  // already on it
    requested_ = true;
    activity_ = "checking";  // so the very next status() already says so
    message_.clear();
    cv_.notify_all();
    return true;
}

void Updater::set_auto(bool on) {
    std::lock_guard<std::mutex> lock(m_);
    auto_ = on;
    poked_ = true;
    save_settings();
    cv_.notify_all();
}

Json Updater::status() const {
    std::lock_guard<std::mutex> lock(m_);
    Json j = Json::object();
    j.set("enabled", cfg_.enabled);
    j.set("auto", auto_);
    j.set("state", activity_.empty() ? result_ : activity_);
    j.set("current", current_);
    j.set("latest", latest_);
    j.set("ready", !staged_.version.empty());
    j.set("readyVersion", staged_.version);
    j.set("notes", notes_);
    j.set("pageUrl", page_url_);
    j.set("message", message_);
    j.set("done", done_);
    j.set("total", total_);
    j.set("checkedAt", checked_at_);
    j.set("justUpdated", cfg_.just_updated);
    return j;
}

void Updater::begin(const char* activity) {
    std::lock_guard<std::mutex> lock(m_);
    activity_ = activity;
    message_.clear();
    done_ = 0;
    total_ = 0;
}

void Updater::finish(const std::string& latest, const std::string& message) {
    std::lock_guard<std::mutex> lock(m_);
    activity_.clear();
    result_ = "ok";
    if (!latest.empty()) latest_ = latest;
    message_ = message;
    checked_at_ = now_iso();
    done_ = 0;
    total_ = 0;
}

void Updater::fail(const std::string& message) {
    std::lock_guard<std::mutex> lock(m_);
    activity_.clear();
    result_ = "error";
    message_ = message;
    checked_at_ = now_iso();
    done_ = 0;
    total_ = 0;
}

void Updater::loop() {
    using clock = std::chrono::steady_clock;
    std::unique_lock<std::mutex> lock(m_);
    clock::time_point due = clock::now() + std::chrono::seconds(4);  // let the window open first
    while (!cancel_) {
        const auto wake = [&] { return cancel_.load() || requested_ || poked_; };
        if (cfg_.auto_start && auto_) {
            cv_.wait_until(lock, due, wake);
        } else {
            cv_.wait(lock, wake);
        }
        if (cancel_) break;
        const bool manual = requested_;
        poked_ = false;
        requested_ = false;
        if (!manual && !(cfg_.auto_start && auto_ && clock::now() >= due)) continue;
        lock.unlock();
        run_check();
        lock.lock();
        due = clock::now() + std::chrono::hours(6);
    }
}

void Updater::run_check() {
    begin("checking");
    Url api;
    api.secure = cfg_.source.secure;
    api.host = cfg_.source.host;
    api.port = cfg_.source.port;
    api.target = "/repos/" + cfg_.source.repo + "/releases/latest";

    std::string body;
    Fetched got = fetch(
        cfg_.source, api, L"application/vnd.github+json", 1u << 20,
        [&](const char* data, size_t size) {
            body.append(data, size);
            return true;
        },
        cancel_);
    if (cancel_) return;
    if (!got.ok) {
        if (got.status == 404) return finish("", "No release has been published on GitHub yet.");
        if (got.status == 403 || got.status == 429) {
            return fail("GitHub is limiting requests right now. Try again in a while.");
        }
        if (got.error.empty()) got.error = "GitHub answered with HTTP " + std::to_string(got.status) + ".";
        return fail(got.error);
    }
    Json release;
    if (!Json::parse(body, release)) return fail("GitHub's answer was not understood.");

    std::string why;
    std::optional<ReleaseInfo> info = parse_release(release, why);
    if (!info) return finish("", why);
    const std::string label = version_string(info->version);
    const std::optional<Version> current = parse_version(current_);
    if (!current || compare_versions(info->version, *current) <= 0) return finish(label, "");
    if (!info->problem.empty()) return finish(label, info->problem);
    {
        std::lock_guard<std::mutex> lock(m_);
        if (staged_.version == label) {  // already downloaded: nothing more to do
            activity_.clear();
            result_ = "ok";
            checked_at_ = now_iso();
            return;
        }
    }
    begin("downloading");
    {
        std::lock_guard<std::mutex> lock(m_);
        latest_ = label;
        // The notes and the page link belong to the version the Restart button installs. An older
        // download that is already kept keeps its own until the new one has replaced it.
        if (staged_.version.empty()) {
            notes_ = info->notes;
            page_url_ = info->page_url;
        }
        total_ = info->exe_size > 0 ? info->exe_size : 0;
    }
    const std::string problem = download_and_stage(*info);
    if (cancel_) return;
    if (!problem.empty()) return fail(problem);
    finish(label, "");
}

// Downloads, checks and keeps a release. Returns what went wrong, or "".
std::string Updater::download_and_stage(const ReleaseInfo& release) {
    const std::string label = version_string(release.version);

    // 0. Both addresses must be ones Aether may use, before anything is fetched.
    const std::string refused = "The update points somewhere Aether will not download from, so it was ignored.";
    std::optional<Url> exe_url = parse_url(release.exe_url);
    if (!exe_url || !download_allowed(*exe_url, cfg_.source)) return refused;
    std::optional<Url> sum_url;
    if (!release.sha256_url.empty()) {
        sum_url = parse_url(release.sha256_url);
        if (!sum_url || !download_allowed(*sum_url, cfg_.source)) return refused;
    }

    // 1. What the file must hash to.
    std::string expected;
    if (sum_url) {
        std::string text;
        Fetched got = fetch(
            cfg_.source, *sum_url, L"application/octet-stream", 4096,
            [&](const char* data, size_t size) {
                text.append(data, size);
                return true;
            },
            cancel_);
        if (!got.ok) {
            if (got.error.empty()) got.error = "GitHub answered with HTTP " + std::to_string(got.status) + " for the checksum.";
            return got.error;
        }
        std::optional<std::string> hash = parse_checksum(text, "Aether.exe");
        if (!hash) return "The release's checksum file is not valid, so nothing was installed.";
        expected = *hash;
    }
    if (!release.digest.empty()) {
        if (!expected.empty() && expected != release.digest) {
            return "The release's two checksums disagree, so nothing was installed.";
        }
        expected = release.digest;
    }
    if (expected.empty()) return "The release has no checksum, so nothing was installed.";

    // 2. The download, into a .part file, hashed as it arrives.
    std::error_code ec;
    fs::create_directories(dir_, ec);
    const fs::path part = dir_ / ("Aether-" + label + ".exe.part");
    const fs::path staged = dir_ / ("Aether-" + label + ".exe");
    Sha256 hash;
    size_t received = 0;
    File out;
    if (!out.open_write(part)) return "Aether could not save the update on this PC.";
    Fetched got = fetch(
        cfg_.source, *exe_url, L"application/octet-stream", kMaxExeBytes,
        [&](const char* data, size_t size) {
            if (!out.write(data, size)) return false;
            hash.update(data, size);
            received += size;
            std::lock_guard<std::mutex> lock(m_);
            done_ = static_cast<long long>(received);
            return true;
        },
        cancel_);
    out.close();
    const auto drop_part = [&] { fs::remove(part, ec); };
    if (!got.ok) {
        drop_part();
        if (got.error.empty()) got.error = "GitHub answered with HTTP " + std::to_string(got.status) + " for the download.";
        return got.error;
    }
    if (received < kMinExeBytes) {
        drop_part();
        return "The download was too small to be Aether, so it was thrown away.";
    }
    if (release.exe_size > 0 && static_cast<long long>(received) != release.exe_size) {
        drop_part();
        return "The download was not the size GitHub listed, so it was thrown away.";
    }
    if (hash.hex() != expected) {
        drop_part();
        return "The download did not match its checksum, so it was thrown away.";
    }
    if (!looks_like_x64_exe(file_head(part, 4096))) {
        drop_part();
        return "The download is not a 64-bit Windows program, so it was thrown away.";
    }

    // 3. Does it run, and is it the version it says?
    fs::remove(staged, ec);
    fs::rename(part, staged, ec);
    if (ec) {
        drop_part();
        return "Aether could not save the update on this PC.";
    }
    const std::string trouble = start_check(staged, label);
    if (!trouble.empty()) {
        fs::remove(staged, ec);
        return trouble;
    }

    // 4. Keep it, and forget older ones.
    Json record = Json::object();
    record.set("version", label);
    record.set("file", staged.filename().string());
    record.set("sha256", expected);
    record.set("notes", release.notes);
    record.set("pageUrl", release.page_url);
    try {
        write_file_atomic(dir_ / "staged.json", record.dump());
    } catch (const std::exception&) {
        fs::remove(staged, ec);
        return "Aether could not save the update on this PC.";
    }
    for (fs::directory_iterator it(dir_, ec), end; !ec && it != end; it.increment(ec)) {
        const std::string name = it->path().filename().string();
        if (it->path() != staged && staged_name_ok(name)) fs::remove(it->path(), ec);
    }
    std::lock_guard<std::mutex> lock(m_);
    staged_ = {label, staged.filename().string(), expected};
    notes_ = release.notes;
    page_url_ = release.page_url;
    return {};
}

std::string Updater::install() {
    Staged staged;
    {
        std::lock_guard<std::mutex> lock(m_);
        if (!activity_.empty()) return "Aether is busy with the update. Try again in a moment.";
        if (staged_.version.empty()) return "There is no update ready to install.";
        staged = staged_;
        activity_ = "installing";
    }
    bool discard = false;
    std::string error = apply_staged(dir_ / staged.file, staged.sha256, discard);
    if (error.empty()) return {};  // stays "installing" until this process ends
    if (discard) discard_staged_files(dir_);
    std::lock_guard<std::mutex> lock(m_);
    activity_.clear();
    result_ = "error";
    message_ = error;
    if (discard) staged_ = Staged{};
    return error;
}

}  // namespace aether
