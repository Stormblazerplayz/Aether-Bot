// Records the real web UI through each orb state for the orb video (headless Chromium). Encode with ffmpeg afterwards.
// Records the real Aether web UI through each orb state, with a caption on each part. Output: webm files in /tmp/orb/out.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const WEB = path.resolve(__dirname, '..', 'web');
const OUT = process.env.ORB_OUT || path.join(require('node:os').tmpdir(), 'orb-out');
const TOKEN = 'orb-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';
const GREETING = 'Hello, I am Aether. I can help with questions, writing, planning and code. Just tell me what you need.';
const REPLY = 'Sure. A short trip works best with three parts: pick two or three places, book the first night, and leave the rest open so you can follow what you like.';

const sound = { level: 0, active: false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startApi(port) {
  const stamp = new Date().toISOString();
  const main = { id: MAIN, botId: LIGHTNING, model: 'local:gguf:demo.gguf', title: 'Aether', messages: [], helloed: false, createdAt: stamp, updatedAt: stamp };
  const state = {
    version: '1.0.0', hasKey: false, keyError: null,
    models: [{ id: 'local:gguf:demo.gguf', label: 'qwen3-8b-Q4_K_M', note: 'on this PC, 4.9 GB', supported: true }],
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
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (url.pathname === '/api/state') return json(200, state);
      if (url.pathname === '/api/chat') return json(200, main);
      if (url.pathname === '/api/audio-level') return json(200, { level: sound.level, active: sound.active });
      if (url.pathname === '/api/chats/' + MAIN + '/hello') {
        if (!main.messages.length) {
          main.messages.push({ id: 'h', role: 'user', text: 'Say hello.', attachments: [], hidden: true });
          main.messages.push({ id: 'a', role: 'assistant', text: GREETING });
          main.helloed = true;
        }
        return json(200, main);
      }
      if (url.pathname === '/api/chats/' + MAIN + '/update') { Object.assign(main, JSON.parse(body || '{}')); return json(200, main); }
      if (url.pathname === '/api/chats/' + MAIN + '/messages') {
        const data = JSON.parse(body || '{}');
        main.messages.push({ id: 'u' + main.messages.length, role: 'user', text: data.text || '', attachments: [] });
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
        res.write('{"t":"start","assistantId":"r"}\n');
        // Thinking for 2.5 seconds, then the answer streams word by word.
        if (/fail/i.test(data.text || '')) {
          setTimeout(() => { res.write('{"t":"error","kind":"network","message":"Demo error"}\n'); res.end(); }, 1500);
          return;
        }
        const words = REPLY.split(' ');
        let i = 0;
        const step = () => {
          if (i < words.length) {
            res.write(JSON.stringify({ t: 'delta', text: (i ? ' ' : '') + words[i] }) + '\n');
            i += 1;
            return setTimeout(step, 170);
          }
          main.messages.push({ id: 'r', role: 'assistant', text: REPLY });
          res.write('{"t":"done"}\n');
          res.end();
        };
        return setTimeout(step, 2500);
      }
      if (url.pathname === '/api/chats/' + MAIN) return json(200, main);
      return json(200, {});
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

const CAPTION_JS = (text) => {
  let el = document.getElementById('orb-caption');
  if (!el) {
    el = document.createElement('div');
    el.id = 'orb-caption';
    el.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:99999;background:rgba(6,16,30,0.86);color:#e8f1ff;font:600 16px system-ui,sans-serif;padding:10px 18px;border-radius:10px;border:1px solid rgba(143,194,255,0.35);pointer-events:none;white-space:nowrap';
    document.body.appendChild(el);
  }
  el.textContent = text;
};

async function part(page, caption, ms) {
  await page.evaluate(CAPTION_JS, caption);
  await sleep(ms);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await startApi(18820);
  const browser = await chromium.launch();
  const size = { width: 1100, height: 760 };
  try {
    // Clip 1: the main window. Idle time is 10 seconds, so the dot calms first and then vibes.
    const ctx = await browser.newContext({ viewport: size, recordVideo: { dir: OUT + '/main', size } });
    await ctx.addInitScript(() => {
      localStorage.setItem('aether.welcome.hidden', '1');
      localStorage.setItem('aether.vibe.idle', '10');
    });
    const page = await ctx.newPage();
    await page.goto('http://127.0.0.1:18820/?t=' + TOKEN);
    await page.waitForSelector('#pulse');
    await page.waitForFunction((g) => document.body.innerText.includes(g), 'Hello, I am Aether');
    await part(page, '1. Rest: slow rolling waves in three layers, with a moving highlight', 5000);
    await page.fill('#input', 'Plan a short trip for me');
    await page.click('#btn-send');
    await part(page, '2. Thinking: faster, bigger, swirling waves and a breathing glow', 2300);
    await part(page, '3. Replying: each streamed word pulses the wave and sends a ripple out', 4800);
    await part(page, '4. Done: back to rest', 1800);
    await page.fill('#input', 'Give me a very long answer');
    await page.click('#btn-send');
    await part(page, '5. Stop pressed: the wave drains flat', 1200);
    await page.click('#btn-send');
    await part(page, '6. Stop: the wave lies flat, then rests again', 2600);
    await page.fill('#input', 'please fail now');
    await page.click('#btn-send');
    await part(page, '7. Error: a red jolt flashes through the water', 2600);
    await part(page, '8. Idle: after 10 seconds with no touch, Aether starts to vibe', 0);
    await page.waitForFunction(() => document.body.classList.contains('vibing'), null, { timeout: 20000 });
    sound.active = true;
    const beat = setInterval(() => { const t = Date.now() / 1000; sound.level = 0.12 + 0.75 * Math.max(0, Math.sin(t * Math.PI * 4)) ** 4; }, 25);
    await part(page, '9. Vibing to music: big beat-driven swells and bounce', 6000);
    clearInterval(beat);
    sound.active = false; sound.level = 0;
    await part(page, '10. Silence: the swell settles', 1500);
    await page.mouse.move(400, 300);
    await part(page, '11. Any touch: back to rest at once', 1800);
    await ctx.close();

    // Clip 2: the first-run welcome, which covers the window.
    const ctx2 = await browser.newContext({ viewport: size, recordVideo: { dir: OUT + '/welcome', size } });
    const page2 = await ctx2.newPage();
    await page2.goto('http://127.0.0.1:18820/?t=' + TOKEN);
    await page2.waitForSelector('#welcome:not([hidden])');
    await part(page2, '12. Welcome: the first-run screen covers the window until Next or Done', 5000);
    await page2.click('#welcome-next');
    await part(page2, '13. Welcome, step 2: pick a model', 3000);
    await ctx2.close();
    console.log('recorded');
  } finally {
    await browser.close();
    server.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
