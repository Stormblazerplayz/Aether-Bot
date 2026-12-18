# Computer use

Aether can look at your screen and use your mouse and keyboard, through Claude's computer-use tool.

**Off until you switch it on:** Settings, Tools, "Computer use". It asks for a yes when you switch it on, and it is not offered on the welcome screen.

## What it needs
- A Claude model: either one on your Claude plan (run by Claude Code on this PC) or one that uses your saved API key. Models that run on this PC cannot see pictures from tools. Settings says so when it would not work.
- On the plan route Aether gives Claude Code the computer as a small tool server on a secret loopback address that exists only while that reply runs (`src/computer_mcp.*`, `--mcp-config`). Same asks, Stop and 40-action limit as the API route.
- The main screen only (the one with the taskbar). Other monitors are not seen or used.

## When it asks (Settings, "when should Aether ask?")
- **Ask before every action** (default): every click, key press and look at the screen waits for your Allow.
- **Ask once per request**: you approve the whole job once. Each new message asks again.
- **Always allow**: no questions, up to 40 actions per request.
- In every mode **risky keys still ask**: closing a window (Alt+F4, Ctrl+W, Ctrl+Q), Delete, and the Windows key.
- "Allow this request" never covers a risky step.

## What you see
- A glowing frame around the screen and a small bar at the top centre: "Aether is using your computer". During a question the bar shows what it will do with Allow, Allow this task, Skip and Stop. The same question shows in the Aether window.
- If Aether's own window is in front when it starts, Aether steps aside (minimizes) so the app behind it comes forward, and it comes back when the request ends.

## Stop
The Stop button (bar or page), the chat's Stop button, or **Ctrl+Alt+Space** from any app. It lets go of the mouse and keys at once and nothing more runs until you send your next message. Ctrl+Alt+Space is only taken while Aether is in control, never while it is idle.

## What it will not do
- Click or type into Aether's own windows (it cannot change its own settings or answer its own questions).
- Run from a background step, work mode or a thread: only a reply you asked for gets the tool.
- Do more than 40 actions in one request.
- It does not know when a box is a password box. Do not let it type secrets, and keep Ask before every action on when anything private is on screen.

## How it works (for the code)
- `src/computer.*`: the gate (modes, asks, Stop, limits, argument checks, own-window fence) and the pure helpers; `src/computer_win.cpp`: the screen picture (GDI to JPEG), SendInput, the hotkey, the frame and bar.
- `Upstream::stream` offers `{"type":"computer_toolset_20260801"}` (Claude's own toolset, no beta header; Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5). A call to a member (`left_click`, `screenshot`, ...) comes back with `toolset_name: "computer"` and goes to `ToolBox::run_computer`. Results are sent with `toolset_name` and, after every acting call, a fresh JPEG of the screen (at most 1568 px on the long edge and 1.15 million pixels; coordinates are in that picture). Only the newest 3 pictures stay in the request.
- API: `GET /api/computer`, `POST /api/computer/mode|answer|stop`.
- Tests: `aether_computer_tests` (fake screen, in build.ps1), `tests/computer_panel_check.js` (page), and in the cloud only `tests/wine/run.sh` (the real Windows backend against a target window under wine and a virtual screen, plus the API loop against a stand-in API). **Never run `tests/wine` on a real desktop: it moves the mouse.**
