// Turns stored chat messages into Messages API input, and the small text rules around them.
#pragma once

#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <utility>

#include "config.h"
#include "json.h"

namespace aether {

// "png", "jpg", "gif" or "webp" from the file's first bytes, or nullptr.
const char* sniff_image(std::string_view raw);
std::string media_type(std::string_view ext);

// upload id -> (media type, base64 data), or nothing if the file is gone.
using ImageLoader = std::function<std::optional<std::pair<std::string, std::string>>(const std::string&)>;

// messages: stored messages in order. Only the last image_turns user messages send their
// images again, to keep requests small, and a message Claude refused does not send them
// again at all. Consecutive turns with one role are joined.
Json build_api_messages(const Json& messages, const ImageLoader& load_image,
                        size_t image_turns = config::kImageHistoryTurns, size_t max_chars = config::kMaxHistoryChars);

// Chat title from the first message: first non-blank line, markdown marks stripped, 48 characters.
std::string title_from(std::string_view text);

// A safe attachment name: printable characters only, 80 at most.
std::string clean_name(const Json* value);

// A safe single line: printable characters, single spaces, at most max_chars characters.
// Empty if nothing is left.
std::string clean_line(std::string_view raw, size_t max_chars);

// A page from a web search, made safe to show as a link. Only an http or https address that has a host qualifies: no
// spaces, quotes, angle brackets, backslashes or control characters, no "name@" before the host, at most 2000
// characters. The title becomes one clean line of at most 160 characters, or the host when nothing is left of it.
// Returns false (and sets nothing) when the address is not safe.
bool clean_source(std::string_view url, std::string_view title, std::string& safe_url, std::string& safe_title);

// "example.org" from "https://www.Example.org:8080/a?b": the host in lower case, without a port or a leading "www."
// (a name like "www.com" keeps it, as nothing would be left).
std::string source_host(std::string_view url);

// A safe bot name: printable characters, single spaces, at most 40. Empty if nothing is left.
std::string clean_bot_name(std::string_view raw);

// A bot's own instructions: the text it was given, or, when it has none saved (null), its default (prompts.h): the
// text the app ships for Lightning, or the default of the bot's role. A bot built on Lightning and the plain role have
// no default text, and a bot whose instructions were emptied on purpose ("") has none either. Trimmed.
std::string bot_instructions(const Json& bot, std::string_view lightning);

// The system text a bot sends before the to-do rules. A bot that builds on Lightning (its "lightning" switch) starts
// with Lightning's instructions as they stand now (the ones its owner edited, else the built-in text), then says who
// it is, then adds its own instructions, which win where they differ. Lightning itself and a bot with the switch off
// send their own instructions only. lightning_bot is Lightning's entry in the roster (null if it cannot be found).
std::string compose_instructions(const Json& bot, const Json& lightning_bot, std::string_view lightning);

}  // namespace aether
