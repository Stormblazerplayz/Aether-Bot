// Checks Aether's own-work controls on the real page files (web/): the two switches under Settings, the Threads
// permission list (the four defaults, the connector note, and the stricter setting that locks it), and the What Aether
// did log (newest first, Eastern 12-hour times, Undo, Undone, a refused Undo, the 20-row cap, an empty log and a 360 px
// window). It serves web/ and plays the server with an in-memory board that answers like src/agent.cpp and src/app.cpp.
// Run from the project folder:
//
//   node tests/agent_check.js [--shots folder]
//   node tests/agent_check.js --reply-file reply.txt --reply-shot out.png
//
// The second form shows one assistant reply in the real chat and saves a picture (used for the before and after pictures).
// AETHER_WEB names another copy of web/ (the before pictures and the deliberate-break runs). CHROME_PATH names a Chrome binary.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.resolve(process.env.AETHER_WEB || path.join(ROOT, 'web'));
const argAt = (flag) => process.argv.indexOf(flag);
const SHOTS = path.resolve(argAt('--shots') > 0 ? process.argv[argAt('--shots') + 1] : path.join(os.tmpdir(), 'aether-agent-check'));
const REPLY_FILE = argAt('--reply-file') > 0 ? process.argv[argAt('--reply-file') + 1] : '';
const REPLY_SHOT = argAt('--reply-shot') > 0 ? path.resolve(process.argv[argAt('--reply-shot') + 1]) : '';
const TOKEN = 'test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

// The server's starting state. Activity is kept oldest first, as src/agent.cpp keeps it. Times are UTC; the page shows Eastern.
function freshState() {
  const long = 'Started the thread "' + 'A very long thread name that keeps going and going '.repeat(4).trim() + '"';
  return {
    eta: true,
    ask: false,
    reply: '',
    refuseUndo: [],
    permissions: { create: 'allow', model: 'allow', message: 'allow', delete: 'ask' },
    activity: [
      { id: 'a1', at: Date.UTC(2026, 11, 21, 0, 5, 0), text: long, threadId: 't1', undo: 'archive', previous: '', undone: false },
      { id: 'a2', at: Date.UTC(2026, 11, 21, 0, 14, 58), text: 'Started the thread "Plan the week"', threadId: 't2', undo: 'archive', previous: '', undone: false },
      { id: 'a3', at: Date.UTC(2026, 11, 21, 0, 22, 5), text: 'Moved "Old notes" to the archive', threadId: 't3', undo: 'restore', previous: '', undone: false },
      { id: 'a4', at: Date.UTC(2026, 11, 21, 0, 27, 12), text: 'Set "Read my notes" to paused', threadId: 't4', undo: 'status', previous: 'active', undone: true },
      { id: 'a5', at: Date.UTC(2026, 11, 21, 0, 31, 40), text: 'Sent a quiet message to "Plan the week"', threadId: 't2', undo: 'message', previous: '', undone: false },
    ],
  };
}

// The board as src/agent.cpp to_json gives it: the effective permissions (the stricter setting makes every action ask).
function boardView(state) {
  const perms = state.ask ? { create: 'ask', model: 'ask', message: 'ask', delete: 'ask' } : Object.assign({}, state.permissions);
  return { running: true, permissions: perms, threads: [], archived: [], pending: [], due: [], needsYou: 0,
    activity: state.activity.map((a) => Object.assign({}, a)), activityCounter: state.activity.length, askFirst: state.ask };
}

function settingsView(state) {
  return { profile: {}, systemPrompt: '', maxSystemPromptChars: 20000, etaOnWork: state.eta, askFirst: state.ask,
    memoryBudgetMb: 8192, morningBrief: { enabled: false, hour: 8, minute: 0, days: [0, 1, 2, 3, 4, 5, 6] } };
}

function startApi(state, posts) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const send = (code, value) => {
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
      if (req.headers['x-aether-token'] !== TOKEN) return send(403, { error: 'no token' });
      const p = url.pathname;
      const data = body ? JSON.parse(body) : {};
      if (req.method === 'POST') posts.push({ url: p, body: data });
      if (p === '/api/state') {
        return send(200, { version: '1.0.0', hasKey: true, keyError: null, colors: ['aqua'],
          models: [{ id: 'claude-plan:claude-haiku-5-5', label: 'Haiku 5.5', note: 'Test model' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: 'claude-haiku-5-5', builtin: 'lightning', instructions: '' }] });
      }
      // The page also asks for these when it starts; they get the shapes the page reads, with nothing in them.
      if (p === '/api/connectors') return send(200, { connectors: [] });
      if (p === '/api/tools') return send(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/work') return send(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/settings' && req.method === 'POST') {
        if (typeof data.etaOnWork === 'boolean') state.eta = data.etaOnWork;
        if (typeof data.askFirst === 'boolean') state.ask = data.askFirst;
        return send(200, settingsView(state));
      }
      if (p === '/api/settings') return send(200, settingsView(state));
      if (p === '/api/agent' && req.method === 'GET') return send(200, boardView(state));
      if (p.indexOf('/api/agent/') === 0) {
        const what = p.slice('/api/agent/'.length);
        if (what === 'undo') {
          const entry = state.activity.find((a) => a.id === data.id);
          if (!entry) return send(400, { error: 'That action is not in the log any more.', code: 'bad_request' });
          if (entry.undone) return send(400, { error: 'That action was already undone.', code: 'bad_request' });
          if (state.refuseUndo.includes(data.id)) return send(400, { error: 'That action cannot be taken back.', code: 'bad_request' });
          entry.undone = true;
        } else if (what === 'permission') {
          state.permissions[data.action] = data.value;
        }
        return send(200, boardView(state));
      }
      if (p === '/api/chat' || p === '/api/chats/' + MAIN) {
        // One earlier message means the first-run welcome is not shown, so the window is what the test sees first.
        const messages = [{ id: 'm1', role: 'user', text: 'Please check my notes for the plan.', attachments: [], ts: Date.now() }];
        if (state.reply) messages.push({ id: 'm2', role: 'assistant', text: state.reply, attachments: [], ts: Date.now() });
        return send(200, { id: MAIN, botId: LIGHTNING, model: 'claude-plan:claude-haiku-5-5', title: 'Aether', messages, helloed: true });
      }
      return send(200, {});
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const until = async (test, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};

(async () => {
  const state = freshState();
  const posts = [];
  const server = await startApi(state, posts);
  const base = 'http://127.0.0.1:' + server.address().port;
  const executablePath = process.env.CHROME_PATH || (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
  const browser = await chromium.launch({ executablePath });
  // Eastern time, so the times read as the app shows them to the person (EST, 12-hour clock).
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2, locale: 'en-US', timezoneId: 'America/New_York' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // A failed request is an error too, except the refused Undo, which the test makes on purpose.
  page.on('response', (r) => { if (r.status() >= 400) errors.push('HTTP ' + r.status() + ' ' + r.request().method() + ' ' + r.url()); });

  if (REPLY_SHOT) {
    // A picture of one assistant reply in the real chat. Nothing else is checked here.
    try {
      state.reply = fs.readFileSync(path.resolve(REPLY_FILE), 'utf8').trim();
      await page.goto(base + '/');
      await page.waitForFunction(() => { const m = document.querySelector('.msg.assistant'); return !!m && m.textContent.includes('Built the first draft'); }, null, { timeout: 15000 });
      await new Promise((r) => setTimeout(r, 700));  // the new message rises in for a moment
      await page.screenshot({ path: REPLY_SHOT });
      console.log('REPLY PICTURE SAVED ' + REPLY_SHOT);
    } catch (err) {
      console.log('FAIL reply picture: ' + err.message);
      process.exitCode = 1;
    }
    await browser.close();
    server.close();
    return;
  }

  fs.mkdirSync(SHOTS, { recursive: true });
  // A picture waits for the short message at the bottom to go, so no picture shows a stale message over the content.
  const settle = () => page.waitForFunction(() => document.querySelector('#toast').hidden, null, { timeout: 8000 }).catch(() => {});
  const shotEl = async (locator, name) => {
    await settle();
    await locator.screenshot({ path: path.join(SHOTS, name) });
  };
  const rowTexts = () => page.$$eval('#agent-log .agent-log-row .agent-log-text', (list) => list.map((n) => n.textContent));
  const rowTimes = () => page.$$eval('#agent-log .agent-log-row .agent-log-time', (list) => list.map((n) => n.textContent));
  const undoCount = () => page.locator('#agent-log .agent-log-row button').count();
  const undoneCount = () => page.locator('#agent-log .agent-log-row.is-undone').count();
  const bodyOf = (url) => {
    const hit = [...posts].reverse().find((p) => p.url === url);
    return hit ? hit.body : null;
  };
  const lastSetting = (key) => {
    const body = bodyOf('/api/settings');
    return body && key in body ? body[key] : undefined;
  };
  const threadsSection = () => page.locator('section.modal-sec', { has: page.locator('#agent-perms') });
  const logSection = () => page.locator('section.modal-sec', { has: page.locator('#agent-log') });

  try {
    // Under 1000 px the Threads button opens the window. Wider, it shows the Tasks panel (checked at the end).
    await page.setViewportSize({ width: 980, height: 818 });
    await page.goto(base + '/');
    await page.waitForSelector('#btn-threads');
    await page.click('#btn-threads');
    await page.waitForFunction(() => document.querySelectorAll('#agent-perms .agent-perm').length === 4);
    await shotEl(threadsSection(), 'threads-permissions-default.png');
    const defaults = await page.$$eval('#agent-perms .agent-perm select', (list) => list.map((s) => [s.value, s.disabled]));
    check('the four thread actions default to Do it, and delete asks first', JSON.stringify(defaults) === JSON.stringify([['allow', false], ['allow', false], ['allow', false], ['ask', false]]), defaults);
    const connectorNotes = await page.$$eval('#agent-perms .agent-perm-note', (list) => list.map((n) => n.textContent));
    check('the list says what connector tools do without asking', connectorNotes.length === 1 && connectorNotes[0].includes('Tools from connectors') && connectorNotes[0].includes('Every other connector tool asks you first'), connectorNotes);

    // The two switches under Settings, Aether's own work. Each one saves to the server.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#agent-modal').hidden);
    await page.click('#btn-settings');
    await page.waitForFunction(() => !document.querySelector('#settings').hidden);
    await page.waitForFunction(() => document.querySelector('#eta-on').checked === true);
    await shotEl(page.locator('#work-sec'), 'settings-work.png');
    check('the ETA switch starts on, from the server', await page.locator('#eta-on').isChecked());
    check('the stricter switch starts off, from the server', !(await page.locator('#ask-first').isChecked()));

    await page.click('#eta-on');
    check('turning the ETA switch off saves etaOnWork false', await until(() => state.eta === false) && lastSetting('etaOnWork') === false, lastSetting('etaOnWork'));
    await page.click('#eta-on');
    check('turning it back on saves etaOnWork true', await until(() => state.eta === true) && lastSetting('etaOnWork') === true, lastSetting('etaOnWork'));

    await page.click('#ask-first');
    check('the stricter switch saves only askFirst true', await until(() => state.ask === true) && JSON.stringify(bodyOf('/api/settings')) === '{"askFirst":true}', bodyOf('/api/settings'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#settings').hidden);

    // With the stricter setting on, every action asks first, so the choices are locked and a note says why.
    await page.click('#btn-threads');
    await page.waitForFunction(() => document.querySelectorAll('#agent-perms select:disabled').length === 4);
    const locked = await page.$$eval('#agent-perms .agent-perm select', (list) => list.map((s) => [s.value, s.disabled]));
    check('with the stricter switch on, every action shows Ask me first and is locked', JSON.stringify(locked) === JSON.stringify([['ask', true], ['ask', true], ['ask', true], ['ask', true]]), locked);
    const lockNotes = await page.$$eval('#agent-perms .agent-perm-note', (list) => list.map((n) => n.textContent));
    check('the lock says why, and the connector note stays', lockNotes.length === 2 && lockNotes[0].includes('stricter setting is on in Settings'), lockNotes);
    await shotEl(threadsSection(), 'threads-permissions-stricter.png');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#agent-modal').hidden);
    await page.click('#btn-settings');
    await page.waitForFunction(() => !document.querySelector('#settings').hidden);
    await page.click('#ask-first');
    check('turning the stricter switch off saves askFirst false', await until(() => state.ask === false) && lastSetting('askFirst') === false, lastSetting('askFirst'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#settings').hidden);

    // The log: newest first, Eastern 12-hour times, Undo where it can be taken back, Undone where it was.
    await page.click('#btn-threads');
    await page.waitForFunction(() => document.querySelectorAll('#agent-log .agent-log-row').length === 5);
    const texts = await rowTexts();
    check('the log lists the newest change first', JSON.stringify(texts) === JSON.stringify([
      'Sent a quiet message to "Plan the week"', 'Set "Read my notes" to paused', 'Moved "Old notes" to the archive',
      'Started the thread "Plan the week"', state.activity[0].text]), texts);
    const times = await rowTimes();
    check('times are Eastern, 12-hour', JSON.stringify(times) === JSON.stringify(['7:31 PM EST', '7:27 PM EST', '7:22 PM EST', '7:14 PM EST', '7:05 PM EST']), times);
    check('Undo shows on the four changes that can be taken back', (await undoCount()) === 4, await undoCount());
    check('the change already undone says Undone and has no Undo', (await undoneCount()) === 1 && (await page.locator('#agent-log .agent-log-row.is-undone .agent-chip').textContent()) === 'Undone');
    check('the empty note stays hidden while there are changes', await page.locator('#agent-log-empty').isHidden());
    await shotEl(logSection(), 'threads-log.png');

    // Undo takes the newest change back: the id goes to the server and the row says Undone.
    await page.click('#agent-log .agent-log-row:nth-child(1) button');
    check('Undo sends the id of its change', await until(() => state.activity.find((a) => a.id === 'a5').undone === true) && JSON.stringify(bodyOf('/api/agent/undo')) === '{"id":"a5"}', bodyOf('/api/agent/undo'));
    await page.waitForFunction(() => document.querySelectorAll('#agent-log .agent-log-row.is-undone').length === 2);
    check('after Undo the row says Undone and the Undo count drops to 3', (await undoneCount()) === 2 && (await undoCount()) === 3, [await undoneCount(), await undoCount()]);

    // A refused Undo says why, and the row keeps its Undo.
    state.refuseUndo = ['a2'];
    await page.click('#agent-log .agent-log-row:nth-child(4) button');
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('cannot be taken back'));
    check('a refused Undo says why and keeps its Undo', (await undoCount()) === 3 && (await rowTexts())[3] === 'Started the thread "Plan the week"', await rowTexts());
    state.refuseUndo = [];

    // Empty log: the note says nothing happened yet. Closing and reopening Threads refreshes the board.
    state.activity = [];
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#agent-modal').hidden);
    await page.click('#btn-threads');
    await page.waitForFunction(() => document.querySelectorAll('#agent-log .agent-log-row').length === 0);
    check('an empty log shows the note and no rows', (await page.locator('#agent-log .agent-log-row').count()) === 0 && (await page.locator('#agent-log-empty').isVisible()));

    // Cap: 25 changes from the server, 20 shown, newest first. Changes with no undo have no button.
    state.activity = Array.from({ length: 25 }, (_, i) => ({ id: 'b' + i, at: Date.UTC(2026, 11, 21, 0, 0, 0) + i * 60000, text: 'Step ' + i + ' of the test', threadId: '', undo: '', previous: '', undone: false }));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#agent-modal').hidden);
    await page.click('#btn-threads');
    await page.waitForFunction(() => document.querySelectorAll('#agent-log .agent-log-row').length === 20);
    const capped = await rowTexts();
    check('the log shows the newest 20 changes, newest first', capped.length === 20 && capped[0] === 'Step 24 of the test' && capped[19] === 'Step 5 of the test', [capped[0], capped[19]]);
    check('changes that cannot be taken back have no Undo button', (await undoCount()) === 0, await undoCount());

    // Back to the five changes, in a 360 px window: no row may run past its card.
    state.activity = freshState().activity;
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#agent-modal').hidden);
    await page.click('#btn-threads');
    await page.waitForFunction(() => document.querySelectorAll('#agent-log .agent-log-row').length === 5);
    await page.setViewportSize({ width: 360, height: 760 });
    const fits = await page.$$eval('#agent-log .agent-log-row', (rows) => rows.every((r) => r.scrollWidth <= r.clientWidth + 1));
    check('at 360 px every log row fits its card, the long one included', fits);
    await shotEl(logSection(), 'threads-log-360.png');

    // On a wide window the Threads button only shows the Tasks panel, so What Aether did in that panel is the way in.
    await page.setViewportSize({ width: 1143, height: 818 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#agent-modal').hidden);
    await page.click('#btn-threads');  // wide: this shows the Tasks panel (it peeks open when it has nothing to show)
    await page.waitForFunction(() => document.querySelector('#tasks-agent').offsetParent !== null);
    await page.click('#tasks-agent');
    check('What Aether did in the Tasks panel opens the same window', await until(async () => !(await page.locator('#agent-modal').isHidden())));
    await page.keyboard.press('Escape');

    const unexpected = errors.filter((e) => !(e.startsWith('HTTP 400 POST') && e.endsWith('/api/agent/undo')));
    check('the page raised no errors (the refused Undo aside)', unexpected.length === 0 && errors.length === 1, errors);
  } catch (err) {
    check('script finished: ' + err.message, false);
    // What the page looked like when the script stopped, so a failure can be read without a picture.
    const stopped = await page.evaluate(() => ({
      threadsHidden: document.querySelector('#agent-modal').hidden,
      perms: document.querySelectorAll('#agent-perms li').length,
      logRows: document.querySelectorAll('#agent-log .agent-log-row').length,
      toast: document.querySelector('#toast').textContent,
    })).catch((e) => 'could not read the page: ' + e.message);
    console.log('page when it stopped: ' + JSON.stringify(stopped) + ' errors: ' + JSON.stringify(errors));
  }
  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? 'AGENT PAGE FAILED (' + failed + ' of ' + results.length + ')' : 'AGENT PAGE OK (' + results.length + ' checks)');
  process.exitCode = failed ? 1 : 0;
})();
