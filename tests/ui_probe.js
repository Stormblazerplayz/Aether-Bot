// Drives Aether's whole screen against stand-in servers and saves screenshots. Nothing touches the real
// Claude API, GitHub or Ollama, the real data folder or the system clipboard.
//
//   node tests/ui_probe.js [--exe path] [--new-exe path] [--shots folder] [--scale 2]
//       The real Aether.exe window on Windows: off-screen, muted, never focused (needs the WebView2 Runtime).
//
//   node tests/ui_probe.js --browser <chrome or chromium> [--exe path] [--new-exe path] [--shots folder] [--scale 2]
//       Any OS: runs `Aether.exe --serve` (--exe may be a wrapper that runs it, such as one that calls Wine)
//       and shows its page in a headless Chrome. The same checks run; only the window frame is missing.
//
//   --new-exe (or AETHER_NEW_EXE) is a build of the same source numbered 99.0.0, the one build.ps1 -Test makes in
//   build-new\. With it the check also goes through an update that works: download, ready, the restart question.
//   Without it those screens are skipped.
//
//   --stop-after TEXT ends the run (cleanly, with the usual summary) right after the first check whose name contains
//   TEXT. A deliberate break of one rule only needs the run to get as far as the check that guards it.
'use strict';

const { spawn, execSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.resolve(__dirname, '..');
const arg = (name, fallback) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : fallback;
};
const EXE = path.resolve(arg('--exe', process.env.AETHER_EXE || path.join(ROOT, 'build', 'Release', 'Aether.exe')));
const SHOTS = path.resolve(arg('--shots', path.join(ROOT, 'screenshots')));
const BROWSER = arg('--browser', process.env.AETHER_BROWSER || '');
const NEW_EXE_ARG = arg('--new-exe', process.env.AETHER_NEW_EXE || '');
const NEW_EXE = NEW_EXE_ARG && fs.existsSync(path.resolve(NEW_EXE_ARG)) ? path.resolve(NEW_EXE_ARG) : '';
const SCALE = Number(arg('--scale', '1')) || 1;
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const STOP_AFTER = arg('--stop-after', '');

// A visible colour-gradient PNG, made here so no binary file is needed.
function gradientPng(width, height) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      rows[at] = 40 + Math.round((150 * x) / width);
      rows[at + 1] = 230 - Math.round((130 * y) / height);
      rows[at + 2] = 220;
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // red, green, blue
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
// Thrown by check() when --stop-after names it: main() cleans up as for any end, then main().catch prints the summary.
class StopProbe extends Error {}
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && !ok ? '  -> ' + JSON.stringify(detail) : ''));
  if (STOP_AFTER && name.includes(STOP_AFTER)) throw new StopProbe('stopped after: ' + name);
}

const freePort = () => new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

// A stand-in server from tests/: it prints its address and then serves until it is killed.
function startStandIn(script, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(PYTHON, [path.join(ROOT, 'tests', script)].concat(args || []), { windowsHide: true });
    proc.stdout.once('data', (data) => resolve({ proc, url: String(data).trim() }));
    proc.once('error', reject);
  });
}

// Page expressions, kept short.
const $ = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')';
const count = (selector) => 'document.querySelectorAll(' + JSON.stringify(selector) + ').length';
const textOf = (selector) => $(selector) + '.textContent';
// What the browser says to a question that reaches a page while that page is being loaded again (seen once in a full run,
// in the step that blocks the page's requests and reloads it on purpose)
const MOMENT_OF_LOADING = /^(Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id)/;

class Page {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.waiting = new Map();
    this.errors = [];
    this.inflight = new Map(); // requests the page has asked for and not had an answer to, for a load that gets stuck
    this.enginePort = ''; // the engine's port, when the engine is on this machine
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.waiting.has(message.id)) {
        const { resolve, reject } = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } else if (message.method === 'Network.requestWillBeSent') {
        this.inflight.set(message.params.requestId, message.params.request.method + ' ' +
          message.params.request.url.replace(/^http:\/\/127\.0\.0\.1:\d+/, ''));
      } else if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') {
        this.inflight.delete(message.params.requestId);
      } else if (message.method === 'Runtime.exceptionThrown') {
        const detail = message.params.exceptionDetails;
        this.errors.push((detail.exception && detail.exception.description) || detail.text);
      } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.errors.push(message.params.args.map((a) => a.value || a.description).join(' '));
      } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
        const entry = message.params.entry;
        // A refused request is expected in the error steps; anything else counts.
        if (!/status of (400|401|404|409|412|429|500|502|529)/.test(entry.text)) this.errors.push(entry.text + ' ' + (entry.url || ''));
      }
    });
  }

  send(method, params) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout: ' + method)), 20000);
      this.waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      this.socket.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error('in page: ' + expression + ' -> ' + result.exceptionDetails.text);
    return result.result.value;
  }

  async waitFor(expression, ms = 8000) {
    const end = Date.now() + ms;
    let lastError = '';
    while (Date.now() < end) {
      try {
        if (await this.eval('!!(' + expression + ')')) return true;
        lastError = '';
      } catch (err) {
        // The page can be between two renders, with the element that is waited for not there for a moment: that is "not yet".
        // So is a question that reached the page at the very moment it was loaded again (the browser answers it with
        // MOMENT_OF_LOADING, and it is asked again on the page that comes). Any other error (the connection to the page is
        // gone) is real. A browser that is really gone answers every try like that: the wait then runs out and says so.
        const said = String(err && err.message);
        if (!said.startsWith('in page: ') && !MOMENT_OF_LOADING.test(said)) throw err;
        lastError = said;
      }
      await sleep(60);
    }
    // When the engine is on this machine, say what the page was still waiting for and how the engine's sockets stood, so a
    // wait that runs out because of a slow or stuck load is not a failure with nothing to read. And say what the page
    // itself showed: a wait that ends with nothing in flight and no socket open is otherwise a failure with nothing to read.
    throw new Error('waited too long for ' + expression + (lastError ? ' (the last try said: ' + lastError.slice(0, 200) + ')' : '') +
      (this.enginePort ? stuckLoad(this) : '') + await this.shown());
  }

  // What the page showed when a wait ran out: whether its start-up dialog was up (and what it said), how many bots were
  // drawn, the words of an error box, and the last errors the page reported.
  async shown() {
    try {
      const seen = JSON.parse(await this.eval('(() => { const q = (s) => document.querySelector(s); ' +
        'const t = (s) => { const e = q(s); return e ? e.textContent.trim().replace(/\\s+/g, " ").slice(0, 120) : ""; }; ' +
        'return JSON.stringify({ ready: document.readyState, dialog: q("#boot") && !q("#boot").hidden ? t("#boot") : "none", ' +
        'bots: document.querySelectorAll("#bot-list .bot-btn").length, error: t(".error-box") }); })()'));
      return ' [the page showed ' + JSON.stringify(seen) + '; its last errors: ' +
        JSON.stringify(this.errors.slice(-3).map((e) => String(e).slice(0, 120))) + ']';
    } catch (err) {
      return ' [the page could not be asked: ' + String(err && err.message).slice(0, 120) + ']';
    }
  }

  click(selector) {
    return this.eval($(selector) + '.click()');
  }

  async type(selector, text) {
    // A field that cannot take focus (hidden, disabled, or on another tab) would take the text nowhere: stop there
    const focused = await this.eval('(() => { const e = ' + $(selector) + '; e.focus(); if (document.activeElement !== e) return false;' +
      ' e.value = ""; e.dispatchEvent(new Event("input", {bubbles: true})); return true; })()');
    if (!focused) throw new Error('cannot type into ' + selector + ': it is hidden, disabled or not on this tab');
    await this.send('Input.insertText', { text });
  }

  async key(key, code, vk, text) {
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  }

  enter() { return this.key('Enter', 'Enter', 13, '\r'); }

  escape() { return this.key('Escape', 'Escape', 27); }

  async mouse(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  async shot(name) {
    await sleep(500);  // let the entrance animations finish
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(data, 'base64'));
    console.log('shot ' + name);
  }

  // The window size: a fixed size for the whole run, so every picture is the same shape.
  size(width, height) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: SCALE, mobile: false });
  }

  // Text cut off without an ellipsis, and boxes that stick out of the window sideways. Only the text itself is
  // measured, so a glow or a badge that a box clips on purpose does not count.
  async layout(where) {
    const problems = await this.eval(`(() => {
      const out = [];
      const root = document.documentElement;
      if (root.scrollWidth > root.clientWidth + 1) out.push('page scrolls sideways: ' + root.scrollWidth);
      const narrow = innerWidth <= 1100;
      const drawerShut = narrow && !document.querySelector('#app').classList.contains('side-open');
      const textBounds = (box) => {
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        let left = Infinity;
        let right = -Infinity;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent.trim()) continue;
          let parent = node.parentElement;
          let loose = false;
          while (parent && parent !== box) {
            const inner = getComputedStyle(parent);
            if (inner.position === 'absolute' || inner.position === 'fixed') loose = true; // a badge or a tooltip has its own box
            if (inner.overflowX !== 'visible') loose = true; // a child that clips or shortens its own text is checked on its own
            parent = parent.parentElement;
          }
          if (loose) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const at = range.getBoundingClientRect();
          if (!at.width) continue;
          left = Math.min(left, at.left);
          right = Math.max(right, at.right);
        }
        return right < left ? null : { left, right };
      };
      for (const e of document.querySelectorAll('body *')) {
        const style = getComputedStyle(e);
        const box = e.getBoundingClientRect();
        if (!box.width || !box.height || style.visibility === 'hidden' || style.display === 'none') continue;
        if (e.closest('[hidden], [inert], [aria-hidden="true"], pre, .tablewrap, .bg, .sr, .tip')) continue;
        if (drawerShut && e.closest('#sidebar')) continue; // the closed chat list waits off-screen on purpose
        const name = e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\\s+/).join('.') : '');
        if (box.right > innerWidth + 1 || box.left < -1) out.push('outside the window: ' + name);
        const clips = style.overflowX === 'hidden' && style.textOverflow !== 'ellipsis';
        if (clips || e.tagName === 'BUTTON') {
          const text = textBounds(e);
          if (text && (text.right > box.right + 1 || text.left < box.left - 1)) out.push((e.tagName === 'BUTTON' ? 'button text does not fit: ' : 'cut off: ') + name);
        }
      }
      return out.slice(0, 12);
    })()`);
    check('layout ' + where, problems.length === 0, problems);
  }
}

async function connect(port, wanted) {
  let target;
  const end = Date.now() + 30000;
  while (!target) {
    if (Date.now() > end) throw new Error('no page after 30 s');
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      target = list.find((t) => t.type === 'page' && wanted(t.url));
    } catch (err) {
      // not listening yet
    }
    if (!target) await sleep(150);
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the page did not answer within 20 s')), 20000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', (err) => { clearTimeout(timer); reject(err); }, { once: true });
  });
  const page = new Page(socket);
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.send('Page.enable');
  await page.send('Network.enable');
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  // Read aloud gets a speech engine of our own in every page that loads from here on (tests/speech_stub.js).
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: SPEECH_STUB });
  return page;
}

// Starts the app. `env` names the stand-in servers. Returns what stop() needs, and the page.
async function launch(data, env, size) {
  const [width, height] = (size || '1280x820').split('x').map(Number);
  const appEnv = Object.assign({}, process.env, env);
  if (BROWSER) return launchInBrowser(data, appEnv, width, height);
  const port = await freePort();
  appEnv.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=' + port + ' --mute-audio' +
    ' --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding';
  const proc = spawn(EXE, ['--offscreen', '--data', data, '--size', width + 'x' + height], { env: appEnv, windowsHide: true });
  let page;
  try {
    page = await connect(port, (url) => url.startsWith('http://127.0.0.1'));
  } catch (err) {
    const log = path.join(data, 'window-error.log');
    throw new Error(err.message + ' ' + (proc.exitCode !== null ? 'Aether exited with ' + proc.exitCode + ' ' : '') +
      (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''));
  }
  return { proc, page };
}

// How the sockets on one local port stood (Linux only: read from /proc/net/tcp and /proc/net/tcp6, because the machine
// this runs on has no `ss`). A line per socket: its state, then the bytes queued for sending and for reading. The
// listening socket's read queue is its accept queue: a number above 0 there means the engine is not taking connections.
const TCP_STATES = { '01': 'ESTAB', '02': 'SYN_SENT', '03': 'SYN_RECV', '04': 'FIN_WAIT1', '05': 'FIN_WAIT2', '06': 'TIME_WAIT',
  '07': 'CLOSE', '08': 'CLOSE_WAIT', '09': 'LAST_ACK', '0A': 'LISTEN', '0B': 'CLOSING' };
function socketsOf(port) {
  const hexPort = Number(port).toString(16).toUpperCase().padStart(4, '0');
  const lines = [];
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      continue;
    }
    for (const row of text.split('\n').slice(1)) {
      const cols = row.trim().split(/\s+/);
      if (cols.length < 5) continue;
      const local = cols[1].split(':');
      const remote = cols[2].split(':');
      if (local[1] !== hexPort && remote[1] !== hexPort) continue;
      const queues = cols[4].split(':');
      lines.push((TCP_STATES[cols[3]] || cols[3]) + ' ' + (local[1] === hexPort ? 'engine side' : 'browser side') +
        ' send-queue ' + parseInt(queues[0], 16) + ' read-queue ' + parseInt(queues[1], 16));
    }
  }
  return lines;
}

// What a load that is given up on was still waiting for, and how the engine's sockets stood (Linux only), so that a slow
// start says which request it was stuck on and nothing about it is guessed at later.
function stuckLoad(page) {
  const waiting = [...page.inflight.values()];
  let sockets = [];
  if (page.enginePort) {
    try {
      sockets = socketsOf(page.enginePort);
    } catch (err) {
      sockets = [];
    }
  }
  let tally = '';
  if (sockets.length) {
    const counts = {};
    for (const line of sockets) counts[line] = (counts[line] || 0) + 1;
    tally = '; sockets: ' + Object.keys(counts).sort().map((line) => (counts[line] > 1 ? counts[line] + ' x ' : '') + line).join(' | ');
  }
  return ' [still waiting for: ' + (waiting.join(', ') || 'nothing') + tally + ']';
}

// How many times a page had to be loaded again, over the whole run (the last line of the report says so).
let pageReloads = 0;
// A load that is thrown away and done again takes its own errors with it (a file the server never sent, for one): they
// belong to the load nobody uses, and every "no errors" check after it would repeat them. They are printed in the NOTE
// line, so nothing a slow start did goes unseen.
function droppedErrors(page, marked) {
  const dropped = page.errors.splice(marked);
  return dropped.length ? ' (it reported: ' + dropped.map((e) => String(e).slice(0, 160)).join(' | ') + ')' : '';
}

async function launchInBrowser(data, env, width, height) {
  const runFile = path.join(data, 'run.json');
  fs.rmSync(runFile, { force: true }); // a run before this one may have left it behind
  const app = { proc: spawn(EXE, ['--serve', '--data', data], { env, windowsHide: true, stdio: 'ignore' }) };
  // Everything below runs with the app and the browser already started. If any step fails they must not be left
  // running (a program left behind keeps this script alive after the error), so they are stopped before it is thrown.
  try {
    const end = Date.now() + 40000;
    while (!fs.existsSync(runFile)) {
      if (app.proc.exitCode !== null) throw new Error('Aether exited with ' + app.proc.exitCode);
      if (Date.now() > end) throw new Error('Aether did not start');
      await sleep(100);
    }
    await sleep(300); // run.json is written just before the server answers
    const url = JSON.parse(fs.readFileSync(runFile, 'utf8')).url;
    const port = await freePort();
    app.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ui-profile-'));
    app.browser = spawn(BROWSER, ['--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
      '--remote-debugging-port=' + port, '--user-data-dir=' + app.profile, '--window-size=' + width + ',' + height, 'about:blank'],
    { stdio: 'ignore', windowsHide: true });
    app.page = await connect(port, (u) => u === 'about:blank' || u.startsWith('http://127.0.0.1'));
    app.page.enginePort = new URL(url).port;
    await app.page.size(width, height);
    // Once, in 1 of 4 full runs (and in none of 60 plain starts in a row), a page asked a server that had only just
    // started for its files and never got two of them. A page that is not ready after 12 s is loaded again, up to 3
    // times in all, and every reload is printed, so a slow start never passes as a quiet one.
    for (let attempt = 1; ; attempt++) {
      const marked = app.page.errors.length;
      await app.page.send('Page.navigate', { url });
      try {
        await app.page.waitFor('document.readyState === "complete" && !!document.querySelector("#rail")', attempt < 3 ? 12000 : 30000);
        break;
      } catch (err) {
        if (attempt >= 3) throw err;
        pageReloads++;
        console.log('NOTE the page was not ready after 12 s' + stuckLoad(app.page) + droppedErrors(app.page, marked) + '; loading it again (load ' + (attempt + 1) + ' of 3)');
        app.page.inflight.clear();
      }
    }
    return app;
  } catch (err) {
    await stop(app);
    throw err;
  }
}

// Asks a program to end. One that ignores the request is ended by force after 5 s, and one that is stuck is not waited
// for after 10 s: a wait with no end here would sit in the final cleanup and hide the error that brought us there.
const stopProcess = (proc) => new Promise((resolve) => {
  // (a program ended by a signal has no exit code, only a signal, and it never says "exit" again)
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return resolve();
  const force = setTimeout(() => proc.kill('SIGKILL'), 5000);
  const giveUp = setTimeout(() => resolve(), 10000);
  proc.once('exit', () => {
    clearTimeout(force);
    clearTimeout(giveUp);
    resolve();
  });
  proc.kill();
});

async function stop(app) {
  if (!app) return;
  await stopProcess(app.browser);
  await stopProcess(app.proc);
  if (app.profile) await sleep(600);
  if (app.profile) fs.rmSync(app.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

// Loads the page again, the way a closed and reopened window does: what the browser keeps (the Think and Search switches)
// stays, and what lives only in the page goes. A page that is not ready after 12 s is loaded again, like the first load.
async function reload(page) {
  for (let attempt = 1; ; attempt++) {
    const marked = page.errors.length;
    await page.eval('window.__before_reload = true');
    await page.send('Page.reload');
    try {
      // Ready is the rail drawn AND the last chat open: a page that is typed into while its chat is still on its way has
      // the typing taken away again when the chat arrives (it puts its own draft in the box).
      await page.waitFor('!window.__before_reload && document.readyState === "complete" && ' +
        'document.querySelectorAll("#bot-list .bot-btn").length >= 2 && ' +
        '!/Opening the chat/.test(document.querySelector("#thread").textContent)', attempt < 3 ? 12000 : 30000);
      return;
    } catch (err) {
      if (attempt >= 3) throw err;
      pageReloads++;
      console.log('NOTE the page was not ready after 12 s' + stuckLoad(page) + droppedErrors(page, marked) + '; loading it again (load ' + (attempt + 1) + ' of 3)');
      page.inflight.clear();
    }
  }
}

// Waits for a reply that has been started to end (a very quick one may be over before Stop is ever seen).
async function settle(page) {
  await page.waitFor($('#btn-send') + '.classList.contains("stop")', 3000).catch(() => {});
  await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 20000);
  await sleep(250);
}

// Sends a message and waits for the reply to end.
async function ask(page, text) {
  await page.type('#input', text);
  await page.enter();
  await settle(page);
}

// A new bot says hello in its own chat: the chat shows in the list, then the hello turn ends. Until then the app is busy
// and a message is refused, so the steps after a save wait here. A wait that times out is not reported here: the check
// that follows it fails on its own.
async function settleIntro(page) {
  await page.waitFor('document.querySelectorAll("#chat-list .chat-item").length === 1 && ' +
    '!document.querySelector("#btn-send").classList.contains("stop")', 20000).catch(() => {});
  await sleep(250);
}

const lastReply = '[...document.querySelectorAll("#thread .msg.assistant")].pop()';
// Think and Search. What the stand-in writes for "[think]", the pages it finds for "[search]", and the words the page
// uses when a switch cannot be used or a request is refused (web/research.js, web/app.js).
const THINK_TEXT = 'Let me work this out. Light bends as it passes through air, so the sky looks blue.';
const SKY_QUERY = 'why is the sky blue';
const SKY_PAGES = [ // the page the answer used comes first, then the others in the order they were found
  { title: 'Rayleigh scattering', url: 'https://www.example.org/physics/rayleigh?x=1', host: 'example.org', cited: true },
  { title: 'Why the sky is blue', url: 'https://example.com/sky', host: 'example.com', cited: false },
  { title: 'A page about clouds', url: 'https://clouds.example.net/', host: 'clouds.example.net', cited: false },
];
const PAUSE_TEXT = 'The search paused before the answer was finished. Send "continue" for the rest.';
const LOCAL_REASON = 'A model on this PC cannot think out loud or search the web. Pick a Claude model to use this.';
const CONSOLE_REASON = 'A bot that answers through the Console cannot think out loud or search the web.';
const REFUSED_HINT = 'Think or Search may not work with this model. Try turning it off under the text box.';
// Claude's usage limit, and the model on this PC that carries on (web/research.js, web/app.js, web/jobs.js). The stand-in
// Ollama has qwen3:4b and the memory is pretended to be 16 GB, so that model fits well and is the one that answers.
const LIMIT_HINT = 'A model on this PC could carry on while the limit lasts. Turn that on in Settings, under Local AI.';
const FALLBACK_OFF = "Off. When Claude's limit is reached, replies stop until it is over.";
const FALLBACK_READY = 'Qwen3 4B will carry on, and Claude is asked again two minutes later.';
const FALLBACK_COOLING = "Claude's limit was reached, so Qwen3 4B is answering for now. Claude is asked again in a couple of minutes.";
const FELL_BACK_RATE = 'Claude is too busy, so Qwen3 4B on this PC answered this one.';
const CARD_TITLE = "Here's what you got";
const CARD_ASK = 'Is this what you asked for?';
const REDO_START = 'This is not what I asked for. ';
// The parts of the newest reply in the order they are drawn: the thinking block, the searches, the words, the pages,
// then anything else (the footer, a note, the next-step buttons) under the name of its first class.
const replyParts = '[...' + lastReply + '.querySelector(".reply-body").children].map((e) => ' +
  '({ thought: "thought", "search-row": "searched", md: "md", "sources-row": "sources" })[e.classList[0]] || e.classList[0]).join()';
// Only the parts Think and Search draw, in order. A reply also carries a footer and, with tools on, a line about the run.
const replyMain = '[...' + lastReply + '.querySelector(".reply-body").children].map((e) => ' +
  '({ thought: "thought", "search-row": "searched", md: "md", "sources-row": "sources" })[e.classList[0]]).filter(Boolean).join()';
// The two pills as "pressed/disabled" each, and what the browser has saved for them.
const pills = '(() => ["#btnThink", "#btnSearch"].map((id) => { const b = document.querySelector(id); ' +
  'return b.getAttribute("aria-pressed") + "/" + b.getAttribute("aria-disabled"); }).join(" "))()';
const savedSwitches = 'window.localStorage.getItem("aether.research.v1")';
// The words on the next-step buttons under the newest reply, in order.
const nextWords = '[...document.querySelectorAll("#thread .next-btn")].map(b => b.querySelector("span").textContent)';
// What the fake Claude writes for "[next-html]": two buttons whose words look like markup.
const HTML_WORDS = '<img src=x onerror="window.__injected=true">Open it|<b>Bold</b> & "quotes" and \'ticks\'';
// Where the parts of the header are, so a test can see whether the notch sits on top of anything.
const headerSpots = `(() => {
  const box = (e) => e.getBoundingClientRect();
  const slot = box(document.querySelector('.notch-slot'));
  const left = [...document.querySelectorAll('.top-left > *')].map(box).filter((b) => b.width);
  const right = [...document.querySelectorAll('.top-right > *')].map(box).filter((b) => b.width);
  return { notch: [Math.round(slot.left), Math.round(slot.right)],
    leftEnds: Math.round(Math.max(...left.map((b) => b.right))), rightStarts: Math.round(Math.min(...right.map((b) => b.left))) };
})()`;
// What the top bar shows at this window width: the bar's own width (what its container queries read), whether the orb is
// drawn, and whether the closed notch shows its side text.
const barSpots = `(() => {
  const bar = document.querySelector('.topbar');
  const css = getComputedStyle(bar);
  const orb = document.getElementById('chatOrb');
  const meta = document.getElementById('notch-meta');
  return { width: innerWidth, bar: Math.round((bar.getBoundingClientRect().width - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)) * 10) / 10,
    hasOrb: !!orb.querySelector('canvas'), orb: getComputedStyle(orb).display !== 'none',
    metaText: meta.textContent.trim(), meta: getComputedStyle(meta).display !== 'none', open: document.getElementById('notch').dataset.open };
})()`;
// Where the two drawers sit between the top bar and the text box. A drawer is drawn in the space between them, so it never
// covers the bar's buttons or the box the next message is typed in. Each drawer is [top, bottom].
const drawerSpots = `(() => {
  const box = (e) => e.getBoundingClientRect();
  const wrap = document.querySelector('.composer-wrap');
  const out = { barBottom: Math.round(box(document.querySelector('.topbar')).bottom), composerTop: Math.round(wrap.offsetHeight ? box(wrap).top : innerHeight) };
  for (const id of ['todo-panel', 'project-panel']) {
    const r = box(document.getElementById(id));
    out[id] = [Math.round(r.top), Math.round(r.bottom)];
  }
  return out;
})()`;
const drawerFits = (spots, id) => spots[id][0] >= spots.barBottom && spots[id][1] <= spots.composerTop;
// The fifteen bot icons, in the order of the picker (config::kBotIcons), and the names the picker gives them.
const ICON_IDS = ['bolt', 'spark', 'robot', 'book', 'pencil', 'code', 'rocket', 'bulb', 'flask', 'maths', 'music', 'palette', 'game', 'globe', 'paw'];
const ICON_NAMES = ['Bolt', 'Spark', 'Robot', 'Book', 'Pencil', 'Code', 'Rocket', 'Idea', 'Science', 'Maths', 'Music', 'Art', 'Games', 'World', 'Animals'];
// Lightning's way of working, and what a bot that builds on it sends as its own part of the system text (src/messages.cpp):
// Lightning's text, who the bot is, then its own instructions, which win where they differ.
const LIGHTNING = fs.readFileSync(path.join(ROOT, 'presets', 'lightning.txt'), 'utf8').replace(/\r\n?/g, '\n').trim();
const builtOnLightning = (name, own) => LIGHTNING + '\n\nYou are called "' + name + '", not Lightning; the text above is ' +
  'Lightning\'s way of working, which you share.' + (own ? ' Your own instructions follow. Where they differ from the text above, follow your own.\n\n' + own : '');
// Where the solid parts of every face in the picker sit on the 24 x 24 grid they are drawn on: [left, top, right, bottom]
// for each tile. The soft shadow is left out, it may reach a little further.
const faceBoxes = `(() => [...document.querySelectorAll('#bot-icons .icon-opt svg')].map((svg) => {
  const toSvg = svg.getScreenCTM().inverse();
  let box = [1e9, 1e9, -1e9, -1e9];
  for (const part of svg.querySelectorAll(':scope > g > *')) {
    if (part.classList.contains('sh')) continue;
    const r = part.getBBox();
    const m = toSvg.multiply(part.getScreenCTM());
    for (const [px, py] of [[r.x, r.y], [r.x + r.width, r.y], [r.x, r.y + r.height], [r.x + r.width, r.y + r.height]]) {
      const x = m.a * px + m.c * py + m.e;
      const y = m.b * px + m.d * py + m.f;
      box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
    }
  }
  return box.map((v) => Math.round(v * 100) / 100);
}))()`;
// Read aloud: the page's own rules for what is said (web/voice.js), and the stand-in speech engine the page is given.
const VOICE = require(path.join(ROOT, 'web', 'voice.js'));
const SPEECH_STUB = fs.readFileSync(path.join(__dirname, 'speech_stub.js'), 'utf8');
const notch = () => '(' + textOf('#notch-text') + ')';
const botNames = '[...document.querySelectorAll("#bot-list .bot-btn")].map(b => b.dataset.name)';

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ui-'));
  const data = path.join(temp, 'data');
  const image = path.join(temp, 'dot.png');
  fs.writeFileSync(image, gradientPng(96, 64));
  const tooBig = path.join(temp, 'long-strip.png');
  fs.writeFileSync(tooBig, gradientPng(8001, 2));
  const claude = await startStandIn('fake_anthropic.py');
  const ollama = await startStandIn('fake_ollama.py', ['0.1']);
  const older = await startStandIn('fake_github.py', ['v0.0.1']); // older than this exe: nothing to install
  const newer = await startStandIn('fake_github.py', ['v99.0.0']); // newer, but not a program: installing must fail
  let good;  // newer and real: only when --new-exe is given
  let web;   // the little web site of the step on pages a bot opens (started there)
  const calls = async () => (await fetch(claude.url + '/__calls')).json();
  const get = (url) => page.eval('fetch(' + JSON.stringify(url) +
    ', {headers: {"X-Aether-Token": ' + $('meta[name=aether-token]') + '.content}}).then(r => r.json())');
  // A POST the way the page sends one. The answer is JSON even when the server refuses (400 with its error text).
  const post = (url, body) => page.eval('fetch(' + JSON.stringify(url) + ', {method: "POST", headers: {' +
    '"Content-Type": "application/json", "X-Aether-Token": ' + $('meta[name=aether-token]') + '.content}, ' +
    'body: ' + JSON.stringify(JSON.stringify(body)) + '}).then(r => r.json())');
  const env = (extra) => Object.assign({
    AETHER_API_BASE: claude.url, AETHER_OLLAMA_BASE: ollama.url, AETHER_UPDATE_BASE: older.url, AETHER_RAM_GB: '16',
  }, extra);
  let app;
  let page;
  // The page's own choices (web/prefs.js) are kept in its storage and sent to the engine a moment after each change. A
  // restart gives the page a new address, and with it new storage, so the engine's copy is the one that outlasts it.
  // These look at that copy, and change it the way an earlier visit to the page would have left it.
  const prefsNow = async () => (await get('/api/prefs')).prefs;
  const pageHolds = (name) => page.eval('localStorage.getItem(' + JSON.stringify(name) + ')');
  // The page has sent all it holds: none of its changes is left in the journal of what the engine has not confirmed.
  const sentAll = () => page.waitFor('localStorage.getItem("aether.sync.v1") === null', 10000);
  // True once the engine holds exactly this text under the name; false when it does not within the time.
  const prefIs = async (name, text, ms) => {
    const end = Date.now() + (ms || 6000);
    for (;;) {
      if ((await prefsNow())[name] === text) return true;
      if (Date.now() > end) return false;
      await sleep(100);
    }
  };
  // True once the engine holds what the page holds under the name (and the page holds something).
  const prefAgrees = async (name, ms) => {
    const end = Date.now() + (ms || 6000);
    for (;;) {
      const here = await pageHolds(name);
      if (here !== null && (await prefsNow())[name] === here) return true;
      if (Date.now() > end) return false;
      await sleep(100);
    }
  };
  const prefAnswer = (answer, name) => {
    if (!answer || answer.ok !== true) throw new Error('the engine did not take ' + name + ': ' + JSON.stringify(answer));
  };
  // A choice as it was left by another visit: in the engine, once the page has sent its own. The page is loaded again
  // after this (its choices are read when it opens), so it starts from what the engine holds.
  const putPref = async (name, text) => {
    await sentAll();
    prefAnswer(await post('/api/prefs', { set: { [name]: text } }), name);
  };
  // The same for a choice that was forgotten: the engine's copy goes, and so does the page's own.
  const forgetPref = async (name) => {
    await sentAll();
    prefAnswer(await post('/api/prefs', { set: { [name]: null } }), name);
    await page.eval('localStorage.removeItem(' + JSON.stringify(name) + ')');
  };
  // The words kept for every chat go, and the page is loaded again so that it holds none either.
  const forgetDrafts = async () => {
    await forgetPref('aether.draft.v1');
    await reload(page);
    await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
  };
  try {
    app = await launch(data, env());
    page = app.page;

    // ---- first run: no key yet
    await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
    // A model on this PC carries on when Claude's limit is reached, when one is installed and fits (on by default). The
    // stand-in Ollama has one, so the checks below that need the limit's own error turn the switch off first; the part
    // on Local AI turns it on and looks at what it does.
    await post('/api/fallback', { on: false });
    check('first run shows Lightning and Claude on the rail', await page.eval(botNames + '.join() === "Lightning,Claude"'));
    check('the first two bots wear the bolt and the spark', await page.eval(
      '[...document.querySelectorAll("#bot-list .bot-btn")].map(b => b.querySelector("svg") ? "icon" : "none").join() === "icon,icon"') &&
      (await get('/api/state')).bots.slice(0, 2).map((b) => b.icon).join() === 'bolt,spark');
    const railSizes = await page.eval(`(() => {
      const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
      return { rail: r('#rail'), side: r('#sidebar'), bot: r('.bot-btn'), avatar: r('.bot-btn .avatar'), logo: r('.rail-logo'), newChat: r('#new-chat') };
    })()`);
    check('the left sidebar is big: a 96 px rail with 66 px bot buttons, and a chat list over 300 px wide',
      railSizes.rail[0] === 96 && railSizes.bot[0] === 66 && railSizes.bot[1] === 66 && railSizes.avatar[0] === 60 &&
      railSizes.side[0] >= 300 && railSizes.newChat[1] >= 48 && railSizes.logo[0] >= 56, railSizes);
    check('the rail wears the Aether mark, not the old orb', await page.eval(
      '!!document.querySelector(".rail-logo svg.logo-mark") && !document.querySelector(".orb") && ' +
      'document.querySelector(".rail-logo svg").getAttribute("viewBox") === "0 0 1024 1024"'));
    const railIds = await page.eval(
      '[...document.querySelectorAll("#bot-list .bot-btn")].map((b) => b.dataset.botId)');
    const botIds = (await get('/api/state')).bots.map((b) => b.id);
    check('each rail button carries its bot id', railIds.length === 2 && railIds.join() === botIds.join(), railIds);
    check('no orb before a chat is open', await page.eval('!document.querySelector("#chatOrb canvas")'));
    check('first run: empty state for Lightning', await page.eval(textOf('#hero-title') + ' === "What should we build?"'));
    check('no key yet', await page.eval(textOf('#key-status .txt') + ' === "No API key yet"'));
    check('the notch asks for the key', await page.eval(notch() + ' === "Add your Claude key"'));
    check('the notch starts closed and its details cannot be reached', await page.eval(
      $('#notch-bar') + '.getAttribute("aria-expanded") === "false" && ' + $('#notch-body') + '.inert'));
    await page.layout('first run');
    await page.shot('01-first-run');

    // ---- Lightning on the Claude Console (the bot's editor): the switch starts off, so Find and the choices do too
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('the Console switch starts off, and the status says how to turn it on', await page.eval(
      $('#botConsoleOn') + '.checked === false && ' + $('#botConsoleFind') + '.disabled && ' +
      $('#botConsoleAgent') + '.disabled && ' + $('#botConsoleEnv') + '.disabled && ' +
      textOf('#botConsoleStatus') + ' === "Turn the switch on to choose your agent."'));
    await page.click('#botConsoleOn');
    check('with the switch on, Find and both choices work', await page.eval(
      '!' + $('#botConsoleFind') + '.disabled && !' + $('#botConsoleAgent') + '.disabled && !' +
      $('#botConsoleEnv') + '.disabled'));
    await page.click('#botConsoleFind');
    await page.waitFor(textOf('#botConsoleStatus') + '.startsWith("Add your API key")', 8000).catch(() => {});
    check('with no key, Find says to add one in Settings first', await page.eval(
      textOf('#botConsoleStatus') + ' === "Add your API key in Settings first."'),
      await page.eval(textOf('#botConsoleStatus')));
    await page.layout('lightning editor');
    await page.shot('lightning-editor');
    await page.eval($('#bot-prompt') + '.scrollIntoView({ block: "start" })');
    await page.shot('lightning-prompt-top');
    await page.eval($('#bot-instructions-meter') + '.scrollIntoView({ block: "end" })');
    await page.shot('lightning-prompt-box');
    await page.click('#bot-editor [data-close]');
    await page.waitFor($('#bot-editor') + '.hidden');

    await page.click('#suggest .sug');
    const suggestion = await page.eval($('#input') + '.value');
    check('a suggestion card fills the box', suggestion.startsWith('Plan a small app'), suggestion);
    await page.enter();
    await page.waitFor('!' + $('#settings') + '.hidden');
    check('sending without a key opens Settings and keeps the text', await page.eval(
      textOf('#key-msg') + '.includes("Add your API key") && ' + $('#input') + '.value.startsWith("Plan")'));
    await page.type('#key-input', 'sk-ant-test-ui-probe-0123456789abcdef');
    await page.click('#key-save');
    await page.waitFor(textOf('#key-msg') + ' === "Key saved on this PC."');
    await page.click('#key-test');
    await page.waitFor(textOf('#key-msg') + '.startsWith("The key works")');
    check('the key field is emptied after saving', await page.eval($('#key-input') + '.value === ""'));
    await page.layout('settings');
    await page.shot('02-settings');
    await page.escape();
    check('Escape closes Settings', await page.eval($('#settings') + '.hidden'));
    check('key status updated', await page.eval($('#key-status') + '.classList.contains("ok")'));
    check('the notch is calm once there is a key', await page.eval(notch() + ' === "Ready"'));

    // The notch opens, shows what it knows, and Escape closes it.
    await page.click('#notch-bar');
    check('the notch opens', await page.eval(
      $('#notch') + '.dataset.open === "true" && !' + $('#notch-body') + '.inert && ' + $('#notch-bar') + '.getAttribute("aria-expanded") === "true"'));
    await page.shot('03-notch-idle-open');
    await page.escape();
    check('Escape closes the notch', await page.eval($('#notch') + '.dataset.open === "false"'));

    // The suggestion is still in the box: send it. This chat is also the README picture.
    await page.eval($('#input') + '.focus()');
    await page.enter();
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 3000).catch(() => {});
    await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 30000);
    await sleep(300);
    check('the suggestion is answered', await page.eval('!!' + lastReply + '.querySelector(".codeblock code")'));
    await page.waitFor(count('#thread .next-btn') + ' === 3', 4000).catch(() => {});
    check('and Lightning, who is proactive like every bot, offers three next steps as buttons that are not part of the text',
      await page.eval(nextWords + '.join("|") === "Add streaks|Add a small window|Explain the code" && !' + lastReply +
        '.querySelector(".md").textContent.includes("next>")'), await page.eval(nextWords));
    await page.eval($('#thread') + '.scrollTop = 0');
    await page.layout('demo chat');
    await page.shot('00-demo-chat');
    check('the open bot chat has its orb: a canvas in the chat header', await page.eval(
      '!!document.querySelector("#chatOrb canvas.orb-canvas")'));
    await page.shot('chat-orb');
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');

    // ---- Markdown
    await ask(page, '[markdown] show me the launch plan');
    const md = await page.eval(`(() => { const r = ${lastReply}; return {
      h: !!r.querySelector('.md h3'), table: !!r.querySelector('table'), code: !!r.querySelector('.codeblock code'),
      items: r.querySelectorAll('li').length, links: [...r.querySelectorAll('a')].map(a => a.getAttribute('href')),
      scripts: r.querySelectorAll('script').length, injected: window.__injected === true,
      tokens: r.querySelector('.msg-foot').textContent }; })()`);
    check('markdown reply renders headings, table, code and lists', md.h && md.table && md.code && md.items >= 5, md);
    check('reply markup stays text: no script, no javascript: link',
      md.scripts === 0 && !md.injected && md.links.every((h) => /^https:/.test(h)), md);
    check('the reply shows its token count', /output tokens/.test(md.tokens), md.tokens);
    check('the chat is titled from the first message', await page.eval(
      textOf('#chat-title') + ' === "show me the launch plan" || ' + textOf('#chat-title') + ' === "[markdown] show me the launch plan"'));
    await page.eval('navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }');
    await page.click('#thread .copy-code');
    await page.waitFor('window.__copied');
    check('Copy on a code block copies its code', await page.eval('window.__copied.startsWith("def greet(name):")'));
    await page.layout('markdown reply');
    await page.shot('04-reply');

    // ---- a long reply: the notch, the rail, Stop
    await page.type('#input', '[long] count slowly');
    await page.enter();
    await page.waitFor(lastReply + '.textContent.includes("Part 05")');
    check('while answering: Stop button and a working ring on the bot', await page.eval(
      $('#btn-send') + '.classList.contains("stop") && !!' + $('.bot-btn.working')));
    check('the notch says Writing and counts words', await page.eval(
      notch() + ' === "Writing" && ' + $('#notch') + '.dataset.mode === "writing" && /words/.test(' + textOf('#notch-meta') + ')'));
    await page.click('#bot-list .bot-btn:nth-child(2)');
    check('switching bots waits for the reply', await page.eval(
      textOf('#toast') + '.includes("press Stop") && ' + $('.bot-btn.active') + '.dataset.name === "Lightning is answering"'));
    await page.eval('document.querySelectorAll("#toast .toast-item").forEach((item) => item.click())'); // so the pictures after this one are clean
    await page.click('#notch-bar');
    check('the open notch offers Stop', await page.eval(textOf('#notch-action') + ' === "Stop" && !' + $('#notch-action') + '.hidden'));
    await page.shot('05-streaming-notch-open');
    await page.click('#notch-action');
    await page.waitFor(lastReply + '.querySelector(".tag.stopped")');
    await page.waitFor(notch() + ' === "Stopped"', 3000);
    check('the notch says Stopped for a moment', true);
    check('Stop in the notch keeps the partial reply', await page.eval(
      lastReply + '.textContent.includes("Part 00") && !' + lastReply + '.textContent.includes("Part 79")'));
    check('the notch closes itself when its button is pressed', await page.eval($('#notch') + '.dataset.open === "false"'));
    check('the working ring goes away', await page.eval('!' + $('.bot-btn.working')));

    // ---- a timed run: the time left shows under the send bar while the run goes on
    await page.eval('(() => { const s = ' + $('#workSlider') + '; s.value = "30";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); })()');
    check('the work time is sent to the engine as well, so a restart keeps it', await prefIs('aether.work.v1', '30'),
      (await prefsNow())['aether.work.v1']);
    await page.type('#input', '[long] count slowly for a while');
    await page.enter();
    await page.waitFor('!' + $('#etaStrip') + '.hidden', 8000).catch(() => {});
    check('a timed send shows the time left under the send bar', await page.eval(`(() => {
      const strip = ${$('#etaStrip')};
      const bar = ${$('#btn-send')}.closest('.row');
      return !strip.hidden && /left$/.test(${$('#etaClock')}.textContent) &&
        strip.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 1;
    })()`));
    await page.layout('eta strip');
    await page.shot('eta-strip');
    // The Working notch of a timed run says "Working" and, beside it, the pass and the time left; neither is cut off.
    const working = await page.eval(`(() => {
      const text = ${$('#notch-text')}, meta = ${$('#notch-meta')};
      const whole = (e) => e.scrollWidth <= e.clientWidth;
      return { mode: ${$('#notch')}.dataset.mode, text: text.textContent, meta: meta.textContent, shown: getComputedStyle(meta).display !== 'none',
        textWhole: whole(text), metaWhole: whole(meta), width: Math.round(${$('#notch')}.getBoundingClientRect().width) };
    })()`);
    check('the Working notch of a timed run shows its words in full: Working, and the pass with the time left',
      working.mode === 'working' && working.text === 'Working' && /^(pass [0-9]+|final pass) · .+ left$/.test(working.meta) &&
      working.shown && working.textWhole && working.metaWhole, working);
    await page.click('#btn-send'); // while the reply runs, the send button is Stop
    await settle(page);
    await page.eval('(() => { const s = ' + $('#workSlider') + '; s.value = "0";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); })()');

    // ---- failures and notes under a reply
    await ask(page, '[midstream] go');
    check('a mid-reply failure shows the text and the error', await page.eval(
      '!!' + lastReply + '.querySelector(".md") && !!' + lastReply + '.querySelector(".error-box")'));
    check('a reply that broke off cannot be saved as a skill, and its last button is Try again', await page.eval(
      '(() => { const names = [...' + lastReply + '.querySelectorAll(".msg-foot .act")].map((b) => b.textContent);' +
      ' return !names.includes("Save as skill") && names[names.length - 1] === "Try again"; })()'));
    await ask(page, '[error-rate] go');
    check('an API error is explained', await page.eval(
      lastReply + '.querySelector(".err-kind").textContent === "Rate limit" && ' + lastReply + '.querySelector(".error-box").textContent.includes("Wait a moment")'));
    await page.waitFor($('#notch') + '.dataset.mode === "error"', 4000);
    check('the notch shows the error and what kind it was', await page.eval(
      notch() + ' === "That did not work" && ' + textOf('#notch-meta') + ' === "Rate limit"'));
    check('a rate limit is not mended in Settings, so its box has no button', await page.eval(
      '!' + lastReply + '.querySelector(".err-actions")'));
    await page.shot('06-errors');
    await ask(page, '[max-tokens] go');
    check('a cut-off reply says so', await page.eval(lastReply + '.querySelector(".reply-note").textContent.startsWith("Cut off")'));
    await ask(page, '[refusal] go');
    check('a refusal says so', await page.eval(lastReply + '.querySelector(".reply-note").textContent === "Claude declined to answer this."'));
    const messagesBefore = await page.eval(count('#thread .msg'));
    await page.eval('[...document.querySelectorAll("#thread .act")].find(b => b.textContent === "Regenerate").click()');
    await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 15000);
    await sleep(300);
    check('Regenerate replaces the last reply', await page.eval(count('#thread .msg')) === messagesBefore);

    // ---- a failed reply says what to do: Try again on the reply itself, and the settings that mend a key problem
    const footList = () => page.eval('[...' + lastReply + '.querySelectorAll(".msg-foot .act")].map((b) => b.textContent).join()');
    await ask(page, '[bad-once] go');
    const failedFoot = await footList();
    check('a reply that failed has Try again in its foot, where a good one has Regenerate, and cannot be saved as a skill',
      await page.eval('!!' + lastReply + '.querySelector(".error-box")') && failedFoot.split(',').pop() === 'Try again' &&
      !failedFoot.includes('Save as skill'), failedFoot);
    const failedCount = await page.eval(count('#thread .msg'));
    await page.eval('[...document.querySelectorAll("#thread .act")].find((b) => b.textContent === "Try again").click()');
    await settle(page);
    const triedFoot = await footList();
    const tried = await page.eval('({n: ' + count('#thread .msg') + ', error: !!' + lastReply + '.querySelector(".error-box"), ' +
      'text: ' + lastReply + '.textContent.slice(0, 160)})');
    check('Try again asks the same thing again: the error gives way to the answer, and the button is Regenerate again',
      tried.n === failedCount && !tried.error && tried.text.includes('You said:') && tried.text.includes('[bad-once] go') &&
      triedFoot.split(',').pop() === 'Regenerate' && triedFoot.includes('Save as skill'), {failedCount, tried, triedFoot});
    await ask(page, '[error-forbidden] go');
    check('a key problem has a button in its box that opens the key settings', await page.eval(
      lastReply + '.querySelector(".err-kind").textContent === "Not allowed" && ' +
      lastReply + '.querySelector(".error-box .err-actions .act").textContent === "Open key settings"'));
    await page.eval(lastReply + '.querySelector(".error-box .err-actions .act").click()');
    await page.waitFor('!' + $('#settings') + '.hidden');
    check('the button opens Settings on the Claude tab, where the key goes', await page.eval(
      $('#settings .tab.on') + '.dataset.tab === "claude"'));
    await page.click('#settings [data-close]');
    await page.waitFor($('#settings') + '.hidden');

    const sizes = await page.eval('({s: ' + $('#thread') + '.scrollHeight, c: ' + $('#thread') + '.clientHeight})');
    check('the thread is long enough to scroll', sizes.s > sizes.c + 300, sizes);

    // ---- Think and Search: two switches under the text box, saved in the browser and sent with the message
    const release = () => fetch(claude.url + '/__release'); // lets a held reply go on
    const rearm = () => fetch(claude.url + '/__rearm'); // and makes the next held reply wait again
    // Every message the page posts is kept in the page, so a test can read what was sent (or not sent).
    // The list is window.__posted (the next-step checks keep their own count in window.__sent), it is wrapped once per page
    // load, and a message it cannot read is passed on all the same: watching must never stop a send.
    const watchSends = () => page.eval('(() => { window.__posted = []; if (window.__postedWatched) return; window.__postedWatched = true; ' +
      'const real = window.fetch.bind(window); window.fetch = (url, options) => { ' +
      'try { if (options && options.method === "POST" && /\\/api\\/chats\\/[^/]+\\/messages$/.test(String(url))) ' +
      'window.__posted.push(JSON.parse(options.body)); } catch (err) { /* not kept */ } return real(url, options); }; })()');
    const lastSent = () => page.eval('window.__posted[window.__posted.length - 1]');
    const newPage = async () => {
      await page.click('#new-chat');
      await page.waitFor($('#empty') + '.hidden === false');
    };
    await newPage();
    check('Think, Search and Skills start off: three pills right under the send bar, and no note beside them',
      await page.eval(pills) === 'false/false false/false' && await page.eval(textOf('#modeNote') + ' === ""') && await page.eval(`(() => {
        const bar = ${$('#btn-send')}.closest('.row');
        const row = ${$('.mode-row')};
        return bar.nextElementSibling === row && [...row.querySelectorAll('button')].map((b) => b.querySelector('span:not(.pill-count)').textContent.trim()).join() === 'Think,Search,Skills' &&
          row.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 1;
      })()`), await page.eval(pills));
    await page.click('#btnThink');
    check('Think turns on, and the choice is kept', await page.eval(pills) === 'true/false false/false' &&
      await page.eval(savedSwitches) === '{"think":true,"search":false}', await page.eval(savedSwitches));
    await page.click('#btnSearch');
    check('Search turns on beside it', await page.eval(pills) === 'true/false true/false' &&
      await page.eval(savedSwitches) === '{"think":true,"search":true}', await page.eval(savedSwitches));
    check('both choices are in the engine too, so a restart keeps them', await prefIs('aether.research.v1', '{"think":true,"search":true}'),
      (await prefsNow())['aether.research.v1']);
    await page.layout('think and search pills on');
    await page.shot('think-pills');
    await reload(page);
    await watchSends();
    check('both stay on when the page is loaded again', await page.eval(pills) === 'true/false true/false', await page.eval(pills));
    await newPage();

    // Think alone
    await page.click('#btnSearch');
    check('Search turns off again, and Think stays on', await page.eval(pills) === 'true/false false/false' &&
      await page.eval(savedSwitches) === '{"think":true,"search":false}');
    await ask(page, '[think] ' + SKY_QUERY);
    const thinkSent = await lastSent();
    check('a message with Think on says think: true, and has no search field', thinkSent.think === true && !('search' in thinkSent), thinkSent);
    const thinkCall = (await calls()).pop();
    check('Claude was asked for an adaptive thinking summary at high effort, and was given no tools',
      !!thinkCall.thinking && thinkCall.thinking.type === 'adaptive' && thinkCall.thinking.display === 'summarized' &&
      Object.keys(thinkCall.thinking).length === 2 && !!thinkCall.outputConfig && thinkCall.outputConfig.effort === 'high' &&
      Object.keys(thinkCall.outputConfig).length === 1 && thinkCall.tools === null, thinkCall);
    check('the reply has a thinking block above its words: closed, and saying how long the bot thought', await page.eval(`(() => {
      const box = ${lastReply}.querySelector('details.thought');
      return !!box && !box.open && !box.classList.contains('live') &&
        /^Thought for (a moment|\\d+ s)$/.test(box.querySelector('.thought-label').textContent);
    })()`) && (await page.eval(replyParts)).startsWith('thought,md,'), await page.eval(replyParts));
    check('the summary is word for word what Claude wrote', await page.eval(
      lastReply + '.querySelector(".thought-body").textContent === ' + JSON.stringify(THINK_TEXT)),
      await page.eval(lastReply + '.querySelector(".thought-body").textContent'));
    await page.eval(lastReply + '.querySelector("details.thought summary").click()');
    check('a click on the block opens it and shows the words', await page.eval(`(() => {
      const box = ${lastReply}.querySelector('details.thought');
      const body = box.querySelector('.thought-body').getBoundingClientRect();
      return box.open && body.height > 20 && body.width > 100;
    })()`));
    await page.layout('thinking summary open');
    await page.shot('think-open');

    // Search alone. The block the reader opened above must stay open when the thread is drawn again.
    await page.click('#btnThink');
    await page.click('#btnSearch');
    check('Think off and Search on: the choice is saved', await page.eval(pills) === 'false/false true/false' &&
      await page.eval(savedSwitches) === '{"think":false,"search":true}');
    await ask(page, '[search] ' + SKY_QUERY);
    const searchSent = await lastSent();
    check('a message with Search on says search: true, and has no think field', searchSent.search === true && !('think' in searchSent), searchSent);
    const searchCall = (await calls()).pop();
    check('Claude was given the web search tool, three searches at most, and no thinking setting',
      Array.isArray(searchCall.tools) && searchCall.tools.length === 1 && searchCall.tools[0].type === 'web_search_20250305' &&
      searchCall.tools[0].name === 'web_search' && searchCall.tools[0].max_uses === 3 && searchCall.thinking === null &&
      searchCall.outputConfig === null, searchCall);
    check('the reply shows what was searched, then the words, then the pages', await page.eval(replyMain) === 'searched,md,sources',
      await page.eval(replyParts));
    check('the row says Searched, and has one chip with the search in it', await page.eval(`(() => {
      const row = ${lastReply}.querySelector('.search-row');
      const chips = [...row.querySelectorAll('.search-chip')];
      return !row.classList.contains('live') && row.querySelector('.row-label').textContent === 'Searched' && chips.length === 1 &&
        chips[0].textContent === ${JSON.stringify(SKY_QUERY)} && chips[0].title === ${JSON.stringify(SKY_QUERY)};
    })()`));
    const skyLinks = await page.eval(`[...${lastReply}.querySelectorAll('.sources-row a.source-chip')].map((a) => ({
      title: a.querySelector('.src-title').textContent, url: a.getAttribute('href'), host: a.querySelector('.src-host').textContent,
      cited: a.classList.contains('cited'), target: a.target, rel: a.rel, said: !!a.querySelector('.sr'), name: a.title }))`);
    check('the pages are links in order: the one the answer used first, then the others as they were found',
      JSON.stringify(skyLinks.map((l) => [l.title, l.url, l.host, l.cited])) ===
      JSON.stringify(SKY_PAGES.map((l) => [l.title, l.url, l.host, l.cited])), skyLinks);
    check('every link opens in the browser and leaves the page behind, and the one the answer used says so in words',
      skyLinks.every((l) => l.target === '_blank' && l.rel === 'noopener noreferrer' && l.said === l.cited) &&
      skyLinks[0].name === 'Rayleigh scattering (example.org) · used in the answer' && skyLinks[1].name === 'Why the sky is blue (example.com)', skyLinks);
    check('the thinking block the reader opened is still open after the thread was drawn again', await page.eval(`(() => {
      const boxes = document.querySelectorAll('#thread details.thought');
      return boxes.length === 1 && boxes[0].open && boxes[0].querySelector('.thought-body').textContent === ${JSON.stringify(THINK_TEXT)};
    })()`));
    await page.layout('searched, with sources');
    await page.shot('search-sources');

    // Both, with many searches and many pages. The page keeps the limits the engine keeps.
    await page.click('#btnThink');
    check('both on again', await page.eval(pills) === 'true/false true/false' &&
      await page.eval(savedSwitches) === '{"think":true,"search":true}');
    await ask(page, '[think] [search-many] research the sky');
    const manyLinks = await page.eval(`[...${lastReply}.querySelectorAll('.sources-row a.source-chip')].map((a) => ({
      title: a.querySelector('.src-title').textContent, url: a.getAttribute('href'), cited: a.classList.contains('cited') }))`);
    check('a reply with thinking and searching shows them in order: the block, the searches, the words, the pages',
      await page.eval(replyMain) === 'thought,searched,md,sources', await page.eval(replyParts));
    check('eight searches show as six chips, the ones the engine kept', await page.eval(
      '[...' + lastReply + '.querySelectorAll(".search-chip")].map((c) => c.textContent).join("|") === ' +
      JSON.stringify('query 1|query 2|query 3|query 4|query 5|query 6')));
    check('twenty pages show as ten links: the cited one first, none twice, and none that is not safe', manyLinks.length === 10 &&
      manyLinks[0].title === 'Page 12' && manyLinks[0].cited && manyLinks.slice(1).every((l) => !l.cited) &&
      new Set(manyLinks.map((l) => l.url)).size === 10 && manyLinks.every((l) => /^https:\/\/example\.com\/p\d+$/.test(l.url)), manyLinks);
    check('no link anywhere on the page runs script, carries a quote, or hides a name before the @', await page.eval(
      '[...document.querySelectorAll("#thread a[href]")].every((a) => !/^javascript:/i.test(a.getAttribute("href")) && !/["@]/.test(a.getAttribute("href")))'));
    await page.layout('thinking, searches and many pages');
    await page.shot('think-search-reply');

    // A search that paused, and a search that failed
    await ask(page, '[search-pause] look it up');
    check('a paused search says so under the words, and how to go on', await page.eval(
      lastReply + '.querySelector(".reply-note").textContent === ' + JSON.stringify(PAUSE_TEXT)) &&
      await page.eval(lastReply + '.querySelectorAll(".search-chip").length === 1'));
    await ask(page, '[search-error] look it up');
    check('a search that failed still shows its chip, and the answer goes on without pages', await page.eval(`(() => {
      const reply = ${lastReply};
      return reply.querySelectorAll('.search-chip').length === 1 && !reply.querySelector('.sources-row') &&
        reply.querySelector('.md').textContent.includes('this is from memory');
    })()`));

    // A request Claude refuses: only a refusal about the request or the model gets the hint about the switches
    await ask(page, '[error-bad] go');
    check('a refused request (400) names Think and Search as a likely cause, once', await page.eval(
      lastReply + '.querySelectorAll(".err-hint").length === 1 && ' + lastReply + '.querySelector(".err-hint").textContent === ' +
      JSON.stringify(REFUSED_HINT)), await page.eval(lastReply + '.textContent'));
    // The advice is saved with the reply (it knows which switches were on), so it comes back with the chat.
    const refusedChat = await page.eval('document.querySelector(".chat-item.active").dataset.id');
    await reload(page);
    await watchSends();
    await page.waitFor('!!document.querySelector(".chat-item[data-id=\\"' + refusedChat + '\\"]")', 20000);
    await page.click('.chat-item[data-id="' + refusedChat + '"]');
    await page.waitFor('document.querySelectorAll("#thread .msg.assistant").length >= 1', 10000);
    check('the advice is still there when the page is loaded again and the chat is opened', await page.eval(
      lastReply + '.querySelectorAll(".err-hint").length === 1 && ' + lastReply + '.querySelector(".err-hint").textContent === ' +
      JSON.stringify(REFUSED_HINT)), await page.eval(lastReply + '.textContent'));
    await ask(page, '[error-model] go');
    check('so does a model this key cannot use (404)', await page.eval(lastReply + '.querySelectorAll(".err-hint").length === 1'));
    await ask(page, '[error-rate] go');
    await page.waitFor(lastReply + '.querySelectorAll(".err-hint").length === 1', 6000).catch(() => {});
    check('but a rate limit is not about the switches: its advice is about a model on this PC, not Think or Search', await page.eval(
      lastReply + '.querySelector(".err-kind").textContent === "Rate limit" && ' + lastReply + '.querySelectorAll(".err-hint").length === 1 && ' +
      lastReply + '.querySelector(".err-hint").textContent === ' + JSON.stringify(LIMIT_HINT)), await page.eval(lastReply + '.textContent'));

    // While the bot thinks: a live block that opens by itself, counts the time, and hides the typing dots
    await rearm();
    await page.type('#input', '[think-hold] let me see');
    await page.enter();
    await page.waitFor(lastReply + '.querySelector("details.thought.live .thought-body")?.textContent.includes("Let me work this out")', 20000);
    check('while the bot thinks: the block is open and live, its label counts the time, and the typing dots are gone', await page.eval(`(() => {
      const reply = ${lastReply};
      const box = reply.querySelector('details.thought');
      const dots = reply.querySelector('.typing');
      return box.open && box.classList.contains('live') && /^Thinking… ?(\\d+ s)?$/.test(box.querySelector('.thought-label').textContent) &&
        (!dots || getComputedStyle(dots).display === 'none');
    })()`), await page.eval(lastReply + '.querySelector(".thought-label").textContent'));
    await sleep(200); // a frame or two for the chat to follow the block as it grew
    check('the live block is in full view in the chat, not hidden under the text box', await page.eval(`(() => {
      const box = ${lastReply}.querySelector('details.thought').getBoundingClientRect();
      const thread = ${$('#thread')}.getBoundingClientRect();
      return box.top >= thread.top - 1 && box.bottom <= thread.bottom + 1;
    })()`), await page.eval(`(() => {
      const box = ${lastReply}.querySelector('details.thought').getBoundingClientRect();
      const thread = ${$('#thread')}.getBoundingClientRect();
      return { box: [Math.round(box.top), Math.round(box.bottom)], thread: [Math.round(thread.top), Math.round(thread.bottom)] };
    })()`));
    check('the notch says Thinking, and that the summary shows above the answer', await page.eval(
      notch() + ' === "Thinking" && ' + $('#notch') + '.dataset.mode === "thinking" && ' + textOf('#notch-detail') +
      ' === "Lightning is thinking it through. The summary shows above the answer."'), await page.eval(notch()));
    await page.layout('thinking live');
    await page.shot('think-live');
    // A reader who closes the block and opens it again has touched it: it is theirs, and stays open.
    await page.eval(lastReply + '.querySelector("details.thought summary").click()');
    check('a click on the live block closes it, and it stays closed while more thinking comes in', await page.eval(
      '!' + lastReply + '.querySelector("details.thought").open'));
    await page.eval(lastReply + '.querySelector("details.thought summary").click()');
    await release();
    await settle(page);
    await rearm();
    check('a block the reader touched stays open when the reply is saved, and now says how long the bot thought', await page.eval(`(() => {
      const box = ${lastReply}.querySelector('details.thought');
      return !!box && box.open && !box.classList.contains('live') &&
        /^Thought for (a moment|\\d+ s)$/.test(box.querySelector('.thought-label').textContent) &&
        box.querySelector('.thought-body').textContent.startsWith('Let me work this out.');
    })()`), await page.eval(replyParts));

    // While the bot searches: a live row with the query, the pages already found, and a notch that says what for
    await page.type('#input', '[search-hold] look it up');
    await page.enter();
    await page.waitFor(lastReply + '.querySelector(".search-row.live")', 20000);
    await page.waitFor(lastReply + '.querySelector(".sources-row a")', 20000);
    check('while the bot searches: the row says Searching with the query, the pages found so far are linked, and the dots are gone',
      await page.eval(`(() => {
        const reply = ${lastReply};
        const row = reply.querySelector('.search-row');
        const dots = reply.querySelector('.typing');
        return row.querySelector('.row-label').textContent === 'Searching' &&
          [...row.querySelectorAll('.search-chip')].map((c) => c.textContent).join('|') === ${JSON.stringify(SKY_QUERY)} &&
          reply.querySelectorAll('.sources-row a.source-chip').length === 3 && (!dots || getComputedStyle(dots).display === 'none');
      })()`), await page.eval(replyParts));
    check('the notch says Searching, and what for', await page.eval(
      notch() + ' === "Searching" && ' + $('#notch') + '.dataset.mode === "working" && ' + textOf('#notch-detail') +
      ' === "Lightning is searching the web for \\"' + SKY_QUERY + '\\". Press Stop whenever you like."'), await page.eval(textOf('#notch-detail')));
    await page.layout('searching live');
    await page.shot('search-live');
    await release();
    await settle(page);
    await rearm();
    check('when the answer is in, the row says Searched, and the pages stay', await page.eval(`(() => {
      const reply = ${lastReply};
      const row = reply.querySelector('.search-row');
      return !row.classList.contains('live') && row.querySelector('.row-label').textContent === 'Searched' &&
        reply.querySelectorAll('.sources-row a.source-chip').length === 3 && reply.querySelector('.md').textContent.includes('blue light the most.');
    })()`), await page.eval(replyParts));

    // Stop while the bot thinks: what it had thought stays, above the Stopped tag
    await page.type('#input', '[think-hold] stop me');
    await page.enter();
    await page.waitFor(lastReply + '.querySelector("details.thought.live .thought-body")?.textContent.includes("Let me work this out")', 20000);
    await page.click('#btn-send'); // the send button is Stop while the reply runs
    await page.waitFor(lastReply + '.querySelector(".tag.stopped")', 15000);
    check('Stop while the bot thinks keeps the summary so far, above a Stopped tag', await page.eval(`(() => {
      const reply = ${lastReply};
      const box = reply.querySelector('details.thought');
      return !!box && !box.classList.contains('live') && /^Thought/.test(box.querySelector('.thought-label').textContent) &&
        box.querySelector('.thought-body').textContent.startsWith('Let me work this out.') && !!reply.querySelector('.tag.stopped');
    })()`), await page.eval(replyParts));
    await release();
    await rearm();
    await sleep(300);

    // A model on this PC cannot think or search: the pills are greyed out, a click says why, and nothing is sent
    await newPage();
    await page.eval('(() => { const s = ' + $('#model-select') + '; s.value = "local:qwen3:4b"; s.dispatchEvent(new Event("change")); })()');
    check('with a model on this PC, both pills are greyed out and say why in a few words; what was saved is kept',
      await page.eval(pills) === 'false/true false/true' && await page.eval(textOf('#modeNote') + ' === "Needs a Claude model"') &&
      await page.eval($('#modeNote') + '.title') === LOCAL_REASON && await page.eval(savedSwitches) === '{"think":true,"search":true}',
      await page.eval(pills));
    await page.click('#btnThink');
    check('a click on a greyed pill gives the whole reason, and changes nothing', await page.eval(
      textOf('#toast') + '.includes(' + JSON.stringify(LOCAL_REASON) + ')') && await page.eval(pills) === 'false/true false/true' &&
      await page.eval(savedSwitches) === '{"think":true,"search":true}', await page.eval(textOf('#toast')));
    await ask(page, 'hello from this PC');
    const localSent = await lastSent();
    check('a message to a model on this PC carries neither switch', !('think' in localSent) && !('search' in localSent), localSent);
    check('and is answered as usual, with no thinking block, no searches and no pages', await page.eval(`(() => {
      const reply = ${lastReply};
      return reply.querySelector('.md').textContent.includes('You said: hello from this PC') &&
        !reply.querySelector('details.thought, .search-row, .sources-row');
    })()`));
    await page.shot('think-blocked');
    await page.size(420, 760);
    await sleep(400);
    await page.layout('think and search, a note beside them, 420 wide');
    await page.size(1280, 820);
    await sleep(300);
    await newPage();
    check('on a Claude model again, the pills are back as they were saved', await page.eval(pills) === 'true/false true/false' &&
      await page.eval(textOf('#modeNote') + ' === ""'), await page.eval(pills));

    // A bot's name can be 40 letters long. The text box names the bot in its placeholder, so a long name is cut to 28
    // letters and the placeholder stays on one line: the box is as tall as it is for a short name.
    const LONG_NAME = 'The Extraordinarily Long Named Assistant';
    const longBot = await post('/api/bots', { name: LONG_NAME, instructions: 'Be brief.' });
    check('a bot with a name of 40 letters is made for this check', !!longBot.id && longBot.name === LONG_NAME && LONG_NAME.length === 40, longBot);
    await reload(page);
    await watchSends();
    const shortBox = await page.eval($('#input') + '.offsetHeight');
    await page.eval('[...document.querySelectorAll("#bot-list .bot-btn")].find((b) => b.dataset.botId === ' + JSON.stringify(longBot.id) + ').click()');
    await page.waitFor(textOf('#panel-name') + ' === ' + JSON.stringify(LONG_NAME));
    check('the text box names a bot with a long name by its first 25 letters and dots', await page.eval(
      $('#input') + '.placeholder === "Message The Extraordinarily Long ..."'), await page.eval($('#input') + '.placeholder'));
    check('the placeholder keeps to one line, and the box is as tall as for a short name', await page.eval(
      'getComputedStyle(' + $('#input') + ', "::placeholder").whiteSpace === "nowrap" && ' + $('#input') + '.offsetHeight === ' + shortBox),
    await page.eval($('#input') + '.offsetHeight'));
    // A chat can be slow to open (a big chat on a slow disk). What a person chooses while it is on its way must stand: the
    // late answer is dropped, a late failure says nothing, and New chat is not undone by it. The page's fetch is wrapped for
    // this: the request for the chat goes out at once and its answer is held until a check lets it go.
    const raceBot = await post('/api/bots', { name: 'Race probe', instructions: 'Be brief.' });
    check('a second bot with no chats is made for this check', !!raceBot.id && raceBot.name === 'Race probe', raceBot);
    await reload(page);
    await page.waitFor(count('#thread .msg') + ' > 0', 12000);
    const slowId = await page.eval('document.querySelector("#chat-list .chat-item").dataset.id');
    const slowBotId = await page.eval('document.querySelector("#bot-list .bot-btn.active").dataset.botId');
    const slowBotName = await page.eval(textOf('#panel-name'));
    check('there is a chat that can be opened slowly', typeof slowId === 'string' && slowId.length > 10 && !!slowBotId && !!slowBotName,
      slowId + '|' + slowBotId + '|' + slowBotName);
    const pickBot = (id) => page.eval('[...document.querySelectorAll("#bot-list .bot-btn")].find((b) => b.dataset.botId === ' +
      JSON.stringify(id) + ').click()');
    const holdOpening = (id) => page.eval(`(() => {
      window.__realFetch = window.__realFetch || window.fetch;
      window.__heldChat = ${JSON.stringify(id)};
      window.__letGo = null;
      window.fetch = function (url, options) {
        const asked = window.__realFetch.apply(this, arguments);
        const plain = !options || !options.method || options.method === 'GET';
        if (plain && window.__heldChat && String(url).endsWith('/api/chats/' + window.__heldChat)) {
          window.__heldChat = '';
          asked.catch(() => {});
          return new Promise((resolve, reject) => {
            window.__letGo = (fail) => (fail ? reject(new TypeError('Failed to fetch')) : asked.then(resolve, reject));
          });
        }
        return asked;
      };
      return true;
    })()`);
    // The chat is in the list of the bot that has it, so that bot is shown first (on its clean page when clean is true). Then its
    // request is held, and the chat is clicked.
    const startSlowOpen = async (clean) => {
      await pickBot(slowBotId);
      await page.waitFor('!!document.querySelector(".chat-item[data-id=\\"' + slowId + '\\"]") && ' + textOf('#panel-name') + ' === ' +
        JSON.stringify(slowBotName), 8000);
      if (clean) {
        await page.click('#new-chat');
        await page.waitFor(onCleanPageOfNow(slowBotName), 4000);
      }
      await holdOpening(slowId);
      await page.click('.chat-item[data-id="' + slowId + '"]');
      await page.waitFor('window.__letGo !== null', 4000); // the request is on its way, and its answer is held
    };
    const onCleanPageOfNow = (name) => textOf('#panel-name') + ' === ' + JSON.stringify(name) + ' && !' + $('#empty') +
      '.hidden && ' + count('#thread .msg') + ' === 0 && ' + count('#thread .error-box') + ' === 0';
    const onCleanPageOf = (name) => page.eval(onCleanPageOfNow(name));
    await startSlowOpen();
    await pickBot(raceBot.id);
    await page.waitFor(textOf('#panel-name') + ' === "Race probe"');
    await page.eval('window.__letGo(false)');
    await sleep(500);
    check('a chat that answers after another bot was chosen does not take the page back', await onCleanPageOf('Race probe'),
      await page.eval(textOf('#panel-name') + ' + "|" + ' + count('#thread .msg')));
    await startSlowOpen();
    await pickBot(raceBot.id);
    await page.waitFor(textOf('#panel-name') + ' === "Race probe"');
    await page.eval('window.__letGo(true)');
    await sleep(500);
    check('a chat that fails to open after another bot was chosen says nothing', await onCleanPageOf('Race probe'),
      await page.eval(textOf('#panel-name') + ' + "|" + ' + count('#thread .error-box')));
    await startSlowOpen(true); // from the clean page of the bot that has the chat: a chat is on its way, and nothing is open
    check('a chat on its way, on a clean page, shows a note that it is opening', await page.eval(
      textOf('#thread') + '.includes("Opening the chat")'), await page.eval(textOf('#thread')));
    await page.click('#new-chat');
    check('New chat pressed then gives the clean page back at once', await onCleanPageOf(slowBotName),
      await page.eval(textOf('#panel-name') + ' + "|" + ' + count('#thread .msg')));
    await page.eval('window.__letGo(false)');
    await sleep(500);
    check('New chat pressed while a chat is on its way is not undone when the chat arrives', await onCleanPageOf(slowBotName),
      await page.eval(textOf('#panel-name') + ' + "|" + ' + count('#thread .msg')));
    await page.eval('(() => { window.fetch = window.__realFetch; window.__realFetch = null; return true; })()');
    check('the page opens a chat as usual once nothing is held', await (async () => {
      await page.click('.chat-item[data-id="' + slowId + '"]');
      await page.waitFor(count('#thread .msg') + ' > 0', 8000).catch(() => {});
      return page.eval(count('#thread .msg') + ' > 0');
    })());
    const goneRace = await post('/api/bots/' + raceBot.id + '/delete', {});
    check('the second bot made for this check is deleted again', goneRace.ok === true, goneRace);
    const goneLong = await post('/api/bots/' + longBot.id + '/delete', {});
    check('the bot made for this check is deleted again', goneLong.ok === true, goneLong);
    await reload(page);
    await watchSends();

    // A bot that answers through the Console cannot either. The page only learns of a new bot when it loads, so it loads again.
    const consoleBot = await post('/api/bots', { name: 'Console probe', instructions: 'Do the work.',
      consoleAgent: { on: true, agentId: 'agent_011CZxLightning', environmentId: 'env_011CZxCloud', agentName: 'Lightning' } });
    check('a bot that answers through the Console is made for this check', !!consoleBot.id && !!consoleBot.consoleAgent &&
      consoleBot.consoleAgent.on === true, consoleBot);
    await reload(page);
    await watchSends();
    await page.eval('[...document.querySelectorAll("#bot-list .bot-btn")].find((b) => b.dataset.botId === ' + JSON.stringify(consoleBot.id) + ').click()');
    await page.waitFor(textOf('#panel-name') + ' === "Console probe"');
    check('on a bot that answers through the Console, both pills are greyed out, with their own few words', await page.eval(pills) === 'false/true false/true' &&
      await page.eval(textOf('#modeNote') + ' === "Not for Console bots"') && await page.eval(savedSwitches) === '{"think":true,"search":true}', await page.eval(pills));
    await page.click('#btnSearch');
    check('and a click gives the Console reason, and changes nothing', await page.eval(
      textOf('#toast') + '.includes(' + JSON.stringify(CONSOLE_REASON) + ')') && await page.eval(pills) === 'false/true false/true' &&
      await page.eval(savedSwitches) === '{"think":true,"search":true}', await page.eval(textOf('#toast')));
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    const botLabels = await page.eval('(() => { const label = (id) => { const s = document.querySelector(id); return s.options[s.selectedIndex].textContent; }; ' +
      'return label("#botConsoleAgent") + "|" + label("#botConsoleEnv"); })()');
    check('the bot\'s saved agent is a choice by its name and its environment by its id, before any Find', botLabels === 'Lightning|env_011CZxCloud', botLabels);
    await page.click('#bot-editor [data-close]');
    await page.waitFor($('#bot-editor') + '.hidden');
    const goneBot = await post('/api/bots/' + consoleBot.id + '/delete', {});
    check('the bot made for this check is deleted again', goneBot.ok === true, goneBot);
    await reload(page);
    await watchSends();
    // A page that loads opens the newest chat, and that is the one answered by a model on this PC: its pills are greyed.
    check('a page that loads opens the newest chat, which is on a model on this PC, so the pills are greyed out',
      await page.eval(pills) === 'false/true false/true' && await page.eval(textOf('#modeNote') + ' === "Needs a Claude model"'), await page.eval(pills));
    await newPage();
    check('the rail is back to two bots, and a clean page has the pills as they were saved', await page.eval(count('#bot-list .bot-btn') + ' === 2') &&
      await page.eval(pills) === 'true/false true/false' && await page.eval(textOf('#modeNote') + ' === ""'), await page.eval(pills));

    // Off again: nothing is sent, and a refusal gets no hint about switches that were not on
    await page.click('#btnThink');
    await page.click('#btnSearch');
    check('both pills turn off, and the browser keeps that', await page.eval(pills) === 'false/false false/false' &&
      await page.eval(savedSwitches) === '{"think":false,"search":false}', await page.eval(savedSwitches));
    await newPage();
    await ask(page, 'a plain question');
    const plainSent = await lastSent();
    const plainCall = (await calls()).pop();
    check('with both off, a message carries neither switch, and Claude is given no thinking setting and no tools',
      !('think' in plainSent) && !('search' in plainSent) && plainCall.thinking === null && plainCall.outputConfig === null &&
      plainCall.tools === null, [plainSent, plainCall]);
    await ask(page, '[error-bad] go');
    check('a refused request gets no hint about switches that were off', await page.eval(
      lastReply + '.querySelector(".err-kind").textContent === "Request refused" && !' + lastReply + '.querySelector(".err-hint")'));
    check('no errors in the page during Think and Search', page.errors.length === 0, page.errors);

    // ---- a clean page saves nothing; a model picked there is for that chat only; pictures
    const listed = (await get('/api/chats')).chats.length;
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    await page.click('#new-chat');
    check('New chat is a clean page that saves nothing yet', (await get('/api/chats')).chats.length === listed &&
      await page.eval(count('.chat-item.active') + ' === 0'));
    await page.eval('(() => { const s = ' + $('#model-select') + '; s.value = "claude-opus-5-5";' +
      ' s.dispatchEvent(new Event("change")); })()');

    const attach = async (file) => {
      const dom = await page.send('DOM.getDocument', {});
      const input = await page.send('DOM.querySelector', { nodeId: dom.root.nodeId, selector: '#file-input' });
      await page.send('DOM.setFileInputFiles', { files: [file], nodeId: input.nodeId });
    };
    await attach(tooBig);
    await page.waitFor(textOf('#toast') + '.includes("8000 pixels")');
    check('an image over 8000 pixels is turned away', await page.eval('!' + $('#chips .chip')));
    await attach(image);
    await page.waitFor($('#chips .chip') + ' && !' + $('#chips .chip.busy'));
    check('the waiting image shows its thumbnail', await page.eval($('#chips .chip img') + '.naturalWidth === 96'));
    await page.shot('07-attached');
    await ask(page, 'what colour is this?');
    await page.waitFor($('#thread .att-row img') + ' && ' + $('#thread .att-row img') + '.naturalWidth > 0');
    const pictured = (await calls()).pop();
    check('an attached image is sent and shown', pictured.images === 1, pictured);
    check('a model picked on the clean page is for that chat only', pictured.model === 'claude-opus-5-5' &&
      (await get('/api/state')).bots[0].model === 'claude-haiku-5-5', pictured.model);

    // ---- the to-do list
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    check('no list yet: no badge, and the notch does not mention one', await page.eval(
      $('#todo-badge') + '.hidden && ' + $('#notch') + '.dataset.mode !== "todo"'));
    await ask(page, '[todos] plan a board game');
    check('the to-do block is cut out of the reply', await page.eval(
      '!' + lastReply + '.textContent.includes("<todos>") && !' + lastReply + '.textContent.includes("Draw the board") && ' +
      lastReply + '.textContent.includes("Here is the plan.")'));
    check('the reply says it updated the list', await page.eval(
      lastReply + '.querySelector(".todo-line").textContent === "Updated the to-do list · 1 of 3 done"'));
    check('a plain reply is no run: it has no pass number, no "finished" note and no job card', await page.eval(
      '!' + lastReply + '.querySelector(".pass-tag") && !' + lastReply + '.querySelector(".run-end") && !' + lastReply + '.querySelector(".job-card")'));
    check('the badge counts the open tasks', await page.eval('!' + $('#todo-badge') + '.hidden && ' + textOf('#todo-badge') + ' === "2"'));
    check('the notch shows the list as a ring', await page.eval(
      $('#notch') + '.dataset.mode === "todo" && ' + textOf('#notch-meta') + ' === "1/3"'));
    check('the notch opened itself for the list update', await page.eval($('#notch') + '.dataset.open === "true"'));
    await ask(page, 'thanks');  // a calm "Done" lands while the notch is still open from the update
    check('an answer to a later question is no run either', await page.eval(
      '!' + lastReply + '.querySelector(".pass-tag") && !' + lastReply + '.querySelector(".run-end") && !' + lastReply + '.querySelector(".job-card")'));
    const closedByItself = await page.waitFor($('#notch') + '.dataset.open === "false"', 9000).then(() => true, () => false);
    check('a notch that opened itself closes by itself, even after another reply', closedByItself);
    if (!closedByItself) await page.escape();
    await page.click('#btn-todo');
    await sleep(500);
    check('the panel lists three tasks, one done', await page.eval(
      count('#todo-list .todo-item') + ' === 3 && ' + count('#todo-list .todo-item.done') + ' === 1 && ' +
      textOf('#todo-count') + ' === "1 of 3 done" && ' + $('#todo-panel') + '.getAttribute("aria-hidden") === "false"'));
    await page.size(1400, 820);
    const steppedAside = await page.waitFor($('#thread') + '.getBoundingClientRect().right <= ' + $('#todo-panel') +
      '.getBoundingClientRect().left + 1', 3000).then(() => true, () => false);
    check('on a wide window (1400) the chat steps aside for the drawer instead of going under it', steppedAside);
    await page.size(1280, 820);
    await sleep(700);
    check('on a medium window (1280) the chat keeps its width and the drawer floats over it', await page.eval(
      'getComputedStyle(' + $('#thread') + ').marginRight === "0px"'));
    await page.layout('to-do panel');
    await page.shot('08-todo-panel');
    const todoSpots = await page.eval(drawerSpots);
    check('the to-do drawer sits between the top bar and the text box, so it covers neither', drawerFits(todoSpots, 'todo-panel'), todoSpots);
    check('the page keeps the height of the bar and of the text box for the drawers', await page.eval(
      '(() => { const m = ' + $('.main') + '.style; return parseInt(m.getPropertyValue("--bar-h")) >= 40 && parseInt(m.getPropertyValue("--composer-h")) >= 40; })()'));
    // A text box that grows with what is typed takes room from the drawer, which stays above it.
    await page.eval('(() => { const box = ' + $('#input') + '; box.value = "one\\ntwo\\nthree\\nfour\\nfive\\nsix\\nseven"; box.dispatchEvent(new Event("input", { bubbles: true })); })()');
    await sleep(500);
    const grownSpots = await page.eval(drawerSpots);
    check('a text box that grows with what is typed pushes the drawer up, not under it',
      drawerFits(grownSpots, 'todo-panel') && grownSpots.composerTop < todoSpots.composerTop && grownSpots['todo-panel'][1] < todoSpots['todo-panel'][1], grownSpots);
    await page.eval('(() => { const box = ' + $('#input') + '; box.value = ""; box.dispatchEvent(new Event("input", { bubbles: true })); })()');
    await sleep(400);
    // In a window too short for a drawer between the bar and the box, the drawer keeps a height where all its parts
    // show, and its list scrolls, fading at the edge that has more tasks behind it.
    await page.size(1280, 520);
    await sleep(800);
    const squeezed = await page.eval('(() => { const box = ' + $('#todo-list') + '; const panel = ' + $('#todo-panel') + '.getBoundingClientRect(); ' +
      'const low = Math.max(' + $('#todo-form') + '.getBoundingClientRect().bottom, ' + $('#todo-clear-all') + '.getBoundingClientRect().bottom); ' +
      'return { fade: box.dataset.fade, room: box.scrollHeight - box.clientHeight, panel: Math.round(panel.height), partsInside: low <= panel.bottom + 1 }; })()');
    check('in a short window the drawer keeps its parts inside, and its list fades where more tasks wait',
      squeezed.panel >= 260 && squeezed.partsInside && squeezed.room > 2 && squeezed.fade === 'bottom', squeezed);
    await page.size(1280, 820);
    await sleep(800);
    check('with room for every task the list does not fade', await page.eval($('#todo-list') + '.dataset.fade === "none"'));
    // The notch must not sit on a button or the title at any window width (the to-do notch is one of the widest).
    // The orb steps aside when the bar is 860 px wide or less (at windows of 1101 px and more; it is drawn at every width
    // between that and 481, and not at all at 480 and less), and the closed notch drops its side text at 720 px of bar or
    // less (up to 1100 px wide the notch is only its icon). Both follow the bar's own width, not the window's.
    const orbWrong = [], metaWrong = [];
    const orbSeen = { drawn: 0, away: 0 }, metaSeen = { shown: 0, hidden: 0 };
    for (const width of [1920, 1500, 1340, 1300, 1240, 1180, 1170, 1150, 1102, 1101, 1100, 1000, 780, 440]) {
      await page.size(width, 800);
      await sleep(750);
      const spots = await page.eval(headerSpots);
      check('header at ' + width + ' wide: the notch covers nothing', spots.leftEnds <= spots.notch[0] && spots.notch[1] <= spots.rightStarts, spots);
      const bar = await page.eval(barSpots);
      const wantOrb = width <= 480 ? false : width >= 1101 ? bar.bar > 860 : true;
      if (!bar.hasOrb || bar.orb !== wantOrb) orbWrong.push(bar);
      orbSeen[bar.orb ? 'drawn' : 'away']++;
      if (bar.open === 'false' && bar.metaText) {
        const wantMeta = width >= 1101 && bar.bar > 720;
        if (bar.meta !== wantMeta) metaWrong.push(bar);
        metaSeen[bar.meta ? 'shown' : 'hidden']++;
      }
    }
    check('the orb is drawn where the bar has room for it and steps aside where it does not, at every window width',
      orbWrong.length === 0 && orbSeen.drawn >= 3 && orbSeen.away >= 3, { orbWrong, orbSeen });
    check('the closed notch shows its side text where the bar has room for it and drops it where it does not',
      metaWrong.length === 0 && metaSeen.shown >= 2 && metaSeen.hidden >= 2, { metaWrong, metaSeen });
    // The bots in the rail scroll when the window is too short for all of them, and fade at the edge that has more behind.
    await page.size(1280, 300);
    await sleep(800);
    const railBox = '(() => { const box = ' + $('#bot-list') + '; return { fade: box.dataset.fade, room: box.scrollHeight - box.clientHeight, top: Math.round(box.scrollTop) }; })()';
    const railShort = await page.eval(railBox);
    check('a rail too short for its bots fades at the bottom', railShort.room > 2 && railShort.fade === 'bottom', railShort);
    await page.eval($('#bot-list') + '.scrollTop = 1000');
    await sleep(500);
    const railEnd = await page.eval(railBox);
    check('scrolled to the end, the rail fades at the top instead', railEnd.top > 0 && railEnd.fade === 'top', railEnd);
    await page.size(1280, 820);
    await sleep(800);
    const railFull = await page.eval(railBox);
    check('with room for every bot the rail does not fade', railFull.fade === 'none', railFull);
    await sleep(100);
    const chatId = (await get('/api/chats')).chats[0].id;
    // The page shows a change at once and saves it a moment later, so the saved list is read until it matches (4 s at most).
    const waitSaved = async (ok) => {
      let todos = [];
      for (let i = 0; i < 40; i++) {
        todos = (await get('/api/chats/' + chatId)).todos;
        if (ok(todos)) break;
        await sleep(100);
      }
      return todos;
    };
    await page.click('#todo-list .todo-item:nth-child(1) .todo-check');
    await page.waitFor(count('#todo-list .todo-item.done') + ' === 2');
    await sleep(300);
    const ticked = await waitSaved((list) => list.filter((t) => t.done).length === 2);
    check('ticking a task is saved', ticked.filter((t) => t.done).length === 2, ticked);
    await page.type('#todo-input', 'Buy snacks');
    await page.enter();
    await page.waitFor(count('#todo-list .todo-item') + ' === 4');
    check('a task typed by hand is added at the end', await page.eval(
      textOf('#todo-list .todo-item:last-child .todo-text') + ' === "Buy snacks" && ' + $('#todo-input') + '.value === ""'));
    await ask(page, 'what is left?');
    const withList = (await calls()).pop();
    check('the next request carries the list, with the hand-made task', typeof withList.system === 'string' &&
      withList.system.includes('Buy snacks') && withList.system.includes('Pick a colour'), withList.system);
    await page.click('#notch-bar');  // opened by hand while the calm "Done" is still showing
    check('opening the notch during "Done" shows the details, not an empty box', await page.eval(
      textOf('#notch-detail') + '.startsWith("Next up: Pick a colour")'), await page.eval(textOf('#notch-detail')));
    await page.click('#notch-bar');
    await page.click('#todo-list .todo-item:last-child .todo-del');
    await page.waitFor(count('#todo-list .todo-item') + ' === 3');
    await page.click('#todo-clear-done');
    await page.waitFor(count('#todo-list .todo-item') + ' === 1');
    check('Clear done keeps only what is still open', await page.eval(
      textOf('#todo-list .todo-item .todo-text') + ' === "Pick a colour"'));
    const cleared = await waitSaved((list) => list.map((t) => t.text).join() === 'Pick a colour');
    check('the saved list matches the screen', cleared.map((t) => t.text).join() === 'Pick a colour', cleared);
    await page.escape();
    await sleep(400);
    check('Escape closes the panel', await page.eval($('#todo-panel') + '.getAttribute("aria-hidden") === "true"'));
    await page.click('#notch-bar');
    check('the notch offers the next task and opens the list', await page.eval(
      textOf('#notch-detail') + '.startsWith("Next up: Pick a colour") && ' + textOf('#notch-second') + ' === "Open the to-do list"'));
    await page.click('#notch-second');
    await sleep(400);
    check('its button opens the list and closes the notch', await page.eval(
      $('#todo-panel') + '.getAttribute("aria-hidden") === "false" && ' + $('#notch') + '.dataset.open === "false"'));
    await page.escape();
    await sleep(400);
    // The notch's card and the drawer would both sit at the top right: opening the list from the bar folds an open
    // notch up. (The button is activated directly, as the keyboard does, since the open card may be over it.)
    await page.click('#notch-bar');
    check('the notch is open again for the next check', await page.eval($('#notch') + '.dataset.open === "true"'));
    await page.click('#btn-todo');
    await sleep(400);
    check('opening the to-do list from the bar folds an open notch up', await page.eval(
      $('#todo-panel') + '.getAttribute("aria-hidden") === "false" && ' + $('#notch') + '.dataset.open === "false"'));
    await page.escape();
    await sleep(400);

    // ---- a task that waits for you: the bot marks it [!], goes on with the rest and says what it needs
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    await ask(page, '[todos-blocked] plan it');
    const waitChat = (await get('/api/chats')).chats[0].id;
    const savedFor = async (ok) => {
      let todos = [];
      for (let i = 0; i < 40; i++) {
        todos = (await get('/api/chats/' + waitChat)).todos;
        if (ok(todos)) break;
        await sleep(100);
      }
      return todos;
    };
    check('a task marked [!] is cut out of the reply, and the words stay', await page.eval(
      '!' + lastReply + '.textContent.includes("[!]") && !' + lastReply + '.textContent.includes("<todos>") && ' +
      lastReply + '.textContent.includes("I need one thing from you.")'));
    const marked = await savedFor((list) => list.length === 3);
    check('the saved list has the mark on that one task', marked.map((t) => t.blocked === true).join() === 'false,true,false', marked);
    check('the badge counts both tasks that are not done, and the notch says one of them waits', await page.eval(
      textOf('#todo-badge') + ' === "2" && !' + $('#todo-badge') + '.classList.contains("waiting") && ' +
      textOf('#notch-meta') + ' === "1/3 · 1 waiting"'));
    await page.waitFor($('#notch') + '.dataset.open === "false"', 9000).catch(() => {});  // the notch folds up by itself
    check('the notch says what is next and what waits for you', await page.eval(
      textOf('#notch-detail') + '.startsWith("Next up: Paint it") && ' +
      textOf('#notch-detail') + '.includes("Waiting on you: Pick the final logo (needs your choice)")'), await page.eval(textOf('#notch-detail')));
    await page.click('#btn-todo');
    await sleep(500);
    check('the panel marks the waiting task with a note and an Unblock button, and counts it', await page.eval(
      count('#todo-list .todo-item') + ' === 3 && ' + count('#todo-list .todo-item.waiting') + ' === 1 && ' +
      textOf('#todo-list .todo-item.waiting .todo-wait') + ' === "Waiting on you" && ' +
      textOf('#todo-list .todo-item.waiting .todo-free') + ' === "Unblock" && ' +
      textOf('#todo-count') + ' === "1 of 3 done · 1 waiting on you"'));
    await page.layout('to-do panel with a waiting task');
    await page.shot('08b-todo-waiting');
    await page.click('#notch-bar');
    await sleep(500);
    check('the open notch lists the waiting task with its own mark', await page.eval(count('#notch-todos li.waiting') + ' === 1'));
    await page.shot('08c-notch-waiting');
    await page.click('#notch-bar');
    // The ticked box finishes a waiting task for good.
    await page.click('#todo-list .todo-item.waiting .todo-check');
    await page.waitFor(count('#todo-list .todo-item.waiting') + ' === 0 && ' + count('#todo-list .todo-item.done') + ' === 2');
    const finished = await savedFor((list) => list.filter((t) => t.done).length === 2);
    check('ticking a waiting task finishes it: done, and no longer waiting', finished.filter((t) => t.done).length === 2 &&
      finished.every((t) => !t.blocked), finished);
    // The bot marks it again on its next list, so it waits again.
    await ask(page, '[todos-blocked] again');
    check('when the bot marks the task [!] again it waits again', await page.eval(
      count('#todo-list .todo-item.waiting') + ' === 1 && ' + count('#todo-list .todo-item.done') + ' === 1'));
    // Unblock: you gave the bot what it asked for.
    await page.click('#todo-list .todo-item.waiting .todo-free');
    await page.waitFor(count('#todo-list .todo-item.waiting') + ' === 0');
    const freed = await savedFor((list) => list.every((t) => !t.blocked));
    check('Unblock lets the task go on: nothing waits and nothing else changed', freed.every((t) => !t.blocked) &&
      freed.filter((t) => t.done).length === 1 && freed.length === 3, freed);
    check('the count line, the badge and the notch drop the wait', await page.eval(
      textOf('#todo-count') + ' === "1 of 3 done" && ' + textOf('#todo-badge') + ' === "2" && ' +
      textOf('#notch-meta') + ' === "1/3"'));
    // Nothing left but tasks that wait: the notch asks for you, and the badge turns amber.
    const only = await post('/api/chats/' + waitChat + '/todos', { todos: [
      { text: 'Draw the board', done: true },
      { text: 'Choose a name', done: false, blocked: true },
      { text: 'Add the key', done: false, blocked: true },
    ] });
    check('the engine keeps both marks', only.todos.filter((t) => t.blocked === true).length === 2, only);
    await page.escape();
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    await page.click('.chat-item[data-id="' + waitChat + '"]');
    await page.waitFor(count('#todo-list .todo-item') + ' === 3');
    await sleep(500);
    check('only waiting tasks left: the notch asks for you with a warning mark', await page.eval(
      $('#notch') + '.dataset.mode === "todo" && ' + textOf('#notch-text') + ' === "Waiting on you" && ' +
      textOf('#notch-meta') + ' === "1/3" && !!document.querySelector("#notch-icon .chip.warn") && ' +
      textOf('#notch-detail') + ' === "Waiting on you: Choose a name (and 1 more)"'),
      await page.eval(textOf('#notch-text') + ' + "|" + ' + textOf('#notch-meta') + ' + "|" + ' + textOf('#notch-detail')));
    check('and the badge turns amber', await page.eval(
      $('#todo-badge') + '.classList.contains("waiting") && ' + textOf('#todo-badge') + ' === "2"'));
    await page.click('#notch-bar');
    await sleep(500);
    await page.shot('08d-notch-attention');
    await page.click('#notch-bar');
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');

    // ---- the end of a job: "Here's what you got", and a thumb on it
    const jobReply = async (chatId) => (await get('/api/chats/' + chatId)).messages.filter((m) => m.role === 'assistant')[0]; // the first reply is the one that ended the job
    await ask(page, '[todos-done] build it');
    const jobChat = (await get('/api/chats')).chats[0].id;
    await page.waitFor(count('#thread .job-card') + ' === 1', 6000).catch(() => {});
    check('the reply that ticked the last task has the card: the list as it ended, a count and a question', await page.eval(
      textOf('#thread .job-card .job-card-title') + ' === ' + JSON.stringify(CARD_TITLE) + ' && ' +
      count('#thread .job-card .job-card-list li') + ' === 3 && ' + count('#thread .job-card .job-card-list li.done') + ' === 3 && ' +
      textOf('#thread .job-card .job-card-count') + ' === "All 3 done" && ' +
      textOf('#thread .job-card .job-card-q') + ' === ' + JSON.stringify(CARD_ASK)), await page.eval(textOf('#thread')));
    check('the card closes the reply and has two thumbs, neither pressed', await page.eval(
      '[...document.querySelectorAll("#thread .job-card .thumb")].map((b) => b.textContent.trim() + ":" + b.getAttribute("aria-pressed")).join() === "Yes:false,Not quite:false" && ' +
      lastReply + '.querySelector(".reply-body").lastElementChild.classList.contains("job-card")'));
    await page.shot('08e-job-card');
    await page.click('#thread .job-card .thumb.up');
    await page.waitFor(textOf('#thread .job-card .job-card-q') + ' === "Glad it helped."', 6000);
    const thumbedUp = await jobReply(jobChat);
    check('a thumb up is saved with the reply, shown pressed, and thanked', thumbedUp.rating === 'up' && await page.eval(
      '[...document.querySelectorAll("#thread .job-card .thumb")].map((b) => b.getAttribute("aria-pressed")).join() === "true,false" && ' +
      $('#thread .job-card') + '.classList.contains("rated")'), thumbedUp.rating);
    await page.shot('08f-job-card-thanked');
    await page.click('#thread .job-card .thumb.up');
    await page.waitFor(textOf('#thread .job-card .job-card-q') + ' === ' + JSON.stringify(CARD_ASK), 6000);
    check('the same thumb again takes it back', !('rating' in await jobReply(jobChat)));
    await page.click('#thread .job-card .thumb.down');
    await page.waitFor(textOf('#thread .job-card .job-card-q') + '.startsWith("Thanks for telling the bot")', 6000);
    check('"Not quite" starts the next message for the person and leaves the cursor at its end', await page.eval(
      $('#input') + '.value === ' + JSON.stringify(REDO_START) + ' && document.activeElement === ' + $('#input') + ' && ' +
      $('#input') + '.selectionStart === ' + $('#input') + '.value.length'), await page.eval($('#input') + '.value'));
    check('and the thumb down is saved', (await jobReply(jobChat)).rating === 'down');
    await page.eval('(() => { const box = ' + $('#input') + '; box.value = ""; box.dispatchEvent(new Event("input")); })()');
    await ask(page, 'thanks, one more thing');
    check('a later reply that ended no job has no card, and the rated one keeps its card so the thumb stays in sight', await page.eval(
      count('#thread .job-card') + ' === 1 && ' + count('#thread .job-card.rated.down') + ' === 1 && !' + lastReply + '.querySelector(".job-card")'));
    // The card shows the list the reply ended with: a task added afterwards does not change it, or take the card away.
    await post('/api/chats/' + jobChat + '/todos', { todos: [
      { text: 'Draw the board', done: true }, { text: 'Pick a colour', done: true }, { text: 'Read the rules', done: true },
      { text: 'Add a score board', done: false },
    ] });
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    await page.click('.chat-item[data-id="' + jobChat + '"]');
    await page.waitFor(count('#thread .job-card') + ' === 1', 6000).catch(() => {});
    check('a task added after the job ended does not change the card of the reply that ended it', await page.eval(
      count('#thread .job-card') + ' === 1 && ' + count('#thread .job-card .job-card-list li') + ' === 3 && ' +
      textOf('#thread .job-card .job-card-count') + ' === "All 3 done"'), await page.eval(textOf('#thread')));
    await page.click('#thread .job-card .thumb.down');
    await page.waitFor(count('#thread .job-card') + ' === 0', 6000);
    check('taking the thumb back from an older reply removes its card', !('rating' in await jobReply(jobChat)) && await page.eval(
      count('#thread .job-card') + ' === 0'));
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');

    // ---- plain Claude's editor: the "Build on Lightning" switch is there, and off
    await page.click('#bot-list .bot-btn:nth-child(2)');
    await page.waitFor($('.bot-btn.active') + '.dataset.name === "Claude"');
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('plain Claude has the "Build on Lightning" switch, and it starts off', await page.eval(
      '!' + $('#bot-lightning-row') + '.hidden && !' + $('#bot-lightning') + '.checked') &&
      (await get('/api/state')).bots[1].lightning === false);
    check('plain Claude is the Plain role with no words of its own: its line says so, Reset is hidden, the meter reads zero', await page.eval(
      $('#bot-role') + '.value === "plain" && !' + $('#bot-role') + '.disabled && ' + $('#bot-instructions') + '.value === "" && ' +
      textOf('#bot-instructions-hint') + ' === "Plain Claude, plus the rules every bot follows." && ' + $('#bot-restore') + '.hidden && ' +
      textOf('#bot-instructions-meter') + ' === "About 0 tokens \u00b7 0 of 20,000 characters" && ' +
      $('#bot-instructions-meter') + '.dataset.level === "empty"'));
    check('and it decides "Big stuff only" on its own: one lit card of three, and the server says the same', await page.eval(
      '(() => { const on = [...document.querySelectorAll("#bot-autonomy .autonomy-card.on")]; return on.length === 1 && on[0].dataset.level === "balanced"; })()') &&
      (await get('/api/state')).bots[1].autonomy === 'balanced');
    check('plain Claude is proactive too: the "Be proactive" switch is there, and on', await page.eval(
      '!' + $('#bot-proactive-row') + '.hidden && ' + $('#bot-proactive') + '.checked') &&
      (await get('/api/state')).bots[1].proactive === true);
    await page.click('#bot-editor [data-close]');
    await page.waitFor($('#bot-editor') + '.hidden');

    // ---- a new bot
    await page.waitFor($('#toast') + '.hidden', 12000);  // a clean picture: a notice stays 6 seconds, so wait longer than that
    await page.click('#new-bot');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('the server offers fifteen icons, in the order of the picker', (await get('/api/state')).icons.join() === ICON_IDS.join());
    check('the editor offers fifteen icons, each with its own name and its own drawing', await page.eval(
      '(() => { const tiles = [...document.querySelectorAll("#bot-icons .icon-opt")]; return tiles.length === 15 && ' +
      'tiles.map(t => t.dataset.icon).join() === ' + JSON.stringify(ICON_IDS.join()) + ' && ' +
      'tiles.map(t => t.getAttribute("aria-label")).join() === ' + JSON.stringify(ICON_NAMES.join()) + ' && ' +
      'new Set(tiles.map(t => t.querySelector("svg").innerHTML)).size === 15; })()'));
    const faces = await page.eval(faceBoxes);
    check('every face stays on its tile, wall and all', faces.length === 15 &&
      faces.every(([left, top, right, bottom]) => left >= -0.25 && top >= -0.25 && right <= 24.25 && bottom <= 24.25), faces);
    check('every face is 2.5D: a wall of slices behind the front, a lit edge and a soft shadow', await page.eval(
      '[...document.querySelectorAll("#bot-icons .icon-opt svg")].every(s => s.querySelectorAll(".wl").length >= 10 && ' +
      's.querySelectorAll(' + JSON.stringify('g[filter="url(#aeClay)"]') + ').length >= 1 && s.querySelectorAll(".sh").length === 1)'));
    check('a new bot starts on the next icon in turn (the third, Robot), and only that tile is picked and tabbable', await page.eval(
      '(() => { const tiles = [...document.querySelectorAll("#bot-icons .icon-opt")];' +
      ' return tiles.filter(t => t.getAttribute("aria-checked") === "true").map(t => t.dataset.icon).join() === "robot" && ' +
      'tiles.filter(t => t.tabIndex === 0).length === 1; })()'));
    const roles = (await get('/api/state')).roles;
    const roleOf = (id) => roles.find((r) => r.id === id);
    const helperWords = roleOf('helper').defaultInstructions;
    const tutorWords = roleOf('tutor').defaultInstructions;
    const writerWords = roleOf('writer').defaultInstructions;
    const meterFor = (text) => { const n = [...text].length; return 'About ' + Math.ceil(n / 4).toLocaleString('en-US') + ' tokens · ' + n.toLocaleString('en-US') + ' of 20,000 characters'; };
    check('the engine has nine roles, each with words of its own (the plain one has none)', roles.length === 9 && roles.every((r) => r.label && r.blurb) &&
      roles.filter((r) => r.defaultInstructions === '').map((r) => r.id).join() === 'plain' && helperWords.length > 300 && helperWords !== tutorWords,
      roles.map((r) => r.id + ':' + r.defaultInstructions.length));
    check('a new bot starts with its own full words: Build on Lightning is off, the Helper role is picked, and the box holds the Helper default', await page.eval(
      '!' + $('#bot-lightning-row') + '.hidden && !' + $('#bot-lightning') + '.checked && ' +
      textOf('#bot-lightning-row') + '.trim() === "Build on Lightning" && ' + textOf('#bot-lightning-hint') + '.includes("builder bot") && ' +
      $('#bot-role') + '.value === "helper" && !' + $('#bot-role') + '.disabled && ' + textOf('#bot-role-blurb') + ' === ' + JSON.stringify(roleOf('helper').blurb) + ' && ' +
      $('#bot-instructions') + '.value === ' + JSON.stringify(helperWords)));
    check('its line says these are the Helper default, Reset to default is hidden, and the meter counts the words', await page.eval(
      textOf('#bot-instructions-hint') + ' === "The default for the Helper role. It gets better when Aether does." && ' +
      $('#bot-instructions-hint') + '.dataset.kind === "default" && ' + $('#bot-restore') + '.hidden && ' +
      textOf('#bot-instructions-meter') + ' === ' + JSON.stringify(meterFor(helperWords)) + ' && ' + $('#bot-instructions-meter') + '.dataset.level === "ok"'),
      await page.eval(textOf('#bot-instructions-meter')));
    check('the editor lists the nine roles in order, each by name', await page.eval(
      '[...document.querySelectorAll("#bot-role option")].map(o => o.value + ":" + o.textContent).join("|") === ' +
      JSON.stringify(roles.map((r) => r.id + ':' + r.label).join('|'))));
    check('and three levels for how much it decides alone: a labelled group of radio buttons, "Big stuff only" lit, the three stops written under it', await page.eval(
      '(() => { const box = document.querySelector("#bot-autonomy"); const cards = [...box.querySelectorAll(".autonomy-card")];' +
      ' return box.getAttribute("role") === "radiogroup" && box.getAttribute("aria-labelledby") === "bot-autonomy-title" && ' +
      'cards.map(c => c.dataset.level + ":" + c.querySelector("strong").textContent).join("|") === "ask:Ask often|balanced:Big stuff only|full:Full" && ' +
      'cards.every(c => c.tagName === "BUTTON" && c.type === "button" && c.getAttribute("role") === "radio" && c.querySelector(".autonomy-blurb").textContent.length > 20) && ' +
      'cards.map(c => c.getAttribute("aria-checked")).join() === "false,true,false" && cards.map(c => c.tabIndex).join() === "-1,0,-1" && ' +
      'document.querySelector("#bot-autonomy-stops").textContent.includes("stops and asks first before it spends money, deletes or overwrites your things, or sends anything as you, unless you already asked for that exact step"); })()'));
    await page.eval($('#bot-autonomy .autonomy-card[data-level="balanced"]') + '.focus()');
    await page.key('ArrowRight', 'ArrowRight', 39);
    check('the right arrow picks the next level and moves to it', await page.eval(
      $('#bot-autonomy .autonomy-card.on') + '.dataset.level === "full" && document.activeElement.dataset.level === "full" && ' + count('#bot-autonomy .autonomy-card.on') + ' === 1'));
    await page.key('Home', 'Home', 36);
    check('Home picks the first, Ask often', await page.eval($('#bot-autonomy .autonomy-card.on') + '.dataset.level === "ask"'));
    await page.click('#bot-autonomy .autonomy-card[data-level="balanced"]');
    check('clicking a card picks it again', await page.eval(
      $('#bot-autonomy .autonomy-card.on') + '.dataset.level === "balanced" && ' + $('#bot-autonomy .autonomy-card.on') + '.getAttribute("aria-checked") === "true"'));
    await page.eval($('#bot-prompt') + '.scrollIntoView({ block: "start" })');
    await page.layout('instructions, the default');
    await page.shot('prompt-panel-top');
    await page.eval($('#bot-instructions-meter') + '.scrollIntoView({ block: "end" })');
    await page.shot('prompt-panel-box');
    await page.eval('(() => { const s = ' + $('#bot-role') + '; s.value = "tutor"; s.dispatchEvent(new Event("change", { bubbles: true })); })()');
    check('picking the Tutor role puts the Tutor default in the box, because the box still held the Helper default', await page.eval(
      $('#bot-instructions') + '.value === ' + JSON.stringify(tutorWords) + ' && ' + textOf('#bot-role-blurb') + ' === ' + JSON.stringify(roleOf('tutor').blurb) + ' && ' +
      textOf('#bot-instructions-hint') + ' === "The default for the Tutor role. It gets better when Aether does." && ' + $('#bot-restore') + '.hidden && ' +
      textOf('#bot-instructions-meter') + ' === ' + JSON.stringify(meterFor(tutorWords))));
    await page.type('#bot-instructions', 'My own words.');
    check('typing words of your own changes the line, shows Reset to default and makes the meter follow, to the letter', await page.eval(
      textOf('#bot-instructions-hint') + ' === "Your own words. Reset to default puts back the default for the Tutor role." && ' +
      $('#bot-instructions-hint') + '.dataset.kind === "own" && !' + $('#bot-restore') + '.hidden && ' + textOf('#bot-restore') + ' === "Reset to default" && ' +
      textOf('#bot-instructions-meter') + ' === "About 4 tokens · 13 of 20,000 characters"'), await page.eval(textOf('#bot-instructions-meter')));
    await page.eval($('#bot-prompt') + '.scrollIntoView({ block: "start" })');
    await page.shot('prompt-panel-own');
    await page.eval('(() => { const s = ' + $('#bot-role') + '; s.value = "writer"; s.dispatchEvent(new Event("change", { bubbles: true })); })()');
    check('a new role leaves words you wrote alone, and the line names the new role', await page.eval(
      $('#bot-instructions') + '.value === "My own words." && ' +
      textOf('#bot-instructions-hint') + ' === "Your own words. Reset to default puts back the default for the Writer role."'));
    await page.click('#bot-restore');
    check('Reset to default puts the Writer default back, hides itself, and leaves the cursor in the box', await page.eval(
      $('#bot-instructions') + '.value === ' + JSON.stringify(writerWords) + ' && ' + $('#bot-restore') + '.hidden && ' +
      'document.activeElement === ' + $('#bot-instructions') + ' && ' +
      textOf('#bot-instructions-hint') + ' === "The default for the Writer role. It gets better when Aether does."'));
    await page.eval('(() => { const s = ' + $('#bot-role') + '; s.value = "helper"; s.dispatchEvent(new Event("change", { bubbles: true })); })()');
    check('and back to the Helper role, its default is in the box again', await page.eval($('#bot-instructions') + '.value === ' + JSON.stringify(helperWords)));
    await page.click('#bot-lightning');
    check('building on Lightning empties the box (Lightning\'s way of working is the base), locks the role and says why', await page.eval(
      $('#bot-lightning') + '.checked && ' + $('#bot-instructions') + '.value === "" && ' + $('#bot-role') + '.disabled && ' +
      textOf('#bot-role-blurb') + ' === "Lightning\'s way of working is used while Build on Lightning is on. Turn it off to pick a role." && ' +
      textOf('#bot-instructions-hint') + ' === "Just Lightning\'s way of working, nothing added." && ' + $('#bot-restore') + '.hidden && ' +
      $('#bot-instructions-meter') + '.dataset.level === "empty"'));
    await page.type('#bot-instructions', 'Mine on top.');
    check('words typed there are added after it, and the line says where they go', await page.eval(
      textOf('#bot-instructions-hint') + ' === "Added after Lightning\'s way of working. Where they differ, these words win." && !' + $('#bot-restore') + '.hidden'));
    await page.click('#bot-lightning');
    check('switching it off keeps words you typed, and unlocks the role', await page.eval(
      $('#bot-instructions') + '.value === "Mine on top." && !' + $('#bot-role') + '.disabled && !' + $('#bot-lightning') + '.checked && ' +
      textOf('#bot-instructions-hint') + ' === "Your own words. Reset to default puts back the default for the Helper role."'));
    await page.click('#bot-restore');
    check('Reset to default puts the Helper default back', await page.eval($('#bot-instructions') + '.value === ' + JSON.stringify(helperWords)));
    await page.click('#bot-lightning');
    check('and switching Lightning on again empties the box, since it held just the default', await page.eval(
      $('#bot-lightning') + '.checked && ' + $('#bot-instructions') + '.value === "" && ' +
      textOf('#bot-instructions-hint') + ' === "Just Lightning\'s way of working, nothing added."'));
    check('a new bot is proactive: the switch is on, named, and says what it does', await page.eval(
      '!' + $('#bot-proactive-row') + '.hidden && ' + $('#bot-proactive') + '.checked && ' +
      textOf('#bot-proactive-row') + '.trim() === "Be proactive" && ' + $('#bot-proactive') + '.getAttribute("aria-describedby") === "bot-proactive-hint" && ' +
      textOf('#bot-proactive-hint') + '.includes("buttons under its replies")'));
    await page.click('#bot-proactive');
    check('the switch turns off by itself, without touching the Lightning switch', await page.eval(
      '!' + $('#bot-proactive') + '.checked && ' + $('#bot-lightning') + '.checked'));
    await page.click('#bot-proactive');
    check('and back on', await page.eval($('#bot-proactive') + '.checked'));
    await page.type('#bot-name', 'Study buddy');
    await page.click('#bot-colors .swatch[data-color="rose"]');
    await page.click('#bot-icons .icon-opt[data-icon="rocket"]');
    await page.eval($('#bot-model') + '.value = "claude-sonnet-5-5"');
    await page.type('#bot-instructions', 'Help me revise. Ask one question at a time.');
    check('the editor previews the chosen icon in the chosen colour', await page.eval(
      $('#bot-preview .avatar') + '.className.includes("c-rose") && ' + $('#bot-preview .avatar svg') + '.innerHTML === ' +
      $('#bot-icons .icon-opt[data-icon="rocket"] svg') + '.innerHTML'));
    check('the icon tiles wear the chosen colour too', await page.eval(
      '[...document.querySelectorAll("#bot-icons .avatar")].every(a => a.className.includes("c-rose"))'));
    await page.eval($('#bot-icons .icon-opt[data-icon="rocket"]') + '.focus()');
    await page.key('ArrowRight', 'ArrowRight', 39);
    check('the right arrow moves to the next icon and picks it', await page.eval(
      $('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "bulb" && document.activeElement.dataset.icon === "bulb" && ' +
      $('#bot-preview .avatar svg') + '.innerHTML === ' + $('#bot-icons .icon-opt[data-icon="bulb"] svg') + '.innerHTML'));
    await page.key('End', 'End', 35);
    check('End picks the last icon', await page.eval($('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "paw"'));
    await page.key('ArrowRight', 'ArrowRight', 39);
    check('the right arrow wraps round to the first icon', await page.eval($('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "bolt"'));
    await page.key('ArrowLeft', 'ArrowLeft', 37);
    check('and the left arrow wraps back to the last', await page.eval($('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "paw"'));
    await page.key('Home', 'Home', 36);
    check('Home picks the first icon', await page.eval($('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "bolt"'));
    await page.click('#bot-icons .icon-opt[data-icon="rocket"]');
    check('clicking a tile picks it again', await page.eval(
      $('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "rocket" && ' + count('#bot-icons .icon-opt.on') + ' === 1'));
    check('no delete button for a new bot', await page.eval($('#bot-delete') + '.hidden'));
    await page.layout('new bot editor');
    await page.shot('09-new-bot');
    await page.click('#bot-save');
    await page.waitFor(count('#bot-list .bot-btn') + ' === 3');
    await settleIntro(page); // the new bot's hello runs in its own chat; the steps below wait for it
    const studyId = (await get('/api/state')).bots.find((b) => b.name === 'Study buddy').id;
    check('the new bot is selected: its button is lit, and its title and colour are its own', await page.eval(
      '(() => { const lit = document.querySelector("#bot-list .bot-btn.active");' +
      ' return !!lit && lit.dataset.botId === ' + JSON.stringify(studyId) + ' && lit.getAttribute("aria-pressed") === "true" &&' +
      ' document.querySelector("#hero-title").textContent === "What should Study buddy help with?" &&' +
      ' document.body.className.includes("theme-rose"); })()'));
    check('its chat list holds its own chat, and the hello is its only reply', await page.eval(
      count('#chat-list .chat-item') + ' === 1 && ' + textOf('#chat-list .ci-title') + ' === "New chat" && ' +
      count('#thread .msg.assistant') + ' === 1'));
    const marks = await page.eval('["#bot-list .bot-btn.active", "#head-bot", "#panel-avatar", "#hero-avatar"].map(s => document.querySelector(s + " svg").innerHTML)');
    check('the new bot wears its icon in the rail, the header, the chat list and on the empty page',
      marks.every((m) => m === marks[0]) && marks[0].length > 100, marks.map((m) => m.length));
    check('and the server kept the icon, the colour and both switches', await get('/api/state').then((s) =>
      s.bots[2].icon === 'rocket' && s.bots[2].color === 'rose' && s.bots[2].lightning === true && s.bots[2].proactive === true));
    check('and its role, its level and its own words', await get('/api/state').then((s) =>
      s.bots[2].role === 'helper' && s.bots[2].autonomy === 'balanced' && s.bots[2].instructions === 'Help me revise. Ask one question at a time.' &&
      s.bots[2].defaultInstructions === ''));
    await ask(page, 'Quiz me on fractions');
    const sent = (await calls()).pop();  // this reply's request, taken before anything else is sent
    check('a finished reply leaves "Done" on the notch for a moment', await page.eval(notch() + ' === "Done"'));
    await page.type('#input', 'Another one, please');
    await page.enter();
    check('the next message starts with a clean notch, not the old "Done"',
      await page.waitFor(notch() + ' !== "Done"', 1200).then(() => true, () => false));
    await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 20000);
    await sleep(250);
    check('its replies carry the same face, drawn a little lighter', await page.eval(
      '(() => { const holder = document.createElement("div"); holder.innerHTML = AetherIcons.svg("rocket", true);' +  // the page's own way of drawing it small
      ' const mark = document.querySelector("#thread .avatar.mark svg").innerHTML;' +
      ' return mark === holder.firstChild.innerHTML && mark !== ' + JSON.stringify(marks[0]) + '; })()'));
    const buddyText = builtOnLightning('Study buddy', 'Help me revise. Ask one question at a time.');
    check('the bot builds on Lightning: Lightning\'s way of working comes first, then its own words; its model is used',
      sent.model === 'claude-sonnet-5-5' && sent.system.startsWith(buddyText + '\n\n') &&
      sent.system.endsWith('The list right now is empty.'), sent.system.slice(0, 300));
    check('then come the proactive rules, and last the to-do rules',
      sent.system.startsWith(buddyText + '\n\nBe proactive:') && sent.system.includes('\n\nTo-do list:') &&
      sent.system.indexOf('\n\nBe proactive:') < sent.system.indexOf('\n\nTo-do list:') && sent.system.includes('<next>'), sent.system.slice(0, 300));
    check('the header shows the bot and its model', await page.eval(
      textOf('#head-sub') + ' === "Study buddy · Sonnet 5.5" && ' + $('#model-select') + '.value === "claude-sonnet-5-5"'));
    await page.shot('10-bot-chat');

    // ---- a proactive bot: buttons under its newest reply for what to do next
    const buddyChat = (await get('/api/chats')).chats.find((c) => c.title === 'Quiz me on fractions');
    check('the chat takes its name from the first words typed', !!buddyChat);
    const buddy = buddyChat ? buddyChat.id : '';
    const savedNext = async () => ((await get('/api/chats/' + buddy)).messages.filter((m) => m.role === 'assistant').pop() || {}).next;
    check('replies that wrote no <next> block have no buttons, and the saved chat has no lines for them',
      await page.eval(count('#thread .next-row') + ' === 0 && ' + count('#thread .next-btn') + ' === 0') &&
      (await get('/api/chats/' + buddy)).messages.every((m) => !('next' in m)));
    await ask(page, '[next] show me how');
    await page.waitFor(count('#thread .next-btn') + ' === 3', 4000);
    check('a reply that ends with a <next> block offers its lines as buttons under the newest reply', await page.eval(
      nextWords + '.join("|") === "Show me an example|Make it harder|Explain it simply"'), await page.eval(nextWords));
    check('the block itself is never part of the reply text', await page.eval(
      '(() => { const text = ' + lastReply + '.querySelector(".md").textContent;' +
      ' return text.includes("Here is an answer.") && !text.includes("next>") && !text.includes("Make it harder"); })()'));
    check('the buttons sit under Copy and Regenerate, in a labelled group of real buttons', await page.eval(
      '(() => { const row = ' + lastReply + '.querySelector(".next-row");' +
      ' return !!row && row.previousElementSibling.classList.contains("msg-foot") && row.getAttribute("role") === "group" &&' +
      ' row.getAttribute("aria-label") === "Ways to go on" && row.children.length === 3 &&' +
      ' [...row.children].every((b) => b.tagName === "BUTTON" && b.type === "button" && !!b.querySelector("svg")); })()'));
    check('the saved chat keeps the same three lines',
      ((await savedNext()) || []).join('|') === 'Show me an example|Make it harder|Explain it simply');
    await page.layout('next-step buttons');
    await page.shot('10b-next-steps');

    // A button sends its own words as the next message. The box, and the picture waiting in it, stay as they are.
    await page.type('#input', 'a half-written thought');
    await attach(image);
    await page.waitFor($('#chips .chip') + ' && !' + $('#chips .chip.busy'));
    await page.eval($('#thread .next-row .next-btn:nth-child(2)') + '.focus()');  // a real click gives the button the keyboard
    await page.click('#thread .next-row .next-btn:nth-child(2)');
    await settle(page);
    const pressed = (await calls()).pop();
    check('the words of the button went out as the message, without the waiting picture',
      pressed.text === 'Make it harder' && pressed.images === 0, pressed);
    check('the half-written text and the picture are still in the box, and the keyboard is back there', await page.eval(
      $('#input') + '.value === "a half-written thought" && ' + count('#chips .chip') + ' === 1 && document.activeElement === ' + $('#input')));
    check('the chat shows the button\'s words as the person\'s message, with no picture on it', await page.eval(
      '(() => { const mine = [...document.querySelectorAll("#thread .msg.user")].pop();' +
      ' return mine.textContent.includes("Make it harder") && !mine.querySelector(".att-row"); })()'));
    check('only the newest reply has buttons: the old ones are gone, and the new reply wrote none', await page.eval(
      count('#thread .next-btn') + ' === 0 && ' + lastReply + '.textContent.includes("You said: Make it harder")'));
    await page.click('#chips .chip button');
    await page.type('#input', '');

    // A reply that is stopped keeps no buttons, even when its <next> block had been written already.
    await page.type('#input', '[next-long] go on');
    await page.enter();
    await page.waitFor(lastReply + '.textContent.includes("Part 05")');
    check('while a reply is being written there are no buttons', await page.eval(count('#thread .next-btn') + ' === 0'));
    await page.click('#btn-send');
    await page.waitFor(lastReply + '.querySelector(".tag.stopped")');
    await sleep(300);
    check('a stopped reply offers no buttons, and none are saved',
      await page.eval(count('#thread .next-btn') + ' === 0') && (await savedNext()) === undefined);

    // The same when the reply fails after its block was written.
    await ask(page, '[next-midstream] go');
    check('a reply that fails after writing its block shows the error and offers no buttons', await page.eval(
      '!!' + lastReply + '.querySelector(".error-box") && ' + count('#thread .next-btn') + ' === 0') && (await savedNext()) === undefined);

    // Regenerate starts the reply over: the old buttons go at once, and only what the new reply wrote comes back.
    await ask(page, '[next-once] try me');
    await page.waitFor(count('#thread .next-btn') + ' === 3', 4000);
    await page.eval('[...document.querySelectorAll("#thread .act")].find(b => b.textContent === "Regenerate").click()');
    check('Regenerate takes the old buttons away at once', await page.eval(count('#thread .next-btn') + ' === 0'));
    await settle(page);
    check('and the new reply, written without a block, has none', await page.eval(
      lastReply + '.textContent.includes("Second try, no buttons.") && ' + count('#thread .next-btn') + ' === 0') &&
      (await savedNext()) === undefined);

    // A reply that is nothing but buttons is not "empty".
    await ask(page, '[next-only] go');
    await page.waitFor(count('#thread .next-btn') + ' === 1', 4000);
    check('a reply that is only buttons shows them, with no "sent no text" note', await page.eval(
      nextWords + '.join("|") === "Only button" && !' + lastReply + '.querySelector(".reply-note") && !' + lastReply + '.querySelector(".md")'),
    await page.eval(lastReply + '.textContent'));

    // To-do list and buttons in one reply: both show, and neither block is in the text.
    await ask(page, '[todos-next] plan a board game');
    await page.waitFor(count('#thread .next-btn') + ' === 2', 4000);
    check('a reply that updates the to-do list and offers buttons shows both, and neither block is in the text', await page.eval(
      nextWords + '.join("|") === "Start with the board|Pick the colour first" && ' +
      lastReply + '.querySelector(".todo-line").textContent === "Updated the to-do list · 1 of 3 done" && ' +
      '(() => { const text = ' + lastReply + '.querySelector(".md").textContent;' +
      ' return text.includes("Here is the plan.") && !text.includes("<todos>") && !text.includes("next>"); })()'),
    await page.eval(lastReply + '.textContent'));

    // At most four buttons, tidied; words that look like HTML stay words; long ones wrap instead of being cut off.
    await ask(page, '[next-many] go');
    await page.waitFor(count('#thread .next-btn') + ' === 4', 4000);
    check('no more than four buttons, tidied: bullets, numbers and quotes off, repeats once', await page.eval(
      nextWords + '.join("|") === "One|Two|Three|Four"'), await page.eval(nextWords));
    await ask(page, '[next-html] go');
    await page.waitFor(count('#thread .next-btn') + ' === 2', 4000);
    check('buttons whose words look like HTML stay plain text', await page.eval(
      '(() => { const spans = [...document.querySelectorAll("#thread .next-btn span")];' +
      ' return spans.map((s) => s.textContent).join("|") === ' + JSON.stringify(HTML_WORDS) + ' && spans.every((s) => s.children.length === 0) &&' +
      ' !document.querySelector("#thread .next-btn img, #thread .next-btn b") && window.__injected !== true; })()'), await page.eval(nextWords));
    await ask(page, '[next-wide] go');
    await page.waitFor(count('#thread .next-btn') + ' === 4', 4000);
    await page.size(420, 800);
    await sleep(700);
    await page.eval($('#thread') + '.scrollTop = ' + $('#thread') + '.scrollHeight');
    await sleep(300);
    const wide = await page.eval(`(() => {
      const thread = document.querySelector('#thread').getBoundingClientRect();
      const buttons = [...document.querySelectorAll('#thread .next-btn')].map((b) => {
        const box = b.getBoundingClientRect();
        return { left: Math.round(box.left), right: Math.round(box.right), height: Math.round(box.height), chars: b.querySelector('span').textContent.length };
      });
      return { thread: [Math.round(thread.left), Math.round(thread.right)], buttons };
    })()`);
    check('long buttons are cut at a word inside 80 characters, and a short one stays short', wide.buttons.map((b) => b.chars).join() === '76,75,9,74', wide);
    check('on a 420 px window every button stays inside the chat, and the long ones wrap instead of being cut off',
      wide.buttons.length === 4 && wide.buttons.every((b) => b.left >= wide.thread[0] && b.right <= wide.thread[1]) &&
      [0, 1, 3].every((i) => wide.buttons[i].height >= wide.buttons[2].height + 14), wide);
    await page.layout('next-step buttons, 420 wide');
    await page.shot('10c-next-steps-narrow');
    await page.size(1280, 820);
    await sleep(600);

    // The page looks at a reply's buttons again before showing them, because a chat file can be edited by hand or
    // come from another version. Each case below rewrites the newest reply in the saved chat, opens the chat
    // again, and looks at what the page makes of it. The file is put back at the end.
    const buddyFile = path.join(data, 'chats', buddy + '.json');
    const buddyOriginal = fs.readFileSync(buddyFile, 'utf8');
    const shownBefore = await page.eval(nextWords);
    const rewriteNewest = async (change) => {
      const doc = JSON.parse(buddyOriginal);
      change(doc.messages.filter((m) => m.role === 'assistant').pop());
      fs.writeFileSync(buddyFile, JSON.stringify(doc));
      await page.click('.chat-item[data-id="' + buddy + '"]');
      await sleep(500);
    };
    await rewriteNewest((m) => { m.next = ['Hand one', 'Hand two']; });
    check('a chat file edited by hand to list two lines shows two buttons (so the edits below do reach the page)',
      await page.eval(nextWords + '.join("|") === "Hand one|Hand two"'), await page.eval(nextWords));
    await rewriteNewest((m) => { m.next = ['Hand one', 'Hand two']; m.stopped = true; });
    check('a stopped reply shows no buttons, even when its file lists some', await page.eval(
      count('#thread .next-btn') + ' === 0 && !!' + lastReply + '.querySelector(".tag.stopped")'));
    await rewriteNewest((m) => { m.next = ['Hand one', 'Hand two']; m.error = 'The service is busy.'; m.errorKind = 'server'; });
    check('and neither does a failed reply', await page.eval(
      count('#thread .next-btn') + ' === 0 && !!' + lastReply + '.querySelector(".error-box")'));
    await rewriteNewest((m) => { m.next = 'Just words, not a list'; });
    check('and a file where <next> is not a list shows no buttons and breaks nothing', await page.eval(
      count('#thread .next-btn') + ' === 0 && ' + count('#thread .next-row') + ' === 0 && !!' + lastReply + '.querySelector(".md")'));
    await rewriteNewest((m) => {
      m.next = ['  One  ', 'Two\n\nthree', '', 5, null, { a: 1 }, 'x'.repeat(200), 'One', 'Four', 'Five', 'Six'];
    });
    check('and a long, untidy list is tidied again: one line each, no repeats, at most four, at most 80 characters',
      await page.eval(nextWords + '.join("|") === ' + JSON.stringify('One|Two three|' + 'x'.repeat(80) + '|Four')), await page.eval(nextWords));
    await page.size(420, 800);
    await sleep(700);
    const crowd = await page.eval(`(() => {
      const thread = document.querySelector('#thread').getBoundingClientRect();
      return [...document.querySelectorAll('#thread .next-btn')].map((b) => {
        const box = b.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(b.querySelector('span'));
        const words = range.getBoundingClientRect();
        return { chars: b.querySelector('span').textContent.length, inside: box.left >= thread.left && box.right <= thread.right,
                 over: Math.round(words.right - box.right), tall: Math.round(words.height) };
      });
    })()`);
    check('a word of 80 letters with no gaps breaks into lines inside its button on a 420 px window',
      crowd.length === 4 && crowd.every((b) => b.inside && b.over <= 0) && crowd[2].chars === 80 && crowd[2].tall > 30, crowd);
    await page.size(1280, 820);
    await sleep(600);
    fs.writeFileSync(buddyFile, buddyOriginal);
    await page.click('.chat-item[data-id="' + buddy + '"]');
    await sleep(500);
    check('with the chat file put back, the four buttons that were there before are back',
      await page.eval(nextWords + '.join("|") === ' + JSON.stringify(shownBefore.join('|'))) && shownBefore.length === 4, shownBefore);

    // With no key, a button does what the message box does: Settings open, and nothing is sent.
    await page.click('#btn-settings');
    await page.click('#tab-claude');
    await page.click('#key-forget');
    await page.waitFor('!' + $('#confirm') + '.hidden');
    await page.click('#confirm-ok');
    await page.waitFor(textOf('#key-msg') + ' === "The key was forgotten."');
    await page.escape();
    await page.waitFor($('#settings') + '.hidden');
    const askedBefore = (await calls()).length;
    const mineBefore = await page.eval(count('#thread .msg.user'));
    await page.eval(`(() => {
      window.__sent = 0;
      window.__realFetch = window.fetch;
      window.fetch = function (url, options) {
        if (String(url).endsWith('/messages') && options && options.method === 'POST') window.__sent++;
        return window.__realFetch.apply(this, arguments);
      };
      return true;
    })()`);
    await page.click('#thread .next-row .next-btn:nth-child(1)');
    await sleep(500);
    check('a button pressed with no key opens Settings, asks for the key, and sends nothing', await page.eval(
      '!' + $('#settings') + '.hidden && ' + textOf('#key-msg') + '.includes("Add your API key") && window.__sent === 0 && ' +
      count('#thread .msg.user') + ' === ' + mineBefore + ' && ' + count('#thread .next-btn') + ' === 4') &&
      (await calls()).length === askedBefore);
    await page.type('#key-input', 'sk-ant-test-ui-probe-0123456789abcdef');
    await page.click('#key-save');
    await page.waitFor(textOf('#key-msg') + ' === "Key saved on this PC."');
    await page.escape();
    await page.waitFor($('#settings') + '.hidden');
    await page.eval('(() => { window.fetch = window.__realFetch; return true; })()');

    // The switch in the editor: off, the rules stay home; on again, they go out again.
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('the editor opens on the bot\'s own switch: proactive', await page.eval($('#bot-proactive') + '.checked'));
    await page.click('#bot-proactive');
    await page.click('#bot-save');
    await page.waitFor($('#bot-editor') + '.hidden');
    check('switching it off is kept', (await get('/api/state')).bots[2].proactive === false);
    await ask(page, 'Quiz me again');
    const quiet = (await calls()).pop();
    // The bot's own text comes right after Lightning's part; the to-do rules come last, and nothing proactive sits between
    check('a bot that is not proactive sends no proactive rules, and keeps the rest of its text',
      quiet.system.startsWith(buddyText + '\n\n') && quiet.system.includes('\n\nTo-do list:') &&
      !quiet.system.includes('Be proactive:') && !quiet.system.includes('<next>'),
      quiet.system.startsWith(buddyText) ? 'after its text: ' + quiet.system.slice(buddyText.length, buddyText.length + 200)
        : quiet.system.slice(0, 200));
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('and the editor shows it off the next time', await page.eval('!' + $('#bot-proactive') + '.checked'));
    await page.click('#bot-proactive');
    await page.click('#bot-save');
    await page.waitFor($('#bot-editor') + '.hidden');
    check('switching it back on is kept', (await get('/api/state')).bots[2].proactive === true);

    // ---- Lightning's own instructions can be changed and put back
    await page.click('#bot-list .bot-btn:nth-child(1)');
    await page.waitFor($('.bot-btn.active') + '.dataset.name === "Lightning"');
    check('picking Lightning shows Lightning\'s chats', await page.eval(
      '[...document.querySelectorAll(".ci-title")].some(e => e.textContent.includes("launch plan")) && ![...document.querySelectorAll(".ci-title")].some(e => e.textContent === "Quiz me on fractions")'));
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('Lightning\'s instructions are shown and editable', await page.eval(
      $('#bot-instructions') + '.value.startsWith("You are Lightning") && ' + $('#bot-restore') + '.hidden && ' + $('#bot-delete') + '.hidden'));
    check('Lightning\'s editor has the bolt picked', await page.eval($('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "bolt"'));
    check('Lightning has no "Build on Lightning" switch, it is the base: always the builder, its role locked, and its line says these come with Aether', await page.eval(
      $('#bot-lightning-row') + '.hidden && ' + $('#bot-lightning-hint') + '.hidden && ' + $('#bot-role') + '.value === "builder" && ' + $('#bot-role') + '.disabled && ' +
      textOf('#bot-role-blurb') + ' === "Lightning is always the builder." && ' +
      textOf('#bot-instructions-hint') + ' === "These are the instructions that come with Aether. They get better when Aether does."'));
    check('but Lightning can be proactive: its "Be proactive" switch is there, and on', await page.eval(
      '!' + $('#bot-proactive-row') + '.hidden && ' + $('#bot-proactive') + '.checked') &&
      (await get('/api/state')).bots[0].proactive === true);
    await page.shot('11-edit-lightning');
    await page.type('#bot-instructions', 'Just be brief.');
    check('"Reset to default" appears once changed, and the line says the words are your own', await page.eval(
      '!' + $('#bot-restore') + '.hidden && ' + textOf('#bot-restore') + ' === "Reset to default" && ' +
      textOf('#bot-instructions-hint') + ' === "Your own words. Reset to default puts back the ones that come with Aether."'));
    await page.click('#bot-restore');
    check('and puts the original back', await page.eval(
      $('#bot-instructions') + '.value.startsWith("You are Lightning") && ' + $('#bot-restore') + '.hidden'));
    await page.click('#bot-save');
    await page.waitFor($('#bot-editor') + '.hidden');
    check('an unchanged original is stored as "built-in", and Lightning never builds on itself, and is the builder', await get('/api/state').then((s) =>
      s.bots[0].instructions === null && s.bots[0].lightning === false && s.bots[0].role === 'builder'));

    // ---- rename, search
    await page.eval($('#chat-title') + '.dispatchEvent(new MouseEvent("dblclick", {bubbles: true}))');
    await page.send('Input.insertText', { text: 'Launch plan v2' });
    await page.enter();
    await page.waitFor('[...document.querySelectorAll(".ci-title")].some(e => e.textContent === "Launch plan v2")');
    check('renaming updates the list and the header', await page.eval(textOf('#chat-title') + ' === "Launch plan v2"'));
    await page.type('#search', 'v2');
    check('search filters the chats', await page.eval(count('.chat-item') + ' === 1'));
    await page.type('#search', 'zzzz');
    check('search with no match says so', await page.eval(textOf('#chat-list') + ' === "No chats match."'));
    await page.shot('12-search-none');
    await page.type('#search', '');

    // ---- delete a bot: the confirm box sits on top and Escape closes only it
    await page.click('#bot-list .bot-btn:nth-child(3)');
    await page.waitFor($('.bot-btn.active') + '.dataset.name === "Study buddy"');
    await page.click('#panel-edit');
    check('the editor opens on the bot\'s own icon', await page.eval($('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "rocket"'));
    check('and on its own switch: still building on Lightning', await page.eval(
      $('#bot-lightning') + '.checked && !' + $('#bot-lightning-row') + '.hidden'));
    await page.click('#bot-lightning');
    await page.click('#bot-icons .icon-opt[data-icon="book"]');
    await page.click('#bot-save');
    await page.waitFor($('#bot-editor') + '.hidden');
    check('switching it off is kept', (await get('/api/state')).bots[2].lightning === false);
    await page.click('#panel-edit');
    check('and the editor shows it off the next time', await page.eval('!' + $('#bot-lightning') + '.checked'));
    await page.click('#bot-editor [data-close]');
    await page.waitFor($('#bot-editor') + '.hidden');
    check('a changed icon shows at once in the rail and the header, and is kept', await page.eval(
      $('#bot-list .bot-btn.active svg') + '.innerHTML === ' + $('#head-bot svg') + '.innerHTML && ' + $('#head-bot svg') + '.innerHTML !== ' + JSON.stringify(marks[0])) &&
      (await get('/api/state')).bots[2].icon === 'book');
    await page.click('#panel-edit');
    await page.click('#bot-delete');
    await page.waitFor('!' + $('#confirm') + '.hidden');
    check('delete asks first and counts its chats', await page.eval(
      textOf('#confirm-text') + ' === \'Delete the bot "Study buddy"? Its chat is removed from this PC too.\''));
    await page.shot('13-confirm-delete');
    await page.escape();
    check('Escape closes the confirm box, not the editor', await page.eval(
      $('#confirm') + '.hidden && !' + $('#bot-editor') + '.hidden'));
    await page.click('#bot-delete');
    await page.click('#confirm-ok');
    await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
    check('the bot and its chat are gone', (await get('/api/chats')).chats.every((c) => c.title !== 'Quiz me on fractions'));
    check('Lightning is back with its own look', await page.eval($('.bot-btn.active') + '.dataset.name === "Lightning" && !document.body.className.includes("theme-rose")'));

    await page.click('.chat-item');
    await page.waitFor('!' + $('#thread') + '.hidden');
    const before = await page.eval(count('.chat-item'));
    await page.click('.chat-item.active .ci-del');
    await page.click('#confirm-ok');
    await page.waitFor(count('.chat-item') + ' === ' + (before - 1));
    check('deleting the open chat empties the page', await page.eval($('#thread') + '.hidden'));

    // ---- Companions: twelve ready-made bots to start a new bot from, and a bot's own starter buttons on its clean page
    {
      // id, name, face, colour, builds on Lightning, proactive, first starter, characters in its instructions
      const COMPANIONS = [
        ['study-buddy', 'Study Buddy', 'book', 'blue', false, false, 'Quiz me on fractions', 598],
        ['story-maker', 'Story Maker', 'pencil', 'violet', false, false, 'Start a story about a dragon who is afraid of fire', 616],
        ['code-coach', 'Code Coach', 'code', 'aqua', true, true, 'Review this function for bugs:', 637],
        ['maths-helper', 'Maths Helper', 'maths', 'amber', false, false, 'Teach me long division', 559],
        ['language-partner', 'Language Partner', 'globe', 'green', false, false, 'Let us practise Spanish', 619],
        ['game-master', 'Game Master', 'game', 'rose', false, false, 'Start a space station adventure', 694],
        ['science-explorer', 'Science Explorer', 'flask', 'aqua', false, true, 'Why is the sky blue?', 628],
        ['idea-machine', 'Idea Machine', 'bulb', 'amber', false, true, 'Ten ideas for a weekend project', 453],
        ['music-coach', 'Music Coach', 'music', 'violet', false, false, 'Plan a 10 minute piano practice', 568],
        ['art-guide', 'Art Guide', 'palette', 'rose', false, false, 'How do I draw a dragon, step by step?', 567],
        ['goal-planner', 'Goal Planner', 'rocket', 'blue', false, true, 'Help me learn to skateboard in a month', 571],
        ['pet-pal', 'Pet Pal', 'paw', 'green', false, false, 'How do I teach my dog to sit?', 483],
      ];
      const STUDY_STARTERS = ['Quiz me on fractions', 'Help me revise for a science test', 'Explain photosynthesis, then test me',
        'Make flashcards from these notes:'];
      const GAME_STARTERS = ['Start a space station adventure', 'I want to be a detective in a spooky mansion', 'Run a fantasy quest for me',
        'Give me a quick puzzle room to escape from'];
      const USUAL_IDEAS = ['Say hello', 'Ask a question', 'Give me a task'];
      const COMPANION_HINT = 'Pick one to fill in the name, face, instructions and starter buttons. You can change anything afterwards.';
      const GAME_SAYS = 'Game Master: Runs a text adventure where your choices matter.';
      const ART_SAYS = 'Art Guide: Gives drawing ideas, step-by-step guides and colour tips.';
      const TOO_MANY = 'A bot can have 4 starter buttons at most.';

      // The editor's form as one string (the same order each time), what a companion fills in.
      const formNow = `(() => {
        const picked = (selector, key) => { const e = document.querySelector(selector); return e ? e.dataset[key] : null; };
        return JSON.stringify({
          name: document.querySelector('#bot-name').value,
          color: picked('#bot-colors .swatch[aria-checked="true"]', 'color'),
          icon: picked('#bot-icons .icon-opt[aria-checked="true"]', 'icon'),
          lightning: document.querySelector('#bot-lightning').checked,
          proactive: document.querySelector('#bot-proactive').checked,
          instructions: document.querySelector('#bot-instructions').value,
          starters: document.querySelector('#bot-starters').value,
        });
      })()`;
      const formOf = (name, color, icon, lightning, proactive, instructions, starters) =>
        JSON.stringify({ name, color, icon, lightning, proactive, instructions, starters });
      // The level card that is lit in the form ("ask:true"), which is how much the bot decides alone.
      const levelNow = () => page.eval('(() => { const on = document.querySelector("#bot-autonomy .autonomy-card.on"); ' +
        'return on ? on.dataset.level + ":" + on.getAttribute("aria-checked") : ""; })()');
      const pill = (id) => $('#bot-companion-list .companion[data-companion="' + id + '"]');
      // Text into a box the way typing leaves it (the page hears an "input" event).
      const fill = (selector, text) => page.eval('(() => { const e = ' + $(selector) + '; e.value = ' + JSON.stringify(text) +
        '; e.dispatchEvent(new Event("input", { bubbles: true })); })()');
      const quiet = () => page.eval(
        textOf('#bot-companion-hint') + ' === ' + JSON.stringify(COMPANION_HINT) + ' && ' + count('#bot-companion-list .companion.on') + ' === 0 && ' +
        $('#bot-companion-status') + '.hidden && ' + $('#bot-companion-undo') + '.hidden');
      const startersNow = () => page.eval(
        '[' + textOf('#bot-starters-count') + ', ' + $('#bot-starters-problem') + '.hidden, ' + $('#bot-starters-problem') + '.textContent, ' +
        $('#bot-starters') + '.getAttribute("aria-invalid")].join("|")');
      const roster = async () => (await get('/api/state')).bots;

      // ---- the editor of a new bot
      await page.waitFor($('#toast') + '.hidden', 12000);  // a notice stays 6 seconds, so wait longer than that
      await page.click('#new-bot');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await sleep(450); // the card finishes sliding in
      const want = JSON.stringify(COMPANIONS.map((row) => ({ id: row[0], name: row[1], color: row[3] })));
      check('a new bot\'s editor offers twelve companions, in order, each a button with its own face in its own colour and its own name', await page.eval(
        '(() => { const want = ' + want + '; const pills = [...document.querySelectorAll("#bot-companion-list .companion")];' +
        ' return !' + $('#bot-companions') + '.hidden && pills.length === 12 && pills.every((p, i) => p.tagName === "BUTTON" && p.type === "button" && ' +
        'p.dataset.companion === want[i].id && p.lastElementChild.textContent === want[i].name && ' +
        'p.querySelector(".avatar")?.className.includes("c-" + want[i].color) && p.getAttribute("aria-label")?.startsWith(want[i].name + ": ")) && ' +
        'new Set(pills.map((p) => p.querySelector(".avatar svg")?.innerHTML)).size === 12; })()'));
      check('the group is named, and the message line is a status for screen readers', await page.eval(
        $('#bot-companion-list') + '.getAttribute("role") === "group" && ' + $('#bot-companion-list') + '.getAttribute("aria-label") === "Companions" && ' +
        $('#bot-companion-status') + '.getAttribute("role") === "status"'));
      check('the section starts quiet: the usual line, nothing lit, no message and no Undo', await quiet());
      check('the box of starter buttons starts empty, and says "0 of 4"', await page.eval(
        $('#bot-starters') + '.value === "" && ' + textOf('#bot-starters-count') + ' === "0 of 4" && ' + $('#bot-starters-problem') + '.hidden'));

      // pointing at a companion (a real mouse move) or focusing it says what it is
      const centre = await page.eval('(() => { const r = ' + pill('game-master') + '.getBoundingClientRect();' +
        ' return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()');
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: centre[0], y: centre[1] });
      check('pointing at a companion says what it is', await page.eval(textOf('#bot-companion-hint') + ' === ' + JSON.stringify(GAME_SAYS)));
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
      check('and moving away puts the usual line back', await page.eval(textOf('#bot-companion-hint') + ' === ' + JSON.stringify(COMPANION_HINT)));
      await page.eval(pill('art-guide') + '.focus()');
      check('focusing one with the keyboard says the same', await page.eval(textOf('#bot-companion-hint') + ' === ' + JSON.stringify(ART_SAYS)));
      await page.eval(pill('art-guide') + '.blur()');
      check('and leaving it puts the usual line back', await page.eval(textOf('#bot-companion-hint') + ' === ' + JSON.stringify(COMPANION_HINT)));

      // The line over the pills takes two lines for the usual words and one for what a pill says. If the pills moved for that,
      // the pointer would be left under the gap below the pill and a press on its lower half would miss. These are real mouse
      // events: page.click() presses with the page's own click(), so it cannot see where the pointer is.
      const lay = () => page.eval('(() => { const l = document.querySelector("#bot-companion-list"); const h = document.querySelector("#bot-companion-hint");' +
        ' return JSON.stringify({ list: l.offsetTop, hint: h.offsetHeight, pills: [...l.children].map((p) => p.offsetTop) }); })()');
      const lowerHalf = async (id) => JSON.parse(await page.eval('(() => { const r = ' + pill(id) + '.getBoundingClientRect(); return JSON.stringify([r.left + r.width / 2, r.top + r.height * 0.85]); })()'));
      const still = await lay();
      let moved = '';
      for (const row of COMPANIONS) {
        const at = await lowerHalf(row[0]);
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] });
        if ((await lay()) !== still) moved += row[0] + ' ';
      }
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
      check('pointing at a companion, whichever of the twelve, never moves the pills', moved === '', moved);
      const gameAt = await lowerHalf('game-master');
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: gameAt[0], y: gameAt[1] });
      await page.mouse(gameAt[0], gameAt[1]);
      check('a real press on the lower half of a pill picks that companion', await page.eval(
        count('#bot-companion-list .companion.on') + ' === 1 && ' + pill('game-master') + '.classList.contains("on") && ' +
        $('#bot-name') + '.value.startsWith("Game Master")'), await page.eval($('#bot-name') + '.value'));
      await page.click('#bot-companion-undo');
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4 });
      // the room is enough for every sentence the line can say, in a wide window and in the narrowest one
      const heights = async () => JSON.parse(await page.eval('(() => { const h = document.querySelector("#bot-companion-hint"); const keep = h.textContent;' +
        ' const said = [keep, ...[...document.querySelectorAll("#bot-companion-list .companion")].map((p) => p.getAttribute("aria-label"))];' +
        ' const sizes = said.map((t) => { h.textContent = t; return h.offsetHeight; }); h.textContent = keep; return JSON.stringify(sizes); })()'));
      const wide = await heights();
      await page.size(420, 760);
      await sleep(400);
      const narrow = await heights();
      await page.size(1280, 820);
      await sleep(400);
      check('the line over the pills has room for all thirteen sentences it says, in a wide window and a narrow one',
        wide.length === 13 && narrow.length === 13 && new Set(wide).size === 1 && new Set(narrow).size === 1, JSON.stringify({ wide, narrow }));

      // a companion replaces the whole form, and Undo gives back exactly what was typed
      await page.type('#bot-name', 'Mine');
      await page.click('#bot-colors .swatch[data-color="amber"]');
      await page.click('#bot-icons .icon-opt[data-icon="bulb"]');
      // a new bot starts with "Build on Lightning" off and "Be proactive" on; Undo has to put both back after a companion changes them
      await fill('#bot-instructions', 'My own words.');
      await fill('#bot-starters', 'My first button');
      const mine = formOf('Mine', 'amber', 'bulb', false, true, 'My own words.', 'My first button');
      check('before a companion goes in, the form holds what was typed', (await page.eval(formNow)) === mine, await page.eval(formNow));
      check('and a new bot decides at the usual level, "Big stuff only"', (await levelNow()) === 'balanced:true', await levelNow());
      await page.click('#bot-companion-list .companion[data-companion="study-buddy"]');
      const study = JSON.parse(await page.eval(formNow));
      check('Study Buddy fills in the name, the blue book face, both switches (off) and the four starter buttons', JSON.stringify(Object.assign({}, study, { instructions: '' })) ===
        formOf('Study Buddy', 'blue', 'book', false, false, '', STUDY_STARTERS.join('\n')), study);
      check('and its instructions: nine lines, 598 characters, in its own words', study.instructions.startsWith('You are a friendly study buddy.') &&
        study.instructions.includes('Quiz me one question at a time.') && study.instructions.length === 598 && study.instructions.split('\n').length === 9, study.instructions.length);
      check('it is lit, and the page says what it did, with a way back', await page.eval(
        count('#bot-companion-list .companion.on') + ' === 1 && ' + pill('study-buddy') + '.classList.contains("on") && !' + $('#bot-companion-status') + '.hidden && ' +
        textOf('#bot-companion-said') + ' === "Filled in from Study Buddy." && !' + $('#bot-companion-undo') + '.hidden && ' + textOf('#bot-companion-undo') + ' === "Undo"'));
      check('the preview and the tiles follow: the book, in blue', await page.eval(
        $('#bot-preview .avatar') + '.className.includes("c-blue") && ' + $('#bot-preview .avatar svg') + '.innerHTML === ' +
        $('#bot-icons .icon-opt[data-icon="book"] svg') + '.innerHTML && ' + count('#bot-icons .icon-opt.on') + ' === 1 && ' + count('#bot-colors .swatch.on') + ' === 1'));
      check('the box counts its buttons: 4 of 4, and nothing is wrong', (await startersNow()) === '4 of 4|true||false');
      check('Study Buddy is a Tutor, and without Lightning the line above its words says they are its own', await page.eval(
        $('#bot-role') + '.value === "tutor" && !' + $('#bot-role') + '.disabled && ' +
        textOf('#bot-instructions-hint') + ' === "Your own words. Reset to default puts back the default for the Tutor role."'));
      check('Study Buddy waits for you, so its level is "Ask often", lit and spoken as the checked button', (await levelNow()) === 'ask:true', await levelNow());
      await page.layout('new bot editor, a companion chosen');
      await page.shot('companions-editor');
      await page.eval($('#bot-starters') + '.scrollIntoView({ block: "center" })');
      await page.shot('companions-starters');
      await page.eval($('#bot-editor .modal-card') + '.scrollTop = 0');

      await page.click('#bot-companion-undo');
      check('Undo gives back what was typed, switches and all', (await page.eval(formNow)) === mine, await page.eval(formNow));
      check('and says so, with nothing lit and no more Undo', await page.eval(
        textOf('#bot-companion-said') + ' === "Back to what you had." && ' + count('#bot-companion-list .companion.on') + ' === 0 && ' + $('#bot-companion-undo') + '.hidden'));
      check('and the level it had before, "Big stuff only"', (await levelNow()) === 'balanced:true', await levelNow());
      check('the counter and the preview went back too: 1 of 4, the bulb, in amber', (await startersNow()) === '1 of 4|true||false' && await page.eval(
        $('#bot-preview .avatar') + '.className.includes("c-amber") && ' + $('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "bulb"'));

      // two companions in a row, then back one step at a time
      await page.click('#bot-companion-list .companion[data-companion="story-maker"]');
      check('Story Maker tells a scene at a time, so it asks often too', (await levelNow()) === 'ask:true', await levelNow());
      await page.click('#bot-companion-list .companion[data-companion="code-coach"]');
      check('Code Coach plans and explains, so a second companion puts the usual level back', (await levelNow()) === 'balanced:true', await levelNow());
      const coach = JSON.parse(await page.eval(formNow));
      check('a second companion replaces the first: Code Coach builds on Lightning and is proactive, in aqua, with the code face', coach.name === 'Code Coach' &&
        coach.color === 'aqua' && coach.icon === 'code' && coach.lightning === true && coach.proactive === true && coach.instructions.length === 637 &&
        coach.starters.split('\n')[0] === 'Review this function for bugs:' && await page.eval(
        count('#bot-companion-list .companion.on') + ' === 1 && ' + pill('code-coach') + '.classList.contains("on") && ' +
        textOf('#bot-companion-said') + ' === "Filled in from Code Coach." && ' +
        textOf('#bot-instructions-hint') + '.startsWith("Added after Lightning") && ' + $('#bot-role') + '.value === "coder" && ' + $('#bot-role') + '.disabled'), coach);
      await page.click('#bot-companion-undo');
      const story = JSON.parse(await page.eval(formNow));
      check('Undo goes back one step, to Story Maker', story.name === 'Story Maker' && story.icon === 'pencil' && story.color === 'violet' &&
        story.lightning === false && await page.eval(
        textOf('#bot-companion-said') + ' === "Went back one step." && !' + $('#bot-companion-undo') + '.hidden && ' + count('#bot-companion-list .companion.on') + ' === 0'), story);
      check('and to its level, "Ask often"', (await levelNow()) === 'ask:true', await levelNow());
      await page.click('#bot-companion-undo');
      check('and once more, to what was typed, with no more Undo', (await page.eval(formNow)) === mine && await page.eval(
        textOf('#bot-companion-said') + ' === "Back to what you had." && ' + $('#bot-companion-undo') + '.hidden'));

      // the keyboard: focus a companion and press Enter
      await page.eval(pill('art-guide') + '.focus()');
      await page.enter();
      const art = JSON.parse(await page.eval(formNow));
      check('a companion can be chosen with the keyboard: focus Art Guide and press Enter', art.name === 'Art Guide' && art.icon === 'palette' &&
        art.color === 'rose' && art.instructions.length === 567 && await page.eval($('#bot-editor') + '.hidden === false'), art);
      await page.eval(pill('art-guide') + '.blur()');
      await page.click('#bot-companion-undo');
      check('and Undo works after it', (await page.eval(formNow)) === mine);
      check('and Undo gave the role back too: a new bot is a Helper again, unlocked', await page.eval(
        $('#bot-role') + '.value === "helper" && !' + $('#bot-role') + '.disabled'));

      // Undo keeps the last 20 steps: after 22 companions, 20 Undos reach the second one, and then there is no more Undo
      for (let at = 0; at < 22; at++) await page.click('#bot-companion-list .companion[data-companion="' + COMPANIONS[at % 12][0] + '"]');
      let undone = 0;
      while (undone < 25 && await page.eval('!' + $('#bot-companion-undo') + '.hidden')) {
        await page.click('#bot-companion-undo');
        undone++;
      }
      const reached = JSON.parse(await page.eval(formNow));
      check('Undo goes back 20 steps and no further: after 22 companions, 20 Undos reach the second one, Story Maker', undone === 20 && reached.name === 'Story Maker', [undone, reached.name]);

      // the box of starter buttons: typed by hand, counted, and every problem named before anything is sent
      await page.type('#bot-starters', 'Quiz me on space');
      await page.enter();
      await page.send('Input.insertText', { text: 'Explain gravity' });
      check('typing in the box by hand, with a line break, counts two buttons', (await page.eval($('#bot-starters') + '.value')) === 'Quiz me on space\nExplain gravity' &&
        (await startersNow()) === '2 of 4|true||false');
      await fill('#bot-starters', 'a\n\n   \nA\n...\nb');
      check('empty lines, lines with no words and repeats are not counted: a, A and ... leave just a and b', (await startersNow()) === '2 of 4|true||false');
      await fill('#bot-starters', 'y'.repeat(80));
      check('a line of exactly 80 characters is fine', (await startersNow()) === '1 of 4|true||false');
      await fill('#bot-starters', 'Quiz me\n' + 'x'.repeat(81));
      check('a line of 81 characters is a problem, named by its line, and the box is marked', (await startersNow()) ===
        '1 of 4|false|Line 2 has 81 characters. A starter button can have 80 at most.|true');
      await fill('#bot-starters', 'a\nb\nc\nd\ne');
      check('a fifth button is a problem the page names, and the box is marked', (await startersNow()) === '4 of 4|false|' + TOO_MANY + '|true');
      // a click from the probe does not move focus, so put it somewhere else first: the page itself must bring it back to the box
      await page.eval($('#bot-name') + '.focus()');
      check('the cursor is in the name box before Create bot is pressed', await page.eval('document.activeElement.id === "bot-name"'));
      await page.click('#bot-save');
      check('Create bot is blocked by it: the editor stays open, says why, and puts the cursor in the box', await page.eval(
        '!' + $('#bot-editor') + '.hidden && ' + textOf('#bot-msg') + ' === ' + JSON.stringify(TOO_MANY) + ' && document.activeElement.id === "bot-starters"') &&
        (await roster()).length === 2);
      await page.click('#bot-companion-list .companion[data-companion="game-master"]');
      check('a companion puts the box right: the problem line goes, and the note says 4 of 4', (await startersNow()) === '4 of 4|true||false' &&
        (await page.eval(textOf('#bot-msg') + '.trim()')) === '');

      // saving a bot made from a companion: the engine keeps it as the form showed it
      await page.click('#bot-save');
      await page.waitFor(count('#bot-list .bot-btn') + ' === 3');
      await settleIntro(page);
      const master = (await roster()).find((b) => b.name === 'Game Master');
      check('Game Master is saved as the form showed it: the game face, rose, both switches off, four starters and all 694 characters', !!master &&
        master.icon === 'game' && master.color === 'rose' && master.lightning === false && master.proactive === false &&
        JSON.stringify(master.starters) === JSON.stringify(GAME_STARTERS) && master.instructions.length === 694 &&
        master.instructions.startsWith('You are a game master running a text adventure for me. I am the hero.'), master);

      // every companion, as the page makes it, is accepted by the engine and kept exactly
      const made = await page.eval(`(async () => {
        const headers = { 'Content-Type': 'application/json', 'X-Aether-Token': document.querySelector('meta[name=aether-token]').content };
        const names = [...document.querySelectorAll('#bot-list .bot-btn')].map((b) => b.dataset.name);
        const out = [];
        for (const preset of AetherCompanions.PRESETS) {
          const fields = AetherCompanions.fieldsOf(preset, names);
          const reply = await fetch('/api/bots', { method: 'POST', headers, body: JSON.stringify(Object.assign({ model: 'claude-sonnet-5-5' }, fields)) });
          const bot = await reply.json();
          out.push({ ok: reply.ok, bot });
          names.push(fields.name);
        }
        return out;
      })()`);
      check('the engine accepts all twelve companions as they are', made.length === 12 && made.every((m) => m.ok), made.map((m) => m.ok || m.bot.error));
      const odd = COMPANIONS.filter((row, at) => {
        const bot = made[at] && made[at].bot;
        const name = row[0] === 'game-master' ? 'Game Master 2' : row[1]; // the first Game Master is taken
        return !(bot && bot.name === name && bot.icon === row[2] && bot.color === row[3] && bot.lightning === row[4] && bot.proactive === row[5] &&
          bot.starters.length === 4 && bot.starters[0] === row[6] && bot.instructions.length === row[7]);
      }).map((row) => row[0]);
      check('and keeps each one exactly: face, colour, both switches, four starters and every character of its instructions; a taken name gets a number', odd.length === 0, odd);
      check('every companion has four starter buttons, none longer than 80 characters and none with spaces round it', made.every((m) => m.bot.starters.length === 4 &&
        m.bot.starters.every((s) => [...s].length <= 80 && s === s.trim())));
      check('the twelve are saved with the others, fifteen bots in all', (await roster()).length === 15);
      for (const item of made) await post('/api/bots/' + item.bot.id + '/delete', {});
      check('and they are deleted again, three bots left', (await roster()).length === 3);

      // the bot's clean page shows its own starter buttons
      await page.click('#new-chat');
      await page.waitFor('!' + $('#empty') + '.hidden');
      await sleep(700); // the cards finish their entrance
      check('the clean page of a bot with starter buttons shows exactly its own, in order, and none of the usual ideas', await page.eval(
        '(() => { const chips = [...document.querySelectorAll("#suggest .sug")]; return chips.length === 4 && chips.every((c) => c.classList.contains("sug-own") && ' +
        'c.tagName === "BUTTON" && c.type === "button" && !!c.querySelector(".sug-icon svg")) && ' +
        'chips.map((c) => c.querySelector(".sug-text").textContent).join("|") === ' + JSON.stringify(GAME_STARTERS.join('|')) + ' && ' +
        $('#suggest') + '.dataset.count === "4" && ' + count('#suggest strong') + ' === 0; })()'));
      const spots = await page.eval('[...document.querySelectorAll("#suggest .sug")].map((c) => { const r = c.getBoundingClientRect();' +
        ' return [Math.round(r.left), Math.round(r.top), Math.round(r.width)]; })');
      check('four buttons sit in two rows of two, side by side and as wide as each other', spots.length === 4 && spots[0][1] === spots[1][1] &&
        spots[2][1] === spots[3][1] && spots[2][1] > spots[0][1] && spots[1][0] > spots[0][0] && spots[2][0] === spots[0][0] &&
        Math.abs(spots[0][2] - spots[1][2]) <= 1 && Math.abs(spots[2][2] - spots[3][2]) <= 1, spots);
      await page.layout('clean page, four starter buttons');
      await page.shot('starter-chips');
      const asked = (await calls()).length;
      // a real press puts the focus on the button first (page.click does not), so the page has to take it back from there
      await page.eval($('#suggest .sug:nth-child(1)') + '.focus()');
      await page.click('#suggest .sug:nth-child(1)');
      check('pressing one puts its words in the message box and the cursor there, and sends nothing yet', await page.eval(
        $('#input') + '.value === ' + JSON.stringify(GAME_STARTERS[0]) + ' && document.activeElement.id === "input" && ' + $('#input') + '.selectionStart === ' +
        GAME_STARTERS[0].length + ' && !' + $('#empty') + '.hidden') && (await calls()).length === asked);
      await page.enter();
      await settle(page);
      const first = (await calls()).pop();
      check('sending it sends those words, and the bot is told its instructions and none of its starter buttons', first.text === GAME_STARTERS[0] &&
        first.system.startsWith(master.instructions) && GAME_STARTERS.every((s) => !first.system.includes(s)), first.system.slice(0, 200));
      check('the switches took effect: no Lightning text first, and no rules for being proactive', !first.system.startsWith(LIGHTNING) && !first.system.includes('Be proactive:'));

      // changing the starter buttons of a bot that exists
      await page.click('#panel-edit');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      check('the editor of a bot that exists has no companions, and shows its own four starters', await page.eval(
        $('#bot-companions') + '.hidden && ' + $('#bot-starters') + '.value === ' + JSON.stringify(GAME_STARTERS.join('\n')) + ' && ' + textOf('#bot-starters-count') + ' === "4 of 4"'));
      await fill('#bot-starters', 'Quiz me on space\nReview this code:\nquiz   ME on SPACE\n\n...');
      check('a repeat in other letters and spacing, an empty line and a line with no words are left out: 2 of 4', (await startersNow()) === '2 of 4|true||false');
      await page.click('#bot-save');
      await page.waitFor($('#bot-editor') + '.hidden');
      check('saving keeps the two, in order, cleaned', JSON.stringify((await roster()).find((b) => b.name === 'Game Master').starters) ===
        JSON.stringify(['Quiz me on space', 'Review this code:']));
      await page.click('#new-chat');
      await page.waitFor('!' + $('#empty') + '.hidden');
      await sleep(700);
      check('and the clean page shows just those two, in order', await page.eval(
        '(() => { const chips = [...document.querySelectorAll("#suggest .sug")]; return chips.length === 2 && chips.every((c) => c.classList.contains("sug-own")) && ' +
        'chips.map((c) => c.querySelector(".sug-text").textContent).join("|") === "Quiz me on space|Review this code:" && ' + $('#suggest') + '.dataset.count === "2"; })()'));
      const pair = await page.eval('[...document.querySelectorAll("#suggest .sug")].map((c) => { const r = c.getBoundingClientRect();' +
        ' return [Math.round(r.left), Math.round(r.top), Math.round(r.width)]; })');
      check('two buttons sit side by side, as wide as each other', pair.length === 2 && pair[0][1] === pair[1][1] && pair[1][0] > pair[0][0] &&
        Math.abs(pair[0][2] - pair[1][2]) <= 1, pair);
      await page.click('#suggest .sug:nth-child(2)');
      check('a starter that ends with a colon leaves a space after it, with the cursor at the end, ready to finish', await page.eval(
        $('#input') + '.value === "Review this code: " && ' + $('#input') + '.selectionStart === 18 && ' + $('#input') + '.selectionEnd === 18 && document.activeElement.id === "input"'));
      await fill('#input', '');
      await page.click('#panel-edit');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await fill('#bot-starters', '');
      check('an empty box counts "0 of 4" and says nothing is wrong', (await startersNow()) === '0 of 4|true||false');
      await page.click('#bot-save');
      await page.waitFor($('#bot-editor') + '.hidden');
      check('emptied, the bot keeps none', (await roster()).find((b) => b.name === 'Game Master').starters.length === 0);
      check('and its clean page is back to the usual ideas, none of them its own', await page.eval(
        '(() => { const cards = [...document.querySelectorAll("#suggest .sug")]; return cards.length === 3 && cards.every((c) => !c.classList.contains("sug-own")) && ' +
        'cards.map((c) => c.querySelector("strong").textContent).join("|") === ' + JSON.stringify(USUAL_IDEAS.join('|')) + '; })()'));

      // the next new bot: a companion's name is made free, and the section starts quiet again
      await page.click('#new-bot');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      check('a new editor starts quiet again, with no message left from the last one', await quiet() && !(await page.eval($('#bot-companions') + '.hidden')) &&
        (await page.eval($('#bot-starters') + '.value')) === '');
      await page.click('#bot-companion-list .companion[data-companion="game-master"]');
      check('a companion whose name is taken gets the next free number: Game Master 2', (await page.eval($('#bot-name') + '.value')) === 'Game Master 2');
      await page.click('#bot-companion-list .companion[data-companion="pet-pal"]');
      check('a companion whose name is free keeps it: Pet Pal', (await page.eval($('#bot-name') + '.value')) === 'Pet Pal');
      await page.click('#bot-editor [data-close]');
      await page.waitFor($('#bot-editor') + '.hidden');
      check('closing the editor without saving makes no bot', (await roster()).length === 3);

      // a phone-sized window: the companions wrap, and nothing sticks out sideways
      await page.size(420, 760);
      await page.click('#new-bot');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await sleep(450);
      check('an editor opened after a companion was left unsaved starts clean: no name, no starter buttons, the Helper default in the box and the Helper role', await page.eval(
        $('#bot-name') + '.value === "" && ' + $('#bot-instructions') + '.value === ' + JSON.stringify(helperWords) + ' && ' + $('#bot-role') + '.value === "helper" && ' +
        $('#bot-starters') + '.value === "" && ' +
        textOf('#bot-starters-count') + ' === "0 of 4" && ' + $('#bot-starters-problem') + '.hidden'));
      const rows = await page.eval('(() => { const card = document.querySelector("#bot-editor .modal-card").getBoundingClientRect();' +
        ' const pills = [...document.querySelectorAll("#bot-companion-list .companion")].map((p) => p.getBoundingClientRect());' +
        ' return { rows: new Set(pills.map((r) => Math.round(r.top))).size, inside: pills.every((r) => r.left >= card.left - 1 && r.right <= card.right + 1), ' +
        'wide: Math.max(...pills.map((r) => r.width)) }; })()');
      check('on a phone the twelve companions wrap into rows and stay inside the card', rows.rows >= 4 && rows.inside && rows.wide < 360, rows);
      await page.layout('new bot editor, phone, companions');
      await page.shot('companions-phone');
      await page.click('#bot-editor [data-close]');
      await page.waitFor($('#bot-editor') + '.hidden');
      await page.size(1280, 820);

      // Game Master goes: its two chats with it, and the roster is back to two bots
      await page.click('#panel-edit');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await page.click('#bot-delete');
      await page.click('#confirm-ok');
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      check('Game Master and its chats are gone, and only Lightning and Claude are left', (await roster()).length === 2 &&
        (await get('/api/chats')).chats.every((c) => c.title !== GAME_STARTERS[0]));
      await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 20000);
      await page.click('#new-chat');
      await page.waitFor('!' + $('#empty') + '.hidden');
    }


    // ---- Memory: the notes a bot keeps are listed in its editor, where a person can add, change and delete them
    {
      const NEW_LINE = 'A new bot has no notes yet. Create it first, then you can add notes here.';
      const EMPTY_LINE = 'Add one below, or ask the bot to remember something in a chat.';
      const FULL_LINE = 'The notes are full (30 of 30). Delete one first.';
      const REPEAT_LINE = 'That note is already there.';
      const MOVED_LINE = 'That note changed while you were changing it. Your words are still in the box: save them to replace it, or cancel.';
      const GONE_LINE = 'That note was removed while you were changing it. Your words are in the box for a new note.';
      const STALE_LINE = 'The notes changed since you looked at them, so nothing was changed. Here they are as they are now.';
      const WAITING_NEW = 'You typed a note but did not add it. Press Add note, or clear the box.';
      const COMBINED = 'Draft idea Brand new words'; // what was already in the box for a new note, then the words of a note that vanished
      const notesOf = async (id) => (await get('/api/bots/' + id + '/notes')).notes;
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      // What the editor shows: the words on each card, in order.
      const cards = () => page.eval('[...document.querySelectorAll("#bot-notes .bot-note .note-text")].map((p) => p.textContent)');
      const numbers = () => page.eval('[...document.querySelectorAll("#bot-notes .note-no")].map((n) => n.textContent).join()');
      const card = (at, what) => '#bot-notes .bot-note[data-at="' + at + '"] [data-do="' + what + '"]';
      const openEditor = async (opener) => {
        await page.click(opener || '#panel-edit');
        await page.waitFor('!' + $('#bot-editor') + '.hidden');
        await sleep(450); // the card finishes sliding in
      };
      const closeEditor = async () => {
        await page.click('#bot-editor [data-close]');
        await page.waitFor($('#bot-editor') + '.hidden');
      };
      const onIt = (selector) => 'document.activeElement === ' + $(selector);
      const showMemory = () => page.eval($('#bot-memory') + '.scrollIntoView({ block: "start" })');
      const askConfirm = () => page.waitFor('!' + $('#confirm') + '.hidden');

      // ---- a new bot has no notes to show yet
      await page.waitFor($('#toast') + '.hidden', 12000);  // a notice stays 6 seconds, so wait longer than that
      await page.click('#new-bot');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await sleep(450);
      check('a new bot\'s editor has a Memory part, which says notes come after the bot is made: no box to add one and no Forget all', await page.eval(
        '!' + $('#bot-memory') + '.hidden && ' + textOf('#bot-memory-title') + ' === "Memory" && ' +
        $('#bot-memory') + '.getAttribute("aria-labelledby") === "bot-memory-title" && ' +
        $('#bot-memory-status') + '.getAttribute("role") === "status" && ' + $('#bot-memory-status') + '.getAttribute("aria-live") === "polite" && ' +
        '!' + $('#bot-memory-empty') + '.hidden && ' + textOf('#bot-memory-empty') + ' === ' + JSON.stringify(NEW_LINE) + ' && ' +
        $('#bot-note-add') + '.hidden && ' + $('#bot-forget') + '.hidden && ' + textOf('#bot-memory-count') + ' === "" && ' +
        count('#bot-notes .bot-note') + ' === 0'));
      await page.type('#bot-name', 'Memory pal');
      await page.click('#bot-save');
      await page.waitFor($('#bot-editor') + '.hidden');
      await settleIntro(page);
      const pal = (await get('/api/state')).bots.find((b) => b.name === 'Memory pal');
      check('the bot is made, and it has no notes', !!pal && same(await notesOf(pal.id), []), pal);

      // ---- a bot with no notes
      await openEditor();
      check('a bot with no notes says so beside the heading and in one plain line, and offers the box for a new note, with no Forget all', await page.eval(
        '/reads them before every chat/.test(' + textOf('#bot-memory-hint') + ') && ' +
        textOf('#bot-memory-count') + ' === "No notes yet" && !' + $('#bot-memory-empty') + '.hidden && ' +
        textOf('#bot-memory-empty') + ' === ' + JSON.stringify(EMPTY_LINE) + ' && !' + $('#bot-note-add') + '.hidden && ' +
        $('#bot-forget') + '.hidden && ' + count('#bot-notes .bot-note') + ' === 0'));
      check('the box for a new note has its label, starts empty at 0 / 200, and Add note is off', await page.eval(
        textOf('label[for="bot-note-new"]') + ' === "Add a note" && ' + $('#bot-note-new') + '.value === "" && ' +
        textOf('#bot-note-counter') + ' === "0 / 200" && ' + $('#bot-note-add-btn') + '.disabled && ' + $('#bot-note-problem') + '.hidden && ' +
        $('#bot-note-new') + '.getAttribute("aria-invalid") === "false"'));

      const colour = (selector) => page.eval('getComputedStyle(' + $(selector) + ').color');
      const edge = (selector) => page.eval('getComputedStyle(' + $(selector) + ').borderTopColor');
      const calmCounter = await colour('#bot-note-counter');
      const calmEdge = await edge('#bot-note-new');

      // ---- the first note, typed with extra spaces and a line break
      await page.type('#bot-note-new', '  Likes   short\nanswers  ');
      check('the counter counts a note the way the engine keeps it, with spaces and the line break squeezed (19 / 200), and Add note turns on', await page.eval(
        textOf('#bot-note-counter') + ' === "19 / 200" && !' + $('#bot-note-counter') + '.classList.contains("over") && !' +
        $('#bot-note-add-btn') + '.disabled && ' + $('#bot-note-problem') + '.hidden'));
      await page.enter();
      await page.waitFor(count('#bot-notes .bot-note') + ' === 1');
      check('Enter adds the note, tidied: one card in a numbered list, number 1, its words, and Edit and Delete named for it', await page.eval(
        '(() => { const row = document.querySelector("#bot-notes .bot-note"); return row.tagName === "LI" && row.parentElement.tagName === "OL" && getComputedStyle(row.parentElement).listStyleType === "none" && ' +
        'row.querySelector(".note-no").textContent === "1" && row.querySelector(".note-text").textContent === "Likes short answers" && ' +
        'row.querySelector("[data-do=edit]").getAttribute("aria-label") === "Edit note 1" && ' +
        'row.querySelector("[data-do=delete]").getAttribute("aria-label") === "Delete note 1"; })()'));
      check('the box is emptied and keeps the focus for the next note, its counter is back to 0 / 200 with Add note off, and the line says "Note added."', await page.eval(
        $('#bot-note-new') + '.value === "" && ' + onIt('#bot-note-new') + ' && ' + textOf('#bot-note-counter') + ' === "0 / 200" && ' +
        $('#bot-note-add-btn') + '.disabled && ' + textOf('#bot-memory-status') + ' === "Note added." && ' +
        $('#bot-memory-status') + '.classList.contains("ok")'));
      check('the count says "1 of 30 notes", Forget all shows, the empty line goes, and the engine has the same one note', await page.eval(
        textOf('#bot-memory-count') + ' === "1 of 30 notes" && !' + $('#bot-forget') + '.hidden && !' + $('#bot-forget') + '.disabled && ' +
        $('#bot-memory-empty') + '.hidden') && same(await notesOf(pal.id), ['Likes short answers']));

      // ---- what is wrong with a note is said while it is typed, in the engine's own words
      await page.type('#bot-note-new', 'likes SHORT answers');
      check('a note that is already there is told at once, in red: Add note stays off, the words stay in the box, and the line about the last change is gone', await page.eval(
        textOf('#bot-memory-status') + ' === "" && !' + $('#bot-note-problem') + '.hidden && ' + textOf('#bot-note-problem') + ' === ' + JSON.stringify(REPEAT_LINE) + ' && ' +
        $('#bot-note-problem') + '.classList.contains("err") && ' + $('#bot-note-new') + '.getAttribute("aria-invalid") === "true" && ' +
        $('#bot-note-add-btn') + '.disabled && ' + $('#bot-note-new') + '.value === "likes SHORT answers"'));
      await sleep(300);
      check('a note with a problem has an edge on its box that a calm box does not', (await edge('#bot-note-new')) !== calmEdge);
      await page.enter();
      await sleep(250);
      check('Enter does nothing with it: one card, one note in the engine, the words are still there, and no try is told', same(await cards(), ['Likes short answers']) &&
        same(await notesOf(pal.id), ['Likes short answers']) && await page.eval($('#bot-note-new') + '.value === "likes SHORT answers" && ' + textOf('#bot-memory-status') + ' === ""'));
      await page.type('#bot-note-new', 'a'.repeat(201));
      check('a note of 201 characters is too long: the counter goes red and says 201 / 200, and the line gives the number', await page.eval(
        textOf('#bot-note-counter') + ' === "201 / 200" && ' + $('#bot-note-counter') + '.classList.contains("over") && ' +
        textOf('#bot-note-problem') + ' === "A note can have 200 characters at most. This one has 201." && ' + $('#bot-note-add-btn') + '.disabled'));
      await sleep(300);
      check('the counter changes colour when the note is too long', (await colour('#bot-note-counter')) !== calmCounter);
      await page.type('#bot-note-new', 'a'.repeat(200));
      check('one of exactly 200 is fine: the counter says 200 / 200 and Add note is on', await page.eval(
        textOf('#bot-note-counter') + ' === "200 / 200" && !' + $('#bot-note-counter') + '.classList.contains("over") && ' +
        $('#bot-note-problem') + '.hidden && !' + $('#bot-note-add-btn') + '.disabled'));
      await page.type('#bot-note-new', 'a'.repeat(1100));
      check('a box stops taking words at 1000 characters, as a safety stop, and the counter and the line still say what is wrong', await page.eval(
        $('#bot-note-new') + '.value.length === 1000 && ' + textOf('#bot-note-counter') + ' === "1000 / 200" && ' +
        textOf('#bot-note-problem') + ' === "A note can have 200 characters at most. This one has 1000." && ' + $('#bot-note-add-btn') + '.disabled'));
      await page.type('#bot-note-new', '!!!');
      check('marks with no words in them are told: "A note needs some words in it."', await page.eval(
        textOf('#bot-note-problem') + ' === "A note needs some words in it." && ' + $('#bot-note-add-btn') + '.disabled'));
      await page.escape();
      check('Escape in a box with words clears it and leaves the editor open', await page.eval(
        $('#bot-note-new') + '.value === "" && !' + $('#bot-editor') + '.hidden && ' + $('#bot-note-problem') + '.hidden && ' +
        textOf('#bot-note-counter') + ' === "0 / 200"'));
      await page.escape();
      check('another Escape, with nothing to clear, closes the editor', await page.eval($('#bot-editor') + '.hidden'));
      await openEditor();
      await page.type('#bot-note-new', 'Words left in the box');
      await closeEditor();
      // The first picture of an editor opened again is drawn at once from what this page knows, before the engine is asked.
      const firstPicture = await page.eval('(() => { ' + $('#panel-edit') + '.click(); return [...document.querySelectorAll("#bot-notes .bot-note .note-text")].map((p) => p.textContent); })()');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await sleep(450);
      check('the first picture of an editor opened again already has the notes as they are now, before the engine is asked again', same(firstPicture, ['Likes short answers']), firstPicture);
      check('an editor opened again starts clean: an empty box at 0 / 200 with Add note off, and the notes as the engine has them', await page.eval(
        $('#bot-note-new') + '.value === "" && ' + textOf('#bot-note-counter') + ' === "0 / 200" && ' + $('#bot-note-add-btn') + '.disabled && ' +
        $('#bot-note-problem') + '.hidden') && same(await cards(), ['Likes short answers']));
      // An Enter that only settles a word typed with an input method (isComposing) is not "add".
      await page.type('#bot-note-new', 'Still typing this');
      const composing = await page.eval(`(() => { const box = document.querySelector('#bot-note-new');
        const press = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true });
        box.dispatchEvent(press); return press.defaultPrevented; })()`);
      await sleep(250);
      check('an Enter that only settles a word typed with an input method adds nothing and is left alone', composing === false &&
        same(await cards(), ['Likes short answers']) && same(await notesOf(pal.id), ['Likes short answers']) &&
        await page.eval($('#bot-note-new') + '.value === "Still typing this"'));

      // ---- three more notes: Enter, a line break with Shift+Enter, and the button
      await page.type('#bot-note-new', 'Is learning fractions and loves pizza examples');
      await page.enter();
      await page.waitFor(count('#bot-notes .bot-note') + ' === 2');
      await page.type('#bot-note-new', 'Do not use big words');
      await page.enter();
      await page.waitFor(count('#bot-notes .bot-note') + ' === 3');
      await page.type('#bot-note-new', 'Wants ');
      const shiftEnter = (type) => page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 8, text: type === 'keyDown' ? '\r' : undefined });
      await shiftEnter('keyDown');
      await shiftEnter('keyUp');
      await page.send('Input.insertText', { text: 'examples' });
      check('Shift+Enter makes a new line in the box and adds nothing, and the counter still counts the engine\'s way (14 / 200)', await page.eval(
        $('#bot-note-new') + '.value === "Wants \\nexamples" && ' + textOf('#bot-note-counter') + ' === "14 / 200"') && (await cards()).length === 3);
      await page.eval($('#bot-note-add-btn') + '.focus()'); // the way the button is reached with the keyboard
      await page.click('#bot-note-add-btn');
      await page.waitFor(count('#bot-notes .bot-note') + ' === 4');
      const four = ['Likes short answers', 'Is learning fractions and loves pizza examples', 'Do not use big words', 'Wants examples'];
      check('the Add note button adds it as one line of words: four cards, "4 of 30 notes", the engine has the same four, and the box has the focus back', same(await cards(), four) &&
        same(await notesOf(pal.id), four) && (await page.eval(textOf('#bot-memory-count'))) === '4 of 30 notes' && (await numbers()) === '1,2,3,4' &&
        (await page.eval(onIt('#bot-note-new'))));
      check('Forget all and Delete are marked as the risky buttons: their colour is not the colour of Edit', await page.eval(
        '(() => { const c = (s) => getComputedStyle(document.querySelector(s)).color; const edit = c("#bot-notes [data-do=edit]"); ' +
        'return c("#bot-forget") !== edit && c("#bot-notes [data-do=delete]") !== edit; })()'));
      await showMemory();
      await page.shot('memory');

      // ---- changing a note
      await page.click(card(1, 'edit'));
      check('Edit turns that card into a box with its words, the cursor at the end, its number, its own counter (46 / 200), Save and Cancel', await page.eval(
        '(() => { const box = document.querySelector("#bot-note-edit"); return !!box && box.value === ' + JSON.stringify(four[1]) + ' && document.activeElement === box && ' +
        'box.selectionStart === box.value.length && box.closest(".bot-note").dataset.at === "1" && ' +
        'box.closest(".bot-note").querySelector(".note-no").textContent === "2" && ' +
        'document.querySelector("#bot-note-edit-counter").textContent === "46 / 200" && ' +
        '!!document.querySelector("#bot-notes [data-do=save]") && !!document.querySelector("#bot-notes [data-do=cancel]") && ' +
        'document.querySelector("label[for=bot-note-edit]").textContent === "Change note 2"; })()'));
      check('while one note is open the other cards wait: their Edit and Delete are off, and so is Forget all', await page.eval(
        count('#bot-notes .bot-note:not(.editing) button') + ' === 6 && [...document.querySelectorAll("#bot-notes .bot-note:not(.editing) button")].every((b) => b.disabled) && ' +
        $('#bot-forget') + '.disabled'));
      await page.type('#bot-note-edit', 'Is learning fractions');
      check('typing in it moves its own counter (21 / 200), and with nothing wrong its line stays away and the box is not marked', await page.eval(
        textOf('#bot-note-edit-counter') + ' === "21 / 200" && !' + $('#bot-notes [data-do="save"]') + '.disabled && ' + $('#bot-note-edit-problem') + '.hidden && ' +
        textOf('#bot-note-edit-problem') + ' === "" && ' + $('#bot-note-edit') + '.getAttribute("aria-invalid") === "false"'));
      await page.type('#bot-note-edit', 'b'.repeat(201));
      check('a note being changed tells too many characters the same way: 201 / 200 in red, the line with the number, and Save off', await page.eval(
        textOf('#bot-note-edit-counter') + ' === "201 / 200" && ' + $('#bot-note-edit-counter') + '.classList.contains("over") && ' +
        textOf('#bot-note-edit-problem') + ' === "A note can have 200 characters at most. This one has 201." && ' + $('#bot-notes [data-do="save"]') + '.disabled'));
      await page.type('#bot-note-edit', 'b'.repeat(1100));
      check('and the box of a note being changed stops at 1000 characters too', await page.eval($('#bot-note-edit') + '.value.length === 1000'));
      await page.type('#bot-note-edit', 'Is learning fractions');
      await page.click('#bot-notes [data-do="save"]');
      await page.waitFor('!' + $('#bot-note-edit'));
      const edited = ['Likes short answers', 'Is learning fractions', 'Do not use big words', 'Wants examples'];
      check('Save puts the new words in the same place, says "Note changed.", and gives the focus back to that card\'s Edit button', same(await cards(), edited) &&
        same(await notesOf(pal.id), edited) && await page.eval(
          textOf('#bot-memory-status') + ' === "Note changed." && document.activeElement === ' + $(card(1, 'edit')) + ' && ' +
          '[...document.querySelectorAll("#bot-notes button")].every((b) => !b.disabled)'));
      await page.click(card(2, 'edit'));
      await page.type('#bot-note-edit', 'Something else');
      await page.escape();
      check('Escape in a note\'s box cancels the change: the card has its old words, Edit has the focus, the editor is open, and nothing was sent', same(await cards(), edited) &&
        same(await notesOf(pal.id), edited) && await page.eval(
          '!' + $('#bot-note-edit') + ' && document.activeElement === ' + $(card(2, 'edit')) + ' && !' + $('#bot-editor') + '.hidden'));
      await page.click(card(2, 'edit'));
      await page.type('#bot-note-edit', 'LIKES short ANSWERS');
      check('a change into another note\'s words says "Another note already says that.", and Save is off', await page.eval(
        '!' + $('#bot-note-edit-problem') + '.hidden && ' + textOf('#bot-note-edit-problem') + ' === "Another note already says that." && ' +
        $('#bot-notes [data-do="save"]') + '.disabled && ' + $('#bot-note-edit') + '.getAttribute("aria-invalid") === "true"'));
      await page.enter();
      await sleep(250);
      check('Enter in the box of a note being changed does nothing with a problem: the box stays open with the same words, no try is told, and the engine has the same notes',
        same(await notesOf(pal.id), edited) && await page.eval($('#bot-note-edit') + '.value === "LIKES short ANSWERS" && ' + textOf('#bot-memory-status') + ' === ""'));
      await page.type('#bot-note-edit', 'Do not use big words');
      await page.enter();
      await page.waitFor('!' + $('#bot-note-edit'));
      check('Enter with the same words closes the box, changes nothing, and says nothing about it', same(await cards(), edited) && same(await notesOf(pal.id), edited) &&
        (await page.eval(textOf('#bot-memory-status'))) === '');

      // ---- a note that changes under the person (here the engine is changed by another request while the box is open)
      await page.click(card(3, 'edit'));
      await page.type('#bot-note-edit', 'Wants examples and jokes');
      const moved = await post('/api/bots/' + pal.id + '/notes', { change: 'edit', index: 3, was: 'Wants examples', text: 'Wants pictures' });
      check('(the other change goes through in the engine)', moved.ok === true && moved.notes[3] === 'Wants pictures', moved);
      await page.click('#bot-notes [data-do="save"]');
      await page.waitFor(textOf('#bot-memory-status') + ' === ' + JSON.stringify(MOVED_LINE));
      check('a note that changed under the person is not overwritten: their words are still in the box, the line says what happened, and the engine keeps the other change', await page.eval(
        $('#bot-note-edit') + '.value === "Wants examples and jokes" && ' + $('#bot-memory-status') + '.classList.contains("err")') &&
        (await notesOf(pal.id))[3] === 'Wants pictures');
      await page.click('#bot-notes [data-do="save"]');
      await page.waitFor('!' + $('#bot-note-edit'));
      const jokes = ['Likes short answers', 'Is learning fractions', 'Do not use big words', 'Wants examples and jokes'];
      check('saving again, now they have been told, replaces it', same(await cards(), jokes) && same(await notesOf(pal.id), jokes));
      await page.click(card(3, 'edit'));
      await page.type('#bot-note-edit', 'Brand new words');
      await page.type('#bot-note-new', 'Draft idea');
      const removed = await post('/api/bots/' + pal.id + '/notes', { change: 'remove', index: 3, was: 'Wants examples and jokes' });
      check('(the note is removed in the engine meanwhile)', removed.ok === true && removed.notes.length === 3, removed);
      await page.click('#bot-notes [data-do="save"]');
      await page.waitFor(textOf('#bot-memory-status') + ' === ' + JSON.stringify(GONE_LINE));
      check('a note removed under the person: its box closes, three cards are left, and their words wait in the box for a new note, after the words already there', await page.eval(
        '!' + $('#bot-note-edit') + ' && ' + $('#bot-note-new') + '.value === ' + JSON.stringify(COMBINED) + ' && ' + count('#bot-notes .bot-note') + ' === 3'));
      await page.click('#bot-note-add-btn');
      await page.waitFor(count('#bot-notes .bot-note') + ' === 4');
      check('and Add note makes them a note of their own', same(await notesOf(pal.id), ['Likes short answers', 'Is learning fractions', 'Do not use big words', COMBINED]));

      // ---- deleting a note
      await post('/api/bots/' + pal.id + '/notes', { change: 'edit', index: 0, was: 'Likes short answers', text: 'Likes brief answers' });
      await page.click(card(0, 'delete'));
      await askConfirm();
      check('Delete asks first and names the note', await page.eval(
        textOf('#confirm-text') + ' === \'Delete the note "Likes short answers"? The bot will not read it any more.\' && ' + textOf('#confirm-ok') + ' === "Delete"'));
      await page.click('#confirm-ok');
      await page.waitFor(textOf('#bot-memory-status') + ' === ' + JSON.stringify(STALE_LINE));
      const now4 = ['Likes brief answers', 'Is learning fractions', 'Do not use big words', COMBINED];
      check('a Delete aimed at a note that has changed deletes nothing: the line says so, and the cards show the notes as they are now', same(await cards(), now4) &&
        same(await notesOf(pal.id), now4));
      await page.click(card(1, 'delete'));
      await askConfirm();
      await page.escape();
      check('Escape closes only the question: the note is still there, the editor is open, and the Delete button has the focus back', same(await cards(), now4) && await page.eval(
        $('#confirm') + '.hidden && !' + $('#bot-editor') + '.hidden && document.activeElement === ' + $(card(1, 'delete'))));
      await page.click(card(1, 'delete'));
      await askConfirm();
      await page.click('#confirm-ok');
      await page.waitFor(count('#bot-notes .bot-note') + ' === 3');
      const now3 = ['Likes brief answers', 'Do not use big words', COMBINED];
      check('Delete removes it for good: three cards numbered 1, 2, 3, "3 of 30 notes", "Note deleted.", the focus on the box for a new note, and the engine agrees',
        same(await cards(), now3) && same(await notesOf(pal.id), now3) && (await numbers()) === '1,2,3' && await page.eval(
          textOf('#bot-memory-count') + ' === "3 of 30 notes" && ' + textOf('#bot-memory-status') + ' === "Note deleted." && ' + onIt('#bot-note-new')));

      await closeEditor();
      await openEditor();
      check('an editor opened again has no old line under the notes', await page.eval(textOf('#bot-memory-status') + ' === ""') && same(await cards(), now3));

      // ---- the engine refuses a note the page did not know was a repeat: its own words show, and the list is brought up to date
      await post('/api/bots/' + pal.id + '/notes', { change: 'add', text: 'Plays guitar' });
      await page.type('#bot-note-new', 'plays GUITAR');
      check('(the page does not know yet: nothing is said about the words)', await page.eval($('#bot-note-problem') + '.hidden && !' + $('#bot-note-add-btn') + '.disabled'));
      await page.click('#bot-note-add-btn');
      await page.waitFor(count('#bot-notes .bot-note') + ' === 4');
      check('when the engine says no, its own words show, the list is brought up to date, and the typed words stay', same(await cards(), now3.concat(['Plays guitar'])) &&
        await page.eval(textOf('#bot-memory-status') + ' === ' + JSON.stringify(REPEAT_LINE) + ' && ' + $('#bot-memory-status') + '.classList.contains("err") && ' +
          $('#bot-note-new') + '.value === "plays GUITAR" && ' + textOf('#bot-note-problem') + ' === ' + JSON.stringify(REPEAT_LINE)));
      await page.escape();

      // ---- what the bot writes itself shows up here too
      await closeEditor();
      await page.click('#new-chat');
      await page.waitFor($('#empty') + '.hidden === false');
      await page.type('#input', '[tool-note] Keep a note.');
      await page.enter();
      await page.waitFor('/Noted\\./.test(' + $('#thread') + '.innerText)', 20000);
      await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 20000);
      const five = now3.concat(['Plays guitar', 'Keep the answers short.']);
      check('(the bot wrote a note of its own in a chat)', same(await notesOf(pal.id), five), await notesOf(pal.id));
      await openEditor();
      await page.waitFor(count('#bot-notes .bot-note') + ' === 5');
      check('what the bot wrote shows in the editor, last, after the others', same(await cards(), five) && (await page.eval(textOf('#bot-memory-count'))) === '5 of 30 notes');

      // ---- Forget all
      await page.click('#bot-forget');
      await askConfirm();
      check('Forget all asks first, and says what stays', await page.eval(
        textOf('#confirm-text') + ' === "Forget what this bot has noted? The bot keeps its name and its chats." && ' + textOf('#confirm-ok') + ' === "Forget all"'));
      await page.click('#confirm-cancel');
      await sleep(250);
      check('answering no keeps every note', same(await cards(), five) && same(await notesOf(pal.id), five));
      await page.click('#bot-forget');
      await askConfirm();
      await page.click('#confirm-ok');
      await page.waitFor(count('#bot-notes .bot-note') + ' === 0');
      check('Forget all empties the list: "No notes yet", the plain line, "The notes were forgotten.", no Forget all, and the focus on the box for a new note', await page.eval(
        textOf('#bot-memory-count') + ' === "No notes yet" && !' + $('#bot-memory-empty') + '.hidden && ' + textOf('#bot-memory-empty') + ' === ' + JSON.stringify(EMPTY_LINE) + ' && ' +
        textOf('#bot-memory-status') + ' === "The notes were forgotten." && ' + $('#bot-forget') + '.hidden && ' + onIt('#bot-note-new')));
      const chatsOfPal = (await get('/api/chats')).chats.filter((c) => c.botId === pal.id).length;
      check('the engine has no notes, and the bot and its chats are still there', same(await notesOf(pal.id), []) && chatsOfPal >= 2 &&
        (await get('/api/state')).bots.some((b) => b.id === pal.id && b.name === 'Memory pal'), chatsOfPal);

      // ---- thirty notes is the most: the line says so, and one has to go before another comes
      const filled = [];
      for (let n = 1; n <= 30; n += 1) filled.push(await post('/api/bots/' + pal.id + '/notes', { change: 'add', text: 'Note number ' + n }));
      check('(thirty notes go into the engine)', filled.every((r) => r.ok === true) && filled[29].notes.length === 30);
      await closeEditor();
      await openEditor();
      await page.waitFor(count('#bot-notes .bot-note') + ' === 30');
      check('a full list says so beside the heading, and with nothing typed the line under the box says it plainly, not in red', await page.eval(
        textOf('#bot-memory-count') + ' === "30 of 30 notes, full" && !' + $('#bot-note-problem') + '.hidden && ' + textOf('#bot-note-problem') + ' === ' + JSON.stringify(FULL_LINE) + ' && ' +
        '!' + $('#bot-note-problem') + '.classList.contains("err") && ' + $('#bot-note-add-btn') + '.disabled'));
      await page.type('#bot-note-new', 'One more');
      check('typing a note then makes the same line a problem, in red, and Add note stays off', await page.eval(
        textOf('#bot-note-problem') + ' === ' + JSON.stringify(FULL_LINE) + ' && ' + $('#bot-note-problem') + '.classList.contains("err") && ' +
        $('#bot-note-add-btn') + '.disabled && ' + $('#bot-note-new') + '.getAttribute("aria-invalid") === "true"'));
      await page.enter();
      await sleep(250);
      check('Enter does nothing: still thirty cards and thirty notes in the engine', (await cards()).length === 30 && (await notesOf(pal.id)).length === 30);
      await showMemory();
      await page.shot('memory-full');
      await page.escape();
      await page.click(card(29, 'delete'));
      await askConfirm();
      await page.click('#confirm-ok');
      await page.waitFor(count('#bot-notes .bot-note') + ' === 29');
      check('deleting one makes room: "29 of 30 notes" and the full line is gone', await page.eval(
        textOf('#bot-memory-count') + ' === "29 of 30 notes" && ' + $('#bot-note-problem') + '.hidden') && (await notesOf(pal.id)).length === 29);

      // ---- Save for the whole bot never leaves words behind in a note's box
      await page.type('#bot-note-new', 'Words I have not added');
      await page.eval($('#bot-save') + '.focus()');
      await page.click('#bot-save');
      await sleep(300);
      check('Save stops while words wait in the box for a new note: the editor stays open, the line says why, the words are still there and the box has the focus', await page.eval(
        '!' + $('#bot-editor') + '.hidden && ' + textOf('#bot-msg') + ' === ' + JSON.stringify(WAITING_NEW) + ' && ' + $('#bot-msg') + '.classList.contains("err") && ' +
        $('#bot-note-new') + '.value === "Words I have not added" && ' + onIt('#bot-note-new')));
      await page.escape();
      check('clearing the box takes that line away', await page.eval(textOf('#bot-msg') + ' === "" && ' + $('#bot-note-new') + '.value === ""'));
      await page.click(card(0, 'edit'));
      await page.type('#bot-note-edit', 'Changed but not saved');
      await page.eval($('#bot-save') + '.focus()');
      await page.click('#bot-save');
      await sleep(300);
      check('Save also stops for a note being changed, and names it', await page.eval(
        '!' + $('#bot-editor') + '.hidden && ' + textOf('#bot-msg') + ' === "You are changing note 1. Press Save or Cancel on it first." && ' +
        $('#bot-note-edit') + '.value === "Changed but not saved" && ' + onIt('#bot-note-edit')));
      await page.click('#bot-notes [data-do="cancel"]');
      check('Cancel on the note takes that line away too, and the note has its old words', await page.eval(textOf('#bot-msg') + ' === ""') &&
        (await cards())[0] === 'Note number 1');
      // A note opened and left as it was holds nothing back, and neither do spaces alone in the box for a new note.
      await page.click(card(0, 'edit'));
      await page.type('#bot-note-edit', '  Note   number 1  ');
      await page.type('#bot-note-new', '   ');
      await page.click('#bot-save');
      await page.waitFor($('#bot-editor') + '.hidden', 3000).catch(() => {});
      check('a note opened and left as it was (or with only its spaces changed), and spaces alone in the box for a new note, hold nothing back: Save closes the editor',
        await page.eval($('#bot-editor') + '.hidden') && (await notesOf(pal.id)).length === 29 && (await notesOf(pal.id))[0] === 'Note number 1');
      await openEditor();
      await page.click('#bot-save');
      await page.waitFor($('#bot-editor') + '.hidden');
      check('with nothing waiting, Save closes the editor, and the notes are as they were', (await notesOf(pal.id)).length === 29 &&
        (await get('/api/state')).bots.some((b) => b.id === pal.id && b.name === 'Memory pal'));

      // ---- a phone-sized window: the cards stack, and long words and web addresses wrap inside them
      await post('/api/bots/' + pal.id + '/forget', {});
      const LONG = 'Explain new words the first time you use them, and give an example about space, dogs or pizza. '.repeat(2).slice(0, 200).trim();
      const ADDRESS = 'https://example.org/' + 'a'.repeat(150);
      for (const text of ['Likes short answers', LONG, ADDRESS]) await post('/api/bots/' + pal.id + '/notes', { change: 'add', text });
      check('(a short note, a long one and a web address are in the engine)', (await notesOf(pal.id)).length === 3 && LONG.length >= 150 && LONG.length <= 200, LONG.length);
      await page.size(420, 760);
      await openEditor('#head-bot');
      await page.waitFor(count('#bot-notes .bot-note') + ' === 3');
      await showMemory();
      const fit = await page.eval(`(() => {
        const card = document.querySelector('#bot-editor .modal-card');
        const box = card.getBoundingClientRect();
        const rows = [...document.querySelectorAll('#bot-notes .bot-note')];
        const texts = [...document.querySelectorAll('#bot-notes .note-text')];
        const edges = rows.map((r) => r.getBoundingClientRect());
        return { rows: rows.length, inside: edges.every((r) => r.left >= box.left - 1 && r.right <= box.right + 1),
          wrapped: texts.every((t) => t.scrollWidth <= t.clientWidth + 1), sideways: card.scrollWidth <= card.clientWidth + 1,
          stacked: edges[2].top > edges[1].bottom && edges[1].top > edges[0].bottom,
          below: rows.every((r) => r.querySelector('.note-acts').getBoundingClientRect().top >= r.querySelector('.note-text').getBoundingClientRect().bottom - 1),
          underWords: rows.every((r) => r.querySelector('.note-acts').getBoundingClientRect().left >= r.querySelector('.note-text').getBoundingClientRect().left - 1) };
      })()`);
      check('on a phone the cards stack, each inside the editor, with Edit and Delete under the words, the long words and the web address wrapped and nothing wider than the card',
        fit.rows === 3 && fit.inside && fit.wrapped && fit.sideways && fit.stacked && fit.below && fit.underWords, fit);
      await page.click(card(1, 'delete'));
      await askConfirm();
      check('the question about a long note names it cut short, with three dots, so the question stays small', await page.eval(
        textOf('#confirm-text') + ' === ' + JSON.stringify('Delete the note "' + LONG.slice(0, 77) + '..."? The bot will not read it any more.')));
      await page.click('#confirm-cancel');
      await page.layout('bot editor, memory, phone');
      await page.shot('memory-phone');
      await page.click(card(2, 'edit'));
      const editFit = await page.eval(`(() => {
        const card = document.querySelector('#bot-editor .modal-card').getBoundingClientRect();
        const box = document.querySelector('#bot-note-edit');
        const edge = box.getBoundingClientRect();
        const buttons = [...document.querySelectorAll('#bot-notes .editing button')].map((b) => b.getBoundingClientRect());
        return { inside: edge.left >= card.left - 1 && edge.right <= card.right + 1, same: box.scrollWidth <= box.clientWidth + 1,
          buttons: buttons.length === 2 && buttons.every((b) => b.right <= card.right + 1 && b.left >= card.left - 1) };
      })()`);
      check('a note being changed fits too: its box and its Save and Cancel stay inside the card', editFit.inside && editFit.same && editFit.buttons, editFit);
      await page.layout('bot editor, memory, phone, a note open');
      await page.click('#bot-notes [data-do="cancel"]');
      await closeEditor();
      await page.size(1280, 820);

      // ---- the bot and its chats go, and the roster is back to Lightning and Claude
      await openEditor();
      await page.click('#bot-delete');
      await askConfirm();
      await page.click('#confirm-ok');
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      check('the bot is gone with its chats, and its notes with it', (await get('/api/state')).bots.length === 2 &&
        (await get('/api/chats')).chats.every((c) => c.botId !== pal.id));
      await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 20000);
      await page.click('#new-chat');
      await page.waitFor('!' + $('#empty') + '.hidden');
      // ---- a bot that is deleted while its editor is open: the page says so, keeps the words, and nothing breaks
      const gone = await post('/api/bots', { name: 'Gone soon', instructions: 'Be brief.' });
      check('(a bot with one note is made for this check)', !!gone.id &&
        (await post('/api/bots/' + gone.id + '/notes', { change: 'add', text: 'This note will not matter' })).ok === true, gone);
      await reload(page);
      await page.eval('[...document.querySelectorAll("#bot-list .bot-btn")].find((b) => b.dataset.botId === ' + JSON.stringify(gone.id) + ').click()');
      await page.waitFor(textOf('#panel-name') + ' === "Gone soon"');
      await openEditor();
      await page.waitFor(count('#bot-notes .bot-note') + ' === 1');
      await post('/api/bots/' + gone.id + '/delete', {});
      await page.type('#bot-note-new', 'Words for a bot that is gone');
      await page.enter();
      await page.waitFor(textOf('#bot-memory-status') + ' === "That bot no longer exists."');
      check('a bot deleted while its editor is open: adding a note says so in red, the words stay in the box, the card stays, and the box can be used again', await page.eval(
        $('#bot-memory-status') + '.classList.contains("err") && ' + $('#bot-note-new') + '.value === "Words for a bot that is gone" && ' +
        count('#bot-notes .bot-note') + ' === 1 && !' + $('#bot-note-add-btn') + '.disabled'));
      await page.escape();
      await page.click('#bot-forget');
      await askConfirm();
      await page.click('#confirm-ok');
      await page.waitFor(textOf('#bot-memory-status') + ' === "That bot no longer exists."');
      check('and Forget all says the same, and the notes on show stay', await page.eval(
        $('#bot-memory-status') + '.classList.contains("err") && ' + count('#bot-notes .bot-note') + ' === 1 && !' + $('#bot-forget') + '.disabled'));
      await closeEditor();
      await reload(page);
      check('no errors while the notes were managed', page.errors.length === 0, page.errors);
    }

    // ---- Skills: saved steps a bot or a chat turns on. Settings keeps the library, a bot's editor turns on six at most,
    // and a chat's Skills box turns on three. The limits are refused in the engine's own words.
    {
      const BOT_FULL = 'A bot can have up to 6 skills turned on.';
      const CHAT_FULL = 'A chat can have up to 3 skills turned on.';
      const DUPLICATE = 'There is already a skill called "Quiz me".';
      const CONFIRM = 'Delete the skill "Summarize"? Bots and chats that use it stop using it.';
      const MORE = [
        ['Summarize', 'Shorten what I paste to five lines.'],
        ['Plan my week', 'Ask what is due, then make a day-by-day list.'],
        ['Check my spelling', 'Mark each mistake and give the right word.'],
        ['Be a pirate', 'Talk like a pirate, but keep the answers correct.'],
        ['Count in Spanish', 'Count from one to ten in Spanish, then in English.'],
        ["Explain like I'm five", 'Use short words and one example.'],
      ];
      const KEPT = ['Quiz me', 'Summarize', 'Plan my week', 'Check my spelling', 'Be a pirate'];
      const CHAT_THREE = ['Quiz me', 'Plan my week', 'Be a pirate'];
      const sorted = (list) => [...list].sort().join('|');
      const names = () => page.eval('[...document.querySelectorAll("#skill-list .skill-name")].map((n) => n.textContent).join("|")');
      // Types the steps the way a person does: a line, Enter for a new line, then the next line.
      const typeSteps = async (steps) => {
        const lines = steps.split('\n');
        await page.type('#skill-text', lines[0]);
        for (const line of lines.slice(1)) {
          await page.enter();
          await page.send('Input.insertText', { text: line });
        }
      };
      const addSkill = async (name, steps, total) => {
        await page.type('#skill-name', name);
        await typeSteps(steps);
        await page.click('#skill-save');
        await page.waitFor(textOf('#skill-count') + ' === ' + JSON.stringify(total + ' of 30 saved'));
      };

      // ---- Settings > Skills starts empty, and a blank name is refused
      await page.click('#btn-settings');
      await page.click('#tab-skills');
      await page.waitFor('!' + $('#skillsSettings') + '.hidden');
      check('Skills starts empty: a line says so, the count says 0 of 30 saved, and the button says Add skill', await page.eval(
        '!' + $('#skill-empty') + '.hidden && ' + textOf('#skill-empty') + ' === "No skills yet. Write one below." && ' +
        textOf('#skill-count') + ' === "0 of 30 saved" && ' + count('#skill-list .skill-row') + ' === 0 && ' +
        textOf('#skill-save') + ' === "Add skill" && ' + $('#skill-cancel') + '.hidden'));
      await page.click('#skill-save');
      check('a skill with no name is refused, in the engine\'s words', await page.eval(
        textOf('#skill-problem') + ' === "Give the skill a name." && ' + $('#skill-problem') + '.hidden === false'));

      // ---- the first skill: the steps are counted as they are typed, and the saved row shows the first line
      await page.type('#skill-name', 'Quiz me');
      await typeSteps('Ask one question at a time.\nWait for my answer before the next one.');
      check('the steps box counts its characters as they are typed', await page.eval(textOf('#skill-text-count') + ' === "67 / 2000"'));
      await page.click('#skill-save');
      await page.waitFor(textOf('#skill-count') + ' === "1 of 30 saved"');
      check('Quiz me is saved: its row shows the first line of the steps, the form is cleared, and the status says Skill added.', await page.eval(
        textOf('#skill-list .skill-preview') + ' === "Ask one question at a time." && ' + textOf('#skill-status') + ' === "Skill added." && ' +
        $('#skill-name') + '.value === "" && ' + textOf('#skill-text-count') + ' === "0 / 2000"') && (await names()) === 'Quiz me');

      // ---- a name that matches an earlier one in capitals and spaces is refused, and nothing is added
      await page.type('#skill-name', 'QUIZ me ');
      await typeSteps('Something else.');
      await page.click('#skill-save');
      await page.waitFor(textOf('#skill-problem') + ' === ' + JSON.stringify(DUPLICATE));
      check('a repeat name is refused, with the name it clashes with, and the library still has one skill', await page.eval(
        count('#skill-list .skill-row') + ' === 1 && ' + textOf('#skill-count') + ' === "1 of 30 saved"'));

      // ---- six more, each saved the same way
      for (const [index, [name, steps]] of MORE.entries()) await addSkill(name, steps, index + 2);
      const seven = ['Quiz me', ...MORE.map(([name]) => name)].join('|');
      check('seven skills, listed in the order they were added', (await names()) === seven, await names());

      // ---- Edit fills the form; Cancel empties it again and leaves the list alone
      const library = (await get('/api/state')).skills;
      const idByName = (name) => library.find((skill) => skill.name === name).id;
      await page.click('#skill-list button[data-act="edit"][data-skill="' + idByName('Summarize') + '"]');
      check('Edit fills the form with that skill, and the button says Save changes', await page.eval(
        $('#skill-name') + '.value === "Summarize" && ' + $('#skill-text') + '.value === "Shorten what I paste to five lines." && ' +
        textOf('#skill-save') + ' === "Save changes" && ' + $('#skill-cancel') + '.hidden === false'));
      await page.click('#skill-cancel');
      check('Cancel empties the form, and the seven skills stay', await page.eval(
        $('#skill-name') + '.value === "" && ' + textOf('#skill-save') + ' === "Add skill" && ' + $('#skill-cancel') + '.hidden && ' +
        count('#skill-list .skill-row') + ' === 7'));
      await page.eval('(() => { if (document.activeElement) document.activeElement.blur(); ' + $('#tab-skills') + '.scrollIntoView({ block: "start" }); })()');
      await sleep(200);
      await page.layout('settings, skills');
      await page.shot('skills-settings');
      await page.click('#settings [data-close]');
      await page.waitFor($('#settings') + '.hidden');

      // ---- a new bot's editor lists the seven with none on; the sixth is the most, and a seventh is refused
      await page.click('#new-bot');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await sleep(450);
      await page.type('#bot-name', 'Skill pal');
      const tickBot = (name) => page.click('#bot-skill-list input[data-skill="' + idByName(name) + '"]');
      check('a new bot\'s editor lists all seven skills, with none on', await page.eval(
        count('#bot-skill-list .skill-check') + ' === 7 && ' + textOf('#bot-skills-count') + ' === "0 of 6 on" && ' +
        $('#bot-skills-empty') + '.hidden && ' + $('#bot-skills-problem') + '.hidden'));
      for (const name of [...KEPT, 'Count in Spanish']) await tickBot(name);
      check('six are on, and the count says 6 of 6 on', await page.eval(textOf('#bot-skills-count') + ' === "6 of 6 on"'));
      await tickBot("Explain like I'm five");
      check('a seventh is refused: its box stays empty, the words say the bot is full, and the count stays 6 of 6', await page.eval(
        textOf('#bot-skills-problem') + ' === ' + JSON.stringify(BOT_FULL) + ' && ' + $('#bot-skills-problem') + '.hidden === false && !' +
        $('#bot-skill-list input[data-skill="' + idByName("Explain like I'm five") + '"]') + '.checked && ' +
        textOf('#bot-skills-count') + ' === "6 of 6 on"'));
      await tickBot('Count in Spanish');
      check('taking one off brings the count to 5 of 6, and the words go', await page.eval(
        textOf('#bot-skills-count') + ' === "5 of 6 on" && ' + $('#bot-skills-problem') + '.hidden'));
      await page.eval($('#bot-skills') + '.scrollIntoView({ block: "center" })');
      await sleep(200);
      await page.layout('bot editor, skills');
      await page.shot('skills-bot-editor');
      await page.click('#bot-save');
      await page.waitFor($('#bot-editor') + '.hidden');
      await settleIntro(page);
      const pal = (await get('/api/state')).bots.find((bot) => bot.name === 'Skill pal');
      check('Save keeps the five on the bot', !!pal && sorted(pal.skills) === sorted(KEPT.map(idByName)), pal && pal.skills);

      // ---- the chat's Skills box: three at most, kept on the chat; a fourth is refused
      const tickChat = (name) => page.click('#skill-pop-list input[data-skill="' + idByName(name) + '"]');
      await page.click('#btnSkills');
      await page.waitFor('!' + $('#skill-pop') + '.hidden');
      check('the Skills box starts with none on, and says the bot\'s own skills still apply', await page.eval(
        textOf('#skill-pop-hint') + ' === "0 of 3 on for this chat. The bot\'s own skills still apply." && ' +
        count('#skill-pop-list .skill-check') + ' === 7 && ' + $('#chat-skill-count') + '.hidden'));
      for (const [index, name] of CHAT_THREE.entries()) {
        await tickChat(name);
        await page.waitFor(textOf('#chat-skill-count') + ' === ' + JSON.stringify(String(index + 1)));
      }
      check('three are on for this chat: the count shows 3 and the hint says 3 of 3', await page.eval(
        textOf('#skill-pop-hint') + ' === "3 of 3 on for this chat. The bot\'s own skills still apply."'));
      await page.waitFor($('#toast') + '.hidden', 12000);  // the "is ready" notice stays 6 seconds and would sit over the reply
      await page.layout('chat skills box');
      await page.shot('skills-chat-pop');
      await tickChat('Summarize');
      check('a fourth is refused: its box stays empty and the words say the chat is full', await page.eval(
        textOf('#skill-pop-problem') + ' === ' + JSON.stringify(CHAT_FULL) + ' && ' + $('#skill-pop-problem') + '.hidden === false && !' +
        $('#skill-pop-list input[data-skill="' + idByName('Summarize') + '"]') + '.checked && ' + textOf('#chat-skill-count') + ' === "3"'));
      const palChat = await page.eval('document.querySelector(".chat-item.active").dataset.id');
      const palChatSkills = (await get('/api/chats/' + palChat)).skills;
      check('the chat keeps those three on the server', sorted(palChatSkills) === sorted(CHAT_THREE.map(idByName)), palChatSkills);
      await page.escape();
      check('Escape closes the box and gives the Skills button its focus', await page.eval(
        $('#skill-pop') + '.hidden && document.activeElement === ' + $('#btnSkills')));

      // ---- a clean page: skills picked before the first message go into the chat that message makes
      await page.click('#new-chat');
      await sleep(300);
      await page.click('#btnSkills');
      await page.waitFor('!' + $('#skill-pop') + '.hidden');
      check('a clean page starts with no skills on', await page.eval(
        textOf('#skill-pop-hint') + ' === "0 of 3 on for this chat. The bot\'s own skills still apply." && ' + $('#chat-skill-count') + '.hidden'));
      await tickChat("Explain like I'm five");
      await page.waitFor(textOf('#chat-skill-count') + ' === "1"');
      await ask(page, 'Make me a quiz about rivers');
      const madeChat = await page.eval('document.querySelector(".chat-item.active").dataset.id');
      const madeSkills = (await get('/api/chats/' + madeChat)).skills;
      check('the first message makes a new chat that has the skill picked before it existed', madeChat !== palChat &&
        sorted(madeSkills) === sorted([idByName("Explain like I'm five")]), madeSkills);

      // ---- the "/" menu: a slash and a word in the message box turn the library into a menu, for the keys and the mouse
      {
        const KEYS_HINT = (on) => on + ' of 3 on for this chat. Up and Down move, Enter turns one on or off, Escape closes this.';
        const PLAIN_HINT = (on) => on + ' of 3 on for this chat. The bot\'s own skills still apply.';
        const SLASH_P = ['Plan my week', 'Check my spelling', 'Be a pirate', 'Count in Spanish', "Explain like I'm five"];
        const popNames = () => page.eval('[...document.querySelectorAll("#skill-pop-list .skill-check-label")].map((l) => l.firstChild.textContent).join("|")');
        const activeName = () => page.eval('(() => { const a = document.querySelector("#skill-pop-list .skill-check.active .skill-check-label");' +
          ' return a ? a.firstChild.textContent : ""; })()');
        const menuUp = () => page.eval('!' + $('#skill-pop') + '.hidden');
        const hint = () => page.eval(textOf('#skill-pop-hint'));
        const boxHolds = (words) => page.eval($('#input') + '.value === ' + JSON.stringify(words));
        const caretInBox = () => page.eval('document.activeElement === ' + $('#input'));
        // The caret stays in the box, so the box itself names the marked row for a screen reader (aria-activedescendant).
        const pointsAtMark = () => page.eval('(() => { const id = ' + $('#input') + '.getAttribute("aria-activedescendant");' +
          ' const mark = document.querySelector("#skill-pop-list .skill-check.active input"); return !!id && !!mark && mark.id === id; })()');
        const pointsAtNothing = () => page.eval('!' + $('#input') + '.hasAttribute("aria-activedescendant")');
        const clearBox = () => page.eval('(() => { const i = ' + $('#input') + '; i.value = ""; i.dispatchEvent(new Event("input", {bubbles: true})); })()');
        const slashChat = await page.eval('document.querySelector(".chat-item.active").dataset.id');
        const messagesNow = await page.eval(count('#thread .msg'));
        const nothingSent = async () => (await page.eval(count('#thread .msg'))) === messagesNow;
        const onFor = async () => sorted((await get('/api/chats/' + slashChat)).skills.map((id) => (library.find((skill) => skill.id === id) || { name: id }).name));
        const down = () => page.key('ArrowDown', 'ArrowDown', 40);
        const up = () => page.key('ArrowUp', 'ArrowUp', 38);
        // The box is cleared and the words typed in one go: the menu is up with that many rows when this returns.
        const slashTo = async (words, rows) => {
          await page.type('#input', words);
          await page.waitFor(count('#skill-pop-list .skill-check') + ' === ' + rows + ' && !' + $('#skill-pop') + '.hidden');
        };

        await page.escape();
        await page.waitFor($('#skill-pop') + '.hidden');
        await slashTo('/', 7);
        check('a slash in the message box brings up every skill, marks the first one, and says which keys to use', (await popNames()) === seven &&
          (await activeName()) === 'Quiz me' && (await hint()) === KEYS_HINT(1) && await page.eval(
          $('#skill-pop-list input[data-skill="' + idByName("Explain like I'm five") + '"]') + '.checked'), [await popNames(), await activeName(), await hint()]);
        await page.send('Input.insertText', { text: 'p' });
        await page.waitFor(count('#skill-pop-list .skill-check') + ' === 5', 4000).catch(() => {}); // the check below says what it found
        check('a word narrows the menu to the skills whose names hold it', (await popNames()) === SLASH_P.join('|') && (await activeName()) === SLASH_P[0],
          await popNames());
        check('the message box tells a screen reader which row is marked: its aria-activedescendant is that row\'s box', await pointsAtMark(),
          await page.eval($('#input') + '.getAttribute("aria-activedescendant")'));
        await slashTo('/Plan-My', 1);
        check('capitals, spaces and hyphens do not matter: "/Plan-My" finds Plan my week', (await popNames()) === 'Plan my week' &&
          (await activeName()) === 'Plan my week', await popNames());
        await slashTo('/p', 5);
        await page.waitFor($('#toast') + '.hidden', 12000);  // a notice over the box would hide the menu in the picture
        await page.layout('slash menu');
        await page.shot('skills-slash-menu');

        // ---- the keys: Down and Up move the mark and wrap, Enter turns the marked skill on or off
        await down();
        await down();
        check('Down moves the mark along the rows', (await activeName()) === SLASH_P[2], await activeName());
        check('and the pointer moves with the mark', await pointsAtMark());
        await up();
        await up();
        await up();
        check('Up goes back, and past the first row it wraps to the last', (await activeName()) === SLASH_P[4], await activeName());
        await down();
        check('and Down past the last row wraps to the first', (await activeName()) === SLASH_P[0], await activeName());
        await down();
        await down();
        await page.enter();
        await page.waitFor(textOf('#chat-skill-count') + ' === "2"');
        check('Enter turns the marked skill on for the chat: the box is emptied, the menu is gone, the caret is back in the box, and nothing was sent',
          await boxHolds('') && !(await menuUp()) && await caretInBox() && await nothingSent() &&
          (await onFor()) === sorted(["Explain like I'm five", 'Be a pirate']), await onFor());
        await slashTo('/pir', 1);
        check('a skill that is on has its box ticked in the menu', await page.eval($('#skill-pop-list input') + '.checked'));
        await page.enter();
        await page.waitFor(textOf('#chat-skill-count') + ' === "1"');
        check('and Enter on it turns it off again', await boxHolds('') && !(await menuUp()) && (await onFor()) === sorted(["Explain like I'm five"]), await onFor());

        // ---- Escape closes the menu for the words in the box, and typing on does not bring it back
        await slashTo('/', 7);
        await page.escape();
        check('Escape closes the menu and leaves the slash, with the caret still in the box', !(await menuUp()) && await boxHolds('/') && await caretInBox());
        check('and the pointer goes with the menu', await pointsAtNothing());
        await page.send('Input.insertText', { text: 'q' });
        await sleep(150);
        check('typing on does not bring the menu back', !(await menuUp()) && await boxHolds('/q'));
        await slashTo('/', 7);
        check('a box cleared and typed into again does', await menuUp());

        // ---- a word no skill has: nothing to pick, so Enter does nothing
        await page.send('Input.insertText', { text: 'zzz' });
        await page.waitFor(count('#skill-pop-list .skill-check') + ' === 0');
        check('a word no skill has shows no rows, and the hint says so', await menuUp() &&
          (await hint()) === 'No skill has "zzz" in its name. Escape closes this.', await hint());
        check('with no row to mark, the box points at none (not at a row that is gone)', await pointsAtNothing());
        await page.enter();
        await sleep(300);
        check('Enter with nothing to pick does nothing: the words stay, the menu stays, and nothing is sent',
          await boxHolds('/zzz') && await menuUp() && await nothingSent());

        // ---- text that only starts with a slash is plain text
        await page.send('Input.insertText', { text: ' ' });
        await sleep(150);
        check('a space ends the menu: "/zzz " is plain text', !(await menuUp()) && await boxHolds('/zzz '));
        await slashTo('/usr', 0);
        await page.send('Input.insertText', { text: '/bin' });
        await sleep(150);
        check('and so does a second slash: a path such as /usr/bin stays plain text', !(await menuUp()) && await boxHolds('/usr/bin'));

        // ---- the mouse: a click in the box keeps the menu, a click anywhere else closes it
        await slashTo('/', 7);
        await page.click('#input');
        check('a click in the message box keeps the menu', await menuUp());
        await page.click('#thread');
        check('a click anywhere else closes it', !(await menuUp()));
        await slashTo('/p', 5);
        await page.escape();
        await page.click('#btnSkills');
        await page.waitFor(count('#skill-pop-list .skill-check') + ' === 7');
        check('the Skills button still opens the whole library for a closed "/p": no row is marked, and the hint is the plain one',
          (await popNames()) === seven && (await activeName()) === '' && (await hint()) === PLAIN_HINT(1), [await popNames(), await activeName(), await hint()]);
        await page.click('#btnSkills');
        check('and it closes the box again', !(await menuUp()));

        // ---- a row clicked in the menu does what Enter does; the fourth skill is refused in the engine's words
        await slashTo('/sum', 1);
        await page.click('#skill-pop-list input[data-skill="' + idByName('Summarize') + '"]');
        await page.waitFor(textOf('#chat-skill-count') + ' === "2"');
        check('a row clicked in the menu turns the skill on and uses up the slash', await boxHolds('') && !(await menuUp()) &&
          (await onFor()) === sorted(["Explain like I'm five", 'Summarize']), await onFor());
        await slashTo('/plan', 1);
        await page.enter();
        await page.waitFor(textOf('#chat-skill-count') + ' === "3"');
        await slashTo('/qui', 1);
        await page.enter();
        await page.waitFor('!' + $('#skill-pop-problem') + '.hidden');
        check('a fourth skill is refused in the engine\'s words: the menu stays, the words stay, and the chat keeps its three',
          (await page.eval(textOf('#skill-pop-problem'))) === CHAT_FULL && await menuUp() && await boxHolds('/qui') &&
          (await onFor()) === sorted(["Explain like I'm five", 'Summarize', 'Plan my week']), await onFor());
        await page.click('#skill-pop-list input[data-skill="' + idByName('Quiz me') + '"]');
        await sleep(300);
        check('a click on the same row is refused the same way, and its box goes back to empty', await menuUp() &&
          !(await page.eval($('#skill-pop-list input') + '.checked')) && (await page.eval(textOf('#skill-pop-problem'))) === CHAT_FULL);
        await page.send('Input.insertText', { text: 'z' });
        await sleep(150);
        check('typing on takes the refusal away', await page.eval($('#skill-pop-problem') + '.hidden') && await boxHolds('/quiz'));
        await page.escape();
        await clearBox();

        // ---- a phone-sized window: the menu fits above the box
        await page.size(420, 760);
        await sleep(400);
        await slashTo('/p', 5);
        await page.layout('420 wide slash menu');
        await page.shot('skills-slash-menu-phone');
        await page.escape();
        await clearBox();
        await page.size(1280, 820);
        await sleep(400);
      }

      // ---- a phone-sized window: the Skills box and the Settings list fit
      await page.size(420, 760);
      await sleep(400);
      await page.escape();
      await page.waitFor($('#skill-pop') + '.hidden');
      await page.click('#btnSkills');
      await page.waitFor('!' + $('#skill-pop') + '.hidden');
      await page.layout('420 wide chat skills box');
      await page.escape();
      await page.click('#btn-settings');
      await page.click('#tab-skills');
      await page.waitFor('!' + $('#skillsSettings') + '.hidden');
      await page.layout('420 wide skills');
      await page.click('#settings [data-close]');
      await page.waitFor($('#settings') + '.hidden');
      await page.size(1280, 820);
      await sleep(400);

      // ---- Delete asks first; Cancel keeps the skill; Delete takes it out of the bot that used it
      await page.click('#btn-settings');
      await page.click('#tab-skills');
      await page.waitFor('!' + $('#skillsSettings') + '.hidden');
      await page.click('#skill-list button[data-act="delete"][data-skill="' + idByName('Summarize') + '"]');
      await page.waitFor('!' + $('#confirm') + '.hidden');
      check('a delete asks first, and the question names the skill', await page.eval(textOf('#confirm-text') + ' === ' + JSON.stringify(CONFIRM)));
      await page.click('#confirm-cancel');
      await page.waitFor($('#confirm') + '.hidden');
      check('Cancel keeps the skill', await page.eval(count('#skill-list .skill-row') + ' === 7'));
      await page.click('#skill-list button[data-act="delete"][data-skill="' + idByName('Summarize') + '"]');
      await page.waitFor('!' + $('#confirm') + '.hidden');
      await page.click('#confirm-ok');
      await page.waitFor(textOf('#skill-count') + ' === "6 of 30 saved"');
      const afterDelete = (await get('/api/state')).bots.find((bot) => bot.name === 'Skill pal');
      check('Delete removes it from the list and from the bot that used it', await page.eval(
        count('#skill-list .skill-row') + ' === 6 && ' + textOf('#skill-status') + ' === "Deleted \\"Summarize\\"."') &&
        sorted(afterDelete.skills) === sorted(KEPT.filter((name) => name !== 'Summarize').map(idByName)), afterDelete.skills);
      await page.click('#settings [data-close]');
      await page.waitFor($('#settings') + '.hidden');

      // ---- the bot and the library go, so the roster is back to Lightning and Claude for the checks after this one
      await post('/api/bots/' + pal.id + '/delete', {});
      for (const skill of (await get('/api/state')).skills) await post('/api/skills/' + skill.id + '/delete', {});
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await page.type('#input', '/');
      await sleep(250);
      check('a library with no skills has no "/" menu: the slash is plain text', await page.eval(
        $('#skill-pop') + '.hidden && ' + $('#input') + '.value === "/"'));
      await page.eval('(() => { const i = ' + $('#input') + '; i.value = ""; i.dispatchEvent(new Event("input", {bubbles: true})); })()');
      check('no errors in the skill steps', page.errors.length === 0, page.errors);
    }

    // ---- Save as skill: a reply becomes the steps of a new skill, in the Skills form of Settings, to read and change before it
    // is kept. Nothing is saved until Add skill is pressed, and words already typed in the form are never thrown away unasked.
    {
      const LONG_NOTE = 'The reply was longer than 2000 characters, so the end was left off. Change the words if you like, then press Add skill.';
      const PLAIN_NOTE = 'Change the words if you like, then press Add skill.';
      const ASK_REPLACE = 'The Skills form has words in it that are not saved. Replace them with this reply?';
      const FULL_LIBRARY = 'The library has 30 skills, which is the most. Delete one first.';
      const savedSkills = async () => (await get('/api/state')).skills;
      const press = () => page.eval('(() => { const b = [...' + lastReply + '.querySelectorAll(".msg-foot .act")].find((x) => x.textContent === "Save as skill");' +
        ' if (!b) return false; b.click(); return true; })()');
      const formOpen = () => page.waitFor('!' + $('#settings') + '.hidden && !' + $('#skillsSettings') + '.hidden');
      const closeSettings = async () => {
        await page.click('#settings [data-close]');
        await page.waitFor($('#settings') + '.hidden');
      };
      const form = () => page.eval('({ name: ' + $('#skill-name') + '.value, text: ' + $('#skill-text') + '.value, count: ' + textOf('#skill-text-count') +
        ', status: ' + textOf('#skill-status') + ', problem: ' + $('#skill-problem') + '.hidden ? "" : ' + textOf('#skill-problem') +
        ', focus: document.activeElement === ' + $('#skill-name') + ', tab: ' + $('#settings .tab.on') + '.dataset.tab })');
      const activeChat = () => page.eval('document.querySelector(".chat-item.active") ? document.querySelector(".chat-item.active").dataset.id : ""');

      // ---- a long reply: the steps are cut at a space, below the most a skill can hold, and the form says so
      await newPage();
      await ask(page, 'Pasta night guide [huge]');
      const hugeChat = await activeChat();
      // The chat gets a plain name first, so the picture of the form does not show the marker the stand-in listens for.
      await page.eval($('#chat-title') + '.dispatchEvent(new MouseEvent("dblclick", {bubbles: true}))');
      await page.send('Input.insertText', { text: 'Pasta night guide' });
      await page.enter();
      await page.waitFor(textOf('#chat-title') + ' === "Pasta night guide"');
      const hugeData = await get('/api/chats/' + hugeChat);
      const hugeReply = (hugeData.messages.filter((m) => m.role === 'assistant').pop() || {}).text || '';
      const hugeName = [...hugeData.title.replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim();
      const secondName = [...hugeName].slice(0, 38).join('').trim() + ' 2';
      check('the long reply has more than the 2000 characters a skill can hold', hugeReply.length > 2000, hugeReply.length);
      check('a finished reply has Save as skill in its foot', await press());
      await formOpen();
      const first = await form();
      check('Save as skill opens Settings on the Skills tab, with the chat title as the name and the start of the reply as the steps',
        first.tab === 'skills' && first.name === hugeName && first.text.startsWith('Step 01: do the next thing carefully. Step 02') &&
        first.text.length > 1900 && first.text.length <= 2000 && hugeReply.startsWith(first.text), first);
      check('the steps are cut where a space was, so no word is split, and the box counts them', /\s/.test(hugeReply.charAt(first.text.length)) &&
        first.count === first.text.length + ' / 2000', [first.count, hugeReply.charAt(first.text.length)]);
      check('the form says the end was left off, shows no problem, and has the caret in the name', first.status === LONG_NOTE && first.problem === '' && first.focus, first);
      check('nothing is saved yet', (await savedSkills()).length === 0);
      await page.layout('save as skill form');
      await page.shot('skills-save-reply');
      await page.click('#skill-save');
      await page.waitFor(textOf('#skill-count') + ' === "1 of 30 saved"');
      const firstSaved = await savedSkills();
      check('Add skill keeps it as the form had it', firstSaved.length === 1 && firstSaved[0].name === hugeName && firstSaved[0].text === first.text, firstSaved);

      // ---- the same reply again: the name is made different from the one in the library
      await closeSettings();
      check('the reply can be saved again', await press());
      await formOpen();
      const again = await form();
      check('the second name has " 2" on the end, so it is not refused as a repeat', again.name === secondName && again.problem === '' && again.tab === 'skills', again);

      // ---- words typed in the form are not thrown away without asking
      await page.type('#skill-name', 'My own words');
      await closeSettings();
      check('Save as skill again', await press());
      await page.waitFor('!' + $('#confirm') + '.hidden');
      check('words in the form are asked about first, and the button says Replace', await page.eval(
        textOf('#confirm-text') + ' === ' + JSON.stringify(ASK_REPLACE) + ' && ' + textOf('#confirm-ok') + ' === "Replace"'));
      await page.click('#confirm-cancel');
      await page.waitFor($('#confirm') + '.hidden');
      await sleep(250);
      check('Cancel leaves Settings closed and the words in the form', await page.eval($('#settings') + '.hidden && ' + $('#skill-name') + '.value === "My own words"'));
      check('Save as skill once more', await press());
      await page.waitFor('!' + $('#confirm') + '.hidden');
      await page.click('#confirm-ok');
      await formOpen();
      const replaced = await form();
      check('Replace puts the reply in the form in place of the words', replaced.name === secondName && replaced.text === first.text, replaced);
      await page.click('#skill-save');
      await page.waitFor(textOf('#skill-count') + ' === "2 of 30 saved"');
      await closeSettings();

      // ---- a short reply is kept whole, and the note is the plain one
      await newPage();
      await ask(page, 'Say hi');
      const hiChat = await activeChat();
      const hiBot = await page.eval('document.querySelector(".bot-btn.active").dataset.botId');
      check('a short reply has Save as skill too', await press());
      await formOpen();
      const hi = await form();
      check('a short reply is kept whole: the name is the chat title, the steps are the reply, and the note is the plain one',
        hi.name === 'Say hi' && hi.text === 'You said: Say hi.' && hi.count === '17 / 2000' && hi.status === PLAIN_NOTE && hi.problem === '', hi);
      await closeSettings();

      // ---- the library is full: the form says so, in the engine's words, before the engine has to
      for (let n = 3; n <= 30; n++) await post('/api/skills', { name: 'Filler ' + n, text: 'Steps ' + n + '.' });
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await page.eval('(() => { const b = document.querySelector(\'.bot-btn[data-bot-id="' + hiBot + '"]\'); if (b && !b.classList.contains("active")) b.click(); })()');
      await page.waitFor('!!document.querySelector(\'.chat-item[data-id="' + hiChat + '"]\')', 8000);
      if ((await activeChat()) !== hiChat) {
        await page.click('.chat-item[data-id="' + hiChat + '"]');
        await page.waitFor('document.querySelector(".chat-item.active").dataset.id === ' + JSON.stringify(hiChat));
      }
      check('a full library has 30 skills', (await savedSkills()).length === 30);
      check('Save as skill once the library is full', await press());
      await formOpen();
      const full = await form();
      check('with a full library the form says so at once, and the words are still in it', full.problem === FULL_LIBRARY && full.name === 'Say hi', full);
      await closeSettings();

      // ---- the library goes, so the checks after this one start from none
      for (const skill of await savedSkills()) await post('/api/skills/' + skill.id + '/delete', {});
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      check('no errors while replies were saved as skills', page.errors.length === 0, page.errors);
    }

    // ---- Routines: a bot runs a saved prompt on a schedule. The form says what is wrong, the engine checks it again, a run is
    // written in the routine's own chat, and Run now waits for the reply. Scheduled runs are checked by the API tests.
    {
      const FULL = 'There are already 20 routines. Delete one first.';
      const PROMPT = 'Give me three things to do today, one line each.';
      const MORNING = 'Morning plan';
      const setSelect = (selector, value) => page.eval('(() => { const s = document.querySelector(' + JSON.stringify(selector) +
        '); s.value = ' + JSON.stringify(value) + '; s.dispatchEvent(new Event("change")); })()');
      const setNumber = (selector, value) => page.eval('(() => { const f = document.querySelector(' + JSON.stringify(selector) +
        '); f.value = ' + JSON.stringify(value) + '; f.dispatchEvent(new Event("input")); })()');
      const idOf = async (name) => (await get('/api/routines')).routines.find((r) => r.name === name).id;
      const state0 = await get('/api/state');
      const botId = state0.bots[0].id;
      const botName = state0.bots[0].name;

      // ---- Settings > Routines starts empty, and the form says what is wrong before the engine has to
      await page.click('#btn-settings');
      await page.click('#tab-routines');
      await page.waitFor('!' + $('#routinesSettings') + '.hidden');
      check('Routines starts empty: a line says so, the count says 0 of 20 saved, and the button says Add routine', await page.eval(
        '!' + $('#routine-empty') + '.hidden && ' + textOf('#routine-empty') + ' === "No routines yet. Write one below." && ' +
        textOf('#routine-count') + ' === "0 of 20 saved" && ' + count('#routine-list .routine-row') + ' === 0 && ' +
        textOf('#routine-save') + ' === "Add routine" && ' + $('#routine-cancel') + '.hidden'));
      await page.click('#routine-save');
      check('a routine with no name is refused, in the engine\'s words', await page.eval(
        textOf('#routine-problem') + ' === "A routine needs a name." && ' + $('#routine-problem') + '.hidden === false'));
      await page.type('#routine-name', MORNING);
      await page.click('#routine-save');
      check('a routine with no prompt is refused, in the engine\'s words', await page.eval(
        textOf('#routine-problem') + ' === "A routine needs a prompt: the words the bot should act on."'));
      await page.type('#routine-prompt', PROMPT);
      check('the prompt counter counts the characters as they are typed', await page.eval(
        textOf('#routine-prompt-count') + ' === ' + JSON.stringify(PROMPT.length + ' / 2000')));
      await setSelect('#routine-kind', 'interval');
      check('"Every so many minutes" shows its box and hides the time box', await page.eval(
        '!' + $('#routine-every-field') + '.hidden && ' + $('#routine-time-field') + '.hidden'));
      await setNumber('#routine-minutes', '14');
      await page.click('#routine-save');
      check('an interval under 15 minutes is refused by the page, in the engine\'s words (the browser does not stop it first)',
        await page.eval(textOf('#routine-problem') + ' === "A routine can run every 15 to 1440 minutes."'));
      check('the name and the prompt are still in the form after a refusal', await page.eval(
        $('#routine-name') + '.value === ' + JSON.stringify(MORNING) + ' && ' + $('#routine-prompt') + '.value === ' + JSON.stringify(PROMPT)));
      await setSelect('#routine-kind', 'daily');
      check('"Every day at a time" shows its time box and hides the minutes box', await page.eval(
        '!' + $('#routine-time-field') + '.hidden && ' + $('#routine-every-field') + '.hidden'));
      await page.click('#routine-save');
      await page.waitFor(textOf('#routine-status') + ' === "Routine added."');
      check('the routine is listed with its bot and time, its next run is at 07:30, and the form is cleared', await page.eval(
        textOf('#routine-count') + ' === "1 of 20 saved" && ' + count('#routine-list .routine-row') + ' === 1 && ' +
        textOf('#routine-list .routine-name') + ' === ' + JSON.stringify(MORNING) + ' && ' +
        textOf('#routine-list .routine-meta') + ' === ' + JSON.stringify(botName + ' · Every day at 07:30') + ' && ' +
        '/^(Today|Tomorrow) at 07:30$|^[A-Z][a-z]{2} 07:30$/.test(' + textOf('#routine-list .routine-next') + ') && ' +
        $('#routine-name') + '.value === ""'));
      const morningId = await idOf(MORNING);

      // ---- Run now waits for the reply, writes the run to the history, and the status says where the reply is
      await page.click('#routine-list button[data-act="run"][data-routine="' + morningId + '"]');
      await page.waitFor(textOf('#routine-status') + ' === ' + JSON.stringify('Ran "' + MORNING + '". Its reply is in its chat.'));
      await page.eval('document.querySelector("#routine-list .routine-history summary").click()');
      check('Run now records one finished run, and the history says Last 1 run', await page.eval(
        textOf('#routine-list .routine-history summary') + ' === "Last 1 run" && ' + count('#routine-list .routine-run.ok') + ' === 1 && ' +
        textOf('#routine-list .routine-last') + '.indexOf("Finished ") === 0'));

      // ---- Pause keeps the routine and says so; Resume puts it back on its schedule
      await page.click('#routine-list button[data-act="toggle"][data-routine="' + morningId + '"]');
      await page.waitFor(count('#routine-list .routine-row.paused') + ' === 1');
      check('Pause says Paused where the next run was, and the status says it paused', await page.eval(
        textOf('#routine-list .routine-next') + ' === "Paused" && ' + textOf('#routine-status') + ' === ' + JSON.stringify('Paused "' + MORNING + '".')));
      await page.click('#routine-list button[data-act="toggle"][data-routine="' + morningId + '"]');
      await page.waitFor(count('#routine-list .routine-row.paused') + ' === 0');
      check('Resume puts it back on its schedule', await page.eval(textOf('#routine-list .routine-next') + ' !== "Paused"'));

      // ---- Edit fills the form and locks the bot; the change is saved and the form goes back to Add routine
      await page.click('#routine-list button[data-act="edit"][data-routine="' + morningId + '"]');
      check('Edit fills the form with the routine, locks its bot, and the button says Save changes', await page.eval(
        $('#routine-name') + '.value === ' + JSON.stringify(MORNING) + ' && ' + $('#routine-bot') + '.disabled && ' +
        textOf('#routine-save') + ' === "Save changes" && ' + $('#routine-cancel') + '.hidden === false && ' +
        $('#routine-kind') + '.value === "daily" && ' + $('#routine-at') + '.value === "07:30"'));
      await page.eval('(() => { const f = document.querySelector("#routine-name"); f.focus(); f.select(); })()');
      await page.send('Input.insertText', { text: 'Morning plan (edited)' });
      await page.click('#routine-save');
      await page.waitFor(textOf('#routine-status') + ' === "Changes saved."');
      check('the change shows in the list, and the form goes back to Add routine', await page.eval(
        textOf('#routine-list .routine-name') + ' === "Morning plan (edited)" && ' + textOf('#routine-save') + ' === "Add routine" && ' +
        $('#routine-cancel') + '.hidden && !' + $('#routine-bot') + '.disabled'));

      // ---- a second routine, every 90 minutes, to show two kinds of schedule side by side
      await page.type('#routine-name', 'Stretch break');
      await page.type('#routine-prompt', 'Remind me to stand up and stretch.');
      await setSelect('#routine-kind', 'interval');
      await setNumber('#routine-minutes', '90');
      await page.click('#routine-save');
      await page.waitFor(textOf('#routine-status') + ' === "Routine added."');
      check('a routine every 90 minutes says so, and the count says 2 of 20 saved', await page.eval(
        textOf('#routine-count') + ' === "2 of 20 saved" && ' + count('#routine-list .routine-row') + ' === 2 && ' +
        textOf('#routine-list .routine-row:nth-child(2) .routine-meta') + '.indexOf("Every 90 minutes") !== -1'));
      check('the run history stays open when the list is drawn again', await page.eval(
        'document.querySelector("#routine-list .routine-history").open === true'));
      await page.eval('(() => { if (document.activeElement) document.activeElement.blur(); document.querySelector("#tab-routines").scrollIntoView({ block: "start" }); })()');
      await page.layout('settings, routines');
      await page.shot('routines-settings');
      await page.size(420, 760);
      await sleep(400);
      await page.layout('420 wide routines');
      // On a phone a routine keeps the whole width for its words, with its buttons under them, and the Settings tabs
      // make an even grid (four to a row, the last row may be shorter) with no word cut off.
      const phoneRoutines = await page.eval(`(() => {
        const row = document.querySelector('#routine-list .routine-row');
        const words = row.querySelector('.routine-words').getBoundingClientRect();
        const buttons = row.querySelector('.routine-buttons').getBoundingClientRect();
        const card = document.querySelector('#settings .modal-card').getBoundingClientRect();
        const tabs = [...document.querySelectorAll('#settings .tabs .tab')].filter((t) => t.getBoundingClientRect().width);
        const tops = [...new Set(tabs.map((t) => Math.round(t.getBoundingClientRect().top)))];
        return { words: Math.round(words.width), card: Math.round(card.width), below: buttons.top >= words.bottom - 1,
          perRow: tops.map((top) => tabs.filter((t) => Math.round(t.getBoundingClientRect().top) === top).length),
          cut: tabs.filter((t) => t.scrollWidth > t.clientWidth + 1).map((t) => t.textContent.trim()) };
      })()`);
      check('on a phone a routine keeps most of the card for its words, with the buttons under them',
        phoneRoutines.words >= phoneRoutines.card * 0.75 && phoneRoutines.below, phoneRoutines);
      check('on a phone the Settings tabs make a grid of four to a row, and no tab is cut off',
        phoneRoutines.perRow.length >= 2 && phoneRoutines.perRow[0] === 4 && Math.max(...phoneRoutines.perRow) === 4 && phoneRoutines.cut.length === 0, phoneRoutines);
      await page.size(1280, 820);
      await sleep(400);
      const deskRoutines = await page.eval(`(() => {
        const row = document.querySelector('#routine-list .routine-row');
        const words = row.querySelector('.routine-words').getBoundingClientRect();
        const buttons = row.querySelector('.routine-buttons').getBoundingClientRect();
        const tabs = [...document.querySelectorAll('#settings .tabs .tab')].filter((t) => t.getBoundingClientRect().width);
        return { besideWords: buttons.left >= words.right - 1, oneRow: new Set(tabs.map((t) => Math.round(t.getBoundingClientRect().top))).size === 1 };
      })()`);
      check('on a desktop window the buttons sit beside the words, and the tabs are in one row', deskRoutines.besideWords && deskRoutines.oneRow, deskRoutines);

      // ---- Delete asks first; Cancel keeps it; Delete takes it out of the list
      const stretchId = await idOf('Stretch break');
      await page.click('#routine-list button[data-act="delete"][data-routine="' + stretchId + '"]');
      await page.waitFor('!' + $('#confirm') + '.hidden');
      check('a delete asks first, and the question names the routine', await page.eval(
        textOf('#confirm-text') + ' === ' + JSON.stringify('Delete the routine "Stretch break"? Its chat stays, but it stops running.')));
      await page.click('#confirm-cancel');
      await page.waitFor($('#confirm') + '.hidden');
      check('Cancel keeps the routine', await page.eval(count('#routine-list .routine-row') + ' === 2'));
      await page.click('#routine-list button[data-act="delete"][data-routine="' + stretchId + '"]');
      await page.waitFor('!' + $('#confirm') + '.hidden');
      await page.click('#confirm-ok');
      await page.waitFor(textOf('#routine-count') + ' === "1 of 20 saved"');
      check('Delete takes the routine out of the list and says so', await page.eval(
        textOf('#routine-status') + ' === ' + JSON.stringify('Deleted "Stretch break".')));

      // ---- the limit: fill to 20 (the API is the same as the page's), refresh, and see the 21st refused with the form kept
      for (let n = 2; n <= 20; n += 1) {
        await post('/api/routines', { name: 'Routine ' + n, prompt: 'Say hello.', botId: botId,
          schedule: { kind: 'interval', minutes: 60 } });
      }
      await reload(page);
      await page.click('#btn-settings');
      await page.click('#tab-routines');
      await page.waitFor(textOf('#routine-count') + ' === "20 of 20 saved"');
      await page.type('#routine-name', 'Twenty one');
      await page.type('#routine-prompt', 'Say hello.');
      await page.click('#routine-save');
      await page.waitFor(textOf('#routine-problem') + ' === ' + JSON.stringify(FULL));
      check('a 21st routine is refused in the engine\'s words, and what was typed stays in the form', await page.eval(
        count('#routine-list .routine-row') + ' === 20 && ' + $('#routine-name') + '.value === "Twenty one" && ' +
        $('#routine-prompt') + '.value === "Say hello."'));
      await page.layout('20 routines');

      // ---- clean up: the extra routines, then Morning plan and its chat, so the next checks start from the same place
      for (let n = 2; n <= 20; n += 1) await post('/api/routines/' + (await idOf('Routine ' + n)) + '/delete', {});
      const morning = (await get('/api/routines')).routines.find((r) => r.id === morningId);
      await post('/api/routines/' + morningId + '/delete', {});
      if (morning && morning.chatId) await post('/api/chats/' + morning.chatId + '/delete', {});
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      check('the routines are gone again and no step made an error', (await get('/api/routines')).routines.length === 0 &&
        page.errors.length === 0, page.errors);
    }

    // ---- a routine that ran behind the page, and the words typed and not sent. The routine's notice makes the chat list read
    // again, so the routine's bot opens on the chat the run made; every unsent text stays with its own chat (or its bot's
    // clean page) through chat switches, bot switches and a reload, and goes when it is sent.
    {
      const [lightning, claudeBot] = (await get('/api/state')).bots;
      const DRAFTS = 'aether.draft.v1';
      const BUSY = lightning.name + ' is still answering. Wait for it to finish, or press Stop first.';
      const showBot = async (id) => {
        await page.eval('(() => { const b = document.querySelector(\'.bot-btn[data-bot-id="' + id + '"]\'); if (b && !b.classList.contains("active")) b.click(); })()');
        await page.waitFor('document.querySelector(".bot-btn.active") && document.querySelector(".bot-btn.active").dataset.botId === ' + JSON.stringify(id));
        await sleep(250);
      };
      const activeChat = () => page.eval('document.querySelector(".chat-item.active") ? document.querySelector(".chat-item.active").dataset.id : ""');
      const draftsNow = () => page.eval('JSON.parse(localStorage.getItem(' + JSON.stringify(DRAFTS) + ') || "{}")');
      const keptAs = (words) => 'Object.values(JSON.parse(localStorage.getItem(' + JSON.stringify(DRAFTS) + ') || "{}")).includes(' + JSON.stringify(words) + ')';
      // Typed in the box the way a person types, and then saved by the page a moment later
      const typeAndKeep = async (words) => {
        await page.type('#input', words);
        await page.waitFor(keptAs(words));
      };
      const boxHolds = (words) => page.eval($('#input') + '.value === ' + JSON.stringify(words));
      const openChatOf = async (botId, chatId) => {
        await showBot(botId);
        if ((await activeChat()) !== chatId) {
          await page.click('.chat-item[data-id="' + chatId + '"]');
          await page.waitFor('document.querySelector(".chat-item.active") && document.querySelector(".chat-item.active").dataset.id === ' + JSON.stringify(chatId));
        }
        await sleep(250);
      };
      const toastTitles = () => page.eval('[...document.querySelectorAll("#toast .toast-title")].map((t) => t.textContent)');
      const clearToasts = () => page.eval('document.querySelectorAll("#toast .toast-item").forEach((t) => t.click())');

      // ---- a routine runs while another bot is on screen: the notice brings its chat into the list
      await sleep(800); // the page has read the notices once, so a new one is told as new
      await showBot(claudeBot.id);
      await post('/api/routines', { name: 'Stretch break', prompt: 'Remind me to stand up and stretch.', botId: lightning.id,
        schedule: { kind: 'interval', minutes: 60 } });
      const stretch = (await get('/api/routines')).routines.find((r) => r.name === 'Stretch break');
      await post('/api/routines/' + stretch.id + '/run', {});
      await page.waitFor('[...document.querySelectorAll("#toast .toast-title")].some((t) => t.textContent === "Routine finished: Stretch break")', 16000);
      check('a run in the background raises a notice that names the routine', (await toastTitles()).includes('Routine finished: Stretch break'), await toastTitles());
      await sleep(700); // the chat list is read again while the toast is up
      await showBot(lightning.id);
      await page.waitFor(textOf('#chat-title') + ' === "Stretch break"', 6000).catch(() => {});
      check('the routine\'s bot opens on the chat the run made, though the page was on another bot when it ran',
        (await page.eval(textOf('#chat-title'))) === 'Stretch break' && (await page.eval('!!document.querySelector(".chat-item.active")')), await page.eval(textOf('#chat-title')));
      const stretchChat = (await get('/api/routines')).routines.find((r) => r.id === stretch.id).chatId;
      await post('/api/routines/' + stretch.id + '/delete', {});
      if (stretchChat) await post('/api/chats/' + stretchChat + '/delete', {});
      await clearToasts();
      await forgetDrafts(); // the page is loaded again too

      // ---- the words typed on a clean page stay with that bot (each bot has one chat first, so a bot's page opens on a chat)
      await showBot(lightning.id);
      await newPage();
      await ask(page, 'A chat for the first bot');
      const seedOne = await activeChat();
      await showBot(claudeBot.id);
      await newPage();
      await ask(page, 'A chat for the second bot');
      const seedTwo = await activeChat();
      await forgetDrafts();
      await showBot(lightning.id);
      await newPage();
      await typeAndKeep('A thought for Lightning');
      check('the words typed are sent to the engine as well, under the same name', await prefAgrees(DRAFTS), await pageHolds(DRAFTS));
      check('words typed on a clean page are kept for that bot', (await draftsNow())['new:' + lightning.id] === 'A thought for Lightning', await draftsNow());
      await showBot(claudeBot.id);
      check('another bot\'s page does not show them', await boxHolds(''), await page.eval($('#input') + '.value'));
      await typeAndKeep('A thought for Claude');
      await showBot(lightning.id);
      check('going back to the first bot shows its own page, not the words of the bot left', await boxHolds(''), await page.eval($('#input') + '.value'));
      await newPage();
      check('and its clean page gets its words back', await boxHolds('A thought for Lightning'), await page.eval($('#input') + '.value'));
      await showBot(claudeBot.id);
      check('so does the other bot', await boxHolds('A thought for Claude'), await page.eval($('#input') + '.value'));
      check('both are kept in the browser, each under its own name', (await draftsNow()) && Object.values(await draftsNow()).sort().join('|') ===
        'A thought for Claude|A thought for Lightning', await draftsNow());

      // ---- the words typed in a chat stay with that chat, even when the chat is left a moment after the last key
      await forgetDrafts();
      await showBot(lightning.id);
      await newPage();
      await ask(page, 'First chat for the drafts');
      const chatOne = await activeChat();
      await newPage();
      await ask(page, 'Second chat for the drafts');
      const chatTwo = await activeChat();
      await typeAndKeep('Words for the second chat');
      await page.click('.chat-item[data-id="' + chatOne + '"]');
      await page.waitFor('document.querySelector(".chat-item.active").dataset.id === ' + JSON.stringify(chatOne));
      check('another chat opens with an empty box, and the first chat\'s words wait for it', await boxHolds('') &&
        (await draftsNow())[chatTwo] === 'Words for the second chat', await draftsNow());
      await page.type('#input', 'Quick words for the first chat');
      await page.click('.chat-item[data-id="' + chatTwo + '"]'); // left before the page's short wait to save has run out
      await page.waitFor('document.querySelector(".chat-item.active").dataset.id === ' + JSON.stringify(chatTwo));
      check('the second chat has its own words back, and the first chat\'s quick words were kept as it was left', await boxHolds('Words for the second chat') &&
        (await draftsNow())[chatOne] === 'Quick words for the first chat', await draftsNow());
      await page.click('.chat-item[data-id="' + chatOne + '"]');
      await page.waitFor('document.querySelector(".chat-item.active").dataset.id === ' + JSON.stringify(chatOne));
      check('and the first chat shows them when it is opened again', await boxHolds('Quick words for the first chat'));

      // ---- a reload keeps them, and a send takes them away
      await openChatOf(lightning.id, chatTwo);
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await openChatOf(lightning.id, chatTwo);
      check('after the page is loaded again the chat still has its words in the box', await boxHolds('Words for the second chat'), await page.eval($('#input') + '.value'));

      // ---- the engine keeps them as well. A restart gives the page a new address, and a new address has no storage of its
      // own: the words have to come back from the engine, and so do words typed a moment before the page closed
      check('the engine holds the words of every chat as the page does', await prefAgrees(DRAFTS), await pageHolds(DRAFTS));
      const keptWords = await pageHolds(DRAFTS);
      await sentAll();
      await page.eval('localStorage.clear()');
      await reload(page);
      await openChatOf(lightning.id, chatTwo);
      check('with the page\'s own storage gone, the words come back from the engine', await boxHolds('Words for the second chat') &&
        (await pageHolds(DRAFTS)) === keptWords, await pageHolds(DRAFTS));
      await page.type('#input', 'Words typed as the page closed');
      await reload(page); // at once: the wait before the words are saved has not run out
      await openChatOf(lightning.id, chatTwo);
      check('words typed a moment before the page is loaded again are kept', await boxHolds('Words typed as the page closed'),
        await page.eval($('#input') + '.value'));
      check('and the engine has them too', await prefAgrees(DRAFTS), await pageHolds(DRAFTS));
      await typeAndKeep('Words for the second chat');
      await page.eval('(() => { const i = ' + $('#input') + '; i.focus(); })()');
      await page.enter();
      await settle(page);
      check('sending them empties the box, and the saved words go once the server has the message', await boxHolds('') &&
        (await draftsNow())[chatTwo] === undefined && (await draftsNow())[chatOne] === 'Quick words for the first chat', await draftsNow());

      // ---- a reply that is being written: the page stays where it is, and the toast names who is writing
      await rearm();
      await typeAndKeep('[hold] keep me waiting');
      await page.enter();
      await page.waitFor($('#btn-send') + '.classList.contains("stop")', 8000);
      // The server has the message as soon as it takes the request, while the reply is still being written: the saved words go then
      await page.waitFor('!' + keptAs('[hold] keep me waiting'), 2500).catch(() => {});
      check('the saved words go as soon as the server has the message, not when the reply ends', (await draftsNow())[chatTwo] === undefined &&
        await page.eval($('#btn-send') + '.classList.contains("stop")'), await draftsNow());
      await page.click('.bot-btn[data-bot-id="' + claudeBot.id + '"]');
      await page.waitFor('[...document.querySelectorAll("#toast .toast-text")].some((t) => t.textContent === ' + JSON.stringify(BUSY) + ')', 6000).catch(() => {});
      check('another bot is refused while a reply is written, and the toast names the bot that is writing', (await page.eval(
        '[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)')).includes(BUSY) &&
        (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === lightning.id);
      await page.click('.bot-btn[data-bot-id="' + claudeBot.id + '"]');
      await sleep(250);
      check('the same notice twice is one toast, not two', await page.eval(
        '[...document.querySelectorAll("#toast .toast-text")].filter((t) => t.textContent === ' + JSON.stringify(BUSY) + ').length') === 1);
      await clearToasts();
      await page.click('.chat-item[data-id="' + chatOne + '"]');
      await page.waitFor('[...document.querySelectorAll("#toast .toast-text")].some((t) => t.textContent === ' + JSON.stringify(BUSY) + ')', 6000).catch(() => {});
      check('another chat is refused the same way, and the chat on screen stays', (await page.eval(
        '[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)')).includes(BUSY) && (await activeChat()) === chatTwo);
      await page.shot('busy-refusal');
      await release();
      await settle(page);
      await rearm();
      await clearToasts();
      await page.click('.chat-item[data-id="' + chatOne + '"]');
      await page.waitFor('document.querySelector(".chat-item.active").dataset.id === ' + JSON.stringify(chatOne));
      check('once the reply is in, the other chat opens', (await activeChat()) === chatOne);

      // ---- skills picked on a clean page belong to that page, not to the next one
      await post('/api/skills', { name: 'Draft skill', text: 'Say yes.' });
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await showBot(lightning.id);
      await newPage();
      await page.click('#btnSkills');
      await page.waitFor('!' + $('#skill-pop') + '.hidden');
      await page.click('#skill-pop-list input');
      await page.waitFor(textOf('#chat-skill-count') + ' === "1"');
      await page.escape();
      await showBot(claudeBot.id);
      check('a skill picked on a clean page does not follow the person to another bot', await page.eval($('#chat-skill-count') + '.hidden'));
      await showBot(lightning.id);
      await newPage();
      check('and the clean page they come back to starts with none on', await page.eval($('#chat-skill-count') + '.hidden'));

      // ---- a bot with no chat has a clean page made for it as it is chosen, and that page starts with none on as well
      const bare = await post('/api/bots', { name: 'No chats yet', instructions: 'Be brief.' });
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 3');
      await showBot(lightning.id);
      await newPage();
      await page.click('#btnSkills');
      await page.waitFor('!' + $('#skill-pop') + '.hidden');
      await page.click('#skill-pop-list input');
      await page.waitFor(textOf('#chat-skill-count') + ' === "1"');
      await page.escape();
      await showBot(bare.id);
      check('a skill picked on a clean page does not follow the person to the clean page of a bot with no chats', await page.eval($('#chat-skill-count') + '.hidden'));
      await post('/api/bots/' + bare.id + '/delete', {});

      // ---- a slow engine: the answer to a request comes back after the person has gone on, and what was typed meanwhile is kept
      await forgetDrafts();
      // The page's requests can be held back, the way a slow engine would hold them, and let go when the check is ready.
      // A page that loads again has its own fetch, so it is set up again after a reload.
      // A request can also be made to fail the way an engine that does not answer would fail it: the next one that fits the
      // rule is refused, and the one after it goes through.
      const installHold = () => page.eval(`(() => {
        window.__hold = { rule: null, held: [], fail: null };
        const real = window.fetch.bind(window);
        window.fetch = (url, options) => {
          const rule = window.__hold.rule;
          const fail = window.__hold.fail;
          const method = (options && options.method) || 'GET';
          if (fail && fail.method === method && new RegExp(fail.pattern).test(String(url))) {
            window.__hold.fail = null;
            return Promise.reject(new TypeError('Failed to fetch'));
          }
          if (rule && rule.method === method && new RegExp(rule.pattern).test(String(url))) {
            return new Promise((resolve) => window.__hold.held.push(() => resolve(real(url, options))));
          }
          return real(url, options);
        };
      })()`);
      await installHold();
      const holdNext = (method, pattern) => page.eval('window.__hold.rule = ' + JSON.stringify({ method, pattern }));
      const failNext = (method, pattern) => page.eval('window.__hold.fail = ' + JSON.stringify({ method, pattern }));
      const heldNow = () => page.eval('window.__hold.held.length');
      const letGo = () => page.eval('(() => { window.__hold.rule = null; const held = window.__hold.held.splice(0); held.forEach((go) => go()); return held.length; })()');
      const putInBox = (words) => page.eval('(() => { const i = ' + $('#input') + '; i.focus(); i.value = ' + JSON.stringify(words) + '; i.dispatchEvent(new Event("input", { bubbles: true })); })()');
      const chatIs = (id) => 'document.querySelector(".chat-item.active") && document.querySelector(".chat-item.active").dataset.id === ' + JSON.stringify(id);
      const menuIsUp = () => page.eval('!' + $('#skill-pop') + '.hidden');
      const skillsOf = async (id) => (await get('/api/chats/' + id)).skills.length;

      // Words typed while another chat is on its way belong to the chat they were typed in: the page saves them before the
      // other chat's words go into the box, and the wait before they would have been saved is over.
      await openChatOf(lightning.id, chatTwo);
      await typeAndKeep('Words waiting in the second chat');
      await openChatOf(lightning.id, chatOne);
      await holdNext('GET', '/api/chats/' + chatTwo + '$');
      await page.click('.chat-item[data-id="' + chatTwo + '"]');
      await page.waitFor('window.__hold.held.length === 1');
      await putInBox('Typed while the second chat was on its way');
      await letGo();
      await page.waitFor(chatIs(chatTwo));
      await sleep(700);
      check('words typed while another chat is on its way stay with the chat they were typed in', (await draftsNow())[chatOne] === 'Typed while the second chat was on its way' &&
        (await draftsNow())[chatTwo] === 'Words waiting in the second chat' && await boxHolds('Words waiting in the second chat'), await draftsNow());

      // The last choice wins: the page that is already open is chosen again while another chat is on its way.
      await openChatOf(lightning.id, chatOne);
      await holdNext('GET', '/api/chats/' + chatTwo + '$');
      await page.click('.chat-item[data-id="' + chatTwo + '"]');
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('.bot-btn[data-bot-id="' + lightning.id + '"]');
      await letGo();
      await sleep(500);
      check('choosing the chat that is open again takes back the chat on its way: the page stays as it was', (await activeChat()) === chatOne &&
        await page.eval('!document.querySelector("#thread .chat-empty")'), await activeChat());
      await newPage();
      await holdNext('GET', '/api/chats/' + chatTwo + '$');
      await page.click('.chat-item[data-id="' + chatTwo + '"]');
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('.bot-btn[data-bot-id="' + lightning.id + '"]');
      await letGo();
      await sleep(500);
      check('and the same for a clean page: it stays clean', (await activeChat()) === '' && await page.eval('!' + $('#empty') + '.hidden'), await activeChat());
      // It keeps what was picked on it too: the model, the skills, the picture waiting to be sent and the words in the box. The
      // chat on its way is only called off; nothing on the page is made again.
      await newPage();
      const modelBefore = await page.eval($('#model-select') + '.value');
      const modelPicked = await page.eval('(() => { const s = ' + $('#model-select') + '; const other = [...s.options].find((o) => o.value !== s.value && !o.value.startsWith("local:")); ' +
        'if (!other) return ""; s.value = other.value; s.dispatchEvent(new Event("change")); return s.value; })()');
      await page.click('#btnSkills');
      await page.waitFor('!' + $('#skill-pop') + '.hidden');
      await page.click('#skill-pop-list input');
      await page.waitFor(textOf('#chat-skill-count') + ' === "1"');
      await page.escape();
      await attach(image);
      await page.waitFor($('#chips .chip') + ' && !' + $('#chips .chip.busy'));
      await putInBox('Words on the clean page');
      await holdNext('GET', '/api/chats/' + chatTwo + '$');
      await page.click('.chat-item[data-id="' + chatTwo + '"]');
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('.bot-btn[data-bot-id="' + lightning.id + '"]');
      await letGo();
      await sleep(500);
      const kept = await page.eval('(() => ({ model: ' + $('#model-select') + '.value, skills: ' + textOf('#chat-skill-count') + ', pictures: document.querySelectorAll("#chips .chip").length, ' +
        'words: ' + $('#input') + '.value, clean: !' + $('#empty') + '.hidden }))()');
      check('a clean page chosen again keeps what was picked on it: the model, the skill, the picture and the words',
        modelPicked !== '' && modelPicked !== modelBefore && kept.model === modelPicked && kept.skills === '1' && kept.pictures === 1 &&
        kept.words === 'Words on the clean page' && kept.clean && (await activeChat()) === '', { modelBefore, modelPicked, kept });
      // A chat opened from that page does not get the picture that was waiting on it: a page is its own. The box is emptied
      // first so its words are not kept either.
      await putInBox('');
      await openChatOf(lightning.id, chatOne);
      check('a chat opened from that page does not get the picture that was waiting on it', (await activeChat()) === chatOne &&
        (await page.eval('document.querySelectorAll("#chips .chip").length')) === 0, await page.eval('document.querySelectorAll("#chips .chip").length'));
      await showBot(claudeBot.id);
      await showBot(lightning.id);
      await newPage();
      check('and a new clean page starts with no model picked, no skill and no picture',
        (await page.eval($('#model-select') + '.value')) === modelBefore && await page.eval($('#chat-skill-count') + '.hidden') &&
        (await page.eval('document.querySelectorAll("#chips .chip").length')) === 0);

      // A message is not sent while the page is about to change under it. The words stay in the box.
      const OPENING = 'A chat is still opening. Try again in a moment.';
      await openChatOf(lightning.id, chatOne);
      const wordsInOne = (await get('/api/chats/' + chatOne)).messages.length;
      await holdNext('GET', '/api/chats/' + chatTwo + '$');
      await page.click('.chat-item[data-id="' + chatTwo + '"]');
      await page.waitFor('window.__hold.held.length === 1');
      await clearToasts();
      await putInBox('Sent too soon');
      await page.enter();
      await page.waitFor('[...document.querySelectorAll("#toast .toast-text")].some((t) => t.textContent === ' + JSON.stringify(OPENING) + ')', 4000).catch(() => {});
      await sleep(300);
      check('Enter while a chat is on its way says so, and sends nothing', (await page.eval('[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)')).includes(OPENING) &&
        (await get('/api/chats/' + chatOne)).messages.length === wordsInOne && await boxHolds('Sent too soon'));
      await letGo();
      await page.waitFor(chatIs(chatTwo));
      await clearToasts();

      // A skill picked from the "/" menu is saved by the engine, and the person has gone on by the time it is done: the
      // words in the box now (another chat's, or what was typed since) are not wiped out by the slash that was used up.
      await openChatOf(lightning.id, chatOne);
      await putInBox('');
      await page.type('#input', '/');
      await page.waitFor('!' + $('#skill-pop') + '.hidden');
      await holdNext('POST', '/api/chats/' + chatOne + '/skills$');
      await page.enter();
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('.chat-item[data-id="' + chatTwo + '"]');
      await page.waitFor(chatIs(chatTwo));
      await letGo();
      await sleep(700);
      check('a skill picked from the "/" menu and saved after the person moved to another chat leaves that chat\'s words alone', await boxHolds('Words waiting in the second chat') &&
        (await draftsNow())[chatTwo] === 'Words waiting in the second chat' && (await skillsOf(chatOne)) === 1, await draftsNow());
      await post('/api/chats/' + chatOne + '/skills', { ids: [] });
      await openChatOf(lightning.id, chatOne);
      await putInBox('');
      await page.type('#input', '/');
      await page.waitFor('!' + $('#skill-pop') + '.hidden');
      await holdNext('POST', '/api/chats/' + chatOne + '/skills$');
      await page.click('#skill-pop-list input');
      await page.waitFor('window.__hold.held.length === 1');
      await page.send('Input.insertText', { text: 'd' });
      await letGo();
      await sleep(700);
      check('and a word typed while the pick is being saved is not wiped out by it', await boxHolds('/d') && await menuIsUp() && (await skillsOf(chatOne)) === 1,
        await page.eval($('#input') + '.value'));
      await page.escape();
      await post('/api/chats/' + chatOne + '/skills', { ids: [] });

      // Words too long to be saved for later stay in the box of their chat while Aether is open, and the person is told.
      await openChatOf(lightning.id, chatOne);
      await putInBox('x'.repeat(50001));
      await sleep(700);
      check('words over the limit are not saved for later', (await draftsNow())[chatOne] === undefined && JSON.stringify(await draftsNow()).length < 50000, Object.keys(await draftsNow()));
      await clearToasts();
      await page.click('.chat-item[data-id="' + chatTwo + '"]');
      await page.waitFor(chatIs(chatTwo));
      await page.waitFor('[...document.querySelectorAll("#toast .toast-text")].some((t) => /too long to save for later/.test(t.textContent))', 4000).catch(() => {});
      check('leaving the chat says so', await page.eval('[...document.querySelectorAll("#toast .toast-text")].some((t) => /too long to save for later/.test(t.textContent))'));
      await page.click('.chat-item[data-id="' + chatOne + '"]');
      await page.waitFor(chatIs(chatOne));
      check('and they are in the box again when the chat is opened again', (await page.eval($('#input') + '.value.length')) === 50001);
      await putInBox('');
      await clearToasts();

      // A chat that is deleted takes the words in its box with it: nothing is kept for a chat that is gone, and nothing is
      // said about its words being too long to save.
      const deleteOpenChatWith = async (words) => {
        await newPage();
        await ask(page, 'A chat that goes');
        const gone = await activeChat();
        await putInBox(words);
        await sleep(700);
        await clearToasts();
        await page.click('.chat-item[data-id="' + gone + '"] .ci-del');
        await page.click('#confirm-ok');
        await page.waitFor('!document.querySelector(\'.chat-item[data-id="' + gone + '"]\')');
        await sleep(500);
        return { gone, drafts: await draftsNow(), box: await page.eval($('#input') + '.value'), still: !(await page.eval($('#empty') + '.hidden')),
          toasts: await page.eval('[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)') };
      };
      const goneShort = await deleteOpenChatWith('Words in a chat that is deleted');
      check('the words in the box of a chat that is deleted go with it, and nothing is kept for a chat that is gone',
        goneShort.still && goneShort.box === '' && goneShort.drafts[goneShort.gone] === undefined &&
        !Object.values(goneShort.drafts).includes('Words in a chat that is deleted'), goneShort);
      const goneLong = await deleteOpenChatWith('x'.repeat(50001));
      check('and long words say nothing about being too long to save',
        goneLong.still && goneLong.box === '' && !goneLong.toasts.some((t) => /too long to save for later/.test(t)), goneLong.toasts);
      await clearToasts();

      // The first message of a clean page makes its chat first, and that takes a moment: Enter pressed again does not send
      // it twice, and words typed meanwhile are the next message's.
      await newPage();
      const chatsBefore = (await get('/api/chats')).chats.length;
      await holdNext('POST', '/api/chats$');
      await page.type('#input', 'First message, once only');
      await page.enter();
      await page.waitFor('window.__hold.held.length === 1');
      await putInBox('First message, once only and the next words');
      await sleep(600); // longer than the page's wait before it saves: the clean page's saved words are the longer ones
      await page.enter();
      await sleep(200);
      check('Enter pressed again while the chat is being made does not send the message twice', (await heldNow()) === 1, await heldNow());
      await letGo();
      await settle(page);
      const madeChat = await activeChat();
      check('one chat is made, and the message is in it once', (await get('/api/chats')).chats.length === chatsBefore + 1 &&
        (await get('/api/chats/' + madeChat)).messages.filter((m) => m.role === 'user').length === 1 &&
        (await get('/api/chats/' + madeChat)).messages.find((m) => m.role === 'user').text === 'First message, once only', await activeChat());
      check('the words typed while it was being made stay in the box', await boxHolds(' and the next words'), await page.eval($('#input') + '.value'));
      await page.waitFor(keptAs(' and the next words'), 3000).catch(() => {});
      check('and are kept with the chat that was made, not with the clean page they were typed on', (await draftsNow())[madeChat] === ' and the next words' &&
        (await draftsNow())['new:' + lightning.id] === undefined, await draftsNow());
      await post('/api/chats/' + madeChat + '/delete', {});

      // While the first message of a clean page makes its chat, the page is not moved to another bot: the chat that comes
      // back is this page's, and the message goes into it. The person is told, and the page stays where it is.
      const MAKING = 'Your message is still being sent. Try again in a moment.';
      await newPage();
      await clearToasts();
      await holdNext('POST', '/api/chats$');
      await page.type('#input', 'Said on the clean page of the first bot');
      await page.enter();
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('.bot-btn[data-bot-id="' + claudeBot.id + '"]');
      await page.waitFor('[...document.querySelectorAll("#toast .toast-text")].some((t) => t.textContent === ' + JSON.stringify(MAKING) + ')', 4000).catch(() => {});
      check('another bot is refused while the first message is making its chat, and the person is told', (await page.eval(
        '[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)')).includes(MAKING) &&
        (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === lightning.id);
      await letGo();
      await settle(page);
      const madeHere = await activeChat();
      const madeBody = madeHere ? await get('/api/chats/' + madeHere) : { botId: '', messages: [] };
      check('the chat that was made belongs to the bot it was typed to, is the one on screen, and holds the message once', madeHere !== '' &&
        madeBody.botId === lightning.id && madeBody.messages.filter((m) => m.role === 'user').length === 1 &&
        (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === lightning.id, madeBody);
      await page.click('.bot-btn[data-bot-id="' + claudeBot.id + '"]');
      await page.waitFor('document.querySelector(".bot-btn.active").dataset.botId === ' + JSON.stringify(claudeBot.id), 4000).catch(() => {});
      check('and once it is made the page moves on again', (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === claudeBot.id);
      await showBot(lightning.id);

      // The chat for the first message cannot be made (the engine does not answer): the person is told, the words stay in the
      // box to be sent again, no chat is left behind, and the page is not left shut. This runs while the chat made above still
      // exists, because choosing the bot again opens its newest chat.
      const CANNOT_REACH = 'Cannot reach Aether on this PC. Is it still running?';
      const WORDS_KEPT = 'Words for a chat that cannot be made';
      await newPage();
      await clearToasts();
      const chatsBeforeFail = (await get('/api/chats')).chats.length;
      await failNext('POST', '/api/chats$');
      await page.type('#input', WORDS_KEPT);
      await page.enter();
      await page.waitFor('[...document.querySelectorAll("#toast .toast-text")].some((t) => t.textContent === ' + JSON.stringify(CANNOT_REACH) + ')', 4000).catch(() => {});
      check('a chat that cannot be made says so, the words stay in the box and no chat is left behind', (await page.eval(
        '[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)')).includes(CANNOT_REACH) &&
        await boxHolds(WORDS_KEPT) && (await get('/api/chats')).chats.length === chatsBeforeFail, await page.eval($('#input') + '.value'));
      await putInBox(''); // the words were only kept to be sent again: this page is left clean for what follows
      await page.waitFor('!JSON.parse(localStorage.getItem(' + JSON.stringify(DRAFTS) + ') || "{}")["new:' + lightning.id + '"]', 3000).catch(() => {});
      await clearToasts();
      await page.click('.bot-btn[data-bot-id="' + claudeBot.id + '"]');
      await page.waitFor('document.querySelector(".bot-btn.active").dataset.botId === ' + JSON.stringify(claudeBot.id), 4000).catch(() => {});
      check('and the page is not left shut: another bot can be chosen', (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === claudeBot.id);
      await showBot(lightning.id);
      await post('/api/chats/' + madeHere + '/delete', {});
      await clearToasts();

      // A bot that was just saved asks for its hello as it is saved, and the chat for it comes back a moment later. When
      // the person has pressed Enter on the new bot's clean page by then, that chat is not the page: the page waits for the
      // chat the message is making, and the hello's chat stays in the list, empty, for when it is opened.
      await newPage();
      await clearToasts();
      await page.click('#new-bot');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await page.type('#bot-name', 'Quick starter');
      await holdNext('POST', '/api/chats$');
      await page.click('#bot-save');
      await page.waitFor('window.__hold.held.length === 1'); // the hello's chat is on its way
      const quick = (await get('/api/state')).bots.find((b) => b.name === 'Quick starter');
      await page.waitFor('document.querySelector(".bot-btn.active") && document.querySelector(".bot-btn.active").dataset.botId === ' + JSON.stringify(quick.id));
      await page.type('#input', 'My own first words');
      await page.enter();
      await page.waitFor('window.__hold.held.length === 2'); // and so is the chat the message makes
      await page.eval('window.__hold.held.shift()()'); // the hello's chat comes back first
      await sleep(700);
      check('the hello of a new bot does not take the page while the first message is making its chat', (await activeChat()) === '' &&
        await page.eval($('#empty') + '.hidden === false'), await activeChat());
      await letGo();
      await settle(page).catch(() => {});
      const quickChat = await activeChat();
      const quickList = (await get('/api/chats')).chats.filter((c) => c.botId === quick.id);
      const quickBody = quickChat ? await get('/api/chats/' + quickChat) : { botId: '', messages: [] };
      const quickOther = quickList.filter((c) => c.id !== quickChat);
      const quickOtherBody = quickOther.length === 1 ? await get('/api/chats/' + quickOther[0].id) : { messages: [null] };
      check('the chat the message made is the page, and holds the message once', quickChat !== '' && quickBody.botId === quick.id &&
        quickBody.messages.filter((m) => m.role === 'user').length === 1 &&
        (quickBody.messages.find((m) => m.role === 'user') || {}).text === 'My own first words', quickBody);
      check('and the hello\'s chat is left in the list, empty', quickList.length === 2 && quickOther.length === 1 &&
        quickOtherBody.messages.length === 0, quickList);
      await post('/api/bots/' + quick.id + '/delete', {});
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await installHold();
      await clearToasts();

      // A bot saved while the first message of a clean page is making its chat joins the rail, and the page stays where it
      // is: the chat that comes back is this page's, and the message goes into it.
      await newPage();
      await holdNext('POST', '/api/chats$');
      await page.type('#input', 'Said while a bot was saved');
      await page.enter();
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('#new-bot');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await page.type('#bot-name', 'Saved meanwhile');
      await page.click('#bot-save');
      await page.waitFor(count('#bot-list .bot-btn') + ' === 3');
      await sleep(300);
      check('a bot saved while the first message is making its chat joins the rail, and the page stays on the bot it was typed to',
        (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === lightning.id &&
        await page.eval('document.querySelector("#input").value === "Said while a bot was saved"'),
        await page.eval('document.querySelector(".bot-btn.active").dataset.botId'));
      await letGo();
      await settle(page).catch(() => {});
      const meanwhile = (await get('/api/state')).bots.find((b) => b.name === 'Saved meanwhile');
      const meanwhileChat = await activeChat();
      const meanwhileBody = meanwhileChat ? await get('/api/chats/' + meanwhileChat) : { botId: '', messages: [] };
      check('and the chat that was made belongs to that bot and holds the message once', meanwhileChat !== '' && meanwhileBody.botId === lightning.id &&
        meanwhileBody.messages.filter((m) => m.role === 'user').length === 1 &&
        (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === lightning.id, meanwhileBody);
      await post('/api/bots/' + meanwhile.id + '/delete', {});
      await post('/api/chats/' + meanwhileChat + '/delete', {});
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await installHold();
      await clearToasts();

      // A chat that was chosen after a bot was saved is the last choice. When the hello's chat comes back while the chosen
      // chat is still on its way, the hello does not take the page (and does not call the chosen chat off): its chat waits in
      // the list, empty, and the chosen chat opens.
      await newPage();
      await page.click('#new-bot');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await page.type('#bot-name', 'Hello gives way');
      await holdNext('POST', '/api/chats$');
      await page.click('#bot-save');
      await page.waitFor('window.__hold.held.length === 1'); // the hello's chat is on its way
      const polite = (await get('/api/state')).bots.find((b) => b.name === 'Hello gives way');
      await page.waitFor('document.querySelector(".bot-btn.active") && document.querySelector(".bot-btn.active").dataset.botId === ' + JSON.stringify(polite.id));
      await holdNext('GET', '/api/chats/[^/]+$'); // the chat chosen next is slow as well; the hello's request stays held
      // Lightning has chats at this point (chatOne and chatTwo are kept to the end), so choosing it opens its newest one.
      await page.click('.bot-btn[data-bot-id="' + lightning.id + '"]'); // Lightning's newest chat is on its way
      await page.waitFor('window.__hold.held.length === 2');
      await page.eval('window.__hold.held.shift()()'); // the hello's chat comes back first
      await sleep(700);
      check('the hello of a new bot does not take the page from a chat that was chosen after the bot was saved', (await activeChat()) === '' &&
        await page.eval(textOf('#thread') + '.includes("Opening the chat")'), await activeChat());
      await letGo();
      await settle(page).catch(() => {});
      const politeChat = await activeChat();
      const politeBody = politeChat ? await get('/api/chats/' + politeChat) : { botId: '', messages: [] };
      const politeList = (await get('/api/chats')).chats.filter((c) => c.botId === polite.id);
      const politeHello = politeList.length === 1 ? await get('/api/chats/' + politeList[0].id) : { messages: [null] };
      check('the chat that was chosen opens, on the bot it belongs to', politeChat !== '' && politeBody.botId === lightning.id &&
        (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === lightning.id, politeBody);
      check('and the hello\'s chat is left in the list, empty, for when it is opened', politeList.length === 1 &&
        politeList[0].id !== politeChat && politeHello.messages.length === 0, politeList);
      await post('/api/bots/' + polite.id + '/delete', {});
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await installHold();
      await clearToasts();

      // While the first message of a clean page makes its chat, the bot that is on the page is not deleted: the chat that
      // comes back is made for that bot. No question is asked, the person is told, and the bot stays. Once the chat is made,
      // the bot can be deleted, and its chat goes with it.
      const doomed = await post('/api/bots', { name: 'Not yet gone', instructions: 'Be brief.' });
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 3');
      await installHold();
      await showBot(doomed.id);
      await newPage();
      await clearToasts();
      await holdNext('POST', '/api/chats$');
      await page.type('#input', 'Said while its bot was being deleted');
      await page.enter();
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('#panel-edit');
      await page.waitFor('!' + $('#bot-editor') + '.hidden');
      await page.click('#bot-delete');
      await sleep(500);
      const askedAboutBot = await page.eval('!' + $('#confirm') + '.hidden');
      if (askedAboutBot) await page.click('#confirm-cancel'); // only a page that does not hold back asks
      check('a bot is not deleted while the first message is making its chat: nothing is asked, and the person is told', !askedAboutBot &&
        (await page.eval('[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)')).includes(MAKING) &&
        (await get('/api/state')).bots.some((b) => b.id === doomed.id), askedAboutBot);
      await letGo();
      await settle(page).catch(() => {});
      const doomedChat = await activeChat();
      const doomedBody = doomedChat ? await get('/api/chats/' + doomedChat) : { botId: '', messages: [] };
      check('the chat that was made belongs to that bot, and holds the message once', doomedChat !== '' && doomedBody.botId === doomed.id &&
        doomedBody.messages.filter((m) => m.role === 'user').length === 1, doomedBody);
      await page.click('#bot-delete');
      await page.waitFor('!' + $('#confirm') + '.hidden');
      await page.click('#confirm-ok');
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      check('and once it is made, the bot can be deleted, and its chat goes with it', !(await get('/api/state')).bots.some((b) => b.id === doomed.id) &&
        !(await get('/api/chats')).chats.some((c) => c.id === doomedChat));
      await clearToasts();

      // The same for a team: it is not deleted while the first message of its clean page is making the team's chat.
      const heldTeam = await post('/api/teams', { name: 'Held crew', bots: [lightning.id, claudeBot.id] });
      await reload(page);
      await page.waitFor(count('#team-list .team-btn') + ' === 1');
      await installHold();
      await page.click('#team-list .team-btn[data-team-id="' + heldTeam.id + '"]');
      await page.waitFor('document.querySelector(".team-btn.active") && document.querySelector(".team-btn.active").dataset.teamId === ' + JSON.stringify(heldTeam.id));
      await clearToasts();
      await holdNext('POST', '/api/teams/' + heldTeam.id + '/chats$');
      await page.type('#input', 'Said while its team was being deleted');
      await page.enter();
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('#panel-edit');
      await page.waitFor('!' + $('#team-editor') + '.hidden');
      await page.click('#team-delete');
      await sleep(500);
      const askedAboutTeam = await page.eval('!' + $('#confirm') + '.hidden');
      if (askedAboutTeam) await page.click('#confirm-cancel');
      check('a team is not deleted while the first message is making its chat: nothing is asked, and the person is told', !askedAboutTeam &&
        (await page.eval('[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)')).includes(MAKING) &&
        (await get('/api/state')).teams.some((t) => t.id === heldTeam.id), askedAboutTeam);
      await letGo();
      await settle(page).catch(() => {});
      const heldTeamChat = await activeChat();
      const heldTeamBody = heldTeamChat ? await get('/api/chats/' + heldTeamChat) : { team: '', messages: [] };
      check('the chat that was made is the team\'s, and holds the message once', heldTeamChat !== '' && heldTeamBody.team === heldTeam.id &&
        heldTeamBody.messages.filter((m) => m.role === 'user').length === 1, heldTeamBody);
      await page.click('#team-delete');
      await page.waitFor('!' + $('#confirm') + '.hidden');
      await page.click('#confirm-ok');
      await page.waitFor($('#team-editor') + '.hidden');
      check('and once it is made, the team can be deleted, and its chat goes with it', !(await get('/api/state')).teams.some((t) => t.id === heldTeam.id) &&
        !(await get('/api/chats')).chats.some((c) => c.id === heldTeamChat));
      await clearToasts();

      // A team saved while the first message of a clean page is making its chat joins the rail, and the page stays where it
      // is (as a saved bot does): the chat that comes back is this page's, and the message goes into it.
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await installHold();
      await newPage();
      await holdNext('POST', '/api/chats$');
      await page.type('#input', 'Said while a team was saved');
      await page.enter();
      await page.waitFor('window.__hold.held.length === 1');
      await page.click('#new-team');
      await page.waitFor('!' + $('#team-editor') + '.hidden');
      await page.type('#team-name', 'Saved crew');
      await page.eval('(() => { const lead = ' + $('#team-lead') + '; lead.value = ' + JSON.stringify(lightning.id) + '; lead.dispatchEvent(new Event("change")); })()');
      await page.click('#team-mates input[value="' + claudeBot.id + '"]');
      await page.click('#team-save');
      await page.waitFor($('#team-editor') + '.hidden', 8000);
      await sleep(300);
      check('a team saved while the first message is making its chat joins the rail, and the page stays on the bot it was typed to',
        (await page.eval(count('#team-list .team-btn'))) === 1 && (await page.eval('!document.querySelector(".team-btn.active")')) &&
        (await page.eval('document.querySelector(".bot-btn.active").dataset.botId')) === lightning.id &&
        await page.eval('document.querySelector("#input").value === "Said while a team was saved"'),
        await page.eval('document.querySelector(".team-btn.active") ? "the team is on the page" : "the page stayed"'));
      await letGo();
      await settle(page).catch(() => {});
      const savedCrew = (await get('/api/state')).teams.find((t) => t.name === 'Saved crew') || { id: '' };
      const savedCrewChat = await activeChat();
      const savedCrewBody = savedCrewChat ? await get('/api/chats/' + savedCrewChat) : { botId: '', team: 'none', messages: [] };
      check('and the chat that was made is the bot\'s own, not the team\'s, and holds the message once', savedCrewChat !== '' &&
        savedCrewBody.botId === lightning.id && !savedCrewBody.team && savedCrewBody.messages.filter((m) => m.role === 'user').length === 1, savedCrewBody);
      await post('/api/teams/' + savedCrew.id + '/delete', {});
      await post('/api/chats/' + savedCrewChat + '/delete', {});
      await reload(page);
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      await clearToasts();

      for (const skill of (await get('/api/state')).skills) await post('/api/skills/' + skill.id + '/delete', {});

      // ---- the chats made here go, so the checks after this one start from the same place
      for (const id of [chatOne, chatTwo, seedOne, seedTwo]) await post('/api/chats/' + id + '/delete', {});
      await forgetDrafts();
      check('no errors in the routine and draft steps', page.errors.length === 0, page.errors);
    }

    // ---- updates: this exe is newer than the stand-in's only release
    await page.click('#btn-settings');
    await page.click('#tab-updates');
    await page.click('#update-check');
    await page.waitFor('!' + $('#update-check') + '.disabled && /up to date|latest|newest/i.test(' + textOf('#update-text') + ')', 15000);
    check('with nothing newer, Updates says the app is up to date', await page.eval(
      $('#update-install') + '.hidden && ' + $('#update-pill') + '.hidden && ' + $('#tab-dot') + '.hidden'), await page.eval(textOf('#update-text')));
    await page.layout('settings, updates');
    await page.shot('14-updates');
    await page.escape();

    // ---- Settings holds its top edge: the tab row stays where it is while the tabs change height, and in a short
    // window the card stays inside it, with its Done button
    {
      await page.click('#btn-settings');
      await page.waitFor('!' + $('#settings') + '.hidden');
      const rowTops = [];
      for (const tab of ['claude', 'local', 'tools', 'console', 'sound', 'skills', 'routines', 'updates']) {
        await page.click('#tab-' + tab);
        await sleep(250);
        // measured from the card's own top edge, so the card's entrance motion does not count
        rowTops.push(await page.eval('Math.round(' + $('#settings .tabs') + '.getBoundingClientRect().top - ' +
          $('#settings .modal-card') + '.getBoundingClientRect().top)'));
      }
      check('the Settings tab row stays at the same height on every tab', new Set(rowTops).size === 1, rowTops);
      await page.size(1280, 480);
      await sleep(600);
      const squeezedCard = await page.eval('(() => { const r = ' + $('#settings .modal-card') + '.getBoundingClientRect(); const foot = ' +
        $('#settings .modal-foot') + '.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), footBottom: Math.round(foot.bottom), height: innerHeight }; })()');
      check('in a short window the Settings card stays inside it, with its Done button',
        squeezedCard.top >= 0 && squeezedCard.bottom <= squeezedCard.height && squeezedCard.footBottom <= squeezedCard.height, squeezedCard);
      await page.shot('settings-short');
      await page.size(1280, 820);
      await sleep(400);
      await page.escape();
    }

    // ---- Bot tools in Settings: saved values load, the switches decide what can change, and a time limit of 4
    // is caught on the page before anything is sent
    await post('/api/tools', { enabled: true, files: true, tests: true, testCommand: 'npm test', testSeconds: 90,
      notifications: false });
    await page.click('#btn-settings');
    await page.click('#tab-tools'); // Settings opens on the tab it showed last (Updates here), so ask for this pane
    await page.waitFor('!' + $('#toolsSettings') + '.hidden');
    await page.waitFor($('#toolsTestCommand') + '.value === "npm test"');
    check('the saved tool settings load into the form', await page.eval(
      $('#toolsOn') + '.checked && ' + $('#toolsFiles') + '.checked && ' + $('#toolsTests') + '.checked && !' +
      $('#toolsNotify') + '.checked && ' + $('#toolsTestSeconds') + '.value === "90"'));
    // The web switch was not in that post, so what the form shows is the engine's own default: on
    check('the web switch is on until it is turned off, and says what a page can and cannot be', await page.eval(
      $('#toolsWeb') + '.checked && !' + $('#toolsWeb') + '.disabled && ' + textOf('#toolsWebNote') + '.trim()' +
      ' === "A bot opens only an address you gave it, one a search found, or one a page it already read showed. It can send a search or filter form to that same site. No logins or downloads." && ' +
      $('#toolsWeb') + '.getAttribute("aria-describedby") === "toolsWebNote" && ' +
      '(document.querySelector("label[for=toolsWeb]") || {textContent: ""}).textContent.includes("Let bots open web pages")'),
      await page.eval(textOf('#toolsWebNote')));
    check('the web switch is saved as it stands, and the engine holds it', (await get('/api/tools')).web === true);
    // Likewise for the history switch: the engine's own default is on
    check('the history switch is on until it is turned off, and says who can read which chats', await page.eval(
      $('#toolsHistory') + '.checked && !' + $('#toolsHistory') + '.disabled && ' + textOf('#toolsHistoryNote') + '.trim()' +
      ' === "A bot can search its own other chats and read one, never the chat it is writing in. Only the lead of a team can also look in a teammate\'s chats, and only in the team\'s own chat." && ' +
      $('#toolsHistory') + '.getAttribute("aria-describedby") === "toolsHistoryNote" && ' +
      '(document.querySelector("label[for=toolsHistory]") || {textContent: ""}).textContent.includes("Let bots look back through their old chats")'),
      await page.eval(textOf('#toolsHistoryNote')));
    check('the history switch is saved as it stands, and the engine holds it', (await get('/api/tools')).history === true);
    await page.click('#toolsOn');
    check('with tools off, files, tests, command and time limit are off, notices stay on', await page.eval(
      $('#toolsFiles') + '.disabled && ' + $('#toolsTests') + '.disabled && ' +
      $('#toolsTestCommand') + '.disabled && ' + $('#toolsTestSeconds') + '.disabled && !' +
      $('#toolsNotify') + '.disabled'));
    check('with tools off, the web switch is off too, and it keeps its tick', await page.eval(
      $('#toolsWeb') + '.disabled && ' + $('#toolsWeb') + '.checked'));
    check('with tools off, the history switch is off too, and it keeps its tick', await page.eval(
      $('#toolsHistory') + '.disabled && ' + $('#toolsHistory') + '.checked'));
    await page.layout('settings, tools off');
    await page.eval($('#toolsSettings') + '.scrollIntoView({block: "start"})');
    await page.shot('settings-tools-off');
    await page.click('#toolsOn');
    await page.eval('window.__toolPosts = 0');
    await page.eval('(() => { const send = window.fetch; window.fetch = (url, init) => {' +
      ' if (url === "/api/tools" && init && init.method === "POST") window.__toolPosts += 1;' +
      ' return send(url, init); }; })()');
    await page.type('#toolsTestSeconds', '4');
    await page.click('#toolsSave');
    check('a time limit of 4 is refused on the page, and nothing is sent', await page.eval(
      textOf('#toolsStatus') + ' === "Type a whole number from 5 to 600." && window.__toolPosts === 0'),
      await page.eval(textOf('#toolsStatus')));
    const refused = await post('/api/tools', { testSeconds: 4 });
    check('the server refuses 4 with its own text',
      refused.error === 'The time limit must be from 5 to 600 seconds.', refused);
    await page.type('#toolsTestSeconds', '90');
    await page.click('#toolsSave');
    await page.waitFor(textOf('#toolsStatus') + ' === "Saved."');
    await page.layout('settings, tools');
    await page.eval($('#toolsSettings') + '.scrollIntoView({block: "start"})');
    await page.shot('settings-tools');

    // The web switch on its own: off and saved, the engine holds it (and nothing else changed), the form shows it after
    // the page is loaded again, and on again puts it back
    await page.click('#toolsWeb');
    check('a change to the web switch takes the old "Saved." away', await page.eval(textOf('#toolsStatus') + ' === ""'),
      await page.eval(textOf('#toolsStatus')));
    await page.click('#toolsSave');
    await page.waitFor(textOf('#toolsStatus') + ' === "Saved."');
    const webOff = await get('/api/tools');
    check('the engine holds the web switch as off, and the other settings as they were', webOff.web === false &&
      webOff.enabled === true && webOff.files === true && webOff.tests === true && webOff.testCommand === 'npm test' &&
      webOff.testSeconds === 90 && webOff.notifications === false, webOff);
    await reload(page);
    await page.click('#btn-settings');
    await page.click('#tab-tools');
    await page.waitFor('!' + $('#toolsSettings') + '.hidden');
    await page.waitFor($('#toolsTestCommand') + '.value === "npm test"');
    check('a page loaded again shows the web switch off, and the others as saved', await page.eval(
      '!' + $('#toolsWeb') + '.checked && !' + $('#toolsWeb') + '.disabled && ' + $('#toolsOn') + '.checked && ' +
      $('#toolsFiles') + '.checked && ' + $('#toolsTests') + '.checked'));
    await page.shot('settings-tools-web-off');
    await page.click('#toolsWeb');
    await page.click('#toolsSave');
    await page.waitFor(textOf('#toolsStatus') + ' === "Saved."');
    check('turned on again, the engine holds it as on', (await get('/api/tools')).web === true);

    // The history switch on its own, the same way: off and saved, the engine holds it and nothing else changed, a page
    // loaded again shows it off (and the web switch on), and on again puts it back
    await page.click('#toolsHistory');
    await page.click('#toolsSave');
    await page.waitFor(textOf('#toolsStatus') + ' === "Saved."');
    const historyOff = await get('/api/tools');
    check('the engine holds the history switch as off, and the other settings as they were', historyOff.history === false &&
      historyOff.web === true && historyOff.enabled === true && historyOff.files === true && historyOff.tests === true &&
      historyOff.testCommand === 'npm test' && historyOff.testSeconds === 90 && historyOff.notifications === false, historyOff);
    await reload(page);
    await page.click('#btn-settings');
    await page.click('#tab-tools');
    await page.waitFor('!' + $('#toolsSettings') + '.hidden');
    await page.waitFor($('#toolsTestCommand') + '.value === "npm test"');
    check('a page loaded again shows the history switch off, the web switch on and the others as saved', await page.eval(
      '!' + $('#toolsHistory') + '.checked && !' + $('#toolsHistory') + '.disabled && ' + $('#toolsWeb') + '.checked && ' +
      $('#toolsOn') + '.checked && ' + $('#toolsFiles') + '.checked && ' + $('#toolsTests') + '.checked'));
    await page.click('#toolsHistory');
    await page.click('#toolsSave');
    await page.waitFor(textOf('#toolsStatus') + ' === "Saved."');
    check('turned on again, the engine holds the history switch as on', (await get('/api/tools')).history === true);

    // ---- All bots answer through the Console agent (Settings, Console): the switch, what is saved, and what the page shows
    await page.click('#btn-settings');
    await page.click('#tab-console');
    await page.waitFor('!' + $('#consolePane') + '.hidden');
    check('the Console tab starts with the switch off, and says every bot answers the usual way', await page.eval(
      $('#allBotsOn') + '.checked === false && ' + $('#allBotsFind') + '.disabled && ' + $('#allBotsAgent') + '.disabled && ' +
      textOf('#allBotsSummary') + ' === "Off. Each bot answers the way it always did: through Claude with its own model, unless the bot has its own Console agent."'));
    await page.click('#allBotsOn');
    check('with the switch on, Find and both choices work', await page.eval(
      '!' + $('#allBotsFind') + '.disabled && !' + $('#allBotsAgent') + '.disabled && !' + $('#allBotsEnv') + '.disabled'));
    await page.click('#allBotsSave');
    check('on with nothing chosen is refused on the page, and nothing is saved', await page.eval(
      textOf('#allBotsStatus') + ' === "Press Find, then pick an agent and an environment."'),
      await page.eval(textOf('#allBotsStatus')));
    const stillOff = await get('/api/console/default');
    check('the refused save did not change the saved choice', stillOff.allBots === false, stillOff);
    // The form still holds what was typed and not saved, and the page keeps that on a new open. So the page is loaded
    // again first, and the choice that is saved is what the form shows.
    await reload(page);
    await post('/api/console/default', { allBots: true, agentId: 'agent_011CZxLightning', environmentId: 'env_011CZxCloud',
      agentName: 'Lightning' });
    await page.click('#btn-settings');
    await page.click('#tab-console');
    await page.waitFor($('#allBotsOn') + '.checked', 8000);
    check('a saved choice shows on the next open, with its name', await page.eval(
      textOf('#allBotsSummary') + ' === "On. Every bot answers through Lightning, except a team chat and a model on this PC."'),
      await page.eval(textOf('#allBotsSummary')));
    // Before any Find the saved agent is a choice by the name it was saved with, and the environment (no name is saved for
    // it) by its id: the form never shows an agent as a string of letters and digits it was saved with.
    const labelsOf = (agentId, envId) => page.eval('(() => { const label = (id) => { const s = document.querySelector(id); return s.options[s.selectedIndex].textContent; }; ' +
      'return label(' + JSON.stringify(agentId) + ') + "|" + label(' + JSON.stringify(envId) + '); })()');
    check('the saved agent is a choice by its name and the saved environment by its id, before any Find', (await labelsOf('#allBotsAgent', '#allBotsEnv')) ===
      'Lightning|env_011CZxCloud', await labelsOf('#allBotsAgent', '#allBotsEnv'));
    await page.layout('settings, console');
    await page.eval($('#consolePane') + '.scrollIntoView({block: "start"})');
    await page.shot('settings-console');
    await page.click('#settings [data-close]');
    await page.waitFor('' + $('#settings') + '.hidden');
    check('the header names the Console agent that answers this chat', await page.eval(
      textOf('#head-sub') + '.includes("Console: Lightning")'), await page.eval(textOf('#head-sub')));
    check('Think and Search show as not for Console bots', await page.eval(
      $('#btnThink') + '.getAttribute("aria-disabled") === "true" && ' + $('#btnSearch') + '.getAttribute("aria-disabled") === "true"'));
    await page.click('#btn-settings');
    await page.click('#tab-console');
    await page.waitFor($('#allBotsOn') + '.checked', 8000);
    await page.click('#allBotsOn');
    await page.click('#allBotsSave');
    await page.waitFor(textOf('#allBotsStatus') + ' === "Saved. Every bot answers the usual way again."', 8000);
    check('switched off, the saved choice is off and the summary says so', await page.eval(
      textOf('#allBotsSummary') + ' === "Off. Each bot answers the way it always did: through Claude with its own model, unless the bot has its own Console agent."'));
    await page.click('#settings [data-close]');
    await page.waitFor('' + $('#settings') + '.hidden');
    check('the header goes back to the Claude model, and Think and Search are usable again', await page.eval(
      textOf('#head-sub') + '.includes("Console:") === false && ' + $('#btnThink') + '.getAttribute("aria-disabled") === "false"'),
      await page.eval(textOf('#head-sub')));

    // ---- Demos: three read-only examples on the empty page. Watching one sends and saves nothing. "Make" opens a new bot
    // or team editor with the example's companion filled in, and nothing is saved until the person saves it.
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    check('the empty page shows three examples, named as their cards say', await page.eval(
      count('#demo-cards .demo-card') + ' === 3 && [...document.querySelectorAll("#demo-cards .demo-card-title")]' +
      '.map((e) => e.textContent).join("|") === "Homework helper|Day planner|Game team project"'));
    const chatsBefore = (await get('/api/chats')).chats.length;
    const botsBefore = (await get('/api/state')).bots.length;
    await page.click('#demo-cards [data-demo="homework"]');
    await page.waitFor('!' + $('#demo-viewer') + '.hidden', 5000);
    check('watching an example shows it as a read-only conversation with its banner', await page.eval(
      textOf('#demo-title') + ' === "Homework helper" && ' + count('#demo-log .demo-line') + ' === 8 && ' +
      count('#demo-log .from-you') + ' === 4 && ' + count('#demo-log .from-bot') + ' === 4 && ' +
      textOf('#demo-banner') + ' === "This is an example. Nothing is sent to Claude and nothing is saved." && ' +
      textOf('#demo-log .demo-who') + ' === "Study Buddy" && ' + textOf('#demo-make') + ' === "Make a bot like this"'),
      await page.eval(textOf('#demo-title') + ' + " / " + ' + count('#demo-log .demo-line')));
    check('watching an example creates no chat and no bot', (await get('/api/chats')).chats.length === chatsBefore &&
      (await get('/api/state')).bots.length === botsBefore);
    await page.layout('demo viewer');
    await page.shot('demo-homework');
    await page.click('#demo-make');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('"Make a bot like this" opens a new bot filled in from its companion', await page.eval(
      $('#demo-viewer') + '.hidden && ' + $('#bot-title') + '.textContent === "New bot" && ' +
      $('#bot-name') + '.value.startsWith("Study Buddy")'), await page.eval($('#bot-name') + '.value'));
    check('the example bot is not saved until the person saves it', (await get('/api/state')).bots.length === botsBefore);
    await page.click('#bot-editor [data-close]');
    await page.waitFor($('#bot-editor') + '.hidden');
    await page.click('#demo-cards [data-demo="planner"]');
    await page.waitFor('!' + $('#demo-viewer') + '.hidden', 5000);
    check('the planner example has eight lines and its bot is Goal Planner', await page.eval(
      count('#demo-log .demo-line') + ' === 8 && ' + textOf('#demo-log .demo-who') + ' === "Goal Planner"'));
    await page.escape();
    await page.waitFor($('#demo-viewer') + '.hidden');
    check('Escape closes an example', await page.eval($('#demo-viewer') + '.hidden === true'));
    const teamsBefore = (await get('/api/state')).teams.length;
    await page.click('#demo-cards [data-demo="game-team"]');
    await page.waitFor('!' + $('#demo-viewer') + '.hidden', 5000);
    check('the team example has seven lines from three named bots, in the order they speak', await page.eval(
      count('#demo-log .demo-line') + ' === 7 && [...new Set([...document.querySelectorAll("#demo-log .demo-who")]' +
      '.map((e) => e.textContent))].join("|") === "Game Master|Art Guide|Code Coach" && ' +
      textOf('#demo-make') + ' === "Make a team like this"'));
    await page.shot('demo-team');
    await page.click('#demo-make');
    await page.waitFor('!' + $('#team-editor') + '.hidden');
    check('"Make a team like this" opens the team editor, and no team is saved yet', (await get('/api/state')).teams.length === teamsBefore &&
      await page.eval($('#demo-viewer') + '.hidden'));
    await page.click('#team-editor [data-close]');
    await page.waitFor($('#team-editor') + '.hidden');
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    await page.layout('examples on the empty page');
    await page.shot('demo-gallery');

    // ---- Share a bot: a file fills in a new bot's form (nothing is saved until Save); a saved bot is written to a file that
    // holds its own words and no key, chat, note or team
    const pickFile = (text, fileName) => page.eval(
      '(() => { const dt = new DataTransfer(); dt.items.add(new File([' + JSON.stringify(text) + '], ' +
      JSON.stringify(fileName) + ', { type: "application/json" })); const input = document.querySelector("#bot-import-file");' +
      ' input.files = dt.files; input.dispatchEvent(new Event("change")); return true; })()');
    await page.click('#new-bot');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('a new bot can be filled in from a file, and cannot be exported yet', await page.eval(
      '!' + $('#bot-import') + '.hidden && ' + $('#bot-export') + '.hidden'));
    const botsBeforeShare = (await get('/api/state')).bots.length;
    await pickFile(JSON.stringify({ format: 'aether-bot', version: 1, bot: { name: 'Probe Shared Bot', color: 'violet',
      icon: 'book', instructions: 'Be kind to the reader.', starters: ['Say hi'], proactive: false, lightning: false,
      role: 'tutor', autonomy: 'full' } }), 'Shared.aether-bot.json');
    await page.waitFor($('#bot-name') + '.value === "Probe Shared Bot"', 5000);
    check('the file fills in the name, colour, icon, instructions and starter buttons', await page.eval(
      $('#bot-instructions') + '.value === "Be kind to the reader." && ' + $('#bot-starters') + '.value === "Say hi" && ' +
      $('#bot-editor') + '.hidden === false && ' + textOf('#bot-companion-said') +
      '.includes("Filled in from the file Shared.aether-bot.json")'), await page.eval(textOf('#bot-companion-said')));
    check('and its role and level are picked: Tutor, and Full lit', await page.eval(
      $('#bot-role') + '.value === "tutor" && ' + $('#bot-autonomy .autonomy-card.on') + '.dataset.level === "full" && ' +
      textOf('#bot-instructions-hint') + ' === "Your own words. Reset to default puts back the default for the Tutor role."'));
    check('the file is not saved until Save is pressed', (await get('/api/state')).bots.length === botsBeforeShare);
    await pickFile(JSON.stringify({ format: 'aether-bot', version: 1, bot: { name: 'Other', color: 'pink', icon: 'bolt',
      instructions: '', starters: [], proactive: false, lightning: false } }), 'Bad.aether-bot.json');
    await page.waitFor(textOf('#bot-msg') + ' !== ""', 5000);
    check('a file with a colour Aether does not have is refused, and the form keeps what it had', await page.eval(
      textOf('#bot-msg') + ' === "The colour \\"pink\\" is not one Aether has." && ' + $('#bot-name') + '.value === "Probe Shared Bot"'),
      await page.eval(textOf('#bot-msg')));
    await pickFile(JSON.stringify({ format: 'aether-bot', version: 1, bot: { name: 'Other', color: 'rose', icon: 'bolt',
      instructions: '', starters: [], proactive: false, lightning: false, role: 'wizard' } }), 'Wizard.aether-bot.json');
    await page.waitFor(textOf('#bot-msg') + ' === "The role \\"wizard\\" is not one Aether has."', 5000);
    check('a file with a role Aether does not have is refused, and the form keeps its role and level', await page.eval(
      $('#bot-name') + '.value === "Probe Shared Bot" && ' + $('#bot-role') + '.value === "tutor" && ' + $('#bot-autonomy .autonomy-card.on') + '.dataset.level === "full"'),
      await page.eval(textOf('#bot-msg')));
    await page.click('#bot-save');
    await page.waitFor($('#bot-editor') + '.hidden');
    const savedShared = (await get('/api/state')).bots.find((b) => b.name === 'Probe Shared Bot');
    check('Save adds the imported bot, with its instructions and starter buttons', (await get('/api/state')).bots.length === botsBeforeShare + 1 &&
      !!savedShared && savedShared.instructions === 'Be kind to the reader.' && savedShared.starters.join() === 'Say hi',
      savedShared);
    check('and its role and level', !!savedShared && savedShared.role === 'tutor' && savedShared.autonomy === 'full', savedShared);
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('a saved bot of your own can be exported, and cannot be imported over', await page.eval(
      '!' + $('#bot-export') + '.hidden && ' + $('#bot-import') + '.hidden'));
    await page.eval('(() => { window.__exported = null; const real = URL.createObjectURL.bind(URL); ' +
      'URL.createObjectURL = (blob) => { blob.text().then((t) => { window.__exported = t; }); return real(blob); }; return true; })()');
    await page.click('#bot-export');
    await page.waitFor('window.__exported !== null', 5000);
    const exported = await page.eval('window.__exported');
    const shared = JSON.parse(exported);
    check('the export holds the bot\'s own words and no key, chat, note or team', shared.format === 'aether-bot' &&
      shared.version === 1 && shared.bot.name === 'Probe Shared Bot' && shared.bot.instructions === 'Be kind to the reader.' &&
      shared.bot.role === 'tutor' && shared.bot.autonomy === 'full' &&
      !/sk-ant|apiKey|"chats"|"memory"|"consoleAgent"|"teams"|"teamId"/.test(exported), exported.slice(0, 200));
    await page.click('#bot-editor [data-close]');
    await page.waitFor($('#bot-editor') + '.hidden');

    // The bot this section saved goes again, so the later sections see the bots they expect.
    await page.click('#bot-list .bot-btn[data-bot-id="' + savedShared.id + '"]');
    await page.waitFor($('.bot-btn.active') + '.dataset.botId === ' + JSON.stringify(savedShared.id));
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    await page.click('#bot-delete');
    await page.waitFor('!' + $('#confirm') + '.hidden');
    await page.click('#confirm-ok');
    await page.waitFor(count('#bot-list .bot-btn') + ' === ' + botsBeforeShare);
    check('the shared bot is deleted again, and the rail is as it was before the section', (await get('/api/state')).bots.length === botsBeforeShare &&
      !(await get('/api/state')).bots.some((b) => b.id === savedShared.id));

    // ---- Sound in Settings: the volume shows as a percentage, and the switch is kept
    await page.eval('(() => { const s = ' + $('#soundVolume') + '; s.value = "30";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true}));' +
      ' s.dispatchEvent(new Event("change", {bubbles: true})); })()');
    check('the volume label shows the percentage', await page.eval(textOf('#soundVolumeLabel') + ' === "30%"'));
    await page.click('#soundOn');
    check('switching sound off stores muted true', await page.eval(
      'JSON.parse(localStorage.getItem("aether.sound")).muted === true'));
    await page.click('#soundOn');
    check('switching sound on again stores muted false', await page.eval(
      'JSON.parse(localStorage.getItem("aether.sound")).muted === false'));
    check('the engine holds the sound settings as the page does', await prefAgrees('aether.sound'), await pageHolds('aether.sound'));
    await page.eval('(() => { const s = ' + $('#soundVolume') + '; s.value = "50";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await page.layout('settings, sound');
    await page.eval($('#soundSettings') + '.scrollIntoView({block: "start"})');
    await page.shot('settings-sound');

    // Back to the defaults: tools on, files on, tests off, no command, 60 seconds, notices on
    await post('/api/tools', { enabled: true, files: true, tests: false, testCommand: '', testSeconds: 60,
      notifications: true });
    await page.escape();

    // ---- a notice from a bot shows as a toast (the [tool-notify] marker makes the fake Claude send one)
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    const toastShown = '[...document.querySelectorAll("#toast .toast-item")].some((t) => {' +
      ' const title = t.querySelector("strong.toast-title");' +
      ' const text = t.querySelector(".toast-text");' +
      ' return !!title && !!text && title.textContent === "Plan ready" &&' +
      ' text.textContent === "The plan is ready to read."; })';
    await page.type('#input', '[tool-notify] tell me when the plan is ready');
    await page.enter();
    await page.waitFor(toastShown, 20000).catch(() => {});
    check('a notice from a bot shows as a toast with its title and text', await page.eval(toastShown));
    await page.shot('toast');
    await settle(page);

    // ---- Read aloud: a button under every reply that has words, one reply read at a time, and the Voice settings.
    // The page talks to a speech engine of our own (SPEECH_STUB). said() is what it was asked to say, in order, and
    // window.__speech.finish() and fail() end the piece being said, the way a real engine does.
    { // (a block of its own, so the names below stay in these steps)
      const said = () => page.eval('window.__speech.heard()');
      const speechLog = () => page.eval('window.__speech.log()');
      const readButtons = () => page.eval('[...document.querySelectorAll("#thread .read-aloud")].map((b) => b.textContent).join()');
      // A wait that runs out is not an error here: the check after it fails and says what it saw.
      const waitQuietly = (expression, ms) => page.waitFor(expression, ms).catch(() => false);
      const startedSaying = (n) => waitQuietly('window.__speech.heard().length === ' + n, 4000);
      const openSound = async () => {
        await page.click('#btn-settings');
        await page.click('#tab-sound');
        await page.waitFor('!' + $('#soundSettings') + '.hidden');
      };
      const pickVoice = (name) => page.eval('(() => { const s = ' + $('#voicePick') + '; s.value = ' + JSON.stringify(name) +
        '; s.dispatchEvent(new Event("change", {bubbles: true})); return s.value; })()');
      const pickRate = (value) => page.eval('(() => { const s = ' + $('#voiceRate') + '; s.value = ' + JSON.stringify(String(value)) +
        '; s.dispatchEvent(new Event("input", {bubbles: true})); s.dispatchEvent(new Event("change", {bubbles: true})); return s.value; })()');
      const lastReplyText = async (chatId) =>
        ((await get('/api/chats/' + chatId)).messages.filter((m) => m.role === 'assistant').pop() || {}).text || '';
      const piecesFor = (text) => VOICE.piecesOf(VOICE.spokenText(text));
      const savedVoice = () => page.eval('localStorage.getItem("aether.voice.v1")');
      const toastTexts = () => page.eval('[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)');
      const clearToasts = () => page.eval('document.querySelectorAll("#toast .toast-item").forEach((t) => t.click())');
      // Opens a chat of the bot these steps run with (a page loaded again may start on another bot).
      const readBot = await page.eval('document.querySelector(".bot-btn.active").dataset.botId');
      const openChatNamed = async (id) => {
        await page.eval(`(() => { const b = document.querySelector('.bot-btn[data-bot-id="${readBot}"]');
          if (b && !b.classList.contains('active')) b.click(); })()`);
        await page.waitFor(`!!document.querySelector('.chat-item[data-id="${id}"]')`, 8000);
        await page.click('.chat-item[data-id="' + id + '"]');
        await page.waitFor('document.querySelector(".chat-item.active") && document.querySelector(".chat-item.active").dataset.id === ' + JSON.stringify(id));
        await sleep(250);
      };

      // Another chat of this bot, to open while a reply is being read
      await newPage();
      await ask(page, 'a second chat for the read aloud steps');
      const otherChat = (await get('/api/chats')).chats.find((c) => /second chat for the read aloud/.test(c.title)).id;
      await newPage();
      await page.eval('window.__speech.clear()');
      await ask(page, '[markdown] read me the plan');
      const planChat = (await get('/api/chats')).chats.find((c) => /read me the plan/.test(c.title)).id;
      const planPieces = piecesFor(await lastReplyText(planChat));
      const footNow = await page.eval(`(() => {
        const names = [...${lastReply}.querySelectorAll('.msg-foot .act')].map((b) => b.textContent).join();
        return names + '|' + document.querySelectorAll('#thread .msg.user .read-aloud').length + '|' + document.querySelectorAll('#thread .read-aloud').length;
      })()`);
      check('a finished reply has Read aloud after Copy, then Save as skill, then Regenerate, and your own message has none',
        footNow === 'Copy,Read aloud,Save as skill,Regenerate|0|1', footNow);
      check('the page has the stand-in speech engine, with three voices and nothing said yet',
        await page.eval('window.__speech.voices.length === 3 && window.__speech.heard().length === 0'));
      check('the reply is cut into short pieces for the engine', planPieces.length >= 8 &&
        planPieces.every((p) => p.length > 0 && p.length <= VOICE.MAX_PIECE_CHARS), planPieces);

      await page.click('#thread .read-aloud');
      await startedSaying(1);
      const first = await page.eval(`(() => { const b = document.querySelector('#thread .read-aloud'); return {
        text: b.textContent, on: b.classList.contains('on'), speaking: window.__speech.synth.speaking,
        said: window.__speech.heard(), bars: getComputedStyle(b, '::before').animationName }; })()`);
      check('Read aloud gives the engine the first piece, and the button says Stop reading with moving bars',
        first.text === 'Stop reading' && first.on && first.speaking && first.said.join('|') === planPieces[0] &&
        first.bars === 'speak-bars', first);
      await page.layout('a reply being read aloud');
      await page.shot('read-aloud-on');

      // the pieces go to the engine one at a time, each when the one before has ended
      let order = '';
      for (let i = 1; i < planPieces.length && !order; i++) {
        await page.eval('window.__speech.finish()');
        await startedSaying(i + 1);
        await sleep(30); // a second piece sent at the same time would show up now
        const heard = await said();
        if (heard.length !== i + 1 || heard[i] !== planPieces[i]) order = 'piece ' + i + ': ' + JSON.stringify(heard);
      }
      await page.eval('window.__speech.finish()');
      await page.waitFor('document.querySelector("#thread .read-aloud").textContent === "Read aloud"', 3000);
      const allSaid = await said();
      check('the ' + planPieces.length + ' pieces are said one at a time, in order, and the button goes back after the last',
        !order && allSaid.join('|') === planPieces.join('|') && await page.eval('!window.__speech.synth.speaking && ' +
        '!document.querySelector("#thread .read-aloud").classList.contains("on")'), order || allSaid);
      const spoken = allSaid.join(' ');
      check('what is said has no markup marks, no web address and none of the code, and says a code block was skipped',
        !/[#*`|<>[\]]/.test(spoken) && !/https?:|javascript:/.test(spoken) && !/def greet|return f/.test(spoken) &&
        spoken.includes('Code block skipped.') && spoken.includes('a link') && spoken.startsWith('Launch plan. Here is bold text'), spoken);

      // Stop reading
      await page.eval('window.__speech.clear()');
      await page.click('#thread .read-aloud');
      await startedSaying(1);
      await page.click('#thread .read-aloud');
      const stopped = await page.eval(`(() => { const log = window.__speech.log(); const b = document.querySelector('#thread .read-aloud');
        return { last: log[log.length - 1], text: b.textContent, on: b.classList.contains('on'),
          speaking: window.__speech.synth.speaking, late: window.__speech.finish() }; })()`);
      await sleep(120);
      check('Stop reading stops at once: the engine is cancelled, the button goes back and nothing more is said',
        stopped.last.cancel === true && stopped.text === 'Read aloud' && !stopped.on && !stopped.speaking && stopped.late === false &&
        (await said()).length === 1, stopped);

      // a second reply, and a button on each
      await ask(page, 'say hello');
      const helloPieces = piecesFor(await lastReplyText(planChat));
      check('every reply has its own button: two, both saying Read aloud', await readButtons() === 'Read aloud,Read aloud', await readButtons());
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(1);
      check('the older reply\'s button reads that reply, and only that button changes',
        await readButtons() === 'Stop reading,Read aloud' && (await said())[0] === planPieces[0], await readButtons());
      await page.eval('document.querySelectorAll("#thread .read-aloud")[1].click()');
      await startedSaying(2);
      check('the newer reply\'s button stops the first reading and starts its own: one reading at a time',
        await readButtons() === 'Read aloud,Stop reading' && (await said())[1] === helloPieces[0] &&
        await page.eval('window.__speech.synth.speaking === true'), await said());
      await page.eval('document.querySelectorAll("#thread .read-aloud")[1].click()');

      // Voice settings
      await openSound();
      const pane = await page.eval(`(() => ({
        options: [...${$('#voicePick')}.options].map((o) => o.textContent).join('|'), picked: ${$('#voicePick')}.value,
        rate: ${$('#voiceRate')}.value, label: ${textOf('#voiceRateLabel')}, auto: ${$('#voiceAuto')}.checked,
        off: ['#voicePick', '#voiceRate', '#voiceAuto', '#voiceTry'].map((id) => document.querySelector(id).disabled).join(),
        note: ${textOf('#voiceNote')}, try: ${textOf('#voiceTry')} }))()`);
      check('Settings > Sound has the Read aloud part: Automatic and the three voices, 1x, automatic reading off, nothing greyed out',
        pane.options === 'Automatic|Probe Voice One (en-US)|Probe Voice Two (en-GB)|Probe Voz (es-ES)' && pane.picked === '' &&
        pane.rate === '1' && pane.label === '1×' && pane.auto === false && pane.off === 'false,false,false,false' &&
        pane.note === '' && pane.try === 'Try this voice', pane);
      await page.layout('settings, sound with read aloud');
      await page.eval($('#voiceNote') + '.scrollIntoView({block: "end"})');
      await page.shot('settings-voice');
      await pickVoice('Probe Voice Two');
      await pickRate('1.5');
      check('the voice and the speed are saved in the browser, and the speed label says 1.5×',
        await savedVoice() === '{"voice":"Probe Voice Two","rate":1.5,"auto":false}' && await page.eval(textOf('#voiceRateLabel')) === '1.5×',
        await savedVoice());

      // Try this voice
      await page.eval('window.__speech.clear()');
      await page.click('#voiceTry');
      await startedSaying(1);
      const tryOne = await page.eval(`(() => ({ text: ${textOf('#voiceTry')}, on: ${$('#voiceTry')}.classList.contains('on'),
        said: window.__speech.said() }))()`);
      check('Try this voice says the sample with the chosen voice and speed, and the button says Stop',
        tryOne.text === 'Stop' && tryOne.on && tryOne.said.length === 1 && tryOne.said[0].say === VOICE.SAMPLE &&
        tryOne.said[0].voice === 'Probe Voice Two' && tryOne.said[0].lang === 'en-GB' && tryOne.said[0].rate === 1.5, tryOne);
      await pickVoice('Probe Voz');
      await startedSaying(2);
      await pickRate('0.75');
      await startedSaying(3);
      const tryAgain = await page.eval('window.__speech.said()');
      check('a voice or a speed picked while the sample plays starts it again with the new choice',
        tryAgain.length === 3 && tryAgain[1].voice === 'Probe Voz' && tryAgain[1].lang === 'es-ES' && tryAgain[1].rate === 1.5 &&
        tryAgain[2].voice === 'Probe Voz' && tryAgain[2].rate === 0.75 && tryAgain.every((s) => s.say === VOICE.SAMPLE), tryAgain);
      await page.click('#voiceTry');
      check('the Stop button ends the sample and says Try this voice again', await page.eval(
        textOf('#voiceTry') + ' === "Try this voice" && !' + $('#voiceTry') + '.classList.contains("on") && !window.__speech.synth.speaking'));
      await page.click('#voiceTry');
      await startedSaying(4);
      await page.escape();
      check('closing Settings stops the sample', await page.eval('!window.__speech.synth.speaking && ' +
        textOf('#voiceTry') + ' === "Try this voice" && ' + $('#settings') + '.hidden'));

      // the chosen voice and speed reach a reply
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[1].click()');
      await startedSaying(1);
      const reply = (await page.eval('window.__speech.said()'))[0];
      check('a reply is read with the voice and the speed from Settings',
        reply.voice === 'Probe Voz' && reply.lang === 'es-ES' && reply.rate === 0.75 && reply.say === helloPieces[0], reply);

      // the things that must stop a reading
      check('a new message stops the reading', await (async () => {
        await page.type('#input', 'and again');
        await page.enter();
        await waitQuietly('!window.__speech.synth.speaking', 3000);
        await settle(page);
        return await page.eval('!window.__speech.synth.speaking') && (await readButtons()).split(',').every((t) => t === 'Read aloud');
      })(), await readButtons());
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(1);
      await page.eval('[...document.querySelectorAll("#thread .act")].find((b) => b.textContent === "Regenerate").click()');
      await waitQuietly('!window.__speech.synth.speaking', 3000);
      await settle(page);
      check('Regenerate stops the reading', await page.eval('!window.__speech.synth.speaking') &&
        (await readButtons()).split(',').every((t) => t === 'Read aloud'), await readButtons());
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(1);
      await openChatNamed(otherChat);
      await waitQuietly('!window.__speech.synth.speaking', 3000);
      check('opening another chat stops the reading', await page.eval('!window.__speech.synth.speaking'));
      await openChatNamed(planChat);
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(1);
      await page.click('#new-chat');
      await page.waitFor($('#empty') + '.hidden === false');
      check('a clean page for a new chat stops the reading', await page.eval('!window.__speech.synth.speaking'));

      // a next-step button sends a message as well, so it stops the reading too
      await newPage();
      await ask(page, '[next] read me the choices');
      await page.waitFor(count('#thread .next-btn') + ' === 3', 4000);
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelector("#thread .read-aloud").click()');
      await startedSaying(1);
      await page.eval('document.querySelector("#thread .next-btn").click()');
      await waitQuietly('!window.__speech.synth.speaking', 3000);
      await settle(page);
      check('a next-step button stops the reading', await page.eval('!window.__speech.synth.speaking') &&
        (await readButtons()).split(',').every((t) => t === 'Read aloud'), await readButtons());

      // a reply that is only a line across the page has nothing to read: the button says so and the engine hears nothing
      await openChatNamed(otherChat);
      await ask(page, '[rule] hush');
      await clearToasts();
      await page.eval('window.__speech.clear()');
      await page.eval('[...document.querySelectorAll("#thread .read-aloud")].pop().click()');
      await sleep(300);
      check('a reply with nothing to say says so in a notice, and the engine hears nothing',
        (await toastTexts()).includes('There are no words to read in that reply.') && (await said()).length === 0 &&
        (await readButtons()).split(',').every((t) => t === 'Read aloud'), [await toastTexts(), await said()]);
      await clearToasts();

      // an engine that fails says so; its own cancel is not a failure
      await openChatNamed(planChat);
      await clearToasts();
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(1);
      await page.eval('window.__speech.fail("canceled")');
      await sleep(150);
      check('an engine that drops the piece (reports canceled) frees the button and says nothing',
        (await toastTexts()).length === 0 && await page.eval('document.querySelectorAll("#thread .read-aloud")[0].textContent === "Read aloud"'),
        await toastTexts());
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(2);
      await page.eval('window.__speech.fail("synthesis-failed")');
      await waitQuietly('document.querySelectorAll("#toast .toast-text").length === 1', 3000);
      check('an engine that fails says so in a notice, and the button goes back',
        (await toastTexts())[0] === 'Reading aloud did not work. Pick another voice in Settings, under Sound.' &&
        await page.eval('document.querySelectorAll("#thread .read-aloud")[0].textContent === "Read aloud"'), await toastTexts());
      await clearToasts();

      // Read new replies aloud
      await openSound();
      await page.click('#voiceAuto');
      check('Read new replies aloud is saved with the voice and the speed',
        await savedVoice() === '{"voice":"Probe Voz","rate":0.75,"auto":true}', await savedVoice());
      await page.escape();
      await page.eval('window.__speech.clear()');
      await ask(page, 'say hi to me');
      await startedSaying(1);
      const hiPieces = piecesFor(await lastReplyText(planChat));
      const auto = await page.eval(`(() => ({ said: window.__speech.said(), buttons: [...document.querySelectorAll('#thread .read-aloud')].map((b) => b.textContent).join() }))()`);
      check('with the switch on, a reply that ended well is read by itself, with the chosen voice, and its button says Stop reading',
        auto.said.length > 0 && auto.said[0].say === hiPieces[0] && auto.said[0].voice === 'Probe Voz' && auto.said[0].rate === 0.75 &&
        auto.buttons.endsWith(',Stop reading') && auto.buttons.split(',').slice(0, -1).every((t) => t === 'Read aloud'), auto);
      await page.eval('window.__speech.clear()');
      await ask(page, '[error-rate] go');
      check('a reply that failed is not read by itself', (await said()).length === 0, await said());
      await page.type('#input', '[long] count slowly');
      await page.enter();
      await page.waitFor(lastReply + '.textContent.includes("Part 03")', 20000);
      await page.click('#btn-send');
      await settle(page);
      await sleep(300);
      check('a reply that was stopped is not read by itself', (await said()).length === 0 && await page.eval(
        '!!' + lastReply + '.querySelector(".tag.stopped")'), await said());
      await openChatNamed(otherChat);
      await sleep(500);
      check('a chat opened later is not read by itself', (await said()).length === 0, await said());
      await openChatNamed(planChat);
      await openSound();
      await page.click('#voiceAuto');
      check('switching it off is saved', await savedVoice() === '{"voice":"Probe Voz","rate":0.75,"auto":false}', await savedVoice());
      check('the engine holds the same voice settings, so a restart keeps them', await prefIs('aether.voice.v1', '{"voice":"Probe Voz","rate":0.75,"auto":false}'),
        (await prefsNow())['aether.voice.v1']);
      await page.escape();
      await page.eval('window.__speech.clear()');
      await ask(page, 'say hi once more');
      await sleep(500);
      check('with the switch off a new reply is not read', (await said()).length === 0, await said());

      // a voice that arrives after the page opened joins the list; the saved voice is kept after a reload
      await openSound();
      await page.eval('window.__speech.addVoice({ name: "Late Voice", lang: "en-US", default: false })');
      check('a voice that arrives late (the engine says so) joins the list',
        await page.eval('[...' + $('#voicePick') + '.options].map((o) => o.textContent).pop()') === 'Late Voice (en-US)' &&
        await page.eval($('#voicePick') + '.value') === 'Probe Voz');
      await page.eval('window.__speech.addVoice({ name: "Microsoft Zira - English (United States)", lang: "en-US", default: false })');
      check('a voice named the way Windows names them is listed as it is, without its language added again',
        await page.eval('[...' + $('#voicePick') + '.options].map((o) => o.textContent).pop()') === 'Microsoft Zira - English (United States)');
      await page.escape();
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(1);
      await reload(page);
      const afterReload = await speechLog();
      check('a refresh in the middle of a reading stops the voice',
        afterReload.length >= 2 && afterReload.some((e) => 'say' in e) && afterReload[afterReload.length - 1].cancel === true, afterReload);
      await openSound();
      check('after the refresh the saved voice and speed are still chosen', await page.eval(
        $('#voicePick') + '.value === "Probe Voz" && ' + $('#voiceRate') + '.value === "0.75" && ' + textOf('#voiceRateLabel') + ' === "0.75×"'));
      await page.escape();

      // saved settings that are damaged, or name a voice this PC does not have
      await putPref('aether.voice.v1', '{{{ not json');
      await reload(page);
      await openSound();
      check('damaged saved settings give the usual ones', await page.eval(
        $('#voicePick') + '.value === "" && ' + $('#voiceRate') + '.value === "1" && !' + $('#voiceAuto') + '.checked'));
      await page.escape();
      await putPref('aether.voice.v1', JSON.stringify({ voice: 'Voice From Another PC', rate: 1, auto: false }));
      await reload(page);
      await openChatNamed(planChat);
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(1);
      const fallback = (await page.eval('window.__speech.said()'))[0];
      check('a saved voice that this PC no longer has gives way to the usual voice',
        fallback.voice === 'Probe Voice One' && fallback.lang === 'en-US', fallback);
      await page.eval('window.__speech.finish()');
      await openSound();
      check('Settings > Sound shows Automatic, not an empty box, for a voice this PC no longer has', await page.eval(
        `(() => { const pick = ${$('#voicePick')}; return pick.selectedIndex === 0 && pick.options[pick.selectedIndex].textContent === 'Automatic'; })()`));
      await page.escape();
      await forgetPref('aether.voice.v1');

      // an engine with no voices, and a window with no engine at all
      await page.eval('localStorage.setItem("probe.speech", "quiet")');
      await reload(page);
      await openChatNamed(planChat);
      await openSound();
      const quiet = await page.eval(`(() => ({ buttons: document.querySelectorAll('#thread .read-aloud').length,
        options: ${$('#voicePick')}.options.length, off: ['#voicePick', '#voiceRate', '#voiceAuto', '#voiceTry'].map((id) => document.querySelector(id).disabled).join(),
        note: ${textOf('#voiceNote')} }))()`);
      check('an engine with no voices keeps the buttons, greys out the voice list and says why',
        quiet.buttons >= 1 && quiet.options === 1 && quiet.off === 'true,false,false,false' &&
        quiet.note === 'No voices were found on this PC yet. If Read aloud stays silent, add a voice in Windows Settings, under Time & language.', quiet);
      await page.layout('settings, sound without voices');
      await page.escape();
      await page.eval('localStorage.setItem("probe.speech", "none")');
      await reload(page);
      await openChatNamed(planChat);
      await openSound();
      const none = await page.eval(`(() => ({ buttons: document.querySelectorAll('#thread .read-aloud').length,
        copy: [...document.querySelectorAll('#thread .msg-foot .act')].some((b) => b.textContent === 'Copy'),
        off: ['#voicePick', '#voiceRate', '#voiceAuto', '#voiceTry'].map((id) => document.querySelector(id).disabled).join(),
        note: ${textOf('#voiceNote')} }))()`);
      check('a window with no speech engine has no Read aloud buttons, greys out the settings and says why',
        none.buttons === 0 && none.copy && none.off === 'true,true,true,true' &&
        none.note === 'This window has no speech engine, so Read aloud is switched off here.', none);
      await page.layout('settings, sound with no speech engine');
      await page.shot('settings-voice-none');
      await page.escape();

      // a small window: the buttons under a reply wrap rather than run off the edge
      await page.eval('localStorage.removeItem("probe.speech")');
      await reload(page);
      await openChatNamed(planChat);
      await page.size(420, 820);
      await sleep(300);
      await page.eval('window.__speech.clear()');
      await page.eval('document.querySelectorAll("#thread .read-aloud")[0].click()');
      await startedSaying(1);
      await page.layout('read aloud at 420 px');
      check('at 420 px wide the thread does not scroll sideways', await page.eval(
        $('#thread') + '.scrollWidth <= ' + $('#thread') + '.clientWidth + 1'));
      await page.shot('read-aloud-narrow');
      await page.eval('window.__speech.finish()');
      await page.size(1280, 820);
      await sleep(300);
      check('no errors in the page during Read aloud', page.errors.length === 0, page.errors);
    }

    // ---- local AI (the stand-in Ollama has qwen3:4b; the memory is pretended to be 16 GB)
    await page.click('#btn-settings');
    await page.click('#tab-local');
    await page.waitFor(count('#local-list .cat') + ' > 5');
    const fits = await page.eval(`(() => {
      const tags = [...document.querySelectorAll('#local-list .cat .fit')].map((e) => e.textContent);
      const n = (t) => tags.filter((x) => x === t).length;
      return { rows: document.querySelectorAll('#local-list .cat').length, well: n('Fits well'), tight: n('Fits, close other apps'), no: n('Too big for this PC'),
        chip: document.querySelector('#local-engine').textContent, ram: document.querySelector('#ram-title').textContent };
    })()`);
    check('Ollama is running and the PC has 16 GB', fits.chip === 'Ollama is running' && fits.ram === 'This PC has 16 GB of memory', fits);
    check('on 16 GB: 7 models fit well, 1 is tight, 3 are too big', fits.rows === 11 && fits.well === 7 && fits.tight === 1 && fits.no === 3, fits);
    check('the installed model is marked and offered', await page.eval(
      textOf('#local-list .cat[data-model="qwen3:4b"] .cat-act') + '.includes("Use in this chat")'));
    await page.layout('settings, local AI');
    await page.shot('15-local-ai');

    // A slow download, watched from the notch.
    await page.type('#local-custom', 'slow-test:1b');
    await page.click('#local-custom-get');
    await page.waitFor($('#notch') + '.dataset.mode === "local"', 6000);
    await page.escape();
    await page.click('#notch-bar');
    await sleep(500);
    const download = await page.eval('({text: ' + textOf('#notch-text') + ', meta: ' + textOf('#notch-meta') + ', button: ' + textOf('#notch-action') + '})');
    check('the notch shows the download with its percentage and a Cancel button',
      /^Getting /.test(download.text) && /^\d+%$/.test(download.meta) && download.button === 'Cancel download', download);
    await page.shot('16-notch-download');
    await page.click('#notch-bar');
    await page.waitFor($('#notch') + '.dataset.mode !== "local"', 30000);
    check('the notch goes back to normal when the download ends', await page.eval(
      $('#notch') + '.dataset.mode !== "local" && ' + count('#local-list .cat.installed') + ' >= 1'));

    // ---- Claude's limit: a model on this PC carries on while it lasts (the probe turned the switch off at the start)
    await page.click('#btn-settings');
    await page.click('#tab-local');
    await page.waitFor(textOf('#fallbackNote') + '.length > 0', 6000);
    check('Local AI has the switch for carrying on when Claude\'s limit is reached, and the line says it is off', await page.eval(
      '!' + $('#fallbackOn') + '.checked && ' + textOf('#fallbackNote') + ' === ' + JSON.stringify(FALLBACK_OFF)),
      await page.eval(textOf('#fallbackNote')));
    await page.click('#fallbackOn');
    await page.waitFor($('#fallbackOn') + '.checked && ' + textOf('#fallbackNote') + ' === ' + JSON.stringify(FALLBACK_READY), 6000).catch(() => {});
    check('switching it on is saved, and the line names the model that would carry on', (await get('/api/fallback')).on === true && await page.eval(
      $('#fallbackOn') + '.checked && ' + textOf('#fallbackNote') + ' === ' + JSON.stringify(FALLBACK_READY)), await page.eval(textOf('#fallbackNote')));
    await page.layout('settings, local AI, carry on');
    await page.shot('15b-carry-on');
    await page.escape();
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    const claudeBefore = (await calls()).length;
    await ask(page, '[error-rate] carry on please');
    await page.waitFor(lastReply + '.querySelector(".fell-back")', 6000).catch(() => {});
    check('Claude was too busy: the model on this PC wrote the reply, with no error box and a line that says who answered', await page.eval(
      lastReply + '.textContent.includes("You said: [error-rate] carry on please") && !' + lastReply + '.querySelector(".error-box") && ' +
      lastReply + '.querySelector(".fell-back").textContent === ' + JSON.stringify(FELL_BACK_RATE)),
      await page.eval(lastReply + '.textContent'));
    check('Claude was asked three times (two retries) and then left alone', (await calls()).length - claudeBefore === 3, (await calls()).length - claudeBefore);
    const fellChat = (await get('/api/chats')).chats[0].id;
    const fell = await jobReply(fellChat);
    check('the reply keeps who wrote it', fell.fellBack && fell.fellBack.model === 'qwen3:4b' && fell.fellBack.why === 'rate' && !fell.error, fell);
    await page.shot('15c-fell-back');
    const restingBefore = (await calls()).length;
    await ask(page, '[error-rate] and again');
    check('while Claude rests, the next reply goes straight to the model on this PC without asking Claude', (await calls()).length === restingBefore && await page.eval(
      lastReply + '.textContent.includes("You said: [error-rate] and again") && !!' + lastReply + '.querySelector(".fell-back")'),
      (await calls()).length - restingBefore);
    await page.click('#btn-settings');
    await page.click('#tab-local');
    await page.waitFor(textOf('#fallbackNote') + ' === ' + JSON.stringify(FALLBACK_COOLING), 8000).catch(() => {});
    check('Settings says Claude\'s limit was reached and the model is answering for now', await page.eval(
      textOf('#fallbackNote') + ' === ' + JSON.stringify(FALLBACK_COOLING)), await page.eval(textOf('#fallbackNote')));
    await page.shot('15d-carry-on-now');
    await page.click('#fallbackOn');
    await page.waitFor('!' + $('#fallbackOn') + '.checked && ' + textOf('#fallbackNote') + ' === ' + JSON.stringify(FALLBACK_OFF), 6000).catch(() => {});
    check('switching it off is saved, and the line says so', (await get('/api/fallback')).on === false && await page.eval(
      '!' + $('#fallbackOn') + '.checked && ' + textOf('#fallbackNote') + ' === ' + JSON.stringify(FALLBACK_OFF)));
    await page.escape();
    await ask(page, '[error-rate] now it is off');
    await page.waitFor(lastReply + '.querySelectorAll(".err-hint").length === 1', 6000).catch(() => {});
    check('with it off, the limit shows its error and says how to turn the model on', await page.eval(
      lastReply + '.querySelector(".err-kind").textContent === "Rate limit" && !' + lastReply + '.querySelector(".fell-back") && ' +
      lastReply + '.querySelector(".err-hint").textContent === ' + JSON.stringify(LIMIT_HINT)), await page.eval(lastReply + '.textContent'));
    await page.shot('15e-limit-off');
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    await page.click('.chat-item[data-id="' + fellChat + '"]');
    await page.waitFor(count('#thread .msg.assistant') + ' === 3', 8000).catch(() => {});
    check('opened again, the two replies the model on this PC wrote still say so', await page.eval(
      count('#thread .fell-back') + ' === 2 && ' + count('#thread .error-box') + ' === 1'));
    await page.click('#btn-settings');
    await page.click('#tab-local');
    await page.click('#fallbackOn'); // on again for the rest of the checks
    await page.waitFor($('#fallbackOn') + '.checked', 6000).catch(() => {});
    await page.escape();
    check('no errors in the page during the limit checks', page.errors.length === 0, page.errors);

    // A chat on the local model.
    await page.click('#new-chat');
    await page.waitFor($('#empty') + '.hidden === false');
    await page.click('#btn-settings');
    await page.click('#tab-local');
    await page.waitFor($('#local-list .cat[data-model="qwen3:4b"].installed'));
    await page.eval('[...document.querySelectorAll("#local-list .cat[data-model=\\"qwen3:4b\\"] .btn")].find(b => b.textContent === "Use in this chat").click()');
    await page.escape();
    check('"Use in this chat" picks the local model', await page.eval($('#model-select') + '.value === "local:qwen3:4b"'));
    check('the empty page says the chat stays on this PC', await page.eval(textOf('#hero-sub') + '.includes("Nothing leaves it")'));
    await ask(page, 'Say hello in five words');
    check('the local model answers', await page.eval(lastReply + '.textContent.includes("You said: Say hello in five words")'));
    check('the header names the model and says it is local', await page.eval(textOf('#head-sub') + '.endsWith("Qwen3 4B · local")'));
    await page.waitFor(notch() + ' === "Ready"', 6000);
    check('the notch says it runs on this PC', await page.eval(textOf('#notch-meta') + ' === "On this PC"'));
    await page.shot('17-local-chat');

    // ---- a narrow window: the chat list slides over, with a scrim; a click outside or Escape closes it
    await page.size(780, 820);
    await sleep(400);
    await page.layout('780 wide');
    const narrowSizes = await page.eval(`(() => {
      const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
      return { rail: r('#rail'), bot: r('.bot-btn'), avatar: r('.bot-btn .avatar') };
    })()`);
    check('on a narrow window the rail is bigger too: 76 px, with 56 px bot buttons', narrowSizes.rail[0] === 76 && narrowSizes.bot[0] === 56 && narrowSizes.avatar[0] === 52, narrowSizes);
    await page.shot('18-narrow');
    await page.click('#btn-sidebar');
    await page.waitFor($('#app') + '.classList.contains("side-open")');
    await page.shot('19-narrow-list');
    await page.mouse(700, 400);
    check('a click outside closes the chat list', await page.eval('!' + $('#app') + '.classList.contains("side-open")'));
    await page.click('#btn-sidebar');
    await page.escape();
    check('Escape closes the chat list', await page.eval('!' + $('#app') + '.classList.contains("side-open")'));
    await page.size(420, 760);
    await sleep(400);
    await page.layout('420 wide');
    await page.shot('20-phone');
    await page.click('#head-bot');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    await page.layout('420 wide bot editor');
    await page.shot('21-phone-editor');
    await page.eval($('#bot-prompt') + '.scrollIntoView({ block: "start" })');
    await page.layout('420 wide instructions');
    await page.shot('21b-phone-prompt');
    await page.eval($('#bot-instructions-meter') + '.scrollIntoView({ block: "end" })');
    await page.shot('21c-phone-box');
    await page.escape();
    await page.size(1280, 820);

    check('no errors in the page', page.errors.length === 0, page.errors);

    // ---- the page's own choices outlast a restart. The page has a new address after one, and a new address has no storage of
    // its own, so whatever comes back came from the engine. They are set here the way a person sets them: the work time, the
    // sound, the speed of the voice, and words typed in the box and not sent.
    const wordsAtRestart = 'Words left in the box at the restart';
    await page.eval('(() => { const s = ' + $('#workSlider') + '; s.value = "15";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await page.click('#btn-settings');
    await page.click('#tab-sound');
    await page.waitFor('!' + $('#soundSettings') + '.hidden');
    await page.eval('(() => { const s = ' + $('#soundVolume') + '; s.value = "35";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); s.dispatchEvent(new Event("change", {bubbles: true})); })()');
    await page.eval('(() => { const s = ' + $('#voiceRate') + '; s.value = "1.25";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); s.dispatchEvent(new Event("change", {bubbles: true})); })()');
    await page.escape();
    await page.type('#input', wordsAtRestart);
    await page.waitFor('Object.values(JSON.parse(localStorage.getItem("aether.draft.v1") || "{}")).includes(' + JSON.stringify(wordsAtRestart) + ')');
    await sentAll();
    const choicesAtRestart = await prefsNow();
    check('before the restart the engine holds the work time, the sound, the voice, the Think and Search switches and the words',
      choicesAtRestart['aether.work.v1'] === '15' && /"volume":0\.35/.test(choicesAtRestart['aether.sound'] || '') &&
      /"rate":1\.25/.test(choicesAtRestart['aether.voice.v1'] || '') && !!choicesAtRestart['aether.research.v1'] &&
      Object.values(JSON.parse(choicesAtRestart['aether.draft.v1'] || '{}')).includes(wordsAtRestart), choicesAtRestart);

    // ---- everything comes back after a restart; Ollama is gone, and a newer (broken) release is on offer
    const botsAtRestart = await page.eval(count('#bot-list .bot-btn'));
    await stop(app);
    app = await launch(data, env({ AETHER_OLLAMA_BASE: 'http://127.0.0.1:' + (await freePort()), AETHER_UPDATE_BASE: newer.url }), '1200x760');
    page = app.page;
    await page.waitFor(count('#bot-list .bot-btn') + ' === ' + botsAtRestart + ' && ' + count('#thread .msg') + ' > 0');
    check('chats, bots and the key survive a restart', await page.eval(
      $('#key-status') + '.classList.contains("ok") && ' + count('.chat-item') + ' >= 1'));
    check('the chat that was open is open again, on its local model', await page.eval($('#model-select') + '.value === "local:qwen3:4b"'));
    // the page is at a new address with new storage: what it holds now came from the engine
    const choicesAfterRestart = await page.eval(`Object.fromEntries(Object.keys(localStorage)
      .filter((k) => k.startsWith('aether.') && k !== 'aether.sync.v1').sort().map((k) => [k, localStorage.getItem(k)]))`);
    check('after the restart the page holds every choice it held before, word for word', JSON.stringify(choicesAfterRestart) ===
      JSON.stringify(Object.fromEntries(Object.keys(choicesAtRestart).sort().map((k) => [k, choicesAtRestart[k]]))), choicesAfterRestart);
    check('the work time is back on the slider', await page.eval($('#workSlider') + '.value === "15" && ' + textOf('#workLabel') + ' === "15 minutes"'),
      await page.eval($('#workSlider') + '.value'));
    check('the words typed and not sent are back in the box', await page.eval($('#input') + '.value === ' + JSON.stringify(wordsAtRestart)),
      await page.eval($('#input') + '.value'));
    await page.click('#btn-settings');
    await page.click('#tab-sound');
    await page.waitFor('!' + $('#soundSettings') + '.hidden');
    check('the sound volume and the speed of the voice are back in Settings > Sound', await page.eval(
      $('#soundVolume') + '.value === "35" && ' + textOf('#soundVolumeLabel') + ' === "35%" && ' + $('#voiceRate') + '.value === "1.25" && ' +
      textOf('#voiceRateLabel') + ' === "1.25×"'), await page.eval($('#soundVolume') + '.value + " / " + ' + $('#voiceRate') + '.value'));
    // put back as they were, so the steps after this one start from the usual choices
    await page.eval('(() => { const s = ' + $('#soundVolume') + '; s.value = "50";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); s.dispatchEvent(new Event("change", {bubbles: true})); })()');
    await page.eval('(() => { const s = ' + $('#voiceRate') + '; s.value = "1";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); s.dispatchEvent(new Event("change", {bubbles: true})); })()');
    await page.escape();
    await page.eval('(() => { const s = ' + $('#workSlider') + '; s.value = "0";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await page.eval('(() => { const i = ' + $('#input') + '; i.value = ""; i.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await page.waitFor('!Object.values(JSON.parse(localStorage.getItem("aether.draft.v1") || "{}")).includes(' + JSON.stringify(wordsAtRestart) + ')');
    await sentAll();
    check('and the engine forgets the words once they are cleared', !Object.values(JSON.parse((await prefsNow())['aether.draft.v1'] || '{}')).includes(wordsAtRestart));
    await page.waitFor(notch() + ' !== "Ready"', 6000).catch(() => {});
    check('with Ollama gone, the notch says Local AI is off', await page.eval(
      notch() + ' === "Local AI is off" && ' + $('#notch') + '.dataset.mode === "off"'), await page.eval(notch()));
    await page.shot('22-local-off');
    await page.click('#btn-settings');
    await page.click('#tab-updates');
    await page.click('#update-check');
    await page.waitFor('!' + $('#update-check') + '.disabled && ' + $('#update-text') + '.classList.contains("err")', 30000);
    const failure = await page.eval(textOf('#update-text'));
    check('a newer release that cannot start is refused, with a reason', failure.length > 10 && await page.eval(
      $('#update-install') + '.hidden && ' + $('#update-pill') + '.hidden && ' + $('#tab-dot') + '.hidden'), failure);
    await page.layout('1200 wide, updates problem');
    await page.shot('23-update-problem');
    await page.escape();
    check('no errors after the restart', page.errors.length === 0, page.errors);
    if (!BROWSER) {
      check('window position is not saved off-screen', !fs.existsSync(path.join(data, 'window.json')));
      check('no window error log', !fs.existsSync(path.join(data, 'window-error.log')));
    }

    // ---- teams: a lead hands a task to a teammate; the teammate's answer shows in the team chat, then the lead's last word.
    // Ada is made here as the teammate, and Crew has Claude as its lead. The stand-in Claude answers by the team marker in
    // the lead's first message ([team-ada]), so the hand-off, the answer and the final answer all come from it.
    await page.click('#new-bot');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    await page.type('#bot-name', 'Ada');
    await page.click('#bot-save');
    await page.waitFor(count('#bot-list .bot-btn') + ' === 3');
    await settleIntro(page);
    const bots = (await get('/api/state')).bots;
    const adaId = bots.find((b) => b.name === 'Ada').id;
    const claudeId = bots.find((b) => b.name === 'Claude').id;

    await page.click('#new-team');
    await page.waitFor('!' + $('#team-editor') + '.hidden');
    check('New team opens an empty editor: its title and button, no Delete, a name of at most 40 characters', await page.eval(
      textOf('#team-title') + ' === "New team" && ' + textOf('#team-save') + ' === "Create team" && ' +
      $('#team-delete') + '.hidden && ' + $('#team-name') + '.value === "" && ' + $('#team-name') + '.maxLength === 40'));
    check('the lead can be any bot, and no teammate is ticked yet', await page.eval(
      $('#team-lead') + '.options.length === ' + bots.length +
      ' && [...document.querySelectorAll("#team-mates input")].every((i) => !i.checked)'));
    await page.click('#team-save');
    check('a team with no name is refused, in the server\'s words', await page.eval(
      textOf('#team-msg') + ' === "Give the team a name."'));
    await page.type('#team-name', 'Crew');
    await page.eval('(() => { const lead = ' + $('#team-lead') + '; lead.value = ' + JSON.stringify(claudeId) +
      '; lead.dispatchEvent(new Event("change")); })()');
    await page.click('#team-save');
    check('a team with only its lead is refused: 2 to 5 bots, in the server\'s words', await page.eval(
      textOf('#team-msg') + ' === "A team needs 2 to 5 bots: the lead and 1 to 4 teammates."'));
    await page.click('#team-mates input[value="' + adaId + '"]');
    check('ticking Ada counts her in as "2 of 5 bots", and the lead\'s own row is hidden', await page.eval(
      textOf('#team-count') + ' === "2 of 5 bots" && ' + $('#team-mates input[value="' + adaId + '"]') + '.checked && ' +
      '[...document.querySelectorAll("#team-mates .team-mate")].filter((r) => !r.hidden).length === ' + (bots.length - 1)));
    check('the refused save\'s message goes once the form changes', await page.eval(textOf('#team-msg') + ' === ""'),
      await page.eval(textOf('#team-msg')));
    await page.layout('team editor');
    await page.shot('team-editor');
    await page.click('#team-save');
    await page.waitFor($('#team-editor') + '.hidden', 8000);
    const crew = (await get('/api/state')).teams.find((t) => t.name === 'Crew') || { id: '', bots: [] };
    check('the server keeps Crew: Claude leads and Ada is the teammate', crew.bots.join() === [claudeId, adaId].join(), crew);
    check('the rail shows Crew as a team button with a count of 2', await page.eval(
      '[...document.querySelectorAll("#team-list .team-btn")].some((b) => b.dataset.teamId === ' + JSON.stringify(crew.id) +
      ' && b.querySelector(".team-count").textContent === "2" && b.getAttribute("aria-label") === "Crew team")'));

    const crewButton = '#team-list .team-btn[data-team-id="' + crew.id + '"]';
    await page.click(crewButton);
    await page.waitFor($(crewButton) + '.getAttribute("aria-pressed") === "true"');
    await ask(page, '[team-ada] Please add 40 and 2.');
    const chat = await page.eval('(() => {' +
      ' const msgs = [...document.querySelectorAll("#thread .msg")];' +
      ' const mate = msgs.find((m) => m.classList.contains("teammate")) || null;' +
      ' const last = msgs[msgs.length - 1] || null;' +
      ' const thread = document.querySelector("#thread").textContent;' +
      ' return {' +
      ' cards: msgs.filter((m) => m.classList.contains("teammate")).length,' +
      ' name: mate ? mate.querySelector(".mate-name").textContent : "",' +
      ' answer: mate ? mate.textContent : "",' +
      ' final: last ? last.textContent : "",' +
      ' cardFirst: !!mate && last !== mate && msgs.indexOf(mate) < msgs.indexOf(last),' +
      ' chips: [...document.querySelectorAll("#thread .tool-chip")].map((c) => c.textContent),' +
      ' leaked: thread.includes("<tool>") || thread.includes("</tool>") || thread.includes("name: hand_off")' +
      ' };' +
      '})()');
    check('the lead hands one task to Ada, and her card shows her answer in the team chat', chat.cards === 1 &&
      chat.name === 'Ada' && chat.answer.includes('The sum is 42, checked twice.'), chat);
    check('the lead\'s final answer comes after Ada\'s card', chat.cardFirst && chat.final.includes('The team is done.'), chat);
    check('the hand-off block is not shown as text', !chat.leaked, chat);
    check('the hand-off shows as one chip, "hand_off Ada", in the lead\'s reply', chat.chips.includes('hand_off Ada'), chat.chips);
    await page.layout('team chat');
    await page.shot('team-chat');

    // ---- the project of a team chat: a button in the bar (a team chat only), a drawer with the files the teammates wrote and
    // the board of their tasks, and a reader for one file with Copy and Download. The stand-in Claude makes Ada write real
    // files ([team-two]: index.html and style.css), so what the drawer shows is what the server holds in the chat's folder.
    // A wait that times out is not reported on its own: the check after it fails with what the page showed.
    const PAGE_FILE = '<h1>Hello from Ada</h1>\n'; // the stand-in's page, with the newline write_file adds (24 bytes)
    const STYLE_FILE = 'h1 { color: teal; }\n'; // and its style sheet (20 bytes)
    const DOT = '·';
    const BTN = $('#btn-project');
    const PANEL = $('#project-panel');
    const drawerOpen = PANEL + '.classList.contains("open") && ' + PANEL + '.getAttribute("aria-hidden") === "false" && !' + PANEL + '.inert';
    const drawerShut = '!' + PANEL + '.classList.contains("open") && ' + PANEL + '.getAttribute("aria-hidden") === "true" && ' +
      PANEL + '.inert === true';
    const boardRows = '[...document.querySelectorAll("#project-tasks .project-task")].map((r) => ({' +
      ' status: r.dataset.status, who: r.querySelector(".task-name").textContent, state: r.querySelector(".task-status").textContent,' +
      ' text: r.querySelector(".task-text").textContent, note: (r.querySelector(".task-note") || { textContent: "" }).textContent,' +
      ' tools: [...r.querySelectorAll(".tool-chip")].map((c) => c.textContent).join("|"),' +
      ' files: [...r.querySelectorAll(".file-chip")].map((c) => c.textContent).join("|") }))';
    const fileList = '[...document.querySelectorAll("#project-files .project-file")].map((b) => ' +
      'b.querySelector(".file-path").textContent + " " + b.querySelector(".file-size").textContent)';
    const buttonSays = () => page.eval(BTN + '.getAttribute("aria-label")');
    const openDrawer = async () => {
      await page.click('#btn-project');
      await page.waitFor(drawerOpen).catch(() => {});
    };
    const closeDrawer = async () => {
      await page.click('#project-close');
      await page.waitFor(drawerShut).catch(() => {});
    };
    const newTeamChat = async () => {
      await page.click('#new-chat');
      await page.waitFor($('#empty') + '.hidden === false');
    };
    const teamChatIds = async () => (await get('/api/chats')).chats.filter((c) => c.team === crew.id).map((c) => c.id);
    const firstId = (await teamChatIds())[0];
    const knownChats = new Set([firstId]);
    // The id of the team chat made since the last call (each reply below makes one).
    const freshChat = async () => {
      const fresh = (await teamChatIds()).filter((id) => !knownChats.has(id));
      fresh.forEach((id) => knownChats.add(id));
      return fresh.length === 1 ? fresh[0] : '';
    };

    check('a team chat has a Project button in the bar, with the number of tasks on it, and the drawer is shut', await page.eval(
      '!' + BTN + '.hidden && !' + $('#project-badge') + '.hidden && ' + textOf('#project-badge') + ' === "1" && ' +
      BTN + '.getAttribute("aria-label") === "Project: 1 task" && ' + BTN + '.getAttribute("aria-expanded") === "false" && ' +
      BTN + '.getAttribute("aria-controls") === "project-panel" && ' + drawerShut), await buttonSays());
    await openDrawer();
    await page.waitFor(textOf('#project-count') + ' === "1 task"').catch(() => {});
    check('the button opens the drawer, and the button shows that it is pressed', await page.eval(
      drawerOpen + ' && ' + BTN + '.classList.contains("on") && ' + BTN + '.getAttribute("aria-expanded") === "true" && ' +
      $('.main') + '.classList.contains("project-open") && ' + textOf('#project-count') + ' === "1 task"'), await page.eval(textOf('#project-count')));
    const board1 = await page.eval(boardRows);
    check('the board has one card: Ada, Done, the task as the lead wrote it, and her closing words', board1.length === 1 &&
      board1[0].status === 'done' && board1[0].who === 'Ada' && board1[0].state === 'Done' &&
      board1[0].text === '[team-task] Add 40 and 2.' && board1[0].note === 'The sum is 42, checked twice.' &&
      board1[0].tools === '' && board1[0].files === '', board1);
    check('with no files, the Files part says so, the Tasks part has no empty note, and the "files are off" line is not shown',
      await page.eval(count('#project-files .project-file') + ' === 0 && !' + $('#project-files-empty') + '.hidden && ' +
        $('#project-tasks-empty') + '.hidden && ' + $('#project-off') + '.hidden && !' + $('#project-main') + '.hidden && ' +
        $('#project-view') + '.hidden'));
    check('Files comes before Tasks, and each part has its own heading', await page.eval(`(() => {
      const heads = [...document.querySelectorAll('#project-main h3')].map((h) => h.textContent);
      return heads.join() === 'Files,Tasks' && ${$('#project-files-title')}.getBoundingClientRect().top <
        ${$('#project-tasks-title')}.getBoundingClientRect().top;
    })()`));
    await page.size(1400, 820);
    await sleep(900); // the chat steps aside over 0.45 s
    check('on a window 1340 wide or more, the chat steps aside for the open drawer instead of going under it', await page.eval(`(() => {
      const panel = ${PANEL}.getBoundingClientRect();
      const thread = ${$('#thread')}.getBoundingClientRect();
      return thread.right <= panel.left + 1 && panel.right <= innerWidth + 1;
    })()`), await page.eval(`(() => {
      const panel = ${PANEL}.getBoundingClientRect();
      const thread = ${$('#thread')}.getBoundingClientRect();
      return { panel: [Math.round(panel.left), Math.round(panel.right)], thread: [Math.round(thread.left), Math.round(thread.right)], width: innerWidth };
    })()`));
    await page.size(1280, 820);
    await sleep(400);

    // A second chat, where Ada writes two files: the card, the button, the board and the folder all show them.
    await closeDrawer();
    await newTeamChat();
    check('on the clean page of a team there is no chat yet, so there is no Project button', await page.eval(BTN + '.hidden'));
    await ask(page, '[team-two] Please make a small web page.');
    const secondId = await freshChat();
    await page.waitFor(BTN + '.getAttribute("aria-label") === "Project: 1 task ' + DOT + ' 2 files"', 10000).catch(() => {});
    const adaCard = await page.eval(`(() => {
      const card = [...document.querySelectorAll('#thread .msg.teammate')].pop();
      if (!card) return null;
      const words = card.querySelector('.md');
      const label = card.querySelector('.file-row .row-label');
      return { live: card.classList.contains('live'), name: card.querySelector('.mate-name').textContent,
        words: words ? words.textContent : '', label: label ? label.textContent : '',
        files: [...card.querySelectorAll('.file-row .file-chip')].map((c) => c.textContent).join('|'),
        tools: [...card.querySelectorAll('.tool-row .tool-chip')].map((c) => c.textContent).join('|') };
    })()`);
    check('Ada\'s card names the files she wrote, one button each, after the tools she used', !!adaCard && !adaCard.live &&
      adaCard.name === 'Ada' && adaCard.words.includes('I made index.html and style.css.') && adaCard.label === 'Wrote' &&
      adaCard.files === 'index.html|style.css' && adaCard.tools === 'write_file index.html|write_file style.css', adaCard);
    check('the button counts the task and the two files', (await buttonSays()) === 'Project: 1 task ' + DOT + ' 2 files' &&
      await page.eval(textOf('#project-badge') + ' === "1"'), await buttonSays());
    await openDrawer();
    await page.waitFor(textOf('#project-count') + ' === "1 task ' + DOT + ' 2 files"').catch(() => {});
    check('the drawer lists the two files with their sizes, in order', JSON.stringify(await page.eval(fileList)) ===
      JSON.stringify(['index.html 24 bytes', 'style.css 20 bytes']), await page.eval(fileList));
    const board2 = await page.eval(boardRows);
    check('the card of the task shows the tools Ada used, the files she wrote and what she said at the end', board2.length === 1 &&
      board2[0].status === 'done' && board2[0].tools === 'write_file index.html|write_file style.css' &&
      board2[0].files === 'index.html|style.css' && board2[0].note === 'I made index.html and style.css.', board2);
    const folderTwo = await get('/api/chats/' + secondId + '/files');
    const folderOne = await get('/api/chats/' + firstId + '/files');
    check('the server holds the same two files for this chat, and the first chat\'s folder is still empty',
      Array.isArray(folderTwo) && folderTwo.map((f) => f.path + ' ' + f.size).join() === 'index.html 24,style.css 20' &&
      Array.isArray(folderOne) && folderOne.length === 0, { folderTwo, folderOne });
    await sleep(800); // the drawer slides in for half a second
    await page.layout('project drawer, two files');
    await page.shot('project-drawer');

    // The reader: the words exactly as saved, as text and never as markup, with Copy and Download.
    await page.click('#project-files li:nth-child(1) .project-file');
    await page.waitFor('!' + $('#project-view') + '.hidden && ' + $('#project-view-text') + '.textContent !== ""').catch(() => {});
    const view1 = await page.eval(`(() => ({
      name: ${textOf('#project-view-name')}, text: ${textOf('#project-view-text')}, size: ${textOf('#project-view-size')},
      kids: ${$('#project-view-text')}.children.length, listsHidden: ${$('#project-main')}.hidden, noteHidden: ${$('#project-view-note')}.hidden,
      copy: !${$('#project-copy')}.disabled, download: !${$('#project-download')}.disabled }))()`);
    check('a file opens in the reader: its name, its words exactly as saved, its size, and the lists step aside',
      view1.name === 'index.html' && view1.text === PAGE_FILE && view1.size === '24 bytes' && view1.listsHidden && view1.noteHidden &&
      view1.copy && view1.download, view1);
    check('the words are text, not markup: a page of HTML shows its tags and makes no elements', view1.kids === 0 &&
      view1.text.startsWith('<h1>'), view1);
    await page.layout('project drawer, a file open');
    await page.shot('project-viewer');
    await page.eval('navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }');
    await page.click('#project-copy');
    await page.waitFor(textOf('#project-copy') + ' === "Copied"').catch(() => {});
    check('Copy puts the file\'s words on the clipboard and says "Copied"', await page.eval('window.__copied') === PAGE_FILE &&
      await page.eval(textOf('#project-copy')) === 'Copied', await page.eval('window.__copied'));
    // The page may not fetch a blob address (its security policy allows only its own server), so the stand-in keeps the
    // Blob that was made for the link and reads that.
    await page.eval('(() => { window.__downloads = []; window.__realAnchorClick = HTMLAnchorElement.prototype.click;' +
      ' window.__blobs = new Map(); window.__realCreate = URL.createObjectURL;' +
      ' URL.createObjectURL = function (blob) { const url = window.__realCreate.call(URL, blob); window.__blobs.set(url, blob); return url; };' +
      ' HTMLAnchorElement.prototype.click = function () { if (this.download) { const item = { name: this.download, href: this.href, text: null };' +
      ' window.__downloads.push(item); const blob = window.__blobs.get(this.href); if (blob) blob.text().then((t) => { item.text = t; }); return; }' +
      ' return window.__realAnchorClick.call(this); }; })()');
    await page.click('#project-download');
    await page.waitFor('window.__downloads.length === 1 && window.__downloads[0].text !== null', 4000).catch(() => {});
    const saved = await page.eval('window.__downloads[0] || null');
    await page.eval('HTMLAnchorElement.prototype.click = window.__realAnchorClick; URL.createObjectURL = window.__realCreate');
    check('Download saves the file under its own name, and what is saved is the file\'s words', !!saved && saved.name === 'index.html' &&
      saved.href.startsWith('blob:') && saved.text === PAGE_FILE, saved);
    await page.click('#project-back');
    check('Back returns to the two lists', await page.eval($('#project-view') + '.hidden && !' + $('#project-main') + '.hidden && ' +
      count('#project-files .project-file') + ' === 2'));
    await page.eval('[...document.querySelectorAll("#thread .msg.teammate .file-chip")].find((c) => c.textContent === "style.css").click()');
    await page.waitFor(textOf('#project-view-name') + ' === "style.css" && ' + textOf('#project-view-text') + ' !== ""').catch(() => {});
    check('a file button in Ada\'s card opens that file in the reader', await page.eval(textOf('#project-view-text')) === STYLE_FILE &&
      await page.eval(textOf('#project-view-size')) === '20 bytes', await page.eval(textOf('#project-view-text')));
    await page.escape();
    check('Escape closes the file first and leaves the drawer open', await page.eval($('#project-view') + '.hidden && ' + drawerOpen));
    await page.escape();
    check('a second Escape closes the drawer, and the button is not pressed any more', await page.eval(
      drawerShut + ' && !' + BTN + '.classList.contains("on") && ' + BTN + '.getAttribute("aria-expanded") === "false"'));
    await page.eval('[...document.querySelectorAll("#thread .msg.teammate .file-chip")].find((c) => c.textContent === "index.html").click()');
    await page.waitFor(drawerOpen + ' && ' + textOf('#project-view-text') + ' === ' + JSON.stringify(PAGE_FILE)).catch(() => {});
    check('a file button with the drawer shut opens the drawer on that file', await page.eval(
      drawerOpen + ' && ' + textOf('#project-view-name') + ' === "index.html" && ' + textOf('#project-view-text') + ' === ' +
      JSON.stringify(PAGE_FILE)), await page.eval(textOf('#project-view-name')));
    await page.escape();
    await page.escape();

    // A page loaded again still has the task and the files: they are kept by the server, not by the page.
    await reload(page);
    await page.waitFor(count('#team-list .team-btn') + ' >= 1', 10000).catch(() => {});
    if (await page.eval($(crewButton) + '.getAttribute("aria-pressed") !== "true"')) await page.click(crewButton);
    await page.waitFor($(crewButton) + '.getAttribute("aria-pressed") === "true"').catch(() => {});
    await page.click('#chat-list .chat-item[data-id="' + secondId + '"]');
    await page.waitFor(BTN + '.getAttribute("aria-label") === "Project: 1 task ' + DOT + ' 2 files"', 10000).catch(() => {});
    check('after the page is loaded again the chat still has its task and its two files', (await buttonSays()) ===
      'Project: 1 task ' + DOT + ' 2 files' && await page.eval(textOf('#project-badge') + ' === "1"'), await buttonSays());
    await openDrawer();
    await page.waitFor(count('#project-files .project-file') + ' === 2').catch(() => {});
    check('and the drawer lists them again', JSON.stringify(await page.eval(fileList)) ===
      JSON.stringify(['index.html 24 bytes', 'style.css 20 bytes']) && (await page.eval(boardRows)).length === 1, await page.eval(fileList));
    await closeDrawer();

    // Many tasks: three hand-offs make three cards, the newest on top; the fourth hand-off is refused and makes none.
    await newTeamChat();
    await ask(page, '[team-four] Please add 40 and 2, four times.');
    await freshChat();
    await page.waitFor(textOf('#project-badge') + ' === "3"', 10000).catch(() => {});
    await openDrawer();
    await page.waitFor(textOf('#project-count') + ' === "3 tasks"').catch(() => {});
    const board4 = await page.eval(boardRows);
    check('three tasks make three cards, the newest first, and the refused fourth makes none', board4.length === 3 &&
      board4.map((r) => r.text).join('|') === '[team-task] Add 40 and 2. 3|[team-task] Add 40 and 2. 2|[team-task] Add 40 and 2. 1' &&
      board4.every((r) => r.status === 'done' && r.who === 'Ada'), board4);
    check('the button and the drawer both say "3 tasks"', await page.eval(
      textOf('#project-badge') + ' === "3" && ' + textOf('#project-count') + ' === "3 tasks" && ' +
      BTN + '.getAttribute("aria-label") === "Project: 3 tasks"'), await buttonSays());
    await closeDrawer();

    // Send-backs: the lead sends Ada's weak first answer back twice ([team-rounds]: the team has one teammate). Each round is a
    // card of its own with "Round 2 of 3" or "Round 3 of 3" on it, the lead's fourth try is refused and makes no card, and the
    // count lines say how many were sent back. The words are read twice: from the page as the answers came, and from the chat
    // after the page is loaded again, which is how a saved chat comes back.
    await newTeamChat();
    // The end of a reply draws the chat again from the saved one, so a card is read as it was first drawn: an observer notes
    // every teammate card the moment it joins the thread (the card of a teammate at work, and her answer as it comes in).
    await page.eval(`(() => {
      window.__mateCards = [];
      new MutationObserver((records) => {
        for (const record of records) {
          for (const added of record.addedNodes) {
            if (!(added instanceof Element)) continue;
            const cards = added.matches('.msg.teammate') ? [added] : [...added.querySelectorAll('.msg.teammate')];
            for (const card of cards) {
              const round = card.querySelector('.mate-round');
              window.__mateCards.push({ live: card.classList.contains('live'), round: round ? round.textContent : '' });
            }
          }
        }
      }).observe(document.querySelector('#thread'), { childList: true, subtree: true });
    })()`);
    await ask(page, '[team-rounds] Please add 40 and 2, and check the work.');
    const roundsChat = await freshChat();
    const mateRoundsQuery = '[...document.querySelectorAll("#thread .msg.teammate")].map((c) => ({' +
      ' who: c.querySelector(".mate-name").textContent, round: (c.querySelector(".mate-round") || { textContent: "" }).textContent }))';
    const ROUND_TWO = 'Round 2 of 3 ' + DOT + ' sent back with fixes';
    const ROUND_THREE = 'Round 3 of 3 ' + DOT + ' sent back with fixes';
    const liveRounds = await page.eval(mateRoundsQuery);
    check('while the reply is on screen, the two send-back answers already say their round and the first one says none',
      liveRounds.length === 3 && liveRounds.map((m) => m.who).join() === 'Ada,Ada,Ada' &&
      liveRounds.map((m) => m.round).join('|') === '|' + ROUND_TWO + '|' + ROUND_THREE, liveRounds);
    // The first three answers drawn are the ones that came in while the reply ran (the saved chat is drawn after them).
    const drawnCards = await page.eval('window.__mateCards');
    const firstAnswers = drawnCards.filter((c) => !c.live).slice(0, 3).map((c) => c.round);
    // The card of a teammate at work is drawn again with each news of its task, so each round is read once.
    const firstWorking = drawnCards.filter((c) => c.live).map((c) => c.round).filter((r, i, all) => i === 0 || r !== all[i - 1]).slice(0, 3);
    check('as each answer came in, it was drawn with its round at once, not only after the chat was drawn again',
      JSON.stringify(firstAnswers) === JSON.stringify(['', ROUND_TWO, ROUND_THREE]), drawnCards);
    check('and the card of Ada at work on a send-back said its round too',
      JSON.stringify(firstWorking) === JSON.stringify(['', ROUND_TWO, ROUND_THREE]), drawnCards);
    await page.waitFor(textOf('#project-badge') + ' === "3"', 10000).catch(() => {});
    await openDrawer();
    await page.waitFor(textOf('#project-count') + ' === "3 tasks ' + DOT + ' 2 sent back"').catch(() => {});
    const boardReview = await page.eval('[...document.querySelectorAll("#project-tasks .project-task")].map((r) => ({' +
      ' who: r.querySelector(".task-name").textContent, status: r.dataset.status, round: r.dataset.round || "",' +
      ' chip: (r.querySelector(".task-round") || { textContent: "" }).textContent,' +
      ' title: (r.querySelector(".task-round") || { title: "" }).title,' +
      ' note: (r.querySelector(".task-note") || { textContent: "" }).textContent }))');
    check('three cards, the newest first: the two send-backs say "Round 3 of 3" and "Round 2 of 3", the first try says no round',
      boardReview.length === 3 && boardReview.map((r) => r.who).join() === 'Ada,Ada,Ada' &&
      boardReview.map((r) => r.chip).join('|') === 'Round 3 of 3|Round 2 of 3|' &&
      boardReview.map((r) => r.round).join('|') === '3|2|' && boardReview.every((r) => r.status === 'done') &&
      boardReview[0].title === 'The lead sent this part back with fixes. This is try 3 of 3.' &&
      boardReview[1].title === 'The lead sent this part back with fixes. This is try 2 of 3.' && boardReview[2].title === '', boardReview);
    check('each round keeps its own answer on the card, and the refused fourth try made no card', boardReview.map((r) => r.note).join('|') ===
      'Draft three: 40 + 2 = 42, shown in one sentence.|Draft two: the sum is 42, but the steps are missing.|' +
      'Draft one: the sum is 41.', boardReview.map((r) => r.note));
    check('the button and the drawer both count the two send-backs', await page.eval(
      textOf('#project-badge') + ' === "3" && ' + textOf('#project-count') + ' === "3 tasks ' + DOT + ' 2 sent back" && ' +
      BTN + '.getAttribute("aria-label") === "Project: 3 tasks ' + DOT + ' 2 sent back"'), await buttonSays());
    check('the round chip fits on its card at this width and keeps the name readable', await page.eval(`(() => {
      const heads = [...document.querySelectorAll('#project-tasks .project-task .task-head')];
      return heads.length === 3 && heads.every((h) => h.scrollWidth <= h.clientWidth + 1 && h.querySelector('.task-name').clientWidth > 24);
    })()`));
    await sleep(800); // the drawer slides in for half a second
    await page.layout('project drawer, send-backs');
    await page.shot('project-rounds');
    await closeDrawer();
    // The page is loaded again: the saved chat keeps each answer's round, in the chat and on the board.
    await reload(page);
    await page.waitFor(count('#team-list .team-btn') + ' >= 1', 10000).catch(() => {});
    if (await page.eval($(crewButton) + '.getAttribute("aria-pressed") !== "true"')) await page.click(crewButton);
    await page.waitFor($(crewButton) + '.getAttribute("aria-pressed") === "true"').catch(() => {});
    await page.click('#chat-list .chat-item[data-id="' + roundsChat + '"]');
    // The chat is fetched and drawn after the click (the thread says "Opening the chat..." until then, even for the chat that
    // is open already), so the wait is for the answers themselves. A wait that times out is not reported: the check fails.
    await page.waitFor(count('#thread .msg.teammate') + ' === 3', 10000).catch(() => {});
    await page.waitFor(BTN + '.getAttribute("aria-label") === "Project: 3 tasks ' + DOT + ' 2 sent back"', 10000).catch(() => {});
    const savedRounds = await page.eval(mateRoundsQuery);
    check('after the page is loaded again, the chat still says "Round 2 of 3" and "Round 3 of 3" under Ada\'s name, and none on the first',
      savedRounds.length === 3 && savedRounds.map((m) => m.who + ': ' + m.round).join('|') ===
        'Ada: |Ada: ' + ROUND_TWO + '|Ada: ' + ROUND_THREE, savedRounds);
    await openDrawer();
    await page.waitFor(textOf('#project-count') + ' === "3 tasks ' + DOT + ' 2 sent back"').catch(() => {});
    check('and the board still counts the two send-backs and keeps the rounds', await page.eval(
      '[...document.querySelectorAll("#project-tasks .project-task")].map((r) => r.dataset.round || "-").join("|") === "3|2|-" && ' +
      textOf('#project-count') + ' === "3 tasks ' + DOT + ' 2 sent back"'), await page.eval(textOf('#project-count')));
    await closeDrawer();

    // A teammate at work: a live card in the chat, a lit button and a "Working" card on the board; when she is done the live
    // card gives way to her answer, and the file she wrote joins the list without the page being asked to look again.
    await rearm();
    await newTeamChat();
    await page.type('#input', '[team-hold] Please make a page, slowly.');
    await page.enter();
    await page.waitFor('!!document.querySelector("#thread .msg.teammate.live[data-status=working]")', 20000).catch(() => {});
    await freshChat();
    const liveCard = await page.eval(`(() => {
      const card = document.querySelector('#thread .msg.teammate.live');
      return card ? { name: card.querySelector('.mate-name').textContent, state: card.querySelector('.mate-state').textContent,
        kind: card.querySelector('.mate-state').className, status: card.dataset.status } : null;
    })()`);
    check('while Ada works, her card says what she works on', !!liveCard && liveCard.name === 'Ada' && liveCard.status === 'working' &&
      liveCard.state === 'Working on: [team-task] [mate-write] [hold] Make the page.' && liveCard.kind === 'mate-state working', liveCard);
    check('the Project button is lit while a teammate is at work', await page.eval(
      BTN + '.classList.contains("live") && ' + BTN + '.getAttribute("aria-label") === "Project: 1 task ' + DOT + ' 1 working"'), await buttonSays());
    await openDrawer();
    await page.waitFor(textOf('#project-count') + ' === "1 task ' + DOT + ' 1 working"').catch(() => {});
    const boardLive = await page.eval(boardRows);
    check('the board shows her card as Working, with no closing words yet', boardLive.length === 1 && boardLive[0].status === 'working' &&
      boardLive[0].who === 'Ada' && boardLive[0].state === 'Working' && boardLive[0].note === '', boardLive);
    await sleep(800); // the drawer slides in for half a second
    await page.layout('project drawer, a teammate at work');
    await page.shot('project-live');
    await release();
    await settle(page);
    await rearm();
    await page.waitFor(count('#project-files .project-file') + ' === 1', 10000).catch(() => {});
    const boardDone = await page.eval(boardRows);
    check('when she is done the live card is gone, and her answer and the file are in', await page.eval(
      '!document.querySelector("#thread .msg.teammate.live") && ' + count('#thread .msg.teammate') + ' === 1 && ' +
      textOf('#thread .msg.teammate .md') + '.includes("I made index.html, a page that says hello.")'), await page.eval(count('#thread .msg.teammate.live')));
    check('the board shows the task Done with the file, the files list has index.html, and the button is not lit', boardDone.length === 1 &&
      boardDone[0].status === 'done' && boardDone[0].files === 'index.html' && boardDone[0].tools === 'write_file index.html' &&
      JSON.stringify(await page.eval(fileList)) === JSON.stringify(['index.html 24 bytes']) &&
      await page.eval('!' + BTN + '.classList.contains("live")'), boardDone);
    await closeDrawer();

    // Stop while a teammate is at work: her task is kept as Stopped on the board, and no live card is left in the chat.
    await newTeamChat();
    await page.type('#input', '[team-hold] Please make a page, then stop.');
    await page.enter();
    await page.waitFor('!!document.querySelector("#thread .msg.teammate.live[data-status=working]")', 20000).catch(() => {});
    await freshChat();
    await page.click('#btn-send'); // the send button is Stop while the reply runs
    await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 15000).catch(() => {});
    await release();
    await rearm();
    await sleep(300);
    await openDrawer();
    await page.waitFor(count('#project-tasks .project-task[data-status="stopped"]') + ' === 1', 10000).catch(() => {});
    const boardStop = await page.eval(boardRows);
    check('after Stop the task stays on the board as Stopped, with no files', boardStop.length === 1 && boardStop[0].status === 'stopped' &&
      boardStop[0].state === 'Stopped' && boardStop[0].files === '' && await page.eval(count('#project-files .project-file') + ' === 0'), boardStop);
    check('and no card of a teammate at work is left in the chat, and the button is not lit', await page.eval(
      count('#thread .msg.teammate.live') + ' === 0 && !' + BTN + '.classList.contains("live")'), await page.eval(count('#thread .msg.teammate.live')));
    await closeDrawer();

    // With files off in Settings the teammates only answer in words: the drawer says so, and offers the Tools settings.
    await post('/api/tools', { enabled: true, files: false, tests: false, testCommand: '', testSeconds: 60, notifications: true });
    await openDrawer();
    await page.waitFor('!' + $('#project-off') + '.hidden').catch(() => {});
    check('with files off in Settings, the drawer says the teammates write nothing here and offers Settings', await page.eval(
      '!' + $('#project-off') + '.hidden && ' + textOf('#project-off span') + ' === "Files are off, so the teammates answer in words and write nothing here." && ' +
      textOf('#project-settings') + ' === "Open settings"'), await page.eval(textOf('#project-off')));
    await page.click('#project-settings');
    await page.waitFor('!' + $('#toolsSettings') + '.hidden').catch(() => {});
    check('Open settings shows the Tools part of Settings', await page.eval(
      '!' + $('#settings') + '.hidden && !' + $('#toolsSettings') + '.hidden && ' + $('#tab-tools') + '.getAttribute("aria-selected") === "true"'));
    await page.escape();
    await post('/api/tools', { enabled: true, files: true, tests: false, testCommand: '', testSeconds: 60, notifications: true });
    await closeDrawer();
    await openDrawer();
    await page.waitFor($('#project-off') + '.hidden').catch(() => {});
    check('with files on again, the drawer drops that line', await page.eval($('#project-off') + '.hidden'));
    await closeDrawer();

    // A task as long as one can be: the card holds 400 characters and stays inside the drawer.
    await newTeamChat();
    await ask(page, '[team-edge] Please do the long job.');
    await page.waitFor(textOf('#project-badge') + ' === "1"', 10000).catch(() => {});
    const edgeId = await freshChat();
    await openDrawer();
    const boardEdge = await page.eval(boardRows);
    check('a task of 2000 characters shows as 400 on its card, ending in dots, and the card keeps all of it in its tooltip', boardEdge.length === 1 &&
      boardEdge[0].text.length === 400 && boardEdge[0].text.endsWith('...') && boardEdge[0].text.startsWith('[team-task] xxx') &&
      await page.eval($('#project-tasks .task-text') + '.title.length === 2000'), boardEdge.map((r) => r.text.length));
    check('the long card stays inside the drawer', await page.eval(`(() => {
      const panel = ${PANEL};
      return panel.scrollWidth <= panel.clientWidth + 1 && document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1;
    })()`));
    await sleep(800); // the drawer slides in for half a second
    await page.layout('project drawer, a task of 2000 characters');
    await closeDrawer();

    // A bot that is not a team's has no project: the button goes and a drawer that was open is shut.
    await openDrawer();
    await page.click('#bot-list .bot-btn[data-bot-id="' + claudeId + '"]');
    await page.waitFor(BTN + '.hidden', 10000).catch(() => {});
    check('opening a chat of a single bot hides the Project button and shuts the drawer', await page.eval(BTN + '.hidden && ' + drawerShut));
    await page.click(crewButton);
    await page.waitFor($(crewButton) + '.getAttribute("aria-pressed") === "true"').catch(() => {});
    await page.click('#chat-list .chat-item[data-id="' + secondId + '"]');
    await page.waitFor('!' + BTN + '.hidden').catch(() => {});
    check('and going back to the team brings the button back, with the drawer still shut', await page.eval('!' + BTN + '.hidden && ' + drawerShut));

    // Narrow windows: the drawer fits inside the window, nothing scrolls sideways, and the bar's buttons do not overlap.
    for (const chatId of [secondId, edgeId]) {
      await page.click('#chat-list .chat-item[data-id="' + chatId + '"]');
      await page.waitFor($('#chat-list .chat-item[data-id="' + chatId + '"]') + '.classList.contains("active")').catch(() => {});
      for (const width of [640, 480, 420]) {
        await page.size(width, 760);
        await sleep(400);
        if (chatId === secondId) {
          // The team chat's bar is the busiest: a longer name, the Project button, and the notch between them. The
          // avatar and the buttons stay clear of the notch, and its open card stays inside the window.
          const header = await page.eval(headerSpots);
          check('at ' + width + ' wide, in a team chat, the avatar and the buttons stay clear of the notch', header.leftEnds <= header.notch[0] && header.notch[1] <= header.rightStarts, header);
          await page.click('#notch-bar');
          await sleep(800);
          const card = await page.eval('(() => { const r = ' + $('#notch') + '.getBoundingClientRect(); return { open: ' + $('#notch') +
            '.dataset.open, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), width: innerWidth }; })()');
          check('at ' + width + ' wide the open notch card is wholly inside the window', card.open === 'true' && card.left >= 0 && card.right <= card.width && card.top >= 0, card);
          await page.shot('notch-open-' + width);
          await page.escape();
          await sleep(500);
        }
        await openDrawer();
        await sleep(300);
        const barSpots = await page.eval(drawerSpots);
        check('at ' + width + ' wide the drawer sits between the top bar and the text box', drawerFits(barSpots, 'project-panel'), barSpots);
        const fit = await page.eval(`(() => {
          const panel = ${PANEL}.getBoundingClientRect();
          const root = document.documentElement;
          const boxes = [${$('#btn-todo')}, ${BTN}, ${$('#model-select')}].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
          let overlap = false;
          for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
              const a = boxes[i];
              const b = boxes[j];
              if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlap = true;
            }
          }
          return { inside: panel.left >= -1 && panel.right <= innerWidth + 1 && panel.width >= 280, sideways: root.scrollWidth > root.clientWidth + 1,
            overlap, bar: boxes.length, panel: [Math.round(panel.left), Math.round(panel.right)], width: innerWidth };
        })()`);
        check('at ' + width + ' wide the drawer is inside the window, nothing scrolls sideways, and the bar buttons do not overlap',
          fit.inside && !fit.sideways && !fit.overlap && fit.bar === 3, fit);
        await page.layout(width + ' wide project drawer');
        if (chatId === secondId) await page.shot('project-drawer-' + width);
        await closeDrawer();
      }
      await page.size(1280, 820);
      await sleep(400);
    }
    check('no errors in the project steps', page.errors.length === 0, page.errors);

    await page.click('#panel-edit');
    await page.waitFor('!' + $('#team-editor') + '.hidden');
    check('the team chat opens Crew in its editor, with Save and Delete', await page.eval(
      textOf('#team-title') + ' === "Edit Crew" && ' + textOf('#team-save') + ' === "Save" && !' + $('#team-delete') + '.hidden && ' +
      $('#team-name') + '.value === "Crew"'));
    await page.click('#team-delete');
    await page.waitFor('!' + $('#confirm') + '.hidden');
    check('Delete asks first, and says the team chat is removed too', await page.eval(
      textOf('#confirm-text') + '.startsWith(\'Delete the team "Crew"?\') && ' +
      textOf('#confirm-text') + '.includes(\'removed from this PC too\')'));
    await page.click('#confirm-cancel');
    await page.waitFor($('#confirm') + '.hidden');
    check('Cancel keeps Crew and its chat', (await get('/api/state')).teams.some((t) => t.id === crew.id) &&
      (await get('/api/chats')).chats.some((c) => c.team === crew.id));
    await page.size(420, 760);
    await sleep(400);
    await page.layout('420 wide team editor');
    await page.shot('team-editor-phone');
    await page.click('#team-editor [data-close]');
    await page.waitFor($('#team-editor') + '.hidden');
    await page.layout('420 wide team chat');
    await page.shot('team-chat-phone');
    await page.size(1280, 820);
    await sleep(400);

    await page.click('#panel-edit');
    await page.waitFor('!' + $('#team-editor') + '.hidden');
    await page.click('#team-delete');
    await page.waitFor('!' + $('#confirm') + '.hidden');
    await page.click('#confirm-ok');
    await page.waitFor($('#team-editor') + '.hidden');
    const afterTeam = await get('/api/state');
    const chatsLeft = (await get('/api/chats')).chats;
    const railTeams = await page.eval(count('#team-list .team-btn'));
    check('Delete removes Crew from the server, the rail and the chat list', !afterTeam.teams.some((t) => t.id === crew.id) &&
      chatsLeft.every((c) => c.team !== crew.id) && railTeams === 0, { teams: afterTeam.teams.length, railTeams });

    // Ada goes too, so the bots are the same again for the update screens.
    await page.click('#bot-list .bot-btn[data-bot-id="' + adaId + '"]');
    await page.waitFor($('.bot-btn.active') + '.dataset.botId === ' + JSON.stringify(adaId));
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    await page.click('#bot-delete');
    await page.waitFor('!' + $('#confirm') + '.hidden');
    await page.click('#confirm-ok');
    await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
    check('Ada is deleted, and the rail is back to two bots', (await get('/api/state')).bots.length === 2);
    check('no errors in the team steps', page.errors.length === 0, page.errors);

    // ---- a start-up that fails: the page says so in words, and Try again gets the person on. The server
    // is not stopped for this: the page's own requests are refused, the way a program that is not answering would.
    {
      const marked = page.errors.length;
      const blockedLoad = async (patterns, ready) => {
        await page.send('Network.setBlockedURLs', { urls: patterns });
        await page.eval('window.__before_reload = true');
        await page.send('Page.reload');
        await page.waitFor('!window.__before_reload && document.readyState === "complete" && ' + ready, 20000);
        await sleep(300);
      };
      await page.send('Network.enable');
      await blockedLoad(['*/api/state*'], '!' + $('#boot') + '.hidden');
      check('a start-up that fails says so in words and offers Try again, with the keyboard on it', await page.eval(
        textOf('#boot-title') + ' === "Aether could not start" && ' + textOf('#boot-msg') + ' === "Cannot reach Aether on this PC. Is it still running?" && ' +
        textOf('#boot-retry') + ' === "Try again" && document.activeElement === ' + $('#boot-retry')),
      await page.eval(textOf('#boot-title') + ' + "|" + ' + textOf('#boot-msg')));
      await page.shot('boot-failed');
      await page.escape();
      check('Escape leaves the dialog open: it has one way on, Try again', await page.eval('!' + $('#boot') + '.hidden'));
      // With a window open under the dialog, Escape has nothing to close either: the dialog is what is on top, and Escape
      // pressed on its own would close Settings, as it does on any other screen.
      await page.click('#btn-settings');
      await page.waitFor('!' + $('#settings') + '.hidden');
      await page.escape();
      await sleep(200);
      check('and what is open under the dialog is left alone: Escape closes nothing while it is up', await page.eval(
        '!' + $('#boot') + '.hidden && !' + $('#settings') + '.hidden'));
      await page.click('#settings [data-close]');
      await page.waitFor($('#settings') + '.hidden');
      await page.click('#boot-retry'); // still refused: it fails again, and the button is ready for another go
      await page.waitFor(textOf('#boot-retry') + ' === "Try again" && !' + $('#boot-retry') + '.disabled', 8000);
      check('Try again while it still fails keeps the dialog, with the button ready again', await page.eval('!' + $('#boot') + '.hidden'));
      await page.send('Network.setBlockedURLs', { urls: [] });
      await page.click('#boot-retry');
      await page.waitFor($('#boot') + '.hidden && ' + count('#bot-list .bot-btn') + ' === 2', 12000);
      check('Try again, once it can, loads the bots and the chat and takes the dialog away', await page.eval(
        count('#bot-list .bot-btn') + ' === 2 && ' + count('#chat-list .chat-item') + ' > 0 && ' + $('#panel-name') + '.textContent !== ""'));
      // Only the last chat fails to open: no dialog, the bots are on the rail, and the page of the chat says so with its own
      // Try again. The person may also just click another bot.
      await blockedLoad(['*/api/chats/*'], count('#thread .error-box') + ' === 1');
      check('when only the last chat does not open, its page says so and offers Try again, with the bots on the rail', await page.eval(
        $('#boot') + '.hidden && ' + count('#bot-list .bot-btn') + ' === 2 && ' +
        textOf('#thread .error-box') + '.indexOf("This chat did not open.") !== -1 && ' +
        textOf('#thread .act') + ' === "Try again"'), await page.eval(textOf('#thread .error-box')));
      await page.shot('boot-chat-failed');
      await page.send('Network.setBlockedURLs', { urls: [] });
      await page.click('#thread .act');
      await page.waitFor(count('#thread .error-box') + ' === 0 && ' + count('#thread .msg') + ' > 0', 12000);
      check('Try again, once it can, opens the chat', await page.eval(count('#thread .msg') + ' > 0 && ' + $('#boot') + '.hidden'));
      await page.send('Network.disable');
      const refused = page.errors.splice(marked);
      check('the refused requests were the only errors, and no script failed', refused.every((e) => /Failed to load resource|net::ERR_/.test(String(e))), refused);
      await reload(page);
      check('a page loaded after that starts as usual, with no dialog', await page.eval($('#boot') + '.hidden && ' + count('#bot-list .bot-btn') + ' === 2'));
    }

    // ---- an update that works: the notch shows the download, then "ready"; the pill and Settings offer the restart
    if (NEW_EXE) {
      await stop(app);
      good = await startStandIn('fake_github.py', ['v99.0.0', NEW_EXE, '0.4']);  // slow enough to be seen
      app = await launch(data, env({ AETHER_UPDATE_BASE: good.url, AETHER_UPDATE_AUTO: '1' }), '1280x820');
      page = app.page;
      await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
      // The notch changes by itself, so record the modes it goes through.
      await page.eval('(() => { window.__modes = []; new MutationObserver(() => window.__modes.push(' + $('#notch') +
        '.dataset.mode)).observe(' + $('#notch') + ', { attributes: true, attributeFilter: ["data-mode"] }); })()');
      await page.waitFor($('#notch') + '.dataset.mode === "update"', 120000);
      check('the notch showed the download before it said ready', await page.eval('window.__modes.includes("download")'), await page.eval('window.__modes'));
      check('the notch says the update is ready and offers Restart now and Later', await page.eval(
        notch() + ' === "Update 99.0.0 ready" && ' + textOf('#notch-meta') + ' === "Restart" && ' + $('#notch') + '.dataset.open === "true" && ' +
        textOf('#notch-action') + ' === "Restart now" && ' + textOf('#notch-second') + ' === "Later"'), await page.eval(notch()));
      await page.shot('24-update-ready');
      await page.click('#notch-second');
      check('Later closes the notch, and the pill stays in the chat list', await page.eval(
        $('#notch') + '.dataset.open === "false" && !' + $('#update-pill') + '.hidden && !' + $('#tab-dot') + '.hidden'));
      await page.click('#btn-settings');
      await page.click('#tab-updates');
      check('Settings > Updates offers the restart and shows the release notes', await page.eval(
        '!' + $('#update-install') + '.hidden && ' + textOf('#update-notes') + '.includes("Faster start-up")'), await page.eval(textOf('#update-text')));
      await page.layout('settings, update ready');
      await page.shot('25-update-ready-settings');
      await page.escape();
      await page.click('#update-pill');
      await page.waitFor('!' + $('#confirm') + '.hidden');
      check('the restart is asked about first, with the version', await page.eval(
        textOf('#confirm-text') + ' === "Restart Aether to install version 99.0.0? Your chats are saved." && ' + textOf('#confirm-ok') + ' === "Restart now"'));
      await page.shot('26-update-confirm');
      await page.click('#confirm-cancel');
      await sleep(400);
      check('cancelling keeps everything as it was', await page.eval('!' + $('#update-pill') + '.hidden && ' + $('#confirm') + '.hidden'));
      check('no errors during the update', page.errors.length === 0, page.errors);
    } else {
      console.log('skipped: the update-ready screens (give --new-exe, a build numbered 99.0.0)');
    }

    // ---- pages a bot opens (the read_page tool). A little web site of our own stands in for the internet, and the engine
    // is started with the switch that exists only for tests (without it Aether never opens an address on this PC). The
    // stand-in Claude opens pages by the marker in the first message: [web-read] the home page, [web-another] a page that
    // is not there and then a second source, [web-table] two pages and a table of what they said, [web-hold] a page that
    // answers very slowly. The site lists every path it was asked for at /__hits.
    await stop(app);
    app = null;
    web = await startStandIn('fake_web.py');
    const site = web.url;
    const siteHost = site.slice('http://'.length);
    const siteHits = async () => (await fetch(site + '/__hits')).json();
    app = await launch(path.join(temp, 'web-data'), env({ AETHER_WEB_ALLOW_LOCAL: '1' }), '1280x820');
    page = app.page;
    await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
    await post('/api/fallback', { on: false });
    await post('/api/key', { key: 'sk-ant-test-ui-probe-0123456789abcdef' });
    await reload(page);
    const freshTools = await get('/api/tools');
    check('a fresh run has the web switch on, with tools on', freshTools.web === true && freshTools.enabled === true, freshTools);

    // What the chips of the open chat are, as the page draws them
    const pageChips = () => page.eval('[...document.querySelectorAll("#thread .tool-chip")].map((c) => ({' +
      ' tag: c.tagName, cls: c.className, text: c.textContent, title: c.title, href: c.tagName === "A" ? c.href : "",' +
      ' target: c.getAttribute("target") || "", rel: c.getAttribute("rel") || "" }))');
    const threadText = () => page.eval(textOf('#thread'));
    const newWebChat = async () => {
      await page.click('#new-chat');
      await page.waitFor($('#empty') + '.hidden === false');
    };
    const pageLink = (chip, address, title) => chip && chip.tag === 'A' && chip.cls === 'tool-chip ok page' && chip.href === address &&
      chip.target === '_blank' && chip.rel === 'noopener noreferrer' && chip.title === title;

    // One page: its chip is a link to that page, with the page's title and address as its tooltip
    await ask(page, '[web-read] Read ' + site + '/ now.');
    const home = await pageChips();
    check('a page that was read shows as one link chip: the site as its words, the page as where it goes', home.length === 1 &&
      home[0].text === 'read_page ' + siteHost && pageLink(home[0], site + '/', 'Aether Test Site · ' + site + '/'), home);
    // (the page labels the second pass "Tool results · pass 2", as it does for every tool; the results themselves stay hidden)
    check('the reply says what the page said, and shows no tool block and none of what the page gave the bot', (await threadText()).includes(
      'The page welcomes me to the Aether test site.') && !/<tool>|url: |Address:|Links in this part|\[1\] /.test(await threadText()), await threadText());
    const readHits = await siteHits();
    check('the site was asked for the home page once, and nothing else', JSON.stringify(readHits) === JSON.stringify(['/']), readHits);
    await page.layout('a page that was read');
    await reload(page);
    const homeAgain = await pageChips();
    check('after the page is loaded again the chip is still a link, as it was', JSON.stringify(homeAgain) === JSON.stringify(home), homeAgain);

    // An address nobody gave is refused: the bot asks for /prices, but the person only named /missing. The site never sees it.
    await newWebChat();
    await ask(page, '[web-another] Find the prices on ' + site + '/missing or somewhere else.');
    const refusedChips = await pageChips();
    check('a page that is not there is a red chip that says (failed), with the reason as its tooltip, and it is not a link',
      refusedChips.length === 2 && refusedChips[0].tag === 'SPAN' && refusedChips[0].cls === 'tool-chip fail' && refusedChips[0].href === '' &&
      refusedChips[0].text === 'read_page ' + siteHost + '/missing (failed)' && refusedChips[0].title === 'That page was not found (error 404).', refusedChips);
    check('an address nobody gave is a red chip too, with the refusal as its tooltip, and the site never saw it',
      refusedChips[1].tag === 'SPAN' && refusedChips[1].cls === 'tool-chip fail' && refusedChips[1].href === '' &&
      refusedChips[1].text === 'read_page ' + siteHost + '/prices (failed)' &&
      refusedChips[1].title.startsWith('That address was not given by the person, found by a search or shown on a page you read') &&
      !(await siteHits()).includes('/prices'), refusedChips);
    await page.layout('a refused address');
    await page.shot('web-refused');

    // The same, when the person named both sources: the first is not there, so the bot goes on to the second
    await newWebChat();
    await ask(page, '[web-another] Find the prices: try ' + site + '/missing first, then ' + site + '/prices.');
    const another = await pageChips();
    check('the second source that opened is a link chip to its page, after the red chip of the first',
      another.length === 2 && another[0].cls === 'tool-chip fail' && another[0].text === 'read_page ' + siteHost + '/missing (failed)' &&
      pageLink(another[1], site + '/prices', 'Prices · ' + site + '/prices') && another[1].text === 'read_page ' + siteHost + '/prices', another);
    check('the reply says what the second source said', (await threadText()).includes('PRICES-MARKER-3'), await threadText());
    await page.layout('a page that failed, then another');
    await page.shot('web-failed');

    // Two pages by link number, and a table that links to them
    await newWebChat();
    await ask(page, '[web-table] Put the docs and the prices of ' + site + ' in a table with links.');
    const table = await pageChips();
    check('the home page and the two pages read through its links are three link chips, in the order they were read',
      table.length === 3 && pageLink(table[0], site + '/', 'Aether Test Site · ' + site + '/') &&
      pageLink(table[1], site + '/docs', 'Docs · ' + site + '/docs') && pageLink(table[2], site + '/prices', 'Prices · ' + site + '/prices'), table);
    const grid = await page.eval('(() => { const last = [...document.querySelectorAll("#thread .msg.assistant")].pop();' +
      ' const t = last && last.querySelector("table"); if (!t) return null;' +
      ' return { head: [...t.querySelectorAll("th")].map((c) => c.textContent), rows: [...t.querySelectorAll("tbody tr")].map((r) =>' +
      ' [...r.children].map((c) => c.textContent)), links: [...t.querySelectorAll("a")].map((a) => a.href + "|" + a.target + "|" + a.rel) }; })()');
    check('the reply\'s table has its two rows and a link to each page, opening in a new tab', !!grid &&
      JSON.stringify(grid.head) === JSON.stringify(['Page', 'What it says']) &&
      JSON.stringify(grid.rows) === JSON.stringify([['Docs', 'DOCS-MARKER-7'], ['Prices', 'Basic costs 5 dollars. Pro costs 12 dollars.']]) &&
      JSON.stringify(grid.links) === JSON.stringify([site + '/docs|_blank|noopener noreferrer', site + '/prices|_blank|noopener noreferrer']), grid);
    await page.layout('a table with links');
    await page.shot('web-chips');
    await page.size(420, 820);
    await sleep(500);
    check('in a narrow window every chip still shows, and none sticks out', (await pageChips()).length === 3 && await page.eval(
      '[...document.querySelectorAll("#thread .tool-chip")].every((c) => { const r = c.getBoundingClientRect();' +
      ' return r.left >= 0 && r.right <= innerWidth; })'));
    await page.eval('(() => { const last = [...document.querySelectorAll("#thread .msg.assistant")].pop(); last.scrollIntoView({ block: "end" }); })()');
    await sleep(400);
    check('in a narrow window the table stays inside the window (it scrolls on its own)', await page.eval(
      '(() => { const w = document.querySelector("#thread .tablewrap"); const r = w.getBoundingClientRect();' +
      ' return !!w && r.left >= 0 && r.right <= innerWidth; })()'));
    // (a text node that sits on two lines has two boxes: one for each line)
    const wordLines = await page.eval('(() => { const out = [];' +
      ' for (const cell of document.querySelectorAll("#thread .tablewrap tr > :first-child")) {' +
      ' const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);' +
      ' for (let n = walker.nextNode(); n; n = walker.nextNode()) { const r = document.createRange(); r.selectNodeContents(n);' +
      ' out.push(n.textContent + ":" + r.getClientRects().length); } }' +
      ' return out; })()');
    check('in a narrow window the words of the table stay whole: each first-column word sits on one line',
      JSON.stringify(wordLines) === JSON.stringify(['Page:1', 'Docs:1', 'Prices:1']), wordLines);
    await page.layout('420 wide, a table with links');
    await page.shot('web-chips-narrow');
    await page.size(1280, 820);
    await sleep(400);

    // A form on a page: the bot reads the shop page, sends its search form with the four fields it wrote, and reads what
    // came back. The form's chip says "form" and then the address it sent to (cut to 40 characters), and links to the answer.
    await newWebChat();
    const hitsBeforeForm = (await siteHits()).length;
    await ask(page, '[web-form] Look in the shop at ' + site + '/shop for red shoes that cost 50 dollars or less.');
    const findPath = '/find?q=red+shoes&max=50&sort=price&instock=1';
    const cutLabel = (words) => (words.length > 40 ? words.slice(0, 37) + '...' : words);
    const formChips = await pageChips();
    check('a form that was sent is a link chip that says "form" and where it went, between the shop and the page its answer linked to',
      formChips.length === 3 && pageLink(formChips[0], site + '/shop', 'Shoe Shop · ' + site + '/shop') &&
      formChips[0].text === 'read_page ' + siteHost + '/shop' &&
      pageLink(formChips[1], site + findPath, 'Shoe finder · ' + site + findPath) &&
      formChips[1].text === 'read_page ' + cutLabel('form ' + siteHost + findPath) &&
      pageLink(formChips[2], site + '/prices', 'Prices · ' + site + '/prices') && formChips[2].text === 'read_page ' + siteHost + '/prices', formChips);
    const formHits = (await siteHits()).slice(hitsBeforeForm);
    check('the site was asked for the shop, then for the search with exactly the four fields the bot wrote, then for the linked page: no POST',
      JSON.stringify(formHits) === JSON.stringify(['/shop', findPath, '/prices']), formHits);
    const formText = await threadText();
    check('the reply says what the answer said, and shows no tool block, no form number and none of the fields the bot wrote',
      formText.includes('FIND-MARKER-4') && formText.includes('costs 5 dollars') &&
      !/<tool>|form: 1|\[form 1\]|You sent form|q: red shoes|instock/.test(formText), formText);
    await page.layout('a form that was sent');
    await page.shot('web-form');
    await reload(page);
    const formAgain = await pageChips();
    check('after the page is loaded again the form chip is still a link to the answer, as it was', JSON.stringify(formAgain) === JSON.stringify(formChips), formAgain);
    await page.size(420, 820);
    await sleep(500);
    check('in a narrow window the three chips of a form still show, and none sticks out', (await pageChips()).length === 3 && await page.eval(
      '[...document.querySelectorAll("#thread .tool-chip")].every((c) => { const r = c.getBoundingClientRect();' +
      ' return r.left >= 0 && r.right <= innerWidth && r.width > 0; })'));
    await page.layout('420 wide, a form that was sent');
    await page.shot('web-form-narrow');
    await page.size(1280, 820);
    await sleep(400);

    // Forms that cannot be sent: the one that goes to another site (the site passes the answer on to the same server by
    // another name), a number the page never showed, and a field the form does not have. Each is a red chip with the reason as
    // its tooltip; the site is asked once, for the first one, and never for the answer of another site, a POST or a login.
    await newWebChat();
    const hitsBeforeRefusedForms = (await siteHits()).length;
    await ask(page, '[web-form-refused] Look at ' + site + '/shop and try its forms.');
    const refusedForms = await pageChips();
    const leftSite = 'The site tried to send the answer to another site, so Aether stopped.';
    const noThirdForm = 'There is no form 3. Forms are numbered 1 to 2 on the pages you have read.';
    const noColour = 'This form has no field called "colour". Its fields: q, max, sort, instock.';
    const failedForm = (chip, number, reason) => chip && chip.tag === 'SPAN' && chip.cls === 'tool-chip fail' && chip.href === '' &&
      chip.text === 'read_page form ' + number + ' (failed)' && chip.title === reason;
    check('a form the bot cannot send is a red chip that says (failed), with the reason as its tooltip and no link, after the shop it read',
      refusedForms.length === 4 && pageLink(refusedForms[0], site + '/shop', 'Shoe Shop · ' + site + '/shop') &&
      failedForm(refusedForms[1], 2, leftSite) && failedForm(refusedForms[2], 3, noThirdForm) && failedForm(refusedForms[3], 1, noColour), refusedForms);
    const refusedFormHits = (await siteHits()).slice(hitsBeforeRefusedForms);
    check('the site was asked for the shop and once for the form that leaves it: never for the other site, the search, a POST or a login',
      JSON.stringify(refusedFormHits) === JSON.stringify(['/shop', '/leave?q=other+shop']), refusedFormHits);
    check('the reply ends with what the bot said after the refusals', (await threadText()).includes('None of those worked.'), await threadText());
    await page.layout('forms that were refused');
    await page.shot('web-form-refused');

    // Buttons on a page: the bot reads the sort page, presses the second of the form's three buttons (Rating), follows the one
    // link the answer has and answers with a table of links. A pressed button is drawn like a sent form: its chip says "form"
    // and then the address it went to (cut to 40 characters), and links to the answer.
    await newWebChat();
    const hitsBeforeButton = (await siteHits()).length;
    await ask(page, '[web-click-flow] Sort the shoes at ' + site + '/sort by their rating and tell me the price.');
    const sortedPath = '/sorted?q=shoes&sort=rating';
    const buttonChips = await pageChips();
    check('a button that was pressed is a link chip that says "form" and where it went, between the sort page and the page its answer linked to',
      buttonChips.length === 3 && pageLink(buttonChips[0], site + '/sort', 'Sort the list · ' + site + '/sort') &&
      buttonChips[0].text === 'read_page ' + siteHost + '/sort' &&
      pageLink(buttonChips[1], site + sortedPath, 'Sorted list · ' + site + sortedPath) &&
      buttonChips[1].text === 'read_page ' + cutLabel('form ' + siteHost + sortedPath) &&
      pageLink(buttonChips[2], site + '/prices', 'Prices · ' + site + '/prices') && buttonChips[2].text === 'read_page ' + siteHost + '/prices', buttonChips);
    const buttonHits = (await siteHits()).slice(hitsBeforeButton);
    check('the site was asked for the sort page, then for the answer with what the Rating button sends (not the other two buttons), then for the linked page: no POST',
      JSON.stringify(buttonHits) === JSON.stringify(['/sort', sortedPath, '/prices']), buttonHits);
    const buttonGrid = await page.eval('(() => { const last = [...document.querySelectorAll("#thread .msg.assistant")].pop();' +
      ' const t = last && last.querySelector("table"); if (!t) return null;' +
      ' return { head: [...t.querySelectorAll("th")].map((c) => c.textContent), rows: [...t.querySelectorAll("tbody tr")].map((r) =>' +
      ' [...r.children].map((c) => c.textContent)), links: [...t.querySelectorAll("a")].map((a) => a.href + "|" + a.target + "|" + a.rel) }; })()');
    check('the reply\'s table (the words of the stand-in Claude) is drawn as a table of two rows whose links open in a new tab', !!buttonGrid &&
      JSON.stringify(buttonGrid.head) === JSON.stringify(['Page', 'What it says']) &&
      JSON.stringify(buttonGrid.rows) === JSON.stringify([['Sorted by rating', 'SORTED-MARKER-5'], ['Prices', 'Basic costs 5 dollars. Pro costs 12 dollars.']]) &&
      JSON.stringify(buttonGrid.links) === JSON.stringify([site + sortedPath + '|_blank|noopener noreferrer', site + '/prices|_blank|noopener noreferrer']), buttonGrid);
    const buttonText = await threadText();
    check('the reply shows no tool block, no form or button number and none of the words the page gave the bot',
      buttonText.includes('Pressing the Rating button.') &&
      !/<tool>|form: 1|click: 2|You sent form|button "Rating"|\[form 1\]|Buttons \(write click|SORT-MARKER-6|in the order you pick|Newest first|the shop got/.test(buttonText), buttonText);
    await page.layout('a button that was pressed');
    await page.shot('web-buttons');
    await reload(page);
    const buttonAgain = await pageChips();
    check('after the page is loaded again the chip of the pressed button is still a link to its answer, as it was', JSON.stringify(buttonAgain) === JSON.stringify(buttonChips), buttonAgain);
    await page.size(420, 820);
    await sleep(500);
    check('in a narrow window the three chips of a pressed button still show, and none sticks out', (await pageChips()).length === 3 && await page.eval(
      '[...document.querySelectorAll("#thread .tool-chip")].every((c) => { const r = c.getBoundingClientRect();' +
      ' return r.left >= 0 && r.right <= innerWidth && r.width > 0; })'));
    await page.layout('420 wide, a button that was pressed');
    await page.shot('web-buttons-narrow');
    await page.size(1280, 820);
    await sleep(400);

    // Buttons that cannot be pressed: one the form does not have, a button named in words and a click with a link. Each is a
    // red chip with the reason as its tooltip; the site is asked for the sort page and for nothing else.
    await newWebChat();
    const hitsBeforeRefusedButtons = (await siteHits()).length;
    await ask(page, '[web-click-refused] Look at ' + site + '/sort and try its buttons.');
    const refusedButtons = await pageChips();
    const noFourth = 'There is no button 4 in this form. Its buttons are numbered 1 to 3.';
    const inWords = 'Say which button to press: click is the number of a button in the form\'s list of buttons, like click: 2.';
    const onALink = 'click presses a button of a form, so it goes with form: the form\'s number. To follow a link, give link: its number.';
    const failedChip = (chip, words, reason) => chip && chip.tag === 'SPAN' && chip.cls === 'tool-chip fail' && chip.href === '' &&
      chip.text === 'read_page ' + words + ' (failed)' && chip.title === reason;
    check('a button the bot cannot press is a red chip that says (failed), with the reason as its tooltip and no link, after the sort page it read',
      refusedButtons.length === 4 && pageLink(refusedButtons[0], site + '/sort', 'Sort the list · ' + site + '/sort') &&
      failedChip(refusedButtons[1], 'form 1', noFourth) && failedChip(refusedButtons[2], 'form 1', inWords) &&
      failedChip(refusedButtons[3], 'link 1', onALink), refusedButtons);
    const refusedButtonHits = (await siteHits()).slice(hitsBeforeRefusedButtons);
    check('the site was asked for the sort page and for nothing else: no button was pressed',
      JSON.stringify(refusedButtonHits) === JSON.stringify(['/sort']), refusedButtonHits);
    check('the reply ends with what the bot said after the buttons were refused', (await threadText()).includes('None of those worked.'), await threadText());
    await page.layout('buttons that were refused');
    await page.shot('web-buttons-refused');

    // A page that answers slowly, and Stop: the run ends at once, says so, and the chat is still usable
    await newWebChat();
    const callsBefore = (await calls()).length;
    await page.type('#input', '[web-hold] Read ' + site + '/hold now.');
    await page.enter();
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 5000).catch(() => {});
    const askedFor = async () => {
      const end = Date.now() + 15000;
      for (;;) {
        if ((await siteHits()).includes('/hold')) return true;
        if (Date.now() > end) return false;
        await sleep(100);
      }
    };
    check('the slow page is being waited for (the site was asked for it)', await askedFor(), await siteHits());
    const stoppedAt = Date.now();
    await page.click('#btn-send');
    await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 10000).catch(() => {});
    const stopTook = Date.now() - stoppedAt;
    check('Stop ends the run within 3 seconds, though the page has not answered', stopTook < 3000, stopTook);
    await page.waitFor(count('#thread .run-end') + ' === 1', 4000).catch(() => {});
    const stopped = await pageChips();
    check('the run says "You stopped it."', await page.eval(textOf('#thread .run-end') + ' === "You stopped it."'),
      await page.eval(textOf('#thread .run-end')));
    check('the page that was being read is a red chip that says Stopped.', stopped.length === 1 && stopped[0].tag === 'SPAN' &&
      stopped[0].cls === 'tool-chip fail' && stopped[0].title === 'Stopped.' && stopped[0].text === 'read_page ' + siteHost + '/hold (failed)', stopped);
    check('the bot was not asked again after Stop: one request to the model for the whole run', (await calls()).length === callsBefore + 1,
      (await calls()).length - callsBefore);
    await page.layout('a stopped page read');
    await page.shot('web-stopped');
    await ask(page, 'Thanks, that is all.');
    check('the chat answers the next message', await page.eval(count('#thread .msg.assistant') + ' >= 2 && !' +
      $('#btn-send') + '.classList.contains("stop")'));
    check('no errors in the page during the web steps', page.errors.length === 0, page.errors);

    // ---- the search box (Ctrl+K), Copy this chat, and Edit and Send again. Its own data folder: a fresh run with three
    // bots, a team and eight chats made through the engine, so the box has something to list. The stand-in Claude answers
    // "You said: <the words>." to every message, which is what the copied chat and the edited answer are read against.
    await stop(app);
    app = null;
    app = await launch(path.join(temp, 'palette-data'), env({}), '1280x820');
    page = app.page;
    await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
    await post('/api/fallback', { on: false });
    await post('/api/key', { key: 'sk-ant-test-ui-probe-0123456789abcdef' });
    const palState = await get('/api/state');
    const palLightning = palState.bots[0];
    const palClaude = palState.bots[1];
    const palStudy = await post('/api/bots', { name: 'Study buddy', instructions: 'Be brief.' });
    const palCrew = await post('/api/teams', { name: 'Study crew', bots: [palLightning.id, palStudy.id] });
    // The chats are made oldest first, so the newest is the last one: the box lists the six newest of them when nothing is typed.
    const PAL_CHATS = [
      { title: 'Math homework: fractions', bot: palLightning },
      { title: 'Ideas for a robot name', bot: palLightning },
      { title: 'Spanish words to learn', bot: palClaude },
      { title: 'Book report on Holes', bot: palLightning },
      { title: 'Plan for the science fair', team: palCrew },
      { title: 'Dinner ideas', bot: palClaude },
      { title: 'Soccer practice schedule', bot: palLightning },
      { title: 'Notes on volcanoes', bot: palLightning },
    ];
    const palIds = [];
    for (const wanted of PAL_CHATS) {
      const made = wanted.team ? await post('/api/teams/' + wanted.team.id + '/chats', {}) : await post('/api/chats', { botId: wanted.bot.id });
      await post('/api/chats/' + made.id + '/update', { title: wanted.title });
      palIds.push(made.id);
      await sleep(25);
    }
    check('the search box has something to list: three bots, a team and eight named chats were made through the engine',
      palIds.length === 8 && palIds.every((id) => typeof id === 'string' && id !== '') && typeof palStudy.id === 'string' && typeof palCrew.id === 'string' &&
      (await get('/api/chats')).chats.map((c) => c.title).sort().join('|') === PAL_CHATS.map((c) => c.title).sort().join('|'), palIds);
    await reload(page);
    await page.waitFor(count('#bot-list .bot-btn') + ' === 3 && ' + count('#team-list .team-btn') + ' === 1');

    // What the box shows, read from the page the way a person sees it
    const palRows = () => page.eval(`[...document.querySelectorAll("#palette-list .palette-row")].map((r) => ({
      id: r.dataset.id, label: r.querySelector(".palette-label").textContent,
      hint: r.querySelector(".palette-hint") ? r.querySelector(".palette-hint").textContent : "",
      kind: r.querySelector(".palette-kind").textContent, marked: [...r.querySelectorAll(".palette-label mark")].map((m) => m.textContent),
      selected: r.getAttribute("aria-selected") === "true" }))`);
    const palAt = async () => (await palRows()).findIndex((r) => r.selected);
    const palHidden = () => page.eval($('#palette') + '.hidden');
    const palWait = (expression, ms) => page.waitFor(expression, ms || 6000).then(() => true, () => false);
    const palActive = () => page.eval('(() => { const a = document.activeElement; return a ? (a.id || a.className || a.tagName) : ""; })()');
    // A key pressed together with Ctrl (2), Command (4), Alt (1) or Shift (8): the page's own key helper has no modifiers
    const palChord = async (key, code, vk, modifiers) => {
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const palK = (modifiers) => palChord('k', 'KeyK', 75, modifiers);
    const palOpen = async () => {
      await palK(2);
      return palWait('!' + $('#palette') + '.hidden', 4000);
    };
    // The field is set the way typing sets it: the value, then the input event the page listens for
    const palSet = (text) => page.eval('(() => { const f = document.querySelector("#palette-input"); f.focus(); f.value = ' +
      JSON.stringify(text) + '; f.dispatchEvent(new Event("input", {bubbles: true})); })()');
    const palToasts = () => page.eval('[...document.querySelectorAll("#toast .toast-text")].map((t) => t.textContent)');
    const palClearToasts = () => page.eval('document.querySelectorAll("#toast .toast-item").forEach((t) => t.click())');
    const palClipboard = () => page.eval('navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }');
    const palClean = async () => {
      await page.click('#new-chat');
      await page.waitFor($('#empty') + '.hidden === false');
    };
    const palCenter = (selector) => page.eval(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
    const palThread = () => page.eval(`({ users: [...document.querySelectorAll("#thread .msg.user .bubble")].map((b) => b.textContent),
      replies: [...document.querySelectorAll("#thread .msg.assistant .md")].map((b) => b.textContent.trim()),
      editBtns: document.querySelectorAll("#thread .edit-btn").length, boxes: document.querySelectorAll("#thread .edit-box").length,
      tags: [...document.querySelectorAll("#thread .user-foot .tag")].map((t) => t.textContent) })`);
    const palSetEdit = (text) => page.eval('(() => { const e = document.querySelector("#thread .edit-input"); e.focus(); e.value = ' +
      JSON.stringify(text) + '; e.dispatchEvent(new Event("input", {bubbles: true})); })()');
    const palSaveEdit = '#thread .edit-row button.btn.small:not(.ghost)';
    const palCancelEdit = '#thread .edit-row button.btn.ghost';
    const palCalls = async () => (await calls()).length;
    await palClipboard();

    // ---- the empty box on a clean page
    await palClean();
    await page.eval($('#input') + '.focus()');
    const opened = await palOpen();
    const openFacts = await page.eval(`({ focus: document.activeElement.id, inert: ${$('#app')}.inert, role: ${$('#palette-input')}.getAttribute("role"),
      modal: ${$('#palette .modal-card')}.getAttribute("aria-modal"), controls: ${$('#palette-input')}.getAttribute("aria-controls"),
      listRole: ${$('#palette-list')}.getAttribute("role"), title: ${$('#palette-title')}.textContent })`);
    check('Ctrl+K opens the search box: the cursor is in its field, the page behind takes no keys, and it is a dialog with a list of options',
      opened && openFacts.focus === 'palette-input' && openFacts.inert === true && openFacts.role === 'combobox' && openFacts.modal === 'true' &&
      openFacts.controls === 'palette-list' && openFacts.listRole === 'listbox' && openFacts.title === 'Search and commands', openFacts);
    const emptyRows = await palRows();
    const wantEmpty = ['new-chat', 'new-bot', 'new-team', 'shortcuts',
      'chat:' + palIds[7], 'chat:' + palIds[6], 'chat:' + palIds[5], 'chat:' + palIds[4], 'chat:' + palIds[3], 'chat:' + palIds[2],
      'bot:' + palLightning.id, 'bot:' + palClaude.id, 'bot:' + palStudy.id, 'team:' + palCrew.id]
      .concat(['claude', 'local', 'tools', 'console', 'sound', 'skills', 'routines', 'updates'].map((tab) => 'settings:' + tab));
    check('with nothing typed it lists the actions, the six newest chats, the bots, the team and the eight Settings pages, in that order',
      JSON.stringify(emptyRows.map((r) => r.id)) === JSON.stringify(wantEmpty), emptyRows.map((r) => r.id));
    check('the two oldest chats are not listed until something is typed (the box would be mostly chats)',
      !emptyRows.some((r) => r.id === 'chat:' + palIds[0] || r.id === 'chat:' + palIds[1]));
    check('each row says what it is: Action, Chat, Bot, Team or Settings, and New chat names the bot it is for',
      emptyRows[0].kind === 'Action' && emptyRows[0].label === 'New chat' && emptyRows[0].hint === 'with Lightning' &&
      emptyRows.filter((r) => r.kind === 'Chat').length === 6 && emptyRows.filter((r) => r.kind === 'Bot').length === 3 &&
      emptyRows.filter((r) => r.kind === 'Team').length === 1 && emptyRows.filter((r) => r.kind === 'Settings').length === 8 &&
      emptyRows.find((r) => r.id === 'settings:local').label === 'Settings: Local AI', emptyRows.slice(0, 5));
    const chatHints = emptyRows.filter((r) => r.kind === 'Chat').map((r) => r.hint);
    check('a chat says whose it is and how long ago: the bot, or the team for a team chat',
      /^Lightning · (just now|\d+ min ago)$/.test(chatHints[0]) && /^Claude · (just now|\d+ min ago)$/.test(chatHints[2]) &&
      /^Study crew · (just now|\d+ min ago)$/.test(chatHints[3]), chatHints);
    check('the first row is the one Enter opens: it is marked, and the field tells a screen reader which row it is', await page.eval(
      `${$('#palette-list .palette-row')}.getAttribute("aria-selected") === "true" && ${$('#palette-input')}.getAttribute("aria-activedescendant") === "palette-row-0"`));
    check('the line under the rows counts them', (await page.eval(textOf('#palette-status'))) === '22 results.', await page.eval(textOf('#palette-status')));
    await page.layout('the search box');
    await page.shot('palette-empty');

    // ---- typing: every chat is searched, the letters that matched are marked, and a word the row is also known by finds it
    await page.type('#palette-input', 'math');
    const mathRows = await palRows();
    check('typing searches every chat, the old ones too: "math" finds "Math homework: fractions" first, with the letters that matched marked',
      mathRows.length >= 1 && mathRows[0].id === 'chat:' + palIds[0] && mathRows[0].label === 'Math homework: fractions' &&
      mathRows[0].marked.join('') === 'Math' && mathRows[0].kind === 'Chat' && mathRows[0].selected, mathRows.slice(0, 3));
    await page.layout('the search box with a search typed');
    await page.shot('palette-typed');
    await page.enter();
    const mathOpen = await palWait(textOf('#chat-title') + ' === "Math homework: fractions" && ' + $('#palette') + '.hidden', 8000);
    check('Enter opens the chat that was found: the box closes and the chat is open with its name above',
      mathOpen && (await palActive()) !== 'palette-input' && (await page.eval($('#app') + '.inert')) === false, await page.eval(textOf('#chat-title')));
    await palOpen();
    await page.type('#palette-input', 'hotkeys');
    const hotRows = await palRows();
    check('a word a row is also known by finds it, and says so: "hotkeys" finds Keyboard shortcuts, as Found by "hotkeys"',
      hotRows.length >= 1 && hotRows[0].id === 'shortcuts' && hotRows[0].hint === 'Found by "hotkeys"' && hotRows[0].label === 'Keyboard shortcuts', hotRows.slice(0, 3));
    await page.type('#palette-input', 'ollama');
    const ollamaRows = await palRows();
    check('"ollama" finds the Local AI page of Settings',
      ollamaRows.length >= 1 && ollamaRows[0].id === 'settings:local' && ollamaRows[0].kind === 'Settings' && ollamaRows[0].hint === 'Found by "ollama"', ollamaRows.slice(0, 3));
    await page.enter();
    const onLocal = await palWait($('#settings') + '.hidden === false && ' + $('#settings .tab.on') + '.dataset.tab === "local" && ' + $('#palette') + '.hidden', 6000);
    check('Enter on a Settings row opens Settings on that page, and the box has closed', onLocal);
    await page.escape();
    await palWait($('#settings') + '.hidden', 4000);

    // ---- nothing found, a very long search, and the field cleared again
    await palOpen();
    await page.type('#palette-input', 'zzzzqq');
    const noneFacts = await page.eval(`({ rows: document.querySelectorAll("#palette-list .palette-row").length, listHidden: ${$('#palette-list')}.hidden,
      emptyShown: !${$('#palette-empty')}.hidden, title: ${$('#palette-empty-title')}.textContent, status: ${$('#palette-status')}.textContent,
      active: ${$('#palette-input')}.getAttribute("aria-activedescendant") })`);
    check('a search that finds nothing says so in words: no rows, the words searched for, and what to try',
      noneFacts.rows === 0 && noneFacts.listHidden && noneFacts.emptyShown && noneFacts.title === 'Nothing matches "zzzzqq".' &&
      noneFacts.status === 'Nothing matches.' && noneFacts.active === null, noneFacts);
    await page.enter();
    check('Enter with nothing found does nothing: the box stays', !(await palHidden()));
    await page.layout('the search box with nothing found');
    await page.shot('palette-none');
    await page.type('#palette-input', 'q'.repeat(200));
    const longFacts = await page.eval(`({ length: ${$('#palette-input')}.value.length, title: ${$('#palette-empty-title')}.textContent })`);
    check('a very long search is cut to 80 letters in the field, and the words shown for it stay short',
      longFacts.length === 80 && longFacts.title.length <= 60 && longFacts.title.startsWith('Nothing matches "') && longFacts.title.endsWith('...".'), longFacts);
    await page.layout('the search box with a very long search');
    await palSet('');
    check('clearing the field brings all the rows back, with the first one chosen', (await palRows()).length === 22 && (await palAt()) === 0);

    // ---- the arrow keys, Page Up and Page Down, and the pointer
    await page.key('ArrowDown', 'ArrowDown', 40);
    check('Down moves to the next row, and the field tells a screen reader which one it is',
      (await palAt()) === 1 && (await page.eval($('#palette-input') + '.getAttribute("aria-activedescendant")')) === 'palette-row-1');
    await page.key('ArrowUp', 'ArrowUp', 38);
    await page.key('ArrowUp', 'ArrowUp', 38);
    check('Up from the first row comes round to the last, and that row is brought into view', (await palAt()) === 21 && await page.eval(
      `(() => { const list = ${$('#palette-list')}.getBoundingClientRect(); const row = ${$('#palette-row-21')}.getBoundingClientRect();
        return row.bottom <= list.bottom + 1 && row.top >= list.top - 1; })()`));
    await page.key('ArrowDown', 'ArrowDown', 40);
    check('and Down from the last comes round to the first', (await palAt()) === 0);
    await page.key('PageDown', 'PageDown', 34);
    check('Page Down goes eight rows on', (await palAt()) === 8);
    await page.key('PageDown', 'PageDown', 34);
    await page.key('PageDown', 'PageDown', 34);
    await page.key('PageDown', 'PageDown', 34);
    check('and stops at the last row instead of coming round', (await palAt()) === 21);
    await page.key('PageUp', 'PageUp', 33);
    check('Page Up goes eight rows back', (await palAt()) === 13);
    await page.key('Tab', 'Tab', 9);
    check('Tab keeps the keyboard in the box: it has one thing to stand on', (await palActive()) === 'palette-input');
    // The rows are 22 and the list shows about eight, so the row to point at is one that is in view now (Page Up left row 13 chosen).
    const inView = await page.eval(`(() => { const list = ${$('#palette-list')}.getBoundingClientRect();
      return [...document.querySelectorAll(".palette-row")].map((row, index) => ({ index, box: row.getBoundingClientRect() }))
        .filter((r) => r.box.top >= list.top && r.box.bottom <= list.bottom).map((r) => r.index); })()`);
    const pointAt = inView.filter((index) => index !== 13).pop();
    const rowSpot = await palCenter('#palette-row-' + pointAt);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowSpot.x, y: rowSpot.y });
    check('the pointer chooses the row it moves over', inView.length >= 4 && pointAt !== undefined &&
      await palWait('document.querySelector("#palette-row-' + pointAt + '").getAttribute("aria-selected") === "true"', 3000) && (await palAt()) === pointAt, { inView, pointAt });
    // Turning the wheel up takes the list back to its top, where New bot is the second row.
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rowSpot.x, y: rowSpot.y, deltaX: 0, deltaY: -4000 });
    await palWait(`${$('#palette-list')}.scrollTop === 0`, 3000);
    const botRowSpot = await palCenter('#palette-row-1');
    // The press and the release of a click are two events: between them the keyboard has to stay in the field
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: botRowSpot.x, y: botRowSpot.y, button: 'left', clickCount: 1 });
    const focusInPress = await palActive();
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: botRowSpot.x, y: botRowSpot.y, button: 'left', clickCount: 1 });
    check('pressing the pointer down on a row leaves the keyboard in the field', focusInPress === 'palette-input', focusInPress);
    const editorUp = await palWait('!' + $('#bot-editor') + '.hidden && ' + $('#palette') + '.hidden', 6000);
    check('a click on a row does what it says: New bot opens the bot editor, and the box has closed', editorUp);
    // A listener on the window runs after the page's own: it sees whether the page took the key for itself. With a dialog
    // on top the key is nobody's, so the box stays shut and the key is left alone.
    await page.eval(`(() => { window.__ctrlK = []; if (window.__ctrlKOn) return; window.__ctrlKOn = true;
      window.addEventListener('keydown', (e) => { if (e.ctrlKey && String(e.key).toLowerCase() === 'k') window.__ctrlK.push(e.defaultPrevented); }, false); })()`);
    await palK(2);
    await sleep(300);
    const underDialog = { hidden: await palHidden(), taken: await page.eval('window.__ctrlK.join()') };
    check('Ctrl+K does nothing while another dialog is open: the bot editor is on top, and the page leaves the key alone',
      underDialog.hidden && underDialog.taken === 'false', underDialog);
    await page.escape();
    await palWait($('#bot-editor') + '.hidden', 4000);

    // ---- ways in and ways out
    await page.eval($('#input') + '.focus()');
    await page.type('#input', 'a draft that stays');
    await palOpen();
    await page.escape();
    const afterEsc = await page.eval(`({ hidden: ${$('#palette')}.hidden, inert: ${$('#app')}.inert, focus: document.activeElement.id, draft: ${$('#input')}.value })`);
    check('Escape closes the box, the page takes keys again, and the words being typed are still there with the cursor in them',
      afterEsc.hidden && afterEsc.inert === false && afterEsc.focus === 'input' && afterEsc.draft === 'a draft that stays', afterEsc);
    await page.eval('(() => { const e = document.querySelector("#input"); e.value = ""; e.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await palOpen();
    await palK(2);
    check('Ctrl+K again closes it', await palWait($('#palette') + '.hidden', 3000));
    await palOpen();
    await page.mouse(6, 6);
    check('a click on the dim part behind the box closes it', await palWait($('#palette') + '.hidden', 3000));
    await palK(4);
    check('Command+K (a Mac) opens it as well', await palWait('!' + $('#palette') + '.hidden', 3000));
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    // One key at a time and a look after each: a box that Ctrl+Shift+K had opened would be shut again by Ctrl+Alt+K
    await palK(2 | 8);
    await sleep(300);
    const afterShiftK = await palHidden();
    await palK(2 | 1);
    await sleep(300);
    const afterAltK = await palHidden();
    check('Ctrl+Shift+K and Ctrl+Alt+K are other programs\' keys and leave the box shut', afterShiftK && afterAltK, { afterShiftK, afterAltK });
    const railButton = await palCenter('#btn-palette');
    await page.mouse(railButton.x, railButton.y);
    check('the search button in the rail opens it', await palWait('!' + $('#palette') + '.hidden', 3000));
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    check('and Escape gives the keyboard back to the button', (await palActive()) === 'btn-palette', await palActive());
    await page.click('#btn-settings');
    await page.waitFor('!' + $('#settings') + '.hidden');
    await palK(2);
    await sleep(300);
    check('Ctrl+K does nothing while Settings is open', await palHidden());
    await page.escape();
    await palWait($('#settings') + '.hidden', 4000);

    // ---- a chat is open: Copy this chat, Edit my last message, Regenerate
    await palClean();
    await ask(page, 'Hello there');
    const hello = (await get('/api/chats')).chats[0];
    const helloChat = await get('/api/chats/' + hello.id);
    check('a message and its answer are saved: the stand-in said "You said: Hello there."', helloChat.messages.length === 2 &&
      helloChat.messages[0].role === 'user' && helloChat.messages[1].text.trim() === 'You said: Hello there.', helloChat.messages.map((m) => m.text));
    await palOpen();
    const chatRows = await palRows();
    check('with a chat that has an answer the box offers Copy this chat, Edit my last message and Regenerate the last reply, in that order',
      JSON.stringify(chatRows.slice(0, 7).map((r) => r.id)) === JSON.stringify(['new-chat', 'copy-chat', 'edit-last', 'regenerate', 'new-bot', 'new-team', 'shortcuts']) &&
      chatRows[1].label === 'Copy this chat' && chatRows[2].label === 'Edit my last message' && chatRows[3].label === 'Regenerate the last reply', chatRows.slice(0, 7).map((r) => r.id));
    await palSet('copy');
    const copyRows = await palRows();
    check('"copy" finds Copy this chat first', copyRows.length >= 1 && copyRows[0].id === 'copy-chat', copyRows.slice(0, 3));
    await palClearToasts();
    await page.enter();
    await palWait('window.__copied', 3000);
    const copied = await page.eval('window.__copied || ""');
    const wantCopy = helloChat.title + '\n\nYou:\nHello there\n\nLightning:\nYou said: Hello there.\n';
    check('Copy this chat puts the whole chat on the clipboard as plain words: the name, then who said what', copied === wantCopy, copied);
    check('Copy this chat says it copied: Chat copied.', (await palToasts()).includes('Chat copied.'), await palToasts());
    await page.layout('after Copy this chat');

    // Edit my last message, from the box: the message opens in place with the cursor at the end of its words
    await palOpen();
    await palSet('edit my');
    const editRows = await palRows();
    check('"edit my" finds Edit my last message first', editRows.length >= 1 && editRows[0].id === 'edit-last', editRows.slice(0, 3));
    await page.enter();
    const editing = await palWait(count('#thread .edit-box') + ' === 1', 4000);
    const editFacts = await page.eval(`(() => { const e = document.querySelector("#thread .edit-input"); return e ? { value: e.value, focus: document.activeElement === e,
      at: e.selectionStart, end: e.selectionEnd, note: document.querySelector("#thread .edit-note").textContent,
      bubbles: document.querySelectorAll("#thread .msg.user .bubble").length, label: e.getAttribute("aria-label") } : null; })()`);
    check('the last message opens in place: its words in a box with the cursor at the end, the note says the answer will be written again, and the bubble gives way',
      editing && editFacts && editFacts.value === 'Hello there' && editFacts.focus && editFacts.at === 11 && editFacts.end === 11 &&
      editFacts.note === 'The answer will be written again.' && editFacts.bubbles === 0 && editFacts.label === 'Your message, open to change', editFacts);
    await page.layout('the edit box');
    await palClearToasts();
    await sleep(400);
    await page.shot('edit-open');

    // Nothing else sends while an edit is open: the words in the box would be left behind
    const callsAtEdit = await palCalls();
    await palClearToasts();
    await page.type('#input', 'sneaking in');
    await page.enter();
    await sleep(300);
    check('the message box does not send while an edit is open: the person is told, and the words stay in the box',
      (await palToasts()).includes('Send or cancel the edit of your last message first.') && (await page.eval($('#input') + '.value')) === 'sneaking in' &&
      (await palCalls()) === callsAtEdit, await palToasts());
    await page.eval('(() => { const e = document.querySelector("#input"); e.value = ""; e.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await palClearToasts();
    await page.eval('[...document.querySelectorAll("#thread .msg-foot .act")].find((b) => b.textContent === "Regenerate").click()');
    await sleep(300);
    check('Regenerate does not run while an edit is open either', (await palToasts()).includes('Send or cancel the edit of your last message first.') &&
      (await palCalls()) === callsAtEdit, await palToasts());
    await palSetEdit('   ');
    await palClearToasts();
    await page.click(palSaveEdit);
    await sleep(300);
    const emptyEdit = await palThread();
    check('Send again with no words, only spaces, is refused, the edit stays open and no request goes out',
      (await palToasts()).includes('Type a message first, or press Cancel.') && emptyEdit.boxes === 1 && (await palCalls()) === callsAtEdit, await palToasts());

    // Escape closes only the editor, and the message is as it was: a panel that is open beside it stays open
    await page.click('#btn-todo');
    await page.waitFor($('#btn-todo') + '.getAttribute("aria-expanded") === "true"');
    await sleep(300); // the panel gives its own box the keyboard a moment after it opens; the editor takes it back below
    const todoOpened = await page.eval(`({ focus: document.activeElement.id, body: document.body.scrollLeft, root: document.documentElement.scrollLeft,
      appLeft: Math.round(${$('#app')}.getBoundingClientRect().left), railLeft: Math.round(${$('#rail')}.getBoundingClientRect().left) })`);
    check('opening the to-do list when it has nothing in it puts the cursor in its box and does not slide the page sideways',
      todoOpened.focus === 'todo-input' && todoOpened.body === 0 && todoOpened.root === 0 && todoOpened.appLeft === 0 && todoOpened.railLeft >= 0, todoOpened);
    await palSetEdit('words that are given up');
    await page.escape();
    const cancelled = await palThread();
    const palPanelStayed = await page.eval($('#btn-todo') + '.getAttribute("aria-expanded") === "true"');
    check('Escape in the box gives up the edit and nothing more: the message is back as it was, with its Edit button, the to-do panel beside it stays open, and nothing was sent',
      cancelled.boxes === 0 && cancelled.users.join('|') === 'Hello there' && cancelled.editBtns === 1 && cancelled.tags.length === 0 &&
      (await palCalls()) === callsAtEdit && (await palActive()) === 'act edit-btn' && palPanelStayed, { cancelled, palPanelStayed });
    await page.click('#btn-todo');
    await page.waitFor($('#btn-todo') + '.getAttribute("aria-expanded") === "false"');
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('Hello again');
    await page.shot('edit-typed');
    await page.click(palSaveEdit);
    await settle(page);
    const edited = await palThread();
    const afterEditCall = (await calls()).pop();
    const editedChat = await get('/api/chats/' + hello.id);
    check('Send again gives a new answer to the new words: one message of the person, one answer, the old answer gone',
      edited.users.join('|') === 'Hello again' && edited.replies.join('|') === 'You said: Hello again.' && edited.boxes === 0, edited);
    check('the message is marked Edited, and still has its Edit button', edited.tags.join('|') === 'Edited' && edited.editBtns === 1, edited);
    check('the model was asked once more, with the new words and nothing of the old answer',
      (await palCalls()) === callsAtEdit + 1 && afterEditCall.text === 'Hello again' && afterEditCall.roles.join() === 'user', afterEditCall);
    check('the saved chat holds it: the new words marked edited, the new answer, and the name follows the first words',
      editedChat.messages.length === 2 && editedChat.messages[0].text === 'Hello again' && editedChat.messages[0].edited === true &&
      editedChat.messages[1].text.trim() === 'You said: Hello again.' && editedChat.title === 'Hello again', editedChat);
    await page.layout('an edited message');
    await palClearToasts();
    await sleep(400);
    await page.shot('edit-done');

    // The words typed in the editor are kept while another chat is open, and come back with the chat
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('half typed words');
    await palOpen();
    await palSet('dinner');
    await page.enter();
    const dinnerOpen = await palWait(textOf('#chat-title') + ' === "Dinner ideas"', 8000);
    check('another chat opened from the box has no editor', dinnerOpen && (await palThread()).boxes === 0);
    await palOpen();
    await palSet('hello again');
    await page.enter();
    const backAgain = await palWait(textOf('#chat-title') + ' === "Hello again" && ' + count('#thread .edit-box') + ' === 1', 8000);
    check('the words typed in an editor are not lost by a visit to another chat: the editor is open again with them',
      backAgain && (await page.eval($('#thread .edit-input') + '.value')) === 'half typed words', await palThread());
    await page.click(palCancelEdit);
    check('Cancel closes the editor and the message is as it was', (await palThread()).boxes === 0 && (await palThread()).users.join('|') === 'Hello again');

    // A save the engine refuses changes nothing: the editor comes back with the words that were typed
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('words the engine will refuse');
    const palCallsAtRefusal = await palCalls();
    await page.eval(`(() => { window.__realFetch = window.fetch; window.fetch = (url, options) => /\\/messages$/.test(String(url)) && options && options.method === 'POST'
      ? Promise.resolve(new Response(JSON.stringify({ error: 'Claude is still answering this chat.', code: 'busy' }), { status: 409, headers: { 'Content-Type': 'application/json' } }))
      : window.__realFetch(url, options); })()`);
    await palClearToasts();
    await page.click(palSaveEdit);
    await palWait('[...document.querySelectorAll("#toast .toast-text")].some((t) => t.textContent === "Claude is still answering this chat.")', 6000);
    await palWait('!!document.querySelector("#thread .edit-input") && [...document.querySelectorAll("#thread .msg.assistant .md")].some((b) => b.textContent.includes("You said: Hello again."))', 8000);
    const palRefused = await palThread();
    const palRefusedWords = await page.eval('(() => { const e = document.querySelector("#thread .edit-input"); return e ? e.value : null; })()');
    const palRefusedToasts = await palToasts();
    check('a save the engine refuses changes nothing: the editor is open again with the words that were typed, the answer that was there is back, and the person is told why',
      palRefused.boxes === 1 && palRefusedWords === 'words the engine will refuse' && palRefused.replies.join('|') === 'You said: Hello again.' &&
      palRefusedToasts.includes('Claude is still answering this chat.') && (await palCalls()) === palCallsAtRefusal, { palRefused, palRefusedWords, palRefusedToasts });
    await page.eval('window.fetch = window.__realFetch');
    await page.click(palCancelEdit);
    await palClearToasts();

    // Edit with the same words is only another answer: no Edited mark
    await palClean();
    await ask(page, 'Same words twice');
    const callsBeforeSame = await palCalls();
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await page.click(palSaveEdit);
    await settle(page);
    const same = await palThread();
    const sameChat = await get('/api/chats/' + (await get('/api/chats')).chats[0].id);
    check('Send again with the same words is only another answer: one more request, the words as they were, and no Edited mark',
      (await palCalls()) === callsBeforeSame + 1 && same.users.join('|') === 'Same words twice' && same.tags.length === 0 &&
      sameChat.messages.length === 2 && !('edited' in sameChat.messages[0]), { same, saved: sameChat.messages[0] });

    // A next-step button is one more way to send: it waits too while an edit is open
    await palClean();
    await ask(page, '[next] words with buttons');
    await page.waitFor(count('#thread .next-btn') + ' === 3', 4000);
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    const palCallsAtNext = await palCalls();
    const palNextButtons = await page.eval(count('#thread .next-btn'));
    await palClearToasts();
    await page.eval('document.querySelector("#thread .next-btn").click()');
    await sleep(300);
    const palNextToasts = await palToasts();
    check('a next-step button does not send while an edit is open: the person is told, and no request goes out',
      palNextButtons === 3 && palNextToasts.includes('Send or cancel the edit of your last message first.') &&
      (await palCalls()) === palCallsAtNext && (await page.eval(count('#thread .edit-box'))) === 1,
      { palNextButtons, palNextToasts, calls: (await palCalls()) - palCallsAtNext });
    await page.click(palCancelEdit);
    await palClearToasts();

    // While the new answer is being written, the thread already shows what it will be: the words as they are now, and none of the old answer
    await palClean();
    await rearm();
    await page.type('#input', '[hold] words held');
    await page.enter();
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 8000).catch(() => {});
    await release();
    await settle(page);
    await rearm();
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await page.click(palSaveEdit);
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 8000).catch(() => {});
    const palHeldSame = await palThread();
    check('while the answer to the same words is being written, the thread shows the message as it was, with no Edited mark and none of the old answer, and nothing to edit',
      palHeldSame.users.join('|') === '[hold] words held' && palHeldSame.tags.length === 0 && palHeldSame.replies.every((r) => !r.includes('You said')) &&
      palHeldSame.editBtns === 0 && palHeldSame.boxes === 0, palHeldSame);
    await release();
    await settle(page);
    await rearm();
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('[hold] other words held');
    await page.click(palSaveEdit);
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 8000).catch(() => {});
    const palHeldNew = await palThread();
    check('while the answer to new words is being written, the thread shows the new words marked Edited, and none of the old answer',
      palHeldNew.users.join('|') === '[hold] other words held' && palHeldNew.tags.join('|') === 'Edited' && palHeldNew.replies.every((r) => !r.includes('You said')) &&
      palHeldNew.editBtns === 0, palHeldNew);
    await release();
    await settle(page);
    const palHeldDone = await palThread();
    check('and when it is written the thread has the one answer to the new words, and the Edit button is back',
      palHeldDone.users.join('|') === '[hold] other words held' && palHeldDone.replies.length === 1 && palHeldDone.replies[0].includes('other words held') &&
      palHeldDone.editBtns === 1, palHeldDone);

    // While a reply is being written there is nothing to edit, and the box offers Stop
    await rearm();
    await page.type('#input', '[hold] wait for me');
    await page.enter();
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 5000).catch(() => {});
    await palOpen();
    const busyRows = await palRows();
    const busyIds = busyRows.map((r) => r.id);
    check('while a reply is being written the box offers Stop the reply first, and neither Edit nor Regenerate',
      busyIds[0] === 'stop' && busyRows[0].label === 'Stop the reply' && busyRows[0].hint === 'Lightning is answering' && !busyIds.includes('edit-last') && !busyIds.includes('regenerate') &&
      (await page.eval(count('#thread .edit-btn'))) === 0, busyIds.slice(0, 5));
    await page.shot('palette-busy');
    // The box that is open when the reply ends lists what can be done now. The chat list is read again at the end of a reply
    // and that read tells the box too (Edit and Regenerate come with it), so here the answer to that read is held back for
    // six seconds: Stop the reply has to leave the box on the end of the reply itself, within four.
    await page.eval(`(() => { if (!window.__realFetch) window.__realFetch = window.fetch; window.__slowChats = 0;
      window.fetch = (url, options) => {
        const real = window.__realFetch(url, options);
        if (!/\\/api\\/chats(\\?|$)/.test(String(url)) || (options && options.method && options.method !== 'GET')) return real;
        window.__slowChats += 1;
        return new Promise((go) => setTimeout(() => { window.__slowChats -= 1; go(real); }, 6000));
      }; })()`);
    await release();
    const palStopGone = await palWait('![...document.querySelectorAll("#palette-list .palette-row")].some((r) => r.dataset.id === "stop")', 4000);
    check('when the reply ends with the box open, the box learns of it from the end itself: Stop the reply goes before the chat list has been read again', palStopGone);
    await page.eval('window.fetch = window.__realFetch');
    const palEndedUp = await palWait('[...document.querySelectorAll("#palette-list .palette-row")].some((r) => r.dataset.id === "regenerate")', 15000);
    const palEndedIds = (await palRows()).map((r) => r.id);
    check('when the reply ends with the box open, the box lists what can be done now: Stop the reply is gone, and Edit, Regenerate and Copy are there',
      palEndedUp && !palEndedIds.includes('stop') && palEndedIds.includes('edit-last') && palEndedIds.includes('regenerate') && palEndedIds.includes('copy-chat'), palEndedIds.slice(0, 6));
    await palWait('window.__slowChats === 0', 10000);
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    // Choosing Stop on a reply that is still being written
    await rearm();
    await page.type('#input', '[hold] stop this one');
    await page.enter();
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 5000).catch(() => {});
    await palOpen();
    await palSet('stop');
    await page.enter();
    const stoppedByBox = await palWait('!' + $('#btn-send') + '.classList.contains("stop")', 10000);
    await release();
    const stoppedTag = await palWait(count('#thread .tag.stopped') + ' === 1', 8000);
    check('choosing it stops the reply: the Send button is back and the reply says Stopped', stoppedByBox && stoppedTag, await page.eval(textOf('#thread')));

    // ---- Keyboard shortcuts: the list of keys, with a way back
    await palOpen();
    await palSet('keys');
    await page.enter();
    const keysFacts = await page.eval(`({ box: !${$('#palette')}.hidden, keysShown: !${$('#palette-keys')}.hidden, findShown: !${$('#palette-find')}.hidden,
      focus: document.activeElement.id, items: [...document.querySelectorAll("#palette-keylist li")].map((li) => ({
        what: li.querySelector(".what").textContent, keys: [...li.querySelectorAll("kbd")].map((k) => k.textContent), joins: [...li.querySelectorAll(".join")].map((j) => j.textContent) })) })`);
    check('Keyboard shortcuts keeps the box open on the list of keys, with the cursor on Back',
      keysFacts.box && keysFacts.keysShown && !keysFacts.findShown && keysFacts.focus === 'palette-back' && keysFacts.items.length === 5, keysFacts);
    // No skill is saved at this point, so the "/" menu would not open: the list does not offer it
    check('with no skill saved the list says what each key does: Ctrl+K, Enter, Shift+Enter, the arrow keys (either one, for the search box only) and Esc, and has no "/" line',
      keysFacts.items[0].what === 'Open the search box' && keysFacts.items[0].keys.join() === 'Ctrl,K' && keysFacts.items[0].joins.join() === '+' &&
      keysFacts.items[2].keys.join() === 'Shift,Enter' && keysFacts.items.every((item) => item.keys.join() !== '/') &&
      keysFacts.items[3].keys.join() === '↑,↓' && keysFacts.items[3].joins.join() === 'or' && keysFacts.items[3].what === 'Move along the rows of the search box' &&
      keysFacts.items[4].keys.join() === 'Esc', keysFacts.items);
    await page.key('Tab', 'Tab', 9);
    check('Tab stays on Back', (await palActive()) === 'palette-back');
    await page.layout('the list of keys');
    await page.shot('palette-keys');
    await page.click('#palette-back');
    check('Back returns to the rows with the cursor in the field, and the field is empty again',
      await page.eval(`!${$('#palette-find')}.hidden && ${$('#palette-keys')}.hidden && document.activeElement.id === "palette-input" && ${$('#palette-input')}.value === ""`) &&
      (await palRows()).length > 10);
    await palSet('keys');
    await page.enter();
    await page.escape();
    check('Escape on the list of keys closes the box', await palWait($('#palette') + '.hidden', 3000));
    await page.click('#btn-palette');
    await page.waitFor('!' + $('#palette') + '.hidden');
    check('the box opens on the rows again, not on the keys', await page.eval(`!${$('#palette-find')}.hidden && ${$('#palette-keys')}.hidden`));
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);

    // With a skill saved, the "/" menu opens, so the list has its line and the arrow keys line speaks of the skills menu too
    await post('/api/skills', { name: 'Keys list skill', text: 'Say yes.' });
    await reload(page);
    await palOpen();
    await palSet('keys');
    await page.enter();
    const keysWithSkill = await page.eval(`({ keysShown: !${$('#palette-keys')}.hidden, items: [...document.querySelectorAll("#palette-keylist li")].map((li) => ({
      what: li.querySelector(".what").textContent, keys: [...li.querySelectorAll("kbd")].map((k) => k.textContent), joins: [...li.querySelectorAll(".join")].map((j) => j.textContent) })) })`);
    check('with a skill saved the list has all six lines: Ctrl+K, Enter, Shift+Enter, "/" (to pick skills), the arrow keys (the search box or the skills menu) and Esc',
      keysWithSkill.keysShown && keysWithSkill.items.length === 6 && keysWithSkill.items.map((item) => item.keys.join('+')).join() === 'Ctrl+K,Enter,Shift+Enter,/,↑+↓,Esc' &&
      keysWithSkill.items[3].what === 'At the start of a message: pick skills for this chat' &&
      keysWithSkill.items[4].what === 'Move along the rows of the search box or the skills menu' && keysWithSkill.items[4].joins.join() === 'or', keysWithSkill);
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    for (const skill of (await get('/api/state')).skills) await post('/api/skills/' + skill.id + '/delete', {});
    await reload(page);
    await palOpen();
    await palSet('keys');
    await page.enter();
    const keysSkillGone = await page.eval('[...document.querySelectorAll("#palette-keylist li")].map((li) => [...li.querySelectorAll("kbd")].map((k) => k.textContent).join("+")).join()');
    check('and once the skill is deleted the "/" line goes again: five lines, with the arrow keys line for the search box only', keysSkillGone === 'Ctrl+K,Enter,Shift+Enter,↑+↓,Esc', keysSkillGone);
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);

    // ---- a chat made behind the page shows up in the box that is open, and the row that was chosen stays chosen
    await palClean();
    await palOpen();
    const palBeforeRoutine = await palRows();
    const palKeepId = palBeforeRoutine.filter((r) => r.kind === 'Chat')[1].id;
    const palKeepAt = palBeforeRoutine.findIndex((r) => r.id === palKeepId);
    for (let i = 0; i < palKeepAt; i += 1) await page.key('ArrowDown', 'ArrowDown', 40);
    await sleep(800); // the page has read the notices once, so a new one is told as new
    await post('/api/routines', { name: 'Stretch break', prompt: 'Remind me to stand up and stretch.', botId: palLightning.id,
      schedule: { kind: 'interval', minutes: 60 } });
    const palStretch = (await get('/api/routines')).routines.find((r) => r.name === 'Stretch break');
    await post('/api/routines/' + palStretch.id + '/run', {});
    const palStretchShown = await palWait('[...document.querySelectorAll("#palette-list .palette-row")].some((r) => r.querySelector(".palette-label").textContent === "Stretch break")', 25000);
    const palAfterRoutine = await palRows();
    check('a chat made behind the page by a routine that ran shows up in the box that is open, and the row that was chosen is still the one chosen',
      palStretchShown && palAfterRoutine.some((r) => r.selected) && palAfterRoutine.find((r) => r.selected).id === palKeepId && palAfterRoutine.findIndex((r) => r.selected) === palKeepAt + 1,
      { palKeepId, palKeepAt, labels: palAfterRoutine.slice(0, 8).map((r) => r.label + (r.selected ? ' (chosen)' : '')) });
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    const palStretchChat = (await get('/api/routines')).routines.find((r) => r.id === palStretch.id).chatId;
    await post('/api/routines/' + palStretch.id + '/delete', {});
    if (palStretchChat) await post('/api/chats/' + palStretchChat + '/delete', {});
    await palClearToasts();

    // ---- many chats and a very long name
    const manyIds = [];
    for (let i = 1; i <= 60; i += 1) {
      const made = await post('/api/chats', { botId: palLightning.id });
      await post('/api/chats/' + made.id + '/update', { title: 'Practice chat ' + String(i).padStart(2, '0') });
      manyIds.push(made.id);
    }
    const longName = 'A very long name for a chat that keeps going on and on about everything that was said in it today and then some more';
    const longMade = await post('/api/chats', { botId: palLightning.id });
    await post('/api/chats/' + longMade.id + '/update', { title: longName });
    await reload(page);
    await page.waitFor(count('#bot-list .bot-btn') + ' === 3');
    await palClipboard();
    await palClean();
    await palOpen();
    const manyEmpty = await palRows();
    const chatTotal = (await get('/api/chats')).chats.length;
    check('with more than 70 chats the empty box still lists only the six newest, the newest first: the long name',
      chatTotal > 70 && manyEmpty.filter((r) => r.kind === 'Chat').length === 6 && manyEmpty.find((r) => r.kind === 'Chat').id === 'chat:' + longMade.id, manyEmpty.filter((r) => r.kind === 'Chat').map((r) => r.label));
    const longRow = await page.eval(`(() => { const row = document.querySelector('.palette-row[data-id="chat:${longMade.id}"]');
      const label = row.querySelector(".palette-label"); const card = document.querySelector("#palette .modal-card").getBoundingClientRect(); const box = row.getBoundingClientRect();
      return { cut: label.scrollWidth > label.clientWidth, style: getComputedStyle(label).textOverflow, inside: box.left >= card.left - 1 && box.right <= card.right + 1,
        text: label.textContent }; })()`);
    check('a very long chat name is cut with an ellipsis and stays inside the box', longRow.cut && longRow.style === 'ellipsis' && longRow.inside && longRow.text === longName, longRow);
    await page.layout('the search box with a very long chat name');
    await page.type('#palette-input', 'practice');
    const practiceRows = await palRows();
    const practiceStatus = await page.eval(textOf('#palette-status'));
    // 60 numbered chats and the older "Soccer practice schedule" say practice: 61 in all, and the box shows 50.
    const practiceAll = (await get('/api/chats')).chats.filter((c) => c.title.toLowerCase().includes('practice')).length;
    check('a search that finds more than the box can show says how many: 50 of 61, and to type more letters',
      practiceAll === 61 && practiceRows.length === 50 && practiceRows.every((r) => r.kind === 'Chat' && r.label.toLowerCase().includes('practice')) &&
      practiceStatus === 'Showing 50 of 61. Type more letters to narrow them.', { count: practiceRows.length, status: practiceStatus, practiceAll });
    await page.key('ArrowUp', 'ArrowUp', 38);
    check('Up from the first of 50 rows comes round to the last, and the list scrolls to it', (await palAt()) === 49 && await page.eval(
      `(() => { const list = ${$('#palette-list')}.getBoundingClientRect(); const row = ${$('#palette-row-49')}.getBoundingClientRect();
        return ${$('#palette-list')}.scrollHeight > ${$('#palette-list')}.clientHeight && row.bottom <= list.bottom + 1 && row.top >= list.top - 1; })()`));
    await page.layout('the search box with fifty rows');
    await page.shot('palette-many');
    await palSet('practice chat 07');
    const exactRows = await palRows();
    check('a more exact search puts the one chat first: "practice chat 07"', exactRows.length >= 1 && exactRows[0].label === 'Practice chat 07' && exactRows[0].id === 'chat:' + manyIds[6], exactRows.slice(0, 3));
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);

    // ---- a small window
    await page.size(700, 700);
    await sleep(300);
    await palOpen();
    const narrowBox = await page.eval(`(() => { const card = document.querySelector("#palette .modal-card").getBoundingClientRect();
      return { left: Math.round(card.left), right: Math.round(card.right), width: innerWidth, top: Math.round(card.top), bottom: Math.round(card.bottom), height: innerHeight }; })()`);
    check('in a small window the box fits inside it, on both sides and top and bottom',
      narrowBox.left >= 0 && narrowBox.right <= narrowBox.width && narrowBox.top >= 0 && narrowBox.bottom <= narrowBox.height, narrowBox);
    await page.layout('the search box in a small window');
    await page.shot('palette-narrow');
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    await page.size(1280, 820);
    await sleep(300);

    // ---- an edited message is still marked after the page is loaded again
    await palOpen();
    await palSet('hello again');
    await page.enter();
    await palWait(textOf('#chat-title') + ' === "Hello again"', 8000);
    await reload(page);
    await page.waitFor(count('#bot-list .bot-btn') + ' === 3');
    await palOpen();
    await palSet('hello again');
    await page.enter();
    const afterReload = await palWait(textOf('#chat-title') + ' === "Hello again" && ' + count('#thread .user-foot .tag') + ' === 1', 8000);
    check('after the page is loaded again the edited message still says Edited', afterReload && (await palThread()).tags.join('|') === 'Edited', await palThread());
    // ---- what the review of the search box and of Edit found (R12c). The page is on "Hello again", its last message edited.
    // Ctrl+K on other keyboards: the K key of a Russian keyboard makes a Cyrillic letter; on a Dvorak keyboard the key in that
    // place makes T, and its K is on another key
    await page.eval($('#input') + '.focus()');
    await palChord('л', 'KeyK', 75, 2);
    const palRussian = await palWait('!' + $('#palette') + '.hidden', 3000);
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    await palChord('t', 'KeyK', 75, 2);
    await sleep(300);
    const palDvorakT = await palHidden();
    await palChord('k', 'KeyV', 86, 2);
    const palDvorakK = await palWait('!' + $('#palette') + '.hidden', 3000);
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    check('Ctrl+K opens the box on a Russian keyboard (its K key makes a Cyrillic letter) and for the K of a Dvorak keyboard, and not for the key where Dvorak has T',
      palRussian && palDvorakT && palDvorakK, { palRussian, palDvorakT, palDvorakK });

    // The box and its field are named for what they show
    const palNamed = () => page.eval(`(() => { const id = ${$('#palette .modal-card')}.getAttribute("aria-labelledby"); const named = document.getElementById(id);
      return { id, name: named ? named.textContent : null, expanded: ${$('#palette-input')}.getAttribute("aria-expanded") }; })()`);
    await palOpen();
    const palRowsNamed = await palNamed();
    await palSet('zzzzqq');
    const palNoneNamed = await palNamed();
    await palSet('');
    const palAgainNamed = await palNamed();
    check('the search field tells a screen reader whether a list is under it: yes with rows, no when nothing was found, yes again when the rows are back',
      palRowsNamed.expanded === 'true' && palNoneNamed.expanded === 'false' && palAgainNamed.expanded === 'true', { palRowsNamed, palNoneNamed, palAgainNamed });
    await palSet('keys');
    await page.enter();
    const palKeysNamed = await palNamed();
    await page.click('#palette-back');
    const palBackNamed = await palNamed();
    check('the box is named for what it shows: "Search and commands" on the rows, "Keyboard shortcuts" on the list of keys (where the field has no list under it), and the rows again after Back',
      palRowsNamed.id === 'palette-title' && palRowsNamed.name === 'Search and commands' &&
      palKeysNamed.id === 'palette-keys-title' && palKeysNamed.name === 'Keyboard shortcuts' && palKeysNamed.expanded === 'false' &&
      palBackNamed.id === 'palette-title' && palBackNamed.expanded === 'true', { palRowsNamed, palKeysNamed, palBackNamed });
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);

    // Edit my last message from the box while the editor is already open: the words typed so far and the selection in them stay
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('Hello again, my dear friend');
    await page.eval('(() => { const e = document.querySelector("#thread .edit-input"); e.__mine = true; e.setSelectionRange(6, 11); })()');
    await palOpen();
    await palSet('edit my');
    await page.enter();
    await palWait($('#palette') + '.hidden && document.activeElement.classList.contains("edit-input")', 3000);
    const palKept = await page.eval(`(() => { const e = document.querySelector("#thread .edit-input"); return e ? { value: e.value, mine: e.__mine === true,
      focus: document.activeElement === e, from: e.selectionStart, to: e.selectionEnd, boxes: document.querySelectorAll("#thread .edit-box").length } : null; })()`);
    check('Edit my last message from the box while the editor is open changes nothing: the same editor, the words typed so far, the selection in them, and the cursor back in it',
      !!palKept && palKept.value === 'Hello again, my dear friend' && palKept.mine && palKept.focus && palKept.from === 6 && palKept.to === 11 && palKept.boxes === 1, palKept);
    await page.click(palCancelEdit);

    // One editor for each chat: the words of an edit in one chat stay when another chat gets an edit of its own
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('words of the first chat');
    await palOpen();
    await palSet('same words');
    await page.enter();
    await palWait(textOf('#chat-title') + ' === "Same words twice"', 8000);
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('words of the second chat');
    await palOpen();
    await palSet('hello again');
    await page.enter();
    await palWait(textOf('#chat-title') + ' === "Hello again" && ' + count('#thread .edit-box') + ' === 1', 8000);
    const palFirstWords = await page.eval('(() => { const e = document.querySelector("#thread .edit-input"); return e ? e.value : null; })()');
    await palOpen();
    await palSet('same words');
    await page.enter();
    await palWait(textOf('#chat-title') + ' === "Same words twice" && ' + count('#thread .edit-box') + ' === 1', 8000);
    const palSecondWords = await page.eval('(() => { const e = document.querySelector("#thread .edit-input"); return e ? e.value : null; })()');
    check('each chat keeps its own editor: after an edit was begun in a second chat, the first chat still has its words, and so has the second',
      palFirstWords === 'words of the first chat' && palSecondWords === 'words of the second chat', { palFirstWords, palSecondWords });
    await page.click(palCancelEdit);
    await palOpen();
    await palSet('hello again');
    await page.enter();
    await palWait(textOf('#chat-title') + ' === "Hello again" && ' + count('#thread .edit-box') + ' === 1', 8000);
    await page.click(palCancelEdit);

    // Something else wrote in the chat while its editor was open: Send again is refused, and the words typed are not lost
    const palSpeak = (chatId, text) => page.eval('fetch("/api/chats/" + ' + JSON.stringify(chatId) + ' + "/messages", {method: "POST", headers: {"Content-Type": "application/json", ' +
      '"X-Aether-Token": ' + $('meta[name=aether-token]') + '.content}, body: ' + JSON.stringify(JSON.stringify({ text })) + '}).then((r) => r.text())');
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('words typed too late');
    const palCallsAtStale = await palCalls();
    await palSpeak(hello.id, 'written elsewhere');
    await palClearToasts();
    await page.click(palSaveEdit);
    await palWait('[...document.querySelectorAll("#toast .toast-text")].some((t) => t.textContent.startsWith("That is not your last message any more."))', 6000);
    await palWait(count('#thread .edit-box') + ' === 0 && [...document.querySelectorAll("#thread .msg.user .bubble")].some((b) => b.textContent === "written elsewhere")', 8000);
    const palStale = await palThread();
    const palStaleBox = await page.eval($('#input') + '.value');
    const palStaleToasts = await palToasts();
    const palStaleSaved = await get('/api/chats/' + hello.id);
    check('Send again on a message that is not the last one any more is refused and changes nothing: the words typed are in the message box, the person is told, and no editor is left',
      palStale.boxes === 0 && palStaleBox === 'words typed too late' &&
      palStaleToasts.length === 1 && palStaleToasts[0] === 'That is not your last message any more. What you typed is in the message box.' &&
      palStaleSaved.messages.filter((m) => m.role === 'user').map((m) => m.text).join('|') === 'Hello again|written elsewhere' &&
      (await palCalls()) === palCallsAtStale + 1, { palStale, palStaleBox, palStaleToasts });

    // The same, found when the chat is opened again: the words go in under what the message box already holds, not over it
    await page.eval('(() => { const e = document.querySelector("#input"); e.value = ""; e.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await palClearToasts();
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('second words typed too late');
    await page.type('#input', 'my own draft');
    await palOpen();
    await palSet('same words');
    await page.enter();
    await palWait(textOf('#chat-title') + ' === "Same words twice"', 8000);
    await palSpeak(hello.id, 'written elsewhere again');
    await palClearToasts();
    await palOpen();
    await palSet('hello again');
    await page.enter();
    await palWait(textOf('#chat-title') + ' === "Hello again" && [...document.querySelectorAll("#thread .msg.user .bubble")].some((b) => b.textContent === "written elsewhere again")', 8000);
    const palUnder = await page.eval($('#input') + '.value');
    const palUnderToasts = await palToasts();
    check('an edit that cannot go on is ended when its chat is opened again, and what was typed in it goes into the message box under what was already there',
      palUnder === 'my own draft\n\nsecond words typed too late' && (await palThread()).boxes === 0 &&
      palUnderToasts.includes('That is not your last message any more. What you typed is in the message box.'), { palUnder, palUnderToasts });
    await page.eval('(() => { const e = document.querySelector("#input"); e.value = ""; e.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await palClearToasts();

    // After Send again the keyboard is in the message box, not nowhere
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('Hello with a cursor');
    await page.click(palSaveEdit);
    const palFocusClick = await palActive(); // read at once: the end of the reply would put the cursor back in the box on its own
    await settle(page);
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('Hello with the keyboard');
    await page.enter();
    const palFocusEnter = await palActive();
    await settle(page);
    check('after Send again the cursor is in the message box, whether the button or Enter in the editor sent it',
      palFocusClick === 'input' && palFocusEnter === 'input' && (await palThread()).users.slice(-1)[0] === 'Hello with the keyboard', { palFocusClick, palFocusEnter });

    // And after a save the engine refuses it is back in the editor, with the words
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('refused, and kept');
    await page.eval(`(() => { window.__realFetch = window.fetch; window.fetch = (url, options) => /\\/messages$/.test(String(url)) && options && options.method === 'POST'
      ? Promise.resolve(new Response(JSON.stringify({ error: 'Claude is still answering this chat.', code: 'busy' }), { status: 409, headers: { 'Content-Type': 'application/json' } }))
      : window.__realFetch(url, options); })()`);
    await palClearToasts();
    await page.click(palSaveEdit);
    await palWait('[...document.querySelectorAll("#toast .toast-text")].some((t) => t.textContent === "Claude is still answering this chat.")', 6000);
    await palWait('!!document.querySelector("#thread .edit-input") && document.activeElement === document.querySelector("#thread .edit-input")', 8000);
    const palRefusedFocus = await page.eval('(() => { const e = document.querySelector("#thread .edit-input"); return e ? { value: e.value, focus: document.activeElement === e } : null; })()');
    check('a save the engine refuses puts the cursor back in the editor, with the words that were typed',
      !!palRefusedFocus && palRefusedFocus.focus && palRefusedFocus.value === 'refused, and kept', palRefusedFocus);
    await page.eval('window.fetch = window.__realFetch');
    await page.click(palCancelEdit);
    await palClearToasts();

    // A key held down is one press for a save the engine refuses as well: the editor is back with the keyboard, and the repeats
    // must not ask again
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('refused while held');
    await page.eval(`(() => { window.__posts = 0; window.__realFetch = window.fetch; window.fetch = (url, options) => /\\/messages$/.test(String(url)) && options && options.method === 'POST'
      ? (window.__posts += 1, Promise.resolve(new Response(JSON.stringify({ error: 'Claude is still answering this chat.', code: 'busy' }), { status: 409, headers: { 'Content-Type': 'application/json' } })))
      : window.__realFetch(url, options); })()`);
    const palHeldKey = (type, repeat) => page.send('Input.dispatchKeyEvent', Object.assign({ type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
      type === 'keyDown' ? { text: '\r', autoRepeat: repeat } : {}));
    await palHeldKey('keyDown', false);
    await palWait('!!document.querySelector("#thread .edit-input") && document.activeElement === document.querySelector("#thread .edit-input")', 8000);
    for (let i = 0; i < 4; i += 1) await palHeldKey('keyDown', true);
    await palHeldKey('keyUp', false);
    await sleep(500);
    const palRefusedHeld = await page.eval('({ posts: window.__posts, boxes: document.querySelectorAll("#thread .edit-box").length, value: (document.querySelector("#thread .edit-input") || {}).value })');
    check('Enter held down in the editor asks once when the engine refuses the save: the repeats ask nothing and the editor keeps its words',
      palRefusedHeld.posts === 1 && palRefusedHeld.boxes === 1 && palRefusedHeld.value === 'refused while held', palRefusedHeld);
    await page.eval('window.fetch = window.__realFetch');
    await page.click(palCancelEdit);
    await palClearToasts();

    // A key held down is one press. Enter held in the editor sends once; the repeats land in the message box, send nothing, and
    // the draft there stays
    await page.type('#input', 'a draft the repeats must not send');
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('Hello held down');
    await page.eval('(() => { window.__enters = []; window.addEventListener("keydown", (e) => { if (e.key === "Enter") window.__enters.push(e.repeat); }, true); })()');
    const palCallsAtHold = await palCalls();
    const palEnter = (repeat) => page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', autoRepeat: repeat });
    await palEnter(false);
    await settle(page);
    for (let i = 0; i < 4; i += 1) await palEnter(true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(300);
    const palHeldEnters = await page.eval('window.__enters.join()');
    const palHeldCalls = (await palCalls()) - palCallsAtHold;
    check('Enter held down in the editor sends once: the repeats reach the message box and send nothing, and the draft there stays',
      palHeldEnters === 'false,true,true,true,true' && palHeldCalls === 1 && (await page.eval($('#input') + '.value')) === 'a draft the repeats must not send' &&
      (await palThread()).users.slice(-1)[0] === 'Hello held down', { palHeldEnters, palHeldCalls });
    await page.eval('(() => { const e = document.querySelector("#input"); e.value = ""; e.dispatchEvent(new Event("input", {bubbles: true})); })()');

    // And Enter held down on a row of the box does it once: the repeats are not for the button that gets the keyboard back (the
    // rail button would open the box again, and the next repeat would choose a row in it)
    const palRailAt = await palCenter('#btn-palette');
    await page.mouse(palRailAt.x, palRailAt.y);
    await palWait('!' + $('#palette') + '.hidden', 3000);
    await palSet('copy this');
    await page.eval('(() => { window.__copyCount = 0; navigator.clipboard.writeText = (t) => { window.__copyCount += 1; window.__copied = t; return Promise.resolve(); }; })()');
    const palTitleAtHold = await page.eval(textOf('#chat-title'));
    await palEnter(false);
    await palWait($('#palette') + '.hidden', 3000);
    for (let i = 0; i < 4; i += 1) await palEnter(true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(300);
    const palHeldRow = await page.eval(`({ hidden: ${$('#palette')}.hidden, copies: window.__copyCount, title: ${$('#chat-title')}.textContent, focus: document.activeElement.id })`);
    check('Enter held down on a row of the box does it once: the repeats do not open the box again from the button that has the keyboard back',
      palHeldRow.hidden && palHeldRow.copies === 1 && palHeldRow.title === palTitleAtHold && palHeldRow.focus === 'btn-palette', palHeldRow);
    await page.enter();
    check('and a new press of Enter afterwards is the person\'s own: it opens the box again from that button', await palWait('!' + $('#palette') + '.hidden', 3000));
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);

    // And a key-up that never comes (it went to another window) must not leave the next press of Enter swallowed
    await palOpen();
    await palSet('copy this');
    await palEnter(false);
    await palWait($('#palette') + '.hidden', 3000);
    await palEnter(false);
    const palFresh = await palWait('!' + $('#palette') + '.hidden', 3000);
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    check('a new press of Enter is the person\'s own even when the key-up of the one before never came: the box opens again', palFresh, palFresh);
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);

    // And Enter held down on a row that opens a field: the repeats do not act in that field. The editor of a new bot gives the
    // keyboard to its name field, where Enter saves, and the name is still empty: a repeat that got there would save at once and
    // put "Give the bot a name." in the editor before a single letter was typed
    await palOpen();
    await palSet('new bot');
    await palEnter(false);
    const palNewBotOpen = await palWait('!' + $('#bot-editor') + '.hidden && document.activeElement && document.activeElement.id === "bot-name"', 3000);
    for (let i = 0; i < 4; i += 1) await palEnter(true);
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(300);
    const palHeldNewBot = await page.eval(`({ open: !${$('#bot-editor')}.hidden, focus: document.activeElement.id, note: ${$('#bot-msg')}.textContent })`);
    check('Enter held down on the New bot row opens the editor once: the repeats do not save from its name field, so no note asks for a name yet',
      palNewBotOpen && palHeldNewBot.open && palHeldNewBot.focus === 'bot-name' && palHeldNewBot.note === '', palHeldNewBot);
    await page.enter();
    check('and a new press of Enter in that field is the person\'s own: it asks for the name', await palWait($('#bot-msg') + '.textContent === "Give the bot a name."', 3000));
    await page.click('#bot-editor [data-close]');
    await palWait($('#bot-editor') + '.hidden', 3000);

    // ---- Enter held down on a button or a link is one press: the repeats must not click again, nor click what the first press
    // put under the keyboard
    const palKeyUp = () => page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    const palHold = async (repeats) => {
      for (let i = 0; i < repeats; i += 1) await palEnter(true);
      await palKeyUp();
      await sleep(300);
    };
    // What the rest of the page gets to see of a held key: a listener on the body (the bubbling side of every button and link)
    // notes each Enter that reaches it, a press or a repeat
    const palSeenArm = () => page.eval(`(() => { window.__seen = []; if (window.__seenOn) return; window.__seenOn = true;
      document.body.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.__seen.push(e.repeat ? 'repeat' : 'press'); }, false); })()`);
    const palSeen = () => page.eval('window.__seen.join()');
    // Cancel in the editor gives the keyboard to the Edit button: a repeat would open the editor again
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await page.eval($(palCancelEdit) + '.focus()');
    await palSeenArm();
    await palEnter(false);
    await palWait(count('#thread .edit-box') + ' === 0', 3000);
    await palHold(4);
    const palHeldCancel = await page.eval(`({ boxes: document.querySelectorAll("#thread .edit-box").length, focus: document.activeElement.className })`);
    check('Enter held down on Cancel in the editor closes it once: the repeats do not click the Edit button that has the keyboard, and the editor stays closed',
      palHeldCancel.boxes === 0 && /\bedit-btn\b/.test(palHeldCancel.focus), palHeldCancel);
    check('and nothing else on the page sees those repeats: the one press reaches the body, the four repeats stop before they get there',
      (await palSeen()) === 'press', await palSeen());
    await page.enter();
    check('and a new press of Enter on that button is the person\'s own: it opens the editor', await palWait(count('#thread .edit-box') + ' === 1', 3000));
    await page.eval($(palCancelEdit) + '.focus()');
    await page.enter();
    await palWait(count('#thread .edit-box') + ' === 0', 3000);

    // A link is held back the same way: the first press follows it, its repeats do not follow it again and again
    await page.eval(`(() => { window.__linkClicks = 0; const a = document.createElement('a'); a.id = 'probe-link'; a.href = '#probe-link';
      a.textContent = 'a link on the page'; a.style.cssText = 'position:fixed;left:0;top:0;z-index:99999';
      a.addEventListener('click', (e) => { e.preventDefault(); window.__linkClicks += 1; }); document.body.appendChild(a); a.focus(); })()`);
    await palSeenArm();
    await palEnter(false);
    await palWait('window.__linkClicks === 1', 3000);
    await palHold(4);
    const palLinkHeld = await page.eval('window.__linkClicks');
    check('Enter held down on a link follows it once: the repeats do not follow it again', palLinkHeld === 1, palLinkHeld);
    check('and nothing else on the page sees the repeats held on a link either: only the one press reaches the body',
      (await palSeen()) === 'press', await palSeen());
    await page.eval(`document.getElementById('probe-link').focus()`);
    await palEnter(false);
    await palKeyUp();
    check('and a new press of Enter on that link is the person\'s own: it follows it again', await palWait('window.__linkClicks === 2', 3000));
    await page.eval(`document.getElementById('probe-link').remove()`);
    // A held Enter that comes from the page itself and not from an element (a key event a script sends to the document) is nobody's
    // button: it is left alone, and it raises no error (the "no errors in the held key steps" check below reads that)
    await page.eval('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }))');

    // The button in the rail opens the box and the keyboard moves into its field: a repeat must not choose the first row
    await page.eval($('#btn-palette') + '.focus()');
    await palEnter(false);
    await palWait('!' + $('#palette') + '.hidden', 3000);
    const palRowsAtRail = (await palRows()).length;
    const palTitleAtRail = await page.eval(textOf('#chat-title'));
    await palHold(4);
    const palHeldRail = await page.eval(`({ hidden: ${$('#palette')}.hidden, focus: document.activeElement.id, title: ${$('#chat-title')}.textContent, at: ${$('#palette-input')}.getAttribute("aria-activedescendant"),
      rows: document.querySelectorAll("#palette-list .palette-row").length, first: (${$('#palette-row-0')} || {}).dataset ? ${$('#palette-row-0')}.dataset.id : '' })`);
    check('Enter held down on the search button opens the box and nothing more: the repeats choose no row, so the box stays open on its first row, the chat is the same one',
      !palHeldRail.hidden && palHeldRail.focus === 'palette-input' && palHeldRail.title === palTitleAtRail && palHeldRail.at === 'palette-row-0' &&
      palHeldRail.rows === palRowsAtRail && palHeldRail.first === 'new-chat', { palHeldRail, palRowsAtRail });
    await page.enter();
    check('and a new press of Enter in the box is the person\'s own: it opens the first row (New chat)', await palWait($('#palette') + '.hidden && ' + $('#empty') + '.hidden === false', 6000));
    await palClean();

    // While a reply is being written the first row is Stop: a repeat that chose it would stop the reply
    await rearm();
    await page.type('#input', '[hold] held button');
    await page.enter();
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 5000);
    await page.eval($('#btn-palette') + '.focus()');
    await palEnter(false);
    await palWait('!' + $('#palette') + '.hidden', 3000);
    await palHold(4);
    const palHeldBusy = await page.eval(`({ hidden: ${$('#palette')}.hidden, busy: ${$('#btn-send')}.classList.contains("stop"), first: ${$('#palette-row-0')}.dataset.id,
      stopped: document.querySelectorAll("#thread .tag.stopped").length })`);
    check('Enter held down on the search button while a reply is being written does not choose Stop the reply: the reply goes on, the box is open on its first row (Stop)',
      !palHeldBusy.hidden && palHeldBusy.busy && palHeldBusy.first === 'stop' && palHeldBusy.stopped === 0, palHeldBusy);
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    await release();
    await settle(page);
    check('and the reply ends on its own, not Stopped', (await page.eval(count('#thread .tag.stopped'))) === 0 && (await page.eval(count('#thread .msg.assistant'))) === 1);

    // Back on the list of keys hands the keyboard to the field: a repeat must not choose a row there either
    await palOpen();
    await palSet('keys');
    await page.enter();
    await palWait('!' + $('#palette-keys') + '.hidden', 3000);
    await page.eval($('#palette-back') + '.focus()');
    await palEnter(false);
    await palWait($('#palette-keys') + '.hidden', 3000);
    await palHold(4);
    const palHeldBack = await page.eval(`({ hidden: ${$('#palette')}.hidden, rowsShown: !${$('#palette-find')}.hidden, keysHidden: ${$('#palette-keys')}.hidden,
      focus: document.activeElement.id, at: ${$('#palette-input')}.getAttribute("aria-activedescendant") })`);
    check('Enter held down on Back returns to the rows once and chooses none of them: the box stays open with the cursor in the field',
      !palHeldBack.hidden && palHeldBack.rowsShown && palHeldBack.keysHidden && palHeldBack.focus === 'palette-input' && palHeldBack.at === 'palette-row-0', palHeldBack);
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);

    // Send turns into Stop under the same keyboard: a repeat would stop the reply it has just begun
    await palClean();
    await rearm();
    await page.type('#input', '[hold] sent by a held key');
    await page.eval($('#btn-send') + '.focus()');
    const palCallsAtSend = await palCalls();
    await palEnter(false);
    await page.waitFor($('#btn-send') + '.classList.contains("stop")', 5000);
    await palHold(4);
    for (let wait = 0; wait < 50 && (await palCalls()) - palCallsAtSend < 1; wait += 1) await sleep(100); // the request is on its way through the engine
    await sleep(300); // a second request would be here by now
    const palSendCalls = (await palCalls()) - palCallsAtSend;
    const palHeldSend = await page.eval(`({ busy: ${$('#btn-send')}.classList.contains("stop"), stopped: document.querySelectorAll("#thread .tag.stopped").length,
      users: document.querySelectorAll("#thread .msg.user").length })`);
    check('Enter held down on Send sends once and does not stop the reply it began: the repeats do not click the button that has turned into Stop',
      palHeldSend.busy && palHeldSend.stopped === 0 && palHeldSend.users === 1 && palSendCalls === 1, { palHeldSend, palSendCalls });
    await release();
    await settle(page);
    check('and that reply ends on its own', (await page.eval(count('#thread .tag.stopped'))) === 0 && (await page.eval(count('#thread .msg.assistant'))) === 1);
    check('no errors in the held key steps', page.errors.length === 0, page.errors);

    // A double click on a row opens it with the first click. The second click is not for the page behind the box
    await palOpen();
    await palSet('hello again');
    const palEdge = await page.eval(`(() => { const b = ${$('#palette-row-0')}.getBoundingClientRect(); return { x: Math.round(b.left + 14), y: Math.round(b.top + b.height / 2) }; })()`);
    await page.eval('(() => { window.__late = []; for (const type of ["click", "dblclick"]) window.addEventListener(type, (e) => window.__late.push(type + ":" + e.detail), false); })()');
    const palMouse = (type, x, y, clicks) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: clicks });
    await palMouse('mousePressed', palEdge.x, palEdge.y, 1);
    await palMouse('mouseReleased', palEdge.x, palEdge.y, 1);
    await palMouse('mousePressed', palEdge.x, palEdge.y, 2);
    await palMouse('mouseReleased', palEdge.x, palEdge.y, 2);
    await sleep(300);
    const palDouble = await page.eval('window.__late.join()');
    // A click made by a script is not a person's second click: it is never held back
    await page.eval(`(() => { document.elementFromPoint(${palEdge.x}, ${palEdge.y}).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true,
      clientX: ${palEdge.x}, clientY: ${palEdge.y} })); })()`);
    const palScripted = await page.eval('window.__late.join()');
    await sleep(700);
    await palMouse('mousePressed', palEdge.x, palEdge.y, 1);
    await palMouse('mouseReleased', palEdge.x, palEdge.y, 1);
    await sleep(200);
    const palLater = await page.eval('window.__late.join()');
    check('a double click on a row opens it once and its second click does not reach the page behind the box; a click made by a script, and a click at the same place a moment later, do',
      palDouble === 'click:1' && palScripted === 'click:1,click:0' && palLater === 'click:1,click:0,click:1', { palDouble, palScripted, palLater });
    await palOpen();
    await palSet('hello again');
    await page.eval('window.__late = []');
    await palMouse('mousePressed', palEdge.x, palEdge.y, 1);
    await palMouse('mouseReleased', palEdge.x, palEdge.y, 1);
    await palMouse('mousePressed', palEdge.x + 90, palEdge.y, 1);
    await palMouse('mouseReleased', palEdge.x + 90, palEdge.y, 1);
    await sleep(300);
    const palElsewhere = await page.eval('window.__late.join()');
    check('a click 90 pixels away right after a row was clicked is the person\'s own and is not swallowed', palElsewhere === 'click:1,click:1', palElsewhere);

    // A box opened a moment after a row was clicked is a new box: a click at the same place in it is the person's own
    await palOpen();
    await palSet('copy this');
    await page.eval('window.__copyCount = 0');
    const palFirst = await page.eval(`(() => { const b = ${$('#palette-row-0')}.getBoundingClientRect(); return { x: Math.round(b.left + 14), y: Math.round(b.top + b.height / 2) }; })()`);
    await palMouse('mousePressed', palFirst.x, palFirst.y, 1);
    await palMouse('mouseReleased', palFirst.x, palFirst.y, 1);
    const palFirstAt = await page.eval('performance.now()');
    await palOpen();
    await palSet('copy this');
    await palMouse('mousePressed', palFirst.x, palFirst.y, 1);
    await palMouse('mouseReleased', palFirst.x, palFirst.y, 1);
    const palGap = (await page.eval('performance.now()')) - palFirstAt;
    await sleep(300);
    const palSecond = await page.eval(`({ hidden: ${$('#palette')}.hidden, copies: window.__copyCount })`);
    check('a row clicked in a box that was opened a moment after another row was clicked at the same place is not swallowed: it does what it says',
      palGap < 550 && palSecond.hidden && palSecond.copies === 2, { palGap, palSecond });

    // While an input method is composing, Escape and Enter are its own: the editor stays open, and the box stays up
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('half composed words');
    const palCallsAtIme = await palCalls();
    await page.eval(`(() => { const e = document.querySelector("#thread .edit-input");
      for (const key of ["Escape", "Enter"]) e.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true })); })()`);
    await sleep(300);
    const palComposing = await palThread();
    check('Escape and Enter while an input method is composing do nothing in the editor: it stays open with its words, and nothing is sent',
      palComposing.boxes === 1 && (await page.eval($('#thread .edit-input') + '.value')) === 'half composed words' && (await palCalls()) === palCallsAtIme, palComposing);
    await palOpen();
    await page.eval(`${$('#palette-input')}.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }))`);
    await sleep(300);
    const palImeOpen = !(await palHidden());
    await page.escape();
    const palImeClosed = await palWait($('#palette') + '.hidden', 3000);
    check('Escape while an input method is composing does not close the box, and a plain Escape does', palImeOpen && palImeClosed, { palImeOpen, palImeClosed });
    await palOpen();
    await palSet('copy this');
    const palCopiesBefore = await page.eval('window.__copyCount');
    await page.eval(`${$('#palette-input')}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }))`);
    await sleep(300);
    const palImeEnter = { open: !(await palHidden()), copies: (await page.eval('window.__copyCount')) - palCopiesBefore };
    await page.escape();
    await palWait($('#palette') + '.hidden', 3000);
    check('Enter while an input method is composing does not choose a row of the box: it stays open and nothing is done', palImeEnter.open && palImeEnter.copies === 0, palImeEnter);
    await page.click(palCancelEdit);

    // The page can learn of a newer message of the person without drawing the thread again: a skill switched on for the chat
    // gives it the engine's copy of the chat, and the editor is still on the screen. Send again is then refused by the page
    // itself, before anything is sent: the words typed for one message must never go in place of another one
    await post('/api/skills', { name: 'Short answers', text: 'Keep every answer short.' });
    await reload(page);
    await palOpen();
    await palSet('hello again');
    await page.enter();
    await palWait(textOf('#chat-title') + ' === "Hello again"', 8000);
    await page.eval('(() => { const e = document.querySelector("#input"); e.value = ""; e.dispatchEvent(new Event("input", {bubbles: true})); })()');
    await page.click('#thread .edit-btn');
    await page.waitFor(count('#thread .edit-box') + ' === 1');
    await palSetEdit('words for the message before');
    await palSpeak(hello.id, 'written while the editor was open');
    const palSaidUsers = (await get('/api/chats/' + hello.id)).messages.filter((m) => m.role === 'user').map((m) => m.text).join('|');
    await page.eval(`(() => { window.__posts = 0; window.__realFetch = window.fetch; window.fetch = (url, options) => {
      if (/\\/messages$/.test(String(url)) && options && options.method === 'POST') window.__posts += 1;
      return window.__realFetch(url, options); }; })()`);
    await page.click('#btnSkills');
    await page.waitFor('!' + $('#skill-pop') + '.hidden');
    await page.click('#skill-pop-list input');
    await page.waitFor(textOf('#chat-skill-count') + ' === "1"');
    await page.click('#btnSkills');
    await page.waitFor($('#skill-pop') + '.hidden');
    await palClearToasts();
    await page.click(palSaveEdit);
    await palWait(count('#thread .edit-box') + ' === 0', 6000);
    await sleep(300);
    const palNewer = await page.eval(`({ boxes: document.querySelectorAll("#thread .edit-box").length, box: ${$('#input')}.value, posts: window.__posts,
      newest: [...document.querySelectorAll("#thread .msg.user .bubble")].map((b) => b.textContent).slice(-1)[0] })`);
    const palNewerToasts = await palToasts();
    const palNewerUsers = (await get('/api/chats/' + hello.id)).messages.filter((m) => m.role === 'user').map((m) => m.text).join('|');
    check('Send again with a newer message of the person in the copy of the chat the page holds sends nothing: the words typed are in the message box, the person is told, and the newer message stays as it was',
      palNewer.boxes === 0 && palNewer.box === 'words for the message before' && palNewer.posts === 0 &&
      palNewer.newest === 'written while the editor was open' && palNewerUsers === palSaidUsers &&
      palNewerToasts.includes('That is not your last message any more. What you typed is in the message box.'),
      { palNewer, palNewerToasts, palSaidUsers, palNewerUsers });
    await page.eval('window.fetch = window.__realFetch');
    for (const skill of (await get('/api/state')).skills) await post('/api/skills/' + skill.id + '/delete', {});
    check('no errors in the page during the search box steps', page.errors.length === 0, page.errors);
  } finally {
    await stop(app);
    for (const server of [claude, ollama, older, newer, good, web]) if (server) server.proc.kill();
    await sleep(1500);  // let the browser processes release their profile
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  console.log(`page loads repeated: ${pageReloads}`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  if (err instanceof StopProbe) {
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed (${err.message})`);
    process.exitCode = failed ? 1 : 0;
    return;
  }
  console.error('PROBE FAILED: ' + err.stack);
  process.exitCode = 1;
});
