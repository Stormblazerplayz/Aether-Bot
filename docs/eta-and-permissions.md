# ETA on work replies, and what Aether may do on its own

Two switches in Settings:

| Switch | Saved as | Default | Effect |
|---|---|---|---|
| End work replies with an ETA in Eastern time (EST) | `etaOnWork` in `settings.json` | On | Replies about work end with an ETA line |
| Ask me first before everything Aether does on its own (stricter) | `askFirst` in `settings.json` | Off | Every action waits for a yes |

Both are changed with `POST /api/settings`. Anything other than a JSON true or false is refused with status 400 and the message "Turn that setting on or off."

## ETA line

When `etaOnWork` is on, every turn gets the rule from `eta::rule_text()` (`src/eta.cpp`, added in `src/turn.cpp`). The model ends a reply about work with `ETA: <time> EST`, or with `ETA: done at <time> EST` when the work is finished. Answers without work get no ETA line.

The model does not always follow the rule, so `ensure_eta` (`src/eta.cpp`, called after each reply in `src/turn.cpp`) adds a line when the reply has none:

| Work in the reply | Line added |
|---|---|
| No tool ran | Nothing |
| Tools ran, and the reply says the work is done | `ETA: done at 7:40 PM EST` |
| Tools ran, and the work is still going | `ETA: 7:40 PM EST (estimate)`, 30 minutes from now |

A reply that already has an ETA line is left alone.

Times are always UTC minus five hours on a 12-hour clock. Daylight time is not applied, so during US daylight time the times read one hour behind the local clock.

## Permissions

Defaults for thread actions (`thread_default` in `src/permissions.cpp`):

| Action | Default | Undo in the log |
|---|---|---|
| Start a thread (`create`) | Do it | Moves the thread to the archive |
| Switch a thread's model (`model`) | Do it | Sets the old model back |
| Message a thread quietly (`message`) | Do it | Removes the message |
| Delete a thread (`delete`) | Ask me first | Restores the thread from the archive |

Deleting moves the thread into the archive, so nothing is lost.

Connector tools (`connector_default` in `src/permissions.cpp`):

- A tool marked read-only (`readOnlyHint`) runs on its own.
- A tool marked not destructive (`destructiveHint: false`) runs on its own.
- Every other connector tool asks first. A tool with no hint counts as destructive, as MCP defines it.

A saved choice for a tool or action wins over these defaults, unless the stricter setting is on.

The stricter setting (`askFirst`):

- Every action asks, including the actions that default to "Do it" and the connector tools that would otherwise run on their own.
- The permission lists show a lock and a note.
- Saved choices stay in the file, but they are not used while the setting is on.
- When the person approves one waiting action, it runs once and the setting stays on (`agent::resolve`).

Built-in tools that change something on the PC (`risky` in `src/tools.h`) stay off until the person switches each one on once. After that they run without a question for each call, except one case: `run_command` asks before a command that installs software or changes a security setting.

- `command_needs_yes` (`src/permissions.cpp`) reads the command text and finds phrases such as `pip install`, `winget install`, `msiexec`, `Set-MpPreference`, `netsh advfirewall`, `Set-ExecutionPolicy`, `net user`, `sc stop`, `reg add`, `schtasks /create` or `icacls ... /grant`. A plain listing such as `winget list` or `sc query` runs on its own.
- `command_refusal` answers instead of running such a command. The model is told to ask the person in chat, and to run the command again with `confirmed` set to true only after they say yes. The rule is in `presets/lightning.txt`.
- This is a check the model follows, not a question the window shows. A model that ignores the rule can set `confirmed` itself. A window button for each approval is the next step.

## What Aether did on its own

- The log keeps the last 50 steps (`kMaxActivity`). It is saved in `agent.json`, so it survives a restart.
- The window shows the newest 20 (`renderLog` in `web/app.js`).
- Each step can be undone once with its Undo button, as in the table above.
- When a step cannot be undone, Undo says why and changes nothing: "That action is not in the log any more.", "That action was already undone.", "That action cannot be taken back.", "That thread is no longer there.", "That thread is no longer in the archive.", or "That message is no longer in the thread."

Open the log with the **What Aether did** button in the Tasks panel header. On windows 1000 px wide or wider, the Threads button only opens the Tasks panel (that was already the behavior), so this button is the way in. Narrower windows open the Threads window from the Threads button.

## Tests

| Suite | Checks | Result |
|---|---|---|
| `tests/cpp/test_eta.cpp` | 33 | `ETA TESTS OK` |
| `tests/cpp/test_permissions.cpp` | 63 | `PERMISSIONS TESTS OK` |
| `tests/cpp/test_agent.cpp` | 131 | 0 failed |
| `tests/agent_check.js` (real page, Playwright) | 24 | `AGENT PAGE OK` |

Deliberate breaks, each made on a copy of the source. Every break failed the suite it targets:

| Break | Result |
|---|---|
| EST offset set to UTC-4 instead of UTC-5 | `ETA TESTS FAILED` |
| `ensure_eta` adds no line | `ETA TESTS FAILED` |
| `delete` allowed without asking | `PERMISSIONS TESTS FAILED` |
| `command_needs_yes` never matches | `PERMISSIONS TESTS FAILED` (27 checks fail) |
| Word boundary removed from the phrase match | 1 check fails (`xpip install x`) |
| `confirmed` ignored by `command_refusal` | 1 check fails |
| Activity cap raised from 50 to 51 | 1 check fails |
| Page shows the log oldest first | `AGENT PAGE FAILED (4 of 18)` |
| Page clock set to UTC-4 instead of UTC-5 | `AGENT PAGE FAILED (1 of 24)` |

Run the C++ suites with strict warnings:

```
g++ -std=c++17 -Wall -Wextra -Werror -pedantic -Isrc tests/cpp/test_eta.cpp src/eta.cpp -o test_eta && ./test_eta
g++ -std=c++17 -Wall -Wextra -Werror -pedantic -Isrc tests/cpp/test_permissions.cpp src/permissions.cpp -o test_permissions && ./test_permissions
g++ -std=c++17 -Wall -Wextra -Werror -pedantic -Isrc tests/cpp/test_agent.cpp src/agent.cpp src/permissions.cpp src/json.cpp src/util.cpp -o test_agent && ./test_agent
```

The page check starts Chrome from `CHROME_PATH`, or from `/usr/bin/google-chrome` when that file exists. Set `AETHER_WEB` to test another copy of `web/`:

```
NODE_PATH=<folder that holds playwright> node tests/agent_check.js
```

## Known gaps

- The Windows build is not linked or run here. The changed Windows-linked files pass `x86_64-w64-mingw32-g++ -fsyntax-only`.
- The `run_command` check in `src/tools.cpp` is not run here, because `test_tools` needs the Windows core. Its logic is in `command_refusal`, which the permission suite runs.
- Claude plan models run commands with Claude Code's own Bash tool (`run_command` maps to `Bash` in `src/claude_plan.cpp`). The yes check does not see those commands, so an install from a Claude plan model still runs without a question. Closing it means routing those commands through Aether, which changes the shell they run in, or using Claude Code's own permission rules, which were not tested here.
- Real connector annotations and real Claude CLI tool notes are not tested end to end. The tests use fixtures.
- A reply that ran no tools gets no ETA line, even when it describes work.
- Built-in risky tools have no per-call question once switched on (see Permissions).
