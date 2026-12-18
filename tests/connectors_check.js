// Checks the Connectors part of Settings and the permission question on the real page files (web/): adding a program
// or a web address, the switch, the start-up states, a failed start, the tool list and its three choices, the
// question "Let Aether use this tool?", and Remove. The server is played by a small in-memory stand-in.
//
//   node tests/connectors_check.js [--shots folder]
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
  const model = { connectors: [], asks: [], posts: [], reads: 0 };
  let nextId = 1;
  const TOOLS = [
    { name: 'read_note', description: 'Reads one note by its title.', mode: 'allow', readOnly: true },
    { name: 'write_note', description: 'Writes a note. Replaces an older note with the same title.', mode: 'ask', readOnly: false },
    { name: 'delete_note', description: 'Deletes a note for good.', mode: 'ask', readOnly: false },
  ];
  const view = () => ({
    connectors: model.connectors.map((c) => {
      const out = Object.assign({}, c);
      delete out.reads;
      if (!c.enabled) return Object.assign(out, { state: 'off', error: '', serverName: '', tools: [] });
      if (c.name === 'Broken') return Object.assign(out, { state: 'error', error: 'The server stopped. It said: cannot open its config', serverName: '', tools: [] });
      if (c.reads < 1) return Object.assign(out, { state: 'starting', error: '', serverName: '', tools: [] });
      return Object.assign(out, { state: 'ready', error: '', serverName: 'FakeServer', tools: c.tools });
    }),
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
      if (url.pathname === '/__seed') {
        const names = [['search_notes', 'Search Storm\'s Coreshell notes.', 'allow', true], ['read_note', 'Read one Coreshell note in full.', 'allow', true], ['list_notes', 'List the notes and folders in one Coreshell folder.', 'allow', true],
          ['create_note', 'Create a new note in the Coreshell vault. Asks first.', 'ask', false], ['edit_note', 'Change one piece of a Coreshell note.', 'ask', false], ['append_to_note', 'Add text to the end of a Coreshell note.', 'ask', false]];
        model.connectors.push({ id: 'cs1', name: 'Coreshell notes', type: 'coreshell', vault: 'C:\\Users\\Stormblazer\\Documents\\Projects\\Coreshell\\Vault', command: '', args: '', url: '', hasToken: false, enabled: true,
          toolModes: {}, reads: 5, tools: names.map((n) => ({ name: n[0], description: n[1], mode: n[2], readOnly: n[3] })) });
        return json(200, {});
      }
      if (url.pathname === '/__ask') {
        model.asks.push({ id: 'ask' + nextId++, connector: 'Notes', tool: 'write_note', summary: 'title="Shopping", text="milk, eggs"' });
        return json(200, {});
      }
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
          models: [{ id: CLAUDE, label: 'Sonnet 5.5', note: 'Your Claude plan' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: 'claude-haiku-5-5', builtin: 'lightning', instructions: '' }] });
      }
      const chat = () => ({ id: MAIN, botId: LIGHTNING, model: CLAUDE, title: 'Aether', messages: [{ id: 'h1', role: 'assistant', text: 'Hi Storm, I am Aether.' }], helloed: true });
      if (p === '/api/chats/' + MAIN + '/update' || p === '/api/chat' || p === '/api/chats/' + MAIN) return json(200, chat());
      if (p === '/api/tools') return json(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/settings') return json(200, { profile: {} });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent') return json(200, { running: false, permissions: {}, threads: [], pending: [], due: [], needsYou: 0 });
      if (p === '/api/connectors' && req.method === 'GET') {
        for (const c of model.connectors) c.reads += 1;
        model.reads += 1;
        return json(200, view());
      }
      if (p === '/api/zoom/join') {
        model.posts.push({ p, data });
        if (!/^https:\/\/([a-z0-9-]+\.)?zoom\.us\/j\/\d{9,11}/.test(data.link || '')) return json(400, { error: 'That is not a Zoom meeting link.', code: 'bad_request' });
        return json(200, { opened: true });
      }
      if (p === '/api/connectors/asks') return json(200, { asks: model.asks });
      if (p.startsWith('/api/connectors')) {
        model.posts.push({ p, data });
        if (p === '/api/connectors') {
          if (data.type === 'http' && !/^https:\/\//.test(data.url || '')) return json(400, { error: 'Give the web address of the server, starting with https://', code: 'bad_request' });
          if (!data.name) return json(400, { error: 'Give the server a name of up to 40 letters or numbers.', code: 'bad_request' });
          const c = { id: 'c' + nextId++, name: data.name, type: data.type, command: data.command || '', args: data.args || '', url: data.url || '',
            hasToken: !!data.token, enabled: false, toolModes: {}, reads: 0, tools: TOOLS.map((t) => Object.assign({}, t)) };
          model.connectors.push(c);
          return json(200, c);
        }
        if (p === '/api/connectors/enable') {
          const c = model.connectors.find((x) => x.id === data.id);
          c.enabled = !!data.on;
          c.reads = 0;
          return json(200, view());
        }
        if (p === '/api/connectors/tool') {
          const c = model.connectors.find((x) => x.id === data.id);
          c.tools.find((t) => t.name === data.tool).mode = data.mode;
          return json(200, view());
        }
        if (p === '/api/connectors/remove') {
          model.connectors = model.connectors.filter((x) => x.id !== data.id);
          return json(200, view());
        }
        if (p === '/api/connectors/answer') {
          model.asks = model.asks.filter((a) => a.id !== data.id);
          return json(200, { asks: model.asks });
        }
      }
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, model })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18807;
  const { server, model } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-settings');
    await page.click('#btn-settings');
    await page.waitForSelector('#connectors-sec');
    await page.locator('#connectors-sec').scrollIntoViewIfNeeded();
    check('no connectors yet: a note says so', (await page.locator('#connector-list').innerText()).includes('No connectors yet'));
    check('the add form starts closed', !(await page.locator('#conn-add').evaluate((d) => d.open)));

    // add a program
    await page.locator('#conn-add summary').click();
    check('program fields show, web fields hide', await page.locator('#conn-command').isVisible() && await page.locator('#conn-url').isHidden());
    await page.fill('#conn-name', 'Notes');
    await page.fill('#conn-command', 'npx');
    await page.fill('#conn-args', '-y notes-server');
    await page.click('#connector-form button[type=submit]');
    await page.waitForSelector('.connector');
    const added = model.posts.find((q) => q.p === '/api/connectors');
    check('the post says program, with command and arguments', added && added.data.type === 'stdio' && added.data.command === 'npx' && added.data.args === '-y notes-server');
    check('the form is cleared', (await page.inputValue('#conn-name')) === '' && (await page.inputValue('#conn-command')) === '');
    check('the card says Program and shows the command', (await page.locator('.connector').innerText()).includes('Program') && (await page.locator('.connector').innerText()).includes('npx -y notes-server'));
    check('it starts off', (await page.locator('.conn-status').innerText()) === 'Off' && !(await page.locator('.conn-switch').isChecked()));

    // switch on: starting, then connected
    await page.locator('.conn-switch').click();
    await page.waitForSelector('.conn-status.starting');
    check('switching on posts enable', model.posts.some((q) => q.p === '/api/connectors/enable' && q.data.on === true));
    await page.waitForSelector('.conn-status.ready', { timeout: 6000 });
    check('it reads Connected to FakeServer with 3 tools', (await page.locator('.conn-status').innerText()) === 'Connected to FakeServer · 3 tools');
    check('the tool list is there, open for a connector just added', (await page.locator('.conn-tools summary').innerText()) === 'Tools (3)' && await page.locator('.conn-tools').evaluate((d) => d.open));
    await page.locator('.conn-tools summary').click();
    check('the summary closes it', !(await page.locator('.conn-tools').evaluate((d) => d.open)));
    await page.locator('.conn-tools summary').click();
    const rows = await page.locator('.conn-tool').count();
    check('three tool rows with their choices', rows === 3 && (await page.locator('.conn-tool').nth(0).locator('select').inputValue()) === 'allow' && (await page.locator('.conn-tool').nth(1).locator('select').inputValue()) === 'ask');
    check('the read-only tool says so', (await page.locator('.conn-tool').nth(0).innerText()).includes('Only reads') && !(await page.locator('.conn-tool').nth(1).innerText()).includes('Only reads'));
    await page.locator('.conn-tool').nth(2).locator('select').selectOption('block');
    await page.waitForFunction(() => document.querySelectorAll('.conn-tool')[2].querySelector('select').value === 'block');
    check('choosing Blocked posts the tool and mode', model.posts.some((q) => q.p === '/api/connectors/tool' && q.data.tool === 'delete_note' && q.data.mode === 'block'));
    check('the tool list stays open after the redraw', await page.locator('.conn-tools').evaluate((d) => d.open));
    await page.screenshot({ path: path.join(SHOTS, 'connectors-list.png'), clip: await page.locator('#connectors-sec').boundingBox() });

    // a web address
    await page.click('#conn-kind-http');
    check('web fields show, program fields hide', await page.locator('#conn-url').isVisible() && await page.locator('#conn-token').isVisible() && await page.locator('#conn-command').isHidden());
    check('the token box hides what is typed', (await page.getAttribute('#conn-token', 'type')) === 'password');
    await page.fill('#conn-name', 'Zoom notes');
    await page.fill('#conn-url', 'http://example.com/mcp');
    await page.click('#connector-form button[type=submit]');
    await page.waitForFunction(() => document.querySelector('#conn-msg').textContent.includes('https://'));
    check('a bad address shows the server\'s words and keeps what was typed', (await page.inputValue('#conn-url')) === 'http://example.com/mcp');
    await page.fill('#conn-url', 'https://example.com/mcp');
    await page.fill('#conn-token', 'sekret');
    await page.click('#connector-form button[type=submit]');
    await page.waitForFunction(() => document.querySelectorAll('.connector').length === 2);
    const web = model.posts.filter((q) => q.p === '/api/connectors').pop();
    check('the web post has type http, url and token', web.data.type === 'http' && web.data.url === 'https://example.com/mcp' && web.data.token === 'sekret');
    check('the token is not shown anywhere on the page', !(await page.content()).includes('sekret'));
    check('the second card says Web address', (await page.locator('.connector').nth(1).innerText()).includes('Web address'));

    // a connector that fails to start
    await page.click('#conn-kind-stdio');
    await page.fill('#conn-name', 'Broken');
    await page.fill('#conn-command', 'nothing');
    await page.click('#connector-form button[type=submit]');
    await page.waitForFunction(() => document.querySelectorAll('.connector').length === 3);
    await page.locator('.connector').nth(2).locator('.conn-switch').click();
    await page.waitForSelector('.conn-status.error');
    check('a failed start says so, in words', (await page.locator('.connector.bad').innerText()).includes('Could not start') && (await page.locator('.connector.bad').innerText()).includes('cannot open its config'));

    // examples
    await page.click('[data-example=files]');
    check('the Files example fills the form', (await page.inputValue('#conn-command')) === 'npx' && (await page.inputValue('#conn-args')).includes('server-filesystem'));
    await page.locator('#conn-add').screenshot({ path: path.join(SHOTS, 'connectors-add.png') });

    // the question, from the chat window with Settings closed
    await page.keyboard.press('Escape');
    if (await page.locator('#settings').isVisible()) await page.locator('#settings [data-close]').first().click();
    await page.evaluate(() => fetch('/__ask'));
    await page.waitForSelector('#conn-ask:not([hidden])', { timeout: 6000 });
    check('the question names the tool and connector and what it would send', (await page.locator('#conn-ask-text').innerText()).includes('write_note') && (await page.locator('#conn-ask-text').innerText()).includes('Notes') && (await page.locator('#conn-ask-args').innerText()).includes('milk, eggs'));
    check('"Don\'t allow" has focus, so Enter cannot allow by accident', await page.evaluate(() => document.activeElement.id === 'conn-ask-no'));
    await page.screenshot({ path: path.join(SHOTS, 'connectors-ask.png') });
    await page.click('#conn-ask-always');
    await page.waitForSelector('#conn-ask', { state: 'hidden' });
    const answer = model.posts.find((q) => q.p === '/api/connectors/answer');
    check('Always allow posts allow and always', answer && answer.data.allow === true && answer.data.always === true);
    await page.evaluate(() => fetch('/__ask'));
    await page.waitForSelector('#conn-ask:not([hidden])', { timeout: 6000 });
    await page.click('#conn-ask-no');
    await page.waitForTimeout(300);
    const refused = model.posts.filter((q) => q.p === '/api/connectors/answer').pop();
    check('Don\'t allow posts a no', refused.data.allow === false && refused.data.always === false);

    // Zoom
    await page.click('#btn-settings');
    await page.waitForSelector('#zoom-sec');
    await page.locator('#zoom-sec').scrollIntoViewIfNeeded();
    await page.fill('#zoom-link', 'https://evil.com/x');
    await page.click('#zoom-form button');
    await page.waitForFunction(() => document.querySelector('#zoom-msg').textContent.includes('not a Zoom'));
    check('a link that is not Zoom shows the refusal', (await page.locator('#zoom-msg').getAttribute('class')).includes('err'));
    await page.fill('#zoom-link', 'https://zoom.us/j/123456789?pwd=abc');
    await page.click('#zoom-form button');
    await page.waitForFunction(() => document.querySelector('#zoom-msg').textContent.includes('Asked Zoom'));
    check('a Zoom link posts and says it asked Zoom', model.posts.some((q) => q.p === '/api/zoom/join' && q.data.link.includes('123456789')));
    await page.screenshot({ path: path.join(SHOTS, 'zoom-section.png'), clip: await page.locator('#zoom-sec').boundingBox() });

    // remove
    await page.locator('#connectors-sec').scrollIntoViewIfNeeded();
    await page.locator('.connector').nth(1).locator('button', { hasText: 'Remove' }).click();
    await page.waitForSelector('#confirm:not([hidden])');
    check('Remove asks first', (await page.locator('#confirm-text').innerText()).includes('Zoom notes'));
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelectorAll('.connector').length === 2);
    check('Remove takes the card away', !(await page.locator('#connector-list').innerText()).includes('Zoom notes'));

    // Coreshell notes, built in
    await page.evaluate(() => fetch('/__seed'));
    await page.reload();
    await page.click('#btn-settings');
    await page.waitForFunction(() => [...document.querySelectorAll('.connector')].some((c) => c.innerText.includes('Coreshell notes')));
    const cs = page.locator('.connector', { hasText: 'Coreshell notes' });
    check('Coreshell shows as built in, with the notes folder', (await cs.innerText()).includes('Built in') && (await cs.innerText()).includes('Notes in C:\\Users\\Stormblazer\\Documents\\Projects\\Coreshell\\Vault'));
    check('it is on and connected with 6 tools', await cs.locator('.conn-switch').isChecked() && (await cs.locator('.conn-status').innerText()) === 'Connected to FakeServer · 6 tools');
    await cs.locator('.conn-tools summary').click();
    check('reading is allowed and changing asks first', (await cs.locator('.conn-tool').nth(0).locator('select').inputValue()) === 'allow' && (await cs.locator('.conn-tool').nth(3).locator('select').inputValue()) === 'ask' && (await cs.locator('.conn-tool').nth(5).locator('select').inputValue()) === 'ask');
    await cs.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'coreshell-connector.png'), clip: await cs.boundingBox() });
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
