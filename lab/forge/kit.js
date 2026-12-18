// kit.js: Forge3D's solid-modelling kit for models made by code (the treasure chest, and whatever is built after it).
//
// A Solid is { verts: [[x, y, z], ...], faces: [{ v: [i, j, k, ...] }, ...] }. This file is pure maths (no three.js), so the tests run it in Node.
// Units are metres. X is across, Y is up, Z is toward the viewer: the front of an object faces +Z.
// Every closed shape the kit makes comes out oriented outward (toMesh in solidmesh.js checks the volume once more before it hands a solid to the app).
// Shapes that share vertices shade smoothly (round boxes, lathes, balls); box() and flat() give every face its own vertices for crisp edges.
//
//   box(w, h, d)                              crisp box, centred on the origin
//   roundBox(w, h, d, r)                      every edge rounded by r, smooth
//   cylinder(r, h, seg, { axis, r2 })         closed cylinder or cone frustum, along 'x' | 'y' | 'z'
//   lathe(profile, seg)                       revolve a [[radius, y], ...] profile about Y (a ring, a bowl, a bottle)
//   ball(rx, ry, rz, seg, rings)  dome(r, seg)  torus(R, r, seg, rings)
//   prism(poly, a0, a1, plane)                a convex outline pushed from a0 to a1 ('zy' along X, 'xy' along Z, 'xz' along Y)
//   sweep(profile, path, { up })              a cross-section pulled along a 3D path (straps, bands, rails, hoops)
//   ellipsePath(x, cy, cz, a, b, t0, t1, n, off)   points on an ellipse in the YZ plane (a lid's arch), optionally pushed outward by off
//   xf(s, { rot, loc, scale })  about(s, axis, deg, pivot)  aimY(s, normal, loc)   move a solid (rot is degrees, X then Y then Z)
//   merge([...])  flat(s)  orient(s)  volume(s)  mound(...)  rng(seed)
export const D2R = Math.PI / 180;

// ------------------------------------------------------------------------------------------------------------------------------ small vector helpers
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// a small deterministic random generator (mulberry32): the same seed always gives the same chest
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------------------------------------------------------------------ orientation and moves
export function volume(s) {
  let v = 0;
  for (const f of s.faces) for (let i = 1; i + 1 < f.v.length; i++) {
    const a = s.verts[f.v[0]], b = s.verts[f.v[i]], c = s.verts[f.v[i + 1]];
    v += dot(a, cross(b, c)) / 6;
  }
  return v;
}
// make every face of a connected surface wind the same way (neighbouring faces must walk their shared edge in opposite directions)
export function consistent(s) {
  // vertices that sit in the same place count as one (a cylinder's cap has its own ring, but it meets the side along the same edge)
  const wid = [], at = new Map();
  for (const v of s.verts) {
    const k = Math.round(v[0] * 1e5) + ',' + Math.round(v[1] * 1e5) + ',' + Math.round(v[2] * 1e5);
    if (!at.has(k)) at.set(k, at.size);
    wid.push(at.get(k));
  }
  const F = s.faces, key = (a, b) => (a < b ? a + ',' + b : b + ',' + a), edgeFaces = new Map();
  F.forEach((f, fi) => {
    const n = f.v.length;
    for (let i = 0; i < n; i++) {
      const a = wid[f.v[i]], b = wid[f.v[(i + 1) % n]];
      if (a === b) continue;
      const k = key(a, b);
      if (!edgeFaces.has(k)) edgeFaces.set(k, []);
      edgeFaces.get(k).push(fi);
    }
  });
  const seen = new Uint8Array(F.length);
  for (let start = 0; start < F.length; start++) {
    if (seen[start]) continue;
    seen[start] = 1;
    const stack = [start];
    while (stack.length) {
      const fi = stack.pop(), f = F[fi], n = f.v.length;
      for (let i = 0; i < n; i++) {
        const a = wid[f.v[i]], b = wid[f.v[(i + 1) % n]];
        if (a === b) continue;
        for (const gj of edgeFaces.get(key(a, b))) {
          if (gj === fi || seen[gj]) continue;
          const g = F[gj], m = g.v.length;
          let same = false;
          for (let k = 0; k < m; k++) if (wid[g.v[k]] === a && wid[g.v[(k + 1) % m]] === b) same = true;
          if (same) g.v.reverse();
          seen[gj] = 1;
          stack.push(gj);
        }
      }
    }
  }
  return s;
}
// outward faces: consistent winding first, then turn the whole solid round if its volume came out negative
export function orient(s) {
  consistent(s);
  if (volume(s) < 0) for (const f of s.faces) f.v.reverse();
  return s;
}
function rotMat(rot) {          // Rz * Ry * Rx: about X first, then Y, then Z (degrees)
  const [rx, ry, rz] = rot.map(a => a * D2R);
  const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
}
export function xf(s, { rot = [0, 0, 0], loc = [0, 0, 0], scale = 1 } = {}) {
  const sc = typeof scale === 'number' ? [scale, scale, scale] : scale;
  const M = rotMat(rot);
  s.verts = s.verts.map(([x, y, z]) => {
    x *= sc[0]; y *= sc[1]; z *= sc[2];
    return [M[0][0] * x + M[0][1] * y + M[0][2] * z + loc[0], M[1][0] * x + M[1][1] * y + M[1][2] * z + loc[1], M[2][0] * x + M[2][1] * y + M[2][2] * z + loc[2]];
  });
  if (sc[0] * sc[1] * sc[2] < 0) for (const f of s.faces) f.v.reverse();   // a mirror turns the faces inside out
  return s;
}
// turn a solid round an axis ('x' | 'y' | 'z') through a pivot point (a lid on its hinge)
export function about(s, axis, deg, pivot = [0, 0, 0]) {
  const r = axis === 'x' ? [deg, 0, 0] : axis === 'y' ? [0, deg, 0] : [0, 0, deg];
  xf(s, { loc: mul(pivot, -1) });
  xf(s, { rot: r });
  xf(s, { loc: pivot });
  return s;
}
// stand a solid that was built pointing up (+Y) so it points along `normal` instead, and put it at `loc` (a rivet on a curved strap)
export function aimY(s, normal, loc = [0, 0, 0]) {
  const n = norm(normal), up = [0, 1, 0];
  const c = cross(up, n), d = dot(up, n);
  let rot;
  if (len(c) < 1e-9) rot = d > 0 ? [0, 0, 0] : [180, 0, 0];
  else {
    // Rodrigues: rotate about axis c/|c| by angle acos(d); expressed as a matrix applied to every vertex
    const k = norm(c), ang = Math.acos(Math.max(-1, Math.min(1, d))), co = Math.cos(ang), si = Math.sin(ang), t = 1 - co;
    const R = [
      [co + k[0] * k[0] * t, k[0] * k[1] * t - k[2] * si, k[0] * k[2] * t + k[1] * si],
      [k[1] * k[0] * t + k[2] * si, co + k[1] * k[1] * t, k[1] * k[2] * t - k[0] * si],
      [k[2] * k[0] * t - k[1] * si, k[2] * k[1] * t + k[0] * si, co + k[2] * k[2] * t],
    ];
    s.verts = s.verts.map(p => [R[0][0] * p[0] + R[0][1] * p[1] + R[0][2] * p[2] + loc[0], R[1][0] * p[0] + R[1][1] * p[1] + R[1][2] * p[2] + loc[1], R[2][0] * p[0] + R[2][1] * p[1] + R[2][2] * p[2] + loc[2]]);
    return s;
  }
  return xf(s, { rot, loc });
}
export function merge(list) {
  const verts = [], faces = [];
  for (const s of list) {
    if (!s) continue;
    const base = verts.length;
    for (const v of s.verts) verts.push(v);
    for (const f of s.faces) faces.push({ v: f.v.map(i => i + base) });
  }
  return { verts, faces };
}
// every face gets its own vertices: crisp edges
export function flat(s) {
  const verts = [], faces = [];
  for (const f of s.faces) { const b = verts.length; for (const i of f.v) verts.push(s.verts[i].slice()); faces.push({ v: f.v.map((_, k) => b + k) }); }
  return { verts, faces };
}

// ------------------------------------------------------------------------------------------------------------------------------ primitives
export function box(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2;
  const verts = [[-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z], [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]];
  const faces = [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6], [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]].map(v => ({ v }));
  return flat(orient({ verts, faces }));
}

// a box with every edge rounded by r (smooth shading); w across, h up, d deep
export function roundBox(w, h, d, r, steps = 3) {
  const he = [w / 2, h / 2, d / 2];
  r = Math.min(r, he[0] * 0.98, he[1] * 0.98, he[2] * 0.98);
  // sample positions along a face: a flat middle, and near each edge steps of equal angle (a tan spacing) over the 45 degrees the face covers
  const T = e => {
    const hi = [];
    for (let i = 0; i <= steps; i++) hi.push(e - r + r * Math.tan((Math.PI / 4) * (i / steps)));
    const lo = hi.map(v => -v).reverse();
    const out = [];
    for (const v of [...lo, ...hi]) if (!out.length || v - out[out.length - 1] > 1e-7) out.push(v);
    return out;
  };
  const verts = [], faces = [], seen = new Map();
  const vtx = p => {
    const q = p.map((c, k) => Math.max(-(he[k] - r), Math.min(he[k] - r, c)));
    const df = p.map((c, k) => c - q[k]), l = Math.hypot(df[0], df[1], df[2]);
    const v = l < 1e-9 ? p : q.map((c, k) => c + (df[k] / l) * r);
    const key = v.map(c => Math.round(c * 1e6)).join(',');
    if (!seen.has(key)) { seen.set(key, verts.length); verts.push(v); }
    return seen.get(key);
  };
  for (let k = 0; k < 3; k++) for (const sg of [-1, 1]) {
    const u = (k + 1) % 3, v = (k + 2) % 3, Tu = T(he[u]), Tv = T(he[v]);
    for (let i = 0; i + 1 < Tu.length; i++) for (let j = 0; j + 1 < Tv.length; j++) {
      const at = (a, b) => { const p = [0, 0, 0]; p[k] = sg * he[k]; p[u] = a; p[v] = b; return vtx(p); };
      const q = [at(Tu[i], Tv[j]), at(Tu[i + 1], Tv[j]), at(Tu[i + 1], Tv[j + 1]), at(Tu[i], Tv[j + 1])];
      faces.push({ v: sg > 0 ? q : q.reverse() });
    }
  }
  return orient({ verts, faces });
}

// revolve a [[radius, y], ...] profile (bottom to top) about the Y axis; a first or last radius above 0 gets a flat cap
export function lathe(prof, seg = 32) {
  const verts = [], faces = [], rows = [];
  for (const [r, y] of prof) {
    if (r <= 1e-9) { const c = verts.push([0, y, 0]) - 1; rows.push(new Array(seg).fill(c)); }
    else rows.push(Array.from({ length: seg }, (_, i) => verts.push([r * Math.cos((2 * Math.PI * i) / seg), y, r * Math.sin((2 * Math.PI * i) / seg)]) - 1));
  }
  for (let j = 0; j + 1 < prof.length; j++) for (let i = 0; i < seg; i++) {
    const q = [];
    for (const v of [rows[j][i], rows[j + 1][i], rows[j + 1][(i + 1) % seg], rows[j][(i + 1) % seg]]) if (!q.includes(v)) q.push(v);
    if (q.length >= 3) faces.push({ v: q });
  }
  const cap = (j, flip) => {
    if (prof[j][0] <= 1e-9) return;
    const y = prof[j][1], r = prof[j][0];
    const ring = Array.from({ length: seg }, (_, i) => verts.push([r * Math.cos((2 * Math.PI * i) / seg), y, r * Math.sin((2 * Math.PI * i) / seg)]) - 1);
    faces.push({ v: flip ? ring.slice().reverse() : ring });
  };
  cap(0, true); cap(prof.length - 1, false);
  return orient({ verts, faces });
}

// a closed cylinder (or a frustum when r2 is given) along 'x' | 'y' | 'z'; smooth sides, flat caps
export function cylinder(r, h, seg = 24, { axis = 'y', r2 = r } = {}) {
  const s = lathe([[r, -h / 2], [r2, h / 2]], seg);
  if (axis === 'x') xf(s, { rot: [0, 0, -90] });
  else if (axis === 'z') xf(s, { rot: [90, 0, 0] });
  return s;
}
export function ball(rx = 0.5, ry = rx, rz = rx, seg = 20, rings = 12) {
  const prof = [];
  for (let j = 0; j <= rings; j++) { const a = -Math.PI / 2 + (Math.PI * j) / rings; prof.push([Math.max(0, Math.cos(a)), Math.sin(a)]); }
  prof[0][0] = 0; prof[rings][0] = 0;
  return xf(lathe(prof, seg), { scale: [rx, ry, rz] });
}
// half a ball with a flat base on y = 0 (a rivet head)
export function dome(r, seg = 10, rings = 3) {
  const prof = [[r, 0]];
  for (let j = 1; j <= rings; j++) { const a = (Math.PI / 2) * (j / rings); prof.push([r * Math.cos(a), r * Math.sin(a)]); }
  prof[rings][0] = 0;
  return lathe(prof, seg);
}
export function torus(R = 0.5, r = 0.1, seg = 28, rings = 12) {
  const verts = [], faces = [];
  for (let i = 0; i < seg; i++) for (let j = 0; j < rings; j++) {
    const u = (2 * Math.PI * i) / seg, v = (2 * Math.PI * j) / rings;
    verts.push([(R + r * Math.cos(v)) * Math.cos(u), r * Math.sin(v), (R + r * Math.cos(v)) * Math.sin(u)]);
  }
  for (let i = 0; i < seg; i++) for (let j = 0; j < rings; j++) {
    const a = i * rings + j, b = ((i + 1) % seg) * rings + j, c = ((i + 1) % seg) * rings + (j + 1) % rings, d = i * rings + (j + 1) % rings;
    faces.push({ v: [a, b, c, d] });
  }
  return orient({ verts, faces });
}

// a convex outline pushed along one axis. plane 'zy': poly points are [z, y], pushed along X from a0 to a1; 'xy': [x, y] along Z; 'xz': [x, z] along Y
export function prism(poly, a0, a1, plane = 'zy') {
  const map = (p, a) => plane === 'zy' ? [a, p[1], p[0]] : plane === 'xy' ? [p[0], p[1], a] : [p[0], a, p[1]];
  const n = poly.length, verts = [], faces = [];
  for (const a of [a0, a1]) for (const p of poly) verts.push(map(p, a));
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; faces.push({ v: [i, j, n + j, n + i] }); }
  faces.push({ v: Array.from({ length: n }, (_, i) => n - 1 - i) });
  faces.push({ v: Array.from({ length: n }, (_, i) => n + i) });
  return flat(orient({ verts, faces }));
}

// pull a cross-section along a 3D path. profile: [[a, b], ...] convex outline (a across the strip, b out of the surface); path: [[x, y, z], ...];
// up: the direction the strip's width follows (a strap over a lid arch runs across X, so up = [1, 0, 0]). Surface normal = up x tangent.
export function sweep(profile, path, { up = [1, 0, 0], caps = true, smooth = false, along = false } = {}) {
  const n = path.length, m = profile.length, verts = [], faces = [];
  const frames = path.map((p, i) => {
    const T = norm(sub(path[Math.min(n - 1, i + 1)], path[Math.max(0, i - 1)]));
    let S = sub(up, mul(T, dot(up, T)));
    S = len(S) < 1e-6 ? norm(cross(T, [0, 0, 1])) : norm(S);
    const N = cross(S, T);
    return { p, S, N };
  });
  const at = (i, k) => { const f = frames[i], [a, b] = profile[k]; return add(f.p, add(mul(f.S, a), mul(f.N, b))); };
  if (along) {
    // smooth along the path, crisp across the profile: each profile edge gets its own strip of vertices, shared from ring to ring
    for (let k = 0; k < m; k++) {
      const k2 = (k + 1) % m, base = verts.length;
      for (let i = 0; i < n; i++) { verts.push(at(i, k)); verts.push(at(i, k2)); }
      for (let i = 0; i + 1 < n; i++) faces.push({ v: [base + 2 * i, base + 2 * (i + 1), base + 2 * (i + 1) + 1, base + 2 * i + 1] });
    }
    if (caps) {
      for (const i of [0, n - 1]) {
        const ring = Array.from({ length: m }, (_, k) => verts.push(at(i, k)) - 1);
        faces.push({ v: i === 0 ? ring.slice().reverse() : ring });
      }
    }
    return orient({ verts, faces });
  }
  for (let i = 0; i < n; i++) for (let k = 0; k < m; k++) verts.push(at(i, k));
  for (let i = 0; i + 1 < n; i++) for (let k = 0; k < m; k++) {
    const k2 = (k + 1) % m;
    faces.push({ v: [i * m + k, (i + 1) * m + k, (i + 1) * m + k2, i * m + k2] });
  }
  if (caps) {
    faces.push({ v: Array.from({ length: m }, (_, k) => m - 1 - k) });
    faces.push({ v: Array.from({ length: m }, (_, k) => (n - 1) * m + k) });
  }
  const sol = orient({ verts, faces });
  return smooth ? sol : flat(sol);
}
// a rounded-rectangle cross-section for straps and rails: w wide, t thick, corners chamfered by c (convex, counter-clockwise)
export function stripProfile(w, t, c = 0.003) {
  const x = w / 2, c2 = Math.min(c, x * 0.9, t * 0.45);
  return [[-x + c2, 0], [x - c2, 0], [x, c2], [x, t - c2], [x - c2, t], [-x + c2, t], [-x, t - c2], [-x, c2]];
}
// points on an ellipse in the plane x = const: z = cz + a cos(t), y = cy + b sin(t); t = 0 is the front (+Z), 90 is the top, 180 is the back
export function ellipsePath(x, cy, cz, a, b, t0, t1, n = 24, off = 0) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = (t0 + (t1 - t0) * (i / n)) * D2R;
    let z = cz + a * Math.cos(t), y = cy + b * Math.sin(t);
    if (off) { const nz = Math.cos(t) / a, ny = Math.sin(t) / b, l = Math.hypot(nz, ny); z += (nz / l) * off; y += (ny / l) * off; }
    pts.push([x, y, z]);
  }
  return pts;
}

// ------------------------------------------------------------------------------------------------------------------------------ a heap (treasure, grain, sand)
function hash2(i, j, seed) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function vnoise(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(i, j, seed), b = hash2(i + 1, j, seed), c = hash2(i, j + 1, seed), d = hash2(i + 1, j + 1, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
// height of the heap at (x, z) for a heap of half sizes rx, rz and height h
export function heapHeight(x, z, rx, rz, h, seed = 3) {
  const u = x / rx, v = z / rz, r2 = u * u + v * v;
  if (r2 >= 1) return 0;
  const body = Math.pow(1 - r2, 1.15);
  const lumpy = 0.78 + 0.34 * vnoise(u * 3.2 + 7, v * 3.2 + 3, seed) + 0.10 * vnoise(u * 9 + 1, v * 9 + 5, seed + 1);
  return h * body * lumpy;
}
// a closed lumpy mound on y = 0, round in plan (rings of vertices out from the middle, so it has no square edge): res rings, `sectors` round the edge
export function mound(rx, rz, h, res = 24, seed = 3, floor = 0.004, sectors = 64) {
  const verts = [[0, floor + heapHeight(0, 0, rx, rz, h, seed), 0]], faces = [];
  const top = (ri, si) => 1 + (ri - 1) * sectors + (((si % sectors) + sectors) % sectors);
  for (let ri = 1; ri <= res; ri++) for (let si = 0; si < sectors; si++) {
    const rho = ri / res, phi = (2 * Math.PI * si) / sectors, x = rx * rho * Math.cos(phi), z = rz * rho * Math.sin(phi);
    verts.push([x, floor + heapHeight(x, z, rx, rz, h, seed), z]);
  }
  for (let si = 0; si < sectors; si++) faces.push({ v: [0, top(1, si), top(1, si + 1)] });
  for (let ri = 1; ri < res; ri++) for (let si = 0; si < sectors; si++) faces.push({ v: [top(ri, si), top(ri + 1, si), top(ri + 1, si + 1), top(ri, si + 1)] });
  // the skirt down to y = 0 and the flat base
  const base = verts.length;
  for (let si = 0; si < sectors; si++) { const v = verts[top(res, si)]; verts.push([v[0], 0, v[2]]); }
  const centre = verts.push([0, 0, 0]) - 1;
  for (let si = 0; si < sectors; si++) {
    faces.push({ v: [top(res, si), top(res, si + 1), base + ((si + 1) % sectors), base + si] });
    faces.push({ v: [centre, base + ((si + 1) % sectors), base + si] });
  }
  return orient({ verts, faces });
}

// ------------------------------------------------------------------------------------------------------------------------------ texture coordinates
// Wood grain should run along the board. grainUV gives every vertex a (u, v) where u follows the board's long axis ('x' | 'y' | 'z') on every side face
// (the engine's own automatic mapping ignores which way a board runs). scale: texture repeats per metre. The solid carries the result as s.uv.
export function grainUV(s, axis = 'x', scale = 1.6) {
  const nrm = s.verts.map(() => [0, 0, 0]);
  for (const f of s.faces) {
    let nx = 0, ny = 0, nz = 0;
    const m = f.v.length;
    for (let i = 0; i < m; i++) {
      const a = s.verts[f.v[i]], b = s.verts[f.v[(i + 1) % m]];
      nx += (a[1] - b[1]) * (a[2] + b[2]); ny += (a[2] - b[2]) * (a[0] + b[0]); nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    for (const i of f.v) { nrm[i][0] += nx; nrm[i][1] += ny; nrm[i][2] += nz; }
  }
  const L = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  s.uv = s.verts.map((p, i) => {
    const q = nrm[i], ax = Math.abs(q[0]), ay = Math.abs(q[1]), az = Math.abs(q[2]);
    const dom = ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    const tang = [0, 1, 2].filter(k => k !== dom);
    let u, v;
    if (tang.includes(L)) { u = p[L]; v = p[tang.find(k => k !== L)]; } else { u = p[tang[0]]; v = p[tang[1]]; }
    return [u * scale, v * scale];
  });
  return s;
}
