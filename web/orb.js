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
