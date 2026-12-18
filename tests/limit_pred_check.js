// Checks the run-out prediction bar in the Claude plan limits window (colours and numbers).
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/limit_pred_check.js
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
  const H = 3600, now = () => Date.now() / 1000;
  const run = (w, sec) => p.evaluate(([w, sec]) => window.AetherTest.predictRunOut(w, sec, 'X'), [w, sec]);
  // 5 h window, 2 h gone (3 h left): 40% used -> 20%/h -> out in 3 h = exactly the reset -> yellow
  let r = await run({ known: true, percent: 40, resets_at: now() + 3 * H }, 5 * H); check('40% after 2h of 5h = yellow', r.tone === 'yellow', r);
  r = await run({ known: true, percent: 60, resets_at: now() + 3 * H }, 5 * H); check('60% after 2h = red, ~1 h', r.tone === 'red' && /~80 min/.test(r.text), r);
  r = await run({ known: true, percent: 20, resets_at: now() + 3 * H }, 5 * H); check('20% after 2h = blue', r.tone === 'blue' && /not run out/.test(r.text), r);
  r = await run({ known: true, percent: 100, resets_at: now() + 3 * H }, 5 * H); check('100% = red limit reached', r.tone === 'red' && /reached/.test(r.text), r);
  r = await run({ known: true, percent: 5, resets_at: now() + 4.95 * H }, 5 * H); check('just started = blue too early', r.tone === 'blue' && /too early/.test(r.text), r);
  r = await run({ known: false }, 5 * H); check('unknown = none', r.tone === 'none', r);
  r = await run({ known: true, percent: 95, resets_at: now() + 15 * H }, 168 * H); check('95% with 15h left of 7 days = red', r.tone === 'red', r);
  // the window itself
  await p.click('#limit-ring');
  await p.waitForTimeout(1200);
  const tones = await p.evaluate(() => ['#pred-five', '#pred-week'].map((s) => document.querySelector(s).dataset.tone));
  check('window shows two bars with a colour', tones.every((t) => ['blue', 'yellow', 'red'].includes(t)), tones);
  check('bar is visible', await p.isVisible('#limit-pred'));
  await p.screenshot({ path: path.resolve(__dirname, '..', 'build', 'limit-pred.png') }).catch(() => {});
  check('no page errors', errs.length === 0, errs);
  await b.close();
  process.exit(ok ? 0 : 1);
})();
