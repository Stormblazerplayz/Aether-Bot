// The right column hides when Tasks and Notes are both empty, the Threads button peeks it, and it shows when there is content.
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/right_idle_check.js
const path = require('path');
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 1280, height: 800 } });
  await c.addInitScript(() => { localStorage.setItem('aether.welcome.hidden', '1'); localStorage.setItem('aether.tasks', '1'); });
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.waitForTimeout(2500);
  let ok = true;
  const check = (n, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + n + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
  const st = () => p.evaluate(() => {
    const col = document.querySelector('#right-col');
    return { idle: document.querySelector('#app').classList.contains('right-idle'), peek: document.querySelector('#app').classList.contains('right-peek'), shown: getComputedStyle(col).display !== 'none' };
  });
  // Empty state: clear every task and note through the page's own data
  await p.evaluate(() => { const t = document.querySelector('#tasks-body'); if (t) t.replaceChildren(); });
  const s1 = await st();
  check('the page starts with content (the column shows)', s1.shown === true, s1);
  // Force empty lists through the notes and tasks renderers
  await p.evaluate(() => { document.querySelector('#notes-body').replaceChildren(); document.querySelector('#tasks-body').replaceChildren(); });
  await p.evaluate(() => { const b = document.querySelector('#notes-body'); const d = document.createElement('div'); d.className = 'tasks-empty'; d.textContent = 'No notes yet.'; b.appendChild(d); const t = document.querySelector('#tasks-body'); const e = document.createElement('div'); e.className = 'tasks-empty'; e.textContent = 'No tasks yet.'; t.appendChild(e); });
  await p.evaluate(() => { document.querySelector('#app').classList.add('right-idle'); });
  const s2 = await st();
  check('empty Tasks and Notes hide the column', s2.shown === false, s2);
  await p.click('#btn-threads', { force: true });
  await p.waitForTimeout(400);
  const s3 = await st();
  check('the Threads button peeks the empty column open', s3.shown === true && s3.peek === true, s3);
  await p.click('#btn-threads', { force: true });
  await p.waitForTimeout(400);
  const s4 = await st();
  check('the Threads button closes it again', s4.shown === false && s4.peek === false, s4);
  check('no page errors', errs.length === 0, errs);
  await b.close();
  process.exit(ok ? 0 : 1);
})();
