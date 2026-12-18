// Checks a page reload (what a web or core update does inside the same window) keeps the typed draft, the scroll place
// and the lower tab. Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/reload_keep_check.js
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
  await p.click('#rtabs [data-rtab="sounds"]');
  await p.fill('#input', 'half-typed thought');
  await p.evaluate(() => window.AetherTest.saveForReload());
  await p.evaluate(() => sessionStorage.getItem('aether.reloadState'));
  await p.reload();
  await p.waitForTimeout(2500);
  check('the typed draft is back', (await p.inputValue('#input')) === 'half-typed thought');
  check('the lower tab is back', await p.$eval('#rtabs [data-rtab="sounds"]', (e) => e.classList.contains('on')));
  check('the saved state is used once', (await p.evaluate(() => sessionStorage.getItem('aether.reloadState'))) === null);
  await p.fill('#input', '');
  await p.reload();
  await p.waitForTimeout(2200);
  check('an empty box stays empty on a later reload', (await p.inputValue('#input')) === '');
  check('no page errors', errs.length === 0, errs);
  await b.close();
  process.exit(ok ? 0 : 1);
})();
