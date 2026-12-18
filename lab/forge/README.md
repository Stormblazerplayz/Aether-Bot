# Forge3D web app

The browser UI is the fastest way to use Forge3D as a **text-to-3D** tool: type a description, get a real mesh, orbit it, export OBJ/STL.

## Model by hand

You can also build a model yourself, with no text prompt:

1. **Add a part:** the Add buttons make a box, sphere, cylinder or torus at the origin. The new part is selected.
2. **Select a second part:** Shift+click it in the outliner or the scene. The status line says what the next click does.
3. **Combine them:** the first part you picked is the target, the second is the tool. **Subtract** cuts the tool out of the target, **Union** joins them, **Intersect** keeps only the overlap. A boolean that would leave nothing is refused, and nothing changes.
4. **Move, rotate, scale:** press **G**, **R** or **S**, then drag the handles. Or type numbers into the properties panel.
5. **Undo / redo:** Ctrl+Z undoes; Ctrl+Y or Ctrl+Shift+Z redoes.
6. **Export:** Export → OBJ or STL. The file has every part of the scene, in world positions.

The modeling tools run in the browser. The server (below) is only needed for text prompts, refinement and the C# engine's checks.

## Run it (recommended)

From the repo root, with the user-scoped .NET 9 SDK:

```powershell
.\forge.ps1 serve
```

Then open **http://127.0.0.1:5173/**

That command starts the headless engine as a local server. It:

- serves this `web/` folder
- builds models through the same path as `forge3d --text` (`POST /api/generate`)
- refuses messy / unknown prompts instead of dumping a cube

Optional: `.\forge.ps1 serve --port 8080`

## What you can do in the UI

- Type a prompt and press **Generate** (or Enter)
- Click an example (`a coffee mug`, `a lamp on a desk`, …)
- Orbit / zoom the mesh, click a part to highlight it
- Read **Fit**, **Cleanliness**, part count, and the refusal message
- **Refine** after a successful generate (`make it taller`, `add a handle`) — needs the engine
- Export **OBJ**, **STL**, or a PNG screenshot
- Fall back to the local CSG catalog if you open `index.html` without the server (amber pill: “Local catalog”)

Engine generates take about **10–30 seconds** for a catalog object (the C# modeler builds every part through the op-API and scores it). The overlay stays up until the mesh arrives.

## HTTP API (when serving)

- `GET /api/health` — `{ ok, engine }`
- `GET /api/catalog` — examples + known kinds
- `POST /api/generate` `{ "prompt": "a coffee mug", "then"?: "add a handle", "refine"?: true }`
  - Send `Accept: text/event-stream` to get live `status` events, then a `result` payload
  - Success: `{ ok: true, parts: [{ id, name, vertices, indices }], score, quality, stats }`
  - Unknown / messy: `{ ok: false, explanation, parts: [] }` — the UI shows the message and does not load garbage
- Share links: `http://127.0.0.1:5173/?q=a%20coffee%20mug` auto-generates
- History (meshes + thumbnails) persists in IndexedDB across refresh
- `?new=1` starts with an empty scene (skip restore)
- Headless Chrome check: start Chrome with `--remote-debugging-port=9222`, then `node web/e2e.mjs`

## Without the server

Open `web/index.html` via any static file server. The UI still builds catalog objects with the in-browser CSG kernel. Unknown text is refused. For the full C# catalog (hierarchical parts, composition, quality gate), use `.\forge.ps1 serve`.

## Modelling by hand (2026-11-18)

You can build a model with the tools instead of a prompt. The treasure chest in `scenes/treasure-chest.json` was made this way (177 parts, 70 tool steps by `chest/hand_chest.mjs`); open it with `?scene=treasure-chest`.

- **Create**: Box, Round box (bevelled), Sphere, Cylinder, Cone, Torus, Arch (half a cylinder, 36 steps round the curve) and Dome. Each part remembers its shape and numbers: change width, height, radius, length or bevel in **Properties** and it is rebuilt (no squashed bevels).
- **Surface** (Properties): wood (grain runs the long way), iron, gold, coin, gem, velvet, plain. The colour picker tints it. Surfaces survive undo, duplicate and mirror.
- **Place**: type position and rotation in Properties. **Shift-click** selects several parts; duplicate (Ctrl+D), mirror a copy (Ctrl+M) and array (Ctrl+L) act on all of them.
- **Array round an axis** (right-click in the Parts list): turns copies round x, y or z about a pivot. One stave becomes a barrel lid, one rivet becomes a row over an arch.
- **Boolean**: select two parts, the first changes and the second is the tool (subtract, union, intersect). Cut with a whole cylinder or overlap the parts; two faces lying exactly on the same plane can leave a sliver.
- **Scene file**: `forge3d.sceneToJson()` / `forge3d.loadSceneJson(json)`, or `?scene=<name>` to open `scenes/<name>.json`.
- **Scripting the same tools**: `forge3d.hand` (add, place, edit, surface, duplicate, mirror, array, arrayAround, bool, remove, batch). See `chest/hand_chest.mjs`.
- Checks (run from `chest/`): `node test_kit.mjs`, `node test_chest.mjs`, `node check_shapes.mjs` (every shape's volume), `node check_csg.mjs` (cuts), `node check_hand.mjs`, `node check_undo.mjs`, `node check_export.mjs`.
- Fixed on the way: the built-in Arch and Cone were not closed solids (the Arch's end caps and base faced inward, the Cone's base faced up), so any cut on them came out garbled; undo used to lose a part's material.

- **Open chest**: `?scene=treasure-chest-open` is the same chest with the lid swung open on its hinge, velvet lining, a heap of 250 coins, gems and gold bars (450 parts, 347 tool steps; `node hand_chest.mjs open` in `chest/` rebuilds it, plain `node hand_chest.mjs` rebuilds the closed one).
- **Turn round a point** (right-click a part in the Parts list, or `forge3d.hand.turn(ids, 'x', -105, [0, 0.54, -0.33])`): turns the selected parts where they stand, round a line through a point. No copies. This is how a lid is opened on its hinge.
- **Right-click keeps the selection**: right-clicking a part that is already selected no longer drops the other selected parts, so Mirror, Array and Turn from the menu act on all of them. (Found by `chest/click_hand.mjs`, which uses the real buttons, boxes and menus.)
- **Smooth shading for cut parts**: a boolean result is loose triangles, so every facet showed. Cut parts now shade by crease angle (38 degrees): curved faces smooth, cut edges sharp. Saved scene files store a cut part welded (about a third smaller) and load it back as loose triangles so the wood grain stays right.
- **Dome**: takes `segments` and `rings` (default 12 and 6, fine for a rivet); a heap uses 36 and 14.
- **OBJ export** shares corners for cut parts (fewer vertices, same surface).
- **Cleanliness gate** (`evaluateQuality`): corners at the same spot now count as one. A boolean result used to be judged by indices, so every edge looked open and "a coffee mug" (hollow cup + handle) was refused as messy offline; it now builds, as do "a mug on a table", bowl and wine glass. Still refused offline: "a vase" and "a bottle" (183 open edges in 705 triangles; not looked into).
- More checks (from `chest/`): `node click_hand.mjs` (23, the real buttons), `node check_smooth.mjs`, `node check_quality.mjs`.
