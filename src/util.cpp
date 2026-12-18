#include "util.h"

#ifdef _WIN32
#include <windows.h>
#include <bcrypt.h>
#else
// Elsewhere (the Linux test runs) the same functions use the standard library.
#include <chrono>
#include <cstdlib>
#include <ctime>
#endif

#include <algorithm>
#include <cstdio>
#include <fstream>
#include <stdexcept>

namespace aether {

#ifdef _WIN32
std::wstring widen(std::string_view utf8) {
    if (utf8.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), nullptr, 0);
    std::wstring out(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, utf8.data(), static_cast<int>(utf8.size()), out.data(), n);
    return out;
}

std::string narrow(std::wstring_view wide) {
    if (wide.empty()) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), nullptr, 0, nullptr, nullptr);
    std::string out(static_cast<size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(wide.size()), out.data(), n, nullptr, nullptr);
    return out;
}
#else
std::wstring widen(std::string_view utf8) {
    std::wstring out;
    for (size_t i = 0; i < utf8.size();) {
        uint32_t cp = utf8_next(utf8, i);
        out.push_back(static_cast<wchar_t>(cp == 0xFFFFFFFFu ? 0xFFFD : cp));
    }
    return out;
}

std::string narrow(std::wstring_view wide) {
    std::string out;
    for (wchar_t c : wide) utf8_append(out, static_cast<uint32_t>(c));
    return out;
}
#endif

// Decodes one code point. Returns 0xFFFFFFFF for a bad sequence (and advances by one byte).
uint32_t utf8_next(std::string_view s, size_t& i) {
    const auto byte = [&](size_t k) { return static_cast<unsigned char>(s[k]); };
    unsigned char c = byte(i);
    if (c < 0x80) {
        ++i;
        return c;
    }
    int extra = 0;
    uint32_t cp = 0, min = 0;
    if ((c & 0xE0) == 0xC0) {
        extra = 1;
        cp = c & 0x1F;
        min = 0x80;
    } else if ((c & 0xF0) == 0xE0) {
        extra = 2;
        cp = c & 0x0F;
        min = 0x800;
    } else if ((c & 0xF8) == 0xF0) {
        extra = 3;
        cp = c & 0x07;
        min = 0x10000;
    } else {
        ++i;
        return 0xFFFFFFFF;
    }
    if (i + extra >= s.size()) {
        ++i;
        return 0xFFFFFFFF;
    }
    for (int k = 1; k <= extra; ++k) {
        unsigned char cc = byte(i + k);
        if ((cc & 0xC0) != 0x80) {
            ++i;
            return 0xFFFFFFFF;
        }
        cp = (cp << 6) | (cc & 0x3F);
    }
    if (cp < min || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
        ++i;
        return 0xFFFFFFFF;
    }
    i += static_cast<size_t>(extra) + 1;
    return cp;
}

bool utf8_valid(std::string_view s) {
    size_t i = 0;
    while (i < s.size()) {
        if (utf8_next(s, i) == 0xFFFFFFFF) return false;
    }
    return true;
}

size_t utf8_count(std::string_view s) {
    size_t n = 0;
    for (char c : s) {
        if ((static_cast<unsigned char>(c) & 0xC0) != 0x80) ++n;
    }
    return n;
}

std::string utf8_prefix(std::string_view s, size_t max_points) {
    size_t i = 0, n = 0;
    while (i < s.size() && n < max_points) {
        utf8_next(s, i);
        ++n;
    }
    return std::string(s.substr(0, i));
}

void utf8_append(std::string& out, uint32_t cp) {
    if (cp < 0x80) {
        out += static_cast<char>(cp);
    } else if (cp < 0x800) {
        out += static_cast<char>(0xC0 | (cp >> 6));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {
        out += static_cast<char>(0xE0 | (cp >> 12));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    } else {
        out += static_cast<char>(0xF0 | (cp >> 18));
        out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
    }
}

bool is_space_cp(uint32_t cp) {
    return (cp >= 0x09 && cp <= 0x0D) || (cp >= 0x1C && cp <= 0x20) || cp == 0x85 || cp == 0xA0 || cp == 0x1680 ||
           (cp >= 0x2000 && cp <= 0x200A) || cp == 0x2028 || cp == 0x2029 || cp == 0x202F || cp == 0x205F ||
           cp == 0x3000;
}

static size_t skip_leading_space(std::string_view s) {
    size_t i = 0;
    while (i < s.size()) {
        size_t next = i;
        if (!is_space_cp(utf8_next(s, next))) break;
        i = next;
    }
    return i;
}

std::string rtrim(std::string_view s) {
    size_t i = 0, end = 0;
    while (i < s.size()) {
        uint32_t cp = utf8_next(s, i);
        if (!is_space_cp(cp)) end = i;
    }
    return std::string(s.substr(0, end));
}

std::string trim(std::string_view s) { return rtrim(s.substr(skip_leading_space(s))); }

std::string collapse_spaces(std::string_view s) {
    std::string out;
    bool pending = false;
    size_t i = 0;
    while (i < s.size()) {
        size_t start = i;
        uint32_t cp = utf8_next(s, i);
        if (is_space_cp(cp)) {
            pending = !out.empty();
            continue;
        }
        if (pending) {
            out += ' ';
            pending = false;
        }
        out.append(s.substr(start, i - start));
    }
    return out;
}

bool is_hex_id(std::string_view s) {
    if (s.size() != 32) return false;
    for (char c : s) {
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

std::string random_bytes(size_t count) {
    std::string out(count, '\0');
#ifndef _WIN32
    std::ifstream rng("/dev/urandom", std::ios::binary);
    if (!rng.read(out.data(), static_cast<std::streamsize>(count))) throw std::runtime_error("random generator failed");
    return out;
#else
    NTSTATUS status = BCryptGenRandom(nullptr, reinterpret_cast<PUCHAR>(out.data()), static_cast<ULONG>(count),
                                      BCRYPT_USE_SYSTEM_PREFERRED_RNG);
    if (status < 0) throw std::runtime_error("random generator failed");
    return out;
#endif
}

std::string new_id() {
    static const char* hex = "0123456789abcdef";
    std::string out;
    for (unsigned char b : random_bytes(16)) {
        out += hex[b >> 4];
        out += hex[b & 15];
    }
    return out;
}

std::string new_token() {
    std::string b64 = base64_encode(random_bytes(32));
    std::string out;
    for (char c : b64) {
        if (c == '+') out += '-';
        else if (c == '/') out += '_';
        else if (c != '=') out += c;
    }
    return out;
}

std::string now_iso() {
#ifndef _WIN32
    auto now = std::chrono::system_clock::now();
    std::time_t secs = std::chrono::system_clock::to_time_t(now);
    long long ms = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count() % 1000;
    std::tm u{};
    gmtime_r(&secs, &u);
    char out[96];
    std::snprintf(out, sizeof out, "%04d-%02d-%02dT%02d:%02d:%02d.%03lld+00:00", u.tm_year + 1900, u.tm_mon + 1,
                  u.tm_mday, u.tm_hour, u.tm_min, u.tm_sec, ms);
    return out;
#else
    SYSTEMTIME t;
    GetSystemTime(&t);
    char buf[40];
    std::snprintf(buf, sizeof buf, "%04u-%02u-%02uT%02u:%02u:%02u.%03u+00:00", t.wYear, t.wMonth, t.wDay, t.wHour,
                  t.wMinute, t.wSecond, t.wMilliseconds);
    return buf;
#endif
}

static const char kB64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string base64_encode(std::string_view data) {
    std::string out;
    out.reserve((data.size() + 2) / 3 * 4);
    size_t i = 0;
    for (; i + 2 < data.size(); i += 3) {
        uint32_t v = (static_cast<unsigned char>(data[i]) << 16) | (static_cast<unsigned char>(data[i + 1]) << 8) |
                     static_cast<unsigned char>(data[i + 2]);
        out += kB64[(v >> 18) & 63];
        out += kB64[(v >> 12) & 63];
        out += kB64[(v >> 6) & 63];
        out += kB64[v & 63];
    }
    size_t rest = data.size() - i;
    if (rest) {
        uint32_t v = static_cast<unsigned char>(data[i]) << 16;
        if (rest == 2) v |= static_cast<unsigned char>(data[i + 1]) << 8;
        out += kB64[(v >> 18) & 63];
        out += kB64[(v >> 12) & 63];
        out += rest == 2 ? kB64[(v >> 6) & 63] : '=';
        out += '=';
    }
    return out;
}

static int b64_value(char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

bool base64_decode(std::string_view text, std::string& out) {
    out.clear();
    if (text.size() % 4 != 0) return false;
    out.reserve(text.size() / 4 * 3);
    for (size_t i = 0; i < text.size(); i += 4) {
        int v[4];
        int pad = 0;
        for (int k = 0; k < 4; ++k) {
            char c = text[i + k];
            if (c == '=') {
                // Padding is only allowed at the very end, and only the last two places.
                if (i + 4 != text.size() || k < 2) return false;
                ++pad;
                v[k] = 0;
            } else {
                if (pad) return false;
                v[k] = b64_value(c);
                if (v[k] < 0) return false;
            }
        }
        uint32_t n = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
        out += static_cast<char>((n >> 16) & 0xFF);
        if (pad < 2) out += static_cast<char>((n >> 8) & 0xFF);
        if (pad < 1) out += static_cast<char>(n & 0xFF);
    }
    return true;
}

bool read_file(const std::filesystem::path& path, std::string& out) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return false;
    in.seekg(0, std::ios::end);
    std::streamoff size = in.tellg();
    if (size < 0) return false;
    in.seekg(0, std::ios::beg);
    out.assign(static_cast<size_t>(size), '\0');
    if (size) in.read(out.data(), size);
    return static_cast<bool>(in) || in.eof();
}

void write_file_atomic(const std::filesystem::path& path, std::string_view data) {
    std::filesystem::create_directories(path.parent_path());
    std::filesystem::path tmp = path;
    tmp += L".tmp";
#ifndef _WIN32
    {
        std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
        out.write(data.data(), static_cast<std::streamsize>(data.size()));
        out.flush();
        if (!out) {
            std::error_code ec;
            std::filesystem::remove(tmp, ec);
            throw std::runtime_error("cannot write a file");
        }
    }
    std::error_code ec;
    std::filesystem::rename(tmp, path, ec);
    if (ec) throw std::runtime_error("cannot replace a file");
#else
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) throw std::runtime_error("cannot create a temporary file");
    size_t done = 0;
    bool ok = true;
    while (ok && done < data.size()) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(data.size() - done, 1u << 20));
        DWORD written = 0;
        ok = WriteFile(h, data.data() + done, chunk, &written, nullptr) && written > 0;
        done += written;
    }
    if (ok) ok = FlushFileBuffers(h) != 0;
    CloseHandle(h);
    if (!ok) {
        DeleteFileW(tmp.c_str());
        throw std::runtime_error("cannot write a file");
    }
    for (int attempt = 0; attempt < 12; ++attempt) {
        if (MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) return;
        DWORD err = GetLastError();
        if (err != ERROR_ACCESS_DENIED && err != ERROR_SHARING_VIOLATION) break;
        Sleep(50u * (attempt + 1));
    }
    DeleteFileW(tmp.c_str());
    throw std::runtime_error("cannot replace a file");
#endif
}

bool constant_time_equals(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    unsigned char diff = 0;
    for (size_t i = 0; i < a.size(); ++i) diff |= static_cast<unsigned char>(a[i] ^ b[i]);
    return diff == 0;
}

std::string env_var(const wchar_t* name) {
#ifndef _WIN32
    const char* v = std::getenv(narrow(name).c_str());
    return v ? std::string(v) : std::string();
#else
    DWORD n = GetEnvironmentVariableW(name, nullptr, 0);
    if (n == 0) return {};
    std::wstring value(n, L'\0');
    DWORD got = GetEnvironmentVariableW(name, value.data(), n);
    value.resize(got);
    return narrow(value);
#endif
}

bool raise_own_window() {
#ifndef _WIN32
    return false;
#else
    struct Found { HWND hwnd = nullptr; } found;
    EnumWindows(
        [](HWND h, LPARAM lp) -> BOOL {
            DWORD pid = 0;
            GetWindowThreadProcessId(h, &pid);
            wchar_t cls[64] = {};
            GetClassNameW(h, cls, 63);
            if (pid == GetCurrentProcessId() && std::wstring(cls) == L"AetherWindow" && IsWindowVisible(h)) {
                reinterpret_cast<Found*>(lp)->hwnd = h;
                return FALSE;
            }
            return TRUE;
        },
        reinterpret_cast<LPARAM>(&found));
    if (!found.hwnd) return false;
    if (IsIconic(found.hwnd)) ShowWindow(found.hwnd, SW_RESTORE);
    // Windows only lets the front app take the front: a brief topmost flip gets the window up without stealing focus rules.
    SetWindowPos(found.hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    SetWindowPos(found.hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
    SetForegroundWindow(found.hwnd);
    return true;
#endif
}

bool flash_own_window() {
#ifndef _WIN32
    return false;
#else
    struct Found { HWND hwnd = nullptr; } found;
    EnumWindows(
        [](HWND h, LPARAM lp) -> BOOL {
            DWORD pid = 0;
            GetWindowThreadProcessId(h, &pid);
            wchar_t cls[64] = {};
            GetClassNameW(h, cls, 63);
            if (pid == GetCurrentProcessId() && std::wstring(cls) == L"AetherWindow" && IsWindowVisible(h)) {
                reinterpret_cast<Found*>(lp)->hwnd = h;
                return FALSE;
            }
            return TRUE;
        },
        reinterpret_cast<LPARAM>(&found));
    if (!found.hwnd) return false;
    FLASHWINFO fi{};
    fi.cbSize = sizeof fi;
    fi.hwnd = found.hwnd;
    fi.dwFlags = FLASHW_ALL | FLASHW_TIMERNOFG;  // title bar and taskbar button flash until the window is in front
    fi.uCount = 0;
    return FlashWindowEx(&fi) || true;
#endif
}

bool own_window_in_front() {
#ifndef _WIN32
    return false;
#else
    struct Found { HWND hwnd = nullptr; } found;
    EnumWindows(
        [](HWND h, LPARAM lp) -> BOOL {
            DWORD pid = 0;
            GetWindowThreadProcessId(h, &pid);
            wchar_t cls[64] = {};
            GetClassNameW(h, cls, 63);
            if (pid == GetCurrentProcessId() && std::wstring(cls) == L"AetherWindow" && IsWindowVisible(h)) {
                reinterpret_cast<Found*>(lp)->hwnd = h;
                return FALSE;
            }
            return TRUE;
        },
        reinterpret_cast<LPARAM>(&found));
    if (!found.hwnd || IsIconic(found.hwnd)) return false;
    HWND front = GetForegroundWindow();
    // The window itself, or a window it owns (a dialog or the web view's own child), counts as in front.
    return front && (front == found.hwnd || GetAncestor(front, GA_ROOT) == found.hwnd || GetWindow(front, GW_OWNER) == found.hwnd);
#endif
}

}  // namespace aether
