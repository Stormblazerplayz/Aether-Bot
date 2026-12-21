// Turns stored chat messages into Messages API input, and the small text rules around them.
#pragma once

#include <filesystem>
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

// The About you answers from onboarding: name, what Aether is mainly used for, and how replies should read
// (short, detailed or casual). clean_profile keeps only the safe, trimmed text; an empty style is allowed.
bool clean_profile(const Json& in, Json& out, std::string& error);
// The profile saved in settings.json under "profile", or an empty value when there is none.
Json saved_profile(const std::filesystem::path& settings_file);
// The person's own system prompt (Settings > Your own instructions), sent with every reply; empty when there is none.
std::string saved_system_prompt(const std::filesystem::path& settings_file);
// A true or false setting from settings.json, or the fallback when it is missing or is not true or false.
bool saved_flag(const std::filesystem::path& settings_file, const std::string& key, bool fallback);
// A text setting from settings.json, or the fallback when it is missing or is not text.
std::string saved_text(const std::filesystem::path& settings_file, const std::string& key, const std::string& fallback);
// Lines for the system prompt about the person, or nothing when no answer was given.
std::string profile_instructions(const Json& profile);
// The first greeting of a chat: the default text, or one that uses the person's name and use.
std::string greeting_text(const Json& profile, std::string_view hello);

// The hidden request that makes the model write its own first hello from the welcome answers.
std::string hello_prompt(const Json& profile);

// The instructions of a voice session: the quick, spoken front of a call. It has one tool (web search); anything bigger
// goes to the main session by a [[main]] line, and the app sends the person's own words, never the model's rewrite.
std::string voice_instructions();

// Chat title from the first message: first non-blank line, markdown marks stripped, 48 characters.
std::string title_from(std::string_view text);

// A safe attachment name: printable characters only, 80 at most.
std::string clean_name(const Json* value);

// A safe bot name: printable characters, single spaces, at most 40. Empty if nothing is left.
std::string clean_bot_name(std::string_view raw);

// The system prompt a bot sends: its own instructions, or its built-in text.
std::string bot_instructions(const Json& bot, std::string_view lightning);

// What the model asked for with two small directives in its reply: [[react:NAME]] puts a hand-drawn emoji on the
// person's message, and [[no_reply]] means it chose to say nothing. The text comes back without them.
struct ReplyDirectives {
    std::string text;
    std::string reaction;  // one of the known emoji names, or empty
    bool silent = false;
    std::string model;     // haiku, sonnet, opus or fable when it asked to switch, or empty
};
ReplyDirectives parse_reply_directives(const std::string& text);

// The model id a chat should use after the model asked for haiku, sonnet, opus or fable: a Claude plan chat stays on
// the plan, an API chat stays on the API, and a model on this PC is never switched. Empty when nothing should change.
std::string switch_model_id(const std::string& current, const std::string& name);
// "Opus 5.5" for a Claude model id (plan or API), empty for any other.
std::string claude_model_label(const std::string& id);

// The paragraph that tells the model about those two directives (chat only, not the voice call).
// For a model that cannot call tools (Claude plan, a model on this PC): when the person's latest message asks what
// is new or what changed, the newest change list to explain in its own words. Empty for any other message.
std::string whats_new_context(const std::string& latest_user_text);

std::string reply_directive_instructions(const std::string& current_model_label = std::string());

}  // namespace aether
