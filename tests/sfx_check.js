// Checks the sounds and the voice call, on the real page files (web/), with no sound at all: the page runs in a
// headless browser whose audio and voice are replaced by recorders, and the sounds are also written as WAV files so a
// person can listen to them. Run from the project folder:
//
//   node tests/sfx_check.js [--shots folder] [--wav folder]
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const L = require('../web/lib.js');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? path.resolve(process.argv[i + 1]) : fallback; };
const SHOTS = arg('--shots', path.join(ROOT, 'screenshots'));
const WAVS = arg('--wav', path.join(ROOT, 'build', 'sfx'));
const TOKEN = 'test-token';
const LIGHTNING = '00000000000000000000000000000001';
const MAIN = '00000000000000000000000000000003';
const CLAUDE = 'claude-haiku-5-5';
const PLAN_SONNET = 'claude-plan:claude-sonnet-5-5';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

function startApi(port) {
  const log = { messages: [], hearStarts: 0, hearCancels: 0 };
  const board = { running: true, permissions: {}, threads: [], archived: [], pending: [] };
  let clip = 0;
  const messages = [];
  let chatModel = CLAUDE;
  const replyTo = (text) => (/two plus two/.test(text) ? 'Two plus two is four. Easy!' : 'Hi, I am here. What do you need?');
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      const json = (code, value) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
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
      const chat = () => ({ id: MAIN, botId: LIGHTNING, model: chatModel, title: 'Aether', messages: messages.slice(), helloed: messages.length > 0 });
      if (p === '/api/state') {
        // No saved key, Claude Code on the PC: the Claude plan's models are what the page can use.
        return json(200, { version: '1.0.0', hasKey: false, keyError: null, colors: ['aqua'],
          models: [['haiku', 'Haiku 5.5'], ['sonnet', 'Sonnet 5.5'], ['opus', 'Opus 5.5']].map(([k, label]) => ({ id: 'claude-plan:claude-' + k + '-5-5', label, note: 'Your Claude plan, through Claude Code on this PC' })),
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: CLAUDE, builtin: 'lightning', instructions: '' }] });
      }
      if (p === '/api/chat' || p === '/api/chats/' + MAIN) return json(200, chat());
      if (p === '/api/chats/' + MAIN + '/update') { if (data.model) chatModel = data.model; return json(200, chat()); }
      if (p === '/api/chats/' + MAIN + '/hello') {
        if (messages.length) return json(409, { error: 'This chat already has messages.', code: 'has_messages' });
        log.hellos = (log.hellos || 0) + 1;
        messages.push({ id: 'h1', role: 'assistant', text: 'Hi Storm, I am Aether. Tell me what you need.' });
        return json(200, chat());
      }
      if (p === '/api/chats/' + MAIN + '/messages') {
        log.messages.push(data.text);
        messages.push({ id: 'u' + messages.length, role: 'user', text: data.text, attachments: [] });
        messages.push({ id: 'a' + messages.length, role: 'assistant', text: replyTo(data.text) });
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const answer = replyTo(data.text);
        for (const e of [{ t: 'start', assistantId: 'a1' }, { t: 'delta', text: answer.slice(0, 12) }, { t: 'delta', text: answer.slice(12) }, { t: 'done' }]) res.write(JSON.stringify(e) + '\n');
        return res.end();
      }
      if (p === '/api/hear/start') { log.hearStarts += 1; clip += 1; return json(200, { id: clip, state: 'recording', seconds: 0, level: 0 }); }
      if (p === '/api/hear/cancel' || p === '/api/hear/stop') { log.hearCancels += 1; return json(200, { id: clip, state: 'idle', seconds: 0 }); }
      if (p === '/api/hear') {
        // The first clip ends with words; every later clip just keeps listening.
        if (clip === 1) return json(200, { id: 1, state: 'done', text: 'what is two plus two', seconds: 2 });
        return json(200, { id: clip, state: 'recording', seconds: 1, level: 0 });
      }
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools') return json(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/settings') return json(200, { profile: {} });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent') return json(200, Object.assign({}, board, { due: [], needsYou: board.pending.length }));
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log, board })));
}

// Stand-ins for the browser's audio and voice: they only write down what they were asked, and make no sound.
const STUBS = () => {
  localStorage.setItem('aether.welcome.hidden', '1');
  window.__spoken = [];
  window.__started = 0;
  window.__cancels = 0;
  window.SpeechSynthesisUtterance = function (text) { this.text = text; };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
    getVoices: () => [], addEventListener() {},
    speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 350); },
    cancel() { window.__cancels += 1; },
  } });
  window.AudioContext = function () {
    this.state = 'running'; this.sampleRate = 44100; this.destination = {};
    this.resume = () => {};
    this.createBuffer = () => ({ copyToChannel() {} });
    this.createBufferSource = () => ({ connect() {}, start() { window.__started += 1; } });
  };
};

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(WAVS, { recursive: true });

  // ---- the sounds themselves
  const names = L.sfxNames;
  check('eight sounds are defined', names.length === 8, names);
  for (const name of names) {
    const rate = 44100;
    const s = L.sfxSamples(name, rate);
    let peak = 0;
    let energy = 0;
    for (const v of s) { peak = Math.max(peak, Math.abs(v)); energy += v * v; }
    const secs = s.length / rate;
    check(name + ': short (' + secs.toFixed(2) + ' s) and quiet (peak ' + peak.toFixed(3) + ')', secs > 0.08 && secs < (name === 'error' ? 1.1 : 0.8) && peak > 0.2 && peak <= 0.2201);
    check(name + ': not silent, starts and ends at zero', energy > 1 && s[0] === 0 && Math.abs(s[s.length - 1]) < 0.001);
    let jump = 0;
    for (let i = 1; i < s.length; i++) jump = Math.max(jump, Math.abs(s[i] - s[i - 1]));
    check(name + ': no click (biggest step ' + jump.toFixed(3) + ')', jump < 0.12);
    const wav = L.wavBytes(s, rate);
    fs.writeFileSync(path.join(WAVS, 'aether-' + name + '.wav'), wav);
    const head = Buffer.from(wav.buffer, 0, 44);
    check(name + ': WAV header is right', head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WAVE' && head.readUInt32LE(24) === rate && head.readUInt32LE(40) === s.length * 2 && wav.length === 44 + s.length * 2);
  }
  // The error sound is its tone twice: the second half matches the first.
  const er = L.sfxSamples('error', 44100);
  const half = Math.round(0.42 * 44100);
  let diff = 0;
  for (let i = 0; i < 0.4 * 44100; i++) diff = Math.max(diff, Math.abs(er[i] - er[i + half]));
  check('the error sound repeats its tone twice', diff < 0.002, diff);
  const thr = 0.0022;  // 1% of the peak
  let lastLoud = 0;
  let nextLoud = -1;
  for (let i = 0; i < er.length; i++) {
    if (Math.abs(er[i]) > thr) { if (i < 0.41 * 44100) lastLoud = i; else if (nextLoud < 0) nextLoud = i; }
  }
  const quietMs = (nextLoud - lastLoud) / 44.1;
  check('the two tones are close: quiet gap ' + quietMs.toFixed(0) + ' ms (about 20)', quietMs > 10 && quietMs < 30, quietMs);
  check('an unknown sound is empty', L.sfxSamples('nope').length === 0);

  // ---- what is read aloud
  const c1 = L.speechChunks('# Title\n\nHere is **bold** and `code`. See [docs](https://a.example/x).\n```js\nlet x = 1;\n```\n- one\n- two');
  check('speech: markdown marks and code are dropped', c1.join(' ') === 'Title Here is bold and code. See docs. (a code block) one two', c1);
  check('speech: long text is cut into short pieces', L.speechChunks('Word. '.repeat(400)).every((c) => c.length <= 190) && L.speechChunks('Word. '.repeat(400)).length > 3);
  check('speech: nothing to read gives nothing', L.speechChunks('').length === 0 && L.speechChunks('```x```').length === 1);

  // ---- the page
  const port = 18811;
  const { server, log, board } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2 });
  await context.addInitScript(STUBS);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const sfxLog = () => page.evaluate(() => window.AetherSfxLog.slice());
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-call');
    check('with no key the page starts on the Claude plan\'s Sonnet', (await page.locator('#model-select').evaluate((el) => el.value)) === PLAN_SONNET && (await page.locator('#model-select option:checked').innerText()).includes('Sonnet 5.5'), await page.locator('#model-select').evaluate((el) => el.value));
    await page.waitForFunction(() => document.querySelector('#thread .msg'));
    check('Aether said hello once, with no error toast', log.hellos === 1 && !(await page.locator('#toast').innerText().catch(() => '')).includes('unknown'));
    check('call button sits next to the mic', await page.evaluate(() => document.querySelector('#btn-hear').nextElementSibling.id === 'btn-call'));
    check('no End call pill before a call', await page.locator('#call-pill').isHidden());

    // typing and sending makes the send and receive sounds
    await page.fill('#input', 'hello');
    await page.click('#btn-send');
    await page.waitForFunction(() => window.AetherSfxLog.includes('receive'));
    let sounds = await sfxLog();
    check('send then receive sounds', sounds.indexOf('send') >= 0 && sounds.indexOf('receive') > sounds.indexOf('send'), sounds);
    check('the page really asked the audio to play them', (await page.evaluate(() => window.__started)) >= 2);
    check('no reading aloud outside a call', (await page.evaluate(() => window.__spoken.length)) === 0);

    // a call: listen, answer out loud, listen again
    log.messages.length = 0;
    await page.click('#btn-call');
    await page.waitForSelector('#call-pill:not([hidden])');
    check('the pill says End call and the call button hides', (await page.locator('#call-pill').innerText()).includes('End call') && await page.locator('#btn-call').isHidden());
    check('the pill has three animated dots', (await page.locator('#call-pill .call-dots i').count()) === 3);
    check('call start sound', (await sfxLog()).includes('callStart'));
    await page.waitForFunction(() => window.__spoken.length > 0, null, { timeout: 15000 });
    check('what was heard is sent as the message', log.messages[0] === 'what is two plus two', log.messages);
    check('the reply is spoken', (await page.evaluate(() => window.__spoken.join(' '))).includes('Two plus two is four'));
    check('the pill shows speaking', await page.locator('#call-pill.speaking').count() === 1);
    await page.mouse.move(700, 500);
    await page.screenshot({ path: path.join(SHOTS, 'call-live.png') });
    const startsBefore = log.hearStarts;
    await page.waitForFunction((n) => !document.querySelector('#call-pill').classList.contains('speaking'), startsBefore, { timeout: 8000 });
    await page.waitForFunction(() => true);
    for (let i = 0; i < 30 && log.hearStarts <= startsBefore; i++) await page.waitForTimeout(250);
    check('after it speaks it listens again', log.hearStarts > startsBefore, [log.hearStarts, startsBefore]);
    check('the listening sign stays hidden during a call', await page.locator('#listen-pill').isHidden());

    // ending the call
    await page.click('#call-pill');
    check('End call hides the pill and brings the button back', await page.locator('#call-pill').isHidden() && await page.locator('#btn-call').isVisible());
    check('End call stops listening and speaking', log.hearCancels >= 1 && (await page.evaluate(() => window.__cancels)) >= 1);
    check('call end sound', (await sfxLog()).includes('callEnd'));
    check('the Listening sign is off after the call', await page.locator('#listen-pill').isHidden());

    // a request that needs him, and a thread that finished
    board.pending.push({ id: 'p1', action: 'delete', detail: 'Delete the thread "Tidy"?' });
    await page.waitForFunction(() => window.AetherSfxLog.includes('ask'), null, { timeout: 9000 });
    check('a permission request makes the ask sound', true);
    board.threads.push({ id: 't1', title: 'Done thing', goal: 'g', model: CLAUDE, status: 'active', steps: 1, notes: [], updated: Date.now() });
    await page.waitForTimeout(5600);
    board.threads[0].status = 'done';
    await page.waitForFunction(() => window.AetherSfxLog.includes('done'), null, { timeout: 9000 });
    check('a finished thread makes the done sound', true);

    // the mute switch
    await page.click('#btn-settings');
    check('Settings has the sound switch (on) and a voice list', (await page.isChecked('#sound-on')) && (await page.locator('#voice-pick option').count()) >= 1);
    await page.screenshot({ path: path.join(SHOTS, 'sound-settings.png') });
    await page.uncheck('#sound-on');
    check('the switch is saved', (await page.evaluate(() => localStorage.getItem('aether.sound'))) === '0');
    await page.click('[data-close]:visible');
    const before = (await sfxLog()).length;
    const startedBefore = await page.evaluate(() => window.__started);
    await page.fill('#input', 'quiet please');
    await page.click('#btn-send');
    await page.waitForFunction((n) => document.querySelectorAll('.msg').length >= n, 1);
    await page.waitForTimeout(800);
    check('muted: no sound is asked for', (await sfxLog()).length === before && (await page.evaluate(() => window.__started)) === startedBefore);
    await page.reload();
    await page.waitForSelector('#btn-call');
    await page.click('#btn-settings');
    check('muted stays muted after a reload', !(await page.isChecked('#sound-on')));
    check('no page errors', errors.length === 0, errors);
  } catch (err) {
    check('script finished: ' + err.message, false);
  }
  await browser.close();
  server.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? 'SFX AND CALL FAILED (' + failed + ' of ' + results.length + ')' : 'SFX AND CALL OK (' + results.length + ' checks)');
  process.exit(failed ? 1 : 0);
})();
