#include "plan_out.h"

#include "config.h"

namespace aether::plan_out {

Choice choice_or_default(std::string_view text) {
    return parse_choice(text).value_or(Choice::stay);
}

std::string api_model_or_default(std::string_view text) {
    return config::is_api_model(text) ? std::string(text) : std::string(config::kDefaultApiModel);
}

std::optional<Choice> parse_choice(std::string_view text) {
    if (text == "stay") return Choice::stay;
    if (text == "ask") return Choice::ask;
    if (text == "switch") return Choice::switch_over;
    if (text == "api") return Choice::api_only;
    return std::nullopt;
}

const char* choice_text(Choice choice) {
    switch (choice) {
        case Choice::stay: return "stay";
        case Choice::ask: return "ask";
        case Choice::switch_over: return "switch";
        case Choice::api_only: return "api";
    }
    return "stay";
}

bool starts_on_api(Choice choice, bool forced_api) {
    return forced_api || choice == Choice::api_only;
}

After after_plan_out(Choice choice) {
    switch (choice) {
        case Choice::ask: return After::offer_api;
        case Choice::switch_over: return After::switch_to_api;
        case Choice::stay:
        case Choice::api_only: return After::show_error;
    }
    return After::show_error;
}

std::string api_reply_note(bool on_api_key, bool once_api, Choice choice, const std::string& model_label) {
    if (!on_api_key) return {};
    const std::string line = "This reply uses your API key with " + model_label;
    const bool plan_ran_out = once_api && choice != Choice::api_only;
    return plan_ran_out ? line + ", because your Claude plan is used up." : line + ".";
}

std::string api_switch_note(const std::string& model_label) {
    return "This reply uses your API key with " + model_label + ", because your Claude plan is used up.";
}

}  // namespace aether::plan_out
