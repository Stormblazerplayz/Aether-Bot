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
inline constexpr size_t kMaxBots = 100;
inline constexpr size_t kMaxBotNameChars = 40;
inline constexpr size_t kMaxInstructionChars = 20000;

inline constexpr int kMaxOutputTokens = 16000;
inline constexpr size_t kMaxImageBytes = 5 * 1024 * 1024;
inline constexpr size_t kMaxImagesPerMessage = 4;
inline constexpr size_t kImageHistoryTurns = 4;  // older images are named, not re-sent
inline constexpr size_t kMaxTextChars = 60000;
inline constexpr size_t kMaxJsonBytes = 12 * 1024 * 1024;
inline constexpr size_t kMaxHistoryChars = 400000;

inline bool is_model(std::string_view id) {
    for (const Model& m : kModels) {
        if (id == m.id) return true;
    }
    return false;
}

inline bool is_bot_color(std::string_view name) {
    for (const char* c : kBotColors) {
        if (name == c) return true;
    }
    return false;
}

}  // namespace aether::config
