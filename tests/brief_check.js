// Checks the morning brief's controls in Settings on the real page files (web/). It serves web/ and plays the
// server's settings API itself, so it needs no Aether.exe. It checks the defaults, the on/off switch, a new
// time, a bad time, that a damaged reply is shown as an error, and that the page has no errors. Run from the
// project folder:
//
//   node tests/brief_check.js [--shots folder]
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const SHOTS = path.resolve(arg('--shots', path.join(ROOT, 'screenshots')));
const TOKEN = 'test-token';
const PORT = 18802;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

function startApi() {
  const log = { posts: [] };
  // What the PC saved: the defaults, as the App reports them (lastDate is never sent to the page).
  const settings = { memoryBudgetMb: 8192, defaultMemoryBudgetMb: 8192, morningBrief: { enabled: true, hour: 8, minute: 0, days: [0, 1, 2, 3, 4, 5, 6] } };
  let failNext = false;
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
        const rel = url.pathname.replace('/static/', '');
        const file = rel === '/' ? path.join(WEB, 'index.html') : path.join(WEB, rel);
        if (!file.startsWith(WEB) || !fs.existsSync(file)) {
          res.writeHead(404);
          return res.end();
        }
        const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html';
        let text = fs.readFileSync(file, 'utf8');
        if (file.endsWith('index.html')) text = text.replace('__TOKEN__', TOKEN);
        res.writeHead(200, { 'content-type': type + '; charset=utf-8' });
        return res.end(text);
      }
      if (req.headers['x-aether-token'] !== TOKEN) return json(403, { error: 'no token' });
      const data = body ? JSON.parse(body) : {};
      const p = url.pathname;
      if (p === '/api/settings' && req.method === 'GET') return json(200, settings);
      if (p === '/api/settings') {
        log.posts.push(data);
        if (failNext) {
          failNext = false;
          return json(500, { error: 'The setting could not be saved on this PC.' });
        }
        if (data.morningBrief) Object.assign(settings.morningBrief, data.morningBrief);
        return json(200, settings);
      }
      if (p === '/api/tools') return json(200, { tools: [], workFolder: '', defaultWorkFolder: '' });
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/state') return json(200, { version: '1.0.0', hasKey: true, keyError: null, colors: [], models: [], bots: [] });
      if (p === '/api/chat') return json(200, { id: '00000000000000000000000000000003', messages: [], title: 'Aether' });
      return json(200, {});
    });
  });
  return {
    log,
    failNextSave: () => (failNext = true),
    listen: () => new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server))),
  };
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const api = startApi();
  const server = await api.listen();
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  if (process.env.BRIEF_DEBUG) {
    page.on('response', (r) => { if (r.url().includes('/api/')) console.log('resp', r.status(), r.request().method(), r.url()); });
    page.on('console', (m) => console.log('console:', m.text()));
  }
  try {
    await page.goto('http://127.0.0.1:' + PORT + '/');
    await page.waitForSelector('#btn-settings');
    const loaded = page.waitForResponse((r) => r.url().endsWith('/api/settings') && r.request().method() === 'GET');
    await page.click('#btn-settings');
    await loaded;
    await page.waitForFunction(() => document.querySelector('#brief-on').checked === true);

    check('the brief is on by default', await page.isChecked('#brief-on'));
    check('the brief is at 08:00 by default', (await page.inputValue('#brief-time')) === '08:00', await page.inputValue('#brief-time'));

    await page.uncheck('#brief-on');
    await page.waitForFunction(() => document.querySelector('#brief-msg').textContent === 'Saved.');
    check('turning it off sends exactly enabled:false', JSON.stringify(api.log.posts.at(-1)) === '{"morningBrief":{"enabled":false}}', api.log.posts);
    check('the page shows it off after the save', !(await page.isChecked('#brief-on')));

    await page.check('#brief-on');
    await page.waitForFunction(() => document.querySelector('#brief-msg').textContent === 'Saved.');
    check('turning it back on sends enabled:true', JSON.stringify(api.log.posts.at(-1)) === '{"morningBrief":{"enabled":true}}', api.log.posts);

    await page.fill('#brief-time', '06:45');
    await page.waitForFunction(() => document.querySelector('#brief-msg').textContent === 'Saved.');
    check('a new time sends hour 6 and minute 45', JSON.stringify(api.log.posts.at(-1)) === '{"morningBrief":{"hour":6,"minute":45}}', api.log.posts);
    check('the page shows 06:45 after the save', (await page.inputValue('#brief-time')) === '06:45');

    await page.fill('#brief-time', '');
    await page.waitForFunction(() => document.querySelector('#brief-msg').textContent.includes('Pick a time'));
    check('an empty time is refused on the page and nothing is sent', api.log.posts.length === 3, api.log.posts.length);

    api.failNextSave();
    await page.uncheck('#brief-on');
    await page.waitForFunction(() => document.querySelector('#brief-msg').textContent.includes('could not be saved'));
    check('a failed save is shown as an error', (await page.textContent('#brief-msg')).includes('could not be saved'));
    check('after a failed save the page goes back to the saved state', await page.isChecked('#brief-on'));

    // days of the week
    const checkedDays = () => page.$$eval('#brief-days input[data-day]', (b) => b.filter((x) => x.checked).map((x) => Number(x.dataset.day)).sort());
    check('all seven days are on by default', JSON.stringify(await checkedDays()) === '[0,1,2,3,4,5,6]', await checkedDays());
    check('the chips read Mon to Sun in order', (await page.$$eval('#brief-days .day-chip span', (s) => s.map((x) => x.textContent).join(','))) === 'Mon,Tue,Wed,Thu,Fri,Sat,Sun');
    const saved = () => page.waitForFunction(() => /Saved/.test(document.querySelector('#brief-msg').textContent));
    await page.evaluate(() => { document.querySelector('#brief-msg').textContent = ''; });
    await page.click('#brief-days input[data-day="0"]', { force: true });  // Sunday off
    await saved();
    await page.evaluate(() => { document.querySelector('#brief-msg').textContent = ''; });
    await page.click('#brief-days input[data-day="6"]', { force: true });  // Saturday off
    await saved();
    check('turning Sunday and Saturday off sends the five weekdays', JSON.stringify(api.log.posts.at(-1)) === '{"morningBrief":{"days":[1,2,3,4,5]}}', api.log.posts.at(-1));
    check('the page shows the five weekdays after the save', JSON.stringify(await checkedDays()) === '[1,2,3,4,5]', await checkedDays());
    check('a day change leaves the time alone', (await page.inputValue('#brief-time')) === '06:45');
    await page.locator('#brief-sec').screenshot({ path: path.join(SHOTS, 'morning-brief-days.png') });
    for (const d of [1, 2, 3, 4, 5]) {
      await page.evaluate(() => { document.querySelector('#brief-msg').textContent = ''; });
      await page.click('#brief-days input[data-day="' + d + '"]', { force: true });
      await saved();
    }
    check('with no day picked the page says no brief will be written', (await page.textContent('#brief-msg')).includes('no brief will be written'), await page.textContent('#brief-msg'));
    check('no day sends an empty list', JSON.stringify(api.log.posts.at(-1)) === '{"morningBrief":{"days":[]}}', api.log.posts.at(-1));
    api.failNextSave();
    await page.evaluate(() => { document.querySelector('#brief-msg').textContent = ''; });
    await page.click('#brief-days input[data-day="3"]', { force: true });
    await page.waitForFunction(() => document.querySelector('#brief-msg').textContent.includes('could not be saved'));
    check('a failed day save goes back to the saved days', JSON.stringify(await checkedDays()) === '[]', await checkedDays());

    await page.locator('#brief-sec').screenshot({ path: path.join(SHOTS, 'morning-brief-settings.png') });
    check('no page errors', errors.length === 0, errors);
  } catch (err) {
    check('the check ran to its end', false, String(err && err.message ? err.message : err));
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  if (failed) {
    console.log(failed + ' of ' + results.length + ' checks FAILED');
    process.exit(1);
  }
  console.log('MORNING BRIEF SETTINGS OK (' + results.length + ' checks)');
})();
