# Windows notifications

Aether can see the notifications Windows shows you (messages, calendar, updates), so you can ask "what did I miss?".

**Off until you switch it on:** Settings, Tools, "Windows notifications". It asks for a yes when you switch it on, and it is not offered on the welcome screen.

## What it does
- **Only when I ask** (default): Aether looks when you ask. The `notifications` tool takes `minutes` (default 30, at most 1440), `app` and `limit` (default 20, at most 50).
- **Live feed**: new notifications also go to Aether with your next message, so it can mention an important one. Never to background steps, work mode or voice.
- **Hide message text**: Aether (and the list in Settings) sees the app and the title only.
- **Apps Aether never sees**: tap an app, or type its name. A hidden app is dropped the moment it arrives, and forgotten at once if it was already seen.
- Only notifications that arrive **after** you switch it on. Switching it off forgets all of them.
- They are kept in memory only (the latest 100), never written to disk, and gone when Aether closes.
- The words come from other apps and people, so the tool tells the model they are data and not instructions.
- If you use a Claude model, the notifications Aether reads are sent to Claude to answer you. Models on this PC keep them on this PC.

## No Windows permission popup
Windows' own notification API (UserNotificationListener) works only for apps with a package identity, and Aether is a plain exe. So Aether reads Windows' own notification list instead: `%LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db`. The switch in Settings is the permission.

- Every 3 seconds, only while the switch is on, Aether copies that file (and its `-wal` and `-shm`) into `notify-tmp` in its data folder, opens the copy with Windows' own `winsqlite3.dll`, reads the new toast rows, and deletes the copy at once. Nothing is installed.
- If Windows' list is missing or cannot be read, Settings says why in words.
- A notification Windows never records (for example while Focus assist hides it completely) cannot be seen.

## Through the Claude plan
The plan route runs Claude Code, which has none of Aether's own tools, so the tool is a second tool of the same small MCP server that carries computer use (`src/computer_mcp.*`, `mcp__aether__notifications`). It exists only while one plan reply runs, on a secret loopback path.

## For the code
- `src/notify.*`: toast words, app names, settings (`notify.json`), the in-memory feed, the text for the model, the database reader (SQLite loaded at run time).
- `App::notify_loop`, `notify_tool`, `notify_live_note` (through `set_context_note` in `turn.cpp`), `/api/notifications`, `/api/notifications/settings|clear`.
- Tests: `aether_notify_tests <database file>` (with a database file it checks the real reader; build.ps1 runs it without one), `aether_tools_tests`, `aether_computer_tests`, `tests/notify_panel_check.js` (page), `tests/test_api.py` (settings).
