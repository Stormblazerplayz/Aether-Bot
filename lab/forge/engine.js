// Forge3D web engine — geometry + a BSP CSG kernel, ported from the C# Forge3D.Core so the
// browser UI makes the SAME shapes (e.g. a real hollow mug) the desktop engine does.
import * as THREE from 'three';

// ---------------------------------------------------------------- Mesh
export class Mesh {
  constructor(vertices = [], indices = [], uv = null) {
    this.vertices = vertices;   // THREE.Vector3[]
    this.indices = indices;     // number[] (consecutive triples)
    this.uv = uv;               // optional texture coordinates, a flat Float32Array (u, v per vertex): a model made by code can run wood grain along each board
    this.smooth = 0;            // 0 = shade as the indices say; > 0 = a crease angle in degrees: faces meeting at less than this are shaded smooth, sharper edges stay crisp (a cut part is made of loose triangles, which would otherwise show every facet)
  }
  get triangleCount() { return this.indices.length / 3; }
  clone() { const m = new Mesh(this.vertices.map(v => v.clone()), this.indices.slice(), this.uv ? this.uv.slice() : null); m.smooth = this.smooth; return m; }

  // the same surface with vertices at the same spot merged into one (a cut part is made of loose triangles, so this shrinks it a lot); drops texture coordinates
  welded(eps = 1e-5) {
    const map = new Map(), vertices = [], remap = new Int32Array(this.vertices.length);
    const k = x => Math.round(x / eps);
    this.vertices.forEach((v, i) => {
      const key = k(v.x) + ',' + k(v.y) + ',' + k(v.z);
      let w = map.get(key);
      if (w === undefined) { w = vertices.length; map.set(key, w); vertices.push(v.clone()); }
      remap[i] = w;
    });
    const indices = [];
    for (let i = 0; i < this.indices.length; i += 3) {
      const a = remap[this.indices[i]], b = remap[this.indices[i + 1]], c = remap[this.indices[i + 2]];
      if (a !== b && b !== c && a !== c) indices.push(a, b, c);
    }
    const m = new Mesh(vertices, indices); m.smooth = this.smooth; return m;
  }

  // the same surface as loose triangles (three vertices each, none shared): what texture coordinates that differ face by face (wood grain) need
  loose() {
    const vertices = [], indices = [];
    for (let i = 0; i < this.indices.length; i++) { vertices.push(this.vertices[this.indices[i]].clone()); indices.push(i); }
    const m = new Mesh(vertices, indices); m.smooth = this.smooth; return m;
  }

  // BufferGeometry with creased normals: one entry per triangle corner; a corner takes the average of the faces at its spot that lie within the crease angle of its own face
  _creaseGeometry() {
    const P = this.vertices, I = this.indices, nT = I.length / 3;
    const cosC = Math.cos(this.smooth * Math.PI / 180);
    const wid = new Int32Array(P.length), map = new Map();
    P.forEach((v, i) => {
      const key = Math.round(v.x * 1e4) + ',' + Math.round(v.y * 1e4) + ',' + Math.round(v.z * 1e4);
      let w = map.get(key); if (w === undefined) { w = map.size; map.set(key, w); }
      wid[i] = w;
    });
    const fn = new Float32Array(nT * 3), fu = new Float32Array(nT * 3), at = Array.from({ length: map.size }, () => []);
    for (let f = 0; f < nT; f++) {
      const a = P[I[f * 3]], b = P[I[f * 3 + 1]], c = P[I[f * 3 + 2]];
      const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz);
      fn[f * 3] = nx; fn[f * 3 + 1] = ny; fn[f * 3 + 2] = nz;
      if (len > 1e-20) { fu[f * 3] = nx / len; fu[f * 3 + 1] = ny / len; fu[f * 3 + 2] = nz / len; }
      for (let k = 0; k < 3; k++) at[wid[I[f * 3 + k]]].push(f);
    }
    const pos = new Float32Array(nT * 9), nor = new Float32Array(nT * 9), uv = new Float32Array(nT * 6);
    const ownUv = this.uv && this.uv.length === P.length * 2;
    for (let f = 0; f < nT; f++) {
      const fx = fu[f * 3], fy = fu[f * 3 + 1], fz = fu[f * 3 + 2];
      for (let k = 0; k < 3; k++) {
        const vi = I[f * 3 + k], o = f * 9 + k * 3, v = P[vi];
        pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z;
        let sx = 0, sy = 0, sz = 0;
        for (const g of at[wid[vi]]) {
          if (fu[g * 3] * fx + fu[g * 3 + 1] * fy + fu[g * 3 + 2] * fz > cosC) { sx += fn[g * 3]; sy += fn[g * 3 + 1]; sz += fn[g * 3 + 2]; }
        }
        let l = Math.hypot(sx, sy, sz);
        if (l < 1e-20) { sx = fx; sy = fy; sz = fz; l = Math.hypot(sx, sy, sz); }
        if (l < 1e-20) { sx = 0; sy = 1; sz = 0; l = 1; }
        nor[o] = sx / l; nor[o + 1] = sy / l; nor[o + 2] = sz / l;
        const u = f * 6 + k * 2;
        if (ownUv) { uv[u] = this.uv[vi * 2]; uv[u + 1] = this.uv[vi * 2 + 1]; }
        else {
          const ax = Math.abs(nor[o]), ay = Math.abs(nor[o + 1]), az = Math.abs(nor[o + 2]);
          if (ay >= ax && ay >= az) { uv[u] = v.x * 2.4; uv[u + 1] = v.z * 2.4; }
          else if (ax >= ay && ax >= az) { uv[u] = v.z * 2.4; uv[u + 1] = v.y * 2.4; }
          else { uv[u] = v.x * 2.4; uv[u + 1] = v.y * 2.4; }
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('uv2', new THREE.BufferAttribute(uv.slice(), 2));
    return g;
  }
  transform(m) { for (const v of this.vertices) v.applyMatrix4(m); return this; }

  signedVolume() {
    let vol = 0;
    for (let i = 0; i < this.indices.length; i += 3) {
      const a = this.vertices[this.indices[i]];
      const b = this.vertices[this.indices[i + 1]];
      const c = this.vertices[this.indices[i + 2]];
      vol += a.dot(new THREE.Vector3().crossVectors(b, c)) / 6;
    }
    return vol;
  }

  toGeometry() {
    if (this.smooth > 0) return this._creaseGeometry();
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(this.vertices.length * 3);
    this.vertices.forEach((v, i) => { pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z; });
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(this.indices);
    g.computeVertexNormals();
    const nor = g.getAttribute('normal');
    if (this.uv && this.uv.length === this.vertices.length * 2) {      // the model brought its own texture coordinates
      g.setAttribute('uv', new THREE.BufferAttribute(Float32Array.from(this.uv), 2));
      g.setAttribute('uv2', new THREE.BufferAttribute(Float32Array.from(this.uv), 2));
      return g;
    }
    const uv = new Float32Array(this.vertices.length * 2);
    for (let i = 0; i < this.vertices.length; i++) {
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
      let u, v;
      if (ay >= ax && ay >= az) { u = x; v = z; }
      else if (ax >= ay && ax >= az) { u = z; v = y; }
      else { u = x; v = y; }
      uv[i * 2] = u * 2.4;
      uv[i * 2 + 1] = v * 2.4;
    }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('uv2', new THREE.BufferAttribute(uv.slice(), 2));
    return g;
  }

  static fromPacked(verts, indices) {
    const vertices = [];
    for (let i = 0; i + 2 < verts.length; i += 3) vertices.push(V(verts[i], verts[i + 1], verts[i + 2]));
    return ensureOutward(new Mesh(vertices, indices.slice()));
  }

  toObj(name = 'Forge3D') {
    const lines = [`# ${name}`, `# ${this.vertices.length} verts, ${this.triangleCount} tris`];
    for (const v of this.vertices) lines.push(`v ${v.x} ${v.y} ${v.z}`);
    for (let i = 0; i < this.indices.length; i += 3)
      lines.push(`f ${this.indices[i] + 1} ${this.indices[i + 1] + 1} ${this.indices[i + 2] + 1}`);
    return lines.join('\n') + '\n';
  }

  toStl(name = 'Forge3D') {
    const lines = [`solid ${name.replace(/\s+/g, '_')}`];
    for (let i = 0; i < this.indices.length; i += 3) {
      const a = this.vertices[this.indices[i]], b = this.vertices[this.indices[i + 1]], c = this.vertices[this.indices[i + 2]];
      const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
      if (n.lengthSq() > 1e-20) n.normalize(); else n.set(0, 1, 0);
      lines.push(`  facet normal ${n.x} ${n.y} ${n.z}`);
      lines.push('    outer loop');
      lines.push(`      vertex ${a.x} ${a.y} ${a.z}`);
      lines.push(`      vertex ${b.x} ${b.y} ${b.z}`);
      lines.push(`      vertex ${c.x} ${c.y} ${c.z}`);
      lines.push('    endloop');
      lines.push('  endfacet');
    }
    lines.push(`endsolid ${name.replace(/\s+/g, '_')}`);
    return lines.join('\n') + '\n';
  }
}

export function meshFromObj(text) {
  const verts = [], indices = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const p = line.split(/\s+/);
    if (p[0] === 'v' && p.length >= 4) verts.push(+p[1], +p[2], +p[3]);
    else if (p[0] === 'f' && p.length >= 4) {
      const ids = p.slice(1).map(tok => parseInt(tok.split('/')[0], 10) - 1);
      for (let i = 1; i + 1 < ids.length; i++) indices.push(ids[0], ids[i], ids[i + 1]);
    }
  }
  if (!verts.length || !indices.length) throw new Error('no triangles in OBJ');
  return Mesh.fromPacked(verts, indices);
}

/**
 * An OBJ with several named objects ('o name' / 'g name' lines), each one part of a model. Colours and surface settings come from comment lines the exporter writes:
 *   # color <name> #rrggbb          the part's colour
 *   # mat <name> <roughness> <metalness> <opacity>
 * Returns [{ name, mesh, color, roughness, metalness, opacity }] in file order (the models/civic.obj of the compact sedan is made this way).
 */
export function groupsFromObj(text) {
  const verts = [], colors = {}, mats = {}, groups = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line[0] === '#') {
      let m = /^#\s*color\s+(\S+)\s+(#[0-9a-fA-F]{6})/.exec(line);
      if (m) colors[m[1]] = m[2];
      m = /^#\s*mat\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s+([\d.]+))?/.exec(line);
      if (m) mats[m[1]] = { roughness: +m[2], metalness: +m[3], opacity: +m[4], clearcoat: m[5] !== undefined ? +m[5] : 0 };
      continue;
    }
    const p = line.split(/\s+/);
    if (p[0] === 'v' && p.length >= 4) verts.push(+p[1], +p[2], +p[3]);
    else if (p[0] === 'o' || p[0] === 'g') { cur = { name: p[1] || 'part', ids: [] }; groups.push(cur); }
    else if (p[0] === 'f' && p.length >= 4) {
      if (!cur) { cur = { name: 'part', ids: [] }; groups.push(cur); }
      const ids = p.slice(1).map(tok => parseInt(tok.split('/')[0], 10) - 1);
      for (let i = 1; i + 1 < ids.length; i++) cur.ids.push(ids[0], ids[i], ids[i + 1]);
    }
  }
  const out = [];
  for (const g of groups) {
    if (!g.ids.length) continue;
    const remap = new Map(), vs = [], idx = [];
    for (const id of g.ids) {
      let n = remap.get(id);
      if (n === undefined) { n = vs.length / 3; remap.set(id, n); vs.push(verts[3 * id], verts[3 * id + 1], verts[3 * id + 2]); }
      idx.push(n);
    }
    out.push({ name: g.name, mesh: Mesh.fromPacked(vs, idx), color: colors[g.name], ...(mats[g.name] || {}) });
  }
  return out;
}

/** Merge several meshes (already in world space) into one exportable solid. */
export function mergeMeshes(meshes) {
  const out = new Mesh();
  for (const m of meshes) {
    const off = out.vertices.length;
    for (const v of m.vertices) out.vertices.push(v.clone());
    for (const i of m.indices) out.indices.push(i + off);
  }
  return out;
}

/** Local cleanliness gate — same idea as C# MeshQuality.Evaluate. */
export function evaluateQuality(meshes) {
  let tris = 0, boundary = 0, degen = 0, vol = 0;
  for (const m of meshes) {
    if (!m || m.triangleCount === 0) continue;
    tris += m.triangleCount;
    vol += m.signedVolume();
    const idx = m.indices, v = m.vertices;
    // corners at the same spot count as one: a cut part (the boolean output) is loose triangles, and judging it by indices called every edge open ("messy")
    const wid = new Int32Array(v.length), at = new Map();
    for (let i = 0; i < v.length; i++) {
      const key = Math.round(v[i].x * 1e5) + ',' + Math.round(v[i].y * 1e5) + ',' + Math.round(v[i].z * 1e5);
      let w = at.get(key); if (w === undefined) { w = at.size; at.set(key, w); }
      wid[i] = w;
    }
    const edges = new Map();
    const touch = (a, b) => {
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(k, (edges.get(k) || 0) + 1);
    };
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const a = v[idx[i]], b = v[idx[i + 1]], c = v[idx[i + 2]];
      const cr = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
      if (cr.lengthSq() < 1e-16) degen++;
      touch(wid[idx[i]], wid[idx[i + 1]]); touch(wid[idx[i + 1]], wid[idx[i + 2]]); touch(wid[idx[i + 2]], wid[idx[i]]);
    }
    for (const c of edges.values()) if (c === 1) boundary++;
  }
  if (tris === 0) return { passed: false, score: 0, summary: 'no geometry', triangles: 0, boundaryEdges: 0, degenerateTriangles: 0, inverted: false, exploded: false };
  const inverted = vol < -1e-6;
  const exploded = tris > 80000;
  const degenRatio = degen / tris;
  const boundaryRatio = boundary / Math.max(1, tris);
  const closed = boundaryRatio <= 0.08 ? 1 : Math.max(0, 1 - boundaryRatio * 4);
  const solid = vol > 1e-6 ? 1 : 0;
  const tidy = degenRatio <= 0.02 ? 1 : Math.max(0, 1 - degenRatio * 10);
  const score = 0.35 * closed + 0.30 * solid + 0.20 * tidy + 0.15 * (exploded ? 0 : 1);
  const passed = !inverted && !exploded && vol > 1e-6 && degenRatio <= 0.08 && boundaryRatio <= 0.25;
  const summary = passed
    ? `clean tris=${tris} vol=${vol.toFixed(3)} boundary=${boundary}`
    : `MESSY tris=${tris} vol=${vol.toFixed(3)} boundary=${boundary} degen=${degen}${inverted ? ' inverted' : ''}${exploded ? ' exploded' : ''}`;
  return { passed, score, summary, triangles: tris, boundaryEdges: boundary, degenerateTriangles: degen, inverted, exploded };
}

function ensureOutward(mesh) {
  if (mesh.signedVolume() < 0)
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const t = mesh.indices[i + 1]; mesh.indices[i + 1] = mesh.indices[i + 2]; mesh.indices[i + 2] = t;
    }
  return mesh;
}

const V = (x, y, z) => new THREE.Vector3(x, y, z);

const smooth01 = t => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
const endProfile = (u, v) => {
  const rimCrown = 1 - smooth01((v - 0.06) / 0.05);
  const rimSeam = smooth01((v - 0.94) / 0.04);
  const keep = (1 - rimCrown) * (1 - rimSeam);
  const waist = 1 - smooth01(Math.abs(v - 0.50) / 0.08);
  const groove = 1 - smooth01(Math.abs(v - 0.50) / 0.030);
  const lipA = 1 - smooth01(Math.abs(v - 0.39) / 0.020);
  const lipB = 1 - smooth01(Math.abs(v - 0.61) / 0.020);
  const hoopLo = 1 - smooth01(Math.abs(v - 0.24) / 0.026);
  const hoopHi = 1 - smooth01(Math.abs(v - 0.78) / 0.026);
  const front = smooth01((Math.abs(u) - 0.22) / 0.20);
  return 1 - 0.22 * waist * keep - 0.12 * groove * keep
    - 0.10 * front * waist * keep
    + 0.15 * lipA * keep + 0.15 * lipB * keep
    + 0.16 * hoopLo * keep + 0.16 * hoopHi * keep;
};

function ovalOcc(px, py, cx, cy, rx, ry, rotDeg, pad) {
  rx = Math.max(1e-4, rx * pad); ry = Math.max(1e-4, ry * pad);
  const a = rotDeg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const dx = px - cx, dy = py - cy;
  const lx = dx * c + dy * s, ly = -dx * s + dy * c;
  const q = (lx / rx) * (lx / rx) + (ly / ry) * (ly / ry);
  if (q >= 1.10) return 0;
  if (q <= 0.86) return 1;
  return smooth01((1.02 - q) / 0.16);
}

function rectOcc(px, py, x0, y0, x1, y1, pad) {
  const mx = (x1 - x0) * 0.5 * Math.max(0, pad - 1);
  const my = (y1 - y0) * 0.5 * Math.max(0, pad - 1);
  x0 -= mx; x1 += mx; y0 -= my; y1 += my;
  const d = Math.min(px - x0, x1 - px, py - y0, y1 - py);
  const w = Math.max(0.004, Math.min(x1 - x0, y1 - y0) * 0.10);
  if (d >= w) return 1;
  if (d <= 0) return smooth01((d + w) / w);
  return smooth01(0.55 + 0.45 * (d / w));
}

function ringOcc(s, px, py, pad) {
  const r = Math.hypot(px, py);
  const ro = s * pad, ri = s * 0.58 / Math.max(1, pad * 0.92);
  const ang = Math.atan2(py, px);
  if (ang > -0.22 && ang < 0.22) return 0;
  const mid = (ro + ri) * 0.5, hw = (ro - ri) * 0.5, d = Math.abs(r - mid);
  if (d >= hw) return 0;
  if (d <= hw * 0.55) return 1;
  return smooth01((hw - d) / (hw * 0.45));
}

function quatrefoilOcc(s, px, py, pad) {
  const r = Math.hypot(px, py), ang = Math.atan2(py, px);
  const bound = s * pad * (0.52 + 0.48 * Math.abs(Math.cos(2 * ang)));
  const q = r / Math.max(1e-4, bound);
  if (q >= 1.08) return 0;
  if (q <= 0.84) return 1;
  return smooth01((1.02 - q) / 0.18);
}

function rosetteOcc(s, px, py, pad) {
  s *= pad;
  const r = Math.hypot(px, py);
  let ang = Math.atan2(py, px);
  if (ang < 0) ang += Math.PI * 2;
  const t = ang * 8 / (Math.PI * 2), u = t - Math.floor(t);
  const rTip = s, rVal = s * 0.42;
  const bound = u < 0.5 ? rTip + (rVal - rTip) * (u * 2) : rVal + (rTip - rVal) * ((u - 0.5) * 2);
  const q = r / Math.max(1e-4, bound);
  if (q >= 1.08) return 0;
  if (q <= 0.84) return 1;
  return smooth01((1.02 - q) / 0.18);
}

function scrollPath(s, steps = 16) {
  const a = [-0.42 * s, -0.18 * s], b = [-0.10 * s, 0.48 * s];
  const c = [0.10 * s, -0.48 * s], d = [0.42 * s, 0.18 * s];
  const path = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    path.push([
      u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0],
      u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1],
    ]);
  }
  return path;
}

function distToPoly(path, px, py) {
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    const ax = path[i][0], ay = path[i][1], bx = path[i + 1][0], by = path[i + 1][1];
    const abx = bx - ax, aby = by - ay;
    let t = ((px - ax) * abx + (py - ay) * aby) / Math.max(1e-10, abx * abx + aby * aby);
    t = Math.min(1, Math.max(0, t));
    best = Math.min(best, Math.hypot(ax + abx * t - px, ay + aby * t - py));
  }
  return best;
}

function tubeOcc(path, px, py, rad) {
  const d = distToPoly(path, px, py);
  if (d >= rad * 1.12) return 0;
  if (d <= rad * 0.70) return 1;
  return smooth01((rad * 1.02 - d) / (rad * 0.32));
}

function fleurOcc(s, px, py, pad) {
  let o = ovalOcc(px, py, 0, 0.32 * s, 0.065 * s, 0.36 * s, 0, pad);
  o = Math.max(o, ovalOcc(px, py, 0, 0.64 * s, 0.048 * s, 0.08 * s, 0, pad));
  o = Math.max(o, ovalOcc(px, py, -0.20 * s, 0.22 * s, 0.085 * s, 0.26 * s, 46, pad));
  o = Math.max(o, ovalOcc(px, py, 0.20 * s, 0.22 * s, 0.085 * s, 0.26 * s, -46, pad));
  o = Math.max(o, rectOcc(px, py, -0.26 * s, 0.00 * s, 0.26 * s, 0.075 * s, pad));
  o = Math.max(o, ovalOcc(px, py, -0.075 * s, -0.28 * s, 0.06 * s, 0.16 * s, 34, pad));
  o = Math.max(o, ovalOcc(px, py, 0.075 * s, -0.28 * s, 0.06 * s, 0.16 * s, -34, pad));
  return o;
}

function scrollOcc(s, px, py, pad) {
  let o = tubeOcc(scrollPath(s), px, py, s * 0.105 * pad);
  o = Math.max(o, ovalOcc(px, py, -0.46 * s, -0.10 * s, 0.15 * s, 0.15 * s, 0, pad));
  o = Math.max(o, ovalOcc(px, py, 0.46 * s, 0.10 * s, 0.15 * s, 0.15 * s, 0, pad));
  return o;
}

function haspOcc(s, px, py, pad) {
  let o = rectOcc(px, py, -0.46 * s, -0.12 * s, -0.12 * s, 0.64 * s, pad);
  o = Math.max(o, rectOcc(px, py, 0.12 * s, -0.12 * s, 0.46 * s, 0.64 * s, pad));
  o = Math.max(o, rectOcc(px, py, -0.50 * s, 0.48 * s, 0.50 * s, 0.68 * s, pad));
  o = Math.max(o, ovalOcc(px, py, 0, -0.24 * s, 0.46 * s, 0.34 * s, 0, pad));
  o = Math.max(o, ovalOcc(px, py, 0, 0.54 * s, 0.24 * s, 0.16 * s, 0, pad));
  o = Math.max(o, ovalOcc(px, py, 0, 0.08 * s, 0.07 * s, 0.07 * s, 0, pad));
  return o;
}

function stampOccupancy(kind, scale, px, py, pad = 1.38) {
  const s = Math.max(0.02, scale);
  if (kind === 1) return scrollOcc(s, px, py, pad);
  if (kind === 2) return Math.max(ringOcc(s * 0.92, px, py, pad), rosetteOcc(s * 0.70, px, py, pad));
  if (kind === 3) return haspOcc(s, px, py, pad);
  if (kind === 4) return Math.max(ringOcc(s, px, py, pad), quatrefoilOcc(s * 0.58, px, py, pad), ovalOcc(px, py, 0, 0, s * 0.16, s * 0.16, 0, pad));
  if (kind === 5) return ringOcc(s, px, py, pad);
  if (kind === 6) return scrollOcc(s, -px, py, pad);
  if (kind === 7) {
    let o = rectOcc(px, py, -0.32 * s, -0.42 * s, 0.32 * s, 0.48 * s, pad);
    o = Math.max(o, ovalOcc(px, py, 0, -0.48 * s, 0.32 * s, 0.22 * s, 0, pad));
    o = Math.max(o, ovalOcc(px, py, 0, 0.50 * s, 0.28 * s, 0.16 * s, 0, pad));
    return o;
  }
  return fleurOcc(s, px, py, pad);
}

// ---------------------------------------------------------------- Primitives
export const Primitives = {
  box(w = 1, h = 1, d = 1) {
    const x = w / 2, y = h / 2, z = d / 2;
    const v = [
      V(-x, -y, -z), V(x, -y, -z), V(x, y, -z), V(-x, y, -z),
      V(-x, -y, z), V(x, -y, z), V(x, y, z), V(-x, y, z),
    ];
    const idx = [
      4, 5, 6, 4, 6, 7,   // +z
      1, 0, 3, 1, 3, 2,   // -z
      5, 1, 2, 5, 2, 6,   // +x
      0, 4, 7, 0, 7, 3,   // -x
      7, 6, 2, 7, 2, 3,   // +y
      0, 1, 5, 0, 5, 4,   // -y
    ];
    return ensureOutward(new Mesh(v, idx));
  },

  sphere(r = 0.5, segments = 28, rings = 18) {
    const verts = [], idx = [];
    for (let y = 0; y <= rings; y++) {
      const phi = (y / rings) * Math.PI;
      for (let x = 0; x <= segments; x++) {
        const theta = (x / segments) * Math.PI * 2;
        verts.push(V(
          Math.sin(phi) * Math.cos(theta) * r,
          Math.cos(phi) * r,
          Math.sin(phi) * Math.sin(theta) * r));
      }
    }
    const stride = segments + 1;
    for (let y = 0; y < rings; y++)
      for (let x = 0; x < segments; x++) {
        const i0 = y * stride + x, i1 = i0 + 1, i2 = i0 + stride, i3 = i2 + 1;
        idx.push(i0, i2, i3, i0, i3, i1);
      }
    return ensureOutward(new Mesh(verts, idx));
  },

  cylinder(r = 0.5, h = 1, segments = 32) {
    const verts = [], idx = [];
    const y0 = -h / 2, y1 = h / 2;
    for (let i = 0; i < segments; i++) { const t = i / segments * Math.PI * 2; verts.push(V(Math.cos(t) * r, y0, Math.sin(t) * r)); }
    for (let i = 0; i < segments; i++) { const t = i / segments * Math.PI * 2; verts.push(V(Math.cos(t) * r, y1, Math.sin(t) * r)); }
    const bc = verts.length; verts.push(V(0, y0, 0));
    const tc = verts.length; verts.push(V(0, y1, 0));
    for (let i = 0; i < segments; i++) {
      const ni = (i + 1) % segments;
      const b0 = i, b1 = ni, t0 = segments + i, t1 = segments + ni;
      idx.push(b0, t0, t1, b0, t1, b1);   // side
      idx.push(bc, b0, b1);               // bottom cap
      idx.push(tc, t1, t0);               // top cap
    }
    return ensureOutward(new Mesh(verts, idx));
  },

  cone(r = 0.5, h = 1, segments = 32) {
    const verts = [], idx = [];
    const y0 = -h / 2, y1 = h / 2;
    for (let i = 0; i < segments; i++) { const t = i / segments * Math.PI * 2; verts.push(V(Math.cos(t) * r, y0, Math.sin(t) * r)); }
    const apex = verts.length; verts.push(V(0, y1, 0));
    const bc = verts.length; verts.push(V(0, y0, 0));
    for (let i = 0; i < segments; i++) { const ni = (i + 1) % segments; idx.push(i, apex, ni); idx.push(bc, i, ni); }   // base disc faces down (it faced up, so the volume read 0 and a boolean on a cone failed)
    return ensureOutward(new Mesh(verts, idx));
  },

  torus(R = 0.5, r = 0.15, segments = 28, rings = 16) {
    const verts = [], idx = [];
    for (let i = 0; i <= segments; i++) {
      const u = i / segments * Math.PI * 2, cu = Math.cos(u), su = Math.sin(u);
      for (let j = 0; j <= rings; j++) {
        const v = j / rings * Math.PI * 2, cv = Math.cos(v), sv = Math.sin(v);
        const rad = R + r * cv;
        verts.push(V(rad * cu, r * sv, rad * su));
      }
    }
    const stride = rings + 1;
    for (let i = 0; i < segments; i++)
      for (let j = 0; j < rings; j++) {
        const i0 = i * stride + j, i1 = i0 + 1, i2 = (i + 1) * stride + j, i3 = i2 + 1;
        idx.push(i0, i2, i3, i0, i3, i1);
      }
    return ensureOutward(new Mesh(verts, idx));
  },

  halfcylinder(r = 0.5, len = 1, segments = 20) {
    const verts = [], idx = [];
    const segs = Math.max(8, segments);
    const x0 = -len / 2, x1 = len / 2;
    for (let end = 0; end < 2; end++) {
      const x = end === 0 ? x0 : x1;
      for (let i = 0; i <= segs; i++) {
        const t = (i / segs) * Math.PI;
        verts.push(V(x, Math.sin(t) * r, Math.cos(t) * r));
      }
    }
    const stride = segs + 1;
    for (let i = 0; i < segs; i++) {
      const a = i, b = i + 1, c = stride + i, d = stride + i + 1;
      idx.push(a, c, d, a, d, b);
    }
    const c0 = verts.length; verts.push(V(x0, 0, 0));
    const c1 = verts.length; verts.push(V(x1, 0, 0));
    for (let i = 0; i < segs; i++) {
      idx.push(c0, i, i + 1);                 // end caps and flat base all face outward now (they faced in: the arch read a third of its volume and every boolean on it failed)
      idx.push(c1, stride + i + 1, stride + i);
    }
    idx.push(0, stride + segs, stride, 0, segs, stride + segs);
    return ensureOutward(new Mesh(verts, idx));
  },

  halfsphere(r = 0.5, segments = 12, rings = 6) {
    const verts = [], idx = [];
    const segs = Math.max(8, segments);
    const ringN = Math.max(3, rings);
    for (let y = 0; y <= ringN; y++) {
      const phi = (y / ringN) * Math.PI * 0.5;
      for (let x = 0; x <= segs; x++) {
        const theta = (x / segs) * Math.PI * 2;
        verts.push(V(
          Math.sin(phi) * Math.cos(theta) * r,
          Math.cos(phi) * r,
          Math.sin(phi) * Math.sin(theta) * r));
      }
    }
    const stride = segs + 1;
    for (let y = 0; y < ringN; y++)
      for (let x = 0; x < segs; x++) {
        const i0 = y * stride + x, i1 = i0 + 1, i2 = i0 + stride, i3 = i2 + 1;
        idx.push(i0, i2, i3, i0, i3, i1);
      }
    const eq = ringN * stride;
    const center = verts.length;
    verts.push(V(0, 0, 0));
    for (let x = 0; x < segs; x++) idx.push(center, eq + x + 1, eq + x);
    return ensureOutward(new Mesh(verts, idx));
  },

  quartersphere(rx = 0.5, ry = 0.5, rz = 0.5, segments = 28, rings = 16) {
    const verts = [], idx = [];
    const segs = Math.max(8, segments);
    const ringN = Math.max(3, rings);
    for (let y = 0; y <= ringN; y++) {
      const phi = (y / ringN) * Math.PI * 0.5;
      for (let x = 0; x <= segs; x++) {
        const theta = -Math.PI * 0.5 + (x / segs) * Math.PI;
        let px = Math.sin(phi) * Math.cos(theta) * rx;
        const py = Math.cos(phi) * ry;
        let pz = Math.sin(phi) * Math.sin(theta) * rz;
        const u = theta / (Math.PI * 0.5);
        const v = phi / (Math.PI * 0.5);
        const profile = endProfile(u, v);
        px *= profile; pz *= profile;
        const hoopLo = 1 - smooth01(Math.abs(v - 0.24) / 0.026);
        const hoopHi = 1 - smooth01(Math.abs(v - 0.78) / 0.026);
        const rimU = smooth01((Math.abs(u) - 0.88) / 0.08);
        const faceX = rx * profile * (0.32 + 0.68 * Math.max(rimU, Math.max(hoopLo, hoopHi)));
        if (px > faceX) px = faceX;
        verts.push(V(px, py, pz));
      }
    }
    const stride = segs + 1;
    for (let y = 0; y < ringN; y++)
      for (let x = 0; x < segs; x++) {
        const i0 = y * stride + x, i1 = i0 + 1, i2 = i0 + stride, i3 = i2 + 1;
        idx.push(i0, i2, i3, i0, i3, i1);
      }
    const eq = ringN * stride;
    const yCap = verts.length;
    verts.push(V(0, 0, 0));
    for (let x = 0; x < segs; x++) idx.push(yCap, eq + x + 1, eq + x);
    const xCap = verts.length;
    verts.push(V(0, 0, 0));
    for (let y = 0; y < ringN; y++) {
      idx.push(xCap, y * stride, (y + 1) * stride);
      idx.push(xCap, (y + 1) * stride + segs, y * stride + segs);
    }
    return ensureOutward(new Mesh(verts, idx));
  },

  shallowvault(halfDepth = 0.32, height = 0.22, len = 1, segments = 16) {
    const verts = [], idx = [];
    const segs = Math.max(8, segments);
    const h = Math.min(height, halfDepth * 1.9);
    const R = (halfDepth * halfDepth + h * h) / (2 * h);
    const cy = h - R;
    const alpha = Math.acos(Math.min(1, Math.max(-1, (R - h) / R)));
    const x0 = -len / 2, x1 = len / 2;
    for (let end = 0; end < 2; end++) {
      const x = end === 0 ? x0 : x1;
      for (let i = 0; i <= segs; i++) {
        const a = -alpha + 2 * alpha * i / segs;
        verts.push(V(x, cy + R * Math.cos(a), R * Math.sin(a)));
      }
    }
    const stride = segs + 1;
    for (let i = 0; i < segs; i++) {
      const a = i, b = i + 1, c = stride + i, d = stride + i + 1;
      idx.push(a, c, d, a, d, b);
    }
    const c0 = verts.length; verts.push(V(x0, 0, 0));
    const c1 = verts.length; verts.push(V(x1, 0, 0));
    for (let i = 0; i < segs; i++) {
      idx.push(c0, i + 1, i);
      idx.push(c1, stride + i, stride + i + 1);
    }
    idx.push(0, stride, stride + segs, 0, stride + segs, segs);
    return ensureOutward(new Mesh(verts, idx));
  },

  paneledvault(halfDepth = 0.35, height = 0.22, len = 1, inset = 0.078, xSegs = 80, arcSegs = 44) {
    const verts = [], idx = [];
    const nx = Math.max(12, xSegs), segs = Math.max(10, arcSegs);
    const h = Math.min(height, halfDepth * 1.9);
    const R = (halfDepth * halfDepth + h * h) / (2 * h);
    const cy = h - R;
    const alpha = Math.acos(Math.min(1, Math.max(-1, (R - h) / R)));
    const x0 = -len / 2, x1 = len / 2;
    const drop = Math.max(0.008, inset);
    const rail = Math.max(0.038, len * 0.046);
    const rails = [0, len * 0.36, -len * 0.36];
    const vaultCarve = (x, a, cx, zOn, kind, scale, depth) => {
      const ca = Math.asin(Math.min(0.99, Math.max(-0.99, zOn / Math.max(0.08, R))));
      return depth * stampOccupancy(kind, scale, x - cx, (a - ca) * R);
    };
    const insetAt = (x, a) => {
      if (Math.abs(x) > len * 0.5 - 0.014) return 0;
      let dRail = Infinity;
      for (const rr of rails) dRail = Math.min(dRail, Math.abs(x - rr));
      const frame = smooth01((dRail - rail * 0.50) / (rail * 0.14));
      const well = smooth01((dRail - rail * 0.72) / (rail * 0.20));
      const lip = smooth01((alpha - Math.abs(a)) / (alpha * 0.07));
      const bay = drop * (0.38 * frame + 0.62 * well);
      let carve = 0;
      carve = Math.max(carve, vaultCarve(x, a, 0, 0.16, 0, 0.22, 0.040));
      carve = Math.max(carve, vaultCarve(x, a, -0.20, 0.16, 0, 0.20, 0.038));
      carve = Math.max(carve, vaultCarve(x, a, 0.20, 0.16, 0, 0.20, 0.038));
      carve = Math.max(carve, vaultCarve(x, a, -0.18, 0.28, 1, 0.20, 0.036));
      carve = Math.max(carve, vaultCarve(x, a, 0.18, 0.28, 6, 0.20, 0.036));
      carve = Math.max(carve, vaultCarve(x, a, 0, 0.12, 4, 0.15, 0.038));
      carve = Math.max(carve, vaultCarve(x, a, 0, 0.10, 2, 0.11, 0.026));
      carve = Math.max(carve, vaultCarve(x, a, -0.42, 0.06, 3, 0.16, 0.026));
      return Math.min(drop * 1.55, bay + carve) * lip;
    };
    for (let ix = 0; ix <= nx; ix++) {
      const x = x0 + (x1 - x0) * ix / nx;
      for (let i = 0; i <= segs; i++) {
        const a = -alpha + 2 * alpha * i / segs;
        let rr = R - insetAt(x, a);
        const c = Math.cos(a), s = Math.sin(a);
        let y = cy + rr * c;
        if (y < 0 && c > 1e-4) { rr = -cy / c; y = 0; }
        verts.push(V(x, y, rr * s));
      }
    }
    const stride = segs + 1;
    for (let ix = 0; ix < nx; ix++)
      for (let i = 0; i < segs; i++) {
        const a = ix * stride + i, b = a + 1, c = (ix + 1) * stride + i, d = c + 1;
        idx.push(a, c, d, a, d, b);
      }
    const c0 = verts.length; verts.push(V(x0, 0, 0));
    const c1 = verts.length; verts.push(V(x1, 0, 0));
    for (let i = 0; i < segs; i++) {
      idx.push(c0, i + 1, i);
      const e = nx * stride;
      idx.push(c1, e + i, e + i + 1);
    }
    idx.push(0, nx * stride, nx * stride + segs, 0, nx * stride + segs, segs);
    return ensureOutward(new Mesh(verts, idx));
  },

  paneledbox(width = 1, height = 1, depth = 1, well = 0.125, border = 0.034) {
    const hw = Math.max(0.04, width) * 0.5, hh = Math.max(0.04, height) * 0.5, hd = Math.max(0.04, depth) * 0.5;
    const wellN = Math.min(well, Math.min(width, depth) * 0.20);
    const bord = Math.min(border, Math.min(width, height) * 0.30);
    const verts = [], idx = [];
    const smooth01 = t => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
    const face = (o, uAxis, vAxis, inward, su, sv, insetAmt, kind = 0) => {
      const bas = verts.length;
      const uLen = Math.hypot(uAxis[0], uAxis[1], uAxis[2]);
      const vLen = Math.hypot(vAxis[0], vAxis[1], vAxis[2]);
      for (let j = 0; j <= sv; j++)
        for (let i = 0; i <= su; i++) {
          const s = i / su, t = j / sv;
          const du = Math.min(s, 1 - s) * uLen, dv = Math.min(t, 1 - t) * vLen;
          const dist = Math.min(du, dv);
          const frame = smooth01((dist - bord * 0.18) / (bord * 0.40));
          const eu = (s - 0.5) * 2 / 0.90, ev = (t - 0.5) * 2 / 0.62;
          const oq = eu * eu + ev * ev;
          const ovalIn = 1 - smooth01((oq - 0.96) / 0.04);
          let inset = insetAmt * (0.08 * frame + 0.92 * ovalIn);
          const lx = (s - 0.5) * uLen, ly = (t - 0.5) * vLen;
          if (kind === 1) {
            inset += 0.028 * stampOccupancy(4, 0.10, lx, ly + 0.02);
            inset += 0.018 * stampOccupancy(0, 0.15, lx + 0.22, ly - 0.08);
            let slx = lx + 0.28, sly = ly + 0.04;
            const ra = 25 * Math.PI / 180, rc = Math.cos(ra), rs = Math.sin(ra);
            const rx = slx * rc + sly * rs, ry = -slx * rs + sly * rc;
            inset += 0.016 * stampOccupancy(1, 0.20, rx, ry);
            inset += 0.016 * stampOccupancy(6, 0.20, lx - 0.28, ly + 0.04);
            inset += 0.012 * stampOccupancy(9, 0.40, lx, ly + 0.02);
          } else if (kind === 0) {
            inset += 0.022 * stampOccupancy(4, 0.12, lx, ly);
          } else if (kind === 2) {
            inset += 0.018 * stampOccupancy(7, 0.24, lx, ly - 0.08);
            inset += 0.014 * stampOccupancy(3, 0.12, lx, ly - 0.16);
            inset += 0.016 * stampOccupancy(4, 0.10, lx, ly + 0.12);
          }
          verts.push(V(
            o[0] + uAxis[0] * s + vAxis[0] * t + inward[0] * inset,
            o[1] + uAxis[1] * s + vAxis[1] * t + inward[1] * inset,
            o[2] + uAxis[2] * s + vAxis[2] * t + inward[2] * inset));
        }
      const stride = su + 1;
      for (let j = 0; j < sv; j++)
        for (let i = 0; i < su; i++) {
          const a = bas + j * stride + i, b = a + 1, c = a + stride, d = c + 1;
          idx.push(a, b, d, a, d, c);
        }
    };
    const nu = 40, nv = 32;
    face([-hw, -hh, hd], [2 * hw, 0, 0], [0, 2 * hh, 0], [0, 0, -1], nu, nv, wellN, 1);
    face([hw, -hh, -hd], [-2 * hw, 0, 0], [0, 2 * hh, 0], [0, 0, 1], nu, nv, wellN, 0);
    face([hw, -hh, hd], [0, 0, -2 * hd], [0, 2 * hh, 0], [-1, 0, 0], nu, nv, wellN, 0);
    face([-hw, -hh, -hd], [0, 0, 2 * hd], [0, 2 * hh, 0], [1, 0, 0], nu, nv, wellN, 2);
    face([-hw, hh, hd], [2 * hw, 0, 0], [0, 0, -2 * hd], [0, -1, 0], nu, 8, 0);
    face([-hw, -hh, -hd], [2 * hw, 0, 0], [0, 0, 2 * hd], [0, 1, 0], nu, 8, 0);
    return ensureOutward(new Mesh(verts, idx));
  },

  quarterHoop(rx, ry, rz, thick) {
    const k = 0.188;
    rx = Math.max(0.02, rx); ry = Math.max(0.02, ry); rz = Math.max(0.02, rz);
    const outerLift = Math.max(0.010, thick), innerLift = 0.003;
    const segs = 22, vSegs = 4, v0 = 0.44, v1 = 0.58;
    const th0 = -Math.PI * 0.5 + 0.22, th1 = Math.PI * 0.5;
    const surf = (theta, v, lift) => {
      const phi = v * Math.PI * 0.5, u = theta / (Math.PI * 0.5), pr = endProfile(u, v) + lift;
      return V(Math.sin(phi) * Math.cos(theta) * rx * pr, Math.cos(phi) * ry, Math.sin(phi) * Math.sin(theta) * rz * pr);
    };
    const verts = [], idx = [];
    const stride = segs + 1;
    for (let layer = 0; layer < 2; layer++) {
      const lift = layer === 0 ? outerLift : innerLift;
      for (let j = 0; j <= vSegs; j++) {
        const v = v0 + (v1 - v0) * (j / vSegs);
        for (let i = 0; i <= segs; i++) verts.push(surf(th0 + (th1 - th0) * (i / segs), v, lift));
      }
    }
    const inner0 = (vSegs + 1) * stride;
    for (let j = 0; j < vSegs; j++)
      for (let i = 0; i < segs; i++) {
        const a = j * stride + i, b = a + 1, c = a + stride, d = c + 1;
        idx.push(a, c, d, a, d, b, inner0 + a, inner0 + d, inner0 + c, inner0 + a, inner0 + b, inner0 + d);
      }
    return ensureOutward(new Mesh(verts, idx));
  },

  relief(kind = 0, scale = 0.16, thickness = 0.024) {
    const s = Math.max(0.02, scale), z = Math.max(0.006, thickness) * 0.5;
    if (kind === 8) return this.quarterHoop(0.088 * (s / 0.188), 0.22 * (s / 0.188), 0.35 * (s / 0.188), Math.max(0.006, thickness));
    let loop;
    if (kind === 2) {
      loop = [];
      for (let i = 0; i < 8; i++) {
        const a0 = i * Math.PI / 4, a1 = a0 + Math.PI / 8;
        loop.push([Math.cos(a0) * s, Math.sin(a0) * s], [Math.cos(a1) * s * 0.42, Math.sin(a1) * s * 0.42]);
      }
    } else if (kind === 4) {
      loop = [];
      for (let i = 0; i < 24; i++) {
        const a = i * Math.PI * 2 / 24;
        const r = s * (0.52 + 0.48 * Math.abs(Math.cos(2 * a)));
        loop.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
    } else if (kind === 5) {
      loop = [];
      const n = 14, ro = s, ri = s * 0.58, a0 = 0.22, a1 = Math.PI * 2 - 0.22;
      for (let i = 0; i < n; i++) {
        const a = a0 + (a1 - a0) * i / (n - 1);
        loop.push([Math.cos(a) * ro, Math.sin(a) * ro]);
      }
      for (let i = 0; i < n; i++) {
        const a = a1 + (a0 - a1) * i / (n - 1);
        loop.push([Math.cos(a) * ri, Math.sin(a) * ri]);
      }
    } else if (kind === 3) {
      loop = [[-0.40, 0.58], [-0.16, 0.58], [-0.16, -0.08], [0.16, -0.08], [0.16, 0.58], [0.40, 0.58], [0.40, -0.40], [0, -0.52], [-0.40, -0.40]].map(p => [p[0] * s, p[1] * s]);
    } else if (kind === 1 || kind === 6) {
      loop = [[-0.50, -0.18], [-0.22, 0.36], [0.08, 0.04], [0.50, 0.18], [0.50, -0.04], [0.12, -0.18], [-0.18, 0.16], [-0.50, -0.36]].map(p => [(kind === 6 ? -p[0] : p[0]) * s, p[1] * s]);
    } else {
      loop = [[0, -0.55], [0.16, -0.50], [0.12, -0.12], [0.46, -0.06], [0.50, 0.08], [0.22, 0.16], [0.36, 0.28], [0.14, 0.22], [0.12, 0.42], [0, 0.58], [-0.12, 0.42], [-0.14, 0.22], [-0.36, 0.28], [-0.22, 0.16], [-0.50, 0.08], [-0.46, -0.06], [-0.12, -0.12], [-0.16, -0.50]].map(p => [p[0] * s, p[1] * s]);
    }
    const n = loop.length;
    const verts = loop.map(p => V(p[0], p[1], z)).concat(loop.map(p => V(p[0], p[1], -z)));
    const idx = [];
    for (let i = 1; i < n - 1; i++) { idx.push(0, i, i + 1); idx.push(n, n + i + 1, n + i); }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(i, j, n + j, i, n + j, n + i);
    }
    return ensureOutward(new Mesh(verts, idx));
  },

  wrapOntoVault(src, halfDepth = 0.35, height = 0.22, lift = -0.026) {
    height = Math.min(Math.max(0.02, height), Math.max(0.03, halfDepth) * 1.9);
    halfDepth = Math.max(0.04, halfDepth);
    const R = (halfDepth * halfDepth + height * height) / (2 * height);
    const alpha = Math.acos(Math.min(1, Math.max(-1, (R - height) / R)));
    let z0 = src.vertices[0].z;
    for (const v of src.vertices) if (v.z < z0) z0 = v.z;
    const m = src.clone();
    const maxA = alpha * 1.12;
    for (let i = 0; i < m.vertices.length; i++) {
      const v = m.vertices[i];
      const a = Math.min(maxA, Math.max(-maxA, v.y / R));
      const r = R + lift + (v.z - z0);
      m.vertices[i] = V(v.x, r * Math.cos(a), r * Math.sin(a));
    }
    return ensureOutward(m);
  },

  vaultrelief(kind = 0, scale = 0.16, thickness = 0.024, halfDepth = 0.35, height = 0.22) {
    const k = Math.round(kind);
    const lift = (k === 1 || k === 6) ? -0.026
      : (k === 0 || k === 4) ? -0.010
      : (k === 3) ? -0.014
      : -0.012;
    return this.wrapOntoVault(this.relief(kind, scale, thickness), halfDepth, height, lift);
  },
};

// ---------------------------------------------------------------- CSG (BSP, csg.js algorithm)
const EPS = 1e-5;

class Plane {
  constructor(normal, w) { this.normal = normal; this.w = w; }
  static fromPoints(a, b, c) {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (n.lengthSq() < 1e-20) return null;
    n.normalize();
    return new Plane(n, n.dot(a));
  }
  clone() { return new Plane(this.normal.clone(), this.w); }
  flip() { this.normal.negate(); this.w = -this.w; }
  split(polygon, coFront, coBack, front, back) {
    const COPLANAR = 0, FRONT = 1, BACK = 2, SPANNING = 3;
    let type = 0; const types = [];
    for (const v of polygon.vertices) {
      const t = this.normal.dot(v) - this.w;
      const ty = t < -EPS ? BACK : t > EPS ? FRONT : COPLANAR;
      type |= ty; types.push(ty);
    }
    switch (type) {
      case COPLANAR: (this.normal.dot(polygon.plane.normal) > 0 ? coFront : coBack).push(polygon); break;
      case FRONT: front.push(polygon); break;
      case BACK: back.push(polygon); break;
      default: {
        const f = [], b = [];
        for (let i = 0; i < polygon.vertices.length; i++) {
          const j = (i + 1) % polygon.vertices.length;
          const ti = types[i], tj = types[j];
          const vi = polygon.vertices[i], vj = polygon.vertices[j];
          if (ti !== BACK) f.push(vi);
          if (ti !== FRONT) b.push(vi);
          if ((ti | tj) === SPANNING) {
            const t = (this.w - this.normal.dot(vi)) / this.normal.dot(new THREE.Vector3().subVectors(vj, vi));
            const v = new THREE.Vector3().lerpVectors(vi, vj, t);
            f.push(v); b.push(v);
          }
        }
        if (f.length >= 3) { const p = Polygon.fromPoints(f); if (p) front.push(p); }
        if (b.length >= 3) { const p = Polygon.fromPoints(b); if (p) back.push(p); }
      }
    }
  }
}

class Polygon {
  constructor(vertices, plane) { this.vertices = vertices; this.plane = plane; }
  static fromPoints(verts) {
    if (verts.length < 3) return null;
    const p = Plane.fromPoints(verts[0], verts[1], verts[2]);
    return p ? new Polygon(verts, p) : null;
  }
  flip() { this.vertices.reverse(); this.plane.flip(); }
}

class Node {
  constructor(polygons) { this.plane = null; this.front = null; this.back = null; this.polygons = []; if (polygons) this.build(polygons); }
  invert() {
    for (const p of this.polygons) p.flip();
    if (this.plane) this.plane.flip();
    if (this.front) this.front.invert();
    if (this.back) this.back.invert();
    const t = this.front; this.front = this.back; this.back = t;
  }
  clip(polygons) {
    if (!this.plane) return polygons.slice();
    let front = [], back = [];
    for (const p of polygons) this.plane.split(p, front, back, front, back);
    if (this.front) front = this.front.clip(front);
    back = this.back ? this.back.clip(back) : [];
    return front.concat(back);
  }
  clipTo(node) { this.polygons = node.clip(this.polygons); if (this.front) this.front.clipTo(node); if (this.back) this.back.clipTo(node); }
  all() { let r = this.polygons.slice(); if (this.front) r = r.concat(this.front.all()); if (this.back) r = r.concat(this.back.all()); return r; }
  build(polygons) {
    if (!polygons.length) return;
    if (!this.plane) this.plane = polygons[0].plane.clone();
    const front = [], back = [];
    for (const p of polygons) this.plane.split(p, this.polygons, this.polygons, front, back);
    if (front.length) { (this.front ??= new Node()).build(front); }
    if (back.length) { (this.back ??= new Node()).build(back); }
  }
}

function toPolys(mesh) {
  const polys = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const p = Polygon.fromPoints([
      mesh.vertices[mesh.indices[i]].clone(),
      mesh.vertices[mesh.indices[i + 1]].clone(),
      mesh.vertices[mesh.indices[i + 2]].clone(),
    ]);
    if (p) polys.push(p);
  }
  return polys;
}

function fromPolys(polys) {
  const mesh = new Mesh();
  for (const p of polys)
    for (let i = 2; i < p.vertices.length; i++) {
      const b = mesh.vertices.length;
      mesh.vertices.push(p.vertices[0], p.vertices[i - 1], p.vertices[i]);
      mesh.indices.push(b, b + 1, b + 2);
    }
  return mesh;
}

function run(a, b, op) {
  const na = new Node(toPolys(a)), nb = new Node(toPolys(b));
  if (op === 'union') {
    na.clipTo(nb); nb.clipTo(na); nb.invert(); nb.clipTo(na); nb.invert(); na.build(nb.all());
  } else if (op === 'subtract') {
    na.invert(); na.clipTo(nb); nb.clipTo(na); nb.invert(); nb.clipTo(na); nb.invert(); na.build(nb.all()); na.invert();
  } else { // intersect
    na.invert(); nb.clipTo(na); nb.invert(); na.clipTo(nb); nb.clipTo(na); na.build(nb.all()); na.invert();
  }
  return ensureOutward(fromPolys(na.all()));
}

export const CSG = {
  union: (a, b) => run(a, b, 'union'),
  subtract: (a, b) => run(a, b, 'subtract'),
  intersect: (a, b) => run(a, b, 'intersect'),
};
