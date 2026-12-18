// Checks the Windows-notifications parts of the real page files (web/): the Settings switch (off by default, a confirm
// before it goes on, not offered on the welcome list), the two modes, hide text, hiding apps (by tap and by name), the
// list of what has been seen (empty, full, text hidden), the Clear button, and the reader error line. The server is a
// small in-memory stand-in that follows the same rules as the app. Run from the project folder:
//
//   node tests/notify_panel_check.js [--shots folder]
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
const MODEL = 'claude-sonnet-5-5';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

function startApi(port) {
  const log = { posts: [] };
  const tools = ['web_search', 'notifications'].map((name) => ({ name, label: name === 'notifications' ? 'Windows notifications' : name, about: 'about ' + name, risky: false, on: name !== 'notifications' }));
  const nf = { settings: { mode: 'ask', hideText: false, hidden: [] }, items: [], error: '' };
  const view = () => {
    const on = tools.find((t) => t.name === 'notifications').on;
    const seen = [];
    for (const i of on ? nf.items : []) if (!seen.includes(i.app)) seen.push(i.app);
    for (const h of nf.settings.hidden) if (!seen.some((a) => a.toLowerCase() === h.toLowerCase())) seen.push(h);
    return { on, settings: nf.settings, error: on ? nf.error : '', apps: seen, reader: true,
      items: on ? nf.items.filter((i) => !nf.settings.hidden.some((h) => h.toLowerCase() === i.app.toLowerCase())).map((i) => ({ ...i, text: nf.settings.hideText ? '' : i.text })) : [] };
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
      const data = body ? JSON.parse(body) : {};
      const p = url.pathname;
      if (p === '/api/state') {
        return json(200, { version: '1.0.0', hasKey: true, keyError: null, colors: ['aqua'],
          models: [{ id: MODEL, label: 'Sonnet 5.5', note: 'Your key' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: MODEL, builtin: 'lightning', instructions: '' }] });
      }
      const mainChat = () => ({ id: MAIN, botId: LIGHTNING, model: MODEL, title: 'Aether', messages: [{ id: 'h1', role: 'assistant', text: 'Hi Storm, I am Aether.' }], helloed: true });
      if (p === '/api/chat' || p === '/api/chats/' + MAIN || p === '/api/chats/' + MAIN + '/update') return json(200, mainChat());
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools' && req.method === 'GET') return json(200, { tools, workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/tools') {
        log.posts.push({ what: 'tools', data });
        for (const [k, v] of Object.entries(data.on || {})) tools.find((t) => t.name === k).on = !!v;
        return json(200, { tools, workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      }
      if (p === '/api/settings') return json(200, { profile: {} });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent') return json(200, { running: false, permissions: {}, threads: [], pending: [], due: [], needsYou: 0 });
      if (p === '/api/computer') return json(200, { mode: 'each', available: false, active: false });
      if (p === '/api/notifications' && req.method === 'GET') return json(200, view());
      if (p === '/api/notifications/settings') {
        log.posts.push({ what: 'settings', data });
        if (data.mode && !['ask', 'live'].includes(data.mode)) return json(400, { error: 'The mode must be "ask" or "live".' });
        if (data.mode) nf.settings.mode = data.mode;
        if (typeof data.hideText === 'boolean') nf.settings.hideText = data.hideText;
        if (data.hidden) nf.settings.hidden = data.hidden;
        return json(200, view());
      }
      if (p === '/api/notifications/clear') { log.posts.push({ what: 'clear' }); nf.items = []; return json(200, view()); }
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log, nf, tools })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18812;
  const { server, log, nf, tools } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-settings');
    await page.click('#btn-settings');
    await page.waitForSelector('#tool-list input[data-tool="notifications"]');
    const box = page.locator('#tool-list input[data-tool="notifications"]');
    check('notifications are listed and off', !(await box.isChecked()));
    check('the welcome list does not offer them', await page.locator('#welcome-tools input[data-tool="notifications"]').count() === 0);
    check('the notification section shows, dimmed', await page.locator('#nf-sec').isVisible() && await page.locator('#nf-sec.off').count() === 1);
    check('the list says nothing is read while off', (await page.locator('#nf-feed').innerText()).includes('off'));

    await box.click();
    await page.waitForSelector('#confirm:not([hidden])');
    check('switching on asks first and mentions memory and Claude', (await page.locator('#confirm-text').innerText()).includes('memory') && (await page.locator('#confirm-text').innerText()).includes('sent to Claude'));
    await page.click('#confirm-cancel');
    check('cancelling leaves it off', !(await box.isChecked()) && !tools.find((t) => t.name === 'notifications').on);
    await box.click();
    await page.waitForSelector('#confirm:not([hidden])');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelector('#nf-sec') && !document.querySelector('#nf-sec').classList.contains('off'));
    check('on: the section is no longer dimmed, "only when I ask" is picked', await page.locator('input[name="nf-mode"][value="ask"]').isChecked());
    await page.waitForFunction(() => document.querySelector('#nf-feed').innerText.includes('Nothing yet'));
    check('an empty list says so', true);

    nf.items = [
      { id: 1, time: Date.now() - 60000, app: 'Discord', title: 'Maya', text: 'are you on tonight?' },
      { id: 2, time: Date.now() - 30000, app: 'Messenger', title: 'Dad', text: 'Dinner is at 6' },
      { id: 3, time: Date.now() - 1000, app: 'Windows', title: 'Restart needed', text: '<img src=x onerror=window.__xss=1>' },
    ];
    await page.waitForFunction(() => document.querySelectorAll('#nf-feed li:not(.empty)').length === 3, null, { timeout: 8000 });
    const first = await page.locator('#nf-feed li').first().innerText();
    check('newest first, with app, title and words', first.includes('Windows') && first.includes('Restart needed'));
    check('words are shown as text, never as markup', await page.evaluate(() => !window.__xss) && (await page.locator('#nf-feed').innerText()).includes('<img'));
    check('apps seen are offered to hide', (await page.locator('#nf-apps button').allInnerTexts()).join(',') === 'Windows,Messenger,Discord' || (await page.locator('#nf-apps button').count()) === 3);

    await page.click('input[name="nf-mode"][value="live"]');
    await page.waitForFunction(() => document.querySelector('input[name="nf-mode"][value="live"]').checked);
    check('live feed saves', nf.settings.mode === 'live' && log.posts.some((p) => p.what === 'settings' && p.data.mode === 'live'));

    await page.click('#nf-hidetext');
    await page.waitForFunction(() => !document.querySelector('#nf-feed').innerText.includes('Dinner'), null, { timeout: 8000 });
    check('hide text saves and the words leave the list', nf.settings.hideText === true && !(await page.locator('#nf-feed').innerText()).includes('are you on'));
    await page.click('#nf-hidetext');
    await page.waitForFunction(() => document.querySelector('#nf-feed').innerText.includes('are you on'), null, { timeout: 8000 });

    await page.locator('#nf-apps button', { hasText: 'Messenger' }).click();
    await page.waitForFunction(() => !document.querySelector('#nf-feed').innerText.includes('Dad'), null, { timeout: 8000 });
    check('tapping an app hides it: it leaves the list and is struck through', nf.settings.hidden.includes('Messenger') &&
      (await page.locator('#nf-apps button', { hasText: 'Messenger' }).getAttribute('aria-pressed')) === 'true');
    await page.locator('#nf-apps button', { hasText: 'Messenger' }).click();
    await page.waitForFunction(() => document.querySelector('#nf-feed').innerText.includes('Dad'), null, { timeout: 8000 });
    check('tapping again shows it again', nf.settings.hidden.length === 0);

    await page.fill('#nf-app-add', 'Steam');
    await page.press('#nf-app-add', 'Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('#nf-apps button')].some((b) => b.textContent === 'Steam'));
    check('an app can be hidden by name (Enter works), even before it has been seen', nf.settings.hidden.join() === 'Steam' && (await page.inputValue('#nf-app-add')) === '');
    await page.fill('#nf-app-add', '   ');
    await page.click('#nf-app-add-btn');
    check('a blank name does nothing', nf.settings.hidden.join() === 'Steam');

    nf.error = 'Windows\' notification list was not found on this PC';
    await page.waitForFunction(() => document.querySelector('#nf-err').innerText.includes('not found'), null, { timeout: 8000 });
    check('a reader error is shown in words', true);
    nf.error = '';

    await page.screenshot({ path: path.join(SHOTS, 'notify_settings.png'), fullPage: false });
    await page.click('#nf-clear');
    await page.waitForFunction(() => document.querySelector('#nf-feed').innerText.includes('Nothing yet'));
    check('Clear empties the list', log.posts.some((p) => p.what === 'clear'));

    await box.click();
    await page.waitForFunction(() => document.querySelector('#nf-sec').classList.contains('off'));
    check('switching it off dims the section and stops the list', !tools.find((t) => t.name === 'notifications').on && (await page.locator('#nf-feed').innerText()).includes('off'));
    check('no script errors', errors.length === 0, errors);
  } catch (e) {
    check('the check ran to the end', false, String(e.stack || e));
  }
  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(results.length + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
