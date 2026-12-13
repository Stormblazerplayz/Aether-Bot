// Drives the real Aether.exe window (off-screen, muted, never focused) through its whole
// screen, against fake_anthropic.py, and saves screenshots. Nothing touches the real API,
// the real data folder or the system clipboard.
//
//   node tests/ui_probe.js [--exe path] [--shots folder]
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

function startFake() {
  return new Promise((resolve, reject) => {
    const proc = spawn('python', [path.join(ROOT, 'tests', 'fake_anthropic.py')], { windowsHide: true });
    proc.stdout.once('data', (data) => resolve({ proc, url: String(data).trim() }));
    proc.once('error', reject);
  });
}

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
        if (!/status of (401|404|409|412|429|500|502|529)/.test(entry.text)) this.errors.push(entry.text + ' ' + (entry.url || ''));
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
    return this.eval('document.querySelector(' + JSON.stringify(selector) + ').click()');
  }

  async type(selector, text) {
    await this.eval('(() => { const e = document.querySelector(' + JSON.stringify(selector) + '); e.focus(); e.value = "";' +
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
    await sleep(450);  // let the entrance animations finish
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(data, 'base64'));
    console.log('shot ' + name);
  }

  // Text cut off without an ellipsis, and boxes that stick out of the window sideways.
  async layout(where) {
    const problems = await this.eval(`(() => {
      const out = [];
      const root = document.documentElement;
      if (root.scrollWidth > root.clientWidth + 1) out.push('page scrolls sideways: ' + root.scrollWidth);
      for (const e of document.querySelectorAll('body *')) {
        const style = getComputedStyle(e);
        const box = e.getBoundingClientRect();
        if (!box.width || !box.height || style.visibility === 'hidden' || e.closest('[hidden]')) continue;
        if (e.closest('.sidebar') && getComputedStyle(e.closest('.sidebar')).transform !== 'none') continue;
        if (e.closest('pre, .tablewrap, .bg, .sr')) continue;
        const name = e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\\s+/).join('.') : '');
        if (box.right > innerWidth + 1 || box.left < -1) out.push('outside the window: ' + name);
        const clips = style.overflowX === 'hidden' && style.textOverflow !== 'ellipsis';
        if (clips && e.scrollWidth > e.clientWidth + 1 && e.textContent.trim()) out.push('cut off: ' + name);
        if (e.tagName === 'BUTTON' && e.scrollWidth > e.clientWidth + 1) out.push('button text does not fit: ' + name);
      }
      return out.slice(0, 12);
    })()`);
    check('layout ' + where, problems.length === 0, problems);
  }
}

async function launch(data, fakeUrl, size) {
  const port = await freePort();
  const env = Object.assign({}, process.env, {
    AETHER_API_BASE: fakeUrl,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port + ' --mute-audio' +
      ' --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding',
  });
  const proc = spawn(EXE, ['--offscreen', '--data', data, '--size', size || '1180x800'], { env, windowsHide: true });
  let target;
  const end = Date.now() + 30000;
  while (!target) {
    if (proc.exitCode !== null) throw new Error('Aether exited with ' + proc.exitCode);
    if (Date.now() > end) {
      const log = path.join(data, 'window-error.log');
      throw new Error('no page after 30 s ' + (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''));
    }
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      target = list.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1'));
    } catch (err) {
      // not listening yet
    }
    if (!target) await sleep(150);
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const page = new Page(socket);
  await page.send('Runtime.enable');
  await page.send('Log.enable');
  await page.send('Page.enable');
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  return { proc, page };
}

const stop = (proc) => new Promise((resolve) => {
  if (proc.exitCode !== null) return resolve();
  proc.once('exit', resolve);
  proc.kill();
});

// Sends a message and waits for the reply to end.
async function ask(page, text) {
  await page.type('#input', text);
  await page.enter();
  await page.waitFor('document.querySelector("#btn-send").classList.contains("stop")', 3000).catch(() => {});
  await page.waitFor('!document.querySelector("#btn-send").classList.contains("stop")', 20000);
  await sleep(250);
}

const lastReply = '[...document.querySelectorAll("#thread .msg.assistant")].pop()';

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-ui-'));
  const data = path.join(temp, 'data');
  const image = path.join(temp, 'dot.png');
  fs.writeFileSync(image, gradientPng(96, 64));
  const tooBig = path.join(temp, 'long-strip.png');
  fs.writeFileSync(tooBig, gradientPng(8001, 2));
  const fake = await startFake();
  const calls = async () => (await fetch(fake.url + '/__calls')).json();
  let app;
  try {
    app = await launch(data, fake.url);
    let page = app.page;
    // The first page waits for /api/state, so give a slow PC up to 20 s before calling it a failure.
    await page.waitFor('document.querySelectorAll("#bot-list .bot-item").length === 2', 20000);
    check('first run shows Lightning and Claude', await page.eval(
      '[...document.querySelectorAll("#bot-list .bot-name")].map(e => e.textContent).join() === "Lightning,Claude"'));
    check('first run: empty state for Lightning',
      await page.eval('document.querySelector("#hero-title").textContent === "What should we build?"'));
    check('no key yet', await page.eval('document.querySelector("#key-status .txt").textContent === "No API key yet"'));
    await page.layout('first run');
    await page.shot('01-first-run');

    await page.click('#suggest .sug');
    check('a suggestion fills the box', await page.eval('document.querySelector("#input").value.startsWith("Plan a small app")'));
    await page.enter();
    await page.waitFor('!document.querySelector("#settings").hidden');
    check('sending without a key opens Settings and keeps the text', await page.eval(
      'document.querySelector("#key-msg").textContent.includes("Add your API key") && document.querySelector("#input").value.startsWith("Plan")'));
    await page.type('#key-input', 'sk-ant-test-ui-probe-0123456789abcdef');
    await page.click('#key-save');
    await page.waitFor('document.querySelector("#key-msg").textContent === "Key saved on this PC."');
    await page.click('#key-test');
    await page.waitFor('document.querySelector("#key-msg").textContent.startsWith("The key works")');
    check('the key field is emptied after saving', await page.eval('document.querySelector("#key-input").value === ""'));
    await page.layout('settings');
    await page.shot('02-settings');
    await page.escape();
    check('Escape closes Settings', await page.eval('document.querySelector("#settings").hidden'));
    check('key status updated', await page.eval('document.querySelector("#key-status").classList.contains("ok")'));

    // The suggestion is still in the box: send it. This chat is also the README picture.
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 940, deviceScaleFactor: 1, mobile: false });
    await page.enter();
    await page.waitFor('document.querySelector("#btn-send").classList.contains("stop")', 3000).catch(() => {});
    await page.waitFor('!document.querySelector("#btn-send").classList.contains("stop")', 30000);
    await sleep(300);
    check('the suggestion is answered', await page.eval(`!!${lastReply}.querySelector(".codeblock code")`));
    await page.eval('document.querySelector("#thread").scrollTop = 0');
    await page.layout('demo chat');
    await page.shot('00-demo-chat');
    await page.send('Emulation.clearDeviceMetricsOverride');
    await page.click('#new-chat');
    await page.waitFor('document.querySelector("#empty").hidden === false');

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
      'document.querySelector("#chat-title").textContent === "show me the launch plan" || document.querySelector("#chat-title").textContent === "[markdown] show me the launch plan"'));
    await page.eval('navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }');
    await page.click('#thread .copy-code');
    await page.waitFor('window.__copied');
    check('Copy on a code block copies its code', await page.eval('window.__copied.startsWith("def greet(name):")'));
    await page.layout('markdown reply');
    await page.shot('03-reply');

    await page.type('#input', '[long] count slowly');
    await page.enter();
    await page.waitFor(`${lastReply}.textContent.includes("Part 05")`);
    check('while answering: Stop button and a working dot on the bot', await page.eval(
      'document.querySelector("#btn-send").classList.contains("stop") && !!document.querySelector(".bot-item.working")'));
    await page.click('#bot-list .bot-item:nth-child(2)');
    check('switching bots waits for the reply', await page.eval(
      'document.querySelector("#toast").textContent.includes("press Stop") && document.querySelector(".bot-item.active .bot-name").textContent === "Lightning"'));
    await page.shot('04-streaming');
    await page.click('#btn-send');
    await page.waitFor(`${lastReply}.querySelector(".tag.stopped")`);
    check('Stop keeps the partial reply', await page.eval(
      `${lastReply}.textContent.includes("Part 00") && !${lastReply}.textContent.includes("Part 79")`));
    check('the working dot goes away', await page.eval('!document.querySelector(".bot-item.working")'));

    await ask(page, '[midstream] go');
    check('a mid-reply failure shows the text and the error', await page.eval(
      `!!${lastReply}.querySelector(".md") && !!${lastReply}.querySelector(".error-box")`));
    await ask(page, '[error-rate] go');
    check('an API error is explained', await page.eval(
      `${lastReply}.querySelector(".err-kind").textContent === "Rate limit" && ${lastReply}.querySelector(".error-box").textContent.includes("Wait a moment")`));
    await page.shot('05-errors');
    await ask(page, '[max-tokens] go');
    check('a cut-off reply says so', await page.eval(`${lastReply}.querySelector(".reply-note").textContent.startsWith("Cut off")`));
    await ask(page, '[refusal] go');
    check('a refusal says so', await page.eval(`${lastReply}.querySelector(".reply-note").textContent === "Claude declined to answer this."`));
    const count = await page.eval('document.querySelectorAll("#thread .msg").length');
    await page.eval('[...document.querySelectorAll("#thread .act")].find(b => b.textContent === "Regenerate").click()');
    await page.waitFor('!document.querySelector("#btn-send").classList.contains("stop")', 15000);
    await sleep(300);
    check('Regenerate replaces the last reply', await page.eval('document.querySelectorAll("#thread .msg").length') === count);

    // A refresh after a reply must not throw the reader back to the bottom.
    await page.eval('document.querySelector("#thread").scrollTop = 0');
    const sizes = await page.eval('({s: document.querySelector("#thread").scrollHeight, c: document.querySelector("#thread").clientHeight})');
    check('the thread is long enough to test scrolling', sizes.s > sizes.c + 300, sizes);

    const get = (url) => page.eval('fetch(' + JSON.stringify(url) +
      ', {headers: {"X-Aether-Token": document.querySelector("meta[name=aether-token]").content}}).then(r => r.json())');
    const listed = (await get('/api/chats')).chats.length;
    await page.click('#new-chat');
    await page.waitFor('document.querySelector("#empty").hidden === false');
    await page.click('#new-chat');
    check('New chat is a clean page that saves nothing yet', (await get('/api/chats')).chats.length === listed &&
      await page.eval('document.querySelectorAll(".chat-item.active").length === 0'));
    await page.eval('(() => { const s = document.querySelector("#model-select"); s.value = "claude-opus-5-5";' +
      ' s.dispatchEvent(new Event("change")); })()');

    const attach = async (file) => {
      const dom = await page.send('DOM.getDocument', {});
      const input = await page.send('DOM.querySelector', { nodeId: dom.root.nodeId, selector: '#file-input' });
      await page.send('DOM.setFileInputFiles', { files: [file], nodeId: input.nodeId });
    };
    await attach(tooBig);
    await page.waitFor('document.querySelector("#toast").textContent.includes("8000 pixels")');
    check('an image over 8000 pixels is turned away', await page.eval('!document.querySelector("#chips .chip")'));
    await attach(image);
    await page.waitFor('document.querySelector("#chips .chip") && !document.querySelector("#chips .chip.busy")');
    check('the waiting image shows its thumbnail', await page.eval('document.querySelector("#chips .chip img").naturalWidth === 96'));
    await page.shot('06-attached');
    await ask(page, 'what colour is this?');
    await page.waitFor('document.querySelector("#thread .att-row img") && document.querySelector("#thread .att-row img").naturalWidth > 0');
    const pictured = (await calls()).pop();
    check('an attached image is sent and shown', pictured.images === 1, pictured);
    check('a model picked on the clean page is for that chat only', pictured.model === 'claude-opus-5-5' &&
      (await get('/api/state')).bots[0].model === 'claude-haiku-5-5', pictured.model);

    await page.waitFor('document.querySelector("#toast").hidden', 6000);  // a clean picture
    await page.click('#new-bot');
    await page.waitFor('!document.querySelector("#bot-editor").hidden');
    await page.type('#bot-name', 'Study buddy');
    await page.click('#bot-colors .swatch[data-color="rose"]');
    await page.eval('document.querySelector("#bot-model").value = "claude-sonnet-5-5"');
    await page.type('#bot-instructions', 'Help me revise. Ask one question at a time.');
    check('the editor previews the avatar', await page.eval(
      'document.querySelector("#bot-preview .avatar").textContent === "S" && document.querySelector("#bot-preview .avatar").classList.contains("c-rose")'));
    check('no delete button for a new bot', await page.eval('document.querySelector("#bot-delete").hidden'));
    await page.layout('new bot editor');
    await page.shot('07-new-bot');
    await page.click('#bot-save');
    await page.waitFor('document.querySelectorAll("#bot-list .bot-item").length === 3');
    check('the new bot is selected with its own empty page', await page.eval(
      'document.querySelector(".bot-item.active .bot-name").textContent === "Study buddy" && document.querySelector("#hero-title").textContent === "What should Study buddy help with?"'));
    check('its chats list is its own', await page.eval(
      'document.querySelector("#chat-list").textContent === "No chats with Study buddy yet."'));
    await page.shot('08-bot-ready');
    await ask(page, 'Quiz me on fractions');
    const sent = (await calls()).pop();
    check('the bot\'s instructions and model are what Claude gets',
      sent.system === 'Help me revise. Ask one question at a time.' && sent.model === 'claude-sonnet-5-5', sent);
    check('the header shows the bot and its model', await page.eval(
      'document.querySelector("#head-sub").textContent === "Study buddy" && document.querySelector("#model-select").value === "claude-sonnet-5-5"'));
    await page.shot('09-bot-chat');

    await page.click('#bot-list .bot-item:nth-child(1)');
    await page.waitFor('document.querySelector(".bot-item.active .bot-name").textContent === "Lightning"');
    check('picking Lightning shows Lightning\'s chats', await page.eval(
      '[...document.querySelectorAll(".ci-title")].some(e => e.textContent.includes("launch plan")) && ![...document.querySelectorAll(".ci-title")].some(e => e.textContent === "Quiz me on fractions")'));
    await page.click('.bot-item:nth-child(1) .bot-edit');
    await page.waitFor('!document.querySelector("#bot-editor").hidden');
    check('Lightning\'s instructions are shown and editable', await page.eval(
      'document.querySelector("#bot-instructions").value.startsWith("You are Lightning") && document.querySelector("#bot-restore").hidden && document.querySelector("#bot-delete").hidden'));
    await page.shot('10-edit-lightning');
    await page.type('#bot-instructions', 'Just be brief.');
    check('"Put back the original" appears once changed', await page.eval('!document.querySelector("#bot-restore").hidden'));
    await page.click('#bot-restore');
    check('and puts the original back', await page.eval(
      'document.querySelector("#bot-instructions").value.startsWith("You are Lightning") && document.querySelector("#bot-restore").hidden'));
    await page.click('#bot-save');
    await page.waitFor('document.querySelector("#bot-editor").hidden');
    const stored = await page.eval('fetch("/api/state", {headers: {"X-Aether-Token": document.querySelector("meta[name=aether-token]").content}}).then(r => r.json()).then(s => s.bots[0].instructions)');
    check('an unchanged original is stored as "built-in"', stored === null, stored);

    // Rename a chat by double-clicking its title.
    await page.eval('document.querySelector("#chat-title").dispatchEvent(new MouseEvent("dblclick", {bubbles: true}))');
    await page.send('Input.insertText', { text: 'Launch plan v2' });
    await page.enter();
    await page.waitFor('[...document.querySelectorAll(".ci-title")].some(e => e.textContent === "Launch plan v2")');
    check('renaming updates the list and the header', await page.eval('document.querySelector("#chat-title").textContent === "Launch plan v2"'));

    await page.type('#search', 'v2');
    check('search filters the chats', await page.eval('document.querySelectorAll(".chat-item").length === 1'));
    await page.type('#search', 'zzzz');
    check('search with no match says so', await page.eval('document.querySelector("#chat-list").textContent === "No chats match."'));
    await page.type('#search', '');

    // Delete the new bot: the confirm box sits on top and Escape closes only it.
    await page.click('.bot-item:nth-child(3) .bot-edit');
    await page.click('#bot-delete');
    await page.waitFor('!document.querySelector("#confirm").hidden');
    check('delete asks first and counts its chats', await page.eval(
      'document.querySelector("#confirm-text").textContent === \'Delete the bot "Study buddy"? Its chat is removed from this PC too.\''));
    await page.shot('11-confirm-delete');
    await page.escape();
    check('Escape closes the confirm box, not the editor', await page.eval(
      'document.querySelector("#confirm").hidden && !document.querySelector("#bot-editor").hidden'));
    await page.click('#bot-delete');
    await page.click('#confirm-ok');
    await page.waitFor('document.querySelectorAll("#bot-list .bot-item").length === 2');
    check('the bot and its chat are gone', await page.eval(
      'fetch("/api/chats", {headers: {"X-Aether-Token": document.querySelector("meta[name=aether-token]").content}}).then(r => r.json()).then(d => d.chats.every(c => c.title !== "Quiz me on fractions"))'));

    const before = await page.eval('document.querySelectorAll(".chat-item").length');
    await page.click('.chat-item.active .ci-del');
    await page.click('#confirm-ok');
    await page.waitFor('document.querySelectorAll(".chat-item").length === ' + (before - 1));
    check('deleting the open chat empties the page', await page.eval('document.querySelector("#thread").hidden'));

    // A narrow window: the side list slides over and closes on a click outside or Escape.
    await page.send('Emulation.setDeviceMetricsOverride', { width: 440, height: 640, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    await page.eval('document.querySelector(".chat-item").click()');
    await sleep(400);
    await page.layout('narrow chat');
    await page.shot('12-narrow');
    await page.click('#btn-sidebar');
    await page.waitFor('document.querySelector("#app").classList.contains("side-open")');
    await page.shot('13-narrow-list');
    await page.mouse(410, 300);
    check('a click outside closes the side list', await page.eval('!document.querySelector("#app").classList.contains("side-open")'));
    await page.click('#btn-sidebar');
    await page.escape();
    check('Escape closes the side list', await page.eval('!document.querySelector("#app").classList.contains("side-open")'));
    await page.click('#head-bot');
    await page.waitFor('!document.querySelector("#bot-editor").hidden');
    await page.layout('narrow bot editor');
    await page.shot('14-narrow-editor');
    await page.escape();
    await page.send('Emulation.clearDeviceMetricsOverride');

    check('no errors in the page', page.errors.length === 0, page.errors);

    // Everything comes back after a restart.
    await stop(app.proc);
    app = await launch(data, fake.url, '900x700');
    page = app.page;
    await page.waitFor('document.querySelectorAll("#bot-list .bot-item").length === 2 && document.querySelectorAll("#thread .msg").length > 0');
    check('chats, bots and the key survive a restart', await page.eval(
      'document.querySelector("#key-status").classList.contains("ok") && document.querySelectorAll(".chat-item").length >= 1'));
    await page.layout('900 wide');
    await page.shot('15-restart-900');
    check('no errors after the restart', page.errors.length === 0, page.errors);
    check('window position is not saved off-screen', !fs.existsSync(path.join(data, 'window.json')));
    check('no window error log', !fs.existsSync(path.join(data, 'window-error.log')));
  } finally {
    if (app) await stop(app.proc);
    fake.proc.kill();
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
