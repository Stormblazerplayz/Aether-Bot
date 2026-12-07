/* Aether page logic. Plain browser JavaScript: no modules, no libraries, and no network
 * calls except to this app's own server on 127.0.0.1.
 */
(function () {
  'use strict';

  const L = window.AetherLib;
  const TOKEN = document.querySelector('meta[name="aether-token"]').content;
  const MAX_FILES = 4;
  const MAX_BYTES = 5 * 1024 * 1024;
  const MAX_PIXELS = 8000; // Claude refuses an image longer than this on either side
  const ERROR_TITLES = {
    auth: 'Key problem', forbidden: 'Not allowed', model: 'Model not available', rate: 'Rate limit', credits: 'Out of credits',
    too_large: 'Too large', bad_request: 'Request refused', server: 'Claude is busy',
    network: 'Connection problem', connection: 'Connection problem', storage: 'Not saved',
    local_off: 'Local AI is off', local_missing: 'Model not installed', local_memory: 'Not enough memory', local: 'Local AI',
  };
  const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  const LIGHTNING_ID = '00000000000000000000000000000001';
  const SUGGESTIONS = {
    lightning: [
      ['Plan a small build', 'Plan a small app that tracks my daily habits, then build the first version.', 'build'],
      ['Explain it simply', 'Explain how HTTP caching works, with one small example.', 'idea'],
      ['Review some code', 'Review this function for bugs, then show a fixed version: ', 'code'],
    ],
    claude: [
      ['Brainstorm', 'Give me ten ideas for a weekend project, from easy to ambitious.', 'spark'],
      ['Help me write', 'Help me write a short, friendly message asking for ', 'write'],
      ['Teach me something', 'Teach me one surprising thing about space, then quiz me on it.', 'book'],
    ],
    other: [
      ['Say hello', 'Hi there. Tell me what you can help me with.', 'spark'],
      ['Ask a question', 'Explain this to me like I am twelve: ', 'idea'],
      ['Give me a task', 'Give me a small challenge to work on, and check my answer.', 'build'],
    ],
  };
  const ICON_PATHS = {
    build: 'M14.7 6.3a4 4 0 0 0-5.2 5.1l-6 6a1.8 1.8 0 0 0 2.6 2.6l6-6a4 4 0 0 0 5.1-5.2l-2.6 2.6-2.4-.6-.6-2.4z',
    idea: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z',
    code: 'M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6l-3 12',
    spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
    write: 'M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3zM14 7.5l3 3',
    book: 'M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 0 4 20.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v15h5.5a1.5 1.5 0 0 1 1.5 1.5z',
    check: 'M5 12.5 10 17.5 19 7.5',
    bang: 'M12 6v8M12 18h.01',
    up: 'M12 19V6M6.5 11.5 12 6l5.5 5.5',
    key: 'M14.5 9.5a4 4 0 1 1-1.2-2.8L21 7v3h-2v2h-3l-2.2 2.2',
    chip: 'M8 8h8v8H8zM10 3v3M14 3v3M10 18v3M14 18v3M3 10h3M3 14h3M18 10h3M18 14h3',
    list: 'M9 6h11M9 12h11M9 18h11M4 6l1.2 1.2L7 5.2M4 12l1.2 1.2L7 11.2M4 18l1.2 1.2L7 17.2',
    next: 'M5 12h13M12.5 6.5 18 12l-5.5 5.5',
    search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.3 15.3 20 20',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    thumbUp: 'M3 10h4v10H3zM7 10l4-7a2 2 0 0 1 3.4 1.8L13.6 9H19a2 2 0 0 1 2 2.3l-1.3 6.9A2 2 0 0 1 17.7 20H7',
    thumbDown: 'M21 14h-4V4h4zM17 14l-4 7a2 2 0 0 1-3.4-1.8L10.4 15H5a2 2 0 0 1-2-2.3l1.3-6.9A2 2 0 0 1 6.3 4H17',
  };
  const icon = (name) => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + ICON_PATHS[name] + '"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6.5 7l1 12h9l1-12"/></svg>';
  const ICON_EDIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3zM14 7.5l3 3"/></svg>';
  // The 15 icons a bot can wear are drawn by icons.js (2.5D art on a 24 x 24 grid); styles.css colours them.
  // The names and their order match config::kBotIcons in src/config.h.
  const BOT_ICON_NAMES = AetherIcons.LABELS;
  // A bot saved by an older Aether has no icon: it gets the one its kind always had.
  const iconOf = (bot) => (AetherIcons.NAMES.includes(bot.icon) ? bot.icon
    : bot.builtin === 'lightning' ? 'bolt' : bot.builtin === 'claude' ? 'spark' : 'robot');
  const MAX_TODOS = 40;
  const MAX_NEXT = 4; // buttons under a reply; the server keeps the same limits (src/proactive.h)
  const MAX_NEXT_CHARS = 80;
  const MAX_TODO_CHARS = 160;
  const WORK = window.AetherWork; // work time: the slider's values and the run's sums, from web/work.js
  const TEAMS = window.AetherTeams; // the team rules the server also has: the limits and the form checks, web/teams.js
  const R = window.AetherResearch; // Think and Search: what a reply shows besides its words, and the switches, web/research.js
  const V = window.AetherVoice; // Read aloud: what is said, and the Voice settings, web/voice.js (the page works without it)
  const CO = window.AetherCompanions; // ready-made bots to start from, and the rules for starter buttons, web/companions.js
  const DM = window.AetherDemos; // the fixed example conversations on the empty page (read-only), web/demos.js
  const SH = window.AetherShare; // a bot as a file, and a file read back into the editor, web/share.js
  const AA = window.AetherAgent; // the Console choice for every bot: its rules and sentences, web/agent.js
  const SK = window.AetherSkills; // the skill rules and the limits, as the engine has them, web/skills.js
  const AR = window.AetherRoutines; // the routine rules, limits and wording, as the engine has them, web/routines.js
  const PM = window.AetherPrompts; // a bot's words in the editor: the size meter, the default, and what Save sends, web/prompts.js
  const JB = window.AetherJobs; // how a to-do list stands, and tasks waiting on you, web/jobs.js
  const ME = window.AetherMemory;// the rules and the sentences for a bot's notes, as the engine has them, web/memory.js
  const AP = window.AetherPrefs; // the page's choices that outlast a restart: kept in the engine, web/prefs.js
  const PAL = window.AetherPalette; // the search box (Ctrl+K): what its rows are and how they are found, web/palette.js
  const WORK_KEY = 'aether.work.v1'; // the slider's position: 0 is Off, 1 to 480 minutes, 481 Continuous
  const RESEARCH_KEY = 'aether.research.v1'; // the Think and Search switches, as {"think":false,"search":false}
  const VOICE_KEY = 'aether.voice.v1'; // the Voice settings, as {"voice":"","rate":1,"auto":false}
  const TRY_KEY = 'try'; // the name of the sample that the Try button says; a reply is never called this
  const DRAFT_KEY = 'aether.draft.v1'; // unsent text by chat id, or by 'new:' and the bot id for a chat not made yet
  const INTRO_KEY = 'aether.intro.v1'; // chats whose introduction waits for a key
  const SOUND_KEY = 'aether.sound'; // mute and volume; web/sounds.js writes this one itself, and the page tells prefs when it has
  const DRAFT_MS = 300; // a draft is saved this long after the last key press...
  const DRAFT_LONGEST_MS = 2000; // ...and no key press waits longer than this to be saved, however long the typing goes on
  const DRAFT_MAX_CHARS = 50000; // longer text is not saved for the next visit: it is held in memory, for this one
  const MAX_HELD = 5; // how many of those long drafts are held at once; the oldest go first
  const DRAFT_TOTAL_CHARS = 300000; // all the drafts together, as saved; the oldest go first (the engine keeps up to 1 MB)
  const NOTICE_MS = 5000; // notices are asked for this often, while the page is visible
  const NOTICE_RETRY_MS = 30000; // after a look that failed, the next look waits this long
  const TOAST_MS = 6000; // a notice stays this long unless it is closed or clicked away
  const TOAST_MAX = 3; // at most this many notices on screen; the oldest goes first
  const MAX_TOAST_CHARS = 240;
  const MAX_TOAST_TITLE_CHARS = 80;
  const ORB_DONE_MS = 2500; // the orb in a chat shows "done" this long, then goes back to idle
  const ORB_WIDE = '(min-width: 640px)'; // the orb is 88 px at this width or wider, and 64 px below it
  const TOOL_COMMAND_CHARS = 300; // the longest test command; the same limit as the server (kTestCommandChars)
  const TOOL_SECONDS_MIN = 5; // a test run's time limit in whole seconds: the same limits as the server
  const TOOL_SECONDS_MAX = 600;
  const RUN_KINDS = ['timer', 'tools', 'final']; // the hidden requests of a run: they show as chips
  // The chip words for a run's hidden requests, used only when the server sent no label.
  const RUN_LABELS = { timer: 'Work timer', tools: 'Tool results', final: 'Final pass' };
  const MAX_TOOL_CHIPS = 12; // a pass runs at most six tool blocks; this keeps a hand-edited chat in bounds
  const MAX_FILE_CHIPS = 24; // the files one task shows as buttons; the board's list holds them all
  const MAX_DRAFTS = 50; // drafts kept on this PC; the oldest go first
  const MAX_INTROS = 20; // chats whose introduction may wait for a key

  const state = {
    skills: [],         // the library: [{id, name, text, from}], in the order made
    draftSkills: [],    // skills picked on a clean page, before its chat is made
    slashOpen: false,   // the Skills box is up because the message box holds a slash and a word
    slashWord: '',      // the word after the slash: the skills shown are the ones whose names hold it
    slashAt: 0,         // the row the arrow keys are on
    slashDismissed: '', // the text Escape or a click away closed the menu for: it does not come back until the text changes
    editingSkill: null, // the library skill open in the Settings form, or null
    routines: [],        // the saved routines: [{id, name, botId, prompt, schedule, enabled, chatId, nextAt, runs}]
    editingRoutine: '',  // the routine open in the Settings form, or ''
    runningRoutine: '',  // the routine a Run now is waiting on, or ''
    openRuns: new Set(), // the routines whose run history is open in Settings
    hasKey: false,
    keyError: null,
    models: [],
    colors: [],
    icons: [],
    bots: [],
    consoleDefault: AA.normalize(null), // the Console agent for every bot, as the engine keeps it (Settings, Console)
    botId: LIGHTNING_ID,
    chats: [],
    chat: null,
    chatId: null,
    draftModel: '', // picked on the clean page, before the chat exists
    busy: false,
    busyBotId: null,
    controller: null,
    pending: [],
    thumbs: new Map(),
    noticeAfter: -2, // -2 before the first look; then the newest notice seen (-1 while there is none)
    noticeTimer: 0,
    editing: null, // the bot editor: {id, color, icon}; id null for a new bot
    update: null, // what /api/update last said
    updateTimer: 0,
    openedAt: Date.now(), // when this page opened: the automatic update check runs a few seconds later
    announced: '', // the update version the page has already told the user about
    todoOpen: false,
    local: null, // what /api/local last said
    fallback: null, // what /api/fallback last said: carrying on with a model on this PC when Claude's limit is reached
    localTimer: 0,
    startingOllama: false, // "Start Ollama" was pressed in the notch and has not finished
    notch: { open: false, flash: null, flashOpen: false, flashTimer: 0, tick: 0, startedAt: 0, current: null },
    tab: 'claude',
    turn: null, // the reply being written
    busyChatId: null,
    todoSeq: 0,
    todoEditing: false,
    work: 0, // the work slider: 0 is Off, 1 to 480 minutes, 481 Continuous
    research: { think: false, search: false }, // the two switches under the text box (saved on this PC)
    voice: null, // the Voice settings, as web/voice.js makes them: { voice, rate, auto } (saved on this PC)
    reading: '', // the name of the reading in progress: a reply's id, or the Try sample; '' when nothing is read
    run: null, // the timed run on screen: {chatId, at, snap}; null when no run is on
    draftTimer: 0, // a draft waiting to be saved
    draftSince: 0, // when the first key press that waits was made
    draftFor: '', // the chat (or the new chat for a bot) that the waiting draft belongs to
    heldDrafts: new Map(), // draft key -> words too long to save for the next visit, kept until Aether is closed
    teams: [], // the teams on this PC, as /api/state and the team routes give them
    teamId: '', // the team on screen: the team of the open chat, or the team picked on a clean page; '' for a bot
    busyTeamId: null, // the team whose reply is being written, or null
    teamEditing: null, // the team editor: {id}, with id null for a new team
    projectOpen: false, // the project drawer of a team chat is open
    projectChatId: '', // the chat the drawer has been drawn for ('' for none)
    projectFiles: [], // the files in that chat's folder: [{path, size}], as /api/chats/<id>/files gave them
    projectFilesOn: true, // whether Settings let bots use files (without them the teammates write nothing)
    projectFilesTimer: 0, // a reload of the files that waits for a burst of task events to end
    projectView: null, // the file being read in the drawer: {chatId, path, text, size, error, loading}; null for the lists
    edits: new Map(), // chat id -> {id, text, was}: the editor open on the last message of that chat. text is what was typed so far, was what the message said
  };

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  // ---- server calls
  async function api(path, method, body, extra) {
    const init = { method: method || 'GET', headers: { 'X-Aether-Token': TOKEN } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    if (extra && extra.keepalive) init.keepalive = true; // the request goes on when the page closes
    let res;
    try {
      res = await fetch(path, init);
    } catch (err) {
      throw new Error('Cannot reach Aether on this PC. Is it still running?');
    }
    const isJson = (res.headers.get('content-type') || '').indexOf('application/json') !== -1;
    const data = isJson ? await res.json() : {};
    if (!res.ok) {
      const error = new Error(data.error || 'Request failed (' + res.status + ').');
      error.code = data.code;
      error.status = res.status;
      error.data = data; // the whole answer: a refused change to the notes comes with the notes as they are
      throw error;
    }
    return data;
  }

  function thumbUrl(id) {
    if (!state.thumbs.has(id)) {
      const pending = fetch('/api/uploads/' + id, { headers: { 'X-Aether-Token': TOKEN } })
        .then((res) => {
          if (!res.ok) throw new Error('gone');
          return res.blob();
        })
        .then((blob) => URL.createObjectURL(blob))
        .catch(() => null);
      state.thumbs.set(id, pending);
    }
    return state.thumbs.get(id);
  }

  function loadThumb(id, img, name) {
    img.addEventListener('load', () => keepScrolled(false));
    thumbUrl(id).then((url) => {
      if (url) {
        img.src = url;
      } else {
        img.alt = (name || 'image') + ' (no longer available)';
      }
    });
  }

  // ---- small helpers
  // Text tidied and cut to max characters, with "..." at the end. Anything the server or a person typed can pass here.
  function shortText(text, max) {
    const clean = String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
    return clean.length > max ? clean.slice(0, max - 3) + '...' : clean;
  }

  // Sounds come from web/sounds.js when that file is there. The page works the same without them.
  function playSound(name) {
    try {
      if (window.AetherSounds) window.AetherSounds.play(name);
    } catch (err) {
      // no sound is not a problem the person can act on
    }
  }

  // A toast is a short note at the top right: a notice from the server, or a word from the page. Up to TOAST_MAX stay
  // on screen, and the oldest goes when another comes. Each goes after TOAST_MS, when its close button is pressed, or
  // when it is clicked. A title, when there is one, shows in bold above the words. The sound follows the kind. The same
  // note twice (a second "Saved Study buddy.", a busy refusal pressed again) is one note: the new one replaces the old.
  function toast(message, kind, title) {
    const box = $('#toast');
    const text = shortText(message, MAX_TOAST_CHARS);
    const heading = shortText(title, MAX_TOAST_TITLE_CHARS);
    if (!box || (!text && !heading)) return;
    const tone = kind === 'reminder' || kind === 'problem' ? kind : '';
    const key = tone + '\n' + heading + '\n' + text;
    for (const old of Array.from(box.children)) if (old.dataset.key === key) dismissToast(old);
    const item = el('div', 'toast-item' + (tone ? ' ' + tone : ''));
    item.dataset.key = key;
    item.title = 'Click to dismiss';
    const words = el('div', 'toast-words');
    if (heading) words.appendChild(el('strong', 'toast-title', heading));
    if (text) words.appendChild(el('div', 'toast-text', text));
    const close = el('button', 'toast-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close notice');
    close.addEventListener('click', () => dismissToast(item));
    item.append(words, close);
    item.addEventListener('click', () => dismissToast(item));
    box.appendChild(item);
    box.hidden = false;
    while (box.children.length > TOAST_MAX) dismissToast(box.firstElementChild);
    setTimeout(() => dismissToast(item), TOAST_MS);
    playSound(kind === 'reminder' || kind === 'work' || kind === 'problem' ? kind : 'notice');
  }

  function dismissToast(item) {
    if (!item || !item.parentNode) return;
    const box = item.parentNode;
    box.removeChild(item);
    box.hidden = box.children.length === 0;
  }

  // A line of words under a form or in a panel. A line that is not in the page is skipped. The line keeps its own
  // class (note, or status-line) and gets the kind (ok or err) as an extra class.
  function setNote(sel, message, kind) {
    const node = $(sel);
    if (!node) return;
    node.textContent = message || '';
    node.classList.remove('ok', 'err');
    if (!node.classList.contains('note') && !node.classList.contains('status-line')) node.classList.add('note');
    if (kind) node.classList.add(kind);
  }

  // Runs a handler when the element is in the page. A missing element is skipped, so the page works without it.
  function listen(sel, type, handler) {
    const node = $(sel);
    if (node) node.addEventListener(type, handler);
  }

  const isLocalModel = (id) => String(id || '').indexOf('local:') === 0;

  function localModels() {
    return state.local && state.local.models ? state.local.models.filter((m) => m.installed) : [];
  }

  function modelLabel(id) {
    const found = state.models.find((m) => m.id === id);
    if (found) return found.label;
    if (isLocalModel(id)) {
      const name = id.slice(6);
      const local = state.local && state.local.models.find((m) => m.id === name);
      return (local ? local.label : name) + ' (on this PC)';
    }
    return id;
  }

  // "Qwen3 4B" for a model that runs on this PC, the plain label for a Claude one.
  function plainModel(id) {
    return modelLabel(id).replace(' (on this PC)', '');
  }

  // The short form for tight spots: "Qwen3 4B · local" or "Haiku 5.5".
  function shortModel(id) {
    return isLocalModel(id) ? plainModel(id) + ' · local' : plainModel(id);
  }

  function botById(id) {
    return state.bots.find((b) => b.id === id) ||
      state.bots.find((b) => b.id === LIGHTNING_ID) ||
      { id: LIGHTNING_ID, name: 'Lightning', color: 'aqua', icon: 'bolt', model: '', builtin: 'lightning' };
  }

  function teamById(id) {
    return state.teams.find((t) => t.id === id) || null;
  }

  // The bot with this id, or undefined when it is gone. Unlike botById, it does not fall back to Lightning, so a lead
  // that is gone is not named as Lightning.
  function botOf(id) {
    return state.bots.find((b) => b.id === id);
  }

  // The team on screen, or null for a bot's view.
  function currentTeam() {
    return teamById(state.teamId);
  }

  // The bot on screen. A team is led by its first bot, whether or not one of its chats is open.
  function currentBot() {
    const team = currentTeam();
    if (team) return botById(team.bots[0]);
    return botById(state.chat ? state.chat.botId : state.botId);
  }

  // A chat whose bot is gone is shown under Lightning.
  function chatBotId(chat) {
    return state.bots.some((b) => b.id === chat.botId) ? chat.botId : LIGHTNING_ID;
  }

  // A tile in the bot's colour with its 2.5D icon standing on it.
  function avatar(bot, extra) {
    const node = el('span', 'avatar c-' + (bot.color || 'aqua') + (extra ? ' ' + extra : ''));
    node.setAttribute('aria-hidden', 'true');
    node.innerHTML = AetherIcons.svg(iconOf(bot), extra === 'mark'); // the tiny marks are drawn lighter
    return node;
  }

  // Claude models first, then the models installed on this PC.
  function fillModelSelect(select) {
    const keep = select.value;
    select.textContent = '';
    const claude = document.createElement('optgroup');
    claude.label = 'Claude';
    for (const m of state.models) {
      const option = el('option', '', m.label + (m.note ? ' · ' + m.note : ''));
      option.value = m.id;
      claude.appendChild(option);
    }
    select.appendChild(claude);
    const local = localModels();
    if (local.length) {
      const group = document.createElement('optgroup');
      group.label = 'On this PC';
      for (const m of local) {
        const option = el('option', '', m.label + ' · local');
        option.value = 'local:' + m.id;
        group.appendChild(option);
      }
      select.appendChild(group);
    }
    if (keep) setSelectValue(select, keep);
  }

  // A chat can point at a local model that was removed since: still show it, plainly.
  function setSelectValue(select, id) {
    if (id && !Array.from(select.options).some((o) => o.value === id)) {
      let group = select.querySelector('optgroup[data-missing]');
      if (!group) {
        group = document.createElement('optgroup');
        group.label = 'Not installed';
        group.dataset.missing = '1';
        select.appendChild(group);
      }
      const option = el('option', '', plainModel(id) + ' · not installed');
      option.value = id;
      group.appendChild(option);
    }
    select.value = id;
  }

  function fillModels() {
    fillModelSelect($('#model-select'));
    fillModelSelect($('#bot-model'));
  }

  function updateKeyStatus() {
    const box = $('#key-status');
    box.classList.toggle('ok', state.hasKey);
    let text = 'No API key yet';
    if (state.keyError) text = 'Key needs saving again';
    else if (state.hasKey) text = 'Key saved on this PC';
    box.querySelector('.txt').textContent = text;
    box.title = text;
    if (state.bots.length) renderNotch(); // the notch asks for the key until there is one
  }

  function nearBottom() {
    const thread = $('#thread');
    return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 160;
  }

  function keepScrolled(force) {
    const thread = $('#thread');
    if (force || nearBottom()) thread.scrollTop = thread.scrollHeight;
  }

  // button: it says "Copied" for a moment. said: a notice instead, for a copy that has no button (the search box's).
  function copyText(text, button, said) {
    if (!navigator.clipboard) {
      toast('Copy is not available here.');
      return;
    }
    navigator.clipboard.writeText(text).then(() => {
      if (button) {
        const before = button.textContent;
        button.textContent = 'Copied';
        setTimeout(() => { button.textContent = before; }, 1200);
      }
      if (said) toast(said);
    }, () => toast('Copy failed.'));
  }

  function confirmBox(text, okLabel, calm) {
    return new Promise((resolve) => {
      const modal = $('#confirm');
      const ok = $('#confirm-ok');
      const cancel = $('#confirm-cancel');
      $('#confirm-text').textContent = text;
      ok.textContent = okLabel || 'Delete';
      ok.classList.toggle('danger', !calm); // red for deleting, plain for everything else
      modal.hidden = false;
      cancel.focus();
      const finish = (value) => {
        modal.hidden = true;
        ok.onclick = null;
        cancel.onclick = null;
        modal.onclick = null;
        resolve(value);
      };
      ok.onclick = () => finish(true);
      cancel.onclick = () => finish(false);
      modal.onclick = (event) => { if (event.target === modal) finish(false); };
    });
  }

  // ---- the search box (Ctrl+K): the chats, bots, teams, commands and Settings pages in one list that is found by typing.
  // What a row is, and how rows are found, is in web/palette.js, which has tests of its own. This part draws the box and
  // does what a row says.
  const palette = {
    open: false, // the box is up
    keys: false, // it shows the keys that work, instead of the rows
    query: '', // what is typed
    parts: null, // what can be listed: { commands, bots, teams, chats }, as web/palette.js makes them
    rows: [], // what is listed now
    total: 0, // how many rows matched in all
    at: -1, // the row that Enter opens
    back: null, // what had the keyboard before the box opened: it gets it back
  };
  let heldEnter = false; // Enter was pressed to open a row: its repeats (the key held down) are not for the page behind
  let rowClick = null; // {x, y, at}: where and when the pointer opened a row; the click that follows a double click is not for the page behind

  // A small drawing for each row that is not a bot, a team or a chat. They all sit in one 24 by 24 box.
  const PALETTE_ICONS = {
    stop: '<rect x="7" y="7" width="10" height="10" rx="2"/>',
    'new-chat': '<path d="M12 5v14M5 12h14"/>',
    'copy-chat': '<rect x="9" y="9" width="10" height="10" rx="2"/><path d="M5 15V6.5A1.5 1.5 0 0 1 6.5 5H15"/>',
    'edit-last': '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
    regenerate: '<path d="M18 12a6 6 0 1 1-1.8-4.3"/><path d="M18 4v4.2h-4.2"/>',
    'new-bot': '<rect x="4" y="8" width="16" height="11" rx="3.5"/><path d="M12 8V4.5M9 13h.01M15 13h.01"/>',
    'new-team': '<circle cx="9" cy="9" r="3"/><circle cx="17" cy="10" r="2.4"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6M16 14.6c2.3.1 4.2 1.4 4.8 4.4"/>',
    shortcuts: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  };

  // What each command does, by the id web/palette.js gave it. The box has closed and the keyboard is back where it was
  // when one of these runs, so whatever it opens can take the focus. Each one checks again that it can be done: the page
  // may have moved on while the box was up.
  const PALETTE_ACTIONS = {
    'stop': () => { if (state.busy) stopReply(); },
    'new-chat': () => startNewChat(),
    'copy-chat': () => copyChat(),
    'edit-last': () => beginEdit(),
    'regenerate': () => regenerate(),
    'new-bot': () => openBotEditor(null),
    'new-team': () => openTeamEditor(null),
    'shortcuts': () => openPalette(true),
  };

  // The chat on screen as plain text, with the names of the person and the bots that said each part.
  function chatWords() {
    if (!state.chat) return '';
    return PAL.chatText(state.chat, {
      you: 'You',
      bot: currentBot().name,
      byId: (id) => { const bot = botOf(id); return bot ? bot.name : ''; },
    });
  }

  function copyChat() {
    if (!state.chat) {
      toast('There is no chat to copy yet.');
      return;
    }
    const text = chatWords();
    if (!text) {
      toast('This chat has no words to copy yet.');
      return;
    }
    copyText(text, null, 'Chat copied.');
  }

  // What the commands need to know about the page: who is on it, and what can be done to the chat now.
  function paletteContext() {
    const messages = state.chat && Array.isArray(state.chat.messages) ? state.chat.messages : [];
    const team = currentTeam();
    return {
      who: shortText(team ? team.name : currentBot().name, 28),
      busy: state.busy,
      canCopy: chatWords() !== '',
      canEdit: PAL.editable(messages, state.busy) >= 0,
      canRegenerate: PAL.canRegenerate(messages, state.busy),
    };
  }

  // Every row that can be listed. Each carries `look`: the bot whose face is drawn in front of it.
  function paletteParts() {
    const now = Date.now();
    const bots = PAL.botItems(state.bots, (bot) => (bot.model ? shortModel(bot.model) : ''));
    for (const item of bots) item.look = botById(item.id.slice(4));
    const teams = PAL.teamItems(state.teams, (team) => {
      const count = Array.isArray(team.bots) ? team.bots.length : 0;
      return count + (count === 1 ? ' bot' : ' bots');
    });
    for (const item of teams) {
      const team = teamById(item.id.slice(5));
      item.look = botById(team && team.bots ? team.bots[0] : '');
    }
    const owners = new Map(state.chats.map((chat) => [chat.id, chat]));
    const chats = PAL.chatItems(state.chats, (chat) => {
      const team = chat.team ? teamById(chat.team) : null;
      return team ? team.name : botById(chatBotId(chat)).name;
    }, now);
    for (const item of chats) item.look = botById(chatBotId(owners.get(item.id.slice(5)) || {}));
    return { commands: PAL.commands(paletteContext()), bots, teams, chats };
  }

  function paletteIcon(item) {
    const icon = el('span', 'palette-icon');
    icon.setAttribute('aria-hidden', 'true');
    if (item.look) {
      icon.appendChild(avatar(item.look));
    } else {
      const key = item.kind === 'settings' ? 'settings' : item.id;
      icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + (PALETTE_ICONS[key] || '') + '</svg>';
    }
    return icon;
  }

  function paletteRow(row, index) {
    const item = row.item;
    const node = el('li', 'palette-row');
    node.id = 'palette-row-' + index;
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');
    node.dataset.id = item.id;
    const label = el('span', 'palette-label');
    for (const part of PAL.segments(item.label, row.marks)) {
      label.appendChild(part.hit ? el('mark', '', part.text) : document.createTextNode(part.text));
    }
    const main = el('span', 'palette-main');
    main.appendChild(label);
    const hint = row.via ? 'Found by "' + row.via + '"' : item.hint;
    if (hint) main.appendChild(el('span', 'palette-hint', hint));
    node.append(paletteIcon(item), main, el('span', 'palette-kind', PAL.KINDS[item.kind] || ''));
    return node;
  }

  // The row chosen is marked, and the box tells a screen reader which one it is. scroll: bring it into view.
  function paintPaletteAt(scroll) {
    const input = $('#palette-input');
    palette.rows.forEach((row, index) => {
      const node = $('#palette-row-' + index);
      if (node) node.setAttribute('aria-selected', index === palette.at ? 'true' : 'false');
    });
    if (palette.at >= 0 && palette.at < palette.rows.length) {
      input.setAttribute('aria-activedescendant', 'palette-row-' + palette.at);
      const node = $('#palette-row-' + palette.at);
      if (scroll && node) node.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  // The rows for what is typed. keep: the id of the row to stay on when it is still there (a refresh); without it the
  // first row is chosen, as a new search starts at the top.
  function paintPalette(keep) {
    const typed = PAL.fold(palette.query).text !== '';
    const found = PAL.view(palette.parts, palette.query, PAL.MAX_SHOWN);
    palette.rows = found.rows;
    palette.total = found.total;
    const kept = keep ? found.rows.findIndex((row) => row.item.id === keep) : -1;
    palette.at = kept >= 0 ? kept : found.rows.length ? 0 : -1;
    const list = $('#palette-list');
    list.textContent = '';
    found.rows.forEach((row, index) => list.appendChild(paletteRow(row, index)));
    list.hidden = found.rows.length === 0;
    $('#palette-empty').hidden = found.rows.length > 0;
    $('#palette-input').setAttribute('aria-expanded', found.rows.length > 0 ? 'true' : 'false'); // whether a list is shown under it
    $('#palette-empty-title').textContent = typed ? 'Nothing matches "' + shortText(palette.query, 40) + '".' : 'Nothing to show yet.';
    $('#palette-status').textContent = PAL.status(found.rows.length, found.total, typed);
    paintPaletteAt(kept >= 0);
  }

  // The keys that work on the page now, from the list in web/palette.js (the "/" menu opens only when there are skills).
  function paintPaletteKeys() {
    const list = $('#palette-keylist');
    list.textContent = '';
    for (const entry of PAL.shortcutsFor({ skills: state.skills.length })) {
      const item = el('li');
      item.appendChild(el('span', 'what', entry.what));
      const keys = el('span', 'keys');
      entry.keys.forEach((key, index) => {
        if (index > 0) keys.appendChild(el('span', 'join', entry.either ? 'or' : '+'));
        keys.appendChild(el('kbd', '', key));
      });
      item.appendChild(keys);
      list.appendChild(item);
    }
  }

  // on: the list of keys; off: the rows. The box is named for what it shows.
  function showPaletteKeys(on) {
    palette.keys = on;
    $('#palette-find').hidden = on;
    $('#palette-keys').hidden = !on;
    $('#palette .modal-card').setAttribute('aria-labelledby', on ? 'palette-keys-title' : 'palette-title');
    if (on) {
      paintPaletteKeys();
      $('#palette-input').removeAttribute('aria-activedescendant');
      $('#palette-input').setAttribute('aria-expanded', 'false');
      $('#palette-back').focus();
    } else {
      paintPalette('');
      $('#palette-input').focus();
    }
  }

  // keys: open on the list of keys. Nothing opens it while another dialog is up.
  function openPalette(keys) {
    if (palette.open || anyModalOpen()) return;
    hideTip();
    const had = document.activeElement;
    palette.back = had && had !== document.body ? had : null;
    palette.open = true;
    rowClick = null;
    palette.query = '';
    palette.parts = paletteParts();
    $('#palette-input').value = '';
    $('#palette').hidden = false;
    $('#app').inert = true; // the page behind does not take the keys while the box is up
    showPaletteKeys(keys === true);
  }

  function closePalette() {
    if (!palette.open) return;
    palette.open = false;
    palette.parts = null;
    palette.rows = [];
    $('#palette').hidden = true;
    $('#app').inert = false;
    const back = palette.back;
    palette.back = null;
    if (back && back.isConnected && typeof back.focus === 'function') back.focus();
    if (document.activeElement === document.body || !document.activeElement) $('#input').focus();
  }

  // The chats, bots and teams may change while the box is up (a reply ends, the list of chats arrives): the rows are
  // made again, and the row chosen stays chosen when it is still there.
  function refreshPalette() {
    if (!palette.open) return;
    palette.parts = paletteParts();
    if (palette.keys) return;
    const row = palette.rows[palette.at];
    paintPalette(row ? row.item.id : '');
  }

  // Closes the box and does what the row says.
  function runPaletteRow(id) {
    closePalette();
    if (Object.prototype.hasOwnProperty.call(PALETTE_ACTIONS, id)) {
      PALETTE_ACTIONS[id]();
      return;
    }
    const tab = PAL.tabOf(id);
    if (tab) openSettings('', tab);
    else if (id.startsWith('bot:')) selectBot(id.slice(4));
    else if (id.startsWith('team:')) selectTeam(id.slice(5));
    else if (id.startsWith('chat:')) openChat(id.slice(5));
  }

  // Enter held down to open a row repeats. The repeats must not land in the field that has the keyboard by then (the message
  // box, or the editor of a message) and send what is in it: they are swallowed until the key is let go. A new press is the
  // person's own and is never swallowed.
  function onEnterHeld(event) {
    if (!heldEnter || event.key !== 'Enter') return;
    if (event.type === 'keyup' || !event.repeat) {
      heldEnter = false;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  // Enter held down on a button or a link acts once: the key's repeats would click it again and again. That matters most
  // where the first press changes what is under the keyboard: Cancel in an editor hands the keyboard back to the button that
  // opened the editor (a repeat would open it again), and Send turns into Stop (a repeat would stop the reply it just began).
  // A new press is the person's own and always acts. Other keys, and Enter in a field, are not touched.
  function onButtonHeld(event) {
    if (event.key !== 'Enter' || !event.repeat) return;
    const on = event.target;
    if (!on || typeof on.closest !== 'function' || !on.closest('button, a[href]')) return;
    event.preventDefault();
    event.stopPropagation();
  }

  // A double click on a row opens it with the first click, and the second one lands on the page behind the box. Clicks
  // that follow within a moment, at the same place, are not the person's to give there: they are swallowed.
  function onRowClickAfter(event) {
    if (!rowClick || !event.isTrusted) return; // a click made by a script is never the person's second click
    const near = Math.abs(event.clientX - rowClick.x) <= 10 && Math.abs(event.clientY - rowClick.y) <= 10;
    if (!near || event.timeStamp - rowClick.at > 600) {
      rowClick = null;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function onPaletteShortcut(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.isComposing || event.repeat) return;
    if (!PAL.isKKey(event)) return; // the letter K, or the key that has K on a US keyboard when the layout has no Latin letter there
    if (palette.open) {
      event.preventDefault();
      closePalette();
    } else if (!anyModalOpen()) {
      event.preventDefault();
      openPalette(false);
    }
  }

  function onPaletteKey(event) {
    if (!palette.open) return;
    if (event.key === 'Tab') { // the box has one thing to stand on, so the keyboard stays in it
      event.preventDefault();
      (palette.keys ? $('#palette-back') : $('#palette-input')).focus();
      return;
    }
    if (palette.keys || event.isComposing) return;
    const count = palette.rows.length;
    const moves = { ArrowDown: () => PAL.move(palette.at, 1, count), ArrowUp: () => PAL.move(palette.at, -1, count),
      PageDown: () => PAL.jump(palette.at, PAL.PAGE_ROWS, count), PageUp: () => PAL.jump(palette.at, -PAL.PAGE_ROWS, count) };
    if (Object.prototype.hasOwnProperty.call(moves, event.key)) {
      event.preventDefault();
      palette.at = moves[event.key]();
      paintPaletteAt(true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // A key held down chooses nothing: only a press of its own opens a row. The press that opened the box (Enter on its
      // button) may still be down, and its repeats land in the field by now; without this the first row would be opened,
      // and while a reply is being written that row is Stop.
      if (event.repeat) return;
      const row = palette.rows[palette.at];
      if (!row) return;
      heldEnter = true; // the key may be held: its repeats must not reach what the row opens
      runPaletteRow(row.item.id);
    }
  }

  // The pointer chooses the row it moves over (not the one it merely rests on while the keys scroll the list), and a click opens it.
  function onPaletteHover(event) {
    const node = event.target.closest && event.target.closest('.palette-row');
    const index = node ? Number(node.id.slice('palette-row-'.length)) : -1;
    if (index >= 0 && index !== palette.at) {
      palette.at = index;
      paintPaletteAt(false);
    }
  }

  function onPaletteClick(event) {
    const node = event.target.closest && event.target.closest('.palette-row');
    if (!node || !node.dataset.id) return;
    rowClick = event.isTrusted ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
    runPaletteRow(node.dataset.id);
  }

  // ---- the rail: one round button per bot, and the list of that bot's chats
  function renderBots() {
    const list = $('#bot-list');
    // A team's view highlights the team, not its lead: the lead's button is not lit while the team is on screen.
    const active = currentTeam() ? '' : currentBot().id;
    hideTip();
    list.textContent = '';
    for (const bot of state.bots) {
      // A team's reply is the team's, so the lead's button does not show "answering" for it.
      const working = state.busy && !state.busyTeamId && state.busyBotId === bot.id;
      const button = el('button', 'bot-btn' + (bot.id === active ? ' active' : '') + (working ? ' working' : ''));
      button.type = 'button';
      button.dataset.botId = bot.id; // effects.js finds the rail rows by this attribute
      button.dataset.name = working ? bot.name + ' is answering' : bot.name;
      button.setAttribute('aria-label', bot.name + (working ? ' (answering)' : ''));
      button.setAttribute('aria-pressed', bot.id === active ? 'true' : 'false');
      button.appendChild(avatar(bot));
      button.addEventListener('click', () => selectBot(bot.id));
      list.appendChild(button);
    }
    // The rail's motion (web/effects.js) follows the rows it finds. start() does nothing when it already runs.
    if (window.AetherEffects) window.AetherEffects.start();
    paintFades();
  }

  // One round button per team, wearing its lead's icon in a dashed ring, with the number of bots as a badge. A team's
  // button does not bob like a bot's, so the rail's motion (web/effects.js) does not look for it.
  function renderTeams() {
    const list = $('#team-list');
    const active = state.teamId;
    hideTip();
    list.textContent = '';
    for (const team of state.teams) {
      const working = state.busy && state.busyTeamId === team.id;
      const classes = 'bot-btn team-btn' + (team.id === active ? ' active' : '') + (working ? ' working' : '');
      const button = el('button', classes);
      button.type = 'button';
      button.dataset.teamId = team.id;
      button.dataset.name = working ? team.name + ' is answering' : team.name;
      button.setAttribute('aria-label', team.name + ' team' + (working ? ' (answering)' : ''));
      button.setAttribute('aria-pressed', team.id === active ? 'true' : 'false');
      button.appendChild(avatar(botById(team.bots[0])));
      button.appendChild(el('span', 'team-count', String(team.bots.length)));
      button.addEventListener('click', () => selectTeam(team.id));
      list.appendChild(button);
    }
    paintFades();
  }

  function showTip(target) {
    const tip = $('#tip');
    tip.textContent = target.dataset.name;
    tip.hidden = false;
    const box = target.getBoundingClientRect();
    tip.style.left = Math.round(box.right + 14) + 'px';
    tip.style.top = Math.round(box.top + box.height / 2) + 'px';
  }

  function hideTip() {
    $('#tip').hidden = true;
  }

  function renderChats() {
    const list = $('#chat-list');
    const query = $('#search').value.trim().toLowerCase();
    const bot = currentBot();
    const team = currentTeam();
    // A team's view lists the team's chats. A bot's view lists its own chats, and never a team's.
    const inView = (c) => (team ? c.team === team.id : !c.team && chatBotId(c) === bot.id);
    const rows = state.chats.filter((c) => inView(c) &&
      (!query || String(c.title || '').toLowerCase().indexOf(query) !== -1));
    list.textContent = '';
    if (!rows.length) {
      const who = team ? team.name : bot.name;
      list.appendChild(el('div', 'chat-empty', query ? 'No chats match.' : 'No chats with ' + who + ' yet.'));
      return;
    }
    for (const chat of rows) {
      const item = el('div', 'chat-item' + (chat.id === state.chatId ? ' active' : ''));
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      item.dataset.id = chat.id;
      const title = el('span', 'ci-title', chat.title || 'New chat');
      title.title = chat.title || 'New chat';
      const del = el('button', 'ci-del');
      del.type = 'button';
      del.title = 'Delete chat';
      del.setAttribute('aria-label', 'Delete chat: ' + (chat.title || 'New chat'));
      del.innerHTML = ICON_TRASH;
      item.append(title, del);
      item.addEventListener('click', () => openChat(chat.id));
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target === item) openChat(chat.id);
      });
      del.addEventListener('click', (event) => {
        event.stopPropagation();
        deleteChat(chat);
      });
      list.appendChild(item);
    }
  }

  // Two looks at the list can be on their way at once (a notice's and a new chat's). The answer that comes second must not
  // put an older list back, so a look is only drawn when no newer look has been drawn already.
  let chatsAsked = 0;
  let chatsShown = 0;
  async function loadChats() {
    const mine = ++chatsAsked;
    const data = await api('/api/chats');
    if (mine < chatsShown) return;
    chatsShown = mine;
    state.chats = data.chats;
    renderChats();
    refreshPalette(); // the search box lists chats too
  }

  // The chat list says it is loading, and if the chats do not load it says so, with a button to try again.
  async function loadChatsOrSay() {
    $('#chat-list').replaceChildren(el('div', 'chat-empty', 'Loading chats...'));
    try {
      await loadChats();
    } catch (err) {
      const note = el('div', 'chat-empty', 'The chats did not load. ' + err.message);
      const again = el('button', 'act', 'Try again');
      again.type = 'button';
      again.addEventListener('click', loadChatsOrSay);
      $('#chat-list').replaceChildren(note, again);
    }
  }

  // Everything around the thread: header, empty state and sidebar highlight.
  function selectedModel() {
    return state.chat ? state.chat.model : state.draftModel || currentBot().model;
  }

  function setChrome() {
    paintChatSkills();
    const chat = state.chat;
    const bot = currentBot();
    const team = currentTeam();
    const name = team ? team.name : bot.name;
    document.body.className = 'theme-' + (bot.color || 'aqua');
    $('#chat-title').textContent = chat ? chat.title : name;
    $('#chat-title').title = chat ? 'Double-click to rename' : '';
    // A team shows its lead; a chat of the team shows the team's name first, so the team is always named.
    let sub = chat ? bot.name : 'New chat';
    if (team) sub = (chat ? team.name + ' · ' : '') + TEAMS.teamLabel(team, botOf);
    $('#head-sub').textContent = sub + ' · ' + headModel(bot, team);
    const editLabel = team ? 'Edit this team' : 'Edit this bot';
    for (const sel of ['#head-bot', '#panel-edit']) {
      $(sel).setAttribute('aria-label', editLabel);
      $(sel).title = editLabel;
    }
    $('#head-bot').replaceChildren(avatar(bot));
    $('#panel-avatar').replaceChildren(avatar(bot));
    $('#panel-name').textContent = name;
    $('#panel-sub').textContent = team ? TEAMS.teamLabel(team, botOf) : shortModel(bot.model);
    setSelectValue($('#model-select'), selectedModel());
    $('#input').placeholder = 'Message ' + shortText(name, 28);
    $('#hero-avatar').replaceChildren(avatar(bot, 'big'));
    let title = 'What should ' + bot.name + ' help with?';
    if (bot.builtin === 'lightning') title = 'What should we build?';
    if (bot.builtin === 'claude') title = 'What can I help with?';
    if (team) title = 'What should ' + team.name + ' work on?';
    $('#hero-title').textContent = title;
    let heroSub = 'Chat with ' + bot.name + ' using your own Claude API key.';
    if (team) heroSub = 'The lead plans the job and hands the parts to its teammates. What they make shows under Project.';
    if (isLocalModel(selectedModel())) {
      heroSub = 'Chatting on this PC with ' + plainModel(selectedModel()) + '. Nothing leaves it.';
    }
    $('#hero-sub').textContent = heroSub;
    renderSuggestions(bot);
    renderBots();
    renderTeams();
    renderChats();
    renderTodos();
    renderProject();
    renderNotch();
    renderIntroNote();
    paintResearch();
    syncOrb();
  }

  // Puts words into the message box for the person to send or to finish, with the caret at the end.
  function fillInput(text) {
    const input = $('#input');
    input.value = text;
    autosize();
    syncSlashMenu(false);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  // The cards on a clean page: the bot's own starter buttons when it has some, else the usual ideas for its kind.
  function renderSuggestions(bot) {
    const box = $('#suggest');
    box.textContent = '';
    const own = (Array.isArray(bot.starters) ? bot.starters : [])
      .filter((text) => typeof text === 'string' && text.trim() !== '').slice(0, CO.MAX_STARTERS);
    for (const text of own) {
      const button = el('button', 'sug sug-own');
      button.type = 'button';
      const chip = el('span', 'sug-icon');
      chip.innerHTML = icon('next');
      button.appendChild(chip);
      button.appendChild(el('span', 'sug-text', text));
      button.addEventListener('click', () => fillInput(CO.starterText(text)));
      box.appendChild(button);
    }
    if (own.length) {
      box.dataset.count = String(own.length);
      return;
    }
    const usual = SUGGESTIONS[bot.builtin] || SUGGESTIONS.other;
    for (const pair of usual) {
      const button = el('button', 'sug');
      button.type = 'button';
      const chip = el('span', 'sug-icon');
      chip.innerHTML = icon(pair[2] || 'spark');
      button.appendChild(chip);
      button.appendChild(el('strong', '', pair[0]));
      button.appendChild(document.createTextNode(pair[1]));
      button.addEventListener('click', () => fillInput(pair[1]));
      box.appendChild(button);
    }
    box.dataset.count = String(usual.length);
  }

  function renderChips() {
    const box = $('#chips');
    box.textContent = '';
    box.hidden = state.pending.length === 0;
    for (const item of state.pending) {
      const chip = el('div', 'chip' + (item.uploading ? ' busy' : ''));
      const img = el('img');
      img.src = item.previewUrl;
      img.alt = item.name;
      const label = el('span', '', item.uploading ? item.name + ' (uploading)' : item.name);
      const remove = el('button', '', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + item.name);
      remove.addEventListener('click', () => {
        URL.revokeObjectURL(item.previewUrl);
        state.pending = state.pending.filter((other) => other !== item);
        renderChips();
      });
      chip.append(img, label, remove);
      box.appendChild(chip);
    }
  }

  function clearPending() {
    state.pending = [];
    renderChips();
  }

  // ---- the thread
  function footNode(message, isLast) {
    const foot = el('div', 'msg-foot');
    if (message.pass) foot.appendChild(el('span', 'pass-tag', 'Pass ' + message.pass));
    if (message.stopped) foot.appendChild(el('span', 'tag stopped', 'Stopped'));
    if (message.usage && message.usage.output != null) {
      foot.appendChild(el('span', 'tag', message.usage.output + ' output tokens'));
    }
    if (message.text) {
      const copy = el('button', 'act', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', () => copyText(message.text, copy));
      foot.appendChild(copy);
      if (canRead()) {
        const say = el('button', 'act read-aloud');
        say.type = 'button';
        say.dataset.msg = String(message.id);
        say.addEventListener('click', () => toggleRead(message));
        paintReadButton(say);
        foot.appendChild(say);
      }
      if (!message.error) {
        const keep = el('button', 'act', 'Save as skill');
        keep.type = 'button';
        keep.addEventListener('click', () => saveReplyAsSkill(message));
        foot.appendChild(keep);
      }
    }
    if (isLast) {
      const again = el('button', 'act', message.error ? 'Try again' : 'Regenerate');
      again.type = 'button';
      again.disabled = state.busy;
      again.addEventListener('click', regenerate);
      foot.appendChild(again);
    }
    return foot;
  }

  // asked: the switches the message was sent with ({ think, search }). Think or Search is the likeliest reason the API
  // refuses a request that it takes without them, so a refusal then says how to turn them off.
  function errorNode(kind, message, asked) {
    const box = el('div', 'error-box');
    box.setAttribute('role', 'alert');
    box.appendChild(el('div', 'err-kind', ERROR_TITLES[kind] || 'Error'));
    box.appendChild(el('div', '', message || 'Something went wrong.'));
    const hint = R.hintFor(kind, asked, state.fallback);
    if (hint) box.appendChild(el('div', 'err-hint', hint));
    const action = R.actionFor(kind);
    if (action) {
      const row = el('div', 'err-actions');
      const open = el('button', 'act', action.label);
      open.type = 'button';
      open.addEventListener('click', () => openSettings('', action.tab));
      row.appendChild(open);
      box.appendChild(row);
    }
    return box;
  }

  // "Here's what you got": the card under the reply a job ended with. It shows the list that reply ended with and asks
  // whether this is what the person asked for; the thumb is kept with the reply (POST /api/chats/<id>/rate). Null when the reply
  // did not end a job (the rules are in web/jobs.js).
  function jobCardNode(message, isEnd) {
    const card = JB.cardFor(state.chat, message, isEnd);
    if (!card) return null;
    const box = el('section', 'job-card' + (card.rating ? ' rated ' + card.rating : ''));
    box.setAttribute('aria-label', card.title);
    box.appendChild(el('div', 'job-card-title', card.title));
    if (card.rows.length) {
      const list = el('ul', 'job-card-list');
      for (const row of card.rows) {
        const item = el('li', row.done ? 'done' : row.waiting ? 'waiting' : '');
        item.appendChild(el('span', 'mark'));
        item.appendChild(el('span', 'job-card-text', row.text));
        if (row.waiting) item.appendChild(el('span', 'job-card-tag', JB.WAITING_LABEL));
        list.appendChild(item);
      }
      if (card.more) list.appendChild(el('li', 'more', '+ ' + card.more + ' more'));
      box.appendChild(list);
    }
    if (card.line) box.appendChild(el('div', 'job-card-count', card.line));
    const ask = el('div', 'job-card-ask');
    ask.appendChild(el('span', 'job-card-q', card.rating ? card.thanks : card.ask));
    const buttons = el('div', 'job-card-thumbs');
    for (const [rating, label, art] of [['up', JB.UP_LABEL, 'thumbUp'], ['down', JB.DOWN_LABEL, 'thumbDown']]) {
      const button = el('button', 'thumb ' + rating);
      button.type = 'button';
      button.innerHTML = icon(art);
      button.appendChild(el('span', '', label));
      button.setAttribute('aria-pressed', card.rating === rating ? 'true' : 'false');
      button.addEventListener('click', () => rateReply(message, rating, buttons));
      buttons.appendChild(button);
    }
    ask.appendChild(buttons);
    box.appendChild(ask);
    return box;
  }

  // A thumb on a finished job. The same thumb again takes it back. A thumb down starts the next message (when the box is
  // empty) so the person only has to say what is missing.
  async function rateReply(message, pressed, buttons) {
    const chat = state.chat;
    if (!chat || state.busy) return;
    const next = JB.nextRating(JB.ratingOf(message), pressed);
    for (const button of buttons.querySelectorAll('button')) button.disabled = true;
    try {
      const saved = await api('/api/chats/' + chat.id + '/rate', 'POST', { message: message.id, rating: next });
      if (saved.rating) message.rating = saved.rating;
      else delete message.rating;
    } catch (err) {
      toast(err.message);
      for (const button of buttons.querySelectorAll('button')) button.disabled = false;
      return;
    }
    if (state.chat !== chat) return; // the person went to another chat while it was saved
    renderThread(true);
    const start = JB.composerFor(next);
    const input = $('#input');
    if (start && input && !input.value.trim()) {
      input.value = start;
      input.dispatchEvent(new Event('input')); // the box grows and the draft is kept
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }

  // The line above a reply that a model on this PC wrote because Claude's limit was reached. Null when there is none.
  function fellBackNode(value) {
    const info = R.fellBackFrom(value);
    if (!info) return null;
    const node = el('div', 'fell-back');
    node.innerHTML = icon('chip');
    node.appendChild(el('span', '', R.fellBackText(info, plainModel('local:' + info.model))));
    return node;
  }

  // Why a reply may look short or empty.
  function replyNote(message) {
    const reason = message.usage && message.usage.stopReason;
    const who = state.chat && isLocalModel(state.chat.model) ? 'The model' : 'Claude';
    if (reason === 'max_tokens') return 'Cut off at the reply length limit. Send "continue" for the rest.';
    if (reason === 'pause_turn') return R.PAUSE_NOTE;
    if (reason === 'refusal') return who + ' declined to answer this.';
    const ran = Array.isArray(message.tools) && message.tools.length > 0;
    if (!message.text && !message.error && !message.todosChanged && !ran && !nextSteps(message).length) {
      return message.stopped ? 'Stopped before any text arrived.' : who + ' sent no text.';
    }
    return '';
  }

  // The next steps a reply offered. The server tidies them, but a chat file can be edited by hand, so they are
  // checked again here: only strings, one line each, none repeated, at most MAX_NEXT of at most MAX_NEXT_CHARS.
  function nextSteps(message) {
    const out = [];
    if (!message || !Array.isArray(message.next)) return out;
    for (const item of message.next) {
      if (typeof item !== 'string') continue;
      const line = item.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
      const text = Array.from(line).slice(0, MAX_NEXT_CHARS).join('').trim();
      if (text && !out.includes(text)) out.push(text);
      if (out.length === MAX_NEXT) break;
    }
    return out;
  }

  // The buttons under the newest reply. Each one sends its own words as the next message. The words are only ever
  // set as text, never as markup.
  function nextNode(steps) {
    const row = el('div', 'next-row');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Ways to go on');
    for (const text of steps) {
      const button = el('button', 'next-btn');
      button.type = 'button';
      button.innerHTML = icon('next');
      button.appendChild(el('span', '', text));
      button.addEventListener('click', () => sendNext(text));
      row.appendChild(button);
    }
    return row;
  }

  // A reply that changed the to-do list says so, and the line opens the list.
  function todoLine(message) {
    const list = Array.isArray(message.todoAfter) ? message.todoAfter : [];
    const done = list.filter((t) => t && t.done).length;
    const button = el('button', 'todo-line');
    button.type = 'button';
    button.innerHTML = icon('list');
    button.appendChild(el('span', '', list.length
      ? 'Updated the to-do list · ' + done + ' of ' + list.length + ' done'
      : 'Cleared the to-do list'));
    button.addEventListener('click', openTodo);
    return button;
  }

  // Only the messages the person should see: every visible message, and the hidden requests of a run (they show as
  // chips). The intro and anything else hidden never shows.
  function isShown(message) {
    return !message.hidden || RUN_KINDS.indexOf(message.kind) !== -1;
  }

  // A hidden request of a run (timer, tools or final pass) shows as one small chip, with the server's label.
  function runChipNode(message) {
    const row = el('div', 'run-row');
    const kind = RUN_KINDS.indexOf(message.kind) !== -1 ? message.kind : 'timer';
    row.appendChild(el('span', 'run-chip ' + kind, shortText(message.label, 120) || RUN_LABELS[kind]));
    return row;
  }

  // One tool as a chip: green when it worked, red when it did not. A failed one says so in its words, so the colour is
  // not the only sign. The summary is the tooltip. A page a bot opened is a link to that page instead (research.js has
  // checked its address), and the tooltip says what it will open. Null when there is no name to show.
  function toolChip(tool) {
    if (!tool || typeof tool !== 'object') return null;
    const label = shortText(tool.label || tool.name, 120);
    if (!label) return null;
    const page = R.toolPage(tool);
    if (page) {
      const link = el('a', 'tool-chip ok page', label);
      link.href = page.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = page.tip;
      return link;
    }
    const chip = el('span', 'tool-chip ' + (tool.ok ? 'ok' : 'fail'), label + (tool.ok ? '' : ' (failed)'));
    const summary = shortText(tool.summary, 300);
    if (summary) chip.title = summary;
    return chip;
  }

  function newToolRow() {
    const row = el('div', 'tool-row');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Tools used');
    return row;
  }

  // The tools one pass ran, as one row of chips. Null when none of them has a name.
  function toolRow(tools) {
    const row = newToolRow();
    for (const tool of tools.slice(0, MAX_TOOL_CHIPS)) {
      const chip = toolChip(tool);
      if (chip) row.appendChild(chip);
    }
    return row.childNodes.length ? row : null;
  }

  // ---- what a reply shows besides its words: a summary of its thinking, the searches it made, and the pages it found.
  // Their words are only ever set as text. A page address becomes a link only after research.js has checked it.

  // The thinking block, closed unless the person opens it. live: the bot is still thinking. id: the reply it belongs
  // to, so a block that was open stays open when the thread is drawn again.
  function thoughtNode(text, label, live, id) {
    const box = el('details', 'thought' + (live ? ' live' : ''));
    if (id) box.dataset.id = id;
    const head = el('summary', 'thought-head');
    head.innerHTML = icon('idea');
    head.appendChild(el('span', 'thought-label', label));
    box.append(head, el('div', 'thought-body', text));
    return box;
  }

  // The thinking block of a saved reply, or null when it has no summary.
  function savedThought(message) {
    const text = R.thoughtOf(message.thought);
    return text ? thoughtNode(text, R.thoughtLabel(message.thoughtMs), false, message.id) : null;
  }

  // The searches a reply made, one chip each. live: the bot is still searching. Null when there are none.
  function searchRow(queries, live) {
    if (!queries.length) return null;
    const row = el('div', 'search-row' + (live ? ' live' : ''));
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Web searches');
    row.appendChild(el('span', 'row-label', live ? 'Searching' : 'Searched'));
    for (const query of queries) {
      const chip = el('span', 'search-chip');
      chip.innerHTML = icon('search');
      chip.appendChild(el('span', '', query));
      chip.title = query;
      row.appendChild(chip);
    }
    return row;
  }

  // The pages a reply found or cited, as links that open in the browser. The pages come from research.js, so each
  // address was checked. A page the answer used has a tick instead of the link sign, and says so in words for a
  // screen reader. Null when there are none.
  function sourcesRow(pages) {
    if (!pages.length) return null;
    const row = el('div', 'sources-row');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Sources');
    row.appendChild(el('span', 'row-label', 'Sources'));
    for (const page of pages) {
      const host = R.hostOf(page.url);
      const link = el('a', 'source-chip' + (page.cited ? ' cited' : ''));
      link.href = page.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = page.title + (page.title === host ? '' : ' (' + host + ')') + (page.cited ? ' · used in the answer' : '');
      link.innerHTML = icon(page.cited ? 'check' : 'link');
      link.appendChild(el('span', 'src-title', page.title));
      if (page.title !== host) link.appendChild(el('span', 'src-host', host));
      if (page.cited) link.appendChild(el('span', 'sr', ' (used in the answer)'));
      row.appendChild(link);
    }
    return row;
  }

  // How far a timed run has got, as the bot said it: a bar, and the bot's own words for where it is.
  function progressNode(progress) {
    const percent = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)));
    const wrap = el('div');
    const box = el('div', 'run-progress');
    box.setAttribute('role', 'progressbar');
    box.setAttribute('aria-valuemin', '0');
    box.setAttribute('aria-valuemax', '100');
    box.setAttribute('aria-valuenow', String(percent));
    box.setAttribute('aria-label', 'How far along');
    const bar = el('i');
    bar.style.width = percent + '%';
    box.appendChild(bar);
    wrap.appendChild(box);
    const status = shortText(progress.status, 200);
    if (status) wrap.appendChild(el('div', 'reply-note', status));
    return wrap;
  }

  // The line that closes a timed run: the server's words, or the page's own when the server sent none.
  function endedLine(message) {
    const ended = message.ended && typeof message.ended === 'object' ? message.ended : null;
    if (!ended) return '';
    return shortText(ended.text || WORK.endReasonText(ended.reason), 400);
  }

  // The files a teammate's message is about: the ones its task record lists. A message made from the hand-off event
  // carries its files itself.
  function mateFiles(message) {
    if (Array.isArray(message.files)) return message.files.filter((path) => typeof path === 'string' && path !== '');
    const tasks = state.chat ? TEAMS.taskList(state.chat.tasks) : [];
    const task = tasks.find((item) => item.id === message.task);
    return task ? task.files : [];
  }

  // One file as a button that opens it in the project drawer.
  function fileChip(path) {
    const chip = el('button', 'file-chip', path);
    chip.type = 'button';
    chip.title = 'Open ' + path;
    chip.addEventListener('click', () => openProjectFile(path));
    return chip;
  }

  // The files a task wrote, one button each. Null when there are none.
  function fileChips(files) {
    if (!files.length) return null;
    const row = el('div', 'file-row');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Files written');
    row.appendChild(el('span', 'row-label', 'Wrote'));
    for (const path of files.slice(0, MAX_FILE_CHIPS)) row.appendChild(fileChip(path));
    return row;
  }

  // A teammate's answer in a team chat: the teammate's own icon and colour, its name above the words, the tools it
  // used and the files it wrote (each file opens in the project drawer), and a Copy button. The teammate is looked up by
  // the id saved with the message; a bot that is gone keeps the name it had.
  function teammateNode(message) {
    const mate = botOf(message.from);
    const name = mate ? mate.name : (message.from_name || 'Teammate');
    const wrap = el('div', 'msg assistant teammate');
    const reply = el('div', 'reply');
    reply.appendChild(avatar(mate || {}, 'mark'));
    const body = el('div', 'reply-body');
    body.appendChild(el('div', 'mate-name', name));
    const round = TEAMS.roundText({ round: message.round });
    if (round) body.appendChild(el('div', 'mate-round', round + ' \u00b7 sent back with fixes'));
    if (message.text) {
      const md = el('div', 'md');
      md.innerHTML = L.renderMarkdown(message.text);
      body.appendChild(md);
    }
    const tools = Array.isArray(message.tools) ? toolRow(message.tools) : null;
    if (tools) body.appendChild(tools);
    const files = fileChips(mateFiles(message));
    if (files) body.appendChild(files);
    body.appendChild(footNode(message, false));
    reply.appendChild(body);
    wrap.appendChild(reply);
    return wrap;
  }

  // isLast: the newest reply (it can be regenerated). isEnd: nothing comes after it, so its buttons are still on offer.
  // canEdit: this is the last message of the person and it can be changed now.
  function messageNode(message, isLast, bot, isEnd, canEdit) {
    if (message.hidden) return runChipNode(message);
    if (message.role === 'user') {
      const wrap = el('div', 'msg user');
      if (message.attachments && message.attachments.length) {
        const row = el('div', 'att-row');
        for (const att of message.attachments) {
          const img = el('img');
          img.alt = att.name || 'image';
          loadThumb(att.id, img, att.name);
          row.appendChild(img);
        }
        wrap.appendChild(row);
      }
      if (canEdit && editOpenFor(message)) {
        wrap.appendChild(editBox(message));
        return wrap;
      }
      if (message.text) wrap.appendChild(el('div', 'bubble', message.text));
      const foot = userFoot(message, canEdit);
      if (foot) wrap.appendChild(foot);
      return wrap;
    }
    if (message.from) return teammateNode(message); // a teammate's answer, saved with the id of the teammate
    const wrap = el('div', 'msg assistant');
    const reply = el('div', 'reply');
    reply.appendChild(avatar(bot, 'mark'));
    const body = el('div', 'reply-body');
    const fell = fellBackNode(message.fellBack);
    if (fell) body.appendChild(fell);
    const thought = savedThought(message);
    if (thought) body.appendChild(thought);
    const searched = searchRow(R.queryList(message.searches), false);
    if (searched) body.appendChild(searched);
    if (message.text) {
      const md = el('div', 'md');
      md.innerHTML = L.renderMarkdown(message.text);
      body.appendChild(md);
    }
    const found = sourcesRow(R.sourceList(message.sources));
    if (found) body.appendChild(found);
    if (message.error) body.appendChild(errorNode(message.errorKind, message.error, { think: message.think, search: message.search }));
    const note = replyNote(message);
    if (note) body.appendChild(el('div', 'reply-note', note));
    const tools = Array.isArray(message.tools) ? toolRow(message.tools) : null;
    if (tools) body.appendChild(tools);
    if (message.progress && typeof message.progress === 'object') body.appendChild(progressNode(message.progress));
    const ended = endedLine(message);
    if (ended) body.appendChild(el('div', 'run-end', ended));
    if (message.todosChanged && !message.error) body.appendChild(todoLine(message));
    body.appendChild(footNode(message, isLast));
    const card = jobCardNode(message, isEnd && !state.busy);
    if (card) body.appendChild(card);
    // Only the end of the chat offers next steps, and only after a reply that was finished (the server keeps none
    // for a stopped or failed one; this keeps a hand-edited file from showing them either).
    const steps = isEnd && !state.busy && !message.error && !message.stopped ? nextSteps(message) : [];
    if (steps.length) body.appendChild(nextNode(steps));
    reply.appendChild(body);
    wrap.appendChild(reply);
    return wrap;
  }

  // keepPosition: a refresh of the open chat must not throw the reader back to the bottom. answering: a reply is about to
  // be written, so nothing of the person's can be edited (the busy flag is only set a moment later).
  function renderThread(keepPosition, answering) {
    const thread = $('#thread');
    const wasNear = thread.hidden || nearBottom();
    const top = thread.scrollTop;
    const opened = new Set(Array.from(thread.querySelectorAll('details.thought[open]')).map((n) => n.dataset.id));
    const typing = editInput(); // the words being changed keep the keyboard, and the place in them, through a redraw
    const caret = typing && document.activeElement === typing ? [typing.selectionStart, typing.selectionEnd] : null;
    const all = state.chat && Array.isArray(state.chat.messages) ? state.chat.messages : [];
    const messages = all.filter(isShown);
    const empty = messages.length === 0;
    $('#empty').hidden = !empty;
    thread.hidden = empty;
    thread.textContent = '';
    if (empty) return;
    const bot = currentBot();
    const inner = el('div', 'thread-inner');
    let lastAssistant = -1;
    messages.forEach((m, index) => { if (m.role === 'assistant') lastAssistant = index; });
    const at = answering ? -1 : PAL.editable(all, state.busy);
    const editId = at >= 0 ? all[at].id : '';
    // An edit that cannot go on (its message is gone or is not the last one now) ends, and what was typed in it goes to the
    // message box. While a reply is written the words wait, so a refused save gives them back.
    const openEdit = state.chat ? state.edits.get(state.chat.id) : null;
    if (openEdit && !state.busy && !answering && openEdit.id !== editId && endEdit(state.chat.id, false) && caret) {
      $('#input').focus(); // the editor had the keyboard: it goes to the message box with the words
    }
    messages.forEach((m, index) => inner.appendChild(
      messageNode(m, index === lastAssistant, bot, index === messages.length - 1, editId !== '' && m.id === editId)));
    for (const box of inner.querySelectorAll('details.thought')) {
      if (box.dataset.id && opened.has(box.dataset.id)) box.open = true;
    }
    thread.appendChild(inner);
    if (keepPosition && !wasNear) thread.scrollTop = top;
    else keepScrolled(true);
    const again = editInput();
    if (again) {
      settleEdit(again, !!caret);
      if (caret) again.setSelectionRange(caret[0], caret[1]);
    }
  }

  // ---- opening, creating and deleting
  function refuseWhileBusy() {
    if (refuseWhileMaking()) return true;
    if (state.busy) toast(busyLine());
    return state.busy;
  }

  // The first message of a clean page is making its chat: the chat that comes back is the page's own, so nothing that
  // would move the page (another bot or chat, deleting the bot or team that is on it) is done until it is made.
  function refuseWhileMaking() {
    if (making) toast('Your message is still being sent. Try again in a moment.');
    return making;
  }

  // Whether the page may be moved by something the person did not just do: a new bot's or team's clean page, a new bot's
  // hello. Nothing may move it while a reply is written or the first message of a clean page is making its chat.
  function pageIsFree() {
    return !state.busy && !making;
  }

  // "Ada is still answering. Wait for the reply, or press Stop first." The bot or team that is writing is named, because
  // the page may be showing another one.
  function busyLine() {
    const team = state.busyTeamId ? teamById(state.busyTeamId) : null;
    const bot = state.busyBotId ? botOf(state.busyBotId) : null;
    const who = team ? team.name : bot ? bot.name : '';
    return (who ? shortText(who, 28) + ' is still answering.' : 'A reply is still being written.') +
      ' Wait for it to finish, or press Stop first.';
  }

  // The thread says why it is empty: a chat that is loading, or one that did not open, with a button to try again.
  function showThreadNote(text, retry) {
    const thread = $('#thread');
    $('#empty').hidden = true;
    thread.hidden = false;
    thread.textContent = '';
    const inner = el('div', 'thread-inner');
    if (retry) {
      const box = errorNode('open', text);
      const row = el('div', 'err-actions');
      const again = el('button', 'act', 'Try again');
      again.type = 'button';
      again.addEventListener('click', retry);
      row.appendChild(again);
      box.appendChild(row);
      inner.appendChild(box);
    } else {
      inner.appendChild(el('div', 'chat-empty', text));
    }
    thread.appendChild(inner);
  }

  // A chat is opened by a request, and a person can choose something else before it answers. Every open, every clean page
  // and every new chat takes the next number, and an answer that comes back for an older number is dropped: the page
  // shows what was chosen last, not what answered last. opening says that a chat is on its way.
  let openSeq = 0;
  let opening = false;

  // Whatever was on its way is not wanted any more.
  function dropOpening() {
    openSeq += 1;
    opening = false;
  }

  async function openChat(id) {
    if (refuseWhileBusy()) return;
    const mine = ++openSeq;
    opening = true;
    stopReading(); // a reply of the chat being left is not read on in the next one
    flushDraft(); // the text typed in the chat being left stays with that chat
    showThreadNote('Opening the chat...', null);
    try {
      const chat = await api('/api/chats/' + id);
      if (mine !== openSeq) return; // something else was chosen while this chat was on its way
      opening = false;
      leaveDraft(); // words typed while the chat was on its way still belong to the page being left
      state.chat = chat;
      state.chatId = id;
      dropListFlash(); // a note about the list of the chat that was open does not follow you to this one
      state.draftModel = '';
      state.botId = chatBotId(chat);
      state.teamId = chat.team || ''; // a team's chat opens the team's view
      clearPending();
      setChrome();
      loadDraft(); // before the thread is drawn: words an edit gives back go under the draft, not over it
      renderThread(false);
      closeSidebarOnNarrow();
      runIntro(id); // a hello that waits for a key goes now, if a key is saved
      $('#input').focus();
    } catch (err) {
      if (mine !== openSeq) return; // the page has moved on: a chat that was left behind has nothing to say
      opening = false;
      showThreadNote('This chat did not open. ' + err.message, () => openChat(id));
      await loadChats().catch(() => {});
    }
  }

  // A clean page for a bot, or for a team when teamId is given: botId is the team's lead then.
  function showEmpty(botId, teamId) {
    dropOpening(); // a chat that was on its way here is not wanted any more
    stopReading();
    leaveDraft(); // the text typed for the chat being left stays with it
    state.chat = null;
    state.chatId = null;
    dropListFlash();
    state.botId = botId;
    state.teamId = teamId || '';
    state.draftModel = '';
    state.draftSkills = []; // a clean page starts with no skills picked
    clearPending();
    setChrome();
    renderThread(false);
    loadDraft();
  }

  // The page on screen is chosen again while another chat is on its way: that chat is called off, and the page stays
  // as it was, with the model, the skills and the pictures that were picked on it and the words in its box. The last
  // choice wins. (Nothing is loaded again: the page was never changed, only its thread showed the note.)
  function backToThisPage() {
    dropOpening();
    renderThread(false);
  }

  async function selectBot(id) {
    if (!state.teamId && id === currentBot().id) {
      if (opening) backToThisPage();
      closeSidebarOnNarrow();
      return;
    }
    if (refuseWhileBusy()) return;
    const newest = state.chats.find((c) => !c.team && chatBotId(c) === id);
    if (newest) {
      await openChat(newest.id);
    } else {
      showEmpty(id);
      closeSidebarOnNarrow();
      $('#input').focus();
    }
  }

  // A team's button: its newest chat, or a clean page led by its first bot when it has no chat yet.
  async function selectTeam(id) {
    const team = teamById(id);
    if (!team) return;
    if (state.teamId === id) {
      if (opening) backToThisPage();
      closeSidebarOnNarrow();
      return;
    }
    if (refuseWhileBusy()) return;
    const newest = state.chats.find((c) => c.team === id);
    if (newest) {
      await openChat(newest.id);
    } else {
      showEmpty(team.bots[0], id);
      closeSidebarOnNarrow();
      $('#input').focus();
    }
  }

  // "New chat" is a clean page. The chat is saved with its first message, so empty
  // chats never pile up.
  function startNewChat() {
    if (refuseWhileBusy()) return;
    if (state.chat || opening) showEmpty(currentBot().id, state.teamId); // a chat still on its way is not wanted now
    closeSidebarOnNarrow();
    $('#input').focus();
  }

  async function createChat() {
    const team = currentTeam();
    if (team) return createTeamChat(team);
    const bot = currentBot();
    const body = { botId: bot.id };
    if (state.draftModel) body.model = state.draftModel;
    const chat = await applyDraftSkills(await api('/api/chats', 'POST', body));
    dropOpening(); // the chat just made is the page now, whatever was opening
    state.chat = chat;
    state.chatId = chat.id;
    state.botId = bot.id;
    state.draftModel = '';
    await loadChats();
    setChrome();
  }

  // The server makes a team's chat, led by the team's first bot on that bot's model. A model picked on the clean page
  // is set on the new chat afterwards, because the server does not take a model when it makes the chat.
  async function createTeamChat(team) {
    let chat = await applyDraftSkills(await api('/api/teams/' + team.id + '/chats', 'POST', {}));
    if (state.draftModel && state.draftModel !== chat.model) {
      try {
        chat = await api('/api/chats/' + chat.id + '/update', 'POST', { model: state.draftModel });
      } catch (err) {
        toast(err.message); // the chat is made anyway, on the lead's model
      }
    }
    dropOpening(); // the chat just made is the page now, whatever was opening
    state.chat = chat;
    state.chatId = chat.id;
    state.botId = chat.botId;
    state.draftModel = '';
    await loadChats();
    setChrome();
  }

  async function deleteChat(chat) {
    const ok = await confirmBox('Delete "' + (chat.title || 'New chat') + '"? Its messages and images are removed from this PC.', 'Delete');
    if (!ok) return;
    try {
      await api('/api/chats/' + chat.id + '/delete', 'POST', {});
      forgetDraft(chat.id);
      forgetIntro(chat.id);
      state.edits.delete(chat.id); // an editor open on a chat that is gone has nothing to keep
      if (state.chatId === chat.id) {
        $('#input').value = ''; // the words in the box go with the chat: they are not "left" for later
        showEmpty(chatBotId(chat), chat.team || '');
      }
      await loadChats();
    } catch (err) {
      toast(err.message);
    }
  }

  async function refreshChat(id) {
    try {
      const fresh = await api('/api/chats/' + id);
      if (state.chat && state.chat.id === id) {
        state.chat = fresh;
        setChrome();
        renderThread(true);
        if (fresh.team) loadProjectFiles(); // a reply may have written files
      }
    } catch (err) {
      // Keep what is on screen; the next action reloads it.
    }
    await loadChats().catch(() => {});
  }

  // ---- streaming a reply
  function pendingNode(bot) {
    const wrap = el('div', 'msg assistant fresh');
    const reply = el('div', 'reply');
    reply.appendChild(avatar(bot, 'mark'));
    const body = el('div', 'reply-body');
    const dots = el('div', 'typing');
    dots.setAttribute('aria-label', bot.name + ' is thinking');
    dots.append(el('i'), el('i'), el('i'));
    body.appendChild(dots);
    reply.appendChild(body);
    wrap.appendChild(reply);
    return { wrap, body };
  }

  // justSent: the message the reader just typed slides in; a regenerate does not move it.
  function startTurnUI(justSent) {
    renderThread(false, true);
    const inner = document.querySelector('#thread .thread-inner') || el('div', 'thread-inner');
    if (!inner.parentNode) $('#thread').appendChild(inner);
    const last = inner.lastElementChild;
    if (justSent && last && last.classList.contains('user')) last.classList.add('fresh');
    const node = pendingNode(currentBot());
    inner.appendChild(node.wrap);
    $('#thread').hidden = false;
    $('#empty').hidden = true;
    keepScrolled(true);
    return {
      chatId: state.chat.id, botId: currentBot().id, teamId: state.chat.team || '', wrap: node.wrap, body: node.body,
      md: null, text: '', frame: 0,
      done: false, started: false, toolRow: null, ended: null,
      mateCards: new Map(), // task id -> the live card of a teammate at work
      asked: { think: false, search: false }, // the switches the message carried (runTurn fills it in)
      ...freshParts(),
    };
  }

  // What Think and Search add to one pass of a live reply: the thinking block, the searches and the pages, and what
  // the bot is doing now ('thinking', 'searching' or 'writing'; '' before anything). A new pass starts them again.
  function freshParts() {
    return {
      fellEl: null, thoughtEl: null, thoughtBody: null, thoughtTitle: null, thoughtRaw: '', thoughtShown: '', thoughtStart: 0,
      thoughtMs: 0, thoughtTouched: false, thoughtFrame: 0, searchRow: null, searches: [], sourcesRow: null, sources: [],
      phase: '',
    };
  }

  // The parts of a live reply in the order they read. Each one is put before the first part that comes after it.
  const PASS_PARTS = ['fellEl', 'thoughtEl', 'searchRow', 'md', 'sourcesRow', 'toolRow'];

  // Shows one part of the live reply: in place of its older copy, or else before the parts that come after it, or else
  // before the thinking dots, or else last.
  function showPart(turn, key, node) {
    const old = turn[key];
    if (old && old.parentNode === turn.body) {
      old.replaceWith(node);
    } else {
      const later = PASS_PARTS.slice(PASS_PARTS.indexOf(key) + 1).map((k) => turn[k])
        .find((n) => n && n.parentNode === turn.body);
      turn.body.insertBefore(node, later || turn.body.querySelector('.typing'));
    }
    turn[key] = node;
  }

  function renderLive(turn) {
    turn.frame = 0;
    if (!turn.md) {
      const dots = turn.body.querySelector('.typing');
      if (dots) dots.remove(); // the thinking dots give way to the words; any tool chips already in the pass stay
      showPart(turn, 'md', el('div', 'md streaming'));
    }
    const follow = nearBottom();
    turn.md.innerHTML = L.renderMarkdown(turn.text);
    if (follow) keepScrolled(true);
    renderNotch();
  }

  function scheduleRender(turn) {
    if (!turn.frame) {
      turn.frame = requestAnimationFrame(() => renderLive(turn));
    }
  }

  function showTurnError(turn, kind, message) {
    if (turn.frame) cancelAnimationFrame(turn.frame);
    turn.frame = 0;
    setPhase(turn, '');
    if (turn.text) {
      renderLive(turn);
      turn.md.classList.remove('streaming');
    } else {
      const dots = turn.body.querySelector('.typing');
      if (dots) dots.remove(); // the thinking, the searches and the tool chips stay above the error
    }
    turn.body.appendChild(errorNode(kind, message, turn.asked));
    keepScrolled(false);
  }

  // ---- a run of passes: each pass is a reply, and the requests the app sends between passes show as chips
  function threadInner() {
    return document.querySelector('#thread .thread-inner');
  }

  // A later pass opens a new reply below the chip of the request that started it.
  function startPassBody(turn) {
    setPhase(turn, '');
    if (turn.md && turn.text) renderLive(turn);
    if (turn.md) turn.md.classList.remove('streaming');
    if (turn.frame) cancelAnimationFrame(turn.frame);
    turn.frame = 0;
    const node = pendingNode(currentBot());
    const inner = threadInner();
    if (inner) inner.appendChild(node.wrap);
    turn.wrap = node.wrap;
    turn.body = node.body;
    turn.md = null;
    turn.text = '';
    turn.toolRow = null;
    if (turn.thoughtFrame) cancelAnimationFrame(turn.thoughtFrame);
    Object.assign(turn, freshParts());
    keepScrolled(false);
  }

  // The app sent the bot a request for the next pass: its chip goes below the pass that just ended. A pass with nothing
  // in it is taken away, so no empty bubble is left between two chips.
  function addRunChip(turn, event) {
    const inner = threadInner();
    if (!inner) return;
    if (!turn.md && !turn.toolRow && !turn.thoughtEl && !turn.searchRow && !turn.sourcesRow) turn.wrap.remove();
    inner.appendChild(runChipNode({ kind: event.kind, label: event.label }));
    keepScrolled(false);
  }

  // A tool that ran in this pass: its chip joins the row under the pass's words.
  function addToolChip(turn, tool) {
    const chip = toolChip(tool);
    if (!chip) return;
    const dots = turn.body.querySelector('.typing');
    if (dots) dots.remove();
    if (!turn.toolRow) {
      turn.toolRow = newToolRow();
      turn.body.appendChild(turn.toolRow);
      playSound('tool');
    }
    if (turn.toolRow.childNodes.length < MAX_TOOL_CHIPS) turn.toolRow.appendChild(chip);
    keepScrolled(false);
  }

  // The numbers the page keeps from a work snapshot. Only differences of the server's own clock are used, so a clock
  // that is wrong by a few minutes does no harm.
  function runSnapshot(work) {
    const startedAt = Number(work.startedAt) || 0;
    const now = Number(work.now) || startedAt;
    const percent = typeof work.percent === 'number' && Number.isFinite(work.percent) ? work.percent : -1;
    return {
      continuous: work.continuous === true,
      minutes: Math.max(0, Math.floor(Number(work.minutes) || 0)),
      elapsed: Math.max(0, now - startedAt),
      pass: Math.max(0, Math.floor(Number(work.pass) || 0)),
      maxPasses: Math.max(0, Math.floor(Number(work.maxPasses) || 0)),
      percent: Math.min(100, percent),
      status: shortText(work.status, 200),
      final: work.final === true,
    };
  }

  // A work event: a snapshot while the run goes on, or its outcome once it has ended.
  function onWork(turn, event) {
    const work = event.work;
    if (!work || typeof work !== 'object') return;
    if (work.ended === true) {
      state.run = null;
      const text = [WORK.endReasonText(work.reason), shortText(work.summary, 300)].filter(Boolean).join(' ');
      turn.ended = { reason: shortText(work.reason, 40), text };
      if (text) {
        const dots = turn.body.querySelector('.typing');
        if (dots) dots.remove();
        turn.body.appendChild(el('div', 'run-end', text));
        keepScrolled(false);
      }
    } else if (work.on !== false) {
      if (!state.run) playSound('work');
      state.run = { chatId: turn.chatId, at: Date.now(), snap: runSnapshot(work) };
    }
    renderRun();
    renderNotch();
  }

  function clockText(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // The ETA strip under the send bar. It is worked out from the last snapshot and the time since it came, so the
  // page's own clock is the only one it needs.
  function renderRun() {
    const strip = $('#etaStrip');
    const run = state.run;
    strip.hidden = !run;
    if (!run) return;
    const snap = run.snap;
    const elapsed = snap.elapsed + Math.max(0, Date.now() - run.at);
    const budget = snap.continuous ? 0 : snap.minutes * 60000;
    $('#etaClock').textContent = budget > 0 ? WORK.formatSpan(budget - elapsed) + ' left' : 'No time limit';
    $('#etaPass').textContent = snap.final ? 'Final pass'
      : 'Pass ' + Math.max(1, snap.pass) + (snap.maxPasses ? ' of ' + snap.maxPasses : '');
    $('#etaPercent').textContent = snap.percent >= 0 ? Math.round(snap.percent) + '% done' : '';
    const eta = WORK.etaAt(elapsed, 0, budget, snap.percent);
    $('#etaTime').textContent = eta > elapsed ? 'Expected by ' + clockText(Date.now() + (eta - elapsed)) : '';
  }

  // A teammate's answer comes in the middle of the lead's reply. Its card goes above the lead's pass, the way the saved
  // chat keeps it: the teammate's message is saved at the hand-off, and the lead's own message at the end of the pass.
  function addHandoffCard(turn, event) {
    const inner = threadInner();
    // A card for a chat that is not on screen waits there: the saved chat shows it when the chat is opened.
    if (!inner || state.chatId !== turn.chatId) return;
    const card = teammateNode({
      text: event.text, from: event.from, from_name: event.name, tools: event.tools, files: event.files, task: event.taskId,
      round: event.round,
    });
    const live = turn.mateCards.get(event.taskId);
    turn.mateCards.delete(event.taskId);
    if (live && live.parentNode === inner) live.replaceWith(card); // the card of the teammate at work gives way to the answer
    else if (turn.wrap && turn.wrap.parentNode === inner) inner.insertBefore(card, turn.wrap);
    else inner.appendChild(card);
    keepScrolled(false);
  }

  // What a teammate's live card says about its task: what it works on, or how it ended.
  function mateLine(task) {
    if (task.status === 'working') return 'Working on: ' + shortText(task.text, 120);
    if (task.status === 'done') return 'Finished.';
    if (task.status === 'failed') return task.note ? 'Could not finish: ' + shortText(task.note, 160) : 'Could not finish.';
    return 'Stopped.';
  }

  // The card of a teammate who is still at work: its name, what it works on, the tools it has used so far and the files it
  // has written so far. The answer replaces it when the teammate is done (addHandoffCard). One that failed or was stopped
  // has no answer, so its card stays until the chat is drawn again at the end of the reply; the board keeps the task.
  function liveMateNode(task) {
    const mate = botOf(task.to);
    const wrap = el('div', 'msg assistant teammate live');
    wrap.dataset.status = task.status;
    wrap.dataset.task = task.id;
    const reply = el('div', 'reply');
    reply.appendChild(avatar(mate || {}, 'mark'));
    const body = el('div', 'reply-body');
    body.appendChild(el('div', 'mate-name', mate ? mate.name : (task.name || 'Teammate')));
    const round = TEAMS.roundText(task);
    if (round) body.appendChild(el('div', 'mate-round', round + ' \u00b7 sent back with fixes'));
    body.appendChild(el('div', 'mate-state ' + task.status, mateLine(task)));
    const tools = toolRow(task.tools);
    if (tools) body.appendChild(tools);
    const files = fileChips(task.files);
    if (files) body.appendChild(files);
    reply.appendChild(body);
    wrap.appendChild(reply);
    return wrap;
  }

  // A task record came from the server: the chat on screen keeps it (the board and the badge follow), and the teammate's
  // live card is drawn again with it.
  function onTaskEvent(turn, event) {
    const task = TEAMS.normalizeTask(event.task);
    if (!task || !state.chat || state.chat.id !== turn.chatId) return;
    state.chat.tasks = TEAMS.withTask(state.chat.tasks, task);
    renderProject();
    if (task.files.length || task.status !== 'working') scheduleProjectFiles();
    const inner = threadInner();
    if (!inner || state.chatId !== turn.chatId) return;
    const card = liveMateNode(task);
    const before = turn.mateCards.get(task.id);
    if (before && before.parentNode === inner) before.replaceWith(card);
    else if (turn.wrap && turn.wrap.parentNode === inner) inner.insertBefore(card, turn.wrap);
    else inner.appendChild(card);
    turn.mateCards.set(task.id, card);
    keepScrolled(false);
  }

  // What the bot is doing now in this pass: 'thinking', 'searching', 'writing', or '' for none of these. Leaving
  // 'thinking' fixes the time the thinking took and folds its block (unless the person opened it). The live parts and
  // the notch are drawn again for the new state.
  function setPhase(turn, phase) {
    const was = turn.phase;
    if (was === phase) return;
    turn.phase = phase;
    if (was === 'thinking') turn.thoughtMs = Date.now() - turn.thoughtStart;
    if (turn.thoughtEl && !turn.thoughtTouched && (was === 'thinking' || phase === 'thinking')) {
      turn.thoughtEl.open = phase === 'thinking';
    }
    if (turn.thoughtEl) paintThought(turn);
    if (turn.searchRow) paintSearches(turn);
    renderNotch();
  }

  // Draws the live thinking block: its words, and its label, which counts the time while the bot is still thinking.
  function paintThought(turn) {
    const box = turn.thoughtEl;
    if (!box) return;
    const thinking = turn.phase === 'thinking';
    box.classList.toggle('live', thinking);
    const label = thinking ? R.thinkingLabel(Date.now() - turn.thoughtStart) : R.thoughtLabel(turn.thoughtMs);
    if (turn.thoughtTitle.textContent !== label) turn.thoughtTitle.textContent = label;
    const text = R.thoughtOf(turn.thoughtRaw);
    if (text === turn.thoughtShown) return;
    const body = turn.thoughtBody;
    const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 40; // a reader at the end keeps following
    const follow = nearBottom(); // so does a reader at the end of the chat, while the block grows
    body.textContent = text;
    turn.thoughtShown = text;
    if (stick) body.scrollTop = body.scrollHeight;
    if (follow) keepScrolled(true);
  }

  // Claude's limit was reached before it wrote a word: a model on this PC writes this reply, and the line above the words
  // says so. A later pass of the run that goes the same way gets its own line.
  function onFallback(turn, event) {
    const node = fellBackNode(event);
    if (!node) return;
    turn.fellBack = { model: event.model, why: event.why };
    showPart(turn, 'fellEl', node);
    keepScrolled(false);
  }

  // A piece of the thinking summary. Pieces come fast, so the block is drawn once a frame at most.
  function onThought(turn, event) {
    if (typeof event.text !== 'string' || !event.text) return;
    turn.thoughtRaw += event.text;
    if (!turn.thoughtStart) turn.thoughtStart = Date.now();
    if (!turn.thoughtEl) {
      const box = thoughtNode('', R.thinkingLabel(0), true, turn.assistantId);
      box.open = true;
      box.querySelector('summary').addEventListener('click', () => { turn.thoughtTouched = true; });
      turn.thoughtBody = box.querySelector('.thought-body');
      turn.thoughtTitle = box.querySelector('.thought-label');
      showPart(turn, 'thoughtEl', box);
      keepScrolled(false);
    }
    setPhase(turn, 'thinking');
    if (!turn.thoughtFrame) {
      turn.thoughtFrame = requestAnimationFrame(() => {
        turn.thoughtFrame = 0;
        paintThought(turn);
      });
    }
  }

  // The searches of the pass as chips: the row says "Searching" while the bot is still at it, and "Searched" after.
  function paintSearches(turn) {
    const row = searchRow(R.queryList(turn.searches), turn.phase === 'searching');
    if (!row) return;
    showPart(turn, 'searchRow', row);
    keepScrolled(false);
  }

  function onSearch(turn, event) {
    if (typeof event.query !== 'string') return;
    turn.searches.push(event.query);
    setPhase(turn, 'searching');
    paintSearches(turn);
  }

  // The pages found so far. The server sends the whole list each time, so the row is made again.
  function onSources(turn, event) {
    turn.sources = R.sourceList(event.sources);
    const row = sourcesRow(turn.sources);
    if (!row) return;
    showPart(turn, 'sourcesRow', row);
    keepScrolled(false);
  }

  function onEvent(turn, event) {
    if (turn.done) return;
    const mood = orbForEvent(event);
    if (event.t === 'done') {
      setOrb('done', turn.chatId);
      orbTimer = setTimeout(() => setOrb('idle', turn.chatId), ORB_DONE_MS);
    } else if (mood) {
      setOrb(mood, turn.chatId);
    }
    if (event.t === 'start') {
      if (turn.started) startPassBody(turn); // the second and later passes of a run open a reply of their own
      turn.started = true;
      turn.assistantId = event.assistantId;
    } else if (event.t === 'delta') {
      setPhase(turn, 'writing');
      turn.text += event.text;
      scheduleRender(turn);
    } else if (event.t === 'fallback') {
      onFallback(turn, event);
    } else if (event.t === 'thought') {
      onThought(turn, event);
    } else if (event.t === 'search') {
      onSearch(turn, event);
    } else if (event.t === 'sources') {
      onSources(turn, event);
    } else if (event.t === 'todos') {
      turn.todos = event.todos;
      if (state.chat && state.chat.id === turn.chatId) {
        state.chat.todos = event.todos;
        renderTodos();
      }
    } else if (event.t === 'task') {
      onTaskEvent(turn, event);
    } else if (event.t === 'handoff') {
      addHandoffCard(turn, event);
    } else if (event.t === 'tool') {
      addToolChip(turn, event);
    } else if (event.t === 'auto') {
      addRunChip(turn, event);
    } else if (event.t === 'work') {
      onWork(turn, event);
    } else if (event.t === 'done' || event.t === 'stopped') {
      setPhase(turn, '');
      turn.done = true;
      turn.outcome = event;
    } else if (event.t === 'error') {
      turn.done = true;
      turn.outcome = event;
      showTurnError(turn, event.kind, event.message);
    }
  }

  function setBusy(busy, botId, chatId, teamId) {
    state.busy = busy;
    state.busyBotId = busy ? botId : null;
    state.busyChatId = busy ? chatId : null;
    state.busyTeamId = busy && teamId ? teamId : null;
    // A new run starts "thinking" and takes away any "done" left from the last one. A run that ends goes idle, but a
    // "done" or a problem stays on the orb until the next run starts.
    if (busy) setOrb('thinking', chatId);
    else if (['thinking', 'writing', 'working'].indexOf(orbName) !== -1) setOrb('idle', orbChatId);
    const button = $('#btn-send');
    button.classList.toggle('stop', busy);
    button.setAttribute('aria-label', busy ? 'Stop' : 'Send message');
    button.title = busy ? 'Stop' : 'Send';
    $('#btn-attach').disabled = busy;
    clearInterval(state.notch.tick);
    if (!busy) state.run = null; // the strip goes with the run
    if (busy) {
      dropAnswerFlash(); // "Done" for the last reply must not hang on while the next one is being written
      state.notch.startedAt = Date.now();
      state.notch.tick = setInterval(() => {
        renderNotch();
        renderRun();
        if (state.turn && state.turn.phase === 'thinking') paintThought(state.turn); // the time so far
      }, 1000);
    }
    renderBots();
    renderTeams();
    renderTodos();
    renderNotch();
    renderRun();
    refreshPalette(); // Stop the reply is a row only while a reply is written
  }

  // What the notch says once a reply is over. These flashes belong to that reply: the next one starts afresh.
  function flashOutcome(turn) {
    const out = turn.outcome;
    if (!out) return;
    const flash = (model, ms, open) => flashNotch(Object.assign(model, { answer: true }), ms, open);
    if (out.t === 'error') playSound('problem');
    else if (out.t === 'done') playSound(turn.ended ? 'done' : 'receive');
    if (out.t === 'error') {
      flash({
        mode: 'error', icon: 'chip', chip: 'bad', chipIcon: 'bang', text: 'That did not work',
        meta: ERROR_TITLES[out.kind] || 'Error', detail: out.message || 'Something went wrong.',
      }, 9000, true);
    } else if (out.t === 'stopped') {
      flash({ mode: 'done', icon: 'chip', chip: 'warn', chipIcon: 'bang', text: 'Stopped', meta: '' }, 1800, false);
    } else if (turn.todos && state.chat && state.chat.id === turn.chatId) {
      flash(todoFlash('The list was updated'), 6000, true);
    } else {
      const tokens = out.usage && out.usage.output != null ? out.usage.output + ' tokens' : '';
      flash({ mode: 'done', icon: 'chip', chip: 'good', chipIcon: 'check', text: 'Done', meta: tokens }, 2400, false);
    }
  }

  // A new reply has started: the flash about the last one ("Done", "Stopped", an error, a list update) ends now,
  // and a notch that only that flash had opened folds up again. Update notices stay until they time out.
  function dropAnswerFlash() {
    const n = state.notch;
    if (!n.flash || !n.flash.answer) return;
    clearTimeout(n.flashTimer);
    n.flash = null;
    if (n.flashOpen) n.open = false;
    n.flashOpen = false;
  }

  // "The list was updated" says what the list was when the reply ended, so it is true only until the list changes
  // again (you tick or add a task) or you go to another chat. Then the notch shows the list as it stands.
  function dropListFlash() {
    const n = state.notch;
    if (!n.flash || n.flash.mode !== 'todo') return;
    clearTimeout(n.flashTimer);
    n.flash = null;
    if (n.flashOpen) n.open = false;
    n.flashOpen = false;
  }

  // ---- the orb at the top of the open chat: it shows what the bot is doing (web/orb.js draws it)
  const orbWide = window.matchMedia ? window.matchMedia(ORB_WIDE) : null;
  let orb = null; // the handle AetherOrb.mount gave, or null while no chat is open
  let orbSize = 0; // the size the orb was drawn at
  let orbName = 'idle'; // the state of the last run
  let orbChatId = null; // the chat that run is in
  let orbTimer = 0; // the timer that takes "done" back to idle

  // The orb state for a turn event, or '' when the event does not change the orb.
  function orbForEvent(event) {
    switch (event.t) {
      case 'start': case 'thought': return 'thinking';
      case 'delta': return 'writing';
      case 'work': case 'tool': case 'auto': case 'handoff': case 'search': return 'working';
      case 'error': return 'problem';
      case 'stopped': return 'idle';
      default: return '';
    }
  }

  // Shows the run's state when the open chat is the run's chat. Any other chat shows an idle orb.
  function drawOrb() {
    if (!orb) return;
    const here = !!state.chat && state.chat.id === orbChatId;
    orb.setState(here ? orbName : 'idle');
  }

  // A new state for the run in chatId. A timer still waiting is cleared first, so a new state always replaces "done".
  function setOrb(name, chatId) {
    clearTimeout(orbTimer);
    orbTimer = 0;
    orbName = name;
    orbChatId = chatId;
    drawOrb();
  }

  // No chat is open: the orb goes, and so does its timer.
  function destroyOrb() {
    clearTimeout(orbTimer);
    orbTimer = 0;
    if (orb) orb.destroy();
    orb = null;
    orbSize = 0;
  }

  // The orb is mounted while a chat is open. It is drawn again at the new size when the window crosses 640 px, and it
  // is taken away when no chat is open.
  function syncOrb() {
    const host = $('#chatOrb');
    if (!host || !window.AetherOrb) return;
    if (!state.chat) {
      destroyOrb();
      return;
    }
    const size = orbWide && !orbWide.matches ? 64 : 88;
    if (orb && size === orbSize) {
      drawOrb();
      return;
    }
    if (orb) orb.destroy();
    orbSize = size;
    orb = window.AetherOrb.mount(host, { size: size, state: 'idle' });
    drawOrb();
  }
  if (orbWide) {
    const redraw = () => { if (state.chat) syncOrb(); };
    if (orbWide.addEventListener) orbWide.addEventListener('change', redraw);
    else if (orbWide.addListener) orbWide.addListener(redraw);
  }

  async function runTurn(turn, payload) {
    turn.asked = { think: payload.body.think === true, search: payload.body.search === true };
    setBusy(true, turn.botId, turn.chatId, turn.teamId);
    state.turn = turn;
    state.controller = new AbortController();
    let started = false;
    let refusal = null; // why the server did not take the message, when it did not
    try {
      const res = await fetch('/api/chats/' + turn.chatId + '/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Aether-Token': TOKEN },
        body: JSON.stringify(payload.body),
        signal: state.controller.signal,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const error = new Error(data.error || 'The message was not sent (' + res.status + ').');
        error.code = data.code;
        error.status = res.status;
        throw error;
      }
      started = true;
      if (payload.onStarted) payload.onStarted(); // the server has the message: the words typed for it are not a draft any more
      const parser = L.createLineParser((event) => onEvent(turn, event));
      const decoder = new TextDecoder();
      const reader = res.body.getReader();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        parser.push(decoder.decode(chunk.value, { stream: true }));
      }
      parser.push(decoder.decode());
      parser.end();
      if (!turn.done) {
        onEvent(turn, { t: 'error', kind: 'connection', message: 'The connection ended before the reply was finished.' });
      }
    } catch (err) {
      if (!started) {
        // Nothing was saved: give the message and the attachments back to the composer.
        refusal = err;
        // restore(err) gives back what did not go, and returns true when it told the person why itself.
        const told = payload.restore ? payload.restore(err) === true : false;
        if (err.code === 'no_key') {
          openSettings('Add your API key to start chatting.', 'claude');
        } else if (err.code === 'local_off' || err.code === 'local_missing') {
          openSettings('', 'local');
          setNote('#local-msg', err.message, 'err');
        } else if (!payload.inChat && !told) {
          toast(err.message); // inChat: the caller shows the refusal in the chat instead
        }
      } else if (!turn.done) {
        onEvent(turn, { t: 'error', kind: 'network', message: 'Lost the connection to Aether: ' + err.message });
      }
    } finally {
      if (turn.frame) cancelAnimationFrame(turn.frame);
      turn.frame = 0;
      if (turn.thoughtFrame) cancelAnimationFrame(turn.thoughtFrame);
      turn.thoughtFrame = 0;
      setPhase(turn, '');
      if (turn.md && turn.text) renderLive(turn);
      state.controller = null;
      state.turn = null;
      setBusy(false);
      // A limit error says what to do about it from what a model on this PC could do, so that is looked up first.
      if (turn.outcome && turn.outcome.t === 'error' && R.isLimit(turn.outcome.kind)) await loadFallback();
      await refreshChat(turn.chatId);
      flashOutcome(turn);
      autoRead(turn);
    }
    // started: the server took the message. Otherwise status, code and message say why: status is 0 when the request
    // never reached the server, and all three are empty when the message was taken.
    return {
      started,
      status: refusal && refusal.status ? refusal.status : 0,
      code: refusal && refusal.code ? refusal.code : '',
      message: refusal && refusal.message ? refusal.message : '',
    };
  }

  // Claude needs the person's key; a model on this PC does not. Without one the settings open, and nothing is sent.
  function needsKey(model) {
    return !state.hasKey && !isLocalModel(model);
  }

  function keyMissing() {
    if (!needsKey(selectedModel())) return false;
    openSettings('Add your API key to start chatting.', 'claude');
    return true;
  }

  // The first message of a clean page makes the chat before it is sent, and Enter pressed again in that moment must not
  // send the same words twice. `making` is the part of that moment in which the chat is being made: the page must not be
  // moved to another bot or chat then, because the chat that comes back is this page's, and the message goes into it.
  let sending = false;
  let making = false;

  async function send() {
    if (state.busy || sending) return;
    if (refuseWhileEditing()) return;
    if (opening) {
      toast('A chat is still opening. Try again in a moment.'); // the page is about to change under the words
      return;
    }
    sending = true;
    try {
      await sendTyped();
    } finally {
      sending = false;
    }
  }

  async function sendTyped() {
    const input = $('#input');
    const text = input.value.trim();
    if (state.pending.some((p) => p.uploading)) {
      toast('Wait for the image to finish uploading.');
      return;
    }
    const attachments = state.pending.filter((p) => p.id);
    if (!text && !attachments.length) return;
    if (keyMissing()) return;
    if (attachments.length && isLocalModel(selectedModel())) {
      toast('Local models cannot see pictures yet. Pick a Claude model, or remove the picture.');
      return;
    }
    const snapshot = state.pending.slice();
    const draftBefore = draftKey(); // the chat, or the new chat for this bot, that the words were typed for
    const sentText = input.value; // what the box held when Enter was pressed: this is the message
    const wasClean = !state.chat;
    flushDraft(); // what is typed now is kept before the composer is emptied
    try {
      if (wasClean) {
        making = true;
        await createChat();
      }
    } catch (err) {
      toast(err.message);
      return;
    } finally {
      making = false;
    }
    if (!state.chat) return;
    // The clean page's words are the message now. Words typed while the chat was being made are the next message's: they
    // stay in the box, and are kept with the chat that was made.
    if (wasClean) forgetDraft(draftBefore);
    input.value = input.value.startsWith(sentText) ? input.value.slice(sentText.length) : input.value;
    if (input.value) scheduleDraft();
    autosize();
    syncSlashMenu(false);
    clearPending();
    stopReading(); // the new reply is on its way: the old one is not read over it
    const sentAtts = attachments.map((a) => ({ id: a.id, name: a.name, mediaType: a.mediaType }));
    state.chat.messages.push({ id: 'local', role: 'user', text, attachments: sentAtts });
    const turn = startTurnUI(true);
    const restore = () => {
      // Words typed since stay too, after the ones that did not go.
      input.value = input.value ? sentText + '\n' + input.value : sentText;
      scheduleDraft(); // the words are in the box of the page that is on screen now: they are kept with it
      autosize();
      syncSlashMenu(false);
      state.pending = snapshot;
      renderChips();
    };
    playSound('send');
    await runTurn(turn, {
      body: Object.assign({ text, attachments: sentAtts, work: workRequest() }, researchFields()), restore,
      onStarted: () => dropDraft(draftBefore, sentText), // the draft goes once the server has the message, not when the reply ends
    });
  }

  // A next-step button was pressed: its words go out as the next message. The composer is left exactly as it was,
  // with the words and pictures waiting in it, and gets the keyboard back.
  async function sendNext(text) {
    if (state.busy || !state.chat || !text) return;
    if (refuseWhileEditing()) return;
    if (keyMissing()) return;
    $('#input').focus();
    stopReading();
    state.chat.messages.push({ id: 'local', role: 'user', text, attachments: [] });
    const turn = startTurnUI(true);
    // Nothing to give back to the composer if the message never left: the chat is reloaded, and the buttons with it.
    playSound('send');
    await runTurn(turn, {
      body: Object.assign({ text, attachments: [], work: workRequest() }, researchFields()), restore: null,
    });
  }

  // ---- edit and send again: the last message of the person opens in its place, to change its words. Saving takes the
  // answers to it back and asks for new ones (the engine's `edit`, which is Regenerate with new words), and names the
  // message it changes, so the engine refuses when another message was written after it. What is typed in the editor is
  // kept in state.edits, one for each chat, so a redraw of the thread, a refused save or a visit to another chat never
  // loses it. The box below does not send while an edit is open in the chat, so the words in it are not left behind either.
  const editOpenFor = (message) => {
    const edit = state.chat ? state.edits.get(state.chat.id) : null;
    return !!edit && edit.id === message.id;
  };

  const editInput = () => document.querySelector('#thread .edit-input');

  function refuseWhileEditing() {
    if (!state.chat || !state.edits.has(state.chat.id)) return false;
    toast('Send or cancel the edit of your last message first.');
    return true;
  }

  // Words go into the message box under what is there, with a blank line between. The keyboard stays where it is.
  function giveBackWords(words) {
    const input = $('#input');
    const held = input.value.replace(/\s+$/, '');
    input.value = held ? held + '\n\n' + words : words;
    autosize();
    scheduleDraft(); // the words are in the box of the page that is on screen now: they are kept with it
    syncSlashMenu(false);
  }

  // An edit that cannot go on: its message is gone, or is not the last one of the person any more. What was typed in it is
  // not lost: it goes into the message box, and the person is told. tell: say so even when nothing was typed that the chat
  // does not have already. Returns whether there was an edit.
  function endEdit(chatId, tell) {
    const edit = state.edits.get(chatId);
    if (!edit) return false;
    state.edits.delete(chatId);
    const words = edit.text.trim();
    const typed = words !== '' && words !== edit.was.trim();
    if (typed) giveBackWords(words);
    if (typed || tell) toast('That is not your last message any more.' + (typed ? ' What you typed is in the message box.' : ''));
    return true;
  }

  // The editor grows with its words, up to the height the stylesheet allows.
  function settleEdit(input, focus) {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 260) + 'px';
    if (focus) input.focus();
  }

  // Under the last message of the person: the Edit button (while it can be used), and a mark on a message that was changed.
  function userFoot(message, canEdit) {
    if (!message.edited && !canEdit) return null;
    const foot = el('div', 'msg-foot user-foot');
    if (message.edited) foot.appendChild(el('span', 'tag', 'Edited'));
    if (canEdit) {
      const edit = el('button', 'act edit-btn', 'Edit');
      edit.type = 'button';
      edit.title = 'Change this message and get a new answer';
      edit.addEventListener('click', beginEdit);
      foot.appendChild(edit);
    }
    return foot;
  }

  function editBox(message) {
    const chatId = state.chat.id;
    const box = el('div', 'edit-box');
    const input = el('textarea', 'edit-input');
    input.value = state.edits.get(chatId).text;
    input.rows = 1;
    input.setAttribute('aria-label', 'Your message, open to change');
    input.addEventListener('input', () => {
      const live = state.edits.get(chatId);
      if (live && live.id === message.id) live.text = input.value;
      settleEdit(input, false);
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return; // Escape and Enter belong to the input method while it is composing
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation(); // the key closes the editor, and nothing else behind it
        cancelEdit();
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat) saveEdit(); // a key held down saves once
      }
    });
    const pictures = Array.isArray(message.attachments) && message.attachments.length > 0;
    const row = el('div', 'edit-row');
    row.appendChild(el('p', 'edit-note', pictures ? 'The answer will be written again. The pictures stay.' : 'The answer will be written again.'));
    const cancel = el('button', 'btn ghost small', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', cancelEdit);
    const save = el('button', 'btn small', 'Send again');
    save.type = 'button';
    save.addEventListener('click', saveEdit);
    row.append(cancel, save);
    box.append(input, row);
    return box;
  }

  function beginEdit() {
    if (state.busy || !state.chat) return;
    const chatId = state.chat.id;
    const messages = state.chat.messages;
    const at = PAL.editable(messages, state.busy);
    if (at < 0) {
      toast('There is no message of yours to edit yet.');
      return;
    }
    const open = state.edits.get(chatId);
    const kept = !!open && open.id === messages[at].id;
    if (kept) {
      // Already open (the search box lists Edit while it is): the words typed so far, and the cursor in them, stay.
      if (!editInput()) renderThread(true);
    } else {
      if (open) endEdit(chatId, false); // an editor left open on a message that is not the last one any more
      const words = messages[at].text || '';
      state.edits.set(chatId, { id: messages[at].id, text: words, was: words });
      renderThread(true);
    }
    const input = editInput();
    if (input) {
      const from = input.selectionStart;
      const to = input.selectionEnd;
      settleEdit(input, true);
      if (kept) input.setSelectionRange(from, to); // the words typed so far, and the cursor or selection in them, are as they were
      else input.setSelectionRange(input.value.length, input.value.length);
      input.scrollIntoView({ block: 'nearest' });
    }
  }

  function cancelEdit() {
    if (!state.chat || !state.edits.delete(state.chat.id)) return;
    renderThread(true);
    const button = document.querySelector('#thread .edit-btn');
    if (button) button.focus();
  }

  async function saveEdit() {
    if (state.busy || !state.chat) return;
    const chatId = state.chat.id;
    const edit = state.edits.get(chatId);
    if (!edit) return;
    const messages = state.chat.messages;
    const at = PAL.editable(messages, false);
    if (at < 0 || messages[at].id !== edit.id) {
      endEdit(chatId, true); // what was typed goes to the message box
      renderThread(true);
      $('#input').focus();
      return;
    }
    const message = messages[at];
    const text = edit.text.trim();
    if (!text && !(Array.isArray(message.attachments) && message.attachments.length)) {
      toast('Type a message first, or press Cancel.');
      return;
    }
    if (keyMissing()) return;
    stopReading();
    state.edits.delete(chatId);
    // The thread shows what it will be: the new words, and the answers gone (the engine takes them back too).
    if (text !== message.text) message.edited = true;
    message.text = text;
    messages.length = at + 1;
    $('#input').focus(); // the editor is about to go: the keyboard goes to the message box, not nowhere
    const turn = startTurnUI(false);
    // Nothing was changed if the engine refused: the thread comes back as it was, and the editor with the words typed.
    // When the message is not the last one any more the words go to the message box instead, and the person is told.
    const restore = (err) => {
      state.edits.set(chatId, { id: message.id, text: edit.text, was: edit.was });
      return !!err && err.code === 'conflict' && endEdit(chatId, true);
    };
    playSound('send');
    const result = await runTurn(turn, {
      body: Object.assign({ edit: true, editOf: message.id, text, work: workRequest() }, researchFields()), restore,
    });
    const again = result.started ? null : editInput(); // refused: the editor is back with the words, and has the keyboard
    if (again) settleEdit(again, true);
  }

  async function regenerate() {
    if (state.busy || !state.chat) return;
    if (refuseWhileEditing()) return;
    const messages = state.chat.messages;
    if (!messages.length || messages[messages.length - 1].role !== 'assistant') return;
    if (messages[messages.length - 1].from) return; // a teammate's answer is kept; only the lead's reply is redone
    if (keyMissing()) return;
    stopReading();
    messages.pop();
    const turn = startTurnUI(false);
    await runTurn(turn, {
      body: Object.assign({ regenerate: true, work: workRequest() }, researchFields()), restore: null,
    });
  }

  async function stopReply() {
    if (!state.chat) return;
    try {
      await api('/api/chats/' + state.chat.id + '/stop', 'POST', {});
    } catch (err) {
      toast(err.message);
    }
  }

  // ---- storage on this PC: the slider, the switches, the Voice and sound settings, drafts and waiting introductions.
  // Aether serves this page from a different port at every start, and the browser keeps its local storage for each
  // address, so local storage alone would forget all of it at a restart. web/prefs.js keeps the page's copy in local
  // storage (a read never waits) and sends every change to the engine, which keeps it in prefs.json and gives it back
  // when the page opens. A blocked local storage only loses what is kept for this visit.
  const PREFS = AP.create({
    local: {
      get: (key) => window.localStorage.getItem(key),
      set: (key, value) => window.localStorage.setItem(key, value),
      remove: (key) => window.localStorage.removeItem(key),
    },
    remote: {
      load: async () => (await api('/api/prefs')).prefs,
      save: (changes, options) => api('/api/prefs', 'POST', { set: changes }, { keepalive: options.keepalive }),
    },
    known: [WORK_KEY, RESEARCH_KEY, VOICE_KEY, DRAFT_KEY, INTRO_KEY, SOUND_KEY],
    onProblem: (text) => toast(text, 'problem'),
  });

  function storeRead(key) {
    return PREFS.get(key);
  }

  function storeWrite(key, value) {
    PREFS.set(key, value);
  }

  // The choices that outlast a restart come from the engine before anything reads them. This never stops the page from
  // opening: when the engine does not answer, the page starts from this visit's own storage and the load is tried again.
  async function loadPrefs() {
    await PREFS.hydrate();
    if (window.AetherSounds) window.AetherSounds.reload(); // it read its settings when its file loaded, before the engine's copy was here
  }

  // ---- work time: how long a bot may keep working on one message (the slider under the send bar)
  function loadWork() {
    state.work = WORK.sliderValue(storeRead(WORK_KEY));
    paintWork();
  }

  function paintWork() {
    const slider = $('#workSlider');
    const label = WORK.sliderLabel(state.work);
    if (slider.value !== String(state.work)) slider.value = String(state.work);
    slider.setAttribute('aria-valuetext', label);
    slider.style.setProperty('--fill', (state.work / WORK.CONTINUOUS * 100).toFixed(2) + '%');
    $('#workLabel').textContent = label;
  }

  function setWork(value) {
    state.work = WORK.sliderValue(value);
    storeWrite(WORK_KEY, String(state.work));
    paintWork();
  }

  // The "work" field of a message: null when the slider is Off, else the run it asks for.
  function workRequest() {
    return WORK.requestFor(state.work);
  }

  // ---- Think and Search: two switches under the text box, saved on this PC. Each one that is on goes with the message.
  // Why they cannot be used with the bot on screen: 'console' (it answers through the Console), 'local' (a model on
  // this PC), or '' (they can). The engine decides the same way (src/turn.cpp), so a message never carries a switch
  // that would be refused. Before the bots have loaded there is nothing to judge, so they count as usable.
  function researchKind() {
    if (!state.bots.length) return '';
    const bot = currentBot();
    const route = AA.routeFor(state.consoleDefault, bot, { team: !!currentTeam(), local: isLocalModel(selectedModel()) });
    if (route) return 'console';
    return isLocalModel(selectedModel()) ? 'local' : '';
  }

  function loadResearch() {
    state.research = R.switchesFrom(storeRead(RESEARCH_KEY));
    paintResearch();
  }

  function paintResearch() {
    const pills = R.pillsFor(state.research, researchKind());
    for (const [id, name] of [['#btnThink', 'think'], ['#btnSearch', 'search']]) {
      const button = $(id);
      button.setAttribute('aria-pressed', pills[name].pressed ? 'true' : 'false');
      button.setAttribute('aria-disabled', pills[name].blocked ? 'true' : 'false');
    }
    $('#modeNote').textContent = pills.note;
    $('#modeNote').title = pills.reason;
  }

  function toggleResearch(name) {
    const kind = researchKind();
    if (kind) {
      toast(R.reasonFor(kind)); // a blocked pill says why, and keeps what was saved
      return;
    }
    state.research[name] = state.research[name] !== true;
    storeWrite(RESEARCH_KEY, R.switchesText(state.research));
    if (state.research[name]) playSound('toggle');
    paintResearch();
  }

  // The "think" and "search" fields of a message: only the switches that are on, and none when they cannot be used.
  function researchFields() {
    return R.requestFor(state.research, researchKind());
  }

  // ---- drafts: what is typed and not sent is kept per chat (or per bot, for a chat not made yet) until it is sent
  function draftKey() {
    return state.chat ? state.chat.id : 'new:' + (state.teamId || currentBot().id);
  }

  function readDrafts() {
    try {
      const map = JSON.parse(storeRead(DRAFT_KEY) || '{}');
      return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
    } catch (err) {
      return {};
    }
  }

  // The oldest drafts go first, when there are more than MAX_DRAFTS or all of them are longer than DRAFT_TOTAL_CHARS. The
  // draft that was typed last stands last in the map, so it is the last to go.
  function writeDrafts(map) {
    const keys = Object.keys(map);
    while (keys.length > MAX_DRAFTS) delete map[keys.shift()];
    const cost = (key) => JSON.stringify(key).length + JSON.stringify(map[key]).length + 2;
    let size = 2;
    for (const key of keys) size += cost(key);
    while (keys.length > 1 && size > DRAFT_TOTAL_CHARS) {
      size -= cost(keys[0]);
      delete map[keys.shift()];
    }
    storeWrite(DRAFT_KEY, JSON.stringify(map));
  }

  function saveDraft(key, text) {
    const map = readDrafts();
    delete map[key]; // a draft that is typed again moves to the end: it is the newest
    state.heldDrafts.delete(key);
    if (typeof text === 'string' && text.trim()) {
      if (text.length <= DRAFT_MAX_CHARS) {
        map[key] = text;
      } else {
        state.heldDrafts.set(key, text); // too long for the file the engine keeps: held in memory, until Aether is closed
        while (state.heldDrafts.size > MAX_HELD) state.heldDrafts.delete(state.heldDrafts.keys().next().value);
      }
    }
    writeDrafts(map);
  }

  // A key press starts the wait. The text is saved when the wait ends, or at once when the chat changes or the page
  // closes.
  function scheduleDraft() {
    clearTimeout(state.draftTimer);
    state.draftFor = draftKey();
    if (!state.draftSince) state.draftSince = Date.now();
    const wait = Math.min(DRAFT_MS, Math.max(0, state.draftSince + DRAFT_LONGEST_MS - Date.now()));
    state.draftTimer = setTimeout(flushDraft, wait);
  }

  function flushDraft() {
    if (!state.draftTimer) return;
    clearTimeout(state.draftTimer);
    state.draftTimer = 0;
    state.draftSince = 0;
    saveDraft(state.draftFor, $('#input').value);
  }

  // The page is being left for another one, and the box is about to hold that page's words. What is typed stays with this
  // page. Words too long to be saved for the next visit stay for this one, and the person is told that.
  function leaveDraft() {
    flushDraft();
    if ($('#input').value.length > DRAFT_MAX_CHARS) {
      toast('Those words are too long to save for later (the limit is ' + DRAFT_MAX_CHARS.toLocaleString('en-US') +
        ' letters). They stay with this chat only until you close Aether.', 'problem');
    }
  }

  // Taken away once the server has the message, and only when the saved text is still the text that was sent.
  function dropDraft(key, text) {
    const map = readDrafts();
    if (map[key] === text) {
      delete map[key];
      writeDrafts(map);
    }
    if (state.heldDrafts.get(key) === text) state.heldDrafts.delete(key);
  }

  // A chat that is deleted takes its draft with it, including a draft that is still waiting to be saved.
  function forgetDraft(key) {
    if (state.draftTimer && state.draftFor === key) {
      clearTimeout(state.draftTimer);
      state.draftTimer = 0;
      state.draftSince = 0;
    }
    state.heldDrafts.delete(key);
    const map = readDrafts();
    delete map[key];
    writeDrafts(map);
  }

  // The composer shows the draft of the chat it now belongs to, and nothing else.
  function loadDraft() {
    const key = draftKey();
    const saved = readDrafts()[key];
    const text = typeof saved === 'string' ? saved : state.heldDrafts.get(key);
    $('#input').value = typeof text === 'string' ? text : '';
    autosize();
    state.slashDismissed = '';
    syncSlashMenu(false); // a menu left open for the last page's words goes with them
  }

  // ---- introductions: a bot made here says hello once, in its own chat; without a key the hello waits for one
  function pendingIntros() {
    let list = [];
    try {
      const raw = JSON.parse(storeRead(INTRO_KEY) || '[]');
      if (Array.isArray(raw)) list = raw;
    } catch (err) {
      list = [];
    }
    return list.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 100).slice(-MAX_INTROS);
  }

  function setPendingIntros(list) {
    storeWrite(INTRO_KEY, JSON.stringify(list.slice(-MAX_INTROS)));
  }

  function waitForIntro(chatId) {
    setPendingIntros(pendingIntros().filter((id) => id !== chatId).concat([chatId]));
  }

  function forgetIntro(chatId) {
    setPendingIntros(pendingIntros().filter((id) => id !== chatId));
  }

  // The note above the composer, for a chat whose hello waits for a key. Nothing is sent until a key is saved.
  function renderIntroNote() {
    const note = $('#intro-note');
    const chat = state.chat;
    note.hidden = !(!!chat && pendingIntros().indexOf(chat.id) !== -1 && needsKey(chat.model));
  }

  // A bot that was just made gets its chat now, so its hello is kept even when no key is saved yet.
  async function startIntro(bot) {
    let chat = null;
    try {
      chat = await api('/api/chats', 'POST', { botId: bot.id });
    } catch (err) {
      toast(err.message);
      return;
    }
    waitForIntro(chat.id);
    // The hello takes the page only when nothing else is going on. A chat the person chose after the bot was saved, and
    // that is still on its way, is the last choice: the hello's chat waits in the list, empty, for when it is opened.
    if (pageIsFree() && !opening && !state.chat && !state.teamId && state.botId === bot.id) {
      state.chat = chat;
      state.chatId = chat.id;
      state.draftModel = '';
      await loadChats().catch(() => {});
      setChrome();
      renderThread(false);
      await runIntro(chat.id);
    } else {
      await loadChats().catch(() => {});
    }
  }

  // Asks for the hello in the chat it belongs to. A chat that has messages already, or that the server no longer has
  // (409 or 404), drops it. Without a key it waits, and the note above the composer says what is missing.
  async function runIntro(chatId) {
    const chat = state.chat;
    if (!chat || chat.id !== chatId || state.busy || pendingIntros().indexOf(chatId) === -1) return;
    if (chat.messages && chat.messages.length) {
      forgetIntro(chatId);
      renderIntroNote();
      return;
    }
    if (needsKey(chat.model)) {
      renderIntroNote();
      return;
    }
    playSound('intro');
    const turn = startTurnUI(false);
    const result = await runTurn(turn, {
      body: { intro: true, work: workRequest() }, restore: null, inChat: true,
    });
    if (result.started || result.status === 409 || result.status === 404) forgetIntro(chatId);
    // A hello the server refused (a chat that has messages already, for one) is said in the chat, not in a toast.
    if (!result.started && result.message && state.chat && state.chat.id === chatId) {
      // Status 0 means the request never reached Aether, so the words say what to check. A refusal shows its own words.
      chatErrorLine(result.status ? result.message : 'Cannot reach Aether on this PC. Is it still running?');
    }
    renderIntroNote();
  }

  // An error line at the end of the open chat, for a request the server refused.
  function chatErrorLine(message) {
    const thread = $('#thread');
    let inner = threadInner();
    if (!thread) return;
    if (!inner) {
      inner = el('div', 'thread-inner');
      thread.textContent = '';
      thread.appendChild(inner);
    }
    const empty = $('#empty');
    if (empty) empty.hidden = true;
    thread.hidden = false;
    inner.appendChild(errorNode('bad_request', message));
    keepScrolled(true);
  }

  // ---- notices: the balloon's words also come here as toasts, while the page is open and visible
  let noticeBusy = false; // a look is on its way; the look sets the next one when it ends

  // Sets the next look. The looks are one chain of timers, so two never run at once.
  function scheduleNotices(ms) {
    clearTimeout(state.noticeTimer);
    state.noticeTimer = setTimeout(pollNotices, ms);
  }

  // The first look asks for the newest notice only (after=-1), so the old ones do not pop up. Later looks show what
  // came since the last one. A look that fails waits NOTICE_RETRY_MS before the next. A hidden page does not ask.
  async function pollNotices() {
    state.noticeTimer = 0;
    if (noticeBusy) return;
    noticeBusy = true;
    let wait = NOTICE_MS;
    try {
      if (!document.hidden) {
        const first = state.noticeAfter === -2;
        const data = await api('/api/notices?after=' + (first ? -1 : state.noticeAfter));
        const last = Number.isInteger(data.last) ? data.last : state.noticeAfter;
        const items = Array.isArray(data.items) ? data.items : [];
        if (!first) {
          const fresh = items.filter((item) => item && typeof item === 'object' && item.id > state.noticeAfter);
          for (const item of fresh.slice(-TOAST_MAX)) toast(item.text, item.kind, item.title);
          if (fresh.length) refreshAfterNotice();
        }
        state.noticeAfter = last;
      }
    } catch (err) {
      wait = NOTICE_RETRY_MS; // a look that failed shows nothing; the next one waits for the retry
    } finally {
      noticeBusy = false;
      scheduleNotices(wait);
    }
  }

  // A notice can mean something changed behind the page: a routine ran and made a chat, or finished one. The chat list is
  // read again, and the routine list too when Settings shows it, so what a toast speaks of is there to open.
  function refreshAfterNotice() {
    loadChats().catch(() => {});
    if (state.tab === 'routines' && !$('#settings').hidden) refreshRoutines();
  }

  function startNotices() {
    scheduleNotices(0);
  }

  // ---- composer
  function autosize() {
    const input = $('#input');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 220) + 'px';
  }

  async function addFiles(fileList) {
    for (const file of Array.from(fileList || [])) {
      if (state.pending.length >= MAX_FILES) {
        toast('Up to ' + MAX_FILES + ' images per message.');
        break;
      }
      if (IMAGE_TYPES.indexOf(file.type) === -1) {
        toast(file.name + ': only PNG, JPEG, GIF and WEBP images can be attached.');
        continue;
      }
      if (file.size > MAX_BYTES) {
        toast(file.name + ' is larger than 5 MB.');
        continue;
      }
      const item = { name: file.name, uploading: true, id: null, mediaType: file.type, previewUrl: URL.createObjectURL(file) };
      state.pending.push(item);
      renderChips();
      try {
        const side = await longestSide(item.previewUrl);
        if (!side) throw new Error(file.name + ' could not be read as an image.');
        if (side > MAX_PIXELS) throw new Error(file.name + ' is more than ' + MAX_PIXELS + ' pixels on one side.');
        const data = await readBase64(file);
        const saved = await api('/api/uploads', 'POST', { name: file.name, data: data });
        item.id = saved.id;
        item.mediaType = saved.mediaType;
        item.uploading = false;
      } catch (err) {
        state.pending = state.pending.filter((other) => other !== item);
        URL.revokeObjectURL(item.previewUrl);
        toast(err.message);
      }
      renderChips();
    }
  }

  // 0 when the file is not a picture the page can open.
  function longestSide(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(Math.max(img.naturalWidth, img.naturalHeight));
      img.onerror = () => resolve(0);
      img.src = url;
    });
  }

  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',').pop());
      reader.onerror = () => reject(new Error('The image could not be read.'));
      reader.readAsDataURL(file);
    });
  }

  // ---- settings and the key
  function showTab(name) {
    state.tab = name;
    for (const tab of document.querySelectorAll('.tab')) {
      const on = tab.dataset.tab === name;
      tab.classList.toggle('on', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      $('#' + tab.getAttribute('aria-controls')).hidden = !on; // each tab names its own pane
    }
    if (name === 'local') loadLocal();
    if (name === 'skills') renderSkillList();
    if (name === 'routines') {
      if (!state.editingRoutine) fillRoutineBots($('#routine-bot').value); // a bot added since the last visit is listed
      renderRoutineList();
      refreshRoutines();
    }
    if (name === 'updates') {
      renderUpdate();
      pollUpdate();
    }
  }

  function openSettings(message, tab) {
    $('#settings').hidden = false;
    $('#key-input').value = '';
    if (message) {
      setNote('#key-msg', message, 'err');
    } else if (state.keyError) {
      setNote('#key-msg', state.keyError, 'err');
    } else {
      setNote('#key-msg', state.hasKey ? 'A key is saved. Paste a new one to replace it.' : 'No key saved yet.');
    }
    showTab(tab || state.tab || 'claude');
    loadTools(); // the bot tools and sound panes load on every open, so they show what is saved now
    loadSound();
    loadVoicePane();
    loadAllBots();
    setTimeout(() => {
      if (state.tab === 'claude' && !$('#settings').hidden) $('#key-input').focus();
    }, 30);
  }

  function closeSettings() {
    if (speech && state.reading === TRY_KEY) speech.stop(); // the sample does not play on behind a closed window
    $('#settings').hidden = true;
    $('#key-input').value = '';
    $('#input').focus();
  }

  async function saveKey() {
    const input = $('#key-input');
    const key = input.value.trim();
    if (!key) {
      setNote('#key-msg', 'Paste your key first.', 'err');
      return;
    }
    setNote('#key-msg', 'Saving...');
    try {
      await api('/api/key', 'POST', { key: key });
      input.value = '';
      state.hasKey = true;
      state.keyError = null;
      updateKeyStatus();
      setNote('#key-msg', 'Key saved on this PC.', 'ok');
      renderIntroNote();
      if (state.chat) runIntro(state.chat.id); // a hello that waited for a key goes now
    } catch (err) {
      setNote('#key-msg', err.message, 'err');
    }
  }

  async function testKey() {
    setNote('#key-msg', 'Testing the key...');
    try {
      const result = await api('/api/key/test', 'POST', { model: currentBot().model });
      setNote('#key-msg', 'The key works. ' + modelLabel(result.model) + ' answered.', 'ok');
    } catch (err) {
      setNote('#key-msg', err.message, 'err');
    }
  }

  async function forgetKey() {
    const ok = await confirmBox('Forget the saved API key? You will need to paste it again.', 'Forget key');
    if (!ok) return;
    try {
      await api('/api/key/clear', 'POST', {});
      state.hasKey = false;
      state.keyError = null;
      updateKeyStatus();
      setNote('#key-msg', 'The key was forgotten.', 'ok');
    } catch (err) {
      setNote('#key-msg', err.message, 'err');
    }
  }

  // ---- bot tools (Settings)
  let toolsDirty = false; // the form has changes that are not saved yet, so a reload must not wipe them
  let toolsEdits = 0; // counts the changes, so a save that ends after a change does not overwrite it

  // The tools controls, or null when one of them is missing from the page.
  function toolsFields() {
    const fields = {
      on: $('#toolsOn'),
      files: $('#toolsFiles'),
      web: $('#toolsWeb'),
      history: $('#toolsHistory'),
      tests: $('#toolsTests'),
      notify: $('#toolsNotify'),
      command: $('#toolsTestCommand'),
      seconds: $('#toolsTestSeconds'),
      save: $('#toolsSave'),
    };
    return Object.keys(fields).every((key) => fields[key]) ? fields : null;
  }

  // The switches decide what can change. The files, web, history and tests switches need tools on. The command and the
  // time limit need tests on too. The notices switch stays on.
  function syncToolsForm() {
    const f = toolsFields();
    if (!f) return;
    f.files.disabled = !f.on.checked;
    f.web.disabled = !f.on.checked;
    f.history.disabled = !f.on.checked;
    f.tests.disabled = !f.on.checked;
    f.command.disabled = !f.on.checked || !f.tests.checked;
    f.seconds.disabled = !f.on.checked || !f.tests.checked;
  }

  // Shows the server's tool settings in the form.
  function fillTools(data) {
    const f = toolsFields();
    if (!f || !data || typeof data !== 'object') return;
    f.on.checked = data.enabled === true;
    f.files.checked = data.files === true;
    f.web.checked = data.web === true;
    f.history.checked = data.history === true;
    f.tests.checked = data.tests === true;
    f.notify.checked = data.notifications === true;
    f.command.value = typeof data.testCommand === 'string' ? data.testCommand : '';
    f.seconds.value = Number.isInteger(data.testSeconds) ? String(data.testSeconds) : '';
    syncToolsForm();
  }

  // Loads the saved tool settings into the form. A form with changes that are not saved yet is left as it is.
  async function loadTools() {
    if (toolsDirty || !toolsFields()) return;
    setNote('#toolsStatus', ''); // a message from the last visit does not carry over
    try {
      const data = await api('/api/tools');
      if (!toolsDirty) fillTools(data);
    } catch (err) {
      setNote('#toolsStatus', err.message, 'err');
    }
  }

  // A change to the form. It is not saved yet, and the message about the last save no longer applies.
  function onToolsEdit() {
    toolsDirty = true;
    toolsEdits += 1;
    syncToolsForm();
    setNote('#toolsStatus', '');
  }

  // Saves all eight tool settings. The time limit is checked here first, so the server gets only whole numbers in range.
  async function saveTools() {
    const f = toolsFields();
    if (!f) return;
    const typed = f.seconds.value.trim();
    const seconds = Number(typed);
    if (!/^\d+$/.test(typed) || seconds < TOOL_SECONDS_MIN || seconds > TOOL_SECONDS_MAX) {
      setNote('#toolsStatus', 'Type a whole number from 5 to 600.', 'err');
      f.seconds.focus();
      return;
    }
    const sentAt = toolsEdits;
    f.save.disabled = true;
    setNote('#toolsStatus', 'Saving...');
    try {
      const saved = await api('/api/tools', 'POST', {
        enabled: f.on.checked,
        files: f.files.checked,
        tests: f.tests.checked,
        testCommand: f.command.value,
        testSeconds: seconds,
        notifications: f.notify.checked,
        web: f.web.checked,
        history: f.history.checked,
      });
      if (sentAt === toolsEdits) {
        toolsDirty = false;
        fillTools(saved);
      }
      setNote('#toolsStatus', 'Saved.', 'ok');
    } catch (err) {
      setNote('#toolsStatus', err.message, 'err');
    } finally {
      f.save.disabled = false;
    }
  }

  // ---- the Console agent for every bot (Settings, Console)
  let allLookup = null; // the agents and environments from the last Find, or null before one
  let allLooking = false; // a Find is on its way
  let allBotsDirty = false; // the form has changes that are not saved yet
  let allBotsEdits = 0; // counts the changes, so a save does not overwrite a change made while it was on its way

  // The Console agent that answers the open chat, as the engine picks it: the bot's own, else the one for all bots.
  function headModel(bot, team) {
    const route = team ? '' : AA.routeFor(state.consoleDefault, bot, { local: isLocalModel(selectedModel()) });
    if (route) return 'Console: ' + AA.label(route === 'bot' ? bot.consoleAgent : state.consoleDefault);
    return shortModel(selectedModel());
  }

  // The words under the switch and the state of its controls: Find and the two choices work only while it is on.
  function paintAllBots() {
    if (!$('#allBotsOn')) return;
    $('#allBotsSummary').textContent = AA.summary(state.consoleDefault);
    const enabled = $('#allBotsOn').checked;
    $('#allBotsFind').disabled = !enabled || allLooking;
    $('#allBotsAgent').disabled = !enabled;
    $('#allBotsEnv').disabled = !enabled;
  }

  // The header and the research switches show what answers the open chat. Called whenever the saved choice changes.
  function refreshConsoleView() {
    if (state.bots.length) setChrome();
    paintResearch();
  }

  // Shows a choice in the form. The saved ids are always offered, so they can be seen before any Find.
  function fillAllBots(saved) {
    state.consoleDefault = saved;
    $('#allBotsOn').checked = saved.allBots;
    const agents = allLookup ? allLookup.agents : [];
    const envs = allLookup ? allLookup.environments : [];
    fillConsoleSelect($('#allBotsAgent'), withSavedAgent(agents, saved.agentId, saved.agentName), [saved.agentId], saved.agentId, 'Choose an agent');
    fillConsoleSelect($('#allBotsEnv'), envs, [saved.environmentId], saved.environmentId, 'Choose an environment');
    allBotsDirty = false;
    paintAllBots();
    refreshConsoleView();
  }

  // Loads the saved choice into the form on every open. A form with changes that are not saved yet is left as it is.
  async function loadAllBots() {
    if (allBotsDirty || !$('#allBotsOn')) return;
    allLookup = null; // a Find is for the key that made it, so the next open starts without one
    setNote('#allBotsStatus', '');
    try {
      const saved = AA.normalize(await api('/api/console/default'));
      if (!allBotsDirty) fillAllBots(saved);
    } catch (err) {
      setNote('#allBotsStatus', err.message, 'err');
    }
  }

  // A change to the form. It is not saved yet, and the message about the last save no longer applies.
  function onAllBotsEdit() {
    allBotsDirty = true;
    allBotsEdits += 1;
    paintAllBots();
    setNote('#allBotsStatus', '');
  }

  // Asks the Console which agents and environments this key can use, and suggests Lightning and the only environment.
  async function findAllBots() {
    const agent = $('#allBotsAgent');
    const env = $('#allBotsEnv');
    if (allLooking) return;
    allLooking = true;
    paintAllBots();
    setNote('#allBotsStatus', AA.TEXT.looking);
    try {
      const data = (await api('/api/console/lookup')) || {};
      const agents = Array.isArray(data.agents) ? data.agents : [];
      const envs = Array.isArray(data.environments) ? data.environments : [];
      allLookup = { agents: agents, environments: envs };
      fillConsoleSelect(agent, withSavedAgent(agents, state.consoleDefault.agentId, state.consoleDefault.agentName),
        [state.consoleDefault.agentId], agent.value, 'Choose an agent');
      fillConsoleSelect(env, envs, [state.consoleDefault.environmentId], env.value, 'Choose an environment');
      agent.value = agent.value || AA.pickAgent(agents);
      env.value = AA.pickEnvironment(envs, env.value);
      if (agents.length && envs.length) {
        onAllBotsEdit();
        setNote('#allBotsStatus', AA.TEXT.found, 'ok');
      } else {
        setNote('#allBotsStatus', AA.TEXT.noneFound, 'err');
      }
    } catch (err) {
      setNote('#allBotsStatus', err.message, 'err');
    } finally {
      allLooking = false;
      paintAllBots();
    }
  }

  // Saves the switch with the chosen agent and environment. Off needs no ids; on needs both.
  async function saveAllBots() {
    const on = $('#allBotsOn').checked;
    const agent = $('#allBotsAgent');
    const env = $('#allBotsEnv');
    if (on && (!agent.value || !env.value)) {
      setNote('#allBotsStatus', AA.TEXT.needAgent, 'err');
      return;
    }
    const body = AA.body(on, agent.value, env.value, allLookup ? allLookup.agents : [], state.consoleDefault);
    const sentAt = allBotsEdits;
    $('#allBotsSave').disabled = true;
    setNote('#allBotsStatus', 'Saving...');
    try {
      const saved = AA.normalize(await api('/api/console/default', 'POST', body));
      if (sentAt === allBotsEdits) {
        fillAllBots(saved);
      } else {
        state.consoleDefault = saved; // the form has newer changes: they stay, only the saved choice moves on
        refreshConsoleView();
      }
      setNote('#allBotsStatus', saved.allBots ? AA.TEXT.saved : AA.TEXT.savedOff, 'ok');
    } catch (err) {
      setNote('#allBotsStatus', err.message, 'err');
    } finally {
      $('#allBotsSave').disabled = false;
    }
  }

  // ---- sound (Settings)
  function paintSoundVolume() {
    const slider = $('#soundVolume');
    const label = $('#soundVolumeLabel');
    if (!slider || !label) return;
    label.textContent = slider.value + '%';
    slider.style.setProperty('--fill', slider.value + '%'); // styles.css fills the track up to this share
  }

  // Shows the saved sound settings. Without the sound file, the switch and the slider cannot be used.
  function loadSound() {
    const on = $('#soundOn');
    const slider = $('#soundVolume');
    if (!on || !slider) return;
    const ready = !!window.AetherSounds;
    on.disabled = !ready;
    slider.disabled = !ready;
    if (ready) {
      on.checked = !window.AetherSounds.muted();
      slider.value = String(Math.round(window.AetherSounds.volume() * 100));
    }
    paintSoundVolume();
  }

  // The switch. On plays a short toggle sound, so the person hears it work. Off keeps the page quiet.
  function onSoundSwitch() {
    const on = $('#soundOn');
    if (!on || !window.AetherSounds) return;
    window.AetherSounds.setMuted(!on.checked);
    PREFS.touch(SOUND_KEY); // sounds.js wrote it in local storage: prefs sends that text to the engine
    if (on.checked) playSound('toggle');
  }

  // The slider moves, and the volume follows it.
  function onSoundVolume() {
    const slider = $('#soundVolume');
    if (!slider || !window.AetherSounds) return;
    window.AetherSounds.setVolume(Number(slider.value) / 100);
    PREFS.touch(SOUND_KEY);
    paintSoundVolume();
  }

  // The slider is let go. A short preview plays, when the sound is on.
  function onSoundVolumeDone() {
    if (window.AetherSounds && !window.AetherSounds.muted()) playSound('notice');
  }

  // ---- Read aloud: one reply at a time through this window's speech engine. web/voice.js holds the rules (what is said,
  // how it is cut up, the saved settings). This part is the buttons under the replies and the Voice settings.
  let speech = null; // the reader (V.createReader), made the first time it is asked for

  function speaker() {
    if (speech || !V) return speech;
    let synth = null;
    let Utterance = null;
    try {
      synth = window.speechSynthesis || null;
      Utterance = window.SpeechSynthesisUtterance || null;
    } catch (err) {
      synth = null; // a window that does not allow the speech engine
    }
    speech = V.createReader({
      synth, Utterance, lang: document.documentElement.lang || navigator.language || '',
      later: (fn, ms) => setTimeout(fn, ms),
    }, {
      settings: () => state.voice,
      change: (key) => {
        state.reading = key;
        paintReading();
      },
      problem: (text) => toast(text),
    });
    return speech;
  }

  function canRead() {
    const voice = speaker();
    return !!voice && voice.supported();
  }

  // A Read aloud button says what it does now: "Stop reading" while its own reply is read, else "Read aloud".
  function paintReadButton(button) {
    const on = !!state.reading && button.dataset.msg === state.reading;
    button.classList.toggle('on', on);
    button.textContent = on ? 'Stop reading' : 'Read aloud';
  }

  function paintReading() {
    for (const button of document.querySelectorAll('.read-aloud')) paintReadButton(button);
    const sample = $('#voiceTry');
    if (sample) {
      const on = state.reading === TRY_KEY;
      sample.textContent = on ? 'Stop' : 'Try this voice';
      sample.classList.toggle('on', on);
    }
  }

  // The button under a reply: it reads that reply, or stops it when it is the one being read.
  function toggleRead(message) {
    const voice = speaker();
    if (!voice) return;
    const key = String(message.id);
    if (voice.key() === key) voice.stop();
    else if (!voice.read(key, message.text)) toast('There are no words to read in that reply.');
  }

  // Whatever is being read stops: a new message, another chat, a reply made again, or the page closing.
  function stopReading() {
    if (speech && state.reading) speech.stop();
  }

  // A reply that ended well is read by itself when "Read new replies aloud" is on and its chat is still open. Only the
  // last message is read, and only when it is a reply with words: the passes of a long run before it are not.
  function autoRead(turn) {
    if (!state.voice || state.voice.auto !== true || !turn.outcome || turn.outcome.t !== 'done') return;
    if (!state.chat || state.chat.id !== turn.chatId || !canRead()) return;
    const shown = (Array.isArray(state.chat.messages) ? state.chat.messages : []).filter(isShown);
    const last = shown[shown.length - 1];
    if (!last || last.role !== 'assistant' || !last.text) return;
    speaker().read(String(last.id), last.text);
  }

  function loadVoice() {
    state.voice = V ? V.settingsFrom(storeRead(VOICE_KEY)) : null;
  }

  // One setting changes, and the settings are saved.
  function saveVoice(patch) {
    if (!V) return;
    state.voice = V.settingsFrom(Object.assign({}, state.voice, patch));
    storeWrite(VOICE_KEY, V.settingsText(state.voice));
  }

  function paintVoiceRate() {
    const slider = $('#voiceRate');
    const label = $('#voiceRateLabel');
    if (!slider || !label || !V) return;
    const rate = V.clampRate(Number(slider.value));
    label.textContent = V.rateLabel(rate);
    slider.style.setProperty('--fill', (((rate - V.RATE_MIN) / (V.RATE_MAX - V.RATE_MIN)) * 100).toFixed(2) + '%');
  }

  // Shows the Voice settings: the voices this PC has (they can arrive after the window opens), the saved voice,
  // speed and switch, and a word when Read aloud cannot work here.
  function loadVoicePane() {
    const pick = $('#voicePick');
    if (!pick || !V) return;
    const can = canRead();
    const list = can ? speaker().voices() : [];
    const saved = state.voice || V.settingsFrom(null);
    pick.textContent = '';
    const usual = el('option', '', 'Automatic');
    usual.value = '';
    pick.appendChild(usual);
    for (const item of list) {
      const option = el('option', '', V.voiceLabel(item));
      option.value = item.name;
      pick.appendChild(option);
    }
    pick.value = list.some((item) => item.name === saved.voice) ? saved.voice : '';
    $('#voiceRate').value = String(saved.rate);
    paintVoiceRate();
    $('#voiceAuto').checked = saved.auto;
    pick.disabled = !can || list.length === 0;
    $('#voiceRate').disabled = !can;
    $('#voiceAuto').disabled = !can;
    $('#voiceTry').disabled = !can;
    let note = '';
    if (!can) note = 'This window has no speech engine, so Read aloud is switched off here.';
    else if (!list.length) note = 'No voices were found on this PC yet. If Read aloud stays silent, add a voice in Windows Settings, under Time & language.';
    $('#voiceNote').textContent = note;
    paintReading();
  }

  // A sample that is playing starts again, so a new voice or speed is heard at once.
  function restartSample() {
    if (speech && state.reading === TRY_KEY) speech.read(TRY_KEY, V.SAMPLE);
  }

  function onVoicePick() {
    saveVoice({ voice: $('#voicePick').value });
    restartSample();
  }

  function onVoiceRate() {
    saveVoice({ rate: Number($('#voiceRate').value) });
    paintVoiceRate();
  }

  function onVoiceAuto() {
    saveVoice({ auto: $('#voiceAuto').checked });
  }

  // The Try button says a short sample with the voice and speed chosen, or stops it.
  function tryVoice() {
    const voice = speaker();
    if (!voice) return;
    if (voice.key() === TRY_KEY) voice.stop();
    else if (!voice.read(TRY_KEY, V.SAMPLE)) toast('This window cannot read aloud.');
  }

  // ---- updates
  const updateBusy = (u) => u.state === 'checking' || u.state === 'downloading' || u.state === 'installing';

  function describeUpdate(u) {
    if (!u.enabled) return { text: 'Updates are switched off in this mode.', kind: '' };
    if (u.state === 'checking') return { text: 'Looking for a new version on GitHub...', kind: '' };
    if (u.state === 'downloading') {
      const pct = u.total > 0 ? Math.min(99, Math.floor((u.done * 100) / u.total)) : -1;
      return { text: 'Downloading version ' + u.latest + (pct >= 0 ? ' (' + pct + '%)' : '...'), kind: '' };
    }
    if (u.state === 'installing') {
      return { text: 'Installing version ' + u.readyVersion + '. Aether closes and opens again.', kind: '' };
    }
    // What can be installed comes first. A problem with a newer release gets its own line.
    if (u.ready) {
      return {
        text: 'Version ' + u.readyVersion + ' is ready. Restart Aether to finish updating.',
        kind: 'ok',
        problem: u.state === 'error' ? u.message || 'The last update check did not work.' : '',
      };
    }
    if (u.state === 'error') return { text: u.message || 'The update check did not work.', kind: 'err', problem: '' };
    if (u.message) return { text: u.message, kind: '', problem: '' };
    if (u.state === 'idle') return { text: 'Not checked yet.', kind: '', problem: '' };
    return { text: 'Aether is up to date (version ' + u.current + ').', kind: 'ok', problem: '' };
  }

  function renderUpdate() {
    const u = state.update;
    if (!u) return;
    const busy = updateBusy(u);
    const ready = u.ready && u.state !== 'installing';
    $('#update-version').textContent = 'Version ' + u.current;
    const line = describeUpdate(u);
    setNote('#update-text', line.text, line.kind);
    const problem = $('#update-problem');
    problem.hidden = !line.problem;
    problem.textContent = line.problem || '';
    $('#tab-dot').hidden = !ready;
    const check = $('#update-check');
    check.disabled = busy || !u.enabled;
    check.textContent = u.state === 'checking' ? 'Checking...' : 'Check for updates';
    const install = $('#update-install');
    install.hidden = !ready;
    install.disabled = busy;
    $('#update-auto').checked = !!u.auto;
    const bar = $('#update-bar');
    const sized = u.state === 'downloading' && u.total > 0;
    bar.hidden = !(u.state === 'checking' || u.state === 'downloading');
    bar.classList.toggle('busy', !bar.hidden && !sized);
    bar.firstElementChild.style.width = sized ? Math.min(100, (u.done * 100) / u.total) + '%' : '';
    // The notes and the link belong to the version that is ready, never to a newer one that is
    // still coming (or that failed).
    const aboutReady = u.ready && u.state !== 'downloading';
    const page = $('#update-page');
    page.hidden = !(u.pageUrl && (aboutReady || (u.state === 'downloading' && !u.ready)));
    if (!page.hidden) page.href = u.pageUrl;
    const notes = $('#update-notes');
    notes.hidden = !(aboutReady && u.notes);
    notes.textContent = aboutReady ? u.notes : '';
    const pill = $('#update-pill');
    pill.hidden = !ready;
    pill.disabled = busy;
    pill.querySelector('.txt').textContent = 'Update ' + u.readyVersion + ' ready';
    pill.title = 'Update ' + u.readyVersion + ' is ready. Click to restart Aether.';
    pill.setAttribute('aria-label', 'Update ' + u.readyVersion + ' is ready. Restart Aether.');
    renderNotch();
  }

  // Tells the user once per version, and once after an update has just been installed.
  function announceUpdate() {
    const u = state.update;
    if (!u) return;
    if (u.ready && u.readyVersion !== state.announced) {
      state.announced = u.readyVersion;
      flashNotch({
        mode: 'update', icon: 'chip', chip: 'acc', chipIcon: 'up', text: 'Update ' + u.readyVersion + ' ready', meta: 'Restart',
        detail: (u.notes ? u.notes + '\n\n' : '') + 'Aether downloaded it and checked it. Your chats are kept.',
        action: { label: 'Restart now', run: installUpdate }, second: { label: 'Later', run: closeNotch },
      }, 10000, true);
    }
    if (u.justUpdated) {
      let seen = '';
      try {
        seen = sessionStorage.getItem('aether-updated') || '';
        sessionStorage.setItem('aether-updated', u.current);
      } catch (err) {
        // Not remembered: the note may show again after a reload.
      }
      if (seen !== u.current) {
        flashNotch({
          mode: 'update', icon: 'chip', chip: 'good', chipIcon: 'check', text: 'Updated to ' + u.current, meta: 'New',
          detail: 'You are running the newest version of Aether.',
        }, 6000, false);
      }
    }
  }

  async function pollUpdate() {
    clearTimeout(state.updateTimer);
    try {
      state.update = await api('/api/update');
      renderUpdate();
      announceUpdate();
    } catch (err) {
      // Aether is closing, or restarting after an update: nothing to show.
    }
    const waiting = state.update && updateBusy(state.update);
    // Right after the window opens the automatic check is about to run, so look more often for a minute.
    const early = Date.now() - state.openedAt < 60000;
    state.updateTimer = setTimeout(pollUpdate, waiting ? 800 : early ? 2500 : 30000);
  }

  async function checkUpdates() {
    try {
      state.update = await api('/api/update/check', 'POST', {});
      renderUpdate();
      pollUpdate();
    } catch (err) {
      setNote('#update-text', err.message, 'err');
    }
  }

  async function installUpdate() {
    const u = state.update;
    if (!u || !u.ready) return;
    if (state.busy) {
      toast('Wait for the reply to finish, then restart.');
      return;
    }
    const ok = await confirmBox('Restart Aether to install version ' + u.readyVersion + '? Your chats are saved.',
      'Restart now', true);
    if (!ok) return;
    $('#update-install').disabled = true;
    $('#update-pill').disabled = true;
    setNote('#update-text', 'Installing... Aether closes and opens again.');
    try {
      await api('/api/update/install', 'POST', {});
      toast('Restarting to finish the update...');
    } catch (err) {
      toast(err.message);
      setNote('#update-text', err.message, 'err');
      pollUpdate();
    }
  }

  async function setAutoUpdates(on) {
    try {
      state.update = await api('/api/update/settings', 'POST', { auto: on });
      renderUpdate();
    } catch (err) {
      setNote('#update-text', err.message, 'err');
      $('#update-auto').checked = !on;
    }
  }

  // ---- the bot editor

  function editorBot() {
    const editing = state.editing;
    const saved = editing.id ? botById(editing.id) : { builtin: '' };
    return { builtin: saved.builtin, color: editing.color, icon: editing.icon, name: $('#bot-name').value };
  }

  // Does a bot build on Lightning? The server always says; if it ever did not, custom bots would (that is the default).
  // Lightning itself is the base, so it never does.
  function buildsOnLightning(bot) {
    if (bot.builtin === 'lightning') return false;
    return typeof bot.lightning === 'boolean' ? bot.lightning : !bot.builtin;
  }

  // Is a bot proactive? Every bot is until it is switched off, built-in ones too; the server always says.
  function isProactive(bot) {
    return typeof bot.proactive === 'boolean' ? bot.proactive : true;
  }

  // ---- the words a bot is told: its role, how much it decides alone, the box and the meter under it (rules: web/prompts.js)

  function roleById(id) {
    return state.roles.find((role) => role.id === id) || null;
  }

  // The role and the Lightning switch as the editor shows them now. over.lightning says what the switch was or will be,
  // for the moment it changes. Lightning itself is always the builder and never builds on itself.
  function promptForm(over) {
    const saved = state.editing.id ? botById(state.editing.id) : null;
    const builtin = saved ? saved.builtin || '' : '';
    const lightning = over && typeof over.lightning === 'boolean' ? over.lightning : $('#bot-lightning').checked;
    return {
      builtin,
      lightning: builtin !== 'lightning' && lightning,
      role: builtin === 'lightning' ? 'builder' : state.editing.role,
    };
  }

  // The words that are the default for the editor as it stands: they follow the role and the Lightning switch.
  function promptDefault(over) {
    const saved = state.editing.id ? botById(state.editing.id) : null;
    return PM.defaultFor(promptForm(over), state.roles, saved ? saved.defaultInstructions : '');
  }

  // Everything under "Instructions" that depends on what is chosen or typed: the role and what it says, the level, the
  // line that says whose words these are, Reset to default, and the meter.
  function updatePromptPanel() {
    const form = promptForm();
    const words = $('#bot-instructions').value;
    const base = promptDefault();
    const role = roleById(form.role);
    const select = $('#bot-role');
    select.value = form.role;
    select.disabled = form.builtin === 'lightning' || form.lightning; // Lightning is the builder; a Lightning bot uses its words
    $('#bot-role-blurb').textContent = form.builtin === 'lightning'
      ? 'Lightning is always the builder.'
      : form.lightning
        ? "Lightning's way of working is used while Build on Lightning is on. Turn it off to pick a role."
        : role ? role.blurb : '';
    for (const card of document.querySelectorAll('#bot-autonomy .autonomy-card')) {
      const on = card.dataset.level === state.editing.autonomy;
      card.classList.toggle('on', on);
      card.setAttribute('aria-checked', on ? 'true' : 'false');
      card.tabIndex = on ? 0 : -1;
    }
    const note = PM.status(form, words, base, role ? role.label : '');
    const hint = $('#bot-instructions-hint');
    hint.textContent = note.line;
    hint.dataset.kind = note.kind;
    $('#bot-restore').hidden = PM.sameText(words, base);
    const size = PM.sizeNote(words);
    const meter = $('#bot-instructions-meter');
    meter.textContent = size.tail ? size.line + ' \u00b7 ' + size.tail : size.line;
    meter.dataset.level = size.level;
  }

  // The role list and the three levels come from the engine; they are drawn once, when the page starts.
  function renderRoles() {
    const select = $('#bot-role');
    select.textContent = '';
    for (const role of state.roles) {
      const option = el('option', '', role.label);
      option.value = role.id;
      select.appendChild(option);
    }
  }

  function renderAutonomy() {
    const box = $('#bot-autonomy');
    box.textContent = '';
    for (const level of state.autonomyLevels) {
      const card = el('button', 'autonomy-card');
      card.type = 'button';
      card.dataset.level = level.id;
      card.setAttribute('role', 'radio');
      card.setAttribute('aria-label', level.label + ': ' + level.blurb);
      card.appendChild(el('strong', 'autonomy-name', level.label));
      card.appendChild(el('span', 'autonomy-blurb muted small', level.blurb));
      card.addEventListener('click', () => {
        state.editing.autonomy = level.id;
        updatePromptPanel();
      });
      box.appendChild(card);
    }
  }

  // A new role takes the box with it only while the box still holds the old role's words. Words the person wrote stay.
  function onRoleChange() {
    const before = promptDefault();
    state.editing.role = $('#bot-role').value;
    $('#bot-instructions').value = PM.swapBox($('#bot-instructions').value, before, promptDefault());
    updatePromptPanel();
  }

  // The same for the Lightning switch: a bot built on Lightning has no words of its own by default; any other bot has
  // its role's.
  function onLightningChange() {
    const before = promptDefault({ lightning: !$('#bot-lightning').checked });
    $('#bot-instructions').value = PM.swapBox($('#bot-instructions').value, before, promptDefault());
    updatePromptPanel();
  }

  function resetPrompt() {
    $('#bot-instructions').value = promptDefault();
    updatePromptPanel();
    $('#bot-instructions').focus(); // the button is gone now: keep the keyboard where the person is working
  }

  function updateEditorPreview() {
    $('#bot-preview').replaceChildren(avatar(editorBot(), 'big'));
    for (const swatch of document.querySelectorAll('#bot-colors .swatch')) {
      const on = swatch.dataset.color === state.editing.color;
      swatch.classList.toggle('on', on);
      swatch.setAttribute('aria-checked', on ? 'true' : 'false');
      swatch.tabIndex = on ? 0 : -1;
    }
    for (const option of document.querySelectorAll('#bot-icons .icon-opt')) {
      const on = option.dataset.icon === state.editing.icon;
      option.classList.toggle('on', on);
      option.setAttribute('aria-checked', on ? 'true' : 'false');
      option.tabIndex = on ? 0 : -1;
      option.firstChild.className = 'avatar c-' + state.editing.color; // the tiles wear the chosen colour
    }
  }

  function renderSwatches() {
    const box = $('#bot-colors');
    box.textContent = '';
    for (const color of state.colors) {
      const swatch = el('button', 'swatch c-' + color);
      swatch.type = 'button';
      swatch.dataset.color = color;
      swatch.title = color.charAt(0).toUpperCase() + color.slice(1);
      swatch.setAttribute('role', 'radio');
      swatch.setAttribute('aria-label', swatch.title);
      swatch.addEventListener('click', () => {
        state.editing.color = color;
        updateEditorPreview();
      });
      box.appendChild(swatch);
    }
  }

  // The fifteen icons as a grid of little tiles; each shows what the bot would look like with it.
  function renderIconGrid() {
    const box = $('#bot-icons');
    box.textContent = '';
    for (const id of state.icons) {
      const label = BOT_ICON_NAMES[id] || id;
      const option = el('button', 'icon-opt');
      option.type = 'button';
      option.dataset.icon = id;
      option.title = label;
      option.setAttribute('role', 'radio');
      option.setAttribute('aria-label', label);
      option.appendChild(avatar({ icon: id, color: 'aqua' }));
      option.addEventListener('click', () => {
        state.editing.icon = id;
        updateEditorPreview();
      });
      box.appendChild(option);
    }
  }

  // Arrow keys move along a group of radio-style buttons and choose as they go.
  function radioArrows(box) {
    box.addEventListener('keydown', (event) => {
      const items = Array.from(box.querySelectorAll('[role="radio"]'));
      const at = items.indexOf(document.activeElement);
      if (at < 0 || !items.length) return;
      let to = -1;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') to = (at + 1) % items.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') to = (at - 1 + items.length) % items.length;
      else if (event.key === 'Home') to = 0;
      else if (event.key === 'End') to = items.length - 1;
      if (to < 0) return;
      event.preventDefault();
      items[to].focus();
      items[to].click();
    });
  }

  // ---- skills: the library (Settings), a bot's skills (its editor) and a chat's skills (under the message box)
  function skillById(id) {
    return state.skills.find((skill) => skill.id === id) || null;
  }

  // One row of a list of skills with a box to turn it on or off: the name, and the first line of its steps.
  function skillCheck(id, skill, checked) {
    const item = el('li', 'skill-check');
    const box = el('input');
    box.type = 'checkbox';
    box.id = id;
    box.checked = checked;
    box.dataset.skill = skill.id;
    const label = el('label', 'skill-check-label', skill.name);
    label.htmlFor = id;
    label.append(el('span', 'skill-check-preview muted small', SK.previewOf(skill.text)));
    item.append(box, label);
    return item;
  }

  function showSkillProblem(message) {
    $('#skill-problem').hidden = !message;
    setNote('#skill-problem', message || '', 'err');
  }

  function paintSkillCounter() {
    $('#skill-text-count').textContent = SK.sizeOf($('#skill-text').value) + ' / ' + SK.MAX_TEXT;
  }

  // The library rows in Settings: the name, the first line of the steps, and Edit and Delete.
  function renderSkillList() {
    const list = $('#skill-list');
    list.textContent = '';
    for (const skill of state.skills) {
      const row = el('li', 'skill-row');
      const words = el('span', 'skill-words');
      words.append(el('strong', 'skill-name', skill.name), el('span', 'skill-preview muted small', SK.previewOf(skill.text)));
      const edit = el('button', 'act', 'Edit');
      edit.type = 'button';
      edit.dataset.act = 'edit';
      edit.dataset.skill = skill.id;
      edit.setAttribute('aria-label', 'Edit ' + skill.name);
      const remove = el('button', 'act danger', 'Delete');
      remove.type = 'button';
      remove.dataset.act = 'delete';
      remove.dataset.skill = skill.id;
      remove.setAttribute('aria-label', 'Delete ' + skill.name);
      row.append(words, edit, remove);
      list.append(row);
    }
    $('#skill-empty').hidden = state.skills.length > 0;
    $('#skill-count').textContent = SK.countLine(state.skills.length, SK.MAX_SKILLS) + ' saved';
  }

  function editSkill(id) {
    const skill = skillById(id);
    if (!skill) return;
    state.editingSkill = id;
    $('#skill-name').value = skill.name;
    $('#skill-text').value = skill.text;
    $('#skill-save').textContent = 'Save changes';
    $('#skill-cancel').hidden = false;
    paintSkillCounter();
    showSkillProblem('');
    setNote('#skill-status', '');
    $('#skill-name').focus();
  }

  function resetSkillForm() {
    state.editingSkill = null;
    $('#skill-form').reset();
    $('#skill-save').textContent = 'Add skill';
    $('#skill-cancel').hidden = true;
    paintSkillCounter();
    showSkillProblem('');
  }

  // Add or save the form. The page checks the words first; the engine checks them again and has the last word.
  async function saveSkill(event) {
    event.preventDefault();
    const name = $('#skill-name').value;
    const steps = $('#skill-text').value;
    const editing = state.editingSkill ? skillById(state.editingSkill) : null;
    if (state.editingSkill && !editing) {
      resetSkillForm();
      setNote('#skill-status', 'That skill was deleted, so nothing was changed.', 'err');
      return;
    }
    const problem = SK.problemWith(name, steps, state.skills, editing ? editing.id : '');
    if (problem) {
      showSkillProblem(problem);
      return;
    }
    const button = $('#skill-save');
    button.disabled = true;
    try {
      const reply = editing
        ? await api('/api/skills/' + editing.id + '/update', 'POST', { name, text: steps })
        : await api('/api/skills', 'POST', { name, text: steps });
      state.skills = reply.skills;
      resetSkillForm();
      renderSkillList();
      paintChatSkills();
      setNote('#skill-status', editing ? 'Changes saved.' : 'Skill added.', 'ok');
    } catch (err) {
      showSkillProblem(err.message);
    } finally {
      button.disabled = false;
    }
  }

  function onSkillListClick(event) {
    const button = event.target.closest('button[data-skill]');
    if (!button) return;
    if (button.dataset.act === 'edit') editSkill(button.dataset.skill);
    if (button.dataset.act === 'delete') deleteSkill(button.dataset.skill);
  }

  // Deleting takes the skill out of every bot and chat that held it, so the page drops it from what it has too.
  async function deleteSkill(id) {
    const skill = skillById(id);
    if (!skill) return;
    const ok = await confirmBox('Delete the skill "' + skill.name + '"? Bots and chats that use it stop using it.', 'Delete skill');
    if (!ok) return;
    try {
      const reply = await api('/api/skills/' + id + '/delete', 'POST');
      state.skills = reply.skills;
      state.bots = state.bots.map((bot) => (bot.skills || []).includes(id)
        ? Object.assign({}, bot, { skills: bot.skills.filter((item) => item !== id) }) : bot);
      if (state.chat && (state.chat.skills || []).includes(id)) {
        state.chat = Object.assign({}, state.chat, { skills: state.chat.skills.filter((item) => item !== id) });
      }
      state.draftSkills = state.draftSkills.filter((item) => item !== id);
      if (state.editingSkill === id) resetSkillForm();
      renderSkillList();
      paintChatSkills();
      setNote('#skill-status', 'Deleted "' + skill.name + '".', 'ok');
    } catch (err) {
      setNote('#skill-status', err.message, 'err');
    }
  }

  // A bot's skills in its editor: the library as boxes, six at most. The choice waits in the editor until Save.
  function startSkills(bot) {
    state.editing.skills = SK.onlyKnown(bot ? bot.skills : [], state.skills);
    paintBotSkills();
  }

  // ---- routines: a saved prompt a bot runs on a schedule (Settings > Routines). The engine runs them while Aether is open.
  function routineById(id) {
    return state.routines.find((routine) => routine.id === id) || null;
  }

  // The bots a routine can run on, in the order the page lists them. The choice is kept when that bot is still there.
  function fillRoutineBots(selected) {
    const select = $('#routine-bot');
    select.textContent = '';
    for (const bot of state.bots) {
      const option = el('option', '', bot.name);
      option.value = bot.id;
      select.append(option);
    }
    if (selected) select.value = selected;
  }

  function paintRoutineKind() {
    const daily = $('#routine-kind').value !== 'interval';
    $('#routine-time-field').hidden = !daily;
    $('#routine-every-field').hidden = daily;
  }

  function paintRoutinePrompt() {
    $('#routine-prompt-count').textContent = AR.sizeOf($('#routine-prompt').value) + ' / ' + AR.MAX_PROMPT;
  }

  function showRoutineProblem(message) {
    $('#routine-problem').hidden = !message;
    setNote('#routine-problem', message || '', 'err');
  }

  // What the form says now, in the engine's own fields: name, prompt, botId and the schedule.
  function readRoutineForm() {
    const schedule = $('#routine-kind').value === 'interval'
      ? { kind: 'interval', minutes: Number($('#routine-minutes').value) }
      : { kind: 'daily', at: $('#routine-at').value };
    return {
      name: $('#routine-name').value,
      prompt: $('#routine-prompt').value,
      botId: $('#routine-bot').value,
      schedule: schedule,
    };
  }

  function resetRoutineForm() {
    state.editingRoutine = '';
    $('#routine-form').reset();
    $('#routine-bot').disabled = false;
    fillRoutineBots('');
    $('#routine-save').textContent = 'Add routine';
    $('#routine-cancel').hidden = true;
    paintRoutineKind();
    paintRoutinePrompt();
    showRoutineProblem('');
  }

  // Opens a routine in the form. Its bot cannot change: the engine keeps a routine on the bot it was made for.
  function editRoutine(id) {
    const routine = routineById(id);
    if (!routine) return;
    state.editingRoutine = id;
    fillRoutineBots(routine.botId);
    $('#routine-bot').disabled = true;
    $('#routine-name').value = routine.name;
    $('#routine-prompt').value = routine.prompt;
    $('#routine-kind').value = routine.schedule.kind === 'interval' ? 'interval' : 'daily';
    if (routine.schedule.kind === 'interval') $('#routine-minutes').value = String(routine.schedule.minutes);
    else $('#routine-at').value = routine.schedule.at;
    paintRoutineKind();
    paintRoutinePrompt();
    $('#routine-save').textContent = 'Save changes';
    $('#routine-cancel').hidden = false;
    showRoutineProblem('');
    setNote('#routine-status', '');
    $('#routine-name').focus();
  }

  // Add or save the form. The page checks the words first; the engine checks them again and has the last word.
  async function saveRoutine(event) {
    event.preventDefault();
    const editing = state.editingRoutine ? routineById(state.editingRoutine) : null;
    if (state.editingRoutine && !editing) {
      resetRoutineForm();
      setNote('#routine-status', 'That routine was deleted, so nothing was changed.', 'err');
      return;
    }
    const form = readRoutineForm();
    const problem = AR.problemWith(form, state.routines, editing ? editing.id : '');
    if (problem) {
      showRoutineProblem(problem);
      return;
    }
    const body = { name: AR.cleanName(form.name), prompt: AR.cleanPrompt(form.prompt), schedule: form.schedule };
    const button = $('#routine-save');
    button.disabled = true;
    try {
      const reply = editing
        ? await api('/api/routines/' + editing.id + '/update', 'POST', body)
        : await api('/api/routines', 'POST', Object.assign({ botId: form.botId }, body));
      state.routines = reply.routines;
      resetRoutineForm();
      renderRoutineList();
      setNote('#routine-status', editing ? 'Changes saved.' : 'Routine added.', 'ok');
    } catch (err) {
      showRoutineProblem(err.message);
    } finally {
      button.disabled = false;
    }
  }

  // Deleting a routine keeps its chat; the chat just stops getting new runs.
  async function deleteRoutine(id) {
    const routine = routineById(id);
    if (!routine) return;
    const ok = await confirmBox('Delete the routine "' + routine.name + '"? Its chat stays, but it stops running.', 'Delete routine');
    if (!ok) return;
    try {
      const reply = await api('/api/routines/' + id + '/delete', 'POST');
      state.routines = reply.routines;
      state.openRuns.delete(id);
      if (state.editingRoutine === id) resetRoutineForm();
      renderRoutineList();
      setNote('#routine-status', 'Deleted "' + routine.name + '".', 'ok');
    } catch (err) {
      setNote('#routine-status', err.message, 'err');
    }
  }

  async function toggleRoutine(id) {
    const routine = routineById(id);
    if (!routine) return;
    try {
      const reply = await api('/api/routines/' + id + '/update', 'POST', { enabled: !routine.enabled });
      state.routines = reply.routines;
      renderRoutineList();
      setNote('#routine-status', (routine.enabled ? 'Paused "' : 'Resumed "') + routine.name + '".', 'ok');
    } catch (err) {
      setNote('#routine-status', err.message, 'err');
    }
  }

  // Run now: the engine runs the prompt in the routine's chat and waits for the reply, so the page waits too. One at a time.
  async function runRoutine(id) {
    const routine = routineById(id);
    if (!routine || state.runningRoutine) return;
    state.runningRoutine = id;
    renderRoutineList();
    setNote('#routine-status', 'Running "' + routine.name + '". This can take a while.', '');
    try {
      const reply = await api('/api/routines/' + id + '/run', 'POST');
      state.routines = reply.routines;
      setNote('#routine-status', 'Ran "' + routine.name + '". Its reply is in its chat.', 'ok');
    } catch (err) {
      setNote('#routine-status', err.message, 'err');
    } finally {
      state.runningRoutine = '';
      renderRoutineList();
      refreshRoutines();
    }
  }

  function onRoutineListClick(event) {
    const button = event.target.closest('button[data-routine]');
    if (!button) return;
    const id = button.dataset.routine;
    if (button.dataset.act === 'run') runRoutine(id);
    if (button.dataset.act === 'toggle') toggleRoutine(id);
    if (button.dataset.act === 'edit') editRoutine(id);
    if (button.dataset.act === 'delete') deleteRoutine(id);
  }

  // The list is read again every 15 seconds while Settings shows it, so a scheduled run shows up without a reload. It is
  // only drawn again when the answer changed, so a button keeps its focus.
  async function refreshRoutines() {
    try {
      const reply = await api('/api/routines');
      if (JSON.stringify(reply.routines) !== JSON.stringify(state.routines)) {
        state.routines = reply.routines;
        renderRoutineList();
      }
    } catch (err) {
      // the next check tries again
    }
  }

  function startRoutinePoll() {
    setInterval(() => {
      if (state.tab === 'routines' && !$('#settings').hidden) refreshRoutines();
    }, 15000);
  }

  function actionButton(label, act, id, aria, danger) {
    const button = el('button', danger ? 'act danger' : 'act', label);
    button.type = 'button';
    button.dataset.act = act;
    button.dataset.routine = id;
    button.disabled = Boolean(state.runningRoutine);
    button.setAttribute('aria-label', aria);
    return button;
  }

  // The runs of a routine, newest first: when each began, and the start of its reply or why it did not finish.
  function historyOf(routine) {
    const details = el('details', 'routine-history');
    details.open = state.openRuns.has(routine.id);
    details.addEventListener('toggle', () => {
      if (details.open) state.openRuns.add(routine.id);
      else state.openRuns.delete(routine.id);
    });
    const count = routine.runs.length;
    details.append(el('summary', 'muted small', 'Last ' + count + (count === 1 ? ' run' : ' runs')));
    const list = el('ol', 'routine-runs');
    for (const run of routine.runs) {
      const item = el('li', run.ok ? 'routine-run ok' : 'routine-run err');
      const note = run.note || (run.ok ? 'Finished.' : 'Did not finish.');
      item.append(el('strong', 'routine-run-when', AR.runText(run)), el('span', 'routine-run-note muted small', note));
      list.append(item);
    }
    details.append(list);
    return details;
  }

  // One routine in the list: its name, its bot, its schedule, when it is due next, its last run, and its buttons.
  function routineRow(routine) {
    const bot = state.bots.find((item) => item.id === routine.botId);
    const li = el('li', routine.enabled ? 'routine-row' : 'routine-row paused');
    const words = el('span', 'routine-words');
    const last = routine.runs.length ? AR.runText(routine.runs[0]) : 'Not run yet';
    words.append(
      el('strong', 'routine-name', routine.name),
      el('span', 'routine-meta muted small', (bot ? bot.name : 'A bot that is gone') + ' · ' + AR.scheduleText(routine.schedule)),
      el('span', 'routine-next muted small', AR.nextText(routine, Date.now())),
      el('span', 'routine-last muted small', last),
      el('span', 'routine-preview muted small', AR.previewOf(routine.prompt))
    );
    const buttons = el('span', 'routine-buttons');
    buttons.append(
      actionButton('Run now', 'run', routine.id, 'Run ' + routine.name + ' now', false),
      actionButton(routine.enabled ? 'Pause' : 'Resume', 'toggle', routine.id,
        (routine.enabled ? 'Pause ' : 'Resume ') + routine.name, false),
      actionButton('Edit', 'edit', routine.id, 'Edit ' + routine.name, false),
      actionButton('Delete', 'delete', routine.id, 'Delete ' + routine.name, true)
    );
    li.append(words, buttons);
    if (routine.runs.length) li.append(historyOf(routine));
    return li;
  }

  function renderRoutineList() {
    const list = $('#routine-list');
    list.textContent = '';
    for (const routine of state.routines) list.append(routineRow(routine));
    $('#routine-empty').hidden = state.routines.length > 0;
    $('#routine-count').textContent = AR.countLine(state.routines.length, AR.MAX_ROUTINES) + ' saved';
  }

  function paintBotSkills() {
    const chosen = state.editing ? state.editing.skills || [] : [];
    const list = $('#bot-skill-list');
    list.textContent = '';
    for (const skill of state.skills) list.append(skillCheck('bot-skill-' + skill.id, skill, chosen.includes(skill.id)));
    $('#bot-skills-empty').hidden = state.skills.length > 0;
    $('#bot-skills-count').textContent = SK.countLine(chosen.length, SK.MAX_BOT) + ' on';
    showBotSkillsProblem('');
  }

  function showBotSkillsProblem(message) {
    $('#bot-skills-problem').hidden = !message;
    setNote('#bot-skills-problem', message || '', 'err');
  }

  function onBotSkillChange(event) {
    const box = event.target;
    if (!box.matches('input[type="checkbox"]') || !state.editing) return;
    const result = SK.toggle(state.editing.skills || [], box.dataset.skill, box.checked, 'bot');
    if (result.problem) {
      box.checked = false;
      showBotSkillsProblem(result.problem);
      return;
    }
    state.editing.skills = result.ids;
    showBotSkillsProblem('');
    $('#bot-skills-count').textContent = SK.countLine(result.ids.length, SK.MAX_BOT) + ' on';
  }

  // A chat's skills: the chat's own list, or the draft list before its chat is made. Three at most.
  function chatSkillIds() {
    const ids = state.chat ? state.chat.skills : state.draftSkills;
    return SK.onlyKnown(ids || [], state.skills);
  }

  function paintChatSkills() {
    const ids = chatSkillIds();
    const count = $('#chat-skill-count');
    count.hidden = ids.length === 0;
    count.textContent = String(ids.length);
    const open = !$('#skill-pop').hidden;
    $('#btnSkills').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) renderChatSkillPop();
    else $('#input').removeAttribute('aria-activedescendant');
  }

  // The rows of the Skills box: every skill for the button's box, and only the skills the word fits for the slash menu.
  function renderChatSkillPop() {
    const ids = chatSkillIds();
    const list = $('#skill-pop-list');
    list.textContent = '';
    const slash = state.slashOpen;
    const shown = slash ? SK.matching(state.skills, state.slashWord) : state.skills;
    state.slashAt = Math.max(0, Math.min(state.slashAt, shown.length - 1));
    shown.forEach((skill, index) => {
      const row = skillCheck('chat-skill-' + skill.id, skill, ids.includes(skill.id));
      if (slash && index === state.slashAt) row.classList.add('active');
      list.append(row);
    });
    const active = list.querySelector('.active');
    if (active) active.scrollIntoView({ block: 'nearest' });
    // The caret stays in the message box while the keys move the mark, so the box tells a screen reader which row is marked.
    const marked = active && active.querySelector('input');
    if (marked) $('#input').setAttribute('aria-activedescendant', marked.id);
    else $('#input').removeAttribute('aria-activedescendant');
    let hint = SK.countLine(ids.length, SK.MAX_CHAT) + ' on for this chat. The bot\'s own skills still apply.';
    if (!state.skills.length) hint = 'No skills in the library yet. Write one in Settings, Skills.';
    else if (slash && !shown.length) hint = 'No skill has "' + shortText(state.slashWord, 24) + '" in its name. Escape closes this.';
    else if (slash) hint = SK.countLine(ids.length, SK.MAX_CHAT) + ' on for this chat. Up and Down move, Enter turns one on or off, Escape closes this.';
    $('#skill-pop-hint').textContent = hint;
  }

  // The Skills button opens the box with every skill, or closes it.
  function toggleSkillPop() {
    const pop = $('#skill-pop');
    if (!pop.hidden) {
      hideSkillPop();
      return;
    }
    state.slashOpen = false;
    pop.hidden = false;
    paintChatSkills();
  }

  // Closes the Skills box. A slash menu that is closed stays closed for the text in the message box: it comes back when
  // the text changes, not while it is only being added to.
  function hideSkillPop() {
    if (state.slashOpen) {
      const value = $('#input').value;
      state.slashDismissed = SK.slashWord(value) === null ? '' : value;
    }
    state.slashOpen = false;
    state.slashWord = '';
    state.slashAt = 0;
    $('#skill-pop').hidden = true;
    paintChatSkills();
  }

  // The chat's skills box closes on Escape, or on a click outside it, as a menu does. A slash menu is typed into, so a
  // click in the message box does not close it.
  function closeSkillPopOnOutside(event) {
    const pop = $('#skill-pop');
    if (!pop || pop.hidden) return;
    const escaped = event.type === 'keydown' && event.key === 'Escape';
    const inBox = state.slashOpen && event.target.closest && event.target.closest('#input');
    const clickedAway = event.type === 'click' && !pop.contains(event.target) && !event.target.closest('#btnSkills') && !inBox;
    if (!escaped && !clickedAway) return;
    const fromSlash = state.slashOpen;
    hideSkillPop();
    if (escaped) (fromSlash ? $('#input') : $('#btnSkills')).focus();
  }

  // Turns one skill on or off for the chat on screen, or for the clean page before its chat is made. Returns '' when it
  // worked, or the words that say why it did not (three at most for a chat; the engine checks that too).
  async function setChatSkill(id, on) {
    const result = SK.toggle(chatSkillIds(), id, on, 'chat');
    if (result.problem) return result.problem;
    if (!state.chat) {
      state.draftSkills = result.ids; // the first message's chat takes them when it is made
      paintChatSkills();
      return '';
    }
    const chatId = state.chat.id;
    try {
      const updated = await api('/api/chats/' + chatId + '/skills', 'POST', { ids: result.ids });
      if (state.chat && state.chat.id === chatId) state.chat = updated;
      paintChatSkills();
      return '';
    } catch (err) {
      return err.message;
    }
  }

  function showSkillPopProblem(message) {
    setNote('#skill-pop-problem', message || '', 'err');
    $('#skill-pop-problem').hidden = !message;
  }

  async function onChatSkillChange(event) {
    const box = event.target;
    if (!box.matches('input[type="checkbox"]')) return;
    const before = boxAndPage();
    const problem = await setChatSkill(box.dataset.skill, box.checked);
    if (problem) {
      box.checked = !box.checked;
      showSkillPopProblem(problem);
      return;
    }
    showSkillPopProblem('');
    if (state.slashOpen) finishSlashIf(before); // a skill picked in the slash menu uses up the slash
  }

  // ---- the "/" menu: a message box that holds a slash and a word shows the skills whose names hold the word
  // Called whenever the text in the box changes. A box that holds only a slash and a word (/ or /quiz) brings the Skills
  // box up with the skills the word fits; any other text takes it away again. typed is true for a key press: only typing
  // brings the menu up, while words put into the box by the page (a draft, a restored message) only close it or follow it.
  // A library with no skills in it has no menu, so a slash there is plain text.
  function syncSlashMenu(typed) {
    const value = $('#input').value;
    const word = SK.slashWord(value);
    if (word === null || !state.skills.length) {
      state.slashDismissed = '';
      if (state.slashOpen) hideSkillPop();
      return;
    }
    if (!typed && !state.slashOpen) return;
    if (state.slashDismissed && value.startsWith(state.slashDismissed)) return; // closed for this text
    state.slashDismissed = '';
    if (!state.slashOpen || state.slashWord !== word) state.slashAt = 0;
    state.slashOpen = true;
    state.slashWord = word;
    $('#skill-pop').hidden = false;
    showSkillPopProblem('');
    paintChatSkills();
  }

  // The slash and its word are used up: the box is emptied, the menu goes and the caret is back in the box.
  function finishSlash() {
    const input = $('#input');
    input.value = '';
    autosize();
    hideSkillPop();
    scheduleDraft();
    input.focus();
  }

  // What the box holds and which page it belongs to, noted when a skill is picked. The pick is saved by the engine, and
  // the person can type on, or choose another chat, before that is done.
  function boxAndPage() {
    return { words: $('#input').value, key: draftKey() };
  }

  // The same as finishSlash, but only when the box still holds the words it held when the pick began. Words typed since,
  // or another chat's words, are not wiped out.
  function finishSlashIf(before) {
    if ($('#input').value === before.words && draftKey() === before.key) finishSlash();
  }

  // Keys while the slash menu is up: Up and Down move along the rows, Enter turns the row on or off, Escape closes the
  // menu and leaves the text. True when the key was the menu's.
  function slashKey(event) {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return false;
    const shown = SK.matching(state.skills, state.slashWord);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!shown.length) return false;
      event.preventDefault();
      state.slashAt = (state.slashAt + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length;
      paintChatSkills();
      return true;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault(); // "/quiz" is not sent as a message while the menu is up
      const skill = shown[Math.min(state.slashAt, shown.length - 1)];
      if (skill) pickSlashSkill(skill.id);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation(); // the menu is the thing on top: the page's own Escape handler has nothing more to close
      hideSkillPop();
      return true;
    }
    return false;
  }

  async function pickSlashSkill(id) {
    const before = boxAndPage();
    const problem = await setChatSkill(id, !chatSkillIds().includes(id));
    if (problem) {
      showSkillPopProblem(problem);
      return;
    }
    finishSlashIf(before);
  }

  // "Save as skill": the reply becomes the steps of a new skill. Settings opens on the Skills form with a name and the
  // steps filled in, to change before Add skill is pressed; nothing is saved until then. Words already typed in the form
  // are not thrown away without asking.
  async function saveReplyAsSkill(message) {
    const steps = SK.stepsFromReply(message.text);
    const typed = $('#skill-name').value.trim() || $('#skill-text').value.trim();
    if (typed) {
      const ok = await confirmBox('The Skills form has words in it that are not saved. Replace them with this reply?', 'Replace', true);
      if (!ok) return;
    }
    openSettings('', 'skills');
    resetSkillForm();
    $('#skill-name').value = SK.nameFromReply(state.chat ? state.chat.title : '', state.skills);
    $('#skill-text').value = steps.text;
    paintSkillCounter();
    showSkillProblem(SK.problemWith($('#skill-name').value, steps.text, state.skills, ''));
    setNote('#skill-status', steps.cut
      ? 'The reply was longer than ' + SK.MAX_TEXT + ' characters, so the end was left off. Change the words if you like, then press Add skill.'
      : 'Change the words if you like, then press Add skill.');
    $('#skill-name').focus();
    $('#skill-name').select();
  }

  // The skills picked before a chat existed go into the chat as it is made.
  async function applyDraftSkills(chat) {
    const ids = SK.onlyKnown(state.draftSkills, state.skills);
    state.draftSkills = [];
    if (!ids.length) return chat;
    try {
      return await api('/api/chats/' + chat.id + '/skills', 'POST', { ids });
    } catch (err) {
      toast(err.message); // the chat is made anyway, without the skills
      return chat;
    }
  }

  function openBotEditor(bot) {
    const used = state.bots.length;
    state.editing = {
      id: bot ? bot.id : null,
      color: bot ? bot.color : state.colors[used % state.colors.length],
      icon: bot ? iconOf(bot) : state.icons[used % state.icons.length], // new bots start where the server would put them
      role: bot && roleById(bot.role) ? bot.role : 'helper',
      autonomy: bot && bot.autonomy ? bot.autonomy : state.defaultAutonomy,
    };
    $('#bot-title').textContent = bot ? 'Edit ' + bot.name : 'New bot';
    $('#bot-name').value = bot ? bot.name : '';
    setSelectValue($('#bot-model'), bot ? bot.model : currentBot().model);
    $('#bot-delete').hidden = !bot || bot.id === LIGHTNING_ID;
    $('#bot-save').textContent = bot ? 'Save' : 'Create bot';
    // Lightning is the base the others build on, so it has no switch; every other bot does. A new bot starts with its
    // own full words (its role's) and the switch off, so the person sees what it is told and can change every word.
    const isBase = !!bot && bot.builtin === 'lightning';
    $('#bot-lightning').checked = bot ? buildsOnLightning(bot) : false;
    $('#bot-lightning-row').hidden = isBase;
    $('#bot-lightning-hint').hidden = isBase;
    $('#bot-instructions').value = bot ? PM.toBox(bot.instructions, promptDefault()) : promptDefault();
    updatePromptPanel();
    $('#bot-proactive').checked = bot ? isProactive(bot) : true; // every bot, Lightning too, can be proactive
    $('#bot-starters').value = bot && Array.isArray(bot.starters) ? bot.starters.join('\n') : '';
    updateStarterNote();
    startCompanions(!bot);
    $('#bot-export').hidden = !bot || !!bot.builtin; // a saved bot of your own can be written to a file
    $('#bot-import').hidden = !!bot; // a new bot can be filled in from a file
    setNote('#bot-msg', '');
    loadConsoleControls(bot || null);
    startMemory(bot || null);
    startSkills(bot || null);
    updateEditorPreview();
    $('#bot-editor').hidden = false;
    $('#bot-editor .modal-card').scrollTop = 0;
    closeSidebarOnNarrow();
    setTimeout(() => $('#bot-name').focus(), 30);
  }

  function closeBotEditor() {
    $('#bot-editor').hidden = true;
    state.editing = null;
    $('#input').focus();
  }

  // ---- Demos: fixed example conversations on the empty page (web/demos.js). Read-only: nothing is sent or saved.
  let demoOpen = null; // the id of the example in the viewer, or null

  // One card for each example: its icon, its name and what it shows. Drawn once, when the page starts.
  function renderDemoCards() {
    const box = $('#demo-cards');
    box.textContent = '';
    for (const demo of DM.list()) {
      const card = el('button', 'demo-card');
      card.type = 'button';
      card.dataset.demo = demo.id;
      const face = el('span', 'demo-card-icon');
      face.innerHTML = icon(demo.icon);
      card.appendChild(face);
      card.appendChild(el('strong', 'demo-card-title', demo.title));
      card.appendChild(el('span', 'demo-card-tag', demo.tagline));
      card.appendChild(el('span', 'demo-card-go', demo.team ? 'Watch the team' : 'Watch the example'));
      card.addEventListener('click', () => openDemo(demo.id));
      box.appendChild(card);
    }
  }

  // Shows one example as a conversation: the person's words on one side, each bot's words under its name.
  function openDemo(id) {
    const demo = DM.byId(id);
    if (!demo) return;
    demoOpen = demo.id;
    $('#demo-title').textContent = demo.title;
    const log = $('#demo-log');
    log.textContent = '';
    for (const line of demo.lines) {
      const row = el('div', 'demo-line ' + (line.from === 'you' ? 'from-you' : 'from-bot'));
      if (line.from === 'bot') row.appendChild(el('span', 'demo-who', line.who));
      row.appendChild(el('p', 'demo-text', line.text));
      log.appendChild(row);
    }
    $('#demo-make').textContent = demo.team ? 'Make a team like this' : 'Make a bot like this';
    $('#demo-viewer').hidden = false;
    log.scrollTop = 0;
    $('#demo-viewer .modal-card').scrollTop = 0;
    $('#demo-close').focus();
  }

  function closeDemo() {
    $('#demo-viewer').hidden = true;
    demoOpen = null;
    $('#input').focus();
  }

  // A bot example opens a new bot with its ready-made companion filled in; a team example opens the team editor.
  function makeFromDemo() {
    const demo = demoOpen ? DM.byId(demoOpen) : null;
    closeDemo();
    if (!demo) return;
    if (demo.team) {
      openTeamEditor(null);
      return;
    }
    openBotEditor(null);
    useCompanion(demo.companion);
  }

  // ---- Share a bot: the bot is written to a file, or a file fills in a new bot's form (nothing is saved until Save).
  function exportBotFile() {
    const bot = botById(state.editing.id);
    if (!bot) return;
    const text = SH.fileText(bot);
    if (!text) return;
    const base = bot.name.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/ +/g, '-') || 'bot';
    const fileName = base + '.aether-bot.json';
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = el('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNote('#bot-msg', 'Saved the bot to a file: ' + fileName + '. It holds no key, chats or notes.', 'ok');
  }

  // Reads the chosen file and fills in the form. Any problem is said under the form, and the form is left as it was.
  async function importBotFile(file) {
    if (!file) return;
    if (file.size > SH.MAX_FILE) {
      setNote('#bot-msg', 'This file is too big to be a bot.', 'err');
      return;
    }
    let text;
    try {
      text = await file.text();
    } catch (err) {
      setNote('#bot-msg', 'The file could not be read.', 'err');
      return;
    }
    const read = SH.importText(text, state.colors, state.icons, state.bots.map((b) => b.name),
      state.roles.map((r) => r.id), state.autonomyLevels.map((l) => l.id));
    if (!read.ok) {
      setNote('#bot-msg', read.problem, 'err');
      return;
    }
    const fields = read.fields;
    companionUndo.push(formFields());
    if (companionUndo.length > 20) companionUndo.shift();
    putInForm(Object.assign(formFields(), {
      name: fields.name, color: fields.color, icon: fields.icon, instructions: fields.instructions,
      starters: fields.starters.join('\n'), proactive: fields.proactive, lightning: fields.lightning,
      role: fields.role || state.editing.role, autonomy: fields.autonomy || state.editing.autonomy,
    }));
    if (fields.model) setSelectValue($('#bot-model'), fields.model);
    setNote('#bot-msg', '');
    paintCompanions('', 'Filled in from the file ' + file.name + '. Press Save to add the bot.');
  }

  // ---- Companions: ready-made bots to start a new bot from (web/companions.js), and the box of starter buttons
  const COMPANION_HINT = 'Pick one to fill in the name, face, instructions and starter buttons. You can change anything afterwards.';
  let companionUndo = []; // the form as it was before each companion went in, newest last

  // One pill for each companion, drawn once: its face in its own colour, and its name. Pointing at one says what it is.
  function renderCompanions() {
    const box = $('#bot-companion-list');
    box.textContent = '';
    for (const preset of CO.PRESETS) {
      const pill = el('button', 'companion');
      pill.type = 'button';
      pill.dataset.companion = preset.id;
      pill.setAttribute('aria-label', preset.name + ': ' + preset.tagline);
      pill.appendChild(avatar({ icon: preset.icon, color: preset.color }));
      pill.appendChild(el('span', '', preset.name));
      const say = () => { $('#bot-companion-hint').textContent = preset.name + ': ' + preset.tagline; };
      const rest = () => { $('#bot-companion-hint').textContent = COMPANION_HINT; };
      pill.addEventListener('mouseenter', say);
      pill.addEventListener('focus', say);
      pill.addEventListener('mouseleave', () => { if (document.activeElement !== pill) rest(); });
      pill.addEventListener('blur', rest);
      pill.addEventListener('click', () => useCompanion(preset.id));
      box.appendChild(pill);
    }
  }

  // Only a new bot starts from a companion; the editor of a bot that exists does not offer them.
  function startCompanions(isNew) {
    companionUndo = [];
    $('#bot-companions').hidden = !isNew;
    $('#bot-companion-hint').textContent = COMPANION_HINT;
    paintCompanions('', '');
  }

  // Lights the pill of the companion that was put in, says so, and shows Undo while there is a step to go back.
  function paintCompanions(onId, said) {
    for (const pill of document.querySelectorAll('#bot-companion-list .companion')) {
      pill.classList.toggle('on', pill.dataset.companion === onId);
    }
    $('#bot-companion-said').textContent = said;
    $('#bot-companion-status').hidden = !said;
    $('#bot-companion-undo').hidden = companionUndo.length === 0;
  }

  // What a companion fills in, as the form holds it now (the starters as the text of their box).
  function formFields() {
    return {
      name: $('#bot-name').value, color: state.editing.color, icon: state.editing.icon,
      lightning: $('#bot-lightning').checked, proactive: $('#bot-proactive').checked,
      role: state.editing.role, autonomy: state.editing.autonomy,
      instructions: $('#bot-instructions').value, starters: $('#bot-starters').value,
    };
  }

  function putInForm(fields) {
    $('#bot-name').value = fields.name;
    state.editing.color = fields.color;
    state.editing.icon = fields.icon;
    $('#bot-lightning').checked = fields.lightning;
    $('#bot-proactive').checked = fields.proactive;
    if (roleById(fields.role)) state.editing.role = fields.role;
    if (state.autonomyLevels.some((level) => level.id === fields.autonomy)) state.editing.autonomy = fields.autonomy;
    $('#bot-instructions').value = fields.instructions;
    $('#bot-starters').value = fields.starters;
    updatePromptPanel();
    updateStarterNote();
    updateEditorPreview();
  }

  // Puts a companion into the form. What was there is kept first, so Undo gives it back (also after a second companion).
  function useCompanion(id) {
    const preset = CO.byId(id);
    if (!preset || !state.editing || state.editing.id) return;
    companionUndo.push(formFields());
    if (companionUndo.length > 20) companionUndo.shift();
    const fields = CO.fieldsOf(preset, state.bots.map((bot) => bot.name));
    putInForm(Object.assign(fields, { starters: fields.starters.join('\n') }));
    paintCompanions(preset.id, 'Filled in from ' + preset.name + '.');
    setNote('#bot-msg', '');
  }

  function undoCompanion() {
    const before = companionUndo.pop();
    if (!before || !state.editing) return;
    putInForm(before);
    paintCompanions('', companionUndo.length ? 'Went back one step.' : 'Back to what you had.');
    setNote('#bot-msg', '');
  }

  // The box of starter buttons: how many will be kept, or what is wrong with the lines. Gives the result back.
  function updateStarterNote() {
    const box = $('#bot-starters');
    const typed = CO.startersFrom(box.value);
    $('#bot-starters-count').textContent = typed.list.length + ' of ' + CO.MAX_STARTERS;
    const problem = $('#bot-starters-problem');
    problem.hidden = !typed.problem;
    problem.textContent = typed.problem;
    box.setAttribute('aria-invalid', typed.problem ? 'true' : 'false');
    return typed;
  }

  // ---- Lightning on the Claude Console (in the bot editor)
  const CONSOLE_OFF = 'Turn the switch on to choose your agent.';
  let consoleLookup = null; // the agents from the last Find for this editor, or null before one
  let consoleLooking = false; // a Find is on its way
  let consoleSaved = { agentId: '', environmentId: '', agentName: '' }; // what the bot has saved

  function consoleOption(value, label) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    return option;
  }

  // Fills a select with the lookup's choices. Each id in must is always an option, with its id as the label when the
  // lookup does not have it. The chosen id is selected. With none chosen, the placeholder (the empty choice) is.
  function fillConsoleSelect(select, items, must, chosen, placeholder) {
    const names = new Map();
    for (const item of items) {
      if (item && item.id) names.set(String(item.id), String(item.name || item.id));
    }
    for (const id of must.concat([chosen])) {
      if (id && !names.has(id)) names.set(id, id);
    }
    select.textContent = '';
    select.appendChild(consoleOption('', placeholder));
    for (const [id, label] of names) select.appendChild(consoleOption(id, label));
    select.value = chosen && names.has(chosen) ? chosen : '';
  }

  // The saved agent as one of the choices, with its saved name, for when no Find has been made or the Find does not have
  // it: the choice reads "Lightning", not the id. An environment has no saved name, so it reads as its id until a Find.
  function withSavedAgent(items, id, name) {
    if (!id || !name || items.some((item) => item && item.id === id)) return items;
    return items.concat([{ id: id, name: name }]);
  }

  // The Console controls follow the switch. The choices and Find work only while it is on. The status line says why.
  function syncConsoleControls() {
    const on = $('#botConsoleOn');
    const find = $('#botConsoleFind');
    const agent = $('#botConsoleAgent');
    const env = $('#botConsoleEnv');
    if (!on || !find || !agent || !env) return;
    const enabled = on.checked;
    find.disabled = !enabled || consoleLooking;
    agent.disabled = !enabled;
    env.disabled = !enabled;
    if (!enabled) {
      setNote('#botConsoleStatus', CONSOLE_OFF);
    } else {
      const status = $('#botConsoleStatus');
      if (status && status.textContent === CONSOLE_OFF) setNote('#botConsoleStatus', '');
    }
  }

  // Sets the Console controls for the bot being edited. A new bot gets the defaults: off, with nothing chosen.
  function loadConsoleControls(bot) {
    const on = $('#botConsoleOn');
    const agent = $('#botConsoleAgent');
    const env = $('#botConsoleEnv');
    if (!on || !agent || !env) return;
    const saved = bot && bot.consoleAgent ? bot.consoleAgent : {};
    consoleSaved = {
      agentId: typeof saved.agentId === 'string' ? saved.agentId : '',
      environmentId: typeof saved.environmentId === 'string' ? saved.environmentId : '',
      agentName: typeof saved.agentName === 'string' ? saved.agentName : '',
    };
    consoleLookup = null; // a lookup is for the key that made it, so the next Find makes a new one
    on.checked = saved.on === true;
    // The saved choices are always offered, even before any Find.
    fillConsoleSelect(agent, withSavedAgent([], consoleSaved.agentId, consoleSaved.agentName), [consoleSaved.agentId],
      consoleSaved.agentId, 'Choose an agent');
    fillConsoleSelect(env, [], [consoleSaved.environmentId], consoleSaved.environmentId, 'Choose an environment');
    setNote('#botConsoleStatus', '');
    syncConsoleControls();
    if (!on.checked && AA.routeFor(state.consoleDefault, bot, {}) === 'default') {
      setNote('#botConsoleStatus', 'Every bot answers through ' + AA.label(state.consoleDefault) + ' now. Turn this on to give this bot its own agent instead.', 'ok');
    }
  }

  // Asks the Console which agents and environments this key can use, and fills the two choices with them.
  async function findConsole() {
    const agent = $('#botConsoleAgent');
    const env = $('#botConsoleEnv');
    const find = $('#botConsoleFind');
    if (!agent || !env || !find || consoleLooking) return;
    consoleLooking = true;
    find.disabled = true;
    setNote('#botConsoleStatus', 'Looking for your agents...');
    try {
      const data = (await api('/api/console/lookup')) || {};
      const agents = Array.isArray(data.agents) ? data.agents : [];
      const envs = Array.isArray(data.environments) ? data.environments : [];
      consoleLookup = { agents: agents, environments: envs };
      fillConsoleSelect(agent, withSavedAgent(agents, consoleSaved.agentId, consoleSaved.agentName), [consoleSaved.agentId],
        agent.value, 'Choose an agent');
      fillConsoleSelect(env, envs, [consoleSaved.environmentId], env.value, 'Choose an environment');
      if (agents.length && envs.length) {
        setNote('#botConsoleStatus', 'Pick an agent and an environment.', 'ok');
      } else {
        setNote('#botConsoleStatus',
          'The Console has no agent or no environment yet. Make one there, then press Find again.', 'err');
      }
    } catch (err) {
      setNote('#botConsoleStatus', err.message, 'err');
    } finally {
      consoleLooking = false;
      syncConsoleControls();
    }
  }

  // The Console settings to save with the bot, or null when the editor has no Console controls. The agent's name is
  // the one from the last Find, or the saved name when the saved agent is still the one chosen.
  function consoleBody() {
    const on = $('#botConsoleOn');
    const agent = $('#botConsoleAgent');
    const env = $('#botConsoleEnv');
    if (!on || !agent || !env) return null;
    const agentId = agent.value;
    let agentName = '';
    if (agentId && agentId === consoleSaved.agentId) {
      agentName = consoleSaved.agentName;
    } else if (agentId && consoleLookup) {
      const found = consoleLookup.agents.find((item) => item && item.id === agentId);
      agentName = found && found.name ? String(found.name) : '';
    }
    return { on: on.checked, agentId: agentId, environmentId: env.value, agentName: agentName };
  }

  // ---- Memory: the notes a bot keeps, in the bot editor. A person can add, change and delete them, or forget them all.
  // The rules and the sentences are in web/memory.js, so the page tells a person what is wrong while they type. The
  // engine checks everything again and has the last word.
  const NOTE_BOX_CHARS = 1000; // a safety stop for the boxes: the problem is told from 201 characters on, and nothing is cut
  let memory = { id: null, notes: [], editing: -1, was: '', draft: '', busy: false };

  const MEMORY_MOVED = {
    changed: 'That note changed while you were changing it. Your words are still in the box: save them to replace it, or cancel.',
    gone: 'That note was removed while you were changing it. Your words are in the box for a new note.',
  };
  const MEMORY_STALE = 'The notes changed since you looked at them, so nothing was changed. Here they are as they are now.';

  // What Save said about words waiting in a note's box goes away as soon as the notes move on (a key, an Add, a Save).
  let pendingLine = '';
  function memoryLine(message, kind) {
    if (pendingLine && $('#bot-msg').textContent === pendingLine) setNote('#bot-msg', '');
    pendingLine = '';
    setNote('#bot-memory-status', message, kind);
  }
  const sameList = (a, b) => a.length === b.length && a.every((text, at) => text === b[at]);

  // The page's copy of a bot keeps its notes in step with the engine's.
  function setBotNotes(id, notes) {
    state.bots = state.bots.map((b) => (b.id === id ? Object.assign({}, b, { notes: notes }) : b));
  }

  // A new editor starts with the notes this page knows, then asks the engine for the notes as they are now: the bot
  // may have written some since the page opened.
  function startMemory(bot) {
    memory = { id: bot ? bot.id : null, notes: bot ? ME.tidyList(bot.notes) : [], editing: -1, was: '', draft: '', busy: false };
    $('#bot-note-new').value = '';
    memoryLine('');
    paintMemory();
    if (bot) refreshMemory(bot.id);
  }

  async function refreshMemory(id) {
    try {
      const data = await api('/api/bots/' + id + '/notes');
      if (memory.id !== id || memory.busy) return;
      const moved = takeNotes(data.notes);
      if (moved) memoryLine(MEMORY_MOVED[moved], 'err');
    } catch (err) {
      // The notes on show stay as they were, and a change that cannot be made says why.
    }
  }

  // What was typed in a note's own box goes to the box for a new note, so a note that vanished does not take the words
  // with it. Nothing is lost: a box that already has words keeps them, and the new words follow.
  function keepTyped() {
    const typed = memory.draft.replace(/\s+$/, '');
    memory.draft = '';
    if (!typed.trim()) return;
    const add = $('#bot-note-new');
    const have = add.value.replace(/\s+$/, '');
    add.value = have.trim() ? have + ' ' + typed : typed;
  }

  // Shows the notes the engine sent. A note being changed stays open while it is still in its place. If its words
  // changed under the person, the box keeps what they typed and the note counts from its new words. If it is gone,
  // what they typed goes to the box for a new note. Returns what happened to that note: '', 'changed' or 'gone'.
  function takeNotes(list) {
    const next = ME.tidyList(list);
    setBotNotes(memory.id, next);
    let moved = '';
    if (memory.editing >= 0 && next[memory.editing] !== memory.was) {
      if (memory.editing < next.length) {
        memory.was = next[memory.editing];
        moved = 'changed';
      } else {
        keepTyped();
        memory.editing = -1;
        moved = 'gone';
      }
    }
    if (!moved && sameList(next, memory.notes)) return '';
    memory.notes = next;
    paintMemory();
    return moved;
  }

  // One note, as a card: its number, its words, and Edit and Delete.
  function noteRow(text, at) {
    const row = el('li', 'bot-note');
    row.dataset.at = String(at);
    const acts = el('span', 'note-acts');
    for (const [what, label] of [['edit', 'Edit'], ['delete', 'Delete']]) {
      const button = el('button', 'act' + (what === 'delete' ? ' act-danger' : ''), label);
      button.type = 'button';
      button.dataset.do = what;
      button.setAttribute('aria-label', label + ' note ' + (at + 1));
      acts.appendChild(button);
    }
    row.append(el('span', 'note-no', String(at + 1)), el('p', 'note-text', text), acts);
    return row;
  }

  // The same card while its words are being changed: a box with the words so far, a counter, and Save and Cancel.
  function editRow(at) {
    const row = el('li', 'bot-note editing');
    row.dataset.at = String(at);
    const label = el('label', 'sr', 'Change note ' + (at + 1));
    label.htmlFor = 'bot-note-edit';
    const box = el('textarea', 'note-box');
    box.id = 'bot-note-edit';
    box.rows = 2;
    box.maxLength = NOTE_BOX_CHARS;
    box.value = memory.draft;
    box.setAttribute('autocomplete', 'off');
    box.setAttribute('aria-describedby', 'bot-note-edit-counter bot-note-edit-problem');
    const counter = el('span', 'note-counter muted small');
    counter.id = 'bot-note-edit-counter';
    const buttons = el('span', 'note-acts');
    for (const [what, label2, cls] of [['save', 'Save', 'btn small'], ['cancel', 'Cancel', 'btn small ghost']]) {
      const button = el('button', cls, label2);
      button.type = 'button';
      button.dataset.do = what;
      buttons.appendChild(button);
    }
    const meta = el('div', 'note-meta');
    meta.append(counter, buttons);
    const problem = el('p', 'note err');
    problem.id = 'bot-note-edit-problem';
    problem.hidden = true;
    const body = el('div', 'note-body');
    body.append(label, box, meta, problem);
    row.append(el('span', 'note-no', String(at + 1)), body);
    return row;
  }

  // Draws the whole section: the cards, the count, and what a new bot or an empty list says.
  function paintMemory() {
    const isNew = memory.id === null;
    const list = $('#bot-notes');
    list.textContent = '';
    memory.notes.forEach((text, at) => list.appendChild(memory.editing === at ? editRow(at) : noteRow(text, at)));
    const empty = $('#bot-memory-empty');
    empty.hidden = !isNew && memory.notes.length > 0;
    empty.textContent = isNew
      ? 'A new bot has no notes yet. Create it first, then you can add notes here.'
      : 'Add one below, or ask the bot to remember something in a chat.';
    $('#bot-memory-count').textContent = isNew ? '' : ME.countLine(memory.notes.length);
    $('#bot-note-add').hidden = isNew;
    $('#bot-forget').hidden = isNew || memory.notes.length === 0; // nothing to forget, nothing to press
    syncMemory();
  }

  // What changes with every key and every request, without drawing the cards again (a box being typed in keeps its
  // place): the counters, the problem lines, and which buttons can be pressed.
  function syncMemory() {
    const busy = memory.busy;
    const changing = memory.editing >= 0;
    const add = $('#bot-note-new');
    const typed = add.value;
    const has = typed.trim() !== '';
    const verdict = ME.check(typed, memory.notes, -1);
    const count = ME.counter(typed);
    const counter = $('#bot-note-counter');
    counter.textContent = count.label;
    counter.classList.toggle('over', count.over);
    // A problem with the words typed is an error. With nothing typed, a full list is only said, in a plainer line.
    const full = memory.id !== null && memory.notes.length >= ME.MAX_NOTES;
    const say = has ? verdict.problem : full ? ME.fullLine() : '';
    const problem = $('#bot-note-problem');
    problem.hidden = !say;
    problem.textContent = say;
    problem.classList.toggle('err', has);
    add.setAttribute('aria-invalid', has && verdict.problem ? 'true' : 'false');
    $('#bot-note-add-btn').disabled = busy || !has || !!verdict.problem;
    const box = $('#bot-note-edit');
    if (changing && box) {
      const now = ME.check(box.value, memory.notes, memory.editing);
      const size = ME.counter(box.value);
      const label = $('#bot-note-edit-counter');
      label.textContent = size.label;
      label.classList.toggle('over', size.over);
      const line = $('#bot-note-edit-problem');
      line.hidden = !now.problem;
      line.textContent = now.problem;
      box.setAttribute('aria-invalid', now.problem ? 'true' : 'false');
      $('#bot-notes [data-do="save"]').disabled = busy || !!now.problem;
      $('#bot-notes [data-do="cancel"]').disabled = busy;
    }
    // One note is changed at a time, so the other cards wait: Edit and Delete would move the places under it.
    for (const button of document.querySelectorAll('#bot-notes [data-do="edit"], #bot-notes [data-do="delete"]')) {
      button.disabled = busy || changing;
    }
    $('#bot-forget').disabled = busy || changing || memory.notes.length === 0;
  }

  function focusNote(at, what) {
    const button = document.querySelector('#bot-notes .bot-note[data-at="' + at + '"] [data-do="' + what + '"]');
    if (button && !button.disabled) button.focus();
  }

  // Sends one change to the engine. Returns 'done' when it went through, 'stale' when the notes were not what the person
  // saw (the engine's list is shown and nothing was changed), 'refused' when the engine said no (its own words are shown)
  // and 'failed' for anything else. endsEdit closes the note's box when the change goes through.
  async function changeMemory(body, doneLine, endsEdit) {
    const id = memory.id;
    if (!id || memory.busy) return 'failed';
    memory.busy = true;
    syncMemory();
    try {
      const data = await api('/api/bots/' + id + '/notes', 'POST', body);
      memory.busy = false;
      if (memory.id !== id) {
        setBotNotes(id, ME.tidyList(data.notes));
        return 'done';
      }
      if (endsEdit) {
        memory.editing = -1;
        memory.draft = '';
        memory.was = '';
      }
      takeNotes(data.notes);
      memoryLine(doneLine, 'ok');
      return 'done';
    } catch (err) {
      memory.busy = false;
      if (memory.id !== id) return 'failed';
      if (err.status === 409 && err.data && Array.isArray(err.data.notes)) {
        const moved = takeNotes(err.data.notes);
        memoryLine(moved ? MEMORY_MOVED[moved] : MEMORY_STALE, 'err');
        return 'stale';
      }
      syncMemory();
      if (err.status === 404) {
        memoryLine('That bot no longer exists.', 'err');
        return 'failed';
      }
      memoryLine(err.message, 'err');
      if (err.status === 400) {
        refreshMemory(id); // a refusal may be because the notes just changed: show them as they are
        return 'refused';
      }
      return 'failed';
    }
  }

  async function addNote() {
    const box = $('#bot-note-new');
    const id = memory.id;
    if (!id || memory.busy || !box.value.trim()) return;
    const verdict = ME.check(box.value, memory.notes, -1);
    if (verdict.problem) {
      syncMemory(); // the problem line says what is wrong, and the words stay in the box
      return;
    }
    const result = await changeMemory(ME.addBody(verdict.text), 'Note added.', false);
    if (result === 'done' && memory.id === id) {
      box.value = '';
      syncMemory();
      box.focus();
      box.scrollIntoView({ block: 'nearest' });
    }
  }

  function startNoteEdit(at) {
    if (memory.busy || memory.editing >= 0 || at < 0 || at >= memory.notes.length) return;
    memory.editing = at;
    memory.was = memory.notes[at];
    memory.draft = memory.notes[at];
    memoryLine('');
    paintMemory();
    const box = $('#bot-note-edit');
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
    box.scrollIntoView({ block: 'nearest' });
  }

  function stopNoteEdit() {
    const at = memory.editing;
    memory.editing = -1;
    memory.draft = '';
    memory.was = '';
    memoryLine('');
    paintMemory();
    focusNote(at, 'edit');
  }

  async function saveNoteEdit() {
    const at = memory.editing;
    const box = $('#bot-note-edit');
    const id = memory.id;
    if (at < 0 || !box || memory.busy) return;
    const verdict = ME.check(box.value, memory.notes, at);
    if (verdict.problem) {
      syncMemory();
      return;
    }
    if (verdict.text === memory.was) {
      stopNoteEdit(); // the same words: there is nothing to save
      return;
    }
    const result = await changeMemory(ME.editBody(at, memory.was, verdict.text), 'Note changed.', true);
    if (result === 'done' && memory.id === id) focusNote(at, 'edit');
  }

  async function deleteNote(at) {
    const was = memory.notes[at];
    const id = memory.id;
    if (!id || memory.busy || memory.editing >= 0 || was === undefined) return;
    const ok = await confirmBox('Delete the note "' + shortText(was, 80) + '"? The bot will not read it any more.', 'Delete');
    if (memory.id !== id) return;
    if (!ok) {
      focusNote(at, 'delete');
      return;
    }
    const result = await changeMemory(ME.removeBody(at, was), 'Note deleted.', false);
    if (result === 'done' && memory.id === id) $('#bot-note-new').focus();
  }

  // Forgets all the notes. The bot keeps its name and its chats. The person is asked first.
  async function forgetNotes() {
    const id = memory.id;
    if (!id || memory.busy || memory.editing >= 0) return;
    const ok = await confirmBox('Forget what this bot has noted? The bot keeps its name and its chats.', 'Forget all');
    if (!ok || memory.id !== id) return;
    memory.busy = true;
    syncMemory();
    try {
      await api('/api/bots/' + id + '/forget', 'POST', {});
      memory.busy = false;
      takeNotes([]);
      memoryLine('The notes were forgotten.', 'ok');
      if (memory.id === id) $('#bot-note-new').focus(); // the button that was pressed is gone now
    } catch (err) {
      memory.busy = false;
      syncMemory();
      memoryLine(err.status === 404 ? 'That bot no longer exists.' : err.message, 'err');
    }
  }

  // Words typed for a note and not yet added or saved. Save for the whole bot would leave them behind, so it stops and says
  // so instead. Returns { box, line } for the box that has them, or null when nothing is waiting.
  function pendingNote() {
    if (memory.id === null) return null;
    const edit = $('#bot-note-edit');
    if (memory.editing >= 0 && edit && ME.cleanNote(edit.value) !== memory.was) {
      return { box: edit, line: 'You are changing note ' + (memory.editing + 1) + '. Press Save or Cancel on it first.' };
    }
    const add = $('#bot-note-new');
    if (ME.cleanNote(add.value) !== '') {
      return { box: add, line: 'You typed a note but did not add it. Press Add note, or clear the box.' };
    }
    return null;
  }

  function onNoteClick(event) {
    const button = event.target.closest('button[data-do]');
    const row = button ? button.closest('.bot-note') : null;
    if (!button || !row || button.disabled) return;
    const at = Number(row.dataset.at);
    const what = button.dataset.do;
    if (what === 'edit') startNoteEdit(at);
    else if (what === 'delete') deleteNote(at);
    else if (what === 'save') saveNoteEdit();
    else if (what === 'cancel') stopNoteEdit();
  }

  // A key typed in either kind of box: what is shown follows it, and what was said about the last change goes.
  function onMemoryInput(event) {
    const id = event.target.id;
    if (id === 'bot-note-edit') memory.draft = event.target.value;
    else if (id !== 'bot-note-new') return;
    memoryLine('');
    syncMemory();
  }

  // Enter adds the note or saves the change (Shift+Enter makes a new line, which the engine turns into a space). Escape
  // in a note's box cancels the change, and in the box for a new note clears it. Only an Escape with nothing to clear
  // goes on to close the editor, so a stray Escape does not take typed words with it.
  function onMemoryKey(event) {
    const box = event.target;
    if (!box || box.tagName !== 'TEXTAREA') return;
    const adding = box.id === 'bot-note-new';
    if (!adding && box.id !== 'bot-note-edit') return;
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (adding) addNote();
      else saveNoteEdit();
    } else if (event.key === 'Escape' && (!adding || box.value !== '')) {
      event.preventDefault();
      event.stopPropagation();
      if (adding) {
        box.value = '';
        memoryLine('');
        syncMemory();
      } else {
        stopNoteEdit();
      }
    }
  }

  async function saveBot() {
    const editing = state.editing;
    const saved = editing.id ? botById(editing.id) : null;
    const body = {
      name: $('#bot-name').value,
      color: editing.color,
      icon: editing.icon,
      model: $('#bot-model').value,
      // Words that are still the default are sent as "follow the default", so they get better when Aether does.
      instructions: PM.toSaved($('#bot-instructions').value, promptDefault()),
      autonomy: editing.autonomy,
    };
    if (!(saved && saved.builtin === 'lightning')) {
      body.lightning = $('#bot-lightning').checked;
      body.role = editing.role; // Lightning is the builder for good, so it sends none
    }
    body.proactive = $('#bot-proactive').checked;
    body.skills = state.editing.skills || [];
    if (!body.name.trim()) {
      setNote('#bot-msg', 'Give the bot a name.', 'err');
      $('#bot-name').focus();
      return;
    }
    const starters = CO.startersFrom($('#bot-starters').value);
    if (starters.problem) {
      setNote('#bot-msg', starters.problem, 'err');
      $('#bot-starters').focus();
      return;
    }
    body.starters = starters.list;
    const waiting = pendingNote();
    if (waiting) {
      pendingLine = waiting.line;
      setNote('#bot-msg', waiting.line, 'err');
      waiting.box.focus();
      return;
    }
    // The Console settings go with every save, new bots too. With the switch on, both choices must be made first.
    const consoleSent = consoleBody();
    if (consoleSent) body.consoleAgent = consoleSent;
    if (consoleSent && consoleSent.on && (!consoleSent.agentId || !consoleSent.environmentId)) {
      setNote('#botConsoleStatus', 'Pick an agent and an environment first.', 'err');
      const missing = consoleSent.agentId ? $('#botConsoleEnv') : $('#botConsoleAgent');
      if (missing) missing.focus();
      return;
    }
    $('#bot-save').disabled = true;
    try {
      if (editing.id) {
        const updated = await api('/api/bots/' + editing.id + '/update', 'POST', body);
        state.bots = state.bots.map((b) => (b.id === updated.id ? updated : b));
        closeBotEditor();
        setChrome();
        renderThread(true);
        toast('Saved ' + updated.name + '.');
      } else {
        let created = await api('/api/bots', 'POST', body);
        // A new bot is made first, then given its skills (the create route takes no skills).
        if (body.skills.length) created = await api('/api/bots/' + created.id + '/update', 'POST', { skills: body.skills });
        state.bots.push(created);
        closeBotEditor();
        if (pageIsFree()) showEmpty(created.id);
        else renderBots();
        toast(created.name + ' is ready.');
        startIntro(created); // the new bot says hello in its own chat, once a key allows it
      }
    } catch (err) {
      // A refused Console choice is shown where the Console choices are; anything else in the editor's message line.
      if (consoleSent && consoleSent.on) setNote('#botConsoleStatus', err.message, 'err');
      else setNote('#bot-msg', err.message, 'err');
    } finally {
      $('#bot-save').disabled = false;
    }
  }

  async function deleteBot() {
    if (refuseWhileMaking()) return; // the page would be moved off the bot the chat is being made for
    const bot = botById(state.editing.id);
    const count = state.chats.filter((c) => chatBotId(c) === bot.id).length;
    const what = count === 0 ? 'It has no chats.' :
      'Its ' + (count === 1 ? 'chat is' : count + ' chats are') + ' removed from this PC too.';
    const ok = await confirmBox('Delete the bot "' + bot.name + '"? ' + what, 'Delete bot');
    if (!ok) return;
    const showing = currentBot().id === bot.id;
    try {
      await api('/api/bots/' + bot.id + '/delete', 'POST', {});
    } catch (err) {
      setNote('#bot-msg', err.message, 'err');
      return;
    }
    state.bots = state.bots.filter((b) => b.id !== bot.id);
    state.routines = state.routines.filter((r) => r.botId !== bot.id); // the engine drops a bot's routines with it
    renderRoutineList();
    closeBotEditor();
    if (showing) showEmpty(LIGHTNING_ID);
    await loadChats().catch(() => {});
    if (showing) {
      const newest = state.chats.find((c) => !c.team && chatBotId(c) === LIGHTNING_ID);
      if (newest) await openChat(newest.id);
    }
    renderBots();
    toast('Deleted ' + bot.name + '.');
  }

  // ---- teams: the team editor, in the bot editor's style. web/teams.js checks a team the way the server does, before
  // anything is sent; the server checks it again.
  function editCurrent() {
    const team = currentTeam();
    if (team) openTeamEditor(team);
    else openBotEditor(currentBot());
  }

  function openTeamEditor(team) {
    state.teamEditing = { id: team ? team.id : null };
    $('#team-title').textContent = team ? 'Edit ' + team.name : 'New team';
    $('#team-name').value = team ? team.name : '';
    $('#team-delete').hidden = !team;
    $('#team-save').textContent = team ? 'Save' : 'Create team';
    $('#team-hint').hidden = !state.bots.some((bot) => TEAMS.consoleBot(bot));
    fillTeamLead(team);
    fillTeamMates(team);
    setNote('#team-msg', '');
    $('#team-editor').hidden = false;
    $('#team-editor .modal-card').scrollTop = 0;
    closeSidebarOnNarrow();
    setTimeout(() => $('#team-name').focus(), 30);
  }

  function closeTeamEditor() {
    $('#team-editor').hidden = true;
    state.teamEditing = null;
    $('#input').focus();
  }

  // The lead is picked from every bot. A bot with its Console agent on is listed, but it cannot be picked.
  function fillTeamLead(team) {
    const select = $('#team-lead');
    select.textContent = '';
    for (const bot of state.bots) {
      const onConsole = TEAMS.consoleBot(bot);
      const option = el('option', '', bot.name + (onConsole ? ' (Console agent)' : ''));
      option.value = bot.id;
      option.disabled = onConsole;
      select.appendChild(option);
    }
    const first = state.bots.find((bot) => !TEAMS.consoleBot(bot));
    if (team) select.value = team.bots[0];
    else if (first) select.value = first.id;
  }

  // One row per bot for the teammates. The lead's row is hidden, since the lead is not a teammate. A bot whose Console
  // agent is on has its row off, with a hint under its name.
  function fillTeamMates(team) {
    const box = $('#team-mates');
    const teammates = team ? team.bots.slice(1) : [];
    box.textContent = '';
    for (const bot of state.bots) {
      const row = el('label', 'tick team-mate');
      const input = el('input');
      input.type = 'checkbox';
      input.value = bot.id;
      input.checked = teammates.indexOf(bot.id) !== -1;
      row.append(input, el('span', '', bot.name));
      if (TEAMS.consoleBot(bot)) {
        row.appendChild(el('span', 'mate-hint muted small', 'Its Console agent is on. Turn that off to join.'));
      }
      box.appendChild(row);
    }
    syncTeamMates();
  }

  // The teammates ticked, without the lead.
  function checkedMateIds() {
    const lead = $('#team-lead').value;
    return Array.from($('#team-mates').querySelectorAll('input:checked'))
      .map((input) => input.value)
      .filter((id) => id !== lead);
  }

  // Keeps the rows and the count in step: the lead's row is hidden, a Console bot cannot be ticked, and once the team
  // has its most bots no other bot can be ticked.
  function syncTeamMates() {
    const lead = $('#team-lead').value;
    const count = 1 + checkedMateIds().length;
    const full = count >= TEAMS.BOTS_MAX;
    for (const row of $('#team-mates').querySelectorAll('.team-mate')) {
      const input = row.querySelector('input');
      row.hidden = input.value === lead;
      input.disabled = TEAMS.consoleBot(botById(input.value)) || (!input.checked && full);
    }
    $('#team-count').textContent = count + ' of ' + TEAMS.BOTS_MAX + ' bots';
  }

  // A change to the teammates clears the last message: an old error must not sit over a form that is now right.
  function onTeamMatesChange() {
    setNote('#team-msg', '');
    syncTeamMates();
  }

  // A new lead comes out of the teammates, so no bot is in the team twice.
  function onTeamLeadChange() {
    setNote('#team-msg', '');
    const lead = $('#team-lead').value;
    for (const input of $('#team-mates').querySelectorAll('input')) {
      if (input.value === lead) input.checked = false;
    }
    syncTeamMates();
  }

  async function saveTeam() {
    const editing = state.teamEditing;
    if (!editing) return;
    const form = {
      name: $('#team-name').value,
      bots: [$('#team-lead').value].concat(checkedMateIds()),
      bots_meta: state.bots,
    };
    const check = TEAMS.validateTeamForm(form);
    if (!check.ok) {
      setNote('#team-msg', check.message, 'err');
      return;
    }
    const body = { name: TEAMS.trimText(form.name), bots: form.bots };
    $('#team-save').disabled = true;
    try {
      const saved = editing.id
        ? await api('/api/teams/' + editing.id + '/update', 'POST', body)
        : await api('/api/teams', 'POST', body);
      state.teams = editing.id
        ? state.teams.map((t) => (t.id === saved.id ? saved : t))
        : state.teams.concat([saved]);
      closeTeamEditor();
      if (!editing.id && pageIsFree()) showEmpty(saved.bots[0], saved.id);
      else setChrome();
      toast(editing.id ? 'Saved ' + saved.name + '.' : saved.name + ' is ready.');
    } catch (err) {
      setNote('#team-msg', err.status === 404 ? 'That team no longer exists.' : err.message, 'err');
    } finally {
      $('#team-save').disabled = false;
    }
  }

  // Deleting a team takes its chats with it. The server refuses while a reply in one of them is still being written.
  async function deleteTeam() {
    if (refuseWhileMaking()) return; // the page would be moved off the team the chat is being made for
    const editing = state.teamEditing;
    const team = editing && editing.id ? teamById(editing.id) : null;
    if (!team) return;
    const teamChats = state.chats.filter((c) => c.team === team.id);
    const what = teamChats.length === 0 ? 'It has no chats.' :
      'Its ' + (teamChats.length === 1 ? 'chat is' : teamChats.length + ' chats are') + ' removed from this PC too.';
    const ok = await confirmBox('Delete the team "' + team.name + '"? ' + what, 'Delete team');
    if (!ok) return;
    const showing = state.teamId === team.id;
    try {
      await api('/api/teams/' + team.id + '/delete', 'POST', {});
    } catch (err) {
      setNote('#team-msg', err.status === 404 ? 'That team no longer exists.' : err.message, 'err');
      return;
    }
    // The team's chats are gone, so their drafts and waiting introductions go with them.
    for (const chat of teamChats) {
      forgetDraft(chat.id);
      forgetIntro(chat.id);
    }
    forgetDraft('new:' + team.id);
    state.teams = state.teams.filter((t) => t.id !== team.id);
    closeTeamEditor();
    await loadChats().catch(() => {});
    if (showing) showEmpty(team.bots[0]);
    else setChrome();
    toast('Deleted ' + team.name + '.');
  }

  // ---- the project of a team chat: the board of tasks, the files the teammates wrote, and a reader for each file.
  // A team chat has one folder. The drawer lists the tasks (the chat's task records, which the server sends as the work
  // goes on) and the files in the folder, and shows one file's words with Copy and Download. What a file or a task says
  // is only ever set as text, never as markup.

  // The open chat when it is a team's, else null: only a team chat has a project.
  function projectChat() {
    return state.chat && state.chat.team ? state.chat : null;
  }

  function setProjectOpen(open) {
    if (open && !projectChat()) open = false;
    state.projectOpen = open;
    if (open && state.todoOpen) setTodoOpen(false);
    const panel = $('#project-panel');
    panel.classList.toggle('open', open);
    panel.setAttribute('aria-hidden', open ? 'false' : 'true');
    panel.inert = !open;
    $('.main').classList.toggle('project-open', open); // on a wide window the chat steps aside for the drawer
    $('#btn-project').classList.toggle('on', open);
    $('#btn-project').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) return;
    closeNotch();
    loadProjectTools();
    loadProjectFiles();
    renderProject();
  }

  // Whether Settings let bots use files: without that the teammates answer in words only, and the drawer says so.
  async function loadProjectTools() {
    try {
      const data = await api('/api/tools');
      state.projectFilesOn = data.enabled === true && data.files === true;
    } catch (err) {
      return; // the note stays as it was
    }
    if (state.projectOpen) renderProject();
  }

  // The files in the open chat's folder. A list that comes back after another chat was opened is dropped.
  async function loadProjectFiles() {
    const chat = projectChat();
    if (!chat) return;
    const id = chat.id;
    try {
      const list = await api('/api/chats/' + id + '/files');
      if (!state.chat || state.chat.id !== id) return;
      state.projectFiles = TEAMS.fileList(list);
    } catch (err) {
      return; // the list on screen stays; the next reply loads it again
    }
    renderProject();
  }

  // Task events come in bursts (one for the start, one after each tool), so the files are asked for once the burst ends.
  function scheduleProjectFiles() {
    clearTimeout(state.projectFilesTimer);
    state.projectFilesTimer = setTimeout(loadProjectFiles, 250);
  }

  // One task as a card on the board: who has it, how it stands, what it is, what was said at the end, and what it used.
  function taskRow(task) {
    const mate = botOf(task.to);
    const row = el('li', 'project-task');
    row.dataset.status = task.status;
    row.dataset.id = task.id;
    const head = el('div', 'task-head');
    head.appendChild(avatar(mate || {}, 'mark'));
    head.appendChild(el('span', 'task-name', mate ? mate.name : (task.name || 'Teammate')));
    const round = TEAMS.roundText(task);
    if (round) { // the lead sent the earlier answer back with fixes
      row.dataset.round = String(task.round);
      const chip = el('span', 'task-round', round);
      chip.title = 'The lead sent this part back with fixes. This is try ' + task.round + ' of ' + TEAMS.ROUNDS_MAX + '.';
      head.appendChild(chip);
    }
    head.appendChild(el('span', 'task-status ' + task.status, TEAMS.statusText(task.status)));
    row.appendChild(head);
    const text = el('p', 'task-text', shortText(task.text, 400));
    text.title = shortText(task.text, 2000);
    row.appendChild(text);
    if (task.note && (task.status === 'done' || task.status === 'failed')) {
      row.appendChild(el('p', 'task-note' + (task.status === 'failed' ? ' err' : ''), shortText(task.note, 200)));
    }
    const tools = toolRow(task.tools);
    if (tools) row.appendChild(tools);
    const files = fileChips(task.files);
    if (files) row.appendChild(files);
    return row;
  }

  function fileRow(file) {
    const item = el('li');
    const button = el('button', 'project-file');
    button.type = 'button';
    button.title = 'Open ' + file.path;
    button.appendChild(el('span', 'file-path', file.path));
    button.appendChild(el('span', 'file-size', TEAMS.sizeText(file.size)));
    button.addEventListener('click', () => openProjectFile(file.path));
    item.appendChild(button);
    return item;
  }

  // The button in the bar, and (while the drawer is open) its lists. A chat that is not a team's has no project.
  function renderProject() {
    const chat = projectChat();
    const id = chat ? chat.id : '';
    if (state.projectChatId !== id) { // another chat: nothing of the last one is kept
      state.projectChatId = id;
      state.projectView = null;
      state.projectFiles = [];
      clearTimeout(state.projectFilesTimer);
      if (chat) loadProjectFiles();
    }
    const button = $('#btn-project');
    button.hidden = !chat;
    if (!chat) {
      if (state.projectOpen) setProjectOpen(false);
      return;
    }
    const tasks = TEAMS.taskList(chat.tasks);
    const counts = TEAMS.taskCounts(tasks);
    const summary = TEAMS.projectSummary(tasks, state.projectFiles.length);
    const badge = $('#project-badge');
    badge.hidden = counts.total === 0;
    badge.textContent = String(counts.total);
    button.classList.toggle('live', counts.working > 0);
    const label = counts.total || state.projectFiles.length ? 'Project: ' + summary : 'Project';
    button.title = label;
    button.setAttribute('aria-label', label);
    if (!state.projectOpen) return;
    $('#project-count').textContent = summary;
    $('#project-off').hidden = state.projectFilesOn;
    const list = $('#project-tasks');
    list.textContent = '';
    for (const task of tasks.slice().reverse()) list.appendChild(taskRow(task)); // the newest task first
    $('#project-tasks-empty').hidden = tasks.length > 0;
    const files = $('#project-files');
    files.textContent = '';
    for (const file of state.projectFiles) files.appendChild(fileRow(file));
    $('#project-files-empty').hidden = state.projectFiles.length > 0;
    renderProjectView();
  }

  // The reader: one file's words under its name, or a line that says it is loading, empty, or could not be shown.
  function renderProjectView() {
    const view = state.projectView;
    $('#project-main').hidden = !!view;
    $('#project-view').hidden = !view;
    if (!view) return;
    const empty = !view.loading && !view.error && view.text === '';
    const shown = !view.loading && !view.error && !empty;
    $('#project-view-name').textContent = view.path;
    $('#project-view-text').textContent = shown ? view.text : '';
    $('#project-view-text').hidden = !shown;
    const note = $('#project-view-note');
    note.hidden = shown;
    note.classList.toggle('err', !!view.error);
    note.textContent = view.error || (view.loading ? 'Opening the file...' : 'This file is empty.');
    $('#project-view-size').textContent = shown || empty ? TEAMS.sizeText(view.size) : '';
    $('#project-copy').disabled = !shown;
    $('#project-download').disabled = !shown && !empty;
  }

  // Opens a file of the chat's folder in the drawer (and the drawer first, when it is shut).
  async function openProjectFile(path) {
    const chat = projectChat();
    if (!chat) return;
    if (!state.projectOpen) setProjectOpen(true);
    const view = { chatId: chat.id, path: path, text: '', size: 0, error: '', loading: true };
    state.projectView = view;
    renderProjectView();
    try {
      let res;
      try {
        res = await fetch('/api/chats/' + chat.id + '/file/' + TEAMS.encodePath(path), { headers: { 'X-Aether-Token': TOKEN } });
      } catch (err) {
        throw new Error('Cannot reach Aether on this PC. Is it still running?');
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'The file could not be opened (' + res.status + ').');
      }
      const text = await res.text();
      if (state.projectView !== view) return; // another file, or the lists, were chosen meanwhile
      view.text = text;
      view.size = new TextEncoder().encode(text).length;
    } catch (err) {
      if (state.projectView !== view) return;
      view.error = err.message;
    }
    view.loading = false;
    renderProjectView();
  }

  function closeProjectFile() {
    state.projectView = null;
    renderProjectView();
  }

  // Saves the open file under its own name: the browser's download of the words that are on screen.
  function downloadProjectFile() {
    const view = state.projectView;
    if (!view || view.loading || view.error) return;
    const url = URL.createObjectURL(new Blob([view.text], { type: 'text/plain;charset=utf-8' }));
    const link = el('a');
    link.href = url;
    link.download = TEAMS.fileName(view.path) || 'file.txt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // ---- title rename
  function renameTitle() {
    const title = $('#chat-title');
    if (!state.chat || title.isContentEditable) return;
    const chatId = state.chat.id;
    const before = state.chat.title;
    title.contentEditable = 'true';
    title.focus();
    const range = document.createRange();
    range.selectNodeContents(title);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    let finished = false;
    const finish = async (save) => {
      if (finished) return;
      finished = true;
      title.removeEventListener('keydown', onKey);
      title.removeEventListener('blur', onBlur);
      title.contentEditable = 'false';
      const next = title.textContent.trim();
      if (!save || !next || next === before) {
        title.textContent = before;
        return;
      }
      try {
        const updated = await api('/api/chats/' + chatId + '/update', 'POST', { title: next });
        // The reader may have opened another chat while this was saving.
        if (state.chat && state.chat.id === chatId) {
          state.chat.title = updated.title;
          title.textContent = updated.title;
        }
        await loadChats();
      } catch (err) {
        if (state.chat && state.chat.id === chatId) title.textContent = before;
        toast(err.message);
      }
    };
    const onKey = (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        finish(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }
    };
    const onBlur = () => finish(true);
    title.addEventListener('keydown', onKey);
    title.addEventListener('blur', onBlur);
  }

  // ---- the notch: a small status pill at the top that grows when there is something to say
  function clock(ms) {
    const secs = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
  }

  function countWords(text) {
    const trimmed = String(text || '').trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }

  function pullLabel(name) {
    const found = state.local && state.local.models.find((m) => m.id === name);
    return found ? found.label : name;
  }

  const todoStats = (list) => JB.stats(list);

  // The notch for a list that has tasks. heading is its first line; a list with nothing left but tasks that wait
  // for you shows a warning mark in place of the ring.
  function todoFlash(heading) {
    const list = currentTodos();
    const stats = todoStats(list);
    const line = JB.notchLine(list);
    const model = {
      mode: 'todo', icon: 'ring', ring: stats.pct, ringText: String(stats.done), text: heading,
      meta: line.meta, meter: stats.total ? stats.done / stats.total : 0, todos: list,
      second: { label: 'Open the to-do list', run: openTodo },
    };
    if (line.attention) Object.assign(model, { icon: 'chip', chip: 'warn', chipIcon: 'bang', ring: 0, ringText: '' });
    return model;
  }

  // A local bot cannot answer while Ollama is missing or stopped, so the notch says so (and offers the fix).
  function localOffModel() {
    const info = state.local;
    if (!info || !info.engine || info.engine.state === 'running' || !isLocalModel(selectedModel())) return null;
    const name = currentBot().name;
    if (state.startingOllama) {
      return { mode: 'local', icon: 'waves', text: 'Starting Ollama', meta: '', detail: 'This can take a few seconds.' };
    }
    if (info.engine.state === 'missing') {
      return {
        mode: 'off', icon: 'chip', chip: 'warn', chipIcon: 'bang', text: 'Local AI is off', meta: 'Not installed',
        detail: 'Ollama is not installed on this PC, so ' + name + ' cannot answer yet. It is free and takes a minute to set up.',
        action: { label: 'Get Ollama', run: () => openSettings('', 'local') },
        second: { label: 'Check again', stay: true, run: () => loadLocal(true) },
      };
    }
    return {
      mode: 'off', icon: 'chip', chip: 'warn', chipIcon: 'bang', text: 'Local AI is off', meta: 'Not running',
      detail: 'Ollama is installed but not running, so ' + name + ' cannot answer yet.',
      action: { label: 'Start Ollama', run: startOllamaFromNotch },
      second: { label: 'Open Local AI', run: () => openSettings('', 'local') },
    };
  }

  // Decides what the notch shows right now. The first thing that applies wins.
  function notchModel() {
    const n = state.notch;
    const bot = currentBot();
    // A calm flash ("Done", "Stopped") has no details, so a notch opened by hand shows the real state instead.
    if (n.flash && !(n.open && !n.flashOpen && n.flash.mode === 'done')) return n.flash;
    if (state.busy && state.run) {
      // A timed run: the notch shows its pass, how far along it is and the time left, with the same Stop.
      const snap = state.run.snap;
      const elapsed = snap.elapsed + Math.max(0, Date.now() - state.run.at);
      const pct = snap.percent >= 0 ? Math.min(99, Math.floor(snap.percent)) : -1;
      const pass = snap.final ? 'final pass' : 'pass ' + Math.max(1, snap.pass);
      const left = snap.continuous ? 'no time limit' : WORK.formatSpan(snap.minutes * 60000 - elapsed) + ' left';
      return {
        mode: 'working', icon: pct >= 0 ? 'ring' : 'waves', ring: pct, ringText: '',
        text: 'Working', meta: pass + ' · ' + left,
        detail: bot.name + ' is working on this, on its ' + pass + '. '
          + (snap.status || 'Press Stop whenever you like.'),
        action: { label: 'Stop', kind: 'danger', run: stopReply },
      };
    }
    if (state.busy) {
      const turn = state.turn;
      const words = turn ? countWords(turn.text) : 0;
      const spent = clock(Date.now() - n.startedAt);
      const stop = { label: 'Stop', kind: 'danger', run: stopReply };
      if (turn && turn.phase === 'searching') {
        // Think and Search: the bot is looking something up, and says what for.
        const queries = R.queryList(turn.searches);
        const last = queries.length ? queries[queries.length - 1] : '';
        return {
          mode: 'working', icon: 'waves', text: 'Searching', meta: spent,
          detail: bot.name + ' is searching the web' + (last ? ' for "' + last + '"' : '') + '. Press Stop whenever you like.',
          action: stop,
        };
      }
      const thinking = !!turn && turn.phase === 'thinking'; // Think is on, and a summary is coming in
      const writing = words > 0 && !thinking;
      let detail = bot.name + ' is writing the reply. Press Stop whenever you like.';
      if (thinking) {
        detail = bot.name + ' is thinking it through. The summary shows above the answer.';
      } else if (!words) {
        detail = bot.name + ' is thinking. Waiting for the first words.';
        if (isLocalModel(selectedModel())) detail += ' A model that was not used for a while needs a moment to load.';
      }
      return {
        mode: writing ? 'writing' : 'thinking', icon: writing ? 'bars' : 'waves',
        text: writing ? 'Writing' : 'Thinking',
        meta: writing ? words + ' words · ' + spent : spent,
        detail: detail,
        action: stop,
      };
    }
    const pull = state.local && state.local.pull;
    if (pull && pull.status === 'pulling') {
      const pct = pull.total > 0 ? Math.min(99, Math.floor((pull.done * 100) / pull.total)) : 0;
      return {
        mode: 'local', icon: 'ring', ring: pct, ringText: '', text: 'Getting ' + pullLabel(pull.model), meta: pct + '%',
        detail: 'Downloading to this PC. You can keep chatting meanwhile.', meter: pct / 100,
        action: { label: 'Cancel download', kind: 'danger', run: cancelPull },
      };
    }
    const u = state.update;
    if (u && u.state === 'downloading') {
      const pct = u.total > 0 ? Math.min(99, Math.floor((u.done * 100) / u.total)) : 0;
      return {
        mode: 'download', icon: 'ring', ring: pct, ringText: '', text: 'Updating to ' + u.latest, meta: u.total > 0 ? pct + '%' : '',
        detail: 'Downloading the new version of Aether. It installs when you restart.', meter: u.total > 0 ? pct / 100 : null,
      };
    }
    if (!state.hasKey && !isLocalModel(selectedModel())) {
      return {
        mode: 'nokey', icon: 'chip', chip: 'warn', chipIcon: 'key', text: 'Add your Claude key', meta: 'Settings',
        detail: 'Aether needs your own Anthropic key to talk to Claude. It is stored encrypted on this PC. No key? Run a free local model instead.',
        action: { label: 'Add my key', run: () => openSettings('', 'claude') },
        second: { label: 'Set up local AI', run: () => openSettings('', 'local') },
      };
    }
    const off = localOffModel();
    if (off) return off;
    const todos = currentTodos();
    if (todos.length) {
      const line = JB.notchLine(todos);
      const model = todoFlash(line.text);
      model.detail = line.detail;
      return model;
    }
    const model = selectedModel();
    const local = isLocalModel(model);
    return {
      mode: 'idle', icon: 'dot', text: 'Ready', meta: local ? 'On this PC' : '',
      detail: (local ? 'Runs on this PC. Nothing you type leaves it.' : bot.name + ' is ready.') +
        '\nUsing ' + plainModel(model) + '.',
      second: { label: 'Open the to-do list', run: openTodo },
    };
  }

  function flashNotch(model, ms, open) {
    const n = state.notch;
    clearTimeout(n.flashTimer);
    n.flash = model;
    // The notch closes itself again only when a flash opened it. A newer flash (a calm "Done" after a list
    // update, or an error right after one) must not make it forget that, or it would stay open for good.
    n.flashOpen = n.flashOpen || (!!open && !n.open);
    if (open) n.open = true;
    renderNotch();
    n.flashTimer = setTimeout(() => {
      n.flash = null;
      if (n.flashOpen) n.open = false;
      n.flashOpen = false;
      renderNotch();
    }, ms);
  }

  function closeNotch() {
    const n = state.notch;
    n.open = false;
    n.flashOpen = false;
    renderNotch();
  }

  function buildNotchIcon(m) {
    const box = el('span', '');
    if (m.icon === 'bars') {
      box.className = 'bars';
      box.append(el('i'), el('i'), el('i'), el('i'));
    } else if (m.icon === 'waves') {
      box.className = 'waves';
      box.append(el('i'), el('i'), el('i'));
    } else if (m.icon === 'dot') {
      box.className = 'live';
      box.appendChild(el('i'));
    } else if (m.icon === 'ring') {
      const frag = document.createDocumentFragment();
      frag.append(el('span', 'ring'), el('span', 'ring-n'));
      return frag;
    } else {
      box.className = 'chip ' + (m.chip || 'acc');
      box.innerHTML = icon(m.chipIcon || 'check');
    }
    return box;
  }

  function renderNotch() {
    const n = state.notch;
    const m = notchModel();
    n.current = m;
    const root = $('#notch');
    root.dataset.mode = m.mode;
    root.parentElement.dataset.mode = m.mode; // the slot keeps room for the notch, so the title never runs under it
    root.dataset.open = n.open ? 'true' : 'false';
    $('#notch-bar').setAttribute('aria-expanded', n.open ? 'true' : 'false');
    $('#notch-body').inert = !n.open;

    const slot = $('#notch-icon');
    const sig = m.icon + ':' + (m.chip || '') + (m.chipIcon || '');
    if (slot.dataset.sig !== sig) {
      slot.dataset.sig = sig;
      slot.textContent = '';
      slot.appendChild(buildNotchIcon(m));
    }
    if (m.icon === 'ring') {
      slot.querySelector('.ring').style.setProperty('--p', String(m.ring || 0));
      slot.querySelector('.ring-n').textContent = m.ringText || '';
    }
    $('#notch-text').textContent = m.text || '';
    $('#notch-text').title = m.text || '';
    $('#notch-meta').textContent = m.meta || '';
    $('#notch-detail').textContent = m.detail || '';

    const meter = $('#notch-bar-wrap');
    meter.hidden = m.meter == null;
    if (m.meter != null) $('#notch-meter').style.width = Math.round(m.meter * 100) + '%';

    const list = $('#notch-todos');
    list.textContent = '';
    const items = m.todos || [];
    items.slice(0, 6).forEach((task) => {
      const li = el('li', task.done ? 'done' : JB.isWaiting(task) ? 'waiting' : '');
      const dot = el('span', 'tick-dot');
      dot.innerHTML = icon('check');
      li.append(dot, el('span', '', task.text));
      if (JB.isWaiting(task)) li.title = JB.WAITING_LABEL;
      list.appendChild(li);
    });
    if (items.length > 6) list.appendChild(el('li', 'more', '+' + (items.length - 6) + ' more'));

    const action = $('#notch-action');
    action.hidden = !m.action;
    if (m.action) {
      action.textContent = m.action.label;
      action.className = 'notch-btn' + (m.action.kind === 'danger' ? ' danger' : '');
    }
    const second = $('#notch-second');
    second.hidden = !m.second;
    if (m.second) second.textContent = m.second.label;
  }

  // ---- the to-do list of the open chat
  function currentTodos() {
    return (state.chat && state.chat.todos) || [];
  }

  const todoLocked = () => !!(state.busy && state.chat && state.busyChatId === state.chat.id);

  function newId() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function cleanTodoText(text) {
    const flat = String(text || '').replace(/\s+/g, ' ').trim();
    return Array.from(flat).slice(0, MAX_TODO_CHARS).join('');
  }

  function setTodoOpen(open) {
    if (open && state.projectOpen) setProjectOpen(false); // the two drawers share one place
    state.todoOpen = open;
    const panel = $('#todo-panel');
    panel.classList.toggle('open', open);
    panel.setAttribute('aria-hidden', open ? 'false' : 'true');
    panel.inert = !open;
    $('.main').classList.toggle('todo-open', open); // on a wide window the chat steps aside for the drawer
    $('#btn-todo').classList.toggle('on', open);
    $('#btn-todo').setAttribute('aria-expanded', open ? 'true' : 'false');
    // The cursor goes to the box of an empty list. The drawer is still sliding in then, and a focus that scrolls would
    // take the whole page with it, so it does not scroll.
    if (open && !currentTodos().length) setTimeout(() => $('#todo-input').focus({ preventScroll: true }), 80);
  }

  function openTodo() {
    closeNotch();
    setTodoOpen(true);
  }

  function renderTodos() {
    const list = currentTodos();
    const stats = todoStats(list);
    const locked = todoLocked();
    const badge = $('#todo-badge');
    badge.hidden = stats.left === 0;
    badge.textContent = String(stats.left);
    badge.classList.toggle('waiting', stats.waiting > 0 && stats.todo === 0); // all that is left waits for you
    $('#btn-todo').title = JB.buttonTitle(list);
    const panel = $('#todo-panel');
    panel.classList.toggle('locked', locked);
    panel.classList.toggle('all-done', stats.total > 0 && stats.done === stats.total);
    $('#todo-count').textContent = JB.countLine(list);
    $('#todo-bar').style.width = stats.pct + '%';
    $('#todo-empty').hidden = stats.total > 0;
    $('#todo-lock').hidden = !locked;
    $('#todo-input').disabled = locked;
    $('#todo-add').disabled = locked;
    $('#todo-clear-done').disabled = locked || stats.done === 0;
    $('#todo-clear-all').disabled = locked || stats.total === 0;
    renderNotch();
    if (state.todoEditing) return; // do not pull a row out from under the cursor
    const box = $('#todo-list');
    box.textContent = '';
    for (const task of list) box.appendChild(todoRow(task));
    paintFade(box);
  }

  function todoRow(task) {
    const waiting = JB.isWaiting(task);
    const row = el('li', 'todo-item' + (task.done ? ' done' : '') + (waiting ? ' waiting' : ''));
    row.dataset.id = task.id;
    const check = el('button', 'todo-check');
    check.type = 'button';
    check.setAttribute('role', 'checkbox');
    check.setAttribute('aria-checked', task.done ? 'true' : 'false');
    check.setAttribute('aria-label', task.text);
    check.innerHTML = icon('check');
    check.addEventListener('click', () => changeTodos((t) => (t.id === task.id ? JB.toggleDone(t) : t)));

    const text = el('span', 'todo-text', task.text);
    try {
      text.contentEditable = 'plaintext-only';
    } catch (err) {
      text.contentEditable = 'true';
    }
    text.spellcheck = false;
    text.setAttribute('role', 'textbox');
    text.setAttribute('aria-label', 'Task');
    text.addEventListener('focus', () => { state.todoEditing = true; });
    text.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        text.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        text.textContent = task.text;
        text.blur();
      }
    });
    text.addEventListener('blur', () => {
      state.todoEditing = false;
      const next = cleanTodoText(text.textContent);
      if (!next) changeTodos((t) => (t.id === task.id ? null : t));
      else if (next !== task.text) changeTodos((t) => (t.id === task.id ? Object.assign({}, t, { text: next }) : t));
      else renderTodos();
    });

    const del = el('button', 'todo-del');
    del.type = 'button';
    del.setAttribute('aria-label', 'Delete task: ' + task.text);
    del.title = 'Delete task';
    del.innerHTML = ICON_TRASH;
    del.addEventListener('click', () => changeTodos((t) => (t.id === task.id ? null : t)));
    row.append(check, text);
    if (waiting) {
      // The bot cannot go on with this task until you give it something: say so, and offer the one step that lets it go on.
      const note = el('span', 'todo-wait');
      note.innerHTML = icon('bang');
      note.append(JB.WAITING_LABEL);
      const free = el('button', 'todo-free', JB.UNBLOCK_LABEL);
      free.type = 'button';
      free.title = JB.UNBLOCK_TITLE;
      free.setAttribute('aria-label', JB.UNBLOCK_LABEL + ': ' + task.text);
      free.addEventListener('click', () => changeTodos((t) => (t.id === task.id ? JB.unblock(t) : t)));
      const bar = el('span', 'todo-waitrow');
      bar.append(note, free);
      row.append(bar);
    }
    row.append(del);
    return row;
  }

  // change(task) returns the task, a changed copy, or null to drop it.
  function changeTodos(change) {
    return saveTodos(currentTodos().map(change).filter(Boolean));
  }

  async function saveTodos(next) {
    if (todoLocked()) return;
    if (!state.chat) {
      try {
        await createChat();
      } catch (err) {
        toast(err.message);
        return;
      }
    }
    const chat = state.chat;
    const before = chat.todos || [];
    const seq = ++state.todoSeq;
    chat.todos = next;
    dropListFlash(); // the list is not what the last reply left, so the notch must not say it is
    renderTodos();
    try {
      const saved = await api('/api/chats/' + chat.id + '/todos', 'POST', { todos: JB.toPayload(next) });
      if (seq === state.todoSeq && state.chat && state.chat.id === chat.id) {
        chat.todos = saved.todos;
        renderTodos();
      }
    } catch (err) {
      if (seq === state.todoSeq && state.chat && state.chat.id === chat.id) {
        chat.todos = before;
        renderTodos();
      }
      toast(err.message);
    }
  }

  function addTodo(text) {
    const clean = cleanTodoText(text);
    if (!clean) return;
    const list = currentTodos();
    if (list.length >= MAX_TODOS) {
      toast('That is plenty of tasks. Finish or clear some first.');
      return;
    }
    saveTodos(list.concat([{ id: newId(), text: clean, done: false }]));
  }

  async function clearTodos(onlyDone) {
    const list = currentTodos();
    if (!onlyDone && list.length > 2) {
      const ok = await confirmBox('Remove all ' + list.length + ' tasks from this chat?', 'Clear all');
      if (!ok) return;
    }
    saveTodos(onlyDone ? list.filter((t) => !t.done) : []);
  }

  // ---- local AI on this PC (through Ollama)
  const gb = (n) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + ' GB';
  const FIT_TEXT = { great: 'Fits well', ok: 'Fits, close other apps', no: 'Too big for this PC' };

  async function loadLocal(quiet) {
    clearTimeout(state.localTimer);
    try {
      state.local = await api('/api/local');
    } catch (err) {
      if (!quiet) setNote('#local-msg', err.message, 'err');
      return;
    }
    fillModels();
    renderLocal();
    renderNotch();
    const pulling = state.local.pull && state.local.pull.status === 'pulling';
    if (!pulling) loadFallback(); // what a model on this PC could do for Claude's limit follows the models that are here
    if (pulling || (!$('#settings').hidden && state.tab === 'local')) {
      state.localTimer = setTimeout(() => loadLocal(true), pulling ? 900 : 4000);
    }
  }

  // ---- carrying on with a model on this PC when Claude's limit is reached (Settings, Local AI)
  async function loadFallback() {
    try {
      state.fallback = await api('/api/fallback');
    } catch (err) {
      return; // what the page last knew stays
    }
    renderFallback();
  }

  function renderFallback() {
    const box = $('#fallbackOn');
    if (!box || !state.fallback) return;
    box.checked = state.fallback.on === true;
    $('#fallbackNote').textContent = R.fallbackLine(state.fallback);
  }

  async function setFallback(on) {
    const box = $('#fallbackOn');
    box.disabled = true;
    try {
      state.fallback = await api('/api/fallback', 'POST', { on });
      renderFallback();
      setNote('#local-msg', '');
    } catch (err) {
      box.checked = !on;
      setNote('#local-msg', err.message, 'err');
    } finally {
      box.disabled = false;
    }
  }

  function localRow(m, pull, engineUp) {
    const pulling = pull && pull.status === 'pulling' && pull.model === m.id;
    const row = el('div', 'cat' + (m.installed ? ' installed' : ''));
    row.dataset.model = m.id;
    row.appendChild(el('div', 'cat-name', m.label));
    const act = el('div', 'cat-act');
    if (pulling) {
      const cancel = el('button', 'btn ghost small', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', cancelPull);
      act.appendChild(cancel);
    } else if (m.installed) {
      const use = el('button', 'btn small', 'Use in this chat');
      use.type = 'button';
      use.addEventListener('click', () => {
        setModel('local:' + m.id);
        setNote('#local-msg', m.label + ' is picked for this chat.', 'ok');
      });
      const remove = el('button', 'btn ghost danger small', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', () => removeModel(m));
      act.append(use, remove);
    } else {
      const get = el('button', 'btn small', 'Get');
      get.type = 'button';
      const busyPulling = pull && pull.status === 'pulling';
      get.disabled = !engineUp || busyPulling || m.fit === 'no';
      get.title = !engineUp ? 'Start Ollama first' : m.fit === 'no' ? 'This model needs more memory than this PC can spare' :
        busyPulling ? 'Wait for the other download to finish' : 'Download ' + m.label;
      get.addEventListener('click', () => pullModel(m.id));
      act.appendChild(get);
    }
    if (m.note) row.appendChild(el('div', 'cat-note', m.note));
    const tags = el('div', 'cat-tags');
    if (m.fit) tags.appendChild(el('span', 'fit ' + m.fit, FIT_TEXT[m.fit]));
    if (m.recommended) tags.appendChild(el('span', 'fit plain', 'Good first pick'));
    if (m.installed) tags.appendChild(el('span', 'fit great', 'Installed'));
    if (m.needGb) tags.appendChild(el('span', 'fit plain', 'uses about ' + gb(m.needGb) + ' of memory'));
    if (!m.installed && m.downloadGb) tags.appendChild(el('span', 'fit plain', gb(m.downloadGb) + ' download'));
    row.appendChild(tags);
    row.appendChild(act);
    if (pulling) {
      const pct = pull.total > 0 ? Math.min(99, Math.floor((pull.done * 100) / pull.total)) : 0;
      const bar = el('div', 'meter' + (pull.total > 0 ? '' : ' busy'));
      const fill = el('span');
      fill.style.width = pull.total > 0 ? pct + '%' : '';
      bar.appendChild(fill);
      row.appendChild(bar);
      row.appendChild(el('div', 'cat-status', (pull.message || 'Downloading') + (pull.total > 0 ? ' (' + pct + '%)' : '...')));
    } else if (pull && pull.model === m.id && pull.status === 'error') {
      row.appendChild(el('div', 'cat-status', pull.error || 'The download did not finish.'));
    }
    return row;
  }

  function renderLocal() {
    const info = state.local;
    if (!info) return;
    const engine = info.engine;
    const chip = $('#local-engine');
    chip.className = 'chip-state ' + (engine.state === 'running' ? 'on' : 'off');
    chip.textContent = engine.state === 'running' ? 'Ollama is running' : engine.state === 'stopped' ? 'Ollama is not running' : 'Ollama is not installed';
    const box = $('#local-box');
    box.hidden = engine.state === 'running';
    $('#local-get').hidden = engine.state !== 'missing';
    $('#local-start').hidden = engine.state !== 'stopped';
    $('#local-text').textContent = engine.state === 'missing'
      ? 'Local AI needs Ollama, a free app that runs AI models on your PC. Install it, then press Check again.'
      : 'Ollama is installed but not running. Start it to use local models.';

    const ram = info.ram;
    $('#local-ram').hidden = !ram || !ram.totalGb;
    if (ram && ram.totalGb) {
      $('#ram-title').textContent = 'This PC has ' + gb(ram.totalGb) + ' of memory';
      $('#ram-free').textContent = ram.freeGb ? gb(ram.freeGb) + ' free right now' : '';
      $('#ram-budget').style.width = Math.min(100, Math.round((ram.budgetGb * 100) / ram.totalGb)) + '%';
      $('#ram-text').textContent = 'The bar shows the memory a model may use. The rest stays free for Windows and your other apps, ' +
        'so the PC never crawls. Models above the bar are marked.';
    }

    const list = $('#local-list');
    list.textContent = '';
    for (const m of info.models) list.appendChild(localRow(m, info.pull, engine.state === 'running'));
    $('#local-extra').hidden = false;
    const loaded = info.loaded || [];
    $('#local-loaded').textContent = loaded.length
      ? 'In memory now: ' + loaded.map((x) => x.label).join(', ')
      : engine.state === 'running' ? 'Nothing is using memory right now.' : '';
    $('#local-free').disabled = engine.state !== 'running' || !loaded.length;
    $('#local-custom-get').disabled = engine.state !== 'running';
  }

  async function localCall(path, body) {
    try {
      state.local = await api(path, 'POST', body || {});
      fillModels();
      renderLocal();
      renderNotch();
      return true;
    } catch (err) {
      setNote('#local-msg', err.message, 'err');
      return false;
    }
  }

  async function pullModel(name) {
    setNote('#local-msg', '');
    if (await localCall('/api/local/pull', { model: name })) loadLocal(true);
  }

  function cancelPull() {
    localCall('/api/local/cancel').then(() => loadLocal(true));
  }

  async function removeModel(m) {
    const ok = await confirmBox('Remove ' + m.label + ' from this PC? You can download it again later.', 'Remove');
    if (!ok) return;
    if (await localCall('/api/local/remove', { model: m.id })) setNote('#local-msg', m.label + ' was removed.', 'ok');
  }

  async function startOllama() {
    setNote('#local-msg', 'Starting Ollama...');
    $('#local-start').disabled = true;
    const ok = await localCall('/api/local/start');
    $('#local-start').disabled = false;
    if (ok) setNote('#local-msg', '');
  }

  // The same, from the notch: the progress and the result show there and in a toast, not in Settings.
  async function startOllamaFromNotch() {
    if (state.startingOllama) return;
    state.startingOllama = true;
    renderNotch();
    const ok = await localCall('/api/local/start');
    state.startingOllama = false;
    renderNotch();
    toast(ok ? 'Ollama is running.' : $('#local-msg').textContent || 'Ollama could not be started.');
  }

  async function freeLocalMemory() {
    if (await localCall('/api/local/unload')) setNote('#local-msg', 'Memory was freed.', 'ok');
  }

  // ---- layout
  const wide = window.matchMedia('(min-width: 1101px)');

  function toggleSidebar() {
    const app = $('#app');
    if (wide.matches) {
      app.classList.toggle('side-closed');
    } else {
      app.classList.toggle('side-open');
    }
  }

  function closeSidebarOnNarrow() {
    if (!wide.matches) $('#app').classList.remove('side-open');
  }

  const anyModalOpen = () => !$('#settings').hidden || !$('#bot-editor').hidden || !$('#team-editor').hidden ||
    !$('#demo-viewer').hidden || !$('#palette').hidden || !$('#confirm').hidden || !$('#boot').hidden;

  function hasFiles(event) {
    return Array.from((event.dataTransfer && event.dataTransfer.types) || []).indexOf('Files') !== -1;
  }

  // ---- start-up
  // The header picker is for this chat. A bot's own model is set in its editor.
  async function setModel(value) {
    if (!state.chat) {
      state.draftModel = value;
      setChrome();
      toast('This new chat will use ' + modelLabel(value) + '.');
      return;
    }
    try {
      const updated = await api('/api/chats/' + state.chat.id + '/update', 'POST', { model: value });
      if (state.chat && state.chat.id === updated.id) state.chat.model = updated.model;
      setChrome();
      toast('This chat now uses ' + modelLabel(value) + '.');
    } catch (err) {
      toast(err.message);
      setChrome();
    }
  }

  function bindEvents() {
    $('#new-chat').addEventListener('click', startNewChat);
    $('#new-bot').addEventListener('click', () => openBotEditor(null));
    $('#new-team').addEventListener('click', () => openTeamEditor(null));
    $('#head-bot').addEventListener('click', editCurrent);
    $('#panel-edit').addEventListener('click', editCurrent);
    $('#search').addEventListener('input', renderChats);
    $('#btn-sidebar').addEventListener('click', toggleSidebar);
    $('#btn-settings').addEventListener('click', () => openSettings());

    // The search box: Ctrl+K from anywhere, or its button in the rail.
    listen('#btn-palette', 'click', () => openPalette(false));
    document.addEventListener('keydown', onPaletteShortcut);
    for (const type of ['keydown', 'keyup']) document.addEventListener(type, onEnterHeld, true);
    document.addEventListener('keydown', onButtonHeld, true); // Enter held on a button clicks it once, wherever the button is
    for (const type of ['click', 'dblclick']) document.addEventListener(type, onRowClickAfter, true);
    const finder = $('#palette-input');
    if (finder) {
      finder.maxLength = PAL.MAX_QUERY; // the box reads no more letters than this, so it takes no more
      finder.addEventListener('input', () => {
        palette.query = finder.value;
        paintPalette('');
      });
    }
    listen('#palette', 'keydown', onPaletteKey);
    listen('#palette', 'click', (event) => { if (event.target.id === 'palette') closePalette(); });
    listen('#palette-list', 'mousemove', onPaletteHover);
    listen('#palette-list', 'mousedown', (event) => event.preventDefault()); // a click on a row must not take the keyboard from the field
    listen('#palette-list', 'click', onPaletteClick);
    listen('#palette-back', 'click', () => showPaletteKeys(false));

    // Names of the bots and the teams, shown next to the rail. Both kinds of button carry the bot-btn class.
    const tipTarget = (event) => event.target.closest && event.target.closest('.bot-btn');
    for (const rail of [$('#bot-list'), $('#team-list')]) {
      rail.addEventListener('mouseover', (event) => { const t = tipTarget(event); if (t) showTip(t); });
      rail.addEventListener('mouseout', (event) => { if (tipTarget(event)) hideTip(); });
      rail.addEventListener('focusin', (event) => { const t = tipTarget(event); if (t) showTip(t); });
      rail.addEventListener('focusout', hideTip);
      rail.addEventListener('scroll', hideTip);
    }

    for (const tab of document.querySelectorAll('.tab')) tab.addEventListener('click', () => showTab(tab.dataset.tab));

    // The notch.
    $('#notch-bar').addEventListener('click', () => {
      const n = state.notch;
      n.open = !n.open;
      n.flashOpen = false;
      renderNotch();
    });
    // A button in the notch closes it first, so it is not left hanging open behind whatever the button opens.
    // A button marked `stay` keeps it open, because the answer shows right there.
    const notchButton = (which) => () => {
      const m = state.notch.current;
      const item = m && m[which];
      if (!item) return;
      if (!item.stay) closeNotch();
      item.run();
    };
    $('#notch-action').addEventListener('click', notchButton('action'));
    $('#notch-second').addEventListener('click', notchButton('second'));

    // The to-do list.
    $('#btn-todo').addEventListener('click', () => (state.todoOpen ? setTodoOpen(false) : openTodo())); // opening folds the notch away first
    $('#btn-project').addEventListener('click', () => setProjectOpen(!state.projectOpen));
    $('#project-close').addEventListener('click', () => setProjectOpen(false));
    $('#project-back').addEventListener('click', closeProjectFile);
    $('#project-copy').addEventListener('click', () => {
      if (state.projectView && !state.projectView.error && !state.projectView.loading) {
        copyText(state.projectView.text, $('#project-copy'));
      }
    });
    $('#project-download').addEventListener('click', downloadProjectFile);
    $('#project-settings').addEventListener('click', () => openSettings('', 'tools'));
    $('#todo-close').addEventListener('click', () => setTodoOpen(false));
    $('#todo-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const input = $('#todo-input');
      addTodo(input.value);
      input.value = '';
      input.focus();
    });
    $('#todo-clear-done').addEventListener('click', () => clearTodos(true));
    $('#todo-clear-all').addEventListener('click', () => clearTodos(false));

    // Local AI.
    $('#local-refresh').addEventListener('click', () => {
      setNote('#local-msg', 'Checking...');
      loadLocal().then(() => setNote('#local-msg', ''));
    });
    $('#local-start').addEventListener('click', startOllama);
    listen('#fallbackOn', 'change', (event) => setFallback(event.target.checked));
    $('#local-free').addEventListener('click', freeLocalMemory);
    $('#local-custom-get').addEventListener('click', () => {
      const name = $('#local-custom').value.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._\-\/]*(:[A-Za-z0-9._\-]+)?$/.test(name) || name.length > 80) {
        setNote('#local-msg', 'Type a model name like llama3.2:3b.', 'err');
        return;
      }
      $('#local-custom').value = '';
      pullModel(name);
    });
    $('#local-custom').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        $('#local-custom-get').click();
      }
    });
    $('#chat-title').addEventListener('dblclick', renameTitle);
    $('#model-select').addEventListener('change', (event) => setModel(event.target.value));

    const input = $('#input');
    input.addEventListener('input', autosize);
    input.addEventListener('input', scheduleDraft);
    input.addEventListener('input', () => syncSlashMenu(true));
    $('#workSlider').addEventListener('input', (event) => setWork(event.target.value));
    $('#btnThink').addEventListener('click', () => toggleResearch('think'));
    $('#btnSearch').addEventListener('click', () => toggleResearch('search'));
    $('#intro-key').addEventListener('click', () => openSettings('Add your API key to start chatting.', 'claude'));
    input.addEventListener('keydown', (event) => {
      if (state.slashOpen && slashKey(event)) return; // the "/" menu has the keys while it is up
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!state.busy && !event.repeat) send(); // a key held down sends once, and adds no new lines
      }
    });
    input.addEventListener('paste', (event) => {
      const files = Array.from((event.clipboardData && event.clipboardData.files) || []);
      if (files.length) {
        event.preventDefault();
        addFiles(files);
      }
    });

    $('#btn-send').addEventListener('click', () => {
      if (state.busy) {
        stopReply();
      } else {
        send();
      }
    });
    $('#btn-attach').addEventListener('click', () => $('#file-input').click());
    $('#file-input').addEventListener('change', (event) => {
      addFiles(event.target.files);
      event.target.value = '';
    });
    // Dropped files are attached wherever they land; the page never navigates to them.
    document.addEventListener('dragover', (event) => {
      if (hasFiles(event)) event.preventDefault();
    });
    document.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (!anyModalOpen() && !state.busy) addFiles(event.dataTransfer.files);
    });

    $('#thread').addEventListener('click', (event) => {
      const button = event.target.closest('.copy-code');
      if (!button) return;
      const code = button.closest('.codeblock').querySelector('code');
      copyText(code.textContent, button);
    });

    $('#key-save').addEventListener('click', saveKey);
    $('#key-test').addEventListener('click', testKey);
    $('#key-forget').addEventListener('click', forgetKey);
    $('#update-check').addEventListener('click', checkUpdates);
    $('#update-install').addEventListener('click', installUpdate);
    $('#update-pill').addEventListener('click', installUpdate);
    $('#update-auto').addEventListener('change', (event) => setAutoUpdates(event.target.checked));
    $('#settings').addEventListener('click', (event) => {
      if (event.target.id === 'settings' || event.target.closest('[data-close]')) closeSettings();
    });
    $('#key-input').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveKey();
      }
    });

    // The editor closes only on its buttons, so a stray click does not lose typed instructions.
    $('#bot-editor').addEventListener('click', (event) => {
      if (event.target.closest('[data-close]')) closeBotEditor();
    });
    $('#bot-name').addEventListener('input', updateEditorPreview);
    $('#bot-name').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveBot();
      }
    });
    $('#bot-instructions').addEventListener('input', updatePromptPanel);
    $('#bot-role').addEventListener('change', onRoleChange);
    $('#bot-starters').addEventListener('input', updateStarterNote);
    renderCompanions();
    renderDemoCards();
    $('#demo-close').addEventListener('click', closeDemo);
    $('#demo-make').addEventListener('click', makeFromDemo);
    $('#bot-export').addEventListener('click', exportBotFile);
    $('#bot-import').addEventListener('click', () => $('#bot-import-file').click());
    $('#bot-import-file').addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = ''; // the same file can be picked again later
      importBotFile(file);
    });
    $('#demo-viewer').addEventListener('click', (event) => {
      if (event.target.id === 'demo-viewer' || event.target.closest('[data-close]')) closeDemo();
    });
    $('#bot-companion-undo').addEventListener('click', undoCompanion);
    $('#bot-lightning').addEventListener('change', onLightningChange);
    $('#bot-restore').addEventListener('click', resetPrompt);
    $('#bot-save').addEventListener('click', saveBot);
    $('#bot-delete').addEventListener('click', deleteBot);

    // The team editor closes only on its buttons too, and its controls are wired here.
    $('#team-editor').addEventListener('click', (event) => {
      if (event.target.closest('[data-close]')) closeTeamEditor();
    });
    $('#team-name').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveTeam();
      }
    });
    $('#team-name').addEventListener('input', () => setNote('#team-msg', ''));
    $('#team-lead').addEventListener('change', onTeamLeadChange);
    $('#team-mates').addEventListener('change', onTeamMatesChange);
    $('#team-save').addEventListener('click', saveTeam);
    $('#team-delete').addEventListener('click', deleteTeam);

    // Bot tools, sound, and the Console and notes controls. The tool limits match the server's, so the form cannot
    // ask for more than the server allows.
    const command = $('#toolsTestCommand');
    if (command) command.maxLength = TOOL_COMMAND_CHARS;
    const limit = $('#toolsTestSeconds');
    if (limit) {
      limit.min = String(TOOL_SECONDS_MIN);
      limit.max = String(TOOL_SECONDS_MAX);
    }
    listen('#toolsSettings', 'input', onToolsEdit);
    listen('#toolsSettings', 'change', onToolsEdit);
    listen('#toolsSave', 'click', saveTools);
    listen('#consolePane', 'input', onAllBotsEdit);
    listen('#consolePane', 'change', onAllBotsEdit);
    listen('#allBotsFind', 'click', findAllBots);
    listen('#allBotsSave', 'click', saveAllBots);
    listen('#soundOn', 'change', onSoundSwitch);
    listen('#soundVolume', 'input', onSoundVolume);
    listen('#soundVolume', 'change', onSoundVolumeDone);
    listen('#voicePick', 'change', onVoicePick);
    listen('#voiceRate', 'input', onVoiceRate);
    listen('#voiceRate', 'change', restartSample);
    listen('#voiceAuto', 'change', onVoiceAuto);
    listen('#voiceTry', 'click', tryVoice);
    if (canRead() && window.speechSynthesis.addEventListener) {
      window.speechSynthesis.addEventListener('voiceschanged', loadVoicePane); // the list of voices arrives after the page opens
    }
    listen('#botConsoleOn', 'change', syncConsoleControls);
    listen('#botConsoleFind', 'click', findConsole);
    listen('#bot-forget', 'click', forgetNotes);
    listen('#bot-notes', 'click', onNoteClick);
    listen('#bot-memory', 'input', onMemoryInput);
    listen('#bot-memory', 'keydown', onMemoryKey);
    listen('#skill-list', 'click', onSkillListClick);
    listen('#skill-form', 'submit', saveSkill);
    listen('#skill-cancel', 'click', resetSkillForm);
    listen('#skill-text', 'input', paintSkillCounter);
    listen('#routine-list', 'click', onRoutineListClick);
    listen('#routine-form', 'submit', saveRoutine);
    listen('#routine-cancel', 'click', resetRoutineForm);
    listen('#routine-kind', 'change', () => { paintRoutineKind(); showRoutineProblem(''); });
    listen('#routine-name', 'input', () => showRoutineProblem(''));
    listen('#routine-prompt', 'input', () => { paintRoutinePrompt(); showRoutineProblem(''); });
    listen('#routine-bot', 'change', () => showRoutineProblem(''));
    listen('#routine-at', 'input', () => showRoutineProblem(''));
    listen('#routine-minutes', 'input', () => showRoutineProblem(''));
    listen('#skill-name', 'input', () => showSkillProblem(''));
    listen('#bot-skill-list', 'change', onBotSkillChange);
    listen('#btnSkills', 'click', toggleSkillPop);
    listen('#skill-pop-list', 'change', onChatSkillChange);
    document.addEventListener('click', closeSkillPopOnOutside);
    document.addEventListener('keydown', closeSkillPopOnOutside);
    listen('#bot-note-add-btn', 'click', addNote);
    listen('#boot-retry', 'click', retryBoot);

    // Escape closes the thing on top.
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return; // while an input method is composing, Escape is its own
      if (!$('#boot').hidden) return; // the start-up dialog has one way on: Try again
      if (palette.open) {
        closePalette();
      } else if (!$('#confirm').hidden) {
        $('#confirm-cancel').click();
      } else if (!$('#bot-editor').hidden) {
        closeBotEditor();
      } else if (!$('#team-editor').hidden) {
        closeTeamEditor();
      } else if (!$('#demo-viewer').hidden) {
        closeDemo();
      } else if (!$('#settings').hidden) {
        closeSettings();
      } else if (state.notch.open) {
        closeNotch();
      } else if (state.projectOpen) {
        if (state.projectView) closeProjectFile();
        else setProjectOpen(false);
      } else if (state.todoOpen) {
        setTodoOpen(false);
      } else {
        closeSidebarOnNarrow();
      }
    });
    document.addEventListener('pointerdown', (event) => {
      // A click anywhere else folds the notch back up.
      if (state.notch.open && !event.target.closest('#notch') && !event.target.closest('.modal')) closeNotch();
      // On a narrow window the chat list floats over the chat: a click elsewhere closes it.
      if (wide.matches || !$('#app').classList.contains('side-open')) return;
      if (event.target.closest('#sidebar, #btn-sidebar, #rail, .modal')) return;
      closeSidebarOnNarrow();
    });
  }

  // The drawers sit between the top bar and the text box, so neither is ever covered. Both change height (a bar that
  // wraps, a text box that grows with what is typed), so the page measures them and keeps the two numbers on .main,
  // where the stylesheet reads them as --bar-h and --composer-h.
  let layoutWatched = false;
  function watchLayout() {
    if (layoutWatched) return;
    layoutWatched = true;
    const main = $('.main');
    const bar = $('.topbar');
    const wrap = $('.composer-wrap');
    const rails = [$('#bot-list'), $('#team-list'), $('#todo-list')];
    const measure = () => {
      main.style.setProperty('--bar-h', (bar.offsetTop + bar.offsetHeight) + 'px');
      main.style.setProperty('--composer-h', (wrap.offsetHeight ? Math.max(0, main.clientHeight - wrap.offsetTop) : 0) + 'px');
      paintFades();
    };
    measure();
    rails.forEach((box) => box.addEventListener('scroll', () => paintFade(box), { passive: true }));
    if (typeof ResizeObserver === 'function') {
      const watcher = new ResizeObserver(measure);
      [main, bar, wrap, ...rails].forEach((node) => watcher.observe(node));
    } else {
      window.addEventListener('resize', measure);
    }
  }

  // A list that scrolls (the bots and the teams in the rail, the tasks in the to-do drawer) fades at the edge that has
  // more behind it, so it is plain that it can be scrolled. The fade itself is in the stylesheet, on [data-fade].
  function paintFade(box) {
    const room = box.scrollHeight - box.clientHeight;
    const above = room > 2 && box.scrollTop > 2;
    const below = room > 2 && box.scrollTop < room - 2;
    box.dataset.fade = above && below ? 'both' : above ? 'top' : below ? 'bottom' : 'none';
  }

  function paintFades() {
    for (const id of ['#bot-list', '#team-list', '#todo-list']) paintFade($(id));
  }

  // ---- start-up
  // The timers and key handlers start once, however many times start-up is tried.
  let started = false;
  function startOnce() {
    if (started) return;
    started = true;
    startRoutinePoll();
    radioArrows($('#bot-colors'));
    radioArrows($('#bot-icons'));
    radioArrows($('#bot-autonomy'));
    startNotices(); // notices become toasts; not waited for
  }

  // When the first look at Aether fails, the page says so and offers Try again, instead of a toast that fades and a
  // screen that never fills. (A chat that only does not open is not this: its own page says so, with its own Try again.)
  function showBoot(err) {
    updateKeyStatus();
    $('#boot-msg').textContent = err && err.message ? err.message : 'Something went wrong.';
    const retry = $('#boot-retry');
    retry.disabled = false;
    retry.textContent = 'Try again';
    $('#boot').hidden = false;
    retry.focus();
  }

  async function retryBoot() {
    const retry = $('#boot-retry');
    if (retry.disabled) return;
    retry.disabled = true;
    retry.textContent = 'Trying...';
    PREFS.hydrate(); // the engine's copy of the page's choices, if it was not here yet; not waited for
    await boot();
  }

  async function boot() {
    try {
      const info = await api('/api/state');
      state.hasKey = info.hasKey;
      state.keyError = info.keyError;
      state.models = info.models;
      state.colors = info.colors;
      state.icons = info.icons;
      state.roles = info.roles || [];
      state.autonomyLevels = info.autonomyLevels || [];
      state.defaultAutonomy = info.defaultAutonomy || 'balanced';
      state.bots = info.bots;
      state.teams = info.teams || [];
      state.skills = info.skills || [];
      state.routines = info.routines || [];
      resetRoutineForm();
      state.consoleDefault = AA.normalize(info.consoleDefault);
      $('#about').textContent = 'Aether ' + info.version;
      state.update = info.update;
      fillModels();
      renderUpdate();
      announceUpdate();
      clearTimeout(state.updateTimer);
      state.updateTimer = setTimeout(pollUpdate, 800);
      renderSwatches();
      renderIconGrid();
      renderRoles();
      renderAutonomy();
      updateKeyStatus();
      loadLocal(true); // not waited for: the models on this PC join the pickers when they arrive
      startOnce();
      await loadChatsOrSay();
      setChrome(); // the rail and the header are drawn before the last chat is opened, so a chat that does not open leaves them in place
      if (state.chats.length) {
        await openChat(state.chats[0].id);
      } else {
        showEmpty(LIGHTNING_ID);
      }
      $('#boot').hidden = true;
    } catch (err) {
      showBoot(err);
    }
  }

  async function init() {
    await loadPrefs();
    loadVoice();
    bindEvents();
    loadWork();
    loadResearch();
    watchLayout();
    await boot();
  }

  window.addEventListener('beforeunload', () => {
    if (state.controller) state.controller.abort();
  });
  window.addEventListener('pagehide', () => {
    flushDraft(); // a draft typed a moment ago is kept when the page closes...
    PREFS.flush(); // ...and sent to the engine at once, not 400 ms from now
    if (speech) speech.stop(); // and the voice does not go on after the page
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      // Out of sight may be the last the page gets (a window that is closed, a tab that is put away): send what waits.
      flushDraft();
      PREFS.flush();
      return;
    }
    // Back on screen: a look now. A look that is already on its way sets the next one when it ends.
    if (!noticeBusy) scheduleNotices(0);
  });

  // Ollama may have been installed or started outside Aether while this window was in the background.
  window.addEventListener('focus', () => {
    const info = state.local;
    if (info && info.engine && info.engine.state !== 'running' && isLocalModel(selectedModel())) loadLocal(true);
  });

  init();
})();
