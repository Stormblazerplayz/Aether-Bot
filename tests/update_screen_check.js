// Checks the Update button (glows, pulses) and that the update screen lists what is in the new build.
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/update_screen_check.js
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
  const check = (n, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + n + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
  check('the Update button shows when an update is ready', await p.isVisible('#btn-update'));
  const anim = await p.$eval('#btn-update', (e) => [getComputedStyle(e).animationName, getComputedStyle(e, '::after').animationName]);
  check('the button glows and a ring pulses', anim[0] === 'up-glow' && anim[1] === 'up-ring', anim);
  await p.click('#btn-update', { force: true });
  await p.waitForTimeout(400);
  check('the update screen lists what is in the new build', (await p.$$eval('#up-changes-list li', (e) => e.length)) === 6 && await p.isVisible('#up-changes'));
  check('no page errors', errs.length === 0, errs);
  await b.close();
  process.exit(ok ? 0 : 1);
})();
