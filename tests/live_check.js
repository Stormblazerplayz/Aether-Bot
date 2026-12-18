// Page check: the preview answers with a real Claude model (the artifact "sample" call) and falls back to scripted replies.
// The real call is replaced here by a stand-in that streams a known answer. Usage: NODE_PATH=$(npm root -g) node tests/live_check.js
const { chromium } = require('playwright');
const path = require('path');
let failed = 0, total = 0;
const check = (name, ok, extra) => { total++; if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(extra))); };
const FILE = 'file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html');

async function run(mode, body) {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.addInitScript((m) => {
    localStorage.setItem('aether.welcome.hidden', '1');
    window.__calls = [];
    if (m === 'none') return;                                   // no sample capability at all
    const fake = async (input, opts) => {
      window.__calls.push({ input, tier: opts && opts.modelTier });
      if (m === 'fail') throw { code: 'rate_limited', message: 'slow down' };
      const parts = ['Real ', 'Claude ', 'says: ', 'I am the live model.'];
      let whole = '';
      for (const part of parts) { whole += part; if (opts && opts.onText) opts.onText({ text: whole, delta: part }); await new Promise((r) => setTimeout(r, 40)); }
      return { text: whole, truncated: false };
    };
    window.claude = { use: async (n) => (n === 'sample' ? fake : null) };
  }, mode);
  await p.goto(FILE);
  await p.waitForTimeout(1800);
  const first = await p.evaluate(() => { const t = document.querySelector('.msg.assistant') && document.querySelector('.msg.assistant').innerText; const n = window.__calls.length; window.__calls.length = 0; return { t, n }; });
  if (mode === 'live') check('first run: the hello after setup comes from the model', first.n === 1 && /live model/.test(first.t || ''), first);
  await body(p);
  check(mode + ': no page errors', errs.length === 0, errs);
  await b.close();
}
const ask = async (p, t) => { await p.fill('#input', t); await p.press('#input', 'Enter'); await p.waitForTimeout(3500); };
const lastReply = (p) => p.evaluate(() => { const m = [...document.querySelectorAll('.msg.assistant .md, .msg.assistant')]; return m.length ? m[m.length - 1].innerText : ''; });

(async () => {
  await run('live', async (p) => {
    await ask(p, 'what is the capital of France?');
    const text = await lastReply(p);
    const calls = await p.evaluate(() => window.__calls);
    check('live: the reply is the real model answer', /I am the live model/.test(text), text);
    check('live: one call was made, on the default tier (Sonnet)', calls.length === 1 && calls[0].tier === 'default', calls);
    check('live: the person message and the rules went to the model', JSON.stringify(calls[0].input).includes('capital of France') && JSON.stringify(calls[0].input).includes('You are Aether'), calls[0] && calls[0].input);
    await ask(p, 'and what about Spain?');
    const calls2 = await p.evaluate(() => window.__calls);
    check('live: the second call carries the earlier turns', calls2.length === 2 && calls2[1].input.length >= 3 && calls2[1].input[calls2[1].input.length - 1].role === 'user', calls2[1] && calls2[1].input.length);
  });
  await run('live', async (p) => {
    // the hello after onboarding comes from the model too
    const out = await p.evaluate(async () => {
      const h = { 'X-Aether-Token': 'preview', 'content-type': 'application/json' };
      await fetch('/api/chat/clear', { method: 'POST', headers: h, body: '{}' });
      const chat = await (await fetch('/api/chat', { headers: h })).json();
      const r = await fetch('/api/chats/' + chat.id + '/hello', { method: 'POST', headers: h, body: JSON.stringify({ live: true }) });
      const after = await r.json();
      return { text: after.messages[0] && after.messages[0].text, calls: window.__calls.length, input: JSON.stringify(window.__calls[0] && window.__calls[0].input) };
    });
    check('hello: written by the model, not the template', /I am the live model/.test(out.text) && !/What do you need\?/.test(out.text), out.text);
    check('hello: the model was told to write a fresh first message', out.calls === 1 && /first message/.test(out.input), out);
  });
  await run('live', async (p) => {
    // the voice call is answered by the model too
    await p.evaluate(() => document.querySelector('#btn-call').click());
    await p.waitForTimeout(800);
    await p.evaluate(() => window.AetherPreview.sim.sayQueue.push('what is two plus two'));
    await p.waitForTimeout(4500);
    const calls = await p.evaluate(() => window.__calls);
    const cap = await p.evaluate(() => document.querySelector('#call-aether').textContent);
    check('voice: the call asked the model, on the quick tier', calls.length === 1 && calls[0].tier === 'quick', calls.map((c) => c.tier));
    check('voice: the strip shows the model words', /live model/.test(cap), cap);
    check('voice: the call rules mention mute only on request', /ONLY when they ask/.test(JSON.stringify(calls[0] && calls[0].input)));
  });
  await run('fail', async (p) => {
    await ask(p, 'tell me a story');
    const text = await lastReply(p);
    check('fail: a failed call falls back to the scripted story', /fox/.test(text), text);
  });
  await run('none', async (p) => {
    await ask(p, 'tell me a story');
    check('none: with no sample capability the scripted story shows', /fox/.test(await lastReply(p)));
  });
  console.log(failed ? 'LIVE CHECK FAILED (' + failed + ' of ' + total + ')' : 'LIVE CHECK OK (' + total + ' checks)');
  process.exit(failed ? 1 : 0);
})();
