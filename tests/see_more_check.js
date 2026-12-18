// Checks that long messages you sent fold with a fade and a See more / See less button, in every look.
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/see_more_check.js [--shots folder]
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const shots = process.argv.indexOf('--shots') > -1 ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
let ok = true;
const check = (n, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + n + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
const LONG = Array.from({ length: 30 }, (_, i) => 'Line ' + (i + 1) + ' of a long pasted transcript that someone sent').join('\n');
(async () => {
  const b = await chromium.launch();
  for (const theme of ['aurora', 'inkwell', 'notebook', 'chalk', 'crayon', 'blueprint']) {
    const c = await b.newContext({ viewport: { width: 1100, height: 760 } });
    await c.addInitScript(([t]) => { localStorage.setItem('aether.welcome.hidden', '1'); localStorage.setItem('aether.look', JSON.stringify({ theme: t, orb: 'auto', hd: null, shiver: true, wob: 3 })); }, [theme]);
    const p = await c.newPage();
    const errs = [];
    p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
    await p.waitForTimeout(2200);
    await p.fill('#input', 'short one');
    await p.press('#input', 'Enter');
    await p.waitForTimeout(1500);
    await p.evaluate((t) => { document.getElementById('input').value = t; document.getElementById('input').dispatchEvent(new Event('input')); }, LONG);
    await p.press('#input', 'Enter');
    await p.waitForTimeout(2500);
    const n = await p.$$eval('.see-more', (e) => e.length);
    check(theme + ': exactly one See more button (short message has none)', n === 1, n);
    const h1 = await p.$eval('.msg.user:has(.see-more) .bubble.folded', (e) => e.clientHeight).catch(() => -1);
    check(theme + ': the long message is folded', h1 > 100 && h1 < 330, h1);
    check(theme + ': button says See more', (await p.textContent('.see-more')) === 'See more');
    if (shots) await p.screenshot({ path: path.join(shots, 'seemore-' + theme + '.png') });
    await p.click('.see-more');
    await p.waitForTimeout(250);
    const h2 = await p.$eval('.msg.user:has(.see-more) .bubble', (e) => e.clientHeight);
    check(theme + ': See more opens the whole message', h2 > h1 + 200 && (await p.textContent('.see-more')) === 'See less', [h1, h2]);
    await p.click('.see-more');
    await p.waitForTimeout(250);
    const h3 = await p.$eval('.msg.user:has(.see-more) .bubble.folded', (e) => e.clientHeight).catch(() => -1);
    check(theme + ': See less folds it back', Math.abs(h3 - h1) <= 8, [h1, h3]);
    check(theme + ': no page errors', errs.length === 0, errs);
    await c.close();
  }
  await b.close();
  process.exit(ok ? 0 : 1);
})();
