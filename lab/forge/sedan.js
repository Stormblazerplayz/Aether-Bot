// Forge3D compact sedan: a detailed family car (the "Civic" of the catalog), built by Forge3D's own engine in the browser, no Blender and no imports.
//   body shell  : a loft of cross-sections along the car (side view, plan view and window lines are smooth curves), then one round of Catmull-Clark subdivision
//   glass, grille, headlights, tail lights, fog lamps, intake, panel gaps : thin panels laid on the shell by ray projection (decals)
//   wheels      : lathe tyres, rims with five twin spokes, hubs, lug nuts, brake discs and calipers
//   extras      : mirrors, door handles and lines, plates, exhaust, antenna, a simple interior
// Units: metres while building (X across the car, Y along it with the nose at -Y, Z up); the result is turned so the nose points +X, Y is up, and scaled to Forge3D's size (SCALE).
import * as THREE from 'three';
import { Mesh } from './engine.js?v=33';

const L = 4.54, YOFF = -2.28, WB = 2.70, SW_F = 0.93, SW_R = 0.93 + WB, RW = 0.316, TRACK = 0.760;
const SCALE = 0.5;
const Y = s => s + YOFF;

// ---------------------------------------------------------------------------------------------------------------------------------------------- curves
function pchip(pts) {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), n = xs.length;
  const h = [], d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) { h.push(xs[i + 1] - xs[i]); d.push((ys[i + 1] - ys[i]) / h[i]); }
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else { const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1]; m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]); }
  }
  return x => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] <= x) lo = mid; else hi = mid; }
    const t = (x - xs[lo]) / h[lo], t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[lo] + (t3 - 2 * t2 + t) * h[lo] * m[lo] + (-2 * t3 + 3 * t2) * ys[hi] + (t3 - t2) * h[lo] * m[hi];
  };
}
const smoothstep = x => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };

const zsill = pchip([[0.0, 0.34], [0.05, 0.285], [0.30, 0.24], [0.60, 0.222], [1.0, 0.21], [3.60, 0.21], [4.0, 0.235], [4.35, 0.285], [4.50, 0.34], [4.54, 0.38]]);
const zbelt = pchip([[0.0, 0.58], [0.10, 0.68], [0.5, 0.80], [1.0, 0.88], [1.3, 0.91], [1.5, 0.92], [2.0, 0.905], [2.8, 0.915], [3.4, 0.925], [3.9, 0.93], [4.3, 0.92], [4.54, 0.72]]);
const ztop = pchip([[0.0, 0.60], [0.03, 0.70], [0.07, 0.755], [0.13, 0.79], [0.19, 0.83], [0.31, 0.877], [0.49, 0.915], [0.79, 0.972], [1.10, 1.0], [1.30, 1.02], [1.46, 1.03], [1.90, 1.213], [2.36, 1.405], [2.55, 1.415], [2.75, 1.41], [2.96, 1.387], [3.20, 1.36], [3.30, 1.34], [3.42, 1.31], [3.63, 1.236], [3.87, 1.141], [3.99, 1.125], [4.11, 1.12], [4.29, 1.125], [4.38, 1.10], [4.44, 1.085], [4.47, 0.90], [4.54, 0.60]]);
const xwT = pchip([[0.0, 0.0], [0.3, 0.84], [0.7, 0.865], [1.2, 0.872], [1.8, 0.875], [3.0, 0.875], [3.8, 0.862], [4.2, 0.83], [4.54, 0.0]]);
const xrT = pchip([[1.2, 0.80], [1.5, 0.78], [1.9, 0.70], [2.4, 0.60], [2.8, 0.56], [3.2, 0.57], [3.6, 0.64], [3.9, 0.73], [4.1, 0.80]]);
const xhT = pchip([[0.0, 0.40], [0.3, 0.64], [0.8, 0.68], [1.3, 0.72], [3.95, 0.70], [4.3, 0.66], [4.54, 0.55]]);
const FRONT_R = 0.42, REAR_R = 0.40, EMIN = 0.58;
function endfac(s) {
  let f = 1;
  if (s < FRONT_R) { const t = s / FRONT_R; f = Math.min(f, EMIN + (1 - EMIN) * Math.pow(1 - Math.pow(1 - t, 2.2), 1 / 2.2)); }
  if (s > L - REAR_R) { const t = (L - s) / REAR_R; f = Math.min(f, EMIN + (1 - EMIN) * Math.pow(1 - Math.pow(1 - t, 2.2), 1 / 2.2)); }
  return f;
}
const glassFactor = s => smoothstep((s - 1.15) / 0.35) * (1 - smoothstep((s - 3.50) / 0.50));
const ARCH_R = 0.348, ARCH_HALF = Math.sqrt(ARCH_R * ARCH_R - (RW - 0.21) * (RW - 0.21));
function zlow(s) {
  let z = zsill(s);
  for (const sw of [SW_F, SW_R]) {
    const d = Math.abs(s - sw);
    if (d < ARCH_HALF) z = Math.max(z, RW + Math.sqrt(Math.max(0, ARCH_R * ARCH_R - d * d)));
  }
  return z;
}
function profile(s) {
  const ef = endfac(s), xw = xwT(s), zb = zsill(s), zl = zlow(s), zbe = zbelt(s), zt = ztop(s), g = glassFactor(s);
  const xin = Math.max(0.05, xw - 0.255);
  const xh = xw > 0.1 ? Math.min(xhT(s), xw * 0.80) : 0;
  const xr = g > 0 ? xrT(s) : 0.6;
  const zre = zt - 0.065, flankTop = zbe - 0.07;
  const pts = [[0, zb], [xin, zb], [xin, Math.max(zb, zl)], [xw * 0.985, Math.max(zb, zl)], [xw, zl + 0.03], [xw * 1.006, zl + 0.12], [xw * 1.012, zl + 0.45 * (flankTop - zl)], [xw, flankTop], [xw * 0.985, zbe]];
  const A = [[xw - 0.035, zbe + 0.030], [xw - 0.12, zbe + 0.040], [xh + 0.04, zt - 0.058], [xh, zt - 0.045], [xh * 0.6, zt - 0.016], [xh * 0.3, zt - 0.004], [0, zt]];
  const Bx0 = xw - 0.035, Bx1 = xr + 0.02;
  const B = [[Bx0, zbe + 0.030], [Bx0 - 0.30 * (Bx0 - Bx1) - 0.012, zbe + 0.25 * (zre - zbe)], [Bx0 - 0.72 * (Bx0 - Bx1) - 0.008, zbe + 0.70 * (zre - zbe)], [xr + 0.02, zre - 0.03], [xr, zre], [xr * 0.6, zt - 0.012], [0, zt]];
  for (let i = 0; i < A.length; i++) pts.push([A[i][0] * (1 - g) + B[i][0] * g, A[i][1] * (1 - g) + B[i][1] * g]);
  return pts.map(p => [p[0] * ef, p[1]]);
}
function stations() {
  const set = new Set();
  const add = v => set.add(Math.round(v * 10000) / 10000);
  for (const d of [0, 0.004, 0.01, 0.02, 0.035, 0.05, 0.07, 0.1, 0.14, 0.2, 0.28, 0.36]) { add(d); add(L - d); }
  for (let x = 0; x < L; x += 0.07) add(x);
  for (const sw of [SW_F, SW_R]) for (const d of [-0.40, -0.375, -0.36, -0.345, -0.30, -0.25, -0.18, -0.09, 0, 0.09, 0.18, 0.25, 0.30, 0.345, 0.36, 0.375, 0.40]) add(sw + d);
  for (const v of [1.28, 1.34, 1.40, 1.46, 1.52, 2.30, 2.36, 2.42, 3.36, 3.42, 3.48, 3.92, 3.98, 4.04]) add(v);
  return [...set].filter(s => s >= 0 && s <= L).sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------- the shell
const S_PAINT = 0, S_GLASS = 1, S_BLACK = 2;
function faceSlot(kh, cx, cy, cz) {
  const s = cy - YOFF, z = cz;
  if (kh <= 3) return S_BLACK;
  if (kh >= 9 && kh <= 11 && glassFactor(s) > 0.55) {
    const sA = 1.55 + 0.81 * Math.max(0, Math.min(1, (z - 0.93) / 0.47));
    const sC = 3.95 - 0.55 * Math.max(0, Math.min(1, (z - 0.93) / 0.43));
    if (s >= 2.50 && s <= 2.70) return S_BLACK;
    if (s > sA && s < sC && z > zbelt(s) + 0.05) return S_GLASS;
    return S_PAINT;
  }
  if (kh >= 12 && kh <= 14 && glassFactor(s) > 0.3) return ((s >= 1.55 && s <= 2.38) || (s >= 3.44 && s <= 3.98)) ? S_GLASS : S_PAINT;
  return S_PAINT;
}

function loft() {
  const ss = stations();
  const verts = [], faces = [];
  const rings = [];
  for (const s of ss) {
    const half = profile(s);
    const K0 = half.length;
    const ring = half.concat(half.slice(1, K0 - 1).reverse().map(p => [-p[0], p[1]]));
    const seen = new Map(), idx = [];
    for (const [x, z] of ring) {
      const key = Math.round(x * 1e6) + ',' + Math.round(z * 1e6);
      let v = seen.get(key);
      if (v === undefined) { v = verts.length; verts.push([x, Y(s), z]); seen.set(key, v); }
      idx.push(v);
    }
    rings.push({ s, idx, K0 });
  }
  const K = rings[0].idx.length, K0 = rings[0].K0;
  for (let i = 0; i < ss.length - 1; i++) {
    for (let k = 0; k < K; k++) {
      const q = [];
      for (const [ri, kk] of [[i, k], [i, (k + 1) % K], [i + 1, (k + 1) % K], [i + 1, k]]) {
        const v = rings[ri].idx[kk];
        if (!q.includes(v)) q.push(v);
      }
      if (q.length >= 3) {
        let cx = 0, cy = 0, cz = 0;
        for (const v of q) { cx += verts[v][0]; cy += verts[v][1]; cz += verts[v][2]; }
        cx /= q.length; cy /= q.length; cz /= q.length;
        const kh = k <= K0 - 2 ? k : (2 * K0 - 3 - k);
        faces.push({ v: q, m: faceSlot(kh, cx, cy, cz) });
      }
    }
  }
  for (const ri of [0, rings.length - 1]) {
    const uniq = [];
    for (const v of rings[ri].idx) if (!uniq.includes(v)) uniq.push(v);
    faces.push({ v: ri === 0 ? uniq.slice().reverse() : uniq, m: S_PAINT });
  }
  return { verts, faces };
}

// one round of Catmull-Clark subdivision (closed or open polygon meshes; material slots are inherited)
function subdivide(verts, faces) {
  const fp = faces.map(f => {
    const p = [0, 0, 0];
    for (const v of f.v) { p[0] += verts[v][0]; p[1] += verts[v][1]; p[2] += verts[v][2]; }
    return p.map(c => c / f.v.length);
  });
  const edges = new Map();
  const ekey = (a, b) => (a < b ? a + '_' + b : b + '_' + a);
  faces.forEach((f, fi) => {
    for (let i = 0; i < f.v.length; i++) {
      const a = f.v[i], b = f.v[(i + 1) % f.v.length], k = ekey(a, b);
      let e = edges.get(k);
      if (!e) { e = { a, b, f: [] }; edges.set(k, e); }
      e.f.push(fi);
    }
  });
  const out = verts.map(v => v.slice());
  const edgeVert = new Map();
  for (const [k, e] of edges) {
    const va = verts[e.a], vb = verts[e.b];
    let p;
    if (e.f.length === 2) p = [0, 1, 2].map(c => (va[c] + vb[c] + fp[e.f[0]][c] + fp[e.f[1]][c]) / 4);
    else p = [0, 1, 2].map(c => (va[c] + vb[c]) / 2);
    e.mid = [0, 1, 2].map(c => (va[c] + vb[c]) / 2);
    edgeVert.set(k, out.length);
    out.push(p);
    e.idx = out.length - 1;
  }
  // moved original vertices
  const vf = verts.map(() => []), ve = verts.map(() => []);
  faces.forEach((f, fi) => f.v.forEach(v => vf[v].push(fi)));
  for (const e of edges.values()) { ve[e.a].push(e); ve[e.b].push(e); }
  for (let v = 0; v < verts.length; v++) {
    const n = vf[v].length;
    if (n === 0) continue;
    const boundary = ve[v].some(e => e.f.length !== 2);
    if (boundary) {
      const bs = ve[v].filter(e => e.f.length !== 2);
      const p = verts[v];
      out[v] = [0, 1, 2].map(c => (6 * p[c] + bs.reduce((t, e) => t + (e.a === v ? verts[e.b][c] : verts[e.a][c]), 0)) / (6 + bs.length));
      continue;
    }
    const F = [0, 0, 0], R = [0, 0, 0];
    for (const fi of vf[v]) for (let c = 0; c < 3; c++) F[c] += fp[fi][c] / n;
    for (const e of ve[v]) for (let c = 0; c < 3; c++) R[c] += e.mid[c] / ve[v].length;
    const p = verts[v];
    out[v] = [0, 1, 2].map(c => (F[c] + 2 * R[c] + (n - 3) * p[c]) / n);
  }
  const nf = [];
  faces.forEach((f, fi) => {
    const fpi = out.length;
    out.push(fp[fi]);
    const k = f.v.length;
    for (let i = 0; i < k; i++) {
      const a = f.v[i], b = f.v[(i + 1) % k], z = f.v[(i + k - 1) % k];
      nf.push({ v: [a, edgeVert.get(ekey(a, b)), fpi, edgeVert.get(ekey(z, a))], m: f.m });
    }
  });
  return { verts: out, faces: nf };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------- projection (decals)
function makeRayer(verts, faces, mode) {
  // triangles; the grid is over the two axes the rays do NOT travel along
  const [ia, ib, ic] = mode === 'top' ? [0, 1, 2] : [0, 2, 1];
  const tris = [];
  for (const f of faces) for (let i = 1; i + 1 < f.v.length; i++) tris.push([verts[f.v[0]], verts[f.v[i]], verts[f.v[i + 1]]]);
  const cell = 0.05, grid = new Map();
  const key = (i, j) => i * 100003 + j;
  tris.forEach((t, ti) => {
    const us = t.map(p => p[ia]), vs = t.map(p => p[ib]);
    const i0 = Math.floor(Math.min(...us) / cell), i1 = Math.floor(Math.max(...us) / cell);
    const j0 = Math.floor(Math.min(...vs) / cell), j1 = Math.floor(Math.max(...vs) / cell);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = key(i, j);
      let a = grid.get(k);
      if (!a) { a = []; grid.set(k, a); }
      a.push(ti);
    }
  });
  const pickMax = mode !== 'front';        // front: the smallest Y is nearest the ray; rear and top: the largest value
  return (u, v) => {
    const list = grid.get(key(Math.floor(u / cell), Math.floor(v / cell)));
    if (!list) return null;
    let best = null, bd = pickMax ? -1e9 : 1e9;
    for (const ti of list) {
      const t = tris[ti];
      const [p0, p1, p2] = t;
      const d = (p1[ib] - p2[ib]) * (p0[ia] - p2[ia]) + (p2[ia] - p1[ia]) * (p0[ib] - p2[ib]);
      if (Math.abs(d) < 1e-14) continue;
      const l1 = ((p1[ib] - p2[ib]) * (u - p2[ia]) + (p2[ia] - p1[ia]) * (v - p2[ib])) / d;
      const l2 = ((p2[ib] - p0[ib]) * (u - p2[ia]) + (p0[ia] - p2[ia]) * (v - p2[ib])) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
      const depth = l1 * p0[ic] + l2 * p1[ic] + l3 * p2[ic];
      if (pickMax ? depth > bd : depth < bd) {
        bd = depth;
        const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        const m = Math.hypot(...n) || 1;
        n = n.map(c => c / m);
        best = { depth, n };
      }
    }
    if (!best) return null;
    // the normal must face the viewer (the ray comes from -Y for the front, +Y for the rear, +Z for the top)
    const want = mode === 'front' ? [0, -1, 0] : mode === 'rear' ? [0, 1, 0] : [0, 0, 1];
    if (best.n[0] * want[0] + best.n[1] * want[1] + best.n[2] * want[2] < 0) best.n = best.n.map(c => -c);
    const p = mode === 'top' ? [u, v, best.depth] : [u, best.depth, v];
    return { p, n: best.n };
  };
}
function pip(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi) inside = !inside;
  }
  return inside;
}
const circle = (cx, cz, r, n = 22) => Array.from({ length: n }, (_, k) => [cx + r * Math.cos((2 * Math.PI * k) / n), cz + r * Math.sin((2 * Math.PI * k) / n)]);
const mirror = poly => poly.map(([x, z]) => [-x, z]).reverse();

// Sutherland-Hodgman: the part of the polygon `poly` that lies inside the rectangle [xa, xb] x [ya, yb]
function clipRect(poly, xa, xb, ya, yb) {
  const edges = [
    [p => p[0] >= xa, (a, b) => { const t = (xa - a[0]) / (b[0] - a[0]); return [xa, a[1] + t * (b[1] - a[1])]; }],
    [p => p[0] <= xb, (a, b) => { const t = (xb - a[0]) / (b[0] - a[0]); return [xb, a[1] + t * (b[1] - a[1])]; }],
    [p => p[1] >= ya, (a, b) => { const t = (ya - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), ya]; }],
    [p => p[1] <= yb, (a, b) => { const t = (yb - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), yb]; }],
  ];
  let out = poly;
  for (const [inside, cut] of edges) {
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const a = inp[i], b = inp[(i + 1) % inp.length], ia = inside(a), ib = inside(b);
      if (ia) out.push(a);
      if (ia !== ib) out.push(cut(a, b));
    }
    if (!out.length) return out;
  }
  return out;
}
// a panel in the outline `poly` laid on the shell (seen from the front, the rear or the top): a lattice of small cells, with the cells on the edge cut exactly to the outline (so the edge is smooth, not stair-stepped)
function decal(rayers, mode, poly, step = 0.006, off = 0.003) {
  const ray = rayers[mode];
  let area = 0;
  for (let i = 0; i < poly.length; i++) { const [a, b] = poly[i], [c, d] = poly[(i + 1) % poly.length]; area += a * d - c * b; }
  const P = area < 0 ? poly.slice().reverse() : poly;                  // counter-clockwise, like the cells
  const xs = P.map(p => p[0]), ys = P.map(p => p[1]);
  const x0 = Math.min(...xs) - step, y0 = Math.min(...ys) - step;
  const nx = Math.floor((Math.max(...xs) - x0) / step) + 2, ny = Math.floor((Math.max(...ys) - y0) / step) + 2;
  const verts = [], faces = [], cache = new Map();
  const dv = mode === 'front' ? [0, -1, 0] : mode === 'rear' ? [0, 1, 0] : [0, 0, 1];     // towards the viewer
  const vertAt = (u, v) => {
    const k = Math.round(u * 1e6) + ',' + Math.round(v * 1e6);
    if (!cache.has(k)) {
      const h = ray(u, v);
      const lf = h ? off / Math.max(0.3, Math.abs(h.n[0] * dv[0] + h.n[1] * dv[1] + h.n[2] * dv[2])) : 0;
      cache.set(k, h ? verts.push([h.p[0] + dv[0] * lf, h.p[1] + dv[1] * lf, h.p[2] + dv[2] * lf]) - 1 : -1);
    }
    return cache.get(k);
  };
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const xa = x0 + i * step, xb = xa + step, ya = y0 + j * step, yb = ya + step;
    const cell = [[xa, ya], [xb, ya], [xb, yb], [xa, yb]];
    let pts;
    if (cell.every(c => pip(c[0], c[1], P)) && !P.some(p => p[0] > xa && p[0] < xb && p[1] > ya && p[1] < yb)) pts = cell;     // wholly inside
    else {
      pts = clipRect(P, xa, xb, ya, yb);
      if (pts.length < 3) continue;
      let ar = 0;
      for (let k = 0; k < pts.length; k++) { const [a, b] = pts[k], [c, d] = pts[(k + 1) % pts.length]; ar += a * d - c * b; }
      if (Math.abs(ar) < step * step * 0.02) continue;                  // a sliver: nothing to draw
    }
    const ids = pts.map(c => vertAt(c[0], c[1]));
    if (ids.some(v => v < 0)) continue;
    const q = ids.filter((v, k) => v !== ids[(k + ids.length - 1) % ids.length]);
    if (q.length >= 3) faces.push({ v: q, m: 0 });
  }
  return faces.length ? { verts, faces, orient: mode } : null;
}
function ribbon(rayers, pts, width, off = 0.0015, step = 0.03) {
  const ray = rayers.top, samples = [];
  for (let k = 0; k + 1 < pts.length; k++) {
    const [xa, sa] = pts[k], [xb, sb] = pts[k + 1];
    const n = Math.max(1, Math.floor(Math.hypot(xb - xa, sb - sa) / step));
    for (let i = 0; i < n; i++) samples.push([xa + ((xb - xa) * i) / n, sa + ((sb - sa) * i) / n]);
  }
  samples.push(pts[pts.length - 1]);
  const verts = [], faces = [];
  let prev = null;
  samples.forEach(([x, sv], k) => {
    const a = samples[Math.max(0, k - 1)], b = samples[Math.min(samples.length - 1, k + 1)];
    const tx = b[0] - a[0], ts = b[1] - a[1], m = Math.hypot(tx, ts) || 1, nx = -ts / m, ns = tx / m;
    const pair = [-1, 1].map(sg => {
      const h = ray(x + (sg * nx * width) / 2, Y(sv + (sg * ns * width) / 2));
      return h ? verts.push([h.p[0], h.p[1], h.p[2] + off / Math.max(0.3, Math.abs(h.n[2]))]) - 1 : -1;
    });
    if (prev && prev[0] >= 0 && prev[1] >= 0 && pair[0] >= 0 && pair[1] >= 0) faces.push({ v: [prev[0], prev[1], pair[1], pair[0]], m: 0 });
    prev = pair;
  });
  return faces.length ? { verts, faces, orient: 'top' } : null;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------- simple solids (all in the car's own units)
// a solid is { verts: [[x,y,z]...], faces: [{ v: [...], m }] }; flat shading comes from giving each face its own vertices
function boxSolid(w, h, d, rot = [0, 0, 0], loc = [0, 0, 0]) {
  const x = w / 2, y = h / 2, z = d / 2;
  const c = [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]];
  const f = [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6], [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]];
  const verts = [], faces = [];
  for (const q of f) { const base = verts.length; for (const i of q) verts.push(c[i].slice()); faces.push({ v: [base, base + 1, base + 2, base + 3], m: 0 }); }
  return xf({ verts, faces }, rot, loc);
}
function xf(solid, rot, loc) {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rot[0] * Math.PI / 180, rot[1] * Math.PI / 180, rot[2] * Math.PI / 180, 'ZYX'));
  m.setPosition(loc[0], loc[1], loc[2]);
  const v = new THREE.Vector3();
  solid.verts = solid.verts.map(p => { v.set(p[0], p[1], p[2]).applyMatrix4(m); return [v.x, v.y, v.z]; });
  return solid;
}
// revolve a (u, r) profile about the X axis (u along the axis); smooth: vertices are shared round the ring
function lathe(prof, seg = 48, flatCaps = false) {
  const verts = [], faces = [], rows = [];
  for (const [u, r] of prof) {
    if (r <= 1e-9) { const c = verts.push([u, 0, 0]) - 1; rows.push(new Array(seg).fill(c)); }
    else rows.push(Array.from({ length: seg }, (_, i) => verts.push([u, r * Math.cos((2 * Math.PI * i) / seg), r * Math.sin((2 * Math.PI * i) / seg)]) - 1));
  }
  for (let j = 0; j + 1 < prof.length; j++) for (let i = 0; i < seg; i++) {
    const q = [];
    for (const v of [rows[j][i], rows[j][(i + 1) % seg], rows[j + 1][(i + 1) % seg], rows[j + 1][i]]) if (!q.includes(v)) q.push(v);
    if (q.length >= 3) faces.push({ v: q, m: 0 });
  }
  return { verts, faces };
}
function ballSolid(rx, ry, rz, loc, rot = [0, 0, 0]) {
  const seg = 20, rings = 12, verts = [], faces = [];
  for (let j = 0; j <= rings; j++) {
    const th = (Math.PI * j) / rings;
    for (let i = 0; i < seg; i++) { const ph = (2 * Math.PI * i) / seg; verts.push([rx * Math.sin(th) * Math.cos(ph), ry * Math.cos(th), rz * Math.sin(th) * Math.sin(ph)]); }
  }
  for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
    const a = j * seg + i, b = j * seg + (i + 1) % seg, c = (j + 1) * seg + (i + 1) % seg, d = (j + 1) * seg + i;
    faces.push({ v: [a, d, c, b], m: 0 });
  }
  return xf({ verts, faces }, rot, loc);
}
function cylSolid(r, depth, axis, loc, seg = 24) {
  // a closed cylinder along the given axis ("x" | "y" | "z"), with its own flat end caps
  const verts = [], faces = [];
  const ring = (z) => Array.from({ length: seg }, (_, i) => verts.push([r * Math.cos((2 * Math.PI * i) / seg), r * Math.sin((2 * Math.PI * i) / seg), z]) - 1);
  const a = ring(-depth / 2), b = ring(depth / 2);
  for (let i = 0; i < seg; i++) faces.push({ v: [a[i], a[(i + 1) % seg], b[(i + 1) % seg], b[i]], m: 0 });
  faces.push({ v: a.slice().reverse(), m: 0 });
  faces.push({ v: b, m: 0 });
  const rot = axis === 'x' ? [0, 90, 0] : axis === 'y' ? [90, 0, 0] : [0, 0, 0];
  return xf({ verts, faces }, rot, loc);
}
function merge(solids) {
  const verts = [], faces = [];
  for (const s of solids) { const base = verts.length; for (const v of s.verts) verts.push(v); for (const f of s.faces) faces.push({ v: f.v.map(i => i + base), m: f.m }); }
  return { verts, faces };
}
// every face gets its own vertices (crisp edges)
function flat(solid) {
  const verts = [], faces = [];
  for (const f of solid.faces) { const b = verts.length; for (const i of f.v) verts.push(solid.verts[i].slice()); faces.push({ v: f.v.map((_, k) => b + k), m: f.m }); }
  return { verts, faces };
}
// a prism: the convex outline `poly` of (s, z) points (s along the car from the nose, z up) pushed across the car from x0 to x1
function extrude(poly, x0, x1) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) { const [a, b] = poly[i], [c, d] = poly[(i + 1) % poly.length]; area += a * d - c * b; }
  const P = area < 0 ? poly.slice().reverse() : poly, n = P.length, verts = [], faces = [];
  for (const x of [x0, x1]) for (const [s, z] of P) verts.push([x, Y(s), z]);
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; faces.push({ v: [i, j, n + j, n + i], m: 0 }); }
  faces.push({ v: Array.from({ length: n }, (_, i) => n - 1 - i), m: 0 });
  faces.push({ v: Array.from({ length: n }, (_, i) => n + i), m: 0 });
  return flat({ verts, faces });
}
// a box (w across, d along, h up) with every edge rounded by r; the vertices are shared, so it shades smoothly (seats, pads, housings)
function roundBox(w, d, h, r, loc = [0, 0, 0], rot = [0, 0, 0]) {
  const he = [w / 2, d / 2, h / 2];
  r = Math.min(r, he[0] * 0.98, he[1] * 0.98, he[2] * 0.98);
  const T = e => {
    const t = [-e, -e + 0.3 * r, -e + 0.7 * r, -e + r, e - r, e - 0.7 * r, e - 0.3 * r, e], out = [];
    for (const v of t) if (!out.length || v - out[out.length - 1] > 1e-6) out.push(v);
    return out;
  };
  const verts = [], faces = [], seen = new Map();
  const vtx = p => {
    const q = p.map((c, k) => Math.max(-(he[k] - r), Math.min(he[k] - r, c)));
    const df = p.map((c, k) => c - q[k]), len = Math.hypot(df[0], df[1], df[2]);
    const v = len < 1e-9 ? p : q.map((c, k) => c + (df[k] / len) * r);
    const key = v.map(c => Math.round(c * 1e6)).join(',');
    if (!seen.has(key)) { seen.set(key, verts.length); verts.push(v); }
    return seen.get(key);
  };
  for (let k = 0; k < 3; k++) for (const sg of [-1, 1]) {
    const u = (k + 1) % 3, v = (k + 2) % 3, Tu = T(he[u]), Tv = T(he[v]);
    for (let i = 0; i + 1 < Tu.length; i++) for (let j = 0; j + 1 < Tv.length; j++) {
      const at = (a, b) => { const p = [0, 0, 0]; p[k] = sg * he[k]; p[u] = a; p[v] = b; return vtx(p); };
      const q = [at(Tu[i], Tv[j]), at(Tu[i + 1], Tv[j]), at(Tu[i + 1], Tv[j + 1]), at(Tu[i], Tv[j + 1])];
      faces.push({ v: sg > 0 ? q : q.reverse(), m: 0 });
    }
  }
  return xf({ verts: verts.map(p => [p[0] + loc[0], p[1] + loc[1], p[2] + loc[2]]), faces }, rot, [0, 0, 0]);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------- to a Forge3D mesh
const toWorld = ([x, y, z]) => new THREE.Vector3(-y * SCALE, z * SCALE, -x * SCALE);      // nose to +X, up is Y (a proper rotation, so triangle winding is kept)
function meshOf(solid, onlySlot, smooth, orient) {
  const verts = [], idx = [], remap = new Map();
  const get = i => {
    if (!remap.has(i)) { remap.set(i, verts.length); verts.push(toWorld(solid.verts[i])); }
    return remap.get(i);
  };
  for (const f of solid.faces) {
    if (onlySlot !== undefined && f.m !== onlySlot) continue;
    for (let i = 1; i + 1 < f.v.length; i++) idx.push(get(f.v[0]), get(f.v[i]), get(f.v[i + 1]));
  }
  if (!idx.length) return null;
  const mesh = new Mesh(verts, idx);
  // a closed solid must have outward triangles: flip when the volume came out negative (open panels already face the viewer)
  if (!orient && mesh.signedVolume() < 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } }
  return mesh;
}
// triangles for a panel that should face a known way (front, rear, top): flip when the first triangle faces the wrong way
function panelMesh(solid) {
  const mesh = meshOf(solid, undefined, true, true);
  if (!mesh) return null;
  const want = solid.orient === 'front' ? new THREE.Vector3(1, 0, 0) : solid.orient === 'rear' ? new THREE.Vector3(-1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const a = mesh.vertices[mesh.indices[0]], b = mesh.vertices[mesh.indices[1]], c = mesh.vertices[mesh.indices[2]];
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  if (n.dot(want) < 0) { for (let i = 0; i < mesh.indices.length; i += 3) { const t = mesh.indices[i + 1]; mesh.indices[i + 1] = mesh.indices[i + 2]; mesh.indices[i + 2] = t; } }
  return mesh;
}

const HEX = c => '#' + [c[0], c[1], c[2]].map(v => Math.round(Math.max(0, Math.min(1, v)) ** (1 / 2.2) * 255).toString(16).padStart(2, '0')).join('');
const MAT = {
  Paint: { c: [0.55, 0.012, 0.025], rough: 0.22, metal: 0.45, coat: 1 }, Glass: { c: [0.035, 0.05, 0.06], rough: 0.03, metal: 0.25, alpha: 0.34 },
  Rubber: { c: [0.015, 0.015, 0.017], rough: 0.88 }, Alloy: { c: [0.78, 0.78, 0.80], rough: 0.24, metal: 1 }, Chrome: { c: [0.9, 0.9, 0.92], rough: 0.06, metal: 1 },
  Plastic: { c: [0.02, 0.02, 0.022], rough: 0.5 }, TrimBlack: { c: [0.008, 0.008, 0.009], rough: 0.6 }, HeadlightLens: { c: [0.30, 0.33, 0.38], rough: 0.05, metal: 0.3, coat: 1 },
  HeadlightBulb: { c: [1.0, 0.95, 0.8], rough: 0.2 }, TaillightLens: { c: [0.26, 0.0, 0.004], rough: 0.3, coat: 0.25 }, TaillightBulb: { c: [1.0, 0.05, 0.03], rough: 0.3 },
  Amber: { c: [1.0, 0.45, 0.05], rough: 0.2 }, Interior: { c: [0.07, 0.07, 0.075], rough: 0.75 }, Seat: { c: [0.085, 0.085, 0.095], rough: 0.9 }, Disc: { c: [0.30, 0.30, 0.32], rough: 0.5, metal: 1 },
  SeatInsert: { c: [0.22, 0.22, 0.24], rough: 0.95 }, DoorCard: { c: [0.13, 0.13, 0.14], rough: 0.8 }, Carpet: { c: [0.045, 0.045, 0.05], rough: 0.97 }, Headliner: { c: [0.13, 0.13, 0.125], rough: 0.95 }, PillarBlack: { c: [0.006, 0.006, 0.007], rough: 0.92, env: 0.2 },
  Vent: { c: [0.03, 0.03, 0.035], rough: 0.35, metal: 0.7 }, PianoBlack: { c: [0.008, 0.008, 0.010], rough: 0.12 }, Pedal: { c: [0.16, 0.16, 0.17], rough: 0.35, metal: 0.8 },
  ScreenGlass: { c: [0.004, 0.006, 0.012], rough: 0.04, em: [0.02, 0.05, 0.11], emi: 1 }, GlowBlue: { c: [0.05, 0.2, 0.5], rough: 0.3, em: [0.15, 0.5, 1.0], emi: 1.4 },
  GlowTeal: { c: [0.05, 0.4, 0.4], rough: 0.3, em: [0.1, 0.9, 0.85], emi: 1.4 }, GlowAmber: { c: [0.5, 0.25, 0.02], rough: 0.3, em: [1.0, 0.55, 0.1], emi: 1.4 },
  GlowGreen: { c: [0.1, 0.4, 0.1], rough: 0.3, em: [0.25, 1.0, 0.3], emi: 1.3 }, GlowWhite: { c: [0.8, 0.8, 0.8], rough: 0.3, em: [0.9, 0.95, 1.0], emi: 1.3 },
  Caliper: { c: [0.06, 0.06, 0.065], rough: 0.4, metal: 0.6 }, Plate: { c: [0.9, 0.9, 0.88], rough: 0.4 }, Mirror: { c: [0.7, 0.72, 0.75], rough: 0.05, metal: 1 }, White: { c: [0.9, 0.9, 0.88], rough: 0.35 },
  DashTop: { c: [0.025, 0.025, 0.028], rough: 0.8 },
};

// ---------------------------------------------------------------------------------------------------------------------------------------------- the car
export function buildSedanParts() {
  const parts = [];
  const push = (name, mesh, mat) => {
    if (!mesh) return;
    const m = MAT[mat];
    parts.push({ name, mesh, doubleSide: true, color: HEX(m.c), roughness: m.rough ?? 0.5, metalness: m.metal ?? 0, opacity: m.alpha ?? 1, clearcoat: m.coat ?? 0,
      emissive: m.em ? HEX(m.em) : undefined, emissiveIntensity: m.emi, envMapIntensity: m.env });
  };
  const solidPart = (name, solid, mat) => push(name, meshOf(solid), mat);

  // ---- the shell
  let { verts, faces } = loft();
  ({ verts, faces } = subdivide(verts, faces));
  // the shell is a closed surface: if its triangles came out inside-out as a whole, turn every face round
  let vol = 0;
  for (const f of faces) for (let i = 1; i + 1 < f.v.length; i++) {
    const a = verts[f.v[0]], b = verts[f.v[i]], c = verts[f.v[i + 1]];
    vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  // (the mapping to world coordinates is a proper rotation, so the sign of this volume is the sign in the app too)
  if (vol < 0) for (const f of faces) f.v.reverse();
  const body = { verts, faces };
  push('Body_Paint', meshOf(body, S_PAINT, true, true), 'Paint');
  push('Body_Glass', meshOf(body, S_GLASS, true, true), 'Glass');
  push('Body_TrimBlack', meshOf(body, S_BLACK, true, true), 'PillarBlack');
  const rayers = { front: makeRayer(verts, faces, 'front'), rear: makeRayer(verts, faces, 'rear'), top: makeRayer(verts, faces, 'top') };
  const D = (name, mode, poly, mat, step, off) => { const d = decal(rayers, mode, poly, step, off); if (d) push(name, panelMesh(d), mat); };

  // ---- headlights, grille, intake, fog lamps (seen from the front: x, z)
  // (every panel sits ~1 cm proud of the shell: the shell is made of 3 cm facets and a thinner panel would be cut by the curve between them)
  const HEAD = [[0.41, 0.600], [0.41, 0.635], [0.55, 0.672], [0.70, 0.700], [0.79, 0.700], [0.80, 0.672], [0.70, 0.636], [0.56, 0.607]];
  const HEAD_IN = [[0.46, 0.612], [0.46, 0.626], [0.52, 0.652], [0.60, 0.660], [0.64, 0.648], [0.62, 0.628], [0.54, 0.614]];
  const DRL = [[0.43, 0.627], [0.55, 0.662], [0.70, 0.690], [0.78, 0.690], [0.78, 0.681], [0.70, 0.681], [0.55, 0.653], [0.43, 0.618]];
  const INDIC = [[0.62, 0.620], [0.70, 0.642], [0.755, 0.662], [0.755, 0.670], [0.70, 0.652], [0.62, 0.630]];
  const SIDEVENT = [[0.50, 0.362], [0.62, 0.372], [0.67, 0.430], [0.60, 0.472], [0.50, 0.462]];
  for (const [sd, tg] of [[1, 'R'], [-1, 'L']]) {
    const mx = p => (sd > 0 ? p : mirror(p)), cx = p => p.map(([x, z]) => [sd * x, z]);
    D('HeadlightLens_' + tg, 'front', mx(HEAD), 'HeadlightLens', 0.003, 0.010);
    D('HeadlightReflector_' + tg, 'front', mx(HEAD_IN), 'TrimBlack', 0.003, 0.013);
    D('HeadlightRing_' + tg, 'front', cx(circle(0.54, 0.637, 0.021)), 'Chrome', 0.002, 0.016);
    D('HeadlightBulb_' + tg, 'front', cx(circle(0.54, 0.637, 0.014)), 'HeadlightBulb', 0.002, 0.019);
    D('HeadlightDRL_' + tg, 'front', mx(DRL), 'HeadlightBulb', 0.003, 0.014);
    D('Indicator_' + tg, 'front', mx(INDIC), 'Amber', 0.003, 0.014);
    D('BumperSideVent_' + tg, 'front', mx(SIDEVENT), 'TrimBlack', 0.003, 0.010);
  }
  D('GrilleBlack', 'front', [[-0.40, 0.585], [-0.385, 0.642], [0.385, 0.642], [0.40, 0.585]], 'TrimBlack', 0.003, 0.008);
  D('GrilleTopBar', 'front', [[-0.39, 0.642], [-0.39, 0.660], [0.39, 0.660], [0.39, 0.642]], 'Chrome', 0.003, 0.011);
  [0.600, 0.614, 0.628].forEach((zz, k) => D('GrilleSlat' + (k + 1), 'front', [[-0.378, zz], [-0.378, zz + 0.006], [0.378, zz + 0.006], [0.378, zz]], 'Chrome', 0.003, 0.012));
  D('IntakeBlack', 'front', [[-0.56, 0.355], [-0.60, 0.405], [-0.54, 0.475], [0.54, 0.475], [0.60, 0.405], [0.56, 0.355]], 'TrimBlack', 0.003, 0.008);
  D('IntakeLip', 'front', [[-0.56, 0.340], [-0.56, 0.353], [0.56, 0.353], [0.56, 0.340]], 'Chrome', 0.003, 0.011);
  [0.385, 0.415, 0.445].forEach((zz, k) => D('IntakeSlat' + (k + 1), 'front', [[-0.50, zz], [-0.50, zz + 0.007], [0.50, zz + 0.007], [0.50, zz]], 'Plastic', 0.003, 0.012));
  // ---- tail lights, diffuser and reflectors (seen from behind)
  const TAIL = [[0.42, 0.895], [0.45, 0.982], [0.60, 1.002], [0.76, 1.000], [0.795, 0.980], [0.795, 0.920], [0.72, 0.888], [0.56, 0.880]];
  const TAIL_IN = [[0.52, 0.915], [0.54, 0.972], [0.64, 0.988], [0.76, 0.984], [0.77, 0.940], [0.70, 0.908], [0.60, 0.902]];
  const REV = [[0.44, 0.908], [0.44, 0.945], [0.50, 0.950], [0.50, 0.908]];
  const REFL = [[0.62, 0.560], [0.62, 0.600], [0.74, 0.605], [0.74, 0.565]];
  for (const [sd, tg] of [[1, 'R'], [-1, 'L']]) {
    const mx = p => (sd > 0 ? p : mirror(p));
    D('TailLens_' + tg, 'rear', mx(TAIL), 'TaillightLens', 0.003, 0.010);
    D('TailBulb_' + tg, 'rear', mx(TAIL_IN), 'TaillightBulb', 0.003, 0.013);
    D('TailReverse_' + tg, 'rear', mx(REV), 'White', 0.003, 0.013);
    D('BumperReflector_' + tg, 'rear', mx(REFL), 'TaillightBulb', 0.003, 0.010);
  }
  D('RearDiffuser', 'rear', [[-0.62, 0.395], [-0.68, 0.480], [-0.52, 0.540], [0.52, 0.540], [0.68, 0.480], [0.62, 0.395]], 'TrimBlack', 0.004, 0.010);
  // ---- the A and C pillars, blacked out (they cover the join between paint and glass)
  for (const sd of [-1, 1]) for (const [pn, pts] of [['APillar', [[0.80, 1.70], [0.62, 2.38]]], ['CPillar', [[0.80, 3.92], [0.58, 3.40]]]]) {
    const r = ribbon(rayers, pts.map(([x, s]) => [sd * x, s]), 0.075, 0.007, 0.04);
    if (r) push(pn + '_' + (sd < 0 ? 'L' : 'R'), panelMesh(r), 'PillarBlack');
  }
  { const r = ribbon(rayers, [[-0.80, 1.545], [0.80, 1.545]], 0.085, 0.008, 0.04); if (r) push('CowlTrim', panelMesh(r), 'PillarBlack'); }
  // ---- panel gaps: the hood and the boot lid
  const gap = (name, pts) => { const r = ribbon(rayers, pts, 0.006); if (r) push(name, panelMesh(r), 'TrimBlack'); };
  gap('HoodGap', [[-0.56, 0.15], [-0.66, 0.34], [-0.70, 0.9], [-0.70, 1.22], [0.70, 1.22], [0.70, 0.9], [0.66, 0.34], [0.56, 0.15], [-0.56, 0.15]]);
  gap('BootGap', [[-0.60, 3.97], [-0.62, 4.30], [-0.58, 4.46], [0.58, 4.46], [0.62, 4.30], [0.60, 3.97]]);

  // ---- wheels
  const tyreHalf = [[0.0845, 0.2032], [0.0990, 0.2075], [0.1040, 0.2260], [0.1030, 0.2560], [0.0990, 0.2860], [0.0900, 0.3070], [0.0760, 0.3135], [0.0680, 0.3160], [0.0600, 0.3160], [0.0560, 0.3120], [0.0500, 0.3120], [0.0460, 0.3160], [0.0140, 0.3160], [0.0100, 0.3120], [0.0, 0.3120]];
  const tyreProf = tyreHalf.concat(tyreHalf.slice(0, -1).reverse().map(([u, r]) => [-u, r])).concat([[-0.0845, 0.2032]]);
  const barrelProf = [[0.0925, 0.2032], [0.0960, 0.2075], [0.0900, 0.2140], [0.0780, 0.1990], [0.0450, 0.1900], [-0.0800, 0.1900], [-0.0900, 0.2032]];
  // a wheel is built about the X axis (outwards = +X); a left wheel is turned half a circle about the vertical axis (Z is up here), then moved to its place
  const wheelAt = (side, sw) => s => xf(s, side < 0 ? [0, 0, 180] : [0, 0, 0], [side * TRACK, Y(sw), RW]);
  for (const [side, sw, tag] of [[1, SW_F, 'FR'], [-1, SW_F, 'FL'], [1, SW_R, 'RR'], [-1, SW_R, 'RL']]) {
    const at = wheelAt(side, sw);
    solidPart('Tyre_' + tag, at(lathe(tyreProf, 72)), 'Rubber');
    solidPart('RimBarrel_' + tag, at(lathe(barrelProf, 56)), 'Alloy');
    solidPart('RimDish_' + tag, at(lathe([[0.020, 0.0], [0.020, 0.19]], 40)), 'Plastic');
    const spokes = [];
    for (let k = 0; k < 5; k++) for (const sg of [-1, 1]) {
      const ang = (72 * k + sg * 9) * Math.PI / 180;
      // a spoke: a box along the wheel's radial direction at that angle (the wheel axis is X)
      const sp = boxSolid(0.016, 0.136, 0.030);
      xf(sp, [sg * 11, 0, 0], [0.052, 0.118, 0]);
      const m = new THREE.Matrix4().makeRotationX(ang);
      const v = new THREE.Vector3();
      sp.verts = sp.verts.map(p => { v.set(p[0], p[1], p[2]).applyMatrix4(m); return [v.x, v.y, v.z]; });
      spokes.push(sp);
    }
    solidPart('RimSpokes_' + tag, at(merge(spokes)), 'Alloy');
    solidPart('HubCap_' + tag, at(lathe([[0.064, 0.0], [0.064, 0.030], [0.058, 0.040], [0.040, 0.044], [0.020, 0.0]], 32)), 'Chrome');
    const nuts = [];
    for (let k = 0; k < 5; k++) {
      const a = (72 * k + 36) * Math.PI / 180;
      const n = lathe([[0.052, 0.0], [0.052, 0.0085], [0.062, 0.0085], [0.062, 0.0]], 6);
      const m = new THREE.Matrix4().makeTranslation(0, 0.0575 * Math.cos(a), 0.0575 * Math.sin(a));
      const v = new THREE.Vector3();
      n.verts = n.verts.map(p => { v.set(p[0], p[1], p[2]).applyMatrix4(m); return [v.x, v.y, v.z]; });
      nuts.push(n);
    }
    solidPart('LugNuts_' + tag, at(merge(nuts)), 'Chrome');
    solidPart('BrakeDisc_' + tag, at(lathe([[-0.010, 0.040], [-0.010, 0.148], [0.012, 0.148], [0.012, 0.040]], 48)), 'Disc');
    const cal = boxSolid(0.052, 0.075, 0.100);
    xf(cal, [side > 0 ? 35 : -35, 0, 0], [-0.001, 0.115, 0]);
    solidPart('BrakeCaliper_' + tag, at(cal), 'Caliper');
  }

  // ---- details
  const sideX = s => xwT(s) * endfac(s) * 1.008;
  const box = (name, w, d, h, loc, mat, rot = [0, 0, 0]) => solidPart(name, boxSolid(w, d, h, rot, loc), mat);     // (w across, d along, h up)
  const ball = (name, rx, ry, rz, loc, mat) => solidPart(name, ballSolid(rx, ry, rz, loc), mat);
  const cyl = (name, r, depth, axis, loc, mat) => solidPart(name, cylSolid(r, depth, axis, loc), mat);
  const yf = Y(0), yr = Y(L);
  ball('FrontBadge', 0.040, 0.008, 0.032, [0, yf - 0.004, 0.612], 'Chrome');
  box('FrontPlate', 0.52, 0.012, 0.115, [0, yf - 0.006, 0.40], 'Plate');
  box('RearPlate', 0.47, 0.012, 0.100, [0, yr + 0.004, 0.76], 'Plate');
  box('TrunkBadge', 0.12, 0.008, 0.03, [0, yr + 0.003, 0.95], 'Chrome');
  cyl('ExhaustTip', 0.030, 0.12, 'y', [0.46, Y(L - 0.04), 0.335], 'Chrome');
  cyl('ExhaustInner', 0.024, 0.13, 'y', [0.46, Y(L - 0.039), 0.335], 'TrimBlack');
  for (const [sd, tg] of [[-1, 'L'], [1, 'R']]) {
    [1.47, 2.60, 3.53].forEach((sg, k) => { const zl = zlow(sg) + 0.03, zh = zbelt(sg) - 0.02; box('DoorLine' + (k + 1) + '_' + tg, 0.004, 0.0045, zh - zl, [sd * sideX(sg), Y(sg), (zh + zl) / 2], 'TrimBlack'); });
    [2.30, 3.17].forEach((sg, k) => box('DoorHandle' + (k + 1) + '_' + tg, 0.012, 0.15, 0.028, [sd * (sideX(sg) + 0.004), Y(sg), zbelt(sg) - 0.14], 'Chrome'));
    const sm = 1.62, xm = sd * (xwT(sm) + 0.105), zm = zbelt(sm) + 0.06;
    solidPart('MirrorHousing_' + tg, roundBox(0.075, 0.18, 0.095, 0.034, [xm, Y(sm), zm]), 'Paint');
    box('MirrorGlass_' + tg, 0.066, 0.006, 0.078, [xm - sd * 0.002, Y(sm) + 0.088, zm], 'Mirror');
    solidPart('MirrorBase_' + tg, roundBox(0.09, 0.07, 0.03, 0.012, [sd * (xwT(sm) + 0.03), Y(sm) - 0.02, zbelt(sm) + 0.015]), 'Plastic');
  }
  solidPart('SharkFinAntenna', roundBox(0.032, 0.15, 0.034, 0.013, [0, Y(3.10), ztop(3.10) + 0.006], [0, 0, 0]), 'Plastic');
  // ---- the interior, seen through the glass (left-hand drive; a dash with a full-width mesh vent strip, a floating screen, a hooded cluster, a console with the gear lever and cup holders, shaped seats)
  const R = (name, w, d, h, r, loc, mat, rot) => solidPart(name, roundBox(w, d, h, r, loc, rot || [0, 0, 0]), mat);
  const XD = -0.37;                                                     // the driver's centre line
  const ringProf = (R0, t) => Array.from({ length: 13 }, (_, k) => [t * Math.sin(2 * Math.PI * k / 12), R0 + t * Math.cos(2 * Math.PI * k / 12)]);
  // floor and carpet
  box('Floor', 1.50, 2.52, 0.012, [0, Y(2.72), 0.285], 'Carpet');
  box('FootwellFront', 1.40, 0.34, 0.34, [0, Y(1.68), 0.40], 'Carpet');
  // the dash: a soft top pad and a darker lower part, a vent strip across the whole width
  solidPart('DashPad', extrude([[1.50, 0.88], [1.82, 0.895], [1.94, 0.875], [1.99, 0.845], [2.00, 0.80], [1.98, 0.74], [1.50, 0.74]], -0.78, 0.78), 'DashTop');
  solidPart('DashLower', extrude([[1.98, 0.74], [1.97, 0.70], [1.90, 0.60], [1.78, 0.50], [1.50, 0.50], [1.50, 0.74]], -0.78, 0.78), 'Interior');
  box('DashVentStrip', 1.50, 0.012, 0.050, [0, Y(2.001), 0.775], 'Vent');
  for (let k = 0; k < 4; k++) box('DashVentSlat' + (k + 1), 1.46, 0.006, 0.0045, [0, Y(2.009), 0.757 + k * 0.0135], 'Chrome');
  box('DashTrimUpper', 1.50, 0.010, 0.006, [0, Y(2.003), 0.806], 'Chrome');
  box('DashTrimLower', 1.50, 0.010, 0.006, [0, Y(1.998), 0.745], 'Chrome');
  for (const sd of [-1, 1]) cyl('DashEndVent_' + (sd < 0 ? 'L' : 'R'), 0.032, 0.014, 'x', [sd * 0.775, Y(1.93), 0.80], 'Vent');
  // climate knobs and buttons on the lower centre
  for (const dx of [-0.075, 0, 0.075]) cyl('ClimateKnob' + (dx < 0 ? 'L' : dx > 0 ? 'R' : 'C'), 0.021, 0.022, 'y', [dx, Y(1.985), 0.695], 'Chrome');
  box('ClimateButtons', 0.30, 0.010, 0.020, [0, Y(1.972), 0.650], 'PianoBlack');
  // the floating touch screen with a few glowing tiles
  const scr = s => xf(s, [10, 0, 0], [0, Y(1.93), 0.995]);
  solidPart('ScreenBase', roundBox(0.11, 0.05, 0.05, 0.015, [0, Y(1.92), 0.915]), 'PianoBlack');
  solidPart('ScreenBezel', scr(boxSolid(0.262, 0.018, 0.160)), 'PianoBlack');
  solidPart('ScreenGlass', scr(boxSolid(0.240, 0.004, 0.138, [0, 0, 0], [0, 0.0095, 0])), 'ScreenGlass');
  const tile = (cx, cz, w, h) => boxSolid(w, 0.003, h, [0, 0, 0], [cx, 0.0118, cz]);
  solidPart('ScreenTilesBlue', scr(merge([tile(-0.075, 0.034, 0.070, 0.050), tile(0.075, 0.034, 0.070, 0.050)])), 'GlowBlue');
  solidPart('ScreenTilesTeal', scr(merge([tile(0, 0.034, 0.060, 0.050), tile(-0.075, -0.030, 0.070, 0.044)])), 'GlowTeal');
  solidPart('ScreenTilesAmber', scr(merge([tile(0.075, -0.030, 0.070, 0.044), tile(0, -0.030, 0.060, 0.044)])), 'GlowAmber');
  solidPart('ScreenStatusBar', scr(tile(0, 0.064, 0.220, 0.008)), 'GlowWhite');
  // the instrument cluster under a hood: two ring gauges, a needle each and a display between them
  const cl = s => xf(s, [10, 0, 0], [XD, Y(1.985), 0.845]);
  const ringAt = (dx, R0, t) => xf(xf(lathe(ringProf(R0, t), 36), [0, 0, 90], [0, 0, 0]), [0, 0, 0], [dx, 0.0105, 0]);
  solidPart('ClusterBezel', cl(boxSolid(0.350, 0.014, 0.125)), 'PianoBlack');
  solidPart('ClusterGlass', cl(boxSolid(0.330, 0.004, 0.105, [0, 0, 0], [0, 0.0085, 0])), 'ScreenGlass');
  solidPart('ClusterRings', cl(merge([ringAt(-0.098, 0.040, 0.0028), ringAt(0.098, 0.040, 0.0028)])), 'GlowWhite');
  solidPart('ClusterNeedles', cl(merge([boxSolid(0.003, 0.003, 0.034, [0, 40, 0], [-0.098 + 0.010, 0.0115, 0.011]), boxSolid(0.003, 0.003, 0.034, [0, -25, 0], [0.098 - 0.006, 0.0115, 0.013])])), 'GlowAmber');
  solidPart('ClusterDisplay', cl(boxSolid(0.075, 0.003, 0.058, [0, 0, 0], [0, 0.0105, 0])), 'GlowTeal');
  solidPart('ClusterHood', roundBox(0.380, 0.19, 0.050, 0.016, [XD, Y(1.915), 0.915]), 'DashTop');
  // the steering wheel: rim, hub, three spokes, column (the wheel is tilted back like a real one)
  const sw = s => xf(s, [20, 0, 0], [XD, Y(2.14), 0.745]);
  solidPart('SteeringRim', sw(xf(lathe(ringProf(0.178, 0.0165), 48), [0, 0, 90], [0, 0, 0])), 'Plastic');
  solidPart('SteeringHub', sw(roundBox(0.120, 0.052, 0.110, 0.024)), 'Plastic');
  solidPart('SteeringSpokes', sw(merge([roundBox(0.100, 0.020, 0.034, 0.010, [-0.100, 0, -0.012]), roundBox(0.100, 0.020, 0.034, 0.010, [0.100, 0, -0.012]), roundBox(0.040, 0.020, 0.110, 0.010, [0, 0, -0.090])])), 'Plastic');
  solidPart('SteeringBadge', sw(cylSolid(0.020, 0.006, 'y', [0, -0.027, 0])), 'Chrome');
  solidPart('SteeringButtons', sw(merge([boxSolid(0.040, 0.006, 0.030, [0, 0, 0], [-0.100, -0.011, -0.012]), boxSolid(0.040, 0.006, 0.030, [0, 0, 0], [0.100, -0.011, -0.012])])), 'Vent');
  solidPart('SteeringColumn', xf(cylSolid(0.032, 0.22, 'y', [0, 0, 0]), [14, 0, 0], [XD, Y(2.03), 0.68]), 'Plastic');
  // pedals and the foot rest
  box('PedalAccelerator', 0.050, 0.012, 0.150, [XD + 0.12, Y(1.88), 0.34], 'Pedal', [-28, 0, 0]);
  box('PedalBrake', 0.100, 0.014, 0.070, [XD - 0.015, Y(1.86), 0.37], 'Pedal', [-20, 0, 0]);
  box('FootRest', 0.130, 0.014, 0.075, [XD - 0.20, Y(1.93), 0.34], 'Pedal', [-35, 0, 0]);
  // the centre console: base, glossy top with the gear lever and two cup holders, the armrest lid
  R('ConsoleBase', 0.240, 0.95, 0.270, 0.022, [0, Y(2.47), 0.43], 'Interior');
  R('ConsoleTop', 0.226, 0.64, 0.032, 0.012, [0, Y(2.31), 0.572], 'PianoBlack');
  R('ConsoleArmrest', 0.205, 0.34, 0.072, 0.030, [0, Y(2.79), 0.612], 'Seat');
  R('ShifterPlate', 0.100, 0.150, 0.012, 0.005, [0, Y(2.17), 0.592], 'Vent');
  solidPart('ShifterLever', xf(cylSolid(0.010, 0.10, 'z', [0, 0, 0]), [-8, 0, 0], [0, Y(2.185), 0.650]), 'Chrome');
  solidPart('ShifterKnob', roundBox(0.036, 0.036, 0.050, 0.016, [0, Y(2.19), 0.715]), 'Plastic');
  for (const [k, s] of [[1, 2.42], [2, 2.53]]) { cyl('CupHolder' + k, 0.034, 0.008, 'z', [0, Y(s), 0.590], 'TrimBlack'); solidPart('CupRing' + k, xf(xf(lathe(ringProf(0.036, 0.003), 30), [0, 90, 0], [0, 0, 0]), [0, 0, 0], [0, Y(s), 0.592]), 'Chrome'); }
  box('ConsoleSwitches', 0.120, 0.050, 0.008, [0, Y(2.07), 0.592], 'GlowWhite');
  // seats: a cushion with bolsters and a lighter centre, a back with bolsters, a headrest on two posts
  const seat = (name, x, yc, yb, w, hw) => {
    R(name + 'Cushion', w, 0.58, 0.130, 0.045, [x, Y(yc), 0.415], 'Seat');
    R(name + 'CushionInsert', w - 0.18, 0.46, 0.022, 0.010, [x, Y(yc + 0.02), 0.484], 'SeatInsert');
    for (const b of [-1, 1]) R(name + 'CushionBolster' + (b < 0 ? 'A' : 'B'), 0.075, 0.50, 0.085, 0.030, [x + b * (w / 2 - 0.035), Y(yc + 0.01), 0.470], 'Seat');
    const base = s => xf(xf(s, [-12, 0, 0], [0, 0, 0]), [0, 0, 0], [x, Y(yb), 0.47]);
    solidPart(name + 'Back', base(roundBox(w, 0.12, 0.54, 0.050, [0, 0, 0.25])), 'Seat');
    solidPart(name + 'BackInsert', base(roundBox(w - 0.18, 0.02, 0.40, 0.010, [0, -0.062, 0.24])), 'SeatInsert');
    for (const b of [-1, 1]) solidPart(name + 'BackBolster' + (b < 0 ? 'A' : 'B'), base(roundBox(0.070, 0.105, 0.46, 0.028, [b * (w / 2 - 0.035), -0.030, 0.22])), 'Seat');
    solidPart(name + 'Headrest', base(roundBox(hw, 0.10, 0.150, 0.040, [0, 0.002, 0.625])), 'Seat');
    solidPart(name + 'HeadrestPosts', base(merge([cylSolid(0.007, 0.07, 'z', [-0.05, 0, 0.545]), cylSolid(0.007, 0.07, 'z', [0.05, 0, 0.545])])), 'Chrome');
  };
  seat('SeatL', -0.37, 2.33, 2.62, 0.50, 0.21);
  seat('SeatR', 0.37, 2.33, 2.62, 0.50, 0.21);
  // the rear bench: one cushion, one back, three headrests
  R('RearCushion', 1.34, 0.52, 0.130, 0.050, [0, Y(3.20), 0.415], 'Seat');
  R('RearCushionInsert', 1.12, 0.42, 0.022, 0.010, [0, Y(3.21), 0.484], 'SeatInsert');
  const rb = s => xf(xf(s, [-14, 0, 0], [0, 0, 0]), [0, 0, 0], [0, Y(3.50), 0.47]);
  solidPart('RearBack', rb(roundBox(1.34, 0.12, 0.50, 0.050, [0, 0, 0.23])), 'Seat');
  solidPart('RearBackInsert', rb(roundBox(1.12, 0.02, 0.36, 0.010, [0, -0.062, 0.22])), 'SeatInsert');
  for (const [k, dx] of [['A', -0.37], ['B', 0], ['C', 0.37]]) solidPart('RearHeadrest' + k, rb(roundBox(0.19, 0.09, 0.12, 0.035, [dx, 0.002, 0.555])), 'Seat');
  box('ParcelShelf', 1.28, 0.34, 0.015, [0, Y(3.78), 0.93], 'DashTop');
  // door cards, armrests, inner handles
  for (const [sd, tg] of [[-1, 'L'], [1, 'R']]) {
    const xi = sd * 0.795;
    R('DoorCardFront_' + tg, 0.050, 1.00, 0.50, 0.018, [xi, Y(2.03), 0.66], 'DoorCard');
    R('DoorCardRear_' + tg, 0.050, 0.86, 0.50, 0.018, [xi, Y(3.12), 0.66], 'DoorCard');
    R('DoorArmrestFront_' + tg, 0.075, 0.42, 0.040, 0.016, [xi - sd * 0.030, Y(2.20), 0.735], 'Seat');
    R('DoorArmrestRear_' + tg, 0.075, 0.36, 0.040, 0.016, [xi - sd * 0.030, Y(3.15), 0.735], 'Seat');
    box('DoorInnerHandleFront_' + tg, 0.030, 0.13, 0.020, [xi - sd * 0.040, Y(1.82), 0.84], 'Chrome');
    box('DoorInnerHandleRear_' + tg, 0.030, 0.13, 0.020, [xi - sd * 0.040, Y(2.92), 0.84], 'Chrome');
    box('DoorSwitches_' + tg, 0.040, 0.16, 0.012, [xi - sd * 0.032, Y(2.00), 0.77], 'Vent');
  }
  // the roof lining, sun visors, and the rear-view mirror
  D('Headliner', 'top', [[-0.60, Y(2.46)], [-0.60, Y(3.36)], [0.60, Y(3.36)], [0.60, Y(2.46)]], 'Headliner', 0.02, -0.045);
  for (const sd of [-1, 1]) box('SunVisor_' + (sd < 0 ? 'L' : 'R'), 0.36, 0.20, 0.020, [sd * 0.37, Y(2.52), 1.360], 'Headliner');
  solidPart('RearViewMirror', roundBox(0.260, 0.035, 0.075, 0.016, [0, Y(2.30), 1.300]), 'Plastic');
  box('RearViewMirrorGlass', 0.240, 0.004, 0.058, [0, Y(2.30) + 0.019, 1.300], 'Mirror');
  cyl('RearViewMirrorStalk', 0.008, 0.07, 'z', [0, Y(2.30), 1.355], 'Plastic');
  return parts;
}
