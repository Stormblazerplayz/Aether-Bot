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
  check('five looks are listed', (await p.$$('#callbar-picks .cb-pick')).length === 5);
  check('four show a copy of the bar and the halo shows a drawing', (await p.$$('#callbar-picks .cb-demo .call-strip')).length === 4 && (await p.$$('#callbar-picks .cb-halo-demo')).length === 1);
  check('Scribble halo is picked at first', await p.evaluate(() => document.querySelector('#callbar-picks .cb-pick.on').dataset.id === 'halo' && document.body.dataset.callbar === 'halo'));
  for (const id of ['slim', 'line', 'ticket']) {
    await p.click('#callbar-picks .cb-pick[data-id="' + id + '"]');
    check(id + ' sets the look', await p.evaluate((i) => document.body.dataset.callbar === i && localStorage.getItem('aether.callBar') === i, id));
  }
  await p.waitForTimeout(800);
  await p.reload();
  await p.waitForTimeout(2500);
  check('the pick survives a reload', await p.evaluate(() => document.body.dataset.callbar === 'ticket'), await p.evaluate(() => [document.body.dataset.callbar, localStorage.getItem('aether.callBar')]));
  await p.click('#btn-settings');
  await p.waitForTimeout(300);
  await p.click('#callbar-picks .cb-pick[data-id="classic"]');
  check('Classic sets the classic look', await p.evaluate(() => document.body.dataset.callbar === 'classic'));
  await p.keyboard.press('Escape');
  await p.evaluate(() => localStorage.setItem('aether.callBar', 'halo'));
  await p.reload(); await p.waitForTimeout(2500);
  await p.click('#btn-call'); await p.waitForTimeout(1500);
  check('a call shows the halo and hides the strip', await p.evaluate(() => getComputedStyle(document.querySelector('#call-halo')).display !== 'none' && getComputedStyle(document.querySelector('#call-strip')).display === 'none'));
  const px = await p.evaluate(() => { const c = document.querySelector('#halo-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n; });
  check('the halo is drawn (not blank)', px > 3000, px);
  await p.evaluate(() => { document.querySelector('#call-aether').textContent = 'Sure, I can do that now.'; });
  await p.waitForTimeout(1300);
  check('her words show under the halo', await p.evaluate(() => document.querySelector('#halo-text').textContent.includes('Sure, I can')));
  await p.click('#halo-end'); await p.waitForTimeout(600);
  check('the end button ends the call', await p.evaluate(() => !document.body.classList.contains('in-call')));
  check('no page errors', errs.length === 0, errs);
  await b.close();
  console.log(ok ? 'CALLBAR OK' : 'CALLBAR FAILED');
  process.exit(ok ? 0 : 1);
})();
