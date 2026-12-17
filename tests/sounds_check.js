// Checks Aether's sounds on the real page (web/): the settings switch and slider, the saved choice, the hooks that call
// the sounds, quiet mode, and silence while vibing. Runs on the real page files against the same small stand-in API as
// vibe_check.js. Run from the project folder:  node tests/sounds_check.js
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const WEB = path.resolve(__dirname, '..', 'web');
const TOKEN = 'sounds-test-token';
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
  const { server } = await startApi(18820);
  const browser = await chromium.launch();
  try {
    // A. First open: the sounds exist, are on, and the settings show the default volume.
    {
      const { context, page, errors } = await open(browser, 18820, {});
      check('A: the sound module loaded', await page.evaluate(() => !!window.AetherSounds));
      check('A: sounds are on by default', await page.isChecked('#sound-on'));
      check('A: the default volume is 40', (await page.inputValue('#sound-volume')) === '40');
      check('A: the volume label reads 40%', (await page.textContent('#sound-volume-value')) === '40%');
      check('A: no page errors', errors.length === 0, errors);
      await context.close();
    }

    // B. play() makes a sound when allowed, and stays silent while the page is vibing.
    {
      const { context, page, errors } = await open(browser, 18820, {});
      const played = await page.evaluate(() => window.AetherSounds.play('send'));
      check('B: play() starts a sound on the page', played === true, played);
      const vibingBlocked = await page.evaluate(() => {
        document.body.classList.add('vibing');
        const r = window.AetherSounds.play('send');
        document.body.classList.remove('vibing');
        return r;
      });
      check('B: play() is silent while vibing to music', vibingBlocked === false, vibingBlocked);
      const quietBlocked = await page.evaluate(() => {
        window.AetherSounds.setQuiet(true);
        const r = window.AetherSounds.play('send');
        window.AetherSounds.setQuiet(false);
        return r;
      });
      check('B: play() is silent in quiet mode (listening to this PC)', quietBlocked === false, quietBlocked);
      check('B: no page errors', errors.length === 0, errors);
      await context.close();
    }

    // C. Settings: the switch and the slider are saved, and survive a reload.
    {
      const { context, page, errors } = await open(browser, 18820, {});
      await page.click('#btn-settings');
      await page.uncheck('#sound-on');
      check('C: the volume slider is disabled when sounds are off', await page.isDisabled('#sound-volume'));
      const stored = await page.evaluate(() => localStorage.getItem('aether.sound.on'));
      check('C: switching off saves 0', stored === '0', stored);
      const silent = await page.evaluate(() => window.AetherSounds.play('send'));
      check('C: nothing plays while off', silent === false, silent);
      await page.check('#sound-on');
      await page.fill('#sound-volume', '70');
      await page.dispatchEvent('#sound-volume', 'input');
      await page.dispatchEvent('#sound-volume', 'change');
      check('C: the label follows the slider', (await page.textContent('#sound-volume-value')) === '70%');
      await page.click('#settings [data-close]');
      await page.reload();
      await page.waitForSelector('#pulse');
      await page.click('#btn-settings');
      check('C: the volume survives a reload', (await page.inputValue('#sound-volume')) === '70');
      check('C: the on switch survives a reload', await page.isChecked('#sound-on'));
      await page.fill('#sound-volume', '0');
      await page.dispatchEvent('#sound-volume', 'input');
      const zero = await page.evaluate(() => window.AetherSounds.play('send'));
      check('C: volume 0 is silent', zero === false, zero);
      check('C: no page errors', errors.length === 0, errors);
      await context.close();
    }

    // D. Hooks: opening the welcome makes the welcome sound.
    {
      const { context, page, errors } = await open(browser, 18820, {});
      await page.evaluate(() => {
        window.__sounds = [];
        const real = window.AetherSounds.play;
        window.AetherSounds.play = (name) => { window.__sounds.push(name); return real(name); };
      });
      await page.click('#btn-settings');
      await page.click('#welcome-reopen');
      await page.waitForTimeout(100);
      const names = await page.evaluate(() => window.__sounds);
      check('D: opening the welcome plays the welcome sound', names.includes('welcome'), names);
      check('D: no page errors', errors.length === 0, errors);
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed === 0 ? 'SOUNDS OK (' + checks + ' checks)' : failed + ' of ' + checks + ' checks FAILED');
  process.exit(failed === 0 ? 0 : 1);
})();
