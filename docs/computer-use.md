# Computer use

Aether can use a computer through Claude's computer-use tool: by default **its own small PC** (a hidden virtual machine running Starx, only Aether uses it), or your real screen if you pick that.

## Aether's own PC
- A virtual computer made by Storm's Orbit PC project: `orbitvm` runs Starx Lite (Firefox, a terminal, a file manager) at 1280 x 800. It has its own name (`aether`), its own data disk (`OrbitPC\machine\aether-data.img`, 40 GB, sparse) and its own Firefox profile. Orbit's and Squall's machines are never touched. Nothing on it can reach your files, your mouse or your windows.
- **Where it lives:** `OrbitPC\aetherpc.json` is written once, on first use (never over an existing file). Aether finds the OrbitPC folder at `Documents\Projects\OrbitPC`; a different place goes in `<Aether data>\aether-pc.json` as `{"root": "...", "idle_stop_s": 600}`.
- **Starts by itself, hidden**, on the first action of a computer-use request (a few seconds), and Aether stops it gracefully after 10 minutes without an action and when Aether closes. A machine that was already running is used and left running. It **never starts while one of Storm's games runs** (the same list orbitvm uses: Euro Truck Simulator 2, Roblox, Minecraft, ...); the model is told why.
- **Settings, Tools, Computer use:** pick Aether's own PC or My real screen; the status line shows whether the PC is off or on; **Watch it** opens the Starx window (`OrbitPC\starxwin\StarxView.exe aether`) so you can see or take over; **Turn it off** shuts it down. Each place keeps its own "when to ask" choice. On Aether's PC the default is "Always allow" and no key is risky, because nothing real can break there. Questions show in the Aether window (no bar on your real screen).
- **Firefox's Terms of Use** page appears on the first Firefox start of a new machine. You accept it once (Watch it, click Continue); Aether never does.
- **What it cannot do yet:** hold a key while clicking, dragging or scrolling; hold a key for more than a second; keys outside letters, digits, F1 to F12, arrows and the usual punctuation. Text with characters the keyboard lacks (accents, emoji) goes in through the clipboard.
- **How it works:** `src/orbit_pc.*` (pure helpers, the routing backend) and `src/orbit_pc_win.cpp` (the link): a JSON line on the pipe `\\.\pipe\orbitpc-aether` per request, the picture read straight from orbitvm's shared screen (`Local\orbitpc-aether-screen`, BGRX), `screen.wait` before each picture so it is never half drawn, `input.*` for the mouse and keys, `clipboard.set` for odd text, `power.stop` to shut down.
- **Tests:** `aether_computer_tests` (the helpers, the routing and the gate with a stand-in PC), `tests/wine/orbit_pc_test.cpp` (cloud: the real backend against a pretend orbitvm: start, pictures with known colours, every input as orbitvm is told it, stop, idle stop, a game running, a machine that dies or never comes up), and `tests/computer_panel_check.js` (the Settings page).

## Real screen (the other choice)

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
