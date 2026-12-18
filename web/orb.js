// The orb: the water inside the blue dot, drawn every frame so it moves in every state.
// Layers slosh at different speeds, the water line tilts from side to side, a highlight sweeps across, and the whole
// body bobs. States: rest (rolling waves), thinking (tall, fast, swirling), replying (a pulse and a ripple per streamed
// word), vibing (beat-driven swells set by the PC's sound level), error (red jolt) and stop (the water drains flat).
// Splashes leave the water at its edges each time it tilts past level.
(function () {
  const TAU = Math.PI * 2;
  const BLUE = [77, 141, 255];
  const TARGETS = {
    rest: { amp: 8, tilt: 7, speed: 2.4, bob: 1.2, glow: 0.10, color: BLUE },
    thinking: { amp: 14, tilt: 11, speed: 5.0, bob: 2.4, glow: 0.30, color: BLUE },
    replying: { amp: 10, tilt: 8, speed: 3.6, bob: 1.8, glow: 0.22, color: BLUE },
    vibing: { amp: 8, tilt: 6, speed: 3.2, bob: 2.4, glow: 0.18, color: BLUE },
    error: { amp: 14, tilt: 12, speed: 6.5, bob: 3.5, glow: 0.55, color: [240, 90, 90] },
    stop: { amp: 0.8, tilt: 0.2, speed: 0.3, bob: 0.2, glow: 0.05, color: [120, 140, 165] },
    // The person is typing: the water leans in and ticks along with the keys.
    typing: { amp: 5, tilt: 3, speed: 4.6, bob: 1.6, glow: 0.16, color: [96, 190, 255] },
    // A long job or a tool is running: the water churns round and round while little pencil dots orbit the rim.
    working: { amp: 9, tilt: 15, speed: 7.5, bob: 0.8, glow: 0.34, color: [90, 215, 200] },
    // Nobody has been around for a while: the water settles almost flat, dims, and breathes slowly. Z's float up.
    // The morning brief is being shown: calm, warm water and rays pulsing out from the orb.
    brief: { amp: 6, tilt: 4, speed: 2.8, bob: 1.4, glow: 0.3, color: [255, 205, 120] },
    afk: { amp: 1.6, tilt: 0.8, speed: 0.55, bob: 2.4, glow: 0.03, color: [110, 130, 190] },
  };
  // Three ribbons of water float around the middle of the orb (centre line y = 24). The back one is thickest and
  // slowest; the front one is thinnest and runs backwards.
  const CENTRE = 24;
  const RIBBON_RISE = 0.45;
  const LAYERS = [
    { id: 'orb-back', thick: 16, amp: 1.0, speed: 0.7, k: 0.22, opacity: 0.55 },
    { id: 'orb-mid', thick: 12, amp: 1.0, speed: 1.0, k: 0.27, opacity: 0.75 },
    { id: 'orb-front', thick: 8, amp: 0.8, speed: -1.3, k: 0.34, opacity: 0.92 },
  ];
  const RIPPLE_MS = 900;
  const SPLASH_MS = 650;
  const STOP_MS = 1800;
  const ERROR_MS = 1400;
  const EASE = 0.1;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const cur = { amp: 8, tilt: 7, speed: 2.4, bob: 1.2, glow: 0.1, color: BLUE.slice() };
  const phase = [0, 0.7, 1.4];
  let level = 0;
  let lastDelta = -1e9;
  let flashKind = null;
  let flashUntil = 0;
  let stopUntil = 0;
  let ripples = [];
  let splashes = [];
  let lastSide = 0;
  let last = 0;
  let mode = 'rest';
  let els = null;
  let forced = null;
  let playUntil = 0;
  let playMode = null;
  let typingUntil = 0;
  let lastActivity = performance.now();
  let busySince = 0;
  const AFK_MS = 5 * 60 * 1000;
  const WORKING_AFTER_MS = 6000;
  const reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function build() {
    const root = document.getElementById('orb-waves');
    if (!root) return null;
    const paths = LAYERS.map((layer) => document.getElementById(layer.id));
    paths.forEach((p) => p.setAttribute('fill', 'url(#pulse-fill)'));
    const svg = root.parentNode.parentNode;
    const after = root.parentNode.nextSibling;
    // Ripples and splashes sit outside the clip, so they can spread past the edge of the water.
    const ripple = [0, 1, 2].map(() => {
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', '24');
      c.setAttribute('cy', '24');
      c.setAttribute('r', '16');
      c.setAttribute('class', 'orb-ripple');
      c.setAttribute('opacity', '0');
      svg.insertBefore(c, after);
      return c;
    });
    const splash = [0, 1, 2, 3].map(() => {
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('class', 'orb-splash');
      c.setAttribute('opacity', '0');
      c.setAttribute('r', '1');
      svg.insertBefore(c, after);
      return c;
    });
    const pencil = LAYERS.map((layer, i) => {
      const mk = (cls) => {
        const p = document.createElementNS(SVG_NS, 'path');
        p.setAttribute('class', cls);
        root.appendChild(p);
        return p;
      };
      return { main: mk('orb-pen'), thin: mk('orb-pen thin'), hatch: mk('orb-pen hatch') };
    });
    const fx = document.createElementNS(SVG_NS, 'path');
    fx.setAttribute('class', 'orb-pen orb-fx');
    svg.appendChild(fx);
    return { root, paths, pencil, fx, ripple, splash, shine: document.querySelector('.pulse-shine'), dot: document.querySelector('.pulse-dot') };
  }

  // Where a ribbon's top (or bottom) edge is at x. The pencil lines follow exactly these edges.
  function edgeY(index, layer, sway, x, bottom) {
    const ph = phase[index] + (bottom ? 1.3 : 0);
    const amp = cur.amp * layer.amp * RIBBON_RISE;
    const tilt = cur.tilt * layer.amp * sway;
    const half = layer.thick / 2;
    const surf = amp * (Math.sin(layer.k * x + ph) + 0.6 * Math.sin(layer.k * 1.9 * x - ph * 1.4)) / 1.6;
    return CENTRE + (bottom ? half : -half) + surf + tilt * ((x - 24) / 24);
  }

  // A steady little random number for (a, b, seed): the same input always gives the same wobble.
  function wob(a, b, seed) {
    let t = (Math.imul(a + 17, 374761393) + Math.imul(b + 31, 668265263) + Math.imul(seed + 7, 2147483647)) | 0;
    t = Math.imul(t ^ (t >>> 13), 1274126177);
    return (((t ^ (t >>> 16)) >>> 0) / 4294967296) - 0.5;
  }

  // The hand-drawn water: a wobbly pencil line along each wave, a second thin line over it, and short shading strokes
  // between the edges. They are redrawn with a new wobble a few times a second, like a flip-book.
  function pencilPaths(index, layer, sway, seed) {
    const main = [], thin = [], hatch = [];
    for (let x = 6; x <= 42; x += 3) {
      const y = edgeY(index, layer, sway, x, false);
      main.push((main.length ? 'L' : 'M') + (x + wob(x, index, seed) * 0.8).toFixed(2) + ' ' + (y + wob(x, index + 5, seed) * 0.9).toFixed(2));
      thin.push((thin.length ? 'L' : 'M') + (x + wob(x, index + 9, seed) * 1.6).toFixed(2) + ' ' + (y + 0.5 + wob(x, index + 13, seed) * 1.6).toFixed(2));
    }
    for (let x = 8 + index * 2; x <= 40; x += 6) {
      const y1 = edgeY(index, layer, sway, x, false) + 1.2, y2 = edgeY(index, layer, sway, x, true) - 0.8;
      if (y2 - y1 < 1.5) continue;
      hatch.push('M' + (x + wob(x, index + 21, seed)).toFixed(2) + ' ' + y1.toFixed(2) + ' L' + (x - 1.8 + wob(x, index + 25, seed)).toFixed(2) + ' ' + y2.toFixed(2));
    }
    return { main: main.join(' '), thin: thin.join(' '), hatch: hatch.join(' ') };
  }

  // One ribbon: its top edge and bottom edge are both waves, so the water floats between them, centred on CENTRE.
  function wavePath(index, layer, sway) {
    const ph = phase[index];
    // The ribbon rocks up and down a fraction of the wave height, so it stays a floating band, not a full fill.
    const amp = cur.amp * layer.amp * RIBBON_RISE;
    const tilt = cur.tilt * layer.amp * sway;
    const half = layer.thick / 2;
    const surf = (x, p) => amp * (Math.sin(layer.k * x + p) + 0.6 * Math.sin(layer.k * 1.9 * x - p * 1.4)) / 1.6;
    const top = [];
    const bottom = [];
    for (let x = -36; x <= 84; x += 3) {
      const off = tilt * ((x - 24) / 24);
      top.push((x === -36 ? 'M' : 'L') + x + ' ' + (CENTRE - half + surf(x, ph) + off).toFixed(2));
      bottom.unshift('L' + x + ' ' + (CENTRE + half + surf(x, ph + 1.3) + off).toFixed(2));
    }
    return top.join(' ') + ' ' + bottom.join(' ') + ' Z';
  }

  function chooseMode(now, busy, vibing, working) {
    if (forced) return forced;
    if (playMode && now < playUntil) return playMode;
    if (flashKind && now < flashUntil) return flashKind;
    if (now < stopUntil) return 'stop';
    if (busy) {
      if (!busySince) busySince = now;
      if (now - lastDelta < 1200) return 'replying';
      if (working || (now - busySince > WORKING_AFTER_MS && now - lastDelta > 3000)) return 'working';
      return 'thinking';
    }
    busySince = 0;
    if (vibing) return 'vibing';
    if (now < typingUntil) return 'typing';
    if (now - lastActivity > AFK_MS) return 'afk';
    return 'rest';
  }

  // Little pencil marks around the orb that go with each state (drawn fresh every frame, outside the water).
  function drawFx(now) {
    const g = els.fx;
    if (!g) return;
    const wb = (i, k) => wob(i, k, Math.floor(now / 170) % 4);
    const pt = (a, r, i) => [24 + Math.cos(a) * r + wb(i, 1) * 0.5, 24 + Math.sin(a) * r + wb(i, 2) * 0.5];
    let d = '';
    if (mode === 'typing') {
      const on = Math.floor(now / 130) % 4;
      for (let i = 0; i < 3; i += 1) {
        if (i > on) continue;
        const a = -0.55 + i * 0.5, p1 = pt(a, 19.6, i), p2 = pt(a, 22.6 - (i === on ? 0 : 1), i + 3);
        d += 'M' + p1[0].toFixed(2) + ' ' + p1[1].toFixed(2) + ' L' + p2[0].toFixed(2) + ' ' + p2[1].toFixed(2) + ' ';
      }
    } else if (mode === 'brief') {
      // The morning brief: pencil ticks all the way round that pulse outwards, mostly, and just a little back in.
      // They stay where they are (no circling); every other tick is a little shorter, like a sun's rays.
      const N = 24;
      const t = (now / 1500) % 1;
      const grow = t < 0.68 ? 1 - Math.pow(1 - t / 0.68, 2) : 1 - ((t - 0.68) / 0.32) * 1.28;   // 0 -> 1 out, then back to -0.28
      for (let i = 0; i < N; i += 1) {
        const a = (i / N) * Math.PI * 2;
        const short = i % 2 ? 0.72 : 1;
        const r1 = 19.2 + 2.6 * grow * short;
        const r2 = r1 + (1.5 + 1.3 * Math.max(0, grow)) * short;
        const p1 = pt(a, r1, i), p2 = pt(a, r2, i + 50);
        d += 'M' + p1[0].toFixed(2) + ' ' + p1[1].toFixed(2) + ' L' + p2[0].toFixed(2) + ' ' + p2[1].toFixed(2) + ' ';
      }
    } else if (mode === 'working') {
      for (let k = 0; k < 2; k += 1) {
        const a = now / 300 + k * Math.PI;
        const c = pt(a, 20.6, 10 + k);
        for (let j = 0; j <= 8; j += 1) {
          const aa = a - 0.075 * j * 1.2;
          const p = pt(aa, 20.6, 10 + k + j);
          d += (j ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2) + ' ';
        }
        d += 'M' + (c[0] + 1.5).toFixed(2) + ' ' + c[1].toFixed(2);
        for (let j = 1; j <= 7; j += 1) d += ' L' + (c[0] + Math.cos(j * 0.9) * 1.5).toFixed(2) + ' ' + (c[1] + Math.sin(j * 0.9) * 1.5).toFixed(2);
      }
    } else if (mode === 'afk') {
      for (let k = 0; k < 3; k += 1) {
        const t = ((now / 3200) + k / 3) % 1;
        const x = 35 + t * 7 + wb(k, 3) * 0.3, y = 15 - t * 9, sz = 1.5 + t * 2.1;
        d += 'M' + (x - sz).toFixed(2) + ' ' + (y - sz).toFixed(2) + ' L' + (x + sz).toFixed(2) + ' ' + (y - sz).toFixed(2) +
          ' L' + (x - sz).toFixed(2) + ' ' + (y + sz).toFixed(2) + ' L' + (x + sz).toFixed(2) + ' ' + (y + sz).toFixed(2) + ' ';
      }
    }
    g.setAttribute('d', d);
    g.style.opacity = mode === 'afk' ? '0.75' : '1';
  }

  function target(name, now) {
    const base = TARGETS[name];
    const t = { amp: base.amp, tilt: base.tilt, speed: base.speed, bob: base.bob, glow: base.glow, color: base.color };
    if (name === 'vibing') {
      t.amp = 8 + 16 * level;
      t.tilt = 6 + 12 * level;
      t.bob = 2.4 + 4 * level;
      t.glow = 0.18 + 0.5 * level;
      t.speed = 3.2 + 2 * level;
    } else if (name === 'replying') {
      const pulse = Math.max(0, 1 - (now - lastDelta) / 350);
      t.amp = 10 + 6 * pulse;
      t.glow = 0.22 + 0.2 * pulse;
    } else if (name === 'thinking') {
      const swell = 0.5 + 0.5 * Math.sin((now / 1200) * TAU);
      t.glow = 0.18 + 0.22 * swell;
      t.amp = 12 + 4 * swell;
    } else if (name === 'error') {
      const age = Math.min(1, (now - (flashUntil - ERROR_MS)) / ERROR_MS);
      t.amp = 6 + 10 * (1 - age);
    }
    return t;
  }

  function drawSplashes(now, els2) {
    splashes = splashes.filter((s) => now - s.t < SPLASH_MS);
    els2.splash.forEach((c, i) => {
      const s = splashes[i];
      if (!s) return c.setAttribute('opacity', '0');
      const age = (now - s.t) / SPLASH_MS;
      c.setAttribute('cx', s.x.toFixed(2));
      c.setAttribute('cy', (s.y - age * 7).toFixed(2));
      c.setAttribute('r', (1 + age * 2.4).toFixed(2));
      c.setAttribute('opacity', ((1 - age) * 0.85).toFixed(3));
    });
  }

  function frame(now) {
    requestAnimationFrame(frame);
    if (!els) els = build();
    if (!els) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    const body = document.body.classList;
    mode = chooseMode(now, body.contains('thinking'), body.contains('vibing'), body.contains('working'));
    const want = target(mode, now);
    cur.amp += (want.amp - cur.amp) * EASE;
    cur.tilt += (want.tilt - cur.tilt) * EASE;
    cur.speed += (want.speed - cur.speed) * EASE;
    cur.bob += (want.bob - cur.bob) * EASE;
    cur.glow += (want.glow - cur.glow) * EASE;
    for (let i = 0; i < 3; i += 1) cur.color[i] += (want.color[i] - cur.color[i]) * EASE;

    LAYERS.forEach((layer, i) => {
      phase[i] += cur.speed * layer.speed * dt * TAU * 0.25;
    });
    // The side-to-side sway of the water line; a splash leaves each edge as the water passes level.
    const sway = Math.sin(phase[0] * 1.1);
    const side = sway > 0.15 ? 1 : sway < -0.15 ? -1 : 0;
    if (side !== 0 && lastSide !== 0 && side !== lastSide && cur.amp > 2) {
      const edgeX = side > 0 ? 39 : 9;
      splashes.push({ t: now, x: edgeX, y: 24 });
      if (splashes.length > 4) splashes.shift();
    }
    if (side !== 0) lastSide = side;
    LAYERS.forEach((layer, i) => els.paths[i].setAttribute('d', wavePath(i, layer, sway)));
    // Pencil: a new wobble about six times a second (still when motion is reduced).
    const seed = reduced ? 0 : Math.floor(now / 170) % 4;
    LAYERS.forEach((layer, i) => {
      const pp = pencilPaths(i, layer, sway, seed);
      els.pencil[i].main.setAttribute('d', pp.main);
      els.pencil[i].thin.setAttribute('d', pp.thin);
      els.pencil[i].hatch.setAttribute('d', pp.hatch);
    });
    drawSplashes(now, els);

    drawFx(now);
    const bobY = Math.sin(now / (mode === 'afk' ? 1500 : 800)) * cur.bob;
    els.root.setAttribute('transform', 'translate(0 ' + bobY.toFixed(2) + ')');
    if (els.shine) els.shine.setAttribute('cx', (18 + 4 * Math.sin(now / 1300)).toFixed(2));

    const [r, g, b] = cur.color.map((v) => Math.round(v));
    if (els.dot) {
      els.dot.style.boxShadow = '0 0 ' + (6 + cur.glow * 40).toFixed(1) + 'px rgba(' + r + ',' + g + ',' + b + ',' + (0.15 + cur.glow).toFixed(3) + ')';
    }
    ripples = ripples.filter((t) => now - t < RIPPLE_MS);
    els.ripple.forEach((c, i) => {
      const t = ripples[i];
      if (t === undefined) return c.setAttribute('opacity', '0');
      const age = (now - t) / RIPPLE_MS;
      c.setAttribute('r', (16 + age * 9).toFixed(2));
      c.setAttribute('opacity', ((1 - age) * 0.6).toFixed(3));
      c.setAttribute('stroke', 'rgb(' + r + ',' + g + ',' + b + ')');
    });
  }

  window.AetherOrb = {
    pulse() {
      const now = performance.now();
      lastDelta = now;
      ripples.push(now);
      if (ripples.length > 3) ripples.shift();
    },
    flash(kind) {
      flashKind = kind;
      flashUntil = performance.now() + ERROR_MS;
    },
    stop() {
      stopUntil = performance.now() + STOP_MS;
    },
    setLevel(value) {
      level = Math.min(1, Math.max(0, Number(value) || 0));
    },
    // For the checks and the GIFs: hold one state (null lets the page choose again).
    // Play one state for a while, then go back to normal (the morning brief uses this).
    play(name, ms) {
      if (!TARGETS[name]) return;
      playMode = name;
      playUntil = performance.now() + (ms || 8000);
    },
    force(name) {
      forced = name && TARGETS[name] ? name : null;
    },
    current() {
      return { mode, amp: cur.amp, tilt: cur.tilt, speed: cur.speed, glow: cur.glow, bob: cur.bob, splashes: splashes.length };
    },
  };
  // The person typing, and the person being around (anything they do resets the AFK clock).
  document.addEventListener('input', (event) => {
    if (event.target && event.target.id === 'input') typingUntil = performance.now() + 1500;
  }, true);
  ['pointerdown', 'pointermove', 'keydown', 'wheel', 'focus'].forEach((name) => {
    window.addEventListener(name, () => { lastActivity = performance.now(); }, { passive: true, capture: true });
  });
  requestAnimationFrame(frame);
})();

/* ---- Orb styles. "water" is the live water orb above. The others are hand-drawn balls that redraw with a new wobble
 * about 1.5 times a second (three frames shown in turn by CSS), in the person's theme colours. The person picks a style in
 * Settings > Look of Aether; "auto" gives each theme its own. The same drawings also fill the small round avatars. */
(function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STYLES = ['water', 'pencil', 'planet', 'crayon', 'chalk', 'blueprint', 'neon'];
  const THEME_ORB = { aurora: 'water', notebook: 'pencil', chalk: 'chalk', midnight: 'water', crayon: 'crayon', blueprint: 'blueprint' };
  let style = 'water';
  let uid = 0;

  function rng(seed) { let s = (seed * 2654435761) % 2147483647 || 1; return () => { s = (s * 16807) % 2147483647; return s / 2147483647 - 0.5; }; }
  function smooth(pts, closed) {
    const n = pts.length;
    let d = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
      const a = closed || i > 0 ? p0 : p1, b = closed || i < n - 2 ? p3 : p2;
      d += ' C' + (p1[0] + (p2[0] - a[0]) / 6).toFixed(1) + ' ' + (p1[1] + (p2[1] - a[1]) / 6).toFixed(1) + ' ' +
        (p2[0] - (b[0] - p1[0]) / 6).toFixed(1) + ' ' + (p2[1] - (b[1] - p1[1]) / 6).toFixed(1) + ' ' + p2[0].toFixed(1) + ' ' + p2[1].toFixed(1);
    }
    return d + (closed ? 'Z' : '');
  }
  function circ(cx, cy, r, seed, amp, n, rot) {
    const R = rng(seed), pts = [];
    n = n || 14;
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 + (rot || 0); const rr = r + R() * amp; pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]); }
    return smooth(pts, true);
  }
  function arc(cx, cy, rx, ry, a0, a1, seed, amp, n, tilt) {
    const R = rng(seed), pts = [], t = tilt || 0;
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      const x = Math.cos(a) * rx + R() * amp, y = Math.sin(a) * ry + R() * amp;
      pts.push([cx + x * Math.cos(t) - y * Math.sin(t), cy + x * Math.sin(t) + y * Math.cos(t)]);
    }
    return smooth(pts, false);
  }
  function lines(arr, seed, amp) {
    const R = rng(seed);
    return arr.map((l) => 'M' + (l[0] + R() * amp).toFixed(1) + ' ' + (l[1] + R() * amp).toFixed(1) + ' L' + (l[2] + R() * amp).toFixed(1) + ' ' + (l[3] + R() * amp).toFixed(1)).join(' ');
  }
  function hatch(cx, cy, r, seed, gap) {
    const R = rng(seed), out = [];
    for (let k = -r * 1.4; k <= r * 1.4; k += gap) {
      const x0 = cx + k, y0 = cy - r, x1 = cx + k - r * 0.8, y1 = cy + r;
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, dist = Math.hypot(mx - cx, my - cy);
      if (dist > r) continue;
      const len = Math.hypot(x1 - x0, y1 - y0);
      const t0 = Math.max(0, 0.5 - Math.sqrt(Math.max(0, r * r - dist * dist)) / len), t1 = 1 - t0;
      out.push('M' + (x0 + (x1 - x0) * t0 + R()).toFixed(1) + ' ' + (y0 + (y1 - y0) * t0 + R()).toFixed(1) + ' L' + (x0 + (x1 - x0) * t1 + R()).toFixed(1) + ' ' + (y0 + (y1 - y0) * t1 + R()).toFixed(1));
    }
    return out.join(' ');
  }
  const P = (d, style2) => '<path d="' + d + '" style="' + style2 + '"/>';
  const INK = 'stroke:var(--ink);fill:none;stroke-linecap:round;stroke-linejoin:round';
  const A1 = 'var(--aqua)', A2 = 'var(--blue)', A3 = 'var(--green)';

  function frameBody(s, f, id) {
    const clip = 'clip-path:url(#' + id + 'c)';
    if (s === 'pencil') {
      return P(circ(50, 50, 40, f * 7, 3.2, 14), 'fill:url(#' + id + 'g);stroke:none') + P(hatch(50, 50, 36, f, 7), 'stroke:var(--ink);stroke-width:1;opacity:.28;fill:none;' + clip) +
        P(circ(50, 50, 40, f * 3 + 1, 3.4, 15), INK + ';stroke-width:3') + P(circ(50, 50, 41.5, f * 5 + 2, 3.2, 13, 0.5), INK + ';stroke-width:1.2;opacity:.6') +
        P(lines([[27, 26, 35, 22], [26, 31, 38, 25], [26, 36, 34, 31]], f, 1.6), INK + ';stroke:#fff;stroke-width:3');
    }
    if (s === 'planet') {
      return P(arc(50, 50, 46, 13, Math.PI, Math.PI * 2, f, 1.4, 10, -0.35), INK + ';stroke-width:2.4') + P(circ(50, 50, 30, f * 4, 2.6, 12), 'fill:url(#' + id + 'g);stroke:none') +
        P(hatch(50, 50, 28, f, 6), 'stroke:var(--ink);stroke-width:1;opacity:.25;fill:none;' + clip) +
        P(lines([[28, 43, 72, 36], [26, 52, 74, 46], [28, 61, 70, 57]], f, 1.4), INK + ';stroke-width:1.1;opacity:.45;' + clip) +
        P(circ(50, 50, 30, f * 6 + 1, 2.8, 13), INK + ';stroke-width:3') + P(arc(50, 50, 46, 13, 0, Math.PI, f + 3, 1.4, 10, -0.35), INK + ';stroke-width:2.4') +
        P(circ(86, 24, 6, f, 1.2, 8), 'fill:' + A3 + ';stroke:var(--ink);stroke-width:2') + P(lines([[34, 34, 40, 31]], f, 1), INK + ';stroke:#fff;stroke-width:3');
    }
    if (s === 'crayon') {
      let strokes = '';
      const R = rng(f * 5);
      for (let i = 0; i < 9; i++) { const y = 22 + i * 7; strokes += P(lines([[24 + R() * 4, y, 76 + R() * 4, y + R() * 5]], f + i, 2), 'stroke:' + (i % 2 ? A1 : A2) + ';stroke-width:9;fill:none;stroke-linecap:round;' + clip); }
      return P(circ(50, 50, 38, f * 7, 4, 12), 'fill:' + A1 + ';stroke:none') + strokes + P(circ(50, 50, 39, f * 3, 3.6, 12), INK + ';stroke-width:4.4;opacity:.9') +
        P(lines([[28, 30, 38, 24], [27, 38, 34, 34]], f, 1.6), INK + ';stroke:#fff;stroke-width:4.4');
    }
    if (s === 'chalk') {
      return P(circ(50, 50, 38, f * 7, 3.4, 14), INK + ';stroke-width:3.4;stroke-dasharray:14 3 6 2') + P(circ(50, 50, 40, f * 4 + 3, 3.4, 13), INK + ';stroke-width:1.2;opacity:.5;stroke-dasharray:3 5') +
        P(hatch(50, 50, 34, f, 6), 'stroke:' + A1 + ';stroke-width:2.2;opacity:.55;fill:none;stroke-linecap:round;' + clip) +
        P(hatch(50, 50, 34, f + 9, 13), 'stroke:' + A3 + ';stroke-width:2.2;opacity:.5;fill:none;stroke-linecap:round;' + clip) +
        P(lines([[30, 31, 40, 26], [29, 37, 36, 34]], f, 1.4), INK + ';stroke-width:3.6;opacity:.9');
    }
    if (s === 'blueprint') {
      return P(circ(50, 50, 36, f * 7, 1.2, 24), INK + ';stroke-width:2.2') + P(circ(50, 50, 24, f * 3, 1, 20), INK + ';stroke-width:1;stroke-dasharray:4 3;opacity:.7') +
        P(lines([[6, 50, 94, 50], [50, 6, 50, 94]], f, 1), INK + ';stroke-width:1;stroke-dasharray:8 3 2 3;opacity:.6') + P(lines([[19, 19, 81, 81], [81, 19, 19, 81]], f + 4, 1), INK + ';stroke-width:.8;opacity:.35') +
        P(arc(50, 50, 46, 46, -0.6, 0.5, f, 0.8, 8), 'stroke:' + A1 + ';stroke-width:1.6;fill:none') + P(hatch(50, 50, 34, f, 9), 'stroke:' + A2 + ';stroke-width:1;opacity:.45;fill:none;' + clip) +
        '<circle cx="50" cy="50" r="2.6" style="fill:' + A1 + '"/>';
    }
    // neon: a glowing tube
    return P(circ(50, 50, 38, f * 7, 2.2, 14), 'fill:none;stroke:' + A1 + ';stroke-width:9;opacity:.3') + P(circ(50, 50, 38, f * 7, 2.2, 14), 'fill:none;stroke:' + A1 + ';stroke-width:3.6;stroke-linecap:round') +
      P(circ(50, 50, 38, f * 7, 2.2, 14), 'fill:none;stroke:#fff;stroke-width:1.2;opacity:.9') + P(arc(50, 50, 22, 22, 3.4, 5.2, f, 1.2, 8), 'stroke:' + A2 + ';stroke-width:3;fill:none;stroke-linecap:round') +
      P(lines([[34, 32, 42, 27]], f, 1), 'stroke:#fff;stroke-width:3;fill:none;stroke-linecap:round');
  }

  // The inside of a 100 x 100 drawing: three frames (shown in turn by CSS) with their own gradient and clip.
  function markup(s) {
    const id = 'oa' + (++uid);
    const defs = '<defs><radialGradient id="' + id + 'g" cx="34%" cy="28%" r="80%"><stop offset="0" stop-color="#fff"/><stop offset=".38" style="stop-color:var(--aqua)"/><stop offset="1" style="stop-color:var(--blue)"/></radialGradient>' +
      '<clipPath id="' + id + 'c"><circle cx="50" cy="50" r="40"/></clipPath></defs>';
    let out = defs;
    for (let f = 1; f <= 3; f++) out += '<g class="orb-fr orb-f' + f + '">' + frameBody(s, f, id) + '</g>';
    return out;
  }

  function resolved() {
    if (style !== 'auto') return style;
    return THEME_ORB[document.body.dataset.theme || 'aurora'] || 'water';
  }

  let altG = null, altKey = '';
  function applyMain() {
    const s = resolved();
    const svg = document.querySelector('.pulse-dot svg');
    document.body.classList.toggle('orb-alt', s !== 'water');
    document.body.dataset.orbStyle = s;
    if (!svg) return;
    if (s === 'water') { if (altG) altG.style.display = 'none'; return; }
    if (!altG) {
      altG = document.createElementNS(SVG_NS, 'g');
      altG.setAttribute('id', 'orb-alt-g');
      svg.appendChild(altG);
    }
    altG.style.display = '';
    const key = s + '|' + (document.body.dataset.theme || '');
    if (key !== altKey) {
      altKey = key;
      altG.innerHTML = '<svg x="-4" y="-4" width="56" height="56" viewBox="0 0 100 100" style="overflow:visible">' + markup(s) + '</svg>';
    }
  }

  // The small round avatars of Aether (and the big one on the clean page) take the same drawing.
  function paintDot(node) {
    if (!node) return;
    const s = resolved();
    if (s === 'water') { node.classList.remove('alt'); node.textContent = ''; return; }
    node.classList.add('alt');
    node.innerHTML = '<svg viewBox="0 0 100 100" width="100%" height="100%" style="overflow:visible;display:block">' + markup(s) + '</svg>';
  }
  function paintDots() { document.querySelectorAll('.aether-dot').forEach(paintDot); }

  // A little bounce while Aether writes, using the state the water orb already works out.
  function loop() {
    requestAnimationFrame(loop);
    if (!altG || altG.style.display === 'none' || !window.AetherOrb) return;
    const c = window.AetherOrb.current();
    const t = performance.now();
    const k = c.mode === 'replying' ? 1 + 0.06 * Math.sin(t / 110) : c.mode === 'thinking' || c.mode === 'working' ? 1 + 0.035 * Math.sin(t / 220) : c.mode === 'error' ? 1 + 0.08 * Math.sin(t / 60) : 1;
    const rot = c.mode === 'thinking' || c.mode === 'working' ? Math.sin(t / 400) * 6 : 0;
    const y = Math.sin(t / 800) * c.bob * 0.5;
    altG.setAttribute('transform', 'translate(24 ' + (24 + y).toFixed(2) + ') rotate(' + rot.toFixed(1) + ') scale(' + k.toFixed(3) + ') translate(-24 -24)');
  }
  requestAnimationFrame(loop);

  Object.assign(window.AetherOrb, {
    styles: STYLES,
    setStyle(name) {
      style = name === 'auto' || STYLES.indexOf(name) !== -1 ? name : 'water';
      altKey = '';
      applyMain();
      paintDots();
    },
    styleName() { return style; },
    resolvedStyle: resolved,
    refresh() { altKey = ''; applyMain(); paintDots(); },
    paintDot,
    markup,
  });
})();
