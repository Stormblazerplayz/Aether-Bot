// Page check: the voice call hears the viewer's real voice (the dictation capability, stood in for here), ignores Aether's own voice,
// and its timer counts one second per second. Usage: NODE_PATH=$(npm root -g) node tests/mic_check.js
const { chromium } = require('playwright');
const path = require('path');
let failed = 0, total = 0;
const check = (name, ok, extra) => { total++; if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(extra))); };
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.addInitScript(() => { localStorage.setItem('aether.callBar', 'classic');
    localStorage.setItem('aether.welcome.hidden', '1');
    window.__spoken = [];
    window.SpeechSynthesisUtterance = function (t) { this.text = t; };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend(), 2500); }, cancel() {}, getVoices() { return []; }, addEventListener() {}, removeEventListener() {} } });
    const dict = { starts: 0, stops: 0, fin: null, st: null, activation: [] };
    window.__dict = dict;
    window.claude = { use: async (n) => (n !== 'dictation' ? null : {
      start() { dict.starts++; dict.activation.push(navigator.userActivation && navigator.userActivation.isActive); if (dict.st) dict.st({ state: 'listening' }); return Promise.resolve(); },
      stop() { dict.stops++; if (dict.st) dict.st({ state: 'idle', reason: 'stopped' }); return Promise.resolve(); },
      onFinal(f) { dict.fin = f; }, onPartial() {}, onState(f) { dict.st = f; },
    }) };
  });
  await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.waitForTimeout(1500);
  await p.click('#btn-call');
  await p.waitForTimeout(300);
  const d1 = await p.evaluate(() => window.__dict);
  check('the mic starts straight from the call click, once', d1.starts === 1 && d1.activation[0] === true, d1);
  // the timer: one second per second for 10 seconds
  const t0 = Date.now();
  const readSec = () => p.evaluate(() => { const m = /(\d+):(\d\d)/.exec(document.querySelector('#cs-sub').textContent); return m ? Number(m[1]) * 60 + Number(m[2]) : -1; });
  const a = await readSec();
  await p.waitForTimeout(10000);
  const c = await readSec();
  const real = (Date.now() - t0) / 1000;
  check('timer: 10 seconds on the clock count as about 10 on the call (' + a + ' -> ' + c + ')', c - a >= 9 && c - a <= 11, { a, c, real });
  const hint = await p.evaluate(() => document.querySelector('#hint-text').textContent);
  check('the listening hint shows a small timer, not a date', /Listening to you\.\.\. 0:\d\d/.test(hint) && !/(AM|PM|day)/.test(hint), hint);
  // the viewer speaks
  await p.evaluate(() => window.__dict.fin({ text: 'what is two plus two' }));
  await p.waitForFunction(() => /Two plus two is four/.test(document.querySelector('#call-aether').textContent), null, { timeout: 8000 }).catch(() => {});
  check('what the viewer said reached Aether and Aether answered', /Two plus two/.test(await p.evaluate(() => document.querySelector('#call-aether').textContent)));
  check('Aether spoke the answer aloud', (await p.evaluate(() => window.__spoken)).some((t) => /Two plus two/.test(t)));
  // Aether's own voice coming back in is ignored while it speaks
  const before = await p.evaluate(() => window.AetherPreview.sim.sayQueue.length);
  await p.evaluate(() => window.__dict.fin({ text: 'this is the echo of aether speaking' }));
  const after = await p.evaluate(() => window.AetherPreview.sim.sayQueue.length);
  check('words heard while Aether is speaking are dropped', after === before, { before, after });
  await p.waitForTimeout(4200);
  await p.evaluate(() => window.__dict.fin({ text: 'what is two plus two again' }));
  check('after Aether stops, the viewer is heard again', (await p.evaluate(() => window.AetherPreview.sim.sayQueue.length + (document.querySelector('#call-you').textContent.length ? 1 : 0))) > 0);
  // ending the call stops the mic
  await p.evaluate(() => document.querySelector('#call-pill').click());
  await p.waitForTimeout(2200);
  check('ending the call stops the mic', (await p.evaluate(() => window.__dict.stops)) >= 1);
  check('no page errors', errs.length === 0, errs);
  await b.close();
  console.log(failed ? 'MIC CHECK FAILED (' + failed + ' of ' + total + ')' : 'MIC CHECK OK (' + total + ' checks)');
  process.exit(failed ? 1 : 0);
})();
