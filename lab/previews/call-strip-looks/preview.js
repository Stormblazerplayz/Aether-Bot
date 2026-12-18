/* Three new looks for the call strip. Each look draws the little planet on the left and the voice wave in the middle.
 *   Pencil planet: drawn with a pencil: wobbly outline, hatching, ring strokes that "boil" like a hand-drawn cartoon.
 *   Forge planet:  a real 3D planet made with Forge 3D's three.js, spinning, ring tilted, glowing when Aether talks.
 *   Marker doodle: a marker scribble for the wave, a bold doodle planet with stars that pop while Aether talks.
 * Every look gets: speaking (true/false) and level (0..1, how loud Aether is). */
const { el } = Lab;
const root = Lab.stage;
root.classList.add('csl');

// ---- shared bits -------------------------------------------------------------------------------------------------
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, parent) {
  const n = document.createElementNS(SVG, tag);
  for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}
// A circle drawn by hand: radius drifts a little as it goes round, and the pen overshoots where it closes.
function wobblyCircle(cx, cy, r, jitter, rand, turns) {
  const steps = 28, start = rand() * Math.PI * 2, over = turns || 1.04;
  let d = '';
  for (let i = 0; i <= steps * over; i++) {
    const a = start + (i / steps) * Math.PI * 2;
    const rr = r + (rand() - 0.5) * jitter * 2;
    const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
    d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1) + ' ';
  }
  return d;
}
function smooth(points) {  // points -> a soft curve (Catmull-Rom as cubic Beziers)
  let d = 'M' + points[0][0].toFixed(1) + ' ' + points[0][1].toFixed(1);
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ' C' + c1.map((v) => v.toFixed(1)).join(' ') + ' ' + c2.map((v) => v.toFixed(1)).join(' ') + ' ' + p2.map((v) => v.toFixed(1)).join(' ');
  }
  return d;
}

// ---- look 1: pencil planet ---------------------------------------------------------------------------------------
function pencilLook() {
  const planet = svg('svg', { viewBox: '0 0 46 46' });
  const ink = '#d9fff6', blue = '#7fb2ff';
  const body = svg('path', { fill: 'rgba(43, 183, 201, 0.18)', stroke: 'none' }, planet);
  const out1 = svg('path', { fill: 'none', stroke: ink, 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, planet);
  const out2 = svg('path', { fill: 'none', stroke: blue, 'stroke-width': 1, 'stroke-linecap': 'round', opacity: 0.8 }, planet);
  const hatch = svg('path', { fill: 'none', stroke: '#5df0d1', 'stroke-width': 1, 'stroke-linecap': 'round', opacity: 0.85 }, planet);
  const ring = svg('path', { fill: 'none', stroke: ink, 'stroke-width': 1.5, 'stroke-linecap': 'round' }, planet);
  const ringBack = svg('path', { fill: 'none', stroke: ink, 'stroke-width': 1.1, 'stroke-linecap': 'round', opacity: 0.45 }, planet);
  const waveSvg = svg('svg', { viewBox: '0 0 300 44', preserveAspectRatio: 'none' });
  const wave1 = svg('path', { fill: 'none', stroke: '#7cf5a0', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }, waveSvg);
  const wave2 = svg('path', { fill: 'none', stroke: '#39e5c4', 'stroke-width': 1.3, 'stroke-linecap': 'round', opacity: 0.7, 'vector-effect': 'non-scaling-stroke' }, waveSvg);
  let last = -1, rand = rng(7);
  return {
    planet, wave: waveSvg,
    update(t, speaking, level) {
      const frame = Math.floor(t * 9);  // the drawing is redrawn about 9 times a second, so the lines "boil" like a cartoon
      if (frame === last) return;
      last = frame;
      rand = rng(1000 + (frame % 5) * 31);
      const breathe = speaking ? 1 + level * 0.08 : 1;
      body.setAttribute('d', wobblyCircle(23, 23, 14 * breathe, 0.5, rand, 1) + 'Z');
      out1.setAttribute('d', wobblyCircle(23, 23, 14 * breathe, 0.7, rand));
      out2.setAttribute('d', wobblyCircle(23, 23, 14.8 * breathe, 0.9, rand, 0.7));
      let h = '';
      for (let i = 0; i < 6; i++) {  // pencil hatching on the shaded side
        const y = 20 + i * 3.2 + (rand() - 0.5), x1 = 14 + i * 1.6, x2 = x1 + 8 - i * 0.7;
        h += 'M' + x1.toFixed(1) + ' ' + (y + 3).toFixed(1) + ' L' + x2.toFixed(1) + ' ' + (y - 1).toFixed(1) + ' ';
      }
      hatch.setAttribute('d', h);
      const tilt = -0.35, rx = 21, ry = 5.6;
      const ringPts = (a0, a1) => { const pts = []; for (let i = 0; i <= 14; i++) { const a = a0 + (a1 - a0) * (i / 14); const x = Math.cos(a) * rx, y = Math.sin(a) * ry; pts.push([23 + x * Math.cos(tilt) - y * Math.sin(tilt) + (rand() - 0.5) * 0.7, 23 + x * Math.sin(tilt) + y * Math.cos(tilt) + (rand() - 0.5) * 0.7]); } return pts; };
      ring.setAttribute('d', smooth(ringPts(0.15, Math.PI - 0.15)));
      ringBack.setAttribute('d', smooth(ringPts(Math.PI + 0.25, Math.PI * 2 - 0.1)));
      // the voice: a pencil line, wiggling harder the louder Aether is
      const pts1 = [], pts2 = [];
      for (let i = 0; i <= 40; i++) {
        const x = (i / 40) * 300;
        const env = Math.sin((i / 40) * Math.PI);
        const amp = speaking ? (3 + level * 17) * env : 1.2 * env;
        const ph = t * (speaking ? 7 : 1.5);
        pts1.push([x, 22 + Math.sin(i * 0.55 + ph) * amp + (rand() - 0.5) * (speaking ? 3 : 0.6)]);
        pts2.push([x, 22 + Math.sin(i * 0.4 + ph * 1.3 + 1.7) * amp * 0.65 + (rand() - 0.5) * 2]);
      }
      wave1.setAttribute('d', smooth(pts1));
      wave2.setAttribute('d', smooth(pts2));
    },
    destroy() {},
  };
}

// ---- look 2: Forge planet (real 3D) ------------------------------------------------------------------------------
function forgeLook() {
  const holder = el('div');
  const canvas = el('canvas');
  canvas.width = 120; canvas.height = 120;
  holder.appendChild(canvas);
  const wave = el('canvas');
  wave.width = 600; wave.height = 88;
  const wctx = wave.getContext('2d');
  let ready = null, three = null, T = null, glow = 0, spin = 0, disposed = false;
  Lab.three().then((THREE) => {
    if (disposed) return;
    T = THREE;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(120, 120, false);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camera.position.set(0, 0.25, 5.3);
    scene.add(new THREE.AmbientLight(0x4a7a90, 1.3));
    const sun = new THREE.DirectionalLight(0xdffff6, 2.6); sun.position.set(-3, 3, 4); scene.add(sun);
    const rim = new THREE.DirectionalLight(0x4d8dff, 2.2); rim.position.set(4, -1, -3); scene.add(rim);
    // bands painted onto a small texture, so the planet is not one flat colour
    const tex = el('canvas'); tex.width = 256; tex.height = 128;
    const g = tex.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, '#d7fff6'); grad.addColorStop(0.3, '#5df0d1'); grad.addColorStop(0.62, '#2bb7c9'); grad.addColorStop(1, '#2a6fd6');
    g.fillStyle = grad; g.fillRect(0, 0, 256, 128);
    const r = rng(11);
    for (let i = 0; i < 16; i++) { g.fillStyle = 'rgba(255,255,255,' + (0.05 + r() * 0.09) + ')'; g.fillRect(0, r() * 128, 256, 2 + r() * 8); }
    for (let i = 0; i < 9; i++) { g.fillStyle = 'rgba(10,40,70,' + (0.06 + r() * 0.1) + ')'; g.beginPath(); g.ellipse(r() * 256, r() * 128, 8 + r() * 24, 3 + r() * 8, 0, 0, 7); g.fill(); }
    const map = new THREE.CanvasTexture(tex);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 28), new THREE.MeshStandardMaterial({ map, roughness: 0.55, metalness: 0.05, emissive: 0x39e5c4, emissiveIntensity: 0 }));
    const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.07, 14, 80), new THREE.MeshStandardMaterial({ color: 0xbffcf0, roughness: 0.35, emissive: 0x39e5c4, emissiveIntensity: 0.1 }));
    ringMesh.rotation.set(1.25, 0.25, -0.35);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(2.05, 0.035, 10, 80), new THREE.MeshStandardMaterial({ color: 0x7fb2ff, roughness: 0.4, transparent: true, opacity: 0.7 }));
    ring2.rotation.copy(ringMesh.rotation);
    const moon = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }));
    const system = new THREE.Group();
    system.add(ball, ringMesh, ring2, moon);
    scene.add(system);
    ready = { renderer, scene, camera, ball, ringMesh, ring2, moon, system };
  }).catch((err) => { throw err; });

  return {
    planet: holder, wave,
    update(t, speaking, level) {
      glow += ((speaking ? 0.35 + level * 0.9 : 0) - glow) * 0.18;
      const w = wave.width, h = wave.height;
      wctx.clearRect(0, 0, w, h);
      const bars = 46;
      for (let i = 0; i < bars; i++) {  // rounded bars, taller in the middle, rippling outward from it
        const x = (i + 0.5) / bars, env = Math.sin(x * Math.PI);
        const bump = speaking ? (0.25 + 0.75 * Math.abs(Math.sin(t * 6 + i * 0.5) * Math.cos(t * 3.1 + i * 0.23))) * (0.4 + level) : 0.07;
        const bh = Math.max(5, bump * env * h * 0.9);
        const grd = wctx.createLinearGradient(0, h / 2 - bh / 2, 0, h / 2 + bh / 2);
        grd.addColorStop(0, '#7cf5a0'); grd.addColorStop(1, '#39e5c4');
        wctx.fillStyle = grd; wctx.globalAlpha = speaking ? 1 : 0.5;
        const bw = (w / bars) * 0.55, bx = x * w - bw / 2;
        wctx.beginPath(); wctx.roundRect(bx, h / 2 - bh / 2, bw, bh, bw / 2); wctx.fill();
      }
      wctx.globalAlpha = 1;
      if (!ready) return;
      spin = t;
      const s = 1 + glow * 0.1;
      ready.ball.rotation.y = t * (speaking ? 0.9 : 0.35);
      ready.system.scale.setScalar(s);
      ready.system.rotation.z = Math.sin(t * 0.6) * 0.06;
      ready.ball.material.emissiveIntensity = glow * 0.8;
      ready.ringMesh.material.emissiveIntensity = 0.1 + glow * 1.2;
      ready.moon.position.set(Math.cos(t * 1.4) * 2.35, Math.sin(t * 1.4) * 0.5, Math.sin(t * 1.4) * 2.35);
      ready.renderer.render(ready.scene, ready.camera);
    },
    destroy() { disposed = true; if (ready) ready.renderer.dispose(); },
  };
}

// ---- look 3: marker doodle ---------------------------------------------------------------------------------------
function markerLook() {
  const planet = el('canvas'); planet.width = 138; planet.height = 138;
  const wave = el('canvas'); wave.width = 600; wave.height = 88;
  const pc = planet.getContext('2d'), wc = wave.getContext('2d');
  const stars = [];
  let lastStar = 0;
  function marker(ctx, path, color, width) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = width + 2; ctx.stroke(path);  // a darker edge, like marker ink pooling
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(path);
  }
  return {
    planet, wave,
    update(t, speaking, level) {
      const rand = rng(40 + Math.floor(t * 6) % 4);
      pc.clearRect(0, 0, 138, 138);
      // spawn little stars while talking
      if (speaking && t - lastStar > 0.18 - level * 0.1) { lastStar = t; const a = Math.random() * Math.PI * 2; stars.push({ x: 69 + Math.cos(a) * 44, y: 69 + Math.sin(a) * 44, a, born: t, hue: Math.random() < 0.5 ? '#ffcf70' : '#7cf5a0' }); }
      for (let i = stars.length - 1; i >= 0; i--) if (t - stars[i].born > 0.9) stars.splice(i, 1);
      const bob = Math.sin(t * (speaking ? 7 : 2)) * (speaking ? 2 + level * 3 : 1);
      pc.save(); pc.translate(69, 69 + bob);
      const R = 31 * (1 + (speaking ? level * 0.1 : 0));
      // a bold doodle ball: fill, then a slightly-off outline on top of it, then a highlight and a smile-curve band
      const grad = pc.createRadialGradient(-9, -10, 3, 0, 0, R);
      grad.addColorStop(0, '#d7fff6'); grad.addColorStop(0.45, '#5df0d1'); grad.addColorStop(1, '#2a6fd6');
      pc.fillStyle = grad;
      const wob = new Path2D(); for (let i = 0; i <= 30; i++) { const a = (i / 30) * Math.PI * 2; const rr = R + (rand() - 0.5) * 2.2; const x = Math.cos(a) * rr, y = Math.sin(a) * rr; i ? wob.lineTo(x, y) : wob.moveTo(x, y); }
      wob.closePath(); pc.fill(wob);
      marker(pc, wob, '#06222e', 3.6);
      const band = new Path2D(); band.moveTo(-R * 0.9, 4); band.quadraticCurveTo(0, 14 + (rand() - 0.5) * 3, R * 0.9, 2);
      marker(pc, band, 'rgba(8, 44, 74, 0.7)', 3);
      const shine = new Path2D(); shine.moveTo(-R * 0.55, -R * 0.35); shine.quadraticCurveTo(-R * 0.4, -R * 0.62, -R * 0.1, -R * 0.68);
      marker(pc, shine, '#ffffff', 3);
      // ring in front, scribbled
      const ringp = new Path2D(); for (let i = 0; i <= 26; i++) { const a = 0.1 + (i / 26) * (Math.PI - 0.2); const x = Math.cos(a) * R * 1.4, y = Math.sin(a) * R * 0.34; const ax = x * Math.cos(-0.3) - y * Math.sin(-0.3), ay = x * Math.sin(-0.3) + y * Math.cos(-0.3); i ? ringp.lineTo(ax + (rand() - 0.5), ay + (rand() - 0.5)) : ringp.moveTo(ax, ay); }
      marker(pc, ringp, '#ffcf70', 3.4);
      pc.restore();
      for (const s of stars) {
        const k = (t - s.born) / 0.9, d = 1 + k * 0.5;
        pc.save(); pc.translate(69 + (s.x - 69) * d, 69 + (s.y - 69) * d); pc.rotate(k * 2 + s.a); pc.globalAlpha = 1 - k;
        const sp = new Path2D(); for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 2; sp.moveTo(0, 0); sp.lineTo(Math.cos(a) * 9 * (1 - k * 0.4), Math.sin(a) * 9 * (1 - k * 0.4)); }
        pc.lineCap = 'round'; pc.strokeStyle = s.hue; pc.lineWidth = 2.4; pc.stroke(sp); pc.restore();
      }
      // the voice: one thick marker scribble across the strip, with a second thinner one drawn over it
      const w = 600, h = 88;
      wc.clearRect(0, 0, w, h);
      for (let pass = 0; pass < 2; pass++) {
        const path = new Path2D();
        for (let i = 0; i <= 90; i++) {
          const x = (i / 90) * w, env = Math.sin((i / 90) * Math.PI);
          const amp = speaking ? (6 + level * 34) * env : 2.5 * env;
          const y = h / 2 + Math.sin(i * (pass ? 0.33 : 0.52) + t * (speaking ? 9 : 2) + pass * 2) * amp * (pass ? 0.6 : 1) + (rand() - 0.5) * (speaking ? 3 : 0.8);
          i ? path.lineTo(x, y) : path.moveTo(x, y);
        }
        marker(wc, path, pass ? '#ffcf70' : '#7cf5a0', pass ? 3 : 6);
      }
    },
    destroy() {},
  };
}

const LOOKS = [
  { id: 'pencil', name: 'Pencil planet', make: pencilLook, text: 'Drawn in pencil. The lines are redrawn about 9 times a second so they shake like a cartoon, and the voice is a pencil line that wiggles harder when Aether is loud.' },
  { id: 'forge', name: 'Forge planet', make: forgeLook, text: 'A real 3D planet made with Forge 3D\'s three.js: painted bands, a tilted ring, a moon that orbits. It spins faster and glows when Aether talks, and the voice is soft round bars.' },
  { id: 'marker', name: 'Marker doodle', make: markerLook, text: 'A bold marker doodle. Little stars pop off the planet while Aether talks, and the voice is a thick marker scribble with a yellow one drawn over it.' },
];

// ---- the page: a mock of the real strip, in two widths --------------------------------------------------------------
root.appendChild(el('h2', '', 'Call strip looks'));
root.appendChild(el('p', 'note', 'Pick a look, then press Talk to hear and see Aether speaking. Everything here is drawn by code you can change: save the file and this page reloads by itself.'));
const tabs = el('div', 'row tabs');
const controls = el('div', 'row');
const talkBtn = el('button', 'pill', 'Talk'); talkBtn.type = 'button';
const autoBtn = el('button', 'pill on', 'Auto talk: on'); autoBtn.type = 'button';
const callBtn = el('button', 'pill', 'Play call sounds'); callBtn.type = 'button';
controls.append(talkBtn, autoBtn, callBtn);
const wide = el('div', 'frame'); wide.appendChild(el('small', '', 'Full width (the strip in the header)'));
const small = el('div', 'frame'); small.appendChild(el('small', '', 'Narrow window'));
const legend = el('p', 'legend');
root.append(tabs, controls, wide, small, legend);

const state = { look: LOOKS[0].id, speaking: false, auto: true, level: 0, timer: 0, instances: [] };
const tabBtns = LOOKS.map((l) => { const b = el('button', 'pill', l.name); b.type = 'button'; b.addEventListener('click', () => pick(l.id)); tabs.appendChild(b); return b; });

function strip(holder, narrow, inst) {
  const s = el('div', 'strip' + (narrow ? ' narrow' : ''));
  const slot = el('span', 'slot'); slot.appendChild(inst.planet);
  const words = el('span', 'words'); const sub = el('span', '', '0:12 · talk over me');
  words.append(el('strong', '', 'Voice call'), sub);
  const box = el('span', 'wavebox'); box.appendChild(inst.wave);
  const end = el('button', 'end', 'End call'); end.type = 'button';
  if (narrow) words.style.display = 'none';
  s.append(slot, words, box, end);
  holder.appendChild(s);
  return s;
}

function pick(id) {
  state.look = id;
  state.instances.forEach((i) => { i.destroy(); });
  state.instances = [];
  wide.querySelector('.strip')?.remove();
  small.querySelector('.strip')?.remove();
  const look = LOOKS.find((l) => l.id === id);
  const a = look.make(), b = look.make();
  strip(wide, false, a); strip(small, true, b);
  state.instances = [a, b];
  tabBtns.forEach((btn, i) => btn.classList.toggle('on', LOOKS[i].id === id));
  legend.textContent = look.text;
}

function setSpeaking(on) {
  state.speaking = on;
  talkBtn.textContent = on ? 'Stop talking' : 'Talk';
  talkBtn.classList.toggle('on', on);
}
talkBtn.addEventListener('click', () => { state.auto = false; autoBtn.textContent = 'Auto talk: off'; autoBtn.classList.remove('on'); setSpeaking(!state.speaking); });
autoBtn.addEventListener('click', () => { state.auto = !state.auto; autoBtn.textContent = 'Auto talk: ' + (state.auto ? 'on' : 'off'); autoBtn.classList.toggle('on', state.auto); });
callBtn.addEventListener('click', () => { Lab.sound('callStart'); setTimeout(() => Lab.sound('callEnd'), 1400); });

let raf = 0;
function frame(ms) {
  const t = ms / 1000;
  if (state.auto) setSpeaking(Math.sin(t * 0.9) > -0.2 && Math.sin(t * 0.37 + 1) > -0.7);  // talks in bursts, with pauses between
  // loudness moves like speech: quick syllables inside a slower phrase
  const target = state.speaking ? 0.35 + 0.65 * Math.abs(Math.sin(t * 5.3) * Math.cos(t * 1.9)) : 0;
  state.level += (target - state.level) * 0.25;
  for (const i of state.instances) i.update(t, state.speaking, state.level);
  raf = requestAnimationFrame(frame);
}
pick(LOOKS[0].id);
raf = requestAnimationFrame(frame);
window.addEventListener('pagehide', () => { cancelAnimationFrame(raf); state.instances.forEach((i) => i.destroy()); });
window.__csl = { pick, setSpeaking, state, LOOKS };  // a handle for the automatic checks
