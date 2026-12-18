// Checks "Your own instructions" in Settings on the real page files (web/): the box starts empty, the count and the
// "not saved yet" note, Save posts the text, it is still there after a reload, Clear posts an empty text, and a
// failed save shows the server's words and keeps what was typed. The server is played by a small in-memory stand-in.
//
//   node tests/system_prompt_check.js [--shots folder]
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

function startApi(port) {
  const model = { systemPrompt: '', posts: [], failNext: false };
  const chat = { id: MAIN, botId: LIGHTNING, model: CLAUDE, title: 'Aether', helloed: true, messages: [{ id: 'h1', role: 'assistant', text: 'Hi, I am Aether.' }] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const json = (code, value) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(value));
      };
      if (url.pathname === '/__fail') { model.failNext = true; return json(200, {}); }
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
      if (p === '/api/settings') {
        if (req.method === 'POST') {
          const data = JSON.parse(body);
          model.posts.push(data);
          if ('systemPrompt' in data) {
            if (model.failNext) { model.failNext = false; return json(500, { error: 'The setting could not be saved on this PC.', code: 'storage' }); }
            model.systemPrompt = data.systemPrompt.replace(/\r\n/g, '\n').trim();
          }
        }
        return json(200, { profile: {}, systemPrompt: model.systemPrompt, maxSystemPromptChars: 20000 });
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
  const port = 18811;
  const { server, model } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const open = async () => {
    await page.click('#btn-settings');
    await page.waitForSelector('#set-system');
    await page.waitForFunction(() => document.querySelector('#set-system-count').textContent.length > 0);
    await page.locator('#set-system').scrollIntoViewIfNeeded();
  };
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-settings');
    await open();
    check('the box starts empty with a count', (await page.inputValue('#set-system')) === '' && (await page.locator('#set-system-count').innerText()) === '0 / 20000');
    check('it has its own heading and a plain explanation', (await page.locator('#set-system').locator('xpath=..').innerText()).includes('Your own instructions') && (await page.locator('#set-system').locator('xpath=..').innerText()).includes('every reply'));
    await page.fill('#set-system', 'Answer like a pirate.\nNever use lists.');
    check('typing shows the count and that it is not saved yet', (await page.locator('#set-system-count').innerText()) === '38 / 20000 · not saved yet');
    await page.click('#set-system-save');
    await page.waitForFunction(() => document.querySelector('#set-system-msg').textContent.includes('Saved'));
    check('Save posts the text', model.posts.some((q) => q.systemPrompt === 'Answer like a pirate.\nNever use lists.') && model.systemPrompt === 'Answer like a pirate.\nNever use lists.');
    check('after saving the "not saved" note is gone', (await page.locator('#set-system-count').innerText()) === '38 / 20000');
    await page.screenshot({ path: path.join(SHOTS, 'system-prompt.png'), clip: await page.locator('#set-system').locator('xpath=..').boundingBox() });

    await page.reload();
    await page.waitForSelector('#btn-settings');
    await open();
    check('after a reload the text is still there', (await page.inputValue('#set-system')) === 'Answer like a pirate.\nNever use lists.');

    // spaces around it are trimmed by the server, and the box shows what was kept
    await page.fill('#set-system', '   Be kind.   ');
    await page.click('#set-system-save');
    await page.waitForFunction(() => document.querySelector('#set-system').value === 'Be kind.');
    check('the box shows the trimmed text that was kept', (await page.locator('#set-system-count').innerText()) === '8 / 20000');

    // a failed save
    await page.evaluate(() => fetch('/__fail'));
    await page.fill('#set-system', 'Keep this typing');
    await page.click('#set-system-save');
    await page.waitForFunction(() => document.querySelector('#set-system-msg').textContent.includes('could not be saved'));
    check('a failed save says so and keeps what was typed', (await page.inputValue('#set-system')) === 'Keep this typing' && (await page.locator('#set-system-count').innerText()).includes('not saved yet') && (await page.locator('#set-system-msg').getAttribute('class')).includes('err'));

    // clear
    await page.click('#set-system-clear');
    await page.waitForFunction(() => document.querySelector('#set-system-msg').textContent.includes('Cleared'));
    check('Clear empties the box and posts an empty text', (await page.inputValue('#set-system')) === '' && model.posts[model.posts.length - 1].systemPrompt === '' && model.systemPrompt === '');
    check('the other settings are not touched by it', model.posts.every((q) => !('profile' in q)));
    check('the box stops at 20000 characters', (await page.getAttribute('#set-system', 'maxlength')) === '20000');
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
