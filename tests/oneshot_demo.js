// One-shot demo: the REAL Aether.exe (hidden, muted, off-screen) does a whole job from ONE message.
// The model is a script (no API key, no internet): it answers like Claude would, one tool call at a time.
// Everything else is real: the tool loop, the files it writes, the commands it runs, the permission
// questions on the page. Screenshots go to the folder given with --shots.
//
//   node tests/oneshot_demo.js [--exe path] [--shots folder]
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const EXE = path.resolve(arg('--exe', process.env.AETHER_EXE || path.join(ROOT, 'build', 'Release', 'Aether.exe')));
const SHOTS = path.resolve(arg('--shots', path.join(ROOT, 'screenshots', 'oneshot')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

const BUGGY = [
  'def is_prime(n):',
  '    if n < 2:',
  '        return n == 1  # BUG: 1 is not prime',
  '    return all(n % d for d in range(2, int(n ** 0.5) + 1))',
  '',
  'found = []',
  'n = 1',
  'while len(found) < 10:',
  '    if is_prime(n):',
  '        found.append(n)',
  '    n += 1',
  'print(" ".join(map(str, found)))',
  '',
].join('\n');

// What the scripted model does, one step per round trip (a round trip = one more tool result in the chat).
const STEPS = [
  { text: 'I will plan it first, then build it, run it and check the answer.', tool: 'plan', input: {
    text: '1. [ ] Write primes.py\n2. [ ] Run it and check the output\n3. [ ] Fix anything wrong and run it again\n4. [ ] Report' } },
  { text: '', tool: 'write_file', input: { path: 'primes.py', content: BUGGY } },
  { text: '', tool: 'run_command', input: { command: 'python primes.py' } },
  { text: 'The first number is 1, and 1 is not prime. The check on line 3 is wrong. Fixing it.', tool: 'edit_file', input: {
    path: 'primes.py', old_text: 'return n == 1  # BUG: 1 is not prime', new_text: 'return False' } },
  { text: '', tool: 'run_command', input: { command: 'python primes.py' } },
  { text: 'It is fixed. I will also try to save it to git for you.', tool: 'run_command', input: { command: 'git push origin main' } },
  { text: 'You did not allow the git push, so I left it alone.\n\n**Done.** I wrote `primes.py`, ran it, found that it listed 1 as a prime, fixed that, and ran it again. It now prints `2 3 5 7 11 13 17 19 23 29`, which is the right answer. Nothing was pushed.' },
];

function startFake() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { /* not json */ }
      if (!body.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'OK' }],
          model: body.model, stop_reason: 'max_tokens', usage: { input_tokens: 5, output_tokens: 1 } }));
      }
      const msgs = body.messages || [];
      let results = 0;
      for (const m of msgs) if (Array.isArray(m.content)) for (const b of m.content) if (b.type === 'tool_result') results += 1;
      calls.push({ step: results, system: body.system || '', tools: (body.tools || []).map((t) => t.name), results: msgs.length });
      const step = STEPS[Math.min(results, STEPS.length - 1)];
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const ev = (name, obj) => res.write('event: ' + name + '\ndata: ' + JSON.stringify(obj) + '\n\n');
      ev('message_start', { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', content: [], model: body.model,
        stop_reason: null, usage: { input_tokens: 40, output_tokens: 1 } } });
      let index = 0;
      if (step.text) {
        ev('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: step.text } });
        ev('content_block_stop', { type: 'content_block_stop', index });
        index += 1;
      }
      if (step.tool) {
        ev('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: 'toolu_' + results, name: step.tool, input: {} } });
        const json = JSON.stringify(step.input);
        for (let i = 0; i < json.length; i += 400) {
          ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(i, i + 400) } });
        }
        ev('content_block_stop', { type: 'content_block_stop', index });
      }
      ev('message_delta', { type: 'message_delta', delta: { stop_reason: step.tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 30 } });
      ev('message_stop', { type: 'message_stop' });
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, url: 'http://127.0.0.1:' + server.address().port })));
}

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

class Page {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.waiting = new Map();
    this.errors = [];
    socket.addEventListener('message', (event) => {
      const m = JSON.parse(event.data);
      if (m.id && this.waiting.has(m.id)) {
        const { resolve, reject } = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        this.errors.push((d.exception && d.exception.description) || d.text);
      }
    });
  }
  send(method, params) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout: ' + method)), 20000);
      this.waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.socket.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('in page: ' + expression + ' -> ' + r.exceptionDetails.text);
    return r.result.value;
  }
  async waitFor(expression, ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { if (await this.eval('!!(' + expression + ')')) return true; } catch (e) { /* loading */ }
      await sleep(80);
    }
    throw new Error('timed out waiting for: ' + expression);
  }
  async shot(name) {
    await sleep(500);
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(data, 'base64'));
    console.log('shot ' + name);
  }
  api(url, body) {
    return this.eval(`fetch(${JSON.stringify(url)}, { method: ${body ? "'POST'" : "'GET'"}, headers: { 'X-Aether-Token': document.querySelector('meta[name="aether-token"]').content, 'Content-Type': 'application/json' }${body ? ', body: ' + JSON.stringify(JSON.stringify(body)) : ''} }).then((r) => r.json())`);
  }
}

async function launch(data, fakeUrl) {
  const port = await freePort();
  const env = Object.assign({}, process.env, {
    AETHER_API_BASE: fakeUrl,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port + ' --mute-audio' +
      ' --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding',
  });
  const proc = spawn(EXE, ['--offscreen', '--data', data, '--size', '1180x800'], { env, windowsHide: true });
  let target;
  const end = Date.now() + 30000;
  while (!target) {
    if (proc.exitCode !== null) throw new Error('Aether exited with ' + proc.exitCode);
    if (Date.now() > end) throw new Error('no page after 30 s');
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1'));
    } catch (e) { /* not listening yet */ }
    if (!target) await sleep(150);
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  const page = new Page(socket);
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  return { proc, page };
}

async function waitApproval(page, summaryPart) {
  await page.waitFor(`[...document.querySelectorAll('#approvals .approval')].some((c) => c.textContent.includes(${JSON.stringify(summaryPart)}))`, 20000);
}
const clickDecision = (page, d) => page.eval(`document.querySelector('#approvals .approval [data-decision="${d}"]').click()`);

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-oneshot-'));
  const data = path.join(temp, 'data');
  const fake = await startFake();
  let app;
  try {
    app = await launch(data, fake.url);
    const page = app.page;
    await page.waitFor('document.querySelector("#key-status .txt")', 20000);
    await page.api('/api/key', { key: 'sk-ant-oneshot-demo-0123456789abcdef' });
    await page.eval('location.reload()');
    await sleep(1500);
    await page.waitFor('document.querySelector("#key-status .txt")', 20000);
    if (await page.eval('!document.querySelector("#welcome").hidden')) await page.eval('document.querySelector("#welcome-skip").click()');

    // Settings: switch on the tools that change things and the one-shot mode. "Ask first" stays on.
    await page.api('/api/tools', { on: { write_file: true, edit_file: true, run_command: true }, agent: true });
    await page.eval('document.querySelector("#btn-settings, [data-open=settings], #open-settings") && document.querySelector("#btn-settings, [data-open=settings], #open-settings").click()');
    await sleep(600);
    await page.eval('document.querySelector("#agent-opts").scrollIntoView({ block: "center" })');
    await page.shot('01-settings-one-shot');
    const opts = await page.eval('[...document.querySelectorAll("#agent-opts input")].map((b) => b.dataset.opt + ":" + b.checked).join(",")');
    check('Settings shows One-shot mode and Ask-first, both on', opts === 'agent:true,ask:true', opts);
    await page.eval('document.querySelector("#settings .modal-close, #settings [data-close], #settings-close") && document.querySelector("#settings .modal-close, #settings [data-close], #settings-close").click()');
    await page.eval('document.querySelector("#settings") && (document.querySelector("#settings").hidden = true)');

    // ONE message.
    const goal = 'Make primes.py that prints the first 10 prime numbers, run it, and check the answer is right. Fix it if it is not.';
    await page.eval(`(() => { const i = document.querySelector('#input'); i.value = ${JSON.stringify(goal)}; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#btn-send').click(); })()`);

    await waitApproval(page, 'primes.py');
    await page.shot('02-asks-before-writing');
    check('the first change (writing a file) asks permission', await page.eval('document.querySelector("#approvals .approval-head").textContent.includes("Write the file primes.py")'));
    await clickDecision(page, 'once');

    await waitApproval(page, 'Run a command');
    await page.shot('03-asks-before-running');
    check('running a command asks permission and shows the command', await page.eval('document.querySelector("#approvals .approval pre").textContent.includes("python primes.py")'));
    await clickDecision(page, 'always');   // plain commands may run for this session; risky ones still ask

    // The second run, the edit and the next run: edit asks (not always-allowed), run does not.
    await waitApproval(page, 'Edit the file primes.py');
    await page.shot('04-asks-before-editing');
    await clickDecision(page, 'once');

    await waitApproval(page, 'Run a command');   // git push: dangerous, so it asks even after "always"
    await page.shot('05-risky-command');
    check('git push asks again even after Always', await page.eval('!!document.querySelector("#approvals .approval.danger")'));
    check('a risky command has no Always button', await page.eval('!document.querySelector("#approvals .approval.danger [data-decision=always]")'));
    await clickDecision(page, 'deny');

    await page.waitFor('!document.querySelector("#btn-send").classList.contains("stop")', 30000);
    await sleep(400);
    await page.eval('window.scrollTo(0, 0); document.querySelector("#thread").scrollTop = 0');
    await page.shot('06-finished-top');
    await page.eval('(() => { const t = document.querySelector("#thread"); t.scrollTop = t.scrollHeight; })()');
    await page.shot('07-finished-bottom');

    const reply = await page.eval('[...document.querySelectorAll("#thread .msg.assistant")].pop().textContent');
    check('the reply used the plan, write, run, edit, run and push tools',
      /Plan:/.test(reply) && /Wrote "primes\.py"/.test(reply) && /Edited the file/.test(reply) && /Command: "git push/.test(reply), reply.slice(0, 400));
    check('the reply ends with the report', /2 3 5 7 11 13 17 19 23 29/.test(reply));

    // What really happened on disk.
    const work = path.join(data, 'work');
    const code = fs.existsSync(path.join(work, 'primes.py')) ? fs.readFileSync(path.join(work, 'primes.py'), 'utf8') : '';
    check('primes.py was really written and then really fixed', code.includes('return False') && !code.includes('return n == 1'));
    const undo = fs.existsSync(path.join(work, '.aether-undo')) ? fs.readdirSync(path.join(work, '.aether-undo')) : [];
    check('the old copy was kept in .aether-undo', undo.some((f) => f.endsWith('primes.py')), undo);
    const out = require('node:child_process').spawnSync('python', [path.join(work, 'primes.py')], { encoding: 'utf8' });
    check('running the fixed file really prints the primes', out.stdout.trim() === '2 3 5 7 11 13 17 19 23 29', out.stdout);

    // What the model was told, and the tool results it got back.
    const first = fake.calls[0];
    check('the model was given the one-shot rules', first && first.system.includes('ONE-SHOT AGENT MODE'), first && first.system.slice(-200));
    check('the model was offered edit_file, search_files and plan', first && ['edit_file', 'search_files', 'plan'].every((t) => first.tools.includes(t)), first && first.tools);
    check('all 7 model round trips came from the one message', fake.calls.length === 7, fake.calls.map((c) => c.step));
    check('the page raised no errors', page.errors.length === 0, page.errors.slice(0, 3));
  } catch (err) {
    check('the demo ran: ' + err.message, false);
  } finally {
    if (app) { app.proc.kill(); }
    fake.server.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length} checks, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main();
