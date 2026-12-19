// Checks the call bar looks: four live copies in Settings, picking one sets body[data-callbar] and survives a reload,
// Classic removes it, and the header is slim (under 70 px tall) in a wide window.
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/callbar_check.js
const path = require('path');
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 1500, height: 900 } });
  await c.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  const url = 'file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html');
  await p.goto(url);
  await p.waitForTimeout(2500);
  let ok = true;
  const check = (n, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + n + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
  check('the header is slim', (await p.evaluate(() => document.querySelector('.topbar').getBoundingClientRect().height)) < 70);
  await p.click('#btn-settings');
  await p.waitForTimeout(400);
  check('four looks are listed', (await p.$$('#callbar-picks .cb-pick')).length === 4);
  check('each shows a live copy of the bar', (await p.$$('#callbar-picks .cb-demo .call-strip')).length === 4);
  check('Classic is picked at first', await p.evaluate(() => document.querySelector('#callbar-picks .cb-pick.on').dataset.id === 'classic' && !document.body.dataset.callbar));
  for (const id of ['slim', 'line', 'ticket']) {
    await p.click('#callbar-picks .cb-pick[data-id="' + id + '"]');
    check(id + ' sets the look', await p.evaluate((i) => document.body.dataset.callbar === i && localStorage.getItem('aether.callBar') === i, id));
  }
  await p.reload();
  await p.waitForTimeout(2500);
  check('the pick survives a reload', await p.evaluate(() => document.body.dataset.callbar === 'ticket'));
  await p.click('#btn-settings');
  await p.waitForTimeout(300);
  await p.click('#callbar-picks .cb-pick[data-id="classic"]');
  check('Classic takes the look off', await p.evaluate(() => !document.body.dataset.callbar));
  check('no page errors', errs.length === 0, errs);
  await b.close();
  console.log(ok ? 'CALLBAR OK' : 'CALLBAR FAILED');
  process.exit(ok ? 0 : 1);
})();
