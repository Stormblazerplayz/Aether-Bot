// Checks pinned comments on a picture in the chat, on the real page files (web/): clicking a picture opens it large,
// a click drops a pin, the comment box, several pins, removing one, Send (the whole picture with its pins plus a
// close-up of each spot, and a message that says where each pin is), and the pins shown on the picture afterwards.
//
//   node tests/pin_check.js [--shots folder]
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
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

// A short tone as a WAV file: 0.4 s, 8 kHz, 16-bit mono.
function makeWav() {
  const rate = 8000, n = Math.round(rate * 0.4);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

// A 600 x 400 picture: a blue sky, a green hill, an orange sun and a red door, so a pin has something to point at.
function makePng() {
  const w = 600, h = 400;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      let c = [70, 130, 220];
      if (y > 260) c = [60, 160, 90];
      if ((x - 480) ** 2 + (y - 90) ** 2 < 50 ** 2) c = [250, 160, 40];
      if (x > 150 && x < 230 && y > 180 && y < 320) c = [200, 50, 50];
      raw.set(c, y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function startApi(port) {
  const png = makePng();
  const wav = makeWav();
  const MEDIA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const log = { messages: [], uploads: [], media: [] };
  const chat = {
    id: MAIN, botId: LIGHTNING, model: CLAUDE, title: 'Aether', helloed: true,
    messages: [
      { id: 'h1', role: 'assistant', text: 'Hi Storm, I am Aether.' },
      { id: 'u1', role: 'user', text: 'Is this the right house?', attachments: [{ id: 'img1', name: 'house.png', mediaType: 'image/png' }] },
      { id: 'a1', role: 'assistant', text: 'Yes, that looks like it.' },
      { id: 'a4', role: 'assistant', text: 'A tone, a clip, a gif and a report:\n\n![tone.wav](/api/media/' + 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' + '.wav)\n\n![clip.mp4](/api/media/' + 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' + '.mp4)\n\n![dance.gif](/api/uploads/cccccccccccccccccccccccccccccccc)\n\n![report.pdf](/api/media/' + 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' + '.pdf)' },
      { id: 'a3', role: 'assistant', text: 'Here is the screenshot I took:\n\n![screen.png](/api/uploads/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)\n\nAnd one from the web: ![tracker](https://evil.example/t.png)' },
    ],
  };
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
      if (p === '/api/uploads/img1' || p.startsWith('/api/uploads/crop') || /^\/api\/uploads\/[0-9a-f]{32}$/.test(p)) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(png); }
      if (p.startsWith('/api/media/')) {
        log.media.push(p);
        const ext = p.split('.').pop();
        if (ext === 'wav') { res.writeHead(200, { 'content-type': 'audio/wav' }); return res.end(wav); }
        if (ext === 'pdf') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' }); return res.end('%PDF-1.4 test report'); }
        res.writeHead(200, { 'content-type': 'video/mp4' });
        return res.end(Buffer.alloc(64));
      }
      if (p === '/api/uploads' && req.method === 'POST') {
        const data = JSON.parse(body);
        log.uploads.push(data);
        return json(200, { id: 'crop' + log.uploads.length, name: data.name, mediaType: 'image/png' });
      }
      if (p === '/api/chats/' + MAIN + '/messages' && req.method === 'POST') {
        const data = JSON.parse(body);
        log.messages.push(data);
        chat.messages.push({ id: 'u2', role: 'user', text: data.text, attachments: data.attachments.map((a) => Object.assign({}, a)) });
        chat.messages.push({ id: 'a2', role: 'assistant', text: 'Noted. I will make the door blue.' });
        res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });
        return res.end(['{"t":"start","assistantId":"a2"}', '{"t":"delta","text":"Noted. I will make the door blue."}', '{"t":"done"}'].join('\n') + '\n');
      }
      if (p === '/api/chats/' + MAIN + '/update' || p === '/api/chat' || p === '/api/chats/' + MAIN) return json(200, chat);
      if (p === '/api/connectors') return json(200, { connectors: [] });
      if (p === '/api/tools') return json(200, { tools: [], workFolder: '', defaultWorkFolder: 'C:\\Aether\\work' });
      if (p === '/api/settings') return json(200, { profile: {} });
      if (p === '/api/work') return json(200, { active: false, status: 'idle', steps: 0, notes: [], queued: [], now: Date.now(), timeLeftMs: -1 });
      if (p === '/api/agent') return json(200, { running: false, permissions: {}, threads: [], pending: [], due: [], needsYou: 0 });
      return json(404, { error: 'unknown ' + p });
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log })));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const port = 18809;
  const { server, log } = await startApi(port);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1143, height: 818 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.waitForSelector('.att-row img');
    await page.waitForFunction(() => document.querySelector('.att-row img').naturalWidth > 0);
    check('the picture in the chat can be clicked (zoom cursor)', await page.locator('.att-row img').evaluate((i) => getComputedStyle(i).cursor === 'zoom-in'));
    check('no pins on it yet', (await page.locator('.att-row .pin-dot').count()) === 0);
    await page.locator('.att-row img').click();
    await page.waitForFunction(() => document.querySelector('#pin-img').naturalWidth > 0);
    check('it opens large, with Send off and no pins', await page.locator('#pin-view').isVisible() && await page.locator('#pin-send').isDisabled() && (await page.locator('#pin-list li').count()) === 0);

    // pin 1 on the door (x 150..230 of 600, y 180..320 of 400 -> about 32% across, 62% down)
    const box = await page.locator('#pin-img').boundingBox();
    const at = (fx, fy) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
    let pt = at(0.32, 0.62);
    await page.mouse.click(pt.x, pt.y);
    check('a click opens the comment box and shows a draft pin', await page.locator('#pin-form').isVisible() && (await page.locator('#pin-stage .pin-dot.draft').count()) === 1);
    check('the box names the spot', (await page.locator('#pin-note-label').innerText()).startsWith('Pin 1 at 32% across, 62% down'));
    await page.fill('#pin-note', 'Make this door blue');
    await page.press('#pin-note', 'Enter');
    check('Enter adds the comment: one pin in the list and on the picture', (await page.locator('#pin-list li').count()) === 1 && (await page.locator('#pin-stage .pin-dot:not(.draft)').count()) === 1 && await page.locator('#pin-form').isHidden());
    check('Send is on now', await page.locator('#pin-send').isEnabled());

    // the size of the circles and their comments
    check('the size starts at 100%', (await page.inputValue('#pin-size')) === '100' && (await page.locator('#pin-size-out').innerText()) === '100%');
    const dotW = () => page.locator('#pin-stage .pin-dot:not(.draft)').first().evaluate((d) => Math.round(parseFloat(getComputedStyle(d).width)));
    const textPx = () => page.locator('#pin-list .pin-text').first().evaluate((t) => parseFloat(getComputedStyle(t).fontSize));
    const w100 = await dotW();
    const t100 = await textPx();
    await page.locator('#pin-size').fill('200');
    check('at 200% the circle and the comment are twice as big', (await dotW()) === w100 * 2 && Math.abs((await textPx()) - t100 * 2) < 0.6 && (await page.locator('#pin-size-out').innerText()) === '200%', [w100, await dotW(), t100, await textPx()]);
    check('the size is remembered', (await page.evaluate(() => localStorage.getItem('aether.pinSize'))) === '200');
    await page.screenshot({ path: path.join(SHOTS, 'pin-size-200.png') });
    await page.locator('#pin-size').fill('70');
    check('at 70% they are smaller', (await dotW()) < w100 && (await textPx()) < t100);
    await page.locator('#pin-size').fill('100');
    check('back at 100% they are as before', (await dotW()) === w100 && Math.abs((await textPx()) - t100) < 0.3 && (await page.evaluate(() => localStorage.getItem('aether.pinSize'))) === '100');

    // pin 2 on the sun, then a click that is cancelled, then remove pin 2, then pin 2 again
    pt = at(0.8, 0.22);
    await page.mouse.click(pt.x, pt.y);
    await page.fill('#pin-note', 'Sun is too orange');
    await page.click('#pin-form button[type=submit]');
    check('two pins listed', (await page.locator('#pin-list li').count()) === 2 && (await page.locator('#pin-send').innerText()).includes('2 comments'));
    await page.mouse.click(at(0.5, 0.9).x, at(0.5, 0.9).y);
    await page.click('#pin-cancel');
    check('Cancel drops the draft pin and adds nothing', (await page.locator('#pin-list li').count()) === 2 && (await page.locator('#pin-stage .pin-dot.draft').count()) === 0);
    await page.locator('#pin-list li').nth(1).locator('button').click();
    check('the little x removes a pin', (await page.locator('#pin-list li').count()) === 1 && (await page.locator('#pin-stage .pin-dot').count()) === 1);
    await page.mouse.click(at(0.8, 0.22).x, at(0.8, 0.22).y);
    await page.fill('#pin-note', 'Sun is too orange');
    await page.press('#pin-note', 'Enter');
    await page.screenshot({ path: path.join(SHOTS, 'pin-view.png') });
    const dotBox = await page.locator('#pin-stage .pin-dot').nth(0).boundingBox();
    const live = await page.locator('#pin-img').boundingBox();  // the card may have moved a few pixels since the first look
    const door = { x: live.x + live.width * 0.32, y: live.y + live.height * 0.62 };
    check('pin 1 sits on the door, not off to the side', Math.abs(dotBox.x + dotBox.width / 2 - door.x) < 3 && Math.abs(dotBox.y + dotBox.height / 2 - door.y) < 3, [dotBox, door]);

    await page.click('#pin-send');
    await page.waitForSelector('#pin-view', { state: 'hidden' });
    await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 2 && document.querySelectorAll('.msg.assistant').length >= 3);
    const sent = log.messages[0];
    check('the message has the picture with 2 pins, then 2 close-ups', sent.attachments.length === 3 && sent.attachments[0].id === 'img1' && sent.attachments[0].pins.length === 2);
    const p1 = sent.attachments[0].pins[0];
    check('pin 1 is where the click was, with its words', Math.abs(p1.x - 32) < 1 && Math.abs(p1.y - 62) < 1 && p1.note === 'Make this door blue');
    check('the words say where each pin is', sent.text.includes('Pin 1 (at 32% from the left, 62% from the top): Make this door blue') && sent.text.includes('Pin 2 (at 80% from the left, ') && sent.text.includes('house.png'), sent.text);
    check('two close-ups were made, as PNGs', log.uploads.length === 2 && log.uploads.every((u) => Buffer.from(u.data, 'base64').slice(1, 4).toString() === 'PNG'));
    const dims = (u) => { const b = Buffer.from(u.data, 'base64'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
    check('each close-up is a square of the middle size (40% of the short side = 160 px)', log.uploads.every((u) => dims(u)[0] === 160 && dims(u)[1] === 160), log.uploads.map(dims));
    const mine = page.locator('.msg.user').nth(1);
    await page.waitForFunction(() => document.querySelectorAll('.msg.user')[1].querySelectorAll('.att-wrap').length === 3);
    check('the sent message shows 2 pins on the picture, numbered', (await mine.locator('.att-wrap').first().locator('.pin-dot').allInnerTexts()).join() === '1,2');
    check('the first picture is the only one with pins', (await mine.locator('.att-wrap').nth(1).locator('.pin-dot').count()) === 0);
    const wrap = await mine.locator('.att-wrap').first().boundingBox();
    const d0 = await mine.locator('.att-wrap').first().locator('.pin-dot').first().boundingBox();
    check('on the chat picture, pin 1 is at 32% / 62% of it', Math.abs((d0.x + d0.width / 2 - wrap.x) / wrap.width - 0.32) < 0.03 && Math.abs((d0.y + d0.height / 2 - wrap.y) / wrap.height - 0.62) < 0.03);
    await page.waitForTimeout(400);
    await page.waitForTimeout(600);
    const gap = await page.evaluate(() => { const t = document.querySelector('#thread'); return t.scrollHeight - t.scrollTop - t.clientHeight; });
    check('the thread is scrolled to the bottom after the pictures load', gap < 8, gap);
    await page.screenshot({ path: path.join(SHOTS, 'pin-chat.png') });
    // a picture Aether put in its own reply
    const reply = page.locator('.reply-pic img[alt="screen.png"]');
    await reply.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => { const i = document.querySelector('.reply-pic img[alt="screen.png"]'); return i && i.naturalWidth > 0; });
    check('a picture in a reply is shown, and one from the web is not loaded', (await page.locator('.reply-pic img').count()) === 2 && (await page.locator('.msg.assistant img[src*="evil"]').count()) === 0 && (await page.locator('.reply-body').allInnerTexts()).join().includes('tracker'));
    await reply.click();
    await page.waitForFunction(() => document.querySelector('#pin-img').naturalWidth > 0);
    check('clicking it opens the pin view', await page.locator('#pin-view').isVisible() && (await page.locator('#pin-title').innerText()).length > 0);
    const rb = await page.locator('#pin-img').boundingBox();
    await page.mouse.click(rb.x + rb.width * 0.8, rb.y + rb.height * 0.22);
    await page.fill('#pin-note', 'Brighter please');
    await page.press('#pin-note', 'Enter');
    await page.click('#pin-send');
    await page.waitForSelector('#pin-view', { state: 'hidden' });
    await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 3);
    const second = log.messages[1];
    check('the reply\'s picture goes back with its pin and the words', second.attachments[0].id === 'a'.repeat(32) && second.attachments[0].pins.length === 1 && second.attachments[0].pins[0].note === 'Brighter please' && second.text.includes('screen.png'));
    await page.waitForFunction(() => document.querySelector('.reply-pic .pin-dot'));
    check('the pin now shows on the picture Aether sent', (await page.locator('.reply-pic .pin-dot').allInnerTexts()).join() === '1' && (await page.locator('.reply-pic img[alt="screen.png"]').locator('xpath=..').locator('.pin-dot').count()) === 1);
    // sounds, videos, GIFs and files Aether sent
    await page.waitForFunction(() => { const a = document.querySelector('audio.reply-audio'); return a && a.src.startsWith('blob:') && a.readyState >= 1; });
    check('a sound shows a player, loaded with the page token, and it has a length', await page.locator('audio.reply-audio').evaluate((a) => a.controls && a.duration > 0.3 && a.duration < 0.5));
    check('a video shows a player with its file attached', await page.locator('video.reply-video').evaluate((v) => v.controls && v.src.startsWith('blob:')));
    check('a GIF shows as a picture that can be pinned', (await page.locator('.reply-pic img[alt="dance.gif"]').count()) === 1 && await page.locator('.reply-pic img[alt="dance.gif"]').evaluate((i) => i.classList.contains('zoomable')));
    check('a file shows as a download card with its name and type', (await page.locator('.file-card').innerText()).replace(/\s+/g, ' ').includes('PDF report.pdf Download'));
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.file-card').click()]);
    check('the card downloads the file under its own name', download.suggestedFilename() === 'report.pdf' && fs.readFileSync(await download.path(), 'utf8') === '%PDF-1.4 test report');
    check('the files were fetched from Aether, not from anywhere else', log.media.length >= 3 && log.media.every((m) => /^\/api\/media\/b{32}\.(wav|mp4|pdf)$/.test(m)));
    await page.locator('.reply-pic img[alt="screen.png"]').evaluate((i) => i.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, 'pin-aether-image.png') });
    await page.locator('audio.reply-audio').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'aether-sends-media.png') });
    // an old message's picture can be pinned again, with the earlier pins not carried over
    await page.locator('.att-row img').first().click();
    check('opening it again starts with a clean slate', (await page.locator('#pin-list li').count()) === 0);
    await page.click('#pin-close');
    check('Close closes it and sends nothing', await page.locator('#pin-view').isHidden() && log.messages.length === 2);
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
