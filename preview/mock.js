/* Aether preview: a pretend Aether server that lives inside the page. It answers the same /api calls the real app
 * makes, keeps everything in memory, and replies from a small script (no real AI, no real PC). The real app files
 * (index.html, styles.css, lib.js, orb.js, app.js) run on top of it unchanged. Built by tools/build_preview.py. */
(function () {
  'use strict';
  const MAIN = 'main', VOICE = 'voice', LIGHTNING = '00000000000000000000000000000001';
  const PLAN = 'claude-plan:';
  const LABELS = { haiku: 'Haiku 5.5', sonnet: 'Sonnet 5.5', opus: 'Opus 5.5', fable: 'Fable 5.2' };
  const now = () => new Date().toISOString();
  let seq = 100;
  const nid = (p) => (p || 'm') + (++seq);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem('aether.preview.' + k)); localStorage.setItem('aether.preview.' + k, JSON.stringify(v)); } catch (e) { return null; } return null; };

  // ---- the pretend PC
  const sim = {
    hasKey: false,
    settings: { systemPrompt: '', profile: {}, memoryBudgetMb: 8192, morningBrief: { enabled: false, hour: 8, minute: 0 } },
    connectors: [{ id: 'c1', name: 'Coreshell', type: 'coreshell', vault: 'C:\\Users\\Me\\Documents\\Coreshell\\Vault', enabled: true, state: 'ready', serverName: 'Coreshell notes', tools: [
      { name: 'search', description: 'Find words in your notes.', readOnly: true, mode: 'allow' },
      { name: 'read', description: 'Open one note.', readOnly: true, mode: 'allow' },
      { name: 'list', description: 'List the notes in a folder.', readOnly: true, mode: 'allow' },
      { name: 'create', description: 'Make a new note. A copy is kept.', mode: 'ask' },
      { name: 'edit', description: 'Change a note. A copy is kept.', mode: 'ask' },
      { name: 'append', description: 'Add text at the end of a note.', mode: 'ask' }] }],
    tools: [['web_search', 'Web search', false, true], ['read_page', 'Read a web page', false, true], ['calculator', 'Calculator', false, true],
      ['get_time', 'Date and time', false, true], ['notes', 'Notes', false, true], ['todo', 'To-do list', false, true], ['list_files', 'List files', false, true],
      ['read_file', 'Read files', false, true], ['write_file', 'Write files', true, false], ['run_command', 'Run commands', true, false], ['threads', 'Threads', false, true]]
      .map(([name, label, risky, on]) => ({ name, label, about: label + ' for Aether.', risky, on })),
    workFolder: 'C:\\Aether\\work',
    bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: PLAN + 'claude-sonnet-5-5', builtin: 'lightning', instructions: '' }],
    chat: { id: MAIN, botId: LIGHTNING, model: PLAN + 'claude-sonnet-5-5', title: 'Aether', messages: [], helloed: false },
    voice: { id: VOICE, messages: [] },
    board: { running: true, permissions: { create: 'allow', model: 'allow', message: 'allow', delete: 'ask' }, threads: [], archived: [], pending: [] },
    windows: [{ name: 'Notes', state: 'normal', where: 'center' }, { name: 'Chrome', state: 'normal', where: 'center' }],
    uploads: {},
    update: { available: true, t0: 0 },
    notes: [{ id: 'n1', text: 'Shopping list\noat milk, batteries, a birthday card', ts: now() }, { id: 'n2', text: 'Ideas\na space-themed typing game, a tiny weather widget', ts: now() }],
    work: { active: false, status: 'idle', steps: 0, notes: [], queued: [], startedAt: 0, minutes: 0 },
    hear: { id: 0, state: 'idle', startedAt: 0, auto: false, monitor: false, text: '', say: null },
    sayQueue: [],
    level: 0,
  };
  window.AetherPreview = { sim };

  const modelList = () => {
    const out = [{ id: 'local:gguf:Qwen3-8B-Q4_K_M.gguf', label: 'Qwen3-8B-Q4_K_M.gguf', note: 'On this PC', supported: true }, { id: 'local:ollama:llama3.2:3b', label: 'llama3.2:3b', note: 'On this PC (Ollama)', supported: true }].concat(['haiku', 'sonnet', 'opus', 'fable'].map((k) => ({ id: PLAN + 'claude-' + k + '-' + (k === 'fable' ? '5-2' : '5-5'), label: LABELS[k], note: 'Your Claude plan, through Claude Code on this PC' })));
    if (sim.hasKey) for (const k of ['haiku', 'sonnet', 'opus', 'fable']) out.push({ id: 'claude-' + k + '-' + (k === 'fable' ? '5-2' : '5-5'), label: LABELS[k], note: k === 'haiku' ? 'fastest' : k === 'sonnet' ? 'balanced' : k === 'opus' ? 'most capable' : 'latest' });
    return out;
  };
  const labelOf = (id) => LABELS[(String(id).match(/(haiku|sonnet|opus|fable)/) || [])[1]] || id;

  // ---- what Aether says (a script, not a model)
    function brain(text) {
    const t = text.toLowerCase();
    if (/\[react\]|congrat|i (passed|won|got the job)|new (record|best)/.test(t)) return '[[react:laugh]] Congrats, that is great news!';
    if (/^(thanks|thank you|ok|okay|cool|nice|got it)\W*$/.test(t.trim())) return '[[react:thumbsup]][[no_reply]]';
    if (/\[quiet\]/.test(t)) return '[[react:thumbsup]][[no_reply]]';
    if (/hard|difficult|complex|prove|analy[sz]e|big task|opus/.test(t) && !/fable/.test(t)) return 'That is a tricky one, so I am switching to a bigger model for it. [[model:opus]]\n\nHere is how I would split it up:\n\n1. Write down exactly what done looks like.\n2. Build the riskiest part first.\n3. Test it with real numbers.';
    if (/quick|small talk|chat about|just chatting/.test(t)) return 'Sure, switching to the fast model for a relaxed chat. [[model:haiku]] What is on your mind?';
    if (/task|thread|every day|remind|keep working|in the background/.test(t)) {
      const title = text.replace(/^(please |can you |could you )/i, '').slice(0, 70);
      sim.board.threads.push({ id: nid('t'), title: title[0].toUpperCase() + title.slice(1), goal: text, model: PLAN + 'claude-haiku-5-5', status: 'active', steps: 1, notes: ['Started. Looking at what is needed.'], chatId: '' });
      return 'On it. I started a thread for that, and it works in the background. You can watch it in the Tasks panel on the right.\n\nIt should take about 10 minutes (1 of about 4 steps done).';
    }
    if (/notes/.test(t)) return sim.notes.length ? 'You have ' + sim.notes.length + ' notes:\n\n- ' + sim.notes.map((n) => n.text.split('\n')[0]).join('\n- ') : 'You have no notes yet.';
    if (/send me|show me a (sound|picture|file)|play a sound|send (a|the) (sound|picture|file)/.test(t)) return 'Here you go: a little chime, a picture, and a file.\n\n![chime](/api/media/0123456789abcdef0123456789abcdef.wav)\n\n![a picture](/api/uploads/fedcba9876543210fedcba9876543210)\n\n![notes.txt](/api/media/aaaaaaaaaaaaaaaabbbbbbbbbbbbbbbb.txt)';
    if (/story/.test(t)) return 'A fox ran across the frozen river at dawn, chasing a white rabbit. The rabbit dodged under a fallen log and vanished into the snow. Then the fox sat down, tired, and watched the sun climb higher.';
    if (/two plus two|2\s*\+\s*2/.test(t)) return 'Two plus two is four.';
    if (/code|script|function/.test(t)) return 'Here is a small example:\n\n```js\nfunction add(a, b) {\n  return a + b;\n}\nconsole.log(add(2, 2)); // 4\n```\n\nWant me to explain it line by line?';
    if (/sound|dashboard/.test(t)) return 'Everything I play is listed in the Sounds tab, and anything I build for you shows up in Dashboards. (In this preview those tabs are being designed.)';
    if (/^(hi|hello|hey)\b/.test(t)) return 'Hi! I am here. What do you need?';
    return 'I heard: "' + text.slice(0, 120) + '". This preview answers from a small script, so try: "open my notes", "start a task to watch my downloads", "this is a hard problem", "thanks", or "I passed my test".';
  }
  function voiceBrain(text) {
    const t = text.toLowerCase();
    if (/^\[result of your window action\]/.test(text)) return 'Done. I can see it on screen.';
    if (/open my notes|read.*notes/.test(t)) return '[[main]]\n[[emoji:think]] On it, one moment.';
    if (/open (\w+)/.test(t) && /notepad|chrome|calculator|notes/.test(t)) { const a = t.match(/open (\w+)/)[1]; return '[[pc:open ' + a + ']]\nOpening ' + a + '.'; }
    if (/close (\w+)/.test(t)) return '[[pc:close ' + t.match(/close (\w+)/)[1] + ']]\nI will ask first, in case something is unsaved.';
    if (/(minimi[sz]e) (\w+)/.test(t)) return '[[pc:minimize ' + t.match(/minimi[sz]e (\w+)/)[1] + ']]\nMinimized.';
    if (/(left|right)/.test(t) && /(\w+) (to the )?(left|right)/.test(t)) { const m = t.match(/(\w+) (?:to the |on the )?(left|right)/); return '[[pc:resize ' + m[1] + ' ' + m[2] + ']]\nDone.'; }
    if (/screen|look at/.test(t)) return '[[pc:look]]\nLet me look.';
    if (/\bmute\b/.test(t)) return '[[mute_mic]] Okay, your mic is muted. Press Unmute when you want me to hear you again.';
    if (/quiet please|sneaky/.test(t)) return '[[mute_mic]] I muted you.';
    if (/bye|hang up|that is all/.test(t)) return 'Bye for now! [[end_call]]';
    if (/story/.test(t)) return '[[emoji:laugh]] ' + brain('story') + ' The fox laughed so hard that the whole forest woke up. By noon every animal had heard the story and told it again. And that is how the legend of the quickest rabbit began.';
    if (/two plus two/.test(t)) return '[[emoji:smile]] Two plus two is four.';
    if (/search|weather|news/.test(t)) return 'Let me check. (The preview has no live web search.) It looks mild and dry today.';
    return '[[emoji:smile]] I am here. You can ask me to open apps, look at your screen, or tell a story.';
  }

  // ---- pretend windows
  function pcRun(action, name, arg) {
    const find = () => sim.windows.find((w) => w.name.toLowerCase().startsWith(String(name || '').toLowerCase()));
    const cap = (s) => String(s || '').replace(/^./, (c) => c.toUpperCase());
    if (action === 'list') return { ok: true, text: 'Open windows: ' + sim.windows.map((w) => w.name + (w.state === 'min' ? ' (minimized)' : '')).join(', ') + '.' };
    if (action === 'open') { let w = find(); if (!w) { w = { name: cap(name), state: 'normal', where: 'center' }; sim.windows.push(w); } w.state = 'normal'; refreshPanel(); return { ok: true, text: 'Opened ' + w.name + '.' }; }
    const w = find();
    if (action === 'look') return { ok: true, text: 'Took a picture of the main screen (1280 by 720).', id: 'shot' + nid(''), name: 'screen.jpg', mediaType: 'image/svg+xml', fake: true };
    if (!w) return { ok: false, text: 'There is no window called ' + name + '.' };
    if (action === 'close') { sim.windows.splice(sim.windows.indexOf(w), 1); refreshPanel(); return { ok: true, text: 'Closed ' + w.name + '.' }; }
    if (action === 'minimize') { w.state = 'min'; refreshPanel(); return { ok: true, text: 'Minimized ' + w.name + '.' }; }
    if (action === 'resize') { w.state = 'normal'; w.where = arg || 'center'; refreshPanel(); return { ok: true, text: 'Moved ' + w.name + ' to the ' + w.where + '.' }; }
    return { ok: false, text: 'That window action is not known.' };
  }
  function screenSvg() {
    const win = sim.windows.filter((w) => w.state !== 'min').map((w, i) => {
      const half = w.where === 'left' ? [0, 0, 640] : w.where === 'right' ? [640, 0, 640] : [140 + i * 60, 90 + i * 40, 760];
      return '<g><rect x="' + half[0] + '" y="' + half[1] + '" width="' + half[2] + '" height="' + (w.where === 'center' ? 460 : 680) + '" rx="10" fill="#1b2a38" stroke="#39e5c4"/><rect x="' + half[0] + '" y="' + half[1] + '" width="' + half[2] + '" height="34" rx="10" fill="#25405a"/><text x="' + (half[0] + 16) + '" y="' + (half[1] + 23) + '" fill="#eaf7f3" font-family="sans-serif" font-size="16">' + w.name + '</text></g>';
    }).join('');
    return '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#0d2230"/>' + win + '<rect y="684" width="1280" height="36" fill="#09151f"/><text x="20" y="708" fill="#7d9a97" font-family="sans-serif" font-size="14">Simulated desktop (preview)</text></svg>';
  }

  // ---- the routes
  const json = (value, code) => new Response(JSON.stringify(value), { status: code || 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const err = (msg, code, kind) => json({ error: msg, code: kind }, code || 400);
  function stream(events, gap) {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      async start(controller) {
        try {
          for (const e of events()) { await sleep(e.wait || 0); controller.enqueue(enc.encode(JSON.stringify(e.ev) + '\n')); }
        } finally { controller.close(); }
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  }
  // The reply text goes out in small pieces like a real model: a few characters at a time, with pauses between bursts.
  function pieces(text) {
    const out = [];
    let i = 0;
    while (i < text.length) { const n = 3 + Math.floor(Math.random() * 6); out.push(text.slice(i, i + n)); i += n; }
    return out;
  }
  function parseDirectives(text) {
    const names = ['smile', 'think', 'laugh', 'wow', 'sad', 'thumbsup', 'sleepy'];
    let reaction = '', silent = false, model = '';
    const clean = text.replace(/\[\[\s*([a-z_]+)\s*(?::\s*([a-z]+))?\s*\]\]/gi, (all, k, v) => {
      k = k.toLowerCase(); v = (v || '').toLowerCase();
      if (k === 'no_reply' || k === 'noreply') { silent = true; return ''; }
      if (k === 'react' && names.includes(v)) { reaction = v; return ''; }
      if (k === 'model' && LABELS[v]) { model = v; return ''; }
      return all;
    }).trim();
    return { text: clean, reaction, silent: silent || (!clean && !!reaction), model };
  }

  // A short pretend chime (a WAV made here), for the "send me a sound" example.
  function pretendWav() {
    const sr = 22050, n = Math.floor(sr * 0.5), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) { const t = i / sr; v.setInt16(44 + i * 2, Math.sin(2 * Math.PI * (660 + 330 * t) * t) * Math.exp(-t * 6) * 9000, true); }
    return buf;
  }
  async function route(path, method, data) {
    const chat = () => JSON.parse(JSON.stringify(sim.chat));
    if (path === '/api/state') return json({ version: 'preview', hasKey: sim.hasKey, keyError: null, colors: ['aqua', 'blue', 'green', 'violet', 'amber', 'rose'], models: modelList(), bots: sim.bots });
    if (path === '/api/chat' || path === '/api/chats/' + MAIN) return json(chat());
    if (path === '/api/chat/clear') { sim.chat.messages = []; sim.chat.helloed = false; return json(chat()); }
    if (path === '/api/chats/' + MAIN + '/update') { if (data.model) sim.chat.model = data.model; if (data.title) sim.chat.title = data.title; return json(chat()); }
    if (path === '/api/chats/' + MAIN + '/stop') return json({ ok: true });
    if (path === '/api/chats/' + MAIN + '/hello') {
      if (sim.chat.messages.length) return err('This chat already has messages.', 409, 'has_messages');
      const p = sim.settings.profile || {};
      sim.chat.messages.push({ id: nid(), role: 'assistant', text: 'Hi' + (p.name ? ' ' + p.name : '') + ', I am Aether. ' + (p.use ? 'You want help with ' + String(p.use).toLowerCase().replace(/[.!]+$/, '') + ', so let us start there. ' : '') + 'What do you need?', ts: now() });
      sim.chat.helloed = true;
      return json(chat());
    }
    if (path === '/api/chats/' + MAIN + '/note') { const m = { id: nid('n'), role: 'user', note: true, text: String(data.text || '').slice(0, 200), attachments: [], ts: now() }; sim.chat.messages.push(m); return json(m); }
    if (path === '/api/chats/' + MAIN + '/voice') return json({ id: VOICE, created: !sim.voice.made && (sim.voice.made = true) });
    if (path === '/api/chats/' + VOICE + '/messages') {
      const answer = voiceBrain(data.text || '');
      const bits = pieces(answer);
      return stream(() => [{ ev: { t: 'start', assistantId: nid('v') } }].concat(bits.map((b) => ({ ev: { t: 'delta', text: b }, wait: 25 })), [{ ev: { t: 'done' } }]));
    }
    if (path === '/api/chats/' + MAIN + '/messages') {
      const text = String(data.text || '');
      const userMsg = { id: nid('u'), role: 'user', text, attachments: data.attachments || [], ts: now() };
      sim.chat.messages.push(userMsg);
      const raw = brain(text);
      const found = parseDirectives(raw);
      const bits = pieces(raw);
      const aid = nid('a');
      return stream(() => {
        const evs = [{ ev: { t: 'start', assistantId: aid }, wait: 500 }].concat(bits.map((b, k) => ({ ev: { t: 'delta', text: b }, wait: (k % 9 === 8 ? 220 : 28) })));
        const done = { t: 'done', usage: { input: 120, output: Math.ceil(raw.length / 4) } };
        if (found.reaction) { userMsg.reaction = found.reaction; done.reaction = found.reaction; }
        if (found.silent) done.silent = true; else sim.chat.messages.push({ id: aid, role: 'assistant', text: found.text, ts: now(), usage: done.usage });
        if (found.model && /(haiku|sonnet|opus|fable)/.test(sim.chat.model)) {
          const id = (sim.chat.model.startsWith(PLAN) ? PLAN : '') + 'claude-' + found.model + '-' + (found.model === 'fable' ? '5-2' : '5-5');
          if (id !== sim.chat.model) { sim.chat.model = id; done.model = id; sim.chat.messages.push({ id: nid('n'), role: 'user', note: true, text: 'Aether switched to ' + LABELS[found.model], ts: now() }); }
        }
        evs.push({ ev: done, wait: 60 });
        return evs;
      });
    }
    if (path.startsWith('/api/chats/')) { const id = path.slice(11); if (id.indexOf('/') < 0) { const t = sim.board.threads.find((x) => x.chatId === id); return json({ id, messages: [{ role: 'assistant', text: 'Step 1: ' + (t ? t.notes[0] : 'started.') }] }); } }
    if (path === '/api/pc') {
      const r = pcRun(data.action, data.name, data.arg);
      if (r.fake) sim.uploads[r.id] = true;
      return json(r);
    }
    if (path.startsWith('/api/uploads/')) return new Response(screenSvg(), { headers: { 'content-type': 'image/svg+xml' } });
    if (path === '/api/uploads') { const id = nid('up'); sim.uploads[id] = true; return json({ id, name: data.name, mediaType: 'image/png' }); }
    if (path === '/api/hear/start') {
      const h = sim.hear;
      h.id += 1; h.state = 'recording'; h.startedAt = Date.now(); h.auto = !!data.auto; h.monitor = !!data.monitor; h.text = ''; h.source = data.source || 'mic';
      return json({ id: h.id, state: 'recording', seconds: 0, level: 0, monitor: h.monitor });
    }
    if (path === '/api/hear/cancel' || path === '/api/hear/stop') {
      const h = sim.hear;
      if (path === '/api/hear/stop' && h.state === 'recording' && !h.monitor) { h.state = 'done'; h.text = sim.sayQueue.shift() || ''; return json({ id: h.id, state: 'transcribing', seconds: 1 }); }
      h.state = 'idle'; return json({ id: h.id, state: 'idle', seconds: 0 });
    }
    if (path === '/api/hear') {
      const h = sim.hear, secs = (Date.now() - h.startedAt) / 1000;
      if (h.state === 'recording') {
        if (!h.monitor && sim.sayQueue.length) { h.state = 'done'; h.text = sim.sayQueue.shift(); return json({ id: h.id, state: 'done', text: h.text, seconds: Math.max(1, secs) }); }
        return json({ id: h.id, state: 'recording', seconds: secs, level: h.monitor ? sim.level : (sim.sayQueue.length ? 0.4 : 0.02 + Math.random() * 0.03), monitor: h.monitor });
      }
      if (h.state === 'done') return json({ id: h.id, state: 'done', text: h.text, seconds: 1 });
      return json({ id: h.id, state: 'idle', seconds: 0 });
    }
    if (path === '/api/audio-level') return json({ active: false, level: 0 });
    if (path === '/api/notes' && method === 'GET') return json({ notes: sim.notes });
    if (path === '/api/notes') { const n = { id: nid('n'), text: String(data.text || ''), ts: now() }; sim.notes.unshift(n); return json(n); }
    if (/^\/api\/notes\/[^/]+\/update$/.test(path)) { const n = sim.notes.find((x) => x.id === path.split('/')[3]); if (n) { n.text = String(data.text || ''); n.ts = now(); } return json(n || {}); }
    if (/^\/api\/notes\/[^/]+\/delete$/.test(path)) { sim.notes = sim.notes.filter((x) => x.id !== path.split('/')[3]); return json({ ok: true }); }
    if (path === '/api/prefs') return json(method === 'POST' ? { ok: true } : {});
    if (path === '/api/limits' || path === '/api/limits/refresh') {
      const t = Math.floor(Date.now() / 1000);
      return json({ cli: true, known: true, probing: false, age_s: 30, five_hour: { known: true, percent: 41, resets_at: t + 2 * 3600 + 600 }, seven_day: { known: true, percent: 63, resets_at: t + 3 * 86400 } });
    }
    if (path === '/api/update/apply') { sim.update.t0 = Date.now(); return json({ ok: true }); }
    if (path === '/api/update/ready') return json({ ok: true });
    if (path === '/api/update') {
      const u = sim.update, steps = ['checking', 'saving', 'swapping', 'starting', 'switching'];
      if (u.t0) {
        const i = Math.floor((Date.now() - u.t0) / 1100);
        if (i >= steps.length) { u.t0 = 0; u.available = false; return json({ available: false, phase: 'closing' }); }
        return json({ available: true, phase: steps[i] });
      }
      return json({ available: u.available, phase: 'idle', version: 'next' });
    }
    if (path === '/api/context') {
      const n = sim.chat.messages.reduce((a, m) => a + Math.ceil(String(m.text || '').length / 4) + 8, 0);
      return json({ tokens: 900 + n, leftOut: 0, tokensBefore: 900 + n, lastInput: -1 });
    }
    if (path === '/api/brief') return json({ day: new Date().toISOString().slice(0, 10) });
    if (path === '/api/connectors' && method === 'GET') return json({ connectors: sim.connectors });
    if (path === '/api/connectors' && method === 'POST') {
      if (!data.name) return err('Give the connector a name.');
      if (data.type === 'http' ? !data.url : !data.command) return err(data.type === 'http' ? 'Give the web address.' : 'Give the program to run.');
      const c = { id: nid('c'), name: data.name, type: data.type === 'http' ? 'http' : 'stdio', command: data.command || '', args: data.args || '', url: data.url || '', enabled: false, state: 'off', tools: [] };
      sim.connectors.push(c);
      return json({ id: c.id, connectors: sim.connectors });
    }
    if (path === '/api/connectors/remove') { sim.connectors = sim.connectors.filter((c) => c.id !== data.id); return json({ connectors: sim.connectors }); }
    if (path === '/api/connectors/enable') {
      const c = sim.connectors.find((x) => x.id === data.id);
      if (c) {
        c.enabled = !!data.on;
        if (!c.enabled) { c.state = 'off'; c.tools = []; }
        else { c.state = 'starting'; setTimeout(() => { if (c.enabled) { c.state = 'ready'; c.serverName = c.name; c.tools = [{ name: 'list_files', description: 'List files in a folder (pretend).', readOnly: true, mode: 'ask' }, { name: 'read_file', description: 'Read one file (pretend).', readOnly: true, mode: 'ask' }]; } }, 1200); }
      }
      return json({ connectors: sim.connectors });
    }
    if (path === '/api/connectors/tool') { const c = sim.connectors.find((x) => x.id === data.id); const t = c && c.tools.find((x) => x.name === data.tool); if (t) t.mode = data.mode; return json({ connectors: sim.connectors }); }
    if (path === '/api/connectors/asks') return json({ asks: [] });
    if (path === '/api/connectors/answer') return json({ ok: true });
    if (path === '/api/dashboards') return json({ dashboards: [{ name: 'Downloads watch.html', modified: Date.now() - 600000 }, { name: 'Week planner.html', modified: Date.now() - 86400000 }] });
    if (path.startsWith('/api/dashboards/')) {
      const n = decodeURIComponent(path.slice(16));
      const rows = n.indexOf('planner') >= 0 ? ['Mon: homework', 'Tue: soccer', 'Wed: build Aether', 'Thu: friends', 'Fri: movie night'] : ['report.pdf (2 MB)', 'photo.png (4 MB)', 'setup.exe (80 MB)'];
      return new Response('<!doctype html><meta charset=utf-8><body style="font:16px system-ui;background:#0f1d27;color:#e8f4f2;padding:24px"><h1>' + n.replace(/\.html$/, '') + '</h1><p>A pretend dashboard Aether made.</p><ul>' + rows.map((r) => '<li>' + r + '</li>').join('') + '</ul></body>', { headers: { 'content-type': 'text/html' } });
    }
    if (path === '/api/zoom/join') return json({ ok: true, note: 'Pretend: Aether would join the Zoom meeting now.' });
    if (path.startsWith('/api/media/')) {
      const ext = (path.split('.').pop() || '').toLowerCase();
      if (ext === 'wav') return new Response(pretendWav(), { headers: { 'content-type': 'audio/wav' } });
      return new Response('Pretend file made in the preview.', { headers: { 'content-type': 'application/octet-stream' } });
    }
    if (path === '/api/tools') {
      if (method === 'POST') {
        if (data.workFolder !== undefined) { if (!/^[A-Za-z]:\\/.test(data.workFolder)) return err('Type the full path, like C:\\Aether\\work.'); sim.workFolder = data.workFolder; }
        for (const [n, on] of Object.entries(data.on || {})) { const t = sim.tools.find((x) => x.name === n); if (t) t.on = !!on; }
      }
      return json({ tools: sim.tools, workFolder: sim.workFolder, defaultWorkFolder: 'C:\\Aether\\work' });
    }
    if (path === '/api/settings') {
      if (method === 'POST') {
        if (typeof data.systemPrompt === 'string') sim.settings.systemPrompt = data.systemPrompt.trim().slice(0, 20000);
        if (data.profile) sim.settings.profile = Object.assign({}, sim.settings.profile, data.profile);
        if (data.memoryBudgetMb !== undefined) sim.settings.memoryBudgetMb = data.memoryBudgetMb;
        if (data.morningBrief) sim.settings.morningBrief = Object.assign({}, sim.settings.morningBrief, data.morningBrief);
        store('settings', sim.settings);
      }
      return json(sim.settings);
    }
    if (path === '/api/key') { sim.hasKey = !!String(data.key || '').trim(); return json({ ok: true }); }
    if (path === '/api/key/clear') { sim.hasKey = false; return json({ ok: true }); }
    if (path === '/api/key/test') return json({ ok: true, model: data.model });
    if (path === '/api/work') { const w = sim.work; return json({ active: w.active, status: w.status, steps: w.steps, notes: w.notes, queued: w.queued, now: Date.now(), timeLeftMs: w.active ? Math.max(0, w.minutes * 60000 - (Date.now() - w.startedAt)) : -1, goal: w.goal || '' }); }
    if (path === '/api/work/start') { Object.assign(sim.work, { active: true, status: 'working', steps: 0, notes: ['Started: ' + data.goal], goal: data.goal, minutes: data.minutes || 30, startedAt: Date.now() }); return route('/api/work', 'GET', {}); }
    if (path === '/api/work/stop') { sim.work.active = false; sim.work.status = 'idle'; return route('/api/work', 'GET', {}); }
    if (path === '/api/work/say') { sim.work.queued.push(data.text); return route('/api/work', 'GET', {}); }
    if (path === '/api/work/extend') { sim.work.minutes += data.minutes || 30; return route('/api/work', 'GET', {}); }
    if (path === '/api/agent') return json(Object.assign({}, sim.board, { due: [], needsYou: sim.board.pending.length }));
    if (path.startsWith('/api/agent/')) {
      const what = path.slice('/api/agent/'.length), b = sim.board;
      if (what === 'threads') b.threads.push({ id: nid('t'), title: data.goal, goal: data.goal, model: data.model || sim.chat.model, status: 'active', steps: 0, notes: [], chatId: '' });
      else if (what === 'running') b.running = !!data.on;
      else if (what === 'permission') b.permissions[data.action] = data.value;
      else if (what === 'resolve') b.pending = b.pending.filter((x) => x.id !== data.id);
      else if (what === 'status') { const t = b.threads.find((x) => x.id === data.id); if (t) t.status = data.status; }
      else if (what === 'delete') {
        const t = b.threads.find((x) => x.id === data.id);
        if (b.permissions.delete === 'ask' && t) { b.pending.push({ id: nid('p'), action: 'delete', detail: 'Delete the thread "' + t.title + '"?' }); return json(Object.assign({}, b, { due: [], needsYou: b.pending.length, asked: true })); }
        b.threads = b.threads.filter((x) => x.id !== data.id);
      }
      return json(Object.assign({}, b, { due: [], needsYou: b.pending.length }));
    }
    if (path === '/api/bots' && method === 'POST') { const bot = Object.assign({ id: nid('b'), color: 'aqua', model: sim.chat.model, instructions: '' }, data); sim.bots.push(bot); return json(bot); }
    if (path.startsWith('/api/bots/') && path.endsWith('/update')) { const bot = sim.bots.find((b) => b.id === path.split('/')[3]); if (bot) Object.assign(bot, data); return json(bot || {}); }
    if (path.startsWith('/api/bots/') && path.endsWith('/delete')) { sim.bots = sim.bots.filter((b) => b.id !== path.split('/')[3]); return json({ ok: true }); }
    return err('The preview does not know ' + path, 404);
  }

  // The page reads its saved settings with one synchronous request at the very top; answer it here.
  const realOpen = XMLHttpRequest.prototype.open, realSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__pv = /^\/api\/prefs/.test(u) ? u : ''; return realOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () {
    if (this.__pv) {
      Object.defineProperty(this, 'status', { value: 200 });
      Object.defineProperty(this, 'responseText', { value: '{}' });
      return;
    }
    return realSend.apply(this, arguments);
  };

  const realFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input.url;
    if (!/^\/api\//.test(url)) return realFetch(input, init);
    const method = ((init && init.method) || 'GET').toUpperCase();
    let data = {};
    try { data = init && init.body ? JSON.parse(init.body) : {}; } catch (e) { data = {}; }
    await sleep(40);
    try { return await route(url.split('?')[0], method, data); } catch (e) { return err('Preview error: ' + e.message, 500); }
  };

  // ---- the helper panel: say things to the pretend microphone, and see the pretend desktop
  let panel = null;
  const PHRASES = ['What is two plus two?', 'Please open my notes and read them to me', 'Open notepad', 'Put notepad on the left', 'Close notepad', 'Mute my mic', 'What is on my screen?', 'Tell me a story', 'Start a task to watch my downloads', 'This is a hard problem', 'Bye for now'];
  function refreshPanel() {
    if (!panel) return;
    const list = panel.querySelector('.pv-win');
    list.textContent = sim.windows.length ? sim.windows.map((w) => w.name + (w.state === 'min' ? ' (min)' : w.where !== 'center' ? ' (' + w.where + ')' : '')).join(' · ') : 'No windows open';
  }
  function buildPanel() {
    panel = document.createElement('div');
    panel.id = 'pv-panel';
    panel.innerHTML = '<style>#pv-panel{position:fixed;left:12px;bottom:12px;z-index:99999;font:13px/1.35 system-ui,sans-serif;color:#eaf7f3}#pv-panel button.pv-tab{background:#0b1c28;color:#eaf7f3;border:1px solid rgba(93,240,209,.5);border-radius:99px;padding:7px 14px;cursor:pointer;font:inherit;box-shadow:0 6px 18px rgba(0,0,0,.45)}#pv-panel .pv-body{display:none;width:320px;max-width:calc(100vw - 24px);margin-bottom:8px;background:#0b1c28;border:1px solid rgba(93,240,209,.35);border-radius:14px;padding:12px;box-shadow:0 10px 30px rgba(0,0,0,.55)}#pv-panel.open .pv-body{display:block}#pv-panel h4{margin:0 0 4px;font-size:13px}#pv-panel p{margin:0 0 8px;color:#9bb8b3;font-size:12px}#pv-panel .pv-chips{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:8px}#pv-panel .pv-chips button{background:rgba(57,229,196,.1);border:1px solid rgba(93,240,209,.3);color:#eaf7f3;border-radius:99px;padding:4px 9px;cursor:pointer;font:inherit;font-size:12px}#pv-panel input{width:calc(100% - 58px);background:#06131d;color:#eaf7f3;border:1px solid rgba(170,255,240,.2);border-radius:8px;padding:6px 8px;font:inherit}#pv-panel .pv-say{width:50px;margin-left:4px;background:#39e5c4;color:#06131d;border:0;border-radius:8px;padding:6px 0;font:inherit;font-weight:700;cursor:pointer}#pv-panel .pv-win{color:#b9d4cf;font-size:12px}</style>'
      + '<div class="pv-body"><h4>Pretend microphone</h4><p>Press the mic or start a call, then say something here. Aether hears it as your voice.</p><div class="pv-chips"></div><div><input class="pv-in" placeholder="Type what you say" aria-label="What you say"><button class="pv-say" type="button">Say</button></div><h4 style="margin-top:10px">Pretend desktop</h4><div class="pv-win"></div></div>'
      + '<button class="pv-tab" type="button">Preview helper</button>';
    document.body.appendChild(panel);
    const chips = panel.querySelector('.pv-chips');
    const say = (t) => { if (t.trim()) { sim.sayQueue.push(t.trim()); } };
    for (const p of PHRASES) { const b = document.createElement('button'); b.type = 'button'; b.textContent = p; b.onclick = () => say(p); chips.appendChild(b); }
    const input = panel.querySelector('.pv-in');
    panel.querySelector('.pv-say').onclick = () => { say(input.value); input.value = ''; };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { say(input.value); input.value = ''; } });
    panel.querySelector('.pv-tab').onclick = () => panel.classList.toggle('open');
    refreshPanel();
  }
  const saved = store('settings');
  if (saved && saved.profile) sim.settings = Object.assign(sim.settings, saved);
  window.addEventListener('DOMContentLoaded', buildPanel);
})();
