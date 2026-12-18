/* Aether Preview Lab shell. It lists the folders in lab/previews, shows one in a frame, reloads it whenever a file in
 * the lab folder is saved, and plays the sounds a preview asks for with Aether's own sound maker.
 * A preview is a folder: lab/previews/<name>/preview.json {title, about}, preview.js (a module) and preview.css.
 * Inside it, `Lab` (see lab/frame.html) gives: Lab.sound(name), Lab.soundDef(def), Lab.THREE (Forge 3D's three.js). */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const FORGE = { id: '@forge', title: 'Forge 3D', about: 'Type what you want, get a 3D model. Use it to make 3D parts for a preview.' };
  const LAST_KEY = 'aetherLab.last';
  const AUTO_KEY = 'aetherLab.auto';
  const MUTE_KEY = 'aetherLab.mute';
  const lab = { list: [], current: '', stamp: null, muted: false, ctx: null, buffers: {}, timer: 0, statusTimer: 0 };

  function store(key, value) { try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (err) { /* storage is off */ } return null; }

  function status(text, kind) {
    const el = $('#lab-status');
    el.textContent = text;
    el.className = 'lab-status' + (kind ? ' ' + kind : '');
    clearTimeout(lab.statusTimer);
    if (kind === 'ok') lab.statusTimer = setTimeout(() => { el.textContent = 'Ready'; el.className = 'lab-status'; }, 4000);
  }

  async function getJson(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(url + ' answered ' + res.status);
    return res.json();
  }

  function frameUrl(id) {
    return id === FORGE.id ? '/lab/forge/index.html' : '/lab/frame.html?p=' + encodeURIComponent(id) + '&t=' + Date.now();
  }

  function renderList() {
    const nav = $('#lab-list');
    nav.textContent = '';
    const group = (text) => { const g = document.createElement('div'); g.className = 'lab-group'; g.textContent = text; nav.appendChild(g); };
    const add = (item) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'lab-item' + (item.id === lab.current ? ' on' : '');
      b.dataset.id = item.id;
      const t = document.createElement('b'); t.textContent = item.title;
      const a = document.createElement('span'); a.textContent = item.about || '';
      b.append(t, a);
      b.addEventListener('click', () => open(item.id));
      nav.appendChild(b);
    };
    group('Previews');
    if (!lab.list.length) {
      const none = document.createElement('div'); none.className = 'lab-group'; none.textContent = 'none yet'; nav.appendChild(none);
    }
    lab.list.forEach(add);
    group('Tools');
    add(FORGE);
  }

  function open(id) {
    lab.current = id;
    store(LAST_KEY, id);
    $('#lab-empty').hidden = true;
    $('#lab-frame').src = frameUrl(id);
    renderList();
    status('Opened ' + (id === FORGE.id ? 'Forge 3D' : id));
  }

  function reload(why) {
    if (!lab.current) return;
    $('#lab-frame').src = frameUrl(lab.current);
    status((why || 'Reloaded') + ' ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), 'ok');
  }

  async function refreshList() {
    const data = await getJson('/lab/_list');
    lab.list = data.previews || [];
    if (lab.current && lab.current !== FORGE.id && !lab.list.some((p) => p.id === lab.current)) {
      lab.current = '';
      $('#lab-frame').removeAttribute('src');
    }
    renderList();
  }

  async function poll() {
    try {
      const s = await getJson('/lab/_stamp');
      const key = s.stamp + ':' + s.files + ':' + s.bytes;
      if (lab.stamp !== null && key !== lab.stamp) {
        await refreshList();
        // Forge 3D is a whole app of its own: only its own files reload it, not a save in a preview.
        if ($('#lab-auto').checked && lab.current && lab.current !== FORGE.id) reload('Saved, reloaded');
        else if (lab.current && lab.current !== FORGE.id) status('A file changed. Press Reload to see it.');
      }
      lab.stamp = key;
    } catch (err) {
      status('The lab folder cannot be read: ' + err.message, 'bad');
    }
  }

  // ---- sound: the preview asks, the lab plays it with Aether's own tones (no audio files) ----
  function playSamples(data) {
    if (lab.muted || !data || !data.length) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!lab.ctx) lab.ctx = new Ctx();
      if (lab.ctx.state === 'suspended') lab.ctx.resume();
      const buf = lab.ctx.createBuffer(1, data.length, lab.ctx.sampleRate);
      buf.copyToChannel(data, 0);
      const src = lab.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(lab.ctx.destination);
      src.start();
    } catch (err) { /* no audio on this PC: the preview works the same without it */ }
  }

  function playSound(name) {
    const L = window.AetherLib;
    if (!L || typeof name !== 'string' || !L.sfxNames.includes(name)) return;
    const rate = lab.ctx ? lab.ctx.sampleRate : 44100;
    const key = name + '@' + rate;
    if (!lab.buffers[key]) lab.buffers[key] = L.sfxSamples(name, rate);
    playSamples(lab.buffers[key]);
  }

  function playDef(def) {
    const L = window.AetherLib;
    if (!L || !def || typeof def !== 'object' || !Array.isArray(def.notes)) return;
    playSamples(L.renderSfx(def, lab.ctx ? lab.ctx.sampleRate : 44100));
  }

  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || !event.data || typeof event.data !== 'object') return;
    const m = event.data;
    if (m.lab === 'sound') playSound(m.name);
    else if (m.lab === 'soundDef') playDef(m.def);
    else if (m.lab === 'error') status('Preview error: ' + String(m.message).slice(0, 200), 'bad');
    else if (m.lab === 'ready') status('Preview running', 'ok');
  });

  function closeLab() {
    if (window.parent !== window) window.parent.postMessage({ aetherLab: 'close' }, location.origin);
  }

  function bind() {
    $('#lab-reload').addEventListener('click', () => reload('Reloaded'));
    $('#lab-close').addEventListener('click', closeLab);
    $('#lab-auto').checked = store(AUTO_KEY) !== '0';
    $('#lab-auto').addEventListener('change', (e) => store(AUTO_KEY, e.target.checked ? '1' : '0'));
    lab.muted = store(MUTE_KEY) === '1';
    const paintMute = () => { const b = $('#lab-mute'); b.textContent = lab.muted ? 'Sound off' : 'Sound on'; b.setAttribute('aria-pressed', String(lab.muted)); };
    paintMute();
    $('#lab-mute').addEventListener('click', () => { lab.muted = !lab.muted; store(MUTE_KEY, lab.muted ? '1' : '0'); paintMute(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeLab();
      else if ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R')) { e.preventDefault(); reload('Reloaded'); }
    });
    // Keys pressed inside a preview should still close or reload the lab.
    window.labKey = (e) => document.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey }));
  }

  async function start() {
    bind();
    try {
      await refreshList();
    } catch (err) {
      status('The lab folder cannot be read: ' + err.message, 'bad');
    }
    const last = store(LAST_KEY);
    const pick = last === FORGE.id ? FORGE.id : (lab.list.find((p) => p.id === last) || lab.list[0] || {}).id;
    if (pick) open(pick);
    else {
      const empty = $('#lab-empty');
      empty.hidden = false;
      empty.innerHTML = '<strong>No previews yet</strong><span>Add a folder to <code>lab/previews</code> with a <code>preview.js</code> and it shows up here.</span>';
    }
    await poll();
    lab.timer = setInterval(poll, 800);
  }

  window.AetherLab = { open, reload, playSound, playDef };
  start();
})();
