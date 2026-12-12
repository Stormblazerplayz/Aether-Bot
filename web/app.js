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
  };
  const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  const LIGHTNING_ID = '00000000000000000000000000000001';
  const SUGGESTIONS = {
    lightning: [
      ['Plan a small build', 'Plan a small app that tracks my daily habits, then build the first version.'],
      ['Explain it simply', 'Explain how HTTP caching works, with one small example.'],
      ['Review some code', 'Review this function for bugs, then show a fixed version: '],
    ],
    claude: [
      ['Brainstorm', 'Give me ten ideas for a weekend project, from easy to ambitious.'],
      ['Help me write', 'Help me write a short, friendly message asking for '],
      ['Teach me something', 'Teach me one surprising thing about space, then quiz me on it.'],
    ],
  };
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

  function modelLabel(id) {
    const found = state.models.find((m) => m.id === id);
    return found ? found.label : id;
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
      node.innerHTML = ICON_BOLT;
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
      select.appendChild(option);
    }
  }

  function fillModels() {
    const models = state.models.map((m) => [m.id, m.label + (m.note ? ' · ' + m.note : '')]);
    if (!models.length) models.push(['', 'No model on this PC yet']);
    fillSelect($('#model-select'), models);
    fillSelect($('#bot-model'), models);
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

  // The models on this PC, in the order the server lists them.
  function localModels() {
    return state.models.filter((m) => usesThisPc(m.id));
  }

  // The model the next message will use: this chat's, else the one picked on the clean page, else
  // the bot's. Without a saved Claude key, a bot that points at Claude falls back to a model on this PC.
  function activeModel() {
    if (state.chat) return state.chat.model || '';
    if (state.draftModel) return state.draftModel;
    const bot = currentBot();
    const own = bot && bot.model ? bot.model : '';
    if (!state.hasKey && !needsNoKey(own) && keylessModels().length) return keylessModels()[0].id;
    return own;
  }

  // What to tell someone who has no model to chat with yet.
  const NO_MODEL_HELP = 'No model on this PC yet. Drop a .gguf file into %LOCALAPPDATA%\\Aether\\models, ' +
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

  // ---- sidebar: bots and their chats
  function renderBots() {
    const list = $('#bot-list');
    const active = currentBot().id;
    list.textContent = '';
    for (const bot of state.bots) {
      const working = state.busy && state.busyBotId === bot.id;
      const item = el('div', 'bot-item' + (bot.id === active ? ' active' : '') + (working ? ' working' : ''));
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      item.setAttribute('aria-pressed', bot.id === active ? 'true' : 'false');
      item.dataset.id = bot.id;
      item.title = working ? bot.name + ' is answering' : bot.name;
      const edit = el('button', 'bot-edit');
      edit.type = 'button';
      edit.title = 'Edit bot';
      edit.setAttribute('aria-label', 'Edit bot: ' + bot.name);
      edit.innerHTML = ICON_EDIT;
      item.append(avatar(bot), el('span', 'bot-name', bot.name), edit);
      item.addEventListener('click', () => selectBot(bot.id));
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target === item) selectBot(bot.id);
      });
      edit.addEventListener('click', (event) => {
        event.stopPropagation();
        openBotEditor(bot);
      });
      list.appendChild(item);
    }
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
  function setChrome() {
    const chat = state.chat;
    const bot = currentBot();
    $('#chat-title').textContent = chat ? chat.title : bot.name;
    $('#chat-title').title = chat ? 'Double-click to rename' : '';
    $('#head-sub').textContent = chat ? bot.name : 'New chat';
    $('#head-bot').replaceChildren(avatar(bot));
    $('#model-select').value = chat ? chat.model : state.draftModel || bot.model;
    $('#input').placeholder = 'Message ' + bot.name;
    $('#hero-avatar').replaceChildren(avatar(bot, 'big'));
    let title = 'What should ' + bot.name + ' help with?';
    if (bot.builtin === 'lightning') title = 'What should we build?';
    if (bot.builtin === 'claude') title = 'What can I help with?';
    $('#hero-title').textContent = title;
    $('#hero-sub').textContent = 'Chat with ' + bot.name + ' on this PC.';
    renderSuggestions(bot);
    renderBots();
    renderChats();
  }

  function renderSuggestions(bot) {
    const box = $('#suggest');
    box.textContent = '';
    for (const pair of SUGGESTIONS[bot.builtin] || []) {
      const button = el('button', 'sug');
      button.type = 'button';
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
    if (reason === 'max_tokens') return 'Cut off at the reply length limit. Send "continue" for the rest.';
    if (reason === 'refusal') return 'Claude declined to answer this.';
    if (!message.text && !message.error) return message.stopped ? 'Stopped before any text arrived.' : 'Claude sent no text.';
    return '';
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
    // A hidden message (the introduction's request) is kept in the chat for the model, never shown.
    const messages = state.chat ? state.chat.messages.filter((m) => !m.hidden) : [];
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
  async function startNewChat() {
    if (refuseWhileBusy()) return;
    if (state.chat) showEmpty(currentBot().id);
    closeSidebarOnNarrow();
    $('#input').focus();
    await greetNewChat();
  }

  // A new chat opens with the bot's hello, sent by Aether itself. Without a model ready there is nothing to greet
  // with, so no chat is made: the empty page says what to do instead.
  const CANNED_HELLO = 'Hello, I am Aether. Pick a model under the message box to start. Models on this PC need no key; '
    + 'for Claude, paste your key in Settings.';
  async function greetNewChat() {
    if (state.busy || state.chat) return;
    if (!canChat()) {
      $('#hero-sub').textContent = CANNED_HELLO;
      return;
    }
    try {
      await createChat();
    } catch (err) {
      toast(err.message);
      return;
    }
    const turn = startTurnUI(false);
    await runTurn(turn, { body: { intro: true }, restore: null });
  }

  async function createChat() {
    const bot = currentBot();
    const body = { botId: bot.id };
    const model = activeModel();
    // A model picked here, or a model on this PC or through the Claude plan, is sent with the new
    // chat; a bot's own Claude API model is not.
    if (state.draftModel || needsNoKey(model)) body.model = model;
    const chat = await api('/api/chats', 'POST', body);
    state.chat = chat;
    state.chatId = chat.id;
    state.botId = bot.id;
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
    } else if (event.t === 'done' || event.t === 'stopped') {
      turn.done = true;
    } else if (event.t === 'error') {
      turn.done = true;
      showTurnError(turn, event.kind, event.message);
    }
  }

  function setBusy(busy, botId) {
    state.busy = busy;
    state.busyBotId = busy ? botId : null;
    const button = $('#btn-send');
    button.classList.toggle('stop', busy);
    button.setAttribute('aria-label', busy ? 'Stop' : 'Send message');
    button.title = busy ? 'Stop' : 'Send';
    $('#btn-attach').disabled = busy;
    document.body.classList.toggle('thinking', busy);
    const pulse = $('#pulse');
    if (pulse) {
      pulse.setAttribute('aria-label', busy ? 'Aether is working' : 'Aether is ready');
      pulse.title = busy ? 'Aether is working' : 'Aether is ready';
    }
    renderBots();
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
      await refreshChat(turn.chatId);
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
    if (!canChat()) {
      if (!keylessModels().length) toast(NO_MODEL_HELP);
      else openSettings('Add your API key to start chatting.');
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
    if (!canChat()) {
      if (!keylessModels().length) toast(NO_MODEL_HELP);
      else openSettings('Add your API key to start chatting.');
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
  function renderConnectors(list) {
    const ul = $('#connector-list');
    ul.textContent = '';
    if (!list.length) {
      const empty = document.createElement('li');
      empty.className = 'muted small';
      empty.textContent = 'No servers added yet.';
      ul.appendChild(empty);
      return;
    }
    for (const c of list) {
      const li = document.createElement('li');
      li.className = 'connector';
      const text = document.createElement('div');
      text.className = 'connector-text';
      const name = document.createElement('strong');
      name.textContent = c.name;
      const cmd = document.createElement('span');
      cmd.className = 'muted small';
      cmd.textContent = [c.command, c.args].filter(Boolean).join(' ');
      text.append(name, cmd);
      const off = document.createElement('span');
      off.className = 'muted small';
      off.textContent = 'Off';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn ghost danger small-btn';
      remove.textContent = 'Remove';
      remove.addEventListener('click', async () => {
        try {
          const data = await api('/api/connectors/remove', 'POST', { id: c.id });
          renderConnectors(data.connectors);
          setNote('#conn-msg', 'Removed ' + c.name + '.');
        } catch (err) {
          setNote('#conn-msg', err.message, 'err');
        }
      });
      li.append(text, off, remove);
      ul.appendChild(li);
    }
  }

  async function loadConnectors() {
    try {
      const data = await api('/api/connectors');
      renderConnectors(data.connectors);
    } catch (err) {
      setNote('#conn-msg', err.message, 'err');
    }
  }

  function openSettings(message) {
    $('#settings').hidden = false;
    loadConnectors();
    $('#key-input').value = '';
    if (message) {
      setNote('#key-msg', message, 'err');
    } else if (state.keyError) {
      setNote('#key-msg', state.keyError, 'err');
    } else {
      setNote('#key-msg', state.hasKey ? 'A key is saved. Paste a new one to replace it.' : 'No key saved yet.');
    }
    setTimeout(() => $('#key-input').focus(), 30);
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

  function closeSidebarOnNarrow() {
    if (!wide.matches) $('#app').classList.remove('side-open');
  }

  const anyModalOpen = () => !$('#settings').hidden || !$('#bot-editor').hidden || !$('#confirm').hidden;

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
    // Nothing saved yet: the first model on this PC is the default, never a Claude model.
    state.draftModel = kept ? saved : (localModels()[0] || keylessModels()[0] || { id: '' }).id;
  }

  async function setModel(value) {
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
    $('#new-chat').addEventListener('click', startNewChat);
    $('#new-bot').addEventListener('click', () => openBotEditor(null));
    $('#head-bot').addEventListener('click', () => openBotEditor(currentBot()));
    $('#search').addEventListener('input', renderChats);
    $('#btn-sidebar').addEventListener('click', toggleSidebar);
    $('#btn-settings').addEventListener('click', () => openSettings());
    $('#welcome-next').addEventListener('click', () => welcomeStep(1));
    $('#welcome-back').addEventListener('click', () => welcomeStep(-1));
    $('#welcome-skip').addEventListener('click', () => closeWelcome(false));
    $('#welcome-model').addEventListener('change', (event) => chooseWelcomeModel(event.target.value));
    $('#welcome-open-connectors').addEventListener('click', () => {
      closeWelcome(false);
      openSettings();
    });
    $('#welcome-reopen').addEventListener('click', () => {
      closeSettings();
      openWelcome();
    });
    $('#connector-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      setNote('#conn-msg', '');
      try {
        await api('/api/connectors', 'POST', {
          name: $('#conn-name').value,
          command: $('#conn-command').value,
          args: $('#conn-args').value,
        });
        $('#conn-name').value = '';
        $('#conn-command').value = '';
        $('#conn-args').value = '';
        await loadConnectors();
        setNote('#conn-msg', 'Added. It is off until you switch it on.');
      } catch (err) {
        setNote('#conn-msg', err.message, 'err');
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
      if (!$('#welcome').hidden) {
        return; // the welcome is a full-screen step: only Next, Back or Skip move it
      } else if (!$('#confirm').hidden) {
        $('#confirm-cancel').click();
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
  const WELCOME_PAGES = [
    { title: 'What Aether is',
      text: 'Aether is a chat app for this PC. Your chats, bots and key are saved on this computer. '
        + 'Each new chat opens with a hello from the bot, so you can start talking right away.' },
    { title: 'Pick a model',
      text: 'Choose a model here. Models on this PC need no key. To use Claude, '
        + 'paste your Anthropic key in Settings, where it is encrypted for your Windows account.',
      control: 'model' },
    { title: 'Web search',
      text: 'A model on this PC can search the web when a question needs fresh facts. '
        + 'Only the search words leave this PC.' },
    { title: 'Connectors',
      text: 'Connectors are apps and servers of your own that Aether can use. '
        + 'Add one in Settings, under Connectors.',
      control: 'connectors' },
    { title: 'The blue dot',
      text: 'The blue dot at the top of the window shows what Aether is doing. It waves while a reply is being '
        + 'written and rests when Aether is ready.' },
  ];
  let welcomePage = 0;
  let welcomeGreetAfter = false;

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

  function renderWelcome() {
    const page = WELCOME_PAGES[welcomePage];
    const last = welcomePage === WELCOME_PAGES.length - 1;
    $('#welcome-count').textContent = 'Step ' + (welcomePage + 1) + ' of ' + WELCOME_PAGES.length;
    $('#welcome-page-title').textContent = page.title;
    $('#welcome-page-text').textContent = page.text;
    $('#welcome-back').disabled = welcomePage === 0;
    $('#welcome-next').textContent = last ? 'Done' : 'Next';
    $('#welcome-never-wrap').hidden = !last;  // the "don't show again" choice is only offered on the last page
    const control = page.control || '';
    $('#welcome-control').hidden = !control;
    $('#welcome-model-wrap').hidden = control !== 'model';
    $('#welcome-open-connectors').hidden = control !== 'connectors';
    if (control === 'model') fillWelcomeModels();
    const dots = WELCOME_PAGES.map((_, i) => el('span', 'welcome-dot' + (i === welcomePage ? ' on' : '')));
    $('#welcome-dots').replaceChildren(...dots);
  }

  // The model picker inside the welcome: the same list as the composer's, local models first. Choosing one saves it
  // the same way the composer does, so the first chat uses it.
  function fillWelcomeModels() {
    const select = $('#welcome-model');
    const pairs = state.models.map((m) => [m.id, m.label + (m.note ? ' · ' + m.note : '')]);
    if (!pairs.length) pairs.push(['', 'No model on this PC yet']);
    fillSelect(select, pairs);
    const current = state.draftModel || (localModels()[0] || {}).id || '';
    select.value = current;
  }

  async function chooseWelcomeModel(value) {
    if (!value) return;
    await setModel(value);
    if (!state.chat) $('#model-select').value = value;
    updateKeyStatus();
  }

  function openWelcome() {
    welcomePage = 0;
    $('#welcome-never').checked = welcomeHidden();
    renderWelcome();
    $('#welcome').hidden = false;
    $('#welcome-next').focus();
  }

  // Only Done (the last page) saves the "Don't show again" choice; Skip just closes it for now, so it comes back next
  // launch. A first chat that waited for the welcome greets once it closes.
  function closeWelcome(save) {
    if ($('#welcome').hidden) return;
    $('#welcome').hidden = true;
    if (save) setWelcomeHidden($('#welcome-never').checked);
    if (welcomeGreetAfter) {
      welcomeGreetAfter = false;
      greetNewChat();
    }
  }

  function welcomeStep(delta) {
    if (delta > 0 && welcomePage === WELCOME_PAGES.length - 1) {
      closeWelcome(true);
      return;
    }
    welcomePage = Math.min(WELCOME_PAGES.length - 1, Math.max(0, welcomePage + delta));
    renderWelcome();
  }

  async function init() {
    bindEvents();
    try {
      const info = await api('/api/state');
      state.hasKey = info.hasKey;
      state.keyError = info.keyError;
      state.models = info.models;
      state.colors = info.colors;
      state.bots = info.bots;
      $('#about').textContent = 'Aether ' + info.version;
      restoreDraftModel();
      fillModels();
      renderSwatches();
      updateKeyStatus();
      await loadChats();
      const firstRun = !welcomeHidden();
      if (firstRun) openWelcome();
      if (state.chats.length) {
        await openChat(state.chats[0].id);
      } else {
        showEmpty(LIGHTNING_ID);
        // The welcome comes first; the hello follows when it closes.
        if (firstRun) welcomeGreetAfter = true;
        else await greetNewChat();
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

  init();
})();
