/* Aether model library: every 3D model Forge 3D makes is kept here so it can be found and reused later.
 *
 * Files (on the PC): <Aether data folder>\models\<id>.meta.json (the small card) and <id>.model.json (the mesh).
 * The Lab server serves and writes them: GET /lab/_models, GET /lab/_models/<id>, PUT and DELETE /lab/_models/<id>.
 * When the Lab is opened without that server (a plain web page), the same calls fall back to this browser's storage.
 *
 * The pure parts (search, tags, OBJ export, fingerprint, size) do not touch the page, so tests can run them in Node.
 *
 * A model:  { v: 1, parts: [ { name, vertices: [x,y,z,...], indices: [a,b,c,...] } ] }
 * A card:   { id, name, prompt, tags[], source, created, updated, uses, fav, parts, tris, verts, size:[x,y,z], thumb, note } */

const STOP = new Set(['a', 'an', 'the', 'of', 'and', 'or', 'with', 'for', 'to', 'in', 'on', 'at', 'by', 'from', 'that', 'this',
  'make', 'me', 'build', 'create', 'generate', 'model', 'give', 'some', 'please', 'it', 'its', 'is', 'are', 'be', 'into', 'my', 'small', 'big']);

export const LIMITS = { name: 80, tag: 24, tags: 12, note: 400, prompt: 600, thumb: 70000 };

const round4 = (n) => Math.round(n * 10000) / 10000;

/** A short stable id from any text (letters and digits only, safe as a file name). */
export function fingerprint(parts) {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b1;
  const feed = (n) => {
    const x = (Math.round(n * 1000) | 0) ^ 0;
    h1 = Math.imul(h1 ^ x, 16777619) >>> 0;
    h2 = Math.imul(h2 + x + 0x7f4a7c15, 2246822519) >>> 0;
  };
  for (const p of parts || []) {
    feed((p.vertices || []).length);
    feed((p.indices || []).length);
    const v = p.vertices || [];
    const step = Math.max(1, Math.floor(v.length / 600));  // a few hundred samples per part is plenty to tell models apart
    for (let i = 0; i < v.length; i += step) feed(v[i]);
    const ix = p.indices || [];
    const stepI = Math.max(1, Math.floor(ix.length / 300));
    for (let i = 0; i < ix.length; i += stepI) feed(ix[i]);
  }
  return h1.toString(36).padStart(7, '0') + h2.toString(36).padStart(7, '0');
}

export function measure(parts) {
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], verts = 0, tris = 0;
  for (const p of parts || []) {
    const v = p.vertices || [];
    verts += Math.floor(v.length / 3);
    tris += Math.floor((p.indices || []).length / 3);
    for (let i = 0; i + 2 < v.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (v[i + k] < min[k]) min[k] = v[i + k];
        if (v[i + k] > max[k]) max[k] = v[i + k];
      }
    }
  }
  if (!isFinite(min[0])) { min = [0, 0, 0]; max = [0, 0, 0]; }
  return { verts, tris, size: [0, 1, 2].map((k) => round4(max[k] - min[k])), min, max };
}

/** Plain words of a prompt as tags: lower case, no filler, no repeats. */
export function autoTags(prompt) {
  const out = [];
  for (const w of String(prompt || '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w) || out.includes(w)) continue;
    out.push(w.slice(0, LIMITS.tag));
    if (out.length >= 6) break;
  }
  return out;
}

export function cleanTags(list) {
  const out = [];
  for (const t of list || []) {
    const s = String(t).toLowerCase().replace(/[^a-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, LIMITS.tag);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= LIMITS.tags) break;
  }
  return out;
}

export function niceName(prompt, fallback) {
  const t = String(prompt || '').trim().replace(/\s+/g, ' ');
  if (!t) return fallback || 'Untitled model';
  const s = t.charAt(0).toUpperCase() + t.slice(1);
  return s.length > 48 ? s.slice(0, 47).trimEnd() + '…' : s;
}

/** Build a card + model from what Forge has (name, prompt, parts). Rounds numbers so files stay small. */
export function makeRecord(input, now = Date.now()) {
  const parts = (input.parts || []).filter((p) => p && p.vertices && p.vertices.length >= 9 && p.indices && p.indices.length >= 3)
    .map((p, i) => ({
      name: String(p.name || 'part ' + (i + 1)).slice(0, 60),
      vertices: Array.from(p.vertices, round4),
      indices: Array.from(p.indices),
      ...(typeof p.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(p.color) ? { color: p.color } : {}),
    }));
  if (!parts.length) return null;
  const m = measure(parts);
  const prompt = String(input.prompt || '').slice(0, LIMITS.prompt);
  const id = input.id || fingerprint(parts);
  const card = {
    id,
    name: String(input.name || niceName(prompt)).slice(0, LIMITS.name),
    prompt,
    tags: cleanTags(input.tags && input.tags.length ? input.tags : autoTags(prompt)),
    source: String(input.source || 'forge').slice(0, 24),
    created: input.created || now,
    updated: now,
    uses: input.uses || 0,
    fav: !!input.fav,
    parts: parts.length,
    tris: m.tris,
    verts: m.verts,
    size: m.size,
    thumbV: input.thumbV | 0,
    thumb: typeof input.thumb === 'string' && input.thumb.length <= LIMITS.thumb && input.thumb.startsWith('data:image/') ? input.thumb : '',
    note: String(input.note || '').slice(0, LIMITS.note),
  };
  return { card, model: { v: 1, parts } };
}

/** Search the cards. Every word must match (name, prompt, tags, note, source); a word may start a word.
 *  Best matches first (name and tag hits beat prompt hits), then favourites, then newest. */
export function search(cards, query, opts = {}) {
  const words = String(query || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const tag = opts.tag ? String(opts.tag).toLowerCase() : '';
  const rows = [];
  for (const c of cards || []) {
    if (opts.favOnly && !c.fav) continue;
    if (tag && !(c.tags || []).includes(tag)) continue;
    let score = 0, ok = true;
    const name = String(c.name || '').toLowerCase(), prompt = String(c.prompt || '').toLowerCase();
    const note = String(c.note || '').toLowerCase(), tags = (c.tags || []).map((t) => t.toLowerCase());
    for (const w of words) {
      const re = new RegExp('(^|[^a-z0-9])' + w.replace(/[^a-z0-9]/g, ''));
      let s = 0;
      if (re.test(name)) s += 6;
      if (tags.some((t) => t === w)) s += 5; else if (tags.some((t) => t.startsWith(w))) s += 3;
      if (re.test(prompt)) s += 2;
      if (re.test(note)) s += 1;
      if (!s) { ok = false; break; }
      score += s;
    }
    if (ok) rows.push({ c, score });
  }
  const sort = opts.sort || 'new';
  rows.sort((a, b) => {
    if (words.length && b.score !== a.score) return b.score - a.score;
    if (sort === 'name') return String(a.c.name).localeCompare(String(b.c.name));
    if (sort === 'used') return (b.c.uses || 0) - (a.c.uses || 0) || (b.c.updated || 0) - (a.c.updated || 0);
    if (sort === 'big') return (b.c.tris || 0) - (a.c.tris || 0);
    return (b.c.fav ? 1 : 0) - (a.c.fav ? 1 : 0) || (b.c.updated || 0) - (a.c.updated || 0);
  });
  return rows.map((r) => r.c);
}

export function allTags(cards) {
  const n = new Map();
  for (const c of cards || []) for (const t of c.tags || []) n.set(t, (n.get(t) || 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, count]) => ({ tag, count }));
}

/** Wavefront OBJ text, one object per part, 1-based indices running on across parts. */
export function toOBJ(model, name) {
  const lines = ['# ' + String(name || 'Aether model').replace(/[\r\n]+/g, ' '), '# made in Aether, Forge 3D'];
  let base = 0;
  for (const p of model.parts || []) {
    lines.push('o ' + String(p.name || 'part').replace(/\s+/g, '_'));
    const v = p.vertices;
    for (let i = 0; i + 2 < v.length; i += 3) lines.push('v ' + v[i] + ' ' + v[i + 1] + ' ' + v[i + 2]);
    const ix = p.indices;
    for (let i = 0; i + 2 < ix.length; i += 3) lines.push('f ' + (ix[i] + 1 + base) + ' ' + (ix[i + 1] + 1 + base) + ' ' + (ix[i + 2] + 1 + base));
    base += Math.floor(v.length / 3);
  }
  return lines.join('\n') + '\n';
}

/** A THREE.Group for a stored model, centred on the floor, with each part its own colour. */
export function toThree(THREE, model, opts = {}) {
  const group = new THREE.Group();
  const palette = opts.palette || [0x7fb2ff, 0x9be3c3, 0xffd48a, 0xf2a0b8, 0xc4b0ff, 0x8fd6e8, 0xe6e6a0, 0xb0c4d8];
  (model.parts || []).forEach((p, i) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p.vertices, 3));
    g.setIndex(p.indices);
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: p.color ? new THREE.Color(p.color) : palette[i % palette.length], roughness: 0.55, metalness: 0.08, flatShading: !!opts.flat });
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = p.name || 'part ' + (i + 1);
    group.add(mesh);
  });
  const box = new THREE.Box3().setFromObject(group);
  const c = new THREE.Vector3();
  box.getCenter(c);
  group.position.set(-c.x, -box.min.y, -c.z);
  const holder = new THREE.Group();
  holder.add(group);
  return holder;
}


export const THUMB_VERSION = 2;
let thumbRig = null;

/** A picture of a stored model: its own little 3D view, well lit and framed to fill the picture. Returns a JPEG data URL. */
export function renderThumb(THREE, model, w = 320, h = 240) {
  if (!thumbRig) {
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
    renderer.setClearColor(0x142231, 1);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xe4efff, 0x2a3445, 1.15));
    const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(3, 5, 4); scene.add(key);
    const rim = new THREE.DirectionalLight(0x8fbaff, 1.1); rim.position.set(-4, 2, -3); scene.add(rim);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(1, 40), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.002; scene.add(floor);
    thumbRig = { canvas, renderer, scene, floor, cam: new THREE.PerspectiveCamera(34, w / h, 0.01, 1000) };
  }
  const r = thumbRig;
  r.renderer.setSize(w, h, false);
  r.cam.aspect = w / h; r.cam.updateProjectionMatrix();
  const holder = toThree(THREE, model);
  r.scene.add(holder);
  const box = new THREE.Box3().setFromObject(holder);
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const radius = Math.max(1e-4, size.length() / 2);
  r.floor.scale.setScalar(Math.max(size.x, size.z) * 0.8 || 1);
  const dist = (radius / Math.sin((r.cam.fov * Math.PI) / 360)) * 1.0;
  const yaw = 0.72, pitch = 0.38;
  r.cam.position.set(c.x + Math.sin(yaw) * Math.cos(pitch) * dist, c.y + Math.sin(pitch) * dist, c.z + Math.cos(yaw) * Math.cos(pitch) * dist);
  r.cam.lookAt(c);
  r.renderer.render(r.scene, r.cam);
  const url = r.canvas.toDataURL('image/jpeg', 0.82);
  r.scene.remove(holder);
  holder.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  return url;
}

// ---------------------------------------------------------------- storage (needs the page)

const DB = 'aether-model-library';
const mem = { meta: new Map(), model: new Map() };  // used when the page may not keep files at all (a locked-down preview)
let idbBroken = false;

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('meta', { keyPath: 'id' });
      db.createObjectStore('model', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
}
function idbDo(store, mode, fn) {
  return idb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const out = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    tx.onerror = () => reject(tx.error);
  }));
}
// one tiny key-value layer: this browser's storage, or memory for this visit if the page cannot use storage
async function kv(store, op, arg) {
  if (!idbBroken) {
    try {
      if (op === 'all') return await idbDo(store, 'readonly', (s) => s.getAll());
      if (op === 'get') return await idbDo(store, 'readonly', (s) => s.get(arg));
      if (op === 'put') return await idbDo(store, 'readwrite', (s) => s.put(arg));
      if (op === 'del') return await idbDo(store, 'readwrite', (s) => s.delete(arg));
    } catch (err) { idbBroken = true; }
  }
  if (op === 'all') return [...mem[store].values()];
  if (op === 'get') return mem[store].get(arg);
  if (op === 'put') { mem[store].set(arg.id, arg); return undefined; }
  mem[store].delete(arg);
  return undefined;
}

let backend = null;  // 'server' or 'browser', decided on the first call

async function pick() {
  if (backend) return backend;
  try {
    const r = await fetch('/lab/_models', { cache: 'no-store' });
    const ct = r.headers.get('content-type') || '';
    backend = r.ok && ct.includes('json') ? 'server' : 'browser';
  } catch { backend = 'browser'; }
  return backend;
}

const WRITE_HEAD = { 'Content-Type': 'application/json', 'X-Aether-Lab': '1' };

export async function where() { return (await pick()) === 'server' ? 'Aether data folder (models)' : 'this browser only'; }

export async function list() {
  if ((await pick()) === 'server') {
    const r = await fetch('/lab/_models', { cache: 'no-store' });
    if (!r.ok) throw new Error('The model library answered ' + r.status);
    return (await r.json()).models || [];
  }
  return kv('meta', 'all');
}

export async function get(id) {
  if ((await pick()) === 'server') {
    const r = await fetch('/lab/_models/' + encodeURIComponent(id), { cache: 'no-store' });
    if (!r.ok) throw new Error('Model ' + id + ' was not found');
    return r.json();
  }
  const row = await kv('model', 'get', id);
  if (!row) throw new Error('Model ' + id + ' was not found');
  return row.model;
}

async function putBoth(card, model) {
  if ((await pick()) === 'server') {
    const r = await fetch('/lab/_models/' + encodeURIComponent(card.id), {
      method: 'PUT', headers: WRITE_HEAD, body: JSON.stringify({ meta: card, model }),
    });
    if (!r.ok) throw new Error('Saving to the library failed (' + r.status + ')');
    return;
  }
  await kv('model', 'put', { id: card.id, model });
  await kv('meta', 'put', card);
}

/** Save what Forge made. The same shape twice is one entry (its time and use count move on). Returns { card, isNew }. */
export async function save(input) {
  const rec = makeRecord(input);
  if (!rec) return null;
  let old = null;
  try { old = (await list()).find((c) => c.id === rec.card.id) || null; } catch { /* first save */ }
  if (old) {
    // keep what the person changed: name, tags, note, favourite, picture if the new one is empty
    rec.card.name = old.name; rec.card.tags = old.tags; rec.card.note = old.note; rec.card.fav = old.fav;
    rec.card.created = old.created; rec.card.uses = old.uses;
    if (!rec.card.thumb) rec.card.thumb = old.thumb;
  }
  await putBoth(rec.card, rec.model);
  return { card: rec.card, isNew: !old };
}

/** Change a card (name, tags, note, fav, uses). The mesh file is not touched. */
export async function update(id, patch) {
  const cards = await list();
  const old = cards.find((c) => c.id === id);
  if (!old) throw new Error('Model ' + id + ' was not found');
  const card = { ...old };
  if (patch.name !== undefined) card.name = String(patch.name).trim().slice(0, LIMITS.name) || old.name;
  if (patch.tags !== undefined) card.tags = cleanTags(patch.tags);
  if (patch.note !== undefined) card.note = String(patch.note).slice(0, LIMITS.note);
  if (patch.fav !== undefined) card.fav = !!patch.fav;
  if (patch.uses !== undefined) card.uses = patch.uses | 0;
  if (patch.thumb !== undefined && typeof patch.thumb === 'string' && patch.thumb.length <= LIMITS.thumb && patch.thumb.startsWith('data:image/')) { card.thumb = patch.thumb; card.thumbV = patch.thumbV | 0; }
  if (patch.touch) card.updated = Date.now();
  if ((await pick()) === 'server') {
    const model = await get(id);
    await putBoth(card, model);
  } else {
    await kv('meta', 'put', card);
  }
  return card;
}

export async function remove(id) {
  if ((await pick()) === 'server') {
    const r = await fetch('/lab/_models/' + encodeURIComponent(id), { method: 'DELETE', headers: WRITE_HEAD });
    if (!r.ok) throw new Error('Deleting failed (' + r.status + ')');
    return;
  }
  await kv('meta', 'del', id);
  await kv('model', 'del', id);
}

/** A model made ready for reuse: counts one use and returns { card, model }. */
export async function use(id) {
  const model = await get(id);
  const old = (await list()).find((c) => c.id === id);
  const card = await update(id, { uses: ((old && old.uses) || 0) + 1 });
  return { card, model };
}

/** The whole library as one JSON file text (backup / move to another PC), and the way back in. */
export async function exportAll() {
  const out = { kind: 'aether-model-library', v: 1, models: [] };
  for (const c of await list()) out.models.push({ card: c, model: await get(c.id) });
  return JSON.stringify(out);
}
export async function importAll(text) {
  const data = JSON.parse(text);
  if (!data || data.kind !== 'aether-model-library' || !Array.isArray(data.models)) throw new Error('This is not an Aether model library file.');
  let n = 0;
  const have = new Set((await list()).map((c) => c.id));
  for (const m of data.models) {
    const rec = makeRecord({ ...m.card, parts: m.model && m.model.parts, id: m.card && m.card.id, created: m.card && m.card.created });
    if (!rec || have.has(rec.card.id)) continue;
    await putBoth(rec.card, rec.model);
    n++;
  }
  return n;
}
