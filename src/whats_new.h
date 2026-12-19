// What changed in each Aether build, as plain facts. The "whats_new" tool hands this to the model, which then
// explains it in its own words (never a fixed message). Add a new entry at the TOP for every build that is
// installed, and raise kBuild to match. Keep each entry to plain, true statements about what the person sees.
#pragma once

namespace aether::whats_new {

// The id of this build. The page compares it with the last build it saw to notice an update.
inline constexpr const char* kBuild = "2026-12-18";

inline constexpr const char* kChanges =
    "BUILD 2026-12-18\n"
    "- Sticky-note update screen: the orb is drawn by hand in pencil, the progress line wobbles as it fills, and a taped sticky note lists what is new.\n"
    "- Highlights: Aether can highlight the key part of a reply in yellow, green, red, blue, purple or orange, with a tint and an underline that read in every theme. It uses it sparingly.\n"
    "- Slimmer header: the top bar is about 54 px tall instead of 88 in a wide window (smaller orb, Auto model beside the model picker).\n"
    "- Scribble halo calls: voice calls now show a hand-drawn orb with pencil lines that move with the voice, Aether's words curved under it, and doodled mute and end buttons. The other looks (Classic, Slim, Underline, Ticket) are still in Settings > Call bar.\n"
    "- Call bar looks: Settings > Call bar lets you pick Classic, Slim, Underline or Ticket, each shown as a small live copy.\n"
    "- Autocorrect in the send bar: common typos are fixed as you type a space or punctuation. Backspace or Ctrl+Z right after a fix takes it back. Code, links, paths and app names are left alone. A Settings switch turns it off.\n"
    "- See more: long messages you send fold with a See more button and a fade at the bottom.\n"
    "- Pick my look: onboarding has a page (theme and orb), and Aether searches your notes folders for how you like to work (Setting Up Your Aether) before its first hello.\n"
    "- Same-window updates: Aether is now a small window program plus a swappable core. A new core is swapped in while the window stays open, and the page keeps its place. A reply in progress is finished first. If a new core cannot start, the old one keeps running.\n"
    "- Plan limits window: a bar at the top predicts when you run out, for 5 hours and for 7 days, from the pace so far. Blue means you will not run out before the reset, yellow means close, red means you run out first.\n"
    "- Orb animations: it has its own motion when you are typing (three ticks on the right), when Aether is working "
    "on something (pencil dots circling), when you are away for five minutes (slow, dim, floating Zs), and when the "
    "morning brief arrives (rays pulsing out and in all around).\n"
    "- Windows notifications: Aether can pop up a Windows notification when you asked to be told something or a job "
    "finishes. It is a tool you can switch off in Settings.\n"
    "- Hey Aether works while the window is minimized, and there is a Settings switch for it.\n"
    "- When Aether finishes a reply while you are in another window, the top bezel pulses and the title shows a dot.\n"
    "- Morning brief: you can now choose the days of the week it is written, as well as the time. No days picked "
    "means no brief.\n"
    "- Your chat is kept across updates: the chat is backed up on every start, Aether keeps the same local port so "
    "the window remembers you, and a real chat is never cleared as if it were a first run. Before this, some "
    "launches wiped the chat.\n"
    "- Aether reaches out first again with its hello when the chat is empty.\n"
    "- A thank-you like 'ok thanks' now gets a short answer or a reaction instead of silence.\n"
    "- The streaming cursor is a thin blinking line instead of a block.\n"
    "- Sound search pages through results with an offset and reports the real total.\n"
    "- Claude plan models and Coreshell notes are listed and ready; the 7-day limit follows the reset Claude reports.\n"
    "- Also in this build: the model library (every 3D model Aether makes is saved and searchable) and a computer tool "
    "(off until you switch it on).\n"
    "\n"
    "BUILD 2026-12-17\n"
    "- Pins: click any picture to comment on one spot; Aether can send sounds, videos, GIFs and files inline.\n"
    "- Sound library with search, plus the bundled Brawl Bots and Aether sounds, and a scrolling sound you can pick.\n"
    "- Connectors: Aether can use MCP servers, and Coreshell notes are built in.\n"
    "- Your own instructions box in Settings, and a pin size slider.\n"
    "- The Threads board: Aether can run background threads, ask permission before deleting, and gives a morning brief.\n"
    "- A new welcome screen, a pill sidebar and cleaner model names.\n";

}  // namespace aether::whats_new
