import * as THREE from 'three';
import { pbr, swapEnv, loadGLTF, bakeGeometry } from './materials.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { panelTexture } from './world.js';
import { LOGV_PARS, LOGV, LOGF_PARS, LOGF, NOISE } from './shaders.js';

// Ship-local frame: +y up, -z forward, floor at y=0. Metres.
// Decks: each sits at its own x offset in ship space, far enough apart that they never see each other.
export const ISL = {
  bridge:   { x: 60,  code: 'D1', name: 'Bridge', fill: 0.35 },
  quarters: { x: 100, code: 'D2', name: "Captain's Quarters", fill: 0.45 },
  lounge:   { x: 130, code: 'D2', name: 'Observation Lounge', fill: 0.3 },
  hall:     { x: 200, code: 'D4', name: 'Main Concourse', fill: 2.2, ground: 0x6a7078 },
  eng:      { x: 0,   code: 'D6', name: 'Engineering', fill: 0.12 },
};
// decks that exist on the ship but are not open yet (shown on the lift panel)
export const SEALED = [
  { after: 'lounge', code: 'D3', name: 'Crew Habitat' },
  { after: 'hall', code: 'D5', name: 'Cargo & Hangar' },
  { after: 'eng', code: 'D7', name: 'Drive Section' },
];

const tv = new THREE.Vector3();

// A light that exists as data only. A small pool of real PointLights is moved
// each frame onto the virtual lights nearest the camera, so the shaders only
// ever evaluate a handful of lights (and the count never changes, so no recompiles).
class VLight {
  constructor(color, intensity, distance, decay = 2) {
    this.position = new THREE.Vector3(); this.color = new THREE.Color(color);
    this.intensity = intensity; this.distance = distance; this.decay = decay; this.userData = {}; this.w = 0;
  }
}
const POOL = 6, BEACON_POOL = 2;

// load a glTF and merge its meshes per material (one draw call per material); cached per model
const merged = new Map();
function mergedModel(name) {
  if (!merged.has(name)) merged.set(name, loadGLTF(name).then(gl => {
    gl.scene.updateMatrixWorld(true);
    const byMat = new Map();
    gl.scene.traverse(o => {
      if (!o.isMesh) return;
      const g = bakeGeometry(o);
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      if (!g.index) { const n = g.attributes.position.count, ix = new (n > 65535 ? Uint32Array : Uint16Array)(n); for (let i = 0; i < n; i++) ix[i] = i; g.setIndex(new THREE.BufferAttribute(ix, 1)); }
      const mat = o.material; mat.vertexColors = false;
      if (!mat.userData.safe) {   // keep highlights finite: mirror-smooth + very bright emissive can overflow the HDR buffer
        mat.userData.safe = true;
        if (mat.roughness !== undefined) mat.roughness = Math.max(0.08, mat.roughness);
        if (mat.emissiveIntensity > 4) mat.emissiveIntensity = 4;
      }
      if (!byMat.has(mat)) byMat.set(mat, []); byMat.get(mat).push(g);
    });
    const parts = [];
    for (const [mat, gs] of byMat) { const geo = gs.length > 1 ? mergeGeometries(gs) : gs[0]; geo.computeBoundingSphere(); geo.computeBoundingBox(); parts.push({ geo, mat }); }
    return parts;
  }));
  return merged.get(name);
}

// split a mesh into its connected pieces (triangles that share a vertex position)
function glassPieces(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo, P = g.attributes.position, nt = P.count / 3;
  const key = i => `${P.getX(i).toFixed(3)},${P.getY(i).toFixed(3)},${P.getZ(i).toFixed(3)}`;
  const par = [...Array(nt).keys()], find = a => { while (par[a] !== a) a = par[a] = par[par[a]]; return a; };
  const seen = new Map();
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const kk = key(t * 3 + k); if (seen.has(kk)) par[find(t)] = find(seen.get(kk)); else seen.set(kk, t); }
  const groups = new Map();
  for (let t = 0; t < nt; t++) { const r = find(t); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(t); }
  if (groups.size === 1) return [geo];
  return [...groups.values()].map(ts => {
    const out = new THREE.BufferGeometry(), names = Object.keys(g.attributes);
    for (const n of names) {
      const a = g.attributes[n], arr = new Float32Array(ts.length * 3 * a.itemSize);
      ts.forEach((t, j) => { for (let k = 0; k < 3; k++) for (let c = 0; c < a.itemSize; c++) arr[(j * 3 + k) * a.itemSize + c] = a.getComponent(t * 3 + k, c); });
      out.setAttribute(n, new THREE.BufferAttribute(arr, a.itemSize));
    }
    return out;
  });
}

function uvScaleBox(geo, w, h, d, tile = 2) {
  const uv = geo.attributes.uv;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) for (let i = 0; i < 4; i++) {
    const k = f * 4 + i;
    uv.setXY(k, uv.getX(k) * dims[f][0] / tile, uv.getY(k) * dims[f][1] / tile);
  }
  uv.needsUpdate = true;
  return geo;
}

export class Ship {
  constructor(scene, renderer) {
    this.root = new THREE.Group(); scene.add(this.root);
    this.interior = new THREE.Group(); this.root.add(this.interior);
    this.exterior = new THREE.Group(); this.root.add(this.exterior);
    this.interactables = [];
    this.lights = {}; this.vlights = []; this.windows = []; this.power = 'main'; this.powerT = 99;
    this.strips = [];
    this.doors = [];
    this.occluders = [];
    this.alarm = 0; this.time = 0;
    this._materials(renderer);
    this.kits = []; this.roomKits = {}; this.kitMats = [];
    this._interior(); this._buildPool(); this.loadNav(); this.setDeck('eng');
    this._exterior();
    swapEnv(renderer, 'aircraft_workshop_01_1k', this.envMap, [this.interior, this.exterior], env => { this.envMap = env; });
    this.interior.traverse(o => { if (o.isMesh && !o.userData.noShadow) { o.castShadow = true; o.receiveShadow = true; } });
  }

  _materials(renderer) {
    const pm = new THREE.PMREMGenerator(renderer);
    // a soft neutral room environment for interior reflections
    const envScene = new THREE.Scene();
    const box = new THREE.Mesh(new THREE.BoxGeometry(10, 5, 30), new THREE.MeshBasicMaterial({ color: 0x1b1f22, side: THREE.BackSide }));
    envScene.add(box);
    for (const [x, y, z, c, s] of [[0, 2.4, -10, 0xfff0dd, 4], [0, 2.4, 0, 0xffe2c0, 3], [0, 2.4, 10, 0x9fe0ff, 3], [-4.9, 1.5, -10, 0x3a5a66, 2]]) {
      const l = new THREE.Mesh(new THREE.BoxGeometry(s, 0.1, 0.6), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(3) }));
      l.position.set(x, y, z); envScene.add(l);
    }
    this.envMap = pm.fromScene(envScene, 0.04).texture;
    const env = this.envMap;
    this.M = {
      // windows only ever ADD faint reflections: space behind them stays black
      glass: new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.06, metalness: 0, transparent: true, blending: THREE.AdditiveBlending, envMap: env, envMapIntensity: 0.06, depthWrite: false }),
      stripWarm: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 2.2, 1.7) }),
      stripTeal: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.2, 2.0) }),
      stripRed: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 0.0, 0.0) }),
      ledG: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 3, 1) }),
      ledA: new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.5, 0.2) }),
      // marks where a window is visible, so the hull shell is not drawn there
      stencil: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp }),
      // dark hull structure behind every room: a seam in a model shows this, never space
      shell: new THREE.MeshStandardMaterial({ color: 0x0d0f11, roughness: 0.92, metalness: 0.2, side: THREE.BackSide, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc, stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp }),
    };
    this.M.stripWarm.userData.base = this.M.stripWarm.color.clone();
    this.M.stripTeal.userData.base = this.M.stripTeal.color.clone();
  }

  // ---------------------------------------------------------------- building helpers
  box(w, h, d, x, y, z, mat, parent = this.interior, opts = {}) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (opts.uv !== false) uvScaleBox(g, w, h, d, opts.tile || 2);
    const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); parent.add(m);
    if (opts.occ) this.occluders.push(m);
    return m;
  }
  cyl(rt, rb, h, x, y, z, mat, seg = 24, parent = this.interior) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat); m.position.set(x, y, z); parent.add(m); return m;
  }
  // wall along an axis with rectangular openings. axis 'x' => wall runs along x at fixed z; 'z' => runs along z at fixed x
  wall(axis, fixed, a0, a1, h, openings = [], mat, t = 0.14, y0 = 0) {
    openings = [...openings].sort((p, q) => p[0] - q[0]);
    let cur = a0;
    const seg = (s0, s1, yb, yt) => {
      if (s1 - s0 < 0.01 || yt - yb < 0.01) return;
      const len = s1 - s0, mid = (s0 + s1) / 2, hh = yt - yb, ym = y0 + (yb + yt) / 2;
      if (axis === 'x') this.box(len, hh, t, mid, ym, fixed, mat, this.interior, { occ: true });
      else this.box(t, hh, len, fixed, ym, mid, mat, this.interior, { occ: true });
    };
    for (const [o0, o1, oy0, oy1] of openings) {
      seg(cur, o0, 0, h);
      seg(o0, o1, 0, oy0);
      seg(o0, o1, oy1, h);
      cur = o1;
    }
    seg(cur, a1, 0, h);
  }
  slab(x0, x1, z0, z1, y, mat, holes = []) {
    // horizontal slab with rectangular holes (holes [x0,x1,z0,z1])
    const t = 0.14;
    if (!holes.length) { this.box(x1 - x0, t, z1 - z0, (x0 + x1) / 2, y, (z0 + z1) / 2, mat, this.interior, { occ: true }); return; }
    const [hx0, hx1, hz0, hz1] = holes[0];
    this.box(x1 - x0, t, hz0 - z0, (x0 + x1) / 2, y, (z0 + hz0) / 2, mat, this.interior, { occ: true });
    this.box(x1 - x0, t, z1 - hz1, (x0 + x1) / 2, y, (hz1 + z1) / 2, mat, this.interior, { occ: true });
    this.box(hx0 - x0, t, hz1 - hz0, (x0 + hx0) / 2, y, (hz0 + hz1) / 2, mat, this.interior, { occ: true });
    this.box(x1 - hx1, t, hz1 - hz0, (hx1 + x1) / 2, y, (hz0 + hz1) / 2, mat, this.interior, { occ: true });
  }
  strip(w, h, d, x, y, z, mat = this.M.stripWarm) { const m = this.box(w, h, d, x, y, z, mat, this.interior, { uv: false }); m.userData.noShadow = true; this.strips.push(m); return m; }
  light(room, color, intensity, dist, x, y, z) {
    intensity *= room === 'commons' ? 2.6 : room === 'bridge' ? 3.2 : 4.5;
    const l = this.vlight(color, intensity, dist * 1.4); l.position.set(x, y, z);
    l.userData.base = { color: new THREE.Color(color), intensity };
    this.lights[room].push(l); return l;
  }
  // place a scanned prop (Poly Haven, CC0); loads in the background, primitives stay out of the way meanwhile
  prop(name, x, y, z, ry = 0, scale = 1, parent = this._cur || this.interior) {
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; g.scale.setScalar(scale); parent.add(g);
    g.name = 'prop:' + name; (this.props || (this.props = [])).push(g);
    loadGLTF('p_' + name).then(gl => {
      const m = gl.scene.clone();
      m.traverse(o => {
        if (!o.isMesh) return;
        o.castShadow = o.receiveShadow = true;
        for (const mt of Array.isArray(o.material) ? o.material : [o.material]) { mt.envMap = this.envMap; mt.envMapIntensity = 0.7; if (mt.map) mt.map.anisotropy = 8; }
      });
      g.add(m);
    }).catch(e => console.warn(name, e));
    return g;
  }
  vlight(color, intensity, distance, decay = 2) { const l = new VLight(color, intensity, distance, decay); this.vlights.push(l); return l; }
  _buildPool() {
    this.pool = [];
    for (let i = 0; i < POOL; i++) { const l = new THREE.PointLight(0xffffff, 0, 1, 2); this.interior.add(l); this.pool.push(l); }
    this.beaconPool = [];
    // soft bounce light for the deck you are on (big rooms need more than six point lights can give)
    this.fill = new THREE.HemisphereLight(0xc4d4e2, 0x1c1f22, 0); this.interior.add(this.fill);
    for (let i = 0; i < BEACON_POOL; i++) { const l = new THREE.SpotLight(0xff2010, 0, 10, 0.5, 0.6, 1.5); this.interior.add(l, l.target); this.beaconPool.push(l); }
  }
  // assign the real lights to the virtual lights that matter most from where the camera is
  updatePool(camera, dt) {
    if (!this.pool) return;
    const cam = this.interior.worldToLocal(camera.getWorldPosition(tv));
    // only the deck the camera is on is drawn
    if (this.interior.visible) { const d = this.deckAt(cam.x); if (d !== this.active) this.setDeck(d); }
    const vs = this.vlights;
    for (const v of vs) { const d = v.position.distanceTo(cam); v.score = v.intensity > 0.001 ? d - v.distance * 0.35 : 1e9; }
    vs.sort((a, b) => a.score - b.score);
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i], on = i < POOL && v.score < 1e9;
      v.w = on ? Math.min(1, v.w + dt * 3) : 0;
    }
    for (let i = 0; i < POOL; i++) {
      const l = this.pool[i], v = vs[i];
      if (v && v.score < 1e9) { l.position.copy(v.position); l.color.copy(v.color); l.intensity = v.intensity * v.w; l.distance = v.distance; l.decay = v.decay; }
      else l.intensity = 0;
    }
    const bs = this.beacons.slice().sort((a, b) => a.b.position.distanceToSquared(cam) - b.b.position.distanceToSquared(cam));
    for (let i = 0; i < BEACON_POOL; i++) { const l = this.beaconPool[i], b = bs[i]; l.position.copy(b.b.position); l.target.position.copy(b.target); l.intensity = b.intensity; }
  }
  interact(id, x, y, z, w, h, d, opts = {}) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ visible: false }));
    m.position.set(x, y, z); m.userData.noShadow = true; m.userData.interact = id;
    (this._cur || this.interior).add(m);
    const it = { id, mesh: m, hold: opts.hold || 0, label: opts.label || id, pos: m.position };
    this.interactables.push(it);
    return it;
  }
  screen(w, h, x, y, z, ry = 0, rx = 0, res = [512, 320]) {
    const c = document.createElement('canvas'); c.width = res[0]; c.height = res[1];
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(1.25, 1.25, 1.25), toneMapped: true });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(x, y, z); m.rotation.order = 'YXZ'; m.rotation.y = ry; m.rotation.x = rx;
    m.userData.noShadow = true;
    (this._cur || this.interior).add(m);
    return { canvas: c, ctx: c.getContext('2d'), tex, mesh: m };
  }

  // ---------------------------------------------------------------- interior: professional modules (Sketchfab, CC BY)
  // Every room is a downloaded model. Meshes are merged per material at load time so a room costs a handful
  // of draw calls. Hand-made geometry is limited to screens, status lamps and invisible interaction volumes.
  kit(name, x, y, z, ry = 0, s = 1, opts = {}) {
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; g.scale.setScalar(s); g.name = 'kit:' + name; if (opts.nonav) g.userData.nonav = true;
    (opts.parent || this.interior).add(g); this.kits.push(g);
    if (opts.room) (this.roomKits[opts.room] ||= []).push(g);
    g.ready = mergedModel(name).then(parts => {
      for (const { geo, mat } of parts) {
        mat.envMap = this.envMap; mat.envMapIntensity = opts.env ?? 0.32; mat.userData.env0 = mat.envMapIntensity;
        if (!this.kitMats.includes(mat)) this.kitMats.push(mat);
        if (opts.double) mat.side = THREE.DoubleSide;
        if (mat.map) mat.map.anisotropy = 8;
        if (mat.emissive && !mat.userData.glow && (mat.emissive.r + mat.emissive.g + mat.emissive.b) > 0.01) { mat.userData.glow = mat.emissiveIntensity ?? 1; (this.glowMats ||= []).push(mat); }
        const m = new THREE.Mesh(geo, mat); m.castShadow = opts.cast !== false; m.receiveShadow = true;
        m.userData.kit = name; g.add(m);
      }
      opts.onLoad && opts.onLoad(g, parts);
      return g;
    }).catch(e => { console.warn(name, e); return g; });
    return g;
  }
  L(room, color, intensity, dist, x, y, z) {
    const l = this.vlight(color, intensity, dist); l.position.set(x, y, z);
    l.userData.base = { color: new THREE.Color(color), intensity };
    (this.lights[room] ||= []).push(l); return l;
  }
  lamp(x, y, z, r = 0.03) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 0.3, 0.3) }));
    m.position.set(x, y, z); m.userData.noShadow = true; (this._cur || this.interior).add(m); return m;
  }
  // a wall monitor: dark bezel + canvas screen, facing direction ry
  monitor(w, h, x, y, z, ry, res) {
    const s = this.screen(w, h, x, y, z, ry, 0, res);
    const b = new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, h + 0.08, 0.05), this.M.bezel);
    b.position.set(x, y, z); b.rotation.y = ry; b.translateZ(-0.03); (this._cur || this.interior).add(b);
    return s;
  }
  // a sliding panel inside a module: slides along the module's local x
  slider(obj, x, z, travel) { this.doors.push({ obj, x, z, travel, x0: obj.position.x, w: 1.4, open: 0 }); }

  // ---------------------------------------------------------------- decks
  // The ship is a set of decks ("islands"), each a group of downloaded rooms placed side by side in ship
  // space far enough apart that they never meet. Only the deck you are on is drawn. Lifts move you between
  // them. Every deck is wrapped in a dark hull shell so a seam in a model never shows space, and real
  // windows punch through that shell with a stencil, behind armoured shutters.
  island(id) {
    const def = ISL[id];
    const g = new THREE.Group(); g.name = 'deck:' + id; this.interior.add(g);
    this.decks[id] = { id, def, group: g, kits: [], windows: [], lights: [], hasSun: false };
    return g;
  }
  _interior() {
    const M = this.M, A = this.anchors = {};
    M.bezel = new THREE.MeshStandardMaterial({ color: 0x0c0e10, roughness: 0.35, metalness: 0.6 });
    const PI = Math.PI;
    this.decks = {};
    this.lifts = [];

    // =========================================================== ENGINEERING DECK (D6), at the ship origin
    const E = this.island('eng'); this._cur = E;
    // crew rest / locker module: its fore door is the deck's lift
    const crew = this.kit('m_module', -0.47, 0.2607, -2.07, 0, 1, { parent: E });
    this.kit('m_moddoor', 0, 0, 0, 0, 1, { parent: crew, double: true });
    this.lift('eng', new THREE.Vector3(0, 0, -5.0), PI, new THREE.Vector3(0, 1.2, -5.95), 1.6, 'Lift');
    this.extinguisher = new THREE.Group(); this.extinguisher.position.set(1.25, 0, -4.95); E.add(this.extinguisher);
    this.prop('extinguisher', 0, 0, 0, -PI / 2, 1.1, this.extinguisher);
    this.interact('extinguisher', 1.25, 0.5, -4.95, 0.6, 1.0, 0.6, { label: 'Take extinguisher' });
    this.L('eng', 0xffd9b0, 2.2, 6, 0, 2.35, -3.0);
    this.L('eng', 0xffb070, 0.9, 2.6, -1.5, 1.5, -2.3);
    // corridor with the junction box
    this.kit('m_corr', 0.125, 0.0723, 1.79, -PI / 2, 1, { parent: E });
    for (const z of [1.5, 5.5, 9.5, 13.2]) this.L('eng', 0xcfe2ff, 1.3, 4.5, 0, 2.75, z);
    this.junction = this.prop('powerbox', 0.856, 1.05, 13.5, -PI / 2, 1.0, E);
    this.firePos = new THREE.Vector3(0.72, 1.2, 13.5);
    this.interact('fire', 0.55, 1.2, 13.5, 0.8, 1.4, 1.2, { label: 'Fight the fire', hold: 4 });
    A.engEntryZ = 15.2; A.leaveEngZ = 11.8; A.engSpawn = new THREE.Vector3(0, 0, 16.2);
    // engineering hall, reactor at the aft end
    const ES = 0.0807;
    this.kit('m_eng', -0.05, 0, 15.80, 0, ES, { env: 0.16, parent: E });
    const edoor = this.kit('m_engdoor', -0.05, 0, 15.80, 0, ES, { double: true, env: 0.16, parent: E, nonav: true });
    this.slider(edoor, 0, 14.7, 28 * ES);
    this.reactorGlow = [];
    this.kit('m_reactor', 0, 0, 30.9, PI / 4, 0.62, { env: 0.6, parent: E, onLoad: (g, parts) => {
      for (const { mat } of parts) if (mat.emissive && (mat.emissive.r + mat.emissive.g + mat.emissive.b) > 0.01) { mat.userData.e0 = mat.emissiveIntensity || 1; this.reactorGlow.push(mat); }
    } });
    this.reactorLight = this.L('eng', 0x4fa8ff, 0, 9, 0, 1.9, 30.2);
    this.coreMat = { uniforms: { uTime: { value: 0 }, uPower: { value: 0 }, uTemp: { value: 0 } } };
    A.reactor = new THREE.Vector3(0, 2, 30.9);
    this.pumpParts = {};
    for (const [id, z] of [['A', 18.775], ['B', 23.8]]) {
      const g = new THREE.Group(); g.position.set(0.79, 0, z); E.add(g);
      const body = new THREE.Group(); g.add(body);
      this.kit('m_power', 0, 0, 0, -PI / 2, 0.0023, { parent: body, env: 0.3 });
      const lamp = this.lamp(0.565, 0.6, z - 0.8, 0.035);
      const fan = new THREE.Object3D(); g.add(fan);
      this.pumpParts[id] = { fan, lamp, body };
    }
    this.valveWheel = this.kit('m_valve', 1.35, 0, 20.55, 0, 1.0, { parent: E });
    this.interact('valveA', 1.3, 0.6, 20.55, 0.6, 1.2, 0.6, { label: 'Bleed pump A', hold: 3.5 });
    this.crank = this.kit('m_valve', 1.35, 0, 27.4, 1.2, 1.15, { parent: E });
    this.interact('crank', 1.3, 0.6, 27.4, 0.6, 1.2, 0.6, { label: 'Crank radiator wing', hold: 6 });
    this.breakers = {};
    for (const [b, z] of [['A', 18.9], ['B', 21.3]]) {
      this.kit('m_wallcon', -1.42, 1.3, z, PI / 2, 0.75, { parent: E });
      const handle = new THREE.Object3D(); handle.position.set(-1.25, 1.1, z); E.add(handle);
      const lamp = this.lamp(-1.24, 1.82, z, 0.04);
      this.breakers[b] = { handle, lamp };
      this.interact('breaker' + b, -1.2, 1.3, z, 0.5, 1.0, 1.4, { label: 'Breaker ' + b });
    }
    this.engLocalScreen = this.monitor(1.5, 0.86, -1.84, 1.75, 24.0, PI / 2, [768, 440]);
    this.interact('engLocal', -1.2, 1.5, 24.0, 0.8, 1.4, 1.6, { label: 'Reactor control panel' });
    A.engLocalEye = new THREE.Vector3(-0.6, 1.7, 24.0); A.engLocalYaw = PI / 2;
    this.kit('m_column', -1.338, 0, 27.0, 0, 0.6, { env: 0.3, parent: E });
    this.battLeds = [];
    for (let r = 0; r < 12; r++) for (let c = 0; c < 2; c++) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.025, 0.05), M.ledG); l.position.set(-0.975, 0.55 + r * 0.06, 26.62 + c * 0.07); l.userData.noShadow = true; E.add(l); this.battLeds.push(l); }
    this.L('eng', 0xcfe0f0, 1.4, 6, 0, 3.7, 17.0);
    this.L('eng', 0xcfe0f0, 1.2, 6, 0, 3.7, 22.0);
    this.L('eng', 0xffc890, 0.7, 3.5, 1.0, 1.5, 19.5);
    this.L('eng', 0xffb070, 0.8, 3, -1.0, 1.6, 24.0);
    this.beacons = [];
    for (const [x, y, z] of [[0, 2.76, -5.0], [0, 2.81, 2.0], [0, 4.4, 18.0], [0, 4.4, 28.0]]) this.beacon(E, x, y, z);
    this.shell('eng', -3.2, 3.2, -0.6, 5.6, -7.4, 34.2);

    // =========================================================== BRIDGE (D1): grand command deck, viewport forward
    const BX = ISL.bridge.x;
    const B = this.island('bridge'); this._cur = B;
    this.kit('r_bridge', BX - 0.53, 0, 0, 0, 1, { parent: B, env: 0.45, onLoad: (g, parts) => this._kitWindows('bridge', g, parts, new THREE.Vector3(0, 0, -1)) });
    // the starboard door at the end of the cross aisle is the lift
    this.lift('bridge', new THREE.Vector3(BX + 4.4, 0, -5.3), PI / 2, new THREE.Vector3(BX + 5.3, 1.2, -5.3), 1.6, 'Lift');
    // helm: centre chair at the forward stations
    A.helmEye = new THREE.Vector3(BX, 1.42, -15.05); A.helmStand = new THREE.Vector3(BX, 0, -13.6);
    A.bridgeSpawn = new THREE.Vector3(BX, 0, -9.0);
    this.helmScreens = [
      this.screen(0.52, 0.32, BX - 0.66, 1.06, -15.95, 0.3, -0.62, [512, 320]),
      this.screen(0.64, 0.36, BX, 1.06, -16.02, 0, -0.62, [640, 360]),
      this.screen(0.52, 0.32, BX + 0.66, 1.06, -15.95, -0.3, -0.62, [512, 320]),
    ];
    this.throttleLever = new THREE.Object3D(); B.add(this.throttleLever);
    this.interact('helm', BX, 0.9, -15.1, 1.6, 1.8, 1.4, { label: 'Take the helm' });
    this.engScreen = this.monitor(1.3, 0.74, BX + 4.95, 1.55, -9.6, -PI / 2, [768, 436]);
    this.interact('engBridge', BX + 4.5, 1.4, -9.6, 0.8, 1.2, 1.4, { label: 'Use engineering station' });
    A.engBridgeEye = new THREE.Vector3(BX + 3.7, 1.6, -9.6); A.engBridgeYaw = -PI / 2;
    this.commsScreen = this.monitor(1.1, 0.64, BX - 4.95, 1.55, -9.6, PI / 2, [512, 298]);
    this.interact('comms', BX - 4.5, 1.4, -9.6, 0.8, 1.2, 1.4, { label: 'Comms log' });
    A.commsView = { from: new THREE.Vector3(BX - 3.2, 1.6, -10.2), to: new THREE.Vector3(BX - 3.7, 1.6, -9.9), look: new THREE.Vector3(BX - 4.95, 1.55, -9.6) };
    this.holo = null;
    this.L('bridge', 0xe8eef4, 2.6, 9, BX, 3.0, -10.5);
    this.L('bridge', 0xe8eef4, 2.0, 8, BX, 3.0, -3.5);
    this.L('bridge', 0xdbe6ee, 1.8, 8, BX, 2.9, -16.5);
    this.L('bridge', 0x9fd6ff, 0.8, 3, BX, 1.3, -16.4);
    this.beacon(B, BX, 3.1, -6.0);
    this.shell('bridge', BX - 7.4, BX + 7.6, -1.6, 5.0, -21.4, 1.6);

    // =========================================================== CAPTAIN'S QUARTERS (D2)
    const QX = ISL.quarters.x;
    const Q = this.island('quarters'); this._cur = Q;
    this.kit('r_quarters', QX, 0, 0, 0, 1, { parent: Q, env: 0.35 });
    this.lift('quarters', new THREE.Vector3(QX + 3.3, 0, 1.6), PI / 2, new THREE.Vector3(QX + 3.95, 1.1, 1.6), 1.4, 'Door');
    A.wakeCam = new THREE.Vector3(QX + 0.2, 0.86, -2.2);
    A.wakeYaw = 2.3;
    A.wakeUp = { x: QX - 0.4, z: -0.7, yaw: PI / 2 + 0.3 };
    this.interact('bunk', QX - 0.5, 0.6, -2.2, 2.0, 0.8, 1.8, { label: 'Bunk' });
    this.termScreen = this.screen(0.36, 0.22, QX + 0.25, 1.06, -0.31, -PI / 2, 0, [480, 300]); this.termScreen.mesh.visible = false; // the desk's own monitors are the terminal
    this.interact('terminal', QX - 0.1, 1.1, -0.31, 0.8, 0.8, 1.4, { label: 'Read messages' });
    this.L('quarters', 0xffcf9a, 3.0, 6, QX - 3.2, 2.4, -1.2);
    this.L('quarters', 0xffe2c0, 2.4, 5, QX - 0.5, 2.5, -1.0);
    this.L('quarters', 0xffd8b0, 2.0, 5, QX + 2.2, 2.5, 1.6);
    this.L('quarters', 0x8fc8ff, 0.5, 3, QX + 0.4, 1.2, -0.3);
    this.shell('quarters', QX - 5.6, QX + 4.7, -0.6, 3.6, -4.1, 3.4);

    // =========================================================== OBSERVATION LOUNGE (D2): a wall of windows
    const LX = ISL.lounge.x;
    const Lg = this.island('lounge'); this._cur = Lg;
    this.kit('r_lounge', LX - 12, 0, 0, 0, 1, { parent: Lg, env: 0.5 });
    // window wall: the port side bays (model x≈8.5). One plane behind the bays, one over the curve into the ceiling
    {
      const x = LX - 12 + 8.42;
      const wall = new THREE.PlaneGeometry(11.6, 3.4); wall.rotateY(PI / 2); wall.translate(x, 1.7, -6.8);
      this.addWindow('lounge', wall, new THREE.Vector3(-1, 0, 0));
      const top = new THREE.PlaneGeometry(1.6, 11.6); top.rotateX(-PI / 2); top.translate(x + 0.8, 3.35, -6.8);
      this.addWindow('lounge', top, new THREE.Vector3(0, 1, 0));
    }
    A.loungeView = { from: new THREE.Vector3(LX - 12 + 13.5, 2.2, -11.5), to: new THREE.Vector3(LX - 12 + 13.0, 2.0, -9.5), look: new THREE.Vector3(LX - 12 + 8.6, 1.6, -5.5) };
    this.lift('lounge', new THREE.Vector3(LX - 12 + 13.2, 0, -2.4), PI / 2, new THREE.Vector3(LX - 12 + 14.1, 1.1, -2.4), 1.2, 'Door');
    this.L('lounge', 0xfff0dc, 1.6, 7, LX - 12 + 11.5, 2.9, -4.0);
    this.L('lounge', 0xfff0dc, 1.6, 7, LX - 12 + 11.5, 2.9, -9.5);
    this.L('lounge', 0x9fc8ff, 0.6, 4, LX - 12 + 9.4, 1.0, -6.8);
    this.shell('lounge', LX - 12 + 7.4, LX - 12 + 16.4, -0.6, 4.4, -14.2, 0.6);

    // =========================================================== MAIN CONCOURSE (D4): 80 m cargo hall
    const HX = ISL.hall.x;
    const H = this.island('hall'); this._cur = H;
    // model x runs aft along ship z; model z (-17.4 .. 0.2) runs across
    this.kit('r_hall', HX - 8.6, 0.1, 0, -PI / 2, 1, { parent: H, env: 0.4 });
    // end walls, cut from a length of the hall's own side wall
    // the hall runs x 192.7..208.5 (centre HC); its fore end is at z -25.5, and it is closed off aft at z 50
    const HC = HX + 0.6, FZ = -25.5, AZ = 50;
    // end walls, cut from a length of the hall's own side wall (its inner face is at local z -0.6)
    this.kit('r_hallcap', HC + 19.6, 0.1, FZ - 0.6, PI, 1, { parent: H, env: 0.4 });
    this.kit('r_hallcap', HC - 19.6, 0.1, AZ + 0.6, 0, 1, { parent: H, env: 0.4 });
    // lifts: main lift forward, engineering service lift aft
    this.kit('r_door', HC, 0.1, FZ + 0.25, -PI / 2, 2.5, { parent: H, env: 0.6 });
    this.sign(H, 'MAIN LIFT', HC, 3.25, FZ + 0.32, 0, 2.2);
    this.lift('hall', new THREE.Vector3(HC, 0, FZ + 2.2), PI, new THREE.Vector3(HC, 1.2, FZ + 0.6), 1.8, 'Main lift');
    // aft, the hall narrows behind a slanted bulkhead: the service lift sits in the port corner
    const AX = 196.6;
    this.kit('r_door', AX, 0.1, AZ - 0.25, PI / 2, 2.5, { parent: H, env: 0.6 });
    this.sign(H, 'SERVICE LIFT  ·  ENGINEERING', AX, 3.25, AZ - 0.32, PI, 3.6);
    this.lift('hallAft', new THREE.Vector3(AX, 0, AZ - 2.2), 0, new THREE.Vector3(AX, 1.2, AZ - 0.6), 1.8, 'Service lift');
    // sealed doors: the rest of the ship, for later
    const doors = [['MED BAY', -1, -9], ['HYDROPONICS', 1, -9], ['CREW MESS', -1, 12.5], ['ARMORY', 1, 12.5], ['HANGAR', 1, 3.8], ['CARGO 2', -1, 42]];
    for (const [name, side, z] of doors) {
      const x = side < 0 ? 192.55 : 208.65;
      this.kit('r_doorwall', x, 0.1, z, side < 0 ? PI / 2 : -PI / 2, 1, { parent: H, env: 0.5 });
      this.sign(H, name, x - side * 0.14, 2.75, z, side < 0 ? PI / 2 : -PI / 2, 1.6);
      this.interact('sealed:' + name, x - side * 0.4, 1.2, z, 0.5, 2.0, 1.6, { label: name + ' · sealed' });
    }
    for (let z = -20; z <= 46; z += 8) this.L('hall', 0xd8e6f2, 48, 26, HC, 4.6, z);
    { // the corridor model is open to the sky: a plated ceiling with cross-beams and light troughs closes it
      const CW = 26, CL = 77, cz = (FZ + AZ) / 2, CY = 5.92;
      const ceil = new THREE.Mesh(new THREE.PlaneGeometry(CW, CL), pbr('MetalPlates001', { repeat: [CW / 3, CL / 3], color: 0x8a9097, roughness: 0.85, envMap: this.envMap, envMapIntensity: 0.4 }));
      ceil.rotation.x = PI / 2; ceil.position.set(HC, CY, cz); ceil.receiveShadow = true; H.add(ceil);
      ceil.material.userData.env0 = 0.4; this.kitMats.push(ceil.material);
      const beamMat = pbr('PaintedMetal012', { repeat: [6, 0.2], color: 0x5b6168, roughness: 0.7, envMap: this.envMap, envMapIntensity: 0.4 });
      beamMat.userData.env0 = 0.4; this.kitMats.push(beamMat);
      const glow = new THREE.MeshStandardMaterial({ color: 0x0c0e10, emissive: 0xdfeaf5, emissiveIntensity: 2.4, roughness: 0.4 });
      glow.userData.glow = 2.4; glow.userData.emergOff = true; (this.glowMats ||= []).push(glow);
      const beamG = new THREE.BoxGeometry(CW - 1, 0.42, 0.55), trough = new THREE.BoxGeometry(0.5, 0.06, 5.2);
      for (let z = FZ + 1.5; z <= AZ - 1; z += 4) { const b = new THREE.Mesh(beamG, beamMat); b.position.set(HC, CY - 0.21, z); b.castShadow = false; H.add(b); }
      for (let z = -20; z <= 46; z += 8) for (const dx of [-3.2, 3.2]) { const t = new THREE.Mesh(trough, glow); t.position.set(HC + dx, CY - 0.05, z); H.add(t); }
    }
    for (let z = -16; z <= 46; z += 22) { this.L('hall', 0x6fd0ff, 4, 9, 193.8, 1.4, z); this.L('hall', 0xffb070, 3.5, 9, 207.4, 1.4, z + 11); }
    this.beacon(H, HC, 5.0, -10); this.beacon(H, HC, 5.0, 30);
    this.shell('hall', HX - 11.5, HX + 12.5, -0.8, 6.8, -28.5, 52.5);
    this._cur = null;
    A.hallEntry = new THREE.Vector3(HX + 0.6, 0, -22.0);
  }

  // ---------------------------------------------------------------- deck helpers
  beacon(parent, x, y, z) {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.12, 12), this.M.stripRed); b.position.set(x, y, z); b.userData.noShadow = true; parent.add(b);
    this.beacons.push({ b, target: new THREE.Vector3(x + 1, y - 0.5, z), intensity: 0, deck: parent.name.slice(5) });
  }
  sign(parent, text, x, y, z, ry, w) {
    const m = labelPlane(text, w, '#dfe9ef', 'rgba(8,12,16,0.82)', 1024, 96);
    m.position.set(x, y, z); m.rotation.y = ry; parent.add(m);
    m.material.color.setScalar(1.6); this.signs = this.signs || []; this.signs.push(m);
    return m;
  }
  // a lift / door that moves you to another deck
  lift(key, stand, yaw, at, w, label) {
    const it = this.interact('lift:' + key, at.x, at.y, at.z, w, 2.2, w, { label });
    this.lifts.push({ key, deck: this.deckAt(stand.x), stand, yaw, it });
  }
  // dark hull box around a deck, drawn wherever no window lets the view out
  shell(deck, x0, x1, y0, y1, z0, z1) {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0); g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const m = new THREE.Mesh(g, this.M.shell); m.renderOrder = 11; m.userData.noShadow = true; m.frustumCulled = false;
    this.decks[deck].group.add(m); this.decks[deck].shell = m;
    this.decks[deck].bounds = new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
  }
  // a window: geometry in ship space, outward normal. Glass + stencil (lets the view out through the shell) + shutter
  addWindow(deck, geo, out, opts = {}) {
    const D = this.decks[deck];
    geo.computeBoundingBox();
    const glass = new THREE.Mesh(geo, this.M.glass); glass.renderOrder = 12; glass.userData.noShadow = true;
    const sten = new THREE.Mesh(geo, this.M.stencil); sten.renderOrder = 10; sten.userData.noShadow = true;
    // the shutter sits just outside the glass and overlaps the frame a little, so no sliver of sky shows at an angle
    // flat panes get one solid plate a little larger than the opening (a clone of the glass would carry its triangle seams);
    // the frame hides the overlap from inside
    const bb = geo.boundingBox, c0 = bb.getCenter(new THREE.Vector3()), sz = bb.getSize(new THREE.Vector3()), mg = opts.margin ?? 0.25;
    let sg;
    const thin = sz.x < sz.y && sz.x < sz.z ? 'x' : sz.y < sz.z ? 'y' : 'z';   // the pane's own plane, whichever way it faces out
    if (thin === 'z') sg = new THREE.PlaneGeometry(sz.x + mg * 2, sz.y + mg * 2);
    else if (thin === 'x') { sg = new THREE.PlaneGeometry(sz.z + mg * 2, sz.y + mg * 2); sg.rotateY(Math.PI / 2); }
    else { sg = new THREE.PlaneGeometry(sz.x + mg * 2, sz.z + mg * 2); sg.rotateX(-Math.PI / 2); }
    sg.translate(c0.x + out.x * 0.08, c0.y + out.y * 0.08, c0.z + out.z * 0.08);
    { // plates are laid out in metres across the window, whatever the source UVs were
      const P = sg.attributes.position, uv = new Float32Array(P.count * 2), ax = thin === 'x', ay = thin === 'y';
      for (let i = 0; i < P.count; i++) { uv[i * 2] = ax ? P.getZ(i) : P.getX(i); uv[i * 2 + 1] = ay ? P.getZ(i) : P.getY(i); }
      sg.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); sg.computeBoundingBox();
    }
    const shutter = new THREE.Mesh(sg, this.shutterMat(sg)); shutter.renderOrder = 9; shutter.castShadow = true; shutter.receiveShadow = false; shutter.userData.noShadow = true;
    D.group.add(glass, sten, shutter);
    const w = { deck, glass, sten, shutter, open: 0, target: 0, out: out.clone(), center: geo.boundingBox.getCenter(new THREE.Vector3()) };
    D.windows.push(w); D.hasSun = true; this.windows.push(w);
    return w;
  }
  // windows that come with a model (material named WINDOW_GLASS by the packing step)
  _kitWindows(deck, g, parts, out) {
    g.updateMatrixWorld(true);
    const D = this.decks[deck];
    for (const m of [...g.children]) {
      if (m.material?.name !== 'WINDOW_GLASS') continue;
      const geo = m.geometry.clone().applyMatrix4(new THREE.Matrix4().copy(D.group.matrixWorld).invert().multiply(m.matrixWorld));
      g.remove(m);
      for (const piece of glassPieces(geo)) this.addWindow(deck, piece, out);   // model glass can be in several panes: a shutter for each
    }
  }
  // armoured shutter: heavy plates that roll up out of the frame as `open` goes 0 → 1
  shutterMat(geo) {
    const bb = geo.boundingBox || (geo.computeBoundingBox(), geo.boundingBox);
    const vertical = (bb.max.y - bb.min.y) > 0.3;
    const mat = pbr('MetalPlates004', { color: 0x6d7378, repeat: 0.55, roughness: 0.7, metalness: 0.75, envMap: this.envMap, envMapIntensity: 0.5 });
    mat.side = THREE.DoubleSide;
    const u = { uOpen: { value: 0 }, uY0: { value: vertical ? bb.min.y : bb.min.x }, uY1: { value: vertical ? bb.max.y : bb.max.x }, uAxis: { value: vertical ? 1 : 0 } };
    mat.userData.u = u;
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, u);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSP = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSP; uniform float uOpen, uY0, uY1, uAxis;')
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          float sy = mix(vSP.x, vSP.y, uAxis);
          float edge = mix(uY0, uY1 + 0.02, uOpen);
          if (sy < edge) discard;`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          float lip = smoothstep(0.06, 0.0, sy - edge) * step(0.001, uOpen) * step(uOpen, 0.999);
          totalEmissiveRadiance += vec3(1.6, 0.9, 0.3) * lip;
          float seam = smoothstep(0.012, 0.0, abs(fract((sy - edge) / 0.42) - 0.5) - 0.48);
          diffuseColor.rgb *= 1.0 - 0.55 * seam;`);
    };
    mat.customProgramCacheKey = () => 'shutter';
    return mat;
  }
  setShutters(deckOrAll, open, instant = false) {
    for (const w of this.windows) if (deckOrAll === 'all' || w.deck === deckOrAll) { w.target = open ? 1 : 0; if (instant) w.open = w.target; }
  }
  // which deck a ship-space x belongs to
  deckAt(x) { let best = 'eng', bd = 1e9; for (const id in ISL) { const d = Math.abs(x - ISL[id].x); if (d < bd) { bd = d; best = id; } } return best; }
  setDeck(id) {
    this.active = id;
    for (const k in this.decks) this.decks[k].group.visible = k === id;
    this.visChanged = true;
  }
  // nav grid: baked floor heights (see tools); null = cannot stand
  floorAt(x, z) {
    const n = this.nav && this.nav[this.deckAt(x)]; if (!n) return 0;
    const i = Math.floor((x - n.x0) / n.res), j = Math.floor((z - n.z0) / n.res);
    if (i < 0 || j < 0 || i >= n.nx || j >= n.nz) return null;
    const h = n.h[j * n.nx + i]; return h === -32768 ? null : h / 1000;
  }
  canStand(x, z, y) {
    if (!this.nav) return true;
    const h = this.floorAt(x, z); if (h === null) return false;
    return y == null || Math.abs(h - y) < 0.36;
  }
  async loadNav() {
    try {
      const mod = await import('../assets/bin/nav.js');
      const bin = Uint8Array.from(atob(mod.default), c => c.charCodeAt(0));
      const dv = new DataView(bin.buffer); let o = 0; const nav = {};
      const count = dv.getUint8(o); o += 1;
      for (let k = 0; k < count; k++) {
        const len = dv.getUint8(o); o += 1; const id = new TextDecoder().decode(bin.slice(o, o + len)); o += len;
        const x0 = dv.getFloat32(o, true), z0 = dv.getFloat32(o + 4, true), res = dv.getFloat32(o + 8, true), nx = dv.getUint32(o + 12, true), nz = dv.getUint32(o + 16, true); o += 20;
        const h = new Int16Array(bin.buffer.slice(o, o + nx * nz * 2)); o += nx * nz * 2;
        nav[id] = { x0, z0, res, nx, nz, h };
      }
      this.nav = nav;
    } catch (e) { console.warn('nav', e); }
  }

  // ---------------------------------------------------------------- exterior (for cinematics)
  _exterior() {
    const E = this.exterior;
    // the Wren from outside: a 300 m deep-space hull ("D.S.S. Harbinger" by comrade1280, CC BY), nose to -z
    const HZ = 19.2;   // model x → ship -z, centred on the ship origin
    const hull = new THREE.Group(); hull.rotation.y = Math.PI / 2; hull.position.set(0, 0, HZ); E.add(hull);
    this.hullModel = hull;
    mergedModel('x_hull').then(parts => {
      for (const { geo, mat } of parts) {
        mat.envMap = this.envMap; mat.envMapIntensity = 0.5;
        if (mat.metalness > 0.7) mat.metalness = 0.6;   // the source is spec-gloss: full metal reads as black plating in starlight
        if (mat.map) mat.map.anisotropy = 8;
        if (mat.name === 'nameDecal') continue;
        if (mat.name === 'windows') { mat.emissive = new THREE.Color(1.0, 0.82, 0.58); mat.emissiveIntensity = 1.6; }
        const lamp = { whiteLight: [3, 3, 3], redLight: [4, 0.1, 0.05], greenLight: [0.1, 4, 0.6] }[mat.name];
        if (lamp) { mat.emissive = new THREE.Color(...lamp); mat.emissiveIntensity = 1; }
        if (mat.name === 'MainEngineGlow') { mat.emissive = new THREE.Color(1, 1, 1); this.engineGlow = mat; }
        if (mat.name === 'RevEngineGlow') continue;
        const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; hull.add(m);
      }
    }).catch(e => console.warn('hull', e));
    // radiators are folded into the hull on this ship: kept as data only
    this.radWings = [];
    this.radMat = new THREE.MeshStandardMaterial({ emissiveIntensity: 0 });
    // main engines: five nozzles across the stern
    const plumeMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uThr: { value: 0 } },
      vertexShader: LOGV_PARS + `varying vec2 vUv; varying vec3 vP; void main(){ vUv=uv; vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); ${LOGV} }`,
      fragmentShader: LOGF_PARS + NOISE + `uniform float uTime; uniform float uThr; varying vec2 vUv; varying vec3 vP;
        void main(){ ${LOGF} float t=1.0-vUv.y; float n=fbm3(vec3(vP.x*0.4,vP.y*0.08-uTime*6.0,vP.z*0.4));
          float shock=0.5+0.5*sin(t*40.0-uTime*30.0); float core=pow(1.0-t,2.0);
          vec3 c=mix(vec3(0.6,0.75,2.4),vec3(1.8,1.0,2.2),shock*0.3)*(core*1.6+n*0.3)*uThr;
          c*=smoothstep(1.0,0.0,t)*smoothstep(0.0,0.05,t);
          gl_FragColor=vec4(c,1.0); }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    });
    this.plumeMat = plumeMat; this.plumes = [];
    const plumeGeo = new THREE.CylinderGeometry(4.2, 1.5, 60, 32, 20, true);
    for (const [mx, my, mz] of [[-127.4, 9.8, 0.75], [-122.1, 11.4, -21.7], [-117.9, 13.5, -45.4], [-122.1, 8.2, 23.15], [-117.9, 7.0, 46.9]]) {
      const pl = new THREE.Mesh(plumeGeo, plumeMat); pl.rotation.x = Math.PI / 2; pl.frustumCulled = false;
      pl.userData.z0 = -mx + HZ + 1; pl.position.set(mz, my, pl.userData.z0); E.add(pl); this.plumes.push(pl);
    }
    this.plume = this.plumes[0];
    this.engineLight = new THREE.PointLight(0x8fb0ff, 0, 600, 2); this.engineLight.position.set(0, 10, 170); E.add(this.engineLight);
    this.throat = { material: { color: new THREE.Color() } };
    // RCS quads
    this.rcs = [];
    for (const [x, y, z] of [[-60, 30, -110], [60, 30, -110], [-60, -30, -110], [60, -30, -110], [-66, 30, 90], [66, 30, 90], [-66, -30, 90], [66, -30, 90]]) {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(5, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })); puff.position.set(x, y, z); E.add(puff);
      this.rcs.push({ puff, life: 0, dir: new THREE.Vector3(Math.sign(x), Math.sign(y), 0) });
    }
    // nav lights
    this.extLights = [];
    const nl = (c, x, y, z, mode) => { const m = new THREE.Mesh(new THREE.SphereGeometry(1.0, 10, 8), new THREE.MeshBasicMaterial({ color: c.clone() })); m.position.set(x, y, z); E.add(m); this.extLights.push({ m, c, mode }); };
    nl(new THREE.Color(9, 0.4, 0.3), -31.6, 7.5, -60, 0); nl(new THREE.Color(0.3, 9, 1), 31.5, 7.5, -60, 0);   // on the hull's flanks
    nl(new THREE.Color(12, 12, 12), 0, 27.2, -20, 1); nl(new THREE.Color(12, 12, 12), 0, -33.2, -40, 1);
    E.traverse(o => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
    E.visible = false;
  }

  puffRCS(idx) { const r = this.rcs[idx % this.rcs.length]; r.life = 1; }

  // ---------------------------------------------------------------- per frame
  update(dt, sys, player) {
    this.time += dt;
    const t = this.time;
    // doors slide when player near
    for (const d of this.doors) {
      const near = player && Math.abs(player.pos.z - d.z) < 2.4 && Math.abs(player.pos.x - d.x) < 1.8;
      const prev = d.open;
      d.open += ((near ? 1 : 0) - d.open) * Math.min(1, dt * 5);
      d.obj.position.x = d.x0 + d.open * d.travel;
      if (this.onDoor && !this._doorHush && ((prev < 0.05 && d.open >= 0.05) || (prev > 0.95 && d.open <= 0.95))) { this.onDoor(d); this._doorHush = true; setTimeout(() => this._doorHush = false, 300); }
    }
    // window shutters
    for (const w of this.windows) {
      w.sten.visible = w.open > 0.002;   // a shut window doesn't cut the hull shell: no sliver of sky can get past its edges
      if (w.open === w.target) continue;
      const sp = w.speed || 0.1;
      w.open = w.target > w.open ? Math.min(w.target, w.open + dt * sp) : Math.max(w.target, w.open - dt * sp * 2);
      const e = w.open * w.open * (3 - 2 * w.open);
      w.shutter.material.userData.u.uOpen.value = e;
      w.shutter.visible = w.open < 0.999;
      this.visChanged = true;
    }
    // reactor
    const p = sys.reactorMW / 110;
    this.coreMat.uniforms.uTime.value = t;
    this.coreMat.uniforms.uPower.value += (Math.min(1.3, p) - this.coreMat.uniforms.uPower.value) * Math.min(1, dt * 2);
    this.coreMat.uniforms.uTemp.value = Math.max(0, (sys.coreK - 700) / 500);
    this.reactorLight.intensity = 0.3 + p * 14;
    for (const m of this.reactorGlow) m.emissiveIntensity = m.userData.e0 * (0.15 + Math.min(1.3, p) * 2.2);
    const hot = Math.max(0, (sys.coreK - 1000) / 300);
    this.reactorLight.color.setRGB(0.3 + hot * 0.9, 0.65 - hot * 0.2, 1.0 - hot * 0.7);
    // pumps
    for (const id of ['A', 'B']) {
      const pump = sys['pump' + id], parts = this.pumpParts[id];
      if (pump.run) parts.fan.rotation.y += dt * 30;
      parts.lamp.material.color.setRGB(...(pump.run ? (pump.cavitating ? [4, 1.4, 0] : [0.2, 3, 0.8]) : pump.on ? [3, 0.2, 0.1] : [0.15, 0.15, 0.15]));
      if (pump.cavitating && pump.run) parts.body.position.x = (Math.random() - 0.5) * 0.015; else parts.body.position.x = 0;
    }
    // breakers
    for (const b of ['A', 'B']) {
      const bus = sys.buses[b], br = this.breakers[b];
      const target = bus.closed ? 0.6 : -0.6;
      br.handle.rotation.z += (target - br.handle.rotation.z) * Math.min(1, dt * 12);
      br.lamp.material.color.setRGB(...(bus.tripped ? ((t % 0.8) < 0.4 ? [5, 0.4, 0.2] : [0.3, 0, 0]) : bus.closed ? [0.3, 4, 1] : [0.3, 0.3, 0.3]));
    }
    // battery leds
    const lit = Math.round(sys.battery * this.battLeds.length);
    this.battLeds.forEach((l, i) => l.visible = i < lit);
    // radiator wings (exterior)
    const dep = sys.radiators.deploy;
    for (const w of this.radWings) { w.scale.x = 0.06 + 0.94 * dep; w.rotation.z = w.userData.side * (w.position.y > 2 ? 1 : -1) * 0.08 * dep; }
    this.radMat.emissiveIntensity = Math.max(0, (sys.loopK - 450) / 300) * 2.5;
    // engine
    const thr = sys.throttleAct;
    this.plumeMat.uniforms.uTime.value = t;
    this.plumeMat.uniforms.uThr.value = thr;
    for (const pl of this.plumes) {
      pl.visible = thr > 0.01;
      pl.scale.set(0.8 + thr * 0.5, 0.5 + thr * 1.4, 0.8 + thr * 0.5);
      pl.position.z = pl.userData.z0 + 30 * (0.5 + thr * 1.4);
    }
    this.engineLight.intensity = thr * 60000;
    if (this.engineGlow) { this.engineGlow.emissive.setRGB(0.3 + thr * 1.2, 0.45 + thr * 1.6, 0.9 + thr * 3); this.engineGlow.emissiveIntensity = 1 + thr * 2; this.engineGlow.color.setRGB(0.2, 0.25, 0.4); }
    // RCS puffs
    for (const r of this.rcs) {
      if (r.life > 0) { r.life -= dt * 2.2; r.puff.material.opacity = Math.max(0, r.life) * 0.5; r.puff.scale.setScalar(0.5 + (1 - r.life) * 3); }
      else r.puff.material.opacity = 0;
    }
    for (const l of this.extLights) { const on = l.mode === 0 ? 1 : ((t % 1.7) < 0.07 ? 1 : 0.0); l.m.material.color.copy(l.c).multiplyScalar(on || 0.02); }
    // lighting & alarm
    this._lighting(dt, sys);
  }

  // 'emergency': the ship is on its last reserves, nearly dark; 'main': the reactor is up and the lights come on deck by deck
  setPower(mode) {
    if (mode === this.power) return;
    this.power = mode;
    if (mode === 'main') { this.powerT = 0; for (const v of this.vlights) v.userData.delay = 0.2 + Math.random() * 2.4; }
  }
  deckOpen(id = this.active) { let o = 0; for (const w of this.decks[id]?.windows || []) o = Math.max(o, w.open); return o; }
  _lighting(dt, sys) {
    const t = this.time;
    this.powerT += dt;
    const emerg = this.power === 'emergency';
    const powered = (sys.genMW > 0.5 || sys.shore || sys.battery > 0.02);
    const brown = sys.brownout;
    const level = this.alarm;
    let k = powered ? 1 : 0.04;
    if (brown) k *= 0.55 + 0.45 * (Math.sin(t * 23) > 0.6 ? 0.4 : 1);
    if (this.flicker > 0) { this.flicker -= dt; k *= Math.random() < 0.5 ? 0.15 : 1; }
    const ramp = this.powerT < 4;
    const redC = this._red || (this._red = new THREE.Color(1, 0.25, 0.2)), amber = this._amb || (this._amb = new THREE.Color(1, 0.36, 0.16));
    for (const room in this.lights) for (const l of this.lights[room]) {
      if (l === this.reactorLight) continue;
      const base = l.userData.base;
      let lk = k;
      if (emerg) lk *= 0.075;
      else if (ramp) { const on = Math.max(0, Math.min(1, (this.powerT - (l.userData.delay || 0)) * 3)); lk *= on * (on > 0 && on < 1 && Math.random() < 0.45 ? 0.15 : 1); }
      l.intensity = base.intensity * lk * (level > 1 ? 0.45 : 1);
      l.color.copy(base.color);
      if (emerg) l.color.lerp(amber, 0.8);
      if (level > 1) l.color.lerp(redC, 0.55);
    }
    const gk = emerg ? 0.05 : ramp ? Math.min(1, this.powerT / 2.5) : 1;
    for (const m of this.glowMats || []) if (!this.reactorGlow.includes(m)) m.emissiveIntensity = m.userData.glow * gk * k * (emerg && m.userData.emergOff ? 0 : 1);
    // reflections of a lit room would give the dark ship away
    const ek = (emerg ? 0.12 : 0.12 + 0.88 * gk) * Math.max(0.15, k);
    if (ek !== this._ek) { this._ek = ek; for (const m of this.kitMats) m.envMapIntensity = m.userData.env0 * ek; }
    for (const m of this.signs || []) m.material.color.setScalar(emerg ? 0.35 : 1.6 * gk);
    if (this.fill) {
      this.fill.intensity = (ISL[this.active]?.fill || 0.1) * k * (emerg ? 0.12 : gk);
      this.fill.color.set(0xc4d4e2); if (emerg) this.fill.color.lerp(amber, 0.7);
      this.fill.groundColor.set(ISL[this.active]?.ground ?? 0x1c1f22);
    }
    const sw = this.M.stripWarm, st = this.M.stripTeal;
    sw.color.copy(sw.userData.base).multiplyScalar(k * gk);
    st.color.copy(st.userData.base).multiplyScalar(k * gk);
    if (level > 1) { sw.color.lerp(new THREE.Color(2.5, 0.2, 0.1), 0.7); }
    // beacons
    const red = level > 0;
    this.M.stripRed.color.setRGB(red ? 4 + 2 * Math.sin(t * 8) : 0.15, 0.02, 0.0);
    for (const b of this.beacons) {
      b.intensity = level > 1 ? 18 : level > 0 ? 4 : 0;
      const a = t * 6 + b.b.position.z;
      b.target.set(b.b.position.x + Math.cos(a) * 2, b.b.position.y - 0.6, b.b.position.z + Math.sin(a) * 2);
    }
  }

  setInteriorVisible(v) { this.interior.visible = v; }
  setExteriorVisible(v) { this.exterior.visible = v; }
}

// ---------------------------------------------------------------- utilities
function radiatorTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 64; const g = c.getContext('2d');
  g.fillStyle = '#5a5552'; g.fillRect(0, 0, 512, 64);
  for (let x = 0; x < 512; x += 16) { g.fillStyle = '#b9b2ac'; g.fillRect(x, 0, 6, 64); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
export function labelPlane(text, w = 0.5, color = '#e8e4dc', bg = 'rgba(20,22,24,0.85)', cw = 256, ch = 64) {
  const c = document.createElement('canvas'); c.width = cw; c.height = ch; const g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, cw, ch);
  g.fillStyle = color; g.font = `600 ${ch * 0.5}px "IBM Plex Mono", monospace`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, cw / 2, ch / 2 + 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * ch / cw), new THREE.MeshBasicMaterial({ map: t, transparent: true }));
  m.userData.noShadow = true;
  return m;
}
