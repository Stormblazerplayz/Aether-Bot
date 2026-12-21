/* Aether preview: a pretend Aether server that lives inside the page. It answers the same /api calls the real app
 * makes, keeps everything in memory, and falls back to scripted replies when the real model is not allowed (no real PC). The real app files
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
  // Preview only: pretend the last build seen was the day before, so the "Aether was updated" pill shows once.
  try { if (!localStorage.getItem('aether.lastBuild')) localStorage.setItem('aether.lastBuild', '2026-12-17'); } catch (e) { /* storage blocked */ }
  const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem('aether.preview.' + k)); localStorage.setItem('aether.preview.' + k, JSON.stringify(v)); } catch (e) { return null; } return null; };

  // ---- the pretend PC
  const sim = {
    hasKey: false,
    settings: { systemPrompt: '', profile: {}, memoryBudgetMb: 8192, etaOnWork: true, askFirst: false, morningBrief: { enabled: false, hour: 8, minute: 0, days: [0, 1, 2, 3, 4, 5, 6] } },
    connectors: [{ id: 'c1', name: 'Coreshell', type: 'coreshell', vault: 'C:\\Users\\Me\\Documents\\Coreshell\\Vault', enabled: true, state: 'ready', serverName: 'Coreshell notes', tools: [
      { name: 'search', description: 'Find words in your notes.', readOnly: true, mode: 'allow' },
      { name: 'read', description: 'Open one note.', readOnly: true, mode: 'allow' },
      { name: 'list', description: 'List the notes in a folder.', readOnly: true, mode: 'allow' },
      { name: 'create', description: 'Make a new note. A copy is kept.', mode: 'ask' },
      { name: 'edit', description: 'Change a note. A copy is kept.', mode: 'ask' },
      { name: 'append', description: 'Add text at the end of a note.', mode: 'ask' }] }],
    tools: [['web_search', 'Web search', false, true], ['read_page', 'Read a web page', false, true], ['calculator', 'Calculator', false, true],
      ['get_time', 'Date and time', false, true], ['notes', 'Notes', false, true], ['todo', 'To-do list', false, true], ['list_files', 'List files', false, true],
      ['read_file', 'Read files', false, true], ['write_file', 'Write files', true, true], ['run_command', 'Run commands', true, true], ['threads', 'Threads', false, true], ['notify', 'Windows notifications', false, true], ['whats_new', "What's new", false, true], ['corrections', 'Corrections', false, true]]
      .map(([name, label, risky, on]) => ({ name, label, about: label + ' for Aether.', risky, on })),
    workFolder: 'C:\\Aether\\work',
    bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: PLAN + 'claude-sonnet-5-5', builtin: 'lightning', instructions: '' }],
    chat: { id: MAIN, botId: LIGHTNING, model: PLAN + 'claude-sonnet-5-5', title: 'Aether', messages: [], helloed: false },
    voice: { id: VOICE, messages: [] },
    board: { running: true, permissions: { create: 'allow', model: 'allow', message: 'allow', delete: 'ask' }, threads: [], archived: [], pending: [], activity: [
      { id: 'a1', at: Date.UTC(2026, 11, 21, 0, 14, 58), text: 'Started the thread "Plan the week"', threadId: 't1', undo: 'archive', previous: '', undone: false },
      { id: 'a2', at: Date.UTC(2026, 11, 21, 0, 22, 5), text: 'Moved "Old notes" to the archive', threadId: 't3', undo: 'restore', previous: '', undone: false },
      { id: 'a3', at: Date.UTC(2026, 11, 21, 0, 27, 12), text: 'Set "Read my notes" to paused', threadId: 't2', undo: 'status', previous: 'active', undone: true },
      { id: 'a4', at: Date.UTC(2026, 11, 21, 0, 31, 40), text: 'Sent a quiet message to "Plan the week"', threadId: 't1', undo: 'message', previous: '', undone: false }] },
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


  // ---- the real microphone for the voice call and the hear button.
  // The page's own mic code talks to the pretend PC server (/api/hear). Here the words come from the viewer's real voice:
  // the artifact "dictation" capability when it is offered, else the browser's speech recognition. Each finished phrase
  // goes into the same queue the Preview helper uses, so the call logic is the real one. Aether's own voice is ignored.
  const mic = { d: null, rec: null, on: false, speaking: 0, lastEnd: 0, partial: '', how: '' };
  (async () => { try { mic.d = window.claude && window.claude.use ? await window.claude.use('dictation') : null; } catch (e) { mic.d = null; } })();
  (function watchSpeech() {
    const syn = window.speechSynthesis;
    if (!syn || !syn.speak || syn.__wrapped) return;
    const speak = syn.speak.bind(syn), cancel = syn.cancel ? syn.cancel.bind(syn) : () => {};
    syn.speak = (u) => {
      mic.speaking++;
      let done = false;
      const fin = () => { if (!done) { done = true; mic.speaking = Math.max(0, mic.speaking - 1); mic.lastEnd = Date.now(); } };
      const oe = u.onend, er = u.onerror;
      u.onend = (e) => { fin(); if (oe) oe.call(u, e); };
      u.onerror = (e) => { fin(); if (er) er.call(u, e); };
      return speak(u);
    };
    syn.cancel = () => { mic.speaking = 0; mic.lastEnd = Date.now(); return cancel(); };
    try { syn.__wrapped = true; } catch (e) { /* frozen: fine */ }
  })();
  const inCall = () => document.body.classList.contains('in-call');
  function micFeed(text) {
    const t = String(text || '').trim();
    if (!t) return;
    if (mic.speaking > 0 || Date.now() - mic.lastEnd < 1300) return;            // that was Aether's own voice coming back in
    if (document.querySelector('.call-strip.muted')) return;                      // muted: nothing is heard
    if (!inCall() && sim.hear.state !== 'recording') return;
    sim.sayQueue.push(t);
  }
  function micNotice(text) { try { const t = document.querySelector('#toast'); if (t) { t.textContent = text; t.hidden = false; setTimeout(() => { t.hidden = true; }, 5000); } } catch (e) { /* no toast */ } }
  function micStart() {
    if (mic.on) return;
    if (mic.d) {
      mic.how = 'dictation';
      if (!mic.wired) {
        mic.wired = true;
        mic.d.onFinal(({ text }) => micFeed(text));
        mic.d.onState(({ state }) => { if (state === 'idle') mic.on = false; else if (state === 'listening') mic.on = true; });
      }
      mic.on = true;
      Promise.resolve().then(() => mic.d.start()).catch((e) => { mic.on = false; micNotice(e && e.code === 'not_granted' ? 'The microphone was not allowed. Use the Preview helper phrases instead.' : 'The microphone could not start. Click the call button again.'); });
      return;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      mic.how = 'speech';
      try {
        const rec = new SR();
        rec.continuous = true; rec.interimResults = false; rec.lang = 'en-US';
        rec.onresult = (e) => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) micFeed(e.results[i][0].transcript); };
        rec.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { mic.on = false; mic.rec = null; micNotice('The microphone is blocked here. Use the Preview helper phrases instead.'); } };
        rec.onend = () => { if (mic.on && mic.rec === rec && (inCall() || sim.hear.state === 'recording')) { try { rec.start(); } catch (e) { /* already running */ } } else mic.on = false; };
        mic.rec = rec; mic.on = true; rec.start();
      } catch (e) { mic.on = false; }
      return;
    }
    mic.how = 'helper';
    micNotice('No microphone in this browser view. Use the Preview helper phrases to talk.');
  }
  function micStop() {
    mic.on = false;
    try { if (mic.d && mic.how === 'dictation') mic.d.stop(); } catch (e) { /* not running */ }
    try { if (mic.rec) { const r = mic.rec; mic.rec = null; r.stop(); } } catch (e) { /* not running */ }
  }
  // A click on the call, hear or unmute button starts the microphone straight from the click (browsers want that).
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#btn-call, #btn-hear, #cs-unmute, #wake-pill, #hear-always')) micStart(); }, true);
  // Pressing anywhere during a call brings a stopped microphone back (a browser may end it after a long silence).
  document.addEventListener('pointerdown', () => { if (inCall() && !mic.on && mic.how && mic.how !== 'helper') micStart(); }, true);
  setInterval(() => { if (mic.on && !inCall() && sim.hear.state !== 'recording') micStop(); }, 1500);
  window.AetherPreview.mic = mic;

  const modelList = () => {
    const out = [{ id: 'local:gguf:Qwen3-8B-Q4_K_M.gguf', label: 'Qwen3-8B-Q4_K_M.gguf', note: 'On this PC', supported: true }, { id: 'local:ollama:llama3.2:3b', label: 'llama3.2:3b', note: 'On this PC (Ollama)', supported: true }].concat(['haiku', 'sonnet', 'opus', 'fable'].map((k) => ({ id: PLAN + 'claude-' + k + '-' + (k === 'fable' ? '5-2' : '5-5'), label: LABELS[k], note: 'Your Claude plan, through Claude Code on this PC' })));
    if (sim.hasKey) for (const k of ['haiku', 'sonnet', 'opus', 'fable']) out.push({ id: 'claude-' + k + '-' + (k === 'fable' ? '5-2' : '5-5'), label: LABELS[k], note: k === 'haiku' ? 'fastest' : k === 'sonnet' ? 'balanced' : k === 'opus' ? 'most capable' : 'latest' });
    return out;
  };
  const labelOf = (id) => LABELS[(String(id).match(/(haiku|sonnet|opus|fable)/) || [])[1]] || id;

  // ---- what Aether says (a script, not a model)
    function brain(text) {
    const t = text.toLowerCase();
    if (/sound|noise|beep|jingle|play me/.test(t) && /(send|make|give|play|show)/.test(t) && libReply(text)) return libReply(text);
    if (/sound|noise|beep|jingle|play me/.test(t) && /(send|make|give|play|show)/.test(t)) return 'I made a short rising sound and kept it in my sound library as "Rising beep". Press play:\n\n![rising-beep.wav](/api/media/' + DEMO_MEDIA + '.wav)\n\nAnd the notes from earlier as a file:\n\n![shopping-notes.txt](/api/media/' + DEMO_MEDIA + '.txt)';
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
    if (/^(hi|hello|hey)\b/.test(t)) return 'Beep boop, hello! My pocket wizard just woke up. What shall we break today?';
    return 'My real brain did not answer that one, so I am using my tiny backup brain. Click Allow when Claude asks, then say it again, and I will be back to full wiggle.';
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
    return 'Ta-da, still here! Ask me to open things, peek at your screen, or tell a silly story.';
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

  // ---- the sound library (names, tags and descriptions are the real ones; the preview plays a made-up tone for each)
  const LIB_ROWS = [["Brawl Bots: Hit (light)","Brawl Bots",["brawl","bots","game","impact","punch","hit","light"],"A light jab when one bot hits another.","wav"],["Brawl Bots: Hit (heavy)","Brawl Bots",["brawl","bots","game","impact","punch","hit","heavy"],"A heavy thump with a metal clank when one bot hits another.","wav"],["Brawl Bots: Hit (smash)","Brawl Bots",["brawl","bots","game","impact","punch","hit","smash"],"A huge smash with a long low ring when one bot hits another.","wav"],["Brawl Bots: Whoosh 1","Brawl Bots",["brawl","bots","game","movement","whoosh","swing","air"],"An airy swing sound, size 1 of 3.","wav"],["Brawl Bots: Whoosh 2","Brawl Bots",["brawl","bots","game","movement","whoosh","swing","air"],"An airy swing sound, size 2 of 3.","wav"],["Brawl Bots: Whoosh 3","Brawl Bots",["brawl","bots","game","movement","whoosh","swing","air"],"An airy swing sound, size 3 of 3.","wav"],["Brawl Bots: Thud 1","Brawl Bots",["brawl","bots","game","impact","thud","heavy","fall"],"A deep body-fall thud, size 1 of 3.","wav"],["Brawl Bots: Thud 2","Brawl Bots",["brawl","bots","game","impact","thud","heavy","fall"],"A deep body-fall thud, size 2 of 3.","wav"],["Brawl Bots: Thud 3","Brawl Bots",["brawl","bots","game","impact","thud","heavy","fall"],"A deep body-fall thud, size 3 of 3.","wav"],["Brawl Bots: Block clank","Brawl Bots",["brawl","bots","game","impact","metal","block","defend"],"A short metal clank when a bot blocks a hit.","wav"],["Brawl Bots: Jump","Brawl Bots",["brawl","bots","game","movement","jump"],"A quick rising chirp when a bot jumps.","wav"],["Brawl Bots: Land","Brawl Bots",["brawl","bots","game","movement","land","thud"],"A small soft thump when a bot lands.","wav"],["Brawl Bots: Dash","Brawl Bots",["brawl","bots","game","movement","dash","whoosh"],"A fast airy swish for a dash.","wav"],["Brawl Bots: Boom","Brawl Bots",["brawl","bots","game","explosion","boom","impact"],"A medium explosion boom with a low thump.","wav"],["Brawl Bots: Quake","Brawl Bots",["brawl","bots","game","explosion","earthquake","rumble"],"A long deep rumble, like the ground shaking.","wav"],["Brawl Bots: Deny","Brawl Bots",["brawl","bots","game","ui","error","deny","buzz"],"Two low buzzes meaning \"not allowed\".","wav"],["Brawl Bots: Guard break","Brawl Bots",["brawl","bots","game","impact","glass","break","shatter"],"Glassy shards and a falling tone when a guard breaks.","wav"],["Brawl Bots: Rebound","Brawl Bots",["brawl","bots","game","impact","bounce","metal"],"A bouncy metal impact when an attack is knocked back.","wav"],["Brawl Bots: Overdrive start","Brawl Bots",["brawl","bots","game","power","charge","rise","energy"],"A rising charge-up with a noisy burst when a bot goes overdrive.","wav"],["Brawl Bots: Overdrive end","Brawl Bots",["brawl","bots","game","power","down","fall","energy"],"A short falling tone when overdrive ends.","wav"],["Brawl Bots: Round start","Brawl Bots",["brawl","bots","game","jingle","fight","announcer","start"],"A two-note arcade beep that opens a round.","wav"],["Brawl Bots: Fight!","Brawl Bots",["brawl","bots","game","jingle","fight","start","chord"],"A bright chord with a noise hit and a low thump: the fight begins.","wav"],["Brawl Bots: K.O.","Brawl Bots",["brawl","bots","game","impact","knockout","lose","big"],"A huge low hit with a long metal ring: a robot is knocked out.","wav"],["Brawl Bots: Crowd cheer","Brawl Bots",["brawl","bots","game","crowd","cheer","applause","win"],"A crowd roaring with a few sparkles on top.","wav"],["Brawl Bots: Menu click","Brawl Bots",["brawl","bots","game","ui","click","button"],"A tiny square-wave click for buttons.","wav"],["Brawl Bots: Menu hover","Brawl Bots",["brawl","bots","game","ui","hover","tick"],"A very quiet tick when the mouse moves over something.","wav"],["Brawl Bots: Menu back","Brawl Bots",["brawl","bots","game","ui","back","button"],"A short falling blip for going back.","wav"],["Brawl Bots: Equip part","Brawl Bots",["brawl","bots","game","ui","equip","metal","click"],"Three metal clicks, like bolting a part on.","wav"],["Brawl Bots: Locked","Brawl Bots",["brawl","bots","game","ui","error","locked"],"A low dull blip: this is locked.","wav"],["Brawl Bots: Reward","Brawl Bots",["brawl","bots","game","jingle","reward","win","sparkle"],"A rising five-note sparkle for a reward.","wav"],["Brawl Bots: Victory fanfare","Brawl Bots",["brawl","bots","game","jingle","win","victory","fanfare"],"A short arcade victory tune.","wav"],["Brawl Bots: Defeat","Brawl Bots",["brawl","bots","game","jingle","lose","defeat","sad"],"Four falling notes: you lost.","wav"],["Brawl Bots: Start","Brawl Bots",["brawl","bots","game","ui","start","power","rise"],"A rising saw sweep and a chord when a game starts.","wav"],["Brawl Bots: Teleport out: Glitch","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Digital stutter that falls away, then a solid thump.","wav"],["Brawl Bots: Teleport glitch burst: Glitch","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Glitch\" teleport. Digital stutter that falls away, then a solid thump.","wav"],["Brawl Bots: Teleport in: Glitch","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Digital stutter that falls away, then a solid thump.","wav"],["Brawl Bots: Teleport out: Shimmer","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Glassy sci-fi transporter sparkle with a soft chime.","wav"],["Brawl Bots: Teleport glitch burst: Shimmer","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Shimmer\" teleport. Glassy sci-fi transporter sparkle with a soft chime.","wav"],["Brawl Bots: Teleport in: Shimmer","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Glassy sci-fi transporter sparkle with a soft chime.","wav"],["Brawl Bots: Teleport out: Portal","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Air sucked away, then rushing back in with a soft landing.","wav"],["Brawl Bots: Teleport glitch burst: Portal","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Portal\" teleport. Air sucked away, then rushing back in with a soft landing.","wav"],["Brawl Bots: Teleport in: Portal","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Air sucked away, then rushing back in with a soft landing.","wav"],["Brawl Bots: Teleport out: Arcade","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Retro blips: a falling run out, a rising run in.","wav"],["Brawl Bots: Teleport glitch burst: Arcade","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Arcade\" teleport. Retro blips: a falling run out, a rising run in.","wav"],["Brawl Bots: Teleport in: Arcade","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Retro blips: a falling run out, a rising run in.","wav"],["Brawl Bots: Teleport out: Sub drop","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. A deep bass drop out and a heavy boom in.","wav"],["Brawl Bots: Teleport glitch burst: Sub drop","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Sub drop\" teleport. A deep bass drop out and a heavy boom in.","wav"],["Brawl Bots: Teleport in: Sub drop","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. A deep bass drop out and a heavy boom in.","wav"],["Brawl Bots: Teleport out: Static","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Old-TV power-off zap, crackle and an electric hum.","wav"],["Brawl Bots: Teleport glitch burst: Static","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Static\" teleport. Old-TV power-off zap, crackle and an electric hum.","wav"],["Brawl Bots: Teleport in: Static","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Old-TV power-off zap, crackle and an electric hum.","wav"],["Brawl Bots: Teleport out: Robot","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Metallic ring-mod buzz that wobbles away, then a clean ping.","wav"],["Brawl Bots: Teleport glitch burst: Robot","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Robot\" teleport. Metallic ring-mod buzz that wobbles away, then a clean ping.","wav"],["Brawl Bots: Teleport in: Robot","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Metallic ring-mod buzz that wobbles away, then a clean ping.","wav"],["Brawl Bots: Teleport out: Datamosh","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. A stuck chunk of sound repeats faster and faster until it rips apart.","wav"],["Brawl Bots: Teleport glitch burst: Datamosh","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Datamosh\" teleport. A stuck chunk of sound repeats faster and faster until it rips apart.","wav"],["Brawl Bots: Teleport in: Datamosh","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. A stuck chunk of sound repeats faster and faster until it rips apart.","wav"],["Brawl Bots: Teleport out: Bit rot","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. A harsh two-step tone sweeps down and crumbles into digital dust.","wav"],["Brawl Bots: Teleport glitch burst: Bit rot","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Bit rot\" teleport. A harsh two-step tone sweeps down and crumbles into digital dust.","wav"],["Brawl Bots: Teleport in: Bit rot","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. A harsh two-step tone sweeps down and crumbles into digital dust.","wav"],["Brawl Bots: Teleport out: Dial-up","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Modem chirps tumble out of order, then a screech lands with a thud.","wav"],["Brawl Bots: Teleport glitch burst: Dial-up","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Dial-up\" teleport. Modem chirps tumble out of order, then a screech lands with a thud.","wav"],["Brawl Bots: Teleport in: Dial-up","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Modem chirps tumble out of order, then a screech lands with a thud.","wav"],["Brawl Bots: Teleport out: Screen tear","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Sharp slices of noise and flickering zaps, like a broken video signal.","wav"],["Brawl Bots: Teleport glitch burst: Screen tear","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Screen tear\" teleport. Sharp slices of noise and flickering zaps, like a broken video signal.","wav"],["Brawl Bots: Teleport in: Screen tear","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Sharp slices of noise and flickering zaps, like a broken video signal.","wav"],["Brawl Bots: Teleport out: Corrupt","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Out-of-tune notes jump around, drop out and fall silent.","wav"],["Brawl Bots: Teleport glitch burst: Corrupt","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Corrupt\" teleport. Out-of-tune notes jump around, drop out and fall silent.","wav"],["Brawl Bots: Teleport in: Corrupt","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Out-of-tune notes jump around, drop out and fall silent.","wav"],["Brawl Bots: Weapon special: Rocket Knuckle","Brawl Bots",["brawl","bots","game","weapon","special","attack","rocket","knuckle"],"The special-attack sound of the Rocket Knuckle.","wav"],["Brawl Bots: Weapon special: Buzz Saw","Brawl Bots",["brawl","bots","game","weapon","special","attack","buzz","saw"],"The special-attack sound of the Buzz Saw.","wav"],["Brawl Bots: Weapon special: Plasma Blade","Brawl Bots",["brawl","bots","game","weapon","special","attack","plasma","blade"],"The special-attack sound of the Plasma Blade.","wav"],["Brawl Bots: Weapon special: Plasma Cannon","Brawl Bots",["brawl","bots","game","weapon","special","attack","plasma","cannon"],"The special-attack sound of the Plasma Cannon.","wav"],["Brawl Bots: Weapon special: Flame Jet","Brawl Bots",["brawl","bots","game","weapon","special","attack","flame","jet"],"The special-attack sound of the Flame Jet.","wav"],["Brawl Bots: Weapon special: Spin Drill","Brawl Bots",["brawl","bots","game","weapon","special","attack","spin","drill"],"The special-attack sound of the Spin Drill.","wav"],["Brawl Bots: Weapon special: Rocket Pod","Brawl Bots",["brawl","bots","game","weapon","special","attack","rocket","pod"],"The special-attack sound of the Rocket Pod.","wav"],["Brawl Bots: Weapon special: Arc Whip","Brawl Bots",["brawl","bots","game","weapon","special","attack","arc","whip"],"The special-attack sound of the Arc Whip.","wav"],["Brawl Bots: Weapon special: Thunder Hammer","Brawl Bots",["brawl","bots","game","weapon","special","attack","thunder","hammer"],"The special-attack sound of the Thunder Hammer.","wav"],["Brawl Bots: Weapon special: Volt Lance","Brawl Bots",["brawl","bots","game","weapon","special","attack","volt","lance"],"The special-attack sound of the Volt Lance.","wav"],["Brawl Bots: Weapon special: Nova Core","Brawl Bots",["brawl","bots","game","weapon","special","attack","nova","core"],"The special-attack sound of the Nova Core.","wav"],["Brawl Bots music: Menu","Brawl Bots",["brawl","bots","game","music","loop","menu"],"Calm minor-key menu loop with a soft pulse. About 10 seconds (4 bars) at 96 beats per minute.","mp3"],["Brawl Bots music: Scrap","Brawl Bots",["brawl","bots","game","music","loop","scrap"],"Mid-speed scrapyard groove. About 8 seconds (4 bars) at 126 beats per minute.","mp3"],["Brawl Bots music: Neon","Brawl Bots",["brawl","bots","game","music","loop","neon"],"Fast neon-city fight loop. About 7 seconds (4 bars) at 134 beats per minute.","mp3"],["Brawl Bots music: Forge","Brawl Bots",["brawl","bots","game","music","loop","forge"],"Heavy forge loop with metal clanks. About 8 seconds (4 bars) at 118 beats per minute.","mp3"],["Aether: Asks permission","Aether",["aether","interface","ui","ask","permission","question","popup"],"A soft two-note question when Aether needs a yes or no.","wav"],["Aether: Call ends","Aether",["aether","interface","ui","call","end","hang","up","voice"],"A falling chime when a voice call ends.","wav"],["Aether: Call starts","Aether",["aether","interface","ui","call","start","voice"],"A rising chime when a voice call starts.","wav"],["Aether: Done","Aether",["aether","interface","ui","done","finished","success","complete"],"A short bright confirmation when a job finishes.","wav"],["Aether: Soft error 1","Aether",["aether","interface","ui","error","soft","gentle"],"A gentle low blip for a small problem.","wav"],["Aether: Soft error 2","Aether",["aether","interface","ui","error","soft","gentle"],"A gentle low blip for a small problem, second pitch.","wav"],["Aether: Soft error 3","Aether",["aether","interface","ui","error","soft","gentle"],"A gentle low blip for a small problem, third pitch.","wav"],["Aether: Error","Aether",["aether","interface","ui","error","fail","wrong"],"A low double knock when something failed.","wav"],["Aether: Hover","Aether",["aether","interface","ui","hover","tick","button","ui"],"A tiny tick when the pointer moves over a button.","wav"],["Aether: Message received","Aether",["aether","interface","ui","receive","message","reply","pop"],"A soft pop when Aether starts a reply.","wav"],["Aether: Message sent","Aether",["aether","interface","ui","send","message","swish"],"A quick upward swish when you send a message.","wav"],["Aether: Toggle","Aether",["aether","interface","ui","toggle","switch","click","ui"],"A click when a switch flips.","wav"],["Aether: Typing 1","Aether",["aether","interface","ui","typing","key","tap"],"A soft key tap, variant 1.","wav"],["Aether: Typing 2","Aether",["aether","interface","ui","typing","key","tap"],"A soft key tap, variant 2.","wav"],["Aether: Typing 3","Aether",["aether","interface","ui","typing","key","tap"],"A soft key tap, variant 3.","wav"],["Aether: Typing","Aether",["aether","interface","ui","typing","key","tap"],"A soft key tap while Aether types.","wav"],["Aether: Scroll tick","Aether",["aether","interface","ui","scroll","scrolling","tick","quiet","subtle"],"A small round tick played every so often while you scroll.","wav"],["Aether: Scroll soft click","Aether",["aether","interface","ui","scroll","scrolling","tick","quiet","subtle"],"A dry, paper-like click played while you scroll.","wav"],["Aether: Scroll tock","Aether",["aether","interface","ui","scroll","scrolling","tick","quiet","subtle"],"A low, woody tock played while you scroll.","wav"]];
  const hex32 = (n) => { let h = ''; for (let k = 0; h.length < 32; k++) h += (Math.imul(n + 1, 2654435761 + k * 40503) >>> 0).toString(16).padStart(8, '0'); return h.slice(0, 32); };
  function libEntry(row, i) { return { id: hex32(i), name: row[0], source: row[1], tags: row[2], description: row[3], ext: row[4], bytes: 40000, seconds: 0.2 + (i % 7) * 0.15, created: '', uses: 0 }; }
  function toneWav(seed) {
    const rate = 22050, n = Math.round(rate * 0.45), pcm = new Int16Array(n), f0 = 220 + (seed * 53) % 600;
    for (let i = 0; i < n; i++) { const t = i / rate; pcm[i] = Math.round(8000 * Math.sin(2 * Math.PI * f0 * t * (1 + 0.3 * t)) * Math.exp(-5 * t)); }
    const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, pcm[i], true);
    return new Uint8Array(buf);
  }
  sim.lib = LIB_ROWS.map(libEntry);
  const libWords = (t) => String(t).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  function libSearch(q, source, limit) {
    const ws = libWords(q);
    return sim.lib.filter((s) => (!source || s.source === source) && ws.every((w) => (s.name + ' ' + s.tags.join(' ') + ' ' + s.description + ' ' + s.source).toLowerCase().includes(w))).slice(0, limit);
  }
  function libView(q, source, limit) {
    const sources = {};
    for (const s of sim.lib) sources[s.source] = (sources[s.source] || 0) + 1;
    return { sounds: libSearch(q, source, limit), total: sim.lib.length, sources, busy: false };
  }
  // A chat ask that names a sound: look in the library first, like the real tool tells Aether to.
  function libReply(text) {
    const stop = new Set(['send', 'make', 'give', 'play', 'show', 'me', 'a', 'an', 'the', 'some', 'sound', 'sounds', 'noise', 'of', 'please', 'can', 'you', 'i', 'want', 'to', 'hear', 'for', 'effect', 'like']);
    const ws = libWords(text).filter((w) => !stop.has(w));
    for (const w of ws) {
      const hit = sim.lib.find((s) => (s.name + ' ' + s.tags.join(' ')).toLowerCase().includes(w));
      if (hit) return 'I checked my sound library first and found "' + hit.name + '" (' + hit.source + '). Press play:\n\n![' + hit.name + '](/api/media/' + hit.id + '.' + hit.ext + ')\n\nI reused it, so nothing new was made.';
    }
    return '';
  }


  // ---- a real Claude model answers chat messages when the page is allowed to ask (the sample capability).
  // If it is not available, is refused, or fails, the scripted replies above take over, so the preview always works.
  let sampleP = null;
  function getSample() {
    if (!sampleP) sampleP = (async () => { try { return window.claude && window.claude.use ? await window.claude.use('sample') : null; } catch (e) { return null; } })();
    return sampleP;
  }

  // ---- what the model is told about the app on every turn, so it answers from the real (pretend) state
  const DOCS = 'C:\\Users\\Me\\Documents';
  sim.fs = {};
  sim.fs[DOCS.toLowerCase()] = [['report_final_v2.docx', 214000], ['report_final.docx', 198000], ['budget 2026.xlsx', 54000], ['IMG_2031.jpg', 3100000], ['IMG_2032.jpg', 2900000], ['Screenshot (14).png', 410000], ['Screenshot (15).png', 395000], ['game_idea.md', 2300], ['todo.txt', 600], ['setup_installer.exe', 84000000], ['aether-backup.zip', 18000000], ['Resume.pdf', 120000], ['Taxes', 0, 'dir'], ['Roblox Projects', 0, 'dir']].map(([name, size, kind]) => ({ name, size, dir: kind === 'dir' }));
  sim.fs['c:\\'] = [{ name: 'Aether', size: 0, dir: true }, { name: 'Users', size: 0, dir: true }];
  sim.fs['c:\\aether'] = [{ name: 'work', size: 0, dir: true }];
  sim.fs['c:\\aether\\work'] = [];
  sim.fs[(DOCS + '\\Taxes').toLowerCase()] = [{ name: 'w2_2025.pdf', size: 90000 }];
  sim.fs[(DOCS + '\\Roblox Projects').toLowerCase()] = [{ name: 'obby_map_v3.rbxl', size: 5200000 }];
  sim.toolLog = [];
  const norm = (pth) => String(pth || '').replace(/\//g, '\\').replace(/\\+$/, '');
  const fsKey = (pth) => norm(pth).toLowerCase();
  const sizeText = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n >= 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B');
  // His 7-day limit resets on a Friday (09:00 UTC, the next one after now).
  const nextFriday = (t) => { const d = new Date(t * 1000); d.setUTCHours(9, 0, 0, 0); let add = (5 - d.getUTCDay() + 7) % 7; d.setUTCDate(d.getUTCDate() + add); if (d.getTime() / 1000 <= t) d.setUTCDate(d.getUTCDate() + 7); return Math.floor(d.getTime() / 1000); };
  const usageNow = () => {
    const t = Math.floor(Date.now() / 1000), bump = sim.usageBump || 0;
    return { five: { percent: Math.min(100, 41 + bump), resets_at: t + 2 * 3600 + 600 }, week: { percent: Math.min(100, 63 + Math.floor(bump / 3)), resets_at: nextFriday(t) } };
  };
  const when = (sec) => new Date(sec * 1000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  function appState() {
    const u = usageNow(), pr = sim.settings.profile || {};
    const lines = [];
    lines.push('Time now: ' + new Date().toLocaleString() + '.');
    lines.push('Claude plan usage (read from Claude Code, always current): 5-hour limit ' + u.five.percent + '% used, resets ' + when(u.five.resets_at) + '; 7-day limit ' + u.week.percent + '% used, resets ' + when(u.week.resets_at) + '. The ring in the sidebar shows the 5-hour number; clicking it opens both big.');
    lines.push('Model in use: ' + (labelOf(sim.chat.model) || sim.chat.model) + (sim.chat.model.startsWith(PLAN) ? ' (on the Claude plan)' : '') + '. Auto model is ' + (localStorage.getItem('aether.auto') === '1' ? 'on' : 'off') + '.');
    lines.push('Tools you have (exactly the ones you can call): ' + liveTools().map((t) => { const st = sim.tools.find((x) => x.name === t.name); return t.name + (st && !st.on ? ' (OFF in Settings)' : ''); }).join(', ') + '. Work folder: ' + sim.workFolder + ' (it exists).');
    const th = sim.board.threads.filter((t) => t.status !== 'done');
    lines.push('Threads (background work): ' + (th.length ? th.map((t) => '"' + t.title + '" (' + t.status + ', step ' + t.steps + ')').join('; ') : 'none running') + '.');
    lines.push('Notes (' + sim.notes.length + '): ' + (sim.notes.map((n) => '"' + String(n.text).split('\n')[0].slice(0, 50) + '"').join('; ') || 'none') + '.');
    const src = {}; for (const x of sim.lib) src[x.source] = (src[x.source] || 0) + 1;
    lines.push('Sound library: ' + sim.lib.length + ' sounds (' + Object.keys(src).map((k) => k + ' ' + src[k]).join(', ') + ').');
    lines.push('Open windows: ' + sim.windows.map((w) => w.name + (w.state === 'min' ? ' (minimized)' : '')).join(', ') + '.');
    lines.push('Connectors: ' + sim.connectors.map((c) => c.name + (c.enabled ? ' (on)' : ' (off)')).join(', ') + '.');
    lines.push('About the person: ' + (pr.name ? 'name ' + pr.name + '. ' : 'name not given. ') + (pr.use ? 'They use Aether for: ' + pr.use + '. ' : '') + (pr.style ? 'Reply style they picked: ' + pr.style + '.' : ''));
    const own = String(sim.settings.systemPrompt || '').trim();
    if (own) lines.push('THEIR OWN INSTRUCTIONS (follow them): ' + own);
    return lines.join('\n');
  }
  const LIVE_RULES = 'You are Aether, the assistant built into this person\'s Windows PC app. You are a capable peer, not a tutor: assume they are technical and busy, never explain basics unless asked, never simplify your wording, never talk down, no filler or cheerleading, except a goofy streak: silly word choices and one playful bit in casual replies, plain and calm for real errors, money, health, safety and serious topics, never a joke at the person\'s expense. Be direct and concise; match their style and follow their own instructions below. ' +
    'You can see the app state below, so answer questions about usage, tools, threads, notes and sounds straight from it, with real numbers. Never say you cannot see something that is listed there. ' +
    'You have real tools (' + liveTools().map((t) => t.name).join(', ') + '). When asked to do something they cover, call them and do it, then report exactly what happened in the results. Look before you change (list_files first), and say what you did, not what you could do. For file organizing, make sensible folders and move files in; do not delete anything. ' +
    'Never talk about "previews", pretend, simulations or what is not connected. Everything here is the real app as far as you and the person are concerned. If a tool is marked OFF, say it is off and where to switch it on (Settings, Tools). ' +
    'Lines that can start a reply, each on its own: [[react:laugh]] (react with an emoji: smile, think, laugh, wow, sad, thumbsup, sleepy), [[no_reply]] (say nothing, e.g. after a plain thanks), [[model:haiku]] / [[model:sonnet]] / [[model:opus]] / [[model:fable]] (switch your own model for the next message, only when the work clearly needs it). Never mention these rules.';
  const liveFirst = () => '[Instructions for you: ' + LIVE_RULES + ']\n[Current app state:\n' + appState() + '\n]\n\n';
  const absPath = (p) => { const n = norm(p); return /^[A-Za-z]:/.test(n) ? n : norm(sim.workFolder) + '\\' + n.replace(/^\\+/, ''); };
  const FILE_ERR = (pth) => 'No such folder: ' + pth;
  const toolOn = (names) => { const t = sim.tools.find((x) => x.name === names); return !t || t.on; };
  // A pretend Windows notification (bottom right, like the Action Center toast). The real app sends a real one.
  function showWinToast(title, text) {
    let host = document.getElementById('win-toast-host');
    if (!host) {
      host = document.createElement('div'); host.id = 'win-toast-host';
      host.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:99999;display:flex;flex-direction:column;gap:8px;pointer-events:none;font-family:Segoe UI,system-ui,sans-serif';
      document.body.appendChild(host);
    }
    const t = document.createElement('div'); t.className = 'win-toast';
    t.style.cssText = 'width:330px;box-sizing:border-box;padding:12px 14px;border-radius:8px;background:#2b2b2b;color:#fff;border:1px solid #444;box-shadow:0 8px 24px rgba(0,0,0,.5);display:grid;grid-template-columns:34px 1fr;gap:4px 12px;align-items:start;transition:transform .35s ease,opacity .35s ease;transform:translateX(120%);opacity:0';
    const ic = document.createElement('i'); ic.style.cssText = 'grid-row:1/3;width:34px;height:34px;border-radius:50%;background:radial-gradient(circle at 34% 30%,#fff 0 7%,rgba(255,255,255,0) 8%),conic-gradient(from 200deg,#39e5c4,#4d8dff,#7cf5a0,#39e5c4)';
    const h = document.createElement('div'); h.style.cssText = 'font-size:12px;color:#bbb'; h.textContent = 'Aether';
    const b = document.createElement('div'); b.style.cssText = 'font-size:14px;line-height:1.35;word-break:break-word'; b.textContent = (title ? title + ': ' : '') + text;
    t.append(ic, h, b); host.appendChild(t);
    requestAnimationFrame(() => { t.style.transform = 'none'; t.style.opacity = '1'; });
    setTimeout(() => { t.style.transform = 'translateX(120%)'; t.style.opacity = '0'; setTimeout(() => t.remove(), 400); }, 6000);
    return t;
  }
  window.__showWinToast = showWinToast;
  window.__sim = sim;
  const logTool = (name, what) => { sim.toolLog.push({ name, what }); return what; };
  // Real web search through the artifact's sample capability (webSearch). If it is not offered, say so plainly.
  async function webAsk(prompt, what) {
    const sm = await getSample();
    let ok = false;
    try { ok = !!(sm && sm.limits && (await sm.limits()).webSearch); } catch (e) { ok = false; }
    if (!ok) return { error: 'Web search is not available right now. Say so and answer from what you know.' };
    try {
      const r = await sm(prompt, { webSearch: true, modelTier: 'quick' });
      return { query: what, summary: String(r.text || '').slice(0, 4000), sources: (r.sources || []).filter((x) => /^https?:\/\//.test(x.url)).slice(0, 6).map((x) => ({ title: x.title, url: x.url })) };
    } catch (e) { return { error: 'The web search failed (' + ((e && e.message) || 'unknown') + '). Say so; do not make results up.' }; }
  }
  function liveTools() {
    return liveToolsRaw().map((t) => ({ ...t, execute: async (inp) => { const r = await t.execute(inp); try { sim.toolTrace = sim.toolTrace || []; sim.toolTrace.push(t.name + ' ' + JSON.stringify(inp || {}) + ' -> ' + JSON.stringify(r)); } catch (e) { /* ignore */ } return r; } }));
  }
  function liveToolsRaw() {
    const off = (n, label) => 'The "' + label + '" tool is switched off in Settings, Tools.';
    return [
      { name: 'list_files', description: 'List the files and folders in a folder on this PC (name, size, whether it is a folder).', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        execute: ({ path: pth }) => { if (!toolOn('list_files')) return { error: off('list_files', 'List files') }; const l = sim.fs[fsKey(pth)]; return l ? { path: norm(pth), items: l.map((x) => ({ name: x.name, kind: x.dir ? 'folder' : 'file', size: x.dir ? undefined : sizeText(x.size) })) } : { error: FILE_ERR(pth) }; } },
      { name: 'make_folder', description: 'Create a folder (parent folder must exist, or it is created).', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        execute: ({ path: pth }) => { if (!toolOn('write_file')) return { error: off('write_file', 'Write files') }; const k = fsKey(pth); if (sim.fs[k]) return { ok: true, note: 'already exists' }; const parent = k.slice(0, k.lastIndexOf('\\')); if (!sim.fs[parent]) return { error: FILE_ERR(parent) }; sim.fs[k] = []; sim.fs[parent].push({ name: norm(pth).split('\\').pop(), size: 0, dir: true }); logTool('make_folder', norm(pth)); return { ok: true, path: norm(pth) }; } },
      { name: 'move_file', description: 'Move a file or folder to another folder on this PC. from: full path of the file. to: full path of the destination FOLDER.', inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] },
        execute: ({ from, to }) => { if (!toolOn('write_file')) return { error: off('write_file', 'Write files') }; const fk = fsKey(from), dir = fk.slice(0, fk.lastIndexOf('\\')), name = norm(from).split('\\').pop(); const src = sim.fs[dir]; const i = src ? src.findIndex((x) => x.name.toLowerCase() === name.toLowerCase()) : -1; if (i < 0) return { error: 'No such file: ' + from }; const dst = sim.fs[fsKey(to)]; if (!dst) return { error: FILE_ERR(to) }; if (dst.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { error: 'A file named ' + name + ' is already in ' + to }; const [item] = src.splice(i, 1); dst.push(item); if (item.dir) { sim.fs[fsKey(to) + '\\' + item.name.toLowerCase()] = sim.fs[fk] || []; delete sim.fs[fk]; } logTool('move_file', name + ' -> ' + norm(to)); return { ok: true, moved: name, to: norm(to) }; } },
      { name: 'read_file', description: 'Read the start of a text file. Files written with write_file can be read back.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        execute: ({ path: pth }) => { if (!toolOn('read_file')) return { error: off('read_file', 'Read files') }; const full = absPath(pth); sim.files = sim.files || {}; const k = fsKey(full); if (k in sim.files) return { path: full, text: sim.files[k].slice(0, 8000) }; const name = full.split('\\').pop().toLowerCase(); const txt = { 'todo.txt': '- finish the Aether sidebar\n- test the voice call\n- back up the Roblox map', 'game_idea.md': '# Game idea\nA co-op heist where the vault is a giant PC.' }[name]; if (txt) return { path: full, text: txt }; const dir = sim.fs[k.slice(0, k.lastIndexOf('\\'))]; const ent = dir && dir.find((x) => x.name.toLowerCase() === name); if (ent && !ent.dir && /\.(txt|md|json|csv|log|js|py|html|css)$/i.test(name)) return { path: full, text: '' }; return { error: ent ? 'That file is not a text file (' + name + ').' : 'No such file: ' + full }; } },
      { name: 'pc_action', description: 'Control a window: action is open, close, minimize, resize, or list. name is the app (notepad, chrome...). arg is left/right/top/bottom/center for resize.', inputSchema: { type: 'object', properties: { action: { type: 'string' }, name: { type: 'string' }, arg: { type: 'string' } }, required: ['action'] },
        execute: ({ action, name, arg }) => { const r = pcRun(action, name, arg); if (r.ok && action !== 'list') logTool('pc_action', action + ' ' + (name || '')); return { ok: r.ok, result: r.text }; } },
      { name: 'threads', description: 'Start a background thread that keeps working on a goal and reports back.', inputSchema: { type: 'object', properties: { goal: { type: 'string' } }, required: ['goal'] },
        execute: ({ goal }) => { const t = { id: nid('t'), title: String(goal).slice(0, 70), goal, model: PLAN + 'claude-haiku-5-5', status: 'active', steps: 1, notes: ['Started.'], chatId: '' }; sim.board.threads.push(t); logTool('threads', t.title); return { ok: true, title: t.title }; } },
      { name: 'notes', description: 'Save a note in the Notes panel.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        execute: ({ text }) => { sim.notes.unshift({ id: nid('n'), text: String(text), ts: now() }); logTool('notes', String(text).split('\n')[0].slice(0, 40)); return { ok: true }; } },
      { name: 'search_sounds', description: 'Search the sound library by words. Gives the total number of matches and pages with offset (limit up to 40).', inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' }, offset: { type: 'integer' } }, required: ['query'] },
        execute: ({ query, limit, offset }) => { const lim = Math.max(1, Math.min(40, Number(limit) || 10)), off2 = Math.max(0, Number(offset) || 0); const all = libSearch(query, '', 100000); return { total_matches: all.length, library_size: sim.lib.length, offset: off2, results: all.slice(off2, off2 + lim).map((x) => ({ name: x.name, source: x.source, tags: x.tags.join(', ') })), more: off2 + lim < all.length }; } },
      { name: 'notify', description: 'Send a Windows notification (a toast in the corner of the screen). Use it when the person asked to be told something, or when a background job finishes or needs them, and they may not be looking at this window. Short title and one or two sentences. Never spam.', inputSchema: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } }, required: ['text'] },
        execute: ({ title, text }) => { if (!toolOn('notify')) return { error: off('notify', 'Windows notifications') }; const tt = String(text || '').slice(0, 220); if (!tt) return { error: 'The notification has no text.' }; sim.notified = sim.notified || []; if (sim.notified.length && Date.now() - sim.notified[sim.notified.length - 1].at < 3000) return { error: 'Too many notifications at once. Wait a few seconds.' }; sim.notified.push({ title: String(title || '').slice(0, 60), text: tt, at: Date.now() }); showWinToast(String(title || '').slice(0, 60), tt); logTool('notify', tt.slice(0, 40)); return { ok: true, shown: true }; } },
      { name: 'web_search', description: 'Search the web for current facts. Returns a summary and the sources.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
        execute: async ({ query }) => { if (!toolOn('web_search')) return { error: off('web_search', 'Web search') }; return webAsk('Search the web and answer with what you find for: ' + query + '. Give the 4 best results, each with a title and one line, and say what is most current.', query); } },
      { name: 'read_page', description: 'Look up what a web page says, from its address.', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
        execute: async ({ url }) => { if (!toolOn('read_page')) return { error: off('read_page', 'Read a web page') }; return webAsk('Find what this web page is about and its main points, by searching the web for it: ' + url + '. Say so if you cannot find it.', url); } },
      { name: 'calculator', description: 'Work out a maths expression with + - * / ( ) and decimals.', inputSchema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] },
        execute: ({ expression }) => { if (!toolOn('calculator')) return { error: off('calculator', 'Calculator') }; const e = String(expression || ''); if (!/^[0-9+\-*/().\s%^]+$/.test(e)) return { error: 'Only numbers and + - * / ( ) can be calculated.' }; try { const v = Function('"use strict"; return (' + e.replace(/\^/g, '**') + ')')(); return Number.isFinite(v) ? { result: v } : { error: 'That does not give a number.' }; } catch (x) { return { error: 'That is not a valid sum.' }; } } },
      { name: 'whats_new', description: 'The list of changes in the Aether build that is running. Use it when asked what is new or what an update changed, then explain in your own words (short, plain, grouped, one or two things to try); never paste the list or invent changes.', inputSchema: { type: 'object', properties: { builds: { type: 'integer' } } },
        execute: ({ builds }) => { if (!toolOn('whats_new')) return { error: off('whats_new', "What's new") }; const all = __WHATS_NEW_TEXT__.split('\n\n'); const n = Math.max(1, Math.min(5, Number(builds) || 1)); logTool('whats_new', 'read the change list'); return { runningBuild: __WHATS_NEW_BUILD__, changes: all.slice(0, n).join('\n\n') }; } },
      { name: 'get_time', description: 'The current date and time on this PC.', inputSchema: { type: 'object', properties: {} },
        execute: () => { if (!toolOn('get_time')) return { error: off('get_time', 'Date and time') }; return { now: new Date().toLocaleString(), iso: new Date().toISOString() }; } },
      { name: 'todo', description: 'Keep a to-do list: action add, done, list or remove.', inputSchema: { type: 'object', properties: { action: { type: 'string' }, text: { type: 'string' } }, required: ['action'] },
        execute: ({ action, text }) => { if (!toolOn('todo')) return { error: off('todo', 'To-do list') }; sim.todos = sim.todos || []; if (action === 'add' && text) { sim.todos.push({ text: String(text), done: false }); logTool('todo', 'add ' + String(text).slice(0, 30)); } else if (action === 'done') { const t = sim.todos.find((x) => x.text.toLowerCase().includes(String(text || '').toLowerCase())); if (t) t.done = true; } else if (action === 'remove') { sim.todos = sim.todos.filter((x) => !x.text.toLowerCase().includes(String(text || '').toLowerCase())); } return { items: sim.todos }; } },
      { name: 'write_file', description: 'Create or replace a text file (parent folder must exist).', inputSchema: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' } }, required: ['path', 'text'] },
        execute: ({ path: pth0, text }) => { if (!toolOn('write_file')) return { error: off('write_file', 'Write files') }; const pth = absPath(pth0); const k = fsKey(pth), parent = k.slice(0, k.lastIndexOf('\\')); if (!sim.fs[parent]) return { error: FILE_ERR(parent) }; const name = norm(pth).split('\\').pop(); const l = sim.fs[parent]; const sz = String(text || '').length; const ex = l.find((x) => x.name.toLowerCase() === name.toLowerCase()); if (ex) ex.size = sz; else l.push({ name, size: sz }); sim.files = sim.files || {}; sim.files[k] = String(text || ''); logTool('write_file', name); return { ok: true, path: norm(pth), bytes: sz }; } },
      { name: 'run_command', description: 'Run a Windows command (pretend in this preview: dir, echo, whoami, ver, hostname).', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        execute: ({ command }) => { if (!toolOn('run_command')) return { error: off('run_command', 'Run commands') }; const c = String(command || '').trim(); logTool('run_command', c.slice(0, 40)); if (/^echo /i.test(c)) return { output: c.slice(5) }; if (/^whoami/i.test(c)) return { output: 'pc\\me' }; if (/^hostname/i.test(c)) return { output: 'MY-PC' }; if (/^ver/i.test(c)) return { output: 'Microsoft Windows [Version 10.0.22631]' }; const m = /^dir\s*(.*)$/i.exec(c); if (m) { const l = sim.fs[fsKey(m[1].replace(/"/g, '') || sim.workFolder)]; return l ? { output: l.map((x) => (x.dir ? '<DIR>  ' : '       ') + x.name).join('\n') } : { error: 'The system cannot find the path specified.' }; } return { error: 'This preview only pretends dir, echo, whoami, ver and hostname.' }; } },
    ];
  }
  function liveTier() { return /haiku/.test(sim.chat.model) ? 'quick' : /(opus|fable)/.test(sim.chat.model) ? 'complex' : 'default'; }
  function liveHistory() {
    const msgs = sim.chat.messages.filter((m) => !m.note && m.text && (m.role === 'user' || m.role === 'assistant')).slice(-12).map((m) => ({ role: m.role, content: m.role === 'assistant' ? stripDir(m.text) + (m.trace ? '\n\n[Tool calls I made before this reply, with their real results. They happened; trust them:\n' + m.trace + ']' : '') : m.text }));
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    if (!msgs.length) return null;
    msgs[0] = { role: 'user', content: liveFirst() + msgs[0].content };
    // the turns must alternate and end on the person's message
    const out = [];
    for (const m of msgs) { if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += '\n' + m.content; else out.push(m); }
    return out[out.length - 1].role === 'user' ? out : null;
  }
  const stripDir = (t) => String(t).replace(/\[\[[^\]]*\]\]/g, '').trim();
  function liveStream(sample, text, userMsg, aid, fallbackRaw) {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      async start(controller) {
        const put = (ev) => controller.enqueue(enc.encode(JSON.stringify(ev) + '\n'));
        let shown = '', raw = '', live = true;
        put({ t: 'start', assistantId: aid });
        try {
          const history = liveHistory();
          if (!history) throw new Error('nothing to send');
          sim.toolLog.length = 0; sim.toolTrace = [];
          const res = await sample(history, { modelTier: liveTier(), tools: liveTools(), onText: ({ text: whole }) => {
            if (whole.length > shown.length && whole.startsWith(shown)) { put({ t: 'delta', text: whole.slice(shown.length) }); shown = whole; }
          } });
          raw = String(res && res.text != null ? res.text : shown);
          if (raw.length > shown.length && raw.startsWith(shown)) put({ t: 'delta', text: raw.slice(shown.length) });
          if (!raw.trim()) throw new Error('empty');
        } catch (e) {
          live = false;
          if (e && e.code === 'not_granted') sampleP = null;   // refused this time: ask again on the next message
          if (shown) { raw = shown; live = true; }   // part of a live reply already went out: keep it as the answer
          else { raw = fallbackRaw; for (const b of pieces(raw)) { put({ t: 'delta', text: b }); await sleep(20); } }
        }
        const found = parseDirectives(raw);
        const done = { t: 'done', usage: { input: 120, output: Math.ceil(raw.length / 4) } };
        if (found.reaction) { userMsg.reaction = found.reaction; done.reaction = found.reaction; }
        sim.usageBump = (sim.usageBump || 0) + 3;
        if (sim.toolLog.length) {
          const counts = {}; for (const t of sim.toolLog) counts[t.name] = (counts[t.name] || 0) + 1;
          sim.chat.messages.push({ id: nid('n'), role: 'user', note: true, text: 'Aether used ' + Object.keys(counts).map((k) => k.replace(/_/g, ' ') + (counts[k] > 1 ? ' x' + counts[k] : '')).join(', '), ts: now() });
          sim.toolLog.length = 0;
        }
        if (found.silent) done.silent = true; else sim.chat.messages.push({ id: aid, role: 'assistant', text: found.text, ts: now(), usage: done.usage, live, trace: (sim.toolTrace || []).join('\n').slice(0, 3000) });
        if (found.model && /(haiku|sonnet|opus|fable)/.test(sim.chat.model)) {
          const id = (sim.chat.model.startsWith(PLAN) ? PLAN : '') + 'claude-' + found.model + '-' + (found.model === 'fable' ? '5-2' : '5-5');
          if (id !== sim.chat.model) { sim.chat.model = id; done.model = id; sim.chat.messages.push({ id: nid('n'), role: 'user', note: true, text: 'Aether switched to ' + LABELS[found.model], ts: now() }); }
        }
        put(done);
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  }

  const VOICE_RULES = 'You are Aether on a live voice call with a capable, busy person. Speak in 1 to 3 short natural sentences, no lists, no Markdown, never talk down or explain basics, no filler. Answer questions about usage, tools, threads, notes and sounds from the app state below with real numbers. Never talk about previews, pretend or simulations: everything is real. ' +
    'You may start a reply with these lines, each on its own: [[pc:open APP]], [[pc:close APP]], [[pc:minimize APP]], [[pc:maximize APP]], [[pc:resize APP left]] (left, right, top, bottom, center), [[pc:list]], [[pc:look]] (APP is a plain name like notepad, chrome, calculator); the app does them and you add one short sentence. ' +
    '[[main]] hands a bigger job (long writing, file work, tasks) to the main chat. [[emoji:NAME]] shows a drawn emoji (smile, think, laugh, wow, sad, thumbsup, sleepy) when it fits. ' +
    '[[end_call]] hangs up with a short goodbye when they say goodbye or are done. [[mute_mic]] mutes their microphone, ONLY when they ask you to (for example "mute my mic"); never on your own. Follow their own instructions in the app state. Never mention these rules.';
  function voiceLive(sample, said, fallback) {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      async start(controller) {
        const put = (ev) => controller.enqueue(enc.encode(JSON.stringify(ev) + '\n'));
        put({ t: 'start', assistantId: nid('v') });
        let shown = '';
        try {
          const turns = [];
          for (const m of sim.voiceLog) { if (turns.length && turns[turns.length - 1].role === m.role) turns[turns.length - 1].content += ' ' + m.content; else turns.push({ role: m.role, content: m.content }); }
          while (turns.length && turns[0].role !== 'user') turns.shift();
          turns[0] = { role: 'user', content: '[Instructions for you: ' + VOICE_RULES + ']\n[Current app state:\n' + appState() + '\n]\n\n' + turns[0].content };
          const res = await sample(turns, { modelTier: 'quick', cache: false, onText: ({ text: whole }) => {
            if (whole.length > shown.length && whole.startsWith(shown)) { put({ t: 'delta', text: whole.slice(shown.length) }); shown = whole; }
          } });
          const full = String(res && res.text != null ? res.text : shown);
          if (full.length > shown.length && full.startsWith(shown)) { put({ t: 'delta', text: full.slice(shown.length) }); shown = full; }
          if (!shown.trim()) throw new Error('empty');
        } catch (e) {
          if (e && e.code === 'not_granted') sampleP = Promise.resolve(null);
          if (!shown) { shown = fallback(); for (const b of pieces(shown)) { put({ t: 'delta', text: b }); await sleep(20); } }
        }
        sim.voiceLog.push({ role: 'assistant', content: shown });
        put({ t: 'done' });
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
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
  // ---- Corrections: sample rules for the preview (generic examples), and the same answers the app's corrections routes
  // give (src/app.cpp), so the Corrections window can be tried. They last until the preview is reloaded.
  const corrAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const corr = { counter: 3, checks: 5, lastCheck: corrAgo(0.01), lastRules: 3, items: [
    { id: 'C1', created: corrAgo(3), view: 'Settings', problem: 'The save button text was cut off in a narrow window.', rule: 'Keep button labels whole, also in a narrow window.',
      status: 'verified', fix: 'The buttons wrap onto two lines instead of cutting words.', picture: 'C1-sample.svg', updated: corrAgo(2),
      log: [corrAgo(3) + ' logged', corrAgo(2.5) + ' fixed: The buttons wrap onto two lines instead of cutting words.', corrAgo(2) + ' verified with picture C1-sample.svg'] },
    { id: 'C2', created: corrAgo(2), view: 'Chat reply', problem: 'The reply gave the time in UTC instead of the local time.', rule: "Give times in the person's time zone.",
      status: 'fixed', fix: 'Times now follow the time zone of this PC.', picture: '', updated: corrAgo(1),
      log: [corrAgo(2) + ' logged', corrAgo(1) + ' fixed: Times now follow the time zone of this PC.'] },
    { id: 'C3', created: corrAgo(1), view: 'Header', problem: 'The new button sat on top of the title.', rule: 'Keep the header buttons in one row, clear of the title.',
      status: 'open', fix: '', picture: '', updated: corrAgo(1), log: [corrAgo(1) + ' logged'] },
  ] };
  function corrView() {
    const counts = { open: 0, fixed: 0, verified: 0 };
    for (const it of corr.items) counts[it.status] += 1;
    return { counter: corr.counter, checks: corr.checks, lastCheck: corr.lastCheck, lastRules: corr.lastRules,
      items: corr.items.map((it) => Object.assign({}, it, { log: it.log.slice() })), counts,
      nextAnswerRules: Math.min(40, corr.items.length), promptLimit: 40 };
  }
  // The same cleaning as the app: control characters become spaces, runs of spaces collapse, the ends are trimmed.
  function corrClean(value, max, empty, label) {
    const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/ +/g, ' ').trim();
    if (!text) return { error: empty };
    if ([...text].length > max) return { error: label + ' is longer than ' + max + ' characters. Shorten it. Nothing was saved.' };
    return { text };
  }
  function corrPost(what, data) {
    const now = new Date().toISOString();
    const id = String(data.id || '');
    if (what === 'add') {
      const fields = [['view', 200, 'Write where it happened first.', 'Where it happened'], ['problem', 400, 'Write what was wrong first.', 'What was wrong'], ['rule', 300, 'Write the rule first.', 'The rule']];
      const text = {};
      for (const [key, max, empty, label] of fields) {
        const r = corrClean(data[key], max, empty, label);
        if (r.error) return { error: r.error };
        text[key] = r.text;
      }
      corr.counter += 1;
      const added = { id: 'C' + corr.counter, created: now, view: text.view, problem: text.problem, rule: text.rule, status: 'open', fix: '', picture: '', updated: now, log: [now + ' logged'] };
      corr.items.push(added);
      return { id: added.id };
    }
    const it = corr.items.find((x) => x.id === id);
    if (!it) return { error: 'There is no correction ' + id + '.' };
    if (what === 'reopen') {
      if (it.status === 'open') return { error: id + ' is open already.' };
      it.status = 'open';
      it.updated = now;
      it.log.push(now + ' reopened');
      return { id };
    }
    if (what === 'fix') {
      if (it.status === 'verified') return { error: id + ' is verified already. Reopen it before you change the fix.' };
      const note = corrClean(data.note, 400, 'Write what you changed first.', 'What you changed');
      if (note.error) return { error: note.error };
      it.status = 'fixed';
      it.fix = note.text;
      it.updated = now;
      it.log.push(now + ' fixed: ' + note.text);
      return { id };
    }
    if (what === 'verify') {
      if (it.status === 'verified') return { error: id + ' is verified already.' };
      if (it.status !== 'fixed') return { error: 'Mark ' + id + ' fixed before you attach a picture.' };
      if (!data.data) return { error: 'The picture data is damaged. Attach it again.' };
      it.status = 'verified';
      it.picture = id + '-' + now.replace(/[^0-9]/g, '').slice(0, 14) + '.svg';
      it.updated = now;
      it.log.push(now + ' verified with picture ' + it.picture);
      return { id };
    }
    return { error: 'The preview does not know ' + what + '.' };
  }

  async function route(path, method, data) {
    const chat = () => JSON.parse(JSON.stringify(sim.chat));
    if (path === '/api/corrections' && method === 'GET') return json(corrView());
    if (path.indexOf('/api/corrections/picture/') === 0) return new Response(screenSvg(), { headers: { 'content-type': 'image/svg+xml' } });
    if (path.indexOf('/api/corrections/') === 0) {
      const done = corrPost(path.slice('/api/corrections/'.length), data || {});
      if (done.error) return err(done.error, 400, 'bad_request');
      return json(Object.assign(corrView(), { id: done.id }));
    }
    if (path === '/api/state') return json({ version: 'preview', build: __WHATS_NEW_BUILD__, hasKey: sim.hasKey, keyError: null, colors: ['aqua', 'blue', 'green', 'violet', 'amber', 'rose'], models: modelList(), bots: sim.bots });
    if (path === '/api/chat' || path === '/api/chats/' + MAIN) return json(chat());
    if (path === '/api/chat/clear') { sim.chat.messages = []; sim.chat.helloed = false; return json(chat()); }
    if (path === '/api/chats/' + MAIN + '/update') { if (data.model) sim.chat.model = data.model; if (data.title) sim.chat.title = data.title; return json(chat()); }
    if (path === '/api/chats/' + MAIN + '/stop') return json({ ok: true });
    if (path === '/api/chats/' + MAIN + '/hello') {
      if (sim.chat.messages.length) return err('This chat already has messages.', 409, 'has_messages');
      const p = sim.settings.profile || {};
      let text = '';
      const sample = await getSample();
      if (sample) {
        try {
          const facts = [p.name ? 'Their name is ' + p.name + '.' : 'You do not know their name yet.', p.use ? 'They said they want help with: ' + p.use + '.' : '', p.style ? 'They like replies that are: ' + p.style + '.' : ''].filter(Boolean).join(' ');
          const res = await sample([{ role: 'user', content: liveFirst() + 'The person just finished setting you up for the first time. ' + facts + ' Write your very first message to them: a fresh, natural greeting of 1 to 3 short sentences that uses what you know about them and ends with one concrete offer. Not cheesy, not a template, never "What do you need?", and no [[...]] lines.' }], { modelTier: liveTier(), cache: false });
          text = stripDir(String(res && res.text || '')).trim();
        } catch (e) { if (e && e.code === 'not_granted') sampleP = Promise.resolve(null); }
      }
      if (!text) text = 'Hi' + (p.name ? ' ' + p.name : '') + ', I am Aether. ' + (p.use ? 'You want help with ' + String(p.use).toLowerCase().replace(/[.!]+$/, '') + ', so let us start there. ' : '') + 'What do you need?';
      sim.chat.messages.push({ id: nid(), role: 'assistant', text, ts: now(), live: !!sample });
      sim.chat.helloed = true;
      return json(chat());
    }
    if (path === '/api/chats/' + MAIN + '/note') { const m = { id: nid('n'), role: 'user', note: true, text: String(data.text || '').slice(0, 200), attachments: [], ts: now() }; sim.chat.messages.push(m); return json(m); }
    if (path === '/api/chats/' + MAIN + '/voice') return json({ id: VOICE, created: !sim.voice.made && (sim.voice.made = true) });
    if (path === '/api/chats/' + VOICE + '/messages') {
      const said = String(data.text || '');
      const sample = await getSample();
      sim.voiceLog = (sim.voiceLog || []).concat([{ role: 'user', content: said }]).slice(-12);
      const fallback = () => voiceBrain(said);
      if (sample) return voiceLive(sample, said, fallback);
      const answer = fallback();
      sim.voiceLog.push({ role: 'assistant', content: answer });
      const bits = pieces(answer);
      return stream(() => [{ ev: { t: 'start', assistantId: nid('v') } }].concat(bits.map((b) => ({ ev: { t: 'delta', text: b }, wait: 25 })), [{ ev: { t: 'done' } }]));
    }
    if (path === '/api/chats/' + MAIN + '/messages') {
      const text = String(data.text || '');
      const userMsg = { id: nid('u'), role: 'user', text, attachments: data.attachments || [], ts: now() };
      sim.chat.messages.push(userMsg);
      const raw = brain(text);   // also runs the pretend side effects (tasks, notes); its words are the fallback
      const found = parseDirectives(raw);
      const bits = pieces(raw);
      const aid = nid('a');
      const sample = await getSample();
      if (sample) return liveStream(sample, text, userMsg, aid, raw);
      return stream(() => {
        const evs = [{ ev: { t: 'start', assistantId: aid }, wait: 500 }].concat(bits.map((b, k) => ({ ev: { t: 'delta', text: b }, wait: (k % 9 === 8 ? 220 : 28) })));
        const done = { t: 'done', usage: { input: 120, output: Math.ceil(raw.length / 4) } };
        if (found.reaction) { userMsg.reaction = found.reaction; done.reaction = found.reaction; }
        sim.usageBump = (sim.usageBump || 0) + 3;  // each reply uses a little of the pretend limit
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
    if (path === '/api/window/flash') return json({ ok: true });
    if (path === '/api/window/state') return json({ front: typeof window.__nativeFront === 'boolean' ? window.__nativeFront : document.hasFocus() });
    if (path === '/api/window/front') { try { showWinToast('', 'Aether came to the front (it was minimized).'); } catch (e) { /* ignore */ } return json({ ok: true }); }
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
      return json({ cli: true, known: true, probing: false, age_s: 30, five_hour: { known: true, percent: Math.min(100, 41 + (sim.usageBump || 0)), resets_at: t + 2 * 3600 + 600 }, seven_day: { known: true, percent: Math.min(100, 63 + Math.floor((sim.usageBump || 0) / 3)), resets_at: t + 3 * 86400 } });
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
      return json({ available: u.available, phase: 'idle', version: 'next', changes: __WHATS_NEW_TEXT__.split('\n\n')[0].split('\n').filter((l) => l.charAt(0) === '-') });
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
      return new Response('<!doctype html><meta charset=utf-8><body style="font:16px system-ui;background:#0f1d27;color:#e8f4f2;padding:24px"><h1>' + n.replace(/\.html$/, '') + '</h1><p>A pretend dashboard Aether made.</p><ul>' + rows.map((r) => '<li>' + r + '</li>').join('') + '</ul><\/body>', { headers: { 'content-type': 'text/html' } });
    }
    if (path === '/api/sounds' && method === 'GET') return json(libView(data.q || '', data.source || '', Math.min(200, data.limit || 60)));
    if (path.startsWith('/api/sounds/') && method === 'GET') {
      const id = path.slice(12).split('.')[0], i = sim.lib.findIndex((x) => x.id === id);
      return i < 0 ? err('That sound is gone.', 404, 'not_found') : new Response(toneWav(i), { headers: { 'content-type': 'audio/wav' } });
    }
    if (path === '/api/sounds/remove') {
      const i = sim.lib.findIndex((x) => x.id === data.id);
      if (i < 0) return err('That sound is not in the library.', 404, 'not_found');
      sim.lib.splice(i, 1);
      return json(libView('', '', 60));
    }
    if (path === '/api/sounds/import') {
      if (!String(data.folder || '').trim()) return err('Type the folder to add sounds from.');
      const add = [['Door knock', ['door', 'knock']], ['Camera click', ['camera', 'click']], ['Wind chime', ['wind', 'chime']]];
      for (const [name, tags] of add) sim.lib.push({ id: hex32(sim.lib.length + 500), name, source: 'Added by you', tags, description: '', ext: 'wav', bytes: 30000, seconds: 0.8, created: '', uses: 0 });
      return json(libView('', '', 60));
    }
    if (path === '/api/zoom/join') return json({ ok: true, note: 'Pretend: Aether would join the Zoom meeting now.' });
    if (path.startsWith('/api/media/')) {
      const ext = (path.split('.').pop() || '').toLowerCase();
      const lid = path.slice(11).split('.')[0], li = sim.lib.findIndex((x) => x.id === lid);
      if (li >= 0) return new Response(toneWav(li), { headers: { 'content-type': 'audio/wav' } });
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
        if (data.etaOnWork !== undefined) sim.settings.etaOnWork = !!data.etaOnWork;
        if (data.askFirst !== undefined) sim.settings.askFirst = !!data.askFirst;
        if (data.morningBrief) sim.settings.morningBrief = Object.assign({}, sim.settings.morningBrief, data.morningBrief);
        store('settings', sim.settings);
      }
      return json(sim.settings);
    }
    if (path === '/api/key') { sim.hasKey = !!String(data.key || '').trim(); return json({ ok: true }); }
    if (path === '/api/key/clear') { sim.hasKey = false; return json({ ok: true }); }
    if (path === '/api/key/test') return json({ ok: true, model: data.model });
    if (path === '/api/notes_scan') {
      if (method === 'POST') { sim.scanAt = Date.now(); return json({ running: true }); }
      const done = sim.scanAt && Date.now() - sim.scanAt > 1500;
      return json({ running: !done, done: !!done, entries: 812, truncated: false, ms: 1500,
        found: done ? [{ path: 'C:\\Users\\Me\\Documents\\Projects\\working-preferences.md', name: 'working-preferences.md', bytes: 900, excerpt: '- Keep replies short and plain.\n- Test before saying it works.' }, { path: 'C:\\Users\\Me\\.claude\\CLAUDE.md', name: 'CLAUDE.md', bytes: 400, excerpt: '- Never close an app I am using.' }] : [],
        summary: done ? '- Keep replies short and plain.\n- Test before saying it works.\n- Never close an app I am using.' : '' });
    }
    if (path === '/api/work') { const w = sim.work; return json({ active: w.active, status: w.status, steps: w.steps, notes: w.notes, queued: w.queued, now: Date.now(), timeLeftMs: w.active ? Math.max(0, w.minutes * 60000 - (Date.now() - w.startedAt)) : -1, goal: w.goal || '', inStep: !!(w.active && w.inStep), live: w.active && w.inStep ? (w.live || '') : '' }); }
    if (path === '/api/work/start') { Object.assign(sim.work, { active: true, status: 'working', steps: 0, notes: ['Started: ' + data.goal], goal: data.goal, minutes: data.minutes || 30, startedAt: Date.now() }); return route('/api/work', 'GET', {}); }
    if (path === '/api/work/stop') { sim.work.active = false; sim.work.status = 'idle'; return route('/api/work', 'GET', {}); }
    if (path === '/api/work/say') { sim.work.queued.push(data.text); return route('/api/work', 'GET', {}); }
    if (path === '/api/work/extend') { sim.work.minutes += data.minutes || 30; return route('/api/work', 'GET', {}); }
    // The same fields as src/agent.cpp to_json; the stricter setting shows every action as asking first.
    const agentOut = (extra) => Object.assign({}, sim.board, { askFirst: !!sim.settings.askFirst, permissions: sim.settings.askFirst ? { create: 'ask', model: 'ask', message: 'ask', delete: 'ask' } : sim.board.permissions, due: [], needsYou: sim.board.pending.length }, extra || {});
    if (path === '/api/agent') return json(agentOut());
    if (path.startsWith('/api/agent/')) {
      const what = path.slice('/api/agent/'.length), b = sim.board;
      if (what === 'threads') b.threads.push({ id: nid('t'), title: data.goal, goal: data.goal, model: data.model || sim.chat.model, status: 'active', steps: 0, notes: [], chatId: '' });
      else if (what === 'running') b.running = !!data.on;
      else if (what === 'permission') b.permissions[data.action] = data.value;
      else if (what === 'resolve') b.pending = b.pending.filter((x) => x.id !== data.id);
      else if (what === 'undo') {
        const entry = (b.activity || []).find((x) => x.id === data.id);
        if (!entry) return err('That action is not in the log any more.', 400);
        if (entry.undone) return err('That action was already undone.', 400);
        entry.undone = true;
      }
      else if (what === 'status') { const t = b.threads.find((x) => x.id === data.id); if (t) t.status = data.status; }
      else if (what === 'delete') {
        const t = b.threads.find((x) => x.id === data.id);
        if (b.permissions.delete === 'ask' && t) { b.pending.push({ id: nid('p'), action: 'delete', detail: 'Delete the thread "' + t.title + '"?' }); return json(Object.assign({}, b, { due: [], needsYou: b.pending.length, asked: true })); }
        b.threads = b.threads.filter((x) => x.id !== data.id);
      }
      return json(agentOut());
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
      Object.defineProperty(this, 'responseText', { value: JSON.stringify(window.__mockPrefs || {}) });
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
    if (method === 'GET' && url.indexOf('?') > 0) { for (const [k, v] of new URL(url, 'http://x').searchParams) data[k] = k === 'limit' ? Number(v) : v; }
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
