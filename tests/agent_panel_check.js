// Checks the Threads window on the real page files (web/): the badge and toast for a request, Allow / No, the thread
// cards, starting a thread, a quiet message, Pause, Delete, the permission choices and the "run on their own" switch.
// It serves web/ and plays the server with a small in-memory board. Run from the project folder:
//
//   node tests/agent_panel_check.js [--shots folder]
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
  const log = { posts: [] };
  const board = {
    running: false,
    permissions: { create: 'allow', model: 'allow', message: 'allow', delete: 'ask' },
    threads: [
      { id: 't1', title: 'Summarise my notes every day and keep one short summary file', goal: 'g', model: CLAUDE, status: 'active', steps: 3, chatId: 'c1',
        notes: ['Read 12 notes and wrote the summary.'] },
      { id: 't2', title: 'Watch the build', goal: 'g', model: CLAUDE, status: 'paused', steps: 0, notes: [] },
    ],
    pending: [],
  };
  let greeted = false;
  const view = () => Object.assign({}, board, { due: [], needsYou: board.pending.length });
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
      const data = body ? JSON.parse(body) : {};
      const p = url.pathname;
      if (p === '/api/state') {
        return json(200, { version: '1.0.0', hasKey: false, keyError: null, colors: ['aqua'],
          models: [['haiku', 'Haiku 5.5'], ['sonnet', 'Sonnet 5.5'], ['opus', 'Opus 5.5']].map(([k, label]) => ({ id: 'claude-plan:claude-' + k + '-5-5', label, note: 'Your Claude plan, through Claude Code on this PC' })),
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: 'claude-haiku-5-5', builtin: 'lightning', instructions: '' }] });
      }
      const mainChat = () => ({ id: MAIN, botId: LIGHTNING, model: CLAUDE, title: 'Aether', messages: greeted ? [{ id: 'h1', role: 'assistant', text: 'Hi Storm, I am Aether. Tell me what you need.' }] : [], helloed: greeted });
      if (p === '/api/chats/' + MAIN + '/update') return json(200, mainChat());
      if (p === '/api/chats/' + MAIN + '/hello') {
        if (greeted) return json(409, { error: 'This chat already has messages.', code: 'has_messages' });
        greeted = true;
        return json(200, mainChat());
      }
      if (p === '/api/chat' || p === '/api/chats/' + MAIN) return json(200, mainChat());
      if (p === '/api/chats/c1') return json(200, { id: 'c1', messages: [{ role: 'user', hidden: true, text: 'step prompt' }, { role: 'assistant', text: 'Step 1: read 12 notes.' }, { role: 'assistant', text: 'Step 2: wrote the summary.' }] });
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools') return json(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/settings') return json(200, { profile: {} });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent' && req.method === 'GET') return json(200, view());
      if (p.startsWith('/api/agent/')) {
        const what = p.slice('/api/agent/'.length);
        log.posts.push({ what, data });
        if (what === 'threads') {
          board.threads.push({ id: 't' + (board.threads.length + 1), title: data.goal, goal: data.goal, model: data.model, status: 'active', steps: 0, notes: [] });
        } else if (what === 'running') board.running = !!data.on;
        else if (what === 'permission') board.permissions[data.action] = data.value;
        else if (what === 'resolve') board.pending = board.pending.filter((x) => x.id !== data.id);
        else if (what === 'status') board.threads.find((t) => t.id === data.id).status = data.status;
        else if (what === 'delete') {
          if (board.permissions.delete === 'ask') board.pending.push({ id: 'p1', action: 'delete', detail: 'Delete the thread "Watch the build"?' });
          else board.threads = board.threads.filter((t) => t.id !== data.id);
          return json(200, Object.assign(view(), { asked: board.permissions.delete === 'ask' }));
        }
        return json(200, view());
      }
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log, board })));
}

// The Tasks panel has no settings button any more: on a narrow window the Threads button opens the thread manager.
async function openThreadSettings(page) {
  await page.setViewportSize({ width: 900, height: 818 });
  await page.click('#btn-threads');
  await page.setViewportSize({ width: 1143, height: 818 });
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18803;
  const { server, log, board } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-threads');
    check('no request: no badge', await page.locator('#threads-badge').isHidden());
    // the Tasks panel on the right shows the same board
    await page.waitForSelector('.task-row');
    check('the hello note is gone and there is no error toast', await page.locator('#toast').isHidden() && (await page.locator('.msg.assistant').first().innerText()).includes('Hi Storm'));
    check('the model is the Claude plan Sonnet', (await page.locator('#model-select option:checked').innerText()).includes('Sonnet 5.5'));
    check('panel is open on a wide window', await page.locator('#tasks').isVisible());
    check('Important lists the running thread', (await page.locator('.task-row .task-title').allInnerTexts()).some((t) => t.startsWith('Summarise my notes')));
    check('Can wait group is there and starts closed', (await page.locator('.tasks-group-head').allInnerTexts()).some((t) => t.includes('Can wait') && t.includes('1')) && !(await page.locator('.task-title', { hasText: 'Watch the build' }).count()));
    await page.locator('.tasks-group-head', { hasText: 'Can wait' }).click();
    check('opening Can wait shows the paused thread', (await page.locator('.task-title', { hasText: 'Watch the build' }).count()) === 1);
    await page.locator('.tasks-tab', { hasText: 'Scheduled' }).click();
    check('Scheduled shows only running threads', (await page.locator('.task-row').count()) === 1);
    await page.locator('.tasks-tab', { hasText: 'Suggested' }).click();
    check('Suggested is empty with a note', (await page.locator('#tasks-body .tasks-empty').innerText()).includes('Nothing suggested'));
    await page.locator('.tasks-tab', { hasText: 'All' }).click();
    await page.fill('#tasks-goal', 'Sort my photos');
    await page.press('#tasks-goal', 'Enter');
    await page.waitForFunction(() => document.querySelector('#tasks-goal').value === '');
    check('Add a task posts a thread with a model', log.posts.some((q) => q.what === 'threads' && q.data.goal === 'Sort my photos' && q.data.model));
    await page.screenshot({ path: path.join(SHOTS, 'tasks-panel.png') });
    await page.click('#tasks-close');
    check('the close button hides the panel', await page.locator('#tasks').isHidden());
    await page.click('#btn-threads');
    check('the Threads button brings it back', await page.locator('#tasks').isVisible());
    await openThreadSettings(page);
    await page.waitForSelector('#agent-modal:not([hidden])');
    check('three thread cards (two seeded, one added in the panel)', (await page.locator('.agent-thread').count()) === 3);
    check('empty text hidden', await page.locator('#agent-empty').isHidden());
    check('paused thread says Paused', (await page.locator('.agent-thread').nth(1).locator('.agent-chip').innerText()) === 'Paused');
    check('long title stays in the card', await page.evaluate(() => {
      const c = document.querySelector('.agent-thread'); const t = c.querySelector('.agent-thread-title');
      return t.getBoundingClientRect().right <= c.getBoundingClientRect().right;
    }));
    // the Steps view shows what the thread wrote, and thread 2 (no chat yet) has it switched off
    check('Steps is off without a chat', await page.locator('.agent-thread').nth(1).getByRole('button', { name: 'Steps' }).isDisabled());
    check('steps hidden at first', await page.locator('.agent-thread').first().locator('.agent-steps').isHidden());
    await page.locator('.agent-thread').first().getByRole('button', { name: 'Steps' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.agent-step').length === 2);
    check('Steps shows what the thread wrote, not the hidden prompt', (await page.locator('.agent-step').allInnerTexts()).join('|') === 'Step 1: read 12 notes.|Step 2: wrote the summary.');
    await page.waitForTimeout(300);
    // start a thread
    await page.click('#agent-start');
    check('empty goal is refused', (await page.locator('#agent-msg').innerText()).includes('Write what'));
    await page.fill('#agent-goal', 'Tidy my downloads folder');
    await page.click('#agent-start');
    await page.waitForFunction(() => document.querySelectorAll('.agent-thread').length === 4);
    check('start posts goal and model', log.posts.some((p) => p.what === 'threads' && p.data.goal === 'Tidy my downloads folder' && p.data.model === CLAUDE));
    check('goal box cleared', (await page.inputValue('#agent-goal')) === '');
    // quiet message
    const first = page.locator('.agent-thread').first();
    await first.locator('.agent-say').fill('Skip the old folder');
    await first.locator('.agent-say').press('Enter');
    await page.waitForFunction(() => document.querySelector('.agent-say').value === '');
    check('message posted quietly', log.posts.some((p) => p.what === 'message' && p.data.id === 't1' && p.data.text === 'Skip the old folder'));
    // pause / resume
    await page.locator('.agent-thread').nth(1).getByRole('button', { name: 'Resume' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.agent-chip.paused').length === 0);
    check('resume made it Running', (await page.locator('.agent-thread').nth(1).locator('.agent-chip').innerText()) === 'Running');
    // run switch
    await page.check('#agent-running');
    await page.waitForFunction(() => document.querySelector('#agent-running').checked);
    check('running switch posts on', log.posts.some((p) => p.what === 'running' && p.data.on === true) && board.running);
    // permission
    const sel = page.locator('.agent-perm select').nth(3);
    check('delete defaults to Ask me first', (await sel.inputValue()) === 'ask');
    await sel.selectOption('allow');
    check('permission change posted', log.posts.some((p) => p.what === 'permission' && p.data.action === 'delete' && p.data.value === 'allow'));
    await sel.selectOption('ask');
    // delete asks
    await page.locator('.agent-thread').nth(1).getByRole('button', { name: 'Delete' }).click();
    await page.waitForSelector('.agent-ask');
    check('delete shows a request, thread stays', (await page.locator('.agent-thread').count()) === 4 && (await page.locator('.agent-ask').count()) === 1);
    check('badge shows 1', (await page.locator('#threads-badge').innerText()) === '1');
    check('window title counts', (await page.title()) === '(1) Aether');
    await page.screenshot({ path: path.join(SHOTS, 'threads-panel.png') });
    await page.getByRole('button', { name: 'No', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('.agent-ask'));
    check('No clears the request', (await page.locator('#threads-badge').isHidden()) && (await page.title()) === 'Aether');
    check('No keeps the thread', (await page.locator('.agent-thread').count()) === 4);
    // a request arriving while the window is closed: toast + badge
    await page.keyboard.press('Escape');
    check('Escape closes the window', await page.locator('#agent-modal').isHidden());
    board.pending.push({ id: 'p2', action: 'delete', detail: 'Delete the thread "Tidy"?' });
    await page.waitForFunction(() => !document.querySelector('#threads-badge').hidden, null, { timeout: 8000 });
    check('badge appears on its own', (await page.locator('#threads-badge').innerText()) === '1');
    check('a toast tells him', (await page.locator('body').innerText()).includes('needs your answer'));
    await openThreadSettings(page);
    await page.getByRole('button', { name: 'Allow once' }).click();
    await page.waitForFunction(() => !document.querySelector('.agent-ask'));
    check('Allow once posts approve', log.posts.some((p) => p.what === 'resolve' && p.data.id === 'p2' && p.data.approve === true && p.data.always === false));
    check('no page errors', errors.length === 0, errors);
  } catch (err) {
    check('script finished: ' + err.message, false);
  }
  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? 'AGENT PANEL FAILED (' + failed + ' of ' + results.length + ')' : 'AGENT PANEL OK (' + results.length + ' checks)');
  process.exit(failed ? 1 : 0);
})();
