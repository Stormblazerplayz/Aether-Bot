// Checks that a reaction emoji on a message shivers (is redrawn from a few seeds) in the preview page.
//   python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/react_boil_check.js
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
  await p.fill('#input', 'thanks');
  await p.press('#input', 'Enter');
  await p.waitForSelector('.emo-react', { timeout: 15000 });
  const seen = new Set();
  for (let i = 0; i < 14; i++) { seen.add(await p.evaluate(() => document.querySelector('.emo-react').innerHTML)); await p.waitForTimeout(100); }
  let ok = true;
  const check = (name, pass) => { console.log((pass ? 'PASS ' : 'FAIL ') + name); if (!pass) ok = false; };
  check('the reaction is redrawn (at least 2 different drawings)', seen.size >= 2);
  check('it uses at most 3 drawings (a steady shiver)', seen.size <= 3);
  check('no page errors', errs.length === 0);
  // Even when the system asks for less motion the small pencil shiver stays (it is a tiny redraw, not movement).
  const calm = await b.newContext({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' });
  await calm.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const q = await calm.newPage();
  await q.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await q.waitForTimeout(2500);
  await q.fill('#input', 'thanks');
  await q.press('#input', 'Enter');
  await q.waitForSelector('.emo-react', { timeout: 15000 });
  const alive = new Set();
  for (let i = 0; i < 14; i++) { alive.add(await q.evaluate(() => document.querySelector('.emo-react').innerHTML)); await q.waitForTimeout(100); }
  check('with reduced motion the reaction still shivers', alive.size >= 2);
  await b.close();
  console.log(ok ? 'REACTION SHIVER OK' : 'REACTION SHIVER FAILED');
  process.exit(ok ? 0 : 1);
})();
