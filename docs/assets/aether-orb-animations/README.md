# Aether orb animations (hand drawn)

The owner liked these (2026-12-18): "Keep those. Lock them in there."

The orb in Aether's header is drawn in pencil, like the reaction emojis, and changes with what Aether is doing:

| GIF | When |
|---|---|
| orb-rest.gif | Idle |
| orb-typing.gif | You are typing in the message box (three pencil ticks pop out on the right) |
| orb-brief.gif | The morning brief arrives (12 s): 24 pencil rays all round the orb pulse outwards, mostly, and a little back in; they do not circle; warm glow |
| orb-thinking.gif | Aether is thinking |
| orb-replying.gif | Aether is answering (a ripple per streamed word) |
| orb-working.gif | A long job (over 6 s with no words) or a background step: churning water, two pencil dots orbit the rim |
| orb-error.gif | Something went wrong (red) |
| orb-afk.gif | Nobody around for 5 minutes: flat dim water, slow breathing, pencil Z's float up |
| orb-vibing.gif | Music is playing: the water jumps with the beat |

Source: `web/orb.js` (states, `AetherOrb.force(name)` holds one state), `web/app.js` (`drawOrbSketch`, the outline), `web/styles.css` (`.orb-pen`, `.orb-sketch`).
Rebuild the GIFs: run `capture_frames.js` (Playwright, against `preview/aether-preview.html`), then `make_gifs.py`.
Timings to change if wanted: `AFK_MS` (5 min) and `WORKING_AFTER_MS` (6 s) at the top of `web/orb.js`.
