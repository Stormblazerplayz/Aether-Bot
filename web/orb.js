// The orb: the wave inside the blue dot, drawn every frame so it moves in every state.
// States: rest (slow rolling wave), thinking (faster, bigger, swirling), replying (ripples on each streamed word),
// vibing (beat-driven swells, set by the music level), error (red flash and jolt) and stop (the wave drains flat).
(function () {
  const TAU = Math.PI * 2;
  const BLUE = [77, 141, 255];
  const TARGETS = {
    rest: { amp: 3.4, speed: 1.0, bob: 0.6, glow: 0.10, color: BLUE },
    thinking: { amp: 6.5, speed: 2.8, bob: 1.2, glow: 0.30, color: BLUE },
    replying: { amp: 4.2, speed: 1.9, bob: 0.9, glow: 0.22, color: BLUE },
    vibing: { amp: 4.0, speed: 1.8, bob: 1.5, glow: 0.18, color: BLUE },
    error: { amp: 8.0, speed: 4.0, bob: 2.0, glow: 0.55, color: [240, 90, 90] },
    stop: { amp: 0.4, speed: 0.25, bob: 0.2, glow: 0.05, color: [120, 140, 165] },
  };
  // Three layers at different speeds and wavelengths. The back one is the slowest and the front one runs backwards.
  const LAYERS = [
    { id: 'orb-back', base: 26.5, amp: 1.0, speed: 0.7, k: 0.28, opacity: 0.55 },
    { id: 'orb-mid', base: 24.6, amp: 1.0, speed: 1.0, k: 0.24, opacity: 0.75 },
    { id: 'orb-front', base: 23.0, amp: 0.8, speed: -1.3, k: 0.33, opacity: 0.92 },
  ];
  const RIPPLE_MS = 900;
  const STOP_MS = 1800;
  const ERROR_MS = 1400;
  const EASE = 0.08;

  const cur = { amp: 3.4, speed: 1.0, bob: 0.6, glow: 0.1, color: BLUE.slice() };
  const phase = [0, 0.7, 1.4];
  let level = 0;
  let lastDelta = -1e9;
  let flashKind = null;
  let flashUntil = 0;
  let stopUntil = 0;
  let ripples = [];
  let last = 0;
  let mode = 'rest';
  let els = null;

  function build() {
    const root = document.getElementById('orb-waves');
    if (!root) return null;
    const paths = LAYERS.map((layer) => document.getElementById(layer.id));
    const ripple = [0, 1, 2].map(() => {
      const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      c.setAttribute('cx', '24');
      c.setAttribute('cy', '24');
      c.setAttribute('r', '16');
      c.setAttribute('class', 'orb-ripple');
      c.setAttribute('opacity', '0');
      // Outside the clip, so a ripple can spread past the edge of the water.
      root.parentNode.parentNode.insertBefore(c, root.parentNode.nextSibling);
      return c;
    });
    paths.forEach((p) => p.setAttribute('fill', 'url(#pulse-fill)'));
    return { root, paths, ripple, shine: document.querySelector('.pulse-shine'), dot: document.querySelector('.pulse-dot') };
  }

  function wavePath(layer, t) {
    const ph = phase[LAYERS.indexOf(layer)];
    const amp = cur.amp * layer.amp;
    const parts = [];
    for (let x = -36; x <= 84; x += 4) {
      const y = layer.base + (amp * (Math.sin(layer.k * x + ph) + 0.5 * Math.sin(layer.k * 1.9 * x - ph * 1.4))) / 1.5;
      parts.push((x === -36 ? 'M' : 'L') + x + ' ' + y.toFixed(2));
    }
    return parts.join(' ') + ' V50 H-36 Z';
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
    const t = { amp: base.amp, speed: base.speed, bob: base.bob, glow: base.glow, color: base.color };
    if (name === 'vibing') {
      t.amp = 4 + 12 * level;
      t.bob = 1.5 + 3 * level;
      t.glow = 0.18 + 0.5 * level;
      t.speed = 1.8 + 1.2 * level;
    } else if (name === 'replying') {
      const pulse = Math.max(0, 1 - (now - lastDelta) / 350);
      t.amp = 4.2 + 3.2 * pulse;
      t.glow = 0.22 + 0.2 * pulse;
    } else if (name === 'thinking') {
      const swell = 0.5 + 0.5 * Math.sin((now / 1600) * TAU);
      t.glow = 0.18 + 0.22 * swell;
    } else if (name === 'error') {
      const age = Math.min(1, (now - (flashUntil - ERROR_MS)) / ERROR_MS);
      t.amp = 2 + 7 * (1 - age);
    }
    return t;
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
    cur.speed += (want.speed - cur.speed) * EASE;
    cur.bob += (want.bob - cur.bob) * EASE;
    cur.glow += (want.glow - cur.glow) * EASE;
    for (let i = 0; i < 3; i += 1) cur.color[i] += (want.color[i] - cur.color[i]) * EASE;

    LAYERS.forEach((layer, i) => {
      phase[i] += cur.speed * layer.speed * dt * TAU * 0.25;
      els.paths[i].setAttribute('d', wavePath(layer, now));
      els.paths[i].setAttribute('fill-opacity', String(layer.opacity));
    });
    const bobY = Math.sin(now / 900) * cur.bob;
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
      const now = performance.now();
      flashKind = kind;
      flashUntil = now + ERROR_MS;
    },
    stop() {
      stopUntil = performance.now() + STOP_MS;
    },
    setLevel(value) {
      level = Math.min(1, Math.max(0, Number(value) || 0));
    },
    current() {
      return { mode, amp: cur.amp, speed: cur.speed, glow: cur.glow, bob: cur.bob };
    },
  };
  requestAnimationFrame(frame);
})();
