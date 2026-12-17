// Checks the orb's wave in each state, on the real page (web/) against a stand-in API. The wave is read from the
// page's own state (window.AetherOrb.current) and from the drawn path, so a still wave fails.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const WEB = path.resolve(__dirname, '..', 'web');
const TOKEN = 'orb-test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';
const REPLY = 'Sure thing here is a short answer for you';

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks += 1;
  if (!ok) failed += 1;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(detail)));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startApi(port) {
  const sound = { level: 0, active: false };
  const stamp = new Date().toISOString();
  const main = { id: MAIN, botId: LIGHTNING, model: 'local:gguf:demo.gguf', title: 'Aether', messages: [], helloed: true, createdAt: stamp, updatedAt: stamp };
  const state = {
    version: '1.0.0', hasKey: false, keyError: null,
    models: [{ id: 'local:gguf:demo.gguf', label: 'demo', note: 'on this PC', supported: true }],
    bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: '', builtin: 'lightning', instructions: '' }],
    colors: ['aqua', 'blue', 'green'],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (code, v) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(v)); };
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
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (url.pathname === '/api/state') return json(200, state);
      if (url.pathname === '/api/chat') return json(200, main);
      if (url.pathname === '/api/audio-level') return json(200, { level: sound.level, active: sound.active });
      if (url.pathname === '/api/chats/' + MAIN + '/hello') {
        if (!main.messages.length) main.messages.push({ id: 'a', role: 'assistant', text: 'Hello, I am Aether.' });
        main.helloed = true;
        return json(200, main);
      }
      if (url.pathname === '/api/chats/' + MAIN + '/update') { Object.assign(main, JSON.parse(body || '{}')); return json(200, main); }
      if (url.pathname === '/api/chats/' + MAIN + '/messages') {
        const data = JSON.parse(body || '{}');
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
        res.write('{"t":"start","assistantId":"r"}\n');
        if (/fail/i.test(data.text || '')) {
          setTimeout(() => { res.write('{"t":"error","kind":"network","message":"Demo error"}\n'); res.end(); }, 300);
          return;
        }
        const words = REPLY.split(' ');
        let i = 0;
        const step = () => {
          if (i < words.length) { res.write(JSON.stringify({ t: 'delta', text: (i ? ' ' : '') + words[i] }) + '\n'); i += 1; return setTimeout(step, 250); }
          res.write('{"t":"done"}\n');
          res.end();
        };
        return setTimeout(step, 600);
      }
      return json(200, main);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, sound })));
}

const orb = (page) => page.evaluate(() => window.AetherOrb.current());
const pathD = (page) => page.evaluate(() => document.getElementById('orb-front').getAttribute('d'));

(async () => {
  const { server, sound } = await startApi(18830);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
    await context.addInitScript(() => {
      localStorage.setItem('aether.welcome.hidden', '1');
      localStorage.setItem('aether.vibe.idle', '10');
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:18830/?t=' + TOKEN);
    await page.waitForSelector('#orb-waves');
    await sleep(800);

    // Rest: the wave moves on its own, and its surface changes between two frames.
    const a = await pathD(page);
    await sleep(250);
    const b = await pathD(page);
    check('rest: the drawn wave moves', a !== b);
    const rest = await orb(page);
    check('rest: mode is rest', rest.mode === 'rest', rest);

    check('rest: the water line tilts (tilt is above 2)', rest.tilt > 2, rest);
    let maxSplash = 0;
    for (let i = 0; i < 60; i += 1) {
      maxSplash = Math.max(maxSplash, (await orb(page)).splashes);
      await sleep(50);
    }
    check('rest: splashes leave the edges as the water tilts', maxSplash >= 1, maxSplash);
    check('rest: the splash circles are drawn outside the water', await page.evaluate(() => document.querySelectorAll('.orb-splash').length === 4));

    // Frame rate: count animation frames over two seconds.
    const fps = await page.evaluate(() => new Promise((resolve) => {
      let n = 0;
      const start = performance.now();
      const tick = () => { n += 1; if (performance.now() - start < 2000) requestAnimationFrame(tick); else resolve(n / 2); };
      requestAnimationFrame(tick);
    }));
    check('frames: at least 30 a second while idle', fps >= 30, fps);

    // Thinking: busy without a word yet. Faster and bigger than rest.
    await page.evaluate(() => document.body.classList.add('thinking'));
    await sleep(1200);
    const think = await orb(page);
    check('thinking: mode is thinking', think.mode === 'thinking', think);
    check("thinking: bigger than rest", think.amp > rest.amp + 1, { think, rest });
    check('thinking: faster than rest', think.speed > rest.speed + 1, { think, rest });
    await page.evaluate(() => document.body.classList.remove('thinking'));
    await sleep(900);

    // Replying: a real send; the answer streams, and each word pulses the wave and draws a ripple.
    await page.fill('#input', 'Give me a short answer');
    await page.click('#btn-send');
    await sleep(1400);
    const reply = await orb(page);
    check('replying: mode is replying while words stream', reply.mode === 'replying', reply);
    let rippleSeen = false;
    for (let i = 0; i < 10 && !rippleSeen; i += 1) {
      rippleSeen = await page.evaluate(() => [...document.querySelectorAll('.orb-ripple')].some((c) => Number(c.getAttribute('opacity')) > 0.05));
      if (!rippleSeen) await sleep(60);
    }
    check('replying: a ripple is drawn for a word', rippleSeen);
    await sleep(3000);
    check('replying: back to rest when the answer is done', (await orb(page)).mode === 'rest', await orb(page));

    // Stop: press Stop mid-answer; the wave drains flat.
    await page.fill('#input', 'Another question');
    await page.click('#btn-send');
    await sleep(1000);
    await page.click('#btn-send');
    await sleep(900);
    const stop = await orb(page);
    check('stop: mode is stop after Stop', stop.mode === 'stop', stop);
    check('stop: the wave is nearly flat', stop.amp < 1.5, stop);
    await sleep(2200);

    // Error: a failed answer flashes the orb.
    await page.fill('#input', 'please fail now');
    await page.click('#btn-send');
    await sleep(500);
    const err = await orb(page);
    check('error: mode is error after a failed answer', err.mode === 'error', err);
    check('error: the jolt is bigger than rest', err.amp > rest.amp + 1, { err, rest });
    await sleep(1800);

    // Vibing: the idle time is 10 seconds from the last touch, which was the send before the error.: after 10 seconds with no touch, the sound level drives the swell.
    await sleep(8500);
    sound.active = true;
    sound.level = 0.9;
    await sleep(1200);
    const vibe = await orb(page);
    check('vibing: mode is vibing', vibe.mode === 'vibing', vibe);
    check('vibing: loud sound swells the wave past rest', vibe.amp > rest.amp + 2, { vibe, rest });
    sound.level = 0; sound.active = false;
    await sleep(1400);
    const quiet = await orb(page);
    check('vibing: silence goes back toward rest', quiet.amp < vibe.amp - 1, { quiet, vibe });
    await page.mouse.move(300, 300);
    await sleep(900);
    check('a touch returns the orb to rest', (await orb(page)).mode === 'rest', await orb(page));
    check('no page errors', errors.length === 0, errors);
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed === 0 ? 'ORB OK (' + checks + ' checks)' : failed + ' of ' + checks + ' checks FAILED');
  process.exit(failed === 0 ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
