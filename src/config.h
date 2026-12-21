// Constants for Aether. The model list is what the pickers show.
#pragma once

#include <cstddef>
#include <string_view>

namespace aether::config {

inline constexpr const char* kVersion = "1.0.0";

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

// The model Aether uses with the API key when a Claude plan is used up, or when the key is used from the start.
// Settings can change it to any model in kModels.
inline constexpr const char* kDefaultApiModel = "claude-haiku-5-5";

// The two built-in bots. Lightning is always there; the plain Claude bot can be deleted.
inline constexpr const char* kLightningBotId = "00000000000000000000000000000001";
inline constexpr const char* kClaudeBotId = "00000000000000000000000000000002";
inline constexpr const char* kBotColors[] = {"aqua", "blue", "green", "violet", "amber", "rose"};
inline constexpr size_t kMaxBots = 100;
inline constexpr size_t kMaxBotNameChars = 40;
inline constexpr size_t kMaxInstructionChars = 20000;

inline constexpr int kMaxOutputTokens = 16000;

// RAM a local model may use, in MB, before its weights are read again from the model file.
// The non-expert weights stay locked in RAM. 0 means no cap. Set in the Settings page later.
inline constexpr int kLocalMemoryBudgetMb = 8192;
inline constexpr size_t kMaxImageBytes = 5 * 1024 * 1024;
inline constexpr size_t kMaxImagesPerMessage = 24;  // 4 pictures, or a video's contact sheets (up to 20)
inline constexpr size_t kImageHistoryTurns = 4;  // older images are named, not re-sent
inline constexpr size_t kMaxTextChars = 60000;
inline constexpr size_t kMaxJsonBytes = 12 * 1024 * 1024;
inline constexpr size_t kMaxHistoryChars = 400000;
// A model on this PC remembers far less (Tide and Ollama run with 8192 tokens), so less of the chat is sent.
inline constexpr size_t kMaxLocalHistoryChars = 24000;

// A new chat's hello. It is fixed text, not a model's reply: the hidden line is what the chat keeps for the model
// as the message the hello answers.
// The one chat the window shows. Every message Aether has ever had is in it, in time order.
inline constexpr const char* kMainChatId = "00000000000000000000000000000003";
inline constexpr const char* kHelloHiddenText = "Say hello.";
inline constexpr const char* kHelloText =
    "Hello, I am Aether. I can help with questions, writing, planning and code. Just tell me what you need.";

// A model on this PC has an id "local:gguf:<file name>" (a file in the models folder) or
// "local:ollama:<model name>" (a model Ollama has). Only plain ASCII names are allowed, with no
// "..", so an id can never name a path outside the models folder.
inline bool is_local_model_id(std::string_view id) {
    std::string_view rest;
    constexpr std::string_view kGguf = "local:gguf:";
    constexpr std::string_view kOllama = "local:ollama:";
    if (id.substr(0, kGguf.size()) == kGguf) {
        rest = id.substr(kGguf.size());
    } else if (id.substr(0, kOllama.size()) == kOllama) {
        rest = id.substr(kOllama.size());
    } else {
        return false;
    }
    if (rest.empty() || rest.size() > 200 || rest.front() == '/' || rest.find("..") != std::string_view::npos) {
        return false;
    }
    for (char c : rest) {
        const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' ||
                        c == '_' || c == '-' || c == ':' || c == '/' || c == ' ' || c == '(' || c == ')';
        if (!ok) return false;
    }
    return true;
}

// A Claude model run through the Claude Code program on this PC, with the plan the user signed in
// to there: "claude-plan:" followed by one of kModels' ids. It needs no API key (see claude_plan.h).
inline constexpr const char* kPlanPrefix = "claude-plan:";

inline bool is_plan_model_id(std::string_view id) {
    const std::string_view prefix = kPlanPrefix;
    if (id.substr(0, prefix.size()) != prefix) return false;
    const std::string_view rest = id.substr(prefix.size());
    for (const Model& m : kModels) {
        if (rest == m.id) return true;
    }
    return false;
}

inline bool is_model(std::string_view id) {
    if (is_local_model_id(id) || is_plan_model_id(id)) return true;
    for (const Model& m : kModels) {
        if (id == m.id) return true;
    }
    return false;
}

// An API model: one of kModels, run with the API key. Plan models and models on this PC are not API models.
inline bool is_api_model(std::string_view id) {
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
