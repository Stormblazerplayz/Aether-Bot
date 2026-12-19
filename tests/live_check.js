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
  await p.addInitScript((m) => { localStorage.setItem('aether.callBar', 'classic');
    localStorage.setItem('aether.welcome.hidden', '1');
    window.__calls = [];
    if (m === 'none') return;                                   // no sample capability at all
    const fake = async (input, opts) => {
      window.__calls.push({ input, tier: opts && opts.modelTier });
      if (m === 'fail') throw { code: 'rate_limited', message: 'slow down' };
      const last = input[input.length - 1].content;
      window.__lastTools = (opts.tools || []).map((t) => t.name); window.__toolObjs = opts.tools;
      if (/organize/.test(last)) {                               // act like a model that uses its tools
        const tool = (n) => opts.tools.find((t) => t.name === n);
        const DOCS = 'C:\\Users\\Me\\Documents';
        const listing = await tool('list_files').execute({ path: DOCS });
        await tool('make_folder').execute({ path: DOCS + '\\Pictures' });
        let moved = 0;
        for (const it of listing.items) if (/\.(jpg|png)$/i.test(it.name)) { const r = await tool('move_file').execute({ from: DOCS + '\\' + it.name, to: DOCS + '\\Pictures' }); if (r.ok) moved++; }
        const after = await tool('list_files').execute({ path: DOCS + '\\Pictures' });
        const text = 'Moved ' + moved + ' pictures into Documents\\Pictures (' + after.items.length + ' there now).';
        if (opts.onText) opts.onText({ text, delta: text });
        return { text, truncated: false };
      }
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
    // the model is given the app state, real tools, and a no-talking-down tone
    await ask(p, 'What is the usage?');
    const c = await p.evaluate(() => window.__calls[0].input[0].content);
    check('state: usage numbers with reset times are in what the model sees', /5-hour limit 41% used, resets/.test(c) && /7-day limit 63% used, resets/.test(c), c.slice(0, 600));
    check('state: model, tools, threads, notes, sounds and windows are listed', /Model in use: Sonnet 5.5/.test(c) && /Tools you have \(exactly the ones you can call\): [a-z_, ]*web_search/.test(c) && /Threads \(background work\)/.test(c) && /Notes \(2\)/.test(c) && /Sound library: 10[0-9] sounds/.test(c) && /Open windows:/.test(c), c.slice(0, 1200));
    check('tone: never talk down, no preview talk', /never talk down/.test(c) && /Never talk about "previews"/.test(c) && !/12 year old/.test(c) && !/simple enough/.test(c));
    check('tools: the model got the real tool set', JSON.stringify(await p.evaluate(() => window.__lastTools)) === JSON.stringify(['list_files', 'make_folder', 'move_file', 'read_file', 'pc_action', 'threads', 'notes', 'search_sounds', 'notify', 'web_search', 'read_page', 'calculator', 'whats_new', 'get_time', 'todo', 'write_file', 'run_command']));
    // the About-you answers and the custom instructions reach the model
    await p.evaluate(async () => { const h = { 'X-Aether-Token': 'preview', 'content-type': 'application/json' }; await fetch('/api/settings', { method: 'POST', headers: h, body: JSON.stringify({ systemPrompt: 'Answer like a senior engineer. No emojis.', profile: { name: 'Storm', use: 'building games and apps', style: 'short' } }) }); });
    await ask(p, 'status?');
    const c2 = await p.evaluate(() => window.__calls[window.__calls.length - 1].input[0].content);
    check('about-you: name, use and style are in the state', /name Storm/.test(c2) && /building games and apps/.test(c2) && /style they picked: short/.test(c2), c2.slice(-500));
    check('custom instructions: passed on to the model', /THEIR OWN INSTRUCTIONS \(follow them\): Answer like a senior engineer/.test(c2));
  });
  await run('live', async (p) => {
    // "organize my Documents folder": the model really uses the tools and the pretend PC changes
    await ask(p, 'organize my Documents folder');
    const text = await lastReply(p);
    const fs = await p.evaluate(() => { const sim = window.AetherPreview.sim; const d = sim.fs['c:\\users\\me\\documents'].map((x) => x.name), pic = sim.fs['c:\\users\\me\\documents\\pictures'].map((x) => x.name); return { d, pic }; });
    check('organize: the reply reports what was done', /Moved 4 pictures/.test(text), text);
    check('organize: the files really moved in the pretend PC', fs.pic.length === 4 && !fs.d.some((n) => /\.(jpg|png)$/i.test(n)) && fs.d.includes('Pictures'), fs);
    const notes = await p.evaluate(() => [...document.querySelectorAll('.msg.note')].map((n) => n.innerText));
    check('organize: the chat shows which tools were used', notes.some((t) => /Aether used make folder, move file x4/.test(t)), notes);
    // the next turn still carries what the tools returned (so the model trusts its own findings)
    await ask(p, 'ok ty');
    const hist = await p.evaluate(() => JSON.stringify(window.__calls[window.__calls.length - 1].input));
    check('memory: the next turn still holds the tool calls and results', /Tool calls I made before this reply/.test(hist) && /list_files/.test(hist) && /move_file/.test(hist) && /report_final_v2\.docx/.test(hist), hist.slice(0, 400));
    // pretend PC: work folder exists, sound search gives a total and pages
    const extra = await p.evaluate(async () => {
      const sim = window.AetherPreview.sim;
      const T = (n) => window.__toolObjs.find((t) => t.name === n);
      const nt = await T('notify').execute({ title: 'Done', text: 'Your thread finished.' }), nt2 = await T('notify').execute({ text: 'again' });
      const a = await T('search_sounds').execute({ query: 'brawl', limit: 40 }), b = await T('search_sounds').execute({ query: 'brawl', limit: 40, offset: 40 });
      const w = await T('write_file').execute({ path: 'C:\\Aether\\work\\hi.txt', text: 'hello' });
      const calc = await T('calculator').execute({ expression: '(2+3)*4' });
      const rd = await T('read_file').execute({ path: 'C:\\Aether\\work\\hi.txt' }), rel = await T('read_file').execute({ path: 'hi.txt' });
      const ws = await T('web_search').execute({ query: 'weather' });
      const pc = []; for (const [a, n, g] of [['open', 'notepad'], ['resize', 'notepad', 'left'], ['minimize', 'notepad'], ['close', 'notepad'], ['list']]) pc.push(JSON.stringify(await T('pc_action').execute({ action: a, name: n, arg: g })));
      const th = await T('threads').execute({ goal: 'Check the news every morning' });
      return { nt: nt.ok === true && !!document.querySelector('.win-toast') && /Done: Your thread finished/.test(document.querySelector('.win-toast').textContent), nt2: !!nt2.error, rd: rd.text, rel: rel.text, ws: ws.error || ws.summary, pc, th: th.ok === true && sim.board.threads.some((t) => /news every morning/.test(t.title)), work: !!sim.fs['c:\\aether\\work'], wk: sim.workFolder, total: a.total_matches, n1: a.results.length, n2: b.results.length, more: a.more, off: b.offset, w: w.ok, calc: calc.result };
    });
    check('sounds: search gives the total and pages through it', extra.total > 40 && extra.n1 === 40 && extra.n2 > 0 && extra.more === true && extra.off === 40, extra);
    check('read_file reads back what write_file wrote (full and short path)', extra.rd === 'hello' && extra.rel === 'hello', extra);
    check('web_search says plainly when search is not offered, never fake results', /not available/.test(extra.ws), extra.ws);
    check('pc_action: open, move left, minimize, close and list all work', extra.pc.length === 5 && extra.pc.slice(0, 4).every((x) => /"ok":true/.test(x)) && /Notepad/.test(extra.pc[0]) && /left/.test(extra.pc[1]) && /Minimized/.test(extra.pc[2]) && /Closed/.test(extra.pc[3]), extra.pc);
    check('notify: shows a Windows toast, and a second one right away is refused', extra.nt === true && extra.nt2 === true, extra);
    check('threads: a background thread is started', extra.th === true, extra);
    check('write_file and calculator work', extra.w === true && extra.calc === 20, extra);
    check('work folder: C:\\Aether\\work exists in the pretend PC', extra.work && extra.wk === 'C:\\Aether\\work', extra);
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
