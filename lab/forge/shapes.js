// shapes.js: the parts you can add by hand, and the numbers that make them. Every part made from one of these remembers its shape and its numbers
// (part.shape = { kind, p }), so the Properties panel can change its width, radius or bevel later and the part is rebuilt: no scaling that squashes the bevel.
import { Primitives } from './engine.js?v=33';
import { roundBox } from './kit.js';
import { meshFromSolid } from './solidmesh.js?v=3';

export const SHAPES = {
  box:          { label: 'Box',        p: { w: 1, h: 1, d: 1 },                    fields: [['w', 'Width'], ['h', 'Height'], ['d', 'Depth']],                         build: p => Primitives.box(p.w, p.h, p.d) },
  roundbox:     { label: 'Round box',  p: { w: 1, h: 1, d: 1, bevel: 0.08 },       fields: [['w', 'Width'], ['h', 'Height'], ['d', 'Depth'], ['bevel', 'Bevel']],    build: p => meshFromSolid(roundBox(p.w, p.h, p.d, p.bevel)) },
  sphere:       { label: 'Sphere',     p: { r: 0.5, segments: 28, rings: 18 },     fields: [['r', 'Radius']],                                                         build: p => Primitives.sphere(p.r, p.segments, p.rings) },
  cylinder:     { label: 'Cylinder',   p: { r: 0.5, h: 1 },                        fields: [['r', 'Radius'], ['h', 'Height']],                                        build: p => Primitives.cylinder(p.r, p.h) },
  cone:         { label: 'Cone',       p: { r: 0.5, h: 1, segments: 32 },          fields: [['r', 'Radius'], ['h', 'Height']],                                        build: p => Primitives.cone(p.r, p.h, p.segments) },
  torus:        { label: 'Torus',      p: { R: 0.5, r: 0.14 },                     fields: [['R', 'Ring radius'], ['r', 'Tube radius']],                              build: p => Primitives.torus(p.R, p.r) },
  halfcylinder: { label: 'Arch',       p: { r: 0.5, len: 1, segments: 36 },        fields: [['r', 'Radius'], ['len', 'Length']],                                      build: p => Primitives.halfcylinder(p.r, p.len, p.segments) },   // 36 steps round the curve: smooth bands and hasps
  halfsphere:   { label: 'Dome',       p: { r: 0.5, segments: 12, rings: 6 },      fields: [['r', 'Radius']],                                                         build: p => Primitives.halfsphere(p.r, p.segments, p.rings) },   // (segments and rings: a big dome, like a heap, wants more than a rivet does)
};
export const ALIAS = { rbox: 'roundbox', arch: 'halfcylinder', vault: 'halfcylinder', dome: 'halfsphere', cap: 'halfsphere' };

// the kind and the full set of numbers for a part, from what the caller gave (opts) and the defaults; null for a kind this table does not make
export function shapeOf(kind, opts = {}) {
  const k = ALIAS[kind] || kind, def = SHAPES[k];
  if (!def) return null;
  const p = { ...def.p };
  for (const name of Object.keys(p)) if (typeof opts[name] === 'number' && Number.isFinite(opts[name])) p[name] = opts[name];
  if (k === 'halfcylinder' && typeof opts.len !== 'number' && typeof opts.h === 'number') p.len = opts.h;
  if (k === 'roundbox' && typeof opts.bevel !== 'number' && typeof opts.r === 'number') p.bevel = opts.r;
  return { kind: k, p };
}
