// Checks the computer-use parts of the real page files (web/): the Settings switch (off by default, a confirm before it
// goes on, not offered on the welcome list), the three "when to ask" choices, the bar that shows while Aether is in
// control (its question, Allow / Allow this request / Skip, risky styling, Stop) and that it goes away when the tool is
// off. The server is a small in-memory stand-in. Run from the project folder:
//
//   node tests/computer_panel_check.js [--shots folder]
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
const MODEL = process.env.CU_MODEL || 'claude-sonnet-5-5';  // CU_MODEL=claude-plan:claude-sonnet-5-5 or local:x to check the route hint
const HAS_KEY = process.env.CU_NOKEY ? false : true;
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

function startApi(port) {
  const log = { posts: [] };
  const tools = ['web_search', 'calculator', 'computer'].map((name) => ({ name, label: name === 'computer' ? 'Computer use' : name, about: 'about ' + name, risky: name === 'computer', on: name !== 'computer' }));
  const cu = { target: 'aether', pc: { installed: true, state: 'off', why: '', guest: false }, mode: 'each', available: true, active: false, stopped: false, actions: 0, max: 40, pending: null, hotkey: 'Ctrl+Alt+Space' };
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
        return json(200, { version: '1.0.0', hasKey: HAS_KEY, keyError: null, colors: ['aqua'],
          models: [{ id: MODEL, label: 'Sonnet 5.5', note: 'Your key' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: MODEL, builtin: 'lightning', instructions: '' }] });
      }
      const mainChat = () => ({ id: MAIN, botId: LIGHTNING, model: MODEL, title: 'Aether', messages: [{ id: 'h1', role: 'assistant', text: 'Hi Storm, I am Aether.' }], helloed: true });
      if (p === '/api/chat' || p === '/api/chats/' + MAIN || p === '/api/chats/' + MAIN + '/update') return json(200, mainChat());
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools' && req.method === 'GET') return json(200, { tools, workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/tools') {
        log.posts.push({ what: 'tools', data });
        for (const [k, v] of Object.entries(data.on || {})) tools.find((t) => t.name === k).on = !!v;
        return json(200, { tools, workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      }
      if (p === '/api/settings') return json(200, { profile: {} });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent') return json(200, { running: false, permissions: {}, threads: [], pending: [], due: [], needsYou: 0 });
      if (p === '/api/computer' && req.method === 'GET') return json(200, cu);
      if (p.startsWith('/api/computer/')) {
        const what = p.slice('/api/computer/'.length);
        log.posts.push({ what, data });
        if (what === 'mode') cu.mode = data.mode;
        if (what === 'target') cu.target = data.target;
        if (what === 'pc') cu.pc.state = data.action === 'view' ? 'running' : 'off';
        if (what === 'stop') { cu.stopped = true; cu.active = false; cu.pending = null; }
        if (what === 'answer') { cu.pending = null; cu.actions += 1; }
        return json(200, cu);
      }
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log, cu, tools })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18811;
  const { server, log, cu, tools } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-settings');
    check('the bar is hidden when computer use is off', await page.locator('#cu-bar').isHidden());

    await page.click('#btn-settings');
    await page.waitForSelector('#tool-list input[data-tool="computer"]');
    const box = page.locator('#tool-list input[data-tool="computer"]');
    check('computer use is listed, off, and marked as changing things', !(await box.isChecked()) &&
      (await page.locator('#tool-list li').filter({ has: page.locator('input[data-tool="computer"]') }).innerText()).includes('Changes things'));
    check('the when-to-ask choices show, with "ask before every action" picked', await page.locator('#cu-sec').isVisible() &&
      await page.locator('input[name="cu-mode"][value="each"]').isChecked());
    check('the choices stay clear (not dimmed) and a hint says the tool is off', await page.locator('#cu-sec.off').count() === 1 && await page.locator('.cu-off').isVisible() && await page.locator('.cu-opt').first().evaluate((e) => getComputedStyle(e).opacity) === '1');
    check('the welcome list does not offer computer use', await page.locator('#welcome-tools input[data-tool="computer"]').count() === 0);

    // switching on asks first; "Cancel" leaves it off
    await box.click();
    await page.waitForSelector('#confirm:not([hidden])');
    check('switching on asks first and says what it is', (await page.locator('#confirm-text').innerText()).includes('mouse and keyboard'));
    await page.click('#confirm-cancel');
    await page.waitForTimeout(150);
    check('Cancel leaves it off', !(await box.isChecked()) && !log.posts.some((p) => p.what === 'tools'));
    await box.click();
    await page.waitForSelector('#confirm:not([hidden])');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelector('#cu-sec:not(.off)'));
    check('Switch on turns it on', await box.isChecked() && log.posts.some((p) => p.what === 'tools' && p.data.on.computer === true));

    // the hint about the route: none for a Claude plan model or a saved key; words for a model on this PC, or no way in
    const hint = (await page.locator('#cu-route').innerText()).trim();
    if (MODEL.startsWith('local:')) check('a model on this PC is told it cannot use the computer', hint.includes('runs on this PC'), hint);
    else if (MODEL.startsWith('claude-plan:')) check('a Claude plan model gets no warning', hint === '', hint);
    else if (!HAS_KEY) check('with no key and no plan model it says what to pick', hint.includes('Claude plan model'), hint);
    else check('a Claude model with a key gets no warning', hint === '', hint);

    check('the off hint is gone once it is on', !(await page.locator('.cu-off').isVisible()));

    // where Aether works: its own PC (the default) or the real screen
    check('the PC is the default place, with the real screen as the other choice', await page.locator('input[name="cu-target"][value="aether"]').isChecked() &&
      !(await page.locator('input[name="cu-target"][value="desktop"]').isChecked()) && await page.locator('input[name="cu-target"]').count() === 2);
    check('the PC line says it is off and starts by itself', (await page.locator('#cu-pc-text').innerText()).includes('starts by itself') && await page.locator('#cu-pc').isVisible());
    check('Watch is on and Turn it off is not while the PC is off', await page.locator('#cu-pc-view').isEnabled() && await page.locator('#cu-pc-stop').isDisabled());
    check('for the PC, "always allow" is the recommended one and says nothing real is at risk', await page.locator('#cu-always-rec').isVisible() && await page.locator('#cu-each-rec').isHidden() &&
      (await page.locator('#cu-always-note').innerText()).includes("Nothing on Aether's PC can harm"));
    await page.screenshot({ path: path.join(SHOTS, 'cu_settings_pc.png') });
    await page.click('#cu-pc-view');
    await page.waitForFunction(() => document.querySelector('#cu-pc-text').textContent.includes('is on'), null, { timeout: 4000 });
    check('Watch it asks the server to open its window, and the line says the PC is on', log.posts.some((p) => p.what === 'pc' && p.data.action === 'view') && await page.locator('#cu-pc-stop').isEnabled());
    await page.click('#cu-pc-stop');
    await page.waitForFunction(() => document.querySelector('#cu-pc-text').textContent.includes('is off'), null, { timeout: 4000 });
    check('Turn it off asks the server to stop it', log.posts.some((p) => p.what === 'pc' && p.data.action === 'stop') && await page.locator('#cu-pc-stop').isDisabled());
    await page.click('input[name="cu-target"][value="desktop"]');
    await page.waitForTimeout(250);
    check('picking the real screen saves it and brings back the risky-key warning', log.posts.some((p) => p.what === 'target' && p.data.target === 'desktop') && cu.target === 'desktop' &&
      (await page.locator('#cu-always-note').innerText()).includes('Windows key still ask') && await page.locator('#cu-each-rec').isVisible());
    await page.click('input[name="cu-target"][value="aether"]');
    await page.waitForTimeout(250);
    check('and back to the PC', cu.target === 'aether');
    cu.pc = { installed: false, state: 'missing', why: 'The Starx Lite image (OrbitPC\\guest\\lite-0.2) is missing.', guest: false };
    await page.waitForFunction(() => document.querySelector('#cu-pc-text').textContent.includes('image'), null, { timeout: 4000 });
    check('a PC that cannot start says why and cannot be picked or watched', (await page.locator('input[name="cu-target"][value="aether"]').isDisabled()) && await page.locator('#cu-pc-view').isDisabled());
    await page.screenshot({ path: path.join(SHOTS, 'cu_settings_pc_missing.png') });
    cu.pc = { installed: true, state: 'off', why: '', guest: false };
    await page.waitForFunction(() => !document.querySelector('input[name="cu-target"][value="aether"]').disabled, null, { timeout: 4000 });
    await page.click('input[name="cu-mode"][value="always"]');
    await page.waitForTimeout(200);
    check('choosing "always allow" saves the mode', log.posts.some((p) => p.what === 'mode' && p.data.mode === 'always') && cu.mode === 'always');
    await page.screenshot({ path: path.join(SHOTS, 'cu_settings.png') });
    await page.click('input[name="cu-mode"][value="each"]');
    await page.waitForTimeout(200);
    check('and back to "each"', cu.mode === 'each');
    await page.keyboard.press('Escape');
    await page.evaluate(() => { document.querySelector('#settings').hidden = true; });

    // Aether in control, then a question
    check('no bar while idle', await page.locator('#cu-bar').isHidden());
    cu.active = true; cu.actions = 3;
    await page.waitForSelector('#cu-bar:not([hidden])', { timeout: 4000 });
    check('the bar shows while Aether is in control, with the count, naming its own PC', (await page.locator('#cu-line').innerText()).includes('its own PC (3 of 40') &&
      await page.locator('#cu-stop').isVisible() && await page.locator('#cu-allow').isHidden());
    cu.pending = { id: 'a1', summary: 'Click at (412, 230)', why: '', risky: false };
    await page.waitForFunction(() => document.querySelector('#cu-line').textContent.includes('Click at'), null, { timeout: 4000 });
    check('a question shows what it will do, with Allow / Allow this request / Skip / Stop',
      await page.locator('#cu-allow').isVisible() && await page.locator('#cu-task').isVisible() && await page.locator('#cu-skip').isVisible() && await page.locator('#cu-stop').isVisible());
    await page.screenshot({ path: path.join(SHOTS, 'cu_bar_ask.png') });
    await page.click('#cu-allow');
    await page.waitForTimeout(200);
    check('Allow answers the question with its id', log.posts.some((p) => p.what === 'answer' && p.data.id === 'a1' && p.data.answer === 'allow'));
    cu.pending = { id: 'a2', summary: 'Press alt+F4', why: 'Alt+F4 closes the window, and anything not saved is lost.', risky: true };
    await page.waitForFunction(() => document.querySelector('#cu-bar.risky'), null, { timeout: 4000 });
    check('a risky question shows why and has no "allow this request"',
      (await page.locator('#cu-why').innerText()).includes('closes the window') && await page.locator('#cu-task').isHidden());
    await page.screenshot({ path: path.join(SHOTS, 'cu_bar_risky.png') });
    await page.click('#cu-skip');
    await page.waitForTimeout(200);
    check('Skip answers skip', log.posts.some((p) => p.what === 'answer' && p.data.id === 'a2' && p.data.answer === 'skip'));
    cu.pending = { id: 'a3', summary: 'Type "hello"', why: '', risky: false };
    await page.waitForFunction(() => document.querySelector('#cu-line').textContent.includes('Type'), null, { timeout: 4000 });
    await page.click('#cu-task');
    await page.waitForTimeout(200);
    check('"Allow this request" answers task', log.posts.some((p) => p.what === 'answer' && p.data.id === 'a3' && p.data.answer === 'task'));

    // Stop
    cu.active = true;
    await page.waitForSelector('#cu-bar:not([hidden])', { timeout: 4000 });
    await page.click('#cu-stop');
    await page.waitForTimeout(250);
    check('Stop tells the server and the bar goes', log.posts.some((p) => p.what === 'stop') && await page.locator('#cu-bar').isHidden());
    check('a toast says it stopped', (await page.locator('#toast').innerText()).toLowerCase().includes('stopped'));

    // Off again: the bar never shows
    await page.click('#btn-settings');
    await page.waitForSelector('#tool-list input[data-tool="computer"]');
    await page.locator('#tool-list input[data-tool="computer"]').click();
    await page.waitForTimeout(300);
    cu.stopped = false; cu.active = true; cu.pending = { id: 'z', summary: 'x', why: '', risky: false };
    await page.waitForTimeout(1600);
    check('switching it off hides the bar for good', !tools.find((t) => t.name === 'computer').on && await page.locator('#cu-bar').isHidden());
    check('no page errors', errors.length === 0, errors);
  } catch (err) {
    check('the check ran to the end', false, String(err && err.stack || err));
  } finally {
    await browser.close();
    server.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log('\n' + results.length + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
