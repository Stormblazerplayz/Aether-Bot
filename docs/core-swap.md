# Updating without a new window: host and core

Aether is two files that sit together.

| File | What it is | How often it changes |
|---|---|---|
| `Aether.exe` | The **host**. Owns the Win32 window and WebView2. About 500 lines. | Rarely |
| `Aether.core.dll` | The **core**. The server, chats, tools, models, and the page's files. | Every update |

`src/core_api.h` is the only line between them (plain C types, no `std::string` across it, because each file has its own runtime).

## Swapping the core while the window stays

1. Put the new core in `<data>\core\` under a **new name** (a loaded file cannot be overwritten on Windows), written as `name.part` and renamed, then write the name into `<data>\core\pending.txt`. `build.ps1` does all of this when Aether is open. A core can also ask through `POST /api/core/swap {"file":"name.dll"}`.
2. The host sees it within a second. If a reply is being written it waits (at most 90 s) so the reply is not cut.
3. The host loads the new file and checks it (the right ABI, the right functions) **before stopping anything**. A bad file is refused; the reason goes to `<data>\core\swap-failed.txt` and `host-state.json` (`swapError`).
4. It stops the old core (server and every thread, joined), starts the new one on **the same port with the same session token**, and writes `active.txt`.
5. If the new core will not start, the old one is started again. The window and page never notice.
6. The page is reloaded **only if its own files changed** (`assets` in `host-state.json`). Otherwise it is not touched: the open page's requests simply succeed again, because the address and token are the same.

Old core files stay loaded until the process ends (a thread of the old core could still be leaving its code), and are deleted at the next start.

At start the host runs, in order: a core named in `pending.txt` (staged while closed), `active.txt`, then `Aether.core.dll` beside the exe.

`host-state.json` (in the data folder, while running): `pid`, `hwnd`, `core`, `build`, `assets`, `url`, `swaps`, `swapError`.

## What a page must do to feel seamless

A page-only change reloads the page (that is the only moment it is closed). It should keep what the person is typing, the scroll position and the open panes across a reload (save them to storage on `pagehide`, restore on load).

## Check it

`tests/core_swap_check.py` runs the real host (off-screen, no page, so no WebView2 is needed) with real core DLLs and checks, among others, that the window handle (read from outside the process), process id, port and token are the same before and after a swap, that a junk file and a core that refuses to start are refused and rolled back, and that a swap waits for a reply in progress. Cross-build and run it under wine:

```
sudo apt install g++-mingw-w64-x86-64-posix wine64 xvfb      # and: Xvfb :77 &  ; export DISPLAY=:77
cmake -S . -B /tmp/mgw -DCMAKE_TOOLCHAIN_FILE=tools/mingw-toolchain.cmake -DCMAKE_BUILD_TYPE=Release
# build the core three times: -DAETHER_CORE_ID=core-A, core-B, and core-F with -DAETHER_TEST_FAIL_START=ON
cmake --build /tmp/mgw --target Aether aether_hwnd_probe AetherCore
python3 tests/core_swap_check.py --exe DIR --coreA a.dll --coreB b.dll --coreF f.dll --wine --fake tests/fake_anthropic.py
```
