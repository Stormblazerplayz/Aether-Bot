// Checks the live "Work step" card of a keep-working run: it is built once per step and only its text is
// refreshed, so it never flickers or resets (the "refresh loop"). Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/work_live_check.js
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
  await p.waitForTimeout(2200);
  let ok = true;
  const check = (n, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + n + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
  await p.click('#btn-work');
  await p.fill('#work-goal-input', 'test goal');
  await p.click('#work-start');
  await p.waitForTimeout(800);
  await p.evaluate(() => { window.__sim.work.inStep = true; window.__sim.work.live = ''; });
  await p.waitForTimeout(3500);
  check('no empty Work step box while nothing is written', (await p.$$('#thread .work-live')).length === 0);
  await p.evaluate(() => { window.__sim.work.live = 'Plan\n\n1. Find the project.'; });
  await p.waitForSelector('#thread .work-live', { timeout: 6000 });
  await p.waitForTimeout(2500);  // the first poll may swap in the step-tagged card once
  await p.evaluate(() => { document.querySelector('#thread .work-live').__mark = 'same'; });
  await p.waitForTimeout(3500);  // three polls with nothing new
  check('the card is the same element after 3 polls (not rebuilt)', await p.evaluate(() => document.querySelector('#thread .work-live').__mark === 'same'));
  await p.evaluate(() => { window.__sim.work.live = 'Plan\n\n1. Find the project.\n2. Make the change.'; });
  await p.waitForTimeout(2500);
  const t = await p.evaluate(() => ({ same: document.querySelector('#thread .work-live').__mark === 'same', text: document.querySelector('#thread .work-live').innerText }));
  check('new text appears in the same card', t.same && /Find the project/.test(t.text), t);
  await p.evaluate(() => { window.__sim.work.live = 'Plan\n\n1. Find the project.\n2. Make the change.\n3. Check it.'; });
  await p.waitForTimeout(2500);
  check('more text keeps the same card', await p.evaluate(() => document.querySelector('#thread .work-live').__mark === 'same' && /Check it/.test(document.querySelector('#thread .work-live').innerText)));
  check('only one live card', (await p.$$('#thread .work-live')).length === 1);
  check('no page errors', errs.length === 0, errs);
  await b.close();
  process.exit(ok ? 0 : 1);
})();
