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
const MAIN = '00000000000000000000000000000003';
const GGUF = 'local:gguf:qwen3-8b-Q4_K_M.gguf';
const OLLAMA = 'local:ollama:llama3.2:latest';
const CLAUDE = 'claude-haiku-5-5';
const GREETING = 'Hello, I am Aether. I can help with questions, writing, planning and code. Just tell me what you need.';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

// The API stand-in. It records the calls the page makes to a chat, so the test can see them.
const CLAUDE_MODELS = [
  { id: CLAUDE, label: 'Haiku 5.5', note: 'fastest' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', note: 'balanced' },
];
const LOCAL_MODELS = [
  { id: GGUF, label: 'qwen3-8b-Q4_K_M', note: 'on this PC, 4.9 GB' },
  { id: OLLAMA, label: 'llama3.2:latest', note: 'Ollama, on this PC' },
];

// The API stand-in for one scenario: which models the server lists and whether a key is saved.
// (The real server does this filtering in C++; this stand-in lists what the scenario says.)
function startApi(webPort, scenario) {
  const log = { chatsMade: [], messages: [], intros: [] };
  const state = {
    version: '1.0.0',
    hasKey: scenario.hasKey,
    keyError: null,
    models: scenario.models,
    bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: CLAUDE, builtin: 'lightning', instructions: '' }],
    colors: ['aqua', 'blue', 'green'],
  };
  const chats = new Map();
  // Aether keeps one chat, and it exists from the start, as the real server makes it. It has no model until one is picked.
  const stamp = new Date().toISOString();
  const main = { id: MAIN, botId: LIGHTNING, model: '', title: 'Aether', messages: [], helloed: false, createdAt: stamp, updatedAt: stamp };
  chats.set(MAIN, main);
  log.chatsMade.push(main);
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
      // The real server lists Claude's models after the models on this PC, and only while a key is saved.
      if (url.pathname === '/api/key' && req.method === 'POST') {
        state.hasKey = true;
        state.models = [...scenario.models, ...CLAUDE_MODELS];
        return json(200, { ok: true });
      }
      if (url.pathname === '/api/key/clear' && req.method === 'POST') {
        state.hasKey = false;
        state.models = scenario.models;
        return json(200, { ok: true });
      }
      if (url.pathname === '/api/state' && req.method === 'GET') return json(200, state);
      if (url.pathname === '/api/chat' && req.method === 'GET') return json(200, chats.get(MAIN));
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
      const chatMatch = url.pathname.match(/^\/api\/chats\/([^/]+)(\/messages|\/update|\/hello)?$/);
      if (chatMatch && chats.has(chatMatch[1])) {
        if (chatMatch[2] === '/hello' && req.method === 'POST') {
          const chat = chats.get(chatMatch[1]);
          if (chat.messages.length || chat.helloed) return json(409, { error: 'This chat already has messages.', code: 'has_messages' });
          log.intros.push(chat.id);
          chat.helloed = true;
          chat.messages.push({ id: 'h' + chat.id, role: 'user', text: 'Say hello.', attachments: [], hidden: true });
          chat.messages.push({ id: 'a' + chat.id, role: 'assistant', text: GREETING });
          return json(200, chat);
        }
        if (chatMatch[2] === '/messages' && req.method === 'POST') {
          const data = JSON.parse(body || '{}');
          const chat = chats.get(chatMatch[1]);
          res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
          // A hello is saved hidden with its reply; a message is saved with a short reply. Both stream like the real server.
          log.messages.push({ chat: chat.id, body: data });
          chat.messages.push({ id: 'u' + chat.messages.length, role: 'user', text: data.text || '', attachments: [] });
          chat.messages.push({ id: 'r' + chat.messages.length, role: 'assistant', text: 'Noted.' });
          return res.end(['{"t":"start","assistantId":"r"}', '{"t":"delta","text":"Noted."}', '{"t":"done"}'].join('\n') + '\n');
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

async function runScenario(name, scenario, port, run) {
  console.log('-- ' + name);
  const { server, log } = await startApi(port, scenario);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
  // Skip the first-run welcome here: these checks are about the model picker. onboarding_check.js covers the welcome.
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForFunction(() => document.querySelector('#key-status .txt').textContent !== 'Checking key');
    await run(page, log, port);
    check(name + ': no page errors', errors.length === 0, errors);
  } catch (err) {
    check(name + ': the check ran to its end', false, String(err && err.message ? err.message : err));
  } finally {
    await browser.close();
    server.close();
  }
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });

  // A. Models on this PC only, no key: the default is a local model, Claude is not offered, and it sends.
  await runScenario('A local only', { hasKey: false, models: LOCAL_MODELS }, 18765, async (page, log) => {
    const options = await page.$$eval('#model-select option', (os) => os.map((o) => o.value));
    check('A: picker lists the GGUF and Ollama models', options.includes(GGUF) && options.includes(OLLAMA), options);
    check('A: picker does not list Claude without a key', !options.some((v) => v.startsWith('claude-')), options);
    check('A: the default is the first local model', (await page.inputValue('#model-select')) === GGUF);
    let status = await page.textContent('#key-status .txt');
    check('A: status shows the local model', status === 'On this PC: Qwen3 8B', status);
    check('A: "No API key yet" is not shown', !status.includes('No API key'), status);
    await page.screenshot({ path: path.join(SHOTS, 'picker-1-clean.png') });

    // The hello of the new chat is sent by Aether on its own; wait for it to finish before sending.
    await page.waitForFunction((g) => document.body.innerText.includes(g), GREETING);
    check('A: the hello was sent once, on its own', log.intros.length === 1, log.intros);
    await page.fill('#input', 'Is it raining?');
    await page.click('#btn-send');
    await page.waitForTimeout(600);
    check('A: sending does not open Settings', !(await page.isVisible('#settings')));
    check('A: the message reached the chat', log.messages.length === 1 && log.messages[0].body.text === 'Is it raining?', log.messages);
    check('A: the new chat uses the local model', log.chatsMade.length === 1 && log.chatsMade[0].model === GGUF, log.chatsMade);
    check('A: the hidden request is not shown', !(await page.evaluate(() => document.body.innerText.includes('Say a short, friendly hello'))));
    await page.screenshot({ path: path.join(SHOTS, 'picker-2-chat-local.png') });

    await page.reload();
    await page.waitForFunction(() => document.querySelector('#key-status .txt').textContent !== 'Checking key');
    check('A: the choice is kept after reload', (await page.inputValue('#model-select')) === GGUF);
  });

  // B. No model on this PC and no key: the picker says so, and sending explains how to add one.
  await runScenario('B no models', { hasKey: false, models: [] }, 18766, async (page, log) => {
    const options = await page.$$eval('#model-select option', (os) => os.map((o) => o.textContent));
    check('B: picker says no model is on this PC', options.length === 1 && options[0].includes('No model on this PC yet'), options);
    const status = await page.textContent('#key-status .txt');
    check('B: status says no model yet', status === 'No model on this PC yet', status);
    await page.fill('#input', 'Hi');
    await page.click('#btn-send');
    await page.waitForTimeout(400);
    const text = await page.evaluate(() => document.body.innerText);
    check('B: sending opens Settings with both ways in: the key and a model', text.includes('Add your API key') && text.includes('Drop a .gguf file'), text.slice(0, 300));
    check('B: nothing was sent', log.messages.length === 0, log.messages);
    await page.screenshot({ path: path.join(SHOTS, 'picker-3-no-model.png') });
  });

  // C. A saved key: Claude is listed too, but the default is still the local model.
  await runScenario('C key saved', { hasKey: true, models: [...LOCAL_MODELS, ...CLAUDE_MODELS] }, 18767, async (page) => {
    await page.waitForFunction(() => document.querySelector('#key-status .txt').textContent !== 'Checking key');
    await page.waitForTimeout(600);  // let the page finish its first reads before clicking a tab
    const localOptions = await page.$$eval('#model-select option', (os) => os.map((o) => o.value));
    check('C: the On this PC tab lists only local models', localOptions.length > 0 && localOptions.every((o) => o.startsWith('local:')), localOptions);
    await page.evaluate(() => document.querySelector('#model-tabs [data-tab=claude]').click());
    const options = await page.$$eval('#model-select option', (os) => os.map((o) => o.value));
    check('C: Claude is listed once a key is saved (its own tab)', options.includes(CLAUDE) && options.every((o) => !o.startsWith('local:')), options);
    await page.evaluate(() => document.querySelector('#model-tabs [data-tab=local]').click());
    check('C: the default is still the local model', (await page.inputValue('#model-select')) === GGUF);
    await page.evaluate(() => document.querySelector('#model-tabs [data-tab=claude]').click());
    await page.selectOption('#model-select', CLAUDE);
    await page.waitForTimeout(150);
    const status = await page.textContent('#key-status .txt');
    check('C: picking Claude shows the saved key', status === 'Key saved on this PC', status);
  });

  // D. No model on this PC and no key; the key is saved from Settings: Claude's models appear at once, without a restart.
  await runScenario('D key saved later', { hasKey: false, models: [] }, 18768, async (page) => {
    check('D: the picker starts with no model', (await page.$$eval('#model-select option', (os) => os.map((o) => o.value))).join() === '');
    await page.click('#btn-settings');
    await page.fill('#key-input', 'sk-ant-test-picker-0123456789abcdef');
    await page.click('#key-save');
    await page.waitForFunction(() => document.querySelector('#key-msg').textContent === 'Key saved on this PC.');
    const saved = await page.$$eval('#model-select option', (os) => os.map((o) => o.value));
    check('D: after saving the key the picker lists Claude', saved.includes(CLAUDE) && saved.includes('claude-sonnet-5-5'), saved);
    check('D: and shows the bot\'s model', (await page.inputValue('#model-select')) === CLAUDE);
    check('D: the status shows the saved key', (await page.textContent('#key-status .txt')) === 'Key saved on this PC');
    await page.evaluate(() => document.querySelector('#model-tabs [data-tab=claude]').click());
    await page.selectOption('#model-select', 'claude-sonnet-5-5');
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Sonnet'));
    check('D: a Claude model can be picked', (await page.inputValue('#model-select')) === 'claude-sonnet-5-5');
    await page.click('#key-forget');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelector('#key-msg').textContent === 'The key was forgotten.');
    check('D: forgetting the key takes Claude out of the picker again',
      (await page.$$eval('#model-select option', (os) => os.map((o) => o.value))).every((v) => !v.startsWith('claude-')));
  });

  const failed = results.filter((r) => !r.ok).length;
  if (failed) {
    console.log(failed + ' of ' + results.length + ' checks FAILED');
    process.exit(1);
  }
  console.log('PICKER OK (' + results.length + ' checks)');
})();
