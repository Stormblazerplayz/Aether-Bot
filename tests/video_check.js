// Checks giving Aether a video, on the real page files (web/): the page watches the video at 1 frame per second, puts
// 20 frames on each contact sheet (5 across, 4 down, every frame stamped with its time), and sends the sheets instead of
// the video. A long video gets fewer frames per minute so it still fits, a bad file is refused in words, and taking the
// video out of the composer stops the work. The server is played by a small in-memory stand-in; the videos are made
// with ffmpeg (the checks are skipped, and say so, when ffmpeg is missing).
//
//   node tests/video_check.js [--shots folder]
'use strict';

const cp = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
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

// The width and height of a JPEG, read from its header.
function jpegSize(buf) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

function startApi(port) {
  const log = { uploads: [], messages: [] };
  const chat = { id: MAIN, botId: LIGHTNING, model: CLAUDE, title: 'Aether', helloed: true, messages: [{ id: 'h1', role: 'assistant', text: 'Hi, I am Aether.' }] };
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
      const p = url.pathname;
      if (p === '/api/state') {
        return json(200, { version: '1.0.0', hasKey: false, keyError: null, colors: ['aqua'],
          models: [{ id: CLAUDE, label: 'Sonnet 5.5', note: 'Your Claude plan' }],
          bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: 'claude-haiku-5-5', builtin: 'lightning', instructions: '' }] });
      }
      if (p === '/api/uploads' && req.method === 'POST') {
        const data = JSON.parse(body);
        const bytes = Buffer.from(data.data, 'base64');
        const done = () => {
          log.uploads.push({ name: data.name, bytes, size: jpegSize(bytes) });
          json(200, { id: 'up' + String(log.uploads.length).padStart(30, '0'), name: data.name, mediaType: 'image/jpeg' });
        };
        return log.slow ? setTimeout(done, 700) : done();
      }
      if (p.startsWith('/api/uploads/')) {
        const hit = log.uploads[Number(p.slice(-30)) - 1];
        if (!hit) return json(404, { error: 'none' });
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        return res.end(hit.bytes);
      }
      if (p === '/api/chats/' + MAIN + '/messages' && req.method === 'POST') {
        const data = JSON.parse(body);
        log.messages.push(data);
        chat.messages.push({ id: 'u' + log.messages.length, role: 'user', text: data.text, attachments: data.attachments.map((a) => Object.assign({}, a)) });
        chat.messages.push({ id: 'a' + log.messages.length, role: 'assistant', text: 'I watched it.' });
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
        return res.end(['{"t":"start","assistantId":"a' + log.messages.length + '"}', '{"t":"delta","text":"I watched it."}', '{"t":"done"}'].join('\n') + '\n');
      }
      if (p === '/api/chats/' + MAIN + '/update' || p === '/api/chat' || p === '/api/chats/' + MAIN) return json(200, chat);
      if (p === '/api/settings') return json(200, { profile: {}, systemPrompt: '' });
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools') return json(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent') return json(200, { running: false, permissions: {}, threads: [], pending: [], due: [], needsYou: 0 });
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-video-'));
  const make = (name, src, codec, extra) => {
    const out = path.join(tmp, name);
    cp.execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', src].concat(codec, extra || [], [out]));
    return out;
  };
  let clip, long, portrait, mp4;
  try {
    clip = make('clip.webm', 'testsrc=size=320x180:rate=10:duration=47.3', ['-c:v', 'libvpx', '-b:v', '300k']);
    long = make('long.webm', 'testsrc=size=160x90:rate=5:duration=500', ['-c:v', 'libvpx', '-b:v', '60k']);
    portrait = make('portrait.webm', 'testsrc=size=180x320:rate=10:duration=12', ['-c:v', 'libvpx', '-b:v', '200k']);
    mp4 = make('clip.mp4', 'testsrc=size=320x180:rate=10:duration=9', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
  } catch (err) {
    console.log('SKIPPED: ffmpeg is missing or cannot make the test videos (' + String(err.message).split('\n')[0] + ')');
    process.exit(0);
  }
  const bad = path.join(tmp, 'broken.mp4');
  fs.writeFileSync(bad, 'this is not a video');

  const port = 18812;
  const { server, log } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const chips = () => page.locator('#chips .chip');
  const until = async (test, ms) => { const end = Date.now() + (ms || 15000); while (Date.now() < end) { if (test()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('#btn-attach');
    check('the attach button names videos', (await page.getAttribute('#btn-attach', 'title')).includes('videos') && (await page.getAttribute('#file-input', 'accept')).includes('video/mp4'));

    // a 47.3 s video: moments 0..47 = 48 frames = 20 + 20 + 8
    await page.setInputFiles('#file-input', clip);
    await page.waitForFunction(() => document.querySelector('#chips .chip span') && /3 sheets/.test(document.querySelector('#chips .chip span').textContent), null, { timeout: 60000 });
    check('one chip for the whole video, saying 3 sheets', (await chips().count()) === 1 && (await chips().first().innerText()).includes('clip.webm · 3 sheets'));
    check('3 pictures were uploaded, named in order', log.uploads.map((u) => u.name).join() === 'clip-sheet-1-of-3.jpg,clip-sheet-2-of-3.jpg,clip-sheet-3-of-3.jpg', log.uploads.map((u) => u.name));
    check('a full sheet is 5 x 4 frames of 320 x 180 under a 30 px title band', log.uploads[0].size && log.uploads[0].size.w === 1600 && log.uploads[0].size.h === 750, log.uploads[0].size);
    check('the last sheet holds the 8 left over: 2 rows', log.uploads[2].size && log.uploads[2].size.w === 1600 && log.uploads[2].size.h === 390, log.uploads[2].size);
    check('the video itself was never uploaded', log.uploads.every((u) => u.bytes.length < 400000));
    fs.writeFileSync(path.join(SHOTS, 'video-sheet-1.jpg'), log.uploads[0].bytes);
    fs.writeFileSync(path.join(SHOTS, 'video-sheet-3.jpg'), log.uploads[2].bytes);
    await page.screenshot({ path: path.join(SHOTS, 'video-chip.png'), clip: { x: 80, y: 600, width: 700, height: 218 } });

    await page.fill('#input', 'What happens in this video?');
    await page.click('#btn-send');
    await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 1 && document.querySelector('.msg.assistant:last-child'));
    await until(() => log.messages.length >= 1);
    const sent = log.messages[0];
    check('the message carries the 3 sheets in order, not the video', sent.attachments.length === 3 && sent.attachments.map((a) => a.name).join() === 'clip-sheet-1-of-3.jpg,clip-sheet-2-of-3.jpg,clip-sheet-3-of-3.jpg' && sent.attachments.every((a) => a.mediaType === 'image/jpeg'));
    check('the text tells Aether what the sheets are', sent.text.startsWith('What happens in this video?') && sent.text.includes('Video clip.webm (0:47): 3 contact sheets, one frame per second, 20 frames per sheet, in order, each stamped with its time.'), sent.text);
    check('the composer is empty again', (await chips().count()) === 0);
    await page.waitForFunction(() => document.querySelectorAll('.msg.user .att-wrap img').length === 3);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(SHOTS, 'video-sent.png') });

    // a long video: 500 s would need 501 frames; 20 sheets hold 400, so one frame every 2 s = 251 frames = 13 sheets
    const before = log.uploads.length;
    await page.setInputFiles('#file-input', long);
    await page.waitForFunction(() => document.querySelector('#chips .chip span') && /13 sheets/.test(document.querySelector('#chips .chip span').textContent), null, { timeout: 120000 });
    check('a long video makes 13 sheets, not 26', log.uploads.length - before === 13, log.uploads.length - before);
    check('the last sheet has the 11 frames left over (3 rows)', log.uploads[log.uploads.length - 1].size.h === 30 + 3 * 180, log.uploads[log.uploads.length - 1].size);
    await page.fill('#input', 'Summarise');
    await page.click('#btn-send');
    await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 2);
    await until(() => log.messages.length >= 2);
    const second = log.messages[1];
    check('its text says one frame every 2 seconds and the length', second.text.includes('13 contact sheets, one frame every 2 seconds') && second.text.includes('(8:20)'), second.text);

    // a tall video gets tall frames
    const beforeP = log.uploads.length;
    await page.setInputFiles('#file-input', portrait);
    await page.waitForFunction(() => document.querySelector('#chips .chip span') && /1 sheet/.test(document.querySelector('#chips .chip span').textContent), null, { timeout: 60000 });
    check('a 12 s tall video is one sheet of 5 x 3 frames of 180 x 320', log.uploads.length - beforeP === 1 && log.uploads[beforeP].size.w === 900 && log.uploads[beforeP].size.h === 30 + 3 * 320, log.uploads[beforeP].size);
    fs.writeFileSync(path.join(SHOTS, 'video-sheet-portrait.jpg'), log.uploads[beforeP].bytes);
    await page.locator('#chips .chip button').click();
    check('the little x takes the whole video out', (await chips().count()) === 0);

    // an MP4 (H.264): fine where the browser can play it, and if it cannot the message says so in words
    const beforeM = log.uploads.length;
    await page.setInputFiles('#file-input', mp4);
    await page.waitForFunction(() => document.querySelector('#chips .chip') || document.querySelector('.toast'), null, { timeout: 30000 });
    const mp4Worked = await page.waitForFunction(() => /1 sheet/.test((document.querySelector('#chips .chip span') || {}).textContent || '') || /could not be opened/.test(document.body.innerText), null, { timeout: 30000 }).then(() => true).catch(() => false);
    check('an MP4 either becomes a sheet or is refused in words', mp4Worked && (log.uploads.length - beforeM === 1 || (await page.evaluate(() => document.body.innerText)).includes('could not be opened here')));
    if (await chips().count()) await page.locator('#chips .chip button').click();

    // a file that is not a video
    await page.setInputFiles('#file-input', bad);
    await page.waitForFunction(() => /could not be opened here/.test(document.body.innerText), null, { timeout: 30000 });
    check('a broken file is refused in words and leaves no chip', (await chips().count()) === 0 && (await page.evaluate(() => document.body.innerText)).includes('Try an MP4 (H.264) or WEBM video.'));

    // taking the video out while it is being watched stops the work
    const beforeC = log.uploads.length;
    log.slow = true;  // each sheet takes 0.7 s to save, so the video is surely still being watched when the x is pressed
    await page.setInputFiles('#file-input', long);
    await page.waitForFunction(() => /frame \d+ of 251/.test((document.querySelector('#chips .chip span') || {}).textContent || ''), null, { timeout: 30000 });
    const seen = await chips().first().innerText();
    check('while it works the chip shows its progress', /\(frame \d+ of 251\)/.test(seen), seen);
    await page.locator('#chips .chip button').click();
    const atClick = log.uploads.length;
    await page.waitForTimeout(3000);
    log.slow = false;
    const afterC = log.uploads.length;
    await page.waitForTimeout(2500);
    check('removing it mid-way stops the work: at most the sheet being saved is uploaded, then nothing more', afterC - atClick <= 1 && log.uploads.length === afterC && atClick - beforeC < 13 && (await chips().count()) === 0, [beforeC, atClick, afterC, log.uploads.length]);

  } catch (err) {
    check('the run finished', false, String(err && err.stack || err));
  }
  check('no page errors', errors.length === 0, errors);
  await browser.close();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(results.length - failed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
