#include "search.h"

#include <cctype>
#include <cstdint>
#include <cstdlib>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <winhttp.h>
#endif

namespace aether {

namespace {

int hex_value(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

std::string attr(const std::string& tag, const std::string& name) {
    std::string key = name + "=\"";
    size_t at = tag.find(key);
    if (at == std::string::npos) return {};
    at += key.size();
    size_t end = tag.find('"', at);
    return end == std::string::npos ? std::string() : tag.substr(at, end - at);
}

// The text between a tag's ">" and its closing "</a>", with tags removed.
std::string inner_text(const std::string& html, size_t from) {
    size_t gt = html.find('>', from);
    if (gt == std::string::npos) return {};
    size_t close = html.find("</a>", gt);
    if (close == std::string::npos) return {};
    return html_text(html.substr(gt + 1, close - gt - 1));
}

}  // namespace

std::string percent_decode(const std::string& s) {
    std::string out;
    for (size_t i = 0; i < s.size(); i++) {
        if (s[i] == '+') {
            out += ' ';
        } else if (s[i] == '%' && i + 2 < s.size() && hex_value(s[i + 1]) >= 0 && hex_value(s[i + 2]) >= 0) {
            out += static_cast<char>(hex_value(s[i + 1]) * 16 + hex_value(s[i + 2]));
            i += 2;
        } else {
            out += s[i];
        }
    }
    return out;
}

std::string html_text(const std::string& fragment) {
    std::string text;
    bool in_tag = false;
    for (char c : fragment) {
        if (c == '<') in_tag = true;
        else if (c == '>') in_tag = false;
        else if (!in_tag) text += c;
    }
    std::string out;
    for (size_t i = 0; i < text.size(); i++) {
        if (text[i] != '&') {
            out += text[i];
            continue;
        }
        size_t semi = text.find(';', i);
        if (semi == std::string::npos || semi - i > 8) {
            out += text[i];
            continue;
        }
        std::string name = text.substr(i + 1, semi - i - 1);
        std::string rep;
        if (name == "amp") rep = "&";
        else if (name == "lt") rep = "<";
        else if (name == "gt") rep = ">";
        else if (name == "quot") rep = "\"";
        else if (name == "#39" || name == "#x27" || name == "apos") rep = "'";
        else if (name == "nbsp") rep = " ";
        else if (name.size() > 1 && name[0] == '#') {
            long cp = name[1] == 'x' || name[1] == 'X' ? std::strtol(name.c_str() + 2, nullptr, 16)
                                                       : std::strtol(name.c_str() + 1, nullptr, 10);
            if (cp > 0 && cp < 0x80) rep = std::string(1, static_cast<char>(cp));
            else if (cp >= 0x80 && cp < 0x800) {
                rep += static_cast<char>(0xC0 | (cp >> 6));
                rep += static_cast<char>(0x80 | (cp & 0x3F));
            } else if (cp >= 0x800 && cp < 0x10000) {
                rep += static_cast<char>(0xE0 | (cp >> 12));
                rep += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
                rep += static_cast<char>(0x80 | (cp & 0x3F));
            } else if (cp >= 0x10000 && cp <= 0x10FFFF) {
                rep += static_cast<char>(0xF0 | (cp >> 18));
                rep += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
                rep += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
                rep += static_cast<char>(0x80 | (cp & 0x3F));
            }
        }
        if (rep.empty()) {
            out += text[i];
            continue;
        }
        out += rep;
        i = semi;
    }
    // Collapse runs of white space into one space.
    std::string collapsed;
    bool space = false;
    for (char c : out) {
        if (c == ' ' || c == '\n' || c == '\r' || c == '\t') {
            space = true;
            continue;
        }
        if (space && !collapsed.empty()) collapsed += ' ';
        space = false;
        collapsed += c;
    }
    return collapsed;
}

std::vector<SearchHit> parse_search_html(const std::string& html, size_t max_hits) {
    std::vector<SearchHit> hits;
    size_t pos = 0;
    while (hits.size() < max_hits) {
        size_t cls = html.find("class=\"result__a\"", pos);
        if (cls == std::string::npos) break;
        size_t start = html.rfind('<', cls);
        size_t stop = html.find('>', cls);
        if (start == std::string::npos || stop == std::string::npos) break;
        std::string tag = html.substr(start, stop - start + 1);
        pos = stop + 1;
        std::string href = attr(tag, "href");
        // DuckDuckGo wraps the real address: //duckduckgo.com/l/?uddg=<encoded>&rb=...
        std::string url = href;
        size_t uddg = href.find("uddg=");
        if (uddg != std::string::npos) {
            size_t amp = href.find('&', uddg);
            url = percent_decode(href.substr(uddg + 5, amp == std::string::npos ? std::string::npos : amp - uddg - 5));
        }
        if (url.compare(0, 8, "https://") != 0 && url.compare(0, 7, "http://") != 0) continue;
        SearchHit hit;
        hit.url = url;
        hit.title = inner_text(html, stop);
        size_t snip = html.find("class=\"result__snippet\"", pos);
        size_t next = html.find("class=\"result__a\"", pos);
        if (snip != std::string::npos && (next == std::string::npos || snip < next)) {
            // The snippet is an <a>, <td> or <div>: its text runs to the closing tag of the same name.
            size_t open = html.rfind('<', snip);
            size_t gt = html.find('>', snip);
            if (open != std::string::npos && gt != std::string::npos) {
                size_t name_end = html.find_first_of(" >", open + 1);
                std::string name = html.substr(open + 1, name_end - open - 1);
                size_t close = html.find("</" + name, gt);
                if (close != std::string::npos) hit.snippet = html_text(html.substr(gt + 1, close - gt - 1));
            }
        }
        if (!hit.title.empty()) hits.push_back(hit);
    }
    return hits;
}

std::string format_hits(const std::vector<SearchHit>& hits, size_t max_chars) {
    std::string out;
    size_t n = 0;
    for (const SearchHit& h : hits) {
        n++;
        std::string line = std::to_string(n) + ". " + h.title + "\n   " + h.url + "\n";
        if (!h.snippet.empty()) line += "   " + h.snippet + "\n";
        if (out.size() + line.size() > max_chars) break;
        out += line;
    }
    if (out.empty()) out = "No results.";
    return out;
}

#ifdef _WIN32
namespace {
std::wstring widen(const std::string& s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), nullptr, 0);
    std::wstring w(static_cast<size_t>(n), L'\0');
    if (n > 0) MultiByteToWideChar(CP_UTF8, 0, s.c_str(), static_cast<int>(s.size()), w.data(), n);
    return w;
}

std::string encode(const std::string& s) {
    static const char* hex = "0123456789ABCDEF";
    std::string out;
    for (unsigned char c : s) {
        if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') out += static_cast<char>(c);
        else if (c == ' ') out += '+';
        else {
            out += '%';
            out += hex[c >> 4];
            out += hex[c & 15];
        }
    }
    return out;
}

bool fetch(const std::wstring& host, const std::wstring& path, std::string& body, std::string& error) {
    HINTERNET session = WinHttpOpen(L"Aether/1.0", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME,
                                    WINHTTP_NO_PROXY_BYPASS, 0);
    if (!session) {
        error = "the network is not available";
        return false;
    }
    WinHttpSetTimeouts(session, 5000, 5000, 8000, 8000);
    HINTERNET conn = WinHttpConnect(session, host.c_str(), INTERNET_DEFAULT_HTTPS_PORT, 0);
    HINTERNET req = conn ? WinHttpOpenRequest(conn, L"GET", path.c_str(), nullptr, WINHTTP_NO_REFERER,
                                              WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE)
                         : nullptr;
    bool ok = req && WinHttpSendRequest(req, nullptr, 0, nullptr, 0, 0, 0) && WinHttpReceiveResponse(req, nullptr);
    DWORD status = 0, size = sizeof(status);
    if (ok) {
        WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &status, &size, nullptr);
        ok = status == 200;
        if (!ok) error = "the search page answered with HTTP " + std::to_string(status);
    } else {
        error = "the search page could not be reached";
    }
    while (ok) {
        DWORD avail = 0;
        if (!WinHttpQueryDataAvailable(req, &avail) || avail == 0) break;
        if (body.size() > 2000000) break;  // a result page is far smaller than this
        std::string chunk(avail, '\0');
        DWORD got = 0;
        if (!WinHttpReadData(req, chunk.data(), avail, &got)) break;
        body.append(chunk.data(), got);
    }
    if (req) WinHttpCloseHandle(req);
    if (conn) WinHttpCloseHandle(conn);
    WinHttpCloseHandle(session);
    return ok;
}
}  // namespace

std::optional<std::string> web_search(const std::string& query, std::string& error) {
    std::string body;
    if (!fetch(L"html.duckduckgo.com", L"/html/?q=" + widen(encode(query)), body, error)) return std::nullopt;
    std::vector<SearchHit> hits = parse_search_html(body, 5);
    if (hits.empty()) {
        error = "no results";
        return std::nullopt;
    }
    return format_hits(hits, 3000);
}
#else
std::optional<std::string> web_search(const std::string& query, std::string& error) {
    (void)query;
    error = "web search is only wired up on Windows";
    return std::nullopt;
}
#endif

}  // namespace aether
