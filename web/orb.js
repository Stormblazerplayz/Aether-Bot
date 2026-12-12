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
    return { root, paths, ripple, splash, shine: document.querySelector('.pulse-shine'), dot: document.querySelector('.pulse-dot') };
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

  function chooseMode(now, busy, vibing) {
    if (flashKind && now < flashUntil) return flashKind;
    if (now < stopUntil) return 'stop';
    if (busy) return now - lastDelta < 1200 ? 'replying' : 'thinking';
    if (vibing) return 'vibing';
    return 'rest';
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
    mode = chooseMode(now, body.contains('thinking'), body.contains('vibing'));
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
    drawSplashes(now, els);

    const bobY = Math.sin(now / 800) * cur.bob;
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
    current() {
      return { mode, amp: cur.amp, tilt: cur.tilt, speed: cur.speed, glow: cur.glow, bob: cur.bob, splashes: splashes.length };
    },
  };
  requestAnimationFrame(frame);
})();
