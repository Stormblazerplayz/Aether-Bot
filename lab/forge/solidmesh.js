// solidmesh.js: turns a kit.js Solid into a Forge3D Mesh (with the solid's own texture coordinates, if it has them), and a list of named solids into the parts
// the app adds to the scene. The only file of the modelling kit that needs three.js.
import * as THREE from 'three';
import { Mesh } from './engine.js?v=33';
import { volume } from './kit.js';

export function meshFromSolid(solid) {
  const verts = solid.verts.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const idx = [];
  const flip = volume(solid) < 0;                                   // a closed solid must have outward triangles
  for (const f of solid.faces) for (let i = 1; i + 1 < f.v.length; i++) {
    if (flip) idx.push(f.v[0], f.v[i + 1], f.v[i]); else idx.push(f.v[0], f.v[i], f.v[i + 1]);
  }
  let uv = null;
  if (solid.uv && solid.uv.length === solid.verts.length) { uv = new Float32Array(solid.verts.length * 2); solid.uv.forEach(([u, v], i) => { uv[i * 2] = u; uv[i * 2 + 1] = v; }); }
  return new Mesh(verts, idx, uv);
}

// [{ name, solid, kind, color, ...extras }] -> [{ name, mesh, kind, color, ...extras }] ready for addObject
export function partsFromSolids(list) {
  return list.map(({ solid, ...rest }) => ({ ...rest, mesh: meshFromSolid(solid) }));
}

// wood grain for any mesh (a plank added by hand, resized, cut or mirrored): the grain's u runs along the part's longest side on every face, so a long board
// gets lengthways grain. Sets mesh.uv; kit.grainUV does the work.
import { grainUV } from './kit.js';
export function meshGrain(mesh, scale = 1.6) {
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const p of mesh.vertices) { lo[0] = Math.min(lo[0], p.x); hi[0] = Math.max(hi[0], p.x); lo[1] = Math.min(lo[1], p.y); hi[1] = Math.max(hi[1], p.y); lo[2] = Math.min(lo[2], p.z); hi[2] = Math.max(hi[2], p.z); }
  const e = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const axis = e[0] >= e[1] && e[0] >= e[2] ? 'x' : e[1] >= e[2] ? 'y' : 'z';
  const faces = [];
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) faces.push({ v: [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]] });
  const solid = grainUV({ verts: mesh.vertices.map(p => [p.x, p.y, p.z]), faces }, axis, scale);
  mesh.uv = new Float32Array(solid.uv.length * 2);
  solid.uv.forEach(([u, v], i) => { mesh.uv[i * 2] = u; mesh.uv[i * 2 + 1] = v; });
  return mesh;
}
