// Checks the Preview Lab on the real Aether server and the real files in lab/, in a headless browser with no sound.
// The server is started from an exe (AETHER_EXE, default build\Release\Aether.exe) with --serve, or under wine in the
// cloud with AETHER_RUN="wine64". The lab folder is copied to a temp folder first, so the hot-reload check can edit files.
//   node tests/lab_check.js [--shots folder]
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? path.resolve(process.argv[i + 1]) : fallback; };
const SHOTS = arg('--shots', path.join(ROOT, 'build', 'lab-shots'));
const EXE = process.env.AETHER_EXE || path.join(ROOT, 'build', 'Release', 'Aether.exe');
const RUN = process.env.AETHER_RUN || '';  // e.g. "/usr/lib/wine/wine64" to run a Windows exe on Linux
const winPath = (p) => (RUN ? 'Z:' + p.replace(/\//g, '\\') : p);
const childEnv = (extra) => { const e = { ...process.env, ...extra }; if (RUN) { delete e.TMPDIR; delete e.TEMP; delete e.TMP; } return e; };

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
}
function get(url, headers) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

// STUB: every sound the page asks for is recorded instead of played.
const STUBS = `(() => {
  window.__buffers = [];
  class Ctx { constructor() { this.sampleRate = 44100; this.state = 'running'; this.destination = {}; }
    resume() {} createBuffer(c, n) { const b = { n, copyToChannel() {} }; window.__buffers.push(n); return b; }
    createBufferSource() { return { connect() {}, start() { window.__started = (window.__started || 0) + 1; } }; } }
  window.AudioContext = Ctx; window.webkitAudioContext = Ctx;
})();`;

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-lab-'));
  const labDir = path.join(tmp, 'lab');
  copyDir(path.join(ROOT, 'lab'), labDir);
  const data = path.join(tmp, 'data');
  fs.mkdirSync(data);
  const cmd = RUN ? RUN.split(' ') : [];
  const exe = EXE;
  const proc = spawn(cmd.length ? cmd[0] : exe, cmd.length ? [...cmd.slice(1), exe, '--serve', '--data', winPath(data)] : ['--serve', '--data', data],
    { env: childEnv({ AETHER_LAB: winPath(labDir), AETHER_API_BASE: 'http://127.0.0.1:9' }), stdio: 'ignore' });
  let base = '';
  for (let i = 0; i < 400 && !base; i++) {
    await sleep(100);
    try { const run = JSON.parse(fs.readFileSync(path.join(data, 'run.json'), 'utf8')); base = String(run.url || '').replace(/\/$/, ''); } catch (err) { /* not yet */ }
  }
  check('the server started', !!base, base);
  if (!base) { proc.kill(); process.exit(1); }

  // ---- the routes, on the real server ----
  const stamp = await get(base + '/lab/_stamp');
  check('/lab/_stamp answers with a stamp and a file count', stamp.status === 200 && JSON.parse(stamp.body).files > 20, stamp.body.toString().slice(0, 100));
  const list = JSON.parse((await get(base + '/lab/_list')).body.toString());
  check('/lab/_list lists the 2 previews with their titles', list.previews.length === 2 && list.previews.some((p) => p.id === 'call-strip-looks' && p.title === 'Call strip looks') && list.previews.some((p) => p.id === 'typing-sounds'), list);
  const html = await get(base + '/lab/lab.html');
  check('lab.html is served as html with its own page rules', html.status === 200 && /text\/html/.test(html.headers['content-type']) && /frame-ancestors 'self'/.test(html.headers['content-security-policy']) && /no-store/.test(html.headers['cache-control']), html.headers);
  for (const bad of ['/lab/../src/app.cpp', '/lab/%2e%2e/src/app.cpp', '/lab/previews/../../src/app.cpp', '/lab/..%5csrc%5capp.cpp', '/lab/.hidden', '/lab/C:/Windows/win.ini', '/lab/nothing.html', '/lab/lab.html%00.png', '/lab/previews/', '/lab/lab.exe']) {
    const r = await get(base + bad).catch(() => ({ status: 0, body: Buffer.alloc(0) }));
    check('refuses ' + bad, r.status === 404 || r.status === 400 || r.status === 403, r.status);
  }
  const badHost = await get(base + '/lab/lab.html', { host: 'evil.example' });
  check('refuses another host name', badHost.status === 403, badHost.status);
  const big = await get(base + '/lab/forge/vendor/three.module.js');
  check('a 1 MB file arrives whole', big.status === 200 && big.body.length === fs.statSync(path.join(labDir, 'forge/vendor/three.module.js')).size, big.body.length);
  const api = await get(base + '/api/state');
  check('the API still wants its token', api.status === 403, api.status);

  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(STUBS);
  await context.addInitScript(() => { try { if (location.pathname === '/') localStorage.setItem('aether.welcome.hidden', '1'); } catch (e) { /* storage off */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('page: ' + e.message));

  // ---- inside Aether: the Lab button opens the lab over the app ----
  await page.goto(base + '/');
  await page.waitForSelector('#btn-lab:not([hidden])', { timeout: 15000 }).catch(() => {});
  check('the Lab button shows when a lab folder exists', await page.locator('#btn-lab').isVisible());
  await page.screenshot({ path: path.join(SHOTS, 'lab_00_app_button.png') });
  await page.click('#btn-lab');
  await page.waitForSelector('#lab-modal:not([hidden])');
  const frame = page.frameLocator('#lab-frame');
  await frame.locator('.lab-item').first().waitFor({ timeout: 10000 });
  check('the lab opens over the app and lists its previews', (await frame.locator('.lab-item').count()) === 3);
  await sleep(1200);
  const labFrame = page.frames().find((f) => f.url().includes('/lab/lab.html'));
  const stageFrame = () => page.frames().find((f) => f.url().includes('/lab/frame.html'));
  check('the first preview opened by itself', !!stageFrame());
  await page.screenshot({ path: path.join(SHOTS, 'lab_01_open.png') });

  // ---- call strip looks ----
  const csl = stageFrame();
  await csl.waitForFunction(() => window.__csl && document.querySelectorAll('.strip').length === 2, null, { timeout: 15000 });
  for (const id of ['pencil', 'forge', 'marker']) {
    await csl.evaluate((x) => window.__csl.pick(x), id);
    await csl.evaluate(() => window.__csl.setSpeaking(true));
    // turn auto-talk off so the picture shows Aether speaking
    await csl.evaluate(() => { document.querySelectorAll('button').forEach((b) => { if (/Auto talk: on/.test(b.textContent)) b.click(); }); window.__csl.setSpeaking(true); });
    await sleep(id === 'forge' ? 2200 : 900);
    const info = await csl.evaluate(() => {
      const strip = document.querySelector('.strip');
      const slot = strip.querySelector('.slot');
      const c = slot.querySelector('canvas, svg');
      let painted = 0;
      const cv = document.querySelector('.strip .slot canvas');
      if (cv) { try { const g = cv.getContext('2d'); if (g) { const d = g.getImageData(0, 0, cv.width, cv.height).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 20) painted++; } } catch (e) { painted = -1; } }
      const svgPaths = strip.querySelectorAll('.slot svg path').length;
      return { painted, svgPaths, w: strip.getBoundingClientRect().width, slotW: slot.getBoundingClientRect().width, hasWave: !!strip.querySelector('.wavebox canvas, .wavebox svg') };
    });
    check('look "' + id + '" draws its planet and wave', info.hasWave && info.slotW > 30 && (info.painted > 50 || info.svgPaths >= 4 || id === 'forge'), info);
    await page.screenshot({ path: path.join(SHOTS, 'lab_02_look_' + id + '.png') });
  }
  // the 3D look really drew something (WebGL canvas has colour in it)
  await csl.evaluate(() => window.__csl.pick('forge'));
  await sleep(2500);
  const gl = await csl.evaluate(() => {
    const c = document.querySelector('.strip .slot canvas');
    const t = document.createElement('canvas'); t.width = c.width; t.height = c.height;
    const g = t.getContext('2d'); g.drawImage(c, 0, 0);
    const d = g.getImageData(0, 0, t.width, t.height).data; let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 20) n++;
    return n;
  });
  check('the Forge planet is really drawn in 3D', gl > 800, gl);
  const looksBefore = await csl.evaluate(() => window.__csl.state.look);
  check('the three looks can be picked', looksBefore === 'forge');

  // ---- typing sounds ----
  await labFrame.evaluate(() => window.AetherLab.open('typing-sounds'));
  await sleep(800);
  const ts = stageFrame();
  await ts.waitForFunction(() => window.__ts, null, { timeout: 10000 });
  const startedBefore = await page.frames().find((f) => f.url().includes('/lab/lab.html')).evaluate(() => window.__started || 0);
  await ts.locator('textarea').first().click();
  await page.keyboard.type('hello world', { delay: 30 });
  await sleep(300);
  const turns = await ts.evaluate(() => window.__ts.state.played.slice());
  check('take turns: 11 key presses play 1,2,3,1,2,3,1,2,3,1,2', JSON.stringify(turns) === JSON.stringify([1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2]), turns);
  const started = await labFrame.evaluate(() => window.__started || 0);
  check('the lab played one sound for each press', started - startedBefore === 11, started - startedBefore);
  await ts.evaluate(() => { document.querySelectorAll('button.pill').forEach((b) => { if (b.textContent === 'Random') b.click(); }); window.__ts.state.played.length = 0; });
  await ts.locator('textarea').first().click();
  await page.keyboard.type('abcdefghijklmnopqrstuvwxyzabcdefghij', { delay: 12 });
  const rnd = await ts.evaluate(() => window.__ts.state.played.slice());
  let repeats = 0; for (let i = 1; i < rnd.length; i++) if (rnd[i] === rnd[i - 1]) repeats++;
  check('random: all 3 sounds are used and none repeats at once', repeats === 0 && new Set(rnd).size === 3 && rnd.length === 36, { repeats, rnd: rnd.length });
  await ts.evaluate(() => { document.querySelectorAll('button.pill').forEach((b) => { if (b.textContent === 'By key') b.click(); }); window.__ts.state.played.length = 0; });
  await ts.locator('textarea').first().click();
  await page.keyboard.type('a b', { delay: 400 });
  await page.keyboard.press('Enter');
  const byKey = await ts.evaluate(() => window.__ts.state.played.slice());
  check('by key: slow letter = 2, space = 1, Enter = 3', JSON.stringify(byKey) === JSON.stringify([2, 1, 2, 3]), byKey);
  // a sound edited by hand
  await sleep(300);  // let the Enter sound from the line above arrive first
  const startedB = await labFrame.evaluate(() => window.__started || 0);
  await ts.evaluate(() => { [...document.querySelectorAll('button.pill')].find((b) => b.textContent === 'Play it').click(); });
  await sleep(200);
  const startedA = await labFrame.evaluate(() => window.__started || 0);
  check('an edited sound plays', startedA === startedB + 1, { startedB, startedA, msg: await ts.evaluate(() => document.querySelector('.bad').textContent) });
  await ts.evaluate(() => { const a = document.querySelector('.edit textarea'); a.value = '{ nope'; [...document.querySelectorAll('button.pill')].find((b) => b.textContent === 'Play it').click(); });
  check('a broken sound shows a message, not a crash', /JSON|Unexpected|position/i.test(await ts.evaluate(() => document.querySelector('.bad').textContent)));
  await page.screenshot({ path: path.join(SHOTS, 'lab_03_typing.png') });

  // ---- hot reload: save a file, the preview changes by itself ----
  const prev = path.join(labDir, 'previews', 'typing-sounds', 'preview.js');
  fs.writeFileSync(prev, fs.readFileSync(prev, 'utf8').replace("'Typing sounds'", "'Typing sounds (edited)'"));
  await labFrame.waitForFunction(() => /Saved, reloaded/.test(document.querySelector('#lab-status').textContent), null, { timeout: 8000 }).catch(() => {});
  await sleep(700);
  const title = await stageFrame().evaluate(() => document.querySelector('h2').textContent).catch(() => '');
  check('saving a file reloads the preview by itself', title === 'Typing sounds (edited)', title);
  // a new preview folder shows up in the list with no restart
  fs.mkdirSync(path.join(labDir, 'previews', 'my-test'));
  fs.writeFileSync(path.join(labDir, 'previews', 'my-test', 'preview.json'), '{"title":"My test","about":"made while the lab was open"}');
  fs.writeFileSync(path.join(labDir, 'previews', 'my-test', 'preview.js'), "Lab.stage.appendChild(Lab.el('h2','','hello from my test'));");
  await sleep(2000);
  check('a new preview folder appears in the list', (await labFrame.locator('.lab-item').count()) === 4);
  await labFrame.locator('.lab-item', { hasText: 'My test' }).click();
  await sleep(700);
  check('and it runs', (await stageFrame().evaluate(() => document.querySelector('h2').textContent)) === 'hello from my test');
  // a broken preview shows its error and the lab keeps working
  fs.writeFileSync(path.join(labDir, 'previews', 'my-test', 'preview.js'), "throw new Error('oops in my test');");
  await sleep(2200);
  check('a broken preview shows its error and the lab goes on', /oops in my test/.test(await labFrame.evaluate(() => document.querySelector('#lab-status').textContent)) && (await labFrame.locator('.lab-item').count()) === 4);
  await page.screenshot({ path: path.join(SHOTS, 'lab_04_error.png') });
  fs.rmSync(path.join(labDir, 'previews', 'my-test'), { recursive: true });
  await sleep(2000);
  check('a removed preview leaves the list', (await labFrame.locator('.lab-item').count()) === 3);

  // ---- Forge 3D inside the lab ----
  await labFrame.locator('.lab-item', { hasText: 'Forge 3D' }).click();
  await sleep(4000);
  const forge = page.frames().find((f) => f.url().includes('/lab/forge/index.html'));
  check('Forge 3D opens inside the lab', !!forge);
  if (forge) {
    const ready = await forge.waitForSelector('canvas', { timeout: 20000 }).then(() => true).catch(() => false);
    check('Forge 3D draws its 3D view', ready);
    const input = forge.locator('#prompt');
    check('Forge 3D has its prompt box', (await input.count()) > 0);
    if ((await input.count()) > 0) {
      await input.fill('a coffee mug');
      await input.press('Enter');
      await sleep(4000);
    }
    await page.screenshot({ path: path.join(SHOTS, 'lab_05_forge.png') });
  }
  // ---- close ----
  await labFrame.locator('.lab-title').click();
  await page.keyboard.press('Escape');
  await sleep(300);
  check('Esc closes the lab', await page.locator('#lab-modal').isHidden());
  await page.keyboard.press('Control+Shift+L');
  check('Ctrl+Shift+L opens it again', await page.locator('#lab-modal').isVisible());
  await page.click('#lab-frame', { position: { x: 700, y: 20 } }).catch(() => {});
  await page.keyboard.press('Control+Shift+L');
  await context.close();

  // ---- no lab folder: no button ----
  proc.kill();
  const data2 = path.join(tmp, 'data2'); fs.mkdirSync(data2);
  const proc2 = spawn(cmd.length ? cmd[0] : exe, cmd.length ? [...cmd.slice(1), exe, '--serve', '--data', winPath(data2)] : ['--serve', '--data', data2],
    { env: childEnv({ AETHER_LAB: winPath(path.join(tmp, 'nothing-here')), AETHER_API_BASE: 'http://127.0.0.1:9' }), stdio: 'ignore' });
  let base2 = '';
  for (let i = 0; i < 400 && !base2; i++) { await sleep(100); try { base2 = String(JSON.parse(fs.readFileSync(path.join(data2, 'run.json'), 'utf8')).url || '').replace(/\/$/, ''); } catch (err) { /* not yet */ } }
  const ctx2 = await browser.newContext(); const p2 = await ctx2.newPage();
  await p2.goto(base2 + '/'); await sleep(2500);
  check('no lab folder = no Lab button', await p2.locator('#btn-lab').isHidden());
  check('no lab folder = /lab/ is 404', (await get(base2 + '/lab/lab.html')).status === 404);
  proc2.kill();
  await browser.close();

  const realErrors = errors.filter((e) => !/favicon/.test(e));
  check('no page errors', realErrors.length === 0, realErrors.slice(0, 5));
  const failed = results.filter((r) => !r.ok).length;
  console.log('\n' + (results.length - failed) + ' of ' + results.length + ' checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
