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
'use strict';

const { spawn } = require('node:child_process');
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
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && !ok ? '  -> ' + JSON.stringify(detail) : ''));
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

class Page {
  constructor(socket) {
    this.socket = socket;
    this.next = 1;
    this.waiting = new Map();
    this.errors = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.waiting.has(message.id)) {
        const { resolve, reject } = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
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
    while (Date.now() < end) {
      if (await this.eval('!!(' + expression + ')')) return true;
      await sleep(60);
    }
    throw new Error('waited too long for ' + expression);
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

// How many times a page had to be loaded again, over the whole run (the last line of the report says so).
let pageReloads = 0;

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
    await app.page.size(width, height);
    // Once, in 1 of 4 full runs (and in none of 60 plain starts in a row), a page asked a server that had only just
    // started for its files and never got two of them. A page that is not ready after 12 s is loaded again, up to 3
    // times in all, and every reload is printed, so a slow start never passes as a quiet one.
    for (let attempt = 1; ; attempt++) {
      await app.page.send('Page.navigate', { url });
      try {
        await app.page.waitFor('document.readyState === "complete" && !!document.querySelector("#rail")', attempt < 3 ? 12000 : 30000);
        break;
      } catch (err) {
        if (attempt >= 3) throw err;
        pageReloads++;
        console.log('NOTE the page was not ready after 12 s; loading it again (load ' + (attempt + 1) + ' of 3)');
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
    await page.eval('window.__before_reload = true');
    await page.send('Page.reload');
    try {
      await page.waitFor('!window.__before_reload && document.readyState === "complete" && ' +
        'document.querySelectorAll("#bot-list .bot-btn").length >= 2', attempt < 3 ? 12000 : 30000);
      return;
    } catch (err) {
      if (attempt >= 3) throw err;
      pageReloads++;
      console.log('NOTE the page was not ready after 12 s; loading it again (load ' + (attempt + 1) + ' of 3)');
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
  try {
    app = await launch(data, env());
    page = app.page;

    // ---- first run: no key yet
    await page.waitFor(count('#bot-list .bot-btn') + ' === 2');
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
    await page.click('#btn-send'); // while the reply runs, the send button is Stop
    await settle(page);
    await page.eval('(() => { const s = ' + $('#workSlider') + '; s.value = "0";' +
      ' s.dispatchEvent(new Event("input", {bubbles: true})); })()');

    // ---- failures and notes under a reply
    await ask(page, '[midstream] go');
    check('a mid-reply failure shows the text and the error', await page.eval(
      '!!' + lastReply + '.querySelector(".md") && !!' + lastReply + '.querySelector(".error-box")'));
    await ask(page, '[error-rate] go');
    check('an API error is explained', await page.eval(
      lastReply + '.querySelector(".err-kind").textContent === "Rate limit" && ' + lastReply + '.querySelector(".error-box").textContent.includes("Wait a moment")'));
    await page.waitFor($('#notch') + '.dataset.mode === "error"', 4000);
    check('the notch shows the error and what kind it was', await page.eval(
      notch() + ' === "That did not work" && ' + textOf('#notch-meta') + ' === "Rate limit"'));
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
    check('Think and Search start off: two pills right under the send bar, and no note beside them',
      await page.eval(pills) === 'false/false false/false' && await page.eval(textOf('#modeNote') + ' === ""') && await page.eval(`(() => {
        const bar = ${$('#btn-send')}.closest('.row');
        const row = ${$('.mode-row')};
        return bar.nextElementSibling === row && [...row.querySelectorAll('button')].map((b) => b.textContent.trim()).join() === 'Think,Search' &&
          row.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 1;
      })()`), await page.eval(pills));
    await page.click('#btnThink');
    check('Think turns on, and the choice is saved in the browser', await page.eval(pills) === 'true/false false/false' &&
      await page.eval(savedSwitches) === '{"think":true,"search":false}', await page.eval(savedSwitches));
    await page.click('#btnSearch');
    check('Search turns on beside it', await page.eval(pills) === 'true/false true/false' &&
      await page.eval(savedSwitches) === '{"think":true,"search":true}', await page.eval(savedSwitches));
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
    check('but a rate limit is not about the switches, and gets no hint', await page.eval(
      lastReply + '.querySelector(".err-kind").textContent === "Rate limit" && !' + lastReply + '.querySelector(".err-hint")'));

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
    check('the badge counts the open tasks', await page.eval('!' + $('#todo-badge') + '.hidden && ' + textOf('#todo-badge') + ' === "2"'));
    check('the notch shows the list as a ring', await page.eval(
      $('#notch') + '.dataset.mode === "todo" && ' + textOf('#notch-meta') + ' === "1/3"'));
    check('the notch opened itself for the list update', await page.eval($('#notch') + '.dataset.open === "true"'));
    await ask(page, 'thanks');  // a calm "Done" lands while the notch is still open from the update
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
    // The notch must not sit on a button or the title at any window width (the to-do notch is one of the widest).
    for (const width of [1920, 1500, 1340, 1300, 1240, 1180, 1170, 1150, 1102, 1101, 1100, 1000, 780, 440]) {
      await page.size(width, 800);
      await sleep(750);
      const spots = await page.eval(headerSpots);
      check('header at ' + width + ' wide: the notch covers nothing', spots.leftEnds <= spots.notch[0] && spots.notch[1] <= spots.rightStarts, spots);
    }
    await page.size(1280, 820);
    await sleep(600);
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

    // ---- plain Claude's editor: the "Build on Lightning" switch is there, and off
    await page.click('#bot-list .bot-btn:nth-child(2)');
    await page.waitFor($('.bot-btn.active') + '.dataset.name === "Claude"');
    await page.click('#panel-edit');
    await page.waitFor('!' + $('#bot-editor') + '.hidden');
    check('plain Claude has the "Build on Lightning" switch, and it starts off', await page.eval(
      '!' + $('#bot-lightning-row') + '.hidden && !' + $('#bot-lightning') + '.checked && ' +
      textOf('#bot-instructions-hint') + '.includes("Empty means plain Claude")') &&
      (await get('/api/state')).bots[1].lightning === false);
    check('plain Claude is proactive too: the "Be proactive" switch is there, and on', await page.eval(
      '!' + $('#bot-proactive-row') + '.hidden && ' + $('#bot-proactive') + '.checked') &&
      (await get('/api/state')).bots[1].proactive === true);
    await page.click('#bot-editor [data-close]');
    await page.waitFor($('#bot-editor') + '.hidden');

    // ---- a new bot
    await page.waitFor($('#toast') + '.hidden', 6000);  // a clean picture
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
    check('a new bot builds on Lightning: the switch is on and says what it does', await page.eval(
      '!' + $('#bot-lightning-row') + '.hidden && ' + $('#bot-lightning') + '.checked && ' +
      textOf('#bot-lightning-row') + '.trim() === "Build on Lightning" && ' + textOf('#bot-lightning-hint') + '.includes("builder bot") && ' +
      textOf('#bot-instructions-hint') + '.startsWith("Added after Lightning")'));
    await page.click('#bot-lightning');
    check('switching it off changes the line above the instructions', await page.eval(
      '!' + $('#bot-lightning') + '.checked && ' + textOf('#bot-instructions-hint') + '.startsWith("What this bot is told")'));
    await page.click('#bot-lightning');
    check('and switching it on puts that line back', await page.eval(
      $('#bot-lightning') + '.checked && ' + textOf('#bot-instructions-hint') + '.startsWith("Added after Lightning")'));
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
    check('Lightning has no "Build on Lightning" switch, it is the base, and its hint is the plain one', await page.eval(
      $('#bot-lightning-row') + '.hidden && ' + $('#bot-lightning-hint') + '.hidden && ' +
      textOf('#bot-instructions-hint') + '.startsWith("What this bot is told")'));
    check('but Lightning can be proactive: its "Be proactive" switch is there, and on', await page.eval(
      '!' + $('#bot-proactive-row') + '.hidden && ' + $('#bot-proactive') + '.checked') &&
      (await get('/api/state')).bots[0].proactive === true);
    await page.shot('11-edit-lightning');
    await page.type('#bot-instructions', 'Just be brief.');
    check('"Put back the original" appears once changed', await page.eval('!' + $('#bot-restore') + '.hidden'));
    await page.click('#bot-restore');
    check('and puts the original back', await page.eval(
      $('#bot-instructions') + '.value.startsWith("You are Lightning") && ' + $('#bot-restore') + '.hidden'));
    await page.click('#bot-save');
    await page.waitFor($('#bot-editor') + '.hidden');
    check('an unchanged original is stored as "built-in", and Lightning never builds on itself', await get('/api/state').then((s) =>
      s.bots[0].instructions === null && s.bots[0].lightning === false));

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
      await page.waitFor($('#toast') + '.hidden', 6000);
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

      // a companion replaces the whole form, and Undo gives back exactly what was typed
      await page.type('#bot-name', 'Mine');
      await page.click('#bot-colors .swatch[data-color="amber"]');
      await page.click('#bot-icons .icon-opt[data-icon="bulb"]');
      // both switches stay as a new bot starts them (on), so every companion that turns one off has to change it, and Undo has to put it back
      await fill('#bot-instructions', 'My own words.');
      await fill('#bot-starters', 'My first button');
      const mine = formOf('Mine', 'amber', 'bulb', true, true, 'My own words.', 'My first button');
      check('before a companion goes in, the form holds what was typed', (await page.eval(formNow)) === mine, await page.eval(formNow));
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
      check('without Lightning the line above the instructions says what the bot is told', await page.eval(
        textOf('#bot-instructions-hint') + '.startsWith("What this bot is told")'));
      await page.layout('new bot editor, a companion chosen');
      await page.shot('companions-editor');
      await page.eval($('#bot-starters') + '.scrollIntoView({ block: "center" })');
      await page.shot('companions-starters');
      await page.eval($('#bot-editor .modal-card') + '.scrollTop = 0');

      await page.click('#bot-companion-undo');
      check('Undo gives back what was typed, switches and all', (await page.eval(formNow)) === mine, await page.eval(formNow));
      check('and says so, with nothing lit and no more Undo', await page.eval(
        textOf('#bot-companion-said') + ' === "Back to what you had." && ' + count('#bot-companion-list .companion.on') + ' === 0 && ' + $('#bot-companion-undo') + '.hidden'));
      check('the counter and the preview went back too: 1 of 4, the bulb, in amber', (await startersNow()) === '1 of 4|true||false' && await page.eval(
        $('#bot-preview .avatar') + '.className.includes("c-amber") && ' + $('#bot-icons .icon-opt[aria-checked="true"]') + '.dataset.icon === "bulb"'));

      // two companions in a row, then back one step at a time
      await page.click('#bot-companion-list .companion[data-companion="story-maker"]');
      await page.click('#bot-companion-list .companion[data-companion="code-coach"]');
      const coach = JSON.parse(await page.eval(formNow));
      check('a second companion replaces the first: Code Coach builds on Lightning and is proactive, in aqua, with the code face', coach.name === 'Code Coach' &&
        coach.color === 'aqua' && coach.icon === 'code' && coach.lightning === true && coach.proactive === true && coach.instructions.length === 637 &&
        coach.starters.split('\n')[0] === 'Review this function for bugs:' && await page.eval(
        count('#bot-companion-list .companion.on') + ' === 1 && ' + pill('code-coach') + '.classList.contains("on") && ' +
        textOf('#bot-companion-said') + ' === "Filled in from Code Coach." && ' +
        textOf('#bot-instructions-hint') + '.startsWith("Added after Lightning")'), coach);
      await page.click('#bot-companion-undo');
      const story = JSON.parse(await page.eval(formNow));
      check('Undo goes back one step, to Story Maker', story.name === 'Story Maker' && story.icon === 'pencil' && story.color === 'violet' &&
        story.lightning === false && await page.eval(
        textOf('#bot-companion-said') + ' === "Went back one step." && !' + $('#bot-companion-undo') + '.hidden && ' + count('#bot-companion-list .companion.on') + ' === 0'), story);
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
      check('an editor opened after a companion was left unsaved starts empty: no name, no instructions, no starter buttons', await page.eval(
        $('#bot-name') + '.value === "" && ' + $('#bot-instructions') + '.value === "" && ' + $('#bot-starters') + '.value === "" && ' +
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
    await page.click('#toolsOn');
    check('with tools off, files, tests, command and time limit are off, notices stay on', await page.eval(
      $('#toolsFiles') + '.disabled && ' + $('#toolsTests') + '.disabled && ' +
      $('#toolsTestCommand') + '.disabled && ' + $('#toolsTestSeconds') + '.disabled && !' +
      $('#toolsNotify') + '.disabled'));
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
      check('a finished reply has Read aloud after Copy and before Regenerate, and your own message has none',
        footNow === 'Copy,Read aloud,Regenerate|0|1', footNow);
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
      await page.eval('localStorage.setItem("aether.voice.v1", "{{{ not json")');
      await reload(page);
      await openSound();
      check('damaged saved settings give the usual ones', await page.eval(
        $('#voicePick') + '.value === "" && ' + $('#voiceRate') + '.value === "1" && !' + $('#voiceAuto') + '.checked'));
      await page.escape();
      await page.eval('localStorage.setItem("aether.voice.v1", JSON.stringify({ voice: "Voice From Another PC", rate: 1, auto: false }))');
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
      await page.eval('localStorage.removeItem("aether.voice.v1")');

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
    await page.escape();
    await page.size(1280, 820);

    check('no errors in the page', page.errors.length === 0, page.errors);

    // ---- everything comes back after a restart; Ollama is gone, and a newer (broken) release is on offer
    await stop(app);
    app = await launch(data, env({ AETHER_OLLAMA_BASE: 'http://127.0.0.1:' + (await freePort()), AETHER_UPDATE_BASE: newer.url }), '1200x760');
    page = app.page;
    await page.waitFor(count('#bot-list .bot-btn') + ' === 2 && ' + count('#thread .msg') + ' > 0');
    check('chats, bots and the key survive a restart', await page.eval(
      $('#key-status') + '.classList.contains("ok") && ' + count('.chat-item') + ' >= 1'));
    check('the chat that was open is open again, on its local model', await page.eval($('#model-select') + '.value === "local:qwen3:4b"'));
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
  } finally {
    await stop(app);
    for (const server of [claude, ollama, older, newer, good]) if (server) server.proc.kill();
    await sleep(1500);  // let the browser processes release their profile
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  console.log(`page loads repeated: ${pageReloads}`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error('PROBE FAILED: ' + err.stack);
  process.exitCode = 1;
});
