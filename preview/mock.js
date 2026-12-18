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
    settings: { profile: {}, systemPrompt: '', memoryBudgetMb: 8192, morningBrief: { enabled: false, hour: 8, minute: 0 } },
    connectors: [
      { id: 'cs1', name: 'Coreshell notes', type: 'coreshell', vault: 'C:\\Users\\Stormblazer\\Documents\\Projects\\Coreshell\\Vault', command: '', args: '', url: '', hasToken: false, enabled: true, toolModes: {}, kind: 'notes' },
      { id: 'c1', name: 'Files', type: 'stdio', command: 'npx', args: '-y @modelcontextprotocol/server-filesystem C:\\Users\\Me\\Documents', url: '', hasToken: false, enabled: false, toolModes: {}, kind: 'files' },
    ],
    asks: [], answers: {},
    tools: [['web_search', 'Web search', false, true], ['read_page', 'Read a web page', false, true], ['calculator', 'Calculator', false, true],
      ['get_time', 'Date and time', false, true], ['notes', 'Notes', false, true], ['todo', 'To-do list', false, true], ['list_files', 'List files', false, true],
      ['read_file', 'Read files', false, true], ['write_file', 'Write files', true, false], ['run_command', 'Run commands', true, false], ['threads', 'Threads', false, true], ['send_file', 'Send files', false, true], ['zoom_join', 'Join Zoom meetings', true, false]]
      .map(([name, label, risky, on]) => ({ name, label, about: label + ' for Aether.', risky, on })),
    workFolder: 'C:\\Aether\\work',
    bots: [{ id: LIGHTNING, name: 'Aether', color: 'aqua', model: PLAN + 'claude-sonnet-5-5', builtin: 'lightning', instructions: '' }],
    chat: { id: MAIN, botId: LIGHTNING, model: PLAN + 'claude-sonnet-5-5', title: 'Aether', messages: [], helloed: false },
    voice: { id: VOICE, messages: [] },
    board: { running: true, permissions: { create: 'allow', model: 'allow', message: 'allow', delete: 'ask' }, threads: [], archived: [], pending: [] },
    windows: [{ name: 'Notes', state: 'normal', where: 'center' }, { name: 'Chrome', state: 'normal', where: 'center' }],
    uploads: {},
    work: { active: false, status: 'idle', steps: 0, notes: [], queued: [], startedAt: 0, minutes: 0 },
    hear: { id: 0, state: 'idle', startedAt: 0, auto: false, monitor: false, text: '', say: null },
    sayQueue: [],
    level: 0,
  };
  window.AetherPreview = { sim };

  const modelList = () => {
    const out = ['haiku', 'sonnet', 'opus', 'fable'].map((k) => ({ id: PLAN + 'claude-' + k + '-' + (k === 'fable' ? '5-2' : '5-5'), label: LABELS[k], note: 'Your Claude plan, through Claude Code on this PC' }));
    if (sim.hasKey) for (const k of ['haiku', 'sonnet', 'opus', 'fable']) out.push({ id: 'claude-' + k + '-' + (k === 'fable' ? '5-2' : '5-5'), label: LABELS[k], note: k === 'haiku' ? 'fastest' : k === 'sonnet' ? 'balanced' : k === 'opus' ? 'most capable' : 'latest' });
    return out;
  };
  const labelOf = (id) => LABELS[(String(id).match(/(haiku|sonnet|opus|fable)/) || [])[1]] || id;

  // ---- what Aether says (a script, not a model)
  const NOTES = ['Shopping list: oat milk, batteries, a birthday card.', 'Ideas: a space-themed typing game, a tiny weather widget.'];
  function brain(text) {
    const reply = brain0(text);
    const own = (sim.settings.systemPrompt || '').trim();
    if (!own || /^\[\[react|^\[\[model/.test(reply)) return reply;
    return '*(your own instructions are on: "' + own.replace(/\s+/g, ' ').slice(0, 70) + (own.length > 70 ? '...' : '') + '". The real Aether follows them; this preview only shows that they were sent.)*\n\n' + reply;
  }
  function brain0(text) {
    const t = text.toLowerCase();
    if (/^comment on /.test(t) || /pin \d+ \(at/.test(t)) return 'Got your pins. In the real Aether I look at the whole picture and a close-up ring around each spot, then do what each comment says. This preview has no model that can see pictures, but your pins and their close-ups were sent for real.';
    if (/(send|show|give) me (a |the )?(picture|image|photo|screenshot)|screenshot/.test(t)) return 'Here is a picture I made. Click it to put a numbered circle on any spot and comment on it:\n\n![sunset-house.svg](/api/uploads/' + DEMO_PIC + ')';
    if (/sound|noise|beep|jingle|play me/.test(t) && /(send|make|give|play|show)/.test(t) && libReply(text)) return libReply(text);
    if (/sound|noise|beep|jingle|play me/.test(t) && /(send|make|give|play|show)/.test(t)) return 'I made a short rising sound and kept it in my sound library as "Rising beep". Press play:\n\n![rising-beep.wav](/api/media/' + DEMO_MEDIA + '.wav)\n\nAnd the notes from earlier as a file:\n\n![shopping-notes.txt](/api/media/' + DEMO_MEDIA + '.txt)';
    if (/search.*notes|coreshell|my vault|in my notes/.test(t) && sim.connectors.some((c) => c.kind === 'notes' && c.enabled)) return 'I searched your Coreshell notes. Three notes match:\n\n1. Projects/Aether.md: "Chat app for Storm. Zoom is planned."\n2. Projects/Farside.md: "A C++ game."\n3. Home.md: "See [[Aether]]."\n\nWant me to read one, or add a line to it? (Writing asks you first.)';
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
    if (/notes/.test(t)) return 'You have two notes:\n\n- ' + NOTES.join('\n- ');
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

  // ---- pictures, sounds and files Aether can "send" (made here, so the preview needs no files)
  const DEMO_PIC = 'a'.repeat(32), DEMO_MEDIA = 'b'.repeat(32);
  function demoSvg() {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#27406f"/><stop offset="1" stop-color="#e98a4f"/></linearGradient></defs><rect width="900" height="600" fill="url(#g)"/><circle cx="660" cy="190" r="80" fill="#ffd36b"/><rect y="400" width="900" height="200" fill="#2d6a4a"/><rect x="190" y="270" width="150" height="190" fill="#b94141"/><polygon points="170,270 265,190 360,270" fill="#6b2a2a"/><rect x="240" y="350" width="50" height="110" fill="#f0e2c0"/><text x="24" y="570" fill="#eaf7f3" font-family="sans-serif" font-size="22">sunset-house.svg (made by the preview)</text></svg>';
  }
  function demoWav() {
    const rate = 22050, n = Math.round(rate * 1.2), pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) { const t = i / rate, f = 520 + 380 * Math.min(1, t * 2.2); pcm[i] = Math.round(9000 * Math.sin(2 * Math.PI * f * t) * Math.exp(-2.6 * t)); }
    const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, pcm[i], true);
    return new Uint8Array(buf);
  }
  function sniffType(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
    if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif';
    return 'image/png';
  }
  const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

  // ---- connectors: what the real server reports (state, tools and what happens when each is used)
  const NOTE_TOOLS = [['search_notes', 'Search Storm\'s Coreshell notes.', true], ['read_note', 'Read one Coreshell note in full.', true], ['list_notes', 'List the notes and folders in one Coreshell folder.', true],
    ['create_note', 'Create a new note in the Coreshell vault. Asks first.', false], ['edit_note', 'Change one piece of a Coreshell note. A copy is kept. Asks first.', false], ['append_to_note', 'Add text to the end of a Coreshell note. A copy is kept. Asks first.', false]];
  const FILE_TOOLS = [['read_file', 'Read a file inside the allowed folder.', true], ['list_directory', 'List a folder.', true], ['write_file', 'Write a file. Replaces an older one.', false]];
  const connView = () => ({ connectors: sim.connectors.map((c) => {
    const out = Object.assign({}, c); delete out.kind; delete out.readyAt;
    if (!c.enabled) return Object.assign(out, { state: 'off', error: '', serverName: '', tools: [] });
    if (c.readyAt && Date.now() < c.readyAt) return Object.assign(out, { state: 'starting', error: '', serverName: '', tools: [] });
    const list = c.kind === 'notes' ? NOTE_TOOLS : c.kind === 'files' ? FILE_TOOLS : FILE_TOOLS.slice(0, 2);
    return Object.assign(out, { state: 'ready', error: '', serverName: c.kind === 'notes' ? 'Coreshell notes' : 'Demo server', tools: list.map(([name, description, ro]) => ({ name, description, readOnly: ro, mode: (c.toolModes || {})[name] || (ro ? 'allow' : 'ask') })) });
  }) });
  const modeOf = (conn, tool, ro) => (conn.toolModes || {})[tool] || (ro ? 'allow' : 'ask');

  // ---- the routes
  const json = (value, code) => new Response(JSON.stringify(value), { status: code || 200, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const err = (msg, code, kind) => json({ error: msg, code: kind }, code || 400);
  function stream(events, gap) {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({
      async start(controller) {
        try {
          for (const e of events()) { await sleep(e.wait || 0); if (e.gate) await e.gate(); controller.enqueue(enc.encode(JSON.stringify(e.ev) + '\n')); if (e.after) e.after(); }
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
      const sheets = (data.attachments || []).filter((a) => /-sheet-\d+-of-\d+\.jpg$/.test(a.name || ''));
      const wantsNote = /(create|make|save|write|add) (a )?note/.test(text.toLowerCase()) && sim.connectors.some((c) => c.kind === 'notes' && c.enabled);
      let raw = brain(text);
      if (sheets.length) raw = 'I got your video as ' + sheets.length + (sheets.length === 1 ? ' contact sheet' : ' contact sheets') + ': one frame per second, 20 frames on each sheet, every frame stamped with its time. The real Aether looks at them to tell what happens. This preview has no model that can see pictures, but the sheets are real. Click one in your message to open it.';
      let gate = null, allowed = true;
      if (wantsNote) {
        const ask = { id: nid('ask'), connector: 'Coreshell notes', tool: 'create_note', summary: 'path="Ideas/Dev Days", content="A 2D game developer sim."' };
        sim.asks.push(ask);
        gate = () => new Promise((resolve) => { const t = setInterval(() => { if (ask.id in sim.answers) { clearInterval(t); allowed = sim.answers[ask.id]; resolve(); } }, 200); });
        raw = null;
      }
      const found = parseDirectives(raw || 'x');
      const bits = pieces(raw || 'x');
      const aid = nid('a');
      if (gate) {
        const ask = sim.asks[sim.asks.length - 1];
        return stream(() => {
          const evs = [{ ev: { t: 'start', assistantId: aid }, wait: 400 }, { ev: { t: 'delta', text: 'I would like to save that as a note. ' }, wait: 200 }, { ev: { t: 'delta', text: '' }, wait: 0, gate }];
          const finalText = () => (allowed ? 'I asked first, you said yes, so I made the note: Created Ideas/Dev Days.md. A copy of any note I change is kept.' : 'You said no, so I did not change anything.');
          evs.push({ ev: { t: 'delta', get text() { return finalText(); } }, wait: 100 });
          evs.push({ ev: { t: 'done', usage: { input: 150, output: 40 } }, wait: 50, after: () => sim.chat.messages.push({ id: aid, role: 'assistant', text: 'I would like to save that as a note. ' + finalText(), ts: now(), usage: { input: 150, output: 40 } }) });
          void ask;
          return evs;
        });
      }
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
    if (path.startsWith('/api/uploads/')) {
      const id = path.slice(13);
      if (id === DEMO_PIC) return new Response(demoSvg(), { headers: { 'content-type': 'image/svg+xml' } });
      const kept = sim.uploads[id];
      if (kept && kept.bytes) return new Response(kept.bytes, { headers: { 'content-type': kept.type } });
      return new Response(screenSvg(), { headers: { 'content-type': 'image/svg+xml' } });
    }
    if (path === '/api/media/' || path.startsWith('/api/media/')) {
      const ext = path.split('.').pop();
      const lid = path.slice(11).split('.')[0];
      const li = sim.lib.findIndex((x) => x.id === lid);
      if (li >= 0) return new Response(toneWav(li), { headers: { 'content-type': 'audio/wav' } });
      if (ext === 'wav') return new Response(demoWav(), { headers: { 'content-type': 'audio/wav' } });
      return new Response('Shopping list: oat milk, batteries, a birthday card.\n(a file made by the preview)', { headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' } });
    }
    if (path === '/api/uploads') {
      const id = nid('up');
      let bytes = null, type = 'image/png';
      try { bytes = fromBase64(String(data.data || '')); type = sniffType(bytes); } catch (e) { bytes = null; }
      sim.uploads[id] = bytes ? { bytes, type } : true;
      return json({ id, name: data.name, mediaType: type });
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
    if (path === '/api/zoom/join') {
      if (!/^https:\/\/([a-z0-9-]+\.)?(zoom\.us|zoomgov\.com)\/j\/\d{9,11}/.test(String(data.link || ''))) return err('That is not a Zoom meeting link.');
      return json({ opened: true });
    }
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
    if (path === '/api/connectors' && method === 'GET') return json(connView());
    if (path === '/api/connectors/asks') return json({ asks: sim.asks.filter((a) => !(a.id in sim.answers)) });
    if (path === '/api/connectors/answer') { sim.answers[data.id] = !!data.allow; if (data.allow && data.always) { const a = sim.asks.find((x) => x.id === data.id); const c = a && sim.connectors.find((x) => x.name === a.connector); if (c) c.toolModes[a.tool] = 'allow'; } return json({ ok: true }); }
    if (path === '/api/connectors' && method === 'POST') {
      const type = data.type || 'stdio';
      if (!data.name || String(data.name).length > 40) return err('Give the server a name of up to 40 letters or numbers.');
      if (type === 'http' && !/^https:\/\/[^\s@]+$/.test(data.url || '')) return err('Give the web address of the server, starting with https:// (no spaces, no name or password in it).');
      if (type === 'stdio' && !data.command) return err('Give the command that starts the server, up to 260 characters.');
      const c = { id: nid('c'), name: data.name, type, command: type === 'stdio' ? data.command : '', args: data.args || '', url: type === 'http' ? data.url : '', hasToken: !!data.token, enabled: false, toolModes: {}, kind: 'other' };
      sim.connectors.push(c);
      return json(c);
    }
    if (path === '/api/connectors/enable') { const c = sim.connectors.find((x) => x.id === data.id); if (!c) return err('There is no such connector.'); c.enabled = !!data.on; c.readyAt = data.on ? Date.now() + 1200 : 0; return json(connView()); }
    if (path === '/api/connectors/tool') { const c = sim.connectors.find((x) => x.id === data.id); if (!c) return err('There is no such connector.'); if (data.mode) c.toolModes[data.tool] = data.mode; else delete c.toolModes[data.tool]; return json(connView()); }
    if (path === '/api/connectors/remove') { sim.connectors = sim.connectors.filter((c) => c.id !== data.id); return json(connView()); }
    if (path === '/api/tools') {
      if (method === 'POST') {
        if (data.workFolder !== undefined) { if (!/^[A-Za-z]:\\/.test(data.workFolder)) return err('Type the full path, like C:\\Aether\\work.'); sim.workFolder = data.workFolder; }
        for (const [n, on] of Object.entries(data.on || {})) { const t = sim.tools.find((x) => x.name === n); if (t) t.on = !!on; }
      }
      return json({ tools: sim.tools, workFolder: sim.workFolder, defaultWorkFolder: 'C:\\Aether\\work' });
    }
    if (path === '/api/settings') {
      if (method === 'POST') {
        if (typeof data.systemPrompt === 'string') { if (data.systemPrompt.length > 20000) return err('Your instructions must be text, up to 20000 characters.'); sim.settings.systemPrompt = data.systemPrompt.replace(/\r\n/g, '\n').trim(); }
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
  const PHRASES = ['What is two plus two?', 'Please open my notes and read them to me', 'Open notepad', 'Put notepad on the left', 'Close notepad', 'What is on my screen?', 'Tell me a story', 'Start a task to watch my downloads', 'This is a hard problem', 'Bye for now'];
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
