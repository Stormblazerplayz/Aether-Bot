# Aether Preview Lab

Try a new Aether feature as a small web page first, change it in seconds, and only then build it into the app.

**Open it:** the flask button in Aether's side rail, or `Ctrl+Shift+L`. It shows only when a `lab` folder sits next to
`Aether.exe` (or in `AETHER_LAB`, or in the data folder). It reads the files from disk on every request, so
**saving a file reloads the preview by itself**. No build, no restart.

## Add a preview

Make a folder `lab/previews/<name>/` with:

| File | What it is |
| --- | --- |
| `preview.json` | `{ "title": "...", "about": "one line" }` |
| `preview.js` | a module; builds the preview inside `Lab.stage` |
| `preview.css` | optional styles |

It shows up in the list while the Lab is open. A mistake shows in the top bar and the Lab keeps working.

## What a preview can use (`Lab`)

- `Lab.stage`: the element to build in. `Lab.el(tag, className, text)`: a tiny element helper.
- `Lab.sound('typing1')`: one of Aether's own sounds (`AetherLib.sfxNames`).
- `Lab.soundDef({ peak, notes: [[start, pitch or [from,to], length, loudness, brightness, fade]] })`: try a new sound.
- `await Lab.three()`: Forge 3D's three.js. `await Lab.forge()`: Forge 3D's modelling code (primitives, booleans).
- Aether's colours are CSS variables in `frame.css` (`--aqua`, `--blue`, `--green` ...).

## Forge 3D

The **Forge 3D** entry in the Lab is Storm's text-to-3D modeler (copied from `Documents\Projects\Forge3D\web`, offline
catalog only; the C# server parts are not part of Aether). Make a 3D part there, export it, use it in a preview.

## Model library

Every model Forge 3D makes is saved by itself to Aether's model library (the **Library** button in Forge, or the *Model
library* preview). Files live in `<Aether data folder>\models\<id>.meta.json` (the card) and `<id>.model.json` (the mesh), so
they survive restarts. The same model made twice is one entry. Search by name, prompt words or tag; rename, tag, favourite,
download as OBJ, back up and restore, or open it back in Forge 3D.

Reuse it in any preview:

```js
const Lib = await Lab.library();
const { model } = await Lib.use(id);          // counts one use
const group = Lib.toThree(await Lab.three(), model);
```

Routes (same-origin only; writes need the page's `Origin` and an `X-Aether-Lab: 1` header): `GET /lab/_models`,
`GET /lab/_models/<id>`, `PUT /lab/_models/<id>` `{meta, model}`, `DELETE /lab/_models/<id>`. Test: `node tests/model_library_check.js`.

## Safety

The Lab serves only plain web files (`.html .js .mjs .css .json .svg .png .jpg .obj .md .txt`), no `..`, no hidden files,
16 MB at most. It has no access to Aether's API, key or chats (that needs the page's token). Its pages may run inline
scripts (Forge 3D needs one), so it is only for your own files.

## Check

`node tests/lab_check.js` starts `Aether.exe --serve` and tests the routes (including path tricks) and every preview in a
headless browser, with no sound. In the cloud, `AETHER_RUN=/usr/lib/wine/wine64 AETHER_EXE=<mingw Aether.exe>`.
