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
    auth: 'Key problem', forbidden: 'Not allowed', model: 'Model not available', rate: 'Rate limit',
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
      ['Say hello', 'Hi! Tell me what you can help me with.', 'spark'],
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
  };
  const icon = (name) => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + ICON_PATHS[name] + '"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6.5 7l1 12h9l1-12"/></svg>';
  const ICON_EDIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3zM14 7.5l3 3"/></svg>';
  // The 15 icons a bot can wear, drawn on a 24 x 24 grid. i1 is the main ink, i2 a softer ink and i3 a light
  // detail; s1, s2 and s3 are the same three as lines. styles.css colours them (.avatar svg).
  // The order and names must match config::kBotIcons in src/config.h.
  const BOT_ICONS = {
    bolt:
      '<path class="i1" d="M13.4 1.8 4.4 13.5h6.2l-1.2 8.7 10.2-12.3h-6.4z"/>' +
      '<path class="i3" d="M12.5 5.2 8.3 11h3.2z"/>',
    spark:
      '<path class="i1" d="M11 2c.8 5.3 3.3 7.8 8.6 8.6-5.3.8-7.8 3.3-8.6 8.6-.8-5.3-3.3-7.8-8.6-8.6C7.7 9.8 10.2 7.3 11 2z"/>' +
      '<path class="i2" d="M19 14.8c.3 2.2 1.2 3.1 3.4 3.4-2.2.3-3.1 1.2-3.4 3.4-.3-2.2-1.2-3.1-3.4-3.4 2.2-.3 3.1-1.2 3.4-3.4z"/>' +
      '<circle class="i3" cx="11" cy="10.6" r="1.5"/>',
    robot:
      '<rect class="i1" x="4.2" y="7.4" width="15.6" height="12.4" rx="4.4"/>' +
      '<rect class="i2" x="1.8" y="11.6" width="2.8" height="4.8" rx="1.3"/>' +
      '<rect class="i2" x="19.4" y="11.6" width="2.8" height="4.8" rx="1.3"/>' +
      '<path class="s1" d="M12 7.6V4.8" stroke-width="1.8"/>' +
      '<circle class="i1" cx="12" cy="3.5" r="1.7"/>' +
      '<rect class="i3" x="6.4" y="10" width="11.2" height="6.6" rx="2.7"/>' +
      '<circle class="i1" cx="9.7" cy="13.3" r="1.35"/><circle class="i1" cx="14.3" cy="13.3" r="1.35"/>',
    book:
      '<path class="i1" d="M2.6 5.5C5.6 4.3 9.2 4.5 11.4 6.5v13.3C9.2 18 5.7 17.8 2.6 19z"/>' +
      '<path class="i1" d="M21.4 5.5c-3-1.2-6.6-1-8.8 1v13.3c2.2-1.8 5.7-2 8.8-.8z"/>' +
      '<path class="s3" d="M5 8.4c1.8-.5 3.6-.3 4.9.6M5 11.7c1.8-.5 3.6-.3 4.9.6M14.1 9c1.3-.9 3.1-1.1 4.9-.6M14.1 12.3c1.3-.9 3.1-1.1 4.9-.6" stroke-width="1.4"/>' +
      '<path class="i2" d="M2.6 19c3.1-1.2 6.6-1 8.8.8l.6.9.6-.9c2.2-1.8 5.7-2 8.8-.8v1.6c-3.1-1.2-6.6-1-8.8.8l-.6.8-.6-.8c-2.2-1.8-5.7-2-8.8-.8z"/>',
    pencil:
      '<g transform="rotate(45 12 12)">' +
      '<rect class="i2" x="9.5" y="1.6" width="5" height="4" rx="1.6"/>' +
      '<rect class="i3" x="9.5" y="5.9" width="5" height="1.8"/>' +
      '<rect class="i1" x="9.5" y="7.9" width="5" height="9"/>' +
      '<rect class="i2" x="12.6" y="7.9" width="1.9" height="9"/>' +
      '<path class="i2" d="M9.5 17.1h5L12 22.4z"/>' +
      '<path class="i1" d="M11 20.2h2L12 22.4z"/>' +
      '</g>',
    code:
      '<path class="s1" d="M8.3 7.3 3.7 12l4.6 4.7" stroke-width="2.5"/>' +
      '<path class="s1" d="M15.7 7.3 20.3 12l-4.6 4.7" stroke-width="2.5"/>' +
      '<path class="s2" d="M13.7 4.8 10.3 19.2" stroke-width="2.5"/>',
    rocket:
      '<path class="i2" d="M6.9 11.8 3.2 16.3v3.7l3.7-2.4zM17.1 11.8l3.7 4.5V20l-3.7-2.4z"/>' +
      '<path class="i1" d="M12 1.5c3.8 2.7 5.5 6.2 5.5 10.7v4.4h-11v-4.4C6.5 7.7 8.2 4.2 12 1.5z"/>' +
      '<circle class="i3" cx="12" cy="9.2" r="2.3"/>' +
      '<rect class="i2" x="6.5" y="14.4" width="11" height="2.2"/>' +
      '<path class="i3" d="M9.2 17.9h5.6L12 22.8z"/>',
    bulb:
      '<path class="i1" d="M12 2.1a6.7 6.7 0 0 0-4 12c.7.5 1.1 1.3 1.1 2.1v.7h5.8v-.7c0-.8.4-1.6 1.1-2.1a6.7 6.7 0 0 0-4-12z"/>' +
      '<rect class="i2" x="9" y="18.1" width="6" height="2.1" rx="1"/>' +
      '<rect class="i2" x="10" y="20.6" width="4" height="1.5" rx=".75"/>' +
      '<path class="i3" d="M12 5.4c.5 2.5 1.6 3.6 4.1 4.1-2.5.5-3.6 1.6-4.1 4.1-.5-2.5-1.6-3.6-4.1-4.1 2.5-.5 3.6-1.6 4.1-4.1z"/>',
    flask:
      '<rect class="i2" x="8.2" y="1.8" width="7.6" height="2.1" rx="1.05"/>' +
      '<path class="i1" d="M9.7 3.9h4.6v4.8l5 8.4c.9 1.6-.2 3.6-2 3.6H6.7c-1.8 0-2.9-2-2-3.6l5-8.4z"/>' +
      '<path class="i3" d="M7.9 15.3h8.2l2.1 3.5c.2.4-.1.9-.5.9H6.3c-.4 0-.7-.5-.5-.9z"/>' +
      '<circle class="i1" cx="10.6" cy="17.5" r=".95"/><circle class="i1" cx="13.6" cy="16.9" r=".7"/>',
    maths:
      '<path class="s1" d="M4.2 7.2h15.6" stroke-width="2.5"/>' +
      '<path class="s1" d="M9.2 7.4c-.1 4-.5 8-1.6 11.3" stroke-width="2.5"/>' +
      '<path class="s2" d="M14.9 7.4v8.2c0 2 1.1 3.1 3 3.1" stroke-width="2.5"/>',
    music:
      '<path class="i1" d="M8.2 5.4 19 3.2v3.9L8.2 9.3z"/>' +
      '<path class="s1" d="M8.4 7.5v10M18.9 5.3v9.8" stroke-width="1.9" stroke-linecap="butt"/>' +
      '<ellipse class="i1" cx="6" cy="18" rx="3.1" ry="2.5" transform="rotate(-20 6 18)"/>' +
      '<ellipse class="i1" cx="16.5" cy="15.9" rx="3.1" ry="2.5" transform="rotate(-20 16.5 15.9)"/>',
    palette:
      '<path class="i1" d="M12 2.5C6.7 2.5 2.7 6.3 2.7 11.2c0 4.6 3.7 7.9 8 7.9 1.3 0 2.2-.7 2.2-1.8 0-.9-.5-1.3-.5-2.2 0-1.1.9-1.8 2-1.8h2.5c2.4 0 4.4-1.5 4.4-4.4C21.3 5.9 17.3 2.5 12 2.5z"/>' +
      '<circle class="i3" cx="7.5" cy="10.1" r="1.55"/><circle class="i3" cx="11" cy="6.6" r="1.55"/>' +
      '<circle class="i3" cx="15.6" cy="7.4" r="1.55"/><circle class="i3" cx="18.1" cy="11.4" r="1.4"/>' +
      '<circle class="s3" cx="8.6" cy="15" r="1.5" stroke-width="1.3"/>',
    game:
      '<path class="i1" d="M7.4 6.6h9.2c2.8 0 4.3 1.5 5.1 4.7l.8 3.7c.5 2.4-.9 4.4-3.1 4.4-1.3 0-2.3-.6-3.1-1.7l-1-1.3H8.7l-1 1.3c-.8 1.1-1.8 1.7-3.1 1.7-2.2 0-3.6-2-3.1-4.4l.8-3.7c.8-3.2 2.3-4.7 5.1-4.7z"/>' +
      '<path class="i3" d="M5.2 11.4h5.2V13H5.2z"/><path class="i3" d="M7 9.6h1.6v5.2H7z"/>' +
      '<circle class="i3" cx="16" cy="11.2" r="1.25"/><circle class="i3" cx="18.6" cy="13.7" r="1.25"/>',
    globe:
      '<circle class="i1" cx="12" cy="12" r="9.4"/>' +
      '<ellipse class="s3" cx="12" cy="12" rx="4.1" ry="9.4" stroke-width="1.3"/>' +
      '<path class="s3" d="M2.8 12h18.4M3.9 7.4h16.2M3.9 16.6h16.2" stroke-width="1.3"/>',
    paw:
      '<path class="i1" d="M12 11.5c-3.2 0-6 3.1-6 5.8 0 2 1.6 2.9 3.2 2.9 1 0 1.8-.5 2.8-.5s1.8.5 2.8.5c1.6 0 3.2-.9 3.2-2.9 0-2.7-2.8-5.8-6-5.8z"/>' +
      '<ellipse class="i1" cx="5.1" cy="10.3" rx="1.9" ry="2.5" transform="rotate(-18 5.1 10.3)"/>' +
      '<ellipse class="i1" cx="9.2" cy="6" rx="2" ry="2.8" transform="rotate(-6 9.2 6)"/>' +
      '<ellipse class="i1" cx="14.8" cy="6" rx="2" ry="2.8" transform="rotate(6 14.8 6)"/>' +
      '<ellipse class="i1" cx="18.9" cy="10.3" rx="1.9" ry="2.5" transform="rotate(18 18.9 10.3)"/>' +
      '<ellipse class="i3" cx="10.3" cy="15.4" rx="1.5" ry="1" transform="rotate(-30 10.3 15.4)"/>'
  };
  const BOT_ICON_NAMES = {
    bolt: 'Bolt', spark: 'Spark', robot: 'Robot', book: 'Book', pencil: 'Pencil', code: 'Code', rocket: 'Rocket',
    bulb: 'Idea', flask: 'Science', maths: 'Maths', music: 'Music', palette: 'Art', game: 'Games', globe: 'World',
    paw: 'Animals',
  };
  // A bot saved by an older Aether has no icon: it gets the one its kind always had.
  const iconOf = (bot) => (BOT_ICONS[bot.icon] ? bot.icon
    : bot.builtin === 'lightning' ? 'bolt' : bot.builtin === 'claude' ? 'spark' : 'robot');
  const MAX_TODOS = 40;
  const MAX_TODO_CHARS = 160;

  const state = {
    hasKey: false,
    keyError: null,
    models: [],
    colors: [],
    icons: [],
    bots: [],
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
    toastTimer: 0,
    editing: null, // the bot editor: {id, color, icon}; id null for a new bot
    update: null, // what /api/update last said
    updateTimer: 0,
    openedAt: Date.now(), // when this page opened: the automatic update check runs a few seconds later
    announced: '', // the update version the page has already told the user about
    todoOpen: false,
    local: null, // what /api/local last said
    localTimer: 0,
    startingOllama: false, // "Start Ollama" was pressed in the notch and has not finished
    notch: { open: false, flash: null, flashOpen: false, flashTimer: 0, tick: 0, startedAt: 0, current: null },
    tab: 'claude',
    turn: null, // the reply being written
    busyChatId: null,
    todoSeq: 0,
    todoEditing: false,
  };

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  // ---- server calls
  async function api(path, method, body) {
    const init = { method: method || 'GET', headers: { 'X-Aether-Token': TOKEN } };
    if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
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
  function toast(message) {
    const node = $('#toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { node.hidden = true; }, 3200);
  }

  function setNote(sel, message, kind) {
    const node = $(sel);
    node.textContent = message || '';
    node.className = 'note' + (kind ? ' ' + kind : '');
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

  function currentBot() {
    return botById(state.chat ? state.chat.botId : state.botId);
  }

  // A chat whose bot is gone is shown under Lightning.
  function chatBotId(chat) {
    return state.bots.some((b) => b.id === chat.botId) ? chat.botId : LIGHTNING_ID;
  }

  // A glossy sphere in the bot's colour with its icon on it.
  function avatar(bot, extra) {
    const node = el('span', 'avatar c-' + (bot.color || 'aqua') + (extra ? ' ' + extra : ''));
    node.setAttribute('aria-hidden', 'true');
    node.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + BOT_ICONS[iconOf(bot)] + '</svg>';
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

  function copyText(text, button) {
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

  // ---- the rail: one round button per bot, and the list of that bot's chats
  function renderBots() {
    const list = $('#bot-list');
    const active = currentBot().id;
    hideTip();
    list.textContent = '';
    for (const bot of state.bots) {
      const working = state.busy && state.busyBotId === bot.id;
      const button = el('button', 'bot-btn' + (bot.id === active ? ' active' : '') + (working ? ' working' : ''));
      button.type = 'button';
      button.dataset.id = bot.id;
      button.dataset.name = working ? bot.name + ' is answering' : bot.name;
      button.setAttribute('aria-label', bot.name + (working ? ' (answering)' : ''));
      button.setAttribute('aria-pressed', bot.id === active ? 'true' : 'false');
      button.appendChild(avatar(bot));
      button.addEventListener('click', () => selectBot(bot.id));
      list.appendChild(button);
    }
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
    const rows = state.chats.filter((c) => chatBotId(c) === bot.id &&
      (!query || String(c.title || '').toLowerCase().indexOf(query) !== -1));
    list.textContent = '';
    if (!rows.length) {
      list.appendChild(el('div', 'chat-empty', query ? 'No chats match.' : 'No chats with ' + bot.name + ' yet.'));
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

  async function loadChats() {
    const data = await api('/api/chats');
    state.chats = data.chats;
    renderChats();
  }

  // Everything around the thread: header, empty state and sidebar highlight.
  function selectedModel() {
    return state.chat ? state.chat.model : state.draftModel || currentBot().model;
  }

  function setChrome() {
    const chat = state.chat;
    const bot = currentBot();
    document.body.className = 'theme-' + (bot.color || 'aqua');
    $('#chat-title').textContent = chat ? chat.title : bot.name;
    $('#chat-title').title = chat ? 'Double-click to rename' : '';
    $('#head-sub').textContent = (chat ? bot.name : 'New chat') + ' · ' + shortModel(selectedModel());
    $('#head-bot').replaceChildren(avatar(bot));
    $('#panel-avatar').replaceChildren(avatar(bot));
    $('#panel-name').textContent = bot.name;
    $('#panel-sub').textContent = shortModel(bot.model);
    setSelectValue($('#model-select'), selectedModel());
    $('#input').placeholder = 'Message ' + bot.name;
    $('#hero-avatar').replaceChildren(avatar(bot, 'big'));
    let title = 'What should ' + bot.name + ' help with?';
    if (bot.builtin === 'lightning') title = 'What should we build?';
    if (bot.builtin === 'claude') title = 'What can I help with?';
    $('#hero-title').textContent = title;
    $('#hero-sub').textContent = isLocalModel(selectedModel())
      ? 'Chatting on this PC with ' + plainModel(selectedModel()) + '. Nothing leaves it.'
      : 'Chat with ' + bot.name + ' using your own Claude API key.';
    renderSuggestions(bot);
    renderBots();
    renderChats();
    renderTodos();
    renderNotch();
  }

  function renderSuggestions(bot) {
    const box = $('#suggest');
    box.textContent = '';
    for (const pair of SUGGESTIONS[bot.builtin] || SUGGESTIONS.other) {
      const button = el('button', 'sug');
      button.type = 'button';
      const chip = el('span', 'sug-icon');
      chip.innerHTML = icon(pair[2] || 'spark');
      button.appendChild(chip);
      button.appendChild(el('strong', '', pair[0]));
      button.appendChild(document.createTextNode(pair[1]));
      button.addEventListener('click', () => {
        const input = $('#input');
        input.value = pair[1];
        autosize();
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
      box.appendChild(button);
    }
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
    if (message.stopped) foot.appendChild(el('span', 'tag stopped', 'Stopped'));
    if (message.usage && message.usage.output != null) {
      foot.appendChild(el('span', 'tag', message.usage.output + ' output tokens'));
    }
    if (message.text) {
      const copy = el('button', 'act', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', () => copyText(message.text, copy));
      foot.appendChild(copy);
    }
    if (isLast) {
      const again = el('button', 'act', 'Regenerate');
      again.type = 'button';
      again.disabled = state.busy;
      again.addEventListener('click', regenerate);
      foot.appendChild(again);
    }
    return foot;
  }

  function errorNode(kind, message) {
    const box = el('div', 'error-box');
    box.setAttribute('role', 'alert');
    box.appendChild(el('div', 'err-kind', ERROR_TITLES[kind] || 'Error'));
    box.appendChild(el('div', '', message || 'Something went wrong.'));
    return box;
  }

  // Why a reply may look short or empty.
  function replyNote(message) {
    const reason = message.usage && message.usage.stopReason;
    const who = state.chat && isLocalModel(state.chat.model) ? 'The model' : 'Claude';
    if (reason === 'max_tokens') return 'Cut off at the reply length limit. Send "continue" for the rest.';
    if (reason === 'refusal') return who + ' declined to answer this.';
    if (!message.text && !message.error && !message.todosChanged) {
      return message.stopped ? 'Stopped before any text arrived.' : who + ' sent no text.';
    }
    return '';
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

  function messageNode(message, isLast, bot) {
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
      if (message.text) wrap.appendChild(el('div', 'bubble', message.text));
      return wrap;
    }
    const wrap = el('div', 'msg assistant');
    const reply = el('div', 'reply');
    reply.appendChild(avatar(bot, 'mark'));
    const body = el('div', 'reply-body');
    if (message.text) {
      const md = el('div', 'md');
      md.innerHTML = L.renderMarkdown(message.text);
      body.appendChild(md);
    }
    if (message.error) body.appendChild(errorNode(message.errorKind, message.error));
    const note = replyNote(message);
    if (note) body.appendChild(el('div', 'reply-note', note));
    if (message.todosChanged && !message.error) body.appendChild(todoLine(message));
    body.appendChild(footNode(message, isLast));
    reply.appendChild(body);
    wrap.appendChild(reply);
    return wrap;
  }

  // keepPosition: a refresh of the open chat must not throw the reader back to the bottom.
  function renderThread(keepPosition) {
    const thread = $('#thread');
    const wasNear = thread.hidden || nearBottom();
    const top = thread.scrollTop;
    const messages = state.chat ? state.chat.messages : [];
    const empty = messages.length === 0;
    $('#empty').hidden = !empty;
    thread.hidden = empty;
    thread.textContent = '';
    if (empty) return;
    const bot = currentBot();
    const inner = el('div', 'thread-inner');
    let lastAssistant = -1;
    messages.forEach((m, index) => { if (m.role === 'assistant') lastAssistant = index; });
    messages.forEach((m, index) => inner.appendChild(messageNode(m, index === lastAssistant, bot)));
    thread.appendChild(inner);
    if (keepPosition && !wasNear) thread.scrollTop = top;
    else keepScrolled(true);
  }

  // ---- opening, creating and deleting
  function refuseWhileBusy() {
    if (state.busy) toast('Wait for the reply to finish, or press Stop first.');
    return state.busy;
  }

  async function openChat(id) {
    if (refuseWhileBusy()) return;
    try {
      const chat = await api('/api/chats/' + id);
      state.chat = chat;
      state.chatId = id;
      state.draftModel = '';
      state.botId = chatBotId(chat);
      clearPending();
      setChrome();
      renderThread(false);
      closeSidebarOnNarrow();
      $('#input').focus();
    } catch (err) {
      toast(err.message);
      await loadChats().catch(() => {});
    }
  }

  function showEmpty(botId) {
    state.chat = null;
    state.chatId = null;
    state.botId = botId;
    state.draftModel = '';
    clearPending();
    setChrome();
    renderThread(false);
  }

  async function selectBot(id) {
    if (id === currentBot().id) {
      closeSidebarOnNarrow();
      return;
    }
    if (refuseWhileBusy()) return;
    const newest = state.chats.find((c) => chatBotId(c) === id);
    if (newest) {
      await openChat(newest.id);
    } else {
      showEmpty(id);
      closeSidebarOnNarrow();
      $('#input').focus();
    }
  }

  // "New chat" is a clean page. The chat is saved with its first message, so empty
  // chats never pile up.
  function startNewChat() {
    if (refuseWhileBusy()) return;
    if (state.chat) showEmpty(currentBot().id);
    closeSidebarOnNarrow();
    $('#input').focus();
  }

  async function createChat() {
    const bot = currentBot();
    const body = { botId: bot.id };
    if (state.draftModel) body.model = state.draftModel;
    const chat = await api('/api/chats', 'POST', body);
    state.chat = chat;
    state.chatId = chat.id;
    state.botId = bot.id;
    state.draftModel = '';
    await loadChats();
    setChrome();
  }

  async function deleteChat(chat) {
    const ok = await confirmBox('Delete "' + (chat.title || 'New chat') + '"? Its messages and images are removed from this PC.', 'Delete');
    if (!ok) return;
    try {
      await api('/api/chats/' + chat.id + '/delete', 'POST', {});
      if (state.chatId === chat.id) showEmpty(chatBotId(chat));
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
    renderThread(false);
    const inner = document.querySelector('#thread .thread-inner') || el('div', 'thread-inner');
    if (!inner.parentNode) $('#thread').appendChild(inner);
    const last = inner.lastElementChild;
    if (justSent && last && last.classList.contains('user')) last.classList.add('fresh');
    const node = pendingNode(currentBot());
    inner.appendChild(node.wrap);
    $('#thread').hidden = false;
    $('#empty').hidden = true;
    keepScrolled(true);
    return { chatId: state.chat.id, botId: currentBot().id, wrap: node.wrap, body: node.body, md: null, text: '', frame: 0, done: false };
  }

  function renderLive(turn) {
    turn.frame = 0;
    if (!turn.md) {
      turn.body.textContent = '';
      turn.md = el('div', 'md streaming');
      turn.body.appendChild(turn.md);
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
    if (turn.text) {
      renderLive(turn);
      turn.md.classList.remove('streaming');
    } else {
      turn.body.textContent = '';
    }
    turn.body.appendChild(errorNode(kind, message));
    keepScrolled(false);
  }

  function onEvent(turn, event) {
    if (turn.done) return;
    if (event.t === 'start') {
      turn.assistantId = event.assistantId;
    } else if (event.t === 'delta') {
      turn.text += event.text;
      scheduleRender(turn);
    } else if (event.t === 'todos') {
      turn.todos = event.todos;
      if (state.chat && state.chat.id === turn.chatId) {
        state.chat.todos = event.todos;
        renderTodos();
      }
    } else if (event.t === 'done' || event.t === 'stopped') {
      turn.done = true;
      turn.outcome = event;
    } else if (event.t === 'error') {
      turn.done = true;
      turn.outcome = event;
      showTurnError(turn, event.kind, event.message);
    }
  }

  function setBusy(busy, botId, chatId) {
    state.busy = busy;
    state.busyBotId = busy ? botId : null;
    state.busyChatId = busy ? chatId : null;
    const button = $('#btn-send');
    button.classList.toggle('stop', busy);
    button.setAttribute('aria-label', busy ? 'Stop' : 'Send message');
    button.title = busy ? 'Stop' : 'Send';
    $('#btn-attach').disabled = busy;
    clearInterval(state.notch.tick);
    if (busy) {
      dropAnswerFlash(); // "Done" for the last reply must not hang on while the next one is being written
      state.notch.startedAt = Date.now();
      state.notch.tick = setInterval(renderNotch, 1000);
    }
    renderBots();
    renderTodos();
    renderNotch();
  }

  // What the notch says once a reply is over. These flashes belong to that reply: the next one starts afresh.
  function flashOutcome(turn) {
    const out = turn.outcome;
    if (!out) return;
    const flash = (model, ms, open) => flashNotch(Object.assign(model, { answer: true }), ms, open);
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

  async function runTurn(turn, payload) {
    setBusy(true, turn.botId, turn.chatId);
    state.turn = turn;
    state.controller = new AbortController();
    let started = false;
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
        throw error;
      }
      started = true;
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
        if (payload.restore) payload.restore();
        if (err.code === 'no_key') {
          openSettings('Add your API key to start chatting.', 'claude');
        } else if (err.code === 'local_off' || err.code === 'local_missing') {
          openSettings('', 'local');
          setNote('#local-msg', err.message, 'err');
        } else {
          toast(err.message);
        }
      } else if (!turn.done) {
        onEvent(turn, { t: 'error', kind: 'network', message: 'Lost the connection to Aether: ' + err.message });
      }
    } finally {
      if (turn.frame) cancelAnimationFrame(turn.frame);
      turn.frame = 0;
      if (turn.md && turn.text) renderLive(turn);
      state.controller = null;
      state.turn = null;
      setBusy(false);
      await refreshChat(turn.chatId);
      flashOutcome(turn);
    }
  }

  async function send() {
    if (state.busy) return;
    const input = $('#input');
    const text = input.value.trim();
    if (state.pending.some((p) => p.uploading)) {
      toast('Wait for the image to finish uploading.');
      return;
    }
    const attachments = state.pending.filter((p) => p.id);
    if (!text && !attachments.length) return;
    if (!state.hasKey && !isLocalModel(selectedModel())) {
      openSettings('Add your API key to start chatting.', 'claude');
      return;
    }
    if (attachments.length && isLocalModel(selectedModel())) {
      toast('Local models cannot see pictures yet. Pick a Claude model, or remove the picture.');
      return;
    }
    const snapshot = state.pending.slice();
    try {
      if (!state.chat) await createChat();
    } catch (err) {
      toast(err.message);
      return;
    }
    if (!state.chat) return;
    const sentText = input.value;
    input.value = '';
    autosize();
    clearPending();
    const sentAtts = attachments.map((a) => ({ id: a.id, name: a.name, mediaType: a.mediaType }));
    state.chat.messages.push({ id: 'local', role: 'user', text, attachments: sentAtts });
    const turn = startTurnUI(true);
    const restore = () => {
      input.value = sentText;
      autosize();
      state.pending = snapshot;
      renderChips();
    };
    await runTurn(turn, { body: { text, attachments: sentAtts }, restore });
  }

  async function regenerate() {
    if (state.busy || !state.chat) return;
    const messages = state.chat.messages;
    if (!messages.length || messages[messages.length - 1].role !== 'assistant') return;
    if (!state.hasKey && !isLocalModel(selectedModel())) {
      openSettings('Add your API key to start chatting.', 'claude');
      return;
    }
    messages.pop();
    const turn = startTurnUI(false);
    await runTurn(turn, { body: { regenerate: true }, restore: null });
  }

  async function stopReply() {
    if (!state.chat) return;
    try {
      await api('/api/chats/' + state.chat.id + '/stop', 'POST', {});
    } catch (err) {
      toast(err.message);
    }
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
      $('#pane-' + tab.dataset.tab).hidden = !on;
    }
    if (name === 'local') loadLocal();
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
    setTimeout(() => {
      if (state.tab === 'claude' && !$('#settings').hidden) $('#key-input').focus();
    }, 30);
  }

  function closeSettings() {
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
  const normalized = (text) => String(text || '').replace(/\r\n?/g, '\n').trim();

  function editorBot() {
    const editing = state.editing;
    const saved = editing.id ? botById(editing.id) : { builtin: '' };
    return { builtin: saved.builtin, color: editing.color, icon: editing.icon, name: $('#bot-name').value };
  }

  function updateEditorPreview() {
    $('#bot-preview').replaceChildren(avatar(editorBot(), 'big'));
    const saved = state.editing.id ? botById(state.editing.id) : null;
    $('#bot-restore').hidden = !(saved && saved.builtin === 'lightning' &&
      normalized($('#bot-instructions').value) !== normalized(saved.defaultInstructions));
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

  function openBotEditor(bot) {
    const used = state.bots.length;
    state.editing = {
      id: bot ? bot.id : null,
      color: bot ? bot.color : state.colors[used % state.colors.length],
      icon: bot ? iconOf(bot) : state.icons[used % state.icons.length], // new bots start where the server would put them
    };
    $('#bot-title').textContent = bot ? 'Edit ' + bot.name : 'New bot';
    $('#bot-name').value = bot ? bot.name : '';
    setSelectValue($('#bot-model'), bot ? bot.model : currentBot().model);
    $('#bot-instructions').value = bot
      ? (bot.instructions == null ? bot.defaultInstructions : bot.instructions)
      : '';
    $('#bot-delete').hidden = !bot || bot.id === LIGHTNING_ID;
    $('#bot-save').textContent = bot ? 'Save' : 'Create bot';
    setNote('#bot-msg', '');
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

  async function saveBot() {
    const editing = state.editing;
    const saved = editing.id ? botById(editing.id) : null;
    const instructions = $('#bot-instructions').value;
    const body = {
      name: $('#bot-name').value,
      color: editing.color,
      icon: editing.icon,
      model: $('#bot-model').value,
      instructions: instructions,
    };
    // Unchanged built-in text is kept as "built-in", so it stays current.
    if (saved && saved.builtin === 'lightning' && normalized(instructions) === normalized(saved.defaultInstructions)) {
      body.instructions = null;
    }
    if (!body.name.trim()) {
      setNote('#bot-msg', 'Give the bot a name.', 'err');
      $('#bot-name').focus();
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
        const created = await api('/api/bots', 'POST', body);
        state.bots.push(created);
        closeBotEditor();
        if (!state.busy) showEmpty(created.id);
        else renderBots();
        toast(created.name + ' is ready.');
      }
    } catch (err) {
      setNote('#bot-msg', err.message, 'err');
    } finally {
      $('#bot-save').disabled = false;
    }
  }

  async function deleteBot() {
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
    closeBotEditor();
    if (showing) showEmpty(LIGHTNING_ID);
    await loadChats().catch(() => {});
    if (showing) {
      const newest = state.chats.find((c) => chatBotId(c) === LIGHTNING_ID);
      if (newest) await openChat(newest.id);
    }
    renderBots();
    toast('Deleted ' + bot.name + '.');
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

  function todoStats(list) {
    const done = list.filter((t) => t.done).length;
    return { done: done, total: list.length, pct: list.length ? Math.round((done * 100) / list.length) : 0 };
  }

  function todoFlash(heading) {
    const list = currentTodos();
    const stats = todoStats(list);
    return {
      mode: 'todo', icon: 'ring', ring: stats.pct, ringText: String(stats.done), text: heading,
      meta: stats.done + '/' + stats.total, meter: stats.total ? stats.done / stats.total : 0, todos: list,
      second: { label: 'Open the to-do list', run: openTodo },
    };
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
    if (state.busy) {
      const words = state.turn ? countWords(state.turn.text) : 0;
      const spent = clock(Date.now() - n.startedAt);
      let detail = bot.name + ' is writing the reply. Press Stop whenever you like.';
      if (!words) {
        detail = bot.name + ' is thinking. Waiting for the first words.';
        if (isLocalModel(selectedModel())) detail += ' A model that was not used for a while needs a moment to load.';
      }
      return {
        mode: words ? 'writing' : 'thinking', icon: words ? 'bars' : 'waves',
        text: words ? 'Writing' : 'Thinking',
        meta: words ? words + ' words · ' + spent : spent,
        detail: detail,
        action: { label: 'Stop', kind: 'danger', run: stopReply },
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
      const next = todos.find((t) => !t.done);
      const model = todoFlash(next ? next.text : 'All tasks done');
      model.detail = next ? 'Next up: ' + next.text : 'Everything on the list is done. Nice work!';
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
      const li = el('li', task.done ? 'done' : '');
      const dot = el('span', 'tick-dot');
      dot.innerHTML = icon('check');
      li.append(dot, el('span', '', task.text));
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
    state.todoOpen = open;
    const panel = $('#todo-panel');
    panel.classList.toggle('open', open);
    panel.setAttribute('aria-hidden', open ? 'false' : 'true');
    panel.inert = !open;
    $('.main').classList.toggle('todo-open', open); // on a wide window the chat steps aside for the drawer
    $('#btn-todo').classList.toggle('on', open);
    $('#btn-todo').setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open && !currentTodos().length) setTimeout(() => $('#todo-input').focus(), 80);
  }

  function openTodo() {
    closeNotch();
    setTodoOpen(true);
  }

  function renderTodos() {
    const list = currentTodos();
    const stats = todoStats(list);
    const locked = todoLocked();
    const open = stats.total - stats.done;
    const badge = $('#todo-badge');
    badge.hidden = open === 0;
    badge.textContent = String(open);
    $('#btn-todo').title = stats.total ? 'To-do list: ' + stats.done + ' of ' + stats.total + ' done' : 'To-do list';
    const panel = $('#todo-panel');
    panel.classList.toggle('locked', locked);
    panel.classList.toggle('all-done', stats.total > 0 && stats.done === stats.total);
    $('#todo-count').textContent = !stats.total ? 'No tasks yet' :
      stats.done === stats.total ? 'All ' + stats.total + ' done' : stats.done + ' of ' + stats.total + ' done';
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
  }

  function todoRow(task) {
    const row = el('li', 'todo-item' + (task.done ? ' done' : ''));
    row.dataset.id = task.id;
    const check = el('button', 'todo-check');
    check.type = 'button';
    check.setAttribute('role', 'checkbox');
    check.setAttribute('aria-checked', task.done ? 'true' : 'false');
    check.setAttribute('aria-label', task.text);
    check.innerHTML = icon('check');
    check.addEventListener('click', () => changeTodos((t) => (t.id === task.id ? Object.assign({}, t, { done: !t.done }) : t)));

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
    row.append(check, text, del);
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
    renderTodos();
    try {
      const saved = await api('/api/chats/' + chat.id + '/todos', 'POST', {
        todos: next.map((t) => ({ id: t.id, text: t.text, done: t.done })),
      });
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
    if (pulling || (!$('#settings').hidden && state.tab === 'local')) {
      state.localTimer = setTimeout(() => loadLocal(true), pulling ? 900 : 4000);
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

  const anyModalOpen = () => !$('#settings').hidden || !$('#bot-editor').hidden || !$('#confirm').hidden;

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
    $('#head-bot').addEventListener('click', () => openBotEditor(currentBot()));
    $('#panel-edit').addEventListener('click', () => openBotEditor(currentBot()));
    $('#search').addEventListener('input', renderChats);
    $('#btn-sidebar').addEventListener('click', toggleSidebar);
    $('#btn-settings').addEventListener('click', () => openSettings());

    // Names of the bots, shown next to the rail.
    const rail = $('#bot-list');
    const tipTarget = (event) => event.target.closest && event.target.closest('.bot-btn');
    rail.addEventListener('mouseover', (event) => { const t = tipTarget(event); if (t) showTip(t); });
    rail.addEventListener('mouseout', (event) => { if (tipTarget(event)) hideTip(); });
    rail.addEventListener('focusin', (event) => { const t = tipTarget(event); if (t) showTip(t); });
    rail.addEventListener('focusout', hideTip);
    rail.addEventListener('scroll', hideTip);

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
    $('#btn-todo').addEventListener('click', () => setTodoOpen(!state.todoOpen));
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
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!state.busy) send();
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
    $('#bot-instructions').addEventListener('input', updateEditorPreview);
    $('#bot-restore').addEventListener('click', () => {
      $('#bot-instructions').value = botById(state.editing.id).defaultInstructions;
      updateEditorPreview();
    });
    $('#bot-save').addEventListener('click', saveBot);
    $('#bot-delete').addEventListener('click', deleteBot);

    // Escape closes the thing on top.
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!$('#confirm').hidden) {
        $('#confirm-cancel').click();
      } else if (!$('#bot-editor').hidden) {
        closeBotEditor();
      } else if (!$('#settings').hidden) {
        closeSettings();
      } else if (state.notch.open) {
        closeNotch();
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

  async function init() {
    bindEvents();
    try {
      const info = await api('/api/state');
      state.hasKey = info.hasKey;
      state.keyError = info.keyError;
      state.models = info.models;
      state.colors = info.colors;
      state.icons = info.icons;
      state.bots = info.bots;
      $('#about').textContent = 'Aether ' + info.version;
      state.update = info.update;
      fillModels();
      renderUpdate();
      announceUpdate();
      state.updateTimer = setTimeout(pollUpdate, 800);
      renderSwatches();
      renderIconGrid();
      radioArrows($('#bot-colors'));
      radioArrows($('#bot-icons'));
      updateKeyStatus();
      loadLocal(true); // not waited for: the models on this PC join the pickers when they arrive
      await loadChats();
      if (state.chats.length) {
        await openChat(state.chats[0].id);
      } else {
        showEmpty(LIGHTNING_ID);
      }
    } catch (err) {
      updateKeyStatus();
      $('#key-status .txt').textContent = err.message;
      toast(err.message);
    }
  }

  window.addEventListener('beforeunload', () => {
    if (state.controller) state.controller.abort();
  });

  // Ollama may have been installed or started outside Aether while this window was in the background.
  window.addEventListener('focus', () => {
    const info = state.local;
    if (info && info.engine && info.engine.state !== 'running' && isLocalModel(selectedModel())) loadLocal(true);
  });

  init();
})();
