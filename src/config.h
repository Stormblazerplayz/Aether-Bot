// Constants for Aether. The model list is what the pickers show.
#pragma once

#include <cstddef>
#include <string_view>

#include "aether_version.h"  // made by CMake from the project version

namespace aether::config {

inline constexpr const char* kVersion = AETHER_VERSION_STR;

struct Model {
    const char* id;
    const char* label;
    const char* note;
};

inline constexpr Model kModels[] = {
    {"claude-haiku-5-5", "Haiku 5.5", "fastest"},
    {"claude-sonnet-5-5", "Sonnet 5.5", "balanced"},
    {"claude-opus-5-5", "Opus 5.5", "most capable"},
    {"claude-fable-5-2", "Fable 5.2", "latest"},
};

inline constexpr const char* kDefaultModel = "claude-haiku-5-5";

// The two built-in bots. Lightning is always there; the plain Claude bot can be deleted.
inline constexpr const char* kLightningBotId = "00000000000000000000000000000001";
inline constexpr const char* kClaudeBotId = "00000000000000000000000000000002";
inline constexpr const char* kBotColors[] = {"aqua", "blue", "green", "violet", "amber", "rose"};
// The 15 icons a bot can wear. The page draws them; the order is the order of the picker.
// Lightning starts with the bolt and plain Claude with the spark, a new bot with the next one in turn.
inline constexpr const char* kBotIcons[] = {"bolt",   "spark",   "robot", "book",    "pencil",
                                            "code",   "rocket",  "bulb",  "flask",   "maths",
                                            "music",  "palette", "game",  "globe",   "paw"};
inline constexpr const char* kLightningIcon = "bolt";
inline constexpr const char* kClaudeIcon = "spark";
inline constexpr const char* kFallbackIcon = "robot";  // a saved bot from before icons existed
inline constexpr size_t kMaxBots = 100;
inline constexpr size_t kMaxBotNameChars = 40;
// A team is a lead bot and 1 to 4 teammates, so 2 to 5 bots in all. Its name is shown in the rail and the team view.
inline constexpr size_t kMinTeamBots = 2;
inline constexpr size_t kMaxTeamBots = 5;
inline constexpr size_t kMaxTeamNameChars = 40;
inline constexpr size_t kMaxInstructionChars = 20000;
// The buttons a bot offers on its empty chat page (its "starters"): up to kMaxStarters, each at most kMaxStarterChars
// long. A bot with none shows the usual three for its kind. They are as big as the next-step buttons (proactive.h).
inline constexpr size_t kMaxStarters = 4;
inline constexpr size_t kMaxStarterChars = 80;

inline constexpr int kMaxOutputTokens = 16000;
inline constexpr size_t kMaxImageBytes = 5 * 1024 * 1024;
inline constexpr size_t kMaxImagesPerMessage = 4;
inline constexpr size_t kImageHistoryTurns = 4;  // older images are named, not re-sent
inline constexpr size_t kMaxTextChars = 60000;
inline constexpr size_t kMaxJsonBytes = 12 * 1024 * 1024;
inline constexpr size_t kMaxHistoryChars = 400000;

// Think and Search. A thinking summary longer than this is cut. A reply may search the web kSearchesPerReply times
// (the request's max_uses), and a saved message keeps the searches and the pages they found up to these limits.
inline constexpr size_t kMaxThoughtChars = 20000;
inline constexpr int kSearchesPerReply = 3;
inline constexpr size_t kMaxSearchQueries = 6;
inline constexpr size_t kMaxSearchQueryChars = 200;
inline constexpr size_t kMaxSources = 10;
inline constexpr size_t kMaxSourceUrlChars = 2000;
inline constexpr size_t kMaxSourceTitleChars = 160;

// Limits for a bot's Console agent. The ids are checked when the person turns it on. Longer ids cannot be real ones:
// valid_console_ids allows 100 characters after the prefix.
inline constexpr size_t kConsoleIdChars = 120;
inline constexpr size_t kAgentNameChars = 60;

// A model that runs on this PC through Ollama is "local:" plus its Ollama name, like local:qwen3:4b.
inline constexpr std::string_view kLocalPrefix = "local:";
inline constexpr size_t kMaxLocalTagChars = 80;
inline constexpr int kLocalContext = 8192;            // tokens a local model can hold in mind
inline constexpr int kLocalMaxReply = 4096;           // tokens in one local reply, at most
inline constexpr size_t kLocalHistoryChars = 20000;   // older messages are dropped past this

inline bool is_model(std::string_view id) {
    for (const Model& m : kModels) {
        if (id == m.id) return true;
    }
    return false;
}

// An Ollama model name: letters, digits and . _ : / @ + -, no ".." and not starting with a mark.
inline bool is_local_tag(std::string_view tag) {
    if (tag.empty() || tag.size() > kMaxLocalTagChars) return false;
    const auto word = [](char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'); };
    if (!word(tag.front())) return false;
    for (char c : tag) {
        if (!word(c) && c != '.' && c != '_' && c != ':' && c != '/' && c != '@' && c != '+' && c != '-') return false;
    }
    return tag.find("..") == std::string_view::npos && tag.find("//") == std::string_view::npos;
}

inline bool is_local_model(std::string_view id) {
    return id.substr(0, kLocalPrefix.size()) == kLocalPrefix && is_local_tag(id.substr(kLocalPrefix.size()));
}

// Any model a chat or a bot may use: a Claude model, or one on this PC.
inline bool is_any_model(std::string_view id) { return is_model(id) || is_local_model(id); }

// "qwen3:4b" from "local:qwen3:4b".
inline std::string_view local_tag_of(std::string_view id) { return id.substr(kLocalPrefix.size()); }

inline bool is_bot_color(std::string_view name) {
    for (const char* c : kBotColors) {
        if (name == c) return true;
    }
    return false;
}

inline bool is_bot_icon(std::string_view name) {
    for (const char* i : kBotIcons) {
        if (name == i) return true;
    }
    return false;
}

}  // namespace aether::config
