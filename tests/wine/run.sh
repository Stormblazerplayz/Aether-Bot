#!/bin/sh
# Builds and runs the real-backend test of computer use in the cloud: mingw cross build, wine, Xvfb.
# It moves a real mouse on a throwaway virtual display. NEVER run it on a person's PC.
set -e  # (a failing step stops the run)
SRC="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-/tmp/cu_wine}"
mkdir -p "$OUT"
x86_64-w64-mingw32-g++-posix -std=c++17 -O1 -municode -DUNICODE -D_UNICODE -DNOMINMAX -DWIN32_LEAN_AND_MEAN -I"$SRC/src" \
  -o "$OUT/computer_screen_test.exe" "$SRC/tests/wine/computer_screen_test.cpp" "$SRC/src/computer.cpp" "$SRC/src/computer_win.cpp" \
  "$SRC/src/pc.cpp" "$SRC/src/json.cpp" "$SRC/src/util.cpp" -static -lgdi32 -luser32 -lole32 -loleaut32 -lwindowscodecs -luuid \
  -lshell32 -ladvapi32 -lbcrypt -lcrypt32 -lws2_32 -ldwmapi -lshlwapi -lpsapi
cd "$OUT"
rm -f hotkey_ready
xvfb-run -a -s "-screen 0 1280x800x24" sh -c '
  ( for i in $(seq 1 200); do if [ -f "$0/hotkey_ready" ]; then sleep 1; xdotool keydown Control_L sleep 0.2 keydown Alt_L sleep 0.2 key space sleep 0.2 keyup Alt_L keyup Control_L; echo xdotool_done; break; fi; sleep 1; done ) &
  env -u TMPDIR -u TEMP -u TMP CU_DEBUG=1 WINEPREFIX="$0/prefix" WINEDEBUG=-all timeout 240 /usr/lib/wine/wine64 computer_screen_test.exe "Z:$0"
' "$OUT"

# The Claude API loop against a stand-in API (no screen involved).
OUT2="$OUT/upstream"
mkdir -p "$OUT2"; rm -f "$OUT2/requests.jsonl" "$OUT2/stop"
x86_64-w64-mingw32-g++-posix -std=c++17 -O1 -municode -DUNICODE -D_UNICODE -DNOMINMAX -DWIN32_LEAN_AND_MEAN -I"$SRC/src" \
  -o "$OUT2/upstream_computer_test.exe" "$SRC/tests/wine/upstream_computer_test.cpp" "$SRC/src/upstream.cpp" "$SRC/src/computer.cpp" \
  "$SRC/src/tools.cpp" "$SRC/src/tools_win.cpp" "$SRC/src/search.cpp" "$SRC/src/json.cpp" "$SRC/src/util.cpp" \
  -static -lwinhttp -lws2_32 -lbcrypt -lcrypt32 -lole32 -luuid -lshell32 -ladvapi32
python3 "$SRC/tests/wine/fake_computer_api.py" 18999 "$OUT2" &
sleep 1
(cd "$OUT2" && env -u TMPDIR -u TEMP -u TMP WINEPREFIX="$OUT/prefix" WINEDEBUG=-all timeout 120 /usr/lib/wine/wine64 upstream_computer_test.exe 18999)
touch "$OUT2/stop"
python3 "$SRC/tests/wine/check_upstream_requests.py" "$OUT2"

# Aether's own PC: the backend against a pretend orbitvm (a named pipe, a shared screen and a log of the input it was told to send).
OUT3="$OUT/orbit"
mkdir -p "$OUT3"
x86_64-w64-mingw32-g++-posix -std=c++17 -O1 -DUNICODE -D_UNICODE -DNOMINMAX -DWIN32_LEAN_AND_MEAN -I"$SRC/src" \
  -o "$OUT3/orbit_pc_test.exe" "$SRC/tests/wine/orbit_pc_test.cpp" "$SRC/src/orbit_pc.cpp" "$SRC/src/orbit_pc_win.cpp" "$SRC/src/pc.cpp" \
  "$SRC/src/json.cpp" "$SRC/src/util.cpp" -static -lole32 -loleaut32 -lwindowscodecs -luuid -lshell32 -ladvapi32 -lgdi32 -luser32 \
  -lbcrypt -lcrypt32 -lws2_32 -lshlwapi -lpsapi -ldwmapi
(cd "$OUT3" && env -u TMPDIR -u TEMP -u TMP WINEPREFIX="$OUT/prefix" WINEDEBUG=-all timeout 200 /usr/lib/wine/wine64 orbit_pc_test.exe)
