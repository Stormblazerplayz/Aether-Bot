// Checks the Tools list, the memory setting, "Save a copy", and the work-mode screen (the Keep working button, its
// dialog, the bar with its countdown, +30 min, No time limit, Stop, a message sent while it works, and the bar after
// a reload) on the real page files (web/). Like onboarding_check.js it needs no Aether.exe: it serves web/ and plays
// the server itself, with a small simulated work loop that adds one step every 600 ms. Run from the project folder:
//
//   node tests/work_tools_check.js [--shots folder]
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
const CLAUDE = 'claude-haiku-5-5';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

const TOOLS = [
  ['web_search', 'Web search', false, true], ['read_page', 'Read a web page', false, true],
  ['calculator', 'Calculator', false, true], ['get_time', 'Date and time', false, true],
  ['notes', 'Notes', false, true], ['todo', 'To-do list', false, true], ['list_files', 'List files', false, true],
  ['read_file', 'Read files', false, true], ['write_file', 'Write files', true, false],
  ['run_command', 'Run commands', true, false],
];

function startApi(port) {
  const log = { toolPosts: [], settingsPosts: [], says: [], starts: [], stops: 0, extends: [], sent: [], hears: [], noEars: false };
  let hearing = { state: 'idle', id: 0, source: '', seconds: 0, text: '', error: '', auto: false, startedAt: 0, words: 0 };
  function hearTick() {
    if (hearing.state === 'recording') {
      hearing.seconds = (Date.now() - hearing.startedAt) / 1000;
      if (hearing.auto && hearing.seconds > 0.8) hearDone();
    }
    if (hearing.state === 'transcribing' && Date.now() - hearing.doneAt > 300) {
      hearing.words += 1;
      hearing.state = 'done';
      hearing.text = 'Hello from the ' + (hearing.source === 'system' ? 'speakers' : 'microphone') + ' ' + hearing.words;
    }
  }
  function hearDone() {
    hearing.state = 'transcribing';
    hearing.doneAt = Date.now();
  }
  const tools = TOOLS.map(([name, label, risky, on]) => ({ name, label, about: label + ' for Aether.', risky, on }));
  const stamp = new Date().toISOString();
  const chat = { id: MAIN, botId: LIGHTNING, model: CLAUDE, title: 'Aether', helloed: true, createdAt: stamp, updatedAt: stamp,
    messages: [{ id: 'u0', role: 'user', text: 'Hi there', attachments: [] },
      { id: 'a0', role: 'assistant', text: 'Hello! What should we build?' }] };
  const settings = { memoryBudgetMb: 8192, defaultMemoryBudgetMb: 8192 };
  let folder = '';
  let work = { active: false, status: 'idle', reason: '', goal: '', model: '', startedAt: 0, endsAt: 0, steps: 0,
    stalls: 0, errors: 0, notes: [], queued: [] };
  let inStep = false;
  let live = '';
  let timer = null;

  function stepLoop() {
    clearInterval(timer);
    let phase = 0;
    timer = setInterval(() => {
      if (!work.active) return clearInterval(timer);
      if (work.endsAt && Date.now() >= work.endsAt) {
        Object.assign(work, { active: false, status: 'finished', reason: 'Time is up.' });
        inStep = false;
        return clearInterval(timer);
      }
      phase += 1;
      if (phase % 3 === 1) {
        for (const q of work.queued) chat.messages.push({ id: 'q' + chat.messages.length, role: 'user', text: q, attachments: [] });
        work.queued = [];
        inStep = true;
        live = 'Working on step ' + (work.steps + 1) + '...';
      } else if (phase % 3 === 2) {
        live += ' more words';
      } else {
        const n = work.steps + 1;
        chat.messages.push({ id: 'h' + n, role: 'user', text: '[Work mode, step ' + n + '] Goal: ' + work.goal, hidden: true, attachments: [] });
        chat.messages.push({ id: 's' + n, role: 'assistant', text: 'Step ' + n + ' done.\n\nProgress: finished part ' + n + '\nNext: part ' + (n + 1) });
        work.steps = n;
        work.notes.push({ step: n, at: Date.now(), summary: 'finished part ' + n });
        inStep = false;
        live = '';
      }
    }, 200);
  }

  const workJson = () => Object.assign({}, work, {
    now: Date.now(), timeLeftMs: work.endsAt ? Math.max(0, work.endsAt - Date.now()) : -1, inStep, live: inStep ? live : '',
  });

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
      const data = body ? JSON.parse(body) : {};
      const p = url.pathname;
      if (p === '/api/state') {
        return json(200, { version: '1.0.0', hasKey: true, keyError: null, colors: ['aqua'],
          models: [{ id: CLAUDE, label: 'Haiku 5.5', note: 'fastest' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: CLAUDE, builtin: 'lightning', instructions: '' }] });
      }
      if (p === '/api/chat' || p === '/api/chats/' + MAIN) return json(200, chat);
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools' && req.method === 'GET') return json(200, { tools, workFolder: folder, defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/tools') {
        log.toolPosts.push(data);
        if (data.workFolder !== undefined && data.workFolder && !/^[A-Z]:\\/.test(data.workFolder)) {
          return json(400, { error: 'Give the full path of the folder, such as C:\\Projects\\MyApp.' });
        }
        for (const [name, on] of Object.entries(data.on || {})) tools.find((t) => t.name === name).on = on;
        if (data.workFolder !== undefined) folder = data.workFolder;
        return json(200, { tools, workFolder: folder, defaultWorkFolder: 'C:\\Aether\\work' });
      }
      if (p === '/api/settings' && req.method === 'GET') return json(200, settings);
      if (p === '/api/settings') {
        log.settingsPosts.push(data);
        settings.memoryBudgetMb = data.memoryBudgetMb;
        return json(200, settings);
      }
      if (p === '/api/hear' || p.startsWith('/api/hear/')) {
        hearTick();
        const view = () => ({ state: hearing.state, id: hearing.id, source: hearing.source, seconds: hearing.seconds,
          level: hearing.state === 'recording' ? 0.05 : 0, text: hearing.text, error: hearing.error, model: 'lfm3-omni:latest' });
        if (p === '/api/hear/start') {
          log.hears.push(data);
          if (log.noEars) return json(412, { error: 'Aether hears with LFM3 Omni, and Ollama does not have it yet. Run: ollama pull lfm3-omni', code: 'no_ears' });
          if (hearing.state === 'recording' || hearing.state === 'transcribing') return json(409, { error: 'Aether is already listening.', code: 'busy' });
          hearing = Object.assign(hearing, { state: 'recording', id: hearing.id + 1, source: data.source, auto: data.auto, startedAt: Date.now(), text: '', error: '' });
        }
        if (p === '/api/hear/stop' && hearing.state === 'recording') hearDone();
        if (p === '/api/hear/cancel') hearing.state = 'idle';
        return json(200, view());
      }
      if (p === '/api/chats/' + MAIN + '/messages') {
        log.sent.push(data.text);
        chat.messages.push({ id: 'u' + chat.messages.length, role: 'user', text: data.text || '', attachments: [] });
        chat.messages.push({ id: 'r' + chat.messages.length, role: 'assistant', text: 'Got it.' });
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
        return res.end(['{"t":"start","assistantId":"r"}', '{"t":"delta","text":"Got it."}', '{"t":"done"}'].join('\n') + '\n');
      }
      if (p === '/api/work' && req.method === 'GET') return json(200, workJson());
      if (p === '/api/work/start') {
        log.starts.push(data);
        if (work.active) return json(409, { error: 'Aether is already working. Stop it first.', code: 'busy' });
        const now = Date.now();
        work = { active: true, status: 'working', reason: '', goal: data.goal, model: CLAUDE, startedAt: now,
          endsAt: data.minutes ? now + data.minutes * 60000 : 0, steps: 0, stalls: 0, errors: 0, notes: [], queued: [] };
        stepLoop();
        return json(200, workJson());
      }
      if (p === '/api/work/stop') {
        log.stops += 1;
        if (work.active) Object.assign(work, { active: false, status: 'stopped', reason: 'Stopped by you.' });
        inStep = false;
        clearInterval(timer);
        return json(200, workJson());
      }
      if (p === '/api/work/say') {
        if (!work.active) return json(409, { error: 'Aether is not working right now.', code: 'not_working' });
        log.says.push(data.text);
        work.queued.push(data.text);
        return json(200, workJson());
      }
      if (p === '/api/work/extend') {
        log.extends.push(data.minutes);
        if (data.minutes === 0) work.endsAt = 0;
        else work.endsAt = Math.max(work.endsAt, Date.now()) + data.minutes * 60000;
        return json(200, workJson());
      }
      if (p === '/api/chats/' + MAIN + '/update') {
        Object.assign(chat, data);
        return json(200, chat);
      }
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log, stop: () => clearInterval(timer) })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18801;
  const { server, log, stop } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2, acceptDownloads: true });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const visible = (sel) => page.isVisible(sel);
  const text = (sel) => page.textContent(sel);
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForFunction(() => document.querySelector('#key-status .txt').textContent !== 'Checking key');
    await page.waitForSelector('.msg.assistant');
    check('no work bar before any work', !(await visible('#work-bar')));

    // ---- Settings: the tool list
    await page.click('#btn-settings');
    await page.waitForSelector('#tool-list .tool');
    const rows = await page.$$eval('#tool-list .tool', (ls) => ls.map((l) => [l.querySelector('strong').textContent,
      l.querySelector('input').checked, !!l.querySelector('.tool-tag')]));
    check('Settings lists the 10 tools', rows.length === 10, rows.length);
    check('the two risky tools are off and marked', rows.filter((r) => r[2]).map((r) => r[0] + ':' + r[1]).join() === 'Write files:false,Run commands:false', rows);
    check('the safe tools are on', rows.filter((r) => !r[2]).every((r) => r[1]));
    await page.click('#tool-list input[data-tool="calculator"]');
    await page.waitForFunction(() => document.querySelector('#tools-msg').textContent.includes('Calculator is off'));
    check('switching a tool off is sent', JSON.stringify(log.toolPosts[0]) === '{"on":{"calculator":false}}', log.toolPosts);
    await page.click('#tool-list input[data-tool="run_command"]');
    await page.waitForSelector('#confirm:not([hidden])');
    check('a risky tool asks first', (await text('#confirm-text')).includes('run commands'));
    await page.click('#confirm-cancel');
    await page.waitForTimeout(150);
    check('cancel leaves it off', !(await page.isChecked('#tool-list input[data-tool="run_command"]')) && log.toolPosts.length === 1);
    await page.click('#tool-list input[data-tool="run_command"]');
    await page.waitForSelector('#confirm:not([hidden])');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelector('#tools-msg').textContent.includes('Run commands is on'));
    check('confirming switches it on', await page.isChecked('#tool-list input[data-tool="run_command"]'));
    await page.fill('#work-folder', 'relative\\folder');
    await page.click('#work-folder-save');
    await page.waitForFunction(() => document.querySelector('#tools-msg').classList.contains('err'));
    check('a bad work folder is explained', (await text('#tools-msg')).includes('full path'));
    await page.fill('#work-folder', 'C:\\Projects\\Game');
    await page.press('#work-folder', 'Enter');
    await page.waitForFunction(() => document.querySelector('#tools-msg').textContent.startsWith('Saved'));
    check('a good work folder is saved', log.toolPosts.some((p) => p.workFolder === 'C:\\Projects\\Game'));

    // ---- memory budget
    check('the memory setting shows 8 GB', (await page.inputValue('#mem-budget')) === '8192');
    await page.selectOption('#mem-budget', '16384');
    await page.waitForFunction(() => document.querySelector('#mem-msg').textContent.startsWith('Saved'));
    check('a new memory size is sent', log.settingsPosts.length === 1 && log.settingsPosts[0].memoryBudgetMb === 16384, log.settingsPosts);
    await page.screenshot({ path: path.join(SHOTS, 'settings-tools.png'), fullPage: false });
    await page.$eval('#tools-sec', (s) => s.scrollIntoView());
    await page.screenshot({ path: path.join(SHOTS, 'settings-tools-list.png') });

    // ---- save a copy
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-chat')]);
    const saved = fs.readFileSync(await download.path(), 'utf8');
    check('Save a copy downloads a Markdown file', /^aether-chat-\d{4}-\d{2}-\d{2}\.md$/.test(download.suggestedFilename()), download.suggestedFilename());
    check('the copy holds the chat', saved.includes('## You') && saved.includes('Hi there') && saved.includes('Hello! What should we build?'));
    await page.click('#settings [data-close]');

    // ---- hearing: one press to listen, one to send
    await page.click('#btn-hear');
    await page.waitForFunction(() => document.querySelector('#btn-hear').classList.contains('rec'));
    check('the mic starts listening to the microphone', log.hears[0].source === 'mic' && log.hears[0].auto === false, log.hears);
    check('the hint shows it is listening', (await text('#hint-text')).startsWith('Listening to you'));
    await page.waitForTimeout(400);
    await page.click('#btn-hear');
    await page.waitForFunction(() => document.body.innerText.includes('Hello from the microphone 1'), null, { timeout: 5000 });
    await page.waitForFunction(() => !document.querySelector('#btn-hear').classList.contains('rec')
      && !document.querySelector('#btn-hear').classList.contains('busy'));
    check('what was heard is sent as my message', log.sent[0] === 'Hello from the microphone 1', log.sent);
    check('the hint is back to normal after hearing', (await text('#hint-text')).startsWith('Enter sends'));
    check('the message box is empty after sending', (await page.inputValue('#input')) === '');

    // Settings: listen to this PC's sound, always listening
    await page.click('#btn-settings');
    await page.selectOption('#hear-source', 'system');
    check('the sound source is remembered', (await page.evaluate(() => localStorage.getItem('aether.hear.source'))) === 'system');
    check('always listening starts off', !(await page.isChecked('#hear-always')));
    await page.check('#hear-always');
    await page.click('#settings [data-close]');
    check('the Listening sign shows', await visible('#listen-pill'));
    await page.waitForFunction(() => document.body.innerText.includes('Hello from the speakers 2'), null, { timeout: 8000 });
    await page.waitForFunction(() => document.body.innerText.includes('Hello from the speakers 3'), null, { timeout: 8000 });
    for (let i = 0; i < 40 && !log.sent.includes('Hello from the speakers 3'); i++) await page.waitForTimeout(100);  // the page shows a message a moment before the server logs it
    check('always listening keeps sending on its own', log.sent.includes('Hello from the speakers 2') && log.sent.includes('Hello from the speakers 3'), log.sent);
    check('it listens to the PC sound and stops by itself', log.hears.slice(1).every((h) => h.source === 'system' && h.auto === true), log.hears);
    await page.screenshot({ path: path.join(SHOTS, 'hearing-always.png') });
    await page.click('#listen-pill');
    check('the Listening sign turns it off', !(await visible('#listen-pill')));
    await page.waitForTimeout(1500);
    const heardCount = log.hears.length;
    await page.waitForTimeout(1500);
    check('nothing more is heard once it is off', log.hears.length === heardCount, [heardCount, log.hears.length]);
    check('the off choice is remembered', (await page.evaluate(() => localStorage.getItem('aether.hear.always'))) === '0');

    // No hearing model: the button explains what to do.
    log.noEars = true;
    await page.click('#btn-hear');
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('ollama pull lfm3-omni'));
    check('without LFM3 Omni the mic says how to get it', !(await page.$('#btn-hear.rec')));
    log.noEars = false;
    await page.evaluate(() => localStorage.setItem('aether.hear.source', 'mic'));

    // ---- the work dialog
    await page.fill('#input', 'Write a guide to the planets');
    await page.click('#btn-work');
    await page.waitForSelector('#work-modal:not([hidden])');
    check('the dialog takes the typed text as the goal', (await page.inputValue('#work-goal-input')) === 'Write a guide to the planets');
    await page.waitForFunction(() => document.querySelector('#work-tools-line').textContent.startsWith('Tools it can use'));
    const toolsLine = await text('#work-tools-line');
    check('the dialog says which tools are on', toolsLine.includes('Run commands') && !toolsLine.includes('Calculator'), toolsLine);
    const chips = await page.$$eval('#work-times .time-chip', (cs) => cs.map((c) => c.textContent + ':' + c.getAttribute('aria-checked')));
    check('seven time choices, 1 hour picked', chips.length === 7 && chips[2] === '1 hour:true', chips);
    await page.screenshot({ path: path.join(SHOTS, 'work-dialog.png') });
    await page.fill('#work-goal-input', '');
    await page.click('#work-start');
    check('an empty goal is refused', (await text('#work-msg')).includes('Say what') && log.starts.length === 0);
    await page.fill('#work-goal-input', 'Write a guide to the planets');
    await page.click('#work-times .time-chip:nth-child(2)');
    await page.click('#work-start');
    await page.waitForSelector('#work-bar:not([hidden])');
    check('Start sends the goal and 30 minutes', log.starts.length === 1 && log.starts[0].minutes === 30, log.starts);
    check('the dialog closes', !(await visible('#work-modal')));
    check('the message box is emptied', (await page.inputValue('#input')) === '');
    check('the bar names the goal', (await text('#work-goal')) === 'Write a guide to the planets');
    const clock1 = await text('#work-clock');
    check('the countdown starts near 30:00', /^(30:00|29:5\d)$/.test(clock1), clock1);
    check('the hint says it is working', (await text('#hint-text')).includes('Aether is working'));

    // ---- steps arrive on their own
    await page.waitForSelector('.work-live');
    const liveText = await text('.work-live');
    check('the step being written shows live', /Work step \d+Working on step \d+/.test(liveText), liveText);
    await page.waitForFunction(() => document.querySelectorAll('.msg.work-step:not(.work-live)').length >= 2, null, { timeout: 8000 });
    const tags = await page.$$eval('.msg.work-step:not(.work-live) .work-tag', (ts) => ts.map((t) => t.textContent));
    check('finished steps are tagged in order', tags[0] === 'Work step 1' && tags[1] === 'Work step 2', tags);
    check('the hidden step prompts never show', !(await page.evaluate(() => document.body.innerText.includes('[Work mode'))));
    await page.waitForFunction(() => document.querySelector('#work-last').textContent.startsWith('Last step: finished part'));
    check('the bar shows the steps done', /\d+ steps done/.test(await text('#work-steps')), await text('#work-steps'));
    await page.waitForTimeout(1100);
    const clock2 = await text('#work-clock');
    check('the countdown moves', clock2 !== clock1, [clock1, clock2]);
    await page.screenshot({ path: path.join(SHOTS, 'work-running.png') });

    // ---- talking to it while it works
    await page.fill('#input', 'Also cover Pluto');
    await page.press('#input', 'Enter');
    await page.waitForFunction(() => document.body.innerText.includes('Also cover Pluto'), null, { timeout: 6000 });
    check('a message while working goes to the work run', log.says.length === 1 && log.says[0] === 'Also cover Pluto', log.says);

    // ---- more time, no limit
    await page.click('#work-more');
    await page.waitForFunction(() => /^(59|60):/.test(document.querySelector('#work-clock').textContent));
    check('+30 min adds half an hour', log.extends[0] === 30);
    await page.click('#work-nolimit');
    await page.waitForFunction(() => document.querySelector('#work-more').hidden);
    check('No time limit lifts the timer', log.extends[1] === 0 && (await text('#work-steps')).startsWith('no time limit'));
    check('the model cannot change mid-run', await page.evaluate(() => {
      const s = document.querySelector('#model-select');
      s.dispatchEvent(new Event('change'));
      return document.querySelector('#toast').textContent.includes('Press Stop');
    }));

    // ---- a reload in the middle keeps showing the run
    await page.reload();
    await page.waitForSelector('#work-bar:not([hidden])');
    check('after a reload the bar is back', (await text('#work-title')) === 'Working');

    // ---- Stop
    await page.click('#work-stop');
    await page.waitForFunction(() => document.querySelector('#work-title').textContent === 'Stopped');
    check('Stop is sent once', log.stops === 1);
    check('the bar says why it ended', (await text('#work-last')) === 'Stopped by you.');
    check('Stop and the time buttons go away', !(await visible('#work-stop')) && !(await visible('#work-more')));
    check('Work again and Close appear', (await visible('#work-again')) && (await visible('#work-close')));
    check('nothing is live after Stop', !(await page.$('.work-live')));
    check('the hint is back to normal', (await text('#hint-text')).startsWith('Enter sends'));
    await page.screenshot({ path: path.join(SHOTS, 'work-stopped.png') });
    const stepsAtStop = await page.$$eval('.msg.work-step', (s) => s.length);
    await page.waitForTimeout(1200);
    check('no more steps after Stop', (await page.$$eval('.msg.work-step', (s) => s.length)) === stepsAtStop);
    await page.click('#work-close');
    check('Close hides the bar', !(await visible('#work-bar')));
    await page.reload();
    await page.waitForSelector('.msg.assistant');
    await page.waitForTimeout(300);
    check('a closed bar stays closed after a reload', !(await visible('#work-bar')));

    // ---- small window
    await page.setViewportSize({ width: 420, height: 700 });
    await page.click('#btn-work');
    await page.waitForSelector('#work-modal:not([hidden])');
    check('Work again keeps the last goal', (await page.inputValue('#work-goal-input')) === 'Write a guide to the planets');
    await page.click('#work-times .time-chip:nth-child(7)');
    await page.click('#work-start');
    await page.waitForSelector('#work-bar:not([hidden])');
    check('"Until I stop it" sends 0 minutes', log.starts[1].minutes === 0, log.starts);
    const fits = await page.evaluate(() => {
      const bar = document.querySelector('#work-bar').getBoundingClientRect();
      const comp = document.querySelector('#composer').getBoundingClientRect();
      const buttons = [...document.querySelectorAll('#work-bar button')].filter((b) => !b.hidden)
        .map((b) => b.getBoundingClientRect());
      return bar.left >= 0 && bar.right <= innerWidth && comp.bottom <= innerHeight + 0.5
        && buttons.every((b) => b.left >= bar.left - 0.5 && b.right <= bar.right + 0.5);
    });
    check('in a small window the bar and its buttons fit', fits);
    await page.screenshot({ path: path.join(SHOTS, 'work-small.png') });
    await page.click('#work-stop');
    check('no page errors', errors.length === 0, errors);
  } catch (err) {
    check('the check ran to its end', false, String(err && err.message ? err.message : err));
  } finally {
    stop();
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  if (failed) {
    console.log(failed + ' of ' + results.length + ' checks FAILED');
    process.exit(1);
  }
  console.log('WORK AND TOOLS OK (' + results.length + ' checks)');
})();
