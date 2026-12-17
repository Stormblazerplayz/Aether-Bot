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
const VOICE = '00000000000000000000000000000009';
const PLAN_SONNET = 'claude-plan:claude-sonnet-5-5';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
}

function startApi(port) {
  const log = { messages: [], voiceMessages: [], voiceCalls: 0, hearStarts: 0, hearCancels: 0, monitorStarts: 0, monitorStops: 0, monitorTranscribed: 0, level: 0 };
  let monitorId = 0;
  log.notes = [];
  const board = { running: true, permissions: {}, threads: [], archived: [], pending: [] };
  let clip = 0;
  const messages = [];
  let chatModel = CLAUDE;
  const replyTo = (text) => (/two plus two/.test(text) ? 'Two plus two is four. Easy!' : /notes/.test(text) ? 'You have two notes: Shopping list and Ideas.' : 'Hi, I am here. What do you need?');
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
      if (p === '/api/chats/' + MAIN + '/note') {
        log.notes.push(data.text);
        const m = { id: 'n' + log.notes.length, role: 'user', note: true, text: data.text, attachments: [] };
        messages.push(m);
        return json(200, m);
      }
      if (p === '/api/chats/' + MAIN + '/voice') { log.voiceCalls += 1; return json(200, { id: VOICE, created: log.voiceCalls === 1 }); }
      if (p === '/api/chats/' + VOICE + '/messages') {
        // The voice session: a quick answer, or [[main]] to hand over (it paraphrases on purpose, to prove the app does not use it).
        log.voiceMessages.push(data.text);
        const answer = /open my notes/i.test(data.text) ? '[[main]]\n[[emoji:think]] On it, one moment.' : '[[emoji:smile]] Two plus two is four.';
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        for (const e of [{ t: 'start', assistantId: 'v1' }, { t: 'delta', text: answer.slice(0, 9) }, { t: 'delta', text: answer.slice(9) }, { t: 'done' }]) res.write(JSON.stringify(e) + '\n');
        return res.end();
      }
      if (p === '/api/chats/' + MAIN + '/messages') {
        log.messages.push(data.text);
        messages.push({ id: 'u' + messages.length, role: 'user', text: data.text, attachments: [] });
        messages.push({ id: 'a' + messages.length, role: 'assistant', text: replyTo(data.text) });
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const answer = replyTo(data.text);
        if (/\[react\]/.test(data.text)) {
          messages[messages.length - 2].reaction = 'heart';
          messages[messages.length - 1].text = 'Congrats on that!';
          for (const e of [{ t: 'start', assistantId: 'a1' }, { t: 'delta', text: '[[react:he' }, { t: 'delta', text: 'art]] Congrats ' }, { t: 'delta', text: 'on that!' }, { t: 'done', reaction: 'heart' }]) res.write(JSON.stringify(e) + '\n');
          return res.end();
        }
        if (/\[quiet\]/.test(data.text)) {
          messages.pop();
          messages[messages.length - 1].reaction = 'thumbsup';
          for (const e of [{ t: 'start', assistantId: 'a1' }, { t: 'delta', text: '[[react:thumbsup]]' }, { t: 'delta', text: '[[no_' }, { t: 'delta', text: 'reply]]' }, { t: 'done', reaction: 'thumbsup', silent: true }]) res.write(JSON.stringify(e) + '\n');
          return res.end();
        }
        for (const e of [{ t: 'start', assistantId: 'a1' }, { t: 'delta', text: answer.slice(0, 12) }, { t: 'delta', text: answer.slice(12) }, { t: 'done' }]) res.write(JSON.stringify(e) + '\n');
        return res.end();
      }
      if (p === '/api/hear/start') {
        if (data.monitor) { log.monitorStarts += 1; monitorId = 9000 + log.monitorStarts; return json(200, { id: monitorId, state: 'recording', seconds: 0, level: 0, monitor: true }); }
        monitorId = 0; log.hearStarts += 1; clip += 1; return json(200, { id: clip, state: 'recording', seconds: 0, level: 0 });
      }
      if (p === '/api/hear/cancel' || p === '/api/hear/stop') {
        if (monitorId) { if (p === '/api/hear/stop') log.monitorTranscribed += 1; log.monitorStops += 1; monitorId = 0; return json(200, { id: clip, state: 'idle', seconds: 0 }); }
        log.hearCancels += 1; return json(200, { id: clip, state: 'idle', seconds: 0 });
      }
      if (p === '/api/hear') {
        if (monitorId) return json(200, { id: monitorId, state: 'recording', seconds: 1, level: log.level, monitor: true });
        // The first clip ends with words; every later clip just keeps listening.
        if (clip === 1) return json(200, { id: 1, state: 'done', text: 'what is two plus two', seconds: 2 });
        if (clip === 2) return json(200, { id: 2, state: 'done', text: 'Please open my notes, and read them  to me.', seconds: 3 });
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
    speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 900); },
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
  check('nine sounds are defined', names.length === 9, names);
  for (const name of names) {
    const rate = 44100;
    const s = L.sfxSamples(name, rate);
    let peak = 0;
    let energy = 0;
    for (const v of s) { peak = Math.max(peak, Math.abs(v)); energy += v * v; }
    const secs = s.length / rate;
    check(name + ': short (' + secs.toFixed(2) + ' s) and quiet (peak ' + peak.toFixed(3) + ')', secs > 0.08 && secs < (name === 'error' ? 1.1 : 0.8) && name === 'typing' ? (peak > 0.19 && peak <= 0.2001) : (peak > 0.2 && peak <= 0.2201));
    check(name + ': not silent, starts and ends at zero', energy > 1 && s[0] === 0 && Math.abs(s[s.length - 1]) < 0.001);
    let jump = 0;
    for (let i = 1; i < s.length; i++) jump = Math.max(jump, Math.abs(s[i] - s[i - 1]));
    check(name + ': no click (biggest step ' + jump.toFixed(3) + ')', jump < 0.12);
    const wav = L.wavBytes(s, rate);
    fs.writeFileSync(path.join(WAVS, 'aether-' + name + '.wav'), wav);
    const head = Buffer.from(wav.buffer, 0, 44);
    check(name + ': WAV header is right', head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WAVE' && head.readUInt32LE(24) === rate && head.readUInt32LE(40) === s.length * 2 && wav.length === 44 + s.length * 2);
  }
  // The error sound is its tone twice, the second starting while the first still rings (overlap, no gap).
  const er = L.sfxSamples('error', 44100);
  const thr = 0.0022;  // 1% of the peak
  let longestQuiet = 0, run = 0;
  for (let i = 0; i < er.length; i++) {
    if (Math.abs(er[i]) > thr) { run = 0; } else { run++; if (i < er.length * 0.8 && run > longestQuiet) longestQuiet = run; }
  }
  const at = Math.round(0.18 * 44100);
  let ringing = 0;
  for (let i = at - 441; i < at; i++) ringing = Math.max(ringing, Math.abs(er[i]));
  check('the error sound: second tone starts while the first still rings (level ' + ringing.toFixed(3) + ')', ringing > 0.02, ringing);
  check('the error sound has no quiet gap (longest ' + (longestQuiet / 44.1).toFixed(1) + ' ms)', longestQuiet / 44.1 < 5, longestQuiet);
  check('the error sound is shorter than 0.7 s', er.length / 44100 < 0.7, er.length / 44100);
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

    // a call: the voice session answers quickly, passes the person's own words to the main chat when it must, and reads out loud
    log.messages.length = 0;
    await page.click('#btn-call');
    await page.waitForSelector('#call-pill:not([hidden])');
    check('the pill says End call and the call button hides', (await page.locator('#call-pill').innerText()).includes('End call') && await page.locator('#btn-call').isHidden());
    check('the call icon sits on both sides of the End call text', (await page.locator('#call-pill > *').evaluateAll((n) => n.map((x) => x.classList.contains('call-ico') ? 'i' : x.className)).then((a) => a.join(',') === 'call-ico,call-text,call-ico' || a.join(',') === 'i,call-text,i')));
    check('call start sound', (await sfxLog()).includes('callStart'));
    check('the call strip shows, and there is no big call panel or face above the message box', await page.locator('#call-strip').isVisible() && (await page.locator('#call-screen').count()) === 0);
    await page.waitForFunction(() => window.__spoken.length > 0, null, { timeout: 15000 });
    check('what was heard goes to the voice session, not the main chat', log.voiceMessages[0] === 'what is two plus two' && log.messages.length === 0, [log.voiceMessages, log.messages]);
    check('the voice session was asked for once', log.voiceCalls === 1);
    check('the quick answer is spoken without its directives', (await page.evaluate(() => window.__spoken.join(' '))) === 'Two plus two is four.', await page.evaluate(() => window.__spoken));
    check('the pill shows speaking', await page.locator('#call-pill.speaking').count() === 1);
    check('captions show both sides', (await page.locator('#call-you').innerText()) === 'what is two plus two' && (await page.locator('#call-aether').innerText()) === 'Two plus two is four.');
    check('a hand-drawn smile emoji appears', (await page.locator('#call-emoji').getAttribute('data-emoji')) === 'smile' && (await page.locator('#call-emoji path').count()) >= 8);
    const drawing1 = await page.locator('#call-emoji').innerHTML();
    await page.waitForTimeout(190);
    check('the lines boil: the drawing shivers between frames', (await page.locator('#call-emoji').innerHTML()) !== drawing1);
    await page.mouse.move(700, 500);
    await page.screenshot({ path: path.join(SHOTS, 'call-live.png') });
    // the second thing said needs the main session: its own words go there, exactly
    await page.waitForFunction(() => window.__spoken.length >= 2, null, { timeout: 20000 });
    for (let i = 0; i < 40 && log.messages.length === 0; i++) await page.waitForTimeout(250);
    check('the main chat gets exactly what was said, not the voice session\'s words', log.messages[0] === 'Please open my notes, and read them  to me.', log.messages);
    check('the voice session saw the same words', log.voiceMessages[1] === 'Please open my notes, and read them  to me.', log.voiceMessages);
    check('the acknowledgement is spoken', (await page.evaluate(() => window.__spoken.join(' '))).includes('On it, one moment.'));
    await page.waitForFunction(() => window.__spoken.join(' ').includes('You have two notes'), null, { timeout: 15000 });
    check('the main reply is read out when it finishes', true);
    check('the same voice session was used for both', log.voiceCalls === 1);
    await page.mouse.move(700, 500);
    const startsBefore = log.hearStarts;
    for (let i = 0; i < 40 && log.hearStarts <= startsBefore; i++) await page.waitForTimeout(250);
    check('it listens again afterwards', log.hearStarts > startsBefore, [log.hearStarts, startsBefore]);
    check('the listening sign stays hidden during a call', await page.locator('#listen-pill').isHidden());

    const geo = await page.evaluate(() => {
      const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, h: b.height }; };
      return { title: r('#chat-title'), strip: r('#call-strip'), model: r('.top-controls'), bar: r('.topbar'), pulse: getComputedStyle(document.querySelector('#pulse')).display, pill: document.querySelector('#call-strip #call-pill') !== null };
    });
    check('the call strip sits in the header between the title and the model', geo.strip.l >= geo.title.r - 1 && geo.strip.r <= geo.model.l + 1 && geo.strip.t >= geo.bar.t && geo.strip.b <= geo.bar.b, geo);
    const subW = await page.evaluate(() => { const s = document.querySelector('#cs-sub'); return [s.clientWidth, s.scrollWidth, s.textContent.length]; });
    check('the live words are not cut short (' + subW[2] + ' characters in ' + subW[0] + ' px)', subW[1] <= subW[0] + 1 && subW[2] >= 25, subW);
    check('the middle dot gives way to the strip, and End call lives in it', geo.pulse === 'none' && geo.pill);
    console.log('WAVE', JSON.stringify(await page.evaluate(() => { const w = document.querySelector('#cs-wave'); const b = w.getBoundingClientRect(); const i = w.querySelector('i').getBoundingClientRect(); return [b.width, b.height, i.width, i.height, getComputedStyle(w).display]; })));
    await page.screenshot({ path: path.join(SHOTS, 'call-strip.png') });
    check('Aether was told the call started, and the chat shows a divider', log.notes[0] === 'Voice call started' && (await page.locator('.msg.note').first().innerText()).includes('Voice call started'), log.notes);
    // ending the call
    await page.click('#call-pill');
    check('End call hides the pill and brings the button back', await page.locator('#call-pill').isHidden() && await page.locator('#btn-call').isVisible());
    check('End call hides the strip and the middle dot comes back', await page.locator('#call-strip').isHidden() && await page.locator('#pulse').isVisible());
    await page.waitForFunction(() => window.__notesDone || true);
    check('Aether was told the call ended, with its length', /^Voice call ended \(\d+:\d\d\)$/.test(log.notes[1] || ''), log.notes);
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

    // Aether reacts to a message, and can choose to say nothing
    await page.fill('#input', 'I won the match [react]');
    await page.click('#btn-send');
    await page.waitForSelector('.msg.user .react');
    const textsAfterReact = await page.locator('.msg.assistant .md').allInnerTexts();
    check('the model\'s reaction shows as a sketched emoji on the message', (await page.locator('.msg.user .react svg path').count()) >= 6 && (await page.locator('.msg.user .react svg').getAttribute('data-emoji')) === 'heart');
    check('the directive never shows as text', textsAfterReact.every((x) => !x.includes('[[')) && textsAfterReact[textsAfterReact.length - 1] === 'Congrats on that!', textsAfterReact);
    await page.screenshot({ path: path.join(SHOTS, 'reaction.png') });
    const bubblesBefore = await page.locator('.msg.assistant').count();
    const receivesBefore = (await sfxLog()).filter((n) => n === 'receive').length;
    await page.fill('#input', 'ok thanks [quiet]');
    await page.click('#btn-send');
    await page.waitForFunction(() => document.querySelectorAll('.msg.user .react').length >= 2);
    await page.waitForTimeout(300);
    check('choosing not to reply leaves no empty bubble', (await page.locator('.msg.assistant').count()) === bubblesBefore && (await page.locator('.msg.assistant .md:empty').count()) === 0);
    check('no receive sound plays for a silent turn', (await sfxLog()).filter((n) => n === 'receive').length === receivesBefore);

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
