// Aether's own PC: a small virtual computer (Starx Lite, run by Storm's orbitvm) that only Aether uses. The computer
// tool can aim at it instead of the person's real screen, so Aether can look, click, type, browse and run commands
// without touching the real mouse, keyboard or windows.
//
//  - The machine is its own: name "aether", its own data disk, its own Firefox profile. Orbit's and Squall's machines
//    are never touched. The config is written once to <OrbitPC>\aetherpc.json (never over an existing file).
//  - It starts on the first action (a hidden process, no window) and is stopped gracefully when idle or when Aether
//    closes. It never starts while one of Storm's games runs.
//  - Aether talks to orbitvm on the named pipe \\.\pipe\orbitpc-aether (JSON lines) and reads the picture straight from
//    orbitvm's shared screen, so the pictures are as fast as the real screen's.
//
// The pure helpers are in the open so the tests can pin them down with exact numbers.
#pragma once

#include <filesystem>
#include <memory>
#include <string>
#include <vector>

#include "computer.h"
#include "json.h"

namespace aether {

// ---- pure helpers

// A Windows virtual key as orbitvm's key name ("ctrl", "Return", "F5", "a"); empty for a key it has none for.
std::string orbit_key_name(unsigned short vk);
// Keys as one combo for orbitvm, "ctrl+shift+t". False with error set when a key has no name there.
bool orbit_combo(const std::vector<unsigned short>& vks, std::string& combo, std::string& error);
// True when every character can be typed on the machine's US keyboard (printable ASCII, newline, tab). Anything else
// goes through the clipboard.
bool orbit_typable(const std::string& utf8);
// The region x0,y0,x1,y1 of a BGRX picture (4 bytes a pixel, `stride` bytes a row) scaled to ow x oh as 24-bit BGR with
// rows padded to 4 bytes, top row first (what pc_encode_jpeg wants). Each output pixel is the average of the source
// pixels it covers. False when the region or size does not fit the picture.
bool orbit_scale_bgrx(const unsigned char* src, int src_w, int src_h, int stride, int x0, int y0, int x1, int y1, int ow, int oh,
                      std::vector<unsigned char>& bgr);
// The first of Storm's games among these process names (any case, with or without ".exe"); empty when none runs.
std::string orbit_running_game(const std::vector<std::string>& process_names);
// The machine's config (name, RAM, disks relative to the OrbitPC folder), as orbitvm reads it.
Json orbit_pc_config(const std::string& name);

// ---- the machine

struct OrbitPcSettings {
    std::filesystem::path root;    // the OrbitPC folder (holds out\orbitvm.dll, guest\, machine\)
    std::filesystem::path dotnet;  // dotnet.exe
    std::string name = "aether";   // pipe, shared screen and config names
    std::string launch_args;       // tests only: replaces `<dll> run --config <cfg>` with these arguments
    int boot_timeout_s = 90;
    int idle_stop_s = 600;         // Aether stops a machine it started after this long without an action
    bool check_games = true;
};

// Finds the OrbitPC folder and dotnet on this PC (a folder named in <data_dir>\aether-pc.json {"root": "..."} wins).
// root is empty when there is none.
OrbitPcSettings orbit_pc_find(const std::filesystem::path& data_dir);

// The routing backend: the person's real screen (`desk`) and Aether's own PC (`pc`). target "aether" or "desktop".
std::unique_ptr<CuBackend> make_routed_backend(std::unique_ptr<CuBackend> desk, std::unique_ptr<CuBackend> pc,
                                               const std::string& target);

// Aether's PC as a backend (Windows only; elsewhere nullptr).
std::unique_ptr<CuBackend> make_orbit_backend(const OrbitPcSettings& settings);

}  // namespace aether
