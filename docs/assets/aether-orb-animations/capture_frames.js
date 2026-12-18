const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1100, height: 700 }, deviceScaleFactor: 5 });
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + require('path').resolve(__dirname, '../../../preview/aether-preview.html') + '');
  await p.evaluate(() => localStorage.setItem('aether.welcome.hidden', '1')); await p.reload(); await p.waitForTimeout(2500);
  const box = await p.locator('#pulse').boundingBox();
  const clip = { x: box.x - 14, y: box.y - 14, width: 80, height: 76 };
  const states = ['rest', 'typing', 'thinking', 'replying', 'working', 'error', 'afk', 'vibing'];
  fs.mkdirSync('/tmp/frames', { recursive: true });
  const meta = {};
  for (const st of states) {
    await p.evaluate((s) => window.AetherOrb.force(s), st);
    if (st === 'replying') await p.evaluate(() => { window.__rep = setInterval(() => window.AetherOrb.pulse(), 260); });
    if (st === 'vibing') await p.evaluate(() => { window.__vib = setInterval(() => window.AetherOrb.setLevel(0.3 + 0.7 * Math.abs(Math.sin(performance.now() / 260))), 40); });
    await p.waitForTimeout(1200);
    const times = []; const t0 = Date.now(); let n = 0;
    while (Date.now() - t0 < 3600) { const t = Date.now(); await p.screenshot({ path: `/tmp/frames/${st}-${String(n).padStart(3, '0')}.png`, clip }); times.push(Date.now() - t); n++; }
    meta[st] = { n, avg: times.reduce((a, c) => a + c, 0) / n };
    if (st === 'replying') await p.evaluate(() => clearInterval(window.__rep));
    if (st === 'vibing') await p.evaluate(() => { clearInterval(window.__vib); window.AetherOrb.setLevel(0); });
  }
  console.log(JSON.stringify(meta), errs); await b.close();
})();
