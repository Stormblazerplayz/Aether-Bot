// Tests the rules for a Claude plan that is used up: the four choices, where a request starts, what happens when the
// plan runs out, and which models count as API models.
#include <cstdio>
#include <string>

#include "config.h"
#include "plan_out.h"

using namespace aether;
using namespace aether::plan_out;

static int g_checks = 0;
static int g_failed = 0;

#define CHECK(cond)                                                     \
    do {                                                                \
        ++g_checks;                                                     \
        if (!(cond)) {                                                  \
            ++g_failed;                                                 \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); \
        }                                                               \
    } while (0)

int main() {
    // The four saved texts, exactly. Anything else is not a choice, so the app refuses it.
    CHECK(parse_choice("stay") == Choice::stay);
    CHECK(parse_choice("ask") == Choice::ask);
    CHECK(parse_choice("switch") == Choice::switch_over);
    CHECK(parse_choice("api") == Choice::api_only);
    CHECK(!parse_choice(""));
    CHECK(!parse_choice("Stay"));
    CHECK(!parse_choice("API"));
    CHECK(!parse_choice("switch over"));
    CHECK(!parse_choice("plan"));

    // Each choice writes back the text it was read from, and the default is the first choice.
    CHECK(std::string(choice_text(Choice::stay)) == "stay");
    CHECK(std::string(choice_text(Choice::ask)) == "ask");
    CHECK(std::string(choice_text(Choice::switch_over)) == "switch");
    CHECK(std::string(choice_text(Choice::api_only)) == "api");
    CHECK(parse_choice(kDefaultChoice) == Choice::stay);

    // Where a plan request starts: on the plan, except for "api", or for one reply the person sent to the API key.
    CHECK(!starts_on_api(Choice::stay, false));
    CHECK(starts_on_api(Choice::stay, true));
    CHECK(!starts_on_api(Choice::ask, false));
    CHECK(starts_on_api(Choice::ask, true));
    CHECK(!starts_on_api(Choice::switch_over, false));
    CHECK(starts_on_api(Choice::switch_over, true));
    CHECK(starts_on_api(Choice::api_only, false));
    CHECK(starts_on_api(Choice::api_only, true));

    // What happens when the plan says it is used up.
    CHECK(after_plan_out(Choice::stay) == After::show_error);
    CHECK(after_plan_out(Choice::ask) == After::offer_api);
    CHECK(after_plan_out(Choice::switch_over) == After::switch_to_api);
    CHECK(after_plan_out(Choice::api_only) == After::show_error);

    // The API model: one of the four API models in config.h, and never a plan model or a model on this PC.
    CHECK(config::is_api_model(config::kDefaultApiModel));
    CHECK(std::string(config::kDefaultApiModel) == "claude-haiku-5-5");
    CHECK(config::is_api_model("claude-sonnet-5-5"));
    CHECK(config::is_api_model("claude-opus-5-5"));
    CHECK(config::is_api_model("claude-fable-5-2"));
    CHECK(!config::is_api_model("claude-plan:claude-haiku-5-5"));
    CHECK(!config::is_api_model("local:gguf:model.gguf"));
    CHECK(!config::is_api_model("claude-haiku"));
    CHECK(!config::is_api_model(""));

    // The saved values read back as the choice or the API model they name; anything else reads as the default.
    CHECK(choice_or_default("") == Choice::stay);
    CHECK(choice_or_default("ask") == Choice::ask);
    CHECK(choice_or_default("switch") == Choice::switch_over);
    CHECK(choice_or_default("api") == Choice::api_only);
    CHECK(choice_or_default("Ask") == Choice::stay);
    CHECK(choice_or_default("nonsense") == Choice::stay);
    CHECK(api_model_or_default("") == "claude-haiku-5-5");
    CHECK(api_model_or_default("claude-sonnet-5-5") == "claude-sonnet-5-5");
    CHECK(api_model_or_default("claude-opus-5-5") == "claude-opus-5-5");
    CHECK(api_model_or_default("claude-fable-5-2") == "claude-fable-5-2");
    CHECK(api_model_or_default("claude-plan:claude-opus-5-5") == "claude-haiku-5-5");
    CHECK(api_model_or_default("local:gguf:model.gguf") == "claude-haiku-5-5");
    CHECK(api_model_or_default("claude-haiku") == "claude-haiku-5-5");

    // The line above a reply on the API key. It says the plan is used up only when the person asked for the key on that
    // reply; "api" from the start gets the plain line, and a reply on the plan gets no line at all.
    CHECK(api_reply_note(false, false, Choice::stay, "Haiku 5.5").empty());
    CHECK(api_reply_note(false, true, Choice::ask, "Haiku 5.5").empty());
    CHECK(api_reply_note(true, false, Choice::api_only, "Haiku 5.5") == "This reply uses your API key with Haiku 5.5.");
    CHECK(api_reply_note(true, true, Choice::api_only, "Haiku 5.5") == "This reply uses your API key with Haiku 5.5.");
    CHECK(api_reply_note(true, true, Choice::stay, "Haiku 5.5") ==
          "This reply uses your API key with Haiku 5.5, because your Claude plan is used up.");
    CHECK(api_reply_note(true, true, Choice::ask, "Sonnet 5.5") ==
          "This reply uses your API key with Sonnet 5.5, because your Claude plan is used up.");
    CHECK(api_switch_note("Haiku 5.5") ==
          "This reply uses your API key with Haiku 5.5, because your Claude plan is used up.");

    std::printf("%d of %d checks passed\n", g_checks - g_failed, g_checks);
    std::printf(g_failed ? "PLAN OUT TESTS FAILED\n" : "PLAN OUT TESTS OK\n");
    return g_failed ? 1 : 0;
}
