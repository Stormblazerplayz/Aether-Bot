// Checks the reply panels on the real page (web/) against a stand-in API: each kind renders, a hostile label is shown
// as text and runs nothing, a tap or a submit sends its text as the next message, a panel answered once stays
// answered, a form checks its numbers before it sends, and a panel that is still streaming is not shown half-made.
// Saves screenshots of every kind at 2x. Run from the project folder:  node tests/ui_check.js
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');

const WEB = path.resolve(__dirname, '..', 'web');
const TOKEN = 'ui-test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';
const GGUF = 'local:gguf:qwen3-8b-Q4_K_M.gguf';
const PORT = 18841;
const SHOTS = path.join(os.tmpdir(), 'aether-ui');

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks += 1;
  if (!ok) failed += 1;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(detail)));
}

const panel = (obj) => '```aether-ui\n' + JSON.stringify(obj) + '\n```';
const HOSTILE = '<img src=x onerror="window.__xss=1"><b>bold</b>';
const REPLY = [
  'Let me help you choose.',
  panel({ kind: 'choices', title: 'Which format?', options: [{ label: 'Short', send: 'Short please' }, { label: 'Full' }] }),
  panel({ kind: 'form', title: 'Timer', submit: 'Start', fields: [{ label: 'Minutes', type: 'number', required: true }, { label: 'Task' }] }),
  panel({ kind: 'progress', label: 'Steps done', value: 40, detail: '2 of 5' }),
  panel({ kind: 'card', tone: 'warn', title: HOSTILE, text: 'Check first' }),
  panel({ kind: 'video', src: 'x' }),
  panel({ kind: 'panel', title: 'Your PC', rows: [{ key: 'RAM', value: '32 GB' }, { key: 'Disk free', value: '120 GB' }] }),
  'The end.',
].join('\n\n');
const STREAM_PARTS = [
  'Here is ',
  'a live card.\n\n```aether-ui\n{"kind":"card",',
  '"title":"Live"}\n```\n\n',
  '```aether-ui\n' + JSON.stringify({ kind: 'panel', title: 'Your PC', rows: [{ key: 'RAM', value: '32 GB' }, { key: 'Disk free', value: '120 GB' }] }) + '\n```\n\n',
  'Done.',
];

function startApi() {
  const stamp = new Date().toISOString();
  const main = {
    id: MAIN, botId: LIGHTNING, model: GGUF, title: 'Aether', helloed: true, createdAt: stamp, updatedAt: stamp,
    messages: [
      { id: 'u0', role: 'user', text: 'Help me choose' },
      { id: 'a0', role: 'assistant', text: REPLY, usage: { stopReason: 'end_turn' } },
    ],
  };
  const state = {
    version: '1.0.0', hasKey: false, keyError: null,
    models: [{ id: GGUF, label: 'qwen3-8b-Q4_K_M', note: 'on this PC, 4.9 GB', supported: true }],
    bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: '', builtin: 'lightning', instructions: '' }],
    colors: ['aqua', 'blue', 'green'],
  };
  const posted = [];
  let turns = 0;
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
    if (url.pathname === '/api/audio-level') return json(200, { level: 0, active: false });
    if (req.method === 'POST' && url.pathname === '/api/chats/' + MAIN + '/messages') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const sent = JSON.parse(body || '{}');
        posted.push(sent);
        turns += 1;
        const streaming = sent.text === 'stream test';
        const full = streaming ? STREAM_PARTS.join('') : 'Sure.';
        main.messages.push({ id: 'u' + turns, role: 'user', text: sent.text });
        main.messages.push({ id: 'a' + turns, role: 'assistant', text: full, usage: { stopReason: 'end_turn' } });
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
        res.write('{"t":"start","assistantId":"a' + turns + '"}\n');
        const parts = streaming ? STREAM_PARTS : [full];
        let i = 0;
        const step = () => {
          if (i < parts.length) {
            res.write(JSON.stringify({ t: 'delta', text: parts[i] }) + '\n');
            i += 1;
            return setTimeout(step, 400);
          }
          res.write('{"t":"done"}\n');
          res.end();
        };
        step();
      });
      return;
    }
    return json(200, main);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve({ server, posted })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const { server, posted } = await startApi();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
    await context.addInitScript(() => {
      localStorage.setItem('aether.welcome.hidden', '1');
      localStorage.setItem('aether.draftModel', 'local:gguf:qwen3-8b-Q4_K_M.gguf');
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + PORT + '/?t=' + TOKEN);
    await page.waitForSelector('.msg.assistant .ui-stack');
    await page.waitForTimeout(300);

    const reply = page.locator('.msg.assistant').first();
    const boxes = await reply.locator('.ui-box').count();
    check('four panels show: the cap is 4, so the fifth valid one and the invalid one are dropped', boxes === 4, boxes);
    check('the fifth panel, over the cap, shows nothing', !(await reply.innerText()).includes('Your PC'), null);
    const md = await reply.locator('.md').innerText();
    check('the reply text shows, with no raw block text left in it',
      md.includes('Let me help you choose.') && md.includes('The end.') && !md.includes('aether-ui') && !md.includes('"kind"'), md);

    const xss = await page.evaluate(() => ({
      flag: window.__xss, img: document.querySelectorAll('.ui-card img').length,
      title: document.querySelector('.ui-card .ui-title').textContent,
      bold: document.querySelectorAll('.ui-card b').length,
    }));
    check('a hostile label runs nothing', xss.flag === undefined, xss);
    check('a hostile label adds no element', xss.img === 0 && xss.bold === 0, xss);
    check('a hostile label shows as its literal text', xss.title === HOSTILE, xss.title);

    const bar = await page.evaluate(() => {
      const t = document.querySelector('.ui-track');
      return { now: t.getAttribute('aria-valuenow'), width: t.querySelector('.ui-fill').style.width,
        pct: document.querySelector('.ui-pct').textContent, detail: document.querySelector('.ui-progress .ui-detail').textContent };
    });
    check('progress shows 40 in the bar, the label and the aria value', bar.now === '40' && bar.width === '40%' && bar.pct === '40%', bar);
    check('progress shows its detail line', bar.detail === '2 of 5', bar.detail);

    await reply.screenshot({ path: path.join(SHOTS, '1-all-kinds.png') });

    // A draft in the composer must survive a tap on a panel.
    await page.fill('#input', 'my own draft');
    await reply.locator('.ui-choice', { hasText: 'Short' }).click();
    await page.waitForFunction(() => document.querySelector('#btn-send').getAttribute('aria-label') === 'Send message');
    await page.waitForTimeout(200);
    check('a tap sends its send text as the next message', posted.length === 1 && posted[0].text === 'Short please', posted);
    check('a tap leaves the composer draft alone', (await page.inputValue('#input')) === 'my own draft', null);
    const locked = await page.evaluate(() => {
      const group = document.querySelector('.msg.assistant .ui-choices');
      return { answered: group.classList.contains('answered'), disabled: Array.from(group.querySelectorAll('button')).every((b) => b.disabled) };
    });
    check('an answered choice stays locked after the thread redraws', locked.answered && locked.disabled, locked);

    const form = reply.locator('form.ui-form');
    await form.locator('input').first().fill('abc');
    await form.locator('button[type=submit]').click();
    const note1 = await form.locator('.ui-note').textContent();
    check('a form with a bad number says so and sends nothing', note1 === 'Minutes must be a number.' && posted.length === 1, { note1, sent: posted.length });
    await form.locator('input').first().fill('');
    await form.locator('button[type=submit]').click();
    const note2 = await form.locator('.ui-note').textContent();
    check('a required field left empty is named and sends nothing', note2 === 'Minutes is needed.' && posted.length === 1, { note2, sent: posted.length });
    await form.locator('input').first().fill('25');
    await form.locator('input').nth(1).fill('Essay');
    await form.locator('button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('#btn-send').getAttribute('aria-label') === 'Send message');
    await page.waitForTimeout(200);
    check('a submitted form sends its title and each filled field', posted.length === 2 && posted[1].text === 'Timer\nMinutes: 25\nTask: Essay', posted);

    // Streaming: a panel is not drawn until its block closes, and then it shows once.
    await page.fill('#input', 'stream test');
    await page.click('#btn-send');
    await page.waitForFunction(() => document.body.textContent.includes('Here is'));
    const midA = await page.evaluate(() => {
      const all = document.querySelectorAll('.msg.assistant');
      return { boxes: all[all.length - 1].querySelectorAll('.ui-box').length, raw: document.body.innerText.includes('aether-ui') };
    });
    check('while streaming, an open block is not shown half-made', midA.boxes === 0 && !midA.raw, midA);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.ui-card .ui-title')).some((n) => n.textContent === 'Live'), null, { timeout: 5000 });
    const live = await page.evaluate(() => document.querySelectorAll('.ui-card').length);
    check('a streamed card shows once its block closes, next to the earlier one', live === 2, live);
    await page.waitForFunction(() => document.querySelector('#btn-send').getAttribute('aria-label') === 'Send message', null, { timeout: 5000 });
    await page.waitForTimeout(300);
    const finalCount = await page.evaluate(() => document.querySelectorAll('.ui-card').length);
    check('after the reply ends the streamed card is still one card', finalCount === 2, finalCount);
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('.ui-panel dt, .ui-panel dd')).map((n) => n.textContent));
    check('a streamed rows panel shows its keys and values', JSON.stringify(rows) === JSON.stringify(['RAM', '32 GB', 'Disk free', '120 GB']), rows);

    await page.locator('.msg.assistant').nth(0).locator('.ui-form').screenshot({ path: path.join(SHOTS, '2-form.png') });
    await page.screenshot({ path: path.join(SHOTS, '3-page.png') });
    check('no page errors', errors.length === 0, errors);
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log(failed === 0 ? 'UI OK (' + checks + ' checks)' : failed + ' of ' + checks + ' checks FAILED');
  process.exit(failed === 0 ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
