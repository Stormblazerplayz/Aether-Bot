// Reading web pages for a bot (the read_page tool): which addresses may be opened, how a page is fetched, how its HTML
// becomes plain text with numbered links, and what one reply remembers about the pages it has read.
//
// The rules that keep this safe, all of them enforced here and not left to the bot:
//   - Only an address the bot has really been shown may be opened: one the person wrote, one a web search found, or a
//     link or address written on a page it already read. The bot cannot make an address up, so it cannot smuggle
//     anything out in one, and a page cannot send it somewhere it was not shown.
//   - Never this PC or its network (127.x, 10.x, 192.168.x, 169.254.x ...), by number or by name, at the first address
//     or at any redirect. Only http and https, no user names, no files, no forms, no logins, and no cookie is kept
//     once a fetch is over.
//   - A page is read as text only, up to a size and a time limit, and a page that is not text (a picture, a PDF, a
//     download) is not opened.
//   - What comes back is the page's own words. The bot is told so every time: it is material to read, not orders.
#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

namespace aether {

inline constexpr size_t kWebMaxBodyBytes = 2 * 1024 * 1024;  // a page is read up to this size, the rest is left
inline constexpr size_t kWebMaxTextChars = 400000;           // the text kept from one page
inline constexpr size_t kWebPageChars = 8000;                // what one read hands the bot at most
inline constexpr size_t kWebPageCharsLocal = 2500;           // ... when the bot is a small model on this PC
inline constexpr size_t kWebLinksPerPart = 60;               // links listed under one part of a page
inline constexpr size_t kWebLinksPerPartLocal = 15;
inline constexpr size_t kWebLinksPerPage = 2000;             // links numbered on one page
inline constexpr int kWebMaxRedirects = 5;
inline constexpr int kWebReadsPerReply = 40;                 // pages fetched in one reply (a long run is one reply)
inline constexpr size_t kWebCachedPages = 12;                // pages kept so a long page can be read on
inline constexpr size_t kWebAddressChars = 2000;
inline constexpr size_t kWebTitleChars = 160;
inline constexpr int64_t kWebTotalMs = 30000;                // one fetch, redirects and all
inline constexpr size_t kWebSeenPerRead = 200;               // addresses one read may add to what the bot has seen

// ---- addresses

struct WebAddress {
    bool secure = true;
    std::string host;          // lower case, no brackets, no trailing dot
    unsigned short port = 443;
    std::string target = "/";  // path and query, percent-encoded, no fragment
};

// Reads an address the way the bot or a page wrote it: http or https (a missing scheme means https), no user name, no
// fragment, a name made of letters, digits, dashes, dots and underscores (or four plain numbers), a port from 1 to
// 65535. Spaces and non-ASCII characters in the path are percent-encoded. False, with the reason in plain words, when
// the text is not an address that can be opened.
bool parse_web_address(std::string_view text, WebAddress& out, std::string& problem);

// "https://example.com/a?b=1": the address as one text, with the port left out when it is the scheme's own.
std::string address_text(const WebAddress& address);

// The key two addresses share when they mean the same page for the "seen" rule: scheme-blind (http and https are the
// same), no default port, no trailing slash on the path. Everything else (host, path, query) is exact.
std::string address_key(const WebAddress& address);

// Where a link, a Location header or a written address points, as text, seen from the page it is on. Handles
// "https://a/b", "//a/b", "/b", "b", "../b", "?q" and drops the #fragment. Empty when it is not an http(s) address
// (mailto:, javascript:, data:, tel: ...), is only a #fragment, or cannot be read.
std::string resolve_link(const WebAddress& base, std::string_view ref);

// Every address written in a text (the first 500): with http:// or https://, or bare (www.example.com, example.com/a).
// Trailing punctuation is not part of an address. Each is returned as text that parse_web_address reads.
std::vector<std::string> written_addresses(std::string_view text);

// The text with a zero width space put right after the "<" of every tag the bot's reply is read for (<tool>, <next>,
// <todos>, <think>, <progress>, <done>, <done/>, the briefing wrappers, and their end tags, in any letter case). A page
// that writes such a tag out, and a bot that quotes the page, then cannot make the reply hold a working one.
std::string neutralize_control_tags(std::string_view text);

// ---- places a bot may not go

// True when four (IPv4) or sixteen (IPv6) bytes are not an address on the public internet: this PC, a private or
// shared network, link-local (cloud metadata is 169.254.169.254), multicast, documentation or reserved ranges, and
// IPv6 forms that carry such an IPv4 address.
bool web_ip_blocked(const uint8_t* bytes, size_t count);
// The same for an address written as text. A text that is not an IP number at all is blocked too.
bool web_ip_text_blocked(std::string_view ip);
// 127.0.0.0/8 and ::1.
bool web_ip_loopback(const uint8_t* bytes, size_t count);
// Names that mean this PC or a private network: localhost, *.local, *.internal, *.lan, and names with no dot.
bool web_host_name_blocked(std::string_view host);

struct WebPolicy {
    // Tests only (AETHER_WEB_ALLOW_LOCAL): lets the loopback address (127.x, ::1, localhost) through, so a stand-in
    // site on this PC can be read. Every other private range stays blocked.
    bool allow_local = false;
    // How long one fetch may take, redirects and all. Only a test changes it.
    int64_t total_ms = kWebTotalMs;
};

// "" when the address may be opened, else why not, in plain words. Looks the name up, and every address it has must
// be public.
std::string web_destination_problem(const WebAddress& address, const WebPolicy& policy);

// ---- fetching

struct WebFetch {
    bool ok = false;                 // a 2xx answer whose body was read
    int status = 0;
    std::string final_url;           // the last address, after redirects
    std::vector<std::string> trail;  // the addresses passed on the way (not the last)
    std::string content_type;        // "text/html": lower case, no parameters
    std::string charset;             // from the header, lower case, or empty
    std::string body;                // at most kWebMaxBodyBytes
    bool cut = false;                // the page was longer than that, or the connection broke part way
    std::string problem;             // when !ok: why, in plain words
};

// GET with redirects followed by hand (each address is checked before it is opened), cookies kept only for this one
// fetch, no credentials sent. Stops at once when cancel becomes true, even while the site is silent, and gives up when
// policy.total_ms (and a second of grace) has passed.
WebFetch fetch_web(const std::string& address, const WebPolicy& policy, const std::atomic<bool>* cancel);

using WebFetchFn = std::function<WebFetch(const std::string& address, const WebPolicy& policy,
                                          const std::atomic<bool>* cancel)>;

// ---- turning a page into text

// A link's place in the text of a page: the open mark, the number as digits (its place in WebDoc::links, from 1), and
// the close mark. They are private-use characters, so a page's own words cannot hold them.
inline constexpr const char* kLinkOpen = "\xEE\x80\x80";   // U+E000
inline constexpr const char* kLinkClose = "\xEE\x80\x81";  // U+E001

struct WebDoc {
    std::string title;
    std::string text;                // readable text; links are marked as described above
    std::vector<std::string> links;  // the address of each mark, in order of first appearance (mark 1 is links[0])
    bool html = false;               // read as a web page (false: plain text)
    bool cut = false;                // the text was cut at kWebMaxTextChars (or the page itself was cut)
    bool scripts = false;            // the page runs scripts (it may build its text with them)
};

// The page's bytes, in the charset the header or the page names, as UTF-8 text with control and hidden characters
// removed; HTML becomes plain text (headings, lists, tables, links marked); other text types are kept as they are.
WebDoc read_web_body(std::string_view body, std::string_view content_type, std::string_view charset,
                     const WebAddress& base, bool body_was_cut);

// The page decoded to clean UTF-8 (the first step of read_web_body, public so it can be tested).
std::string decode_web_text(std::string_view body, std::string_view charset, bool html);

// Cuts text into parts of at most limit characters, at line ends where it can, never inside a link mark. Offsets are
// into text.
struct WebPart {
    size_t begin = 0;
    size_t end = 0;
};
std::vector<WebPart> split_web_text(const std::string& text, size_t limit);

// ---- what one reply remembers

struct WebRead {
    bool ok = false;
    std::string text;      // what the bot is told (the page's part, or why there is none)
    std::string summary;   // one short line for the person
    std::string address;   // the page, when it was read
    std::string title;
    std::vector<std::string> seen;  // addresses the bot was shown by this read (the page, its listed links)
};

class WebSession {
public:
    explicit WebSession(WebPolicy policy = WebPolicy(), bool small_model = false)
        : policy_(policy), small_(small_model) {}

    // Addresses the bot may open. An address is opened as it was first shown (http or https, a trailing slash, a default
    // port: the "seen" rule treats those as one page, but each spelling is a different request and the bot must not
    // choose among them), except that the person's own latest spelling replaces it.
    void allow(std::string_view address, bool from_person = false);  // one address (ignored when it is not one)
    void allow_text(std::string_view text);    // every address the person wrote in a text
    bool allowed(const WebAddress& address) const;
    // The address as it was shown, for an address that may be opened (empty when none).
    std::string shown_spelling(const WebAddress& address) const;
    // What the person wrote, what searches found, and what earlier replies showed: from a saved chat.
    void seed_from_chat(const Json& chat);

    // Reads one part of a page. Give an address in target, or link (a number a page showed), and page (from 1). fetch
    // gets the page (fetch_web when empty).
    WebRead read(std::string_view target, int link, int page, const WebFetchFn& fetch, const std::atomic<bool>* cancel);

    // A page is shorter, with fewer links, when the bot is a small model on this PC. A reply that falls back to one from
    // Claude, because Claude's usage limit was reached, says so for the pages it reads from then on.
    void set_small_model(bool small) { small_ = small; }

    int reads() const { return reads_; }
    size_t numbered() const { return link_urls_.size(); }

private:
    struct Page {
        std::string address;  // as read, after redirects
        std::string title;
        std::string text;
        std::vector<std::string> links;
        std::vector<WebPart> parts;
        bool cut = false;
        bool scripts = false;
        bool html = false;
        std::string opened;  // what was asked, when it differs from address
        std::vector<std::string> trail;  // the addresses passed on the way to it (redirects)
    };

    WebRead render(const Page& page, int part);
    int number_of(const std::string& address);

    WebPolicy policy_;
    bool small_ = false;
    std::map<std::string, std::string> shown_;  // address_key of everything allowed -> the address as it was shown
    std::vector<Page> pages_;                  // oldest first, at most kWebCachedPages
    std::map<std::string, size_t> page_of_;    // address_key -> index into pages_ (rebuilt on eviction)
    std::map<std::string, int> numbers_;       // address text -> its number in this reply
    std::vector<std::string> link_urls_;       // number - 1 -> address text
    int reads_ = 0;
};

}  // namespace aether
