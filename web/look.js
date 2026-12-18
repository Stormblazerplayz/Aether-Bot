/* The look of Aether: themes, orb styles and the hand-drawn "ink" outlines.
 * Settings > Look of Aether picks the theme and the orb separately. The choice is saved in localStorage "aether.look".
 * Ink: every box that is listed in INK gets ONE pen outline drawn as a filled shape. The line gets thicker and thinner like a
 * real pen, starts and ends with a taper, wobbles slowly (low frequency, no zigzag), and three slightly different drawings
 * are shown in turn ("shiver"). Nothing here touches the data or the server. */
(function () {
  'use strict';

  const THEMES = [
    { id: 'aurora', name: 'Aurora', sw: '#39e5c4', hint: 'The glass look you know' },
    { id: 'inkwell', name: 'Midnight notebook', sw: '#3cf0c8', hint: 'Dark paper, pale ink' },
    { id: 'notebook', name: 'Notebook', sw: '#3d6bd9', hint: 'Lined paper, blue pen' },
    { id: 'chalk', name: 'Chalkboard', sw: '#ffe27a', hint: 'Green board, chalk' },
    { id: 'crayon', name: 'Crayon pop', sw: '#ff5d8f', hint: 'Warm paper, bright crayons' },
    { id: 'blueprint', name: 'Blueprint', sw: '#7fd0ff', hint: 'Blue plans, white lines' },
  ];
  const ORBS = [
    ['auto', 'Match theme'], ['water', 'Water'], ['pencil', 'Pencil'], ['planet', 'Planet'],
    ['crayon', 'Crayon'], ['chalk', 'Chalk'], ['blueprint', 'Blueprint'], ['neon', 'Neon'],
  ];
  const KEY = 'aether.look';
  // This file runs before app.js, which is what restores the saved prefs (the port, and so localStorage, is new after an
  // update). So the look is restored here, from the app's prefs.json, before anything is painted: the default theme never
  // flashes and the choice survives an update.
  (function restoreLook() {
    try {
      const meta = document.querySelector('meta[name="aether-token"]');
      if (!meta || !window.localStorage) return;
      const xhr = new XMLHttpRequest();
      xhr.open('GET', '/api/prefs', false);
      xhr.setRequestHeader('X-Aether-Token', meta.content);
      xhr.send();
      if (xhr.status !== 200) return;
      const saved = JSON.parse(xhr.responseText);
      if (typeof saved[KEY] === 'string') window.localStorage.setItem(KEY, saved[KEY]);
    } catch (e) { /* no answer: the look falls back to what this address kept */ }
  })();
  const DEFAULTS = { theme: 'aurora', orb: 'auto', hd: null, shiver: true, wob: 3 };

  let look = Object.assign({}, DEFAULTS);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && typeof saved === 'object') {
      if (THEMES.some((t) => t.id === saved.theme)) look.theme = saved.theme;
      if (ORBS.some((o) => o[0] === saved.orb)) look.orb = saved.orb;
      if (typeof saved.hd === 'boolean') look.hd = saved.hd;
      if (typeof saved.shiver === 'boolean') look.shiver = saved.shiver;
      if (typeof saved.wob === 'number' && saved.wob >= 0 && saved.wob <= 6) look.wob = saved.wob;
    }
  } catch (e) { /* a bad value just means the defaults */ }

  function save() { try { localStorage.setItem(KEY, JSON.stringify(look)); } catch (e) { /* storage full or blocked */ } }
  function hdOn() { return look.hd === null ? look.theme !== 'aurora' : look.hd; }

  /* ---------- ink drawing ---------- */
  // Boxes that get a pen outline: [selector, mode]. "box" = outline, "rule" = one long line along the top (settings sections).
  const INK = [
    ['#sidebar', 'box'], ['#composer', 'box'], ['.msg.user .bubble', 'box'], ['.msg:not(.user) .reply-body', 'box'],
    ['#tasks', 'box'], ['#notes', 'box'], ['.call-strip', 'box'], ['.model-tabs', 'box'],
    ['.modal-sec', 'box'], ['.send', 'box'], ['.btn', 'box'],
    ['.note-card', 'box'], ['.tasks-add', 'box'], ['.chip', 'box'], ['.look-chip', 'box'], ['.icon-btn', 'box'], ['.tasks-tab.on', 'box'],
    ['.model-tabs button.on', 'box'], ['.chat-item.active', 'box'], ['.bot-item.active', 'box'], ['.seg', 'box'], ['.auto-sw', 'box'], ['.modal-card', 'box'], ['.work-bar', 'box'], ['.time-chip', 'box'], ['.tag', 'box'], ['.call-pill', 'box'], ['.wake-pill', 'box'],
    ['.listen-pill', 'box'], ['.whatsnew-pill', 'box'], ['.day-chip', 'box'], ['.dd-btn', 'box'], ['.dd-list', 'box'],
    ['input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden]):not([type=color]):not([type=button]):not([type=submit]), textarea', 'box'],
  ];
  const SELECTOR = INK.map((p) => p[0]).join(',');
  const NS = 'http://www.w3.org/2000/svg';
  let uid = 0;
  const seen = new WeakMap();   // element -> { id, ro, mode }

  function rng(seed) {   // small seeded random numbers, so a box always gets the same drawing
    let s = (seed * 2654435761) >>> 0 || 1;
    return function () { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s % 100000) / 100000; };
  }

  // A rounded box as points walked clockwise, with the outward direction at each point.
  function boxPoints(w, h, r, step) {
    const pts = [];
    const add = (x, y, nx, ny) => pts.push({ x, y, nx, ny });
    const edge = (x0, y0, x1, y1, nx, ny) => {
      const len = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.round(len / step));
      for (let i = 0; i < n; i++) add(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, nx, ny);
    };
    const corner = (cx, cy, a0, rad) => {
      const n = Math.max(2, Math.round(rad * Math.PI / 2 / (step * 0.7)));
      for (let i = 0; i < n; i++) {
        const a = a0 + (Math.PI / 2) * i / n;
        add(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad, Math.cos(a), Math.sin(a));
      }
    };
    const [tl, tr, br, bl] = r;
    edge(tl, 0, w - tr, 0, 0, -1);
    corner(w - tr, tr, -Math.PI / 2, tr);
    edge(w, tr, w, h - br, 1, 0);
    corner(w - br, h - br, 0, br);
    edge(w - br, h, bl, h, 0, 1);
    corner(bl, h - bl, Math.PI / 2, bl);
    edge(0, h - bl, 0, tl, -1, 0);
    corner(tl, tl, Math.PI, tl);
    return pts;
  }

  // Smooth closed or open run of points as quadratic curves through the midpoints.
  function curve(p, closed) {
    const n = p.length;
    if (n < 3) return '';
    const f = (v) => v.toFixed(1);
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (closed) {
      let m = mid(p[n - 1], p[0]), d = 'M' + f(m[0]) + ' ' + f(m[1]);
      for (let i = 0; i < n; i++) { const c = p[i], e = mid(p[i], p[(i + 1) % n]); d += 'Q' + f(c[0]) + ' ' + f(c[1]) + ' ' + f(e[0]) + ' ' + f(e[1]); }
      return d + 'Z';
    }
    let d = 'M' + f(p[0][0]) + ' ' + f(p[0][1]);
    for (let i = 1; i < n - 1; i++) { const e = mid(p[i], p[i + 1]); d += 'Q' + f(p[i][0]) + ' ' + f(p[i][1]) + ' ' + f(e[0]) + ' ' + f(e[1]); }
    return d + 'L' + f(p[n - 1][0]) + ' ' + f(p[n - 1][1]);
  }

  // One pen stroke along a run of points: wobble sideways, thicker and thinner with "pressure", tapered ends.
  // Returns the outline of the stroke as a path (left side forward, right side back).
  function penStroke(pts, o) {
    const n = pts.length, left = [], right = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i], u = i / (n - 1);
      const along = i * o.step;
      // slow wobble: two sine waves with long periods, so the line drifts and never zigzags
      const wob = o.amp * (Math.sin(along / o.p1 + o.ph1) * 0.65 + Math.sin(along / o.p2 + o.ph2) * 0.35) + (o.rand() - 0.5) * o.amp * o.jit;
      const press = 0.5 + 0.5 * Math.sin(along / o.p3 + o.ph3);              // 0..1, how hard the pen leans
      const taper = Math.min(1, u / o.tin, (1 - u) / o.tout);                  // 0 at both ends
      const width = Math.max(0.35, (o.min + (o.max - o.min) * press * (p.corner ? 1 : 0.82)) * (0.28 + 0.72 * Math.sin(Math.min(1, taper) * Math.PI / 2)));
      const x = p.x + p.nx * (wob + (o.out || 0) * u), y = p.y + p.ny * (wob + (o.out || 0) * u);
      left.push([x + p.nx * width / 2, y + p.ny * width / 2]);
      right.push([x - p.nx * width / 2, y - p.ny * width / 2]);
    }
    return curve(left, false) + 'L' + right[n - 1][0].toFixed(1) + ' ' + right[n - 1][1].toFixed(1) + curve(right.slice().reverse(), false).replace(/^M[^QL]*/, '') + 'Z';
  }

  function radiiOf(el, w, h) {
    const inner = el.querySelector(':scope > .pick, :scope > select');   // a label that wraps a drawn select takes its curve
    const cs = getComputedStyle(inner || el), m = Math.min(w, h) / 2;
    const r = (v) => Math.max(2, Math.min(m, parseFloat(v) || 0));
    return [r(cs.borderTopLeftRadius), r(cs.borderTopRightRadius), r(cs.borderBottomRightRadius), r(cs.borderBottomLeftRadius)];
  }

  // Pencil shading: a few short parallel ticks in the lower right, like the shadow under a sketched box.
  function hatchPath(w, h, rand, f, topLeft) {
    const cnt = Math.max(0, Math.min(9, Math.floor((w - 40) / 26)));
    let d = '';
    const y1 = h - 5.5;
    for (let i = 0; i < cnt; i++) {
      const x = w - 22 - i * 6.2 - rand() * 0.8, len = 9 - i * 0.7 + rand() * 1.4;
      if (len < 3) break;
      if (topLeft) d += 'M' + (w - x - len * 0.62).toFixed(1) + ' ' + (5.5 + len * 0.62 + 2).toFixed(1) + 'l' + (len * 0.62).toFixed(1) + ' ' + (-len * 0.62).toFixed(1);
      else d += 'M' + x.toFixed(1) + ' ' + y1.toFixed(1) + 'l' + (len * 0.62).toFixed(1) + ' ' + (-len * 0.62).toFixed(1);
    }
    return d;
  }

  function draw(el, info) {
    let box = info.svg;
    const w = el.offsetWidth, h = el.offsetHeight;
    if (w < 16 || h < 12 || !hdOn()) { if (box) box.style.display = 'none'; return; }
    if (!box) {
      box = document.createElementNS(NS, 'svg');
      box.setAttribute('class', 'ink-svg');
      box.setAttribute('aria-hidden', 'true');
      box._host = el;
      (info.sib ? el.parentElement : el).appendChild(box);   // an input cannot hold a drawing, so it goes next to it
      info.svg = box;
    }
    box.style.display = '';
    box.setAttribute('width', w); box.setAttribute('height', h);
    box.setAttribute('preserveAspectRatio', 'none');
    if (info.sib) { box.style.left = el.offsetLeft + 'px'; box.style.top = el.offsetTop + 'px'; }
    else { box.style.left = -el.clientLeft + 'px'; box.style.top = (el.scrollTop - el.clientTop) + 'px'; }   // cover the border box; a scrolling box keeps its drawing in view
    box.style.width = w + 'px'; box.style.height = h + 'px';
    box.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    const wob = look.wob / 3;   // slider 0..6, the middle is "normal"
    const small = Math.min(w, h) < 46, k = info.heavy ? 1.75 : 1;
    let out = '';
    for (let f = 1; f <= 3; f++) {
      const rand = rng(info.id * 31 + f * 7 + 1);
      const jitter = rng(info.id * 17 + 3);   // the same slow shape in every frame, only a small difference between frames
      const base = { ph1: jitter() * 6.28, ph2: jitter() * 6.28, ph3: jitter() * 6.28, p1: 60 + jitter() * 50, p2: 25 + jitter() * 20, p3: 40 + jitter() * 40 };
      let d, hatch = '';
      if (info.mode === 'rule') {
        const n = Math.max(3, Math.round(w / 12)), pts = [];
        for (let i = 0; i < n; i++) pts.push({ x: 1 + (w - 2) * i / (n - 1), y: 1.2, nx: 0, ny: -1, corner: false });
        d = penStroke(pts, Object.assign({ step: w / (n - 1), amp: 0.9 * wob + 0.01, jit: 0.25 + f * 0.05, min: 0.9, max: 2.1, tin: 0.08, tout: 0.14, rand }, base));
      } else {
        const r = radiiOf(el, w, h);
        const inset = (info.heavy ? 4 : 2) + 0.8 * wob;   // keep the wobbling line inside the box, so a clipped box still shows it all
        const iw = w - inset * 2, ih = h - inset * 2;
        const rr = r.map((v) => Math.max(2, Math.min(v, iw / 2, ih / 2)));
        let pts = boxPoints(iw, ih, rr, small ? 8 : 13);
        const start = Math.floor(rng(info.id * 7 + 5)() * pts.length * 0.25);
        pts = pts.slice(start).concat(pts.slice(0, start));
        const n = pts.length, span = Math.max(2, Math.round(n * 0.05));   // the pen runs a little past where it started
        const lap = pts.concat(pts.slice(0, span).map((p) => Object.assign({}, p)));
        lap.forEach((p) => { p.x += inset; p.y += inset; p.corner = Math.abs(p.nx) > 0.2 && Math.abs(p.ny) > 0.2; });
        d = penStroke(lap, Object.assign({ step: small ? 8 : 13, amp: (small ? 0.75 : 1.35) * (info.heavy ? 1.25 : 1) * wob + 0.01, jit: 0.2 + f * 0.06, min: (small ? 1.3 : 1.6) * k, max: (small ? 2.7 : 3.8) * k, tin: 0.025, tout: 0.04, out: -1.3, rand }, base));
        if (info.hatch && !small && h > 52) hatch = hatchPath(w, h - inset + 3, rng(info.id * 13 + f), f) + (info.heavy ? hatchPath(w, h, rng(info.id * 29 + f), f, true) : '');
      }
      out += '<g class="f' + f + '"><path class="ink-line" d="' + d + '"/>' + (hatch ? '<path class="ink-hatch" d="' + hatch + '"/>' : '') + '</g>';
    }
    box.innerHTML = out;
  }

  function adopt(el, mode, sel) {
    if (seen.has(el)) return;
    const info = { id: ++uid, mode, sel, svg: null, sib: /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.classList.contains('modal-card'),   // a scrolling dialog keeps its drawing next to it, not inside, so it cannot lag or be cut off
    heavy: /\b(modal-card|dd-list)\b/.test(el.className), hatch: mode === 'box' && /(bubble|reply-body|tasks|notes|composer|modal-card|dd-list)/.test(el.className + ' ' + el.id) };
    seen.set(el, info);
    el.classList.add('ink-host');
    const anchor = info.sib ? el.parentElement : el;
    if (getComputedStyle(anchor).position === 'static') anchor.style.position = 'relative';
    el.addEventListener('scroll', () => { if (info.svg && !info.sib) info.svg.style.top = (el.scrollTop - el.clientTop) + 'px'; }, { passive: true });
    let queued = false;
    const again = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; draw(el, info); }); };
    info.again = again;
    if (window.ResizeObserver) { info.ro = new ResizeObserver(again); info.ro.observe(el, { box: 'border-box' }); if (info.sib) info.ro.observe(el.parentElement); }
    again();
  }


  /* ---------- drawn dropdowns ----------
   * The pop-up of a native <select> belongs to Windows and cannot be drawn. In the pen look every <select> keeps working
   * (it stays the one source of truth) but a drawn button and a drawn list stand in front of it. */
  const dds = new Map();   // select -> { sync }
  let openDd = null;
  function closeDd(focus) {
    if (!openDd) return;
    const d = openDd; openDd = null;
    d.list.hidden = true; d.btn.setAttribute('aria-expanded', 'false');
    if (focus) d.btn.focus();
  }
  function buildDd(sel) {
    if (dds.has(sel) || sel.multiple || sel.size > 1) return;
    const wrap = document.createElement('span'); wrap.className = 'dd-wrap';
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'dd-btn';
    btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false');
    const lab = sel.getAttribute('aria-label') || (sel.labels && sel.labels[0] && sel.labels[0].textContent.trim());
    if (lab) btn.setAttribute('aria-label', lab);
    const text = document.createElement('span'); text.className = 'dd-text'; btn.appendChild(text);
    const list = document.createElement('div'); list.className = 'dd-list'; list.setAttribute('role', 'listbox'); list.hidden = true;
    const scroller = document.createElement('div'); scroller.className = 'dd-scroll'; list.appendChild(scroller);
    wrap.appendChild(btn); wrap.appendChild(list);
    sel.insertAdjacentElement('afterend', wrap);
    const d = { sel, wrap, btn, list, text, last: null };
    const label = () => (sel.selectedOptions[0] ? sel.selectedOptions[0].textContent.trim() : '');
    d.sync = () => {
      const t = label() + '|' + sel.disabled + '|' + sel.hidden + '|' + sel.options.length;
      if (t === d.last) return;
      d.last = t; text.textContent = label() || '\u00a0'; btn.disabled = sel.disabled; wrap.hidden = sel.hidden;
    };
    const items = () => Array.from(list.querySelectorAll('.dd-item'));
    const choose = (opt) => {
      if (sel.value !== opt.value) { sel.value = opt.value; sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); }
      d.sync(); closeDd(true);
    };
    const open = () => {
      if (btn.disabled) return;
      closeDd(false);
      scroller.textContent = '';
      Array.from(sel.children).forEach((c) => {
        const add = (o, indent) => { const it = document.createElement('button'); it.type = 'button'; it.className = 'dd-item' + (o.selected ? ' on' : '') + (indent ? ' in' : ''); it.setAttribute('role', 'option'); it.setAttribute('aria-selected', o.selected ? 'true' : 'false'); it.disabled = o.disabled; it.textContent = o.textContent.trim() || '\u00a0'; it.addEventListener('click', () => choose(o)); scroller.appendChild(it); };
        if (c.tagName === 'OPTGROUP') { const g = document.createElement('div'); g.className = 'dd-group'; g.textContent = c.label; scroller.appendChild(g); Array.from(c.children).forEach((o) => add(o, true)); } else add(c, false);
      });
      const r = btn.getBoundingClientRect(), below = window.innerHeight - r.bottom - 12, above = r.top - 12;
      const up = below < 160 && above > below;
      list.style.minWidth = Math.max(r.width, 140) + 'px';
      scroller.style.maxHeight = Math.max(96, Math.min(300, up ? above : below) - 24) + 'px';
      list.style.left = Math.max(8, Math.min(r.left, window.innerWidth - Math.max(r.width, 140) - 12)) + 'px';
      if (up) { list.style.top = 'auto'; list.style.bottom = (window.innerHeight - r.top + 6) + 'px'; } else { list.style.bottom = 'auto'; list.style.top = (r.bottom + 6) + 'px'; }
      list.hidden = false; btn.setAttribute('aria-expanded', 'true'); openDd = d;
      scan();
      const on = items().find((i) => i.classList.contains('on')) || items()[0];
      if (on) { on.focus(); on.scrollIntoView({ block: 'nearest' }); }
    };
    btn.addEventListener('click', () => { if (openDd === d) closeDd(true); else open(); });
    btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); } });
    list.addEventListener('keydown', (e) => {
      const its = items().filter((i) => !i.disabled), i = its.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); (its[i + 1] || its[0]).focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (its[i - 1] || its[its.length - 1]).focus(); }
      else if (e.key === 'Home') { e.preventDefault(); its[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); its[its.length - 1].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDd(true); }
      else if (e.key === 'Tab') closeDd(false);
    });
    sel.addEventListener('change', d.sync);
    sel.classList.add('dd-native'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
    dds.set(sel, d);
    d.sync();
  }
  function dropdowns() {
    for (const [sel, d] of Array.from(dds)) {
      if (!sel.isConnected) { d.wrap.remove(); dds.delete(sel); if (openDd === d) openDd = null; }
    }
    document.querySelectorAll('select').forEach(buildDd);
  }
  function releaseDropdowns() {   // pen lines off: the native selects are back
    closeDd(false);
    dds.forEach((d, sel) => { sel.classList.remove('dd-native'); sel.removeAttribute('aria-hidden'); sel.removeAttribute('tabindex'); d.wrap.remove(); });
    dds.clear();
  }
  document.addEventListener('pointerdown', (e) => { if (openDd && !openDd.wrap.contains(e.target)) closeDd(false); }, true);
  window.addEventListener('resize', () => closeDd(false));
  window.addEventListener('blur', () => closeDd(false));
  document.addEventListener('scroll', (e) => { if (openDd && !openDd.list.contains(e.target)) closeDd(false); }, true);
  setInterval(() => { if (hdOn()) dds.forEach((d) => d.sync()); }, 400);   // the page sets select.value from code, which fires no event

  const tracked = new Set();
  // A box that stopped matching (a tab that is no longer the open one) lets go of its drawing.
  function prune() {
    for (const el of Array.from(tracked)) {
      const info = seen.get(el);
      if (el.isConnected && info && el.matches(info.sel)) continue;
      if (info) { if (info.ro) info.ro.disconnect(); if (info.svg) info.svg.remove(); seen.delete(el); }
      el.classList.remove('ink-host');
      tracked.delete(el);
    }
  }
  function scan() {
    if (!hdOn()) return;
    prune();
    dropdowns();
    for (const [sel, mode] of INK) {
      document.querySelectorAll(sel).forEach((el) => {
        if (seen.has(el) || el.closest('.ink-svg')) return;
        if (/^(INPUT|TEXTAREA)$/.test(el.tagName) && el.closest('.tasks-add, #composer')) return;   // these sit inside a box that is already drawn
        adopt(el, mode, sel); tracked.add(el);
      });
    }
  }
  function redrawAll() {
    for (const el of Array.from(tracked)) {
      if (!el.isConnected) { tracked.delete(el); continue; }
      const info = seen.get(el);
      if (info) info.again();
    }
  }

  let scanTimer = 0;
  function scanSoon() { clearTimeout(scanTimer); scanTimer = setTimeout(scan, 120); }
  new MutationObserver((list) => {
    // our own drawings are not news
    if (list.every((m) => m.type === 'childList' && ((m.target.closest && m.target.closest('.ink-svg')) || (!m.removedNodes.length && Array.from(m.addedNodes).every((n) => n.nodeType === 1 && n.classList && n.classList.contains('ink-svg')))))) return;
    scanSoon();
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  /* ---------- applying the look ---------- */
  function apply() {
    const b = document.body;
    if (look.theme === 'aurora') b.removeAttribute('data-theme'); else b.dataset.theme = look.theme;
    b.classList.toggle('hd', hdOn());
    b.classList.toggle('still', !look.shiver);
    if (window.AetherOrb && window.AetherOrb.setStyle) window.AetherOrb.setStyle(look.orb);
    if (hdOn()) { scan(); redrawAll(); } else releaseDropdowns();
    syncSettings();
  }

  /* ---------- the Settings section ---------- */
  function chip(label, on, attrs, sw) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'look-chip' + (on ? ' on' : '');
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    for (const k in attrs) b.setAttribute(k, attrs[k]);
    if (sw) { const d = document.createElement('i'); d.className = 'look-dot'; d.style.background = sw; b.appendChild(d); }
    b.appendChild(document.createTextNode(label));
    return b;
  }
  function syncSettings() {
    const tl = document.getElementById('look-themes'), ol = document.getElementById('look-orbs');
    if (!tl || !ol) return;
    tl.querySelectorAll('.look-chip').forEach((c) => { const on = c.dataset.theme === look.theme; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    ol.querySelectorAll('.look-chip').forEach((c) => { const on = c.dataset.orb === look.orb; c.classList.toggle('on', on); c.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    const hd = document.getElementById('look-hd'), sh = document.getElementById('look-shiver'), wb = document.getElementById('look-wob');
    if (hd) hd.checked = hdOn();
    if (sh) { sh.checked = look.shiver; sh.disabled = !hdOn(); }
    if (wb) { wb.value = String(look.wob); wb.disabled = !hdOn(); }
    const note = document.getElementById('look-note');
    if (note) { const t = THEMES.find((x) => x.id === look.theme); note.textContent = t ? t.hint : ''; }
  }
  function buildSettings() {
    const tl = document.getElementById('look-themes'), ol = document.getElementById('look-orbs');
    if (!tl || !ol || tl.childElementCount) return;
    THEMES.forEach((t) => tl.appendChild(chip(t.name, false, { 'data-theme': t.id }, t.sw)));
    ORBS.forEach((o) => ol.appendChild(chip(o[1], false, { 'data-orb': o[0] })));
    tl.addEventListener('click', (e) => { const c = e.target.closest('[data-theme]'); if (c) api.set({ theme: c.dataset.theme }); });
    ol.addEventListener('click', (e) => { const c = e.target.closest('[data-orb]'); if (c) api.set({ orb: c.dataset.orb }); });
    const hd = document.getElementById('look-hd'), sh = document.getElementById('look-shiver'), wb = document.getElementById('look-wob');
    if (hd) hd.addEventListener('change', () => api.set({ hd: hd.checked }));
    if (sh) sh.addEventListener('change', () => api.set({ shiver: sh.checked }));
    if (wb) wb.addEventListener('input', () => api.set({ wob: Number(wb.value) }));
  }

  const api = {
    themes: THEMES, orbs: ORBS,
    get: () => Object.assign({}, look, { hdOn: hdOn() }),
    set(patch) {
      Object.assign(look, patch);
      if ('theme' in patch && !('hd' in patch) && look.hd !== null && patch.theme !== 'aurora') look.hd = null;   // a new theme brings its own default lines
      save();
      apply();
    },
    redraw: redrawAll,
  };
  window.AetherLook = api;

  buildSettings();
  apply();
  // Fonts load late and change box sizes; draw once more when they are in.
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(redrawAll);
  if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => { redrawAll(); setTimeout(redrawAll, 200); });
})();
