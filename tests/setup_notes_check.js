// Checks "Setting Up Your Aether": after the welcome, a screen shows while the look for notes runs, then the person reviews
// what was found (untick, edit), and "Use this" saves it as the notes of the About you profile; Skip saves nothing.
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/setup_notes_check.js [--shots folder]
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const shots = process.argv.indexOf('--shots') > -1 ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
let ok = true;
const check = (n, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + n + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
const readNotes = (p) => p.evaluate(async () => {
  const t = document.querySelector('meta[name="aether-token"]').content;
  const r = await fetch('/api/settings', { headers: { 'X-Aether-Token': t } });
  return ((await r.json()).profile || {}).notes || '';
});
async function run(choice) {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 1100, height: 760 } });
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.waitForSelector('#welcome:not([hidden])', { timeout: 8000 });
  await p.click('#welcome-skip');
  await p.waitForSelector('#setup-screen:not([hidden])', { timeout: 3000 });
  const title = await p.textContent('#setup-title');
  check(choice + ': after the welcome the screen says Setting Up Your Aether', title === 'Setting Up Your Aether', title);
  check(choice + ': the first hello waits for it', (await p.evaluate(() => document.body.innerText.includes('Hello, I am Aether'))) === false);
  if (shots) await p.screenshot({ path: path.join(shots, 'setup-running-' + choice + '.png') });
  await p.waitForSelector('#setup-review:not([hidden])', { timeout: 6000 });
  check(choice + ': it shows two notes found', (await p.$$('#setup-list li')).length === 2);
  const text = await p.inputValue('#setup-text');
  check(choice + ': the summary lines are filled in', text.includes('Keep replies short and plain.') && text.includes('Never close an app'), text);
  await p.uncheck('#setup-list li:nth-child(2) input');
  const text2 = await p.inputValue('#setup-text');
  check(choice + ': unticking a note removes its lines', !text2.includes('Never close an app') && text2.includes('Keep replies short'), text2);
  if (shots) await p.screenshot({ path: path.join(shots, 'setup-review-' + choice + '.png') });
  if (choice === 'use') {
    await p.click('#setup-use');
    await p.waitForTimeout(800);
    const notes = await readNotes(p);
    check('use: the notes are saved in the profile', notes.includes('Keep replies short') && !notes.includes('Never close'), notes);
  } else {
    await p.click('#setup-skip');
    await p.waitForTimeout(800);
    check('skip: nothing is saved', (await readNotes(p)) === '');
  }
  check(choice + ': the screen closes', !(await p.isVisible('#setup-screen')));
  check(choice + ': no page errors', errs.length === 0, errs);
  await b.close();
}
(async () => { await run('use'); await run('skip'); process.exit(ok ? 0 : 1); })();
