// Checks the Corrections window on the real page files (web/). It covers the empty state, an add that is refused and then
// saved, the newest-first order, Mark fixed with a note that survives a refresh while typing, a picture that verifies a
// fixed correction, Reopen, the header badge, a failed read with Try again, Escape, a long rule and a 360 px window.
// It serves web/ and plays the server with an in-memory board that answers like src/app.cpp. Run from the project folder:
//
//   node tests/corrections_check.js [--shots folder]
//
// AETHER_WEB names another copy of web/ (used for the deliberate-break run). CHROME_PATH names a Chrome binary when
// Playwright's own browser is not installed.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.resolve(process.env.AETHER_WEB || path.join(ROOT, 'web'));
const at = process.argv.indexOf('--shots');
const SHOTS = path.resolve(at > 0 ? process.argv[at + 1] : path.join(ROOT, 'screenshots'));
const TOKEN = 'test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';
const zlib = require('node:zlib');

// CRC-32 for the PNG chunks.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// A PNG made here, with no image library, so the picture check sends and shows real pixels.
function makePng(width, height, pixel) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * stride + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // colour type: RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// The picture a person attaches: a dark panel with a teal-to-blue button, the kind of thing a fix looks like.
const PICTURE_W = 320;
const PICTURE_H = 180;
const PNG = makePng(PICTURE_W, PICTURE_H, (x, y) => {
  if (x >= 100 && x < 220 && y >= 68 && y < 112) {
    if (x < 102 || x >= 218 || y < 70 || y >= 110) return [40, 70, 80, 255];
    const t = (x - 100) / 120;
    return [Math.round(94 - 17 * t), Math.round(234 - 93 * t), Math.round(212 + 43 * t), 255];
  }
  return [11, 27, 36, 255];
});

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

// The same cleaning and messages as src/corrections.cpp (tidy, take, and the add, fix, reopen and verify rules).
function tidy(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/ +/g, ' ').trim();
}
function take(value, max, empty, label) {
  const text = tidy(value);
  if (!text) return { error: empty };
  if ([...text].length > max) return { error: label + ' is longer than ' + max + ' characters. Shorten it. Nothing was saved.' };
  return { text };
}

function startApi() {
  const log = { posts: [], gets: 0 };
  const board = { counter: 0, checks: 0, lastCheck: '', lastRules: 0, items: [] };
  const pictures = new Map();
  const state = { failing: false };  // while true, every read fails, so the error stays until the test clears it
  const view = () => {
    const counts = { open: 0, fixed: 0, verified: 0 };
    for (const it of board.items) counts[it.status] += 1;
    return { counter: board.counter, checks: board.checks, lastCheck: board.lastCheck, lastRules: board.lastRules,
      items: board.items.map((it) => Object.assign({}, it, { log: it.log.slice() })), counts,
      nextAnswerRules: Math.min(40, board.items.length), promptLimit: 40 };
  };
  function change(what, data) {
    const now = new Date().toISOString();
    if (what === 'add') {
      const fields = [['view', 200, 'Write where it happened first.', 'Where it happened'],
        ['problem', 400, 'Write what was wrong first.', 'What was wrong'], ['rule', 300, 'Write the rule first.', 'The rule']];
      const text = {};
      for (const [key, max, empty, label] of fields) {
        const r = take(data[key], max, empty, label);
        if (r.error) return r;
        text[key] = r.text;
      }
      board.counter += 1;
      const id = 'C' + board.counter;
      board.items.push({ id, created: now, view: text.view, problem: text.problem, rule: text.rule, status: 'open', fix: '', picture: '', updated: now, log: [now + ' logged'] });
      return { id };
    }
    const id = String(data.id || '');
    const it = board.items.find((x) => x.id === id);
    if (!it) return { error: 'There is no correction ' + id + '.' };
    if (what === 'fix') {
      if (it.status === 'verified') return { error: id + ' is verified already. Reopen it before you change the fix.' };
      const note = take(data.note, 400, 'Write what you changed first.', 'What you changed');
      if (note.error) return note;
      Object.assign(it, { status: 'fixed', fix: note.text, updated: now });
      it.log.push(now + ' fixed: ' + note.text);
      return { id };
    }
    if (what === 'reopen') {
      if (it.status === 'open') return { error: id + ' is open already.' };
      Object.assign(it, { status: 'open', updated: now });
      it.log.push(now + ' reopened');
      return { id };
    }
    if (what === 'verify') {
      if (it.status === 'verified') return { error: id + ' is verified already.' };
      if (it.status !== 'fixed') return { error: 'Mark ' + id + ' fixed before you attach a picture.' };
      const bytes = Buffer.from(String(data.data || ''), 'base64');
      if (!bytes.length) return { error: 'The picture data is damaged. Attach it again.' };
      if (bytes[0] !== 0x89 || bytes.toString('latin1', 1, 4) !== 'PNG') return { error: 'Only PNG, JPEG, GIF and WEBP pictures can be attached.' };
      const name = id + '-' + now.replace(/\D/g, '').slice(0, 14) + '.png';
      pictures.set(id, bytes);
      Object.assign(it, { status: 'verified', picture: name, updated: now });
      it.log.push(now + ' verified with picture ' + name);
      return { id };
    }
    return { error: 'Unknown change ' + what + '.' };
  }
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const send = (code, value) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(value));
      };
      if (!url.pathname.startsWith('/api/')) {
        const file = url.pathname === '/' ? path.join(WEB, 'index.html') : path.join(WEB, url.pathname.replace('/static/', ''));
        if (!file.startsWith(WEB) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
        const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html';
        let text = fs.readFileSync(file, 'utf8');
        if (file.endsWith('index.html')) text = text.replace('__TOKEN__', TOKEN);
        res.writeHead(200, { 'content-type': type + '; charset=utf-8' });
        return res.end(text);
      }
      if (req.headers['x-aether-token'] !== TOKEN) return send(403, { error: 'no token' });
      const p = url.pathname;
      const data = body ? JSON.parse(body) : {};
      if (p === '/api/state') {
        return send(200, { version: '1.0.0', hasKey: true, keyError: null, colors: ['aqua'],
          models: [{ id: 'claude-plan:claude-haiku-5-5', label: 'Haiku 5.5', note: 'Test model' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: 'claude-haiku-5-5', builtin: 'lightning', instructions: '' }] });
      }
      // The page also asks for these when it starts; they get the shapes the page reads, with nothing in them.
      if (p === '/api/connectors') return send(200, { connectors: [] });
      if (p === '/api/tools') return send(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/settings') return send(200, { profile: {} });
      if (p === '/api/work') return send(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent' && req.method === 'GET') return send(200, { running: false, permissions: {}, threads: [], pending: [], due: [], needsYou: 0 });
      if (p === '/api/chat' || p === '/api/chats/' + MAIN) {
        // One earlier message means the first-run welcome is not shown, so the window is what the test sees first.
        const earlier = { id: 'm1', role: 'user', text: 'Hello', attachments: [], ts: Date.now() };
        return send(200, { id: MAIN, botId: LIGHTNING, model: 'claude-plan:claude-haiku-5-5', title: 'Aether', messages: [earlier], helloed: true });
      }
      if (p === '/api/corrections' && req.method === 'GET') {
        log.gets += 1;
        if (state.failing) {
          return send(500, { error: 'The corrections could not be read. Nothing was changed.', code: 'storage' });
        }
        return send(200, view());
      }
      if (p.indexOf('/api/corrections/picture/') === 0) {
        const bytes = pictures.get(decodeURIComponent(p.slice('/api/corrections/picture/'.length)));
        if (!bytes) return send(404, { error: 'That picture is gone.', code: 'not_found' });
        res.writeHead(200, { 'content-type': 'image/png', 'x-content-type-options': 'nosniff' });
        return res.end(bytes);
      }
      if (p.indexOf('/api/corrections/') === 0) {
        const what = p.slice('/api/corrections/'.length);
        log.posts.push({ what, data });
        const out = change(what, data);
        if (out.error) return send(400, { error: out.error, code: 'bad_request' });
        return send(200, Object.assign(view(), { id: out.id }));
      }
      return send(200, {});
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, log, board, state })));
}

(async () => {
  const { server, log, board, state } = await startApi();
  const base = 'http://127.0.0.1:' + server.address().port;
  const executablePath = process.env.CHROME_PATH || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
  const browser = await chromium.launch({ executablePath });
  // Eastern time, so the dates in the pictures read as the app shows them to the person (EST, 12-hour clock).
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2, locale: 'en-US', timezoneId: 'America/New_York' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  fs.mkdirSync(SHOTS, { recursive: true });
  // A screenshot waits for the short message at the bottom to go, so no picture shows a stale message over the content.
  const settle = () => page.waitForFunction(() => document.querySelector('#toast').hidden, null, { timeout: 8000 }).catch(() => {});
  const shot = async (name) => {
    await settle();
    await page.screenshot({ path: path.join(SHOTS, name) });
  };
  const textOf = (sel) => page.locator(sel).first().textContent();
  const statusOf = (id) => textOf('.rule-item[data-id="' + id + '"] .rule-status');
  const groupsNow = () => page.$$eval('.rules-group', (list) => list.map((g) => ({
    title: g.querySelector('h4').textContent,
    ids: [...g.querySelectorAll('.rule-item')].map((li) => li.dataset.id),
  })));
  const waitMsg = (sel, re) => page.waitForFunction((a) => new RegExp(a.source).test(document.querySelector(a.sel).textContent),
    { sel, source: re.source });
  try {
    await page.goto(base + '/');
    await page.waitForFunction(() => typeof window.__rulesRefresh === 'function');
    await page.click('#btn-rules');
    await page.waitForFunction(() => !document.querySelector('#rules-empty').hidden);
    check('empty state says there are no corrections yet', (await textOf('#rules-empty')).includes('No corrections yet'));
    check('empty state shows no list', await page.locator('#rules-groups').isHidden());
    check('the page starts without an error message', !(await textOf('#toast')).includes('Cannot read'), await textOf('#toast'));
    check('badge is hidden with no open corrections', await page.locator('#rules-badge').isHidden());
    await shot('corrections-1-empty.png');

    // A refused add: no place given. Nothing is saved and the typed text stays.
    await page.fill('#rules-problem', 'The save button text was cut off');
    await page.fill('#rules-rule', 'Keep button labels whole');
    await page.click('#rules-add');
    await waitMsg('#rules-msg', /Write where/);
    check('a missing place is refused in words', (await textOf('#rules-msg')) === 'Write where it happened first.');
    check('the typed problem and rule are kept', (await page.inputValue('#rules-problem')) === 'The save button text was cut off' && (await page.inputValue('#rules-rule')) === 'Keep button labels whole');
    check('a refused add saves nothing', board.items.length === 0, board.items.length);
    await shot('corrections-2-add-error.png');

    await page.fill('#rules-view', 'Header');
    await page.click('#rules-add');
    await waitMsg('#rules-msg', /Saved as C1/);
    check('C1 is saved and the form is cleared', (await page.inputValue('#rules-view')) === '' && (await page.inputValue('#rules-problem')) === '' && (await page.inputValue('#rules-rule')) === '');
    check('the add sends the three fields', JSON.stringify(log.posts.at(-1)) === JSON.stringify({ what: 'add', data: { view: 'Header', problem: 'The save button text was cut off', rule: 'Keep button labels whole' } }), log.posts.at(-1));
    check('C1 is listed under Open', JSON.stringify(await groupsNow()) === JSON.stringify([{ title: 'Open (1)', ids: ['C1'] }]), await groupsNow());

    // A place longer than 200 characters is refused with the server's words; nothing is cut.
    await page.fill('#rules-view', 'x'.repeat(201));
    await page.fill('#rules-problem', 'Too long place');
    await page.fill('#rules-rule', 'Shorten the place');
    await page.click('#rules-add');
    await waitMsg('#rules-msg', /longer than 200/);
    check('a 201-character place is refused and kept whole', (await textOf('#rules-msg')) === 'Where it happened is longer than 200 characters. Shorten it. Nothing was saved.' && (await page.inputValue('#rules-view')).length === 201);
    check('the refused place saved nothing (still one item)', board.items.length === 1, board.items.length);

    await page.fill('#rules-view', 'Settings');
    await page.fill('#rules-problem', 'The save button is too small to press');
    await page.fill('#rules-rule', 'Make save buttons easy to press');
    await page.click('#rules-add');
    await waitMsg('#rules-msg', /Saved as C2/);
    await page.fill('#rules-view', 'Chat reply');
    await page.fill('#rules-problem', 'The reply repeated the question');
    await page.fill('#rules-rule', 'Answer first, then explain.');
    await page.click('#rules-add');
    await waitMsg('#rules-msg', /Saved as C3/);
    check('newest first inside Open', JSON.stringify((await groupsNow())[0].ids) === JSON.stringify(['C3', 'C2', 'C1']), await groupsNow());
    check('badge shows the 3 open corrections', (await textOf('#rules-badge')) === '3' && (await page.locator('#rules-badge').isVisible()));
    await shot('corrections-3-list.png');

    // Mark fixed needs a note. An empty note is refused and C1 stays open.
    await page.locator('.rule-item[data-id="C1"]').getByRole('button', { name: 'Mark fixed' }).click();
    await page.waitForSelector('.rules-fixform textarea');
    check('Mark fixed opens a note box and puts the cursor in it', await page.evaluate(() => document.activeElement && document.activeElement.tagName === 'TEXTAREA'));
    await page.click('.rules-fixform button[type="submit"]');
    await waitMsg('.rules-fixform .rule-msg', /Write what you changed/);
    check('an empty fix is refused in words', (await textOf('.rules-fixform .rule-msg')) === 'Write what you changed first.');
    check('C1 is still Open after the refused fix', (await statusOf('C1')) === 'Open');
    await shot('corrections-4-fix-refused.png');

    // A refresh while the person types keeps the same box and the same text.
    await page.fill('.rules-fixform textarea', 'Made the save button wider');
    await page.evaluate(() => { document.querySelector('.rules-fixform textarea').dataset.marker = 'same-box'; });
    await page.evaluate(() => window.__rulesRefresh());
    check('a refresh while typing keeps the same box and text', await page.evaluate(() => {
      const box = document.querySelector('.rules-fixform textarea');
      return box.dataset.marker === 'same-box' && box.value === 'Made the save button wider';
    }));
    check('typing clears the old refusal', (await textOf('.rules-fixform .rule-msg')) === '');
    await shot('corrections-5-fix-typed.png');

    await page.click('.rules-fixform button[type="submit"]');
    await page.waitForFunction(() => document.querySelector('.rule-item[data-id="C1"] .rule-status').textContent === 'Fixed');
    check('Save fix marks C1 Fixed and shows the fix', (await textOf('.rule-item[data-id="C1"]')).includes('Made the save button wider'));
    check('C1 moves to the Fixed group', JSON.stringify(await groupsNow()) === JSON.stringify([
      { title: 'Open (2)', ids: ['C3', 'C2'] }, { title: 'Fixed, waiting for a picture (1)', ids: ['C1'] }]), await groupsNow());

    // A picture verifies the fixed correction; its thumbnail loads from the server.
    const pngPath = path.join(os.tmpdir(), 'corrections-check-' + process.pid + '.png');
    fs.writeFileSync(pngPath, PNG);
    await page.locator('.rule-item[data-id="C1"] input.rule-file').setInputFiles(pngPath);
    await page.waitForFunction(() => document.querySelector('.rule-item[data-id="C1"] .rule-status').textContent === 'Verified');
    await page.waitForFunction(() => {
      const img = document.querySelector('.rule-item[data-id="C1"] .rule-img');
      return !!img && img.complete && img.naturalWidth > 0;
    });
    check('a picture verifies C1 and its thumbnail loads (320 x 180 px)', await page.evaluate((size) => {
      const img = document.querySelector('.rule-item[data-id="C1"] .rule-img');
      return img.naturalWidth === size.w && img.naturalHeight === size.h;
    }, { w: PICTURE_W, h: PICTURE_H }));
    check('the server got one verify with C1 and picture bytes', log.posts.filter((p) => p.what === 'verify' && p.data.id === 'C1' && p.data.data === PNG.toString('base64')).length === 1);
    await shot('corrections-6-verified.png');

    // Reopen sends C1 back to Open and hides its picture.
    await page.locator('.rule-item[data-id="C1"]').getByRole('button', { name: 'Reopen' }).click();
    await page.waitForFunction(() => document.querySelector('.rule-item[data-id="C1"] .rule-status').textContent === 'Open');
    check('Reopen returns C1 to Open and hides its picture', (await page.locator('.rule-item[data-id="C1"] .rule-img').count()) === 0);

    // A failed read says so, the list stays, and Try again brings the window back.
    state.failing = true;
    await page.evaluate(() => window.__rulesRefresh());
    await page.waitForFunction(() => !document.querySelector('#rules-error').hidden);
    check('a failed read says so in words', (await textOf('#rules-error-text')) === 'The corrections could not be read. Nothing was changed.');
    check('the list stays on screen while the read fails', (await page.locator('.rule-item').count()) === 3);
    await page.evaluate(() => document.querySelector('#rules-error').scrollIntoView({ block: 'center' }));
    await shot('corrections-7-read-failed.png');
    state.failing = false;  // the window's own 10-second refresh would clear the error first, so the test clears it itself
    await page.click('#rules-retry');
    await page.waitForFunction(() => document.querySelector('#rules-error').hidden);
    check('Try again clears the message', await page.locator('#rules-error').isHidden());

    // Escape closes the window; a note typed in it is kept for the next time it opens.
    await page.locator('.rule-item[data-id="C2"]').getByRole('button', { name: 'Mark fixed' }).click();
    await page.fill('.rules-fixform textarea', 'Shorter button label');
    await page.keyboard.press('Escape');
    check('Escape closes the window', await page.locator('#rules-modal').isHidden());
    await page.click('#btn-rules');
    await page.waitForSelector('.rules-fixform textarea');
    check('the note typed before Escape is still there when the window opens again', (await page.inputValue('.rules-fixform textarea')) === 'Shorter button label');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    // A 300-character rule wraps inside its card.
    await page.fill('#rules-view', 'Settings');
    await page.fill('#rules-problem', 'Long rule check');
    await page.fill('#rules-rule', 'abcdefghij'.repeat(30));
    await page.click('#rules-add');
    await waitMsg('#rules-msg', /Saved as C4/);
    const wraps = await page.evaluate(() => {
      const card = document.querySelector('.rule-item[data-id="C4"]');
      const line = [...card.querySelectorAll('.rule-line')].find((l) => l.querySelector('.rule-label').textContent === 'Rule');
      const text = line.querySelector('.rule-text');
      return { fits: text.scrollWidth <= text.clientWidth + 1, inside: text.getBoundingClientRect().right <= card.getBoundingClientRect().right + 0.5, length: text.textContent.length };
    });
    check('a 300-character rule wraps inside its card', wraps.fits && wraps.inside && wraps.length === 300, wraps);
    check('the badge counts the 4 open corrections', (await textOf('#rules-badge')) === '4');

    // A 360 px wide window: nothing runs off the side.
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(200);
    const narrow = await page.evaluate(() => {
      const card = document.querySelector('.rules-card');
      const cardBox = card.getBoundingClientRect();
      const items = [...document.querySelectorAll('.rule-item')];
      return {
        sideways: card.scrollWidth > card.clientWidth + 1,
        itemsOut: items.filter((li) => li.getBoundingClientRect().right > cardBox.right + 0.5).length,
        items: items.length,
      };
    });
    check('no sideways scroll in the window at 360 px', narrow.sideways === false, narrow);
    check('every correction fits inside the window at 360 px', narrow.itemsOut === 0 && narrow.items === 4, narrow);
    await page.locator('.rule-item[data-id="C4"]').scrollIntoViewIfNeeded();
    await shot('corrections-8-narrow-360.png');

    check('no page errors', errors.length === 0, errors);
    check('the server board ends with 4 corrections and 4 open', board.items.length === 4 && board.items.every((it) => it.status === 'open'), board.items.map((it) => it.status));
    check('the picture file for C1 was kept after Reopen', board.items[0].picture.endsWith('.png') && board.items[0].status === 'open');
  } catch (err) {
    check('script finished: ' + err.message, false);
  }
  fs.rmSync(path.join(os.tmpdir(), 'corrections-check-' + process.pid + '.png'), { force: true });
  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? 'CORRECTIONS PAGE FAILED (' + failed + ' of ' + results.length + ')' : 'CORRECTIONS PAGE OK (' + results.length + ' checks)');
  process.exit(failed ? 1 : 0);
})();
