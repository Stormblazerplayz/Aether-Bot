# When the Claude plan runs out

A reply can run on a Claude plan through Claude Code on this PC. When the plan is used up, Settings decides what Aether does next. The default is to stay on the plan, so nothing is billed unless a choice that uses the API key is picked.

## The four choices

Settings > "When the Claude plan runs out". Saved in `settings.json` as `whenPlanRunsOut`.

| Choice | Saved as | What happens when the plan is used up | Billed to the API key |
|---|---|---|---|
| Stay on the plan and be limited (default) | `stay` | The reply says the plan is used up. | Never |
| Ask me first, each time | `ask` | The reply shows the used-up message and a button, "Use the API key for this reply". | Only when the button is pressed |
| Switch to my API key automatically | `switch` | The same question goes to the API key at once, if no text has come yet. The reply starts with a line saying so. | For that reply |
| Use only my API key, from the start | `api` | Every Claude plan model reply goes to the API key. Each reply starts with a line naming the API model. | Every reply |

The API model is set under "API model" and saved as `apiModel`. The four choices are `claude-haiku-5-5` (the default, Haiku 5.5), `claude-sonnet-5-5`, `claude-opus-5-5` and `claude-fable-5-2`.

A saved value that is missing or unknown reads as the default (`stay`, Haiku 5.5). The settings save refuses any other value with a message.

## Rules that protect the API key

- A rate limit never switches to the API key. It is a short wait.
- With `switch`, the key takes over only before any text has streamed. Once text is on screen, the used-up message shows, as it does with `stay`.
- With `ask` and `switch`, the saved key is read on each plan reply, so it is ready if the plan runs out. It is sent only when a reply uses it.
- A used-up plan is recognised from the error text by phrase. See "Not verified".

## What the person sees

- An amber line above an API-key reply: "This reply uses your API key with Haiku 5.5." After a used-up plan it ends with ", because your Claude plan is used up."
- A red box titled "Claude plan used up" with the plan's message.
- With `ask`, a "Use the API key for this reply" button on the newest used-up reply. Pressing it sends that one question with the key. An older used-up reply loses its button.
- A rate limit shows its own title, "Rate limit", and no button.

## Where it lives

| File | What it does |
|---|---|
| `src/plan_out.h`, `src/plan_out.cpp` | The rules as pure functions (no files, no network) |
| `src/turn.h`, `src/turn.cpp` | Routing a reply, the fallback to the key, the notes |
| `src/claude_plan.cpp` | Which error text counts as a used-up plan |
| `src/app.cpp` | Reads and saves the two settings, with checks |
| `src/config.h` | `kDefaultApiModel` and `is_api_model` |
| `src/messages.h`, `src/messages.cpp` | `saved_text` reads a text setting |
| `web/index.html`, `web/app.js`, `web/styles.css` | The Settings section, the notes, the used-up box and its button |
| `tests/cpp/test_plan_out.cpp` | 55 checks on the rules |
| `tests/cpp/test_claude_plan.cpp` | 102 checks, including the used-up text |
| `tests/plan_out_check.js` | 20 page checks (Node and Playwright) |
| `CMakeLists.txt`, `build.ps1` | The `aether_plan_out_tests` target and its place in the test list |

## How to test

On Linux, from the repository root. Each line can be copied as it is:

```
g++ -std=c++17 -Wall -Wextra -Werror -pedantic -Isrc tests/cpp/test_plan_out.cpp src/plan_out.cpp -o /tmp/plan_out_tests && /tmp/plan_out_tests
g++ -std=c++17 -Wall -Wextra -Werror -pedantic -Isrc tests/cpp/test_claude_plan.cpp src/claude_plan.cpp src/json.cpp src/util.cpp -o /tmp/claude_plan_tests && /tmp/claude_plan_tests
x86_64-w64-mingw32-g++ -std=c++17 -Wall -Wextra -Isrc -fsyntax-only src/turn.cpp
node --check web/app.js
node tests/plan_out_check.js --shots /tmp/plan-shots
```

The mingw line needs the mingw-w64 compiler. The page test needs Node, the `playwright` package and a Chromium browser. Its pictures go to the folder after `--shots`, not into the repository; the default folder, `screenshots/`, is ignored by git.

On Windows, `powershell -ExecutionPolicy Bypass -File build.ps1 -Test` runs every C++ suite, including `aether_plan_out_tests`. Building on the PC copies the new core into the open Aether window, so run it only when the owner says go.

## Not verified

- The Windows build and the Windows test programs have not run. `src/turn.cpp` and `src/app.cpp` were checked by a mingw syntax check and by reading only.
- The fallback to the key has not run end to end against a real plan limit or the real API.
- The used-up phrases are a guess. The exact Claude Code text for a used-up plan has not been captured yet.

## Decisions

- The default is `stay`, so nothing is billed unless the owner picks a choice that uses the key.
- A reply that uses the key says so above the reply, including in the `api` choice, so the model that answered is never silent.
- The chat keeps its own model. Using the key does not change the chat's model.
