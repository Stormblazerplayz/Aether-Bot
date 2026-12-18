// Checks the Models tab in Aether's bottom-right pane (next to Notes, Sounds, Dashboards) on the real server and the real page.
// Same set-up as lab_check.js: AETHER_EXE, optional AETHER_RUN (wine), CHROME. Pictures go to --shots.
//   node tests/models_pane_check.js [--shots folder]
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
const SHOTS = arg('--shots', path.join(ROOT, 'build', 'models-pane-shots'));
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
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const sq = (i) => ({ name: 'part', vertices: [i, 0, 0, i + 1, 0, 0, i + 1, 1, 0, i, 1, 0, i, 0, 1, i + 1, 0, 1, i + 1, 1, 1, i, 1, 1], indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3] });
// a real picture: a 2x2 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHhgCAh6X4CYAAAAASUVORK5CYII=';

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const Lib = await import(pathToFileURL(path.join(ROOT, 'lab', 'library.js')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-pane-'));
  const labDir = path.join(tmp, 'lab');
  copyDir(path.join(ROOT, 'lab'), labDir);
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  const cmd = RUN ? RUN.split(' ') : [];
  const proc = spawn(cmd.length ? cmd[0] : EXE, cmd.length ? [...cmd.slice(1), EXE, '--serve', '--data', winPath(data)] : ['--serve', '--data', data],
    { env: childEnv({ AETHER_LAB: winPath(labDir), AETHER_API_BASE: 'http://127.0.0.1:9' }), stdio: 'ignore' });
  let base = '';
  for (let i = 0; i < 400 && !base; i++) { await sleep(100); try { base = String(JSON.parse(fs.readFileSync(path.join(data, 'run.json'), 'utf8')).url || '').replace(/\/$/, ''); } catch { /* not yet */ } }
  check('the server started', !!base, base);
  if (!base) { proc.kill(); process.exit(1); }
  const W = { 'Content-Type': 'application/json', Origin: base, 'X-Aether-Lab': '1' };
  const put = async (prompt, n, extra) => {
    const rec = Lib.makeRecord({ prompt, parts: [sq(n), sq(n + 3)], thumb: PNG, thumbV: 2, ...extra });
    const r = await request('PUT', base + '/lab/_models/' + rec.card.id, W, JSON.stringify({ meta: rec.card, model: rec.model }));
    return { id: rec.card.id, status: r.status };
  };

  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
  await context.addInitScript(() => { try { if (location.pathname === '/') { localStorage.setItem('aether.welcome.hidden', '1'); localStorage.setItem('aether.tasksOpen', '1'); } } catch (e) { /* storage off */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('page: ' + e.message));

  // ---- empty first ----
  await page.goto(base + '/');
  await page.waitForSelector('#rtabs', { state: 'visible', timeout: 15000 }).catch(() => {});
  const tabs = await page.locator('#rtabs button').allTextContents();
  check('the bottom pane has a Models tab next to Notes, Sounds, Dashboards', tabs.join() === 'Notes,Sounds,Models,Dashboards', tabs);
  await page.locator('#rtabs button[data-rtab="models"]').click();
  await sleep(600);
  check('an empty library says what to do and offers Forge 3D', /No models yet/.test(await page.locator('#models-body').textContent()) && (await page.locator('#models-body .mdl-btn', { hasText: 'Open Forge 3D' }).count()) === 1);
  check('the other panes are hidden while Models shows', await page.locator('#notes-body').isHidden() && await page.locator('#sounds-body').isHidden() && await page.locator('#models-body').isVisible());
  await page.screenshot({ path: path.join(SHOTS, 'pane_00_empty.png') });

  // ---- some models arrive (the pane notices by itself) ----
  const a = await put('a red sports car', 0), b = await put('a wooden chair with four legs', 5), c = await put('a stone castle tower', 9, { tags: ['stone', 'tower'] });
  check('3 models were saved through the server', a.status === 200 && b.status === 200 && c.status === 200, [a, b, c]);
  await page.waitForSelector('#models-body .mdl', { timeout: 9000 });
  check('the pane shows new models by itself within a few seconds', (await page.locator('#models-body .mdl').count()) === 3);
  const names = await page.locator('#models-body .mdl-text strong').allTextContents();
  check('rows show the names, newest first', names.length === 3 && names[0] === 'A stone castle tower', names);
  check('each row has its picture', (await page.locator('#models-body .mdl-pic').evaluateAll((els) => els.every((e) => /^url\("data:image\/png/.test(e.style.backgroundImage)))));
  const meta = await page.locator('#models-body .mdl-text small').first().textContent();
  check('a row says parts and triangles', /2 parts · 24 triangles/.test(meta), meta);
  await page.screenshot({ path: path.join(SHOTS, 'pane_01_list.png') });

  // ---- search and tags ----
  await page.locator('.mdl-search').fill('chair');
  await sleep(300);
  check('searching "chair" leaves one row', (await page.locator('#models-body .mdl').count()) === 1 && (await page.evaluate(() => document.activeElement.className)) === 'mdl-search');
  await page.locator('.mdl-search').fill('zzz');
  await sleep(200);
  check('a search with no match says so', /Nothing matches/.test(await page.locator('#models-body').textContent()));
  await page.locator('.mdl-search').fill('');
  await sleep(200);
  await page.locator('.mdl-chip', { hasText: 'tower' }).click();
  check('a tag chip filters', (await page.locator('#models-body .mdl').count()) === 1);
  await page.locator('.mdl-chip.on').click();
  check('clicking the chip again clears it', (await page.locator('#models-body .mdl').count()) === 3);

  // ---- open a model: rename, tag, favourite ----
  await page.locator('#models-body .mdl-head', { hasText: 'wooden chair' }).click();
  await sleep(200);
  check('a row opens to show its picture, name, tags and buttons', (await page.locator('.mdl.open .mdl-big').count()) === 1 && (await page.locator('.mdl.open .mdl-field').count()) === 2 && (await page.locator('.mdl.open .mdl-btn').count()) === 5);
  await page.screenshot({ path: path.join(SHOTS, 'pane_02_open.png') });
  await page.locator('.mdl.open .mdl-field').first().fill('Dining chair');
  await page.locator('.mdl.open .mdl-field').first().press('Tab');
  await sleep(600);
  let cards = JSON.parse((await request('GET', base + '/lab/_models')).body).models;
  check('a rename reaches the files on disk', cards.some((x) => x.name === 'Dining chair'), cards.map((x) => x.name));
  await page.locator('.mdl.open .mdl-field').nth(1).fill('Furniture, Wood');
  await page.locator('.mdl.open .mdl-field').nth(1).press('Tab');
  await sleep(600);
  cards = JSON.parse((await request('GET', base + '/lab/_models')).body).models;
  check('tags are saved lower case', cards.find((x) => x.name === 'Dining chair').tags.join() === 'furniture,wood');
  await page.locator('.mdl.open .mdl-btn', { hasText: 'Favourite' }).click();
  await sleep(600);
  cards = JSON.parse((await request('GET', base + '/lab/_models')).body).models;
  check('favourite is saved', cards.find((x) => x.name === 'Dining chair').fav === true);
  await page.locator('.mdl-star').click();
  await sleep(200);
  check('the star filter shows only favourites', (await page.locator('#models-body .mdl').count()) === 1);
  await page.locator('.mdl-star').click();
  await sleep(200);

  // ---- OBJ ----
  await page.locator('#models-body .mdl-head', { hasText: 'Dining chair' }).click().catch(() => {});
  await sleep(200);
  if ((await page.locator('.mdl.open').count()) === 0) await page.locator('#models-body .mdl-head', { hasText: 'Dining chair' }).click();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.locator('.mdl.open .mdl-btn', { hasText: 'Save OBJ' }).click()]);
  const obj = fs.readFileSync(await dl.path(), 'utf8').split('\n');
  check('Save OBJ gives a file with both parts (16 corners, 24 triangles)', dl.suggestedFilename() === 'Dining_chair.obj' && obj.filter((l) => l.startsWith('v ')).length === 16 && obj.filter((l) => l.startsWith('f ')).length === 24, dl.suggestedFilename());

  // ---- see in 3D opens the library in the Lab with that model selected ----
  await page.locator('.mdl.open .mdl-btn', { hasText: 'See in 3D' }).click();
  await page.waitForSelector('#lab-modal:not([hidden])', { timeout: 8000 });
  await sleep(4500);
  const labFrame = page.frames().find((f) => f.url().includes('model-library'));
  check('See in 3D opens the Lab on the model library', !!labFrame, page.frames().map((f) => f.url()));
  if (labFrame) {
    await labFrame.waitForSelector('.tile.on', { timeout: 8000 }).catch(() => {});
    check('and that model is the selected one', /Dining chair/.test(await labFrame.locator('.tile.on b').textContent().catch(() => '')));
  }
  await page.screenshot({ path: path.join(SHOTS, 'pane_03_lab.png') });
  await page.keyboard.press('Escape');
  await sleep(300);
  await page.evaluate(() => document.querySelector('#lab-modal').hidden = true);

  // ---- delete asks first ----
  await page.locator('#rtabs button[data-rtab="notes"]').click();
  await page.locator('#rtabs button[data-rtab="models"]').click();
  await sleep(600);
  await page.locator('#models-body .mdl-head', { hasText: 'sports car' }).click();
  await page.locator('.mdl.open .mdl-btn', { hasText: 'Delete' }).click();
  check('Delete asks first and nothing is gone yet', (await page.locator('.mdl.open .mdl-btn', { hasText: 'Yes, delete' }).count()) === 1 && JSON.parse((await request('GET', base + '/lab/_models')).body).models.length === 3);
  await page.locator('.mdl.open .mdl-btn', { hasText: 'Keep it' }).click();
  check('Keep it cancels', (await page.locator('.mdl.open .mdl-btn', { hasText: 'Yes, delete' }).count()) === 0);
  await page.locator('.mdl.open .mdl-btn', { hasText: 'Delete' }).click();
  await page.locator('.mdl.open .mdl-btn', { hasText: 'Yes, delete' }).click();
  await sleep(700);
  check('Yes, delete removes the files and the row', JSON.parse((await request('GET', base + '/lab/_models')).body).models.length === 2 && (await page.locator('#models-body .mdl').count()) === 2);
  check('the 2 files of that model are gone from the data folder', fs.readdirSync(path.join(data, 'models')).length === 4, fs.readdirSync(path.join(data, 'models')));

  // ---- small window ----
  await page.setViewportSize({ width: 1100, height: 620 });
  await sleep(500);
  await page.locator('#models-body .mdl-head').first().click();
  await sleep(300);
  await page.screenshot({ path: path.join(SHOTS, 'pane_04_small.png') });
  const overflow = await page.locator('#models-body').evaluate((e) => e.scrollWidth <= e.clientWidth + 1);
  check('nothing spills sideways in a small window', overflow);

  proc.kill();
  await browser.close();
  const realErrors = errors.filter((e) => !/favicon/.test(e));
  check('no page errors', realErrors.length === 0, realErrors.slice(0, 5));
  const failed = results.filter((x) => !x.ok).length;
  console.log('\n' + (results.length - failed) + ' of ' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
