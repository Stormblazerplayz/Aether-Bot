/* Model library: every 3D model Forge 3D makes lands here by itself. Search it, look at it from all sides, rename and
 * tag it, open it back in Forge 3D, download it as an OBJ, or load it from any other preview with
 *   const Lib = await Lab.library();  const { model } = await Lib.use(id);  const group = Lib.toThree(THREE, model);  */
import * as Lib from '/lab/library.js?v=1';

const { el } = Lab;
const THREE = await Lab.three();
const root = Lab.stage;
root.classList.add('ml');

const S = { cards: [], q: '', tag: '', fav: false, sort: 'new', sel: '', confirm: '', where: '' };

// ---------- layout ----------
const top = el('div', 'top');
top.append(el('h2', '', 'Model library'));
const whereEl = el('span', 'where');
top.append(whereEl);
root.append(top);

const bar = el('div', 'bar');
const search = el('input', 'search');
search.type = 'search'; search.placeholder = 'Search by name, words in the prompt, or tag'; search.setAttribute('aria-label', 'Search models');
const sortSel = el('select');
sortSel.setAttribute('aria-label', 'Sort');
[['new', 'Newest first'], ['name', 'Name A to Z'], ['used', 'Most used'], ['big', 'Most detailed']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; sortSel.append(o); });
const favBtn = el('button', 'pill', '★ Favourites'); favBtn.type = 'button';
const forgeBtn = el('button', 'pill', 'New in Forge 3D'); forgeBtn.type = 'button';
const expBtn = el('button', 'pill', 'Back up'); expBtn.type = 'button'; expBtn.title = 'Save the whole library as one file';
const impBtn = el('button', 'pill', 'Restore'); impBtn.type = 'button'; impBtn.title = 'Add models from a backup file';
const impFile = el('input'); impFile.type = 'file'; impFile.accept = '.json,application/json'; impFile.hidden = true;
if (Lab.noDownload) { expBtn.hidden = true; forgeBtn.hidden = true; }
bar.append(search, sortSel, favBtn, forgeBtn, expBtn, impBtn, impFile);
root.append(bar);

const chips = el('div', 'chips');
root.append(chips);

const body = el('div', 'body');
const grid = el('div', 'grid');
const side = el('div', 'side card');
body.append(grid, side);
root.append(body);

// ---------- helpers ----------
const fmtDate = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
const fmtNum = (n) => n >= 10000 ? (n / 1000).toFixed(0) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
const card = (id) => S.cards.find((c) => c.id === id);
let msgTimer = 0;
function say(text, bad) {
  const m = side.querySelector('.msg');
  if (!m) return;
  m.textContent = text; m.className = 'msg' + (bad ? ' bad' : '');
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => { if (m) m.textContent = ''; }, 3500);
}

// ---------- 3D viewer (one at a time) ----------
const V = { renderer: null, scene: null, cam: null, holder: null, yaw: 0.6, pitch: 0.28, dist: 3, auto: true, raf: 0, id: '', host: null, token: 0 };

function viewerInit() {
  if (V.renderer) return;
  V.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  V.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  V.scene = new THREE.Scene();
  V.cam = new THREE.PerspectiveCamera(38, 4 / 3, 0.01, 1000);
  V.scene.add(new THREE.HemisphereLight(0xdfeaff, 0x1a2230, 1.0));
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(3, 5, 4); V.scene.add(key);
  const rim = new THREE.DirectionalLight(0x7fb2ff, 1.0); rim.position.set(-4, 2, -3); V.scene.add(rim);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(1, 48), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -0.002; floor.name = 'floor'; V.scene.add(floor);
  V.floor = floor;
  const el2 = V.renderer.domElement;
  let drag = null;
  el2.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; V.auto = false; el2.setPointerCapture(e.pointerId); });
  el2.addEventListener('pointermove', (e) => {
    if (!drag) return;
    V.yaw -= (e.clientX - drag.x) * 0.01;
    V.pitch = Math.max(-0.2, Math.min(1.35, V.pitch + (e.clientY - drag.y) * 0.01));
    drag = { x: e.clientX, y: e.clientY };
  });
  el2.addEventListener('pointerup', () => { drag = null; });
  el2.addEventListener('wheel', (e) => { e.preventDefault(); V.dist = Math.max(V.min * 1.1, Math.min(V.max, V.dist * (1 + Math.sign(e.deltaY) * 0.1))); }, { passive: false });
  el2.addEventListener('dblclick', () => { V.auto = !V.auto; });
}

function viewerFrame() {
  const host = V.host;
  if (!host || !host.isConnected) { V.raf = 0; return; }
  const w = host.clientWidth || 320, h = host.clientHeight || 240;
  if (V.renderer.domElement.width !== Math.round(w * V.renderer.getPixelRatio())) { V.renderer.setSize(w, h, false); V.cam.aspect = w / h; V.cam.updateProjectionMatrix(); }
  if (V.auto) V.yaw += 0.006;
  const r = V.dist, c = V.center;
  V.cam.position.set(c.x + Math.sin(V.yaw) * Math.cos(V.pitch) * r, c.y + Math.sin(V.pitch) * r, c.z + Math.cos(V.yaw) * Math.cos(V.pitch) * r);
  V.cam.lookAt(c);
  V.renderer.render(V.scene, V.cam);
  V.raf = requestAnimationFrame(viewerFrame);
}

function viewerShow(model, host) {
  viewerInit();
  if (V.holder) { V.scene.remove(V.holder); V.holder.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); }
  V.holder = Lib.toThree(THREE, model);
  V.scene.add(V.holder);
  const box = new THREE.Box3().setFromObject(V.holder);
  const size = box.getSize(new THREE.Vector3());
  const radius = Math.max(0.001, size.length() / 2);
  V.center = box.getCenter(new THREE.Vector3());
  V.dist = radius * 2.6; V.min = radius * 0.4; V.max = radius * 8;
  V.floor.scale.setScalar(Math.max(size.x, size.z) * 0.85 || 1);
  V.host = host;
  host.prepend(V.renderer.domElement);
  V.auto = true;
  if (!V.raf) V.raf = requestAnimationFrame(viewerFrame);
}

// ---------- pictures: every card gets a well-lit picture made from its own mesh ----------
let thumbBusy = false;
async function upgradeThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  try {
    for (const c of S.cards.slice()) {
      if ((c.thumbV | 0) >= Lib.THUMB_VERSION) continue;
      try {
        const url = Lib.renderThumb(THREE, await Lib.get(c.id));
        Object.assign(c, await Lib.update(c.id, { thumb: url, thumbV: Lib.THUMB_VERSION }));
        const tile = grid.querySelector('.tile[data-id="' + c.id + '"] .pic');
        if (tile) { tile.className = 'pic'; tile.textContent = ''; tile.style.backgroundImage = 'url("' + url + '")'; }
      } catch (err) { c.thumbV = Lib.THUMB_VERSION; }  // a model that cannot be drawn is not retried this visit
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally { thumbBusy = false; }
}

// ---------- render ----------
function visible() { return Lib.search(S.cards, S.q, { tag: S.tag, favOnly: S.fav, sort: S.sort }); }

function renderChips() {
  chips.textContent = '';
  const tags = Lib.allTags(S.cards).slice(0, 40);
  tags.forEach(({ tag, count }) => {
    const b = el('button', 'chip' + (S.tag === tag ? ' on' : ''), tag); b.type = 'button';
    b.append(el('small', '', String(count)));
    b.addEventListener('click', () => { S.tag = S.tag === tag ? '' : tag; renderAll(); });
    chips.append(b);
  });
  chips.hidden = !tags.length;
}

function renderGrid() {
  grid.textContent = '';
  const rows = visible();
  if (!S.cards.length) {
    const e = el('div', 'empty');
    e.append(el('strong', '', 'No models yet'));
    e.append(el('span', '', 'Make a 3D model in Forge 3D and it is saved here by itself. Nothing to press.'));
    const r = el('div', 'row'); const b = el('button', 'pill on', 'Open Forge 3D'); b.type = 'button'; b.addEventListener('click', openForge); r.append(b); e.append(r);
    grid.append(e);
    return;
  }
  if (!rows.length) {
    const e = el('div', 'empty');
    e.append(el('strong', '', 'Nothing matches'));
    e.append(el('span', '', 'Try fewer words, or clear the tag and favourites filters.'));
    const r = el('div', 'row'); const b = el('button', 'pill', 'Clear filters'); b.type = 'button';
    b.addEventListener('click', () => { S.q = ''; S.tag = ''; S.fav = false; search.value = ''; renderAll(); });
    r.append(b); e.append(r); grid.append(e);
    return;
  }
  rows.forEach((c) => {
    const t = el('button', 'tile' + (c.id === S.sel ? ' on' : '')); t.type = 'button'; t.dataset.id = c.id;
    const pic = el('span', 'pic' + (c.thumb ? '' : ' none'), c.thumb ? '' : 'no picture');
    if (c.thumb) pic.style.backgroundImage = 'url("' + c.thumb + '")';
    t.append(pic, el('b', '', c.name), el('span', '', c.parts + (c.parts === 1 ? ' part · ' : ' parts · ') + fmtNum(c.tris) + ' triangles · ' + fmtDate(c.updated)));
    if (c.fav) t.append(el('i', 'star', '★'));
    t.addEventListener('click', () => select(c.id));
    grid.append(t);
  });
}

let loadToken = 0;
async function select(id) {
  S.sel = id; S.confirm = '';
  renderGrid();
  renderSide();
  const c = card(id);
  if (!c) return;
  const my = ++loadToken;
  try {
    const model = await Lib.get(id);
    if (my !== loadToken || S.sel !== id) return;
    const host = side.querySelector('.view');
    if (host) viewerShow(model, host);
  } catch (err) { say('Could not load this model: ' + err.message, true); }
}

function renderSide() {
  side.textContent = '';
  side.hidden = !S.cards.length;
  body.classList.toggle('solo', !S.cards.length);
  const c = card(S.sel);
  if (!c) {
    S.sel = '';
    side.append(el('div', 'placeholder', S.cards.length ? 'Pick a model to look at it from all sides.' : 'Your models will show up here.'));
    return;
  }
  const view = el('div', 'view'); view.append(el('span', 'hint', 'Drag to turn · scroll to zoom · double-click to stop the spin'));
  side.append(view);
  side.append(el('div', 'meta', c.parts + (c.parts === 1 ? ' part' : ' parts') + ' · ' + c.tris.toLocaleString() + ' triangles · ' + c.size.map((n) => n.toFixed(2)).join(' × ') + ' · used ' + (c.uses || 0) + (c.uses === 1 ? ' time' : ' times') + ' · made ' + fmtDate(c.created)));

  const nameL = el('label', '', 'Name'); const name = el('input', 'f'); name.value = c.name; name.maxLength = Lib.LIMITS.name; nameL.append(name);
  name.addEventListener('change', async () => { try { Object.assign(c, await Lib.update(c.id, { name: name.value })); name.value = c.name; renderGrid(); say('Renamed.'); } catch (e) { say(e.message, true); } });
  const tagL = el('label', '', 'Tags (separate with commas)'); const tags = el('input', 'f'); tags.value = (c.tags || []).join(', '); tagL.append(tags);
  tags.addEventListener('change', async () => { try { Object.assign(c, await Lib.update(c.id, { tags: tags.value.split(',') })); tags.value = c.tags.join(', '); renderChips(); say('Tags saved.'); } catch (e) { say(e.message, true); } });
  const noteL = el('label', '', 'Note'); const note = el('textarea', 'f'); note.value = c.note || ''; note.maxLength = Lib.LIMITS.note; note.placeholder = 'Where it is used, what it is for...'; noteL.append(note);
  note.addEventListener('change', async () => { try { Object.assign(c, await Lib.update(c.id, { note: note.value })); say('Note saved.'); } catch (e) { say(e.message, true); } });
  side.append(nameL, tagL, noteL);
  if (c.prompt) { const pl = el('label', '', 'What you asked for'); const p = el('div', 'snip', c.prompt); pl.append(p); side.append(pl); }

  const acts = el('div', 'acts');
  const mk = (text, cls, fn) => { const b = el('button', 'pill ' + (cls || ''), text); b.type = 'button'; b.addEventListener('click', fn); acts.append(b); return b; };
  mk('Open in Forge 3D', 'on', () => openInForge(c.id));
  mk(c.fav ? '★ Favourite' : '☆ Favourite', '', async () => { try { Object.assign(c, await Lib.update(c.id, { fav: !c.fav })); renderGrid(); renderSide(); select2(); } catch (e) { say(e.message, true); } });
  if (Lab.noDownload) {
    mk('Copy OBJ', '', async () => { try { await navigator.clipboard.writeText(Lib.toOBJ(await Lib.get(c.id), c.name)); say('OBJ text copied.'); } catch (e) { say('Copy was refused here. In Aether, Download OBJ works.', true); } });
  } else {
    mk('Download OBJ', '', async () => { try { download(safeFile(c.name) + '.obj', Lib.toOBJ(await Lib.get(c.id), c.name), 'text/plain'); say('OBJ saved to your downloads.'); } catch (e) { say(e.message, true); } });
  }
  mk('Copy id', '', async () => { try { await navigator.clipboard.writeText(c.id); say('Copied ' + c.id); } catch { say('Id: ' + c.id); } });
  if (S.confirm === c.id) {
    mk('Yes, delete it', 'danger', async () => { try { await Lib.remove(c.id); S.cards = S.cards.filter((x) => x.id !== c.id); S.sel = ''; S.confirm = ''; renderAll(); } catch (e) { say(e.message, true); } });
    mk('Keep it', '', () => { S.confirm = ''; renderSide(); select2(); });
  } else {
    mk('Delete', 'danger', () => { S.confirm = c.id; renderSide(); select2(); });
  }
  side.append(acts);
  side.append(el('div', 'msg'));
  side.append(el('div', 'snip', "const Lib = await Lab.library();\nconst { model } = await Lib.use('" + c.id + "');\nconst group = Lib.toThree(await Lab.three(), model);"));
}

// after a button redraws the side panel, put the live 3D view back
async function select2() {
  const c = card(S.sel);
  if (!c) return;
  try { const model = await Lib.get(c.id); const host = side.querySelector('.view'); if (host && S.sel === c.id) viewerShow(model, host); } catch { /* shown by select */ }
}

function renderAll() { renderChips(); renderGrid(); renderSide(); if (S.sel) select2(); upgradeThumbs(); }

// ---------- actions ----------
function safeFile(n) { return String(n || 'model').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'model'; }
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function openForge() { try { parent.AetherLab.open('@forge'); } catch { say('Forge 3D opens inside the Lab.', true); } }
function openInForge(id) {
  try { sessionStorage.setItem('aether.lib.open', id); } catch { say('Could not pass the model on.', true); return; }
  openForge();
}

search.addEventListener('input', () => { S.q = search.value; renderGrid(); });
sortSel.addEventListener('change', () => { S.sort = sortSel.value; renderGrid(); });
favBtn.addEventListener('click', () => { S.fav = !S.fav; favBtn.classList.toggle('on', S.fav); renderGrid(); });
forgeBtn.addEventListener('click', openForge);
expBtn.addEventListener('click', async () => {
  try { download('aether-model-library.json', await Lib.exportAll(), 'application/json'); } catch (e) { whereEl.textContent = 'Back up failed: ' + e.message; }
});
impBtn.addEventListener('click', () => impFile.click());
impFile.addEventListener('change', async () => {
  const f = impFile.files[0]; impFile.value = '';
  if (!f) return;
  try { const n = await Lib.importAll(await f.text()); await refresh(); whereEl.textContent = n + (n === 1 ? ' model added' : ' models added') + ' from the backup.'; }
  catch (e) { whereEl.textContent = 'Restore failed: ' + e.message; }
});
document.addEventListener('keydown', (e) => { if (e.key === '/' && document.activeElement !== search && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); search.focus(); } });

async function refresh() {
  try { S.cards = await Lib.list(); } catch (err) { S.cards = []; whereEl.textContent = 'The library could not be read: ' + err.message; }
  if (S.sel && !card(S.sel)) S.sel = '';
  renderAll();
}

S.where = await Lib.where();
let want = '';
try { want = sessionStorage.getItem('aether.lib.select') || ''; sessionStorage.removeItem('aether.lib.select'); } catch { /* storage off */ }
whereEl.textContent = 'Kept in: ' + S.where;
await refresh();
if (want && card(want)) select(want);
// new models made in Forge 3D show up without a reload
setInterval(async () => {
  try {
    const next = await Lib.list();
    const sig = (a) => a.map((c) => c.id + ':' + c.updated + ':' + c.fav + ':' + c.name).join('|');
    if (sig(next) !== sig(S.cards)) { S.cards = next; if (S.sel && !card(S.sel)) S.sel = ''; renderChips(); renderGrid(); if (!S.sel) renderSide(); upgradeThumbs(); }
  } catch { /* try again next time */ }
}, 2500);
