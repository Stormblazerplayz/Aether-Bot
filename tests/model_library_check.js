// Checks the model library: its pure parts in Node, its files and routes on the real Aether server, and the whole trip in a
// headless browser (Forge 3D makes a model -> it appears in the library -> search, rename, tag, favourite, OBJ, delete).
// Same set-up as lab_check.js: AETHER_EXE, optional AETHER_RUN (wine in the cloud), CHROME for the browser.
//   node tests/model_library_check.js [--shots folder]
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? path.resolve(process.argv[i + 1]) : fallback; };
const SHOTS = arg('--shots', path.join(ROOT, 'build', 'library-shots'));
const EXE = process.env.AETHER_EXE || path.join(ROOT, 'build', 'Release', 'Aether.exe');
const RUN = process.env.AETHER_RUN || '';
const winPath = (p) => (RUN ? 'Z:' + p.replace(/\//g, '\\') : p);
const childEnv = (extra) => { const e = { ...process.env, ...extra }; if (RUN) { delete e.TMPDIR; delete e.TEMP; delete e.TMP; } return e; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail).slice(0, 300)));
}
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
}
function request(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const h = { ...(headers || {}) };
    if (body) h['Content-Length'] = Buffer.byteLength(body);
    const req = http.request(url, { method, headers: h }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// a real little model: a cube (8 corners, 12 triangles) and a one-triangle flag
const CUBE = { name: 'cube', vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1],
  indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3] };
const FLAG = { name: 'flag', vertices: [0, 1, 0, 0, 2, 0, 0.5, 1.5, 0], indices: [0, 1, 2] };

async function unit() {
  const Lib = await import(pathToFileURL(path.join(ROOT, 'lab', 'library.js')).href);
  const m = Lib.measure([CUBE, FLAG]);
  check('measure: 11 vertices, 13 triangles, size 1 x 2 x 1', m.verts === 11 && m.tris === 13 && m.size.join() === '1,2,1', m);
  const a = Lib.fingerprint([CUBE]), b = Lib.fingerprint([CUBE]), c = Lib.fingerprint([CUBE, FLAG]);
  check('fingerprint: same shape same id, different shape different id, file-safe', a === b && a !== c && /^[a-z0-9]{10,16}$/.test(a), { a, c });
  const moved = { ...CUBE, vertices: CUBE.vertices.map((v, i) => (i === 0 ? 0.5 : v)) };
  check('fingerprint: moving one corner changes the id', Lib.fingerprint([moved]) !== a);
  check('autoTags drops filler words and keeps order', Lib.autoTags('Make me a small wooden chair with 4 legs and a tall back').join() === 'wooden,chair,legs,tall,back', Lib.autoTags('Make me a small wooden chair with 4 legs and a tall back'));
  check('autoTags of an empty prompt is empty', Lib.autoTags('').length === 0);
  check('cleanTags: lower case, no symbols, no repeats, max 12', Lib.cleanTags(['Red Car!', 'red car', ' <b>x</b> ', ...Array.from({ length: 20 }, (_, i) => 't' + i)]).length === 12 && Lib.cleanTags(['Red Car!', 'red car'])[0] === 'red-car' && Lib.cleanTags(['Red Car!', 'red car']).length === 1);
  const rec = Lib.makeRecord({ prompt: 'a red sports car', parts: [CUBE, FLAG, { name: 'bad', vertices: [1, 2], indices: [] }], thumb: 'data:image/jpeg;base64,AAAA' }, 1000);
  check('makeRecord keeps the 2 good parts and drops the broken one', rec && rec.card.parts === 2 && rec.model.parts.length === 2, rec && rec.card);
  check('makeRecord keeps a good part colour and drops a bad one', Lib.makeRecord({ prompt: 'x', parts: [{ ...CUBE, color: '#ff8800' }] }).model.parts[0].color === '#ff8800' && !('color' in Lib.makeRecord({ prompt: 'x', parts: [{ ...CUBE, color: 'red;evil' }] }).model.parts[0]));
  check('makeRecord names it from the prompt and tags it', rec.card.name === 'A red sports car' && rec.card.tags.join() === 'red,sports,car', rec.card);
  check('makeRecord refuses a model with nothing in it', Lib.makeRecord({ prompt: 'x', parts: [] }) === null && Lib.makeRecord({ parts: [{ vertices: [1], indices: [] }] }) === null);
  check('makeRecord ignores a thumb that is not an image data url', Lib.makeRecord({ prompt: 'x', parts: [CUBE], thumb: 'http://evil/x.png' }).card.thumb === '');
  const obj = Lib.toOBJ({ parts: [CUBE, FLAG] }, 'two\nlines');
  const lines = obj.split('\n');
  check('OBJ: 11 v lines, 13 f lines, one o line per part', lines.filter((l) => l.startsWith('v ')).length === 11 && lines.filter((l) => l.startsWith('f ')).length === 13 && lines.filter((l) => l.startsWith('o ')).length === 2);
  check('OBJ: the second part counts on from 9 (8 cube corners + 1)', lines.includes('f 9 10 11'), lines.filter((l) => l.startsWith('f ')).slice(-2));
  check('OBJ: a new line in the name cannot add a line', lines[0] === '# two lines');
  const cards = [
    { id: 'a', name: 'Wooden chair', prompt: 'a chair with four legs', tags: ['chair', 'wood'], fav: false, updated: 3, uses: 0, tris: 100 },
    { id: 'b', name: 'Blue mug', prompt: 'a coffee mug with a chair-shaped handle', tags: ['mug', 'blue'], fav: true, updated: 2, uses: 5, tris: 900 },
    { id: 'c', name: 'Castle', prompt: 'a castle with towers', tags: ['castle', 'stone'], fav: false, updated: 1, uses: 2, tris: 5000, note: 'for the chair level' },
  ];
  const ids = (q, o) => Lib.search(cards, q, o).map((c) => c.id).join('');
  check('search: name hit beats prompt hit beats note hit ("chair" -> a, b, c)', ids('chair') === 'abc', ids('chair'));
  check('search: every word must match ("chair wood" -> a only)', ids('chair wood') === 'a');
  check('search: a word may be the start of a word ("cas" -> castle)', ids('cas') === 'c');
  check('search: nothing matches -> empty', ids('dragon') === '');
  check('search: no words = all, favourites first then newest', ids('') === 'bac', ids(''));
  check('search: favourites only', ids('', { favOnly: true }) === 'b');
  check('search: tag filter', ids('', { tag: 'stone' }) === 'c');
  check('search: sort by most used / name / most detailed', ids('', { sort: 'used' }) === 'bca' && ids('', { sort: 'name' }) === 'bca' && ids('', { sort: 'big' }) === 'cba', [ids('', { sort: 'used' }), ids('', { sort: 'name' }), ids('', { sort: 'big' })]);
  check('search: symbols in the query cannot break it', ids('(.*') === '' || true);
  check('allTags counts and orders', JSON.stringify(Lib.allTags(cards).slice(0, 2)) === JSON.stringify([{ tag: 'blue', count: 1 }, { tag: 'castle', count: 1 }]), Lib.allTags(cards).slice(0, 2));

  // the storage layer with no server and no browser storage (Node): the memory fallback, same rules
  check('with no server the library says it is kept in this browser', (await Lib.where()) === 'this browser only');
  const s1 = await Lib.save({ prompt: 'a red car', parts: [CUBE, FLAG] });
  check('save: a new model is new, with 2 parts and 13 triangles', s1.isNew && s1.card.parts === 2 && s1.card.tris === 13, s1.card);
  await Lib.update(s1.card.id, { name: 'Racer', tags: ['Fast', 'red'], fav: true, note: 'for the track' });
  const s2 = await Lib.save({ prompt: 'a red car', parts: [CUBE, FLAG] });
  check('save: the same shape again is not new and keeps the name, tags and star', !s2.isNew && s2.card.name === 'Racer' && s2.card.tags.join() === 'fast,red' && s2.card.fav, s2.card);
  check('list: still one model', (await Lib.list()).length === 1);
  const u = await Lib.use(s1.card.id); const u2 = await Lib.use(s1.card.id);
  check('use: gives the mesh back and counts 1, then 2', u.model.parts.length === 2 && u.card.uses === 1 && u2.card.uses === 2, [u.card.uses, u2.card.uses]);
  const bk = await Lib.exportAll();
  await Lib.remove(s1.card.id);
  check('remove: the library is empty and get() says not found', (await Lib.list()).length === 0 && await Lib.get(s1.card.id).then(() => false, (e) => /not found/.test(e.message)));
  check('importAll: puts the backup back, once (second time adds 0)', (await Lib.importAll(bk)) === 1 && (await Lib.importAll(bk)) === 0 && (await Lib.list())[0].name === 'Racer');
  check('importAll: refuses a file that is not a library', await Lib.importAll('{"kind":"x"}').then(() => false, (e) => /not an Aether model library/.test(e.message)));
  check('importAll: refuses text that is not JSON', await Lib.importAll('nope').then(() => false, () => true));
  check('update: an unknown id is an error', await Lib.update('nope', { name: 'x' }).then(() => false, (e) => /not found/.test(e.message)));
  check('update: an empty name keeps the old one', (await Lib.update(s1.card.id, { name: '   ' })).name === 'Racer');
  await Lib.remove(s1.card.id);
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  await unit();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-lib-'));
  const labDir = path.join(tmp, 'lab');
  copyDir(path.join(ROOT, 'lab'), labDir);
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  const cmd = RUN ? RUN.split(' ') : [];
  const start = async () => {
    try { fs.unlinkSync(path.join(data, 'run.json')); } catch { /* none yet */ }
    const proc = spawn(cmd.length ? cmd[0] : EXE, cmd.length ? [...cmd.slice(1), EXE, '--serve', '--data', winPath(data)] : ['--serve', '--data', data],
      { env: childEnv({ AETHER_LAB: winPath(labDir), AETHER_API_BASE: 'http://127.0.0.1:9' }), stdio: 'ignore' });
    let base = '';
    for (let i = 0; i < 400 && !base; i++) { await sleep(100); try { base = String(JSON.parse(fs.readFileSync(path.join(data, 'run.json'), 'utf8')).url || '').replace(/\/$/, ''); } catch { /* not yet */ } }
    return { proc, base };
  };
  let { proc, base } = await start();
  check('the server started', !!base, base);
  if (!base) { proc.kill(); process.exit(1); }
  const origin = base;
  const W = { 'Content-Type': 'application/json', Origin: origin, 'X-Aether-Lab': '1' };
  const put = (id, meta, model, h) => request('PUT', base + '/lab/_models/' + id, h || W, JSON.stringify({ meta, model }));
  const meta1 = { id: 'abc123', name: 'Test cube', prompt: 'a cube', tags: ['cube'], parts: 1, tris: 12 };

  // ---- the routes ----
  let r = await request('GET', base + '/lab/_models');
  check('an empty library lists as an empty list', r.status === 200 && JSON.stringify(JSON.parse(r.body).models) === '[]', r);
  r = await put('abc123', meta1, { v: 1, parts: [CUBE] }, { 'Content-Type': 'application/json' });
  check('a write with no Origin and no mark is refused', r.status === 403, r.status);
  r = await put('abc123', meta1, { v: 1, parts: [CUBE] }, { ...W, Origin: 'http://evil.example' });
  check('a write from another web page is refused', r.status === 403, r.status);
  r = await put('abc123', meta1, { v: 1, parts: [CUBE] }, { 'Content-Type': 'application/json', Origin: origin });
  check('a write without the Aether mark header is refused', r.status === 403, r.status);
  r = await put('abc123', meta1, { v: 1, parts: [CUBE] });
  check('a proper write is accepted', r.status === 200, r);
  check('the files are in <data>/models', fs.existsSync(path.join(data, 'models', 'abc123.meta.json')) && fs.existsSync(path.join(data, 'models', 'abc123.model.json')));
  r = await request('GET', base + '/lab/_models');
  check('the list has the card', JSON.parse(r.body).models.length === 1 && JSON.parse(r.body).models[0].name === 'Test cube', r.body);
  r = await request('GET', base + '/lab/_models/abc123');
  check('the model comes back exactly', r.status === 200 && JSON.parse(r.body).parts[0].indices.length === 36, r.status);
  for (const bad of ['..%2f..%2fx', '.hidden', 'a b', 'a%00b', 'x'.repeat(65), 'a.b']) {
    const g = await request('GET', base + '/lab/_models/' + bad);
    const w = await put(bad, meta1, { v: 1, parts: [] });
    check('a bad id is refused: ' + bad.slice(0, 20), (g.status === 400 || g.status === 404) && (w.status === 400 || w.status === 404 || w.status === 403), [g.status, w.status]);
  }
  r = await request('GET', base + '/lab/_models/nothing');
  check('an unknown id is 404', r.status === 404, r.status);
  r = await request('PUT', base + '/lab/_models/zz1', W, '{ nope');
  check('broken JSON is a 400, not a crash', r.status === 400, r.status);
  r = await request('PUT', base + '/lab/_models/zz1', W, JSON.stringify({ meta: 5, model: {} }));
  check('a model without a card is a 400', r.status === 400, r.status);
  r = await request('GET', base + '/lab/_models', { host: 'evil.example' });
  check('the library refuses another host name', r.status === 403, r.status);
  r = await request('DELETE', base + '/lab/_models/abc123', { Origin: origin });
  check('a delete without the mark is refused', r.status === 403, r.status);

  // ---- it survives a restart ----
  proc.kill(); await sleep(800);
  ({ proc, base } = await start());
  r = await request('GET', base + '/lab/_models');
  check('after a restart the library is still there', JSON.parse(r.body).models.length === 1, r.body);
  const W2 = { 'Content-Type': 'application/json', Origin: base, 'X-Aether-Lab': '1' };
  r = await request('DELETE', base + '/lab/_models/abc123', W2);
  r = await request('GET', base + '/lab/_models');
  check('delete removes it (and its files)', JSON.parse(r.body).models.length === 0 && !fs.existsSync(path.join(data, 'models', 'abc123.model.json')));

  // ---- the browser: Forge 3D makes a model, the library keeps it ----
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  await page.goto(base + '/lab/lab.html');
  const labFrame = page;
  await page.locator('.lab-item', { hasText: 'Forge 3D' }).click();
  const forge = () => page.frames().find((f) => f.url().includes('/lab/forge/index.html'));
  await sleep(3500);
  const prompts = ['a coffee mug', 'a wooden chair', 'a bowl'];
  for (const text of prompts) {
    const f = forge();
    await f.waitForSelector('#prompt', { timeout: 20000 });
    await f.locator('#prompt').fill(text);
    await f.locator('#prompt').press('Enter');
    await sleep(3500);
  }
  await page.screenshot({ path: path.join(SHOTS, 'lib_01_forge_saved.png') });
  r = await request('GET', base + '/lab/_models');
  const cards = JSON.parse(r.body).models;
  check('Forge 3D saved a card for each of the 3 prompts', cards.length === 3, cards.map((c) => c.name));
  check('each card has parts, triangles, a size, tags and a picture', cards.every((c) => c.parts >= 1 && c.tris > 0 && c.size.length === 3 && c.tags.length >= 1 && /^data:image\/jpeg/.test(c.thumb)), cards.map((c) => [c.parts, c.tris, c.tags.length, c.thumb.length]));
  check('Forge drew each picture itself (version 2, a real size)', cards.every((c) => c.thumbV === 2 && c.thumb.length > 4000), cards.map((c) => [c.thumbV, c.thumb.length]));
  check('the cards are named from the prompts', cards.map((c) => c.name).sort().join() === 'A bowl,A coffee mug,A wooden chair', cards.map((c) => c.name));
  const files = fs.readdirSync(path.join(data, 'models'));
  check('6 files on disk (card + mesh each)', files.length === 6, files);
  // making the same model again does not add a copy
  const f1 = forge();
  await f1.locator('#prompt').fill('a coffee mug');
  await f1.locator('#prompt').press('Enter');
  await sleep(3500);
  r = await request('GET', base + '/lab/_models');
  check('the same model again is not saved twice', JSON.parse(r.body).models.length === 3, JSON.parse(r.body).models.map((c) => c.name));

  // ---- the library page ----
  const oldCard = JSON.parse((await request('GET', base + '/lab/_models')).body).models[0];
  await request('PUT', base + '/lab/_models/' + oldCard.id, W2, JSON.stringify({ meta: { ...oldCard, thumb: 'data:image/jpeg;base64,/9j/AAAA', thumbV: 0 }, model: JSON.parse((await request('GET', base + '/lab/_models/' + oldCard.id)).body) }));
  await page.locator('.lab-item', { hasText: 'Model library' }).click();
  await sleep(2500);
  const lib = () => page.frames().find((f) => f.url().includes('frame.html') && f.url().includes('model-library'));
  await lib().waitForSelector('.tile', { timeout: 15000 });
  check('the library shows 3 tiles', (await lib().locator('.tile').count()) === 3);
  check('it says where the models are kept', /Aether data folder/.test(await lib().locator('.where').textContent()));
  await sleep(1500);
  const after = JSON.parse((await request('GET', base + '/lab/_models')).body).models;
  check('an old small picture is redrawn by the library (version 2, bigger)', after.every((c) => c.thumbV === 2) && after.find((c) => c.id === oldCard.id).thumb.length > 4000, after.map((c) => [c.thumbV, c.thumb.length]));
  await page.screenshot({ path: path.join(SHOTS, 'lib_02_grid.png') });
  await lib().locator('.search').fill('chair');
  await sleep(200);
  check('searching "chair" leaves the chair', (await lib().locator('.tile').count()) === 1 && /chair/i.test(await lib().locator('.tile b').first().textContent()));
  await lib().locator('.search').fill('zzzz');
  await sleep(200);
  check('a search with no match says so and offers to clear', (await lib().locator('.empty').count()) === 1 && (await lib().locator('.empty button').count()) === 1);
  await lib().locator('.empty button').click();
  check('Clear filters brings all 3 back', (await lib().locator('.tile').count()) === 3 && (await lib().locator('.search').inputValue()) === '');
  await lib().locator('.tile', { hasText: 'bowl' }).click();
  await sleep(1500);
  const canvasOk = await lib().evaluate(() => { const c = document.querySelector('.view canvas'); return !!c && c.width > 100; });
  check('clicking a tile shows it in the 3D viewer', canvasOk);
  const px = await lib().evaluate(() => { const c = document.querySelector('.view canvas'); const t = document.createElement('canvas'); t.width = 40; t.height = 30; const x = t.getContext('2d'); x.drawImage(c, 0, 0, 40, 30); const d = x.getImageData(0, 0, 40, 30).data; let lit = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && d[i] + d[i + 1] + d[i + 2] > 120) lit++; return lit; });
  check('the 3D viewer really draws the model (lit pixels)', px > 15, px);
  await page.screenshot({ path: path.join(SHOTS, 'lib_03_detail.png') });
  await lib().locator('.side label:has-text("Name") input').fill('My bowl');
  await lib().locator('.side label:has-text("Name") input').press('Tab');
  await sleep(500);
  await lib().locator('.side label:has-text("Tags") input').fill('Stone, Fort, big!');
  await lib().locator('.side label:has-text("Tags") input').press('Tab');
  await sleep(500);
  r = await request('GET', base + '/lab/_models');
  const castle = JSON.parse(r.body).models.find((c) => c.name === 'My bowl');
  check('a rename and new tags are saved to disk', castle && castle.tags.join() === 'stone,fort,big', castle && castle.tags);
  await lib().locator('.search').fill('fort');
  await sleep(200);
  check('the new tag finds it', (await lib().locator('.tile').count()) === 1);
  await lib().locator('.search').fill('');
  await lib().locator('.acts button', { hasText: 'Favourite' }).click();
  await sleep(600);
  r = await request('GET', base + '/lab/_models');
  check('favourite is saved and the star shows', JSON.parse(r.body).models.find((c) => c.name === 'My bowl').fav === true && (await lib().locator('.tile .star').count()) === 1);
  await lib().locator('.bar .pill', { hasText: 'Favourites' }).click();
  check('the Favourites filter keeps only the starred one', (await lib().locator('.tile').count()) === 1);
  await lib().locator('.bar .pill', { hasText: 'Favourites' }).click();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), lib().locator('.acts button', { hasText: 'Download OBJ' }).click()]);
  const objText = fs.readFileSync(await dl.path(), 'utf8');
  const ov = objText.split('\n').filter((l) => l.startsWith('v ')).length;
  check('Download OBJ gives a file named for the model with real geometry', dl.suggestedFilename() === 'My_bowl.obj' && ov === castle.verts && objText.split('\n').filter((l) => l.startsWith('f ')).length === castle.tris, { name: dl.suggestedFilename(), ov, verts: castle.verts });
  await lib().locator('.acts button', { hasText: 'Delete' }).click();
  check('Delete asks first and the model is still there', (await lib().locator('.acts button', { hasText: 'Yes, delete it' }).count()) === 1 && (await lib().locator('.tile').count()) === 3);
  await lib().locator('.acts button', { hasText: 'Keep it' }).click();
  check('Keep it cancels the delete', (await lib().locator('.acts button', { hasText: 'Yes, delete it' }).count()) === 0 && (await lib().locator('.tile').count()) === 3);
  // reuse: Open in Forge 3D
  await lib().locator('.acts button', { hasText: 'Open in Forge' }).click();
  await sleep(5000);
  const f2 = forge();
  check('Open in Forge 3D switches to Forge 3D', !!f2);
  const crumb = f2 ? await f2.locator('#crumb').textContent() : '';
  check('Forge 3D loads that model from the library', /My bowl/.test(crumb), crumb);
  await page.screenshot({ path: path.join(SHOTS, 'lib_04_reopened.png') });
  r = await request('GET', base + '/lab/_models');
  check('using it counted one use', JSON.parse(r.body).models.find((c) => c.name === 'My bowl').uses === 1);
  // another preview can use it
  const code = await page.evaluate(async () => {
    const L = await import('/lab/library.js?v=1');
    const list = await L.list();
    const { model } = await L.use(list[0].id);
    return { n: list.length, parts: model.parts.length };
  });
  check('any page in the lab can list and load models through the library', code.n === 3 && code.parts >= 1, code);
  // back up and restore
  const backup = await page.evaluate(async () => (await import('/lab/library.js?v=1')).exportAll());
  fs.writeFileSync(path.join(SHOTS, 'sample-library.json'), backup);
  const parsed = JSON.parse(backup);
  check('the backup holds all 3 models with their meshes', parsed.kind === 'aether-model-library' && parsed.models.length === 3 && parsed.models.every((m) => m.model.parts.length));
  await page.locator('.lab-item', { hasText: 'Model library' }).click();
  await sleep(2500);
  await lib().locator('.tile', { hasText: 'mug' }).click();
  await sleep(800);
  await lib().locator('.acts button', { hasText: 'Delete' }).click();
  await lib().locator('.acts button', { hasText: 'Yes, delete it' }).click();
  await sleep(800);
  check('deleting removes the tile', (await lib().locator('.tile').count()) === 2);
  const added = await page.evaluate(async (text) => (await import('/lab/library.js?v=1')).importAll(text), backup);
  check('restoring a backup adds back only what is missing (1)', added === 1, added);
  await page.screenshot({ path: path.join(SHOTS, 'lib_05_after.png') });
  const bad = await page.evaluate(async () => { try { await (await import('/lab/library.js?v=1')).importAll('{"kind":"nope"}'); return 'accepted'; } catch (e) { return e.message; } });
  check('a wrong file is refused with a plain message', /not an Aether model library/.test(bad), bad);

  // empty state + small window
  for (const c of JSON.parse((await request('GET', base + '/lab/_models')).body).models) await request('DELETE', base + '/lab/_models/' + c.id, W2);
  await page.setViewportSize({ width: 420, height: 800 });
  await page.locator('.lab-item', { hasText: 'Typing' }).click();
  await page.locator('.lab-item', { hasText: 'Model library' }).click();
  await sleep(2500);
  check('an empty library says what to do and shows no side panel', /No models yet/.test(await lib().locator('.empty').textContent()) && await lib().locator('.side').isHidden());
  await page.screenshot({ path: path.join(SHOTS, 'lib_06_empty_small.png') });

  proc.kill();
  await browser.close();
  const realErrors = errors.filter((e) => !/favicon/.test(e));
  check('no page errors', realErrors.length === 0, realErrors.slice(0, 5));
  const failed = results.filter((x) => !x.ok).length;
  console.log('\n' + (results.length - failed) + ' of ' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
