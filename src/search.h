// Web search for Aether's agent: asks DuckDuckGo's HTML page and reads the first results.
//
// Only the search words leave this PC, and only to that one address. The page is read here,
// with no scripts run and no pictures fetched.
#pragma once

#include <cstddef>
#include <optional>
#include <string>
#include <vector>

namespace aether {

struct SearchHit {
    std::string title;
    std::string url;
    std::string snippet;
};

// Reads the results out of a DuckDuckGo HTML page. Pure: the tests feed it a saved page.
std::vector<SearchHit> parse_search_html(const std::string& html, size_t max_hits);

// The text the model reads: numbered results, each with its link and snippet, capped in size.
std::string format_hits(const std::vector<SearchHit>& hits, size_t max_chars);

// Percent-decoding and the HTML entities the results use.
std::string percent_decode(const std::string& s);
std::string html_text(const std::string& fragment);

// Searches the web. Fails (with a reason) when the network is off or the page cannot be read.
std::optional<std::string> web_search(const std::string& query, std::string& error);

}  // namespace aether
