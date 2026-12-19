// Page check: Aether mutes the mic on a call only when the person asks; Unmute undoes it; water sounds follow speaking.
// Runs on the whole-app preview (preview/aether-preview.html). Usage: NODE_PATH=$(npm root -g) node tests/mute_check.js
const { chromium } = require('playwright');
const path = require('path');
let failed = 0, total = 0;
const check = (name, ok, extra) => { total++; if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(extra))); };
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  // Headless Chrome never finishes speaking, so give the page a pretend voice that finishes after a moment.
  await p.addInitScript(() => { localStorage.setItem('aether.callBar', 'classic');
    try { localStorage.setItem('aether.welcome.hidden', '1'); localStorage.setItem('aether.welcomed', '1'); } catch (e) { /* none */ }
    window.SpeechSynthesisUtterance = function (t) { this.text = t; };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { setTimeout(() => u.onend && u.onend(), 700); }, cancel() {}, getVoices() { return []; }, addEventListener() {}, removeEventListener() {} } });
  });
  await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.waitForTimeout(1200);
  const say = async (words) => { await p.evaluate((w) => window.AetherPreview.sim.sayQueue.push(w), words); };
  await p.evaluate(() => document.querySelector('#btn-call').click());
  await p.waitForTimeout(800);
  check('call started', await p.isVisible('#call-strip'));
  check('Unmute hidden at first', !(await p.isVisible('#cs-unmute')));
  // a mute Aether chooses by itself (words do not ask for it) is ignored
  await say('quiet please, sneaky');
  await p.waitForTimeout(5000);
  check('not muted when the person did not ask', !(await p.isVisible('#cs-unmute')) && !(await p.evaluate(() => document.querySelector('#call-strip').classList.contains('muted'))));
  await p.waitForFunction(() => !document.querySelector('#call-strip').classList.contains('speaking'), null, { timeout: 20000 }).catch(() => {});
  await p.waitForTimeout(1500);
  await say('mute my mic');
  await p.waitForFunction(() => !document.querySelector('#cs-unmute').hidden, null, { timeout: 12000 }).catch(() => {});
  check('muted when asked: Unmute button shows', await p.isVisible('#cs-unmute'));
  check('strip is marked muted', await p.evaluate(() => document.querySelector('#call-strip').classList.contains('muted')));
  await p.waitForTimeout(3500);
  check('sub line says mic muted (or a caption shows)', await p.evaluate(() => document.querySelector('#cs-sub').textContent.length > 0));
  const starts = await p.evaluate(() => { window.AetherPreview.sim.hear.id = 0; return 0; });
  await p.waitForTimeout(3000);
  const newRecordings = await p.evaluate(() => window.AetherPreview.sim.hear.id);
  check('no new recording starts while muted', newRecordings === 0, newRecordings);
  await p.screenshot({ path: '/tmp/pv_muted.png', clip: { x: 0, y: 0, width: 1280, height: 120 } });
  const hit = await p.evaluate(() => { const r = document.querySelector('#cs-unmute').getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e && (e.id || e.className); });
  check('the Unmute button is on top (not covered)', hit === 'cs-unmute', hit);
  await p.click('#cs-unmute', { timeout: 5000 }).catch(() => {});
  await p.waitForTimeout(400);
  check('Unmute brings the mic back', !(await p.isVisible('#cs-unmute')));
  // water sounds
  await p.evaluate(() => { window.AetherSfxLog.length = 0; });
  await say('tell me a story');
  await p.waitForTimeout(6000);
  const log = await p.evaluate(() => window.AetherSfxLog.slice().concat(['|', document.querySelector('#cs-sub').textContent, JSON.stringify(window.AetherPreview.sim.hear), String(window.AetherPreview.sim.sayQueue.length)]));
  check('water sounds played while Aether spoke', log.some((n) => /^bubble|^ripple/.test(n)), log);
  await p.evaluate(() => document.querySelector('#call-pill').click());
  await p.waitForTimeout(500);
  await p.evaluate(() => { window.AetherSfxLog.length = 0; });
  await p.waitForTimeout(1500);
  check('no water after the call', !(await p.evaluate(() => window.AetherSfxLog.some((n) => /^bubble|^ripple/.test(n)))));
  check('no page errors', errs.length === 0, errs);
  await b.close();
  console.log(failed ? 'MUTE CHECK FAILED (' + failed + ' of ' + total + ')' : 'MUTE CHECK OK (' + total + ' checks)');
  process.exit(failed ? 1 : 0);
})();
