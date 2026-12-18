// Checks the Sound library in Settings on the real page files (web/): it lists the real starting sounds (the
// bundled Brawl Bots and Aether sets), search words must all match, the source list filters, Show more pages,
// Play fetches the sound with the page's token and a second press stops it, Remove asks first, adding a folder
// shows the library filling up, and errors show the server's words. The server is a small in-memory stand-in.
//
//   node tests/sounds_check.js [--shots folder]
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const at = process.argv.indexOf('--shots');
const SHOTS = path.resolve(at > 0 ? process.argv[at + 1] : path.join(ROOT, 'screenshots'));
const TOKEN = 'test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';
const CLAUDE = 'claude-plan:claude-sonnet-5-5';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

const SETS = path.join(ROOT, 'presets', 'sound-sets');

function loadSets() {
  const out = [];
  for (const dir of fs.readdirSync(SETS)) {
    const manifest = JSON.parse(fs.readFileSync(path.join(SETS, dir, 'manifest.json'), 'utf8'));
    for (const m of manifest) {
      const bytes = fs.readFileSync(path.join(SETS, dir, m.file));
      const ext = m.file.split('.').pop();
      const tags = Array.isArray(m.tags) ? m.tags : m.tags.split(/\s+/).filter(Boolean);
      const id = require('node:crypto').createHash('md5').update(bytes).digest('hex');
      out.push({ id, name: m.name, tags, description: m.description || '', source: m.source, ext, bytes: bytes.length, seconds: 0.5, created: '', uses: 0, file: path.join(SETS, dir, m.file) });
    }
  }
  return out;
}

const words = (t) => t.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function startApi(port) {
  const model = { sounds: loadSets(), requests: [], removed: [], imports: [], busyPolls: 0, failImport: false };
  const chat = { id: MAIN, botId: LIGHTNING, model: CLAUDE, title: 'Aether', helloed: true, messages: [{ id: 'h1', role: 'assistant', text: 'Hi, I am Aether.' }] };
  const listing = (q, source, limit) => {
    const ws = words(q);
    const hits = model.sounds.filter((s) => (!source || s.source === source) &&
      ws.every((w) => (s.name + ' ' + s.tags.join(' ') + ' ' + s.description + ' ' + s.source).toLowerCase().includes(w)));
    const sources = {};
    for (const s of model.sounds) sources[s.source] = (sources[s.source] || 0) + 1;
    return { sounds: hits.slice(0, limit).map(({ file, ...rest }) => rest), total: model.sounds.length, sources, busy: model.busyPolls > 0 };
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const json = (code, value) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(value));
      };
      if (url.pathname === '/__failimport') { model.failImport = true; return json(200, {}); }
      if (!url.pathname.startsWith('/api/')) {
        const file = url.pathname === '/' ? path.join(WEB, 'index.html') : path.join(WEB, url.pathname.replace('/static/', ''));
        if (!file.startsWith(WEB) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
        const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html';
        let text = fs.readFileSync(file, 'utf8');
        if (file.endsWith('index.html')) text = text.replace('__TOKEN__', TOKEN);
        res.writeHead(200, { 'content-type': type + '; charset=utf-8' });
        return res.end(text);
      }
      if (req.headers['x-aether-token'] !== TOKEN) return json(403, { error: 'no token' });
      const p = url.pathname;
      if (p === '/api/state') {
        return json(200, { version: '1.0.0', hasKey: false, keyError: null, colors: ['aqua'],
          models: [{ id: CLAUDE, label: 'Sonnet 5.5', note: 'Your Claude plan' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: 'claude-haiku-5-5', builtin: 'lightning', instructions: '' }] });
      }
      if (p === '/api/settings') return json(200, { profile: {}, systemPrompt: '', maxSystemPromptChars: 20000 });
      if (p === '/api/sounds') {
        if (model.busyPolls > 0) model.busyPolls--;
        return json(200, listing(url.searchParams.get('q') || '', url.searchParams.get('source') || '', Number(url.searchParams.get('limit') || 60)));
      }
      if (p.startsWith('/api/sounds/') && req.method === 'GET') {
        const [id, ext] = p.slice(12).split('.');
        const found = model.sounds.find((s) => s.id === id && s.ext === ext);
        model.requests.push(p);
        if (!found) return json(404, { error: 'That sound is gone.' });
        res.writeHead(200, { 'content-type': 'audio/wav' });
        return res.end(fs.readFileSync(found.file));
      }
      if (p === '/api/sounds/remove') {
        const id = JSON.parse(body).id;
        model.removed.push(id);
        model.sounds = model.sounds.filter((s) => s.id !== id);
        return json(200, listing('', '', 60));
      }
      if (p === '/api/sounds/import') {
        const data = JSON.parse(body);
        if (model.failImport) { model.failImport = false; return json(400, { error: 'That folder was not found on this PC.', code: 'bad_request' }); }
        model.imports.push(data);
        model.busyPolls = 3;
        model.sounds.push({ id: 'f'.repeat(32), name: 'Menu click', tags: ['ui', 'click'], description: '', source: 'Added by you', ext: 'wav', bytes: 10, seconds: 0.2, created: '', uses: 0, file: model.sounds[0].file });
        return json(200, { ...listing('', '', 60), busy: true });
      }
      if (p === '/api/chats/' + MAIN + '/update' || p === '/api/chat' || p === '/api/chats/' + MAIN) return json(200, chat);
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools') return json(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent') return json(200, { running: false, permissions: {}, threads: [], pending: [], due: [], needsYou: 0 });
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, model })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18812;
  const { server, model } = await startApi(port);
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => {
    localStorage.setItem('aether.welcome.hidden', '1');
    window.__pauses = 0;
    const pause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.pause = function () { window.__pauses++; return pause.apply(this, arguments); };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const rows = () => page.locator('#sound-list .sound-item').count();
  const stats = () => page.locator('#sound-stats').innerText();
  const settle = () => page.waitForTimeout(450);
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-settings');
    await page.click('#btn-settings');
    await page.waitForFunction(() => document.querySelectorAll('#sound-list .sound-item').length > 0);
    const total = model.sounds.length;
    const brawl = model.sounds.filter((s) => s.source === 'Brawl Bots').length;
    const aether = model.sounds.filter((s) => s.source === 'Aether').length;
    check('the real starting sets are 103 sounds: 84 Brawl Bots + 19 Aether', total === 103 && brawl === 84 && aether === 19, { total, brawl, aether });
    check('the stats line counts them by source', (await stats()).startsWith('103 sounds') && (await stats()).includes('Brawl Bots 84') && (await stats()).includes('Aether 19'), await stats());
    check('the first page shows 40 and a Show more button', (await rows()) === 40 && await page.locator('#sound-more').isVisible());
    await page.click('#sound-more');
    await page.waitForFunction(() => document.querySelectorAll('#sound-list .sound-item').length === 80);
    await page.click('#sound-more');
    await page.waitForFunction(() => document.querySelectorAll('#sound-list .sound-item').length === 103);
    check('Show more pages through all 103 and then hides itself', (await rows()) === 103 && !(await page.locator('#sound-more').isVisible()));

    // search: every word must match
    await page.fill('#sound-q', 'explosion');
    await settle();
    const exp = await rows();
    check('searching shows only matching sounds', exp > 0 && exp < 103, exp);
    await page.fill('#sound-q', 'typing aether');
    await settle();
    check('every word must match (typing + aether = 4 interface sounds)', (await rows()) === 4, await rows());
    await page.fill('#sound-q', 'zzzzqq');
    await settle();
    check('no match says so in plain words', (await page.locator('#sound-list').innerText()).includes('No sounds match') && (await rows()) === 0);
    await page.fill('#sound-q', '');
    await settle();
    check('clearing the search brings the list back', (await rows()) === 40);

    // source filter
    await page.selectOption('#sound-source', 'Aether');
    await settle();
    check('the source list filters to that source', (await rows()) === 19 && !(await page.locator('#sound-more').isVisible()));
    const opts = await page.locator('#sound-source option').allInnerTexts();
    check('the source list shows counts', opts.includes('Aether (19)') && opts.includes('Brawl Bots (84)'), opts);
    await page.locator('#sounds-sec h3').evaluate((n) => n.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: path.join(SHOTS, 'sound-library.png') });

    // play / stop
    const first = page.locator('#sound-list .sound-play').first();
    await first.click();
    await page.waitForFunction(() => document.querySelector('#sound-list .sound-play').classList.contains('on'));
    check('Play fetched the sound with the token and the button turns into Stop', model.requests.length === 1 && /^\/api\/sounds\/[0-9a-f]{32}\.wav$/.test(model.requests[0]) && (await first.innerText()) === '\u25A0', model.requests);
    await page.screenshot({ path: path.join(SHOTS, 'sound-library-playing.png') });
    await first.click();
    await page.waitForFunction(() => !document.querySelector('#sound-list .sound-play').classList.contains('on'));
    check('pressing it again stops it', (await first.innerText()) === '\u25B6');
    // only one plays at a time
    const second = page.locator('#sound-list .sound-play').nth(1);
    await first.click();
    await page.waitForFunction(() => document.querySelectorAll('#sound-list .sound-play.on').length === 1);
    await second.click();
    await page.waitForFunction(() => document.querySelectorAll('#sound-list .sound-play')[1].classList.contains('on'));
    check('starting another sound stops the first', (await page.locator('#sound-list .sound-play.on').count()) === 1 && !(await first.evaluate((n) => n.classList.contains('on'))));
    // closing Settings stops it
    const pausesBefore = await page.evaluate(() => window.__pauses);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#settings').hidden);
    check('closing Settings stops the sound', (await page.evaluate(() => window.__pauses)) === pausesBefore + 1);
    await page.click('#btn-settings');
    await page.waitForFunction(() => document.querySelectorAll('#sound-list .sound-item').length > 0);
    check('nothing is playing after it is reopened', (await page.locator('#sound-list .sound-play.on').count()) === 0);

    // remove asks first
    await page.fill('#sound-q', 'typing aether');
    await settle();
    const target = (await page.locator('#sound-list .sound-name').first().innerText());
    await page.locator('#sound-list .sound-del').first().click();
    await page.waitForSelector('#confirm:not([hidden])');
    check('Remove asks first and names the sound', (await page.locator('#confirm').innerText()).includes(target) && model.removed.length === 0);
    await page.click('#confirm-cancel');
    await settle();
    check('Cancel removes nothing', model.removed.length === 0 && (await rows()) === 4);
    await page.locator('#sound-list .sound-del').first().click();
    await page.waitForSelector('#confirm:not([hidden])');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelectorAll('#sound-list .sound-item').length === 3);
    check('confirming removes it from the server and the list', model.removed.length === 1 && model.sounds.length === 102);

    // add a folder
    await page.fill('#sound-q', '');
    await page.selectOption('#sound-source', '');
    await settle();
    await page.click('#sound-add');
    check('an empty folder box says what to type', (await page.locator('#sound-msg').innerText()).includes('Type the folder'));
    await page.evaluate(() => fetch('/__failimport'));
    await page.fill('#sound-folder', 'C:\\Nowhere');
    await page.click('#sound-add');
    await page.waitForFunction(() => document.querySelector('#sound-msg').textContent.includes('not found'));
    check('a folder that is not there shows the server\'s words and keeps the text', (await page.inputValue('#sound-folder')) === 'C:\\Nowhere' && (await page.locator('#sound-msg').getAttribute('class')).includes('err'));
    await page.fill('#sound-folder', 'C:\\Sounds');
    await page.click('#sound-add');
    await page.waitForFunction(() => document.querySelector('#sound-msg').textContent.includes('Copying'));
    check('adding a folder posts it as "Added by you"', model.imports.length === 1 && model.imports[0].folder === 'C:\\Sounds' && model.imports[0].source === 'Added by you');
    await page.waitForFunction(() => document.querySelector('#sound-stats').textContent.includes('adding more'));
    check('while it works the stats say "adding more..."', true);
    await page.waitForFunction(() => !document.querySelector('#sound-stats').textContent.includes('adding more'), null, { timeout: 15000 });
    check('it keeps checking until the library is done, then shows the new source', (await stats()).includes('Added by you 1') && (await page.locator('#sound-source option').allInnerTexts()).includes('Added by you (1)'), await stats());

    // a small window
    await page.setViewportSize({ width: 420, height: 800 });
    await page.locator('#sound-list').scrollIntoViewIfNeeded();
    const overflow = await page.evaluate(() => { const s = document.querySelector('#sounds-sec'); return s.scrollWidth > s.clientWidth + 1; });
    check('in a narrow window nothing sticks out sideways', !overflow);
    await page.locator('#sounds-sec h3').evaluate((n) => n.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: path.join(SHOTS, 'sound-library-narrow.png') });
  } catch (err) {
    check('the run finished', false, String(err && err.stack || err));
  }
  check('no page errors', errors.length === 0, errors);
  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(results.length - failed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
