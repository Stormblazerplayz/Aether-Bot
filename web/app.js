/* Aether page logic. Plain browser JavaScript: no modules, no libraries, and no network
 * calls except to this app's own server on 127.0.0.1.
 */
(function () {
  'use strict';

  const L = window.AetherLib;
  const TOKEN = document.querySelector('meta[name="aether-token"]').content;

  // The page's settings live in localStorage, which belongs to this address, and the port is new on every launch
  // (and in an update). So the "aether.*" keys are mirrored to the app (prefs.json) and read back here, before any
  // other code looks at them. A synchronous call is used on purpose: it is the app's own local server.
  (function mirrorPrefs() {
    let store;
    let pending = { set: {}, remove: [] };
    let timer = 0;
    try {
      store = window.localStorage;
      if (!store) return;
      const xhr = new XMLHttpRequest();
      xhr.open('GET', '/api/prefs', false);
      xhr.setRequestHeader('X-Aether-Token', TOKEN);
      xhr.send();
      if (xhr.status === 200) {
        const saved = JSON.parse(xhr.responseText);
        Object.keys(saved).forEach((key) => { if (typeof saved[key] === 'string') store.setItem(key, saved[key]); });
        // Anything this address kept that the app does not have yet is sent over.
        const extra = {};
        for (let i = 0; i < store.length; i++) {
          const key = store.key(i);
          if (key && key.indexOf('aether.') === 0 && !(key in saved)) extra[key] = store.getItem(key);
        }
        if (Object.keys(extra).length) queue({ set: extra });
      }
    } catch (err) {
      return;  // no storage or no answer: the page works with what it has
    }
    function queue(change) {
      Object.assign(pending.set, change.set || {});
      (change.remove || []).forEach((key) => { delete pending.set[key]; pending.remove.push(key); });
      clearTimeout(timer);
      timer = setTimeout(flush, 300);
    }
    function flush() {
      const body = pending;
      pending = { set: {}, remove: [] };
      fetch('/api/prefs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Aether-Token': TOKEN }, body: JSON.stringify(body) }).catch(() => {});
    }
    const proto = Object.getPrototypeOf(store);
    const rawSet = proto.setItem, rawRemove = proto.removeItem;
    proto.setItem = function (key, value) {
      rawSet.call(this, key, value);
      if (this === store && String(key).indexOf('aether.') === 0) queue({ set: { [key]: String(value) } });
    };
    proto.removeItem = function (key) {
      rawRemove.call(this, key);
      if (this === store && String(key).indexOf('aether.') === 0) queue({ remove: [key] });
    };
    window.addEventListener('pagehide', () => { if (Object.keys(pending.set).length || pending.remove.length) flush(); });
  })();
  const MAX_FILES = 4;
  const MAX_ATTACH_TOTAL = 24;     // what the server takes in one message (see config.h)
  const VIDEO_FRAMES_PER_SHEET = 20; // 5 across, 4 down
  const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg', 'video/x-m4v'];
  const MAX_BYTES = 5 * 1024 * 1024;
  const MAX_PIXELS = 8000; // Claude refuses an image longer than this on either side
  const ERROR_TITLES = {
    auth: 'Key problem', forbidden: 'Not allowed', model: 'Model not available', rate: 'Rate limit',
    too_large: 'Too large', bad_request: 'Request refused', server: 'Claude is busy',
    network: 'Connection problem', connection: 'Connection problem', storage: 'Not saved',
    plan_out: 'Claude plan used up',
  };
  const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  const LIGHTNING_ID = '00000000000000000000000000000001';
  const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6.5 7l1 12h9l1-12"/></svg>';
  const ICON_EDIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3zM14 7.5l3 3"/></svg>';
  const ICON_BOLT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 2 5 13.5h6L10 22l9-12.5h-6z"/></svg>';

  const state = {
    hasKey: false,
    keyError: null,
    models: [],
    colors: [],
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
    editing: null, // the bot editor: {id, color}; id null for a new bot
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
    // A picture that finishes loading makes the thread taller; if the reader was at the bottom, stay there.
    img.addEventListener('load', () => keepScrolled(threadStuck));
    thumbUrl(id).then((url) => {
      if (url) {
        img.src = url;
      } else {
        img.alt = (name || 'image') + ' (forgotten: old pictures are not kept, but Aether remembers what it showed)';
      }
    });
  }

  // The composer floats over the chat; the chat keeps this much room at the bottom so the last line is never hidden.
  (function trackComposerHeight() {
    const wrap = document.querySelector('.composer-wrap');
    if (!wrap) return;
    const set = () => document.documentElement.style.setProperty('--composer-h', Math.ceil(wrap.getBoundingClientRect().height) + 'px');
    set();
    if (window.ResizeObserver) new ResizeObserver(set).observe(wrap);
    window.addEventListener('resize', set);
  })();

  // Where chat text sits under the floating bar, the bar's glass becomes see-through (a mask with holes).
  (function trackTextUnderComposer() {
    const bar = document.getElementById('composer');
    const thread = document.getElementById('thread');
    if (!bar || !thread || !window.requestAnimationFrame) return;
    let queued = false;
    const PAD = 3;
    function textRects(box) {
      const rects = [];
      const inner = thread.querySelector('.thread-inner') || thread;
      for (const message of inner.children) {
        const mr = message.getBoundingClientRect();
        if (mr.bottom < box.top || mr.top > box.bottom || mr.right < box.left || mr.left > box.right) continue;
        const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.nodeValue.trim()) continue;
          const parent = node.parentElement;
          if (parent && (parent.closest('button, svg') || getComputedStyle(parent).visibility === 'hidden')) continue;
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) {
            if (r.width < 1 || r.height < 1) continue;
            if (r.bottom < box.top || r.top > box.bottom || r.right < box.left || r.left > box.right) continue;
            rects.push(r);
          }
        }
      }
      return rects;
    }
    function update() {
      queued = false;
      const box = bar.getBoundingClientRect();
      if (!box.width || !box.height || thread.hidden) { bar.style.removeProperty('--composer-holes'); return; }
      const holes = textRects(box);
      if (!holes.length) { bar.style.removeProperty('--composer-holes'); return; }
      const w = Math.round(box.width), h = Math.round(box.height);
      let cut = '';
      for (const r of holes.slice(0, 400)) {
        const x = Math.max(0, r.left - box.left - PAD), y = Math.max(0, r.top - box.top - PAD);
        const x2 = Math.min(w, r.right - box.left + PAD), y2 = Math.min(h, r.bottom - box.top + PAD);
        if (x2 > x && y2 > y) cut += '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + (x2 - x).toFixed(1) + '" height="' + (y2 - y).toFixed(1) + '" rx="4" fill="black"/>';
      }
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
        '<defs><mask id="m"><rect width="100%" height="100%" fill="white"/>' + cut + '</mask></defs>' +
        '<rect width="100%" height="100%" fill="black" mask="url(#m)"/></svg>';
      bar.style.setProperty('--composer-holes', 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")');
    }
    function schedule() { if (!queued) { queued = true; requestAnimationFrame(update); } }
    thread.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    if (window.ResizeObserver) new ResizeObserver(schedule).observe(bar);
    if (window.MutationObserver) new MutationObserver(schedule).observe(thread, { childList: true, subtree: true, characterData: true });
    window.__composerHolesUpdate = update;  // for the page tests
    schedule();
  })();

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

  function modelLabel(id) {
    const found = state.models.find((m) => m.id === id);
    return found ? (usesThisPc(id) ? AetherLib.cleanModelName(found.label).name : found.label) : id;
  }

  // What the pickers show for a model: a tidy name, and for a model on this PC a small "Local · Q4" tag.
  function modelText(m) {
    const clean = AetherLib.cleanModelName(m.label);
    if (typeof m.id === 'string' && m.id.indexOf('local:') === 0) {
      return clean.name + ' · Local' + (clean.quant ? ' · ' + clean.quant : '');
    }
    if (typeof m.id === 'string' && m.id.indexOf('claude-plan:') === 0) return m.label + ' · Claude plan';
    return m.label + (m.note ? ' · ' + m.note : '');
  }

  function botById(id) {
    return state.bots.find((b) => b.id === id) ||
      state.bots.find((b) => b.id === LIGHTNING_ID) ||
      { id: LIGHTNING_ID, name: 'Aether', color: 'aqua', model: '', builtin: 'lightning' };
  }

  function currentBot() {
    return botById(state.chat ? state.chat.botId : state.botId);
  }

  // A chat whose bot is gone is shown under Lightning.
  function chatBotId(chat) {
    return state.bots.some((b) => b.id === chat.botId) ? chat.botId : LIGHTNING_ID;
  }

  function avatar(bot, extra) {
    const node = el('span', 'avatar c-' + (bot.color || 'aqua') + (extra ? ' ' + extra : ''));
    node.setAttribute('aria-hidden', 'true');
    if (bot.builtin === 'lightning') {
      node.classList.add('dot');   // Aether's own dot, the same orb the app used at the top of the rail
      const dot = el('i', 'aether-dot');
      node.appendChild(dot);
      if (window.AetherOrb && window.AetherOrb.paintDot) window.AetherOrb.paintDot(dot);
    } else {
      const first = Array.from((bot.name || '').trim())[0] || '?';
      node.textContent = first.toUpperCase();
    }
    return node;
  }

  function fillSelect(select, pairs) {
    select.textContent = '';
    for (const pair of pairs) {
      const option = el('option', '', pair[1]);
      option.value = pair[0];
      option.title = pair[0].replace(/^local:(gguf|ollama):/, '');   // the full id, for a tooltip
      select.appendChild(option);
    }
  }

  // The model picker has two tabs: Claude (your plan or key) and On this PC (local models). Each lists only its own.
  function modelGroup(id) { return usesThisPc(id) ? 'local' : 'claude'; }

  function fillModelPicker(current) {
    const select = $('#model-select');
    const tab = state.modelTab || modelGroup(current);
    state.modelTab = tab;
    state.lastModel = state.lastModel || {};
    if (current) state.lastModel[modelGroup(current)] = current;  // each tab remembers the model last used in it
    const own = state.models.filter((m) => modelGroup(m.id) === tab);
    const pairs = own.map((m) => [m.id, modelText(m)]);
    if (!pairs.length) pairs.push(['', state.models.length && tab === 'claude' ? 'No Claude model yet' : 'No model on this PC yet']);
    fillSelect(select, pairs);
    markUnsupported(select);
    select.disabled = !own.length;
    const back = state.lastModel[tab];
    select.value = own.some((m) => m.id === current) ? current : own.some((m) => m.id === back) ? back : (own[0] ? own[0].id : '');
    for (const button of document.querySelectorAll('#model-tabs button')) {
      const on = button.dataset.tab === tab;
      button.setAttribute('aria-selected', String(on));
      button.classList.toggle('on', on);
    }
  }

  function fillModels() {
    const models = state.models.map((m) => [m.id, modelText(m)]);
    if (!models.length) models.push(['', 'No model on this PC yet']);
    fillModelPicker(state.chat ? state.chat.model : state.draftModel || currentBot().model);
    fillSelect($('#bot-model'), models);
    markUnsupported($('#bot-model'));
  }

  function usesThisPc(model) {
    return typeof model === 'string' && model.indexOf('local:') === 0;
  }

  // A Claude model run by Claude Code on this PC, with the user's own plan: no API key needed.
  function usesClaudePlan(model) {
    return typeof model === 'string' && model.indexOf('claude-plan:') === 0;
  }

  // Models that work without the saved API key: on this PC, or through the user's Claude plan.
  function needsNoKey(model) {
    return usesThisPc(model) || usesClaudePlan(model);
  }

  function keylessModels() {
    return state.models.filter((m) => needsNoKey(m.id));
  }

  // The model to start with when there is no saved key: the Claude plan's Sonnet when Claude Code is on this PC,
  // else the first model on this PC.
  function bestKeyless() {
    const plans = state.models.filter((m) => usesClaudePlan(m.id));
    const sonnet = plans.find((m) => /sonnet/.test(m.id));
    return (sonnet || plans[0] || localModels()[0] || keylessModels()[0] || { id: '' }).id;
  }

  // The models on this PC, in the order the server lists them.
  function localModels() {
    return state.models.filter((m) => usesThisPc(m.id) && m.supported !== false);
  }

  // A model Tide cannot read yet stays in the list, greyed out with its note, and cannot be chosen.
  function markUnsupported(select) {
    for (const option of select.options) {
      const model = state.models.find((m) => m.id === option.value);
      option.disabled = !!model && model.supported === false;
    }
  }

  // The model the next message will use: this chat's, else the one picked on the clean page, else
  // the bot's. Without a saved Claude key, a bot that points at Claude falls back to a model on this PC.
  function activeModel() {
    if (state.chat) return state.chat.model || '';
    if (state.draftModel) return state.draftModel;
    const bot = currentBot();
    const own = bot && bot.model ? bot.model : '';
    if (!state.hasKey && !needsNoKey(own) && keylessModels().length) return bestKeyless();
    return own;
  }

  // What to tell someone who has no key and no model to chat with yet: the key is the quick way in.
  const NO_KEY_HELP = 'Add your API key to start chatting. No key? Drop a .gguf file into %LOCALAPPDATA%\\Aether\\models, ' +
    'or install Ollama and pull a model, then reopen this page.';

  // Claude API models need the saved key; a model on this PC or through the Claude plan does not.
  function canChat() {
    return state.hasKey || needsNoKey(activeModel());
  }

  function updateKeyStatus() {
    const box = $('#key-status');
    const model = activeModel();
    const local = usesThisPc(model);
    const plan = usesClaudePlan(model);
    box.classList.toggle('ok', local || plan || state.hasKey);
    let text = 'No API key yet';
    if (local) text = 'On this PC: ' + modelLabel(model);
    else if (plan) text = 'Your Claude plan: ' + modelLabel(model);
    else if (!state.hasKey && !localModels().length) text = 'No model on this PC yet';
    else if (state.keyError) text = 'Key needs saving again';
    else if (state.hasKey) text = 'Key saved on this PC';
    box.querySelector('.txt').textContent = text;
    box.title = text;
    const keyState = $('#key-state');
    if (keyState) {
      keyState.textContent = state.keyError ? 'Needs saving again' : state.hasKey ? 'Key saved' : 'No key saved';
      keyState.classList.toggle('ok', !!state.hasKey && !state.keyError);
    }
  }

  function nearBottom() {
    const thread = $('#thread');
    return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 160;
  }

  let threadStuck = true;  // the reader is at the bottom of the thread (kept by the scroll listener below)
  function keepScrolled(force) {
    const thread = $('#thread');
    if (force || nearBottom()) thread.scrollTop = thread.scrollHeight;
    if (force === true) threadStuck = true;  // asked to go to the bottom: stay there while pictures load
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

  function confirmBox(text, okLabel) {
    return new Promise((resolve) => {
      const modal = $('#confirm');
      const ok = $('#confirm-ok');
      const cancel = $('#confirm-cancel');
      $('#confirm-text').textContent = text;
      ok.textContent = okLabel || 'Delete';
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

  // Sounds, videos and files Aether sent: fetched with the page's token, then played or saved from memory.
  const mediaUrls = new Map();
  function mediaUrl(file) {
    if (!mediaUrls.has(file)) {
      mediaUrls.set(file, fetch('/api/media/' + file, { headers: { 'X-Aether-Token': TOKEN } })
        .then((res) => (res.ok ? res.blob() : Promise.reject(new Error('gone'))))
        .then((blob) => URL.createObjectURL(blob))
        .catch(() => { mediaUrls.delete(file); return null; }));
    }
    return mediaUrls.get(file);
  }

  function hydrateMedia(root) {
    for (const node of root.querySelectorAll('[data-media]')) {
      const file = node.dataset.media;
      node.removeAttribute('data-media');
      if (node.tagName === 'A') {
        node.addEventListener('click', async (event) => {
          event.preventDefault();
          const url = await mediaUrl(file);
          if (!url) { toast('That file is no longer available.'); return; }
          const link = document.createElement('a');
          link.href = url;
          link.download = node.dataset.name || file;
          document.body.appendChild(link);
          link.click();
          link.remove();
        });
      } else {
        node.addEventListener('loadeddata', () => keepScrolled(threadStuck));
        mediaUrl(file).then((url) => {
          if (url) node.src = url;
          else node.replaceWith(el('span', 'muted small', '(that file is no longer available)'));
        });
      }
    }
  }

  // Pictures Aether put in a reply: loaded with the page's token, clickable for pins, with the pins already made on them.
  function hydrateImages(root) {
    hydrateMedia(root);
    for (const img of root.querySelectorAll('img[data-upload]')) {
      const id = img.dataset.upload;
      img.removeAttribute('data-upload');
      img.classList.add('zoomable');
      img.title = 'Click to comment on a spot';
      loadThumb(id, img, img.alt);
      const att = { id, name: img.alt || 'picture', mediaType: '' };
      img.addEventListener('click', () => openPinView(att));
      const frame = el('span', 'att-wrap reply-pic');
      img.replaceWith(frame);
      frame.appendChild(img);
      // the last time the person pinned this picture
      let pins = [];
      for (const m of (state.chat && state.chat.messages) || []) {
        for (const a of m.attachments || []) if (a.id === id && a.pins && a.pins.length) pins = a.pins;
      }
      pins.forEach((pin, i) => frame.appendChild(pinDot(pin, i + 1, 'small')));
    }
  }

  // ---- pinned comments: click an image in the chat, drop pins on the spots you mean, send them with the picture
  const pinView = { att: null, pins: [], draft: null, url: null };

  function pinDot(pin, number, size) {
    const dot = el('span', 'pin-dot' + (size ? ' ' + size : '') + (number === 0 ? ' draft' : ''), number ? String(number) : '');
    dot.style.left = pin.x + '%';
    dot.style.top = pin.y + '%';
    if (pin.note) dot.title = pin.note;
    return dot;
  }

  function drawPins() {
    const wrap = $('#pin-stage .pin-wrap');
    for (const dot of wrap.querySelectorAll('.pin-dot')) dot.remove();
    pinView.pins.forEach((pin, i) => wrap.appendChild(pinDot(pin, i + 1)));
    if (pinView.draft) wrap.appendChild(pinDot(pinView.draft, 0));
    const list = $('#pin-list');
    list.textContent = '';
    pinView.pins.forEach((pin, i) => {
      const li = el('li');
      const text = el('span', 'pin-text', pin.note || '(no words)');
      const remove = el('button', '', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove pin ' + (i + 1));
      remove.addEventListener('click', () => {
        pinView.pins.splice(i, 1);
        drawPins();
      });
      li.append(pinDot(pin, i + 1), text, remove);
      list.appendChild(li);
    });
    $('#pin-send').disabled = !pinView.pins.length;
    $('#pin-send').textContent = pinView.pins.length > 1 ? 'Send ' + pinView.pins.length + ' comments to Aether' : 'Send to Aether';
  }

  async function openPinView(att) {
    if (!att.id) return;
    pinView.att = att;
    pinView.pins = [];
    pinView.draft = null;
    $('#pin-form').hidden = true;
    setNote('#pin-msg', '');
    const stage = $('#pin-stage');
    stage.textContent = '';
    const wrap = el('div', 'pin-wrap');
    const img = el('img');
    img.id = 'pin-img';
    img.alt = att.name || 'image';
    img.draggable = false;
    wrap.appendChild(img);
    stage.appendChild(wrap);
    wrap.addEventListener('click', (event) => {
      const box = img.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const x = Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100));
      const y = Math.min(100, Math.max(0, ((event.clientY - box.top) / box.height) * 100));
      if (pinView.pins.length >= 10) {
        setNote('#pin-msg', 'Ten pins is the most for one picture.', 'err');
        return;
      }
      pinView.draft = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
      $('#pin-note-label').textContent = 'Pin ' + (pinView.pins.length + 1) + ' at ' + Math.round(x) + '% across, ' + Math.round(y) + '% down';
      $('#pin-note').value = '';
      $('#pin-form').hidden = false;
      setNote('#pin-msg', '');
      drawPins();
      $('#pin-note').focus();
    });
    $('#pin-view').hidden = false;
    drawPins();
    const url = await thumbUrl(att.id);
    if (url) img.src = url;
    else setNote('#pin-msg', 'That picture is no longer available.', 'err');
  }

  function closePinView() {
    $('#pin-view').hidden = true;
    pinView.att = null;
    pinView.draft = null;
  }

  function addPinComment() {
    if (!pinView.draft) return;
    pinView.pins.push({ x: pinView.draft.x, y: pinView.draft.y, note: $('#pin-note').value.trim() });
    pinView.draft = null;
    $('#pin-form').hidden = true;
    drawPins();
  }

  // A zoomed-in square around one pin, as a PNG, so the model sees the spot up close.
  function cropAround(img, pin) {
    const w = img.naturalWidth, h = img.naturalHeight;
    const side = Math.max(64, Math.round(Math.min(w, h) * 0.4));
    const sw = Math.min(side, w), sh = Math.min(side, h);
    const sx = Math.min(w - sw, Math.max(0, Math.round((pin.x / 100) * w - sw / 2)));
    const sy = Math.min(h - sh, Math.max(0, Math.round((pin.y / 100) * h - sh / 2)));
    const scale = Math.min(1, 512 / Math.max(sw, sh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    // a small ring where the pin is, so the spot is not lost in the crop
    const cx = ((pin.x / 100) * w - sx) * scale, cy = ((pin.y / 100) * h - sy) * scale;
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffcf70';
    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.stroke();
    return canvas.toDataURL('image/png').split(',')[1];
  }

  function pinMessageText(att, pins, crops) {
    const name = att.name || 'image';
    const lines = [pins.length === 1 ? 'Comment on `' + name + '`:' : 'Comments on `' + name + '`:'];
    pins.forEach((p, i) => {
      lines.push('Pin ' + (i + 1) + ' (at ' + Math.round(p.x) + '% from the left, ' + Math.round(p.y) + '% from the top): ' + (p.note || '(no words)'));
    });
    lines.push('', 'The first picture is the whole image. ' + (crops ? 'After it come close-ups of the first ' + crops + (crops === 1 ? ' pin' : ' pins') + ', in order, each with a yellow ring on the spot.' : ''));
    return lines.join('\n');
  }

  async function sendPins() {
    const att = pinView.att;
    const pins = pinView.pins.slice();
    if (!att || !pins.length) return;
    if (state.busy) {
      setNote('#pin-msg', 'Aether is still answering. Try again in a moment.', 'err');
      return;
    }
    if (!canChat()) {
      closePinView();
      openSettings(keylessModels().length ? 'Add your API key to start chatting.' : NO_KEY_HELP);
      return;
    }
    $('#pin-send').disabled = true;
    setNote('#pin-msg', 'Cutting out the spots…');
    try {
      const img = $('#pin-img');
      if (!img.naturalWidth) throw new Error('The picture has not finished loading.');
      const sentAtts = [{ id: att.id, name: att.name, mediaType: att.mediaType, pins: pins }];
      // The whole picture plus a close-up per pin, up to the most images one message may carry.
      for (let i = 0; i < pins.length && sentAtts.length < MAX_FILES; i++) {
        const saved = await api('/api/uploads', 'POST', { name: 'close-up of pin ' + (i + 1) + '.png', data: cropAround(img, pins[i]) });
        sentAtts.push({ id: saved.id, name: saved.name || 'close-up of pin ' + (i + 1) + '.png', mediaType: saved.mediaType });
      }
      const text = pinMessageText(att, pins, sentAtts.length - 1);
      closePinView();
      if (!state.chat) await loadMainChat();
      state.chat.messages.push({ id: 'local', role: 'user', text, attachments: sentAtts });
      playSound('send');
      const turn = startTurnUI(true);
      await runTurn(turn, { body: { text, attachments: sentAtts }, restore: null });
    } catch (err) {
      setNote('#pin-msg', err.message, 'err');
      $('#pin-send').disabled = false;
    }
  }

  // Aether keeps one chat. Its saved copy is fetched here and everything else reads from state.chat.
  async function loadMainChat() {
    let chat = await api('/api/chat');
    // A chat with no model yet takes the model picked for new chats, or the one this PC can run.
    // A model the picker cannot list (an Ollama model that is gone, say) would leave the side list and the picker
    // naming different models, so the chat moves to the model the picker would use.
    if (!chat.model || !state.models.some((m) => m.id === chat.model)) {
      const pick = chat.model && !state.models.length ? '' : (state.draftModel || (state.hasKey ? '' : bestKeyless()) || (localModels()[0] || {}).id || activeModel());
      if (pick && pick !== chat.model) chat = await api('/api/chats/' + chat.id + '/update', 'POST', { model: pick });
    }
    state.chat = chat;
    state.chatId = chat.id;
    state.botId = chatBotId(chat);
    state.chats = [chat];
    clearPending();
    setChrome();
    renderThread(false);
    return chat;
  }

  // Everything around the thread: header, empty state and sidebar highlight.
  function setChrome() {
    const chat = state.chat;
    const bot = currentBot();
    $('#chat-title').textContent = chat ? chat.title : bot.name;
    $('#chat-title').title = chat ? 'Double-click to rename' : '';
    const sub = chat ? bot.name : 'New chat';
    $('#head-sub').textContent = sub;
    $('#head-sub').hidden = sub === $('#chat-title').textContent;  // "Aether / Aether" says the same twice
    $('#head-bot').replaceChildren(avatar(bot));
    state.modelTab = '';  // follow the model in use
    fillModelPicker(chat ? chat.model : state.draftModel || bot.model);
    $('#input').placeholder = 'Message ' + bot.name;
    $('#hero-avatar').replaceChildren(avatar(bot, 'big'));
    let title = 'What should ' + bot.name + ' help with?';
    if (bot.builtin === 'lightning') title = 'What should we build?';
    if (bot.builtin === 'claude') title = 'What can I help with?';
    $('#hero-title').textContent = title;
    $('#hero-sub').textContent = 'Chat with ' + bot.name + ' on this PC.';
    updateKeyStatus();   // the side status always names the model the picker shows
    updateAutoRow();
  }

  // ---- Auto model: Aether picks the best Claude model for each message (only while a Claude model is in use).
  const AUTO_KEY = 'aether.auto';
  const TIER_NAME = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' };
  const auto = { on: false };
  try { auto.on = localStorage.getItem(AUTO_KEY) === '1'; } catch (err) { /* storage is off */ }
  function currentModelId() { return state.chat ? state.chat.model : state.draftModel || currentBot().model; }
  function updateAutoRow() {
    const row = $('#auto-row');
    if (!row) return;
    const claude = !!L.autoModelFor(currentModelId(), 'sonnet');
    row.hidden = !claude;
    $('#auto-model').checked = auto.on;
    if (!auto.on) $('#auto-note').textContent = '';
  }
  // Before a message goes out: choose the tier, switch the chat to it, and say so. Never changes a model that is not Claude.
  async function autoPickFor(text, attachments) {
    if (!auto.on || !state.chat) return;
    const pick = L.autoPickTier(text, { attachments: attachments.length });
    const model = L.autoModelFor(state.chat.model, pick.tier);
    if (!model) return;
    $('#auto-note').textContent = 'picked ' + TIER_NAME[pick.tier] + ' \u00b7 ' + pick.why;
    if (model === state.chat.model) return;
    try {
      const updated = await api('/api/chats/' + state.chat.id + '/update', 'POST', { model });
      if (state.chat && state.chat.id === updated.id) state.chat.model = updated.model;
      state.modelTab = '';
      fillModelPicker(state.chat.model);
      updateKeyStatus();
    } catch (err) { /* keep the current model; the message still goes out */ }
  }

  function renderChips() {
    const box = $('#chips');
    box.textContent = '';
    box.hidden = state.pending.length === 0;
    for (const item of state.pending) {
      const chip = el('div', 'chip' + (item.uploading ? ' busy' : ''));
      const img = el('img');
      if (item.previewUrl) img.src = item.previewUrl;
      else img.style.display = 'none';  // a video's thumbnail is its first sheet, which is not made yet
      img.alt = item.name;
      const label = el('span', '', item.sheets
        ? (item.uploading ? item.name + ' (' + (item.progress || 'working') + ')' : item.name + ' · ' + item.sheets.length + (item.sheets.length === 1 ? ' sheet' : ' sheets'))
        : (item.uploading ? item.name + ' (uploading)' : item.name));
      const remove = el('button', '', '×');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove ' + item.name);
      remove.addEventListener('click', () => {
        if (item.cancel) item.cancel();
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        state.pending = state.pending.filter((other) => other !== item);
        renderChips();
      });
      item.labelEl = label;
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
    if (isLast && !workActive()) {  // a work run's steps are not redone by hand
      const again = el('button', 'act', 'Regenerate');
      again.type = 'button';
      again.disabled = state.busy;
      again.addEventListener('click', () => regenerate(false));
      foot.appendChild(again);
    }
    return foot;
  }

  // offerApi: a used-up Claude plan and a saved key. The button answers this one reply with the API key.
  function errorNode(kind, message, offerApi) {
    const box = el('div', 'error-box');
    box.setAttribute('role', 'alert');
    box.appendChild(el('div', 'err-kind', ERROR_TITLES[kind] || 'Error'));
    box.appendChild(el('div', '', message || 'Something went wrong.'));
    if (offerApi) {
      const use = el('button', 'act', 'Use the API key for this reply');
      use.type = 'button';
      use.addEventListener('click', () => regenerate(true));
      box.appendChild(use);
    }
    return box;
  }

  // Why a reply may look short or empty.
  function replyNote(message) {
    const reason = message.usage && message.usage.stopReason;
    if (reason === 'max_tokens') return 'Cut off at the reply length limit. Send "continue" for the rest.';
    if (reason === 'refusal') return 'Claude declined to answer this.';
    if (!message.text && !message.error) return message.stopped ? 'Stopped before any text arrived.' : 'Claude sent no text.';
    return '';
  }

  // Long messages you sent fold to about 12 lines with a soft fade and a "See more" button (and "See less" to fold back).
  const expandedMessages = new Set();
  function addSeeMore(wrap, bubble, message) {
    const lines = String(message.text).split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 55)), 0);
    if (lines <= 12) return;
    const key = message.text.length + ':' + message.text.slice(0, 80);  // not the id: a sent message gets its real id after the reply arrives
    const btn = el('button', 'see-more');
    btn.type = 'button';
    const apply = () => {
      const open = expandedMessages.has(key);
      bubble.classList.toggle('folded', !open);
      btn.textContent = open ? 'See less' : 'See more';
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    btn.addEventListener('click', () => { if (expandedMessages.has(key)) expandedMessages.delete(key); else expandedMessages.add(key); apply(); });
    apply();
    wrap.appendChild(btn);
    // The estimate can be wrong (wide window, short lines): once it is on screen, drop the button if nothing is cut.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!wrap.isConnected || expandedMessages.has(key) || bubble.clientHeight < 40) return;  // not laid out yet: keep it folded
      if (bubble.scrollHeight <= bubble.clientHeight + 6) { bubble.classList.remove('folded'); btn.remove(); }
    }));
  }

  function messageNode(message, isLast, bot) {
    if (message.note) {
      // A small system line, like "Voice call started": a divider, not a bubble.
      const line = el('div', 'msg note');
      line.appendChild(el('span', 'note-text', message.text));
      return line;
    }
    if (message.role === 'user') {
      const wrap = el('div', 'msg user');
      if (message.attachments && message.attachments.length) {
        const row = el('div', 'att-row');
        for (const att of message.attachments) {
          const img = el('img', 'zoomable');
          img.alt = att.name || 'image';
          img.title = 'Click to comment on a spot';
          loadThumb(att.id, img, att.name);
          img.addEventListener('click', () => openPinView(att));
          const frame = el('span', 'att-wrap');
          frame.appendChild(img);
          for (const [i, pin] of (att.pins || []).entries()) frame.appendChild(pinDot(pin, i + 1, 'small'));
          row.appendChild(frame);
        }
        wrap.appendChild(row);
      }
      if (message.text) {
        const bubble = el('div', 'bubble', message.text);
        wrap.appendChild(bubble);
        addSeeMore(wrap, bubble, message);
      }
      if (message.reaction && L.voiceEmojis.includes(message.reaction)) {
        // Aether reacted to this message: a small hand-drawn emoji on its corner.
        wrap.classList.add('reacted');
        const chip = el('span', 'react');
        chip.title = 'Aether reacted';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '-6 -6 132 132');
        svg.setAttribute('class', 'emo-react');
        svg.setAttribute('aria-hidden', 'true');
        svg.dataset.emoji = message.reaction;
        svg.innerHTML = drawEmoji(message.reaction, 1003);
        chip.appendChild(svg);
        wrap.appendChild(chip);
      }
      return wrap;
    }
    const wrap = el('div', 'msg assistant');
    const reply = el('div', 'reply');
    reply.appendChild(avatar(bot, 'mark'));
    const body = el('div', 'reply-body');
    // The line above a reply that used the API key for a plan (saved with the reply; the model never sees it).
    if (message.apiNote) body.appendChild(el('div', 'reply-note api-note', message.apiNote));
    if (message.text) {
      const md = el('div', 'md');
      fillMd(md, message.text);
      hydrateImages(md);
      body.appendChild(md);
    }
    if (message.error) body.appendChild(errorNode(message.errorKind, message.error, isLast && message.offerApi === true));
    const note = replyNote(message);
    if (note) body.appendChild(el('div', 'reply-note', note));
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
    // A hidden message (the hello's request) is kept in the chat for the model, never shown.
    const all = state.chat ? state.chat.messages : [];
    // A reply to a hidden work-mode prompt is one step of a work run: it is marked so it reads as Aether's own work.
    const workStep = new Map();
    all.forEach((m, index) => {
      if (!m.hidden || m.role !== 'user') return;
      const match = /^\[Work mode, step (\d+)\]/.exec(m.text || '');
      const next = all[index + 1];
      if (match && next && next.role === 'assistant') workStep.set(next, Number(match[1]));
    });
    const messages = all.filter((m) => !m.hidden);
    const empty = messages.length === 0;
    $('#empty').hidden = !empty;
    thread.hidden = empty;
    thread.textContent = '';
    if (empty) return;
    const bot = currentBot();
    const inner = el('div', 'thread-inner');
    let lastAssistant = -1;
    messages.forEach((m, index) => { if (m.role === 'assistant') lastAssistant = index; });
    messages.forEach((m, index) => {
      const node = messageNode(m, index === lastAssistant, bot);
      if (workStep.has(m)) {
        node.classList.add('work-step');
        const body = node.querySelector('.reply-body');
        if (body) body.prepend(el('span', 'work-tag', 'Work step ' + workStep.get(m)));
      }
      inner.appendChild(node);
    });
    if (work.data && work.data.inStep) inner.appendChild(workLiveNode(bot));
    thread.appendChild(inner);
    renderQueued();
    if (keepPosition && !wasNear) thread.scrollTop = top;
    else keepScrolled(true);
  }

  // ---- opening, creating and deleting
  function refuseWhileBusy() {
    if (state.busy) toast('Wait for the reply to finish, or press Stop first.');
    else if (workActive()) toast('Aether is working. Press Stop on the work bar first.');
    return state.busy || workActive();
  }

  // Aether has one chat. Its hello is fixed text saved by Aether itself, so it needs no model and cannot come out
  // differently. A chat that has messages, or has said hello before, is left alone.
  async function greetNewChat() {
    if (state.busy || !state.chat || state.chat.messages.length) return;
    try {
      // live: the chosen model writes its own hello; the server falls back to a short template if it cannot.
      toast('Aether is saying hello\u2026');
      await api('/api/chats/' + state.chat.id + '/hello', 'POST', { live: true });
    } catch (err) {
      if (err.status !== 409) toast(err.message);
    }
    // The "saying hello" note is done: take it down so it never sits on top of the hello.
    const note = $('#toast');
    if (note && note.textContent.indexOf('Aether is saying hello') === 0) note.hidden = true;
    await refreshChat(state.chat.id);
  }

  // Clears the one chat. Its messages are moved to an archive file first, so nothing is lost.
  async function clearChat() {
    if (refuseWhileBusy()) return;
    const ok = await confirmBox('Clear this chat? Every message moves to an archive file on this PC. Nothing is deleted.', 'Clear chat');
    if (!ok) return;
    try {
      const chat = await api('/api/chat/clear', 'POST', {});
      state.chat = chat;
      state.chatId = chat.id;
      state.botId = chatBotId(chat);
      clearPending();
      setChrome();
      renderThread(false);
      closeSettings();
      toast('Chat cleared. The old messages are in the archive folder.');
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
    renderQueued();
    $('#thread').hidden = false;
    $('#empty').hidden = true;
    keepScrolled(true);
    return { chatId: state.chat.id, botId: currentBot().id, wrap: node.wrap, body: node.body, md: null, text: '', frame: 0, done: false };
  }

  // Tool lines ("Used Claude Code's Bash tool.", "Searched the web for ...") are collapsed into one quiet row, such as
  // "2 steps" (as in Squall), that opens on a click to show each line. A group stays open (or shut) while the reply streams.
  const TOOL_NOTE = /^(Used|Searched|Read|Worked out|Checked|Sent|Listed|Looked|Opened|Saved|Wrote|Edited|Managed|Updated|Made|Moved|Ran|Played|Started|Changed|Deleted|Added|Asked|Took|Found)\b[^]{0,200}\.$/;
  function isToolNote(node) {
    if (!node || node.nodeName !== 'P' || node.childNodes.length !== 1 || node.firstChild.nodeName !== 'EM') return false;
    return TOOL_NOTE.test(node.textContent.trim());
  }
  // Older chats saved Claude Code's own tool names ("Used Claude Code's Bash tool."): shown in plain words instead.
  const CC_TOOL_WORDS = { Bash: 'Ran a command', Read: 'Read a file', Write: 'Wrote a file', Edit: 'Edited a file', MultiEdit: 'Edited a file',
    Glob: 'Searched the files', Grep: 'Searched the files', WebSearch: 'Searched the web', WebFetch: 'Read a web page' };
  function plainToolLine(line) {
    return line.replace(/^Used Claude Code's (\S+) tool\.?$/, (all, name) => (CC_TOOL_WORDS[name] || 'Used a tool') + '.')
      .replace(/^Used Aether's (\S+) tool\.?$/, (all, name) => 'Used the ' + name + ' tool.');
  }
  function fillMd(md, text) {
    const wasOpen = Array.from(md.querySelectorAll('details.toolgroup')).map((d) => d.open);
    md.innerHTML = L.renderMarkdown(text.replace(/_Used (?:Claude Code|Aether)'s \S+ tool\._/g, (m) => '_' + plainToolLine(m.slice(1, -1)) + '_'));
    let index = 0;
    let child = md.firstElementChild;
    while (child) {
      if (!isToolNote(child)) { child = child.nextElementSibling; continue; }
      const notes = [];
      let last = child;
      while (last && isToolNote(last)) { notes.push(last); last = last.nextElementSibling; }
      // "I'll look at the picture first..." before the first tool call is narration nobody asked for: hide it
      // (a short opening of one or two plain paragraphs only; a real answer or a list is never hidden).
      if (index === 0) {
        const before = [];
        for (let e = md.firstElementChild; e && e !== child; e = e.nextElementSibling) before.push(e);
        const chars = before.reduce((n, e) => n + e.textContent.length, 0);
        if (before.length && before.length <= 2 && chars <= 240 && before.every((e) => e.tagName === 'P')) before.forEach((e) => e.remove());
      }
      const group = document.createElement('details');
      group.className = 'toolgroup';
      group.open = !!wasOpen[index++];
      const head = document.createElement('summary');
      head.textContent = notes.length + (notes.length === 1 ? ' step' : ' steps');
      group.appendChild(head);
      const list = document.createElement('ul');
      for (const n of notes) {
        const li = document.createElement('li');
        li.textContent = n.textContent.trim();
        list.appendChild(li);
      }
      group.appendChild(list);
      md.insertBefore(group, notes[0]);
      for (const n of notes) n.remove();
      child = last;
    }
  }

  function renderLive(turn) {
    turn.frame = 0;
    if (!turn.md) {
      turn.body.textContent = '';
      if (turn.apiNote) turn.body.appendChild(turn.apiNote);  // the line above a reply that uses the API key stays
      turn.md = el('div', 'md streaming');
      turn.body.appendChild(turn.md);
    }
    const follow = nearBottom();
    fillMd(turn.md, turn.text);
    hydrateImages(turn.md);
    if (follow) keepScrolled(true);
  }

  function scheduleRender(turn) {
    if (!turn.frame) {
      turn.frame = requestAnimationFrame(() => renderLive(turn));
    }
  }

  function showTurnError(turn, kind, message, offerApi) {
    if (turn.frame) cancelAnimationFrame(turn.frame);
    turn.frame = 0;
    if (turn.text) {
      renderLive(turn);
      turn.md.classList.remove('streaming');
    } else {
      turn.body.textContent = '';
      if (turn.apiNote) turn.body.appendChild(turn.apiNote);
    }
    turn.body.appendChild(errorNode(kind, message, offerApi));
    keepScrolled(false);
  }

  // Key presses while a reply is being written. Slow text gets one press now and then; when words arrive fast, a few
  // presses play quickly in a row, each a little different in pitch and loudness, like real fast typing.
  function typingTick(chars) {
    const now = Date.now();
    if (!sound.on) return;
    const gap = now - (sound.lastTyping || 0);
    if (gap < 60) return;
    sound.lastTyping = now;
    const fast = gap < 250 && (chars || 0) >= 8;
    const presses = fast ? Math.min(4, 2 + Math.floor((chars || 0) / 30)) : 1;
    for (let k = 0; k < presses; k++) {
      const delay = k * (38 + Math.random() * 22);
      const rate = 0.9 + Math.random() * 0.22;
      const gain = 0.65 + Math.random() * 0.35;
      const kind = 'typing' + (1 + (sound.typingIdx = ((sound.typingIdx || 0) + 1) % 3));  // the three key sounds take turns
      if (delay === 0) playSound(kind, { rate, gain });
      else setTimeout(() => playSound(kind, { rate, gain }), delay);
    }
  }

  function onEvent(turn, event) {
    if (turn.done) return;
    if (event.t === 'start') {
      turn.assistantId = event.assistantId;
    } else if (event.t === 'delta') {
      turn.raw = (turn.raw || '') + event.text;
      turn.text = L.stripReplyDirectives(turn.raw);
      if (turn.text) typingTick((event.text || '').length);
      if (window.AetherOrb) window.AetherOrb.pulse();
      scheduleRender(turn);
    } else if (event.t === 'done' || event.t === 'stopped') {
      turn.done = true;
      if (event.reaction) turn.reaction = event.reaction;
      if (event.silent) turn.silent = true;
    } else if (event.t === 'note') {
      // A line above the reply: this reply uses the API key because the Claude plan is used up.
      turn.apiNote = el('div', 'reply-note api-note', event.text);
      turn.body.insertBefore(turn.apiNote, turn.body.firstChild);
    } else if (event.t === 'error') {
      turn.done = true;
      turn.errored = true;
      if (window.AetherOrb) window.AetherOrb.flash('error');
      showTurnError(turn, event.kind, event.message, event.offerApi === true);
    }
  }

  function setBusy(busy, botId) {
    state.busy = busy;
    state.busyBotId = busy ? botId : null;
    syncSendButton();
    $('#btn-attach').disabled = false;
    document.body.classList.toggle('thinking', busy);
    const pulse = $('#pulse');
    if (pulse) {
      pulse.setAttribute('aria-label', busy ? 'Aether is working' : 'Aether is ready');
      pulse.title = busy ? 'Aether is working' : 'Aether is ready';
    }
  }

  async function runTurn(turn, payload) {
    setBusy(true, turn.botId);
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
          openSettings('Add your API key to start chatting.');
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
      setBusy(false);
      if (turn.errored) playSound('error');
      else if (turn.text) { playSound('receive'); speakReply(turn.text); needAttention(); }
      else if (turn.reaction) playSound('toggle');
      setTimeout(() => refreshLimits(false), 1500);  // the reply brought fresh usage numbers: show them
      await refreshChat(turn.chatId);
      setTimeout(() => { drainQueue(); }, 0);
    }
  }

  // Messages written while Aether is still replying wait here and go out, in order, the moment the reply ends.
  // They show at once as "Queued" bubbles under the reply, and can be taken back with the x.
  const queue = [];
  function renderQueued() {
    const inner = document.querySelector('#thread .thread-inner');
    for (const old of document.querySelectorAll('#thread .msg.queued')) old.remove();
    if (!inner || !queue.length) return;
    for (const item of queue) {
      const wrap = el('div', 'msg user queued');
      if (item.attachments.length) wrap.appendChild(el('div', 'att-row', item.attachments.length + (item.attachments.length === 1 ? ' picture' : ' pictures')));
      if (item.text) wrap.appendChild(el('div', 'bubble', item.text));
      const foot = el('div', 'queued-foot');
      foot.appendChild(el('span', 'tag', 'Queued: sends when Aether is done'));
      const undo = el('button', 'queued-x', '\u00D7');
      undo.type = 'button';
      undo.title = 'Take this message back';
      undo.setAttribute('aria-label', 'Take this message back');
      undo.addEventListener('click', () => {
        const at = queue.indexOf(item);
        if (at >= 0) queue.splice(at, 1);
        const input = $('#input');
        if (!input.value.trim()) { input.value = item.text; autosize(); }
        state.pending = item.pending.concat(state.pending);
        renderChips();
        renderQueued();
        syncSendButton();
      });
      foot.appendChild(undo);
      wrap.appendChild(foot);
      inner.appendChild(wrap);
    }
    keepScrolled(true);
  }
  // While Aether replies the button is Stop; once there is something typed it becomes Send (the message is queued).
  function syncSendButton() {
    const button = $('#btn-send');
    const typed = !!$('#input').value.trim() || state.pending.length > 0;
    const stop = state.busy && !typed;
    button.classList.toggle('stop', stop);
    button.setAttribute('aria-label', stop ? 'Stop' : state.busy ? 'Send after this reply' : 'Send message');
    button.title = stop ? 'Stop' : state.busy ? 'Send after this reply' : 'Send';
  }
  function queueMessage() {
    const input = $('#input');
    const text = input.value.trim();
    if (state.pending.some((p) => p.uploading)) { toast('Wait for the image to finish uploading.'); return; }
    const attachments = pendingAttachments();
    if (!text && !attachments.length) return;
    if (queue.length >= 5) { toast('Five messages are already waiting. Let Aether catch up first.'); return; }
    queue.push({ text, attachments: attachments.map((a) => ({ id: a.id, name: a.name, mediaType: a.mediaType })), pending: state.pending.slice(), video: videoNote(state.pending), at: Date.now() });
    input.value = '';
    autosize();
    clearPending();
    playSound('send');
    renderQueued();
    syncSendButton();
  }
  async function drainQueue() {
    if (state.busy || workActive() || !queue.length) return;
    const item = queue.shift();
    const input = $('#input');
    const typed = input.value;
    const typedPending = state.pending;
    input.value = item.text;
    state.pending = item.pending;
    renderChips();
    const running = send();  // takes the message and clears the box at once (before its first wait)
    input.value = typed;
    state.pending = typedPending;
    autosize();
    renderChips();
    renderQueued();
    syncSendButton();
    await running;
  }

  async function send() {
    if (state.busy) { queueMessage(); return; }
    if (workActive()) {
      await sayToWork();
      return;
    }
    const input = $('#input');
    const text = input.value.trim();
    if (state.pending.some((p) => p.uploading)) {
      toast('Wait for the image to finish uploading.');
      return;
    }
    const attachments = pendingAttachments();
    const videoLine = videoNote(state.pending);
    if (!text && !attachments.length) return;
    if (!canChat()) {
      openSettings(keylessModels().length ? 'Add your API key to start chatting.' : NO_KEY_HELP);
      return;
    }
    const snapshot = state.pending.slice();
    const sentText = input.value;
    // The message leaves the box at once, so nothing typed afterwards can be mixed into it.
    input.value = '';
    autosize();
    clearPending();
    const restore = () => {
      input.value = sentText;
      autosize();
      state.pending = snapshot;
      renderChips();
    };
    try {
      if (!state.chat) await loadMainChat();
    } catch (err) {
      toast(err.message);
      restore();
      return;
    }
    if (!state.chat) { restore(); return; }
    await autoPickFor(text, attachments);
    const sentAtts = attachments.map((a) => ({ id: a.id, name: a.name, mediaType: a.mediaType }));
    const sentBody = videoLine ? (text ? text + '\n\n' + videoLine : videoLine) : text;
    state.chat.messages.push({ id: 'local', role: 'user', text: sentBody, attachments: sentAtts });
    playSound('send');
    const turn = startTurnUI(true);
    await runTurn(turn, { body: { text: sentBody, attachments: sentAtts }, restore });
  }

  // viaApi: answer this reply with the API key once (the "Use the API key for this reply" button).
  async function regenerate(viaApi) {
    if (state.busy || !state.chat) return;
    if (refuseWhileBusy()) return;
    const messages = state.chat.messages;
    if (!messages.length || messages[messages.length - 1].role !== 'assistant') return;
    if (!canChat()) {
      openSettings(keylessModels().length ? 'Add your API key to start chatting.' : NO_KEY_HELP);
      return;
    }
    messages.pop();
    const turn = startTurnUI(false);
    await runTurn(turn, { body: viaApi === true ? { regenerate: true, viaApi: true } : { regenerate: true }, restore: null });
  }

  async function stopReply() {
    if (window.AetherOrb) window.AetherOrb.stop();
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
      if (isVideoFile(file)) {
        await addVideo(file);
        continue;
      }
      if (pendingImageCount() >= MAX_FILES) {
        toast('Up to ' + MAX_FILES + ' images per message.');
        break;
      }
      if (IMAGE_TYPES.indexOf(file.type) === -1) {
        toast(file.name + ': only PNG, JPEG, GIF and WEBP images, or MP4 and WEBM videos, can be attached.');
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


  // ---- videos: Aether does not get the video. The page watches it at 1 frame per second, puts 20 frames on each
  // contact sheet (5 across, 4 down, every frame stamped with its time) and sends the sheets, which costs a few
  // pictures instead of a whole video.
  function isVideoFile(file) {
    return VIDEO_TYPES.indexOf(file.type) !== -1 || /\.(mp4|m4v|mov|webm|ogv)$/i.test(file.name || '');
  }

  // Pictures in the composer: single images count as one, a video counts as its sheets.
  function pendingAttachments() {
    const out = [];
    for (const p of state.pending) {
      if (p.sheets) for (const sheet of p.sheets) out.push(sheet);
      else if (p.id) out.push(p);
    }
    return out;
  }
  function pendingImageCount() {
    return state.pending.filter((p) => !p.sheets).length;
  }

  function clock(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(r).padStart(2, '0');
  }

  // Which moments to take: one a second, or fewer when the video is longer than the sheets can hold.
  // Returns {times: [seconds], step, sheets}. Pure, so it can be tested with plain numbers.
  function planFrames(duration, maxSheets) {
    const perSheet = VIDEO_FRAMES_PER_SHEET;
    const maxFrames = Math.max(1, maxSheets) * perSheet;
    const total = Math.max(1, Math.floor(duration) + 1);          // a 47.3 s video has moments 0..47
    const step = Math.max(1, Math.ceil(total / maxFrames));
    const times = [];
    for (let t = 0; t < total && times.length < maxFrames; t += step) times.push(Math.min(t, Math.max(0, duration - 0.05)));
    return { times, step, sheets: Math.ceil(times.length / perSheet) };
  }

  function openVideo(url) {
    return new Promise((resolve, reject) => {
      const video = document.createElement('video');
      video.muted = true;
      video.preload = 'auto';
      video.playsInline = true;
      const timer = setTimeout(() => reject(new Error('timeout')), 15000);
      video.onloadedmetadata = () => {
        clearTimeout(timer);
        if (!isFinite(video.duration) || video.duration <= 0 || !video.videoWidth) reject(new Error('empty'));
        else resolve(video);
      };
      video.onerror = () => { clearTimeout(timer); reject(new Error('unreadable')); };
      video.src = url;
    });
  }

  function seekTo(video, seconds) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { video.onseeked = null; reject(new Error('seek timeout')); }, 10000);
      video.onseeked = () => { clearTimeout(timer); video.onseeked = null; resolve(); };
      video.currentTime = seconds;
    });
  }

  function canvasToJpeg(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/jpeg', 0.82));
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',').pop());
      reader.onerror = () => reject(new Error('The sheet could not be read.'));
      reader.readAsDataURL(blob);
    });
  }

  async function addVideo(file) {
    const budget = MAX_ATTACH_TOTAL - pendingAttachments().length;
    const maxSheets = Math.min(20, budget);
    if (maxSheets < 1) {
      toast('That is already as many pictures as one message can hold.');
      return;
    }
    const item = { name: file.name, uploading: true, id: null, sheets: [], mediaType: 'image/jpeg', previewUrl: '', progress: 'opening' };
    state.pending.push(item);
    renderChips();
    const url = URL.createObjectURL(file);
    let cancelled = false;
    item.cancel = () => { cancelled = true; };
    try {
      let video;
      try {
        video = await openVideo(url);
      } catch (err) {
        throw new Error(file.name + ' could not be opened here. Try an MP4 (H.264) or WEBM video.');
      }
      const plan = planFrames(video.duration, maxSheets);
      const landscape = video.videoWidth >= video.videoHeight;
      const cellW = landscape ? 320 : 180, cellH = landscape ? 180 : 320;
      const cols = 5, band = 30;
      const stem = file.name.replace(/\.[^.]*$/, '') || 'video';
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const total = plan.times.length;
      for (let sheet = 0; sheet < plan.sheets; sheet++) {
        const part = plan.times.slice(sheet * VIDEO_FRAMES_PER_SHEET, (sheet + 1) * VIDEO_FRAMES_PER_SHEET);
        const rows = Math.ceil(part.length / cols);
        canvas.width = cols * cellW;
        canvas.height = band + rows * cellH;
        ctx.fillStyle = '#05080c';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#e8f6f2';
        ctx.font = '600 16px "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(file.name + '  ·  sheet ' + (sheet + 1) + ' of ' + plan.sheets + '  ·  ' + clock(part[0]) + ' to ' + clock(part[part.length - 1]) +
          (plan.step > 1 ? '  ·  one frame every ' + plan.step + ' s' : '  ·  one frame per second'), 10, band / 2);
        for (let i = 0; i < part.length; i++) {
          if (cancelled) throw new Error('cancelled');
          await seekTo(video, part[i]);
          const scale = Math.min(cellW / video.videoWidth, cellH / video.videoHeight);
          const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
          const x = (i % cols) * cellW, y = band + Math.floor(i / cols) * cellH;
          ctx.drawImage(video, x + Math.round((cellW - w) / 2), y + Math.round((cellH - h) / 2), w, h);
          // the time of the frame, in a dark label so it reads on any picture
          const label = clock(part[i]);
          ctx.font = '700 15px "Segoe UI", sans-serif';
          const tw = ctx.measureText(label).width + 12;
          ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
          ctx.fillRect(x + 4, y + cellH - 24, tw, 20);
          ctx.fillStyle = '#ffffff';
          ctx.fillText(label, x + 10, y + cellH - 13);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
          ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);
          item.progress = 'frame ' + (sheet * VIDEO_FRAMES_PER_SHEET + i + 1) + ' of ' + total;
          // only the words change, so a click on the little x is never lost to a redraw
          if (item.labelEl) item.labelEl.textContent = item.name + ' (' + item.progress + ')';
        }
        const blob = await canvasToJpeg(canvas);
        const name = stem + '-sheet-' + (sheet + 1) + '-of-' + plan.sheets + '.jpg';
        if (blob.size > MAX_BYTES) throw new Error('A sheet from ' + file.name + ' is larger than 5 MB.');
        const saved = await api('/api/uploads', 'POST', { name, data: await blobToBase64(blob) });
        item.sheets.push({ id: saved.id, name, mediaType: saved.mediaType });
        if (!item.previewUrl) item.previewUrl = URL.createObjectURL(blob);
      }
      item.uploading = false;
      item.id = item.sheets[0].id;
      item.duration = video.duration;
      item.step = plan.step;
      item.frames = total;
      renderChips();
    } catch (err) {
      state.pending = state.pending.filter((other) => other !== item);
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      if (err.message !== 'cancelled') toast(err.message);
      renderChips();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // The line that tells Aether what the sheets are, added to the message text.
  function videoNote(items) {
    return items.filter((p) => p.sheets && p.sheets.length && !p.uploading).map((p) => {
      const n = p.sheets.length;
      return '🎞 Video ' + p.name + ' (' + clock(p.duration) + '): ' + n + (n === 1 ? ' contact sheet' : ' contact sheets') + ', ' +
        (p.step > 1 ? 'one frame every ' + p.step + ' seconds' : 'one frame per second') + ', ' + VIDEO_FRAMES_PER_SHEET + ' frames per sheet, in order, each stamped with its time.';
    }).join('\n');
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
  // ---- connectors (MCP servers): a list with a switch each, their tools, and the permission question
  let connData = [];
  const connOpen = new Set();  // connectors whose tool list is open, kept across redraws
  let connTimer = null;
  const CONN_STATE = {
    off: 'Off',
    starting: 'Starting…',
    ready: 'Connected',
    error: 'Could not start',
  };

  function connDetail(c) {
    if (c.type === 'coreshell') return 'Notes in ' + (c.vault || '');
    return c.type === 'http' ? c.url : [c.command, c.args].filter(Boolean).join(' ');
  }

  function toolRow(c, tool) {
    const row = el('li', 'conn-tool');
    const text = el('div', 'conn-tool-text');
    const name = el('strong', '', tool.name);
    if (tool.readOnly) name.appendChild(el('span', 'tool-tag ok', 'Only reads'));
    text.append(name, el('span', 'muted small', tool.description || 'No description.'));
    const pick = el('select', 'conn-mode');
    pick.setAttribute('aria-label', 'What happens when Aether wants to use ' + tool.name);
    for (const [value, label] of [['allow', 'Always allow'], ['ask', 'Ask first'], ['block', 'Blocked']]) {
      const option = el('option', '', label);
      option.value = value;
      pick.appendChild(option);
    }
    pick.value = tool.mode;
    pick.addEventListener('change', async () => {
      try {
        const data = await api('/api/connectors/tool', 'POST', { id: c.id, tool: tool.name, mode: pick.value });
        renderConnectors(data.connectors);
      } catch (err) {
        pick.value = tool.mode;
        setNote('#conn-msg', err.message, 'err');
      }
    });
    row.append(text, pick);
    return row;
  }

  function connItem(c) {
    const li = el('li', 'connector' + (c.state === 'error' ? ' bad' : ''));
    const top = el('div', 'connector-top');
    const sw = el('input');
    sw.type = 'checkbox';
    sw.checked = !!c.enabled;
    sw.className = 'conn-switch';
    sw.setAttribute('aria-label', 'Switch ' + c.name + ' on or off');
    sw.addEventListener('change', async () => {
      sw.disabled = true;
      try {
        const data = await api('/api/connectors/enable', 'POST', { id: c.id, on: sw.checked });
        renderConnectors(data.connectors);
        if (sw.checked) scheduleConnRefresh();
      } catch (err) {
        sw.checked = !sw.checked;
        sw.disabled = false;
        setNote('#conn-msg', err.message, 'err');
      }
    });
    const text = el('div', 'connector-text');
    const title = el('strong', '', c.name);
    title.appendChild(el('span', 'tool-tag', c.type === 'coreshell' ? 'Built in' : c.type === 'http' ? 'Web address' : 'Program'));
    text.append(title, el('span', 'muted small', connDetail(c)));
    const remove = el('button', 'btn ghost danger small-btn', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!(await confirmBox('Remove ' + c.name + '? Aether stops using it and forgets its token.', 'Remove'))) return;
      try {
        const data = await api('/api/connectors/remove', 'POST', { id: c.id });
        connOpen.delete(c.id);
        renderConnectors(data.connectors);
        setNote('#conn-msg', 'Removed ' + c.name + '.');
      } catch (err) {
        setNote('#conn-msg', err.message, 'err');
      }
    });
    top.append(sw, text, remove);
    li.appendChild(top);

    const status = el('p', 'conn-status ' + c.state);
    const tools = c.tools || [];
    let line = CONN_STATE[c.state] || c.state;
    if (c.state === 'ready') line += (c.serverName ? ' to ' + c.serverName : '') + ' · ' + tools.length + (tools.length === 1 ? ' tool' : ' tools');
    status.textContent = line;
    li.appendChild(status);
    if (c.state === 'error' && c.error) li.appendChild(el('p', 'note err small', c.error));

    if (c.state === 'ready' && tools.length) {
      const details = el('details', 'conn-tools');
      details.open = connOpen.has(c.id);
      details.addEventListener('toggle', () => {
        if (details.open) connOpen.add(c.id);
        else connOpen.delete(c.id);
      });
      details.appendChild(el('summary', '', 'Tools (' + tools.length + ')'));
      const list = el('ul', 'conn-tool-list');
      for (const t of tools) list.appendChild(toolRow(c, t));
      details.appendChild(list);
      li.appendChild(details);
    }
    return li;
  }

  function renderConnectors(list) {
    connData = list || [];
    const ul = $('#connector-list');
    ul.textContent = '';
    if (!connData.length) {
      ul.appendChild(el('li', 'muted small', 'No connectors yet. Add one below.'));
    } else {
      for (const c of connData) ul.appendChild(connItem(c));
    }
    startAskPolling();
  }

  async function loadConnectors() {
    try {
      const data = await api('/api/connectors');
      renderConnectors(data.connectors);
      if (connData.some((c) => c.state === 'starting')) scheduleConnRefresh();
    } catch (err) {
      setNote('#conn-msg', err.message, 'err');
    }
  }

  // A server that is starting is looked at again until it is ready or has failed.
  function scheduleConnRefresh() {
    clearTimeout(connTimer);
    connTimer = setTimeout(() => {
      if (!$('#settings').hidden) loadConnectors();
    }, 1200);
  }

  let askBusy = false;
  let askTimer = null;
  function startAskPolling() {
    const wanted = connData.some((c) => c.enabled);
    if (wanted && !askTimer) askTimer = setInterval(pollAsks, 1500);
    if (!wanted && askTimer) {
      clearInterval(askTimer);
      askTimer = null;
    }
  }

  async function pollAsks() {
    if (askBusy || document.hidden) return;
    let data;
    try {
      data = await api('/api/connectors/asks');
    } catch (err) {
      return;
    }
    const next = (data.asks || [])[0];
    if (!next) return;
    askBusy = true;
    try {
      const answer = await askConnector(next);
      await api('/api/connectors/answer', 'POST', { id: next.id, allow: answer !== 'no', always: answer === 'always' });
    } catch (err) {
      // The question ran out of time before it was answered; nothing to do.
    }
    askBusy = false;
  }

  function askConnector(ask) {
    return new Promise((resolve) => {
      const modal = $('#conn-ask');
      $('#conn-ask-text').textContent = 'Aether wants to use “' + ask.tool + '” from ' + ask.connector + '.';
      $('#conn-ask-args').textContent = 'It would send: ' + ask.summary;
      modal.hidden = false;
      const finish = (value) => {
        modal.hidden = true;
        for (const id of ['yes', 'always', 'no']) $('#conn-ask-' + id).onclick = null;
        resolve(value);
      };
      $('#conn-ask-yes').onclick = () => finish('yes');
      $('#conn-ask-always').onclick = () => finish('always');
      $('#conn-ask-no').onclick = () => finish('no');
      $('#conn-ask-no').focus();
    });
  }

  const CONN_EXAMPLES = {
    files: { name: 'Files', command: 'npx', args: '-y @modelcontextprotocol/server-filesystem "C:\\Users"' },
    memory: { name: 'Memory', command: 'npx', args: '-y @modelcontextprotocol/server-memory' },
  };

  function setConnKind(kind) {
    for (const b of document.querySelectorAll('#connector-form .seg-btn')) {
      const on = b.dataset.kind === kind;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    $('#conn-stdio-fields').hidden = kind !== 'stdio';
    $('#conn-http-fields').hidden = kind !== 'http';
  }

  function connKind() {
    return $('#conn-kind-http').classList.contains('on') ? 'http' : 'stdio';
  }

  function openSettings(message) {
    $('#settings').hidden = false;
    loadConnectors();
    loadTools();
    loadMemoryBudget();
    loadMorningBrief();
    loadSettingsProfile();
    loadSounds(true);
    $('#hear-source').value = hearSource();
    $('#hear-always').checked = hear.always;
    $('#key-input').value = '';
    if (message) {
      setNote('#key-msg', message, 'err');
    } else if (state.keyError) {
      setNote('#key-msg', state.keyError, 'err');
    } else {
      setNote('#key-msg', state.hasKey ? 'A key is saved. Paste a new one to replace it.' : '');
    }
    setTimeout(() => $('#key-input').focus(), 30);
  }

  // ---- Sound library (Settings): search, play, remove, add a folder.
  const sounds = { shown: 40, audio: null, playingId: null, urls: new Map(), poll: 0, search: 0 };

  function soundBlob(sound) {
    const key = sound.id + '.' + sound.ext;
    if (!sounds.urls.has(key)) {
      sounds.urls.set(key, fetch('/api/sounds/' + key, { headers: { 'X-Aether-Token': TOKEN } })
        .then((res) => (res.ok ? res.blob() : Promise.reject(new Error('gone'))))
        .then((blob) => URL.createObjectURL(blob))
        .catch(() => { sounds.urls.delete(key); return null; }));
    }
    return sounds.urls.get(key);
  }

  function stopSound() {
    if (sounds.audio) { sounds.audio.pause(); sounds.audio = null; }
    sounds.playingId = null;
    for (const b of document.querySelectorAll('.sound-play.on')) { b.classList.remove('on'); b.textContent = '\u25B6'; b.setAttribute('aria-label', 'Play ' + (b.dataset.name || 'sound')); }
  }

  async function toggleSound(sound, button) {
    if (sounds.playingId === sound.id) { stopSound(); return; }
    stopSound();
    const url = await soundBlob(sound);
    if (!url) { toast('That sound is no longer available.'); return; }
    const audio = new Audio(url);
    sounds.audio = audio;
    sounds.playingId = sound.id;
    button.classList.add('on');
    button.textContent = '\u25A0';
    button.setAttribute('aria-label', 'Stop ' + sound.name);
    audio.addEventListener('ended', () => { if (sounds.audio === audio) stopSound(); });
    audio.play().catch(() => { if (sounds.audio === audio) stopSound(); toast('That sound could not be played.'); });
  }

  function soundLength(s) { return s.seconds > 0 ? (s.seconds < 10 ? s.seconds.toFixed(1) : Math.round(s.seconds)) + ' s' : ''; }

  function renderSounds(data, wanted) {
    const list = $('#sound-list');
    stopSound();
    list.textContent = '';
    const rows = data.sounds.slice(0, wanted);
    if (!rows.length) {
      list.appendChild(el('li', 'sound-empty note muted', data.total ? 'No sounds match. Try fewer or different words.' : (data.busy ? 'Adding the starting sounds...' : 'The library is empty. Add a folder of sounds below.')));
    }
    for (const s of rows) {
      const li = el('li', 'sound-item');
      const play = el('button', 'sound-play', '\u25B6');
      play.type = 'button';
      play.dataset.name = s.name;
      play.setAttribute('aria-label', 'Play ' + s.name);
      play.addEventListener('click', () => toggleSound(s, play));
      const text = el('div', 'sound-text');
      text.appendChild(el('span', 'sound-name', s.name));
      const meta = [soundLength(s), s.tags.join(', '), s.description].filter(Boolean).join(' \u00B7 ');
      if (meta) text.appendChild(el('span', 'sound-meta', meta));
      const src = el('span', 'sound-src', s.source || 'Unknown');
      const del = el('button', 'sound-del', '\u00D7');
      del.type = 'button';
      del.title = 'Remove from the library';
      del.setAttribute('aria-label', 'Remove ' + s.name + ' from the library');
      del.addEventListener('click', async () => {
        if (!await confirmBox('Remove "' + s.name + '" from the sound library? The original file is not touched.', 'Remove')) return;
        try { await api('/api/sounds/remove', 'POST', { id: s.id }); loadSounds(); } catch (err) { setNote('#sound-msg', err.message, 'err'); }
      });
      li.append(play, text, src, del);
      list.appendChild(li);
    }
    $('#sound-more').hidden = data.sounds.length <= wanted;
  }

  async function loadSounds(reset) {
    if (reset) sounds.shown = 40;
    const q = $('#sound-q').value.trim();
    const source = $('#sound-source').value;
    try {
      const data = await api('/api/sounds?limit=' + (sounds.shown + 1) + '&q=' + encodeURIComponent(q) + '&source=' + encodeURIComponent(source));
      // The source list follows the library; keep what the person picked.
      const select = $('#sound-source');
      const names = Object.keys(data.sources).sort();
      const have = Array.from(select.options).slice(1).map((o) => o.value);
      if (names.join('|') !== have.join('|')) {
        const keep = select.value;
        while (select.options.length > 1) select.remove(1);
        for (const n of names) { const o = el('option', '', n + ' (' + data.sources[n] + ')'); o.value = n; select.appendChild(o); }
        select.value = names.includes(keep) ? keep : '';
      }
      const parts = names.map((n) => n + ' ' + data.sources[n]);
      $('#sound-stats').textContent = data.total + (data.total === 1 ? ' sound' : ' sounds') + (parts.length ? ' \u00B7 ' + parts.join(' \u00B7 ') : '') + (data.busy ? ' \u00B7 adding more...' : '');
      renderSounds(data, sounds.shown);
      clearTimeout(sounds.poll);
      if (data.busy && !$('#settings').hidden) sounds.poll = setTimeout(() => loadSounds(), 1500);
    } catch (err) {
      setNote('#sound-msg', err.message, 'err');
    }
  }

  async function addSoundFolder() {
    const folder = $('#sound-folder').value.trim();
    if (!folder) { setNote('#sound-msg', 'Type the folder to add sounds from.', 'err'); return; }
    setNote('#sound-msg', '');
    try {
      await api('/api/sounds/import', 'POST', { folder: folder, source: 'Added by you' });
      setNote('#sound-msg', 'Copying the sounds in. Your originals stay where they are.', 'ok');
      $('#sound-folder').value = '';
      loadSounds();
    } catch (err) {
      setNote('#sound-msg', err.message, 'err');
    }
  }

  function wireSounds() {
    $('#sound-q').addEventListener('input', () => { clearTimeout(sounds.search); sounds.search = setTimeout(() => loadSounds(true), 180); });
    $('#sound-source').addEventListener('change', () => loadSounds(true));
    $('#sound-more').addEventListener('click', () => { sounds.shown += 40; loadSounds(); });
    $('#sound-add').addEventListener('click', addSoundFolder);
    $('#sound-folder').addEventListener('keydown', (e) => { if (e.key === 'Enter') addSoundFolder(); });
  }

  // The About you section in Settings: the same answers the welcome asks for.
  async function loadSettingsProfile() {
    try {
      const data = await api('/api/settings');
      const profile = data.profile || {};
      $('#set-name').value = profile.name || '';
      $('#set-use').value = profile.use || '';
      for (const box of document.querySelectorAll('input[name="set-style"]')) box.checked = box.value === profile.style;
      $('#set-system').value = data.systemPrompt || '';
      systemSaved = $('#set-system').value;
      updateSystemCount();
    } catch (err) {
      setNote('#set-profile-msg', err.message, 'err');
    }
  }

  // Your own instructions: one text box, saved on its own, sent by the server with every reply.
  let systemSaved = '';
  function updateSystemCount() {
    const box = $('#set-system');
    const changed = box.value !== systemSaved;
    $('#set-system-count').textContent = box.value.length + ' / 20000' + (changed ? ' · not saved yet' : '');
  }

  async function saveSystemPrompt(text) {
    try {
      const data = await api('/api/settings', 'POST', { systemPrompt: text });
      const saved = (data && typeof data.systemPrompt === 'string') ? data.systemPrompt : text.trim();
      $('#set-system').value = saved;
      systemSaved = saved;
      updateSystemCount();
      setNote('#set-system-msg', saved ? 'Saved. Aether uses it from the next reply.' : 'Cleared.', 'ok');
    } catch (err) {
      setNote('#set-system-msg', err.message, 'err');
    }
  }

  async function saveSettingsProfile() {
    const picked = document.querySelector('input[name="set-style"]:checked');
    const profile = { name: $('#set-name').value.trim(), use: $('#set-use').value.trim(), style: picked ? picked.value : '' };
    try {
      await api('/api/settings', 'POST', { profile });
      setNote('#set-profile-msg', 'Saved.', 'ok');
    } catch (err) {
      setNote('#set-profile-msg', err.message, 'err');
    }
  }

  function closeSettings() {
    stopSound();
    $('#settings').hidden = true;
    $('#key-input').value = '';
    $('#input').focus();
  }

  // The server lists Claude's models only while a key is saved, so the list is read again after the key changes.
  async function refreshModels() {
    try {
      const info = await api('/api/state');
      state.models = info.models;
      fillModels();
      setChrome();
      updateKeyStatus();
    } catch (err) {
      // The list is read again at the next launch.
    }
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
      await refreshModels();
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
      await refreshModels();
      setNote('#key-msg', 'The key was forgotten.', 'ok');
    } catch (err) {
      setNote('#key-msg', err.message, 'err');
    }
  }

  // ---- the bot editor
  const normalized = (text) => String(text || '').replace(/\r\n?/g, '\n').trim();

  function editorBot() {
    const editing = state.editing;
    const saved = editing.id ? botById(editing.id) : { builtin: '' };
    return { builtin: saved.builtin, color: editing.color, name: $('#bot-name').value };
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

  function openBotEditor(bot) {
    const used = state.bots.length;
    state.editing = { id: bot ? bot.id : null, color: bot ? bot.color : state.colors[used % state.colors.length] };
    $('#bot-title').textContent = bot ? 'Edit ' + bot.name : 'New bot';
    $('#bot-name').value = bot ? bot.name : '';
    $('#bot-model').value = bot ? bot.model : currentBot().model;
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
    try {
      await api('/api/bots/' + bot.id + '/delete', 'POST', {});
    } catch (err) {
      setNote('#bot-msg', err.message, 'err');
      return;
    }
    state.bots = state.bots.filter((b) => b.id !== bot.id);
    closeBotEditor();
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

  // ---- layout
  const wide = window.matchMedia('(min-width: 821px)');

  function toggleSidebar() {
    const app = $('#app');
    if (wide.matches) {
      app.classList.toggle('side-closed');
    } else {
      app.classList.toggle('side-open');
    }
  }

  // The closed side pill is a small lump on the edge: pressing it opens the pill again.
  function bindLump() {
    $('#sidebar').addEventListener('click', () => {
      const app = $('#app');
      const closed = wide.matches ? app.classList.contains('side-closed') : !app.classList.contains('side-open');
      if (closed) toggleSidebar();
    });
  }

  function closeSidebarOnNarrow() {
    if (!wide.matches) $('#app').classList.remove('side-open');
  }

  const anyModalOpen = () => !$('#settings').hidden || !$('#bot-editor').hidden || !$('#confirm').hidden
    || !$('#work-modal').hidden || !$('#welcome').hidden || !$('#agent-modal').hidden;

  function hasFiles(event) {
    return Array.from((event.dataTransfer && event.dataTransfer.types) || []).indexOf('Files') !== -1;
  }

  // ---- start-up
  // The header picker is for this chat. On the clean page it sets the model for new chats, and that
  // choice is kept on this PC between launches. A bot's own model is set in its editor.
  const DRAFT_KEY = 'aether.draftModel';

  function saveDraftModel(value) {
    try {
      localStorage.setItem(DRAFT_KEY, value);
    } catch (err) {
      // Storage can be off; the choice then lasts for this launch only.
    }
  }

  function restoreDraftModel() {
    let saved = '';
    try {
      saved = localStorage.getItem(DRAFT_KEY) || '';
    } catch (err) {
      saved = '';
    }
    const kept = state.models.some((m) => m.id === saved);
    // Nothing saved yet: the first model on this PC is the default (the Claude plan when there is no key).
    state.draftModel = kept ? saved : (state.hasKey ? (localModels()[0] || keylessModels()[0] || { id: '' }).id : bestKeyless());
  }

  async function setModel(value) {
    if (workActive()) {
      toast('Aether is working with this model. Press Stop on the work bar to change it.');
      setChrome();
      return;
    }
    if (!state.chat) {
      state.draftModel = value;
      saveDraftModel(value);
      updateKeyStatus();
      toast('New chats will use ' + modelLabel(value) + '.');
      return;
    }
    try {
      const updated = await api('/api/chats/' + state.chat.id + '/update', 'POST', { model: value });
      if (state.chat && state.chat.id === updated.id) state.chat.model = updated.model;
      updateKeyStatus();
      toast('This chat now uses ' + modelLabel(value) + '.');
    } catch (err) {
      toast(err.message);
      setChrome();
    }
  }

  function bindEvents() {
    $('#clear-chat').addEventListener('click', clearChat);
    $('#export-chat').addEventListener('click', exportChat);
    $('#work-folder-save').addEventListener('click', saveWorkFolder);
    $('#work-folder').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        saveWorkFolder();
      }
    });
    $('#mem-budget').addEventListener('change', (event) => saveMemoryBudget(event.target.value));
    $('#brief-on').addEventListener('change', (event) => saveMorningBrief({ enabled: event.target.checked }));
    $('#brief-time').addEventListener('change', briefTimeChanged);
    $('#brief-days').addEventListener('change', briefDaysChanged);
    bindWork();
    bindHearing();
    $('#head-bot').addEventListener('click', () => openBotEditor(currentBot()));
    $('#btn-sidebar').addEventListener('click', toggleSidebar);
    $('#btn-settings').addEventListener('click', () => { playSound('gear'); openSettings(); });
    $('#set-profile-save').addEventListener('click', saveSettingsProfile);
    wireSounds();
    $('#set-system').addEventListener('input', () => { updateSystemCount(); setNote('#set-system-msg', ''); });
    $('#set-system-save').addEventListener('click', () => saveSystemPrompt($('#set-system').value));
    $('#set-system-clear').addEventListener('click', () => { $('#set-system').value = ''; saveSystemPrompt(''); });
    $('#welcome-next').addEventListener('click', () => welcomeStep(1));
    $('#welcome-back').addEventListener('click', () => welcomeStep(-1));
    $('#welcome-skip').addEventListener('click', () => closeWelcome(false));
    $('#welcome-model').addEventListener('change', (event) => chooseWelcomeModel(event.target.value));
    $('#welcome-name').addEventListener('input', () => {
      const page = WELCOME_PAGES[welcomePage];
      $('#welcome-page-title').textContent = page.title();
      $('#welcome-say').textContent = page.say();
    });

    $('#welcome-reopen').addEventListener('click', () => {
      closeSettings();
      openWelcome();
    });
    for (const b of document.querySelectorAll('#connector-form .seg-btn')) {
      b.addEventListener('click', () => setConnKind(b.dataset.kind));
    }
    for (const b of document.querySelectorAll('#connector-form [data-example]')) {
      b.addEventListener('click', () => {
        const ex = CONN_EXAMPLES[b.dataset.example];
        setConnKind('stdio');
        $('#conn-name').value = ex.name;
        $('#conn-command').value = ex.command;
        $('#conn-args').value = ex.args;
        setNote('#conn-msg', 'Check the folder in the arguments, then press Add connector.');
      });
    }
    $('#connector-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      setNote('#conn-msg', '');
      const kind = connKind();
      try {
        const added = await api('/api/connectors', 'POST', {
          name: $('#conn-name').value,
          type: kind,
          command: $('#conn-command').value,
          args: $('#conn-args').value,
          url: $('#conn-url').value,
          token: $('#conn-token').value,
        });
        for (const id of ['name', 'command', 'args', 'url', 'token']) $('#conn-' + id).value = '';
        connOpen.add(added.id);
        await loadConnectors();
        setNote('#conn-msg', 'Added. Switch it on when you want Aether to use it.', 'ok');
      } catch (err) {
        setNote('#conn-msg', err.message, 'err');
      }
    });
    // Only the reader scrolling up un-sticks the thread. Redrawing the thread or a picture loading also moves it, so a
    // scroll counts only just after the reader used the wheel, touch, keys or the scrollbar.
    let lastTop = 0;
    let lastInput = 0;
    for (const type of ['wheel', 'touchstart', 'touchmove', 'keydown', 'mousedown']) {
      $('#thread').addEventListener(type, () => { lastInput = performance.now(); }, { passive: true });
    }
    $('#thread').addEventListener('scroll', () => {
      const top = $('#thread').scrollTop;
      if (nearBottom()) threadStuck = true;
      else if (top < lastTop && performance.now() - lastInput < 800) threadStuck = false;
      lastTop = top;
    }, { passive: true });
    $('#pin-close').addEventListener('click', closePinView);
    $('#pin-view').addEventListener('click', (event) => { if (event.target === $('#pin-view')) closePinView(); });
    $('#pin-form').addEventListener('submit', (event) => { event.preventDefault(); addPinComment(); });
    // how big the circles and their comments are, remembered
    const applyPinSize = (percent) => {
      const v = Math.max(70, Math.min(200, Math.round(percent / 10) * 10 || 100));
      document.documentElement.style.setProperty('--pin-scale', String(v / 100));
      $('#pin-size').value = String(v);
      $('#pin-size-out').textContent = v + '%';
      return v;
    };
    let savedPinSize = 100;
    try { savedPinSize = Number(localStorage.getItem('aether.pinSize')) || 100; } catch (err) { /* private window */ }
    applyPinSize(savedPinSize);
    $('#pin-size').addEventListener('input', () => {
      const v = applyPinSize(Number($('#pin-size').value));
      try { localStorage.setItem('aether.pinSize', String(v)); } catch (err) { /* not remembered */ }
    });
    $('#pin-cancel').addEventListener('click', () => { pinView.draft = null; $('#pin-form').hidden = true; drawPins(); });
    $('#pin-note').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); addPinComment(); }
    });
    $('#pin-send').addEventListener('click', sendPins);
    $('#zoom-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      setNote('#zoom-msg', '');
      try {
        await api('/api/zoom/join', 'POST', { link: $('#zoom-link').value });
        setNote('#zoom-msg', 'Asked Zoom to join. Press Join in the Zoom window if it asks.', 'ok');
      } catch (err) {
        setNote('#zoom-msg', err.message, 'err');
      }
    });
    $('#chat-title').addEventListener('dblclick', renameTitle);
    $('#model-select').addEventListener('change', (event) => setModel(event.target.value));
    $('#model-tabs').addEventListener('click', (event) => {
      const button = event.target.closest('button[data-tab]');
      if (!button) return;
      state.modelTab = button.dataset.tab;
      const current = state.chat ? state.chat.model : state.draftModel || currentBot().model;
      fillModelPicker(current);
      const select = $('#model-select');
      // Opening the other tab picks its first model (when it has one) so the tab and the model never disagree.
      if (!select.disabled && select.value && select.value !== current) setModel(select.value);
    });

    const input = $('#input');
    input.addEventListener('input', () => { autosize(); syncSendButton(); });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        send();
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
      if (state.busy && !($('#input').value.trim() || state.pending.length)) {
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
      } else if (!$('#welcome').hidden) {
        return; // the welcome is a full-screen step: only Next, Back or Skip move it
      } else if (!$('#limit-modal').hidden) {
        $('#limit-close').click();
      } else if (!$('#dash-modal').hidden) {
        $('#dash-close').click();
      } else if (!$('#rules-modal').hidden) {
        closeRules();
      } else if (!$('#agent-modal').hidden) {
        closeAgent();
      } else if (!$('#work-modal').hidden) {
        closeWorkModal();
      } else if (!$('#bot-editor').hidden) {
        closeBotEditor();
      } else if (!$('#settings').hidden) {
        closeSettings();
      } else {
        closeSidebarOnNarrow();
      }
    });
    // On a narrow window the side list floats over the chat: a click elsewhere closes it.
    document.addEventListener('pointerdown', (event) => {
      if (wide.matches || !$('#app').classList.contains('side-open')) return;
      if (event.target.closest('#sidebar, #btn-sidebar, .modal')) return;
      closeSidebarOnNarrow();
    });
  }

  // ---- the first-run welcome: a few short pages, reopened from Settings
  const WELCOME_KEY = 'aether.welcome.hidden';
  // Each page is a planet on the orbit. Titles and text can use the name typed on the first page, so the welcome
  // gets more personal as it goes. Planet icons are small SVG paths (24 x 24).
  const WELCOME_PAGES = [
    { planet: null, hue: [95, 243, 214], icon: '',
      title: () => "Hi, I'm Aether",
      say: () => (welcomeName() ? 'Hi ' + welcomeName() + '!' : 'Hi there!'),
      text: () => "I live on this PC. Your chats, bots and key stay here with me. Before we start, I would like to know who I'm talking to. What should I call you?",
      control: 'name' },
    { planet: 'You', hue: [255, 207, 112], icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 8c0-4 4-6 8-6s8 2 8 6',
      title: () => (welcomeName() ? 'Nice to meet you, ' + welcomeName() : 'Nice to meet you'),
      say: () => 'Tell me about you',
      text: () => 'What will we mostly do together, and how do you like my replies? I use this to shape every answer. Everything is optional and stays on this PC. Settings can change it later.',
      control: 'about' },
    { planet: 'Brain', hue: [124, 245, 160], icon: 'M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3M7 6h10v12H7z',
      title: () => 'Choose my brain',
      say: () => 'Which model?',
      text: () => (welcomeName() ? welcomeName() + ', choose' : 'Choose') + ' the model I think with. Models on this PC need no key. To use Claude, '
        + 'paste your Anthropic key in Settings, where it is encrypted for your Windows account.',
      control: 'model' },
    { planet: 'Look', hue: [255, 150, 190], icon: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.4-2.2-.6-1.2.2-2.3 1.6-2.3H17a4 4 0 0 0 4-4c0-5-4-9.5-9-9.5zM7.5 11a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm3-3.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm4.5 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
      title: () => 'Pick my look',
      say: () => 'How should I look?',
      text: () => 'Choose a theme and an orb. They are separate, so any orb goes with any theme. The whole window changes as you tap, so you see each one live. Settings can change it later.',
      control: 'look' },
    { planet: 'Connect', hue: [77, 141, 255], icon: 'M9 7V3M15 7V3M7 7h10v5a5 5 0 0 1-10 0zM12 17v4',
      title: () => 'Connectors',
      say: () => 'Plug me in',
      text: () => 'Connectors are apps and servers of your own that I can use. '
        + 'You add them later in Settings, under Connectors. The welcome stays until you press Done or Skip.' },
    { planet: 'Dot', hue: [143, 194, 255], icon: 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z',
      title: () => 'The blue dot',
      say: () => 'Watch the dot',
      text: () => 'The blue dot at the top of the window shows what I am doing. It waves while a reply is being '
        + 'written and rests when I am ready. For a big job, press the circle-arrow button next to the message box: '
        + 'I then keep working on my own until the timer ends or you press Stop. The microphone button '
        + 'lets you talk instead of typing.' },
  ];
  // Pages that have a planet on the orbit (the first page, Hello, is just Aether itself).
  const ORBIT = WELCOME_PAGES.map((p, i) => (p.planet ? i : -1)).filter((i) => i >= 0);
  let welcomePage = 0;
  let welcomeGreetAfter = false;
  let stageRaf = 0;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function welcomeHidden() {
    try {
      return localStorage.getItem(WELCOME_KEY) === '1';
    } catch (err) {
      return false;
    }
  }

  function setWelcomeHidden(on) {
    try {
      localStorage.setItem(WELCOME_KEY, on ? '1' : '0');
    } catch (err) {
      // Storage is off: the welcome simply shows again next time.
    }
  }

  // The first word of the typed name, trimmed and cut short, so a long answer cannot break a heading.
  function welcomeName() {
    const input = $('#welcome-name');
    const word = ((input && input.value) || '').trim().split(/\s+/)[0] || '';
    return word.length > 20 ? word.slice(0, 20) : word;
  }

  function buildPlanets() {
    const box = $('#welcome-planets');
    if (box.childElementCount === ORBIT.length) return;
    const ns = 'http://www.w3.org/2000/svg';
    box.replaceChildren(...ORBIT.map((i) => {
      const page = WELCOME_PAGES[i];
      const planet = el('div', 'planet');
      const [r, g, b] = page.hue;
      planet.style.setProperty('--hue', r + ',' + g + ',' + b);
      const ball = el('span', 'planet-ball');
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', page.icon);
      svg.appendChild(path);
      ball.appendChild(svg);
      planet.append(ball, el('span', 'planet-name', page.planet));
      planet.dataset.index = String(i);
      return planet;
    }));
  }

  // The planets orbit the core all the time. Each one drifts round the tilted ring on its own phase; the current page's
  // planet glides to the front (bottom of the ring), grows and lights up, and lets go again when the page changes.
  // Planets on the far side shrink, dim and pass behind the core; near-side ones pass in front of it.
  const planetPull = [];     // 0 = free on the ring, 1 = held at the front, per planet
  let stagePhase = 0;        // how far the ring has turned, in turns
  let stageLast = 0;

  function shortestTurn(delta) {
    return delta - Math.round(delta / (Math.PI * 2)) * Math.PI * 2;
  }

  function placePlanets() {
    const stage = document.querySelector('.welcome-stage');
    if (!stage) return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    const k = Math.min(w / 500, h / 280);
    // The ring is stretched to the stage so the scene runs nearly edge to edge on a wide window.
    const kx = Math.max(k, Math.min(w / 500 * 0.98, k * 1.8));
    const ky = Math.min(k * 1.25, h / 280);
    const svg = document.querySelector('.stage-rings');
    if (svg) {
      svg.setAttribute('viewBox', (-w / 2).toFixed(1) + ' ' + (-h / 2).toFixed(1) + ' ' + w + ' ' + h);
      const set = (sel, rx, ry) => { const e = svg.querySelector(sel); if (e) { e.setAttribute('rx', rx.toFixed(1)); e.setAttribute('ry', ry.toFixed(1)); } };
      set('.ring-a', 215 * kx, 82 * ky);
      set('.ring-b', 150 * kx, 57 * ky);
    }
    const tilt = (-9 * Math.PI) / 180;
    const count = ORBIT.length;
    const planets = $('#welcome-planets').children;
    const big = Math.max(1, Math.min(1.9, k * 0.85));
    const core = stage.querySelector('.stage-core');
    // The planet of the current page leaves the ring, moves to the middle of the orbit and grows to the core's size;
    // the core steps back behind it.
    const centerScale = core ? Math.max(2.4, (core.clientWidth * 1.05) / 40) : 4;
    let hold = 0;
    for (let n = 0; n < planets.length; n++) {
      const i = n;   // slot on the ring
      const page = ORBIT[n];
      const pull = planetPull[page] || 0;
      const ease = pull * pull * (3 - 2 * pull);
      hold = Math.max(hold, ease);
      const ang = ((i / count) + stagePhase) * Math.PI * 2 + Math.PI / 2;
      const ex = Math.cos(ang) * 215 * kx;
      const ey = Math.sin(ang) * 82 * ky;
      const ringX = ex * Math.cos(tilt) - ey * Math.sin(tilt);
      const ringY = ex * Math.sin(tilt) + ey * Math.cos(tilt);
      const x = ringX * (1 - ease);
      const y = ringY * (1 - ease);
      const depth = (Math.sin(ang) + 1) / 2;                       // 0 at the back, 1 at the front
      const ringScale = (0.5 + depth * 0.62) * big;
      const scale = ringScale + (centerScale - ringScale) * ease;
      const node = planets[n];
      node.style.transform = 'translate(calc(-50% + ' + x.toFixed(1) + 'px), calc(-50% + ' + y.toFixed(1) + 'px)) scale(' + scale.toFixed(3) + ')';
      node.style.zIndex = ease > 0.02 ? '30' : String(depth > 0.5 ? 10 + Math.round(depth * 10) : Math.round(depth * 10));
      node.style.opacity = String((((0.55 + depth * 0.45) * (1 - ease)) + ease).toFixed(3));
      node.style.setProperty('--lab', String((1 - ease).toFixed(2)));   // the name hides while the planet is big in the middle
      node.classList.toggle('on', page === welcomePage);
    }
    if (core) {
      core.style.opacity = String((1 - 0.85 * hold).toFixed(3));
      core.style.transform = 'translate(-50%, -50%) scale(' + (1 - 0.12 * hold).toFixed(3) + ')';
    }
  }

  function stageLoop(now) {
    stageRaf = 0;
    if ($('#welcome').hidden) return;
    const dt = Math.min(0.05, stageLast ? (now - stageLast) / 1000 : 0.016);
    stageLast = now;
    const calm = reducedMotion.matches;
    if (!calm) stagePhase = (stagePhase + dt * 0.055) % 1;         // about 18 seconds a lap
    for (let i = 0; i < WELCOME_PAGES.length; i++) {
      const goal = i === welcomePage ? 1 : 0;
      planetPull[i] = calm ? goal : (planetPull[i] || 0) + (goal - (planetPull[i] || 0)) * (1 - Math.exp(-dt * 3.2));
    }
    placePlanets();
    if (!calm) stageRaf = requestAnimationFrame(stageLoop);
  }

  function startStage() {
    stageLast = 0;
    if (!stageRaf) stageRaf = requestAnimationFrame(stageLoop);
  }

  function renderWelcome() {
    const page = WELCOME_PAGES[welcomePage];
    const last = welcomePage === WELCOME_PAGES.length - 1;
    $('#welcome-count').textContent = 'Step ' + (welcomePage + 1) + ' of ' + WELCOME_PAGES.length;
    $('#welcome-page-title').textContent = page.title();
    $('#welcome-page-text').textContent = page.text();
    $('#welcome-say').textContent = page.say();
    $('#welcome-back').disabled = welcomePage === 0;
    $('#welcome-next').textContent = last ? 'Done' : 'Next';
    $('#welcome-never-wrap').hidden = !last;  // the "don't show again" choice is only offered on the last page
    const control = page.control || '';
    $('#welcome-control').hidden = !control;
    $('#welcome-model-wrap').hidden = control !== 'model';
    $('#welcome-tools').hidden = true;
    $('#welcome-look-wrap').hidden = control !== 'look';
    if (control === 'look') fillWelcomeLook();
    $('#welcome-name-wrap').hidden = control !== 'name';
    $('#welcome-profile-wrap').hidden = control !== 'about';
    if (control === 'model') fillWelcomeModels();
    // The step marks: one small pip per page, the current one lit.
    $('#welcome-dots').replaceChildren(...WELCOME_PAGES.map((_, i) => el('span', 'welcome-dot' + (i === welcomePage ? ' on' : ''))));
    buildPlanets();
    // A new page fades its words in once.
    const body = document.querySelector('.welcome-body');
    body.classList.remove('turn');
    void body.offsetWidth;
    body.classList.add('turn');
    startStage();
  }

  // The look page: theme and orb are separate choices; each tap applies at once, so the window itself is the preview.
  function fillWelcomeLook() {
    const L2 = window.AetherLook;
    const themes = $('#welcome-themes'), orbs = $('#welcome-orbs');
    if (!L2 || !themes) return;
    const make = (label, on, attr, value, sw) => {
      const b = el('button', 'look-chip' + (on ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.dataset[attr] = value;
      if (sw) { const d = el('i', 'look-dot'); d.style.background = sw; b.appendChild(d); }
      b.appendChild(document.createTextNode(label));
      return b;
    };
    const paint = () => {
      const cur = L2.get();
      themes.replaceChildren(...L2.themes.map((t) => make(t.name, t.id === cur.theme, 'theme', t.id, t.sw)));
      orbs.replaceChildren(...L2.orbs.map((o) => make(o[1], o[0] === cur.orb, 'orb', o[0])));
      const t = L2.themes.find((x) => x.id === cur.theme);
      $('#welcome-look-note').textContent = t ? t.hint : '';
      const auto = { aurora: 'water', inkwell: 'pencil', notebook: 'pencil', chalk: 'chalk', crayon: 'crayon', blueprint: 'blueprint' };
      document.querySelector('.core-ball').dataset.orb = cur.orb === 'auto' ? (auto[cur.theme] || 'water') : cur.orb;
    };
    if (!themes.dataset.bound) {
      themes.dataset.bound = '1';
      themes.addEventListener('click', (e) => { const c = e.target.closest('[data-theme]'); if (c) { L2.set({ theme: c.dataset.theme }); paint(); } });
      orbs.addEventListener('click', (e) => { const c = e.target.closest('[data-orb]'); if (c) { L2.set({ orb: c.dataset.orb }); paint(); } });
    }
    paint();
  }

  // The About you answers: read from the saved settings once when the welcome opens (so Back never loses typing),
  // and saved when the person moves on.
  async function fillWelcomeProfile() {
    let profile = {};
    try {
      const data = await api('/api/settings');
      profile = data.profile || {};
    } catch (err) {
      profile = {};
    }
    $('#welcome-name').value = profile.name || '';
    $('#welcome-use').value = profile.use || '';
    for (const box of document.querySelectorAll('input[name="welcome-style"]')) {
      box.checked = box.value === profile.style;
    }
    renderWelcome();   // the name may now be known, so the words say it
  }

  // Returns false when the answers could not be saved, so the welcome stays on this page.
  async function saveWelcomeProfile() {
    const picked = document.querySelector('input[name="welcome-style"]:checked');
    const profile = {
      name: $('#welcome-name').value.trim(),
      use: $('#welcome-use').value.trim(),
      style: picked ? picked.value : '',
    };
    try {
      await api('/api/settings', 'POST', { profile });
      return true;
    } catch (err) {
      toast(err.message);
      return false;
    }
  }

  // The model picker inside the welcome: the same list as the composer's, local models first. Choosing one saves it
  // the same way the composer does, so the first chat uses it.
  function fillWelcomeModels() {
    const select = $('#welcome-model');
    const pairs = state.models.map((m) => [m.id, modelText(m)]);
    if (!pairs.length) pairs.push(['', 'No model on this PC yet']);
    fillSelect(select, pairs);
    markUnsupported(select);
    const current = state.draftModel || (localModels()[0] || {}).id || '';
    select.value = current;
  }

  async function chooseWelcomeModel(value) {
    if (!value) return;
    await setModel(value);
    // The welcome's pick is also the model for the next chat, so it is saved even though the one chat already exists.
    state.draftModel = value;
    saveDraftModel(value);
    if (!state.chat) fillModelPicker(value);
    updateKeyStatus();
  }

  // ---- Setting Up Your Aether: a read-only look for notes on how the person likes to work (first run only)
  const setup = { started: false, done: null, timer: 0 };
  function startNotesScan() {
    if (setup.started) return;
    setup.started = true;
    api('/api/notes_scan', 'POST', {}).catch(() => { setup.done = { found: [], summary: '' }; });
  }
  async function pollNotesScan() {
    try {
      const r = await api('/api/notes_scan');
      if (r.done && !r.running) { setup.done = r; return true; }
    } catch (err) {
      setup.done = { found: [], summary: '' };
      return true;
    }
    return false;
  }
  // Shows the screen while the look runs (at most 15 s), then the review. Resolves when the person has chosen.
  function runSetup() {
    return new Promise((resolve) => {
      if (!setup.started) return resolve();
      const screen = $('#setup-screen');
      const fill = $('#setup-fill');
      let shown = 0;
      screen.hidden = false;
      const finish = async (save) => {
        clearInterval(setup.timer);
        if (save) {
          const picked = $('#setup-text').value.trim();
          if (picked) {
            try {
              const cur = (await api('/api/settings')).profile || {};
              await api('/api/settings', 'POST', { profile: Object.assign({}, cur, { notes: picked }) });
            } catch (err) { toast(err.message); }
          }
        }
        screen.hidden = true;
        resolve();
      };
      const review = (r) => {
        const found = (r && r.found) || [];
        if (!found.length) { finish(false); return; }
        $('#setup-title').textContent = 'Here is what I found';
        $('#setup-sub').textContent = 'These notes are about how you like to work.';
        $('.setup-screen .up-bar').hidden = true;
        const list = $('#setup-list');
        list.replaceChildren(...found.map((f, i) => {
          const li = document.createElement('li');
          const lab = document.createElement('label');
          const box = document.createElement('input');
          box.type = 'checkbox'; box.checked = true; box.dataset.i = String(i);
          const name = document.createElement('strong'); name.textContent = f.name;
          const where = document.createElement('small'); where.textContent = f.path;
          lab.append(box, name, where);
          li.appendChild(lab);
          return li;
        }));
        const rebuild = () => {
          const keep = Array.from(list.querySelectorAll('input:checked')).map((b) => found[Number(b.dataset.i)]);
          const lines = [];
          for (const f of keep) for (const l of String(f.excerpt || '').split('\n')) {
            const t = l.trim().replace(/^[-*]\s*/, '');
            if (t.length >= 12 && t.length <= 200 && !t.startsWith('#') && !t.startsWith('```') && !t.startsWith('---') && lines.length < 40) lines.push('- ' + t);
          }
          $('#setup-text').value = lines.join('\n').slice(0, 1500);
        };
        $('#setup-text').value = (r.summary || '').slice(0, 1500);
        list.onchange = rebuild;
        $('#setup-review').hidden = false;
        $('#setup-use').hidden = false;
        $('#setup-skip').textContent = 'Skip';
      };
      $('#setup-use').onclick = () => finish(true);
      $('#setup-skip').onclick = () => finish(false);
      const tick = async () => {
        shown += 1;
        fill.style.width = Math.min(92, 8 + shown * 6) + '%';
        if (setup.done || (await pollNotesScan())) {
          clearInterval(setup.timer);
          fill.style.width = '100%';
          setTimeout(() => review(setup.done), 250);
        } else if (shown > 50) {  // 15 s: stop looking, carry on without notes
          clearInterval(setup.timer);
          finish(false);
        }
      };
      setup.timer = setInterval(tick, 300);
      tick();
    });
  }

  function openWelcome() {
    startNotesScan();
    welcomePage = 0;
    for (let i = 0; i < WELCOME_PAGES.length; i++) planetPull[i] = i === 0 ? 1 : 0;
    $('#welcome-never').checked = welcomeHidden();
    renderWelcome();
    $('#welcome').hidden = false;
    fillWelcomeProfile();
    placePlanets();
    startStage();
    const name = $('#welcome-name');
    if (name) name.focus();
  }

  // The welcome only starts on a real first run (see boot). Done saves the box's choice; Skip counts as seen. A first chat that waited for the welcome greets once it closes.
  function closeWelcome(save) {
    if ($('#welcome').hidden) return;
    $('#welcome').hidden = true;
    // Skip counts as seen. Done keeps the box's choice (and a saved name means it never comes back anyway).
    setWelcomeHidden(save ? $('#welcome-never').checked : true);
    if (welcomeGreetAfter) {
      welcomeGreetAfter = false;
      // The look for notes finishes first (the screen says "Setting Up Your Aether"), then the first hello knows them.
      runSetup().then(() => greetNewChat());
    }
  }

  async function welcomeStep(delta) {
    if (delta > 0 && welcomePage === WELCOME_PAGES.length - 1) {
      saveWelcomeProfile();
      closeWelcome(true);
      return;
    }
    // The answers are saved in the background, so the next page shows at once.
    if (delta > 0 && ['name', 'about'].includes(WELCOME_PAGES[welcomePage].control)) saveWelcomeProfile();
    welcomePage = Math.min(WELCOME_PAGES.length - 1, Math.max(0, welcomePage + delta));
    renderWelcome();
  }

  // ---- tools: the switches Settings and the welcome share
  const TOOLS_RISKY_TEXT = {
    zoom_join: 'Let Aether open Zoom meetings from links you give it? It joins as you, through the Zoom app on this PC, and Zoom may turn your microphone on.',
    write_file: 'Let Aether write and change files in its work folder? It cannot reach anything outside that folder.',
    run_command: 'Let Aether run commands on this PC? They run hidden, in its work folder, and are stopped after a time limit. '
      + 'A command can change anything your Windows account can, so only switch this on when you trust the model.',
  };
  let toolsData = null;

  function toolItem(tool) {
    const row = el('li');
    const label = el('label', 'tool');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !!tool.on;
    box.dataset.tool = tool.name;
    const text = el('span', 'tool-text');
    text.append(el('strong', '', tool.label), el('span', '', tool.about));
    label.append(box, text);
    if (tool.risky) label.appendChild(el('span', 'tool-tag', 'Changes things'));
    box.addEventListener('change', () => switchTool(tool, box));
    row.appendChild(label);
    return row;
  }

  function renderTools() {
    const tools = (toolsData && toolsData.tools) || [];
    for (const sel of ['#tool-list', '#welcome-tools']) {
      const list = $(sel);
      if (!tools.length) {
        list.replaceChildren(el('li', 'muted small', 'The tool list could not be loaded. Close this and try again.'));
      } else {
        list.replaceChildren(...tools.map(toolItem));
      }
    }
    const folder = $('#work-folder');
    if (toolsData && document.activeElement !== folder) {
      folder.value = toolsData.workFolder || '';
      folder.placeholder = toolsData.defaultWorkFolder || '';
    }
  }

  async function loadTools() {
    try {
      toolsData = await api('/api/tools');
      setNote('#tools-msg', '');
    } catch (err) {
      toolsData = null;
      setNote('#tools-msg', err.message, 'err');
    }
    renderTools();
    return toolsData;
  }

  async function switchTool(tool, box) {
    const on = box.checked;
    if (on && tool.risky) {
      const ok = await confirmBox(TOOLS_RISKY_TEXT[tool.name] || 'Switch on ' + tool.label + '?', 'Switch on');
      if (!ok) {
        box.checked = false;
        return;
      }
    }
    try {
      toolsData = await api('/api/tools', 'POST', { on: { [tool.name]: on } });
      setNote('#tools-msg', tool.label + (on ? ' is on.' : ' is off.'), 'ok');
    } catch (err) {
      box.checked = !on;
      setNote('#tools-msg', err.message, 'err');
      toast(err.message);
    }
    renderTools();
  }

  async function saveWorkFolder() {
    const value = $('#work-folder').value.trim();
    try {
      toolsData = await api('/api/tools', 'POST', { workFolder: value });
      setNote('#tools-msg', value ? 'Saved. The file and command tools now work in that folder.'
        : 'Back to the default folder.', 'ok');
      $('#work-folder').blur();
      renderTools();
    } catch (err) {
      setNote('#tools-msg', err.message, 'err');
    }
  }

  // ---- memory budget for models on this PC
  async function loadMemoryBudget() {
    try {
      const data = await api('/api/settings');
      $('#mem-budget').value = String(data.memoryBudgetMb);
      setNote('#mem-msg', '');
    } catch (err) {
      setNote('#mem-msg', err.message, 'err');
    }
  }

  async function saveMemoryBudget(value) {
    try {
      const data = await api('/api/settings', 'POST', { memoryBudgetMb: Number(value) });
      $('#mem-budget').value = String(data.memoryBudgetMb);
      setNote('#mem-msg', 'Saved. The next reply from a model on this PC uses it.', 'ok');
    } catch (err) {
      setNote('#mem-msg', err.message, 'err');
      loadMemoryBudget();
    }
  }

  // ---- morning brief: on or off, and the time it is written
  function showBrief(brief) {
    $('#brief-on').checked = !!brief.enabled;
    const hour = String(brief.hour).padStart(2, '0');
    const minute = String(brief.minute).padStart(2, '0');
    $('#brief-time').value = hour + ':' + minute;
    const days = Array.isArray(brief.days) ? brief.days : [0, 1, 2, 3, 4, 5, 6];
    for (const box of document.querySelectorAll('#brief-days input[data-day]')) {
      box.checked = days.includes(Number(box.dataset.day));
    }
  }

  function briefDaysChanged() {
    const days = [];
    for (const box of document.querySelectorAll('#brief-days input[data-day]')) {
      if (box.checked) days.push(Number(box.dataset.day));
    }
    days.sort((a, b) => a - b);
    saveMorningBrief({ days });
  }

  async function loadMorningBrief() {
    try {
      const data = await api('/api/settings');
      if (data.morningBrief) showBrief(data.morningBrief);
    } catch (err) {
      setNote('#brief-msg', err.message, 'err');
    }
  }

  async function saveMorningBrief(change) {
    try {
      const data = await api('/api/settings', 'POST', { morningBrief: change });
      if (data.morningBrief) showBrief(data.morningBrief);
      const none = data.morningBrief && Array.isArray(data.morningBrief.days) && !data.morningBrief.days.length;
      if (none) setNote('#brief-msg', 'Saved. No days are picked, so no brief will be written.', 'ok');
      else setNote('#brief-msg', 'Saved.', 'ok');
    } catch (err) {
      setNote('#brief-msg', err.message, 'err');
      loadMorningBrief();
    }
  }

  function briefTimeChanged() {
    const value = $('#brief-time').value;
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (!match) {
      setNote('#brief-msg', 'Pick a time, such as 08:00.', 'err');
      loadMorningBrief();
      return;
    }
    saveMorningBrief({ hour: Number(match[1]), minute: Number(match[2]) });
  }

  // ---- "what's new": after an update Aether offers to explain it. The explanation is the model's own words
  // (it reads the build's change list through the whats_new tool); nothing here is a fixed message.
  function checkNewBuild() {
    const build = state.build;
    if (!build) return;
    let seen = null;
    try { seen = localStorage.getItem('aether.lastBuild'); } catch (e) { /* storage blocked: treat as seen */ return; }
    try { localStorage.setItem('aether.lastBuild', build); } catch (e) { return; }
    const hasChat = !!(state.chat && state.chat.messages && state.chat.messages.some((m) => !m.hidden && !m.note));
    if (!seen || seen === build || !hasChat) return;  // first launch, same build, or a brand new chat: nothing to announce
    const pill = $('#whatsnew-pill');
    pill.hidden = false;
    $('#whatsnew-close').onclick = () => { pill.hidden = true; };
    $('#whatsnew-ask').onclick = () => {
      pill.hidden = true;
      askWhatsNew();
    };
  }

  function askWhatsNew() {
    if (state.busy) { toast('Wait for the reply to finish first.'); return; }
    const input = $('#input');
    input.value = "What's new in this update?";
    autosize();
    send();
  }

  // ---- save a copy of the chat as a Markdown file
  function chatAsMarkdown(chat) {
    const bot = currentBot();
    const lines = ['# ' + (chat.title || 'Aether chat'), '', 'Saved from Aether on ' + new Date().toLocaleString() + '.', ''];
    for (const m of chat.messages) {
      if (m.hidden) continue;
      lines.push(m.role === 'user' ? '## You' : '## ' + bot.name, '');
      if (m.attachments && m.attachments.length) {
        lines.push('(' + m.attachments.length + (m.attachments.length === 1 ? ' image)' : ' images)'), '');
      }
      if (m.text) lines.push(m.text, '');
      if (m.error) lines.push('> Error: ' + m.error, '');
      if (m.stopped) lines.push('_Stopped._', '');
    }
    return lines.join('\n');
  }

  function exportChat() {
    const chat = state.chat;
    if (!chat || !chat.messages.some((m) => !m.hidden)) {
      toast('There is nothing in the chat to save yet.');
      return;
    }
    const blob = new Blob([chatAsMarkdown(chat)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = el('a');
    const day = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = 'aether-chat-' + day + '.md';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Saved a copy to your Downloads folder.');
  }

  // ---- work mode: Aether keeps working on a goal, step after step, until the timer ends or Stop
  const WORK_TIME_KEY = 'aether.work.minutes';
  const WORK_CLOSED_KEY = 'aether.work.closed';
  const WORK_TIMES = [[15, '15 min'], [30, '30 min'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours'], [480, '8 hours'],
    [0, 'Until I stop it']];
  const WORK_TITLES = {
    working: 'Working', stopped: 'Stopped', finished: 'Time is up', stuck: 'Stuck', failed: 'Stopped by an error',
  };
  const work = { data: null, offset: 0, poll: 0, tick: 0, steps: -1, inStep: false, minutes: 60, live: null };

  function workActive() {
    return !!(work.data && work.data.active);
  }

  function clockText(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    const two = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + two(m) + ':' + two(sec) : m + ':' + two(sec);
  }

  function savedWorkMinutes() {
    try {
      const value = Number(localStorage.getItem(WORK_TIME_KEY));
      if (WORK_TIMES.some((t) => t[0] === value) && localStorage.getItem(WORK_TIME_KEY) !== null) return value;
    } catch (err) {
      // Storage is off: the default is used.
    }
    return 60;
  }

  function renderWorkTimes() {
    const box = $('#work-times');
    box.replaceChildren(...WORK_TIMES.map(([minutes, label]) => {
      const chip = el('button', 'time-chip', label);
      chip.dataset.short = label === 'Until I stop it' ? '\u221e' : label.replace(' min', 'm').replace(/ hours?/, 'h');
      chip.title = label;
      chip.type = 'button';
      chip.setAttribute('role', 'radio');
      chip.setAttribute('aria-checked', String(minutes === work.minutes));
      chip.addEventListener('click', () => {
        work.minutes = minutes;
        renderWorkTimes();
      });
      return chip;
    }));
  }

  async function openWorkModal(goal) {
    if (state.busy) {
      toast('Wait for the reply to finish, or press Stop first.');
      return;
    }
    if (workActive()) {
      toast('Aether is already working. The bar above the message box shows how it is going.');
      return;
    }
    if (!canChat()) {
      openSettings(keylessModels().length ? 'Add your API key, or pick a model on this PC, before Aether can work.' : NO_KEY_HELP);
      return;
    }
    const typed = $('#input').value.trim();
    $('#work-goal-input').value = goal || typed || (work.data && work.data.goal) || '';
    work.minutes = savedWorkMinutes();
    renderWorkTimes();
    setNote('#work-msg', '');
    $('#work-tools-line').textContent = 'Checking which tools are on...';
    $('#work-modal').hidden = false;
    placeWorkPopover();
    setTimeout(() => { placeWorkPopover(); $('#work-goal-input').focus(); }, 30);
    const data = await loadTools();
    const on = data ? data.tools.filter((t) => t.on).map((t) => t.label) : [];
    $('#work-tools-line').textContent = on.length
      ? 'Tools it can use: ' + on.join(', ') + '. Change them in Settings.'
      : 'No tools are on, so Aether can only think and write. Switch some on in Settings.';
  }

  // Keep working is a glass popover that opens right above the paperclip and timer buttons, so the chat stays readable behind it.
  function placeWorkPopover() {
    const modal = $('#work-modal'), card = modal.querySelector('.modal-card');
    const composer = $('#composer'), anchor = $('#btn-attach');
    const c = composer && composer.getBoundingClientRect(), a = anchor && anchor.getBoundingClientRect();
    if (modal.hidden || !c || !a || !c.width) { card.style.left = card.style.bottom = card.style.maxHeight = ''; modal.classList.remove('popover'); return; }
    modal.classList.add('popover');
    growWorkGoal();
    const width = Math.min(window.innerWidth - 16, Math.max(320, Math.min(400, Math.round(c.width * 0.4))));
    card.style.width = width + 'px';
    card.style.left = Math.max(8, Math.min(a.left - 12, window.innerWidth - width - 8)) + 'px';
    card.style.bottom = Math.max(8, window.innerHeight - c.top + 10) + 'px';
    card.style.maxHeight = Math.max(160, c.top - 24) + 'px';
  }
  // The goal box is one line that grows as you type, up to four lines.
  function growWorkGoal() {
    const box = $('#work-goal-input');
    if (!$('#work-modal').classList.contains('popover')) { box.rows = 5; box.style.height = ''; return; }
    box.rows = 1;
    box.style.height = 'auto';
    box.style.height = Math.min(130, Math.max(40, box.scrollHeight + 2)) + 'px';
  }
  window.addEventListener('resize', () => { if (!$('#work-modal').hidden) placeWorkPopover(); });

  function closeWorkModal() {
    $('#work-modal').hidden = true;
    $('#work-modal').classList.remove('show-info');
    $('#work-info').setAttribute('aria-expanded', 'false');
    const card = $('#work-modal .modal-card');
    card.style.left = card.style.bottom = card.style.maxHeight = card.style.width = '';
  }

  async function startWork() {
    const goal = $('#work-goal-input').value.trim();
    if (!goal) {
      setNote('#work-msg', 'Say what Aether should work on.', 'err');
      $('#work-goal-input').focus();
      return;
    }
    const button = $('#work-start');
    button.disabled = true;
    try {
      const data = await api('/api/work/start', 'POST', { goal, minutes: work.minutes });
      try {
        localStorage.setItem(WORK_TIME_KEY, String(work.minutes));
        localStorage.removeItem(WORK_CLOSED_KEY);
      } catch (err) {
        // Storage is off: nothing to remember.
      }
      if ($('#input').value.trim() === goal) {
        $('#input').value = '';
        autosize();
      }
      closeWorkModal();
      applyWork(data);
      toast(work.minutes ? 'Aether is working. It stops by itself when the time is up.' : 'Aether is working until you press Stop.');
    } catch (err) {
      setNote('#work-msg', err.message, 'err');
      if (err.code === 'no_key') openSettings('Add your API key, or pick a model on this PC, before Aether can work.');
    } finally {
      button.disabled = false;
    }
  }

  async function stopWork() {
    $('#work-stop').disabled = true;
    try {
      applyWork(await api('/api/work/stop', 'POST', {}));
      if (window.AetherOrb) window.AetherOrb.stop();
    } catch (err) {
      toast(err.message);
    } finally {
      $('#work-stop').disabled = false;
    }
  }

  async function extendWork(minutes) {
    try {
      applyWork(await api('/api/work/extend', 'POST', { minutes }));
      toast(minutes ? 'Added ' + minutes + ' minutes.' : 'No time limit now. Aether works until you press Stop.');
    } catch (err) {
      toast(err.message);
    }
  }

  async function sayToWork() {
    const input = $('#input');
    const text = input.value.trim();
    if (!text) return;
    if (state.pending.length) {
      toast('Images cannot be sent while Aether is working. Stop it first, or send text only.');
      return;
    }
    try {
      applyWork(await api('/api/work/say', 'POST', { text }));
      input.value = '';
      autosize();
      toast('Sent. Aether stops its step and answers you now.');
    } catch (err) {
      toast(err.message);
      if (err.code === 'not_working') {
        await pollWork();
      }
    }
  }

  function closeWorkBar() {
    try {
      if (work.data) localStorage.setItem(WORK_CLOSED_KEY, String(work.data.startedAt));
    } catch (err) {
      // Storage is off: the bar just closes for now.
    }
    $('#work-bar').hidden = true;
  }

  function closedRun() {
    try {
      return work.data && localStorage.getItem(WORK_CLOSED_KEY) === String(work.data.startedAt);
    } catch (err) {
      return false;
    }
  }

  // The step being written right now, shown live at the bottom of the chat like any reply.
  function workLiveNode(bot) {
    const node = pendingNode(bot);
    node.wrap.classList.add('work-step', 'work-live');
    const text = (work.data && work.data.live) || '';
    node.body.prepend(el('span', 'work-tag', 'Work step ' + ((work.data && work.data.steps) + 1)));
    if (text) {
      const dots = node.body.querySelector('.typing');
      if (dots) dots.remove();
      const md = el('div', 'md streaming');
      fillMd(md, text);
      node.body.appendChild(md);
    }
    return node.wrap;
  }

  function updateLive() {
    const inner = document.querySelector('#thread .thread-inner');
    const old = document.querySelector('#thread .work-live');
    if (!inner || !work.data || !work.data.inStep) {
      if (old) old.remove();
      return;
    }
    const follow = nearBottom();
    const text = work.data.live || '';
    const stepNo = String(work.data.steps + 1);
    // No empty "Work step" box with dots while nothing is written yet: the Working bar already says it is busy.
    if (!text) {
      if (old) old.remove();
      return;
    }
    // The card is built once per step and only its text is refreshed: replacing it every second made it flicker and
    // reset (the "refresh loop"): animations restarted, open tool rows folded, selected text was lost.
    if (old && old.dataset.step === stepNo) {
      if (old.dataset.live === text) return;
      let md = old.querySelector('.md.streaming');
      if (!md && text) {
        const dots = old.querySelector('.typing');
        if (dots) dots.remove();
        md = el('div', 'md streaming');
        old.querySelector('.reply-body').appendChild(md);
      }
      if (md) fillMd(md, text);
      old.dataset.live = text;
      if (follow) keepScrolled(true);
      return;
    }
    const node = workLiveNode(currentBot());
    node.dataset.step = stepNo;
    node.dataset.live = text;
    if (old) old.replaceWith(node);
    else inner.appendChild(node);
    if (follow) keepScrolled(true);
  }

  function renderWorkBar() {
    const data = work.data;
    const bar = $('#work-bar');
    const show = !!data && !!WORK_TITLES[data.status] && data.status !== 'idle' && (data.active || !closedRun());
    bar.hidden = !show;
    document.body.classList.toggle('working', workActive());
    $('#btn-work').classList.toggle('on', workActive());
    renderHearHint();
    if (!show) return;
    const active = data.active;
    bar.className = 'work-bar glass ' + data.status + (active ? '' : ' ended');
    $('#work-title').textContent = WORK_TITLES[data.status] || 'Working';
    const steps = data.steps === 1 ? '1 step' : data.steps + ' steps';
    $('#work-steps').textContent = (data.endsAt ? '' : 'no time limit · ') + steps + ' done';
    $('#work-goal').textContent = data.goal;
    $('#work-goal').title = data.goal;
    const last = data.notes && data.notes.length ? data.notes[data.notes.length - 1].summary : '';
    let line = '';
    if (!active) line = data.reason || '';
    else if (data.queued && data.queued.length) line = data.queued.length + ' message' + (data.queued.length === 1 ? '' : 's') + ' from you waiting for the next step';
    else if (last) line = 'Last step: ' + last;
    else line = data.inStep ? 'Writing the first step...' : 'Starting...';
    $('#work-last').textContent = line;
    $('#work-last').title = line;
    $('#work-more').hidden = !active || !data.endsAt;
    $('#work-nolimit').hidden = !active || !data.endsAt;
    $('#work-stop').hidden = !active;
    $('#work-again').hidden = active;
    $('#work-close').hidden = active;
    tickWork();
  }

  function tickWork() {
    const data = work.data;
    if (!data) return;
    const now = Date.now() + work.offset;
    const clock = $('#work-clock');
    if (!data.active) {
      clock.textContent = data.steps ? 'Ran ' + clockText(Math.max(0, (data.endedAt || now) - data.startedAt)) : '';
      clock.setAttribute('aria-label', 'How long it ran');
    } else if (data.endsAt) {
      clock.textContent = clockText(data.endsAt - now);
      clock.setAttribute('aria-label', 'Time left');
    } else {
      clock.textContent = clockText(now - data.startedAt);
      clock.setAttribute('aria-label', 'Time it has worked');
    }
  }

  function applyWork(data) {
    if (!data) return;
    const was = work.data;
    work.offset = data.now ? data.now - Date.now() : 0;
    if (was && was.active && !data.active) data.endedAt = data.now;
    else if (was && !was.active && !data.active && was.startedAt === data.startedAt) data.endedAt = was.endedAt;
    work.data = data;
    const stepsChanged = data.steps !== work.steps || (!!data.inStep) !== work.inStep || data.active !== (was && was.active);
    work.steps = data.steps;
    work.inStep = !!data.inStep;
    renderWorkBar();
    if (data.inStep && window.AetherOrb) window.AetherOrb.pulse();
    document.body.classList.toggle('thinking', state.busy || !!data.inStep);
    if (stepsChanged && state.chat) refreshChat(state.chat.id);
    else updateLive();
    schedulePoll();
  }

  function schedulePoll() {
    clearTimeout(work.poll);
    if (workActive()) work.poll = setTimeout(pollWork, 1000);
    clearInterval(work.tick);
    if (workActive()) work.tick = setInterval(tickWork, 500);
  }

  async function pollWork() {
    try {
      applyWork(await api('/api/work'));
    } catch (err) {
      // Aether may be busy or restarting: try again shortly while a run is on.
      clearTimeout(work.poll);
      if (workActive()) work.poll = setTimeout(pollWork, 3000);
    }
  }

  function bindWork() {
    $('#btn-work').addEventListener('click', () => openWorkModal());
    $('#work-start').addEventListener('click', startWork);
    $('#work-stop').addEventListener('click', stopWork);
    $('#work-more').addEventListener('click', () => extendWork(30));
    $('#work-nolimit').addEventListener('click', () => extendWork(0));
    $('#work-close').addEventListener('click', closeWorkBar);
    $('#work-again').addEventListener('click', () => openWorkModal(work.data && work.data.goal));
    $('#work-modal').addEventListener('click', (event) => {
      if (event.target.closest('[data-close]') || event.target === $('#work-modal')) closeWorkModal();
    });
    $('#work-goal-input').addEventListener('input', growWorkGoal);
    $('#work-info').addEventListener('click', () => {
      const on = $('#work-modal').classList.toggle('show-info');
      $('#work-info').setAttribute('aria-expanded', String(on));
      placeWorkPopover();
    });
    $('#work-goal-input').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        startWork();
      }
    });
  }

  // ---- hearing: the mic button records a clip, LFM3 Omni (in Ollama) writes it down, the words are sent
  const HEAR_SOURCE_KEY = 'aether.hear.source';
  const HEAR_ALWAYS_KEY = 'aether.hear.always';
  const hear = { state: 'idle', id: 0, poll: 0, always: false, seconds: 0, waitTimer: 0, failures: 0, monitor: false, wakeClip: false, gate: null };

  function hearSource() {
    try {
      return localStorage.getItem(HEAR_SOURCE_KEY) === 'system' ? 'system' : 'mic';
    } catch (err) {
      return 'mic';
    }
  }

  function renderHearHint() {
    const button = $('#btn-hear');
    const rec = hear.state === 'recording';
    const writing = hear.state === 'transcribing';
    button.classList.toggle('rec', rec);
    button.classList.toggle('busy', writing);
    button.title = rec ? 'Stop and send what Aether heard' : writing ? 'Writing down what was said...' : 'Hear: speak to Aether';
    button.setAttribute('aria-label', button.title);
    $('#listen-pill').hidden = !hear.always || call.on;
    const hint = $('#hint-text');
    if (rec || writing) {
      const what = hearSource() === 'system' ? "this PC's sound" : 'you';
      hint.textContent = rec
        ? 'Listening to ' + what + '... ' + clockText(hear.seconds * 1000)
          + (hear.always ? '' : ' · press the microphone again to send')
        : 'Writing down what was said...';
      hint.classList.add('hear-live');
    } else {
      hint.textContent = workActive()
        ? 'Aether is working. What you send now is read at its next step.'
        : 'Enter sends, Shift+Enter starts a new line';
      hint.classList.remove('hear-live');
    }
  }

  function setHearState(data) {
    hear.state = data.state;
    hear.seconds = data.seconds || 0;
    renderHearHint();
    if (hear.state === 'recording' && window.AetherOrb && data.level) window.AetherOrb.setLevel(Math.min(1, data.level * 6));
  }

  // ---- wake word: "Hey Aether" starts a call. Short clips are heard on this PC, checked, and thrown away unless
  // they hold the wake phrase. Off by default; the switch is in Settings.
  const WAKE_KEY = 'aether.wake';
  const WAKE_RE = /\b(?:hey|hi|okay|ok)\s*,?\s+(?:aether|ether|ethel|either)\b[\s,.!?]*(.*)$/i;
  const wake = { on: false, timer: 0, fails: 0 };
  const WAKE_MIN_KEY = 'aether.wakeMin';
  const wakeMin = { on: true };

  function renderWake() {
    $('#wake-pill').hidden = !(wake.on && !call.on);
    $('#wake-on').checked = wake.on;
  }

  function setWake(on, quiet) {
    wake.on = on;
    wake.fails = 0;
    try { localStorage.setItem(WAKE_KEY, on ? '1' : '0'); } catch (err) { /* storage is off */ }
    clearTimeout(wake.timer);
    if (!on && hear.wakeClip && hear.state === 'recording') { hear.wakeClip = false; stopHearing(false); }
    renderWake();
    if (on) wakeLoop();
    else if (!quiet) toast('"Hey Aether" is off.');
  }

  function wakeLoop(delay) {
    clearTimeout(wake.timer);
    if (!wake.on) return;
    wake.timer = setTimeout(() => {
      if (!wake.on) return;
      if (call.on || hear.always || state.busy || hear.state === 'recording' || hear.state === 'transcribing') { wakeLoop(1500); return; }
      startHearing(true, 'wake');
    }, delay == null ? 400 : delay);
  }

  function wakeFailed(err) {
    wake.fails += 1;
    if (wake.fails >= 3) {
      setWake(false, true);
      toast('"Hey Aether" turned itself off: ' + err.message);
    } else {
      wakeLoop(3000);
    }
  }

  // The wake clip is read here and nowhere else: its words are never sent, saved or shown.
  function wakeHeard(data) {
    if (!wake.on) return;
    if (data.state === 'error') { wakeFailed(new Error(data.error || 'the microphone did not answer')); return; }
    wake.fails = 0;
    const m = WAKE_RE.exec((data.text || '').trim());
    if (!m) { wakeLoop(300); return; }
    // Asked by name: the window comes up (even from the taskbar) so the person can see the call.
    if (wakeMin.on) api('/api/window/front', 'POST', {}).catch(() => { /* the call still starts */ });
    startCall().then(() => {
      const rest = (m[1] || '').trim();
      if (rest.split(/\s+/).filter(Boolean).length >= 2 && call.on) callUtterance(rest);
    });
  }

  function bindWake() {
    $('#wake-on').addEventListener('change', (event) => setWake(event.target.checked));
    try { wakeMin.on = localStorage.getItem(WAKE_MIN_KEY) !== '0'; } catch (err) { wakeMin.on = true; }
    $('#wake-min').checked = wakeMin.on;
    $('#wake-min').addEventListener('change', (event) => {
      wakeMin.on = event.target.checked;
      try { localStorage.setItem(WAKE_MIN_KEY, wakeMin.on ? '1' : '0'); } catch (err) { /* storage is off */ }
    });
    $('#wake-pill').addEventListener('click', () => setWake(false));
    let saved = false;
    try { saved = localStorage.getItem(WAKE_KEY) === '1'; } catch (err) { saved = false; }
    wake.on = saved;
    renderWake();
    if (saved) wakeLoop(2000);
  }

  // mode: undefined (a clip to send), 'monitor' (level only, while Aether speaks: never written down) or 'wake'
  // (listening for "Hey Aether": the words are checked and thrown away unless they are the wake phrase).
  async function startHearing(auto, mode) {
    if (call.on && call.muted) return false;  // Aether muted the mic because the person asked; only the Unmute button undoes it
    if (hear.state === 'recording' || hear.state === 'transcribing') return false;
    try {
      hear.monitor = mode === 'monitor';
      hear.wakeClip = mode === 'wake';
      const body = mode === 'monitor' ? { source: 'mic', auto: false, monitor: true } : { source: hearSource(), auto: !!auto };
      const data = await api('/api/hear/start', 'POST', body);
      hear.id = data.id;
      setHearState(data);
      pollHearing();
      return true;
    } catch (err) {
      hear.state = 'idle';
      hear.monitor = false;
      hear.wakeClip = false;
      renderHearHint();
      if (mode === 'wake') { wakeFailed(err); return false; }
      if (mode === 'monitor') return false;
      if (hear.always) setAlwaysListening(false);
      setNote('#hear-msg', err.message, 'err');
      toast(err.message);
      return false;
    }
  }

  async function stopHearing(keep) {
    try {
      setHearState(await api(keep ? '/api/hear/stop' : '/api/hear/cancel', 'POST', {}));
      if (keep) pollHearing();
    } catch (err) {
      toast(err.message);
    }
  }

  function pollHearing() {
    clearTimeout(hear.poll);
    hear.poll = setTimeout(async () => {
      let data;
      try {
        data = await api('/api/hear');
      } catch (err) {
        hear.poll = setTimeout(pollHearing, 1000);
        return;
      }
      setHearState(data);
      if (hear.monitor && data.state === 'recording' && hear.gate && call.on && call.speaking && hear.gate.push(data.level)) {
        bargeIn();
        return;
      }
      if (hear.monitor && data.state !== 'recording') {
        hear.monitor = false;  // it ended by itself: nothing is kept
        return;
      }
      if (data.state === 'recording' || data.state === 'transcribing') {
        pollHearing();
      } else if (data.id === hear.id && (data.state === 'done' || data.state === 'error')) {
        hear.id = -1;  // this clip is handled
        await heard(data);
      }
    }, hear.state === 'recording' ? 150 : 300);
  }

  // What came of one clip: the words go out as the user's message (or to the work run).
  async function heard(data) {
    if (window.AetherOrb) window.AetherOrb.setLevel(0);
    if (hear.wakeClip) {
      hear.wakeClip = false;
      wakeHeard(data);
      return;
    }
    if (data.state === 'error') {
      hear.failures += 1;
      setNote('#hear-msg', data.error, 'err');
      toast(data.error);
      if (hear.always && hear.failures >= 3) setAlwaysListening(false);
      else nextListen();
      return;
    }
    hear.failures = 0;
    const words = (data.text || '').trim();
    if (!words) {
      if (!hear.always) toast('Aether heard no words.');
      nextListen();
      return;
    }
    if (call.on) {
      callUtterance(words);
      return;
    }
    const input = $('#input');
    const typed = input.value.trim();
    input.value = typed ? typed + ' ' + words : words;
    autosize();
    if (state.busy) {
      toast('Heard you. Your words are in the message box; they go out when the reply is done.');
      nextListen();
      return;
    }
    await send();
    nextListen();
  }

  // Always listening: the next clip starts once Aether is not answering, so it never talks over itself.
  function nextListen() {
    clearTimeout(hear.waitTimer);
    if (!hear.always) return;
    if (state.busy || call.speaking || call.thinking || hear.state === 'recording' || hear.state === 'transcribing') {
      hear.waitTimer = setTimeout(nextListen, 700);
      return;
    }
    hear.waitTimer = setTimeout(() => {
      if (hear.always && !state.busy && !call.speaking && !call.thinking) startHearing(true);
      else nextListen();
    }, call.on ? 900 : 400);  // on a call, a moment more so the room's echo of Aether's voice has died away
  }

  function setAlwaysListening(on) {
    hear.always = on;
    $('#hear-always').checked = on;
    try {
      localStorage.setItem(HEAR_ALWAYS_KEY, on ? '1' : '0');
    } catch (err) {
      // Storage is off: it stays on for this session only.
    }
    renderHearHint();
    if (on) {
      setNote('#hear-msg', 'Always listening is on. The red Listening sign at the top turns it off.', 'ok');
      nextListen();
    } else {
      clearTimeout(hear.waitTimer);
      if (hear.state === 'recording') stopHearing(false);
      setNote('#hear-msg', '');
      // Listening stopped for any reason (the Listening sign, three failed clips): the call is over too.
      if (call.on) {
        callEnded();
        call.on = false;
        if (call.abort) call.abort.abort();
        call.waiting = [];
        callCaption('', '');
        hideEmoji();
        stopSpeaking();
        playSound('callEnd');
        renderCall();
      }
    }
  }

  function bindHearing() {
    $('#btn-hear').addEventListener('click', async () => {
      if (hear.wakeClip) { hear.wakeClip = false; await stopHearing(false); }
      if (hear.state === 'recording') stopHearing(true);
      else if (hear.state !== 'transcribing') startHearing(false);
    });
    $('#listen-pill').addEventListener('click', () => {
      setAlwaysListening(false);
      toast('Always listening is off.');
    });
    $('#hear-always').addEventListener('change', (event) => setAlwaysListening(event.target.checked));
    $('#hear-source').addEventListener('change', (event) => {
      try {
        localStorage.setItem(HEAR_SOURCE_KEY, event.target.value);
      } catch (err) {
        // Storage is off: the choice lasts for this session.
      }
      setNote('#hear-msg', event.target.value === 'system'
        ? "Aether now listens to this PC's sound." : 'Aether now listens to the microphone.', 'ok');
    });
    // Always listening is remembered: left on, it starts again (with its sign showing) when Aether opens.
    let saved = false;
    try {
      saved = localStorage.getItem(HEAR_ALWAYS_KEY) === '1';
    } catch (err) {
      saved = false;
    }
    hear.always = saved;
    renderHearHint();
    if (saved) setTimeout(nextListen, 1500);
  }

  // ---- vibe to music: after Aether sits idle, the dot swells with the sound this PC is playing.
  const VIBE_KEY = 'aether.vibe';
  const VIBE_IDLE_KEY = 'aether.vibe.idle';
  const VIBE_IDLE_CHOICES = [10, 30, 60, 120];
  const vibe = { on: false, idleSince: Date.now(), timer: null, poll: null };

  function vibeEnabled() {
    try {
      return localStorage.getItem(VIBE_KEY) !== '0';
    } catch (err) {
      return true;
    }
  }

  function vibeIdleSeconds() {
    let value = 30;
    try {
      value = Number(localStorage.getItem(VIBE_IDLE_KEY)) || 30;
    } catch (err) {
      value = 30;
    }
    return VIBE_IDLE_CHOICES.includes(value) ? value : 30;
  }

  function setVibeLevel(level) {
    if (window.AetherOrb) window.AetherOrb.setLevel(level);
    window.__vibeLevel = level;
    document.documentElement.style.setProperty('--vibe', String(Math.min(1, Math.max(0, level))));
  }

  function stopVibe() {
    vibe.on = false;
    clearTimeout(vibe.poll);
    vibe.poll = null;
    document.body.classList.remove('vibing');
    setVibeLevel(0);
  }

  // Asks for the PC's loudness about 25 times a second, only while vibing. A failed read counts as silence.
  async function vibeTick() {
    vibe.poll = null;
    if (!vibe.on) return;
    let level = 0;
    try {
      const data = await api('/api/audio-level');
      level = data && data.active ? Number(data.level) || 0 : 0;
    } catch (err) {
      level = 0;
    }
    if (!vibe.on) return;
    setVibeLevel(level);
    vibe.poll = setTimeout(vibeTick, 40);
  }

  function startVibe() {
    vibe.on = true;
    document.body.classList.add('vibing');
    vibeTick();
  }

  function noteActivity() {
    vibe.idleSince = Date.now();
    if (vibe.on) stopVibe();
  }

  // Once a second: vibe when the idle time has passed and nothing else is going on. Never while Aether is answering,
  // while a window is open, or while the window is hidden.
  function vibeCheck() {
    const idle = (Date.now() - vibe.idleSince) / 1000;
    const modalOpen = !!document.querySelector('.modal:not([hidden])');
    const want = vibeEnabled() && !document.hidden && !state.busy && !modalOpen && idle >= vibeIdleSeconds();
    if (want && !vibe.on) startVibe();
    else if (!want && vibe.on) stopVibe();
  }

  function bindVibe() {
    ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((name) =>
      window.addEventListener(name, noteActivity, { capture: true, passive: true }));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopVibe();
    });
    $('#vibe-on').checked = vibeEnabled();
    $('#vibe-idle').value = String(vibeIdleSeconds());
    $('#vibe-on').addEventListener('change', (event) => {
      try {
        localStorage.setItem(VIBE_KEY, event.target.checked ? '1' : '0');
      } catch (err) {
        // Storage can be off; the choice then lasts for this launch only.
      }
      if (!event.target.checked) stopVibe();
    });
    $('#vibe-idle').addEventListener('change', (event) => {
      try {
        localStorage.setItem(VIBE_IDLE_KEY, event.target.value);
      } catch (err) {
        // Storage can be off; the choice then lasts for this launch only.
      }
      noteActivity();
    });
    setInterval(vibeCheck, 1000);
  }

  // ---- the Claude plan limit ring: what Claude Code reports (outer ring: 5 hours, thin inner ring: 7 days)
  const limits = { data: null, timer: 0, lastProbe: 0, live: 0 };

  function resetText(sec) {
    const ms = sec * 1000 - Date.now();
    if (ms <= 0) return 'resets now';
    const mins = Math.round(ms / 60000);
    if (mins < 90) return 'resets in ' + mins + ' min';
    const hours = Math.round(ms / 3600000);
    if (hours < 48) return 'resets in ' + hours + ' h';
    return 'resets in ' + Math.round(ms / 86400000) + ' days';
  }

  function levelOf(percent) {
    return percent >= 85 ? 'hot' : percent >= 60 ? 'warm' : 'cool';
  }

  function renderLimits() {
    const btn = $('#limit-ring');
    const data = limits.data;
    if (!data || !data.cli) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    const five = data.five_hour || {};
    const week = data.seven_day || {};
    const set = (id, w) => {
      const el = $(id);
      el.style.strokeDasharray = (w.known ? w.percent : 0) + ' 100';
      el.dataset.level = w.known ? levelOf(w.percent) : '';
    };
    set('#lr-five', five);
    set('#lr-week', week);
    btn.classList.toggle('unknown', !data.known);
    btn.classList.toggle('probing', !!data.probing);
    $('#lr-num').textContent = five.known ? String(five.percent) : week.known ? String(week.percent) : '--';
    const lines = [];
    if (five.known) lines.push('5 hours: ' + five.percent + '% used, ' + resetText(five.resets_at));
    if (week.known) lines.push('7 days: ' + week.percent + '% used, ' + resetText(week.resets_at));
    if (!lines.length) lines.push('Claude plan limit: not read yet. Click to check.');
    else lines.push('Click to check again.');
    renderLimitModal();
    btn.title = lines.join('\n');
    btn.setAttribute('aria-label', lines.join('. '));
  }

  // The enlarged view: both rings big, how much is used, and when each one resets.
  function resetClock(sec) {
    const d = new Date(sec * 1000);
    const now = new Date();
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === now.toDateString() ? 'today at ' + time : d.toLocaleDateString([], { weekday: 'long' }) + ' at ' + time;
  }
  // Run-out prediction from the pace so far in this window: percent used divided by the time gone.
  // blue = lasts past the reset, yellow = close (runs out within 25% of the time left before the reset), red = runs out first.
  function predictRunOut(w, windowSec, label) {
    if (!w || !w.known) return { tone: 'none', text: label + ': not read yet.' };
    const left = w.resets_at - Date.now() / 1000;
    if (w.percent >= 100) return { tone: 'red', text: label + ': the limit is reached. ' + resetText(w.resets_at).replace(/^resets/, 'Resets') + '.' };
    if (left <= 0) return { tone: 'blue', text: label + ': resetting now.' };
    const gone = windowSec - left;
    if (gone < windowSec * 0.04 || w.percent < 1) return { tone: 'blue', text: label + ': too early to tell. Plenty left.' };
    const rate = w.percent / gone; // percent per second
    const out = (100 - w.percent) / rate; // seconds until 100%
    const dur = (s) => { const m = Math.round(s / 60); return m < 90 ? m + ' min' : m < 2880 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' days'; };
    if (out >= left * 1.25) return { tone: 'blue', text: label + ': at this pace you will not run out before the reset.' };
    if (out >= left) return { tone: 'yellow', text: label + ': close. At this pace you run out in ~' + dur(out) + ', just before the reset.' };
    return { tone: 'red', text: label + ': at this pace you run out in ~' + dur(out) + ' (' + dur(left - out) + ' before the reset).' };
  }
  function renderLimitPred() {
    const data = limits.data || {};
    const box = $('#limit-pred');
    box.hidden = !data.cli && !data.known;
    for (const [id, w, sec, label] of [['#pred-five', data.five_hour, 18000, '5 hours'], ['#pred-week', data.seven_day, 604800, '7 days']]) {
      const r = predictRunOut(w, sec, label);
      const el = $(id);
      el.dataset.tone = r.tone;
      el.querySelector('span').textContent = r.text;
    }
  }
  window.AetherTest = Object.assign(window.AetherTest || {}, { predictRunOut });
  function renderLimitModal() {
    if ($('#limit-modal').hidden) return;
    renderLimitPred();
    const data = limits.data || {};
    for (const [key, w] of [['five', data.five_hour || {}], ['week', data.seven_day || {}]]) {
      const arc = $('#lm-' + key);
      arc.style.strokeDasharray = (w.known ? w.percent : 0) + ' 100';
      arc.dataset.level = w.known ? levelOf(w.percent) : '';
      $('#lm-' + key + '-num').innerHTML = w.known ? w.percent + '<small>%</small>' : '--';
      $('#lm-' + key + '-text').textContent = w.known ? w.percent + '% used. ' + resetText(w.resets_at).replace(/^resets/, 'Resets') + ' (' + resetClock(w.resets_at) + ').' : 'Not read yet.';
    }
    $('#limit-note').textContent = data.probing ? 'Checking now...' : data.known ? 'These numbers update by themselves: after every reply and every few minutes.' : 'Not read yet. It tries again by itself.';
  }
  function openLimitModal() {
    $('#limit-modal').hidden = false;
    renderLimitModal();
    // No button: it reads again now (a tiny check only if the numbers are over 5 minutes old) and then every 10 seconds while open.
    const stale = !limits.data || limits.data.age_s < 0 || limits.data.age_s > 300;
    refreshLimits(stale && Date.now() - limits.lastProbe > 300000);
    clearInterval(limits.live);
    limits.live = setInterval(() => { if ($('#limit-modal').hidden) clearInterval(limits.live); else refreshLimits(false); }, 10000);
  }

  async function refreshLimits(probe) {
    try {
      limits.data = await api(probe ? '/api/limits/refresh' : '/api/limits', probe ? 'POST' : 'GET', probe ? {} : undefined);
      if (probe) limits.lastProbe = Date.now();
      renderLimits();
      // A check runs in the background; look again when it should be done.
      if (limits.data && limits.data.probing) setTimeout(() => refreshLimits(false), 6000);
    } catch (err) {
      // The ring just stays as it was; the rest of the app is not affected.
    }
  }

  function startLimits() {
    $('#limit-ring').addEventListener('click', openLimitModal);
    $('#limit-close').addEventListener('click', () => { $('#limit-modal').hidden = true; clearInterval(limits.live); });
    $('#limit-modal').addEventListener('click', (event) => { if (event.target === $('#limit-modal')) $('#limit-close').click(); });
    refreshLimits(false).then(() => {
      if (limits.data && limits.data.cli && !limits.data.known) refreshLimits(true);
    });
    if (limits.timer) clearInterval(limits.timer);
    limits.timer = setInterval(() => {
      if (document.hidden) return;
      // The numbers come with every chat turn; a tiny check only when they are 15 minutes old.
      const old = !limits.data || limits.data.age_s < 0 || limits.data.age_s > 900;
      refreshLimits(old && Date.now() - limits.lastProbe > 900000);
    }, 30000);
  }

  // ---- updating without closing: a new Aether.exe waits next to this one; the update screen covers the window while the
  // app swaps itself. The window stays; a voice call in progress is handed over and carried on by the new page.
  const upd = { data: null, timer: 0, running: false, shown: false };
  const UP_STEPS = ['checking', 'saving', 'swapping', 'starting', 'switching'];
  const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function upShow(mode, title, sub, error) {
    const el = $('#update-screen');
    el.hidden = false;
    el.className = 'update-screen ' + mode;
    $('#up-title').textContent = title;
    $('#up-sub').textContent = sub;
    const err = $('#up-error');
    err.hidden = !error;
    err.textContent = error || '';
    $('#update-screen .up-actions').hidden = mode === 'running' || mode === 'done';
    $('#up-go').textContent = mode === 'failed' ? 'Try again' : 'Update now';
    $('#up-later').textContent = mode === 'failed' ? 'Close' : 'Later';
    $('#up-steps').hidden = mode === 'idle';
    $('#update-screen .up-bar').hidden = mode === 'idle';
    $('#up-pct').hidden = $('#up-now').hidden = mode === 'idle';
    const list = $('#up-changes-list');
    // What is in the new build: the server reads it from the staged exe. The sticky note shows each line as a short headline.
    const lines = mode === 'idle' && upd.data && Array.isArray(upd.data.changes) ? upd.data.changes.map(upHeadline).filter(Boolean).slice(0, 6) : [];
    list.replaceChildren(...lines.map((l) => { const li = document.createElement('li'); li.textContent = l; return li; }));
    $('#up-changes').hidden = !lines.length;
    upd.shown = true;
  }

  // One change line -> a short sticky-note headline: the first sentence or clause, about 40 characters, cut at a comma or a word.
  function upHeadline(line) {
    if (typeof line !== 'string') return '';
    let t = line.replace(/^\s*[-*\u2022]\s*/, '').trim();
    if (!t || /^BUILD\b/.test(t)) return '';
    t = t.split(/(?<=[.!?])\s|:\s|;\s/)[0].replace(/[.:;]+$/, '');
    if (t.length > 40) {
      const head = t.slice(0, 40), comma = head.lastIndexOf(', ');
      t = comma >= 18 ? head.slice(0, comma) : head.slice(0, Math.max(head.lastIndexOf(' '), 20)) + '...';
    }
    return t;
  }
  const UP_NOW = { checking: 'checking the new version', saving: 'saving your place', swapping: 'swapping the files', starting: 'starting the new Aether', switching: 'switching over' };

  function upPhase(phase) {
    // A phase that is not a step (idle, failed) leaves every step unmarked: nothing is "in progress".
    const at = phase === 'done' || phase === 'closing' ? UP_STEPS.length : UP_STEPS.indexOf(phase);
    document.querySelectorAll('#up-steps li').forEach((li, i) => {
      li.classList.toggle('ok', i < at);
      li.classList.toggle('now', i === at);
    });
    const pct = Math.round((Math.max(0, at) / UP_STEPS.length) * 100);
    $('#up-fill').style.width = pct + '%';
    for (const id of ['#up-wave-a', '#up-wave-b']) $(id).style.strokeDashoffset = String(100 - pct);
    $('#up-pct').textContent = pct + '%';
    $('#up-now').textContent = pct >= 100 ? 'all done' : UP_NOW[phase] || '';
  }

  function upHide() {
    $('#update-screen').hidden = true;
    upd.shown = false;
  }

  function renderUpdateButton() {
    $('#btn-update').hidden = !(upd.data && upd.data.available) || upd.running;
  }

  async function pollUpdate() {
    if (upd.running) return;
    try {
      upd.data = await api('/api/update');
      renderUpdateButton();
    } catch (err) {
      // The server is busy or gone; the button stays as it was.
    }
  }

  function openUpdate() {
    if (upd.running) return;
    const sub = call.on
      ? 'Your call stays on. Aether waits for a quiet moment, then the call pauses for a few seconds and carries on by itself.'
      : 'Aether swaps to it in a few seconds. This window stays open and your chats are kept.';
    upShow('idle', 'A new Aether is ready', sub, '');
    upPhase('none');
  }

  async function startUpdate() {
    if (upd.running) return;
    upd.running = true;
    renderUpdateButton();
    const wasAlways = hear.always;
    let held = false;
    const restore = () => {
      upd.running = false;
      if (held) {
        hear.always = wasAlways;
        if (call.on) nextListen();
      }
      renderUpdateButton();
    };
    const fail = (message) => {
      upShow('failed', 'The update did not go through', 'Nothing changed. Aether is still the version you had.', message);
      upPhase('none');
      restore();
    };
    upShow('running', 'Updating Aether', call.on ? 'Waiting for a quiet moment in your call...' : 'Please keep this window open. It will not close.', '');
    upPhase('checking');
    const handover = {};
    if (call.on) {
      // Wait until Aether is not speaking or thinking (up to 20 seconds), so the pause falls between sentences.
      for (let i = 0; i < 66 && (call.speaking || call.thinking); i++) await sleepMs(300);
      handover.call = {
        startedAt: call.startedAt || Date.now(),
        voiceId: call.voiceId || '',
        voiceFor: call.voiceFor || '',
        chatId: state.chat ? state.chat.id : '',
      };
      // The recorder belongs to this process: it is let go now, and the new page starts it again.
      held = true;
      hear.always = false;
      try { if (hear.state === 'recording') await stopHearing(false); } catch (err) { /* nothing to stop */ }
      $('#up-sub').textContent = 'Your call is on hold for a few seconds. It carries on by itself.';
    } else {
      $('#up-sub').textContent = 'Please keep this window open. It will not close.';
    }
    try {
      await api('/api/update/apply', 'POST', { handover });
    } catch (err) {
      return fail(err.message);
    }
    // Watch the steps. When this process ends (the window closes behind the new one) the calls stop answering.
    for (let misses = 0; ;) {
      await sleepMs(350);
      let data;
      try {
        data = await api('/api/update');
        misses = 0;
      } catch (err) {
        if (++misses >= 4) {
          upShow('done', 'Aether is updated', 'Switching to the new window...', '');
          upPhase('done');
          return;
        }
        continue;
      }
      if (data.phase === 'failed') return fail(data.error || 'The new version could not be installed.');
      upPhase(data.phase);
      if (data.phase === 'closing') {
        upShow('done', 'Aether is updated', 'Switching to the new window...', '');
        upPhase('done');
        return;
      }
    }
  }

  // The new page, right after an update: carry on with what the old page handed over.
  function resumeCall(h) {
    if (call.on || !h || !h.startedAt) return;
    call.on = true;
    call.startedAt = h.startedAt;
    if (h.voiceId && h.voiceFor && state.chat && h.voiceFor === state.chat.id) {
      call.voiceId = h.voiceId;
      call.voiceFor = h.voiceFor;
    }
    clearInterval(call.clock);
    call.clock = setInterval(renderCallClock, 1000);
    renderCallClock();
    renderCall();
    setAlwaysListening(true);
  }

  async function finishUpdateBoot(info) {
    const h = info.handover || {};
    if (h.call) resumeCall(h.call);
    try { await api('/api/update/ready', 'POST', {}); } catch (err) { /* the old window then closes by itself after its wait */ }
    $('#up-sub').textContent = h.call ? 'You are on the new version. Your call carries on.' : 'You are on the new version.';
    await sleepMs(1600);
    upHide();
  }

  function startUpdates() {
    $('#btn-update').addEventListener('click', openUpdate);
    $('#up-go').addEventListener('click', startUpdate);
    $('#up-later').addEventListener('click', upHide);
    if (upd.timer) clearInterval(upd.timer);
    upd.timer = setInterval(() => { pollUpdate(); pollBrief(); }, 45000);
    pollUpdate();
    pollBrief();
    refreshContext();
    setInterval(() => { if (!state.busy) refreshContext(); }, 15000);
  }

  // What the chat costs per message: the part sent in full plus short notes about older messages (an estimate).
  function tokenText(n) {
    return n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
  }
  async function refreshContext() {
    const node = $('#ctx-text');
    if (!node) return;
    try {
      const c = await api('/api/context');
      if (!c || typeof c.tokens !== 'number') return;
      node.textContent = '\u2248 ' + tokenText(c.tokens) + ' tokens per message';
      node.title = 'Estimate of what each message costs to send. ' + (c.leftOut
        ? c.leftOut + ' older messages are kept as short notes instead of being sent in full. The old way would have sent about ' + tokenText(c.tokensBefore) + '.'
        : 'The whole chat still fits.')
        + (c.lastInput >= 0 ? ' The last reply really used ' + tokenText(c.lastInput) + ' input tokens.' : '');
      node.hidden = false;
    } catch (err) {
      node.hidden = true;
    }
  }

  // The morning brief is written into the main chat by the app once a day (at the set time, or when Aether is first open
  // after it). A page that is already open learns about it here and shows it, instead of waiting for a restart.
  const briefSeen = { day: null };
  async function pollBrief() {
    try {
      const data = await api('/api/brief');
      if (briefSeen.day === null) {
        briefSeen.day = data.day;
        return;
      }
      if (data.day && data.day !== briefSeen.day) {
        briefSeen.day = data.day;
        if (state.chat && !state.busy) {
          await refreshChat(state.chat.id);
          toast('Your morning brief is ready.');
          if (window.AetherOrb) window.AetherOrb.play('brief', 12000);
        }
      }
    } catch (err) {
      // Try again at the next check.
    }
  }

  async function init() {
    bindEvents();
    bindHoverSound();
    bindScrollSound();
    bindVibe();
    bindAgent();
    bindRules();
    try {
      const info = await api('/api/state');
      state.hasKey = info.hasKey;
      state.keyError = info.keyError;
      state.build = info.build || "";
      state.models = info.models;
      state.colors = info.colors;
      state.bots = info.bots;
      bindLab(!!info.lab);
      $('#about').textContent = 'Aether ' + info.version;
      restoreDraftModel();
      fillModels();
      renderSwatches();
      updateKeyStatus();
      startLimits();
      startUpdates();
      // Started by an update? Show the update screen straight away, and carry the voice call on once the chat is loaded.
      let updatedInfo = null;
      try {
        const u = await api('/api/update');
        if (u.just_updated) {
          updatedInfo = u;
          upShow('done', 'Aether is updated', 'Getting everything ready...', '');
          upPhase('done');
        }
      } catch (err) {
        // No update state: a normal start.
      }
      // The message box never keeps text from an earlier launch: the browser can restore a stale line on reload.
      $('#input').value = '';
      autosize();
      await loadMainChat();
      restoreAfterReload();
      if (updatedInfo) finishUpdateBoot(updatedInfo);
      // The welcome is only for a real first run: nothing of the person's is saved yet (no name, no message of theirs).
      // Anything else means they already know Aether, so it never shows (and is remembered as seen).
      let savedName = '';
      try {
        const st = await api('/api/settings');
        savedName = String((st.profile && st.profile.name) || '').trim();
      } catch (err) {
        savedName = '';
      }
      const hadChatEarlier = !!(state.chat && state.chat.messages && state.chat.messages.some((m) => m.role === 'user' && !m.hidden && !m.note));
      if (!welcomeHidden() && (savedName || hadChatEarlier)) setWelcomeHidden(true);
      const firstRun = !welcomeHidden();
      // A first run is the first time Aether is seen: any older messages move to the archive (never deleted), so
      // the chat starts empty and Aether reaches out first once the welcome closes.
      // Never when the person has written in it: a new window profile or address must not wipe a real chat.
      const hasRealChat = !!(state.chat && state.chat.messages && state.chat.messages.some((m) => m.role === 'user' && !m.hidden && !m.note));
      if (firstRun && !hasRealChat && state.chat && state.chat.messages && state.chat.messages.length) {
        try {
          const fresh = await api('/api/chat/clear', 'POST', {});
          state.chat = fresh;
          renderThread(false);
        } catch (err) {
          toast(err.message);
        }
      }
      if (firstRun) openWelcome();
      // The welcome comes first; the hello follows when it closes.
      if (firstRun) welcomeGreetAfter = true;
      else await greetNewChat();
      checkNewBuild();
      loadConnectors();  // servers that were left on are starting; this also begins listening for their questions
      await pollWork();
    } catch (err) {
      updateKeyStatus();
      $('#key-status .txt').textContent = err.message;
      toast(err.message);
    }
  }


  // ---- threads: the board of background threads Aether manages, and the requests that need the person
  const agent = { data: null, open: false, timer: 0, hadAsks: 0, openSteps: new Set() };
  const AGENT_ACTIONS = [
    ['create', 'Start a thread'],
    ['model', 'Switch a thread\'s model'],
    ['message', 'Message a thread quietly'],
    ['delete', 'Delete a thread (it is kept in an archive)'],
  ];
  const STATUS_WORDS = { active: 'Running', paused: 'Paused', done: 'Finished' };

  function agentAskText(p) {
    return p.detail || ('Aether asks to ' + p.action);
  }

  function renderAgent() {
    const data = agent.data;
    if (!data) return;
    const asks = data.pending || [];
    const badge = $('#threads-badge');
    badge.hidden = !asks.length;
    badge.textContent = String(asks.length);
    $('#btn-threads').title = asks.length ? 'Threads: ' + asks.length + (asks.length === 1 ? ' request needs' : ' requests need') + ' you' : 'Threads';
    document.title = asks.length ? '(' + asks.length + ') Aether' : 'Aether';
    // The one thing that may interrupt: a request waiting for the person.
    if (asks.length > agent.hadAsks && !agent.open) toast(asks.length === 1 ? 'Aether needs your answer on one thing. Open Threads.' : 'Aether needs your answer on ' + asks.length + ' things. Open Threads.');
    if (asks.length > agent.hadAsks) playSound('ask');
    const doneNow = (data.threads || []).filter((t) => t.status === 'done').length;
    if (agent.doneCount !== undefined && doneNow > agent.doneCount) playSound('done');
    agent.doneCount = doneNow;
    agent.hadAsks = asks.length;
    renderTasks();
    if (!agent.open) return;

    const box = $('#agent-asks');
    box.hidden = !asks.length;
    box.replaceChildren(...asks.map((p) => {
      const row = el('div', 'agent-ask');
      row.append(el('strong', '', 'Aether needs your answer'), el('span', '', agentAskText(p)));
      const buttons = el('div', 'agent-ask-buttons');
      const mk = (label, cls, approve, always) => {
        const b = el('button', 'btn ' + cls, label);
        b.type = 'button';
        b.addEventListener('click', () => agentPost('resolve', { id: p.id, approve, always }));
        return b;
      };
      buttons.append(mk('Allow once', '', true, false), mk('Always allow', 'ghost', true, true), mk('No', 'ghost', false, false));
      row.appendChild(buttons);
      return row;
    }));

    const running = $('#agent-running');
    if (document.activeElement !== running) running.checked = !!data.running;

    const list = $('#agent-list');
    $('#agent-empty').hidden = data.threads.length > 0;
    list.replaceChildren(...data.threads.map(agentCard));

    // The stricter setting asks for everything, so the choices wait until it is off (the server says so in askFirst).
    const strict = !!data.askFirst;
    const perms = $('#agent-perms');
    const rows = AGENT_ACTIONS.map(([action, label]) => {
      const row = el('li', 'agent-perm');
      row.appendChild(el('span', '', label));
      const select = el('select', 'pick');
      select.setAttribute('aria-label', label);
      fillSelect(select, [['allow', 'Do it'], ['ask', 'Ask me first']]);
      select.value = (data.permissions && data.permissions[action]) || 'ask';
      select.disabled = strict;
      select.addEventListener('change', () => agentPost('permission', { action, value: select.value }));
      row.appendChild(select);
      return row;
    });
    if (strict) rows.unshift(el('li', 'agent-perm-note', 'The stricter setting is on in Settings, so every action asks you first. Turn it off there to use these choices.'));
    rows.push(el('li', 'agent-perm-note', 'Tools from connectors: ones that only read, or that say they are not destructive, run on their own. Every other connector tool asks you first.'));
    perms.replaceChildren(...rows);
    renderLog(data);
  }

  // Eastern time the way the app writes it: a fixed 5 hours behind UTC on a 12-hour clock (the same rule as the ETA line).
  function estTime(ms) {
    const d = new Date(ms - 5 * 3600 * 1000);
    const hour = d.getUTCHours();
    return (hour % 12 || 12) + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' ' + (hour < 12 ? 'AM' : 'PM') + ' EST';
  }

  // What Aether did on its own: the newest 20 changes, each with Undo while it can still be taken back.
  function renderLog(data) {
    const items = (data.activity || []).slice().reverse().slice(0, 20);
    $('#agent-log-empty').hidden = items.length > 0;
    $('#agent-log').replaceChildren(...items.map((a) => {
      const row = el('li', 'agent-log-row' + (a.undone ? ' is-undone' : ''));
      row.append(el('span', 'agent-log-text', a.text), el('span', 'agent-log-time muted small', estTime(a.at)));
      if (a.undone) {
        row.appendChild(el('span', 'agent-chip paused', 'Undone'));
      } else if (a.undo) {
        const undo = el('button', 'btn ghost small-btn', 'Undo');
        undo.type = 'button';
        undo.setAttribute('aria-label', 'Undo: ' + a.text);
        undo.addEventListener('click', () => agentPost('undo', { id: a.id }));
        row.appendChild(undo);
      }
      return row;
    }));
  }

  // The two switches under Settings, Aether's own work. The server keeps the value; a switch shows what the server has.
  async function loadWorkSettings() {
    try {
      const data = await api('/api/settings');
      $('#eta-on').checked = data.etaOnWork !== false;
      $('#ask-first').checked = data.askFirst === true;
      const plan = document.querySelector('input[name="plan-out"][value="' + (data.whenPlanRunsOut || 'stay') + '"]');
      if (plan) plan.checked = true;
      $('#api-model').value = data.apiModel || 'claude-haiku-5-5';
    } catch (err) {
      // The switches keep what they show; the next open tries again.
    }
  }

  async function saveWorkSetting(body) {
    try {
      await api('/api/settings', 'POST', body);
    } catch (err) {
      toast(err.message);
    }
    await loadWorkSettings();
    await refreshAgent();
  }

  function agentCard(t) {
    const card = el('li', 'agent-thread st-' + t.status);
    const head = el('div', 'agent-thread-head');
    head.append(el('strong', 'agent-thread-title', t.title), el('span', 'agent-chip ' + t.status, STATUS_WORDS[t.status] || t.status));
    const meta = el('div', 'agent-meta muted small');
    const model = state.models.find((m) => m.id === t.model);
    meta.textContent = (model ? modelText(model) : t.model) + ' · ' + t.steps + (t.steps === 1 ? ' step' : ' steps');
    meta.title = t.model;
    const note = el('p', 'agent-note', t.notes && t.notes.length ? t.notes[t.notes.length - 1] : 'No steps yet.');
    const actions = el('div', 'agent-actions');
    const msg = el('input', 'agent-say');
    msg.type = 'text';
    msg.maxLength = 500;
    msg.placeholder = 'Message it quietly';
    msg.setAttribute('aria-label', 'Message for ' + t.title);
    const send = el('button', 'btn ghost small-btn', 'Send');
    send.type = 'button';
    const sendNow = async () => {
      const text = msg.value.trim();
      if (!text) return;
      if (await agentPost('message', { id: t.id, text })) msg.value = '';
    };
    send.addEventListener('click', sendNow);
    msg.addEventListener('keydown', (event) => { if (event.key === 'Enter') sendNow(); });
    const toggle = el('button', 'btn ghost small-btn', t.status === 'active' ? 'Pause' : t.status === 'paused' ? 'Resume' : 'Reopen');
    toggle.type = 'button';
    toggle.addEventListener('click', () => agentPost('status', { id: t.id, status: t.status === 'active' ? 'paused' : 'active' }));
    const del = el('button', 'btn danger small-btn', 'Delete');
    del.type = 'button';
    del.addEventListener('click', () => agentPost('delete', { id: t.id }));
    // The thread's own chat: what it wrote in each step, newest last. Opened on demand and kept open across refreshes.
    const steps = el('div', 'agent-steps');
    steps.hidden = !agent.openSteps.has(t.id);
    const look = el('button', 'btn ghost small-btn', 'Steps');
    look.type = 'button';
    look.disabled = !t.chatId;
    look.title = t.chatId ? 'Show what this thread wrote' : 'No steps yet';
    const fill = async () => {
      try {
        const chat = await api('/api/chats/' + t.chatId);
        const said = (chat.messages || []).filter((m) => m.role === 'assistant' && !m.hidden && m.text).slice(-6);
        steps.replaceChildren(...(said.length ? said.map((m, i) => el('p', 'agent-step', m.text.length > 600 ? m.text.slice(0, 600) + '…' : m.text)) : [el('p', 'agent-step muted', 'Nothing written yet.')]));
      } catch (err) {
        steps.replaceChildren(el('p', 'agent-step muted', 'Could not load the steps.'));
      }
    };
    look.addEventListener('click', () => {
      if (agent.openSteps.has(t.id)) agent.openSteps.delete(t.id);
      else agent.openSteps.add(t.id);
      steps.hidden = !agent.openSteps.has(t.id);
      if (!steps.hidden) fill();
    });
    if (!steps.hidden) fill();
    actions.append(msg, send, look, toggle, del);
    card.append(head, meta, note, actions, steps);
    return card;
  }

  async function refreshAgent() {
    try {
      agent.data = await api('/api/agent');
      renderAgent();
    } catch (err) {
      // The board is a side feature: a failed poll just tries again in 5 seconds.
    }
  }

  async function agentPost(what, body) {
    try {
      const data = await api('/api/agent/' + what, 'POST', body);
      agent.data = data;
      if (data.asked) toast('Aether asked for permission first. Answer at the top of the Threads window.');
      renderAgent();
      return true;
    } catch (err) {
      setNote('#agent-msg', err.message, 'err');
      toast(err.message);
      return false;
    }
  }

  function openAgent() {
    agent.open = true;
    $('#agent-modal').hidden = false;
    // A model that cannot load on this PC is left out: a thread could never take a step with it.
    const usable = state.models.filter((m) => m.supported !== false);
    fillSelect($('#agent-model'), usable.map((m) => [m.id, modelText(m)]));
    $('#agent-model').value = usable.some((m) => m.id === state.draftModel) ? state.draftModel : (usable[0] || {}).id || '';
    setNote('#agent-msg', '');
    renderAgent();
    refreshAgent();
  }

  function closeAgent() {
    agent.open = false;
    $('#agent-modal').hidden = true;
    $('#input').focus();
  }

  // ---- Corrections: each correction the person makes is a rule that every answer checks first (the Corrections window) ----
  const RULE_GROUPS = [['open', 'Open'], ['fixed', 'Fixed, waiting for a picture'], ['verified', 'Verified with a picture']];
  const RULE_WORDS = { open: 'Open', fixed: 'Fixed', verified: 'Verified' };
  const RULE_PICTURE_MAX = 5 * 1024 * 1024;
  const rules = { data: null, error: '', open: false, busy: false, editing: null, drafts: {}, history: new Set(), pictures: new Map(), shown: '' };

  function rulesSignature() { return JSON.stringify([rules.data, rules.error]); }

  function ruleTime(iso) {
    const when = new Date(iso);
    if (!iso || Number.isNaN(when.getTime())) return '';
    return when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function ruleNumber(id) { return parseInt(String(id).slice(1), 10) || 0; }

  function ruleLine(label, text) {
    const row = el('p', 'rule-line');
    row.append(el('span', 'rule-label', label), el('span', 'rule-text', text));
    return row;
  }

  // A verified correction's picture is fetched with the token and shown as a blob URL, the same way chat pictures are.
  function pictureUrl(id, name) {
    const key = id + ':' + name;
    if (!rules.pictures.has(key)) {
      const pending = fetch('/api/corrections/picture/' + encodeURIComponent(id), { headers: { 'X-Aether-Token': TOKEN } })
        .then((res) => {
          if (!res.ok) throw new Error('gone');
          return res.blob();
        })
        .then((blob) => URL.createObjectURL(blob))
        .catch(() => { rules.pictures.delete(key); return null; });
      rules.pictures.set(key, pending);
    }
    return rules.pictures.get(key);
  }

  function ruleShot(it) {
    const figure = el('figure', 'rule-shot');
    const img = el('img', 'rule-img');
    img.alt = 'Picture that verified ' + it.id;
    pictureUrl(it.id, it.picture).then((url) => {
      if (url) img.src = url;
      else img.alt = 'The picture for ' + it.id + ' is gone.';
    });
    const when = ruleTime(it.updated);
    figure.append(img, el('figcaption', 'muted small', 'Proof attached' + (when ? ' ' + when : '')));
    return figure;
  }

  function actionButton(label, onClick) {
    const button = el('button', 'btn ghost slim', label);
    button.type = 'button';
    button.addEventListener('click', onClick);
    return button;
  }

  // "Attach a picture" is a label around a hidden file input, so it looks and works like a button.
  function attachButton(it) {
    const label = el('label', 'btn ghost slim rule-attach', 'Attach a picture');
    const input = el('input', 'rule-file');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp';
    input.setAttribute('aria-label', 'Picture that shows ' + it.id + ' is fixed');
    input.addEventListener('change', () => attachPicture(it.id, input.files && input.files[0], input));
    label.append(input);
    return label;
  }

  function ruleActions(it) {
    const row = el('div', 'rule-actions');
    if (rules.editing && rules.editing.id === it.id) return row;   // the note box has its own Save fix and Cancel
    if (it.status === 'open') row.append(actionButton('Mark fixed', () => openFixForm(it.id)));
    if (it.status === 'fixed') row.append(attachButton(it), actionButton('Change the fix', () => openFixForm(it.id)));
    if (it.status !== 'open') row.append(actionButton('Reopen', () => reopenRule(it.id)));
    return row;
  }

  function ruleHistory(it) {
    const details = el('details', 'rule-history');
    const log = it.log || [];
    details.open = rules.history.has(it.id);
    details.addEventListener('toggle', () => {
      if (details.open) rules.history.add(it.id); else rules.history.delete(it.id);
    });
    details.append(el('summary', '', 'History (' + log.length + ')'));
    const list = el('ul', 'rule-log');
    for (const line of log.slice().reverse()) {
      const space = line.indexOf(' ');
      const when = space > 0 ? ruleTime(line.slice(0, space)) : '';
      list.append(el('li', '', when ? when + ': ' + line.slice(space + 1) : line));
    }
    details.append(list);
    return details;
  }

  function openFixForm(id) {
    rules.editing = { id };
    renderRules();
    const area = $('#rules-groups .rules-fixform textarea');
    if (area) area.focus();
  }

  function fixForm(it) {
    const form = el('form', 'rules-fixform');
    const label = el('label', 'welcome-field');
    label.append(el('span', '', 'What did you change to fix ' + it.id + '?'));
    const area = el('textarea');
    area.rows = 2;
    area.value = rules.drafts[it.id] || '';
    area.addEventListener('input', () => {
      rules.drafts[it.id] = area.value;
      const note = form.querySelector('.rule-msg');
      if (note) note.textContent = '';   // an old refusal does not stay beside the new text
    });
    label.append(area);
    const save = el('button', 'btn slim', 'Save fix');
    save.type = 'submit';
    const msg = el('span', 'note muted rule-msg');
    msg.setAttribute('role', 'status');
    const row = el('div', 'field-row');
    row.append(save, actionButton('Cancel', () => { rules.editing = null; renderRules(); }), msg);
    form.append(label, row);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (rules.busy) return;
      rules.busy = true;
      save.disabled = true;
      msg.className = 'note muted rule-msg';
      msg.textContent = 'Saving…';
      const result = await rulesPost('fix', { id: it.id, note: area.value });
      rules.busy = false;
      save.disabled = false;
      if (!result.ok) {
        msg.className = 'note err rule-msg';
        msg.textContent = result.message;
        return;
      }
      delete rules.drafts[it.id];
      rules.editing = null;
      renderRules();
      toast(it.id + ' is marked fixed. Attach a picture to verify it.');
    });
    return form;
  }

  function ruleCard(it) {
    const card = el('li', 'rule-item st-' + it.status);
    card.dataset.id = it.id;
    const box = el('span', 'rule-box rule-box-' + it.status);
    box.setAttribute('aria-hidden', 'true');
    if (it.status === 'verified') {
      box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="#04141a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 12.5l4 4 8-9"/></svg>';
    }
    const head = el('div', 'rule-head');
    head.append(box, el('span', 'rule-id', it.id), el('span', 'rule-status', RULE_WORDS[it.status] || it.status), el('span', 'rule-time', ruleTime(it.created)));
    const body = el('div', 'rule-body');
    if (it.view) body.append(ruleLine('Where', it.view));
    if (it.problem) body.append(ruleLine('Wrong', it.problem));
    if (it.rule) body.append(ruleLine('Rule', it.rule));
    if (it.fix && it.status !== 'open') body.append(ruleLine('Fix', it.fix));
    if (it.status === 'verified' && it.picture) body.append(ruleShot(it));
    if (rules.editing && rules.editing.id === it.id && it.status !== 'verified') body.append(fixForm(it));
    card.append(head, body, ruleActions(it), ruleHistory(it));
    return card;
  }

  function renderRulesSummary() {
    const data = rules.data;
    if (!data) {
      $('#rules-summary').textContent = 'Every correction you make becomes a rule. Each answer checks the rules first.';
      $('#rules-checked').textContent = '';
      return;
    }
    const c = data.counts;
    $('#rules-summary').textContent = data.items.length
      ? c.open + ' open, ' + c.fixed + ' fixed, ' + c.verified + ' verified. Each answer checks the rules first.'
      : 'Every correction you make becomes a rule. Each answer checks the rules first.';
    let checked = data.checks
      ? 'Checked before ' + data.checks + (data.checks === 1 ? ' answer' : ' answers')
      : 'No answer has checked the rules yet';
    if (data.checks && data.lastCheck) checked += ', last check ' + ruleTime(data.lastCheck);
    checked += '. The next answer checks ' + data.nextAnswerRules + (data.nextAnswerRules === 1 ? ' rule' : ' rules') + '.';
    $('#rules-checked').textContent = checked;
  }

  function setRulesError() {
    $('#rules-error').hidden = !rules.error;
    $('#rules-error-text').textContent = rules.error;
  }

  function renderRules() {
    rules.shown = rulesSignature();
    renderRulesSummary();
    setRulesError();
    const items = rules.data ? rules.data.items : [];
    $('#rules-loading').hidden = !!rules.data || !!rules.error;
    $('#rules-empty').hidden = !rules.data || items.length > 0;
    const groups = $('#rules-groups');
    groups.hidden = items.length === 0;
    groups.replaceChildren();
    const newest = items.slice().sort((a, b) => ruleNumber(b.id) - ruleNumber(a.id));
    for (const [status, label] of RULE_GROUPS) {
      const inGroup = newest.filter((it) => it.status === status);
      if (!inGroup.length) continue;
      const section = el('section', 'rules-group');
      section.append(el('h4', '', label + ' (' + inGroup.length + ')'));
      const list = el('ul', 'rules-list');
      for (const it of inGroup) list.append(ruleCard(it));
      section.append(list);
      groups.append(section);
    }
  }

  function showRulesBadge() {
    const counts = rules.data && rules.data.counts;
    const open = counts ? counts.open : 0;
    const badge = $('#rules-badge');
    badge.hidden = !open;
    badge.textContent = open > 99 ? '99+' : String(open);
    $('#btn-rules').title = counts
      ? 'Corrections: ' + counts.open + ' open, ' + counts.fixed + ' fixed, ' + counts.verified + ' verified'
      : 'Corrections';
  }

  async function refreshRules() {
    if (refreshRules.running) return;
    refreshRules.running = true;
    try {
      rules.data = await api('/api/corrections');
      rules.error = '';
    } catch (err) {
      rules.error = err.message || 'The corrections could not be read.';
    } finally {
      refreshRules.running = false;
    }
    showRulesBadge();
    if (!rules.open || rulesSignature() === rules.shown) return;
    if ($('#rules-groups').contains(document.activeElement)) {
      renderRulesSummary();   // the list stays still while the person types in it
      setRulesError();
    } else {
      renderRules();
    }
  }

  // Sends one change to the server. Returns what happened in words; the caller shows it and draws the list again.
  async function rulesPost(path, body) {
    try {
      rules.data = await api('/api/corrections/' + path, 'POST', body);
      rules.error = '';
      showRulesBadge();
      return { ok: true, id: rules.data.id || '', message: '' };
    } catch (err) {
      return { ok: false, id: '', message: err.message || 'The correction could not be saved. Nothing was changed.' };
    }
  }

  async function reopenRule(id) {
    if (rules.busy) return;
    rules.busy = true;
    const result = await rulesPost('reopen', { id });
    rules.busy = false;
    if (!result.ok) {
      toast(result.message);
      return;
    }
    if (rules.editing && rules.editing.id === id) rules.editing = null;
    renderRules();
    toast(id + ' is open again. Every answer checks it.');
  }

  async function attachPicture(id, file, input) {
    if (!file) return;
    if (file.size > RULE_PICTURE_MAX) {
      input.value = '';
      toast('Pictures must be 5 MB or smaller.');
      return;
    }
    if (rules.busy) {
      input.value = '';
      return;
    }
    rules.busy = true;
    toast('Attaching the picture to ' + id + '…');
    try {
      const data = await blobToBase64(file);
      const result = await rulesPost('verify', { id, data });
      if (!result.ok) {
        toast(result.message);
        return;
      }
      renderRules();
      toast(id + ' is verified with your picture.');
    } catch (err) {
      toast(err.message || 'The picture could not be read.');
    } finally {
      rules.busy = false;
      input.value = '';
    }
  }

  function openRules() {
    rules.open = true;
    $('#rules-modal').hidden = false;
    renderRules();
    refreshRules();
    $('#rules-view').focus();
  }

  function closeRules() {
    rules.open = false;
    $('#rules-modal').hidden = true;
    $('#input').focus();
  }

  function bindRules() {
    $('#btn-rules').addEventListener('click', () => (rules.open ? closeRules() : openRules()));
    $('#rules-modal').addEventListener('click', (event) => {
      if (event.target.closest('[data-close]') || event.target === $('#rules-modal')) closeRules();
    });
    $('#rules-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      if (rules.busy) return;
      rules.busy = true;
      $('#rules-add').disabled = true;
      setNote('#rules-msg', 'Saving…');
      const result = await rulesPost('add', {
        view: $('#rules-view').value,
        problem: $('#rules-problem').value,
        rule: $('#rules-rule').value,
      });
      rules.busy = false;
      $('#rules-add').disabled = false;
      if (!result.ok) {
        setNote('#rules-msg', result.message, 'err');
        return;
      }
      $('#rules-view').value = '';
      $('#rules-problem').value = '';
      $('#rules-rule').value = '';
      setNote('#rules-msg', 'Saved as ' + result.id + '. Every answer checks it from now on.', 'ok');
      renderRules();
      $('#rules-view').focus();
    });
    $('#rules-retry').addEventListener('click', () => refreshRules());
    window.__rulesRefresh = refreshRules;  // for the page tests
    refreshRules();
    rules.timer = setInterval(refreshRules, 10000);
  }

  // ---- Preview Lab: a page of the Lab folder shown over the app, so a new feature can be tried before it goes in ----
  function setLab(open) {
    const box = $('#lab-modal');
    if (!box || (open && $('#btn-lab').hidden)) return;
    const frame = $('#lab-frame');
    if (open && !frame.getAttribute('src')) frame.src = '/lab/lab.html';
    box.hidden = !open;
    if (open) frame.focus(); else $('#input').focus();
  }

  function bindLab(available) {
    $('#btn-lab').hidden = !available;
    if (!available || bindLab.done) return;
    bindLab.done = true;
    $('#btn-lab').addEventListener('click', () => setLab($('#lab-modal').hidden));
    document.addEventListener('keydown', (event) => {
      if (event.ctrlKey && event.shiftKey && (event.key === 'L' || event.key === 'l')) {
        event.preventDefault();
        setLab($('#lab-modal').hidden);
      }
    });
    window.addEventListener('message', (event) => {
      if (event.origin === location.origin && event.data && event.data.aetherLab === 'close') setLab(false);
    });
  }

  function bindAgent() {
    bindTasks();
    bindLump();
    bindCall();
    $('#btn-threads').addEventListener('click', openAgent);
    // On a wide window the Threads button shows or hides the Tasks panel instead, so this is the way in there.
    $('#tasks-agent').addEventListener('click', openAgent);
    $('#agent-modal').addEventListener('click', (event) => {
      if (event.target.closest('[data-close]') || event.target === $('#agent-modal')) closeAgent();
    });
    $('#agent-running').addEventListener('change', (event) => agentPost('running', { on: event.target.checked }));
    $('#eta-on').addEventListener('change', (event) => saveWorkSetting({ etaOnWork: event.target.checked }));
    $('#ask-first').addEventListener('change', (event) => saveWorkSetting({ askFirst: event.target.checked }));
    document.querySelectorAll('input[name="plan-out"]').forEach((radio) => {
      radio.addEventListener('change', (event) => { if (event.target.checked) saveWorkSetting({ whenPlanRunsOut: event.target.value }); });
    });
    $('#api-model').addEventListener('change', (event) => saveWorkSetting({ apiModel: event.target.value }));
    loadWorkSettings();
    $('#agent-start').addEventListener('click', async () => {
      const goal = $('#agent-goal').value.trim();
      if (!goal) {
        setNote('#agent-msg', 'Write what the thread should do first.', 'err');
        return;
      }
      if (await agentPost('threads', { goal, model: $('#agent-model').value })) {
        $('#agent-goal').value = '';
        setNote('#agent-msg', 'Started.', 'ok');
      }
    });
    refreshAgent();
    agent.timer = setInterval(refreshAgent, 5000);
  }

  // ---- the Tasks panel: the board's threads as a right-hand list (All, Suggested, Scheduled)
  const tasksUi = { tab: 'all', query: '', closed: new Set(['can wait', 'resolved', 'archived']), open: true };
  const TASKS_KEY = 'aether.tasksOpen';
  const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

  function taskAge(ms) {
    if (!ms) return '';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h';
    if (s < 7 * 86400) return Math.floor(s / 86400) + 'd';
    return Math.floor(s / (7 * 86400)) + 'w';
  }

  // A ring: dotted while a thread has not started, a green arc as it works, a full green ring when it is ready.
  function taskRing(t, kind) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'task-ring');
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', '12'); c.setAttribute('cy', '12'); c.setAttribute('r', '8.5');
    c.setAttribute('fill', 'none'); c.setAttribute('stroke-width', '2.4');
    const circ = 2 * Math.PI * 8.5;
    if (kind === 'idea') {
      svg.innerHTML = '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" fill="none" stroke="#b4cdc9" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>';
      return svg;
    }
    if (kind === 'ready') {
      c.setAttribute('stroke', '#7cf5a0');
    } else if (kind === 'working') {
      c.setAttribute('stroke', '#7cf5a0');
      const part = Math.min(0.85, Math.max(0.3, (t.steps || 1) / 20 + 0.2));
      c.setAttribute('stroke-dasharray', (circ * part).toFixed(1) + ' ' + circ.toFixed(1));
      c.setAttribute('transform', 'rotate(-90 12 12)');
    } else if (kind === 'paused') {
      c.setAttribute('stroke', '#7f9c99');
    } else {
      c.setAttribute('stroke', '#b4cdc9');
      c.setAttribute('stroke-dasharray', '2.6 3.2');
    }
    svg.appendChild(c);
    return svg;
  }

  function taskRow(t, group) {
    const row = el('div', 'task-row');
    const lastNote = t.notes && t.notes.length ? t.notes[t.notes.length - 1] : '';
    let kind = 'new';
    if (group === 'resolved') kind = 'ready';
    else if (t.status === 'paused') kind = 'paused';
    else if (t.status === 'active' && t.steps > 0) kind = 'working';
    row.append(taskRing(t, kind), el('div', 'task-title', t.title), el('div', 'task-age', taskAge(t.updated)));
    const sub = el('div', 'task-sub');
    if (group === 'resolved') {
      sub.append(el('span', 'ready', 'Ready for review'));
      if (lastNote) sub.append(document.createTextNode(' \u00b7 ' + lastNote));
    } else if (group === 'archived') {
      sub.textContent = 'Archived';
    } else if (t.status === 'paused') {
      sub.textContent = 'Paused' + (lastNote ? ' \u00b7 ' + lastNote : '');
    } else {
      sub.textContent = lastNote ? 'Working \u00b7 ' + lastNote : 'Waiting for its first step';
    }
    sub.title = lastNote || sub.textContent;
    row.append(sub);
    row.title = t.title;
    return row;
  }

  function taskSuggestion(p) {
    const row = el('div', 'task-row suggest');
    row.append(taskRing({}, 'idea'), el('div', 'task-title', p.goal || agentAskText(p)), el('div'));
    const sub = el('div', 'task-sub', p.detail || '');
    sub.title = p.detail || '';
    row.append(sub);
    const start = el('button', 'task-start', p.action === 'create' ? 'Start' : 'Allow');
    start.type = 'button';
    start.addEventListener('click', (event) => {
      event.stopPropagation();
      agentPost('resolve', { id: p.id, approve: true });
    });
    row.append(start);
    return row;
  }

  function renderTasks() {
    const body = $('#tasks-body');
    const data = agent.data;
    if (!body || !data) return;
    const q = tasksUi.query.trim().toLowerCase();
    const match = (t) => !q || (t.title + ' ' + (t.goal || '')).toLowerCase().includes(q);
    const threads = data.threads || [];
    const groups = [
      { id: 'important', name: 'Important', items: threads.filter((t) => t.status === 'active' && match(t)), render: (t) => taskRow(t, 'important') },
      { id: 'can wait', name: 'Can wait', items: threads.filter((t) => t.status === 'paused' && match(t)), render: (t) => taskRow(t, 'wait') },
      { id: 'suggested', name: 'Suggested', items: (data.pending || []).filter((p) => !q || ((p.goal || '') + (p.detail || '')).toLowerCase().includes(q)), render: taskSuggestion },
      { id: 'resolved', name: 'Resolved', items: threads.filter((t) => t.status === 'done' && match(t)), render: (t) => taskRow(t, 'resolved') },
      { id: 'archived', name: 'Archived', items: (data.archived || []).filter(match), render: (t) => taskRow(t, 'archived') },
    ];
    const show = tasksUi.tab === 'suggested' ? ['suggested'] : tasksUi.tab === 'scheduled' ? ['important'] : groups.map((g) => g.id);
    const parts = [];
    for (const g of groups) {
      if (!show.includes(g.id)) continue;
      if (!g.items.length) continue;
      const open = tasksUi.tab !== 'all' || !tasksUi.closed.has(g.id) || !!q;
      const head = el('button', 'tasks-group-head' + (open ? ' open' : ''));
      head.type = 'button';
      head.innerHTML = '<span></span><span class="count"></span>' + CHEVRON;
      head.children[0].textContent = g.name;
      head.children[1].textContent = '\u00b7 ' + g.items.length;
      head.addEventListener('click', () => {
        if (tasksUi.closed.has(g.id)) tasksUi.closed.delete(g.id);
        else tasksUi.closed.add(g.id);
        renderTasks();
      });
      parts.push(head);
      if (open) for (const item of g.items) parts.push(g.render(item));
    }
    if (!parts.length) {
      const none = tasksUi.tab === 'suggested' ? 'Nothing suggested right now.'
        : tasksUi.tab === 'scheduled' ? 'No thread is running. Add a task above.'
        : q ? 'No task matches.' : 'No tasks yet. Add one and Aether starts on it.';
      parts.push(el('div', 'tasks-empty', none));
    }
    body.replaceChildren(...parts);
    updateRightIdle();
  }

  // The right column hides itself when Tasks and Notes are both empty (nothing to show, so the chat gets the width).
  // The Threads button in the side rail brings it back on request ("right-peek"); it hides again when closed.
  function updateRightIdle() {
    const app = $('#app');
    if (!app) return;
    const tasksEmpty = !!document.querySelector('#tasks-body .tasks-empty');
    const notesEmpty = !!document.querySelector('#notes-body .tasks-empty');
    const otherTab = ['#sounds-body', '#models-body', '#dash-body'].some((id) => { const el = $(id); return el && !el.hidden; });
    app.classList.toggle('right-idle', tasksEmpty && notesEmpty && !otherTab);
  }

  function setTasksOpen(on) {
    tasksUi.open = on;
    $('#right-col').hidden = !on;
    $('#app').classList.toggle('tasks-open', on);
    if (!on) $('#app').classList.remove('right-peek');
    try { localStorage.setItem(TASKS_KEY, on ? '1' : '0'); } catch (err) { /* private mode */ }
    if (on) { renderTasks(); setRtab(rtab); }
  }


  // ---- Notes card under Tasks in the right sidebar, with a draggable divider between the two cards
  const notesUi = { list: [], editing: '' };
  const SPLIT_KEY = 'aether.split';

  // The divider is a spring: the cards chase the pointer with a little overshoot, and wobble to rest when you let go.
  const split = { pos: 58, vel: 0, target: 58, raf: 0, last: 0 };
  const SPLIT_MIN = 25, SPLIT_MAX = 75;

  function paintSplit(pos) {
    const col = $('#right-col');
    col.style.setProperty('--split-top', pos.toFixed(2));
    col.style.setProperty('--split-bot', (100 - pos).toFixed(2));
  }

  function stepSplit(now) {
    const dt = Math.min(0.032, Math.max(0.001, (now - split.last) / 1000));
    split.last = now;
    const stiffness = 190, damping = 9;  // under-damped: it overshoots about a third of the way, then settles
    split.vel += (-stiffness * (split.pos - split.target) - damping * split.vel) * dt;
    split.pos += split.vel * dt;
    // Never past the panel limits, so a card is never squashed to nothing in the swing.
    split.pos = Math.max(SPLIT_MIN - 12, Math.min(SPLIT_MAX + 12, split.pos));
    paintSplit(split.pos);
    if (Math.abs(split.pos - split.target) < 0.04 && Math.abs(split.vel) < 0.15) {
      split.pos = split.target;
      split.vel = 0;
      paintSplit(split.pos);
      split.raf = 0;
      return;
    }
    split.raf = requestAnimationFrame(stepSplit);
  }

  function setSplit(top, jump) {
    const t = Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, Math.round(top * 10) / 10));
    split.target = t;
    $('#split-grip').setAttribute('aria-valuenow', String(Math.round(t)));
    try { localStorage.setItem(SPLIT_KEY, String(t)); } catch (err) { /* private mode */ }
    const calm = jump || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (calm) {
      split.pos = t;
      split.vel = 0;
      paintSplit(t);
      return t;
    }
    if (!split.raf) {
      split.last = performance.now();
      split.raf = requestAnimationFrame(stepSplit);
    }
    return t;
  }

  function bindSplit() {
    let saved = 58;
    try { saved = Number(localStorage.getItem(SPLIT_KEY)) || 58; } catch (err) { /* private mode */ }
    setSplit(saved, true);  // the first paint is not animated
    const grip = $('#split-grip');
    const col = $('#right-col');
    const fromPointer = (event) => {
      const box = col.getBoundingClientRect();
      return ((event.clientY - box.top) / box.height) * 100;
    };
    grip.addEventListener('pointerdown', (event) => {
      grip.setPointerCapture(event.pointerId);
      grip.classList.add('drag');
      startY = event.clientY; lastY = event.clientY; moved = false;
      setSplit(fromPointer(event));
    });
    let lastBlip = 0, lastY = 0, startY = 0, moved = false;
    grip.addEventListener('pointermove', (event) => {
      if (!grip.classList.contains('drag')) return;
      setSplit(fromPointer(event));
      // A faint stretch blip while dragging: at most every 110 ms and only when the bar really moved.
      const now = performance.now();
      if (Math.abs(event.clientY - startY) > 12) moved = true;
      if (now - lastBlip > 110 && Math.abs(event.clientY - lastY) > 10) { lastBlip = now; lastY = event.clientY; playSound('stretch'); }
    });
    const end = () => {
      if (!grip.classList.contains('drag')) return;
      grip.classList.remove('drag');
      // The boing when the bar was really dragged (not just clicked), as it springs into place.
      if (moved || Math.abs(split.pos - split.target) > 0.8) playSound('wobble');
      moved = false;
    };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
    grip.addEventListener('dblclick', () => setSplit(58));
    grip.addEventListener('keydown', (event) => {
      const now = Number(grip.getAttribute('aria-valuenow')) || 58;
      if (event.key === 'ArrowUp') { event.preventDefault(); setSplit(now - 4); }
      if (event.key === 'ArrowDown') { event.preventDefault(); setSplit(now + 4); }
    });
  }

  // ---- lower card tabs: Notes, Sounds (history with replay), Dashboards (html pages Aether made in the work folder)
  let rtab = 'notes';
  // A page reload (a web or core update swaps the files under the same window) keeps what the person was doing:
  // the typed draft, the chat's scroll place and the open lower tab. Saved when the page goes away, put back at start.
  const RELOAD_KEY = 'aether.reloadState';
  function saveForReload() {
    try {
      const draft = $('#input') ? $('#input').value : '';
      const th = $('#thread');
      sessionStorage.setItem(RELOAD_KEY, JSON.stringify({ t: Date.now(), draft, scroll: th ? th.scrollTop : 0, atEnd: th ? !!nearBottom() : true, rtab }));
    } catch (err) { /* storage is off: nothing is kept */ }
  }
  function restoreAfterReload() {
    try {
      const raw = sessionStorage.getItem(RELOAD_KEY);
      if (!raw) return;
      sessionStorage.removeItem(RELOAD_KEY);
      const st = JSON.parse(raw);
      if (!st || Date.now() - st.t > 120000) return;  // only a reload that just happened
      const input = $('#input');
      if (st.draft && input && !input.value) { input.value = st.draft; autosize(); }
      if (st.rtab && typeof setRtab === 'function') setRtab(st.rtab);
      const th = $('#thread');
      if (th && !st.atEnd) requestAnimationFrame(() => { th.scrollTop = st.scroll; });
    } catch (err) { /* a bad value is ignored */ }
  }
  window.addEventListener('pagehide', saveForReload);
  window.AetherTest = Object.assign(window.AetherTest || {}, { saveForReload });

  function setRtab(tab) {
    rtab = tab;
    for (const b of document.querySelectorAll('#rtabs button')) { const on = b.dataset.rtab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
    $('#notes-body').hidden = tab !== 'notes';
    $('#sounds-body').hidden = tab !== 'sounds';
    $('#models-body').hidden = tab !== 'models';
    $('#dash-body').hidden = tab !== 'dash';
    $('#notes-new').hidden = tab !== 'notes';
    if (tab === 'notes') loadNotes();
    if (tab === 'sounds') renderSoundHistory();
    if (tab === 'models') loadModels();
    if (tab === 'dash') loadDashboards();
  }
  function agoText(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return s + ' s ago';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    return Math.floor(s / 3600) + ' h ago';
  }
  function renderSoundHistory() {
    const body = $('#sounds-body');
    body.textContent = '';
    if (!soundHistory.length) { body.appendChild(el('div', 'tasks-empty', 'No sounds yet. When Aether makes one, it shows up here and you can play it again.')); return; }
    for (const item of soundHistory) {
      const row = el('div', 'snd-row');
      const text = el('div', 'snd-text');
      text.append(el('strong', '', SOUND_LABELS[item.name] || item.name), el('small', '', agoText(item.at)));
      const play = el('button', 'snd-play');
      play.type = 'button';
      play.setAttribute('aria-label', 'Play ' + (SOUND_LABELS[item.name] || item.name) + ' again');
      play.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
      play.addEventListener('click', () => playSound(item.name, { replay: true }));
      row.append(text, play);
      body.appendChild(row);
    }
  }
  async function loadDashboards() {
    const body = $('#dash-body');
    let list = [];
    try { list = (await api('/api/dashboards')).dashboards || []; } catch (err) { list = []; }
    body.textContent = '';
    if (!list.length) { body.appendChild(el('div', 'tasks-empty', 'No dashboards yet. Ask Aether to make one and it saves a page here.')); return; }
    for (const d of list) {
      const row = el('button', 'dash-row');
      row.type = 'button';
      const text = el('div', 'dash-text');
      text.append(el('strong', '', d.name.replace(/\.html?$/i, '')), el('small', '', d.modified ? agoText(d.modified) : ''));
      row.appendChild(text);
      row.addEventListener('click', () => openDashboard(d));
      body.appendChild(row);
    }
  }
  async function openDashboard(d) {
    try {
      const res = await fetch('/api/dashboards/' + encodeURIComponent(d.name), { headers: { 'X-Aether-Token': TOKEN } });
      if (!res.ok) throw new Error('That dashboard is gone.');
      $('#dash-title').textContent = d.name.replace(/\.html?$/i, '');
      // A fresh sandboxed frame each time: its scripts run, but it cannot reach Aether or the page's storage.
      const frame = document.createElement('iframe');
      frame.className = 'dash-frame';
      frame.title = 'Dashboard';
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.srcdoc = await res.text();
      $('#dash-stage').replaceChildren(frame);
      $('#dash-modal').hidden = false;
    } catch (err) { toast(err.message); }
  }

  // ---- Models: every 3D model Forge 3D makes is kept in the model library (<data>\models); this tab searches it ----
  const MODELS = { Lib: null, cards: [], q: '', tag: '', fav: false, open: '', confirm: '', loaded: false, token: 0 };
  function openLabAt(previewId, selectId) {
    try { localStorage.setItem('aetherLab.last', previewId); } catch (err) { /* storage off */ }
    try { if (selectId) sessionStorage.setItem('aether.lib.select', selectId); } catch (err) { /* storage off */ }
    setLab(true);
    try { const w = $('#lab-frame').contentWindow; if (w && w.AetherLab) w.AetherLab.open(previewId); } catch (err) { /* the lab opens by itself */ }
  }
  async function loadModels() {
    const body = $('#models-body');
    const my = ++MODELS.token;
    if (!MODELS.loaded) body.replaceChildren(el('div', 'tasks-empty', 'Loading your models...'));
    try {
      if (!MODELS.Lib) MODELS.Lib = await import('/lab/library.js?v=1');
      const cards = await MODELS.Lib.list();
      if (my !== MODELS.token) return;
      MODELS.cards = cards;
      MODELS.loaded = true;
    } catch (err) {
      if (my !== MODELS.token) return;
      body.replaceChildren(el('div', 'tasks-empty', MODELS.Lib ? 'The model library could not be read: ' + err.message : 'The model library needs the lab folder next to Aether.exe.'));
      return;
    }
    renderModels();
  }
  function modelsVisible() {
    return MODELS.Lib.search(MODELS.cards, MODELS.q, { tag: MODELS.tag, favOnly: MODELS.fav, sort: 'new' });
  }
  function modelsSaveError(err) { toast(err && err.message ? err.message : 'That did not work.'); }
  function renderModels() {
    const body = $('#models-body');
    const keep = body.querySelector('.mdl-search');
    const hadFocus = keep && document.activeElement === keep;
    const L = MODELS.Lib;
    body.textContent = '';
    if (!MODELS.cards.length) {
      const empty = el('div', 'tasks-empty', 'No models yet. When Forge 3D makes a 3D model, it is saved here by itself.');
      body.appendChild(empty);
      const go = el('button', 'mdl-btn on', 'Open Forge 3D');
      go.type = 'button';
      go.addEventListener('click', () => openLabAt('@forge'));
      body.appendChild(go);
      return;
    }
    const top = el('div', 'mdl-top');
    const search = el('input', 'mdl-search');
    search.type = 'search'; search.placeholder = 'Search models'; search.value = MODELS.q; search.setAttribute('aria-label', 'Search models');
    search.addEventListener('input', () => { MODELS.q = search.value; renderModels(); });
    const fav = el('button', 'mdl-star' + (MODELS.fav ? ' on' : ''), '\u2605');
    fav.type = 'button'; fav.title = 'Only favourites'; fav.setAttribute('aria-pressed', String(MODELS.fav));
    fav.addEventListener('click', () => { MODELS.fav = !MODELS.fav; renderModels(); });
    const labBtn = el('button', 'mdl-btn', 'See in 3D');
    labBtn.type = 'button'; labBtn.title = 'Open the model library with the 3D viewer';
    labBtn.addEventListener('click', () => openLabAt('model-library'));
    top.append(search, fav, labBtn);
    body.appendChild(top);
    const tags = L.allTags(MODELS.cards).slice(0, 14);
    if (tags.length) {
      const chips = el('div', 'mdl-chips');
      for (const t of tags) {
        const b = el('button', 'mdl-chip' + (MODELS.tag === t.tag ? ' on' : ''), t.tag);
        b.type = 'button';
        b.addEventListener('click', () => { MODELS.tag = MODELS.tag === t.tag ? '' : t.tag; renderModels(); });
        chips.appendChild(b);
      }
      body.appendChild(chips);
    }
    const rows = modelsVisible();
    if (!rows.length) {
      body.appendChild(el('div', 'tasks-empty', 'Nothing matches. Try fewer words.'));
    }
    for (const c of rows) body.appendChild(modelRow(c));
    if (hadFocus) { const s = body.querySelector('.mdl-search'); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }
  }
  function modelRow(c) {
    const L = MODELS.Lib;
    const wrap = el('div', 'mdl' + (MODELS.open === c.id ? ' open' : ''));
    const head = el('button', 'mdl-head');
    head.type = 'button';
    head.setAttribute('aria-expanded', String(MODELS.open === c.id));
    const pic = el('span', 'mdl-pic');
    if (c.thumb) pic.style.backgroundImage = 'url("' + c.thumb + '")';
    const text = el('span', 'mdl-text');
    text.append(el('strong', '', (c.fav ? '\u2605 ' : '') + c.name), el('small', '', c.parts + (c.parts === 1 ? ' part' : ' parts') + ' \u00b7 ' + c.tris.toLocaleString() + ' triangles \u00b7 ' + agoText(c.updated)));
    head.append(pic, text);
    head.addEventListener('click', () => { MODELS.open = MODELS.open === c.id ? '' : c.id; MODELS.confirm = ''; renderModels(); });
    wrap.appendChild(head);
    if (MODELS.open !== c.id) return wrap;
    const more = el('div', 'mdl-more');
    if (c.thumb) { const big = el('div', 'mdl-big'); big.style.backgroundImage = 'url("' + c.thumb + '")'; more.appendChild(big); }
    const name = el('input', 'mdl-field'); name.value = c.name; name.maxLength = L.LIMITS.name; name.setAttribute('aria-label', 'Name');
    name.addEventListener('change', async () => { try { Object.assign(c, await L.update(c.id, { name: name.value })); renderModels(); } catch (err) { modelsSaveError(err); } });
    const tags = el('input', 'mdl-field'); tags.value = (c.tags || []).join(', '); tags.placeholder = 'Tags, separated by commas'; tags.setAttribute('aria-label', 'Tags');
    tags.addEventListener('change', async () => { try { Object.assign(c, await L.update(c.id, { tags: tags.value.split(',') })); renderModels(); } catch (err) { modelsSaveError(err); } });
    more.append(name, tags);
    if (c.prompt) more.appendChild(el('div', 'mdl-prompt', c.prompt));
    const acts = el('div', 'mdl-acts');
    const mk = (text, cls, fn) => { const b = el('button', 'mdl-btn ' + (cls || ''), text); b.type = 'button'; b.addEventListener('click', fn); acts.appendChild(b); };
    mk('See in 3D', 'on', () => openLabAt('model-library', c.id));
    mk('Open in Forge', '', () => { try { sessionStorage.setItem('aether.lib.open', c.id); } catch (err) { /* storage off */ } openLabAt('@forge'); });
    mk(c.fav ? '\u2605 Favourite' : '\u2606 Favourite', '', async () => { try { Object.assign(c, await L.update(c.id, { fav: !c.fav })); renderModels(); } catch (err) { modelsSaveError(err); } });
    mk('Save OBJ', '', async () => {
      try {
        const text = L.toOBJ(await L.get(c.id), c.name);
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        const a = document.createElement('a'); a.href = url; a.download = (c.name.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_') || 'model') + '.obj';
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
      } catch (err) { modelsSaveError(err); }
    });
    if (MODELS.confirm === c.id) {
      mk('Yes, delete', 'danger', async () => { try { await L.remove(c.id); MODELS.cards = MODELS.cards.filter((x) => x.id !== c.id); MODELS.open = ''; MODELS.confirm = ''; renderModels(); } catch (err) { modelsSaveError(err); } });
      mk('Keep it', '', () => { MODELS.confirm = ''; renderModels(); });
    } else {
      mk('Delete', 'danger', () => { MODELS.confirm = c.id; renderModels(); });
    }
    more.appendChild(acts);
    wrap.appendChild(more);
    return wrap;
  }
  function bindRtabs() {
    // new models made in Forge 3D show up while the tab is open (never while a name or tag is being typed)
    setInterval(() => {
      const typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('#models-body .mdl-field');
      if (rtab === 'models' && MODELS.loaded && !typing && !document.hidden) {
        MODELS.Lib.list().then((next) => {
          const sig = (a) => a.map((c) => c.id + ':' + c.updated + ':' + c.fav + ':' + c.name + ':' + (c.tags || []).join()).join('|');
          if (rtab === 'models' && sig(next) !== sig(MODELS.cards)) { MODELS.cards = next; renderModels(); }
        }).catch(() => { /* next time */ });
      }
    }, 4000);
    $('#rtabs').addEventListener('click', (event) => { const b = event.target.closest('button[data-rtab]'); if (b) setRtab(b.dataset.rtab); });
    $('#dash-close').addEventListener('click', () => { $('#dash-modal').hidden = true; $('#dash-stage').replaceChildren(); });
    $('#dash-modal').addEventListener('click', (event) => { if (event.target === $('#dash-modal')) $('#dash-close').click(); });
  }

  async function loadNotes() {
    try {
      const data = await api('/api/notes');
      notesUi.list = data.notes || [];
    } catch (err) {
      notesUi.list = [];
    }
    renderNotes();
  }

  function noteTitle(text) {
    const first = String(text || '').split('\n').find((l) => l.trim()) || 'Empty note';
    return first.length > 60 ? first.slice(0, 57) + '...' : first;
  }

  function renderNotes() {
    const body = $('#notes-body');
    if (!body) return;
    body.textContent = '';
    if (!notesUi.list.length) {
      body.appendChild(el('div', 'tasks-empty', 'No notes yet. Press + to write one.'));
      updateRightIdle();
      return;
    }
    let focusAfter = null;
    for (const note of notesUi.list) {
      const card = el('div', 'note-card' + (notesUi.editing === note.id ? ' editing' : ''));
      if (notesUi.editing === note.id) {
        const area = el('textarea', 'note-edit');
        area.value = note.text;
        area.rows = 4;
        area.setAttribute('aria-label', 'Note text');
        let saved = false;
        const save = async () => {
          if (saved) return;
          saved = true;
          notesUi.editing = '';
          const text = area.value.trim();
          try {
            if (!text) await api('/api/notes/' + note.id + '/delete', 'POST', {});
            else if (text !== note.text) await api('/api/notes/' + note.id + '/update', 'POST', { text });
          } catch (err) { toast(err.message); }
          loadNotes();
        };
        area.addEventListener('blur', save);
        area.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); area.blur(); } });
        card.appendChild(area);
        focusAfter = area;
      } else {
        const lines = String(note.text).split('\n');
        const open = el('button', 'note-open');
        open.type = 'button';
        open.append(el('strong', '', noteTitle(note.text)), el('span', '', lines.slice(1).join(' ').trim() || ' '));
        open.addEventListener('click', () => { notesUi.editing = note.id; renderNotes(); });
        const del = el('button', 'icon-btn note-del');
        del.type = 'button';
        del.setAttribute('aria-label', 'Delete this note');
        del.title = 'Delete';
        del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
        del.addEventListener('click', async () => {
          try { await api('/api/notes/' + note.id + '/delete', 'POST', {}); } catch (err) { toast(err.message); }
          loadNotes();
        });
        card.append(open, del);
      }
      body.appendChild(card);
    }
    if (focusAfter) focusAfter.focus();
  }

  async function newNote() {
    try {
      const made = await api('/api/notes', 'POST', { text: '' });
      notesUi.list.unshift(made);
      notesUi.editing = made.id;
      renderNotes();
    } catch (err) {
      toast(err.message);
    }
  }

  function bindTasks() {
    let saved = '1';
    try { saved = localStorage.getItem(TASKS_KEY) || '1'; } catch (err) { /* private mode */ }
    setTasksOpen(saved !== '0');
    $('#tasks-close').addEventListener('click', () => setTasksOpen(false));
    $('#notes-new').addEventListener('click', newNote);
    bindSplit();
    $('#btn-threads').addEventListener('click', (event) => {
      if (window.innerWidth >= 1000) {
        event.stopImmediatePropagation();
        const app = $('#app');
        if (app.classList.contains('right-idle')) {
          // Nothing to show: the button peeks the empty panel open, or closes it again.
          if (app.classList.contains('right-peek')) setTasksOpen(false);
          else { if (!tasksUi.open) setTasksOpen(true); app.classList.add('right-peek'); }
          return;
        }
        setTasksOpen(!tasksUi.open);
      }
    }, true);
    for (const tab of document.querySelectorAll('.tasks-tab')) {
      tab.addEventListener('click', () => {
        tasksUi.tab = tab.dataset.tab;
        for (const t of document.querySelectorAll('.tasks-tab')) t.classList.toggle('on', t === tab);
        renderTasks();
      });
    }
    $('#tasks-search-btn').addEventListener('click', () => {
      const box = $('#tasks-search');
      box.hidden = !box.hidden;
      if (box.hidden) { box.value = ''; tasksUi.query = ''; renderTasks(); } else box.focus();
    });
    $('#tasks-search').addEventListener('input', (event) => { tasksUi.query = event.target.value; renderTasks(); });
    $('#tasks-add').addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = $('#tasks-goal');
      const goal = input.value.trim();
      if (!goal) return;
      const usable = state.models.filter((m) => m.supported !== false);
      const model = usable.some((m) => m.id === state.draftModel) ? state.draftModel : (usable[0] || {}).id || '';
      if (!model) { toast('Pick a model first, then add the task.'); return; }
      if (await agentPost('threads', { goal, model })) {
        input.value = '';
        tasksUi.tab = 'all';
        for (const t of document.querySelectorAll('.tasks-tab')) t.classList.toggle('on', t.dataset.tab === 'all');
        renderTasks();
      }
    });
  }

  // ---- sounds: short original tones made in the page (AetherLib.sfxSamples). One switch in Settings turns them off.
  const SOUND_KEY = 'aether.sound';
  const VOICE_KEY = 'aether.voice';
  const sound = { on: true, ctx: null, buffers: {}, log: [] };
  try { sound.on = localStorage.getItem(SOUND_KEY) !== '0'; } catch (err) { /* storage is off */ }
  window.AetherSfxLog = sound.log;  // what was asked to play, newest last (the page tests read it; nothing else does)

  // The sounds Aether made, for the Sounds tab (quiet ticks like hover, typing and water are left out).
  const SOUND_LABELS = { send: 'Message sent', receive: 'Aether answered', done: 'Work finished', ask: 'Aether needs you', error: 'Something went wrong', callStart: 'Call started', callEnd: 'Call ended', toggle: 'Switch flipped' };
  const soundHistory = [];
  function playSound(name, vary) {
    if (!sound.on) return;
    if (SOUND_LABELS[name] && !(vary && vary.replay)) {
      soundHistory.unshift({ name, at: Date.now() });
      if (soundHistory.length > 40) soundHistory.pop();
      if (rtab === 'sounds') renderSoundHistory();
    }
    sound.log.push(name);
    if (sound.log.length > 200) sound.log.shift();
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!sound.ctx) sound.ctx = new Ctx();
      if (sound.ctx.state === 'suspended') sound.ctx.resume();
      if (!sound.buffers[name]) {
        const data = L.sfxSamples(name, sound.ctx.sampleRate);
        const buf = sound.ctx.createBuffer(1, data.length, sound.ctx.sampleRate);
        buf.copyToChannel(data, 0);
        sound.buffers[name] = buf;
      }
      const src = sound.ctx.createBufferSource();
      src.buffer = sound.buffers[name];
      if (vary && vary.rate && src.playbackRate) src.playbackRate.value = vary.rate;
      if (vary && vary.gain && sound.ctx.createGain) {
        const gain = sound.ctx.createGain();
        gain.gain.value = vary.gain;
        src.connect(gain);
        gain.connect(sound.ctx.destination);
      } else {
        src.connect(sound.ctx.destination);
      }
      src.start();
    } catch (err) {
      // No audio on this PC: the app works the same without it.
    }
  }

  // A tiny tick while the PERSON scrolls: one every 56 pixels, never more than about 15 a second. Scrolling the page makes
  // by itself (a reply being written keeps the bottom in view) is told apart by whether the wheel, a finger, a key or the
  // scroll bar was used just before, so only real scrolling ticks. It follows the sound switch and has its own choice.
  // ---- autocorrect in the message box (on by default; Settings can turn it off)
  const AUTOCORRECT_KEY = 'aether.autocorrect';
  const autoFix = { on: true, last: null };
  try { autoFix.on = localStorage.getItem(AUTOCORRECT_KEY) !== '0'; } catch (err) { /* storage is off: stays on */ }
  function bindAutocorrect() {
    const input = $('#input');
    if (!input) return;
    input.addEventListener('input', (event) => {
      if (!autoFix.on || event.isComposing || event.inputType !== 'insertText') { if (event.inputType !== 'insertText') autoFix.last = null; return; }
      const caret = input.selectionStart;
      if (caret !== input.selectionEnd) return;
      const fix = L.autocorrect(input.value, caret);
      if (!fix) { autoFix.last = null; return; }
      input.value = fix.text;
      input.setSelectionRange(fix.caret, fix.caret);
      autoFix.last = fix;
      autosize();
    });
    input.addEventListener('keydown', (event) => {
      const undo = event.key === 'Backspace' || ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z');
      if (!undo || !autoFix.last) return;
      const back = L.undoCorrection(input.value, input.selectionStart, autoFix.last);
      autoFix.last = null;
      if (!back || input.selectionStart !== input.selectionEnd) return;
      event.preventDefault();
      input.value = back.text;
      input.setSelectionRange(back.caret, back.caret);
      autosize();
    });
    const box = $('#autocorrect-on');
    if (box) {
      box.checked = autoFix.on;
      box.addEventListener('change', () => {
        autoFix.on = box.checked;
        autoFix.last = null;
        try { localStorage.setItem(AUTOCORRECT_KEY, autoFix.on ? '1' : '0'); } catch (err) { /* storage is off */ }
      });
    }
  }

  // ---- Scribble halo drawing. Everything is drawn with shaky, overdrawn strokes; a new "boil" of jitter every ~110 ms.
  const HALO_INK = '#bff7ea', HALO_TEAL = '#5df0d1';
  function drawHalo(cv, opt) {
    const g = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    let seed = (opt.seed || 1) * 9301 + 49297;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const rr = (a, b) => a + (b - a) * rnd();
    const lvl = Math.min(1, Math.max(0, opt.level || 0));
    const t = opt.t || 0;
    g.clearRect(0, 0, W, H);
    g.save();
    g.scale(W / 440, W / 440);
    const VH = H / (W / 440);
    const cx = 220, cy = VH * 0.5;
    g.lineCap = 'round'; g.lineJoin = 'round';
    const stroke = (pts, col, w, al, j) => {
      g.strokeStyle = col; g.globalAlpha = al; g.lineWidth = w * rr(0.85, 1.15); g.beginPath();
      pts.forEach((q, i) => { const x = q[0] + rr(-j, j), y = q[1] + rr(-j, j); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke(); g.globalAlpha = 1;
    };
    const line = (r, amp, k, ph, col, w, passes, jit) => {
      for (let q = 0; q < passes; q++) {
        const pts = []; const n = 110, off = rr(0, 0.4);
        for (let i = 0; i <= n; i++) {
          const a = i / n * 6.4 + off;
          const rad = r + rr(-jit, jit) + amp * (Math.sin(a * k + ph) * 0.6 + Math.sin(a * (2 * k + 1) + ph * 2) * 0.4);
          pts.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
        }
        stroke(pts, col, w, q ? 0.55 : 1, 0.3);
      }
    };
    const amp = 4 + lvl * 22;
    line(100, amp * 0.8, 7, t * 1.3 + 0.4, HALO_TEAL, 2.6, 3, 1.2);
    line(109, amp * 0.65, 5, -t * 1.1 + 2.2, '#5aa8ff', 2.2, 3, 1.2);
    line(85, amp * 0.4, 9, t * 0.9 + 1.1, '#9af0c8', 1.3, 2, 0.8);
    // the orb: soft fill, cross-hatching, a thick shaded side, a scribbled highlight, an inked rim
    const R = 52;
    g.beginPath(); g.arc(cx, cy, R, 0, 6.28); g.fillStyle = 'rgba(60,210,205,0.38)'; g.fill();
    g.save(); g.beginPath(); g.arc(cx, cy, R, 0, 6.28); g.clip();
    for (const [ang, gap, col, al] of [[0.9, 5, '#2a6fd6', 0.5], [-0.7, 6, HALO_TEAL, 0.45]]) {
      for (let q = -R * 1.5; q < R * 1.5; q += gap) {
        const x1 = cx + Math.cos(ang) * q - Math.sin(ang) * R * 1.4, y1 = cy + Math.sin(ang) * q + Math.cos(ang) * R * 1.4;
        const x2 = cx + Math.cos(ang) * q + Math.sin(ang) * R * 1.4, y2 = cy + Math.sin(ang) * q - Math.cos(ang) * R * 1.4;
        stroke([[x1, y1], [x2, y2]], col, 1.1, al, 1);
      }
    }
    g.restore();
    for (let k = 0; k < 6; k++) stroke([[cx + R * 0.35 + k * 2.6, cy + R * 0.7 - k * 1.6], [cx + R * 0.75, cy + R * 0.1 + k * 3.4]], '#12304a', 2, 0.7, 0.8);
    for (let k = 0; k < 4; k++) stroke([[cx - R * 0.55, cy - R * 0.45 + k * 2.6], [cx - R * 0.25, cy - R * 0.7 + k * 2.6]], '#fff', 1.8, 0.8, 0.7);
    for (let q = 0; q < 3; q++) {
      const pts = []; const off = rr(0, 6), over = rr(0.05, 0.4);
      for (let i = 0; i <= 44; i++) { const a = off + i / 44 * (6.28 + over); pts.push([cx + Math.cos(a) * (R + rr(-1.4, 1.4)), cy + Math.sin(a) * (R + rr(-1.4, 1.4))]); }
      stroke(pts, HALO_INK, 2.4, q ? 0.6 : 1, 0.3);
    }
    g.restore();
  }

  const halo = { on: false, raf: 0, last: 0, level: 0, t: 0 };
  function haloLevel() {
    const real = window.__vibeLevel || 0;
    if (call.on && call.muted) return 0.04;
    if (call.speaking) return Math.max(real, 0.25 + 0.2 * Math.sin(halo.t * 7) * Math.sin(halo.t * 2.3 + 1));
    return Math.max(real * 0.8, 0.07 + 0.05 * Math.sin(halo.t * 1.6));
  }
  function haloFrame(now) {
    halo.raf = 0;
    if (!halo.on) return;
    const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const every = still ? 1000 : 110;
    halo.t = now / 1000;
    if (now - halo.last >= every) {
      halo.last = now;
      halo.level += (haloLevel() - halo.level) * 0.5;
      const cv = $('#halo-canvas');
      if (cv) drawHalo(cv, { level: halo.level, t: halo.t, seed: Math.floor(now / every) + 1 });
    }
    halo.raf = requestAnimationFrame(haloFrame);
  }
  function renderHalo() {
    const root = $('#call-halo');
    if (!root) return;
    const show = call.on && document.body.getAttribute('data-callbar') === 'halo';
    root.hidden = !call.on;
    if (show && !halo.on) { halo.on = true; if (!halo.raf) halo.raf = requestAnimationFrame(haloFrame); }
    if (!show) halo.on = false;
    $('#halo-mute').classList.toggle('on', !!(call.on && call.muted));
    $('#halo-mute').setAttribute('aria-pressed', call.muted ? 'true' : 'false');
  }
  function renderHaloWords() {
    const tp = $('#halo-text');
    if (!tp) return;
    const aether = $('#call-aether').textContent || '';
    const you = $('#call-you').textContent || '';
    let text = aether || you;
    const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
    text = sentences.length ? sentences[sentences.length - 1] : text;
    if (text.length > 44) text = text.slice(0, 43).trim() + '\u2026';
    tp.textContent = aether || !you ? text : text;
    $('#halo-words').style.opacity = aether ? '1' : '0.6';
    const sec = Math.max(0, Math.floor((Date.now() - (call.startedAt || Date.now())) / 1000));
    $('#halo-time').textContent = callLength(sec);
  }

  // The call bar has a few looks. The settings list shows each one as a small live copy of the bar; clicking one picks it.
  const CALLBAR_KEY = 'aether.callBar';
  const CALLBARS = [
    { id: 'halo', name: 'Scribble halo', note: 'Hand-drawn orb and pencil line, words curved under it' },
    { id: 'classic', name: 'Classic', note: 'The bar as it was' },
    { id: 'slim', name: 'Slim', note: 'Thin bar, round hang-up button' },
    { id: 'line', name: 'Underline', note: 'No box, just a pencil line' },
    { id: 'ticket', name: 'Ticket', note: 'Dashed ticket, rubber-stamp End call' },
  ];
  function bindCallBar() {
    let choice = 'halo';
    try { const saved = localStorage.getItem(CALLBAR_KEY); if (CALLBARS.some((c) => c.id === saved)) choice = saved; } catch (err) { /* storage is off */ }
    const apply = () => {
      document.body.setAttribute('data-callbar', choice);
      renderHalo();
      document.querySelectorAll('#callbar-picks .cb-pick').forEach((b) => {
        const on = b.dataset.id === choice;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    };
    const holder = $('#callbar-picks');
    const strip = $('#call-strip');
    if (holder && strip) {
      for (const c of CALLBARS) {
        const btn = el('button', 'cb-pick');
        btn.type = 'button';
        btn.dataset.id = c.id;
        btn.setAttribute('role', 'radio');
        btn.appendChild(el('span', 'cb-name', c.name + ' · ' + c.note));
        const demo = document.createElement('div');
        demo.className = 'cb-demo';
        if (c.id === 'halo') {
          const cv = document.createElement('canvas');
          cv.width = 440; cv.height = 150; cv.className = 'cb-halo-demo';
          demo.appendChild(cv);
          btn.appendChild(demo);
          btn.addEventListener('click', () => { choice = c.id; try { localStorage.setItem(CALLBAR_KEY, choice); } catch (err) { /* storage is off */ } apply(); });
          holder.appendChild(btn);
          setTimeout(() => drawHalo(cv, { level: 0.5, seed: 3, demo: true }), 0);
          continue;
        }
        if (c.id !== 'classic') demo.dataset.callbar = c.id;
        const copy = strip.cloneNode(true);
        copy.removeAttribute('id');
        copy.hidden = false;
        copy.classList.add('speaking');
        copy.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
        copy.querySelectorAll('.sr, .cs-confirm, .cs-unmute').forEach((n) => n.remove());
        const pill = copy.querySelector('.call-pill');
        if (pill) { pill.hidden = false; pill.tabIndex = -1; }
        const sub = copy.querySelector('.cs-sub');
        if (sub) sub.textContent = '2:41 · listening';
        demo.appendChild(copy);
        btn.appendChild(demo);
        btn.addEventListener('click', () => {
          choice = c.id;
          try { localStorage.setItem(CALLBAR_KEY, choice); } catch (err) { /* storage is off */ }
          apply();
        });
        holder.appendChild(btn);
      }
    }
    apply();
  }
  const SCROLL_KEY = 'aether.scrollSound';
  const SCROLL_CHOICES = ['scroll1', 'scroll2', 'scroll3', 'off'];
  const scrolling = { choice: 'scroll1', until: 0, held: false, acc: 0, lastAt: 0, last: new WeakMap() };
  try { const saved = localStorage.getItem(SCROLL_KEY); if (SCROLL_CHOICES.includes(saved)) scrolling.choice = saved; } catch (err) { /* storage is off */ }
  function bindScrollSound() {
    const touch = () => { scrolling.until = Date.now() + 250; };
    document.addEventListener('wheel', touch, { capture: true, passive: true });
    document.addEventListener('touchmove', touch, { capture: true, passive: true });
    document.addEventListener('keydown', (event) => {
      const tag = event.target && event.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) touch();
    }, true);
    document.addEventListener('pointerdown', (event) => {
      const t = event.target;
      // A press on a scroll bar: the click lands to the right of the element's content.
      if (t && t.clientWidth && t.scrollHeight > t.clientHeight && event.offsetX >= t.clientWidth) scrolling.held = true;
    }, true);
    const release = () => { scrolling.held = false; };
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
    document.addEventListener('scroll', (event) => {
      const t = event.target === document ? document.scrollingElement : event.target;
      if (!t) return;
      const y = t.scrollTop;
      const before = scrolling.last.get(t);
      scrolling.last.set(t, y);
      if (before === undefined || !sound.on || scrolling.choice === 'off') return;
      if (!scrolling.held && Date.now() > scrolling.until) { scrolling.acc = 0; return; }
      scrolling.acc += Math.abs(y - before);
      if (scrolling.acc < 56) return;
      const now = Date.now();
      if (now - scrolling.lastAt < 65) return;
      scrolling.acc = 0;
      scrolling.lastAt = now;
      playSound(scrolling.choice, { rate: 0.94 + Math.random() * 0.12, gain: 0.8 + Math.random() * 0.2 });
    }, true);
  }

  // A soft tick when the mouse moves onto a button. Only a real mouse (not touch), never twice within 70 ms (a quick
  // sweep across several buttons stays gentle), never twice on the same button in a row, and it follows the sound switch.
  const HOVER_SELECTOR = 'button, [role="button"], a[href], summary, select, label.switch, .chip, .pill';
  function bindHoverSound() {
    let lastEl = null;
    let lastAt = 0;
    document.addEventListener('pointerover', (event) => {
      if (event.pointerType && event.pointerType !== 'mouse') return;
      const target = event.target && event.target.closest ? event.target.closest(HOVER_SELECTOR) : null;
      if (!target || target === lastEl || target.disabled || target.getAttribute('aria-disabled') === 'true') return;
      lastEl = target;
      const now = Date.now();
      if (now - lastAt < 70) return;
      lastAt = now;
      playSound('hover');
    }, true);
    document.addEventListener('pointerout', (event) => {
      if (!event.relatedTarget || !event.relatedTarget.closest || !event.relatedTarget.closest(HOVER_SELECTOR)) lastEl = null;
    }, true);
  }

  // ---- voice call: always-listening plus reading each reply aloud with a voice already installed in Windows
  const call = { on: false, speaking: false, queue: [], pulse: 0, voiceId: '', voiceFor: '', thinking: false, muted: false, waiting: [], abort: null, emojiTimer: 0, boilTimer: 0 };

  function voiceList() {
    return window.speechSynthesis && window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
  }

  function chosenVoice() {
    const voices = voiceList();
    let saved = '';
    try { saved = localStorage.getItem(VOICE_KEY) || ''; } catch (err) { /* storage is off */ }
    return voices.find((v) => v.voiceURI === saved) || voices.find((v) => v.localService && /^en/i.test(v.lang)) || voices.find((v) => /^en/i.test(v.lang)) || null;
  }

  // Water sounds: while Aether speaks in a call, small bubbles and soft ripples play at random, quietly, like the orb is water.
  const WATER_KEY = 'aether.water';
  const water = { on: true, timer: 0, last: '' };
  try { water.on = localStorage.getItem(WATER_KEY) !== '0'; } catch (err) { /* storage is off */ }
  function stopWater() { clearTimeout(water.timer); water.timer = 0; }
  function startWater() {
    if (water.timer || !water.on) return;
    const tick = () => {
      water.timer = 0;
      if (!call.on || !call.speaking || !water.on || !sound.on) return;
      const pool = ['bubble1', 'bubble2', 'bubble3', 'bubble1', 'bubble2', 'ripple'].filter((n) => n !== water.last);
      const name = pool[Math.floor(Math.random() * pool.length)];
      water.last = name;
      playSound(name, { rate: 0.85 + Math.random() * 0.4, gain: 0.6 + Math.random() * 0.4 });
      water.timer = setTimeout(tick, 140 + Math.random() * 280);
    };
    water.timer = setTimeout(tick, 60);
  }
  window.AetherWater = water;

  function renderCall() {
    if (call.on && call.speaking) startWater(); else stopWater();
    $('#call-pill').hidden = !call.on;
    $('#call-strip').hidden = !call.on;
    $('#call-strip').classList.toggle('speaking', call.speaking);
    $('#call-strip').classList.toggle('muted', call.on && call.muted);
    $('#cs-unmute').hidden = !(call.on && call.muted);
    document.body.classList.toggle('in-call', call.on);
    renderHalo();
    renderWake();
    if (!call.on) wakeLoop(1500);
    $('#btn-call').hidden = call.on;
    $('#call-pill').classList.toggle('speaking', call.speaking);
    $('#call-pill').title = call.on ? (call.speaking ? 'Aether is speaking. Click to end the call.' : 'Aether is listening. Click to end the call.') : '';
    $('#listen-pill').hidden = !hear.always || call.on;
  }

  function stopSpeaking() {
    call.endAfter = false;  // talking over the goodbye keeps the call going
    call.queue = [];
    call.speaking = false;
    stopMonitor();
    clearInterval(call.pulse);
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (err) { /* nothing was speaking */ }
    renderCall();
  }

  function speakNext() {
    if (!call.on || !call.queue.length) {
      call.speaking = false;
      stopMonitor();
      clearInterval(call.pulse);
      renderCall();
      if (call.on && call.endAfter) { call.endAfter = false; endCall(); return; }
      if (call.on) nextListen();
      return;
    }
    const synth = window.speechSynthesis;
    const utter = new window.SpeechSynthesisUtterance(call.queue.shift());
    const voice = chosenVoice();
    if (voice) { utter.voice = voice; utter.lang = voice.lang; }
    utter.onend = speakNext;
    utter.onerror = speakNext;
    synth.speak(utter);
  }

  function speakReply(text) {
    if (!call.on || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    const chunks = L.speechChunks(text);
    if (!chunks.length) return;
    if (call.speaking) {  // already talking (the quick answer): the next words follow it
      call.queue.push(...chunks);
      return;
    }
    call.queue = chunks;
    call.speaking = true;
    startMonitor();
    clearInterval(call.pulse);
    call.pulse = setInterval(() => { if (window.AetherOrb) window.AetherOrb.pulse(); }, 280);
    renderCall();
    speakNext();
  }

  // ---- the voice session: a separate session for the call that answers quickly and may pass the person's own words on
  // to the main session. It has web search only. The main session's replies are read out as they finish.
  function callCaption(you, aether) {
    if (you !== undefined) $('#call-you').textContent = you;
    if (aether !== undefined) $('#call-aether').textContent = aether;
    renderCallSub();
  }

  // The strip's second line: the last words said (Aether's if it spoke last), else the clock.
  function renderCallSub() {
    const sub = $('#cs-sub');
    if (!sub) return;
    const you = $('#call-you').textContent;
    const aether = $('#call-aether').textContent;
    const sec = Math.max(0, Math.floor((Date.now() - (call.startedAt || Date.now())) / 1000));
    const looking = call.lookUntil && Date.now() < call.lookUntil;
    const text = looking ? '\u25cf Looking at your screen' : aether ? 'Aether: ' + aether : you ? 'You: ' + you : callLength(sec) + (call.muted ? ' \u00b7 mic muted' : call.speaking ? ' \u00b7 speaking' : ' \u00b7 listening');
    sub.textContent = text;
    sub.title = text;
    renderHaloWords();
  }

  async function ensureVoiceSession() {
    if (!state.chat) await loadMainChat();
    if (call.voiceId && call.voiceFor === state.chat.id) return call.voiceId;
    const data = await api('/api/chats/' + state.chat.id + '/voice', 'POST', {});
    call.voiceId = data.id;
    call.voiceFor = state.chat.id;
    return call.voiceId;
  }

  async function askVoice(words, attachments) {
    const id = await ensureVoiceSession();
    call.abort = new AbortController();
    let text = '';
    let failure = '';
    const res = await fetch('/api/chats/' + id + '/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Aether-Token': TOKEN },
      body: JSON.stringify(attachments && attachments.length ? { text: words, attachments } : { text: words }),
      signal: call.abort.signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'The voice session did not answer (' + res.status + ').');
    }
    const parser = L.createLineParser((event) => {
      if (event.t === 'delta') text += event.text;
      else if (event.t === 'error') failure = event.message || 'The voice session failed.';
    });
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      parser.push(decoder.decode(chunk.value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
    if (failure) throw new Error(failure);
    return text;
  }

  // One thing the person said on the call. The words are exactly the transcript: if the voice session asks for the main
  // session, those same words are sent there, never a rewrite.
  const PC_KEY = 'aether.pc';
  const pcState = { on: true };
  try { pcState.on = localStorage.getItem(PC_KEY) !== '0'; } catch (err) { /* storage is off */ }

  async function pcCall(action, name, arg) {
    return api('/api/pc', 'POST', { action, name, arg });
  }

  const YES_RE = /^\s*(yes|yeah|yep|yup|sure|ok|okay|do it|go ahead|close it|please do|confirm)\b/i;
  const NO_RE = /^\s*(no|nope|nah|don'?t|do not|cancel|keep|stop|wait|never mind)\b/i;

  function setPendingClose(name) {
    call.pendingClose = name || '';
    const chip = $('#cs-confirm');
    chip.hidden = !call.pendingClose;
    $('#cs-confirm-name').textContent = call.pendingClose;
  }

  // Quick window actions from the voice session. Closing is only asked here: the person says yes (or taps Close) first.
  // Returns lines for the model about what happened, and a screenshot upload if it looked at the screen.
  async function runPcActions(list) {
    const lines = [];
    let shot = null;
    for (const act of list) {
      if (!call.on) break;
      if (!pcState.on) { lines.push('Window actions are switched off in Settings.'); break; }
      if (act.action === 'close') {
        setPendingClose(act.name);
        speakReply('Close ' + act.name + '? It may have unsaved work.');
        lines.push('Waiting for the person to confirm closing ' + act.name + '.');
        continue;
      }
      try {
        if (act.action === 'look') {
          call.lookUntil = Date.now() + 4500;
          renderCall();
          setTimeout(renderCall, 4600);
        }
        const r = await pcCall(act.action, act.name, act.arg);
        lines.push(r.text || (r.ok ? 'Done.' : 'That did not work.'));
        if (r.ok && r.id) shot = { id: r.id, name: r.name || 'screen.jpg' };
      } catch (err) {
        lines.push('That did not work: ' + err.message);
      }
    }
    return { lines, shot };
  }

  async function confirmClose(yes) {
    const name = call.pendingClose;
    if (!name) return;
    setPendingClose('');
    if (!yes) { callCaption(undefined, 'Okay, I will leave ' + name + ' open.'); return; }
    try {
      const r = await pcCall('close', name, '');
      callCaption(undefined, r.text);
      if (!r.ok) toast(r.text);
    } catch (err) {
      toast(err.message);
    }
  }

  // Muting the mic on a call. Aether may do it only when the person asks (checked here, not just in its instructions).
  const MUTE_ASK_RE = /\b(mute|silence)\b.{0,20}\b(me|my|mic|microphone)\b|\b(mute|silence) (me|the mic|my mic|my microphone|it)\b|\bturn (off|down) (my|the) (mic|microphone)\b|\bstop listening( to me)?\b/i;
  async function muteMic(on) {
    call.muted = !!on;
    if (on) {
      clearTimeout(hear.waitTimer);
      try {
        await stopMonitor();  // the loudness watch used while Aether speaks
        if (hear.state === 'recording') await stopHearing(false);
      } catch (err) { /* it had already stopped */ }
    } else {
      nextListen();
    }
    renderCall();
    renderCallSub();
  }

  // The person's words on the call: a yes or no answers a pending "close it?" and goes no further.
  async function callUtterance(words) {
    if (call.thinking) {
      call.waiting.push(words);
      return;
    }
    if (call.pendingClose) {
      if (YES_RE.test(words)) { callCaption(words, ''); await confirmClose(true); nextListen(); return; }
      if (NO_RE.test(words)) { callCaption(words, ''); await confirmClose(false); nextListen(); return; }
      setPendingClose('');  // something else was said: the question is dropped
    }
    call.thinking = true;
    callCaption(words, '');
    try {
      let asked = words;
      let attachments = null;
      for (let round = 0; round < 3; round++) {
        const reply = L.parseVoiceReply(await askVoice(asked, attachments));
        if (!call.on) return;
        if (reply.emoji) showEmoji(reply.emoji);
        callCaption(undefined, reply.speak);
        if (reply.speak) speakReply(reply.speak);
        let followUp = false;
        if (reply.pc.length) {
          const done = await runPcActions(reply.pc);
          const wantsResult = reply.pc.some((p) => p.action === 'list' || p.action === 'look');
          if (wantsResult && call.on) {
            asked = '[Result of your window action] ' + done.lines.join(' ');
            attachments = done.shot ? [done.shot] : null;
            followUp = true;
          }
        }
        if (reply.main) {
          for (let i = 0; i < 600 && state.busy && call.on; i++) await new Promise((r) => setTimeout(r, 100));
          if (call.on && !state.busy) {
            $('#input').value = words;
            autosize();
            await send();
          }
        }
        if (reply.muteMic && call.on) {
          // Only when the person asked in these very words. A mute Aether decided on by itself is ignored.
          if (MUTE_ASK_RE.test(words)) await muteMic(true);
        }
        if (reply.endCall && call.on) {
          if (call.speaking) call.endAfter = true;
          else endCall();
          return;
        }
        if (!followUp) break;
      }
    } catch (err) {
      if (call.on && err.name !== 'AbortError') {
        toast(err.message);
        playSound('error');
      }
    } finally {
      call.thinking = false;
      call.abort = null;
      if (call.on && call.waiting.length) callUtterance(call.waiting.shift());
      else nextListen();
    }
  }

  // ---- hand-drawn emojis: wobbly pencil lines, drawn twice, with a "boiling" shake like a flip-book
  function sketchRng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const num = (n) => n.toFixed(1);
  function smooth(points, closed) {
    // A soft curve through the points (Catmull-Rom turned into Bezier pieces).
    const n = points.length;
    const at = (i) => points[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
    let d = 'M' + num(points[0][0]) + ' ' + num(points[0][1]);
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
      d += ' C' + num(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + num(p1[1] + (p2[1] - p0[1]) / 6) + ' '
        + num(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + num(p2[1] - (p3[1] - p1[1]) / 6) + ' ' + num(p2[0]) + ' ' + num(p2[1]);
    }
    return d;
  }

  // Each stroke is drawn twice: a firm one and a thin, slightly off one, like going over a line again.
  function strokes(pointsList, rng, jitter, closed) {
    let out = '';
    for (const points of pointsList) {
      const pass = (amt, cls) => {
        const wobbly = points.map(([x, y]) => [x + (rng() - 0.5) * amt, y + (rng() - 0.5) * amt]);
        out += '<path' + (cls ? ' class="' + cls + '"' : '') + ' d="' + smooth(wobbly, closed) + '"/>';
      };
      pass(jitter, '');
      pass(jitter * 1.8, 'thin');
    }
    return out;
  }

  function ring(cx, cy, rx, ry, rng, start) {
    const pts = [];
    const steps = 9;
    for (let i = 0; i < steps; i++) {
      const a = start + (i / steps) * Math.PI * 2;
      const k = 1 + (rng() - 0.5) * 0.07;
      pts.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
    }
    return pts;
  }

  function arcPts(cx, cy, r, from, to, n) {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = from + ((to - from) * i) / n;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return pts;
  }

  const EMOJI_COLORS = { smile: '#ffe08a', think: '#a8d0ff', laugh: '#ffe08a', wow: '#ffc58a', sad: '#9dbcff', thumbsup: '#8cf7ae', sleepy: '#c3b5ff' };

  function drawEmoji(name, seed) {
    const rng = sketchRng(seed);
    const face = ring(60, 60, 46, 45, rng, rng() * 2);
    let body = '<path class="wash" style="fill:' + (EMOJI_COLORS[name] || '#ffd36e') + '" d="' + smooth(face, true) + '"/>';
    if (name === 'thumbsup') {
      // A fist and a raised thumb, drawn in a few loose lines.
      const hand = [[34, 64], [38, 50], [52, 46], [60, 28], [70, 24], [72, 36], [68, 48], [88, 50], [92, 58], [88, 66], [90, 74], [85, 82], [80, 92], [50, 94], [34, 90]];
      body = '<path class="wash" style="fill:' + EMOJI_COLORS.thumbsup + '" d="' + smooth(hand, true) + '"/>';
      body += strokes([hand], rng, 2.2, true);
      body += strokes([[[40, 62], [58, 60]], [[40, 74], [62, 72]], [[40, 84], [64, 83]]], rng, 1.6, false);
      return body;
    }
    body += strokes([face], rng, 2.4, true);
    const eye = (x, y) => strokes([arcPts(x, y, 4.6, 0, Math.PI * 2, 6)], rng, 1.2, true);
    switch (name) {
      case 'smile':
        body += eye(44, 50) + eye(76, 50) + strokes([arcPts(60, 60, 28, 0.2 * Math.PI, 0.8 * Math.PI, 8)], rng, 1.8, false);
        break;
      case 'think':
        body += eye(44, 54) + eye(76, 54);
        body += strokes([[[36, 40], [46, 36], [54, 38]], [[68, 38], [78, 33], [86, 36]]], rng, 1.6, false);
        body += strokes([[[48, 80], [58, 77], [68, 81], [78, 77]]], rng, 1.4, false);
        body += strokes([arcPts(96, 20, 5, 0, Math.PI * 2, 6), arcPts(108, 9, 3, 0, Math.PI * 2, 6)], rng, 1, true);
        break;
      case 'laugh':
        body += strokes([[[36, 52], [44, 44], [52, 52]], [[68, 52], [76, 44], [84, 52]]], rng, 1.6, false);
        body += strokes([[[36, 66], [60, 70], [84, 66], [80, 82], [60, 92], [40, 82], [36, 66]]], rng, 1.8, true);
        body += strokes([[[48, 86], [60, 80], [72, 86]]], rng, 1.2, false);
        body += strokes([[[22, 56], [20, 66]], [[98, 56], [100, 66]]], rng, 1.4, false);
        break;
      case 'wow':
        body += strokes([ring(44, 50, 6, 7, rng, 0), ring(76, 50, 6, 7, rng, 0)], rng, 1.2, true);
        body += strokes([ring(60, 78, 9, 12, rng, 0)], rng, 1.6, true);
        body += strokes([[[34, 34], [44, 29], [54, 33]], [[66, 33], [76, 29], [86, 34]]], rng, 1.4, false);
        break;
      case 'sad':
        body += eye(44, 52) + eye(76, 52);
        body += strokes([arcPts(60, 92, 22, 1.25 * Math.PI, 1.75 * Math.PI, 7)], rng, 1.8, false);
        body += strokes([[[34, 40], [44, 44], [54, 38]], [[66, 38], [76, 44], [86, 40]]], rng, 1.4, false);
        body += strokes([[[88, 60], [90, 70], [86, 74], [84, 68], [88, 60]]], rng, 1, true);
        break;
      case 'sleepy':
        body += strokes([[[36, 54], [44, 58], [52, 54]], [[68, 54], [76, 58], [84, 54]]], rng, 1.4, false);
        body += strokes([ring(60, 76, 5, 4, rng, 0)], rng, 1, true);
        body += strokes([[[88, 22], [100, 22], [88, 34], [100, 34]], [[100, 6], [108, 6], [100, 14], [108, 14]]], rng, 1.2, false);
        break;
      default:
        body += eye(44, 50) + eye(76, 50);
    }
    return body;
  }

  // "Boiling": the whole drawing is redrawn from a new seed a few times a second, so every line shivers like pencil.
  function showEmoji(name) {
    const svg = $('#call-emoji');
    if (!svg || !L.voiceEmojis.includes(name)) return;
    clearInterval(call.boilTimer);
    clearTimeout(call.emojiTimer);
    let frame = 0;
    const paint = () => { svg.innerHTML = drawEmoji(name, 1000 + (frame++ % 3)); };
    paint();
    svg.dataset.emoji = name;
    svg.classList.remove('pop');
    void svg.getBoundingClientRect();
    svg.classList.add('pop');
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!calm) call.boilTimer = setInterval(paint, 140);
    call.emojiTimer = setTimeout(hideEmoji, 4000);  // a brief reaction, never a face that stays
  }

  // The reactions on messages shiver like the one on the call: one timer redraws every reaction that is on screen
  // from a new seed a few times a second. It is a tiny pencil shiver (not a movement across the screen) and the owner
  // asked for it to be animated, so it runs even when Windows has animations turned down; it pauses only while
  // the window is hidden.
  (function boilReactions() {
    let frame = 0;
    setInterval(() => {
      if (document.hidden) return;
      const list = document.querySelectorAll('.emo-react');
      if (!list.length) return;
      frame++;
      const view = window.innerHeight;
      for (const svg of list) {
        const r = svg.getBoundingClientRect();
        if (r.bottom < 0 || r.top > view || !svg.dataset.emoji) continue;
        svg.innerHTML = drawEmoji(svg.dataset.emoji, 1000 + (frame % 3));
      }
    }, 140);
  })();

  // ---- the orb drawn by hand, like the emojis: a wobbly pencil outline, a scribbled shine and a few shading lines,
  // redrawn from a new seed a few times a second so it shivers like a flip-book.
  function drawOrbSketch(seed) {
    const rng = sketchRng(seed);
    let out = strokes([ring(24, 24, 16.6, 16.4, rng, rng() * 2)], rng, 0.9, true);
    out += strokes([arcPts(24, 24, 11.5, 3.55, 4.55, 5)], rng, 0.6, false);                    // the shine, up on the left
    out += strokes([[[13.5, 14.2], [15.6, 12.2]]], rng, 0.5, false);
    out += strokes([[[30, 36.5], [35, 31.5]], [[26.5, 38.4], [34.4, 34.5]], [[33, 28.5], [36.8, 26]]], rng, 0.6, false);  // shade
    return out;
  }

  window.AetherTest = Object.assign(window.AetherTest || {}, { fillMd });  // for the page checks
  window.AetherSketch = { drawEmoji, drawOrbSketch };  // the drawings, for the checks and the emoji sheet

  function startOrbSketch() {
    const svg = document.querySelector('#pulse svg');
    if (!svg || svg.querySelector('#orb-sketch')) return;
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.id = 'orb-sketch';
    g.setAttribute('class', 'orb-sketch');
    g.setAttribute('aria-hidden', 'true');
    svg.appendChild(g);
    let frame = 0;
    const paint = () => { g.innerHTML = drawOrbSketch(7000 + (frame++ % 4)); };
    paint();
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!calm) setInterval(() => { if (!document.hidden) paint(); }, 170);
  }

  function hideEmoji() {
    clearInterval(call.boilTimer);
    clearTimeout(call.emojiTimer);
    const svg = $('#call-emoji');
    svg.replaceChildren();
    svg.dataset.emoji = '';
    svg.classList.remove('pop');
  }

  // ---- barge-in: while Aether speaks, the microphone is only watched for loudness (nothing is recorded for writing down).
  let monitorWanted = false;  // true from the moment the loudness watch is asked for until it is asked to stop
  async function startMonitor() {
    monitorWanted = true;
    hear.gate = L.createBargeGate();
    // A clip that was being recorded may hold Aether's voice: it is thrown away, never written down.
    if (hear.state === 'recording' && !hear.monitor) await stopHearing(false);
    if (hear.state === 'idle' || hear.state === 'done' || hear.state === 'error') {
      if (await startHearing(false, 'monitor')) pollHearing();
      // Speech ended (or the mic was muted) while the watch was still starting: it must not stay on, or it blocks listening.
      if ((!monitorWanted || !call.on) && hear.state === 'recording') { await stopHearing(false); hear.monitor = false; hear.gate = null; }
    }
  }

  async function stopMonitor() {
    monitorWanted = false;
    if (hear.monitor && hear.state === 'recording') await stopHearing(false);
    hear.monitor = false;
    hear.gate = null;
  }

  // The person talked over Aether: it stops at once and listens. The clip that was watching is dropped, and a new one starts.
  async function bargeIn() {
    if (!call.on || !call.speaking) return;
    stopSpeaking();  // also drops the watching clip
    callCaption(undefined, '');
    playSound('toggle');
    clearTimeout(hear.waitTimer);
    hear.waitTimer = setTimeout(() => { if (call.on && !call.thinking) startHearing(true); }, 120);
  }

  // ---- the top bezel pulses when an answer arrives while this window is not in front (until it is)
  const attention = { on: false, title: '', since: 0, timer: 0 };
  // Whether this window is really in front. WebView2 can report document.hasFocus() false even while the window is the
  // front one, so the app is asked directly (the page's own answer is only the fallback).
  async function windowInFront() {
    try {
      const r = await api('/api/window/state', 'POST', {});
      if (r && typeof r.front === 'boolean') return r.front;
    } catch (e) { /* not available: use the page's own idea */ }
    return document.hasFocus();
  }
  async function needAttention() {
    if (attention.on) return;
    if (document.hasFocus() || await windowInFront()) return;
    if (attention.on) return;
    attention.on = true;
    attention.since = Date.now();
    attention.title = document.title;
    document.title = '\u25CF ' + attention.title.replace(/^\u25CF /, '');
    $('#bezel-pulse').hidden = false;
    api('/api/window/flash', 'POST', {}).catch(() => { /* the page pulse still shows */ });
    // It must never keep pulsing while the person is looking at the window: check now and then.
    clearInterval(attention.timer);
    attention.timer = setInterval(async () => {
      if (!attention.on) { clearInterval(attention.timer); return; }
      if (document.hasFocus() || await windowInFront()) clearAttention();
    }, 1500);
  }
  function clearAttention() {
    clearInterval(attention.timer);
    if (!attention.on) return;
    attention.on = false;
    $('#bezel-pulse').hidden = true;
    document.title = attention.title || document.title;
  }
  // Any sign the person is here (the window came forward, a click, a key, the mouse moving over it) ends the pulse.
  const presence = () => { if (attention.on && Date.now() - attention.since > 700) clearAttention(); };
  window.addEventListener('focus', clearAttention);
  window.addEventListener('pointerdown', clearAttention, true);
  window.addEventListener('keydown', presence, true);
  window.addEventListener('mousemove', presence, { passive: true });
  window.addEventListener('wheel', presence, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && document.hasFocus()) clearAttention(); });
  window.AetherTest = Object.assign(window.AetherTest || {}, { needAttention, clearAttention, attention });

  async function startCall() {
    if (call.on) return;
    if (hear.wakeClip) { hear.wakeClip = false; await stopHearing(false); }
    if (!canChat()) {
      openSettings(keylessModels().length ? 'Add your API key to start chatting.' : NO_KEY_HELP);
      return;
    }
    call.on = true;
    call.startedAt = Date.now();
    clearInterval(call.clock);
    call.clock = setInterval(renderCallClock, 1000);
    renderCallClock();
    callNote('Voice call started');
    playSound('callStart');
    setAlwaysListening(true);
    renderCall();
    if (!window.speechSynthesis) toast('This window has no voice, so Aether will answer in writing.');
  }

  function renderCallClock() {
    renderCallSub();
  }

  function callLength(sec) {
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }

  // The main chat is told when a call starts and ends: a small divider for the person, a line the model reads too.
  async function callNote(text) {
    if (!state.chat) return;
    try {
      const saved = await api('/api/chats/' + state.chat.id + '/note', 'POST', { text });
      if (state.chat && saved && saved.id && !state.chat.messages.some((m) => m.id === saved.id)) {
        state.chat.messages.push(saved);
        renderThread(true);
      }
    } catch (err) {
      // The call goes on without its note.
    }
  }

  function callEnded() {
    clearInterval(call.clock);
    const sec = Math.max(0, Math.floor((Date.now() - (call.startedAt || Date.now())) / 1000));
    callNote('Voice call ended (' + callLength(sec) + ')');
  }

  function endCall() {
    if (!call.on) return;
    setPendingClose('');
    call.lookUntil = 0;
    callEnded();
    call.on = false;
    call.muted = false;
    if (call.abort) call.abort.abort();
    call.waiting = [];
    callCaption('', '');
    hideEmoji();
    stopSpeaking();
    setAlwaysListening(false);
    playSound('callEnd');
    renderCall();
  }

  function bindCall() {
    bindWake();
    $('#cs-confirm-yes').addEventListener('click', () => confirmClose(true));
    $('#cs-confirm-no').addEventListener('click', () => confirmClose(false));
    const pcBox = $('#pc-on');
    pcBox.checked = pcState.on;
    pcBox.addEventListener('change', () => {
      pcState.on = pcBox.checked;
      try { localStorage.setItem(PC_KEY, pcState.on ? '1' : '0'); } catch (err) { /* storage is off */ }
    });
    $('#btn-call').addEventListener('click', startCall);
    $('#call-pill').addEventListener('click', endCall);
    $('#halo-end').addEventListener('click', endCall);
    $('#halo-mute').addEventListener('click', () => { muteMic(!call.muted); playSound('toggle'); });
    $('#cs-unmute').addEventListener('click', () => { muteMic(false); playSound('toggle'); });
    bindRtabs();
    startOrbSketch();
    const autoBox = $('#auto-model');
    autoBox.checked = auto.on;
    autoBox.addEventListener('change', () => {
      auto.on = autoBox.checked;
      try { localStorage.setItem(AUTO_KEY, auto.on ? '1' : '0'); } catch (err) { /* storage is off */ }
      $('#auto-note').textContent = auto.on ? 'picks for each message' : '';
      playSound('toggle');
    });
    const waterBox = $('#water-on');
    waterBox.checked = water.on;
    waterBox.addEventListener('change', () => {
      water.on = waterBox.checked;
      try { localStorage.setItem(WATER_KEY, water.on ? '1' : '0'); } catch (err) { /* storage is off */ }
      if (water.on) playSound('bubble1'); else stopWater();
    });
    const soundBox = $('#sound-on');
    soundBox.checked = sound.on;
    soundBox.addEventListener('change', () => {
      sound.on = soundBox.checked;
      try { localStorage.setItem(SOUND_KEY, sound.on ? '1' : '0'); } catch (err) { /* storage is off */ }
      if (sound.on) playSound('toggle');
    });
    bindAutocorrect();
    bindCallBar();
    const scrollPick = $('#scroll-sound');
    scrollPick.value = scrolling.choice;
    scrollPick.addEventListener('change', () => {
      scrolling.choice = SCROLL_CHOICES.includes(scrollPick.value) ? scrollPick.value : 'scroll1';
      try { localStorage.setItem(SCROLL_KEY, scrolling.choice); } catch (err) { /* storage is off */ }
      if (scrolling.choice !== 'off') playSound(scrolling.choice);  // so the person hears what they picked
    });
    const pick = $('#voice-pick');
    const fillVoices = () => {
      const keep = pick.value;
      pick.replaceChildren(...[['', 'Automatic']].concat(voiceList().filter((v) => /^en/i.test(v.lang)).map((v) => [v.voiceURI, v.name])).map(([value, label]) => {
        const option = el('option', '', label);
        option.value = value;
        return option;
      }));
      let saved = keep;
      try { saved = localStorage.getItem(VOICE_KEY) || keep; } catch (err) { /* storage is off */ }
      if (Array.from(pick.options).some((o) => o.value === saved)) pick.value = saved;
    };
    fillVoices();
    if (window.speechSynthesis) window.speechSynthesis.addEventListener('voiceschanged', fillVoices);
    pick.addEventListener('change', () => {
      try { localStorage.setItem(VOICE_KEY, pick.value); } catch (err) { /* storage is off */ }
    });
    $('#voice-test').addEventListener('click', () => {
      if (!window.speechSynthesis) { toast('This window has no voice.'); return; }
      window.speechSynthesis.cancel();
      const utter = new window.SpeechSynthesisUtterance('Hi, this is how I sound.');
      const voice = chosenVoice();
      if (voice) { utter.voice = voice; utter.lang = voice.lang; }
      window.speechSynthesis.speak(utter);
    });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && call.speaking) stopSpeaking(); });
  }

  window.addEventListener('beforeunload', () => {
    if (state.controller) state.controller.abort();
  });

  init();
})();
