// Checks the model picker on the real page files (web/), with a stand-in for Aether's API.
// It needs no Aether.exe: it serves web/ and answers /api/... itself, then drives the page
// with Playwright and saves screenshots. The Windows UI probe (tests/ui_probe.js) drives the
// real window instead; run that too on the PC.
//
//   node tests/local_picker_check.js [--shots folder]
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
const LIGHTNING = '00000000000000000000000000000001';
const GGUF = 'local:gguf:qwen3-8b-Q4_K_M.gguf';
const OLLAMA = 'local:ollama:llama3.2:latest';
const CLAUDE = 'claude-haiku-5-5';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

// The API stand-in. It records the calls the page makes to a chat, so the test can see them.
function startApi(webPort) {
  const log = { chatsMade: [], messages: [] };
  const state = {
    version: '1.0.0',
    hasKey: false,
    keyError: null,
    models: [
      { id: CLAUDE, label: 'Haiku 5.5', note: 'fastest' },
      { id: GGUF, label: 'qwen3-8b-Q4_K_M', note: 'on this PC, 4.9 GB' },
      { id: OLLAMA, label: 'llama3.2:latest', note: 'Ollama, on this PC' },
    ],
    bots: [{ id: LIGHTNING, name: 'Lightning', color: 'aqua', model: CLAUDE, builtin: 'lightning', instructions: '' }],
    colors: ['aqua', 'blue', 'green'],
  };
  const chats = new Map();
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
        // Static files: the page is at /, its files under /static/.
        let file = url.pathname === '/' ? path.join(WEB, 'index.html') : path.join(WEB, url.pathname.replace('/static/', ''));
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
      if (req.headers['x-aether-token'] !== TOKEN) return json(403, { error: { message: 'no token' } });
      if (url.pathname === '/api/state' && req.method === 'GET') return json(200, state);
      if (url.pathname === '/api/chats' && req.method === 'GET') return json(200, { chats: [...chats.values()] });
      if (url.pathname === '/api/chats' && req.method === 'POST') {
        const data = JSON.parse(body || '{}');
        const chat = {
          id: 'chat' + (chats.size + 1),
          botId: data.botId || LIGHTNING,
          model: data.model || CLAUDE,
          title: 'New chat',
          messages: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        chats.set(chat.id, chat);
        log.chatsMade.push(chat);
        return json(200, chat);
      }
      const chatMatch = url.pathname.match(/^\/api\/chats\/([^/]+)(\/messages|\/update)?$/);
      if (chatMatch && chats.has(chatMatch[1])) {
        if (chatMatch[2] === '/messages' && req.method === 'POST') {
          log.messages.push({ chat: chatMatch[1], body: JSON.parse(body || '{}') });
          res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
          return res.end('');
        }
        if (url.pathname.endsWith('/update') && req.method === 'POST') {
          const chat = chats.get(chatMatch[1]);
          Object.assign(chat, JSON.parse(body || '{}'));
          return json(200, chat);
        }
        return json(200, chats.get(chatMatch[1]));
      }
      return json(200, {});
    });
  });
  return new Promise((resolve) => server.listen(webPort, '127.0.0.1', () => resolve({ server, log })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18765;
  const { server, log } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const url = 'http://127.0.0.1:' + port + '/';
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#key-status .txt').textContent !== 'Checking key');

    // 1. The picker is on screen and lists the models on this PC.
    const pickerVisible = await page.isVisible('#model-select');
    check('header model picker is visible on the clean page', pickerVisible);
    const options = await page.$$eval('#model-select option', (os) => os.map((o) => o.value));
    check('picker lists the GGUF model', options.includes(GGUF), options);
    check('picker lists the Ollama model', options.includes(OLLAMA), options);
    check('picker still lists the Claude models', options.includes(CLAUDE), options);
    await page.screenshot({ path: path.join(SHOTS, 'picker-1-clean.png') });

    // 2. Choosing a model on this PC replaces "No API key yet" and needs no key.
    await page.selectOption('#model-select', GGUF);
    await page.waitForTimeout(150);
    let status = await page.textContent('#key-status .txt');
    check('status shows the local model', status === 'On this PC: qwen3-8b-Q4_K_M', status);
    check('"No API key yet" is gone with a local model', !status.includes('No API key'), status);
    const okClass = await page.getAttribute('#key-status', 'class');
    check('status dot shows ready for a local model', okClass.includes('ok'), okClass);

    // 3. The choice is remembered across a reload.
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#key-status .txt').textContent !== 'Checking key');
    const picked = await page.inputValue('#model-select');
    check('choice is remembered after reload', picked === GGUF, picked);
    status = await page.textContent('#key-status .txt');
    check('status still shows the local model after reload', status === 'On this PC: qwen3-8b-Q4_K_M', status);

    // 4. Sending with a local model works with no key: no Settings pop-up, and the message goes out.
    await page.fill('#input', 'Is it raining?');
    await page.click('#btn-send');
    await page.waitForTimeout(600);
    const settingsOpen = await page.isVisible('#settings');
    check('sending with a local model does not open Settings', !settingsOpen);
    check('the message reached the chat', log.messages.length === 1 && log.messages[0].body.text === 'Is it raining?', log.messages);
    check('the new chat was made with the local model', log.chatsMade.length === 1 && log.chatsMade[0].model === GGUF, log.chatsMade);
    await page.screenshot({ path: path.join(SHOTS, 'picker-2-chat-local.png') });

    // 5. A Claude model with no key still asks for the key first.
    await page.selectOption('#model-select', CLAUDE);
    await page.waitForTimeout(150);
    status = await page.textContent('#key-status .txt');
    check('Claude with no key shows "No API key yet"', status === 'No API key yet', status);
    await page.fill('#input', 'Hello');
    await page.click('#btn-send');
    await page.waitForTimeout(400);
    check('Claude with no key opens Settings', await page.isVisible('#settings'));
    check('no message was sent for Claude without a key', log.messages.length === 1, log.messages.length);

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
  console.log('PICKER OK (' + results.length + ' checks)');
})();
