// Quick window tools for the voice call: open an app, close it, resize it, minimize it, and look at the screen.
//
// Every action is small and undoable by the person: closing only asks the window to close (the app can still ask to
// save), nothing is typed or clicked inside another app, and Aether's own window is never touched. The pure helpers
// are in the open so the tests can pin them down with exact numbers.
#pragma once

#include <string>
#include <vector>

namespace aether {

struct PcRect {
    long left = 0, top = 0, right = 0, bottom = 0;
    long width() const { return right - left; }
    long height() const { return bottom - top; }
};

struct PcResult {
    bool ok = false;
    std::string text;        // what to tell the model (and the person)
    std::string image;       // bytes of a screenshot (JPEG) for "look"
    std::string image_kind;  // "jpeg" when image is set
};

// An app name the model gave: letters, digits, spaces, dots, dashes and underscores only, 1 to 40 long. No paths,
// no URLs, no switches.
bool pc_safe_app_name(const std::string& name);

// "calculator" -> "calc", "paint" -> "mspaint" ...; the same text when there is no alias. Lower case in, lower case out.
std::string pc_app_alias(const std::string& lowered_name);

// Where a window goes inside a monitor's work area: left, right, top, bottom, center, or "800x600" (centered, and
// never bigger than the work area). False for anything else.
bool pc_snap_rect(const PcRect& work, const std::string& preset, PcRect& out);

// A 24-bit BGR picture (rows padded to 4 bytes, top row first) as JPEG bytes; empty if the encoder failed (failed_step
// says which step).
std::string pc_encode_jpeg(const unsigned char* bgr, int width, int height, int* failed_step = nullptr);

// Runs one action: list, open, close, minimize, maximize, restore, resize, look.
PcResult pc_run(const std::string& action, const std::string& name, const std::string& arg);

}  // namespace aether
