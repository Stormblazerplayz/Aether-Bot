// Checks the look survives an update: the new address has empty localStorage, the app's prefs.json still has the choice,
// and the page paints it from the very first frame (no default theme flash).
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/look_restore_check.js
const path = require('path');
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  let ok = true;
  const check = (n, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + n + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
  const c = await b.newContext({ viewport: { width: 1100, height: 760 } });
  // an empty localStorage (a new port) but prefs.json has the look
  await c.addInitScript(() => { window.__mockPrefs = { 'aether.look': JSON.stringify({ theme: 'inkwell', orb: 'pencil', hd: null, shiver: true, wob: 3 }), 'aether.welcome.hidden': '1' }; });
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  // record the first theme the document ever has
  await p.addInitScript(() => { window.__themes = []; new MutationObserver(() => { const t = document.documentElement.dataset.theme || document.body && document.body.dataset.theme || ''; if (t && window.__themes[window.__themes.length - 1] !== t) window.__themes.push(t); }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-theme'] }); });
  await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.waitForTimeout(2000);
  const look = await p.evaluate(() => JSON.parse(localStorage.getItem('aether.look') || 'null'));
  check('the look is restored from the app prefs', look && look.theme === 'inkwell' && look.orb === 'pencil', look);
  const live = await p.evaluate(() => window.AetherLook.get());
  check('the page uses it', live.theme === 'inkwell' && live.orb === 'pencil', live);
  const themes = await p.evaluate(() => window.__themes);
  check('the default theme never showed first', !themes.includes('aurora') || themes[0] === 'inkwell', themes);
  check('no page errors', errs.length === 0, errs);
  await b.close();
  process.exit(ok ? 0 : 1);
})();
