// What Aether does when a Claude plan request meets a plan that is used up, and when a request goes to the API key
// instead of the plan. Pure: no files, no clock, no network. The turn code and the Settings page use these rules.
#pragma once

#include <optional>
#include <string>
#include <string_view>

namespace aether::plan_out {

// The four choices under Settings, saved as "whenPlanRunsOut" in settings.json:
//   stay   - keep to the Claude plan. When it is used up, the reply says so and nothing is charged. The default.
//   ask    - when the plan is used up, offer the API key for that one reply; the person decides each time.
//   switch - when the plan is used up, answer with the API key at once, and say so in the chat.
//   api    - never use the plan: every Claude reply goes through the API key, with the API model in Settings.
enum class Choice { stay, ask, switch_over, api_only };

inline constexpr const char* kDefaultChoice = "stay";

// The choice for a saved text, or nothing when the text is not exactly one of "stay", "ask", "switch" or "api".
std::optional<Choice> parse_choice(std::string_view text);
const char* choice_text(Choice choice);

// The choice saved in settings.json: stay when the saved text is missing or is not one of the four.
Choice choice_or_default(std::string_view text);
// The API model saved in settings.json when it is an API model (config::is_api_model), otherwise the default API model.
std::string api_model_or_default(std::string_view text);

// True when a request for a Claude plan model goes to the API key from its first try: the setting is "api", or the
// person chose the API for this one reply (forced_api, sent by the "Use the API key" button).
bool starts_on_api(Choice choice, bool forced_api);

// What to do when the plan answers that it is used up.
enum class After { show_error, offer_api, switch_to_api };
After after_plan_out(Choice choice);

// The line above a reply that goes to the API key, or nothing when the reply goes to the plan. on_api_key: this reply
// goes to the API key. once_api: the person asked for the key on this reply (the "Use the API key" button). The line
// names the used-up plan only then, and never for "api", which was chosen from the start.
std::string api_reply_note(bool on_api_key, bool once_api, Choice choice, const std::string& model_label);
// The line above a reply that went to the API key after the plan said it was used up (the "switch" setting).
std::string api_switch_note(const std::string& model_label);

}  // namespace aether::plan_out
