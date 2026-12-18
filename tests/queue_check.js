// Checks sending a message while Aether is still replying: it shows at once as "Queued", can be taken back,
// and goes out in order when the reply ends. Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/queue_check.js
const path = require('path');
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 1100, height: 760 } });
  await c.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.waitForTimeout(2500);
  let ok = true;
  const check = (name, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
  // make the pretend reply slow, so there is time to type
  await p.evaluate(() => { const real = window.fetch; window.fetch = async (...a) => { if (String(a[0]).includes('/messages')) await new Promise((r) => setTimeout(r, 2500)); return real(...a); }; });
  await p.fill('#input', 'first message');
  await p.press('#input', 'Enter');
  await p.waitForFunction(() => document.getElementById('btn-send').classList.contains('stop'));
  check('while replying the button is Stop (nothing typed)', true);
  await p.fill('#input', 'second message');
  const label = await p.getAttribute('#btn-send', 'aria-label');
  check('once something is typed the button says it will send after the reply', label === 'Send after this reply' && !(await p.evaluate(() => document.getElementById('btn-send').classList.contains('stop'))), label);
  await p.press('#input', 'Enter');
  check('the message shows at once as a queued bubble', (await p.locator('.msg.user.queued .bubble').textContent()) === 'second message');
  check('the box is empty after queueing', (await p.inputValue('#input')) === '');
  // take one back
  await p.fill('#input', 'third message');
  await p.press('#input', 'Enter');
  check('two are queued', (await p.locator('.msg.user.queued').count()) === 2);
  await p.locator('.msg.user.queued').nth(1).locator('.queued-x').click();
  check('taking one back returns its text to the box and removes the bubble', (await p.locator('.msg.user.queued').count()) === 1 && (await p.inputValue('#input')) === 'third message');
  await p.fill('#input', '');
  // wait for both turns to finish
  await p.waitForFunction(() => document.querySelectorAll('#thread .msg.user:not(.queued)').length >= 2 && !document.querySelector('.msg.queued') && !document.getElementById('btn-send').classList.contains('stop'), null, { timeout: 40000 });
  const texts = await p.evaluate(() => [...document.querySelectorAll('#thread .msg.user .bubble')].map((x) => x.textContent));
  check('both messages were sent, in order', texts.indexOf('first message') >= 0 && texts.indexOf('second message') > texts.indexOf('first message') && !texts.includes('third message'), texts);
  const replies = await p.evaluate(() => document.querySelectorAll('#thread .msg.assistant').length);
  check('each message got a reply', replies >= 3, replies);
  check('no page errors', errs.length === 0, errs);
  await b.close();
  console.log(ok ? 'QUEUE OK' : 'QUEUE FAILED');
  process.exit(ok ? 0 : 1);
})();
