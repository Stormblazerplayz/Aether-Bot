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
    await this.eval('(() => { const e = ' + $(selector) + '; e.focus(); e.value = "";' +
      ' e.dispatchEvent(new Event("input", {bubbles: true})); })()');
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

async function launchInBrowser(data, env, width, height) {
  const runFile = path.join(data, 'run.json');
  fs.rmSync(runFile, { force: true }); // a run before this one may have left it behind
  const proc = spawn(EXE, ['--serve', '--data', data], { env, windowsHide: true, stdio: 'ignore' });
  const end = Date.now() + 40000;
  while (!fs.existsSync(runFile)) {
    if (proc.exitCode !== null) throw new Error('Aether exited with ' + proc.exitCode);
    if (Date.now() > end) throw new Error('Aether did not start');
    await sleep(100);
  }
  await sleep(300); // run.json is written just before the server answers
  const url = JSON.parse(fs.readFileSync(runFile, 'utf8')).url;
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ui-profile-'));
  const browser = spawn(BROWSER, ['--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
    '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--window-size=' + width + ',' + height, 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  const page = await connect(port, (u) => u === 'about:blank' || u.startsWith('http://127.0.0.1'));
  await page.size(width, height);
  await page.send('Page.navigate', { url });
  await page.waitFor('document.readyState === "complete" && !!document.querySelector("#rail")', 30000);
  return { proc, browser, profile, page };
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

// Sends a message and waits for the reply to end.
async function ask(page, text) {
  await page.type('#input', text);
  await page.enter();
  await page.waitFor($('#btn-send') + '.classList.contains("stop")', 3000).catch(() => {});
  await page.waitFor('!' + $('#btn-send') + '.classList.contains("stop")', 20000);
  await sleep(250);
}

const lastReply = '[...document.querySelectorAll("#thread .msg.assistant")].pop()';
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
    check('first run: empty state for Lightning', await page.eval(textOf('#hero-title') + ' === "What should we build?"'));
    check('no key yet', await page.eval(textOf('#key-status .txt') + ' === "No API key yet"'));
    check('the notch asks for the key', await page.eval(notch() + ' === "Add your Claude key"'));
    check('the notch starts closed and its details cannot be reached', await page.eval(
      $('#notch-bar') + '.getAttribute("aria-expanded") === "false" && ' + $('#notch-body') + '.inert'));
    await page.layout('first run');
    await page.shot('01-first-run');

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
    await page.eval($('#thread') + '.scrollTop = 0');
    await page.layout('demo chat');
    await page.shot('00-demo-chat');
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
    for (const width of [1920, 1500, 1340, 1300, 1240, 1180, 1102, 1101, 1100, 1000, 780, 440]) {
      await page.size(width, 800);
      await sleep(750);
      const spots = await page.eval(headerSpots);
      check('header at ' + width + ' wide: the notch covers nothing', spots.leftEnds <= spots.notch[0] && spots.notch[1] <= spots.rightStarts, spots);
    }
    await page.size(1280, 820);
    await sleep(600);
    const chatId = (await get('/api/chats')).chats[0].id;
    await page.click('#todo-list .todo-item:nth-child(1) .todo-check');
    await page.waitFor(count('#todo-list .todo-item.done') + ' === 2');
    await sleep(300);
    check('ticking a task is saved', (await get('/api/chats/' + chatId)).todos.filter((t) => t.done).length === 2);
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
    check('the saved list matches the screen', (await get('/api/chats/' + chatId)).todos.map((t) => t.text).join() === 'Pick a colour');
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
    check('the new bot is selected with its own empty page and colour', await page.eval(
      $('.bot-btn.active') + '.dataset.name === "Study buddy" && ' + textOf('#hero-title') + ' === "What should Study buddy help with?" && ' +
      'document.body.className.includes("theme-rose")'));
    check('its chat list is its own', await page.eval(textOf('#chat-list') + ' === "No chats with Study buddy yet."'));
    const marks = await page.eval('["#bot-list .bot-btn.active", "#head-bot", "#panel-avatar", "#hero-avatar"].map(s => document.querySelector(s + " svg").innerHTML)');
    check('the new bot wears its icon in the rail, the header, the chat list and on the empty page',
      marks.every((m) => m === marks[0]) && marks[0].length > 100, marks.map((m) => m.length));
    check('and the server kept the icon, the colour and the switch', await get('/api/state').then((s) =>
      s.bots[2].icon === 'rocket' && s.bots[2].color === 'rose' && s.bots[2].lightning === true));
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
    check('the bot builds on Lightning: Lightning\'s way of working comes first, then its own words; its model is used',
      sent.model === 'claude-sonnet-5-5' &&
      sent.system.startsWith(builtOnLightning('Study buddy', 'Help me revise. Ask one question at a time.') + '\n\nTo-do list:') &&
      sent.system.endsWith('The list right now is empty.'), sent.system.slice(0, 300));
    check('the header shows the bot and its model', await page.eval(
      textOf('#head-sub') + ' === "Study buddy · Sonnet 5.5" && ' + $('#model-select') + '.value === "claude-sonnet-5-5"'));
    await page.shot('10-bot-chat');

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
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error('PROBE FAILED: ' + err.stack);
  process.exitCode = 1;
});
