# Aether

An AI helper for Windows in one small `.exe`, written in C++. It runs models on this PC with its own
engine (Tide), through Ollama, or Claude (your API key or your Claude plan). One continuous chat, a
blue dot that shows what it is doing, tools it can use, a timer to keep it working on a big job,
and ears.

![A chat with Aether](docs/chat.png)

## What it does

- **One chat.** Replies stream in, with Stop and Regenerate. Markdown, tables and code blocks with
  Copy. Attach, paste or drop images. **Save a copy** (Settings) downloads the chat as Markdown;
  **Clear chat** moves it to an archive file, nothing is deleted.
- **Models.** GGUF files on this PC run in Tide (Llama, Qwen 2, Qwen 3 and their MoE forms; other
  types are listed as "not supported yet"). Ollama's models, Claude with an API key, or Claude
  through your Claude plan. Settings sets how much memory a local model may use (8 GB by default).
- **Tools** (Settings > Tools, and step 3 of the welcome). Web search, read a web page, calculator,
  date and time, notes, a to-do list, list files and read files in its work folder are on. Write
  files and run commands change things on this PC, so they are off until you switch them on. Every
  model route uses the same switches.
- **One-shot mode** (Settings > Tools > One-shot agent). One message finishes a whole job: Aether
  writes a plan, does each step with its tools (up to 60 calls in a reply), checks the result for real
  (runs it, reads it back) and fixes what failed before it reports. New tools: **Edit files** (exact
  replace, the old copy is kept in `.aether-undo` in the work folder), **Search files**, and **Plan**.
  **Ask before it changes things** (on by default): writing, editing and running a command show a card
  with what it wants to do and Allow once / Always allow / Deny. Risky commands (git push, installs,
  deleting trees, shutdown, ...) ask every time and have no Always. Stop counts as Deny. Try the demo
  with `node tests/oneshot_demo.js` (real Aether, scripted model, screenshots in `screenshots/oneshot`).
- **Keep working.** The circle-arrow button next to the message box: give Aether a goal and a time
  (15 minutes to 8 hours, or until you stop it). It plans, uses its tools, checks and carries on,
  step after step, without waiting for you. The bar above the message box shows the countdown and
  the last step, with +30 min, No time limit and Stop. You can still type to it; it reads your
  message at its next step. If Aether is closed or crashes, it picks the work up again when it
  opens (unless the timer ran out meanwhile). It notices when steps repeat themselves, asks for a
  different approach, and stops as "stuck" after six.
- **Hearing.** The microphone button records you (or, in Settings, what this PC plays) and LFM3
  Omni, running in Ollama on this PC, writes it down; the words are sent as your message.
  **Always listening** (off by default, shown by a red Listening sign) sends whatever is said. The
  sound is kept in memory only, never saved. Needs Ollama with `ollama pull lfm3-omni`.
- **Vibe to music.** After Aether sits idle, the dot swells with the sound this PC plays.

## Your key and your data

- Paste your key in **Settings**. It is encrypted with Windows DPAPI for your Windows account
  and is never shown again.
- The chat, notes, to-dos, settings, images and the key are kept in `%LOCALAPPDATA%\Aether`. The
  work folder for the file tools is `%LOCALAPPDATA%\Aether\work` unless you pick another.
- Aether's own code connects to the Claude API, Ollama and its own server on `127.0.0.1`, and, when
  those tools are on, to the web for a search or a page (never to this PC's own network).
- API use is billed to your Anthropic account.

## Build it

You need Windows 10 or 11 (x64) with the WebView2 Runtime (already part of Windows 11),
Visual Studio 2022 Build Tools with C++, and CMake 3.24 or newer.

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

That makes `Aether.exe` in the project folder. Run it, open Settings, paste your key.

## Use your Claude plan (optional)

If the Claude Code program is installed on this PC and signed in with your Claude plan, the model
list shows your plan's models too (marked "Your Claude plan"). They need no API key. Aether starts
the official `claude` program in the background for each reply and reads its answer. Aether never
reads or stores your sign-in; Claude Code keeps it, as it does in a terminal.

- Images cannot be sent this way yet. Use a Claude API model for images.
- This is for your own use on your own PC. Anthropic's terms do not let an app hand your plan to
  other people.

## Test it

Needs Python 3 and Node.js 22 or newer. No test calls the real API or needs a key.

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1 -Test
```

```powershell
node tests/ui_probe.js
```

The first runs the ten C++ test programs, the Markdown tests and the API tests (including work mode
end to end: it starts, keeps going, stops on Stop and on the timer, resumes after a restart, stops
when stuck). The second drives the real window off-screen against the stand-in and saves pictures
to `screenshots\`. The page checks need no exe and run on any system:

```powershell
node tests/work_tools_check.js; node tests/onboarding_check.js; node tests/local_picker_check.js
```

## Command line

| Option | Meaning |
|:--|:--|
| `--data <folder>` | Keep data somewhere else (or set `AETHER_HOME`) |
| `--size 1200x800` | Window size |
| `--model <file.gguf>` | Run this GGUF file on this PC instead of Claude |
| `--stream` | With `--model`: read the weights from disk as they are needed. Only matters for a model larger than RAM; a small model runs the same either way |
| `--serve` | Only the local server, no window (used by the tests) |
| `--offscreen` | A window that is never visible (used by the tests) |

## Layout

| Folder | What is in it |
|:--|:--|
| `src/` | The app: window, local server, Claude API client, storage |
| `web/` | The screen (HTML, CSS, JavaScript), built into the exe |
| `presets/` | Lightning's instructions |
| `res/`, `tools/` | Icon and Windows resources |
| `third_party/` | Microsoft's WebView2 loader and its licence |
| `tests/` | Tests and the stand-in API |

## Licence

MIT, see [LICENSE](LICENSE). The WebView2 loader has
[its own licence](third_party/WebView2Loader.LICENSE.txt).
