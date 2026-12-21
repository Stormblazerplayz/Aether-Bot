// Checks the "When the Claude plan runs out" setting and the replies that come out of it, on the real page files (web/):
// the four choices and the API model in Settings (defaults, saving, kept after a reload), the note above a reply that
// used the API key, the "Use the API key for this reply" button on a used-up plan (it sends viaApi once), that an older
// used-up plan loses its button, and that a rate limit never offers the key. The server is a small in-memory stand-in
// that streams replies one JSON object per line, the way the core does.
//
//   node tests/plan_out_check.js [--shots folder]        AETHER_WEB=folder tests another copy of web/
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const WEB = process.env.AETHER_WEB ? path.resolve(process.env.AETHER_WEB) : path.join(ROOT, 'web');
const at = process.argv.indexOf('--shots');
const SHOTS = path.resolve(at > 0 ? process.argv[at + 1] : path.join(ROOT, 'screenshots'));
const TOKEN = 'test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';
const PLAN = 'claude-plan:claude-sonnet-5-5';
const NOTE = 'This reply uses your API key with Haiku 5.5, because your Claude plan is used up.';
const PLAN_MSG = "Your Claude plan's limit is reached for now. Wait a while, or pick another model.";
const RATE_MSG = 'Rate limit reached. Wait a moment, then try again.';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(25);
  }
  return false;
}

function startApi(port) {
  const st = {
    settings: {},  // what Settings saved: whenPlanRunsOut, apiModel
    posts: [],     // the Settings bodies the page sent
    sends: [],     // the message bodies the page sent
    reply: [],     // the events the next reply streams
    stored: null,  // the assistant message the next reply leaves in the chat (null: none)
    refreshes: 0,  // how often the page read the chat back
    failSettings: false,  // true: reading the settings fails, so only the markup's own default shows
    chat: { id: MAIN, botId: LIGHTNING, model: PLAN, title: 'Plan check', helloed: true, messages: [] },
  };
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
        return json(200, {
          version: '1.0.0', hasKey: true, keyError: null, colors: ['aqua'],
          models: [{ id: PLAN, label: 'Sonnet 5.5', note: 'Your Claude plan' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: PLAN, builtin: 'lightning', instructions: '' }],
        });
      }
      if (p === '/api/settings') {
        if (req.method === 'GET' && st.failSettings) return json(500, { error: 'The settings could not be read.' });
        if (req.method === 'POST') {
          const data = JSON.parse(body);
          st.posts.push(data);
          if ('whenPlanRunsOut' in data) st.settings.whenPlanRunsOut = data.whenPlanRunsOut;
          if ('apiModel' in data) st.settings.apiModel = data.apiModel;
        }
        return json(200, {
          profile: {}, systemPrompt: '', maxSystemPromptChars: 20000, etaOnWork: true, askFirst: false,
          whenPlanRunsOut: st.settings.whenPlanRunsOut || 'stay',
          apiModel: st.settings.apiModel || 'claude-haiku-5-5',
        });
      }
      if (p === '/api/chat') return json(200, st.chat);
      if (p === '/api/chats/' + MAIN && req.method === 'GET') {
        st.refreshes += 1;
        return json(200, st.chat);
      }
      if (p === '/api/chats/' + MAIN + '/messages' && req.method === 'POST') {
        const data = JSON.parse(body);
        st.sends.push(data);
        if (data.regenerate) {
          const last = st.chat.messages[st.chat.messages.length - 1];
          if (last && last.role === 'assistant') st.chat.messages.pop();
        } else {
          st.chat.messages.push({ id: 'u' + st.chat.messages.length, role: 'user', text: data.text, attachments: [], ts: '' });
        }
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
        for (const event of st.reply) res.write(JSON.stringify(event) + '\n');
        if (st.stored) {
          st.chat.messages.push(Object.assign({ id: 'a' + st.chat.messages.length, role: 'assistant', text: '', ts: '' }, st.stored));
        }
        return res.end();
      }
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools') return json(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent') return json(200, { running: false, permissions: {}, threads: [], pending: [], due: [], needsYou: 0 });
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, st })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18812;
  const { server, st } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const load = async () => {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-settings');
  };
  const picked = () => page.evaluate(() => {
    const r = document.querySelector('input[name="plan-out"]:checked');
    return r ? r.value : null;
  });
  const openSettings = async () => {
    await page.click('#btn-settings');
    await page.waitForSelector('#plan-out-sec');
    await page.locator('#plan-out-sec').scrollIntoViewIfNeeded();
  };
  // Sends one message and waits until the page has read the chat back after the reply.
  const send = async (text) => {
    const before = st.refreshes;
    await page.fill('#input', text);
    await page.click('#btn-send');
    await until(() => st.refreshes > before);
    await page.waitForFunction(() => !document.body.classList.contains('thinking'));
    await sleep(150);
  };
  // True when the newest API-key note sits above the reply text in the same reply.
  const noteAboveReply = () => page.evaluate((note) => {
    const notes = document.querySelectorAll('.reply-note.api-note');
    const last = notes[notes.length - 1];
    const md = last && last.parentElement.querySelector('.md');
    return !!(last && md && last.textContent === note && (last.compareDocumentPosition(md) & Node.DOCUMENT_POSITION_FOLLOWING));
  }, NOTE);
  const offerButtons = () => page.locator('.error-box button', { hasText: 'Use the API key for this reply' });

  try {
    // ---- Settings
    st.failSettings = true;
    await load();
    await openSettings();
    check('if the settings cannot be read, the markup default shows: stay', (await picked()) === 'stay' && st.posts.length === 0);
    st.failSettings = false;
    await load();
    await openSettings();
    await page.waitForFunction(() => document.querySelector('#api-model').options.length === 4);
    const labels = await page.locator('#plan-out-sec label.welcome-check').allInnerTexts();
    check('the section has its heading and four choices', (await page.locator('#plan-out-sec h3').innerText()) === 'When the Claude plan runs out' && labels.length === 4, labels);
    check('each choice says what it does in plain words',
      /limited/.test(labels[0]) && /Ask me first/.test(labels[1]) && /Switch to my API key automatically/.test(labels[2]) && /only my API key/.test(labels[3]), labels);
    check('the default is stay on the plan, and nothing was saved on open', (await picked()) === 'stay' && st.posts.length === 0);
    check('the API model starts on Haiku 5.5', (await page.inputValue('#api-model')) === 'claude-haiku-5-5');
    check('the API model list has the four API models', (await page.locator('#api-model option').allInnerTexts()).join('|') === 'Haiku 5.5|Sonnet 5.5|Opus 5.5|Fable 5.2');
    await page.locator('#plan-out-sec').screenshot({ path: path.join(SHOTS, 'plan-out-settings.png') });

    await page.check('input[name="plan-out"][value="ask"]');
    await until(() => st.posts.some((q) => q.whenPlanRunsOut === 'ask'));
    await until(async () => (await picked()) === 'ask');
    check('picking "ask" saves it and keeps it on screen', st.settings.whenPlanRunsOut === 'ask' && (await picked()) === 'ask');
    await page.selectOption('#api-model', 'claude-sonnet-5-5');
    await until(() => st.posts.some((q) => q.apiModel === 'claude-sonnet-5-5'));
    check('picking an API model saves it', st.settings.apiModel === 'claude-sonnet-5-5' && (await page.inputValue('#api-model')) === 'claude-sonnet-5-5');
    await load();
    await openSettings();
    await until(async () => (await picked()) === 'ask');
    check('both choices are still there after a reload', (await picked()) === 'ask' && (await page.inputValue('#api-model')) === 'claude-sonnet-5-5');

    // ---- A used-up plan saved earlier, with the offer: the button answers once with the key
    st.chat.messages = [
      { id: 'u1', role: 'user', text: 'Plan question', attachments: [], ts: '' },
      { id: 'a1', role: 'assistant', text: '', ts: '', error: PLAN_MSG, errorKind: 'plan_out', offerApi: true },
    ];
    await load();
    await page.waitForSelector('.error-box');
    const planTitle = await page.locator('.error-box .err-kind').first().textContent();
    const boxText = await page.locator('.error-box').first().innerText();
    check('a used-up plan shows its own title and words', planTitle === 'Claude plan used up' && boxText.includes(PLAN_MSG), { planTitle, boxText });
    check('the offer button shows on the newest used-up plan', (await offerButtons().count()) === 1);
    st.reply = [{ t: 'start', assistantId: 'x1' }, { t: 'delta', text: 'Answer with the key.' }, { t: 'done', assistantId: 'x1' }];
    st.stored = { text: 'Answer with the key.', apiNote: NOTE };
    await offerButtons().click();
    await page.waitForFunction(() => document.body.innerText.includes('Answer with the key.'));
    await until(() => st.refreshes > 0);
    await page.waitForFunction(() => !document.body.classList.contains('thinking'));
    await sleep(150);
    const sent = st.sends[st.sends.length - 1];
    check('the button sends regenerate with viaApi, once', st.sends.length === 1 && sent.regenerate === true && sent.viaApi === true, st.sends);
    check('the setting stays ask after the button', st.settings.whenPlanRunsOut === 'ask');
    check('the reply says it used the API key, above its text', await noteAboveReply());

    // ---- ask, live: the next used-up plan offers the key; the old offer is gone once a newer message is sent
    st.reply = [{ t: 'start', assistantId: 'y1' }, { t: 'error', kind: 'plan_out', message: PLAN_MSG, offerApi: true }];
    st.stored = { text: '', error: PLAN_MSG, errorKind: 'plan_out', offerApi: true };
    await send('Second question');
    check('ask shows the offer after a used-up plan, live and saved', (await offerButtons().count()) === 1);
    await page.locator('#thread').screenshot({ path: path.join(SHOTS, 'plan-out-thread-offer.png') });

    st.settings.whenPlanRunsOut = 'stay';
    st.reply = [{ t: 'start', assistantId: 'z1' }, { t: 'error', kind: 'plan_out', message: PLAN_MSG }];
    st.stored = { text: '', error: PLAN_MSG, errorKind: 'plan_out' };
    await send('Third question');
    check('stay shows no offer, and the older offer is gone', (await offerButtons().count()) === 0 && (await page.locator('.error-box').count()) === 2);

    // ---- switch: the reply goes on with the key; the note comes before the text, live and saved
    st.settings.whenPlanRunsOut = 'switch';
    st.reply = [
      { t: 'start', assistantId: 'w1' },
      { t: 'note', text: NOTE },
      { t: 'delta', text: 'Fallback answer.' },
      { t: 'done', assistantId: 'w1' },
    ];
    st.stored = { text: 'Fallback answer.', apiNote: NOTE };
    const boxesBefore = await page.locator('.error-box').count();
    await send('Fourth question');
    check('switch answers with the key and says so above the reply', await noteAboveReply() && (await page.locator('.reply-note.api-note').count()) === 2);
    check('switch shows no error and no offer', (await page.locator('.error-box').count()) === boxesBefore && (await offerButtons().count()) === 0);

    // ---- a rate limit is a wait: no offer, whatever the setting
    st.settings.whenPlanRunsOut = 'switch';
    st.reply = [{ t: 'start', assistantId: 'v1' }, { t: 'error', kind: 'rate', message: RATE_MSG }];
    st.stored = { text: '', error: RATE_MSG, errorKind: 'rate' };
    await send('Fifth question');
    const rateTitle = await page.locator('.error-box .err-kind').last().textContent();
    check('a rate limit keeps its own title and shows no offer', rateTitle === 'Rate limit' && (await offerButtons().count()) === 0, rateTitle);

    await page.locator('#thread').screenshot({ path: path.join(SHOTS, 'plan-out-thread-switch.png') });
  } catch (err) {
    check('the run finished', false, String((err && err.stack) || err));
  }
  check('no page errors', errors.length === 0, errors);
  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(results.length - failed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
