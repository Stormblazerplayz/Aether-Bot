// Forge3D — text-to-3D browser UI.
// Primary path: POST /api/generate → real C# TextToModel meshes.
// Fallback: local CSG catalog when the CLI server is offline.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Mesh as ForgeMesh, Primitives, CSG, mergeMeshes, evaluateQuality, meshFromObj, groupsFromObj } from './engine.js?v=33';
import { EXAMPLES, parseLocalIntent } from './catalog.js?v=6';
import { buildSedanParts } from './sedan.js?v=10';
import { buildChestParts } from './chest.js?v=2';
import { SHAPES, shapeOf } from './shapes.js?v=4';
import { meshFromSolid, meshGrain } from './solidmesh.js?v=3';
// models made by code: the catalog names one of these ({ kind: 'builder', builder: 'sedan' }) and gets back named parts, each with its own colour and material
const BUILDERS = { sedan: buildSedanParts, chest: () => buildChestParts(), chestopen: () => buildChestParts({ open: 108 }) };
import * as Library from '../library.js?v=1';
import { historySave, historyAll, historyClear, historyStats, formatBytes, entryBytes } from './history.js?v=3';

const PALETTE = ['#c7ccd6', '#e0843c', '#6ea8e8', '#7cc06a', '#c97be0', '#e0b25a', '#5ad0c4', '#e5615a'];

// ---------------------------------------------------------------- viewer
const viewport = document.getElementById('viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#13151a');
scene.fog = new THREE.Fog('#13151a', 10, 28);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;

const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 120);
camera.position.set(2.6, 2.2, 3.2);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = false;
controls.target.set(0, 0.35, 0);
controls.addEventListener('change', render);

const hemi = new THREE.HemisphereLight('#cfe0ff', '#1a1612', 0.18);
scene.add(hemi);
const sun = new THREE.DirectionalLight('#fff4e0', 3.05);
sun.position.set(1.55, 1.08, 2.85); sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048); sun.shadow.camera.near = 0.4; sun.shadow.camera.far = 14;
sun.shadow.camera.left = sun.shadow.camera.bottom = -2.2;
sun.shadow.camera.right = sun.shadow.camera.top = 2.2;
sun.shadow.bias = -0.00035;
sun.shadow.normalBias = 0.025;
scene.add(sun);
const fill = new THREE.DirectionalLight('#8aa0c8', 0.12);
fill.position.set(-3.2, 1.6, -2.4);
scene.add(fill);
const rim = new THREE.DirectionalLight('#ffc89a', 0.55);
rim.position.set(-3.4, 1.7, 1.4);
scene.add(rim);
// a soft light that rides with the camera: the sun and the rim stand in front of the model, so from behind or underneath a part was nearly black and hard to model
const headlight = new THREE.DirectionalLight('#fff3e4', 0.55);
scene.add(headlight);
scene.add(headlight.target);

const grid = new THREE.GridHelper(14, 28, '#3a4150', '#222732');
grid.position.y = -0.001; grid.material.transparent = true; grid.material.opacity = 0.65; scene.add(grid);
const axes = new THREE.AxesHelper(1.15);
axes.position.y = 0.01; axes.visible = false; scene.add(axes);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.25 }));
ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);

const gizmo = new TransformControls(camera, renderer.domElement);
let gizmoStroke = null;
gizmo.addEventListener('mouseDown', () => {
  gizmoStroke = { snap: captureScene('pose'), dirty: false };
});
gizmo.addEventListener('objectChange', () => {
  if (gizmoStroke) gizmoStroke.dirty = true;
  render();
});
gizmo.addEventListener('dragging-changed', e => {
  controls.enabled = !e.value;
  if (!e.value) {
    commitGizmoStroke();
    syncTransformToServer();
  }
  render();
});
gizmo.addEventListener('change', render);
scene.add(gizmo);

// ---------------------------------------------------------------- model
let counter = 0;
const objects = new Map();

// Owner feedback 2026-11-18 ("BRo how am I supposed to make something with this on my screen"): the "Type what you want to make" welcome sat in the
// middle of the view until the scene had an object. It now steps aside the moment you start working - a click, drag or scroll in the view,
// or a key - and stays away for the session. Its own buttons (coffee mug, chair...) still work.
var emptyDismissed = false;
function dismissEmpty(e) {
  if (emptyDismissed) return;
  if (e && e.target && e.target.closest && e.target.closest('#empty button')) return;
  emptyDismissed = true;
  const el = document.getElementById('empty');
  if (el) el.classList.add('hid');
}
let selection = [];
const undoStack = [];
const redoStack = [];
let lastPrompt = '';
let lastRefine = '';
let lastGood = null;
let lastBuildLog = [];
let lastServerSig = '';
let generating = false;
let generateAbort = null;
let userCancel = false;
let pendingUrlApply = false;
let engineOnline = false;
let engineBusy = false;
let engineBusyPrompt = '';
let recentGen = null;
const recentGens = new Map();
let backgroundGen = null;
let liveJob = null;
let cancelledWait = null;
let pendingReady = null;
let pendingToastAction = null;
let lastGenerate = null;
let pendingForceRebuild = null;
let waitingOnEngine = false;
const history = [];
let viewMode = 'shaded';
let isolate = false;

function woodGrainMap() {
  if (woodGrainMap.tex) return woodGrainMap.tex;
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#9a9a9a';
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 22; i++) {
    const x0 = (i / 22) * 512 + (Math.random() - 0.5) * 10;
    g.strokeStyle = i % 3 === 0 ? '#5a5a5a' : '#b8b8b8';
    g.lineWidth = 1.1 + Math.random() * 2.4;
    g.beginPath();
    g.moveTo(x0, 0);
    for (let y = 0; y <= 512; y += 6) g.lineTo(x0 + Math.sin(y * 0.028 + i) * 7, y);
    g.stroke();
  }
  for (let i = 0; i < 140; i++) {
    g.fillStyle = '#3a3a3a';
    g.beginPath();
    g.ellipse(Math.random() * 512, Math.random() * 512, 0.7 + Math.random() * 1.4, 0.35 + Math.random() * 0.7, 0, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.8, 1.8);
  if (THREE.LinearSRGBColorSpace) tex.colorSpace = THREE.LinearSRGBColorSpace;
  woodGrainMap.tex = tex;
  return tex;
}

function goldPatinaMaps() {
  if (goldPatinaMaps.pack) return goldPatinaMaps.pack;
  const mk = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    return { c, g: c.getContext('2d') };
  };
  const rough = mk(), metal = mk(), ao = mk();
  rough.g.fillStyle = '#5a5a5a';
  rough.g.fillRect(0, 0, 256, 256);
  metal.g.fillStyle = '#ece6d4';
  metal.g.fillRect(0, 0, 256, 256);
  ao.g.fillStyle = '#e8e4dc';
  ao.g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 140; i++) {
    const x = Math.random() * 256, y = Math.random() * 256;
    const rx = 5 + Math.random() * 22, ry = 2 + Math.random() * 12, a = Math.random() * 3;
    rough.g.fillStyle = `rgba(245,235,200,${0.50 + Math.random() * 0.48})`;
    rough.g.beginPath(); rough.g.ellipse(x, y, rx, ry, a, 0, Math.PI * 2); rough.g.fill();
    metal.g.fillStyle = `rgba(18,12,6,${0.62 + Math.random() * 0.36})`;
    metal.g.beginPath(); metal.g.ellipse(x, y, rx, ry, a, 0, Math.PI * 2); metal.g.fill();
    ao.g.fillStyle = `rgba(32,18,8,${0.40 + Math.random() * 0.45})`;
    ao.g.beginPath(); ao.g.ellipse(x, y, rx * 1.2, ry * 1.2, a, 0, Math.PI * 2); ao.g.fill();
  }
  for (let i = 0; i < 90; i++) {
    const x0 = Math.random() * 256, y0 = Math.random() * 256;
    const x1 = x0 + (Math.random() - 0.5) * 40, y1 = y0 + (Math.random() - 0.5) * 40;
    rough.g.strokeStyle = `rgba(30,30,30,${0.35 + Math.random() * 0.4})`;
    rough.g.lineWidth = 0.6 + Math.random() * 1.6;
    rough.g.beginPath(); rough.g.moveTo(x0, y0); rough.g.lineTo(x1, y1); rough.g.stroke();
    metal.g.strokeStyle = `rgba(240,230,200,${0.35 + Math.random() * 0.4})`;
    metal.g.lineWidth = 0.6 + Math.random() * 1.6;
    metal.g.beginPath(); metal.g.moveTo(x0, y0); metal.g.lineTo(x1, y1); metal.g.stroke();
  }
  const tex = (canvas) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(3.4, 3.4);
    if (THREE.LinearSRGBColorSpace) t.colorSpace = THREE.LinearSRGBColorSpace;
    return t;
  };
  goldPatinaMaps.pack = { rough: tex(rough.c), metal: tex(metal.c), ao: tex(ao.c) };
  return goldPatinaMaps.pack;
}

function hash01(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

// ---- surface kinds for models made by code (chest.js and whatever comes after it). A part says what it is made of ('wood', 'iron', 'gold', 'coin', 'gem',
// 'velvet', 'plain') and its colour; the app builds that material. Wood reads the part's UVs, which run along the board, so the grain follows the plank.
function woodColorMap() {
  if (woodColorMap.tex) return woodColorMap.tex;
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 46; i++) {          // soft streaks along the grain (u is the canvas's horizontal direction)
    const y0 = (i / 46) * 512 + (Math.random() - 0.5) * 8, dark = Math.random() < 0.55;
    g.strokeStyle = dark ? `rgba(92,58,34,${0.10 + Math.random() * 0.22})` : `rgba(255,236,208,${0.10 + Math.random() * 0.18})`;
    g.lineWidth = 1 + Math.random() * 5;
    g.beginPath();
    g.moveTo(0, y0);
    for (let x = 0; x <= 512; x += 8) g.lineTo(x, y0 + Math.sin(x * 0.021 + i * 1.7) * (2 + (i % 5)) + Math.sin(x * 0.07 + i) * 1.2);
    g.stroke();
  }
  for (let i = 0; i < 5; i++) {           // a few knots
    const x = Math.random() * 512, y = Math.random() * 512, r = 5 + Math.random() * 9;
    const gr = g.createRadialGradient(x, y, 0, x, y, r * 2.6);
    gr.addColorStop(0, 'rgba(60,34,18,0.55)'); gr.addColorStop(0.5, 'rgba(96,60,36,0.22)'); gr.addColorStop(1, 'rgba(96,60,36,0)');
    g.fillStyle = gr; g.beginPath(); g.ellipse(x, y, r * 2.6, r * 1.5, 0, 0, Math.PI * 2); g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
  woodColorMap.tex = tex;
  return tex;
}
function offsetMap(base, seed, quarterTurn) {      // a copy of a shared map with its own offset (and turn), so two boards never look the same
  const t = base.clone();
  t.needsUpdate = true;
  t.center.set(0.5, 0.5);
  t.offset.set(hash01('u' + seed), hash01('v' + seed));
  t.rotation = (quarterTurn ? Math.PI / 2 : 0) + (hash01('r' + seed) - 0.5) * 0.06;
  return t;
}
function kindMaterial(kind, name, hex, extras) {
  const color = new THREE.Color(hex || '#888888');
  const h = hash01(name || 'x');
  if (kind === 'wood') {
    return new THREE.MeshStandardMaterial({
      color, roughness: 0.74, metalness: 0.0, envMapIntensity: 0.25,
      map: offsetMap(woodColorMap(), extras?.seed || name, false), bumpMap: offsetMap(woodGrainMap(), extras?.seed || name, true), bumpScale: 0.55,
    });
  }
  if (kind === 'iron' || kind === 'gold' || kind === 'coin') {
    const patina = goldPatinaMaps();
    // (the blotchy patina maps are used only as a faint bump: as a roughness map they made the iron and the gold look cracked)
    const p = kind === 'iron' ? { rough: 0.52, metal: 0.78, env: 1.0, bump: 0.05 } : kind === 'gold' ? { rough: 0.42, metal: 0.97, env: 0.95, bump: 0.03 } : { rough: 0.46, metal: 1.0, env: 0.85, bump: 0.0 };
    const m = new THREE.MeshStandardMaterial({ color, roughness: p.rough, metalness: p.metal, envMapIntensity: p.env });
    if (p.bump > 0) { m.bumpMap = patina.rough; m.bumpScale = p.bump; }
    if (kind === 'iron') m.color.multiplyScalar(0.8 + h * 0.3);
    return m;
  }
  if (kind === 'gem') {
    return new THREE.MeshPhysicalMaterial({ color, roughness: 0.05, metalness: 0.0, transmission: 0.5, thickness: 0.05, ior: 1.7, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 2.2,
      emissive: color.clone().multiplyScalar(0.18), emissiveIntensity: 1 });
  }
  if (kind === 'velvet') {
    return new THREE.MeshPhysicalMaterial({ color, roughness: 0.96, metalness: 0.0, sheen: 1.0, sheenRoughness: 0.45, sheenColor: color.clone().lerp(new THREE.Color('#ff7a8a'), 0.5), envMapIntensity: 0.2 });
  }
  if (kind === 'plain') {
    const o = { color, roughness: typeof extras?.roughness === 'number' ? extras.roughness : 0.5, metalness: typeof extras?.metalness === 'number' ? extras.metalness : 0 };
    return extras?.clearcoat > 0 ? new THREE.MeshPhysicalMaterial({ ...o, clearcoat: extras.clearcoat, clearcoatRoughness: 0.08 }) : new THREE.MeshStandardMaterial(o);
  }
  return null;
}

function materialFor(name, hex, extras) {
  const n = (name || '').toLowerCase();
  if (extras?.kind) {                      // a model made by code says what each part is made of
    const km = kindMaterial(extras.kind, name, hex, extras);
    if (km) { if (extras.doubleSide) km.side = THREE.DoubleSide; return km; }
  }
  let color = hex || '#c7ccd6', rough = 0.42, metal = 0.12;
  if (/^gold|gold|rivet|hasp|keyhole|crest|fleur|scroll|medallion|hingepin|boss/.test(n)) {
    const h = hash01(n);
    const highlight = new THREE.Color('#e8c056');
    const antique = new THREE.Color('#0a0603');
    const isWorn = /band|corner|hoop/.test(n);
    color = highlight.clone().lerp(antique, (isWorn ? 0.62 : 0.42) + h * 0.34);
    metal = isWorn ? 0.32 + h * 0.14 : 0.46 + h * 0.16;
    rough = isWorn ? 0.68 + h * 0.18 : 0.50 + h * 0.26;
    const patina = goldPatinaMaps();
    return new THREE.MeshStandardMaterial({
      color, metalness: metal, roughness: rough, envMapIntensity: isWorn ? 0.04 : 0.08,
      roughnessMap: patina.rough, metalnessMap: patina.metal, aoMap: patina.ao,
      aoMapIntensity: isWorn ? 1.75 : 1.58, bumpMap: patina.rough, bumpScale: isWorn ? 0.32 : 0.22,
    });
  } else if (n.startsWith('wood')) {
    color = '#5a3524'; rough = 0.78; metal = 0.03;
    const grain = woodGrainMap();
    return new THREE.MeshStandardMaterial({
      color, roughness: rough, metalness: metal, envMapIntensity: 0.18,
      bumpMap: grain, bumpScale: 0.30, roughnessMap: grain,
    });
  } else if (/^wood|wood/.test(n)) {
    color = hex || '#4a2a14'; rough = 0.58; metal = 0.04;
  } else if (/wheel|grill|knob|hinge|handle|bracket|pole|finial/.test(n)) { color = hex || '#8a919c'; metal = 0.55; rough = 0.28; }
  else if (/shade|cushion|pillow|mattress|seat/.test(n)) { color = hex || '#c4a07a'; rough = 0.7; metal = 0.02; }
  else if (/wood|leg|top|shelf|plank|frame|door|case|arm|back|headboard|crown/.test(n)) { color = hex || '#b08968'; rough = 0.62; metal = 0.04; }
  else if (/body|mug|vase|bowl|lip/.test(n)) { color = hex || '#d8dde6'; rough = 0.35; metal = 0.08; }
  else if (/window|light|glass/.test(n)) { color = hex || '#9ec5e8'; rough = 0.12; metal = 0.2; }
  if (extras?.color) color = extras.color;
  if (typeof extras?.roughness === 'number') rough = extras.roughness;
  if (typeof extras?.metalness === 'number') metal = extras.metalness;
  const std0 = (extras && extras.clearcoat > 0)
    ? new THREE.MeshPhysicalMaterial({ color, roughness: rough, metalness: metal, envMapIntensity: 1.2, clearcoat: extras.clearcoat, clearcoatRoughness: 0.06 })      // (car paint: a glossy clear layer over the colour)
    : new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, envMapIntensity: 1.0 });
  const std = std0;
  if (extras?.doubleSide) std.side = THREE.DoubleSide;
  if (typeof extras?.opacity === 'number' && extras.opacity < 1) { std.transparent = true; std.opacity = extras.opacity; std.depthWrite = false; std.userData.baseOpacity = extras.opacity; }
  if (typeof extras?.envMapIntensity === 'number') std.envMapIntensity = extras.envMapIntensity;
  if (extras?.emissive) { std.emissive = new THREE.Color(extras.emissive); std.emissiveIntensity = typeof extras.emissiveIntensity === 'number' ? extras.emissiveIntensity : 1; }
  return std;
}

function applyView(mat) {
  mat.wireframe = viewMode === 'wire';
  const base = typeof mat.userData?.baseOpacity === 'number' ? mat.userData.baseOpacity : 1;     // glass keeps its own see-through level
  mat.transparent = viewMode === 'xray' || base < 1;
  mat.opacity = viewMode === 'xray' ? Math.min(0.38, base) : base;
  mat.depthWrite = viewMode !== 'xray' && base >= 1;
}

function addObject(forgeMesh, name, position, hex, silent, extras) {
  const id = `${name}_${++counter}`;
  const mat = materialFor(name, hex, extras ? { ...extras, seed: id } : extras);      // (seed: each part gets its own wood grain, even when two parts share a name)
  applyView(mat);
  if (extras && extras.kind === 'wood' && !forgeMesh.uv) meshGrain(forgeMesh);      // wood grain runs along the part's longest side
  const obj3d = new THREE.Mesh(forgeMesh.toGeometry(), mat);
  obj3d.castShadow = obj3d.receiveShadow = true;
  if (position) obj3d.position.copy(position);
  obj3d.userData.forgeId = id;
  scene.add(obj3d);
  // (extras: what a model made by code asked for, kept so undo and duplicate can build the same material again)
  objects.set(id, { id, name, mesh: forgeMesh, obj3d, color: hex || PALETTE[objects.size % PALETTE.length], extras: extras || null, userData: { locked: false } });
  if (!silent) refreshOutliner();
  return id;
}

function removeObject(id) {
  const o = objects.get(id); if (!o) return;
  if (o.obj3d.parent) o.obj3d.parent.remove(o.obj3d);
  else scene.remove(o.obj3d);
  o.obj3d.geometry.dispose();
  if (o.obj3d.material) o.obj3d.material.dispose();
  objects.delete(id);
  selection = selection.filter(s => s !== id);
}

function historyBase(h) {
  if (h?.base) return h.base;
  const p = h?.prompt || '';
  const i = p.indexOf(' → ');
  return i > 0 ? p.slice(0, i) : p;
}

function captureScene(kind = 'full') {
  return {
    kind,
    selection: selection.map(id => objects.get(id)?.name).filter(Boolean),
    objects: [...objects.values()].map(o => ({
      name: o.name,
      mesh: kind === 'pose' ? null : o.mesh.clone(),
      color: o.color,
      extras: o.extras || null,
      shape: o.shape || null,
      pos: o.obj3d.position.clone(), rot: o.obj3d.rotation.clone(), scl: o.obj3d.scale.clone(),
    })),
    lastPrompt,
    lastRefine,
    lastGood,
    lastBuildLog: lastBuildLog.slice(),
    crumb: document.getElementById('crumb')?.textContent || '',
    promptValue: document.getElementById('prompt')?.value || '',
    refineValue: document.getElementById('refine')?.value || '',
  };
}

function commitGizmoStroke() {
  if (!gizmoStroke?.dirty || !gizmoStroke.snap) { gizmoStroke = null; return; }
  undoStack.push(gizmoStroke.snap);
  redoStack.length = 0;
  if (undoStack.length > 40) undoStack.shift();
  gizmoStroke = null;
  syncUndoChrome();
  bakeLiveHistory();
  syncAddressBar();
}

function selectByNames(names) {
  if (!names?.length) { select([]); return; }
  const ids = [];
  for (const n of names) {
    const hit = [...objects.values()].find(o => o.name === n && !ids.includes(o.id));
    if (hit) ids.push(hit.id);
  }
  select(ids);
}

function applyPoses(snap) {
  const list = [...objects.values()];
  (snap.objects || []).forEach((s, i) => {
    const o = list[i];
    if (!o) return;
    o.obj3d.position.copy(s.pos);
    o.obj3d.rotation.copy(s.rot);
    o.obj3d.scale.copy(s.scl);
  });
  if (snap.lastPrompt != null) lastPrompt = snap.lastPrompt;
  if (snap.lastRefine != null) lastRefine = snap.lastRefine;
  if (snap.crumb) {
    const crumb = document.getElementById('crumb');
    if (crumb) crumb.textContent = snap.crumb;
  }
  const prompt = document.getElementById('prompt');
  if (prompt && lastPrompt) prompt.value = lastPrompt;
  selectByNames(snap.selection);
  status();
  render();
  bakeLiveHistory();
  renderHistory();
  syncAddressBar();
}

function captureWorldEdits() {
  return [...objects.values()].map(o => {
    o.obj3d.updateMatrixWorld(true);
    const world = new THREE.Box3().setFromObject(o.obj3d).getCenter(new THREE.Vector3());
    o.obj3d.geometry.computeBoundingBox();
    const local = o.obj3d.geometry.boundingBox.getCenter(new THREE.Vector3());
    return {
      name: o.name,
      world,
      local,
      pos: o.obj3d.position.clone(),
      rot: o.obj3d.rotation.clone(),
      scl: o.obj3d.scale.clone(),
    };
  });
}

function applyWorldEdits(edits) {
  if (!edits?.length) return 0;
  const used = new Set();
  const names = [];
  for (const e of edits) {
    const o = [...objects.values()].find(x => x.name === e.name && !used.has(x.id));
    if (!o) continue;
    used.add(o.id);
    if (e.rot && Math.abs(e.rot.x) + Math.abs(e.rot.y) + Math.abs(e.rot.z) > 1e-4)
      o.obj3d.rotation.copy(e.rot);
    if (e.scl && Math.abs(e.scl.x - 1) + Math.abs(e.scl.y - 1) + Math.abs(e.scl.z - 1) > 1e-4)
      o.obj3d.scale.copy(e.scl);
    o.obj3d.updateMatrixWorld(true);
    const now = new THREE.Box3().setFromObject(o.obj3d).getCenter(new THREE.Vector3());
    const dx = e.world.x - now.x;
    const dz = e.world.z - now.z;
    const movedY = Math.abs(e.pos.y) > 0.02 || Math.abs(e.world.y - e.local.y) > 0.02;
    const dy = movedY ? (e.world.y - now.y) : 0;
    if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-4) continue;
    o.obj3d.position.x += dx;
    o.obj3d.position.y += dy;
    o.obj3d.position.z += dz;
    names.push(o.name);
  }
  if (names.length) {
    refreshOutliner();
    selectByNames(names.slice(0, 1));
    frameToFit();
    render();
  }
  return names.length;
}

function applyLocalPoses(poses) {
  return applyWorldEdits(poses);
}

function partBox(name) {
  const o = [...objects.values()].find(x => x.name === name || x.id === name);
  if (!o) return null;
  o.obj3d.updateMatrixWorld(true);
  const s = new THREE.Box3().setFromObject(o.obj3d).getSize(new THREE.Vector3());
  return {
    name: o.name,
    w: +s.x.toFixed(4), h: +s.y.toFixed(4), d: +s.z.toFixed(4),
    rx: +o.obj3d.rotation.x.toFixed(4),
    ry: +o.obj3d.rotation.y.toFixed(4),
    rz: +o.obj3d.rotation.z.toFixed(4),
  };
}

function partWorld(name) {
  const o = [...objects.values()].find(x => x.name === name || x.id === name);
  if (!o) return null;
  o.obj3d.updateMatrixWorld(true);
  const c = new THREE.Box3().setFromObject(o.obj3d).getCenter(new THREE.Vector3());
  return { name: o.name, x: +c.x.toFixed(4), y: +c.y.toFixed(4), z: +c.z.toFixed(4) };
}

function partPoses() {
  return [...objects.values()].map(o => ({
    id: o.id,
    name: o.name,
    x: +o.obj3d.position.x.toFixed(4),
    y: +o.obj3d.position.y.toFixed(4),
    z: +o.obj3d.position.z.toFixed(4),
    sx: +o.obj3d.scale.x.toFixed(4),
    sy: +o.obj3d.scale.y.toFixed(4),
    sz: +o.obj3d.scale.z.toFixed(4),
    rx: +o.obj3d.rotation.x.toFixed(4),
    ry: +o.obj3d.rotation.y.toFixed(4),
    rz: +o.obj3d.rotation.z.toFixed(4),
  }));
}

function gizmoHandleClient(axis = 'Y') {
  if (!selection.length) return null;
  const o = objects.get(selection[0]);
  const origin = new THREE.Vector3();
  o.obj3d.getWorldPosition(origin);
  const tip = origin.clone();
  if (axis === 'Y') tip.y += 0.55;
  else if (axis === 'X') tip.x += 0.55;
  else tip.z += 0.55;
  const toClient = p => {
    const v = p.clone().project(camera);
    const r = renderer.domElement.getBoundingClientRect();
    return { x: +((v.x * 0.5 + 0.5) * r.width + r.left).toFixed(1), y: +((-v.y * 0.5 + 0.5) * r.height + r.top).toFixed(1) };
  };
  return { from: toClient(tip), to: { x: toClient(tip).x, y: toClient(tip).y - 48 } };
}

function dragSelected(delta = {}) {
  if (!selection.length) return false;
  const snap = captureScene('pose');
  for (const id of selection) {
    const o = objects.get(id);
    if (!o) continue;
    if (delta.x) o.obj3d.position.x += delta.x;
    if (delta.y) o.obj3d.position.y += delta.y;
    if (delta.z) o.obj3d.position.z += delta.z;
    if (delta.sx) o.obj3d.scale.x *= delta.sx;
    if (delta.sy) o.obj3d.scale.y *= delta.sy;
    if (delta.sz) o.obj3d.scale.z *= delta.sz;
    if (delta.rx) o.obj3d.rotation.x += delta.rx;
    if (delta.ry) o.obj3d.rotation.y += delta.ry;
    if (delta.rz) o.obj3d.rotation.z += delta.rz;
  }
  undoStack.push(snap);
  redoStack.length = 0;
  if (undoStack.length > 40) undoStack.shift();
  syncUndoChrome();
  bakeLiveHistory();
  syncAddressBar();
  status();
  render();
  return true;
}

function syncUndoChrome() {
  const u = document.getElementById('btnUndo');
  const r = document.getElementById('btnRedo');
  if (u) {
    u.disabled = !undoStack.length;
    u.title = undoStack.length ? `Undo (${undoStack.length})` : 'Nothing to undo';
  }
  if (r) {
    r.disabled = !redoStack.length;
    r.title = redoStack.length ? `Redo (${redoStack.length})` : 'Nothing to redo';
  }
}

let snapshotsOff = false;     // set by forge3d.hand.batch: a scripted run of many steps takes one undo point at the start, not one per step
function snapshot(opts = {}) {
  if (snapshotsOff) return;
  if (!opts.force && !objects.size && !lastGood && !lastPrompt) {
    syncUndoChrome();
    return;
  }
  undoStack.push(captureScene());
  if (opts.clearRedo !== false) redoStack.length = 0;
  if (undoStack.length > 40) undoStack.shift();
  syncUndoChrome();
}

function applyScene(snap) {
  if (!Array.isArray(snap) && snap.kind === 'pose' && (snap.objects || []).length === objects.size) {
    applyPoses(snap);
    return;
  }
  [...objects.keys()].forEach(removeObject);
  counter = 0;
  const rows = Array.isArray(snap) ? snap : (snap.objects || []);
  for (const s of rows) {
    const id = addObject(s.mesh, s.name, undefined, s.color, true, s.extras || undefined);
    const o = objects.get(id);
    o.obj3d.position.copy(s.pos); o.obj3d.rotation.copy(s.rot); o.obj3d.scale.copy(s.scl);
    o.shape = s.shape || null;
  }
  if (!Array.isArray(snap)) {
    lastPrompt = snap.lastPrompt || '';
    lastRefine = snap.lastRefine || '';
    lastGood = snap.lastGood || null;
    lastBuildLog = (snap.lastBuildLog || []).slice();
    overlayLog.length = 0;
    overlayLog.push(...lastBuildLog);
    renderBuildLog();
    if (lastGood) showQuality(lastGood);
    else showQuality(null);
    const crumb = document.getElementById('crumb');
    if (crumb) crumb.textContent = snap.crumb || (lastPrompt ? lastPrompt : 'Untitled · text to 3D');
    const prompt = document.getElementById('prompt');
    if (prompt) {
      prompt.value = (!rows.length && !snap.lastPrompt)
        ? ''
        : (lastPrompt || snap.promptValue || '');
    }
    const refine = document.getElementById('refine');
    if (refine && snap.refineValue != null) {
      refine.value = (!rows.length && !snap.lastPrompt) ? '' : snap.refineValue;
    }
    const btnR = document.getElementById('btnRefine');
    if (btnR) btnR.disabled = !engineOnline || !lastPrompt;
    if (lastPrompt) suggestFollowUps(lastPrompt);
    else {
      const box = document.getElementById('followHints');
      if (box) box.innerHTML = '';
    }
  }
  refreshOutliner();
  if (!Array.isArray(snap) && snap.selection?.length) selectByNames(snap.selection);
  else select([]);
  status();
  frameToFit();
  render();
  bakeLiveHistory();
  renderHistory();
  syncAddressBar();
}


const opQueue = [];
let isProcessingQueue = false;

async function processQueue() {
  if (isProcessingQueue) return;
  isProcessingQueue = true;
  while (opQueue.length > 0) {
    const { opJson, resolve, reject } = opQueue.shift();
    try {
      const result = await executeOpInternal(opJson);
      resolve(result);
    } catch (e) {
      reject(e);
    }
  }
  isProcessingQueue = false;
}

async function executeOpInternal(opJson) {
  if (!engineOnline) {
    toast('Engine offline.', true);
    return { ok: false };
  }
  try {
    const r = await fetch('/api/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opJson),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, explanation: e.message };
  }
}

// We rewrite executeOp to use the queue
async function executeOp(opJson) {
  return new Promise((resolve, reject) => {
    opQueue.push({ opJson, resolve, reject });
    processQueue();
  });
}



async function undoOp() {
  if (!engineOnline) return;
  try {
    const r = await fetch('/api/undo', { method: 'POST' });
    const data = await r.json();
    if (data.ok) {
      loadPayload(data, { record: false });
      status();
      render();
    }
  } catch (e) {
    console.error('Undo failed', e);
  }
}


function redo() {
  if (!redoStack.length) return false;
  const next = redoStack[redoStack.length - 1];
  const pose = !Array.isArray(next) && next?.kind === 'pose';
  undoStack.push(captureScene(pose ? 'pose' : 'full'));
  if (undoStack.length > 40) undoStack.shift();
  applyScene(redoStack.pop());
  hideError();
  syncUndoChrome();
  toast(pose
    ? (lastPrompt ? `Redid transform — ${lastPrompt}` : 'Redid transform')
    : (lastPrompt ? `Redid — ${lastPrompt}` : 'Redid'));
  return true;
}

// Ctrl+Z: the mirror of redo(). The current state goes on the redo stack, the last undo snapshot comes back.
function undo() {
  if (!undoStack.length) return false;
  const prev = undoStack[undoStack.length - 1];
  const pose = !Array.isArray(prev) && prev?.kind === 'pose';
  redoStack.push(captureScene(pose ? 'pose' : 'full'));
  if (redoStack.length > 40) redoStack.shift();
  applyScene(undoStack.pop());
  hideError();
  syncUndoChrome();
  toast(pose
    ? (lastPrompt ? `Undid transform — ${lastPrompt}` : 'Undid transform')
    : (lastPrompt ? `Undid — ${lastPrompt}` : 'Undid'));
  return true;
}

function restore() { return undo(); }

function addPrimitive(kind, opts = {}) {
  if (opts.record !== false) snapshot();
  let mesh, name = kind;
  if (kind === 'box') mesh = Primitives.box(opts.w ?? 1, opts.h ?? 1, opts.d ?? 1);
  else if (kind === 'sphere') { mesh = Primitives.sphere(opts.r ?? 0.5, opts.segments ?? 28, opts.rings ?? 18); name = 'sphere'; }
  else if (kind === 'cone') { mesh = Primitives.cone(opts.r ?? 0.5, opts.h ?? 1, opts.segments ?? 32); name = 'cone'; }
  else if (kind === 'torus') { mesh = Primitives.torus(opts.R ?? 0.5, opts.r ?? 0.14); name = 'torus'; }
  else if (kind === 'roundbox' || kind === 'rbox') { mesh = SHAPES.roundbox.build(shapeOf('roundbox', opts).p); name = 'roundbox'; }
  else if (kind === 'halfcylinder' || kind === 'arch' || kind === 'vault') {
    mesh = SHAPES.halfcylinder.build(shapeOf('halfcylinder', opts).p);        // the same builder the Properties panel rebuilds with
    name = 'halfcylinder';
  }
  else if (kind === 'halfsphere' || kind === 'dome' || kind === 'cap') {
    mesh = SHAPES.halfsphere.build(shapeOf('halfsphere', opts).p);
    name = 'halfsphere';
  }
  else if (kind === 'quartersphere' || kind === 'qsphere') {
    mesh = Primitives.quartersphere(opts.rx ?? opts.r ?? 0.5, opts.ry ?? opts.r ?? 0.5, opts.rz ?? opts.r ?? 0.5);
    name = 'quartersphere';
  }
  else if (kind === 'shallowvault') {
    mesh = Primitives.shallowvault(opts.halfDepth ?? opts.r ?? 0.32, opts.height ?? opts.h ?? 0.22, opts.len ?? 1);
    name = 'shallowvault';
  }
  else if (kind === 'paneledvault' || kind === 'pvault') {
    mesh = Primitives.paneledvault(opts.halfDepth ?? opts.r ?? 0.32, opts.height ?? opts.h ?? 0.22, opts.len ?? 1);
    name = 'paneledvault';
  }
  else if (kind === 'paneledbox' || kind === 'pbox') {
    mesh = Primitives.paneledbox(opts.w ?? opts.width ?? 1, opts.h ?? opts.height ?? 1, opts.d ?? opts.depth ?? 1);
    name = 'paneledbox';
  }
  else if (kind === 'relief' || kind === 'fleur' || kind === 'scroll' || kind === 'rosette' || kind === 'haspstamp') {
    mesh = Primitives.relief(opts.kind ?? 0, opts.scale ?? opts.r ?? 0.16, opts.t ?? 0.024);
    name = 'relief';
  }
  else if (kind === 'vaultrelief' || kind === 'lidstamp' || kind === 'vaultstamp') {
    mesh = Primitives.vaultrelief(opts.kind ?? 0, opts.scale ?? opts.r ?? 0.16, opts.t ?? 0.024, opts.halfDepth ?? 0.35, opts.height ?? 0.22);
    name = 'vaultrelief';
  }
  else mesh = Primitives.cylinder(opts.r ?? 0.5, opts.h ?? 1);
  const id = addObject(mesh, opts.name ?? name, opts.position, undefined, opts.silent);
  const shape = shapeOf(kind, opts);              // the part remembers its shape and numbers: the Properties panel can change them later
  if (shape) objects.get(id).shape = shape;
  select([id]); status();
  return id;
}

function boolean(op, opts = {}) {
  if (selection.length !== 2) { toast(selection.length < 2 ? 'Select two parts (click, then shift-click) for a boolean.' : 'A boolean needs exactly two parts: the first changes, the second is the tool.'); return; }
  const target = objects.get(selection[0]); const tool = objects.get(selection[1]);
  if (!target || !tool) { toast('Those parts are gone: select two that are in the scene.', true); return; }
  target.obj3d.updateMatrixWorld(true); tool.obj3d.updateMatrixWorld(true);
  const a = target.mesh.clone().transform(target.obj3d.matrixWorld.clone());
  const b = tool.mesh.clone().transform(tool.obj3d.matrixWorld.clone());
  let result;
  try { result = CSG[op](a, b); } catch (e) { toast('Boolean failed: ' + e.message, true); return; }
  // An empty result (the tool swallows the target, or the two do not touch for a subtract) would leave an invisible part: refuse it, change nothing.
  if (!result.triangleCount) { toast(`That ${op} would leave nothing, so it was not applied.`, true); return; }
  if (opts.record !== false) snapshot();
  removeObject(tool.id);
  if (target.extras && target.extras.kind === 'wood') meshGrain(result);
  result.smooth = 38;       // a cut part is loose triangles: shade it by crease angle so curves stay smooth and the cut edges stay sharp
  target.mesh = result;
  target.shape = null;      // a cut or joined part is no longer a plain shape: its numbers would rebuild the old one
  target.obj3d.geometry.dispose();
  target.obj3d.geometry = result.toGeometry();
  target.obj3d.position.set(0, 0, 0); target.obj3d.rotation.set(0, 0, 0); target.obj3d.scale.set(1, 1, 1);
  select([target.id]); status();
}

function deleteSelected() {
  if (!selection.length) return;
  snapshot();
  [...selection].forEach(removeObject);
  refreshOutliner(); select([]); status();
}

// ---------------------------------------------------------------- Duplicate / Mirror / Array
// All three run in the browser, so they work in the plain app launch with no C# engine. The right-click menu and Ctrl+M / Ctrl+L used to
// send Mirror and Array to the engine, which in that launch only answered "Engine offline."; there was no Duplicate at all.

// A copy of one part: its own mesh and material, the same position, rotation and scale.
function copyPart(o) {
  const id = addObject(o.mesh.clone(), o.name, undefined, o.color, true, o.extras || undefined);
  const n = objects.get(id);
  if (o.extras && o.extras.kind === 'wood') { n.obj3d.material.color.copy(o.obj3d.material.color); n.obj3d.material.roughness = o.obj3d.material.roughness; }
  else { n.obj3d.material.dispose(); n.obj3d.material = o.obj3d.material.clone(); }
  applyView(n.obj3d.material);
  n.obj3d.position.copy(o.obj3d.position);
  n.obj3d.rotation.copy(o.obj3d.rotation);
  n.obj3d.scale.copy(o.obj3d.scale);
  n.shape = o.shape ? JSON.parse(JSON.stringify(o.shape)) : null;
  return n;
}

function finishCopies(ids, message) {
  refreshOutliner(); select(ids); status(); render();
  bakeLiveHistory(); syncAddressBar();
  toast(message);
}

function duplicateSelected() {
  const src = selection.map(id => objects.get(id)).filter(Boolean);
  if (!src.length) { toast('Select a part first.'); return; }
  // step the copies sideways by the width of the whole selection, so they are not hidden inside the originals
  const box = new THREE.Box3();
  for (const o of src) { o.obj3d.updateMatrixWorld(true); box.union(new THREE.Box3().setFromObject(o.obj3d)); }
  const step = Math.max(0.1, box.max.x - box.min.x) + 0.1;
  snapshot();
  const made = src.map(o => { const n = copyPart(o); n.obj3d.position.x += step; return n.id; });
  finishCopies(made, made.length === 1 ? 'Duplicated. Drag it, or type a position, to place the copy.' : `Duplicated ${made.length} parts.`);
}

// A copy reflected across a world plane through the origin: axis 'x' is the X=0 plane (left/right), 'y' is up/down, 'z' is front/back.
// The copy keeps the shape in world positions with its pivot at the origin.
function mirrorCopy(axis) {
  const k = { x: 0, y: 1, z: 2 }[String(axis).toLowerCase()];
  if (k === undefined) { toast('Mirror across X, Y or Z.', true); return; }
  const src = selection.map(id => objects.get(id)).filter(Boolean);
  if (!src.length) { toast('Select a part first.'); return; }
  snapshot();
  const made = [];
  let onPlane = 0;
  for (const o of src) {
    const m = worldMesh(o);
    const lo = Math.min(...m.vertices.map(v => [v.x, v.y, v.z][k])), hi = Math.max(...m.vertices.map(v => [v.x, v.y, v.z][k]));
    if (Math.abs(lo + hi) < 1e-3) onPlane++;
    for (const v of m.vertices) { if (k === 0) v.x = -v.x; else if (k === 1) v.y = -v.y; else v.z = -v.z; }
    // a reflection turns every face inside out: swap two corners of each triangle to turn them back
    for (let i = 0; i < m.indices.length; i += 3) { const t = m.indices[i + 1]; m.indices[i + 1] = m.indices[i + 2]; m.indices[i + 2] = t; }
    const id = addObject(m, o.name, undefined, o.color, true, o.extras || undefined);
    const n = objects.get(id);
    n.obj3d.material.dispose();
    n.obj3d.material = o.obj3d.material.clone();
    applyView(n.obj3d.material);
    made.push(id);
  }
  const plane = ['X', 'Y', 'Z'][k];
  finishCopies(made, onPlane
    ? `Mirrored across ${plane}=0, but ${onPlane === made.length ? 'the part is' : 'some parts are'} centred on that plane, so the copy sits on top of the original.`
    : `Mirrored a copy across ${plane}=0.`);
}

function promptMirror() {
  if (!selection.length) { toast('Select a part first.'); return; }
  const a = prompt('Mirror a copy across which plane? X = left/right, Y = up/down, Z = front/back', 'X');
  if (a !== null) mirrorCopy(a.trim());
}

// count is the total including the original, like the engine's array; offset is the step between copies.
function arrayParts(count, offset) {
  count = Math.floor(count);
  if (!(count >= 2 && count <= 100)) { toast('An array needs 2 to 100 in total.', true); return; }
  if (!Array.isArray(offset) || offset.length < 3 || offset.slice(0, 3).some(n => !isFinite(n))) { toast('The step must be three numbers, like 1,0,0.', true); return; }
  const src = selection.map(id => objects.get(id)).filter(Boolean);
  if (!src.length) { toast('Select a part first.'); return; }
  snapshot();
  const made = [];
  for (const o of src) {
    for (let i = 1; i < count; i++) {
      const n = copyPart(o);
      n.obj3d.position.x += offset[0] * i; n.obj3d.position.y += offset[1] * i; n.obj3d.position.z += offset[2] * i;
      made.push(n.id);
    }
  }
  finishCopies(made, `Made ${made.length} copies.`);
}

function promptArray() {
  if (!selection.length) { toast('Select a part first.'); return; }
  const c = prompt('How many in total, including this one? (2 to 100)', '3');
  if (c === null) return;
  const s = prompt('Step between copies, as x,y,z', '1,0,0');
  if (s === null) return;
  arrayParts(parseInt(c, 10), s.split(',').map(t => parseFloat(t)));
}

// ---------------------------------------------------------------- by hand: change a part's shape numbers, its surface, and repeat parts round an axis
// A part made from a shape (box, round box, arch, dome...) remembers its numbers; changing one rebuilds the part in place (no scaling, so a bevel stays a bevel).
function rebuildShape(id, patch) {
  const o = objects.get(id), def = o && o.shape && SHAPES[o.shape.kind];
  if (!def) return false;
  const p = { ...o.shape.p, ...patch };
  if (['w', 'h', 'd', 'r', 'R', 'len'].some(k => k in p && !(p[k] > 0)) || ('bevel' in p && !(p.bevel >= 0))) { toast('A size must be more than 0.', true); return false; }
  snapshot();
  const mesh = def.build(p);
  if (o.extras && o.extras.kind === 'wood') meshGrain(mesh);
  o.mesh = mesh;
  o.obj3d.geometry.dispose();
  o.obj3d.geometry = mesh.toGeometry();
  o.shape = { kind: o.shape.kind, p };
  render(); status();
  return true;
}
function renderShapeFields(o) {
  const group = document.getElementById('propShapeGroup'), grid = document.getElementById('propShapeGrid');
  if (!group || !grid) return;
  const def = o && o.shape && SHAPES[o.shape.kind];
  if (!def) { group.style.display = 'none'; return; }
  group.style.display = '';
  grid.innerHTML = '<label style="grid-column:1/-1;color:var(--faint)">' + def.label + '</label>' + def.fields.map(([k, label]) =>
    `<label>${label}</label><input type="number" step="${k === 'bevel' ? 0.005 : 0.05}" min="0" data-shape="${k}" value="${(+o.shape.p[k]).toFixed(4)}">`).join('');
  grid.querySelectorAll('input').forEach(inp => inp.addEventListener('change', () => {
    const v = parseFloat(inp.value);
    if (Number.isFinite(v)) { if (rebuildShape(o.id, { [inp.dataset.shape]: v })) updatePropPanel(); else inp.value = (+o.shape.p[inp.dataset.shape]).toFixed(4); }
  }));
}

// what a part is made of: '' (the plain default), or one of the kinds from kindMaterial (wood, iron, gold, coin, gem, velvet, plain). The colour picker tints it.
const KIND_COLOR = { wood: '#7a4c2c', iron: '#2e2e34', gold: '#d6a834', coin: '#cf9a22', gem: '#c4102e', velvet: '#7d1424', plain: '#9aa0aa' };
function setPartKind(id, kind, hex) {
  const o = objects.get(id);
  if (!o) return false;
  if (kind && !KIND_COLOR[kind]) { toast(`Unknown surface “${kind}”.`, true); return false; }
  snapshot();
  const extras = { ...(o.extras || {}) };
  const color = hex || (kind ? KIND_COLOR[kind] : '#' + o.obj3d.material.color.getHexString());
  if (kind) extras.kind = kind; else delete extras.kind;
  extras.color = color;
  const mat = materialFor(o.name, color, { ...extras, seed: o.id });
  applyView(mat);
  o.obj3d.material.dispose();
  o.obj3d.material = mat;
  o.extras = extras;
  o.color = color;
  if (kind === 'wood') meshGrain(o.mesh); else o.mesh.uv = null;      // wood gets lengthways grain; anything else goes back to the automatic mapping
  o.obj3d.geometry.dispose();
  o.obj3d.geometry = o.mesh.toGeometry();
  render();
  return true;
}
document.getElementById('propKind')?.addEventListener('change', e => { if (selection.length) { for (const id of selection) setPartKind(id, e.target.value); updatePropPanel(); } });

// copies of the selected parts turned round a world axis through a point: `count` in all (the original counts), each one `stepDeg` further round. The nine staves of
// a barrel lid, the bolts of a wheel, the spokes of a hub.
function arrayAround(count, axis, stepDeg, pivot = [0, 0, 0]) {
  count = Math.floor(count);
  const dir = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[String(axis).toLowerCase()];
  if (!dir) { toast('Turn round X, Y or Z.', true); return []; }
  if (!(count >= 2 && count <= 200)) { toast('An array needs 2 to 200 in total.', true); return []; }
  if (!Number.isFinite(stepDeg) || stepDeg === 0 || !Array.isArray(pivot) || pivot.length < 3 || pivot.slice(0, 3).some(n => !Number.isFinite(n))) { toast('Give an angle that is not 0, and a point like 0,0.5,0.', true); return []; }
  const src = selection.map(id => objects.get(id)).filter(Boolean);
  if (!src.length) { toast('Select a part first.'); return []; }
  snapshot();
  const made = [], ax = new THREE.Vector3(...dir), pv = new THREE.Vector3(pivot[0], pivot[1], pivot[2]);
  for (const o of src) for (let i = 1; i < count; i++) {
    const n = copyPart(o), q = new THREE.Quaternion().setFromAxisAngle(ax, THREE.MathUtils.degToRad(stepDeg * i));
    n.obj3d.position.sub(pv).applyQuaternion(q).add(pv);
    n.obj3d.quaternion.premultiply(q);
    made.push(n.id);
  }
  finishCopies(made, `Made ${made.length} copies round the ${String(axis).toUpperCase()} axis.`);
  return made;
}
// Turn the selected parts where they stand, round a line through a point (no copies): a lid swung open on its hinge, a handle turned down.
function turnParts(axis, deg, pivot = [0, 0, 0]) {
  const dir = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[String(axis).toLowerCase()];
  if (!dir) { toast('Turn round X, Y or Z.', true); return []; }
  if (!Number.isFinite(deg) || deg === 0 || !Array.isArray(pivot) || pivot.length < 3 || pivot.slice(0, 3).some(n => !Number.isFinite(n))) { toast('Give an angle that is not 0, and a point like 0,0.5,0.', true); return []; }
  const src = selection.map(id => objects.get(id)).filter(Boolean);
  if (!src.length) { toast('Select a part first.'); return []; }
  snapshot();
  const ax = new THREE.Vector3(...dir), pv = new THREE.Vector3(pivot[0], pivot[1], pivot[2]), q = new THREE.Quaternion().setFromAxisAngle(ax, THREE.MathUtils.degToRad(deg));
  for (const o of src) { o.obj3d.position.sub(pv).applyQuaternion(q).add(pv); o.obj3d.quaternion.premultiply(q); }
  refreshOutliner(); status(); render(); bakeLiveHistory(); syncAddressBar();
  toast(`Turned ${src.length} part${src.length === 1 ? '' : 's'} ${deg} degrees round the ${String(axis).toUpperCase()} axis.`);
  return src.map(o => o.id);
}
function promptTurn() {
  if (!selection.length) { toast('Select a part first.'); return; }
  const ax = prompt('Turn round which axis? X, Y or Z', 'X'); if (ax === null) return;
  const dg = prompt('How many degrees? (a minus turns the other way)', '90'); if (dg === null) return;
  const pv = prompt('Turn round which point? x,y,z', '0,0,0'); if (pv === null) return;
  turnParts(ax.trim(), parseFloat(dg), pv.split(',').map(t => parseFloat(t)));
}
function promptArrayAround() {
  if (!selection.length) { toast('Select a part first.'); return; }
  const c = prompt('How many in total, including this one? (2 to 200)', '9'); if (c === null) return;
  const ax = prompt('Turn round which axis? X, Y or Z', 'X'); if (ax === null) return;
  const st = prompt('Angle between copies, in degrees', '20'); if (st === null) return;
  const pv = prompt('Turn round which point? x,y,z', '0,0,0'); if (pv === null) return;
  arrayAround(parseInt(c, 10), ax.trim(), parseFloat(st), pv.split(',').map(t => parseFloat(t)));
}

// Save and open a hand-built scene as a small file: parts made from a shape are stored as their shape and numbers, anything edited (booleans, mirrors) as its mesh.
const r5 = v => Math.round(v * 1e5) / 1e5;
function sceneToJson() {
  return {
    v: 1, kind: 'forge3d-scene', title: lastPrompt || 'Forge3D scene',
    parts: [...objects.values()].map(o => {
      const rec = { name: o.name, color: o.color, extras: o.extras || null,
        pos: o.obj3d.position.toArray().map(r5), rot: [o.obj3d.rotation.x, o.obj3d.rotation.y, o.obj3d.rotation.z].map(r5), scl: o.obj3d.scale.toArray().map(r5) };
      if (o.shape) rec.shape = o.shape;
      else { const w = o.mesh.welded(); rec.mesh = { v: w.vertices.flatMap(v => [r5(v.x), r5(v.y), r5(v.z)]), i: w.indices.slice() }; if (o.mesh.smooth) rec.mesh.s = o.mesh.smooth; }      // (welded: a cut part is stored once per corner, which made the file three times bigger)
      return rec;
    }),
  };
}
function loadSceneJson(data, title) {
  if (!data || data.kind !== 'forge3d-scene' || !Array.isArray(data.parts)) throw new Error('not a Forge3D scene file');
  clearAll();
  for (const rec of data.parts) {
    // (a saved cut part is welded to keep the file small; its grain and shading want loose triangles, so it is split again here)
    const mesh = rec.shape ? SHAPES[rec.shape.kind].build(rec.shape.p) : ForgeMesh.fromPacked(rec.mesh.v, rec.mesh.i).loose();
    if (!rec.shape && rec.mesh.s) mesh.smooth = rec.mesh.s;
    const id = addObject(mesh, rec.name, undefined, rec.color, true, rec.extras || undefined);
    const o = objects.get(id);
    o.obj3d.position.fromArray(rec.pos); o.obj3d.rotation.set(rec.rot[0], rec.rot[1], rec.rot[2]); o.obj3d.scale.fromArray(rec.scl);
    o.shape = rec.shape || null;
  }
  refreshOutliner(); select([]); frameToFit(1.18); status();
  lastPrompt = ''; lastRefine = ''; lastGood = null; lastServerSig = '';
  const label = title || data.title || 'Scene';
  const crumb = document.getElementById('crumb');
  if (crumb) crumb.textContent = `${label}: ${objects.size} parts`;
  toast(`${label}: ${objects.size} parts`);
}

// The same tools as the buttons, for a script: forge3d.hand.batch(() => { const id = forge3d.hand.add('roundbox', { w: 1, h: .1, d: .6, bevel: .01 }, { pos: [0, 0, 0], surface: 'wood' }); ... })
const hand = {
  batch(fn) { snapshot(); snapshotsOff = true; try { return fn(); } finally { snapshotsOff = false; refreshOutliner(); status(); render(); } },
  add(kind, params = {}, o = {}) {
    const id = addPrimitive(kind, { ...params, name: o.name, silent: true });
    hand.place(id, o);
    if (o.surface) setPartKind(id, o.surface, o.color);
    else if (o.color) setPartKind(id, 'plain', o.color);
    return id;
  },
  place(id, o = {}) {
    const ob = objects.get(id);
    if (!ob) return id;
    if (o.pos) ob.obj3d.position.set(o.pos[0], o.pos[1], o.pos[2]);
    if (o.rot) ob.obj3d.rotation.set(THREE.MathUtils.degToRad(o.rot[0]), THREE.MathUtils.degToRad(o.rot[1]), THREE.MathUtils.degToRad(o.rot[2]));
    if (o.scale) ob.obj3d.scale.set(o.scale[0], o.scale[1], o.scale[2]);
    return id;
  },
  edit: rebuildShape,
  surface: setPartKind,
  name(id, name) { const o = objects.get(id); if (o) o.name = name; },
  select(ids) { select(ids); },
  duplicate(ids, offset) { const made = []; for (const id of ids) { const n = copyPart(objects.get(id)); if (offset) n.obj3d.position.add(new THREE.Vector3(offset[0], offset[1], offset[2])); made.push(n.id); } select(made); return made; },
  mirror(ids, axis) { select(ids); mirrorCopy(axis); return [...selection]; },
  array(ids, count, offset) { select(ids); arrayParts(count, offset); return [...selection]; },
  arrayAround(ids, count, axis, stepDeg, pivot) { select(ids); return arrayAround(count, axis, stepDeg, pivot); },
  turn(ids, axis, deg, pivot) { select(ids); return turnParts(axis, deg, pivot); },
  bool(op, a, b) { select([a, b]); boolean(op, { record: false }); return a; },
  remove(ids) { for (const id of ids) removeObject(id); select([]); },
  ids() { return [...objects.keys()]; },
  sceneJson: sceneToJson,
  loadScene: loadSceneJson,
};

function clearScene() {
  [...objects.keys()].forEach(removeObject);
  counter = 0;
  refreshOutliner(); select([]);
}

function clearAll() {
  snapshot();
  clearScene();
}


function selectChildren(id) {
  const children = [...objects.values()].filter(o => o.obj3d.parent === objects.get(id)?.obj3d);
  const ids = [id, ...children.map(c => c.id)];
  
  function collectDeep(parentId) {
    const deep = [...objects.values()].filter(o => o.obj3d.parent === objects.get(parentId)?.obj3d);
    deep.forEach(d => {
      ids.push(d.id);
      collectDeep(d.id);
    });
  }
  
  children.forEach(c => collectDeep(c.id));
  select(ids);
}


function selectAncestors(id) {
  const ids = [id];
  let current = objects.get(id)?.obj3d;
  while (current && current.parent && current.parent !== scene) {
    const parentObj = [...objects.values()].find(o => o.obj3d === current.parent);
    if (parentObj) {
      ids.push(parentObj.id);
      current = parentObj.obj3d;
    } else break;
  }
  select(ids);
}



function invertSelection() {
  const allIds = [...objects.keys()];
  const newSelection = allIds.filter(id => !selection.includes(id));
  select(newSelection);
}



async function batchRename(prefix) {
  if (!selection.length || !engineOnline) return;
  for (let i = 0; i < selection.length; i++) {
    const id = selection[i];
    await executeOp({
      op: 'rename',
      target: id,
      newName: `${prefix}_${i + 1}`
    });
  }
  loadPayload(await (await fetch('/api/execute', { method: 'POST', body: JSON.stringify({ op: 'get_scene' }) })).json(), { record: false });
  render();
}





async function promptBatchRename() {
  if (!selection.length || !engineOnline) return;
  const prefix = prompt('Enter prefix for batch rename:', 'Part');
  if (!prefix) return;
  
  for (let i = 0; i < selection.length; i++) {
    const id = selection[i];
    await executeOp({
      op: 'rename',
      target: id,
      newName: `${prefix}_${i + 1}`
    });
  }
  loadPayload(await (await fetch('/api/execute', { method: 'POST', body: JSON.stringify({ op: 'get_scene' }) })).json(), { record: false });
  render();
}


let selectionPulse = 0;
function updateSelectionGlow() {
  selectionPulse += 0.05;
  const intensity = 0.3 + Math.sin(selectionPulse) * 0.1;
  
  for (const o of objects.values()) {
    if (selection.includes(o.id)) {
      o.obj3d.material.emissive.set('#e0843c');
      o.obj3d.material.emissiveIntensity = intensity;
    } else {
      o.obj3d.material.emissive.set('#000000');
      o.obj3d.material.emissiveIntensity = 0;
    }
  }
  render();
  requestAnimationFrame(updateSelectionGlow);
}


function select(ids) {
  selection = [...new Set(ids)].filter(id => objects.has(id));      // any number of parts (it used to keep only two, so mirror, array and duplicate could not take a whole row of planks)
  for (const o of objects.values()) {
    const i = selection.indexOf(o.id);
    // two selected: the first is orange (the part a boolean changes), the second blue (the tool); more than two: all orange
    o.obj3d.material.emissive.set(i < 0 ? '#000000' : selection.length > 2 || i === 0 ? '#e0843c' : '#3c78e0');
    o.obj3d.material.emissiveIntensity = i >= 0 ? 0.35 : 0;
    if (isolate && selection.length) {
      o.obj3d.material.opacity = viewMode === 'xray' ? 0.38 : (i >= 0 ? 1 : 0.18);
      o.obj3d.material.transparent = viewMode === 'xray' || i < 0;
    } else {
      applyView(o.obj3d.material);
    }
  }
  if (selection.length === 1) {
    const target = objects.get(selection[0]);
    if (target && !target.userData.locked) gizmo.attach(target.obj3d);
    else gizmo.detach();
  }
  else gizmo.detach();
  refreshOutliner(); status(); render();
  updatePropPanel();
}


const menuStyle = `
.forge-ctx-menu {
  position: fixed; z-index: 1000; background: var(--surface-2); border: 1px solid var(--line-2);
  border-radius: 8px; padding: 4px 0; box-shadow: 0 8px 24px rgba(0,0,0,0.55);
  min-width: 200px; font-family: inherit; font-size: 12.5px; color: var(--text);
}
.forge-ctx-menu div {
  padding: 7px 14px; cursor: pointer; transition: background 0.1s;
}
.forge-ctx-menu div:hover { background: var(--accent-soft); color: var(--accent-press); }
.forge-ctx-menu hr { border: 0; border-top: 1px solid var(--line); margin: 4px 0; }
`;
// (The colours above used --card, --border and --foreground, which this page never defines, so the menu would have been see-through.)

function createContextMenu() {
  const menu = document.createElement('div');
  menu.id = 'forgeCtxMenu';
  menu.className = 'forge-ctx-menu';
  menu.style.display = 'none';
  document.body.appendChild(menu);
  
  const style = document.createElement('style');
  style.textContent = menuStyle;
  document.head.appendChild(style);
  
  return menu;
}
const ctxMenu = createContextMenu();

function showContextMenu(e, id) {
  e.preventDefault();
  if (!selection.includes(id)) select([id]);      // right-click on a part that is already selected keeps the whole selection, so Mirror, Array and Turn act on all of it
  ctxMenu.innerHTML = '';
  
  // These work in the app with no engine running.
  const items = [
    { label: 'Duplicate  (Ctrl+D)', action: () => duplicateSelected() },
    { label: 'Mirror copy across X (left/right)', action: () => mirrorCopy('x') },
    { label: 'Mirror copy across Y (up/down)', action: () => mirrorCopy('y') },
    { label: 'Mirror copy across Z (front/back)', action: () => mirrorCopy('z') },
    { label: 'Array…', action: () => promptArray() },
    { label: 'Array round an axis…', action: () => promptArrayAround() },
    { label: 'Turn round a point…', action: () => promptTurn() },
    { label: 'Center Pivot', action: () => centerPivotSelected() },
    { label: 'Delete', action: () => deleteSelected() },
  ];
  // These go through the C# engine, so they are only offered when it is connected (otherwise each one only said "Engine offline.").
  if (engineOnline) {
    items.push(
      { sep: true },
      { label: 'Flatten', action: () => flattenSelected() },
      { label: 'Toggle Lock', action: () => {
          const locked = !objects.get(id).userData.locked;
          executeOp({ op: 'lock', target: id, Locked: locked }).then(() => refreshScene());
      }},
      { label: 'Batch Rename', action: () => promptBatchRename() },
      { label: 'Apply Material Preset', action: () => applySelectedPreset() },
      { label: 'Randomize Material', action: () => randomizeMaterial() },
      { label: 'Export GLTF', action: () => exportGLTF() },
    );
  }

  items.forEach(item => {
    if (item.sep) { ctxMenu.appendChild(document.createElement('hr')); return; }
    const div = document.createElement('div');
    div.textContent = item.label;
    div.onclick = () => { ctxMenu.style.display = 'none'; item.action(); };
    ctxMenu.appendChild(div);
  });

  // keep the whole menu on screen
  ctxMenu.style.visibility = 'hidden';
  ctxMenu.style.display = 'block';
  const w = ctxMenu.offsetWidth, h = ctxMenu.offsetHeight;
  ctxMenu.style.left = Math.max(4, Math.min(e.clientX, innerWidth - w - 4)) + 'px';
  ctxMenu.style.top = Math.max(4, Math.min(e.clientY, innerHeight - h - 4)) + 'px';
  ctxMenu.style.visibility = 'visible';
}
// click anywhere else, or Escape, closes the menu
addEventListener('pointerdown', ev => { if (!ctxMenu.contains(ev.target)) ctxMenu.style.display = 'none'; }, true);
addEventListener('keydown', ev => { if (ev.key === 'Escape') ctxMenu.style.display = 'none'; }, true);

async function refreshScene() {
  loadPayload(await (await fetch('/api/execute', { method: 'POST', body: JSON.stringify({ op: 'get_scene' }) })).json(), { record: false });
  render();
}

document.addEventListener('click', () => ctxMenu.style.display = 'none');


const outliner = document.getElementById('outliner');
outliner.addEventListener('dragstart', handleOutlinerDragStart);
outliner.addEventListener('dragover', handleOutlinerDragOver);
outliner.addEventListener('drop', handleOutlinerDrop);
function applyPartFilter() {
  const q = (document.getElementById('partFilter')?.value || '').toLowerCase().trim();
  let visible = 0;
  for (const li of outliner.children) {
    const show = !q || li.textContent.toLowerCase().includes(q);
    li.style.display = show ? '' : 'none';
    if (show) visible++;
  }
  const count = document.getElementById('objcount');
  if (count) count.textContent = q ? `${visible}/${objects.size}` : String(objects.size);
}
document.getElementById('partFilter').addEventListener('input', applyPartFilter);
function refreshOutliner() {
  outliner.innerHTML = '';
  
  function renderNode(o, depth = 0) {
    const li = document.createElement('li');
    li.className = selection.includes(o.id) ? 'sel' : '';
      

    const container = document.createElement('div');
    container.className = 'outliner-item';
    container.style.paddingLeft = `${depth * 12}px`;
    container.dataset.id = o.id;
    container.draggable = true;
    
    const toggle = document.createElement('span');
    toggle.className = 'outliner-toggle';
    toggle.textContent = '▾';
    
    const visCheck = document.createElement('input');
    visCheck.type = 'checkbox';
    visCheck.checked = o.obj3d.visible;
    visCheck.title = 'Visible';
    visCheck.onclick = async (e) => {
      if (engineOnline) await executeOp({ op: 'visibility', target: o.id, Visible: e.target.checked }); // offline it only says "Engine offline."
      o.obj3d.visible = e.target.checked;
      render();
    };

    const lockCheck = document.createElement('input');
    lockCheck.type = 'checkbox';
    lockCheck.checked = o.userData.locked || false;
    lockCheck.title = 'Locked';
    lockCheck.onclick = async (e) => {
      if (engineOnline) await executeOp({ op: 'lock', target: o.id, Locked: e.target.checked });
      o.userData.locked = e.target.checked;
      render();
    };
    
    toggle.className = 'outliner-toggle';
    toggle.textContent = '▾';
      
    const label = document.createElement('span');
    label.textContent = o.name;
    label.style.setProperty('--swatch', o.color || '#646e7e');
      
    label.onclick = e => {
      select(e.shiftKey ? [...selection, o.id] : [o.id]);
    };
    container.oncontextmenu = e => showContextMenu(e, o.id);
      
    container.appendChild(toggle);
    container.appendChild(visCheck);
    container.appendChild(lockCheck);
    container.appendChild(label);
    li.appendChild(container);
      
    const children = [...objects.values()].filter(child => child.obj3d.parent === o.obj3d);
    if (children.length) {
      const ul = document.createElement('ul');
      ul.className = 'outliner-children';
      children.forEach(child => ul.appendChild(renderNode(child, depth + 1)));
      li.appendChild(ul);
        
      toggle.onclick = e => {
        e.stopPropagation();
        const isHidden = ul.style.display === 'none';
        ul.style.display = isHidden ? '' : 'none';
        toggle.textContent = isHidden ? '▾' : '▸';
      };
    } else {
      toggle.style.visibility = 'hidden';
    }
      
    return li;
  }

  const roots = [...objects.values()].filter(o => o.obj3d.parent === scene);
  roots.forEach(root => outliner.appendChild(renderNode(root)));

  document.getElementById('objcount').textContent = objects.size;
  applyPartFilter();
  document.getElementById('empty').classList.toggle('hid', objects.size > 0 || emptyDismissed);
  const has = objects.size > 0;
  document.getElementById('btnObj').disabled = !has;
  document.getElementById('btnStl').disabled = !has;
  document.getElementById('btnShot').disabled = !has;
  document.getElementById('btnPart').disabled = selection.length !== 1;
  document.getElementById('btnShare').disabled = !canShare();
  refreshExportChrome();
}

function part(kind, o = {}) {
  const id = addPrimitive(kind, {
    w: o.w, h: o.h, d: o.d, r: o.r, R: o.R, len: o.len, segments: o.segments, name: o.name || kind,
    position: o.pos ? new THREE.Vector3(o.pos[0], o.pos[1], o.pos[2]) : undefined,
    record: false,
    silent: true,
  });
  const m = objects.get(id).obj3d;
  if (o.scale) { const s = o.scale; m.scale.set(...(Array.isArray(s) ? s : [s, s, s])); }
  if (o.rot) m.rotation.set(o.rot[0] || 0, o.rot[1] || 0, o.rot[2] || 0);
  return id;
}

function runSteps(steps, offset = [0, 0, 0], scale = { x: 1, y: 1, z: 1 }) {
  const ids = {};
  for (const s of steps) {
    if (s.kind === 'builder') {        // a model made by code (sedan.js): one Forge3D object per part, each with its own colour and surface
      const bparts = BUILDERS[s.builder]();
      for (const bp of bparts) {
        const id = addObject(bp.mesh, bp.name, new THREE.Vector3(offset[0], offset[1], offset[2]), bp.color, true,
          { kind: bp.kind, color: bp.color, roughness: bp.roughness, metalness: bp.metalness, opacity: bp.opacity, clearcoat: bp.clearcoat, doubleSide: bp.doubleSide, emissive: bp.emissive, emissiveIntensity: bp.emissiveIntensity, envMapIntensity: bp.envMapIntensity });
        objects.get(id).obj3d.scale.set(scale.x, scale.y, scale.z);
        ids[bp.name] = id;
      }
      continue;
    }
    const pos = s.pos ? [s.pos[0] * scale.x + offset[0], s.pos[1] * scale.y + offset[1], s.pos[2] * scale.z + offset[2]]
      : [offset[0], offset[1], offset[2]];
    const step = {
      ...s,
      pos,
      w: s.w != null ? s.w * scale.x : undefined,
      h: s.h != null ? s.h * scale.y : undefined,
      d: s.d != null ? s.d * scale.z : undefined,
      r: s.r != null ? s.r * Math.max(scale.x, scale.z) : undefined,
      R: s.R != null ? s.R * Math.max(scale.x, scale.z) : undefined,
    };
    const id = part(s.kind, step);
    ids[s.name] = id;
    if (s.subtract && ids[s.subtract]) { select([ids[s.subtract], id]); boolean('subtract', { record: false }); }
    if (s.union && ids[s.union]) { select([ids[s.union], id]); boolean('union', { record: false }); }
  }
  refreshOutliner();
}

// ---------------------------------------------------------------- generate
const overlayLog = [];
function pushOverlayStep(msg) {
  if (!msg) return;
  if (overlayLog[overlayLog.length - 1] === msg) return;
  overlayLog.push(msg);
  const pinned = overlayLog.filter(s => /finishing/i.test(s)).slice(-1);
  const rest = overlayLog.filter(s => !/finishing/i.test(s));
  while (rest.length > 10) rest.shift();
  overlayLog.length = 0;
  overlayLog.push(...pinned, ...rest);
  const detail = document.getElementById('overlayDetail');
  const log = document.getElementById('overlayLog');
  if (detail) detail.textContent = msg;
  if (log) log.innerHTML = overlayLog.slice(-4).map(s => `<li>${esc(s)}</li>`).join('');
}

async function probeEngine() {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    const j = await r.json();
    engineOnline = !!j.ok;
    engineBusy = !!j.busy;
    engineBusyPrompt = j.prompt || '';
  } catch { engineOnline = false; engineBusy = false; engineBusyPrompt = ''; }
  const pill = document.getElementById('enginePill');
  const label = document.getElementById('engineLabel');
  pill.classList.toggle('live', engineOnline && !engineBusy);
  pill.classList.toggle('warn', !engineOnline || engineBusy);
  label.textContent = !engineOnline
    ? 'Local catalog'
    : engineBusy
      ? (engineBusyPrompt ? `Finishing “${engineBusyPrompt}”…` : 'Engine finishing…')
      : 'Forge3D engine';
}

function setGenerateChrome(busy) {
  const btn = document.getElementById('btnGenerate');
  btn.disabled = false;
  btn.textContent = busy ? 'Cancel' : 'Generate';
  btn.title = busy
    ? 'Cancel this generate (the engine may finish in the background)'
    : 'Generate · Shift+click or Rebuild skips cache';
  btn.classList.toggle('busy', busy);
  refreshGenerateHint();
}

const DEFAULT_PLACEHOLDER = 'Describe a 3D model — a coffee mug, a chair, a house…';

function refreshPromptPlaceholder() {
  const el = document.getElementById('prompt');
  if (!el) return;
  el.placeholder = history[0] && !objects.size
    ? (history[0].edits
      ? 'Enter opens last (edited) · Shift+Enter rebuilds rest'
      : 'Enter opens last · Shift+Enter rebuilds last')
    : DEFAULT_PLACEHOLDER;
}

function refreshGenerateHint() {
  const btn = document.getElementById('btnGenerate');
  const rebuild = document.getElementById('btnRebuild');
  const text = (document.getElementById('prompt')?.value || '').trim();
  const hasLast = !!history[0];
  if (rebuild) rebuild.disabled = (generating && !waitingOnEngine) || (!text && !hasLast);
  refreshPromptPlaceholder();
  if (!btn || generating) {
    if (btn && generating) {
      btn.removeAttribute('aria-current');
      btn.removeAttribute('aria-keyshortcuts');
    }
    return;
  }
  if (!text && hasLast && !objects.size) {
    const last = history[0];
    const lastTitle = historyTitle(last);
    btn.textContent = last.edits ? 'Open last (edited)' : 'Open last';
    btn.title = lastTitle
      ? (last.edits
        ? `Open “${lastTitle}” from history · Shift+click / Shift+O rebuilds rest`
        : `Open “${lastTitle}” from history · Shift+click / Shift+O rebuilds last`)
      : (last.edits
        ? 'Open last from history · Shift+click / Shift+O rebuilds rest'
        : 'Open last from history · Shift+click / Shift+O rebuilds last');
    btn.removeAttribute('aria-current');
    btn.setAttribute('aria-keyshortcuts', 'Enter o');
    if (rebuild) {
      rebuild.textContent = last.edits ? 'Rebuild last (rest)' : 'Rebuild last';
      const refine = historyRefine(last);
      const base = historyBase(last) || last.prompt || 'last prompt';
      rebuild.title = last.edits
        ? `Shift+click / Shift+O force-rebuilds ${base}${refine ? ` then ${refine}` : ''} (skip cache, rest pose)`
        : `Shift+click / Shift+O force-rebuilds ${base}${refine ? ` then ${refine}` : ''} (skip cache)`;
      rebuild.setAttribute('aria-keyshortcuts', 'Shift+Enter Shift+O');
    }
    return;
  }
  btn.textContent = 'Generate';
  btn.removeAttribute('aria-keyshortcuts');
  if (rebuild) rebuild.textContent = 'Rebuild';
  if (rebuild) rebuild.removeAttribute('aria-keyshortcuts');
  const same = text.toLowerCase() === (lastPrompt || '').toLowerCase();
  const live = encodeShareEdits();
  const edits = !!live;
  const editsMatch = !live && !history[0]?.edits
    || editsClose(parseShareEdits(live), parseShareEdits(history[0]?.edits));
  const refined = same && !!lastRefine && activeRefine() === lastRefine;
  const current = same && objects.size && lastGood && editsMatch && (refined || (!lastRefine && !activeRefine()));
  if (current) btn.setAttribute('aria-current', 'true');
  else btn.removeAttribute('aria-current');
  btn.title = refined && current
    ? 'Already showing this model · Rebuild regenerates the refinement'
    : current
      ? 'Already showing this model · Rebuild regenerates'
      : same && edits && !editsMatch
        ? 'Generate reuses cache and resets part edits · Shift+click rebuilds'
        : 'Generate · Shift+click or Rebuild skips cache';
  if (rebuild) {
    rebuild.title = refined
      ? `Skip cache and rebuild “${text}” → ${lastRefine}`
      : 'Skip cache and rebuild on the engine';
  }
}
function generateKey(text, opts = {}) {
  return [
    opts.refine ? 'R' : 'B',
    (text || '').trim().toLowerCase(),
    (opts.then || '').trim().toLowerCase(),
    opts.refine ? (lastPrompt || '').trim().toLowerCase() : '',
    opts.resync ? '1' : '0',
  ].join('|');
}

function rememberGen(key, data) {
  if (!data || data.cancelled) return;
  recentGen = { key, data, t: Date.now() };
  recentGens.set(key, recentGen);
  if (recentGens.size > 8) {
    const oldest = [...recentGens.values()].sort((a, b) => a.t - b.t)[0];
    if (oldest) recentGens.delete(oldest.key);
  }
}

function lookupRecent(key) {
  const hit = recentGens.get(key);
  if (hit && Date.now() - hit.t < 15 * 60 * 1000) return hit;
  if (recentGen?.key === key && Date.now() - recentGen.t < 15 * 60 * 1000) return recentGen;
  return null;
}

function finishingMessage() {
  return engineBusyPrompt
    ? `Engine finishing “${engineBusyPrompt}”…`
    : 'Engine finishing the previous model…';
}

function forgetRecent(key) {
  recentGens.delete(key);
  if (recentGen?.key === key) recentGen = null;
}

function takeRemote(text, opts, onStatus) {
  const key = generateKey(text, opts);
  if (!opts.force) {
    const hit = lookupRecent(key);
    if (hit) {
      onStatus?.({ phase: 'cache', message: 'Reusing the model the engine just finished…', step: 0 });
      return Promise.resolve(hit.data);
    }
    if (backgroundGen?.key === key) {
      onStatus?.({ phase: 'wait', message: finishingMessage(), step: 0 });
      return backgroundGen.promise;
    }
  } else {
    forgetRecent(key);
  }
  const p = generateRemote(text, opts, onStatus).then(d => {
    if (d && !d.cancelled) rememberGen(key, d);
    if (d?.ok && cancelledWait?.key === key) {
      const job = cancelledWait;
      cancelledWait = null;
      announceReady(job.text, job.opts, d);
    }
    return d;
  }).finally(() => {
    if (backgroundGen?.promise === p) backgroundGen = null;
  });
  backgroundGen = { key, promise: p };
  return p;
}

async function awaitRemoteOrCancel(remote) {
  let settled = false;
  const cancelP = new Promise(resolve => {
    const t = setInterval(() => {
      if (settled) { clearInterval(t); return; }
      if (userCancel || pendingUrlApply || pendingForceRebuild) {
        clearInterval(t);
        resolve({ ok: false, cancelled: true, parts: [] });
      }
    }, 40);
  });
  return Promise.race([
    remote.then(d => { settled = true; return d; }),
    cancelP,
  ]);
}

function showOverlayRebuild(show) {
  waitingOnEngine = !!show;
  const btn = document.getElementById('btnOverlayRebuild');
  if (btn) {
    btn.hidden = !show;
    const what = (liveJob?.text || '').trim();
    btn.textContent = what ? `Rebuild “${what}”` : 'Rebuild';
  }
  refreshGenerateHint();
}

function rebuildFromOverlay() {
  const text = (liveJob?.text || document.getElementById('prompt')?.value || '').trim();
  if (!text) return false;
  const opts = { ...(liveJob?.opts || {}), force: true };
  if (!generating) {
    generate(text, opts);
    return true;
  }
  pendingForceRebuild = { text, opts };
  userCancel = true;
  return true;
}

function cancelGenerate() {
  if (!generating) return;
  userCancel = true;
  pendingForceRebuild = null;
  if (liveJob) cancelledWait = { key: liveJob.key, text: liveJob.text, opts: { ...liveJob.opts } };
  probeEngine();
  const poll = setInterval(() => {
    probeEngine();
    if (!engineBusy) clearInterval(poll);
  }, 800);
  setTimeout(() => clearInterval(poll), 120000);
}

function alreadyShowingJob(text, opts = {}) {
  if (opts.refine) return lastRefine === text && !!lastPrompt;
  if (opts.then) return lastPrompt === text && lastRefine === opts.then;
  return lastPrompt === text && !lastRefine;
}

function reviveReadyToast(delay = 2800) {
  if (!pendingReady?.text) return;
  setTimeout(() => {
    if (!pendingReady?.text || generating) return;
    toast(`${pendingReady.text} is ready — Generate or Forward to apply.`, false, {
      ready: true,
      ms: 10000,
      onClick: () => applyPendingReady(),
    });
  }, delay);
}

function announceReady(text, opts, data) {
  if (!data?.ok || !data.parts?.length) return;
  if (alreadyShowingJob(text, opts)) return;
  if (generating && liveJob && generateKey(text, opts) === liveJob.key) return;
  const key = generateKey(text, opts);
  pendingReady = { key, text, opts: { refine: !!opts.refine, then: opts.then, resync: !!opts.resync }, data };
  const name = text;
  toast(`${name} is ready — Generate or Forward to apply.`, false, {
    ready: true,
    ms: 10000,
    onClick: () => applyPendingReady(),
  });
  refreshReadyChip();
}

function applyPendingReady() {
  if (!pendingReady || generating) return false;
  const job = pendingReady;
  pendingReady = null;
  refreshReadyChip();
  generate(job.text, { ...job.opts });
  return true;
}

function noteCancelledJob(job) {
  if (!job) return;
  const hit = lookupRecent(job.key);
  if (hit?.data?.ok) setTimeout(() => announceReady(job.text, job.opts, hit.data), 450);
  else cancelledWait = { key: job.key, text: job.text, opts: { ...job.opts } };
}

function refreshReadyChip() {
  const el = document.getElementById('readyChip');
  if (!el) return;
  el.innerHTML = '';
  if (!pendingReady?.text) { el.hidden = true; return; }
  el.hidden = false;
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = `Apply “${pendingReady.text}”`;
  b.onclick = () => applyPendingReady();
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'ready-dismiss';
  x.title = 'Dismiss';
  x.textContent = '×';
  x.onclick = ev => {
    ev.stopPropagation();
    pendingReady = null;
    pendingToastAction = null;
    document.getElementById('toast')?.classList.remove('show', 'ready');
    refreshReadyChip();
  };
  el.appendChild(b);
  el.appendChild(x);
  refreshEmptyLast();
}

function looksLikeEdit(text) {
  return /^(make it|add a |add an |taller|shorter|bigger|smaller|wider|thinner|scale )/i.test(text);
}

function activeRefine() {
  return (document.getElementById('refine')?.value || '').trim();
}

function thenForCurrentPrompt(text) {
  const t = (text || '').trim();
  if (!t || t.toLowerCase() !== (lastPrompt || '').toLowerCase()) return undefined;
  const r = activeRefine() || lastRefine;
  return r || undefined;
}

function alreadyShowingCurrent(text, opts = {}) {
  if (opts.force) return false;
  if (!objects.size || !lastGood) return false;
  if (opts.refine) {
    if ((text || '').trim().toLowerCase() !== (lastRefine || '').toLowerCase()) return false;
    return !!matchingHistoryRow();
  }
  if (opts.then) return false;
  if ((text || '').trim().toLowerCase() !== (lastPrompt || '').toLowerCase()) return false;
  const box = activeRefine();
  if (lastRefine) {
    if (box !== lastRefine) return false;
  } else if (box) return false;
  const live = encodeShareEdits();
  if (matchingHistoryRow()) return true;
  const want = history[0]?.edits || '';
  if (live || want) return editsClose(parseShareEdits(live), parseShareEdits(want));
  return true;
}

async function generate(prompt, opts = {}) {
  const text = (prompt || '').trim();
  if (generating) { cancelGenerate(); return; }
  if (!text) return;
  if (looksLikeEdit(text) && !opts.refine && !objects.size) {
    toast('Generate a model first, then refine it.', true);
    showError('Generate a model first, then type make it taller or use Refine.');
    return;
  }
  if (!opts.refine && looksLikeEdit(text) && lastPrompt && objects.size) {
    opts = { ...opts, refine: true };
  }
  if (alreadyShowingCurrent(text, opts)) {
    hideError();
    toast('Already showing this model — Rebuild to regenerate');
    return;
  }
  if (opts.refine && !opts.force && lastPrompt
    && restoreFromShare(lastPrompt, text, encodeShareEdits() || '', { quiet: true })) {
    hideError();
    toast(`Restored “${lastPrompt} → ${text}” from history — Rebuild to regenerate`);
    return;
  }
  if (opts.refine) opts = { ...opts, resync: !!opts.resync || serverDocStale() };
  if (opts.refine && !engineOnline) {
    toast('Refine needs the C# engine. Run .\\forge.ps1 serve.', true);
    return;
  }
  generating = true;
  userCancel = false;
  generateAbort = new AbortController();
  liveJob = { key: generateKey(text, opts), text, opts: { refine: !!opts.refine, then: opts.then, resync: !!opts.resync, force: !!opts.force } };
  showOverlayRebuild(false);
  if (cancelledWait?.key === liveJob.key) cancelledWait = null;
  if (!opts.fromPop) {
    const q = opts.refine ? (lastPrompt || text) : text;
    const then = opts.refine ? text : (opts.then || '');
    const e = opts.refine ? encodeShareEdits() : '';
    syncAddressBar({ href: buildShareUrl(q, then, e), push: true });
  }
  hideError();
  setGenerateChrome(true);
  document.getElementById('overlay').classList.add('show');
  const started = Date.now();
  const priorLog = overlayLog.slice();
  const label = opts.refine
    ? `Refining “${lastPrompt || 'model'}” — ${text}`
    : opts.then
      ? `Generating “${text}” then ${opts.then}`
      : opts.force
        ? `Rebuilding “${text}” (skipping cache)`
        : `Generating “${text}” (${engineOnline ? 'C# catalog' : 'local CSG'})`;
  const overlayText = document.getElementById('overlayText');
  const ovBar = document.getElementById('ovBar')?.querySelector('i');
  overlayLog.length = 0;
  overlayText.textContent = label + '…';
  document.title = opts.refine
    ? `Refining “${lastPrompt || 'model'}”… · Forge3D`
    : opts.force
      ? `Rebuilding “${text}”… · Forge3D`
      : `Generating “${text}”… · Forge3D`;
  pushOverlayStep(engineOnline ? 'Connecting to the C# catalog…' : 'Building with the local CSG catalog…');
  if (opts.refine && opts.resync)
    pushOverlayStep(`Rebuilding “${lastPrompt || 'model'}” on the engine before refine…`);
  if (engineOnline && engineBusy) pushOverlayStep(finishingMessage());
  showOverlayRebuild(!!(engineOnline && engineBusy && !opts.force));
  const tick = setInterval(() => {
    const sec = (Date.now() - started) / 1000;
    overlayText.textContent = waitingOnEngine
      ? `${finishingMessage()} ${sec.toFixed(0)}s`
      : `${label}… ${sec.toFixed(0)}s`;
    if (ovBar) ovBar.style.width = `${Math.min(92, 8 + sec * 4)}%`;
  }, 400);

  let data;
  try {
    const key = generateKey(text, opts);
    const hit = !opts.force ? lookupRecent(key) : null;
    if (opts.force) {
      forgetRecent(key);
      pushOverlayStep('Forcing a fresh engine build…');
    }
    // a model made by code (the sedan, the treasure chest) only exists in this page: the C# engine would answer the same words with its own, plainer recipe
    const codeBuilt = (() => { try { const it = parseLocalIntent(text); return !!(it.ok && it.shapes.some(sh => (sh.steps || []).some(st => st.kind === 'builder'))); } catch (e) { return false; } })();
    if (hit) {
      pushOverlayStep('Reusing the model the engine just finished…');
      data = hit.data;
    } else if ((engineOnline && !codeBuilt) || opts.forceEngine) {
      data = await awaitRemoteOrCancel(takeRemote(text, opts, st => {
        const waiting = st.phase === 'wait' || /finishing/i.test(st.message || '');
        const cached = st.phase === 'cache' || /reusing/i.test(st.message || '');
        showOverlayRebuild(waiting && !opts.force);
        if (waiting) {
          engineBusy = true;
          const quoted = /“([^”]+)”/.exec(st.message || '');
          if (quoted) engineBusyPrompt = quoted[1];
          const pill = document.getElementById('engineLabel');
          if (pill) pill.textContent = engineBusyPrompt ? `Finishing “${engineBusyPrompt}”…` : 'Engine finishing…';
          document.getElementById('enginePill')?.classList.add('warn');
          document.getElementById('enginePill')?.classList.remove('live');
        } else if (st.phase === 'build' || cached) {
          engineBusy = false;
        }
        if (st.message) pushOverlayStep(st.message);
        if (waiting) overlayText.textContent = st.message || finishingMessage();
        else if (cached) overlayText.textContent = st.message;
        else if (st.elapsed != null) overlayText.textContent = `${label}… ${Number(st.elapsed).toFixed(0)}s`;
        if (ovBar) {
          const fromStep = st.step ? Math.min(88, 12 + st.step * 6) : 0;
          const fromTime = st.elapsed ? Math.min(88, 8 + st.elapsed * 4) : 0;
          ovBar.style.width = `${Math.max(fromStep, fromTime)}%`;
        }
      }));
    } else {
      await probeEngine();
      data = (engineOnline && !codeBuilt)
        ? await awaitRemoteOrCancel(takeRemote(text, opts, st => {
          if (st.message) pushOverlayStep(st.message);
        }))
        : (pushOverlayStep('Parsing the local CSG catalog…'), generateLocal(text));
    }
  } catch (e) {
    data = { ok: false, explanation: e.message || String(e), parts: [] };
  }

  generating = false;
  generateAbort = null;
  clearInterval(tick);
  lastGenerate = {
    cached: !opts.force && overlayLog.some(s => /reusing|just finished/i.test(s)),
    forced: !!opts.force,
    ms: Date.now() - started,
    prompt: text,
    ok: !!(data && data.ok && !data.cancelled && !userCancel && !pendingForceRebuild),
  };

  if (pendingForceRebuild && !pendingUrlApply) {
    const next = pendingForceRebuild;
    pendingForceRebuild = null;
    userCancel = false;
    showOverlayRebuild(false);
    queueMicrotask(() => generate(next.text, { ...next.opts, force: true }));
    return;
  }

  setGenerateChrome(false);
  document.getElementById('overlay').classList.remove('show');
  showOverlayRebuild(false);

  if (pendingUrlApply) {
    pendingUrlApply = false;
    overlayLog.length = 0;
    overlayLog.push(...(lastBuildLog.length ? lastBuildLog : priorLog));
    renderBuildLog();
    if (lastGood) showQuality(lastGood);
    if (lastPrompt) promptEl.value = lastPrompt;
    status();
    syncDocTitle();
    toast('Cancelled — restoring the previous scene');
    probeEngine();
    noteCancelledJob(liveJob);
    applyUrlState();
    return;
  }

  if (data?.cancelled || userCancel) {
    overlayLog.length = 0;
    overlayLog.push(...(lastBuildLog.length ? lastBuildLog : priorLog));
    renderBuildLog();
    if (lastGood) showQuality(lastGood);
    toast(objects.size ? 'Cancelled — kept the last model' : 'Cancelled');
    if (lastPrompt) promptEl.value = lastPrompt;
    status();
    syncAddressBar();
    syncDocTitle();
    refreshEmptyLast();
    probeEngine();
    noteCancelledJob(liveJob);
    return;
  }

  if (!data || !data.ok) {
    overlayLog.length = 0;
    overlayLog.push(...(lastBuildLog.length ? lastBuildLog : priorLog));
    renderBuildLog();
    if (lastGood) showQuality(lastGood);
    else showQuality(data);
    const why = data?.explanation || 'Could not build that.';
    toast(showError(why) || why, true);
    status();
    document.getElementById('statLine').textContent = objects.size
      ? `Refused · kept ${objects.size} parts`
      : (history[0] ? 'Refused · last history unchanged' : 'Refused');
    if (lastPrompt) promptEl.value = lastPrompt;
    syncAddressBar();
    syncDocTitle();
    refreshEmptyLast();
    return;
  }
  hideError();
  const hadEdits = !opts.refine && !!(encodeShareEdits() || '').split(';').filter(Boolean).length;
  if (pendingReady && pendingReady.key === generateKey(text, opts)) {
    pendingReady = null;
    refreshReadyChip();
  }

  const keepEdits = opts.refine ? captureWorldEdits() : null;
  snapshot({ force: true });
  if (!opts.refine) lastPrompt = text;
  lastRefine = opts.refine ? text : (opts.then || '');
  const refineBox = document.getElementById('refine');
  if (refineBox) refineBox.value = lastRefine || '';
  lastBuildLog = overlayLog.slice();
  loadPayload(data, { record: false });
  const histTitle = opts.refine && lastPrompt ? `${lastPrompt} → ${text}` : (opts.then ? `${text} → ${opts.then}` : text);
  if (keepEdits && data?.parts?.length) {
    try { pushHistory(histTitle, data, { base: lastPrompt || text, edits: '', baked: false }); }
    catch { /* rest refine row is optional */ }
  }
  let keptEdits = 0;
  if (keepEdits) {
    keptEdits = applyWorldEdits(keepEdits);
  }
  if (opts.shareEdits?.length) {
    keptEdits += applyShareEdits(opts.shareEdits, { bake: false });
  }
  if (keptEdits) data = { ...data, parts: captureParts(), bakedEdits: true };
  lastGood = data;
  markServerAligned();
  try { localStorage.setItem('forge3d.prompt', lastPrompt || text); } catch { /* ignore */ }
  const sec = ((Date.now() - started) / 1000).toFixed(1);
  const via = lastGenerate?.cached
    ? 'cache'
    : opts.force
      ? 'rebuilt'
      : (data.source === 'forge3d' ? 'engine' : 'local');
  const crumb = opts.refine && lastPrompt
    ? `${lastPrompt} → ${text} · ${via} · ${sec}s`
    : opts.then
      ? `${text} → ${opts.then} · ${via} · ${sec}s`
      : `${text} · ${via} · ${sec}s`;
  document.getElementById('crumb').textContent = crumb;
  document.getElementById('btnRefine').disabled = !engineOnline || !lastPrompt;
  showQuality(data);
  toast(keptEdits
    ? (opts.shareEdits?.length
      ? `Opened share — kept ${keptEdits} part edit${keptEdits === 1 ? '' : 's'}.`
      : `Refined — kept ${keptEdits} part edit${keptEdits === 1 ? '' : 's'}.`)
    : opts.force
      ? `Rebuilt “${text}” on the engine (skipped cache).`
      : lastGenerate?.cached
        ? (hadEdits
          ? `Reused “${text}” from cache — part edits were reset. Click to rebuild.`
          : `Reused “${text}” from cache — click to rebuild.`)
        : (data.explanation || `Built “${text}”.`),
    false,
    lastGenerate?.cached && !opts.force
      ? { onClick: () => generate(text, { ...opts, force: true }), ms: 6000 }
      : {});
  reviveReadyToast(lastGenerate?.cached && !opts.force ? 6200 : 2800);
  syncAddressBar({ push: !opts.fromPop });
  try {
    pushHistory(histTitle, data, { base: lastPrompt || text });
  } catch { /* history UI must not block the share URL */ }
  suggestFollowUps(text);
  renderBuildLog();
  status();
  if (promptEl && lastPrompt && !promptEl.value.trim()) {
    promptEl.value = lastPrompt;
    refreshGenerateHint();
  }
}

function suggestFollowUps(prompt) {
  const box = document.getElementById('followHints');
  box.innerHTML = '';
  const hints = [];
  if (engineOnline) hints.push('make it taller', 'make it bigger', 'add a handle');
  if (!/\bon\b|\baround\b|\bbetween\b/.test(prompt)) hints.unshift(`${prompt} on a table`);
  for (const h of hints.slice(0, 4)) {
    const b = document.createElement('button');
    b.textContent = h;
    b.onclick = () => {
      if (h.startsWith('make it') || h.startsWith('add a')) {
        document.getElementById('refine').value = h;
        generate(h, { refine: true });
      } else {
        promptEl.value = h;
        generate(h);
      }
    };
    box.appendChild(b);
  }
}

async function generateRemote(prompt, opts, onStatus) {
  const body = opts.refine
    ? { prompt, then: prompt, refine: true, base: lastPrompt || undefined, resync: !!opts.resync, force: !!opts.force }
    : { prompt, then: opts.then || undefined, force: !!opts.force };
  const ctrl = generateAbort || new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, 120000);
  const aborted = () => ({
    ok: false,
    cancelled: userCancel,
    explanation: userCancel ? 'Cancelled.' : 'Generate timed out after 120s.',
    parts: [],
  });
  try {
    const r = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const ct = r.headers.get('content-type') || '';
    if (ct.includes('text/event-stream') && r.body) return await readSse(r, onStatus);
    return await r.json();
  } catch (e) {
    if (e.name === 'AbortError' || userCancel) return aborted();
    try {
      const r2 = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      return await r2.json();
    } catch (e2) {
      if (e2.name === 'AbortError' || userCancel) return aborted();
      throw e;
    }
  } finally {
    clearTimeout(timer);
  }
}

async function readSse(response, onStatus) {
  const reader = response.body.getReader();
  const dec = new TextDecoder();
  let buf = '', result = null;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const parts = buf.split('\n\n');
    buf = parts.pop() ?? '';
    for (const chunk of parts) {
      let ev = 'message', data = '';
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) continue;
      let obj;
      try { obj = JSON.parse(data); } catch { continue; }
      if (ev === 'status') onStatus?.(obj);
      if (ev === 'result') result = obj;
    }
  }
  return result || { ok: false, explanation: 'Generate stream ended without a result.', parts: [] };
}

function generateLocal(prompt) {
  const intent = parseLocalIntent(prompt);
  if (!intent.ok) return { ok: false, explanation: intent.explanation, parts: [], quality: { passed: false, score: 0, summary: intent.explanation } };

  clearAll();
  const sc = intent.scale || { x: 1, y: 1, z: 1 };
  const placed = [];
  if (intent.place === 'around' && intent.shapes.length >= 2) {
    const center = intent.shapes[intent.shapes.length - 1];
    runSteps(center.steps, [0, 0, 0], sc);
    placed.push(center);
    const sats = intent.shapes.slice(0, -1);
    const n = sats.reduce((a, s) => a + s.count, 0) || 1;
    let i = 0;
    for (const s of sats) {
      for (let c = 0; c < s.count; c++, i++) {
        const a = (i / n) * Math.PI * 2;
        runSteps(s.steps, [Math.cos(a) * 1.4, 0, Math.sin(a) * 1.4], sc);
      }
    }
  } else {
    let cursor = [0, 0, 0];
    for (const s of intent.shapes) {
      for (let c = 0; c < s.count; c++) {
        runSteps(s.steps, cursor, sc);
        placed.push(s);
        if (intent.place === 'stack') cursor = [0, cursor[1] + 0.9 * sc.y, 0];
        else cursor = [cursor[0] + 1.5 * sc.x, 0, 0];
      }
    }
  }
  select([]);
  const meshes = [...objects.values()].map(o => worldMesh(o));
  // (a model made by code, like the sedan, is open panels and thin decals on purpose: the watertight check is for the primitive recipes)
  const byCode = intent.shapes.some(sh => (sh.steps || []).some(st => st.kind === 'builder'));
  const quality = byCode ? { passed: true, score: 1, summary: 'built by code', tris: meshes.reduce((t, m) => t + (m ? m.triangleCount : 0), 0) } : evaluateQuality(meshes);
  if (!quality.passed) {
    clearAll();
    return { ok: false, explanation: `Refused a messy local model for “${prompt}”: ${quality.summary}`, quality, parts: [] };
  }
  frameToFit();
  return {
    ok: true,
    prompt,
    explanation: intent.explanation + `  quality=${quality.score.toFixed(3)}  clean ✓`,
    score: quality.score,
    reached: quality.passed,
    quality,
    stats: { objects: objects.size, parts: objects.size, verts: meshes.reduce((n, m) => n + m.vertices.length, 0), tris: meshes.reduce((n, m) => n + m.triangleCount, 0), volume: meshes.reduce((n, m) => n + m.signedVolume(), 0) },
    parts: [],
    source: 'local',
  };
}

function worldMesh(o) {
  o.obj3d.updateMatrixWorld(true);
  return o.mesh.clone().transform(o.obj3d.matrixWorld.clone());
}

function loadPayload(data, opts = {}) {
  if (!data.parts || !data.parts.length) {
    if (data.source === 'local') return;
  }
  if (opts.record !== false) snapshot();
  
  // Recursive removal of existing objects to maintain hierarchy integrity
  [...objects.keys()].forEach(removeObject);
  counter = 0;

  function buildNode(p) {
    if (!p.vertices?.length || !p.indices?.length) return null;
    
    const mesh = ForgeMesh.fromPacked(p.vertices, p.indices);
    const extras = (p.color || p.roughness != null || p.metalness != null)
      ? { color: p.color, roughness: p.roughness, metalness: p.metalness }
      : undefined;
    

    const id = addObject(mesh, p.name || 'part', undefined, extras ? undefined : PALETTE[counter++ % PALETTE.length], true, extras);
    const o = objects.get(id);
    
    // Apply state
    o.obj3d.visible = p.Visible !== false; // Default true
    o.userData.locked = p.Locked || false;
    
    // Apply local transforms

    if (p.Position) o.obj3d.position.set(...p.Position);
    if (p.Rotation) o.obj3d.rotation.set(...p.Rotation);
    if (p.Scale) o.obj3d.scale.set(...p.Scale);
    
    if (p.Children && p.Children.length) {
      p.Children.forEach(childData => {
        const child = buildNode(childData);
        if (child) o.obj3d.add(child);
      });
    }
    
    return o.obj3d;
  }

  // The payload now comes as a list of root nodes
  const roots = Array.isArray(data.parts) ? data.parts : [];
  roots.forEach(rootData => {
    const node = buildNode(rootData);
    if (node && node.parent === null) scene.add(node);
  });

  refreshOutliner();
  select([]);
  frameToFit();
}

function showQuality(data, viaHint) {
  const q = data?.quality || {};
  const score = data?.score ?? 0;
  const clean = q.score ?? 0;
  document.getElementById('qScore').textContent = data?.ok ? (score > 0 ? score.toFixed(3) : 'n/a') : '—';
  document.getElementById('qClean').textContent = q.passed ? `${clean.toFixed(3)} ✓` : (q.summary ? `${clean.toFixed(3)} ✗` : '—');
  const bar = document.getElementById('qBar');
  const bar2 = document.getElementById('qBar2');
  bar.classList.toggle('bad', !data?.ok);
  bar2.classList.toggle('bad', q.passed === false);
  bar.querySelector('i').style.width = `${Math.round(Math.max(0, Math.min(1, score)) * 100)}%`;
  bar2.querySelector('i').style.width = `${Math.round(Math.max(0, Math.min(1, clean)) * 100)}%`;
  const sum = document.getElementById('qSummary');
  sum.textContent = data?.explanation || q.summary || '';
  sum.classList.toggle('bad', !data?.ok);
  const st = data?.stats;
  const via = viaHint
    || (lastGenerate?.forced ? 'rebuilt' : lastGenerate?.cached ? 'cache' : (data?.source === 'forge3d' ? 'engine' : (data ? 'local' : '—')));
  document.querySelector('#qStats b').textContent = st
    ? `${st.parts ?? 0} parts · ${st.verts ?? 0} v · ${st.tris ?? 0} t · vol ${(st.volume ?? 0).toFixed(3)} · ${via}`
    : '—';
}

function captureParts() {
  return [...objects.values()].map(o => {
    const m = worldMesh(o);
    const vertices = [];
    for (const v of m.vertices) vertices.push(v.x, v.y, v.z);
    return { id: o.id, name: o.name, vertices, indices: m.indices.slice() };
  });
}

// ---- model library: every model Forge makes is also kept in Aether's model library (searchable, reusable) ----
function captureLibraryParts() {
  return [...objects.values()].map(o => {
    const m = worldMesh(o);
    const vertices = [];
    for (const v of m.vertices) vertices.push(v.x, v.y, v.z);
    const part = { name: o.name, vertices, indices: m.indices.slice() };
    try { part.color = '#' + new THREE.Color(o.color).getHexString(); } catch { /* no colour */ }
    return part;
  });
}

let librarySaveTimer = 0;
function saveToLibrary(prompt) {
  clearTimeout(librarySaveTimer);
  // a moment later, so the picture is taken after the model is drawn
  librarySaveTimer = setTimeout(() => {
    if (!objects.size) return;
    let parts;
    try { parts = captureLibraryParts(); } catch { return; }
    (() => {
      let thumb = '', thumbV = 0;
      try { thumb = Library.renderThumb(THREE, { parts }); thumbV = Library.THUMB_VERSION; } catch { thumb = captureThumb(); }
      return Library.save({ prompt: prompt || lastPrompt || '', parts, thumb, thumbV, source: 'forge' });
    })().then((r) => {
      if (r && r.isNew) toast('Saved to your model library: ' + r.card.name, false, { ms: 2200 });
      document.getElementById('btnLibrary')?.classList.toggle('has', !!r);
    }).catch((err) => toast('Could not save to the library: ' + (err && err.message || err), true));
  }, 450);
}

async function openFromLibrary() {
  let id = '';
  try { id = sessionStorage.getItem('aether.lib.open') || ''; sessionStorage.removeItem('aether.lib.open'); } catch { /* storage off */ }
  if (!id) return;
  try {
    const { card, model } = await Library.use(id);
    loadPayload({ parts: model.parts.map(p => ({ name: p.name, vertices: p.vertices, indices: p.indices })), source: 'library' }, { record: false });
    lastPrompt = card.prompt || card.name;
    const promptBox = document.getElementById('prompt');
    if (promptBox) promptBox.value = lastPrompt;
    const crumb = document.getElementById('crumb');
    if (crumb) crumb.textContent = card.name + ' · from your library';
    toast('Opened from your library: ' + card.name, false);
  } catch (err) { toast('Could not open that model: ' + (err && err.message || err), true); }
}

document.getElementById('btnLibrary')?.addEventListener('click', () => {
  try { window.parent.AetherLab.open('model-library'); } catch { toast('The library opens inside the Lab.', true); }
});

function captureThumb() {
  try {
    const src = renderer.domElement;
    const w = 160, h = 90;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#101318';
    ctx.fillRect(0, 0, w, h);
    const scale = Math.min(w / src.width, h / src.height);
    const dw = src.width * scale, dh = src.height * scale;
    ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return c.toDataURL('image/jpeg', 0.62);
  } catch { return ''; }
}

function restRowFor(h) {
  if (!h) return null;
  return history.find(r => r !== h && (r.prompt || '') === (h.prompt || '') && !r.edits && r.data?.parts?.length)
    || history.find(r => r !== h
      && historyBase(r) === historyBase(h)
      && (historyRefine(r) || '') === (historyRefine(h) || '')
      && !r.edits && r.data?.parts?.length)
    || null;
}

function applyHistoryEdits(h) {
  if (h?.baked || h?.data?.bakedEdits) return 0;
  const edits = parseShareEdits(h?.edits);
  if (!edits.length) return 0;
  return applyShareEdits(edits, { bake: false });
}

function loadHistoryScene(h) {
  const keep = selection.map(id => objects.get(id)?.name).filter(Boolean);
  const bakedEdited = !!(h?.edits && (h.baked || h.data?.bakedEdits));
  const rest = bakedEdited ? restRowFor(h) : null;
  const data = rest?.data || h.data;
  lastGood = data;
  loadPayload(data, { record: false });
  if (rest) applyShareEdits(parseShareEdits(h.edits), { bake: false });
  else applyHistoryEdits(h);
  if (keep.length && !selection.length) selectByNames(keep);
  hideError();
  refreshShareHint();
  return data;
}

function liveHistoryPrompt() {
  if (lastRefine) return `${lastPrompt} → ${lastRefine}`;
  return lastPrompt || '';
}

function historyPromptMatch(h) {
  const prompt = liveHistoryPrompt();
  return (h.prompt || '') === prompt
    || (historyBase(h) === lastPrompt && (historyRefine(h) || '') === (lastRefine || ''));
}

function matchingHistoryRow() {
  const edits = encodeShareEdits() || '';
  if (!edits && lastGood?.bakedEdits) {
    return workingEditedRow() || history.find(h => historyPromptMatch(h) && !h.edits);
  }
  return history.find(h => historyPromptMatch(h) && (h.edits || '') === edits);
}

function workingEditedRow() {
  return history.find(h => historyPromptMatch(h) && h.edits);
}

function restHistoryRow() {
  return history.find(h => historyPromptMatch(h) && !h.edits);
}

let historyBakeSave = Promise.resolve();
function bakeLiveHistory() {
  if (!objects.size) return;
  const live = encodeShareEdits() || undefined;
  const baked = !!(lastGood && lastGood.bakedEdits);
  let cur = matchingHistoryRow();
  if (!cur && (live || baked)) {
    cur = workingEditedRow();
    if (!cur && live && (restHistoryRow() || history[0])?.data) {
      const src = restHistoryRow() || history[0];
      pushHistory(liveHistoryPrompt() || src.prompt, src.data, {
        base: src.base || lastPrompt || src.prompt,
        sig: sceneSig(),
      });
      return;
    }
  }
  cur = cur || history[0];
  if (!cur?.data) return;
  if (!(baked && !live && cur.edits)) cur.edits = live;
  cur.sig = sceneSig();
  cur.t = Date.now();
  const i = history.indexOf(cur);
  if (i > 0) {
    history.splice(i, 1);
    history.unshift(cur);
  }
  saveToLibrary(cur.prompt);
  const saved = {
    ...cur,
    data: clonePayload(cur.data),
    build: (cur.build || []).slice(),
  };
  historyBakeSave = historySave(saved).then(async () => {
    try { await hydrateHistory(); } catch { /* ignore */ }
    renderHistory();
  }).catch(() => {});
}

function clonePayload(data) {
  if (!data) return data;
  return {
    ...data,
    parts: (data.parts || []).map(p => ({
      ...p,
      vertices: p.vertices ? Array.from(p.vertices) : p.vertices,
      indices: p.indices ? Array.from(p.indices) : p.indices,
    })),
  };
}

function pushHistory(prompt, data, extra = {}) {
  const stored = clonePayload(data);
  if (!stored.parts?.length && objects.size) stored.parts = captureParts();
  const entry = {
    prompt,
    base: extra.base || lastPrompt || prompt,
    sig: extra.sig || (objects.size ? sceneSig() : ''),
    data: stored,
    thumb: captureThumb(),
    build: overlayLog.slice(),
    refine: lastRefine || undefined,
    edits: ('edits' in extra) ? (extra.edits || undefined) : (encodeShareEdits() || undefined),
    baked: extra.baked !== undefined ? extra.baked : !!(data && data.bakedEdits),
    via: lastGenerate?.forced ? 'rebuilt' : lastGenerate?.cached ? 'cache' : (data.source || ''),
    t: Date.now(),
  };
  if (lastGenerate?.forced && history[0]?.prompt === prompt && (history[0].edits || '') === (entry.edits || '')) {
    history[0] = entry;
  } else {
    history.unshift(entry);
    if (lastGenerate?.forced) {
      const dup = history.findIndex((h, i) => i > 0 && h.prompt === prompt && (h.edits || '') === (entry.edits || ''));
      if (dup > 0) history.splice(dup, 1);
    }
  }
  if (history.length > 16) history.pop();
  renderHistory();
  saveToLibrary(prompt);
  historyBakeSave = historySave({
    ...entry,
    data: clonePayload(entry.data),
    build: (entry.build || []).slice(),
  }).then(async () => {
    try { await hydrateHistory(); } catch { /* ignore */ }
    renderHistory();
  }).catch(() => { /* private mode / blocked */ });
}

function historyCollapseKey(r) {
  return `${r.prompt || ''}\0${r.edits ? 'e' : ''}`;
}

function collapseHistoryRows(rows) {
  const best = new Map();
  for (const r of rows || []) {
    const p = historyCollapseKey(r);
    if (!best.has(p) || (r.t || 0) >= (best.get(p).t || 0)) best.set(p, r);
  }
  return [...best.values()].sort((a, b) => (b.t || 0) - (a.t || 0));
}

async function hydrateHistory() {
  const rows = await historyAll();
  const merged = collapseHistoryRows([...rows, ...history]);
  history.splice(0, history.length, ...merged);
}

function renderHistory() {
  const ul = document.getElementById('history');
  ul.innerHTML = '';
  const nowSig = objects.size ? sceneSig() : '';
  const curRow = objects.size ? matchingHistoryRow() : null;
  for (const h of history) {
    const li = document.createElement('li');
    const base = historyBase(h);
    const parts = h.data?.stats?.parts ?? h.data?.parts?.length ?? 0;
    const via = h.via || h.data?.source || '';
    const edited = h.edits ? ' · edited' : '';
    const title = historyTitle(h);
    const sub = h.prompt !== base
      ? `${base} · ${via} · ${parts} parts${edited}`
      : `${via} · ${parts} parts${edited}`;
    li.innerHTML = `${h.thumb ? `<img src="${h.thumb}" alt="">` : ''}<div class="meta"><b>${esc(title)}</b><span>${esc(sub)}</span></div><button type="button" class="hist-rebuild" title="Rebuild on the engine (skip cache)">↻</button><button type="button" class="hist-share" title="Copy share link">↗</button>`;
    if (curRow ? h === curRow : (nowSig && h.sig === nowSig)) {
      li.classList.add('cur');
      li.setAttribute('aria-current', 'true');
    }
    const refineHint = historyRefine(h);
    li.querySelector('.hist-rebuild').title = refineHint
      ? (h.edits
        ? `Rebuild “${base}” → ${refineHint} on the engine (skip cache, rest pose)`
        : `Rebuild “${base}” → ${refineHint} on the engine (skip cache)`)
      : (h.edits
        ? 'Rebuild this prompt on the engine (skip cache, rest pose)'
        : 'Rebuild this prompt on the engine (skip cache)');
    li.querySelector('.hist-rebuild').onclick = ev => {
      ev.stopPropagation();
      const q = historyBase(h) || h.prompt;
      if (promptEl) promptEl.value = q;
      generate(q, { force: true, then: refineHint || undefined });
    };
    li.querySelector('.hist-share').onclick = ev => {
      ev.stopPropagation();
      const url = historyShareUrl(h);
      const href = ev.shiftKey ? (() => { const u = new URL(url); u.searchParams.set('fresh', '1'); return u.toString(); })() : url;
      lastShareCopied = href;
      hideError();
      refreshShareHint();
      const input = document.getElementById('shareUrl');
      if (input) input.value = href;
      navigator.clipboard.writeText(href)
        .then(() => toast(ev.shiftKey ? 'Copied rebuild link (?fresh=1)' : 'Copied share link'))
        .catch(() => toast(href));
    };
    li.querySelector('.hist-share').title = h.edits
      ? 'Copy share link with part edits · Shift+click copies a rebuild link (keeps e=)'
      : 'Copy share link · Shift+click copies a rebuild link';
    li.title = h.edits
      ? 'Open this scene including part edits · Shift+click rebuilds rest pose on the engine'
      : 'Open this scene · Shift+click rebuilds on the engine';
    if (!objects.size && h === history[0]) {
      li.classList.add('hist-next');
      const mark = document.createElement('i');
      mark.className = 'hist-next-mark';
      mark.textContent = h.edits ? 'last (edited)' : 'last';
      mark.setAttribute('aria-hidden', 'true');
      li.querySelector('.meta')?.appendChild(mark);
      li.title = h.edits
        ? 'Open last (edited) including part edits · Shift+click rebuilds rest pose on the engine'
        : 'Open last · Shift+click rebuilds on the engine';
      li.setAttribute('aria-label', li.title);
      const lastRb = li.querySelector('.hist-rebuild');
      if (lastRb) {
        lastRb.title = h.edits
          ? (refineHint
            ? `Rebuild last: ${base} → ${refineHint} (skip cache, rest pose)`
            : 'Rebuild last on the engine (skip cache, rest pose)')
          : (refineHint
            ? `Rebuild last: ${base} → ${refineHint} (skip cache)`
            : 'Rebuild last on the engine (skip cache)');
      }
      const lastShare = li.querySelector('.hist-share');
      if (lastShare) {
        lastShare.title = h.edits
          ? 'Copy last share link with part edits · Shift+click copies a rebuild link (keeps e=)'
          : 'Copy last share link · Shift+click copies a rebuild link';
      }
    }
    li.onclick = ev => {
      if (ev.shiftKey) {
        const q = historyBase(h) || h.prompt;
        if (promptEl) promptEl.value = q;
        generate(q, { force: true, then: historyRefine(h) || undefined });
        return;
      }
      if (h.data?.parts?.length) {
        snapshot({ force: !objects.size });
        lastPrompt = historyBase(h);
        lastRefine = historyRefine(h);
        const data = loadHistoryScene(h);
        showQuality(data, 'history');
        document.getElementById('prompt').value = lastPrompt;
        document.getElementById('crumb').textContent = `${historyTitle(h)} · history`;
        document.getElementById('btnRefine').disabled = !engineOnline || !lastPrompt;
        const refineEl = document.getElementById('refine');
        if (refineEl) refineEl.value = lastRefine || '';
        suggestFollowUps(lastPrompt);
        restoreBuild(h.build);
        bumpHistory(h);
        status();
        renderHistory();
        refreshGenerateHint();
        syncAddressBar({ href: historyShareUrl(h), push: true });
        const title = historyTitle(h);
        if (title && !(curRow && h === curRow)) toast(`Opened “${title}” from history`);
      } else generate(historyBase(h) || h.prompt);
    };
    ul.appendChild(li);
  }
  const countEl = document.getElementById('histcount');
  const memBytes = history.reduce((n, h) => n + entryBytes(h), 0);
  countEl.textContent = `${history.length} · ${formatBytes(memBytes)}`;
  countEl.title = `${history.length} in memory · ${formatBytes(memBytes)}`;
  historyStats().then(s => {
    countEl.textContent = `${s.count} · ${formatBytes(s.bytes)}`;
    countEl.title = `${s.count} saved · ${formatBytes(s.maxBytes)}`;
  }).catch(() => {});
  refreshEmptyLast();
  refreshGenerateHint();
}

function historyTitle(h) {
  if (!h) return '';
  return h.edits ? `${h.prompt} (edited)` : (h.prompt || '');
}

function historyRefine(h) {
  if (!h) return '';
  if (h.refine) return h.refine;
  const i = (h.prompt || '').indexOf(' → ');
  if (i < 0) return '';
  return h.prompt.slice(i + 3).replace(/\s·.*$/, '').trim();
}

function bumpHistory(h) {
  if (!h) return Promise.resolve(false);
  let i = history.indexOf(h);
  if (i < 0) i = history.findIndex(x => x.prompt === h.prompt && x.sig === h.sig);
  if (i < 0) i = history.findIndex(x => x.prompt === h.prompt);
  if (i < 0) return Promise.resolve(false);
  const row = history[i];
  row.t = Date.now();
  if (i > 0) {
    history.splice(i, 1);
    history.unshift(row);
  }
  return historySave({
    ...row,
    data: clonePayload(row.data),
    build: (row.build || []).slice(),
  }).then(async () => {
    try { await hydrateHistory(); } catch { /* ignore */ }
    renderHistory();
    return true;
  }).catch(() => false);
}

function openLast() {
  if (generating || !history[0]) return false;
  const li = document.querySelector('#history li');
  if (!li) return false;
  li.click();
  return true;
}

const DEFAULT_VP_HINT = 'drag to orbit · Shift+Enter rebuilds · refresh restores this scene · Ctrl+Z undo';
const DEFAULT_STAT_HINT = 'Enter generates · Back after New clears · Shift+Enter rebuilds · X delete';

function refreshStatusHint() {
  const el = document.getElementById('statHint');
  if (!el) return;
  // Modeling: say what the next click does. The first part you pick is the target, the second is the tool (booleans cut or join the tool into the target).
  if (objects.size && selection.length === 1) {
    el.textContent = 'Shift+click a second part to combine them · G, R or S then drag to move, rotate or scale · X deletes';
    return;
  }
  if (objects.size && selection.length === 2) {
    const a = objects.get(selection[0]); const b = objects.get(selection[1]);
    if (a && b) {
      el.textContent = `${a.name} is the target, ${b.name} the tool: Subtract cuts the ${b.name} out of the ${a.name} · Union joins them · Intersect keeps only the overlap · Ctrl+Z undoes`;
      return;
    }
  }
  if (objects.size && selection.length > 2) {
    el.textContent = `${selection.length} parts selected · Ctrl+D duplicates them · Ctrl+M mirrors · Ctrl+L arrays · X deletes · pick a surface in Properties`;
    return;
  }
  if (!objects.size && history[0]) {
    el.textContent = history[0].edits
      ? 'O opens last (edited) · Shift+O rebuilds rest · Enter opens last (edited)'
      : 'O opens last · Shift+O rebuilds last · Enter opens last';
    return;
  }
  if (objects.size && encodeShareEdits()) {
    el.textContent = '0 resets part edits · Shift+Enter rebuilds · Enter generates · X delete';
  } else {
    el.textContent = DEFAULT_STAT_HINT;
  }
  const vp = document.querySelector('.vp-hint');
  if (!vp || !objects.size) return;
  vp.textContent = encodeShareEdits()
    ? 'drag to orbit · 0 resets part edits · Shift+Enter rebuilds · Ctrl+Z undo'
    : DEFAULT_VP_HINT;
}

function refreshEmptyLast() {
  refreshPromptPlaceholder();
  refreshEmptyCrumb();
  const vp = document.querySelector('.vp-hint');
  const box = document.getElementById('emptyLast');
  if (!box) {
    refreshStatusHint();
    refreshShareHint();
    return;
  }
  box.innerHTML = '';
  if (objects.size) {
    if (vp) vp.textContent = DEFAULT_VP_HINT;
    refreshStatusHint();
    refreshShareHint();
    return;
  }
  if (pendingReady?.text) {
    const ready = document.createElement('button');
    ready.type = 'button';
    ready.textContent = `Apply ready: ${pendingReady.text}`;
    ready.onclick = () => applyPendingReady();
    box.appendChild(ready);
  }
  const last = history[0];
  if (!last) {
    if (vp) vp.textContent = DEFAULT_VP_HINT;
    refreshStatusHint();
    refreshShareHint();
    return;
  }
  const label = historyTitle(last) || last.prompt || last.base || 'model';
  const raw = last.prompt || last.base || 'model';
  const hint = document.createElement('div');
  hint.className = 'empty-hist-hint';
  hint.textContent = last.edits
    ? `${history.length} saved · O opens last (edited): ${raw} · Shift+O rebuilds rest`
    : `${history.length} saved · O opens last: ${raw} · Shift+O rebuilds last`;
  box.appendChild(hint);
  if (vp) vp.textContent = last.edits
    ? 'O opens last (edited) · Shift+O rebuilds rest · Enter opens last (edited)'
    : 'O opens last · Shift+O rebuilds last · Enter opens last';
  const refine = historyRefine(last);
  const base = (last.base || last.prompt || '').replace(/\s→.*$/, '').trim();
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'emptyOpen';
  b.title = last.edits
    ? `O restores “${label}” including part edits (no engine rebuild)`
    : `O restores “${label}” from history (no engine rebuild)`;
  b.textContent = `Open last: ${label}`;
  b.setAttribute('aria-keyshortcuts', 'o');
  b.setAttribute('aria-label', b.title);
  b.onclick = () => openLast();
  box.appendChild(b);
  const rb = document.createElement('button');
  rb.type = 'button';
  rb.id = 'emptyRebuild';
  rb.title = last.edits
    ? (refine
      ? `Shift+O force-rebuilds ${base} then ${refine} (skip cache, rest pose)`
      : 'Shift+O force-rebuilds the last prompt on the engine (skip cache, rest pose)')
    : (refine
      ? `Shift+O force-rebuilds ${base} then ${refine} (skip cache)`
      : 'Shift+O force-rebuilds the last prompt on the engine');
  rb.textContent = refine
    ? (last.edits ? `Rebuild last: ${base} → ${refine} (rest)` : `Rebuild last: ${base} → ${refine}`)
    : (last.edits ? `Rebuild last: ${base || last.prompt || 'model'} (rest)` : `Rebuild last: ${base || last.prompt || 'model'}`);
  rb.setAttribute('aria-keyshortcuts', 'Shift+O');
  rb.setAttribute('aria-label', rb.title);
  rb.onclick = () => {
    if (!base) return;
    if (promptEl) promptEl.value = base;
    generate(base, { force: true, then: refine || undefined });
  };
  box.appendChild(rb);
  refreshStatusHint();
  refreshShareHint();
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------- export
function sceneMetrics() {
  const names = [...objects.values()].map(o => o.name);
  const box = new THREE.Box3();
  for (const o of objects.values()) box.expandByObject(o.obj3d);
  const size = box.getSize(new THREE.Vector3());
  return {
    parts: objects.size,
    names,
    slats: names.filter(n => /slat/i.test(n)).length,
    mugish: names.some(n => /^body$/i.test(n)) && names.some(n => /^handle$/i.test(n)),
    crateish: names.filter(n => /slat|lid|sideL|sideR/i.test(n)).length >= 2,
    h: +size.y.toFixed(4),
    w: +size.x.toFixed(4),
    d: +size.z.toFixed(4),
  };
}

function sceneSig(m = sceneMetrics()) {
  return `${m.parts}|${m.slats}|${m.h}|${m.w}|${m.d}`;
}
function markServerAligned() { lastServerSig = objects.size ? sceneSig() : ''; }
function serverDocStale() { return !lastServerSig || sceneSig() !== lastServerSig; }

function bakedExport() {
  const meshes = [...objects.values()].map(worldMesh);
  return mergeMeshes(meshes);
}

function exportBaseName(part) {
  const base = slug(lastPrompt || 'forge3d');
  return part ? `${base}-${slug(part)}` : base;
}

function buildObj() {
  const title = liveSceneLabel() || lastPrompt || 'Forge3D';
  const lines = [`# Forge3D`, `# ${title}`, `# ${objects.size} parts`];
  let base = 1;
  for (const o of objects.values()) {
    const m0 = worldMesh(o);
    const m = o.mesh.smooth ? m0.welded() : m0;      // a cut part is loose triangles: the file shares the corners instead (fewer vertices, same surface)
    const tag = (o.name || 'part').replace(/\s+/g, '_');
    lines.push(`o ${tag}`, `g ${tag}`);
    for (const v of m.vertices) lines.push(`v ${v.x.toFixed(6)} ${v.y.toFixed(6)} ${v.z.toFixed(6)}`);
    for (let i = 0; i < m.indices.length; i += 3)
      lines.push(`f ${m.indices[i] + base} ${m.indices[i + 1] + base} ${m.indices[i + 2] + base}`);
    base += m.vertices.length;
  }
  return lines.join('\n') + '\n';
}

function buildStl() {
  return bakedExport().toStl(exportBaseName());
}

function exportSnapshot(part) {
  if (part) {
    const o = [...objects.values()].find(x => x.name === part || x.id === part) || objects.get(selection[0]);
    if (!o) return null;
    const m = worldMesh(o);
    const name = exportBaseName(o.name);
    return {
      filenameObj: `${name}.obj`,
      filenameStl: `${name}.stl`,
      obj: m.toObj(`${liveSceneLabel() || lastPrompt || 'Forge3D'} / ${o.name}`),
      stl: m.toStl(name),
      part: o.name,
    };
  }
  const name = exportBaseName();
  return { filenameObj: `${name}.obj`, filenameStl: `${name}.stl`, obj: buildObj(), stl: buildStl() };
}

let lastDownload = null;
function download(filename, text, mime) {
  lastDownload = { filename, mime, bytes: text.length };
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function slug(s) {
  return (s || 'forge3d').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'forge3d';
}

function closeMenus(except) {
  for (const id of ['exportMenu', 'shareMenu']) {
    if (id !== except) document.getElementById(id)?.classList.remove('open');
  }
}
function encodeShareEdits() {
  const bits = [];
  for (const o of objects.values()) {
    const p = o.obj3d.position, s = o.obj3d.scale, r = o.obj3d.rotation;
    const moved = p.lengthSq() >= 1e-6;
    const scaled = Math.abs(s.x - 1) + Math.abs(s.y - 1) + Math.abs(s.z - 1) >= 1e-4;
    const rotated = Math.abs(r.x) + Math.abs(r.y) + Math.abs(r.z) >= 1e-4;
    if (!moved && !scaled && !rotated) continue;
    let bit = `${o.name}:${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)},${s.x.toFixed(2)},${s.y.toFixed(2)},${s.z.toFixed(2)}`;
    if (rotated) bit += `,${r.x.toFixed(3)},${r.y.toFixed(3)},${r.z.toFixed(3)}`;
    bits.push(bit);
  }
  return bits.join(';');
}

function parseShareEdits(raw) {
  if (!raw) return [];
  return raw.split(';').map(chunk => {
    const i = chunk.indexOf(':');
    if (i < 0) return null;
    const n = chunk.slice(i + 1).split(',').map(Number);
    return {
      name: chunk.slice(0, i),
      x: n[0] || 0, y: n[1] || 0, z: n[2] || 0,
      sx: n[3] || 1, sy: n[4] || 1, sz: n[5] || 1,
      rx: n[6] || 0, ry: n[7] || 0, rz: n[8] || 0,
    };
  }).filter(Boolean);
}

function applyShareEdits(edits, opts = {}) {
  if (!edits?.length) return 0;
  let n = 0;
  const used = new Set();
  for (const e of edits) {
    const o = [...objects.values()].find(x => x.name === e.name && !used.has(x.id));
    if (!o) continue;
    used.add(o.id);
    o.obj3d.position.set(e.x, e.y, e.z);
    o.obj3d.scale.set(e.sx, e.sy, e.sz);
    if (e.rx || e.ry || e.rz) o.obj3d.rotation.set(e.rx || 0, e.ry || 0, e.rz || 0);
    n++;
  }
  if (n) {
    if (opts.bake !== false) bakeLiveHistory();
    selectByNames(edits.map(e => e.name).slice(0, 1));
    status();
    render();
  }
  return n;
}

function buildShareUrl(q, then, e) {
  const u = new URL(location.origin + location.pathname);
  if (q) u.searchParams.set('q', q);
  if (then) u.searchParams.set('then', then);
  if (e) u.searchParams.set('e', e);
  return u.toString();
}

function canShare() {
  return !!(lastPrompt || (!objects.size && history[0]));
}

function shareUrl() {
  if (!objects.size && !lastPrompt && history[0]) return historyShareUrl(history[0]);
  return buildShareUrl(lastPrompt, lastRefine, encodeShareEdits());
}

function rebuildShareUrl() {
  const u = new URL(shareUrl());
  u.searchParams.set('fresh', '1');
  return u.toString();
}

function sceneMatchesShare(q, then, e) {
  if ((lastPrompt || '').trim() !== (q || '').trim()) return false;
  if ((lastRefine || '').trim() !== (then || '').trim()) return false;
  return editsClose(parseShareEdits(encodeShareEdits()), parseShareEdits(e));
}

function liveSceneLabel() {
  if (!lastPrompt) return '';
  const label = lastRefine ? `${lastPrompt} → ${lastRefine}` : lastPrompt;
  return encodeShareEdits() ? `${label} (edited)` : label;
}

function shareSceneLabel() {
  if (objects.size) return liveSceneLabel();
  if (!lastPrompt && history[0]) return historyTitle(history[0]);
  return liveSceneLabel();
}

function refreshEmptyCrumb() {
  const crumb = document.getElementById('crumb');
  if (!crumb || objects.size) return;
  crumb.textContent = history[0]
    ? `Last: ${historyTitle(history[0])}`
    : 'Untitled · text to 3D';
}

function syncDocTitle() {
  const label = liveSceneLabel();
  document.title = label ? `${label} · Forge3D` : 'Forge3D — text to 3D';
}

function syncAddressBar(opts = {}) {
  try {
    const path = location.pathname || '/';
    let next;
    if (opts.empty || (!lastPrompt && !objects.size)) {
      next = `${path}?new=1`;
    } else if (opts.href) {
      const u = new URL(opts.href, location.origin);
      next = `${u.pathname}${u.search}`;
    } else {
      const u = new URL(shareUrl());
      next = `${u.pathname}${u.search}`;
      if (next.length > 2000 && u.searchParams.has('e')) {
        u.searchParams.delete('e');
        next = `${u.pathname}${u.search}`;
        if (!opts.quiet) toast('Share link is long — refresh will skip part edits.', true);
      }
    }
    if (`${location.pathname}${location.search}` !== next) {
      window.history[opts.push ? 'pushState' : 'replaceState']({ forge: 1 }, '', next);
    }
    const input = document.getElementById('shareUrl');
    if (input && document.getElementById('shareMenu')?.classList.contains('open')) {
      input.value = `${location.origin}${next}`;
    }
    refreshShareHint();
    syncDocTitle();
  } catch { /* ignore */ }
}

function editsClose(a, b) {
  if (a.length !== b.length) return false;
  return a.every((ed, i) => {
    const o = b[i];
    return o && ed.name === o.name
      && Math.abs(ed.x - o.x) < 0.03
      && Math.abs(ed.y - o.y) < 0.03
      && Math.abs(ed.z - o.z) < 0.03
      && Math.abs((ed.sx || 1) - (o.sx || 1)) < 0.05
      && Math.abs((ed.sy || 1) - (o.sy || 1)) < 0.05
      && Math.abs((ed.sz || 1) - (o.sz || 1)) < 0.05
      && Math.abs((ed.rx || 0) - (o.rx || 0)) < 0.03
      && Math.abs((ed.ry || 0) - (o.ry || 0)) < 0.03
      && Math.abs((ed.rz || 0) - (o.rz || 0)) < 0.03;
  });
}

function shareMatchesHistory(h, q, then, e) {
  const base = (h.base || historyBase(h) || '').trim();
  if (base !== (q || '').trim()) return false;
  if ((historyRefine(h) || '').trim() !== (then || '').trim()) return false;
  return editsClose(parseShareEdits(h.edits), parseShareEdits(e));
}

function restoreFromShare(q, then, e, opts = {}) {
  const match = history.find(h => shareMatchesHistory(h, q, then, e));
  if (!match?.data?.parts?.length) return false;
  if (!opts.skipSnapshot) snapshot({ force: !objects.size });
  lastPrompt = historyBase(match) || q;
  lastRefine = historyRefine(match) || then || '';
  lastBuildLog = (match.build || []).slice();
  const data = loadHistoryScene(match);
  showQuality(data, 'history');
  if (promptEl) promptEl.value = lastPrompt;
  const crumb = document.getElementById('crumb');
  if (crumb) crumb.textContent = `${historyTitle(match)} · history`;
  const btnR = document.getElementById('btnRefine');
  if (btnR) btnR.disabled = !engineOnline || !lastPrompt;
  suggestFollowUps(lastPrompt);
  const refineEl = document.getElementById('refine');
  if (refineEl) refineEl.value = lastRefine || '';
  restoreBuild(match.build);
  lastServerSig = '';
  status();
  bakeLiveHistory();
  renderHistory();
  refreshGenerateHint();
  syncAddressBar({ href: historyShareUrl(match) });
  bumpHistory(match);
  if (!opts.quiet) toast(`Restored “${historyTitle(match)}” from history.`, false, { ms: 4200 });
  return true;
}

function applyUrlState() {
  const qs = new URLSearchParams(location.search);
  const q = (qs.get('q') || '').trim();
  const then = qs.get('then');
  const e = qs.get('e');
  const fresh = qs.get('fresh') === '1';
  if (qs.get('new') === '1' || !q) {
    if (!objects.size && !lastPrompt) {
      syncDocTitle();
      return;
    }
    newScene({ silentUrl: true });
    return;
  }
  if (!fresh && objects.size && sceneMatchesShare(q, then, e)) {
    syncDocTitle();
    return;
  }
  promptEl.value = q;
  if (!fresh && restoreFromShare(q, then, e, { quiet: true })) return;
  generate(q, { then: then || undefined, shareEdits: parseShareEdits(e), fromPop: true, force: fresh });
}

function historyShareUrl(h) {
  const u = new URL(location.origin + location.pathname);
  const q = h.base || historyBase(h);
  if (q) u.searchParams.set('q', q);
  if (h.refine) u.searchParams.set('then', h.refine);
  else {
    const i = (h.prompt || '').indexOf(' → ');
    if (i > 0) u.searchParams.set('then', h.prompt.slice(i + 3).replace(/\s·.*$/, '').trim());
  }
  if (h.edits) u.searchParams.set('e', h.edits);
  return u.toString();
}

function shareFieldHref() {
  const live = shareUrl();
  try {
    if (!lastShareCopied) return live;
    const copied = new URL(lastShareCopied);
    if (copied.searchParams.get('fresh') !== '1') return live;
    copied.searchParams.delete('fresh');
    const cur = new URL(live);
    if (copied.search === cur.search) return lastShareCopied;
  } catch { /* ignore */ }
  return live;
}

function refreshShareHint() {
  const el = document.getElementById('shareHint');
  if (!el) return;
  const n = (objects.size ? (encodeShareEdits() || '') : (history[0]?.edits || '')).split(';').filter(Boolean).length;
  const bits = [];
  if (objects.size) bits.push(liveSceneLabel() || lastPrompt || 'Untitled');
  else if (!lastPrompt && history[0]) bits.push(historyTitle(history[0]) || 'Untitled');
  else {
    bits.push(lastPrompt || 'Untitled');
    if (lastRefine) bits.push(lastRefine);
  }
  if (n) bits.push(`${n} edit${n === 1 ? '' : 's'}`);
  if (shareUrl().length > 2000) bits.push('address bar skipped edits');
  bits.push(n ? 'rebuild link skips cache, keeps edits' : 'rebuild link skips cache');
  const fieldHref = shareFieldHref();
  if (fieldHref !== shareUrl()) bits.push('field is rebuild (?fresh=1)');
  el.textContent = bits.join(' · ');
  const reset = document.getElementById('btnResetEdits');
  if (reset) {
    reset.disabled = !objects.size || !n;
    reset.title = !objects.size
      ? (history[0] ? `Open last to reset part edits on ${historyTitle(history[0])}` : 'Open a scene to reset part edits')
      : (!n ? 'No part edits to reset' : 'Reset part edits to rest pose · Undo restores');
  }
  const input = document.getElementById('shareUrl');
  if (input && document.getElementById('shareMenu')?.classList.contains('open')) {
    input.value = fieldHref;
  }
  const copyBtn = document.getElementById('btnShareCopy');
  if (copyBtn) {
    copyBtn.title = fieldHref !== shareUrl()
      ? 'Copy the rebuild link (?fresh=1) from the field'
      : 'Copy the share link from the field';
  }
  const freshBtn = document.getElementById('btnShareFresh');
  if (freshBtn) {
    const freshLabel = shareSceneLabel();
    freshBtn.title = freshLabel
      ? `Copy a rebuild link for ${freshLabel} (skip cache, ?fresh=1)`
      : 'Copy a rebuild link (skip cache, ?fresh=1)';
  }
  const shareBtn = document.getElementById('btnShare');
  if (shareBtn) {
    shareBtn.disabled = !canShare();
    const shareLabel = shareSceneLabel();
    shareBtn.title = shareLabel
      ? `Copy a link to ${shareLabel}`
      : 'Copy a link to this prompt';
  }
  const crumb = document.getElementById('crumb');
  if (crumb) {
    const label = shareSceneLabel();
    if (!canShare()) crumb.title = 'Generate a model to copy a share link';
    else if (fieldHref !== shareUrl())
      crumb.title = label
        ? `Click copies the rebuild link for ${label} · Shift+click copies a rebuild link`
        : 'Click to copy the rebuild link from Share · Shift+click copies a rebuild link';
    else
      crumb.title = label
        ? `Click copies a share link to ${label} · Shift+click copies a rebuild link`
        : 'Click to copy share link · Shift+click copies a rebuild link';
  }
  refreshExportChrome();
}

function refreshExportChrome() {
  const has = objects.size > 0;
  const exp = document.getElementById('btnExport');
  if (exp) {
    exp.disabled = !has;
    const label = shareSceneLabel();
    if (!has && history[0]) exp.title = `Open last to export: ${historyTitle(history[0])}`;
    else if (!has) exp.title = 'Generate a model to export';
    else exp.title = label ? `Export ${label}` : 'Export';
  }
  refreshExportHint();
}

function refreshExportHint() {
  const menu = document.getElementById('exportMenu');
  if (!menu?.classList.contains('open')) return;
  const base = exportBaseName();
  const label = liveSceneLabel();
  const obj = document.querySelector('#btnObj small');
  const stl = document.querySelector('#btnStl small');
  if (obj) {
    obj.textContent = `${base}.obj`;
    if (obj.parentElement) obj.parentElement.title = label ? `${label} → ${base}.obj` : `${base}.obj`;
  }
  if (stl) {
    stl.textContent = `${base}.stl`;
    if (stl.parentElement) stl.parentElement.title = label ? `${label} → ${base}.stl` : `${base}.stl`;
  }
  const partBtn = document.getElementById('btnPart');
  if (partBtn) {
    const o = selection.length === 1 ? objects.get(selection[0]) : null;
    partBtn.title = o
      ? `${label || lastPrompt || 'Forge3D'} / ${o.name} → ${exportBaseName(o.name)}.obj`
      : 'Select one part to export';
  }
  const shot = document.getElementById('btnShot');
  if (shot) {
    const png = `${slug(label || lastPrompt || 'forge3d')}.png`;
    shot.title = label ? `${label} → ${png}` : png;
  }
}

function resetPartEdits() {
  if (!objects.size || !encodeShareEdits()) {
    hideError();
    refreshShareHint();
    toast('No part edits to reset');
    return false;
  }
  const keep = selection.map(id => objects.get(id)?.name).filter(Boolean);
  const q = lastPrompt || '';
  const then = lastRefine || '';
  if (restoreFromShare(q, then, '', { quiet: true })) {
    if (keep.length) selectByNames(keep);
    toast('Reset part edits — Undo restores them');
    refreshShareHint();
    return true;
  }
  if (!lastGood?.parts?.length) {
    toast('No rest pose to restore', true);
    return false;
  }
  snapshot({ force: !objects.size });
  loadPayload(lastGood, { record: false });
  hideError();
  if (keep.length) selectByNames(keep);
  bakeLiveHistory();
  renderHistory();
  refreshGenerateHint();
  syncAddressBar({ push: true });
  toast('Reset part edits — Undo restores them');
  refreshShareHint();
  return true;
}
document.getElementById('btnExport').onclick = e => {
  e.stopPropagation();
  if (document.getElementById('btnExport').disabled) return;
  hideError();
  closeMenus('exportMenu');
  document.getElementById('exportMenu').classList.toggle('open');
  refreshExportHint();
};
document.getElementById('btnObj').onclick = () => {
  const snap = exportSnapshot();
  download(snap.filenameObj, snap.obj, 'text/plain');
  closeMenus();
  toast(`Exported ${snap.filenameObj}`);
};
document.getElementById('btnStl').onclick = () => {
  const snap = exportSnapshot();
  download(snap.filenameStl, snap.stl, 'model/stl');
  closeMenus();
  toast(`Exported ${snap.filenameStl}`);
};
document.getElementById('btnPart').onclick = () => {
  if (selection.length !== 1) { toast('Select one part to export.', true); return; }
  const snap = exportSnapshot(selection[0]);
  download(snap.filenameObj, snap.obj, 'text/plain');
  closeMenus();
  toast(`Exported ${snap.filenameObj}`);
};
document.getElementById('btnShare').onclick = e => {
  e.stopPropagation();
  if (!canShare()) return;
  hideError();
  const input = document.getElementById('shareUrl');
  if (input) {
    input.value = shareFieldHref();
    requestAnimationFrame(() => { input.focus(); input.select(); });
  }
  refreshShareHint();
  closeMenus('shareMenu');
  document.getElementById('shareMenu').classList.toggle('open');
};
let lastShareCopied = '';
async function copyShareLink(url) {
  if (!canShare()) return false;
  const href = url || shareUrl();
  lastShareCopied = href;
  const input = document.getElementById('shareUrl');
  if (input) input.value = href;
  hideError();
  refreshShareHint();
  const fresh = /(?:\?|&)fresh=1(?:&|$)/.test(href);
  try { await navigator.clipboard.writeText(href); toast(fresh ? 'Copied rebuild link (?fresh=1)' : 'Copied share link'); }
  catch { toast(href); }
  return true;
}
document.getElementById('btnShareCopy').onclick = () => { copyShareLink(shareFieldHref()); };
document.getElementById('btnShareFresh').onclick = () => { copyShareLink(rebuildShareUrl()); };
document.getElementById('btnResetEdits').onclick = () => { resetPartEdits(); };
const crumbEl = document.getElementById('crumb');
if (crumbEl) {
  crumbEl.title = 'Click to copy share link · Shift+click copies a rebuild link';
  crumbEl.onclick = ev => {
    ev.stopPropagation();
    if (!canShare()) return;
    copyShareLink(ev.shiftKey ? rebuildShareUrl() : shareFieldHref());
  };
}
document.getElementById('btnShot').onclick = () => {
  renderer.domElement.toBlob(b => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = slug(liveSceneLabel() || lastPrompt) + '.png';
    a.click();
  }, 'image/png');
  closeMenus();
};
document.addEventListener('click', e => {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  if (path.some(n => n && (n.id === 'history' || n.id === 'crumb' || n.id === 'emptyLast' || n.classList?.contains('menu')))) return;
  if (e.target.closest?.('.menu') || e.target.closest?.('#history') || e.target.closest?.('#crumb') || e.target.closest?.('#emptyLast')) return;
  closeMenus();
});

// ---------------------------------------------------------------- chrome
document.querySelectorAll('[data-add]').forEach(b => b.onclick = () => addPrimitive(b.dataset.add));
document.querySelectorAll('[data-bool]').forEach(b => b.onclick = () => boolean(b.dataset.bool));
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => {
  viewMode = b.dataset.view;
  try { localStorage.setItem('forge3d.view', viewMode); } catch { /* ignore */ }
  document.querySelectorAll('[data-view]').forEach(x => x.classList.toggle('on', x === b));
  for (const o of objects.values()) applyView(o.obj3d.material);
  render();
});
document.querySelectorAll('[data-gizmo]').forEach(b => b.onclick = () => {
  gizmo.setMode(b.dataset.gizmo);
  document.querySelectorAll('[data-gizmo]').forEach(x => x.classList.toggle('on', x === b));
});
function toggleVis(btn, obj, extra) {
  btn.classList.toggle('on');
  obj.visible = btn.classList.contains('on');
  extra?.();
  render();
}
document.getElementById('btnGrid').onclick = () => toggleVis(document.getElementById('btnGrid'), grid);
document.getElementById('btnAxes').onclick = () => toggleVis(document.getElementById('btnAxes'), axes);
let autoOrbit = false;
function setOrbit(on) {
  autoOrbit = !!on;
  document.getElementById('btnOrbit').classList.toggle('on', autoOrbit);
  try { localStorage.setItem('forge3d.orbit', autoOrbit ? '1' : '0'); } catch { /* ignore */ }
  if (autoOrbit) requestAnimationFrame(orbitTick);
}
document.getElementById('btnOrbit').onclick = () => setOrbit(!autoOrbit);
controls.addEventListener('start', () => {
  if (!autoOrbit) return;
  setOrbit(false);
});
function orbitTick() {
  if (!autoOrbit) return;
  const t = controls.target;
  const p = camera.position.clone().sub(t);
  p.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.006);
  camera.position.copy(t).add(p);
  controls.update();
  render();
  requestAnimationFrame(orbitTick);
}
const LIGHTS = {
  studio: { bg: '#13151a', fog: '#13151a', sun: 3.05, fill: 0.12, rim: 0.55, exp: 1.12 },
  warm: { bg: '#1a1612', fog: '#1a1612', sun: 2.4, fill: 0.10, rim: 0.62, exp: 1.18 },
  night: { bg: '#0a0c12', fog: '#0a0c12', sun: 1.6, fill: 0.28, rim: 0.22, exp: 0.95 },
};

/** Lock-side-front high 3/4 + raking key so lid wells read in a still. */
function applyOrbitShot() {
  if (typeof window !== 'undefined' && window.forge3d) window.forge3d.frameToFit = () => {};
  renderer.shadowMap.enabled = true;
  scene.background.set('#050505');
  if (scene.fog) scene.fog.near = 20;
  hemi.intensity = 0.12;
  sun.position.set(2.35, 0.62, 2.05);
  sun.intensity = 3.55;
  sun.castShadow = true;
  fill.position.set(-2.8, 1.4, -1.6);
  fill.intensity = 0.09;
  rim.position.set(-3.0, 1.5, 1.2);
  rim.intensity = 0.48;
  renderer.toneMappingExposure = 1.14;
  controls.enabled = false;
  controls.enableDamping = false;
  controls.target.set(0, 0.36, 0);
  camera.aspect = 1400 / 900;
  camera.position.set(-0.82, 0.86, 1.00);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0.36, 0);
  camera.updateProjectionMatrix();
  controls.update();
  render();
  return true;
}
function applyLight(name) {
  const L = LIGHTS[name]; if (!L) return;
  document.querySelectorAll('[data-light]').forEach(x => x.classList.toggle('on', x.dataset.light === name));
  scene.background.set(L.bg);
  scene.fog.color.set(L.fog);
  sun.intensity = L.sun; fill.intensity = L.fill; rim.intensity = L.rim;
  renderer.toneMappingExposure = L.exp;
  const sl = document.getElementById('exposure'); if (sl) sl.value = L.exp;
  try { localStorage.setItem('forge3d.light', name); } catch { /* ignore */ }
  render();
}
document.querySelectorAll('[data-light]').forEach(b => b.onclick = () => applyLight(b.dataset.light));
document.getElementById('exposure').addEventListener('input', e => {
  renderer.toneMappingExposure = parseFloat(e.target.value);
  render();
});
document.getElementById('btnIsolate').onclick = () => {
  isolate = !isolate;
  document.getElementById('btnIsolate').classList.toggle('on', isolate);
  select(selection);
};
document.getElementById('btnShadow').onclick = () => {
  const b = document.getElementById('btnShadow');
  b.classList.toggle('on');
  renderer.shadowMap.enabled = b.classList.contains('on');
  ground.visible = renderer.shadowMap.enabled;
  render();
};

// Move each selected part's pivot (the point it turns and scales around) to the centre of its own shape, without moving the part.
// Done in the browser; the engine version below is used only when the engine is connected.
function centerPivotLocal() {
  const src = selection.map(id => objects.get(id)).filter(Boolean);
  if (!src.length) { toast('Select a part first.'); return; }
  snapshot();
  let moved = 0;
  for (const o of src) {
    const box = new THREE.Box3();
    for (const v of o.mesh.vertices) box.expandByPoint(v);
    const c = box.getCenter(new THREE.Vector3());
    if (c.length() < 1e-6) continue;
    for (const v of o.mesh.vertices) v.sub(c);
    o.obj3d.geometry.dispose();
    o.obj3d.geometry = o.mesh.toGeometry();
    // the part must stay where it is: its position moves by the centre, scaled and turned the way the part is
    o.obj3d.position.add(c.clone().multiply(o.obj3d.scale).applyEuler(o.obj3d.rotation));
    moved++;
  }
  updatePropPanel(); status(); render(); bakeLiveHistory(); syncAddressBar();
  toast(moved ? 'Pivot moved to the centre of the part.' : 'The pivot is already at the centre.');
}

async function centerPivotSelected() {
  if (!engineOnline) { centerPivotLocal(); return; }
  if (!selection.length) return;
  for (const id of selection) {
    await executeOp({ op: 'center_pivot', target: id });
  }
  loadPayload(await (await fetch('/api/execute', { method: 'POST', body: JSON.stringify({ op: 'get_scene' }) })).json(), { record: false });
  render();
}

document.getElementById('btnDelete').onclick = deleteSelected;

async function flattenSelected() {
  if (!selection.length || !engineOnline) return;
  for (const id of selection) {
    await executeOp({ op: 'flatten', target: id });
  }
  loadPayload(await (await fetch('/api/execute', { method: 'POST', body: JSON.stringify({ op: 'get_scene' }) })).json(), { record: false });
  render();
}

// Wire it up if button exists, otherwise it's a tool we'll add to the HTML next
if (document.getElementById('btnFlatten')) document.getElementById('btnFlatten').onclick = flattenSelected;
document.getElementById('btnUndo').onclick = undo;
document.getElementById('btnRedo').onclick = redo;
document.getElementById('btnFrame').onclick = frameToFit;

async function exportProject() {
  const r = await fetch('/api/execute', { 
    method: 'POST', 
    body: JSON.stringify({ op: 'get_scene' }) 
  });
  const data = await r.json();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `scene_${Date.now()}.forge`;
  a.click();
}

async function importProject(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = JSON.parse(reader.result);
      loadPayload(data, { record: true });
      toast('Project imported successfully');
      render();
    } catch (e) {
      toast('Import failed: ' + e.message, true);
    }
  };
  reader.readAsText(file);
}



async function exportGLTF() {
  const r = await executeOp({ op: 'export_gltf' });
  if (r.ok) {
    const blob = new Blob([r.id], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'scene.gltf';
    a.click();
    toast('Exported to GLTF');
  }
}



async function validateScene() {
  const visited = new Set();
  const stack = new Set();
  const nodes = [...objects.values()];
  
  function checkCycle(id) {
    if (stack.has(id)) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    stack.add(id);
    const children = nodes.filter(o => o.obj3d.parent === objects.get(id)?.obj3d);
    for (const c of children) {
      if (checkCycle(c.id)) return true;
    }
    stack.delete(id);
    return false;
  }
  
  for (const n of nodes) {
    if (checkCycle(n.id)) {
      toast('Cycle detected in scene graph!', true);
      return false;
    }
  }
  toast('Scene graph validated ✓');
  return true;
}



async function randomizeMaterial() {
  if (!selection.length || !engineOnline) return;
  const randomColor = [Math.random(), Math.random(), Math.random()];
  const randomRough = Math.random();
  const randomMetal = Math.random();
  
  for (const id of selection) {
    await executeOp({
      op: 'material',
      target: id,
      color: randomColor,
      roughness: randomRough,
      metalness: randomMetal
    });
  }
  loadPayload(await (await fetch('/api/execute', { method: 'POST', body: JSON.stringify({ op: 'get_scene' }) })).json(), { record: false });
  render();
}


function newScene(opts = {}) {
  clearAll();
  showQuality(null);
  hideError();
  lastPrompt = '';
  lastRefine = '';
  lastGood = null;
  lastBuildLog = [];
  lastServerSig = '';
  overlayLog.length = 0;
  renderBuildLog();
  promptEl.value = '';
  const refineEl = document.getElementById('refine');
  if (refineEl) refineEl.value = '';
  const hints = document.getElementById('followHints');
  if (hints) hints.innerHTML = '';
  document.getElementById('crumb').textContent = 'Untitled · text to 3D';
  document.getElementById('btnRefine').disabled = true;
  status();
  render();
  renderHistory();
  if (!opts.silentUrl) syncAddressBar({ empty: true, push: opts.push !== false });
  else syncDocTitle();
  refreshGenerateHint();
}
document.getElementById('btnClear').onclick = newScene;
document.getElementById('btnNew').onclick = newScene;

const promptEl = document.getElementById('prompt');
document.getElementById('btnGenerate').onclick = ev => {
  const text = promptEl.value.trim();
  if (!text && history[0] && !generating) {
    if (ev.shiftKey) document.getElementById('emptyRebuild')?.click();
    else openLast();
    return;
  }
  const force = !!(ev && ev.shiftKey);
  generate(promptEl.value, { force, then: force ? thenForCurrentPrompt(promptEl.value) : undefined });
};
document.getElementById('btnRebuild').onclick = () => {
  if (generating) rebuildFromOverlay();
  else if (!promptEl.value.trim() && history[0]) document.getElementById('emptyRebuild')?.click();
  else generate(promptEl.value, { force: true, then: thenForCurrentPrompt(promptEl.value) });
};
document.getElementById('btnCancelGen').onclick = cancelGenerate;
document.getElementById('btnOverlayRebuild').onclick = () => rebuildFromOverlay();
promptEl.addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  if (generating && e.shiftKey) {
    e.preventDefault();
    rebuildFromOverlay();
    return;
  }
  const text = promptEl.value.trim();
  if (!text && history[0] && !generating) {
    e.preventDefault();
    if (e.shiftKey) document.getElementById('emptyRebuild')?.click();
    else openLast();
    return;
  }
  const force = e.shiftKey;
  generate(promptEl.value, { force, then: force ? thenForCurrentPrompt(promptEl.value) : undefined });
});
promptEl.addEventListener('input', refreshGenerateHint);
refreshGenerateHint();
document.getElementById('btnRefine').onclick = () => {
  const t = document.getElementById('refine').value.trim();
  if (t) generate(t, { refine: true });
};
document.getElementById('refine').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('btnRefine').click();
});
document.getElementById('refine').addEventListener('input', refreshGenerateHint);

const exBox = document.getElementById('examples');
function renderExamples(list) {
  exBox.innerHTML = '';
  for (const ex of list.slice(0, 12)) {
    const b = document.createElement('button');
    const prompt = typeof ex === 'string' ? ex : ex.prompt;
    const hint = typeof ex === 'string' ? '' : (ex.hint || '');
    b.innerHTML = `${esc(prompt)}${hint ? `<small>${esc(hint)}</small>` : ''}`;
    b.onclick = () => { promptEl.value = prompt; generate(prompt); };
    exBox.appendChild(b);
  }
  const rand = document.createElement('button');
  rand.innerHTML = `surprise me<small>random catalog prompt</small>`;
  rand.onclick = () => {
    const pick = EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)];
    promptEl.value = pick.prompt;
    generate(pick.prompt);
  };
  exBox.appendChild(rand);
}
renderExamples(EXAMPLES);
document.querySelectorAll('#emptyStarts [data-ex]').forEach(b => {
  b.onclick = () => { promptEl.value = b.dataset.ex; generate(b.dataset.ex); };
});
async function loadRemoteExamples() {
  try {
    const j = await fetch('/api/catalog').then(r => r.json());
    if (j.examples?.length) {
      const list = j.examples.map(p => ({ prompt: p, hint: 'engine catalog' }));
      renderExamples(list);
      fillGallery([...EXAMPLES, ...list.filter(x => !EXAMPLES.some(e => e.prompt === x.prompt))]);
    }
  } catch { /* keep local examples */ }
}

let paneCycle = 0;
function setPanes(n) {
  paneCycle = n;
  document.getElementById('leftPane').classList.toggle('open', n === 1);
  document.getElementById('rightPane').classList.toggle('open', n === 2);
}
document.getElementById('btnMenu').onclick = e => {
  e.stopPropagation();
  setPanes((paneCycle + 1) % 3);
};
document.getElementById('viewport').addEventListener('pointerdown', e => {
  if (paneCycle && !e.target.closest('.pane')) setPanes(0);
});

addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
    e.preventDefault();
    copyShareLink();
    return;
  }
  if (e.key === 'Escape' && generating) {
    e.preventDefault();
    cancelGenerate();
    return;
  }
  if (e.key === 'Escape' && pendingReady) {
    e.preventDefault();
    pendingReady = null;
    pendingToastAction = null;
    document.getElementById('toast')?.classList.remove('show', 'ready', 'clickable');
    refreshReadyChip();
    return;
  }
  if (e.key === 'Escape' && pendingToastAction) {
    e.preventDefault();
    pendingToastAction = null;
    document.getElementById('toast')?.classList.remove('show', 'ready', 'clickable');
    return;
  }
  if (e.target.tagName === 'INPUT') return;
  if (e.repeat && !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) return;
  if (e.key === 'g') { gizmo.setMode('translate'); document.querySelectorAll('[data-gizmo]').forEach(x => x.classList.toggle('on', x.dataset.gizmo === 'translate')); }
  if (e.key === 'r') { gizmo.setMode('rotate'); document.querySelectorAll('[data-gizmo]').forEach(x => x.classList.toggle('on', x.dataset.gizmo === 'rotate')); }
  if (e.key === 's') { gizmo.setMode('scale'); document.querySelectorAll('[data-gizmo]').forEach(x => x.classList.toggle('on', x.dataset.gizmo === 'scale')); }
  if (e.key === 'Delete' || e.key === 'x') deleteSelected();
  if (selection.length && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const step = e.shiftKey ? 0.12 : 0.04;
    const nudge = {
      ArrowLeft: { x: -step }, ArrowRight: { x: step },
      ArrowUp: { z: -step }, ArrowDown: { z: step },
      PageUp: { y: step }, PageDown: { y: -step },
    }[e.key];
    if (nudge) { e.preventDefault(); dragSelected(nudge); }
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) { e.preventDefault(); redo(); }   // Shift reports the key as 'Z'
  if (e.key === 'c') {
  if ((e.ctrlKey || e.metaKey)) { e.preventDefault(); if (engineOnline) centerPivotSelected(); } // (offline, Center Pivot is on the right-click menu only: Ctrl+C should not quietly change a part)
}

if ((e.ctrlKey || e.metaKey) && e.key === 'd') { e.preventDefault(); duplicateSelected(); return; }
if ((e.ctrlKey || e.metaKey) && e.key === 'm') { e.preventDefault(); promptMirror(); }
if ((e.ctrlKey || e.metaKey) && e.key === 'l') { e.preventDefault(); promptArray(); }

if (e.key === 'f') {
  if ((e.ctrlKey || e.metaKey)) { e.preventDefault(); flattenSelected(); }
  else frameToFit();
}
  if (e.key === 'i') document.getElementById('btnIsolate').click();
  if (e.key === 'n') newScene();
if (e.key === 'l') { e.preventDefault(); syncLighting(); }
if (['1', '2', '3'].includes(e.key)) {
  const axis = ['X', 'Y', 'Z'][parseInt(e.key)-1];
  toggleAxisLock(axis);
}
  if ((e.key === 'o' || e.key === 'O') && !objects.size && history[0] && !generating && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    if (e.shiftKey) document.getElementById('emptyRebuild')?.click();
    else openLast();
    return;
  }
  if (e.key === 'e' && objects.size) document.getElementById('btnExport').click();
  if (e.key === '0' && objects.size && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    resetPartEdits();
    return;
  }
  if (e.key === '/' || e.key === '.') { e.preventDefault(); promptEl.focus(); }
  if ((e.key === 'a' || e.key === 'A') && pendingReady && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    applyPendingReady();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); select([...objects.keys()]); }
  if (e.key === '?' || e.key === 'F1') {
    e.preventDefault();
    document.getElementById('help').classList.toggle('show');
  }
  if (e.key === 'Escape') {
    if (generating) { cancelGenerate(); return; }
    select([]);
    hideError();
    closeMenus();
    document.getElementById('help').classList.remove('show');
    document.getElementById('gallery')?.classList.remove('show');
  }
});

const ray = new THREE.Raycaster();
let down = null;
renderer.domElement.addEventListener('pointerdown', e => down = { x: e.clientX, y: e.clientY });
function pickAt(clientX, clientY) {
  const r = renderer.domElement.getBoundingClientRect();
  const m = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(m, camera);
  return ray.intersectObjects([...objects.values()].map(o => o.obj3d))[0];
}
renderer.domElement.addEventListener('pointerup', e => {
  if (!down || gizmo.dragging) return;
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  const hit = pickAt(e.clientX, e.clientY);
  if (hit) select(e.shiftKey ? [...selection, hit.object.userData.forgeId] : [hit.object.userData.forgeId]);
  else if (!e.shiftKey) select([]);
});
renderer.domElement.addEventListener('dblclick', e => {
  const hit = pickAt(e.clientX, e.clientY);
  if (hit) { select([hit.object.userData.forgeId]); frameToFit(); }
});
renderer.domElement.addEventListener('pointermove', e => {
  if (gizmo.dragging || !objects.size) return;
  const hit = pickAt(e.clientX, e.clientY);
  let dirty = false;
  for (const o of objects.values()) {
    if (selection.includes(o.id)) continue;
    const next = hit && hit.object === o.obj3d ? 0.16 : 0;
    if (o.obj3d.material.emissiveIntensity !== next) {
      o.obj3d.material.emissive.set(next ? '#ffffff' : '#000000');
      o.obj3d.material.emissiveIntensity = next;
      dirty = true;
    }
  }
  if (dirty) render();
});


function status() {
  let v = 0, tri = 0;
  for (const o of objects.values()) { v += o.mesh.vertices.length; tri += o.mesh.triangleCount; }
  let extra = '';
  if (selection.length === 1) {
    const o = objects.get(selection[0]);
    o.obj3d.geometry.computeBoundingBox();
    const bb = o.obj3d.geometry.boundingBox;
    const sz = bb.getSize(new THREE.Vector3());
    extra = ` · ${o.name} [${sz.x.toFixed(2)}, ${sz.y.toFixed(2)}, ${sz.z.toFixed(2)}]`;
  } else if (selection.length) extra = ` · ${selection.length} selected`;
  
  const stats = `Objects: ${objects.size} | Verts: ${v} | Tris: ${tri} ${extra}`;
  document.getElementById('statLine').textContent = stats;
  refreshStatusHint();
}


let toastTimer;
function showError(msg) {
  const raw = String(msg || '');
  const dot = raw.indexOf('. ');
  const lead = dot > 20 ? raw.slice(0, dot + 1) : raw;
  const rest = dot > 20 ? raw.slice(dot + 2).trim() : '';
  document.getElementById('errText').textContent = lead;
  const details = document.getElementById('errDetails');
  const more = document.getElementById('errMore');
  if (more) more.textContent = rest;
  if (details) details.open = false;
  if (details) details.hidden = !rest;
  document.getElementById('errBanner').classList.add('show');
  return lead;
}
function hideError() { document.getElementById('errBanner').classList.remove('show'); }
function renderBuildLog() {
  const ol = document.getElementById('buildLog');
  if (!ol) return;
  ol.innerHTML = overlayLog.map(s => `<li>${esc(s)}</li>`).join('');
}
function restoreBuild(steps) {
  overlayLog.length = 0;
  if (Array.isArray(steps)) overlayLog.push(...steps);
  lastBuildLog = overlayLog.slice();
  renderBuildLog();
}
document.getElementById('errClose').onclick = hideError;
document.getElementById('btnHelp').onclick = () => document.getElementById('help').classList.toggle('show');
function fillGallery(list) {
  const grid = document.getElementById('galleryGrid');
  if (!grid) return;
  grid.innerHTML = '';
  // ready-made detailed models (many coloured parts): a click loads the file
  for (const sm of []) {
    const b = document.createElement('button');
    b.innerHTML = `${esc(sm.title)}<small>${esc(sm.hint)}</small>`;
    b.onclick = () => {
      document.getElementById('gallery').classList.remove('show');
      loadSampleModel(sm.url, sm.title);
    };
    grid.appendChild(b);
  }
  for (const ex of list) {
    const prompt = typeof ex === 'string' ? ex : ex.prompt;
    const hint = typeof ex === 'string' ? '' : (ex.hint || '');
    const b = document.createElement('button');
    b.innerHTML = `${esc(prompt)}${hint ? `<small>${esc(hint)}</small>` : ''}`;
    b.onclick = () => {
      document.getElementById('gallery').classList.remove('show');
      promptEl.value = prompt;
      generate(prompt);
    };
    grid.appendChild(b);
  }
}
fillGallery(EXAMPLES);
document.getElementById('btnGallery').onclick = () => {
  closeMenus();
  document.getElementById('gallery').classList.toggle('show');
};
document.getElementById('galleryClose').onclick = () => document.getElementById('gallery').classList.remove('show');

// A model made of many named parts (the compact sedan): one Forge3D object per part, each with the colour and surface the exporter wrote.
function loadObjParts(parts, title) {
  clearAll();
  let tris = 0;
  for (const p of parts) {
    addObject(p.mesh, p.name, undefined, p.color, true, { color: p.color, roughness: p.roughness, metalness: p.metalness, opacity: p.opacity, clearcoat: p.clearcoat });
    tris += p.mesh.triangleCount;
  }
  refreshOutliner();
  lastPrompt = '';
  lastRefine = '';
  lastGood = null;
  lastServerSig = '';
  const crumb = document.getElementById('crumb');
  if (crumb) crumb.textContent = `${title}: ${parts.length} parts`;
  const refineEl = document.getElementById('refine');
  if (refineEl) refineEl.value = '';
  document.getElementById('btnRefine').disabled = true;
  select([]); frameToFit(1.18); status();
  syncAddressBar({ empty: true });
  toast(`${title}: ${parts.length} parts, ${tris} triangles`);
}
async function loadSampleModel(url, title) {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    const parts = groupsFromObj(await res.text());
    if (!parts.length) throw new Error('no parts in the file');
    loadObjParts(parts, title);
  } catch (e) { toast(`Could not load ${title}: ${e.message}`, true); }
}
window.forgeLoadSample = loadSampleModel;

function importObjFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const text = String(reader.result);
      const parts = groupsFromObj(text);
      if (parts.length > 1) { loadObjParts(parts, file.name.replace(/\.obj$/i, '')); return; }
      const mesh = meshFromObj(text);
      clearAll();
      addObject(mesh, file.name.replace(/\.obj$/i, '') || 'import');
      lastPrompt = '';
      lastRefine = '';
      lastGood = null;
      lastServerSig = '';
      const crumb = document.getElementById('crumb');
      if (crumb) crumb.textContent = `Imported ${file.name}`;
      const refineEl = document.getElementById('refine');
      if (refineEl) refineEl.value = '';
      document.getElementById('btnRefine').disabled = true;
      select([]); frameToFit(); status();
      syncAddressBar({ empty: true });
      toast(`Imported ${file.name} (${mesh.triangleCount} tris) — local only`);
    } catch (e) { toast('OBJ import failed: ' + e.message, true); }
  };
  reader.readAsText(file);
}
viewport.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
viewport.addEventListener('drop', e => {
  e.preventDefault();
  const file = [...e.dataTransfer.files].find(f => /\.obj$/i.test(f.name));
  if (file) importObjFile(file);
  else toast('Drop a .obj file to import.', true);
});

function toast(msg, bad, opts = {}) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('bad', !!bad);
  el.classList.toggle('ready', !!opts.ready);
  el.classList.toggle('clickable', !!opts.onClick);
  el.classList.add('show');
  pendingToastAction = opts.onClick || null;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    if (!opts.ready) {
      el.classList.remove('ready', 'clickable');
      pendingToastAction = null;
    }
  }, opts.ms || (bad ? 4200 : opts.ready ? 10000 : 2600));
}
document.getElementById('toast')?.addEventListener('click', () => {
  if (!pendingToastAction) return;
  const fn = pendingToastAction;
  pendingToastAction = null;
  document.getElementById('toast')?.classList.remove('show', 'ready');
  fn();
});

function toggleAxisLock(axis) {
  window.lockedAxis = window.lockedAxis === axis ? null : axis;
  toast(`Axis Lock: ${window.lockedAxis || 'None'}`);
}

function frameToFit(tight) {
  const box = new THREE.Box3();
  if (selection.length === 1) box.expandByObject(objects.get(selection[0]).obj3d);
  else for (const o of objects.values()) box.expandByObject(o.obj3d);
  const dest = new THREE.Vector3(2.6, 2.2, 3.2);
  const look = new THREE.Vector3(0, 0.35, 0);
  if (!box.isEmpty()) {
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const max = Math.max(size.x, size.y, size.z, 0.4);
    const dist = (max / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5))) * (tight || (objects.size > 60 ? 1.15 : 1.7));    // (a detailed model, like the sedan, is framed closer)
    dest.set(center.x + dist * 0.75, center.y + dist * 0.5, center.z + dist * 0.85);
    look.copy(center);
    const span = dest.distanceTo(look);
    scene.fog.near = Math.max(4, span * 2.8);
    scene.fog.far = Math.max(16, span * 8);
    camera.far = Math.max(120, span * 20);
    camera.updateProjectionMatrix();
  }
  const start = camera.position.clone();
  const startT = controls.target.clone();
  const t0 = performance.now();
  function step(now) {
    const t = Math.min(1, (now - t0) / 420);
    const e = 1 - (1 - t) ** 3;
    camera.position.lerpVectors(start, dest, e);
    controls.target.lerpVectors(startT, look, e);
    controls.update();
    render();
    if (t < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  render();
}
addEventListener('resize', resize);


async function syncLighting() {
  const intensity = parseFloat(document.getElementById('lightIntensity')?.value || 3);
  const x = parseFloat(document.getElementById('lightX')?.value || 1.5);
  const y = parseFloat(document.getElementById('lightY')?.value || 1.0);
  const z = parseFloat(document.getElementById('lightZ')?.value || 2.8);
  
  await executeOp({
    op: 'lighting',
    SunPos: [x, y, z],
    Intensity: intensity
  });
  
  // Update local Three.js sun light
  sun.position.set(x, y, z);
  sun.intensity = intensity;
  render();
}

['lightIntensity', 'lightX', 'lightY', 'lightZ'].forEach(id => {
  document.getElementById(id)?.addEventListener('input', syncLighting);
});


function render() {
  headlight.position.copy(camera.position);
  headlight.target.position.copy(controls.target);
  headlight.target.updateMatrixWorld();
  renderer.render(scene, camera);
}


async function handleOutlinerDragStart(e) {
  const item = e.target.closest('.outliner-item');
  if (!item) return;
  e.dataTransfer.setData('text/plain', item.dataset.id);
  e.dataTransfer.effectAllowed = 'move';
}

async function handleOutlinerDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
}

async function handleOutlinerDrop(e) {
  e.preventDefault();
  const item = e.target.closest('.outliner-item');
  if (!item) return;
  
  const targetId = item.dataset.id;
  const sourceId = e.dataTransfer.getData('text/plain');
  
  if (sourceId && targetId && sourceId !== targetId) {
    await executeOp({
      op: 'reparent',
      target: sourceId,
      newParent: targetId
    });
  }
}

// ---------------------------------------------------------------- boot
try {
  const v = localStorage.getItem('forge3d.view');
  if (v && ['shaded', 'wire', 'xray'].includes(v)) {
    viewMode = v;
    document.querySelectorAll('[data-view]').forEach(x => x.classList.toggle('on', x.dataset.view === v));
  }
  const light = localStorage.getItem('forge3d.light');
  if (light && LIGHTS[light]) applyLight(light);
  if (localStorage.getItem('forge3d.orbit') === '1') setOrbit(true);
} catch { /* ignore */ }
controls.update();
resize();
updateSelectionGlow();
try {
  const bootQs = new URLSearchParams(location.search);
  if (bootQs.get('new') === '1') promptEl.value = '';
  else {
    const saved = localStorage.getItem('forge3d.prompt');
    if (saved && !promptEl.value) promptEl.value = saved;
  }
} catch { /* ignore */ }
promptEl.focus();
document.getElementById('btnCopyWhy').onclick = async () => {
  const t = document.getElementById('qSummary').textContent || '';
  try { await navigator.clipboard.writeText(t); toast('Copied quality report'); }
  catch { toast(t); }
};
document.getElementById('btnHistClear').onclick = () => {
  history.length = 0;
  renderHistory();
  historyClear().catch(() => {});
  toast('History cleared');
};
async function restoreHistory() {
  try {
    const rows = await historyAll();
    if (!rows.length) return;
    const collapsed = collapseHistoryRows(rows);
    history.splice(0, history.length, ...collapsed);
    renderHistory();
    if (new URLSearchParams(location.search).get('new') === '1') promptEl.value = '';
    refreshGenerateHint();
    const qs = new URLSearchParams(location.search);
    // URL wins: ?q= rebuilds from the address bar; ?new=1 stays empty.
    if (qs.get('q') || qs.get('new') === '1') return;
    const last = collapsed[0];
    if (last?.data?.parts?.length) {
      promptEl.value = '';
      const refineBox = document.getElementById('refine');
      if (refineBox) refineBox.value = '';
      snapshot({ force: true });
      lastPrompt = historyBase(last);
      lastRefine = historyRefine(last);
      lastBuildLog = (last.build || []).slice();
      const data = loadHistoryScene(last);
      showQuality(data, 'history');
      promptEl.value = lastPrompt;
      const refineEl = document.getElementById('refine');
      if (refineEl) refineEl.value = lastRefine || '';
      document.getElementById('crumb').textContent = `${historyTitle(last)} · restored`;
      document.getElementById('btnRefine').disabled = !engineOnline || !lastPrompt;
      suggestFollowUps(lastPrompt);
      restoreBuild(last.build);
      lastServerSig = '';
      status();
      refreshGenerateHint();
      renderHistory();
      syncAddressBar({ href: historyShareUrl(last) });
      return last;
    }
  } catch { /* ignore */ }
}
probeEngine().then(async () => {
  if (engineOnline) loadRemoteExamples();
  const restored = await restoreHistory();
  const qs = new URLSearchParams(location.search);
  const q = qs.get('q');
  const then = qs.get('then');
  const shareEdits = parseShareEdits(qs.get('e'));
  if (restored) {
    toast(`Restored “${historyTitle(restored)}” from history.`, false, { ms: 4200 });
  } else if (!q) {
    toast(engineOnline
      ? 'Engine connected. Type a description and generate.'
      : 'CLI offline — local catalog is active. Run .\\forge.ps1 serve for the full modeler.');
  }
  if (q) {
    promptEl.value = q;
    if (sceneMatchesShare(q, then, qs.get('e'))) syncDocTitle();
    else if (!restoreFromShare(q, then, qs.get('e'))) {
      generate(q, { then: then || undefined, shareEdits, fromPop: true });
    }
  }
});
window.addEventListener('popstate', () => {
  if (generating) {
    pendingUrlApply = true;
    cancelGenerate();
    return;
  }
  applyUrlState();
});
setInterval(probeEngine, 8000);
openFromLibrary();
document.getElementById('enginePill')?.addEventListener('click', () => {
  probeEngine().then(() => toast(engineOnline ? 'Engine connected.' : 'Engine offline — local catalog.'));
});
status();
render();
syncUndoChrome();

window.forge3d = {
  hand, rebuildShape, setPartKind, arrayAround, turnParts, sceneToJson, loadSceneJson,
  generate, loadPayload, select, frameToFit, bakedExport, captureParts, newScene, applyLight, cancelGenerate, sceneMetrics,
  undo, redo, snapshot, dragSelected, partPoses, partWorld, partBox, applyLocalPoses, gizmoHandleClient,
  exportSnapshot,   shareUrl, rebuildShareUrl, applyShareEdits, parseShareEdits, historyShareUrl, syncAddressBar, applyUrlState,
  buildShareUrl, sceneMatchesShare,
  shareMatchesHistory, restoreFromShare, resetPartEdits, generateKey, applyPendingReady, announceReady, openLast, bumpHistory,
  clearHistory() { history.length = 0; renderHistory(); refreshGenerateHint(); return historyClear(); },
  get recentGen() { return recentGen; },
  get pendingReady() { return pendingReady; },
  get lastDownload() { return lastDownload; },
  get lastShareCopied() { return lastShareCopied; },
  get lastRefine() { return lastRefine; },
  get camera() { return camera; },
  get renderer() { return renderer; },
  get scene() { return scene; },
  get controls() { return controls; },
  get sun() { return sun; },
  get fill() { return fill; },
  get rim() { return rim; },
  get hemi() { return hemi; },
  applyOrbitShot,
  get objects() { return objects; },
  get selection() { return selection; },
  get lastPrompt() { return lastPrompt; },
  get engineOnline() { return engineOnline; },
  get history() { return history; },
  get generating() { return generating; },
  get overlayLog() { return overlayLog.slice(); },
  get lastGenerate() { return lastGenerate; },
  rebuildFromOverlay,
  get waitingOnEngine() { return waitingOnEngine; },
  get pendingForceRebuild() { return pendingForceRebuild; },
  get undoDepth() { return undoStack.length; },
  get redoDepth() { return redoStack.length; },
  flushHistory() { return historyBakeSave; },
  get serverDocStale() { return serverDocStale(); },
  renderBuildLog,
};


async function syncTransformToServer() {
  if (!selection.length || !engineOnline) return;
  
  const promises = selection.map(async (id) => {
    const o = objects.get(id);
    if (!o || o.userData.locked) return; // Guard
    try {
      await fetch('/api/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          op: 'transform',
          target: id,
          pos: [o.obj3d.position.x, o.obj3d.position.y, o.obj3d.position.z],
          rot: [o.obj3d.rotation.x, o.obj3d.rotation.y, o.obj3d.rotation.z],
          scl: [o.obj3d.scale.x, o.obj3d.scale.y, o.obj3d.scale.z],
        }),
      });
    } catch (e) {
      console.error(`Transform sync failed for ${id}`, e);
    }
  });
  await Promise.all(promises);
}

// ---------------------------------------------------------------- Properties Inspector


function updatePropPanel() {
  const panel = document.getElementById('propPanel');
  const empty = document.getElementById('propEmpty');
  if (!selection.length) {
    if (panel) panel.style.display = 'none';
    if (empty) empty.style.display = 'block';
    return;
  }
  if (panel) panel.style.display = 'block';
  if (empty) empty.style.display = 'none';

  const o = objects.get(selection[0]);
  if (!o) return;

  const p = o.obj3d.position;
  const r = o.obj3d.rotation;
  const s = o.obj3d.scale;

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };

  setVal('propX', p.x.toFixed(3));
  setVal('propY', p.y.toFixed(3));
  setVal('propZ', p.z.toFixed(3));
  setVal('propRX', (r.x * 180 / Math.PI).toFixed(1));
  setVal('propRY', (r.y * 180 / Math.PI).toFixed(1));
  setVal('propRZ', (r.z * 180 / Math.PI).toFixed(1));
  setVal('propSX', s.x.toFixed(3));
  setVal('propSY', s.y.toFixed(3));
  setVal('propSZ', s.z.toFixed(3));

  const mat = o.material || { color: [0.8, 0.8, 0.8], roughness: 0.4, metalness: 0.1, emissiveColor: [0,0,0], emissiveIntensity: 0 };
  const toHex = (c) => {
    const f = v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
    return `#${f(c[0])}${f(c[1])}${f(c[2])}`;
  };
  setVal('propColor', toHex(mat.color));
  setVal('propRough', mat.roughness);
  setVal('propMetal', mat.metalness);
  setVal('propEmissive', toHex(mat.emissiveColor || [0,0,0]));
  setVal('propEmIntensity', mat.emissiveIntensity || 0);
  if (o.extras && o.extras.kind && o.color) setVal('propColor', o.color);       // (a part with a surface kind keeps its colour as the hex it was given)
  const kindEl = document.getElementById('propKind'); if (kindEl) kindEl.value = (o.extras && o.extras.kind) || '';
  renderShapeFields(o);
}




let gridSnapValue = 0; // 0 = off, else the step (e.g. 0.1)
function toggleGridSnap(val) {
  gridSnapValue = val;
  toast(`Grid Snap: ${val ? val + ' units' : 'Off'}`);
}

function snapValue(val) {
  if (!gridSnapValue) return val;
  return Math.round(val / gridSnapValue) * gridSnapValue;
}


// Typed position / rotation / scale. This works with or without the C# engine: the numbers move the part in the browser, and the server
// is told afterwards only when it is online (syncTransformToServer checks that itself). It used to return at once when the engine was
// offline, so in the plain app launch (no engine) typing a number did nothing at all.
// Only the field that was typed in is applied, so the other eight keep their exact values (the panel shows rounded ones).
// A burst of typing is one undo step: the pose is captured before the first change and kept when the field is committed.
let propStroke = null;
function commitPropStroke() {
  if (!propStroke?.dirty || !propStroke.snap) { propStroke = null; return; }
  undoStack.push(propStroke.snap);
  redoStack.length = 0;
  if (undoStack.length > 40) undoStack.shift();
  propStroke = null;
  syncUndoChrome();
  bakeLiveHistory();
  syncAddressBar();
}

function applyPropChange(ev) {
  if (!selection.length) return;
  const id = selection[0];
  const o = objects.get(id);
  if (!o || o.userData.locked) return;

  const field = ev && ev.target ? ev.target.id : '';
  const parseVal = (elId, currentVal) => {
    const raw = document.getElementById(elId)?.value || '0';
    let val;
    if (raw.startsWith('+')) val = currentVal + parseFloat(raw.slice(1)) || 0;
    else if (raw.startsWith('-')) val = currentVal - parseFloat(raw.slice(1)) || 0;
    else val = parseFloat(raw) || 0;
    return snapValue(val);
  };
  // an empty box or a lone "-" while typing is not a number yet: wait for the rest instead of snapping the part to 0
  const typed = field ? document.getElementById(field)?.value : '1';
  if (typed === '' || typed === '-' || typed === '+' || typed === '.' || typed === '-.') return;

  if (!propStroke) propStroke = { snap: captureScene('pose'), dirty: false };
  propStroke.dirty = true;

  const p = o.obj3d.position, r = o.obj3d.rotation, s = o.obj3d.scale;
  const all = !field; // no event (called directly): apply all nine, as before
  if (all || field === 'propX') p.x = parseVal('propX', p.x);
  if (all || field === 'propY') p.y = parseVal('propY', p.y);
  if (all || field === 'propZ') p.z = parseVal('propZ', p.z);
  if (all || field === 'propRX') r.x = parseVal('propRX', r.x * 180 / Math.PI) * Math.PI / 180;
  if (all || field === 'propRY') r.y = parseVal('propRY', r.y * 180 / Math.PI) * Math.PI / 180;
  if (all || field === 'propRZ') r.z = parseVal('propRZ', r.z * 180 / Math.PI) * Math.PI / 180;
  if (all || field === 'propSX') s.x = parseVal('propSX', s.x);
  if (all || field === 'propSY') s.y = parseVal('propSY', s.y);
  if (all || field === 'propSZ') s.z = parseVal('propSZ', s.z);

  syncTransformToServer();
  status();
  render();
}


// Wire up properties inputs
['propX', 'propY', 'propZ', 'propRX', 'propRY', 'propRZ', 'propSX', 'propSY', 'propSZ'].forEach(id => {
  const el = document.getElementById(id);
  el?.addEventListener('input', applyPropChange);
  el?.addEventListener('change', commitPropStroke);
});

const MATERIAL_PRESETS = {
  'Chrome': { color: [0.9, 0.9, 0.9], roughness: 0.05, metalness: 1.0 },
  'Matte Plastic': { color: [0.7, 0.7, 0.7], roughness: 0.6, metalness: 0.0 },
  'Brushed Gold': { color: [0.8, 0.6, 0.2], roughness: 0.3, metalness: 0.8 },
  'Carbon Fiber': { color: [0.1, 0.1, 0.1], roughness: 0.2, metalness: 0.4 },
};

async function applyMaterialPreset(presetName) {
  if (!selection.length || !engineOnline) return;
  const preset = MATERIAL_PRESETS[presetName];
  if (!preset) return;
  
  for (const id of selection) {
    await executeOp({
      op: 'material',
      target: id,
      color: preset.color,
      roughness: preset.roughness,
      metalness: preset.metalness
    });
  }
  loadPayload(await (await fetch('/api/execute', { method: 'POST', body: JSON.stringify({ op: 'get_scene' }) })).json(), { record: false });
  render();
}



async function applySelectedPreset() {
  const presetName = prompt('Enter Preset (Chrome, Matte Plastic, Brushed Gold, Carbon Fiber):', 'Chrome');
  if (!presetName) return;
  await applyMaterialPreset(presetName);
}



async function syncMaterialToServer() {
  if (!selection.length || !engineOnline) return;
  const id = selection[0];
  
  const hex = document.getElementById('propColor')?.value || '#ffffff';
  const r_val = parseFloat(document.getElementById('propRough')?.value || 0.5);
  const m_val = parseFloat(document.getElementById('propMetal')?.value || 0);
  const e_hex = document.getElementById('propEmissive')?.value || '#000000';
  const e_int = parseFloat(document.getElementById('propEmIntensity')?.value || 0);
  
  const rgb = hex.match(/\w\w/g).map(x => parseInt(x, 16) / 255);
  const e_rgb = e_hex.match(/\w\w/g).map(x => parseInt(x, 16) / 255);

  try {
    await fetch('/api/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        op: 'material',
        target: id,
        color: rgb,
        roughness: r_val,
        metalness: m_val,
        emissiveColor: e_rgb,
        emissiveIntensity: e_int,
      }),
    });
  } catch (e) {
    console.error('Material sync failed', e);
  }
}



['propColor', 'propRough', 'propMetal', 'propEmissive', 'propEmIntensity'].forEach(id => {
  document.getElementById(id)?.addEventListener('input', () => {
    syncMaterialToServer();
    const o = objects.get(selection[0]);
    if (o) {
      const hex = document.getElementById('propColor').value;
      const r_val = parseFloat(document.getElementById('propRough').value);
      const m_val = parseFloat(document.getElementById('propMetal').value);
      const e_hex = document.getElementById('propEmissive').value;
      const e_int = parseFloat(document.getElementById('propEmIntensity').value);
      const rgb = hex.match(/\w\w/g).map(x => parseInt(x, 16) / 255);
      const e_rgb = e_hex.match(/\w\w/g).map(x => parseInt(x, 16) / 255);
      if (o.extras && o.extras.kind) o.obj3d.material.color.set(hex); else o.obj3d.material.color.setRGB(rgb[0], rgb[1], rgb[2]);
      o.color = hex; if (o.extras) o.extras.color = hex;
      o.obj3d.material.roughness = r_val;
      o.obj3d.material.metalness = m_val;
      o.obj3d.material.emissive.setRGB(e_rgb[0], e_rgb[1], e_rgb[2]);
      o.obj3d.material.emissiveIntensity = e_int;
      render();
    }
  });
});



// ?scene=treasure-chest opens the hand-built scene web/scenes/treasure-chest.json (see forge3d.hand and sceneToJson)
try {
  const sceneName = new URLSearchParams(location.search).get('scene');
  if (sceneName && /^[\w-]+$/.test(sceneName)) {
    fetch(`scenes/${sceneName}.json`, { cache: 'no-cache' })
      .then(r => { if (!r.ok) throw new Error(`${r.status} ${r.statusText}`); return r.json(); })
      .then(d => loadSceneJson(d, sceneName.replace(/-/g, ' ')))
      .catch(e => toast(`Could not open the scene: ${e.message}`, true));
  }
} catch (e) { /* no query: nothing to open */ }

// ?sample=civic opens a ready-made model straight away (used for screenshots and links)
try {
  const sampleName = new URLSearchParams(location.search).get('sample');
  if (sampleName === 'civic') { const pe = document.getElementById('prompt'); if (pe) { pe.value = 'a civic'; generate('a civic'); } }
} catch (e) { /* no query: nothing to open */ }

// (see dismissEmpty) the first click, drag or scroll in the view, or the first key, puts the welcome away
(() => {
  const vp = document.getElementById('viewport');
  if (vp) {
    vp.addEventListener('pointerdown', dismissEmpty, true);
    vp.addEventListener('wheel', dismissEmpty, { capture: true, passive: true });
  }
  window.addEventListener('keydown', dismissEmpty, true);
})();

// The page loaded app.js whole: clear the retry counter that index.html uses when the first transfer is cut off.
try { sessionStorage.removeItem("forge3d-boot-retry"); } catch (e) { /* storage blocked: nothing to clear */ }
