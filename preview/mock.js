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

  // ---- the sound library (names, tags and descriptions are the real ones; the preview plays a made-up tone for each)
  const LIB_ROWS = [["Brawl Bots: Hit (light)","Brawl Bots",["brawl","bots","game","impact","punch","hit","light"],"A light jab when one bot hits another.","wav"],["Brawl Bots: Hit (heavy)","Brawl Bots",["brawl","bots","game","impact","punch","hit","heavy"],"A heavy thump with a metal clank when one bot hits another.","wav"],["Brawl Bots: Hit (smash)","Brawl Bots",["brawl","bots","game","impact","punch","hit","smash"],"A huge smash with a long low ring when one bot hits another.","wav"],["Brawl Bots: Whoosh 1","Brawl Bots",["brawl","bots","game","movement","whoosh","swing","air"],"An airy swing sound, size 1 of 3.","wav"],["Brawl Bots: Whoosh 2","Brawl Bots",["brawl","bots","game","movement","whoosh","swing","air"],"An airy swing sound, size 2 of 3.","wav"],["Brawl Bots: Whoosh 3","Brawl Bots",["brawl","bots","game","movement","whoosh","swing","air"],"An airy swing sound, size 3 of 3.","wav"],["Brawl Bots: Thud 1","Brawl Bots",["brawl","bots","game","impact","thud","heavy","fall"],"A deep body-fall thud, size 1 of 3.","wav"],["Brawl Bots: Thud 2","Brawl Bots",["brawl","bots","game","impact","thud","heavy","fall"],"A deep body-fall thud, size 2 of 3.","wav"],["Brawl Bots: Thud 3","Brawl Bots",["brawl","bots","game","impact","thud","heavy","fall"],"A deep body-fall thud, size 3 of 3.","wav"],["Brawl Bots: Block clank","Brawl Bots",["brawl","bots","game","impact","metal","block","defend"],"A short metal clank when a bot blocks a hit.","wav"],["Brawl Bots: Jump","Brawl Bots",["brawl","bots","game","movement","jump"],"A quick rising chirp when a bot jumps.","wav"],["Brawl Bots: Land","Brawl Bots",["brawl","bots","game","movement","land","thud"],"A small soft thump when a bot lands.","wav"],["Brawl Bots: Dash","Brawl Bots",["brawl","bots","game","movement","dash","whoosh"],"A fast airy swish for a dash.","wav"],["Brawl Bots: Boom","Brawl Bots",["brawl","bots","game","explosion","boom","impact"],"A medium explosion boom with a low thump.","wav"],["Brawl Bots: Quake","Brawl Bots",["brawl","bots","game","explosion","earthquake","rumble"],"A long deep rumble, like the ground shaking.","wav"],["Brawl Bots: Deny","Brawl Bots",["brawl","bots","game","ui","error","deny","buzz"],"Two low buzzes meaning \"not allowed\".","wav"],["Brawl Bots: Guard break","Brawl Bots",["brawl","bots","game","impact","glass","break","shatter"],"Glassy shards and a falling tone when a guard breaks.","wav"],["Brawl Bots: Rebound","Brawl Bots",["brawl","bots","game","impact","bounce","metal"],"A bouncy metal impact when an attack is knocked back.","wav"],["Brawl Bots: Overdrive start","Brawl Bots",["brawl","bots","game","power","charge","rise","energy"],"A rising charge-up with a noisy burst when a bot goes overdrive.","wav"],["Brawl Bots: Overdrive end","Brawl Bots",["brawl","bots","game","power","down","fall","energy"],"A short falling tone when overdrive ends.","wav"],["Brawl Bots: Round start","Brawl Bots",["brawl","bots","game","jingle","fight","announcer","start"],"A two-note arcade beep that opens a round.","wav"],["Brawl Bots: Fight!","Brawl Bots",["brawl","bots","game","jingle","fight","start","chord"],"A bright chord with a noise hit and a low thump: the fight begins.","wav"],["Brawl Bots: K.O.","Brawl Bots",["brawl","bots","game","impact","knockout","lose","big"],"A huge low hit with a long metal ring: a robot is knocked out.","wav"],["Brawl Bots: Crowd cheer","Brawl Bots",["brawl","bots","game","crowd","cheer","applause","win"],"A crowd roaring with a few sparkles on top.","wav"],["Brawl Bots: Menu click","Brawl Bots",["brawl","bots","game","ui","click","button"],"A tiny square-wave click for buttons.","wav"],["Brawl Bots: Menu hover","Brawl Bots",["brawl","bots","game","ui","hover","tick"],"A very quiet tick when the mouse moves over something.","wav"],["Brawl Bots: Menu back","Brawl Bots",["brawl","bots","game","ui","back","button"],"A short falling blip for going back.","wav"],["Brawl Bots: Equip part","Brawl Bots",["brawl","bots","game","ui","equip","metal","click"],"Three metal clicks, like bolting a part on.","wav"],["Brawl Bots: Locked","Brawl Bots",["brawl","bots","game","ui","error","locked"],"A low dull blip: this is locked.","wav"],["Brawl Bots: Reward","Brawl Bots",["brawl","bots","game","jingle","reward","win","sparkle"],"A rising five-note sparkle for a reward.","wav"],["Brawl Bots: Victory fanfare","Brawl Bots",["brawl","bots","game","jingle","win","victory","fanfare"],"A short arcade victory tune.","wav"],["Brawl Bots: Defeat","Brawl Bots",["brawl","bots","game","jingle","lose","defeat","sad"],"Four falling notes: you lost.","wav"],["Brawl Bots: Start","Brawl Bots",["brawl","bots","game","ui","start","power","rise"],"A rising saw sweep and a chord when a game starts.","wav"],["Brawl Bots: Teleport out: Glitch","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Digital stutter that falls away, then a solid thump.","wav"],["Brawl Bots: Teleport glitch burst: Glitch","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Glitch\" teleport. Digital stutter that falls away, then a solid thump.","wav"],["Brawl Bots: Teleport in: Glitch","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Digital stutter that falls away, then a solid thump.","wav"],["Brawl Bots: Teleport out: Shimmer","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Glassy sci-fi transporter sparkle with a soft chime.","wav"],["Brawl Bots: Teleport glitch burst: Shimmer","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Shimmer\" teleport. Glassy sci-fi transporter sparkle with a soft chime.","wav"],["Brawl Bots: Teleport in: Shimmer","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Glassy sci-fi transporter sparkle with a soft chime.","wav"],["Brawl Bots: Teleport out: Portal","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Air sucked away, then rushing back in with a soft landing.","wav"],["Brawl Bots: Teleport glitch burst: Portal","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Portal\" teleport. Air sucked away, then rushing back in with a soft landing.","wav"],["Brawl Bots: Teleport in: Portal","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Air sucked away, then rushing back in with a soft landing.","wav"],["Brawl Bots: Teleport out: Arcade","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Retro blips: a falling run out, a rising run in.","wav"],["Brawl Bots: Teleport glitch burst: Arcade","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Arcade\" teleport. Retro blips: a falling run out, a rising run in.","wav"],["Brawl Bots: Teleport in: Arcade","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Retro blips: a falling run out, a rising run in.","wav"],["Brawl Bots: Teleport out: Sub drop","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. A deep bass drop out and a heavy boom in.","wav"],["Brawl Bots: Teleport glitch burst: Sub drop","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Sub drop\" teleport. A deep bass drop out and a heavy boom in.","wav"],["Brawl Bots: Teleport in: Sub drop","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. A deep bass drop out and a heavy boom in.","wav"],["Brawl Bots: Teleport out: Static","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Old-TV power-off zap, crackle and an electric hum.","wav"],["Brawl Bots: Teleport glitch burst: Static","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Static\" teleport. Old-TV power-off zap, crackle and an electric hum.","wav"],["Brawl Bots: Teleport in: Static","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Old-TV power-off zap, crackle and an electric hum.","wav"],["Brawl Bots: Teleport out: Robot","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Metallic ring-mod buzz that wobbles away, then a clean ping.","wav"],["Brawl Bots: Teleport glitch burst: Robot","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Robot\" teleport. Metallic ring-mod buzz that wobbles away, then a clean ping.","wav"],["Brawl Bots: Teleport in: Robot","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Metallic ring-mod buzz that wobbles away, then a clean ping.","wav"],["Brawl Bots: Teleport out: Datamosh","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. A stuck chunk of sound repeats faster and faster until it rips apart.","wav"],["Brawl Bots: Teleport glitch burst: Datamosh","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Datamosh\" teleport. A stuck chunk of sound repeats faster and faster until it rips apart.","wav"],["Brawl Bots: Teleport in: Datamosh","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. A stuck chunk of sound repeats faster and faster until it rips apart.","wav"],["Brawl Bots: Teleport out: Bit rot","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. A harsh two-step tone sweeps down and crumbles into digital dust.","wav"],["Brawl Bots: Teleport glitch burst: Bit rot","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Bit rot\" teleport. A harsh two-step tone sweeps down and crumbles into digital dust.","wav"],["Brawl Bots: Teleport in: Bit rot","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. A harsh two-step tone sweeps down and crumbles into digital dust.","wav"],["Brawl Bots: Teleport out: Dial-up","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Modem chirps tumble out of order, then a screech lands with a thud.","wav"],["Brawl Bots: Teleport glitch burst: Dial-up","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Dial-up\" teleport. Modem chirps tumble out of order, then a screech lands with a thud.","wav"],["Brawl Bots: Teleport in: Dial-up","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Modem chirps tumble out of order, then a screech lands with a thud.","wav"],["Brawl Bots: Teleport out: Screen tear","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Sharp slices of noise and flickering zaps, like a broken video signal.","wav"],["Brawl Bots: Teleport glitch burst: Screen tear","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Screen tear\" teleport. Sharp slices of noise and flickering zaps, like a broken video signal.","wav"],["Brawl Bots: Teleport in: Screen tear","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Sharp slices of noise and flickering zaps, like a broken video signal.","wav"],["Brawl Bots: Teleport out: Corrupt","Brawl Bots",["brawl","bots","game","teleport","warp","out","scifi","glitch"],"Monarch vanishing. Out-of-tune notes jump around, drop out and fall silent.","wav"],["Brawl Bots: Teleport glitch burst: Corrupt","Brawl Bots",["brawl","bots","game","teleport","warp","glitch","burst","scifi"],"The bigger glitch-burst version of the \"Corrupt\" teleport. Out-of-tune notes jump around, drop out and fall silent.","wav"],["Brawl Bots: Teleport in: Corrupt","Brawl Bots",["brawl","bots","game","teleport","warp","in","land","scifi"],"Monarch landing. Out-of-tune notes jump around, drop out and fall silent.","wav"],["Brawl Bots: Weapon special: Rocket Knuckle","Brawl Bots",["brawl","bots","game","weapon","special","attack","rocket","knuckle"],"The special-attack sound of the Rocket Knuckle.","wav"],["Brawl Bots: Weapon special: Buzz Saw","Brawl Bots",["brawl","bots","game","weapon","special","attack","buzz","saw"],"The special-attack sound of the Buzz Saw.","wav"],["Brawl Bots: Weapon special: Plasma Blade","Brawl Bots",["brawl","bots","game","weapon","special","attack","plasma","blade"],"The special-attack sound of the Plasma Blade.","wav"],["Brawl Bots: Weapon special: Plasma Cannon","Brawl Bots",["brawl","bots","game","weapon","special","attack","plasma","cannon"],"The special-attack sound of the Plasma Cannon.","wav"],["Brawl Bots: Weapon special: Flame Jet","Brawl Bots",["brawl","bots","game","weapon","special","attack","flame","jet"],"The special-attack sound of the Flame Jet.","wav"],["Brawl Bots: Weapon special: Spin Drill","Brawl Bots",["brawl","bots","game","weapon","special","attack","spin","drill"],"The special-attack sound of the Spin Drill.","wav"],["Brawl Bots: Weapon special: Rocket Pod","Brawl Bots",["brawl","bots","game","weapon","special","attack","rocket","pod"],"The special-attack sound of the Rocket Pod.","wav"],["Brawl Bots: Weapon special: Arc Whip","Brawl Bots",["brawl","bots","game","weapon","special","attack","arc","whip"],"The special-attack sound of the Arc Whip.","wav"],["Brawl Bots: Weapon special: Thunder Hammer","Brawl Bots",["brawl","bots","game","weapon","special","attack","thunder","hammer"],"The special-attack sound of the Thunder Hammer.","wav"],["Brawl Bots: Weapon special: Volt Lance","Brawl Bots",["brawl","bots","game","weapon","special","attack","volt","lance"],"The special-attack sound of the Volt Lance.","wav"],["Brawl Bots: Weapon special: Nova Core","Brawl Bots",["brawl","bots","game","weapon","special","attack","nova","core"],"The special-attack sound of the Nova Core.","wav"],["Brawl Bots music: Menu","Brawl Bots",["brawl","bots","game","music","loop","menu"],"Calm minor-key menu loop with a soft pulse. About 10 seconds (4 bars) at 96 beats per minute.","mp3"],["Brawl Bots music: Scrap","Brawl Bots",["brawl","bots","game","music","loop","scrap"],"Mid-speed scrapyard groove. About 8 seconds (4 bars) at 126 beats per minute.","mp3"],["Brawl Bots music: Neon","Brawl Bots",["brawl","bots","game","music","loop","neon"],"Fast neon-city fight loop. About 7 seconds (4 bars) at 134 beats per minute.","mp3"],["Brawl Bots music: Forge","Brawl Bots",["brawl","bots","game","music","loop","forge"],"Heavy forge loop with metal clanks. About 8 seconds (4 bars) at 118 beats per minute.","mp3"],["Aether: Asks permission","Aether",["aether","interface","ui","ask","permission","question","popup"],"A soft two-note question when Aether needs a yes or no.","wav"],["Aether: Call ends","Aether",["aether","interface","ui","call","end","hang","up","voice"],"A falling chime when a voice call ends.","wav"],["Aether: Call starts","Aether",["aether","interface","ui","call","start","voice"],"A rising chime when a voice call starts.","wav"],["Aether: Done","Aether",["aether","interface","ui","done","finished","success","complete"],"A short bright confirmation when a job finishes.","wav"],["Aether: Soft error 1","Aether",["aether","interface","ui","error","soft","gentle"],"A gentle low blip for a small problem.","wav"],["Aether: Soft error 2","Aether",["aether","interface","ui","error","soft","gentle"],"A gentle low blip for a small problem, second pitch.","wav"],["Aether: Soft error 3","Aether",["aether","interface","ui","error","soft","gentle"],"A gentle low blip for a small problem, third pitch.","wav"],["Aether: Error","Aether",["aether","interface","ui","error","fail","wrong"],"A low double knock when something failed.","wav"],["Aether: Hover","Aether",["aether","interface","ui","hover","tick","button","ui"],"A tiny tick when the pointer moves over a button.","wav"],["Aether: Message received","Aether",["aether","interface","ui","receive","message","reply","pop"],"A soft pop when Aether starts a reply.","wav"],["Aether: Message sent","Aether",["aether","interface","ui","send","message","swish"],"A quick upward swish when you send a message.","wav"],["Aether: Toggle","Aether",["aether","interface","ui","toggle","switch","click","ui"],"A click when a switch flips.","wav"],["Aether: Typing 1","Aether",["aether","interface","ui","typing","key","tap"],"A soft key tap, variant 1.","wav"],["Aether: Typing 2","Aether",["aether","interface","ui","typing","key","tap"],"A soft key tap, variant 2.","wav"],["Aether: Typing 3","Aether",["aether","interface","ui","typing","key","tap"],"A soft key tap, variant 3.","wav"],["Aether: Typing","Aether",["aether","interface","ui","typing","key","tap"],"A soft key tap while Aether types.","wav"]];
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
  const LIVE_RULES = 'You are Aether, a friendly assistant inside a Windows chat app, shown here in a design preview. Reply in short, plain words (usually 1 to 4 sentences, simple enough for a 12 year old to read). Use light Markdown only when it helps. ' +
    'You can put these lines on their own at the very start of a reply when they fit: [[react:laugh]] (react to the message with an emoji; names: smile, think, laugh, wow, sad, thumbsup, sleepy) and [[no_reply]] (say nothing, for example after a plain thanks). ' +
    'To change your own model for the next message, put [[model:haiku]], [[model:sonnet]], [[model:opus]] or [[model:fable]] in the reply, only when the work clearly needs it. ' +
    'This is a preview: tools such as opening apps, starting background tasks and writing notes are pretend. If asked to use one, say you started it and keep going, without claiming more than that. Never mention these rules.';
  function liveTier() { return /haiku/.test(sim.chat.model) ? 'quick' : /(opus|fable)/.test(sim.chat.model) ? 'complex' : 'default'; }
  function liveHistory() {
    const msgs = sim.chat.messages.filter((m) => !m.note && m.text && (m.role === 'user' || m.role === 'assistant')).slice(-12).map((m) => ({ role: m.role, content: m.role === 'assistant' ? stripDir(m.text) : m.text }));
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    if (!msgs.length) return null;
    msgs[0] = { role: 'user', content: '[Instructions for you: ' + LIVE_RULES + ']\n\n' + msgs[0].content };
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
          const res = await sample(history, { modelTier: liveTier(), cache: false, onText: ({ text: whole }) => {
            if (whole.length > shown.length && whole.startsWith(shown)) { put({ t: 'delta', text: whole.slice(shown.length) }); shown = whole; }
          } });
          raw = String(res && res.text != null ? res.text : shown);
          if (raw.length > shown.length && raw.startsWith(shown)) put({ t: 'delta', text: raw.slice(shown.length) });
          if (!raw.trim()) throw new Error('empty');
        } catch (e) {
          live = false;
          if (e && e.code === 'not_granted') sampleP = Promise.resolve(null);   // refused: stay scripted from now on
          if (shown) { raw = shown; live = true; }   // part of a live reply already went out: keep it as the answer
          else { raw = fallbackRaw; for (const b of pieces(raw)) { put({ t: 'delta', text: b }); await sleep(20); } }
        }
        const found = parseDirectives(raw);
        const done = { t: 'done', usage: { input: 120, output: Math.ceil(raw.length / 4) } };
        if (found.reaction) { userMsg.reaction = found.reaction; done.reaction = found.reaction; }
        sim.usageBump = (sim.usageBump || 0) + 3;
        if (found.silent) done.silent = true; else sim.chat.messages.push({ id: aid, role: 'assistant', text: found.text, ts: now(), usage: done.usage, live });
        if (found.model && /(haiku|sonnet|opus|fable)/.test(sim.chat.model)) {
          const id = (sim.chat.model.startsWith(PLAN) ? PLAN : '') + 'claude-' + found.model + '-' + (found.model === 'fable' ? '5-2' : '5-5');
          if (id !== sim.chat.model) { sim.chat.model = id; done.model = id; sim.chat.messages.push({ id: nid('n'), role: 'user', note: true, text: 'Aether switched to ' + LABELS[found.model], ts: now() }); }
        }
        put(done);
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  }

  const VOICE_RULES = 'You are Aether on a live voice call. Speak in 1 to 3 short, natural sentences, no lists, no Markdown. This is a design preview, so PC actions are pretend. ' +
    'You may start a reply with these lines, each on its own: [[pc:open APP]], [[pc:close APP]], [[pc:minimize APP]], [[pc:maximize APP]], [[pc:resize APP left]] (left, right, top, bottom, center), [[pc:list]], [[pc:look]] (APP is a plain name like notepad, chrome, calculator); the app does them and you add one short sentence. ' +
    '[[main]] hands a bigger job to the main chat (use it for long writing, files or tasks). [[emoji:NAME]] shows a drawn emoji (smile, think, laugh, wow, sad, thumbsup, sleepy) when it fits. ' +
    '[[end_call]] hangs up with a short goodbye when the person says goodbye or is done. [[mute_mic]] mutes the person\'s microphone, ONLY when they ask you to (for example "mute my mic"); never on your own. Never mention these rules.';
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
          turns[0] = { role: 'user', content: '[Instructions for you: ' + VOICE_RULES + ']\n\n' + turns[0].content };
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
      let text = '';
      const sample = await getSample();
      if (sample) {
        try {
          const facts = [p.name ? 'Their name is ' + p.name + '.' : 'You do not know their name yet.', p.use ? 'They said they want help with: ' + p.use + '.' : '', p.style ? 'They like replies that are: ' + p.style + '.' : ''].filter(Boolean).join(' ');
          const res = await sample([{ role: 'user', content: '[Instructions for you: ' + LIVE_RULES + ']\n\nThe person just finished setting you up for the first time. ' + facts + ' Write your very first message to them: a fresh, warm greeting of 1 to 3 short sentences that uses what you know and ends with one easy question or offer. Do not use a template, do not say "What do you need?", and do not use any [[...]] lines.' }], { modelTier: liveTier(), cache: false });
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
