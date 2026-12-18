// Checks the window layout without the framed top bar: the orb is centred at the top, the model picker is visible and
// inside the window, the bar has no frame, and the chat gets the room. Also saves a screenshot of the new layout.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const WEB = path.resolve(__dirname, '..', 'web');
const TOKEN = 'layout-test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';
const GGUF = 'local:gguf:qwen3-8b-Q4_K_M.gguf';
const SHOTS = path.join(require('node:os').tmpdir(), 'aether-layout');

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks += 1;
  if (!ok) failed += 1;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(detail)));
}

function startApi(port) {
  const stamp = new Date().toISOString();
  const main = { id: MAIN, botId: LIGHTNING, model: GGUF, title: 'Aether', messages: [], helloed: true, createdAt: stamp, updatedAt: stamp };
  const state = {
    version: '1.0.0', hasKey: false, keyError: null,
    models: [{ id: GGUF, label: 'qwen3-8b-Q4_K_M', note: 'on this PC, 4.9 GB', supported: true }],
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
    if (url.pathname === '/api/state') return json(200, state);
    if (url.pathname === '/api/chat') return json(200, main);
    if (url.pathname === '/api/audio-level') return json(200, { level: 0, active: false });
    return json(200, main);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const server = await startApi(18840);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
    await context.addInitScript(() => {
      localStorage.setItem('aether.welcome.hidden', '1');
      localStorage.setItem('aether.draftModel', 'local:gguf:qwen3-8b-Q4_K_M.gguf');
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:18840/?t=' + TOKEN);
    await page.waitForSelector('#orb-waves');
    await page.waitForTimeout(800);

    const m = await page.evaluate(() => {
      const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
      const bar = document.querySelector('.topbar');
      const cs = getComputedStyle(bar);
      return {
        header: r('.topbar'), main: r('.main'), orb: r('#pulse'), pick: r('#model-select'), title: r('#chat-title'),
        window: { w: window.innerWidth, h: window.innerHeight },
        barBg: cs.backgroundColor, barBorder: cs.borderTopWidth, barShadow: cs.boxShadow,
        glassClass: bar.classList.contains('glass'),
        thread: r('#empty') || r('#thread'),
      };
    });
    const railOpen = await page.evaluate(() => Math.round(document.getElementById('sidebar').getBoundingClientRect().height));
    await page.click('#btn-sidebar');
    await page.waitForTimeout(900);
    const railShut = await page.evaluate(() => ({ closed: document.getElementById('app').classList.contains('side-closed'), h: Math.round(document.getElementById('sidebar').getBoundingClientRect().height) }));
    check('hiding the sidebar keeps the rail its compact pill height', railShut.closed && railShut.h === railOpen && railShut.h < 400, { railOpen, railShut });
    await page.click('#btn-sidebar');
    await page.waitForTimeout(700);
    check('the header has no glass class', !m.glassClass, m);
    check('the header has no background', m.barBg === 'rgba(0, 0, 0, 0)' || m.barBg === 'transparent', m.barBg);
    check('the header has no border', m.barBorder === '0px', m.barBorder);
    check('the header has no shadow', m.barShadow === 'none', m.barShadow);
    check('the orb sits at the top middle of the chat column', Math.abs((m.orb.x + m.orb.w / 2) - (m.main.x + m.main.w / 2)) < 6, { orb: m.orb, main: m.main });
    check('the orb is in the top part of the window', m.orb.y < 90, m.orb);
    check('the model picker is visible and inside the window', m.pick && m.pick.w > 60 && m.pick.r <= m.window.w && m.pick.x >= 0, m.pick);
    check('the picker and the orb do not overlap', m.pick && !(m.pick.x < m.orb.r && m.pick.r > m.orb.x && m.pick.y < m.orb.b && m.pick.b > m.orb.y), { pick: m.pick, orb: m.orb });
    check('the title sits left of the orb', m.title && m.title.r < m.orb.x, { title: m.title, orb: m.orb });
    check('the header is short (under 90 px), so the chat has the room', m.header.h < 90, m.header.h);
    check('the chat starts right under the header', m.thread && m.thread.y <= m.header.b + 40, { thread: m.thread, header: m.header });
    await page.screenshot({ path: path.join(SHOTS, 'layout-new.png') });
    check('no page errors', errors.length === 0, errors);
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed === 0 ? 'LAYOUT OK (' + checks + ' checks)' : failed + ' of ' + checks + ' checks FAILED');
  process.exit(failed === 0 ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
