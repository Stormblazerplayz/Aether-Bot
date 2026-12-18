// chest_solids.js: Forge3D's treasure chest, built by code from kit.js (pure maths, so the tests run it in Node; chest.js turns it into meshes for the app).
//
// A planked oak body on a base trim, an arched lid made of nine staves with end plates, three iron bands that run up the front, over the lid and down the back,
// iron corner brackets, hoops round the lid ends, a lock plate with a keyhole, a hasp and ring, two hinges, and gold rivets. With `open` the lid swings up on its
// hinges and the inside shows: red velvet lining and a heap of coins, gold bars, gems and pearls.
// Units are metres, X across, Y up, +Z toward the viewer (the lock faces +Z). About 60 parts closed, about 70 open.
//
//   chestSolids({ open: 0 })     -> { parts: [{ name, solid, kind, color, ... }], dims }   kind is 'wood' | 'iron' | 'gold' | 'coin' | 'gem' | 'velvet' | 'plain'
import * as K from './kit.js';

export const CHEST = { W: 1.20, D: 0.64, T: 0.036, PLINTH: 0.06, BODY_TOP: 0.54, LID_B: 0.27, LID_T: 0.034 };

export function chestSolids({ open = 0, seed = 7 } = {}) {
  const R = K.rng(seed);
  const { W, D, T, PLINTH, BODY_TOP, LID_B, LID_T } = CHEST;
  const LID_A = D / 2 + 0.016, LID_W = W + 0.03, BODY_H = BODY_TOP - PLINTH, FLOOR_TOP = PLINTH + 0.03;
  const HINGE = [0, BODY_TOP, -D / 2 - 0.012];
  const parts = [];
  const hex = rgb => '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  const jitter = (rgb, j) => hex(rgb.map(v => v * (1 + (R() - 0.5) * 2 * j)));
  const WOOD = [118, 76, 44], IRON = [46, 46, 52], GOLD = [214, 168, 52];
  const lid = s => (open ? K.about(s, 'x', -open, HINGE) : s);        // anything that belongs to the lid swings with it
  const add = (name, solid, kind, color, extra = {}) => { parts.push({ name, solid, kind, color, ...extra }); return solid; };
  const wood = (name, solid, long, j = 0.07) => add(name, K.grainUV(solid, long), 'wood', jitter(WOOD, j));

  // ---------------------------------------------------------------------------------------------------------------------------- base trim and body
  wood('woodPlinth', K.xf(K.roundBox(W + 0.05, PLINTH, D + 0.05, 0.012), { loc: [0, PLINTH / 2, 0] }), 'x', 0.04);
  const PH = BODY_H / 4;
  for (let i = 0; i < 4; i++) {
    const y = PLINTH + PH * (i + 0.5);
    for (const [tag, sz] of [['Front', 1], ['Back', -1]]) {
      wood(`woodWall${tag}${i}`, K.xf(K.roundBox(W, PH - 0.005, T, 0.007), { loc: [0, y + (R() - 0.5) * 0.0015, sz * (D / 2 - T / 2)] }), 'x');
    }
    for (const [tag, sx] of [['Left', -1], ['Right', 1]]) {
      wood(`woodWall${tag}${i}`, K.xf(K.roundBox(T, PH - 0.005, D - 2 * T - 0.004, 0.007), { loc: [sx * (W / 2 - T / 2), y, 0] }), 'z');
    }
  }
  wood('woodFloor', K.xf(K.roundBox(W - 2 * T, 0.03, D - 2 * T, 0.004), { loc: [0, PLINTH + 0.015, 0] }), 'x', 0.05);

  // ---------------------------------------------------------------------------------------------------------------------------- the arched lid
  const ep = (t, a = LID_A, b = LID_B) => ({ y: BODY_TOP + b * Math.sin(t * K.D2R), z: a * Math.cos(t * K.D2R) });     // outer arch point at angle t (0 front, 90 top, 180 back)
  const nrm = t => { const nz = Math.cos(t * K.D2R) / LID_A, ny = Math.sin(t * K.D2R) / LID_B, l = Math.hypot(nz, ny); return { y: ny / l, z: nz / l }; };
  const NST = 9;
  for (let i = 0; i < NST; i++) {
    const t0 = (180 * i) / NST, t1 = (180 * (i + 1)) / NST, tm = (t0 + t1) / 2;
    const p0 = ep(t0), p1 = ep(t1), n = nrm(tm), pm = ep(tm);
    const chord = Math.hypot(p1.y - p0.y, p1.z - p0.z);
    const stave = K.roundBox(LID_W - 0.068, LID_T, chord - 0.005, 0.0065);
    K.xf(stave, { rot: [Math.atan2(n.z, n.y) / K.D2R, 0, 0], loc: [0, pm.y - n.y * LID_T / 2, pm.z - n.z * LID_T / 2] });
    lid(stave);
    wood(`woodLidStave${i}`, stave, 'x', 0.06);
  }
  // end plates: the half-ellipse cut into planks (crisp, horizontal grain), one at each end
  const LEV = [0, 0.20, 0.42, 0.64, 0.83, 1.0].map(f => f * LID_B);
  for (const [tag, sx] of [['R', 1], ['L', -1]]) {
    for (let k = 0; k < LEV.length - 1; k++) {
      const y0 = LEV[k] + 0.0015, y1 = LEV[k + 1] - 0.0015;
      const ex = y => LID_A * Math.sqrt(Math.max(0, 1 - (y / LID_B) * (y / LID_B)));
      const w0 = Math.max(ex(y0) - 0.001, 0.004), w1 = Math.max(ex(y1) - 0.001, 0.004);
      const poly = [[-w0, BODY_TOP + y0], [w0, BODY_TOP + y0], [w1, BODY_TOP + y1], [-w1, BODY_TOP + y1]];
      const x0 = sx > 0 ? LID_W / 2 - 0.034 : -LID_W / 2, x1 = sx > 0 ? LID_W / 2 : -LID_W / 2 + 0.034;
      wood(`woodLidEnd${tag}${k}`, lid(K.prism(poly, x0, x1, 'zy')), 'z', 0.05);
    }
  }
  // the lining of the lid (red velvet, seen when the lid is open)
  {
    const hw = (LID_W - 0.08) / 2;
    const s = K.sweep([[-hw, 0], [hw, 0], [hw, 0.004], [-hw, 0.004]], K.ellipsePath(0, BODY_TOP, 0, LID_A - LID_T - 0.005, LID_B - LID_T - 0.005, 1, 179, 30), { up: [1, 0, 0], smooth: true });
    add('velvetLidLining', lid(s), 'velvet', '#7d1424', { doubleSide: true });
  }

  // ---------------------------------------------------------------------------------------------------------------------------- iron bands, rivets, brackets
  const BANDX = [-0.40, 0, 0.40];
  const prof = K.stripProfile(0.085, 0.013, 0.004);
  const rivetsBody = [], rivetsLid = [];
  const dome = (r, pos, n) => K.aimY(K.dome(r, 16, 5), n, pos);
  // along an arch: points spaced s apart (by arc length) with their outward normals
  const archDots = (x, off, spacing, t0 = 4, t1 = 176) => {
    const dots = [], pts = [];
    for (let i = 0; i <= 400; i++) { const t = t0 + (t1 - t0) * (i / 400); const p = ep(t); pts.push({ t, y: p.y, z: p.z }); }
    let acc = 0, next = spacing / 2;
    for (let i = 1; i < pts.length; i++) {
      acc += Math.hypot(pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
      if (acc >= next) { const n = nrm(pts[i].t); dots.push({ p: [x, pts[i].y + n.y * off, pts[i].z + n.z * off], n: [0, n.y, n.z] }); next += spacing; }
    }
    return dots;
  };
  BANDX.forEach((x, i) => {
    // over the lid, from the front lip to the back lip
    lid(add(`ironLidBand${i}`, K.sweep(prof, K.ellipsePath(x, BODY_TOP, 0, LID_A + 0.0005, LID_B + 0.0005, 0, 180, 48), { up: [1, 0, 0], along: true }), 'iron', jitter(IRON, 0.08)));
    for (const d of archDots(x, 0.0135, 0.082, 5, 175)) rivetsLid.push(dome(0.0115, d.p, d.n));
    // up the front and down the back of the body
    const front = [], back = [];
    for (let k = 0; k <= 6; k++) { const y = PLINTH + ((BODY_TOP - PLINTH) * k) / 6; front.push([x, y, D / 2 + 0.0003]); back.push([x, BODY_TOP - ((BODY_TOP - PLINTH) * k) / 6, -D / 2 - 0.0003]); }
    add(`ironFrontBand${i}`, K.sweep(prof, front, { up: [1, 0, 0] }), 'iron', jitter(IRON, 0.08));
    add(`ironBackBand${i}`, K.sweep(prof, back, { up: [1, 0, 0] }), 'iron', jitter(IRON, 0.08));
    for (let k = 0; k < 6; k++) {
      const y = PLINTH + 0.045 + k * 0.077;
      rivetsBody.push(dome(0.0115, [x, y, D / 2 + 0.0133], [0, 0, 1]));
      rivetsBody.push(dome(0.0115, [x, y, -D / 2 - 0.0133], [0, 0, -1]));
    }
  });
  // corner brackets: an L of two plates down each vertical corner
  for (const [tag, sx, sz] of [['FR', 1, 1], ['FL', -1, 1], ['BR', 1, -1], ['BL', -1, -1]]) {
    const bw = 0.078, bt = 0.013, bh = BODY_H;
    const frontPlate = K.xf(K.roundBox(bw + bt, bh, bt, 0.003), { loc: [sx * (W / 2 - bw / 2 + bt / 2), PLINTH + bh / 2, sz * (D / 2 + bt / 2)] });
    const sidePlate = K.xf(K.roundBox(bt, bh, bw - bt, 0.003), { loc: [sx * (W / 2 + bt / 2), PLINTH + bh / 2, sz * (D / 2 - (bw - bt) / 2)] });
    add(`ironCorner${tag}`, K.merge([frontPlate, sidePlate]), 'iron', jitter(IRON, 0.06));
    for (let k = 0; k < 5; k++) {
      const y = PLINTH + 0.05 + k * 0.095;
      rivetsBody.push(dome(0.0105, [sx * (W / 2 - 0.022), y, sz * (D / 2 + bt)], [0, 0, sz]));
      rivetsBody.push(dome(0.0105, [sx * (W / 2 + bt), y, sz * (D / 2 - 0.03)], [sx, 0, 0]));
    }
  }
  // hoops round the lid ends (flat bands that follow the half-ellipse edge)
  for (const [tag, sx] of [['R', 1], ['L', -1]]) {
    const hp = K.stripProfile(0.05, 0.012, 0.003).map(([a, b]) => (sx > 0 ? [b, a] : [-b, a]));      // thickness across X (outward), width along the arch's normal
    const path = K.ellipsePath(sx * (LID_W / 2), BODY_TOP, 0, LID_A - 0.028, LID_B - 0.028, 0, 180, 40);
    add(`ironLidHoop${tag}`, lid(K.sweep(hp, path, { up: [1, 0, 0], along: true })), 'iron', jitter(IRON, 0.06));
  }

  // ---------------------------------------------------------------------------------------------------------------------------- lock, hasp, ring, hinges
  const lockY = BODY_TOP - 0.108;
  add('goldLockPlate', K.xf(K.roundBox(0.125, 0.16, 0.022, 0.005), { loc: [0, lockY, D / 2 + 0.011] }), 'gold', hex(GOLD));
  for (const [dx, dy] of [[-0.047, 0.062], [0.047, 0.062], [-0.047, -0.062], [0.047, -0.062]]) rivetsBody.push(dome(0.0095, [dx, lockY + dy, D / 2 + 0.022], [0, 0, 1]));
  {
    const kh = K.merge([K.xf(K.cylinder(0.0125, 0.01, 18, { axis: 'z' }), { loc: [0, lockY + 0.012, D / 2 + 0.0225] }), K.xf(K.box(0.009, 0.03, 0.01), { loc: [0, lockY - 0.009, D / 2 + 0.0225] })]);
    add('ironKeyhole', kh, 'iron', '#0e0e10');
  }
  {
    // the hasp: down the lid arch from 26 degrees to the lip, then straight down over the lock plate
    // (it rides on top of the iron band over the lid, then eases in to rest on the lock plate: plate front is at LID_A + 0.006)
    const arc = K.ellipsePath(0, BODY_TOP, 0, LID_A, LID_B, 26, 0, 20, 0.0148);
    const drop = [[0, BODY_TOP - 0.014, LID_A + 0.0120], [0, BODY_TOP - 0.034, LID_A + 0.0078]];
    for (let k = 1; k <= 4; k++) drop.push([0, BODY_TOP - 0.034 - (0.084 * k) / 4, LID_A + 0.0070]);
    add('goldHasp', lid(K.sweep(K.stripProfile(0.078, 0.009, 0.003), [...arc, ...drop], { up: [1, 0, 0], along: true })), 'gold', hex(GOLD));
    const tip = K.xf(K.roundBox(0.078, 0.022, 0.0125, 0.005), { loc: [0, BODY_TOP - 0.129, LID_A + 0.0070 + 0.0045] });
    add('goldHaspTip', lid(tip), 'gold', hex(GOLD));
    add('goldRing', lid(K.xf(K.torus(0.021, 0.0042, 36, 12), { rot: [90, 0, 0], loc: [0, BODY_TOP - 0.158, LID_A + 0.0125] })), 'gold', hex(GOLD));
  }
  {
    const hx = [-0.36, 0.36];
    add('ironHingeBarrels', K.merge(hx.map(x => K.xf(K.cylinder(0.0175, 0.15, 20, { axis: 'x' }), { loc: [x, HINGE[1] + 0.003, HINGE[2]] }))), 'iron', jitter(IRON, 0.05));
    const body = hx.map(x => K.sweep(K.stripProfile(0.115, 0.011, 0.003), [[x, BODY_TOP - 0.13, -D / 2 - 0.0003], [x, BODY_TOP - 0.065, -D / 2 - 0.0003], [x, BODY_TOP + 0.005, -D / 2 - 0.0003]].reverse(), { up: [1, 0, 0] }));
    add('ironHingeLeafBody', K.merge(body), 'iron', jitter(IRON, 0.05));
    const leaf = hx.map(x => K.sweep(K.stripProfile(0.115, 0.011, 0.003), K.ellipsePath(x, BODY_TOP, 0, LID_A + 0.0005, LID_B + 0.0005, 150, 180, 8), { up: [1, 0, 0], along: true }));
    add('ironHingeLeafLid', lid(K.merge(leaf)), 'iron', jitter(IRON, 0.05));
  }
  add('goldRivetsBody', K.merge(rivetsBody), 'gold', hex(GOLD));
  add('goldRivetsLid', lid(K.merge(rivetsLid)), 'gold', hex(GOLD));

  // ---------------------------------------------------------------------------------------------------------------------------- inside: velvet, heap, coins, bars, gems
  if (open >= 5) {
    const iw = W - 2 * T, id = D - 2 * T, ih = BODY_TOP - FLOOR_TOP - 0.01, e = 0.003;
    add('velvetLining', K.merge([
      K.xf(K.roundBox(iw, ih, 0.006, 0.002), { loc: [0, FLOOR_TOP + ih / 2, id / 2 - e] }),
      K.xf(K.roundBox(iw, ih, 0.006, 0.002), { loc: [0, FLOOR_TOP + ih / 2, -id / 2 + e] }),
      K.xf(K.roundBox(0.006, ih, id, 0.002), { loc: [iw / 2 - e, FLOOR_TOP + ih / 2, 0] }),
      K.xf(K.roundBox(0.006, ih, id, 0.002), { loc: [-iw / 2 + e, FLOOR_TOP + ih / 2, 0] }),
      K.xf(K.roundBox(iw - 0.004, 0.006, id - 0.004, 0.002), { loc: [0, FLOOR_TOP + 0.003, 0] }),
    ]), 'velvet', '#7d1424');
    const RX = iw / 2 - 0.035, RZ = id / 2 - 0.035, HH = 0.39, base = FLOOR_TOP + 0.006;   // (a full chest: the heap rises to about the rim, a little over in places)
    const hh = (x, z) => K.heapHeight(x, z, RX, RZ, HH, 5);
    const heap = K.mound(RX, RZ, HH, 44, 5);
    K.xf(heap, { loc: [0, base, 0] });
    add('coinHeap', heap, 'coin', '#9a7019');
    // coins lying on the heap, each tilted to the slope
    const coins = [];
    for (let k = 0; k < 950; k++) {
      let x, z; do { x = (R() * 2 - 1) * RX; z = (R() * 2 - 1) * RZ; } while ((x / RX) ** 2 + (z / RZ) ** 2 > 0.86);
      const y = base + 0.004 + hh(x, z), dx = (hh(x + 0.01, z) - hh(x - 0.01, z)) / 0.02, dz = (hh(x, z + 0.01) - hh(x, z - 0.01)) / 0.02;
      const n = [-dx + (R() - 0.5) * 0.9, 1, -dz + (R() - 0.5) * 0.9];
      const r = 0.0165 * (0.86 + R() * 0.3);
      coins.push(K.aimY(K.xf(K.cylinder(r, 0.0034, 14), { rot: [0, R() * 360, 0] }), n, [x, y + 0.0015, z]));
    }
    add('coinPile', K.merge(coins), 'coin', '#cf9a22');
    // a small stack of gold bars at the back left
    const bars = [];
    const bx = -0.40, bz = -0.12, by = base + hh(bx, bz) * 0.6;
    bars.push(K.xf(K.roundBox(0.105, 0.034, 0.052, 0.005), { rot: [0, 8, 0], loc: [bx - 0.055, by + 0.015, bz] }));
    bars.push(K.xf(K.roundBox(0.105, 0.034, 0.052, 0.005), { rot: [0, -6, 0], loc: [bx + 0.055, by + 0.015, bz + 0.01] }));
    bars.push(K.xf(K.roundBox(0.105, 0.034, 0.052, 0.005), { rot: [0, 3, 0], loc: [bx, by + 0.048, bz + 0.005] }));
    add('coinBars', K.merge(bars), 'coin', '#d9a52a');
    // gems on top of the heap: a ruby, an emerald, a sapphire, an amethyst and a diamond
    const gem = (r, rot, loc) => K.xf(K.flat(K.lathe([[0, -0.62 * r], [0.92 * r, 0], [0.58 * r, 0.30 * r], [0, 0.30 * r]], 8)), { rot, loc });
    const spot = (u, v) => { const x = u * RX, z = v * RZ; return [x, base + hh(x, z) + 0.012, z]; };
    const G = [['gemRuby', '#c4102e', 0.032, [0.30, 0.15]], ['gemEmerald', '#0d9a55', 0.030, [-0.10, 0.45]], ['gemSapphire', '#1a49d6', 0.030, [0.55, -0.20]],
      ['gemAmethyst', '#8b3fb5', 0.028, [-0.45, -0.25]], ['gemDiamond', '#e8f8ff', 0.030, [0.05, -0.30]]];
    for (const [name, color, r, [u, v]] of G) {
      const p = spot(u, v);
      add(name, K.merge([gem(r, [R() * 25 - 12, R() * 360, R() * 25 - 12], p), gem(r * 0.7, [R() * 40 - 20, R() * 360, R() * 40 - 20], [p[0] + 0.045, p[1] - 0.004, p[2] + 0.03])]), 'gem', color);
    }
    // a short string of pearls draped over the front of the heap
    const pearls = [];
    for (let k = 0; k < 9; k++) {
      const t = k / 8, x = 0.12 + 0.32 * t, z = 0.17 + 0.09 * Math.sin(Math.PI * t);
      pearls.push(K.xf(K.ball(0.0165, 0.0165, 0.0165, 14, 9), { loc: [x, base + hh(x, z) + 0.016, z] }));
    }
    add('pearls', K.merge(pearls), 'plain', '#f2eee4', { roughness: 0.2, metalness: 0.05, clearcoat: 0.8 });
  }
  return { parts, dims: { ...CHEST, LID_A, LID_W, open } };
}
