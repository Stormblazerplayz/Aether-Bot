# Aether

A Claude chat app for Windows that uses your own Anthropic API key. One small `.exe`,
written in C++, with a roster of bots you can shape.

![A chat with the Lightning bot](docs/chat.png)

## What it does

- **Bots.** Lightning (a builder) and plain Claude to start with. Make your own with a name,
  colour, model and instructions. Each bot keeps its own chats.
- **Chats.** Replies stream in, with Stop and Regenerate. Search, rename and delete.
- **Formatting.** Markdown, tables, and code blocks with a Copy button.
- **Images.** Attach, paste or drop up to 4 per message (PNG, JPEG, GIF, WEBP; 5 MB each,
  8000 pixels a side at most).
- **Models.** Haiku 5.5 (default), Sonnet 5.5, Opus 5.5 and Fable 5.2.

| First run | Making a bot |
|:--:|:--:|
| ![The first screen](docs/home.png) | ![The new bot window](docs/new-bot.png) |

*The pictures were taken against the test stand-in, so the reply in them is a sample.*

## Your key and your data

- Paste your key in **Settings**. It is encrypted with Windows DPAPI for your Windows account
  and is never shown again.
- Chats, bots, images and the key are kept in `%LOCALAPPDATA%\Aether`.
- Aether's own code connects to the Claude API and to its own server on `127.0.0.1`, nothing else.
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

The first runs the C++, Markdown and API tests. The second drives the real window off-screen
against the stand-in and saves pictures to `screenshots\`.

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
