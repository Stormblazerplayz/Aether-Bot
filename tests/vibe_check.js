// Checks "vibe to music": after Aether sits idle it vibes to the PC's sound level; any touch stops it; the switch
// turns it off. Runs on the real page files (web/) against a small stand-in API that reports a level the test sets.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const WEB = path.resolve(__dirname, '..', 'web');
const TOKEN = 'vibe-test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks += 1;
  if (!ok) failed += 1;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(detail)));
}

// The stand-in: a main chat, and a sound level the test can change. audio.requests counts the page's polls.
function startApi(port) {
  const audio = { level: 0.5, active: true, requests: 0 };
  const stamp = new Date().toISOString();
  const main = { id: MAIN, botId: LIGHTNING, model: 'local:gguf:test.gguf', title: 'Aether', messages: [], helloed: true, createdAt: stamp, updatedAt: stamp };
  const state = {
    version: '1.0.0', hasKey: false, keyError: null, models: [{ id: 'local:gguf:test.gguf', name: 'test', local: true, supported: true }],
    bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: '', builtin: 'lightning', instructions: '' }],
    colors: ['aqua', 'blue', 'green'],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (code, value) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    if (!url.pathname.startsWith('/api/')) {
      const file = url.pathname === '/' ? path.join(WEB, 'index.html') : path.join(WEB, url.pathname.replace('/static/', ''));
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
    if (url.pathname === '/api/state') return json(200, state);
    if (url.pathname === '/api/chat') return json(200, main);
    if (url.pathname === '/api/audio-level') {
      audio.requests += 1;
      return json(200, { level: audio.level, active: audio.active });
    }
    return json(200, {});
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, audio })));
}

async function open(browser, port, init) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await context.addInitScript((data) => {
    localStorage.setItem('aether.welcome.hidden', '1');
    for (const [k, v] of Object.entries(data)) localStorage.setItem(k, v);
  }, init);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('http://127.0.0.1:' + port + '/?t=' + TOKEN);
  await page.waitForSelector('#pulse');
  return { context, page, errors };
}

const vibing = (page) => page.evaluate(() => document.body.classList.contains('vibing'));
const level = (page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--vibe').trim());

(async () => {
  const { server, audio } = await startApi(18810);
  const browser = await chromium.launch();
  try {
    // A. On by default, 10 seconds idle: it vibes to the sound, and goes calm when the PC is silent.
    {
      const { context, page, errors } = await open(browser, 18810, { 'aether.vibe.idle': '10' });
      await page.waitForTimeout(2500);
      check('A: not vibing before the idle time', !(await vibing(page)));
      await page.waitForTimeout(9000);
      check('A: vibes after 10 seconds idle', await vibing(page));
      await page.waitForTimeout(400);
      check('A: the level follows the PC sound', Number(await level(page)) > 0.45, await level(page));
      check('A: the audio endpoint is polled while vibing', audio.requests > 5, audio.requests);
      audio.active = false;
      await page.waitForTimeout(400);
      check('A: silence keeps the calm idle look (level 0, still idle-vibing)', Number(await level(page)) === 0 && (await vibing(page)), await level(page));
      audio.active = true;
      await page.mouse.move(300, 300);
      await page.waitForTimeout(200);
      check('A: a mouse move stops vibing at once', !(await vibing(page)));
      check('A: the level is back to 0', Number(await level(page)) === 0, await level(page));
      const polls = audio.requests;
      await page.waitForTimeout(500);
      check('A: polling stops once it is not vibing', audio.requests - polls <= 1, audio.requests - polls);
      check('A: no page errors', errors.length === 0, errors);
      await context.close();
    }

    // B. The switch off: nothing vibes, even after the idle time.
    {
      const { context, page, errors } = await open(browser, 18810, { 'aether.vibe.idle': '10', 'aether.vibe': '0' });
      const before = audio.requests;
      await page.waitForTimeout(11500);
      check('B: with the switch off, no vibing after the idle time', !(await vibing(page)));
      check('B: with the switch off, the endpoint is never polled', audio.requests === before, audio.requests - before);
      check('B: the Settings switch shows off', !(await page.isChecked('#vibe-on')));
      check('B: no page errors', errors.length === 0, errors);
      await context.close();
    }

    // C. Settings can turn it on and off, and the idle time is kept.
    {
      const { context, page, errors } = await open(browser, 18810, { 'aether.vibe.idle': '10' });
      check('C: the idle choice is shown', (await page.inputValue('#vibe-idle')) === '10');
      await page.click('#btn-settings');
      await page.uncheck('#vibe-on');
      await page.waitForTimeout(100);
      const stored = await page.evaluate(() => localStorage.getItem('aether.vibe'));
      check('C: unticking saves the choice', stored === '0', stored);
      await page.click('#settings [data-close]');
      await page.reload();
      await page.waitForSelector('#pulse');
      check('C: the choice survives a reload', !(await page.isChecked('#vibe-on')));
      check('C: no page errors', errors.length === 0, errors);
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed === 0 ? 'VIBE OK (' + checks + ' checks)' : failed + ' of ' + checks + ' checks FAILED');
  process.exit(failed === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
