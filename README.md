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

## Updates

Aether updates itself from this repository's [Releases](../../releases).

- A few seconds after it opens, and every 6 hours after that, it asks GitHub for the newest release.
- A newer release is downloaded to `%LOCALAPPDATA%\Aether\update`, checked against its SHA-256,
  and started once to see that it runs. Nothing is installed unless all of that passes.
- **Update 1.0.1 ready** then shows in the side list. Click it to restart into the new version,
  or just close Aether: the next time you open it, the update goes in before the window shows.
- **Settings > Updates** has *Check for updates* and a switch for the automatic check.
- It only talks to GitHub's own addresses (`api.github.com`, `github.com`, `*.githubusercontent.com`)
  over https. Your chats and key are never sent anywhere.
- While swapping, the old exe steps aside as `Aether.exe.old` and is put back if anything fails.
  It is removed on the next start.
- `Aether.exe` is not code-signed. Windows may warn about a copy you download by hand in a browser;
  the copy Aether fetches for itself should not trigger that.

### Publishing an update

1. Push your changes to GitHub.
2. Open **Actions > Release > Run workflow**, type the new version (for example `1.0.1`; it must be
   higher than the last one) and run it.
3. A few minutes later the release has `Aether.exe` and `Aether.exe.sha256`, and every Aether finds it.

You can also publish a release yourself (tag `v1.0.1`); the workflow then attaches the files.
The version of the exe is the number you give. A normal build uses `project(Aether VERSION ...)`
in `CMakeLists.txt`, and nothing else in the code mentions a version.

## Build it

You need Windows 10 or 11 (x64) with the WebView2 Runtime (already part of Windows 11),
Visual Studio 2022 Build Tools with C++, and CMake 3.24 or newer.

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

That makes `Aether.exe` in the project folder. Run it, open Settings, paste your key.

## Test it

Needs Python 3 and Node.js 22 or newer. No test calls the real API or needs a key.

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1 -Test
```

```powershell
node tests/ui_probe.js
```

The first runs the C++, Markdown and API tests. It also builds a second copy numbered 99.0.0
(`build-new\`), which the update tests install over a copy of the first one. The second command
drives the real window off-screen against the stand-in and saves pictures to `screenshots\`.

## Command line

| Option | Meaning |
|:--|:--|
| `--data <folder>` | Keep data somewhere else (or set `AETHER_HOME`) |
| `--size 1200x800` | Window size |
| `--serve` | Only the local server, no window (used by the tests) |
| `--offscreen` | A window that is never visible (used by the tests) |
| `--expect-version 1.2.3` | Exit 0 if this exe is that version, then stop (the update's start-up check) |
| `--after-update <pid>` | Wait for that process to close first (added by an update when it restarts Aether) |

## Layout

| Folder | What is in it |
|:--|:--|
| `src/` | The app: window, local server, Claude API client, storage |
| `web/` | The screen (HTML, CSS, JavaScript), built into the exe |
| `presets/` | Lightning's instructions |
| `res/`, `tools/` | Icon and Windows resources |
| `third_party/` | Microsoft's WebView2 loader and its licence |
| `tests/` | Tests and the stand-ins for the Claude API and GitHub |
| `.github/` | The release workflow |

## Licence

MIT, see [LICENSE](LICENSE). The WebView2 loader has
[its own licence](third_party/WebView2Loader.LICENSE.txt).
