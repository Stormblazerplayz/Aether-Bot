// The top bezel pulses when an answer arrives while the window is not in front, and stops when it is.
// Run: NODE_PATH=$(npm root -g) node tests/bezel_check.js
const { chromium } = require('playwright');
const path = require('path');
let fails = 0;
const check = (name, ok, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(extra))); if (!ok) fails++; };
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + path.join(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.evaluate(() => localStorage.setItem('aether.welcome.hidden', '1'));
  await p.reload();
  await p.waitForTimeout(2500);
  const shown = () => p.evaluate(() => !document.getElementById('bezel-pulse').hidden);
  check('no pulse at the start', !(await shown()));
  await p.evaluate(() => { document.hasFocus = () => true; });
  await p.fill('#input', 'hello there');
  await p.click('#btn-send');
  await p.waitForSelector('.msg.assistant:last-child', { timeout: 30000 });
  await p.waitForTimeout(2500);
  check('no pulse when the answer came while the window was in front', !(await shown()));
  await p.evaluate(() => { document.hasFocus = () => false; });
  await p.fill('#input', 'and again');
  await p.click('#btn-send');
  await p.waitForFunction(() => !document.getElementById('bezel-pulse').hidden, null, { timeout: 30000 });
  check('the bezel pulses when an answer comes while unfocused', await shown());
  check('the tab title gets a dot', (await p.title()).startsWith('\u25CF '), await p.title());
  await p.evaluate(() => { document.hasFocus = () => true; window.dispatchEvent(new Event('focus')); });
  check('it stops when the window is in front again', !(await shown()) && !(await p.title()).startsWith('\u25CF '), await p.title());
  // WebView2 can say document.hasFocus() is false while the window really is in front: the app's own answer wins.
  await p.evaluate(() => { document.hasFocus = () => false; window.__nativeFront = true; });
  await p.fill('#input', 'a third one');
  await p.click('#btn-send');
  await p.waitForSelector('.msg.assistant:last-child', { timeout: 30000 });
  await p.waitForTimeout(3000);
  check('no pulse when the page says unfocused but the window is in front', !(await shown()) && !(await p.title()).startsWith('\u25CF '), await p.title());
  // A pulse that is running ends by itself once the window is in front (checked every 1.5 s).
  await p.evaluate(() => { window.__nativeFront = false; });
  await p.fill('#input', 'a fourth one');
  await p.click('#btn-send');
  await p.waitForFunction(() => !document.getElementById('bezel-pulse').hidden, null, { timeout: 30000 });
  await p.evaluate(() => { window.__nativeFront = true; });
  await p.waitForFunction(() => document.getElementById('bezel-pulse').hidden, null, { timeout: 6000 }).catch(() => {});
  check('a running pulse stops by itself when the window comes to the front', !(await shown()), await shown());
  // And any sign of the person (the mouse moving over the window) ends it too.
  await p.evaluate(() => { window.__nativeFront = false; });
  await p.fill('#input', 'a fifth one');
  await p.click('#btn-send');
  await p.waitForFunction(() => !document.getElementById('bezel-pulse').hidden, null, { timeout: 30000 });
  await p.waitForTimeout(900);
  await p.mouse.move(300, 300);
  await p.mouse.move(320, 330);
  await p.waitForTimeout(300);
  check('moving the mouse over the window ends the pulse', !(await shown()), await shown());
  check('no page errors', errs.length === 0, errs);
  await b.close();
  console.log(fails ? 'BEZEL CHECK FAILED (' + fails + ')' : 'BEZEL CHECK OK');
  process.exit(fails ? 1 : 0);
})();
