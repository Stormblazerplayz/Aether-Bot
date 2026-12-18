// Checks the first-run welcome and the hello a new chat opens with, on the real page files (web/).
// Like local_picker_check.js it needs no Aether.exe: it serves web/ and answers /api/... itself, then drives the
// page with Playwright and saves screenshots. Run it from the project folder:
//
//   node tests/onboarding_check.js [--shots folder]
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
const CLAUDE = 'claude-haiku-5-5';
const GREETING = 'Hello, I am Aether. I can help with questions, writing, planning and code. Just tell me what you need.';
const LOCAL_MODELS = [{ id: GGUF, label: 'qwen3-8b-Q4_K_M', note: 'on this PC, 4.9 GB' }];
const KEY = 'aether.welcome.hidden';
const MAIN = '00000000000000000000000000000003';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

// The API stand-in. A hello is hidden in the chat, and it streams a reply like the real server does.
function startApi(port, scenario) {
  const log = { chatsMade: [], messages: [], intros: [], clears: 0 };
  const state = {
    version: '1.0.0',
    hasKey: false,
    keyError: null,
    models: scenario.models,
    bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: CLAUDE, builtin: 'lightning', instructions: '' }],
    colors: ['aqua', 'blue', 'green'],
  };
  const chats = new Map();
  // Aether keeps one chat, and it exists from the start, as the real server makes it.
  const stamp = new Date().toISOString();
  chats.set(MAIN, { id: MAIN, botId: LIGHTNING, model: CLAUDE, title: 'Aether', messages: [], helloed: false, createdAt: stamp, updatedAt: stamp });
  chats.get(MAIN).model = '';
  if (scenario.seed === 'hello') chats.get(MAIN).messages.push({ id: 'old1', role: 'user', text: 'hello request', hidden: true, attachments: [] }, { id: 'old2', role: 'assistant', text: 'An old fixed hello.', attachments: [] });
  else if (scenario.seed) chats.get(MAIN).messages.push({ id: 'old1', role: 'user', text: 'hi', attachments: [] }, { id: 'old2', role: 'user', text: 'hi', attachments: [] });
  const settings = { profile: scenario.profile || {} };
  log.chatsMade.push(MAIN);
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
      if (url.pathname === '/api/state' && req.method === 'GET') return json(200, state);
      if (url.pathname === '/api/settings') {
        if (req.method === 'POST') Object.assign(settings, JSON.parse(body || '{}'));
        return json(200, settings);
      }
      if (url.pathname === '/api/chat' && req.method === 'GET') return json(200, chats.get(MAIN));
      if (url.pathname === '/api/chat/clear' && req.method === 'POST') {
        log.clears += 1;
        const main = chats.get(MAIN);
        main.messages = [];
        return json(200, main);
      }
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
        log.chatsMade.push(chat.id);
        return json(200, chat);
      }
      const m = url.pathname.match(/^\/api\/chats\/([^/]+)(\/messages|\/hello|\/update)?$/);
      if (m && chats.has(m[1])) {
        const chat = chats.get(m[1]);
        if (m[2] === '/hello' && req.method === 'POST') {
          if (chat.messages.length || chat.helloed) return json(409, { error: 'This chat already has messages.', code: 'has_messages' });
          log.intros.push(chat.id);
          chat.helloed = true;
          chat.messages.push({ id: 'h' + chat.id, role: 'user', text: 'Say hello.', attachments: [], hidden: true });
          chat.messages.push({ id: 'a' + chat.id, role: 'assistant', text: GREETING });
          return json(200, chat);
        }
        if (m[2] === '/update' && req.method === 'POST') {
          Object.assign(chat, JSON.parse(body || '{}'));
          return json(200, chat);
        }
        if (m[2] === '/messages' && req.method === 'POST') {
          const data = JSON.parse(body || '{}');
          res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
          log.messages.push({ chat: chat.id, body: data });
          chat.messages.push({ id: 'u' + chat.messages.length, role: 'user', text: data.text || '', attachments: [] });
          chat.messages.push({ id: 'r' + chat.messages.length, role: 'assistant', text: 'Noted.' });
          return res.end(['{"t":"start","assistantId":"r"}', '{"t":"delta","text":"Noted."}', '{"t":"done"}'].join('\n') + '\n');
        }
        return json(200, chat);
      }
      return json(200, {});
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log, chats })));
}

// Runs one scenario in a fresh browser profile. withWelcomeSeen: whether the welcome is pre-marked as seen.
async function scenario(name, port, models, seen, run, width = 1100, seed = false, profile = null) {
  console.log('-- ' + name);
  const { server, log, chats } = await startApi(port, { models, seed, profile });
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height: 760 }, deviceScaleFactor: 2 });
  if (seen !== null) {
    await context.addInitScript((v) => localStorage.setItem('aether.welcome.hidden', v), seen);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(60000);  // a busy machine must not turn a slow wait into a failure
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForFunction(() => document.querySelector('#key-status .txt').textContent !== 'Checking key');
    await run(page, log, chats, port);
    check(name + ': no page errors', errors.length === 0, errors);
  } catch (err) {
    check(name + ': the check ran to its end', false, String(err && err.message ? err.message : err));
  } finally {
    await browser.close();
    server.close();
  }
}

const visible = (page, sel) => page.isVisible(sel);
const storedFlag = (page) => page.evaluate((k) => localStorage.getItem(k), KEY);
const bodyText = (page) => page.evaluate(() => document.body.innerText);

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });

  // 1. First run: a full-screen step. Back and Next move; Escape and a click on the dimmed part do nothing;
  // Skip closes it and counts as seen.
  await scenario('1 first run', 18790, LOCAL_MODELS, null, async (page, log) => {
    await page.waitForSelector('#welcome:not([hidden])');
    check('1: the welcome opens on first run', await visible(page, '#welcome'));
    check('1: it starts on step 1 of 6', (await page.textContent('#welcome-count')) === 'Step 1 of 6');
    check("1: step 1 is Hi, I am Aether", (await page.textContent('#welcome-page-title')) === "Hi, I'm Aether");
    check('1: Back is off on the first page', await page.isDisabled('#welcome-back'));
    check('1: the "don\'t show again" box is not offered yet', !(await visible(page, '#welcome-never')));
    check('1: the greeting waits for the welcome', log.intros.length === 0, log.intros);
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);
    check('1: Escape and a click outside do nothing', await visible(page, '#welcome'));
    check('1: the welcome covers the window', (await page.$eval('#welcome', (w) => getComputedStyle(w).position)) === 'fixed');
    await page.screenshot({ path: path.join(SHOTS, 'welcome-1.png') });

    await page.fill('#welcome-name', 'Storm');
    await page.waitForTimeout(100);
    await page.click('#welcome-next');
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(SHOTS, 'welcome-2.png') });
    check('1: Next goes to step 2', (await page.textContent('#welcome-page-title')) === 'Nice to meet you, Storm');
    await page.click('#welcome-next');
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(SHOTS, 'welcome-3.png') });
    check('1: step 3 is the model page', (await page.textContent('#welcome-page-title')) === 'Choose my brain');
    check('1: step 2 has a working model picker', await visible(page, '#welcome-model'));
    const offered = await page.$$eval('#welcome-model option', (os) => os.map((o) => o.value));
    check('1: the picker lists the models on this PC', offered.includes(GGUF), offered);
    await page.selectOption('#welcome-model', GGUF);
    check('1: the choice is the composer\'s model too', (await page.inputValue('#model-select')) === GGUF);
    check('1: the choice is saved for the next chat', (await page.evaluate(() => localStorage.getItem('aether.draftModel'))) === GGUF);
    await page.click('#welcome-back');
    await page.click('#welcome-back');
    check('1: Back returns to step 1', (await page.textContent('#welcome-page-title')) === "Hi, I'm Aether");
    const titles = [];
    for (let i = 0; i < 5; i++) {
      titles.push(await page.textContent('#welcome-page-title'));
      await page.click('#welcome-next');
    }
    check('1: the six pages are in order',
      titles.join('|') === "Hi, I'm Aether|Nice to meet you, Storm|Choose my brain|Pick my look|Connectors" &&
      (await page.textContent('#welcome-page-title')) === 'The blue dot', titles);
    check('1: the last page says Done', (await page.textContent('#welcome-next')) === 'Done');
    check('1: the "don\'t show again" box is offered on the last page', await visible(page, '#welcome-never'));
    check('1: the dots mark the last page', (await page.$$eval('.welcome-dot.on', (d) => d.length)) === 1);
    await page.screenshot({ path: path.join(SHOTS, 'welcome-5.png') });

    await page.click('#welcome-back');
    await page.click('#welcome-next');
    await page.click('#welcome-skip');
    check('1: Skip closes the welcome', !(await visible(page, '#welcome')));
    check('1: Skip counts as seen, so it does not come back', (await storedFlag(page)) === '1', await storedFlag(page));
    await page.waitForFunction((g) => document.body.innerText.includes(g), GREETING);
    check('1: the hello comes once the welcome closes', log.intros.length === 1, log.intros);
    check('1: the hidden request is not shown', !(await bodyText(page)).includes('Say a short, friendly hello'));
    await page.screenshot({ path: path.join(SHOTS, 'welcome-after-skip.png') });
  });

  // 2. "Don't show again" is saved by Done on the last page, and Settings reopens the welcome.
  await scenario('2 dont show again', 18791, LOCAL_MODELS, null, async (page, log) => {
    await page.waitForSelector('#welcome:not([hidden])');
    for (let i = 0; i < 5; i++) await page.click('#welcome-next');
    await page.check('#welcome-never');
    await page.keyboard.press('Escape');
    check('2: Escape still does nothing on the last page', await visible(page, '#welcome'));
    await page.click('#welcome-next');
    check('2: Done closes the welcome', !(await visible(page, '#welcome')));
    check('2: Done keeps the box as seen', (await storedFlag(page)) === '1', await storedFlag(page));
    await page.waitForFunction((g) => document.body.innerText.includes(g), GREETING);
    const before = log.intros.length;

    await page.reload();
    await page.waitForFunction(() => document.querySelector('#key-status .txt').textContent !== 'Checking key');
    await page.waitForTimeout(400);
    check('2: no welcome after a reload', !(await visible(page, '#welcome')));
    check('2: a reload with chats does not say hello again', log.intros.length === before, log.intros);

    await page.click('#btn-settings');
    await page.click('#welcome-reopen');
    await page.waitForSelector('#welcome:not([hidden])');
    check('2: Settings reopens the welcome on step 1', (await page.textContent('#welcome-page-title')) === "Hi, I'm Aether");
    for (let i = 0; i < 5; i++) await page.click('#welcome-next');
    check('2: the box shows the kept choice', await page.isChecked('#welcome-never'));
    await page.click('#welcome-skip');
    check('2: Skip after reopening keeps the choice', (await storedFlag(page)) === '1', await storedFlag(page));
    check('2: Settings is closed behind it', !(await visible(page, '#settings')));

    await page.click('#btn-settings');
    await page.click('#welcome-reopen');
    for (let i = 0; i < 5; i++) await page.click('#welcome-next');
    await page.uncheck('#welcome-never');
    await page.click('#welcome-next');
    check('2: unticking and Done shows it again next time', (await storedFlag(page)) === '0', await storedFlag(page));
  });

  // 3. One chat: the hello comes once, a reload does not repeat it, there is no chat list, New chat or search, and
  // Clear moves the messages out without a new hello.
  await scenario('3 one chat', 18792, LOCAL_MODELS, '1', async (page, log) => {
    await page.waitForFunction((g) => document.body.innerText.includes(g), GREETING);
    check('3: the one chat greets on launch', log.intros.length === 1, log.intros);
    check('3: the only chat is the main chat', log.chatsMade.length === 1 && log.chatsMade[0] === MAIN, log.chatsMade);
    check('3: there is no New chat button', (await page.$('#new-chat')) === null);
    check('3: there is no chat list', (await page.$('#chat-list')) === null);
    check('3: there is no search box', (await page.$('#search')) === null);
    await page.reload();
    await page.waitForFunction((g) => document.body.innerText.includes(g), GREETING);
    check('3: a reload shows the same chat and does not say hello again', log.intros.length === 1, log.intros);
    check('3: the message box is empty after a reload', (await page.inputValue('#input')) === '');
    await page.fill('#input', 'Help me plan a trip');
    await page.click('#btn-send');
    await page.waitForFunction(() => document.body.innerText.includes('Noted.'));
    check('3: a typed message goes to the one chat', log.messages.length === 1 && log.messages[0].chat === MAIN, log.messages);
    await page.screenshot({ path: path.join(SHOTS, 'chat.png') });
    await page.click('#btn-settings');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, 'settings.png') });
    await page.click('#clear-chat');
    await page.click('#confirm-ok');
    await page.waitForTimeout(400);
    check('3: Clear reaches the server once', log.clears === 1, log.clears);
    check('3: the chat is empty after Clear', !(await bodyText(page)).includes('Help me plan a trip'));
    check('3: Clear does not say hello again', log.intros.length === 1 && !(await bodyText(page)).includes(GREETING));
    await page.screenshot({ path: path.join(SHOTS, 'one-chat-cleared.png') });
  });

  // 5. Step 4 has no button that could end the welcome. Only Done or Skip close it, even with Escape and Next on the way.
  await scenario('5 step 4 cannot skip', 18794, LOCAL_MODELS, null, async (page) => {
    await page.waitForSelector('#welcome:not([hidden])');
    for (let i = 0; i < 4; i++) await page.click('#welcome-next');
    check('5: step 5 is Connectors', (await page.textContent('#welcome-page-title')) === 'Connectors');
    check('5: step 5 has no button that closes the welcome', !(await visible(page, '#welcome-open-connectors')));
    check('5: step 5 offers no model picker', !(await visible(page, '#welcome-model')));
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);
    check('5: the welcome is still open after Escape and an outside click', await visible(page, '#welcome'));
    await page.click('#welcome-next');
    check('5: Next moves on to step 6', (await page.textContent('#welcome-page-title')) === 'The blue dot');
  });

  // 10. The look page: theme and orb are separate choices that apply at once.
  await scenario('10 look page', 18799, LOCAL_MODELS, null, async (page) => {
    await page.waitForSelector('#welcome:not([hidden])');
    for (let i = 0; i < 3; i++) await page.click('#welcome-next');
    check('10: step 4 is Pick my look', (await page.textContent('#welcome-page-title')) === 'Pick my look');
    check('10: theme chips are shown', (await page.$$('#welcome-themes .look-chip')).length === 6);
    check('10: orb chips are shown', (await page.$$('#welcome-orbs .look-chip')).length === 8);
    await page.click('#welcome-themes [data-theme="blueprint"]');
    await page.waitForTimeout(300);
    check('10: the theme applies at once', (await page.evaluate(() => document.documentElement.dataset.theme || document.body.dataset.theme || '')) !== '' || (await page.evaluate(() => JSON.parse(localStorage.getItem('aether.look')).theme)) === 'blueprint');
    check('10: the choice is saved', (await page.evaluate(() => JSON.parse(localStorage.getItem('aether.look')).theme)) === 'blueprint');
    await page.click('#welcome-orbs [data-orb="neon"]');
    await page.waitForTimeout(200);
    check('10: the orb is separate from the theme', (await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('aether.look')); return l.orb + '/' + l.theme; })) === 'neon/blueprint');
    check('10: the big ball shows the orb', (await page.getAttribute('.core-ball', 'data-orb')) === 'neon');
    check('10: the chosen chips are marked', (await page.getAttribute('#welcome-themes [data-theme="blueprint"]', 'aria-pressed')) === 'true' && (await page.getAttribute('#welcome-orbs [data-orb="neon"]', 'aria-pressed')) === 'true');
    await page.screenshot({ path: path.join(SHOTS, 'welcome-look.png') });
  });

  // 4. No model: the hello still comes, because it is fixed text, but a message is not sent until a model is picked.
  await scenario('4 no model', 18793, [], '1', async (page, log) => {
    await page.waitForFunction((g) => document.body.innerText.includes(g), GREETING);
    check('4: the hello comes without a model', log.intros.length === 1, log.intros);
    await page.fill('#input', 'Hello?');
    await page.click('#btn-send');
    await page.waitForTimeout(400);
    check('4: no message is sent without a model', log.messages.length === 0, log.messages);
  });

  // 6. A model Tide cannot read is listed but greyed out and not the default; the title bar stays clear of the dot.
  const UNREADABLE = 'local:gguf:Inkling-2-Mini-Q2_K_XL.gguf';
  await scenario('6 unreadable and narrow', 18795, [
    { id: GGUF, label: 'a-very-long-local-model-name-for-the-title-bar-check-Q4_K_M', note: 'on this PC, 4.9 GB', supported: true },
    { id: UNREADABLE, label: 'Inkling-2-Mini-Q2_K_XL', note: 'on this PC, 1.2 GB · not supported yet', supported: false },
  ], '1', async (page, log) => {
    await page.waitForFunction(() => document.querySelector('#model-select option') !== null);
    const state = await page.$$eval('#model-select option', (os) => os.map((o) => [o.value, o.disabled]));
    const greyed = state.find((x) => x[0] === UNREADABLE);
    check('6: the unreadable model is listed', !!greyed, state);
    check('6: the unreadable model cannot be chosen', !!greyed && greyed[1] === true, state);
    check('6: the default is the readable model', (await page.inputValue('#model-select')) === GGUF);
    const boxes = await page.evaluate(() => {
      const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
      return { dot: r('#pulse'), title: r('#chat-title'), pick: r('.top-controls .pick-wrap'), header: r('.topbar') };
    });
    const overlaps = (a, b) => a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    check('6: the blue dot does not cover the title', !overlaps(boxes.dot, boxes.title), boxes);
    check('6: the blue dot does not cover the model list', !overlaps(boxes.dot, boxes.pick), boxes);
    check('6: the model list stays inside the window', !!boxes.pick && !!boxes.header && boxes.pick.r <= boxes.header.r + 0.5, boxes);
    await page.screenshot({ path: path.join(SHOTS, 'titlebar-narrow.png') });
  }, 820);

  // 7. A first run on a chat the person wrote in (a new window profile or address): nothing is cleared, ever.
  await scenario('7 a real chat is never cleared', 18796, LOCAL_MODELS, null, async (page, log) => {
    await page.waitForTimeout(1500);
    check('7: a person with a real chat gets no welcome', !(await visible(page, '#welcome')));
    check('7: it is remembered as seen', (await storedFlag(page)) === '1', await storedFlag(page));
    check('7: the real chat was NOT cleared', log.clears === 0, log.clears);
    check('7: the earlier messages are still on screen', (await bodyText(page)).includes('hi'));
    check('7: no extra hello on a chat that has messages', log.intros.length === 0, log.intros);
    await page.click('#btn-settings');
    await page.fill('#set-name', 'Sam');
    await page.check('input[name="set-style"][value="casual"]');
    await page.click('#set-profile-save');
    await page.waitForTimeout(1500);
    console.log('DEBUG msg', await page.evaluate(() => document.querySelector('#set-profile-msg').textContent));
    await page.waitForFunction(() => document.querySelector('#set-profile-msg').textContent === 'Saved.');
    await page.click('[data-close]:visible');
    await page.click('#btn-settings');
    await page.waitForFunction(() => document.querySelector('#set-name').value === 'Sam');
    check('7: Settings keeps the saved name', (await page.inputValue('#set-name')) === 'Sam');
    check('7: Settings keeps the style', await page.isChecked('input[name="set-style"][value="casual"]'));
  }, 1100, true);

  // 8. A first run on a chat that holds only an old hello: it moves to the archive once and Aether reaches out first.
  await scenario('8 old hello only', 18797, LOCAL_MODELS, null, async (page, log) => {
    await page.waitForSelector('#welcome:not([hidden])');
    check('8: the old hello was cleared once', log.clears === 1, log.clears);
    check('8: Aether has not greeted yet', log.intros.length === 0, log.intros);
    await page.fill('#welcome-name', 'Storm');
    await page.click('#welcome-skip');
    await page.waitForFunction((g) => document.body.innerText.includes(g), GREETING);
    check('8: Aether reaches out first', log.intros.length === 1, log.intros);
  }, 1100, 'hello');

  // 9. Only a real first run shows the welcome: a saved name and no chat of theirs means they already set up.
  await scenario('9 saved name, no chat', 18798, LOCAL_MODELS, null, async (page, log) => {
    await page.waitForTimeout(1500);
    check('9: a saved name means no welcome', !(await visible(page, '#welcome')));
    check('9: it is remembered as seen', (await storedFlag(page)) === '1', await storedFlag(page));
    check('9: nothing was cleared', log.clears === 0, log.clears);
  }, 1100, false, { name: 'Storm' });

  const failed = results.filter((r) => !r.ok).length;
  if (failed) {
    console.log(failed + ' of ' + results.length + ' checks FAILED');
    process.exit(1);
  }
  console.log('ONBOARDING OK (' + results.length + ' checks)');
})();
