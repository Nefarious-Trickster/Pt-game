import * as THREE from 'three';
import { pbr, swapEnv, loadGLTF, bakeGeometry } from './materials.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { panelTexture } from './world.js';
import { LOGV_PARS, LOGV, LOGF_PARS, LOGF, NOISE } from './shaders.js';

// Ship-local frame: +y up, -z forward, floor at y=0. Metres.
export const WALK = [
  // [x0, x1, z0, z1] walkable rectangles (already inset for body radius)
  [-0.95, 0.95, -11.35, -7.0],   // bridge walkway
  [-1.25, 1.25, -7.4, -6.85],    // bridge aft bay
  [-0.35, 0.4, -7.0, -5.2],      // bulkhead doors
  [-1.25, 1.25, -5.3, -4.75],    // crew fore bay
  [-0.95, 0.95, -5.0, -0.5],     // crew walkway
  [-0.5, 0.65, -0.8, 0.4],       // crew aft opening
  [-0.6, 0.6, 0.0, 14.4],        // corridor
  [-0.55, 0.55, 14.2, 15.3],     // engineering door
  [-1.3, 1.3, 15.0, 29.2],       // engineering hall
];
// obstacles: boxes [x0,x1,z0,z1] or circles {c:[x,z], r}
export const OBST = [
  [-1.0, 1.0, -11.6, -9.65],     // helm console + seat
  [0.3, 1.7, 17.65, 19.9],       // pump A
  [0.3, 1.7, 22.7, 24.9],        // pump B
  { c: [1.35, 20.55], r: 0.35 },  // bleed valve
  { c: [1.35, 27.4], r: 0.35 },  // radiator drive
  [-1.6, -1.15, 18.1, 22.1],     // breaker panels
  [-1.7, -0.75, 26.3, 27.7],     // battery bank
  { c: [0, 30.9], r: 1.3 },      // reactor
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
    this.lights = { bridge: [], commons: [], eng: [], corridor: [] }; this.vlights = [];
    this.strips = [];
    this.doors = [];
    this.occluders = [];
    this.alarm = 0; this.time = 0;
    this._materials(renderer);
    this.kits = []; this.roomKits = {};
    this._interior(); this._buildPool();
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
  prop(name, x, y, z, ry = 0, scale = 1, parent = this.interior) {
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
    for (let i = 0; i < BEACON_POOL; i++) { const l = new THREE.SpotLight(0xff2010, 0, 10, 0.5, 0.6, 1.5); this.interior.add(l, l.target); this.beaconPool.push(l); }
  }
  // assign the real lights to the virtual lights that matter most from where the camera is
  updatePool(camera, dt) {
    if (!this.pool) return;
    const cam = this.interior.worldToLocal(camera.getWorldPosition(tv));
    // rooms out of sight are not drawn: doors only open within 2.4 m, so the bridge is hidden aft of
    // the crew module and engineering is hidden until you reach its door
    const vb = cam.z < -3.3, ve = cam.z > 12.0;
    if (vb !== this._vb || ve !== this._ve) {
      this._vb = vb; this._ve = ve; this.visChanged = true;
      for (const k of this.roomKits.bridge || []) k.visible = vb;
      for (const k of this.roomKits.eng || []) k.visible = ve;
    }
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
    this.interior.add(m);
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
    this.interior.add(m);
    return { canvas: c, ctx: c.getContext('2d'), tex, mesh: m };
  }

  // ---------------------------------------------------------------- interior: professional modules (Sketchfab, CC BY)
  // Every room is a downloaded model. Meshes are merged per material at load time so a room costs a handful
  // of draw calls. Hand-made geometry is limited to screens, status lamps and invisible interaction volumes.
  kit(name, x, y, z, ry = 0, s = 1, opts = {}) {
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; g.scale.setScalar(s); g.name = 'kit:' + name;
    (opts.parent || this.interior).add(g); this.kits.push(g);
    if (opts.room) (this.roomKits[opts.room] ||= []).push(g);
    g.ready = mergedModel(name).then(parts => {
      for (const { geo, mat } of parts) {
        mat.envMap = this.envMap; mat.envMapIntensity = opts.env ?? 0.32;
        if (opts.double) mat.side = THREE.DoubleSide;
        if (mat.map) mat.map.anisotropy = 8;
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
    this.lights[room].push(l); return l;
  }
  lamp(x, y, z, r = 0.03) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 0.3, 0.3) }));
    m.position.set(x, y, z); m.userData.noShadow = true; this.interior.add(m); return m;
  }
  // a wall monitor: dark bezel + canvas screen, facing direction ry
  monitor(w, h, x, y, z, ry, res) {
    const s = this.screen(w, h, x, y, z, ry, 0, res);
    const b = new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, h + 0.08, 0.05), this.M.bezel);
    b.position.set(x, y, z); b.rotation.y = ry; b.translateZ(-0.03); this.interior.add(b);
    return s;
  }
  // a sliding panel inside a module: slides along the module's local x
  slider(obj, x, z, travel) { this.doors.push({ obj, x, z, travel, x0: obj.position.x, w: 1.4, open: 0 }); }

  _interior() {
    const M = this.M, A = this.anchors = {};
    M.bezel = new THREE.MeshStandardMaterial({ color: 0x0c0e10, roughness: 0.35, metalness: 0.6 });
    const PI = Math.PI;

    // ---- BRIDGE: hall module turned to face forward; its open end is the viewport (z -12 .. -6.08)
    const bridge = this.kit('m_module', 0.47, 0.2607, -10.09, PI, 1, { room: 'bridge' });
    const bdoor = this.kit('m_moddoor', 0, 0, 0, 0, 1, { parent: bridge, double: true });
    this.slider(bdoor, 0, -6.1, 1.35);
    // viewport glass (faint reflections only; space stays black)
    { const m = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 2.6), M.glass); m.position.set(0, 1.35, -11.96); m.userData.noShadow = true; m.renderOrder = 5; this.interior.add(m); }
    // helm: cockpit console + seat, pilot faces -z
    this.kit('m_helm', 0.18, -0.36, -10.51, PI, 1, { env: 0.5, room: 'bridge' });
    A.helmEye = new THREE.Vector3(0, 1.3, -10.1); A.helmStand = new THREE.Vector3(0, 0, -9.2);
    A.bridgeSpawn = new THREE.Vector3(0, 0, -9.2);
    this.helmScreens = [
      this.screen(0.5, 0.3, -0.62, 1.0, -11.12, 0.35, -0.5, [512, 320]),
      this.screen(0.62, 0.34, 0, 1.0, -11.2, 0, -0.5, [640, 360]),
      this.screen(0.5, 0.3, 0.62, 1.0, -11.12, -0.35, -0.5, [512, 320]),
    ];
    this.throttleLever = new THREE.Object3D(); this.interior.add(this.throttleLever);
    this.interact('helm', 0, 0.9, -10.3, 1.6, 1.8, 1.4, { label: 'Take the helm' });
    // side stations: engineering (starboard) and comms (port) monitors on the hull wall
    this.engScreen = this.monitor(1.3, 0.74, 1.87, 1.5, -9.3, -PI / 2, [768, 436]);
    this.interact('engBridge', 1.6, 1.4, -9.3, 0.6, 1.2, 1.4, { label: 'Use engineering station' });
    A.engBridgeEye = new THREE.Vector3(0.75, 1.55, -9.3); A.engBridgeYaw = -PI / 2;
    this.commsScreen = this.monitor(1.1, 0.64, -1.88, 1.5, -9.3, PI / 2, [512, 298]);
    this.interact('comms', -1.6, 1.4, -9.3, 0.6, 1.2, 1.4, { label: 'Comms log' });
    this.holo = null;
    this.L('bridge', 0xdfe8f0, 3.2, 7, 0, 2.35, -9.2);
    this.L('bridge', 0x7fd8ff, 0.8, 2.5, 0, 1.25, -11.2);
    this.L('bridge', 0xffd6a8, 0.9, 3.5, 1.7, 1.6, -7.2);

    // ---- CREW QUARTERS: second hall module, door end forward (z -6.08 .. -0.16)
    const crew = this.kit('m_module', -0.47, 0.2607, -2.07, 0);
    const cdoor = this.kit('m_moddoor', 0, 0, 0, 0, 1, { parent: crew, double: true });
    this.slider(cdoor, 0, -6.06, 1.35);
    // bunk: the port bench bay
    A.wakeCam = new THREE.Vector3(-1.55, 0.72, -2.3);
    this.interact('bunk', -1.6, 0.7, -2.3, 0.8, 0.8, 2.0, { label: 'Bunk' });
    this.termScreen = this.monitor(0.9, 0.56, 1.93, 1.45, -2.3, -PI / 2, [480, 300]);
    this.interact('terminal', 1.6, 1.4, -2.3, 0.9, 1.2, 1.2, { label: 'Read messages' });
    this.extinguisher = new THREE.Group(); this.extinguisher.position.set(1.25, 0, -4.95); this.interior.add(this.extinguisher);
    this.prop('extinguisher', 0, 0, 0, -PI / 2, 1.1, this.extinguisher);
    this.interact('extinguisher', 1.25, 0.5, -4.95, 0.6, 1.0, 0.6, { label: 'Take extinguisher' });
    this.L('commons', 0xffd9b0, 2.2, 6, 0, 2.35, -3.0);
    this.L('commons', 0xffb070, 0.9, 2.6, -1.5, 1.5, -2.3);

    // ---- CORRIDOR: long service spine with windows (z -0.16 .. 14.65)
    this.kit('m_corr', 0.125, 0.0723, 1.79, -PI / 2);
    for (const z of [1.5, 5.5, 9.5, 13.2]) this.L('corridor', 0xcfe2ff, 1.3, 4.5, 0, 2.75, z);
    this.junction = this.prop('powerbox', 0.856, 1.05, 13.5, -PI / 2, 1.0);
    this.firePos = new THREE.Vector3(0.72, 1.2, 13.5);
    this.interact('fire', 0.55, 1.2, 13.5, 0.8, 1.4, 1.2, { label: 'Fight the fire', hold: 4 });
    A.engEntryZ = 15.2; A.leaveEngZ = 11.8;

    // ---- ENGINEERING: industrial hall (z 14.65 .. 33.05), reactor at the aft end
    const ES = 0.0807;
    this.kit('m_eng', -0.05, 0, 15.80, 0, ES, { env: 0.16, room: 'eng' });
    const edoor = this.kit('m_engdoor', -0.05, 0, 15.80, 0, ES, { double: true, env: 0.16 });
    this.slider(edoor, 0, 14.7, 28 * ES);
    // reactor
    this.reactorGlow = [];
    this.kit('m_reactor', 0, 0, 30.9, PI / 4, 0.62, { env: 0.6, room: 'eng', onLoad: (g, parts) => {
      for (const { mat } of parts) if (mat.emissive && (mat.emissive.r + mat.emissive.g + mat.emissive.b) > 0.01) { mat.userData.e0 = mat.emissiveIntensity || 1; this.reactorGlow.push(mat); }
    } });
    this.reactorLight = this.L('eng', 0x4fa8ff, 0, 9, 0, 1.9, 30.2);
    this.coreMat = { uniforms: { uTime: { value: 0 }, uPower: { value: 0 }, uTemp: { value: 0 } } };
    A.reactor = new THREE.Vector3(0, 2, 30.9);
    // coolant pumps (starboard)
    this.pumpParts = {};
    for (const [id, z] of [['A', 18.775], ['B', 23.8]]) {
      const g = new THREE.Group(); g.position.set(0.79, 0, z); this.interior.add(g);
      const body = new THREE.Group(); g.add(body);
      this.kit('m_power', 0, 0, 0, -PI / 2, 0.0023, { parent: body, env: 0.3, room: 'eng' });
      const lamp = this.lamp(0.565, 0.6, z - 0.8, 0.035);
      const fan = new THREE.Object3D(); g.add(fan);
      this.pumpParts[id] = { fan, lamp, body };
    }
    // bleed valve beside pump A, radiator manual drive beside pump B
    this.valveWheel = this.kit('m_valve', 1.35, 0, 20.55, 0, 1.0, { room: 'eng' });
    this.interact('valveA', 1.3, 0.6, 20.55, 0.6, 1.2, 0.6, { label: 'Bleed pump A', hold: 3.5 });
    this.crank = this.kit('m_valve', 1.35, 0, 27.4, 1.2, 1.15, { room: 'eng' });
    this.interact('crank', 1.3, 0.6, 27.4, 0.6, 1.2, 0.6, { label: 'Crank radiator wing', hold: 6 });
    // main breakers (port wall)
    this.breakers = {};
    for (const [b, z] of [['A', 18.9], ['B', 21.3]]) {
      this.kit('m_wallcon', -1.42, 1.3, z, PI / 2, 0.75, { room: 'eng' });
      const handle = new THREE.Object3D(); handle.position.set(-1.25, 1.1, z); this.interior.add(handle);
      const lamp = this.lamp(-1.24, 1.82, z, 0.04);
      this.breakers[b] = { handle, lamp };
      this.interact('breaker' + b, -1.2, 1.3, z, 0.5, 1.0, 1.4, { label: 'Breaker ' + b });
    }
    // reactor control panel (port)
    this.engLocalScreen = this.monitor(1.5, 0.86, -1.84, 1.75, 24.0, PI / 2, [768, 440]);
    this.interact('engLocal', -1.2, 1.5, 24.0, 0.8, 1.4, 1.6, { label: 'Reactor control panel' });
    A.engLocalEye = new THREE.Vector3(-0.6, 1.7, 24.0); A.engLocalYaw = PI / 2;
    // battery bank (port)
    this.kit('m_column', -1.338, 0, 27.0, 0, 0.6, { env: 0.3, room: 'eng' });
    this.battLeds = [];
    for (let r = 0; r < 12; r++) for (let c = 0; c < 2; c++) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.025, 0.05), M.ledG); l.position.set(-0.975, 0.55 + r * 0.06, 26.62 + c * 0.07); l.userData.noShadow = true; this.interior.add(l); this.battLeds.push(l); }
    this.L('eng', 0xcfe0f0, 1.4, 6, 0, 3.7, 17.0);
    this.L('eng', 0xcfe0f0, 1.2, 6, 0, 3.7, 22.0);
    this.L('eng', 0xffc890, 0.7, 3.5, 1.0, 1.5, 19.5);
    this.L('eng', 0xffb070, 0.8, 3, -1.0, 1.6, 24.0);
    // alarm beacons
    this.beacons = [];
    for (const [x, y, z] of [[0, 2.76, -5.0], [0, 2.81, 2.0], [0, 4.4, 18.0], [0, 4.4, 28.0]]) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.12, 12), M.stripRed); b.position.set(x, y, z); b.userData.noShadow = true; this.interior.add(b);
      this.beacons.push({ b, target: new THREE.Vector3(x + 1, y - 0.5, z), intensity: 0 });
    }
  }

  // ---------------------------------------------------------------- exterior (for cinematics)
  _exterior() {
    const E = this.exterior;
    const hullTex = panelTexture(1024, '#d8d6d0', '#8c8a86', 10, true);
    hullTex.wrapS = hullTex.wrapT = THREE.RepeatWrapping; hullTex.repeat.set(3, 3);
    const hull = pbr('MetalPlates001', { color: 0xdedcd6, repeat: 0.3, roughness: 0.85, metalness: 0.45, envMap: this.envMap, envMapIntensity: 0.35 });
    const dark = pbr('MetalPlates004', { color: 0x70767c, repeat: 0.4, roughness: 0.9, envMap: this.envMap, envMapIntensity: 0.3 });
    const accent = new THREE.MeshStandardMaterial({ color: 0xc85a24, metalness: 0.3, roughness: 0.5 });
    const gold = new THREE.MeshStandardMaterial({ color: 0xd4a34e, metalness: 1, roughness: 0.28 });
    this.extMats = { hull, dark, accent, gold };
    // octagonal hull profile
    const prof = (w, h, c) => { const s = new THREE.Shape(); const W = w / 2, Hh = h / 2;
      s.moveTo(-W + c, -Hh); s.lineTo(W - c, -Hh); s.lineTo(W, -Hh + c); s.lineTo(W, Hh - c); s.lineTo(W - c, Hh); s.lineTo(-W + c, Hh); s.lineTo(-W, Hh - c); s.lineTo(-W, -Hh + c); s.closePath(); return s; };
    const extr = (shape, depth) => { const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: 0.3, bevelSize: 0.3, bevelSegments: 2 }); return g; };
    const main = new THREE.Mesh(extr(prof(12.6, 6.4, 2.0), 18), hull); main.position.set(0, 2.0, -14.2); E.add(main);
    const engS = new THREE.Mesh(extr(prof(13.4, 6.8, 2.2), 12.6), hull); engS.position.set(0, 2.2, 5.6); E.add(engS);
    const neck = new THREE.Mesh(extr(prof(9, 4.8, 1.4), 2.2), dark); neck.position.set(0, 2.1, 3.6); E.add(neck);
    // nose
    const nose = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 7.0, 5.0, 8, 1), hull); nose.rotation.x = -Math.PI / 2; nose.rotation.y = Math.PI / 8; nose.scale.set(0.98, 1, 0.52); nose.position.set(0, 2.0, -16.6); E.add(nose);
    const noseCap = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 3.2, 1.6, 8, 1), dark); noseCap.rotation.x = -Math.PI / 2; noseCap.rotation.y = Math.PI / 8; noseCap.scale.set(1, 1, 0.52); noseCap.position.set(0, 2.0, -19.9); E.add(noseCap);
    // cockpit glow (bridge window seen from outside)
    const winMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.25, 0.9) });
    const win = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 1.3), winMat); win.position.set(0, 2.2, -14.45); win.rotation.y = Math.PI; E.add(win);
    for (const s of [-1, 1]) { const w = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.9), winMat); w.position.set(s * 6.62, 1.9, -11.7); w.rotation.y = s * Math.PI / 2; E.add(w); }
    const skyWin = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 2.6), winMat); skyWin.rotation.x = -Math.PI / 2; skyWin.position.set(0, 5.52, -12.1); E.add(skyWin);
    for (let i = 0; i < 3; i++) { const p = new THREE.Mesh(new THREE.CircleGeometry(0.3, 16), winMat); p.position.set(-6.62, 1.6, -2.5 + i * 1.6); p.rotation.y = -Math.PI / 2; E.add(p); }
    // accent stripe + name
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(12.9, 0.35, 0.1), accent); stripe.position.set(0, 0.6, -14.3); E.add(stripe);
    for (const s of [-1, 1]) {
      const st = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.35, 18), accent); st.position.set(s * 6.62, 0.55, -5.2); E.add(st);
      const nm = labelPlane('WREN   SV-41', 6, '#2b2b2b', 'rgba(0,0,0,0)', 512, 64); nm.position.set(s * 6.66, 3.2, -6); nm.rotation.y = s * Math.PI / 2; E.add(nm);
    }
    // dorsal spine, antennas, dish
    const spine = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.8, 22), dark); spine.position.set(0, 5.6, 2); E.add(spine);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 4, 6), dark); mast.position.set(1.5, 7.4, -6); E.add(mast);
    const dishG = new THREE.Group(); dishG.position.set(-2.2, 6.6, 8); E.add(dishG);
    const dish = new THREE.Mesh(new THREE.SphereGeometry(1.8, 32, 12, 0, Math.PI * 2, 0, 0.75), gold); dish.rotation.x = -0.9; dishG.add(dish);
    const dpost = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.2, 8), dark); dpost.position.y = -0.6; dishG.add(dpost);
    this.dish = dishG;
    // radiator wings (deployable)
    this.radWings = [];
    const radMat = new THREE.MeshStandardMaterial({ color: 0x3a3634, metalness: 0.5, roughness: 0.6, emissive: new THREE.Color(1, 0.3, 0.08), emissiveIntensity: 0 });
    this.radMat = radMat;
    const ribTex = radiatorTexture(); radMat.map = ribTex; radMat.emissiveMap = ribTex;
    for (const s of [-1, 1]) for (const yo of [0.2, 4.4]) {
      const pivot = new THREE.Group(); pivot.position.set(s * 6.9, yo, 12); E.add(pivot);
      const panel = new THREE.Mesh(new THREE.BoxGeometry(16, 0.18, 10), radMat); panel.position.x = s * 8.2; pivot.add(panel);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.4, 0.4), dark); arm.position.x = s * 0.3; pivot.add(arm);
      pivot.userData.side = s; this.radWings.push(pivot);
    }
    // truss & shield
    const trussMat = dark;
    for (const [x, y] of [[-2.6, 0.2], [2.6, 0.2], [-2.6, 4.2], [2.6, 4.2]]) { const l = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 10), trussMat); l.position.set(x, y, 23.4); E.add(l); }
    for (let z = 19.2; z < 28; z += 2.2) {
      for (const [a, b] of [[[-2.6, 0.2], [2.6, 4.2]], [[2.6, 0.2], [-2.6, 4.2]], [[-2.6, 0.2], [2.6, 0.2]], [[-2.6, 4.2], [2.6, 4.2]]]) {
        const p0 = new THREE.Vector3(a[0], a[1], z), p1 = new THREE.Vector3(b[0], b[1], z + 1.1);
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, p0.distanceTo(p1)), trussMat); m.position.copy(p0).add(p1).multiplyScalar(0.5); m.lookAt(p1); E.add(m);
      }
    }
    const shield = new THREE.Mesh(new THREE.CylinderGeometry(4.8, 4.8, 1.2, 32), gold); shield.rotation.x = Math.PI / 2; shield.position.set(0, 2.2, 19.0); E.add(shield);
    const tank = new THREE.Mesh(new THREE.SphereGeometry(1.8, 24, 16), hull); tank.position.set(0, 2.2, 23.4); tank.scale.z = 1.6; E.add(tank);
    // engine
    const bellPts = []; for (let i = 0; i <= 12; i++) { const t = i / 12; bellPts.push(new THREE.Vector2(1.4 + Math.pow(t, 1.6) * 3.4, t * 7)); }
    const bell = new THREE.Mesh(new THREE.LatheGeometry(bellPts, 48), new THREE.MeshStandardMaterial({ color: 0x4a4440, metalness: 0.9, roughness: 0.35, side: THREE.DoubleSide })); bell.rotation.x = Math.PI / 2; bell.position.set(0, 2.2, 28.3); E.add(bell);
    const throat = new THREE.Mesh(new THREE.CircleGeometry(1.4, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 0.8, 2.0) })); throat.position.set(0, 2.2, 28.4); E.add(throat); this.throat = throat;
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
    const plume = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 1.5, 60, 32, 20, true), plumeMat); plume.rotation.x = Math.PI / 2; plume.position.set(0, 2.2, 35 + 30); E.add(plume);
    this.plume = plume; this.plumeMat = plumeMat;
    this.engineLight = new THREE.PointLight(0x8fb0ff, 0, 120, 2); this.engineLight.position.set(0, 2.2, 38); E.add(this.engineLight);
    // RCS quads
    this.rcs = [];
    for (const [x, y, z] of [[-6.6, 4.8, -13], [6.6, 4.8, -13], [-6.6, -0.6, -13], [6.6, -0.6, -13], [-6.8, 5, 17], [6.8, 5, 17], [-6.8, -0.6, 17], [6.8, -0.6, 17]]) {
      const q = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, 0.6), dark); q.position.set(x, y, z); E.add(q);
      const puff = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })); puff.position.set(x, y, z); E.add(puff);
      this.rcs.push({ puff, life: 0, dir: new THREE.Vector3(Math.sign(x), Math.sign(y - 2), 0) });
    }
    // greebles: small plates, vents and boxes on the hull
    {
      // side pods along the engineering section
      for (const sx of [-1, 1]) {
        const pod = new THREE.Mesh(new THREE.CapsuleGeometry(1.1, 9, 6, 16), hull); pod.rotation.x = Math.PI / 2; pod.position.set(sx * 7.6, 0.4, 3); E.add(pod);
        const band = new THREE.Mesh(new THREE.CylinderGeometry(1.16, 1.16, 0.4, 16), accent); band.rotation.x = Math.PI / 2; band.position.set(sx * 7.6, 0.4, -1.2); E.add(band);
      }
      // ventral keel
      const keel = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.0, 26), dark); keel.position.set(0, -1.7, 2); E.add(keel);
      // dorsal sensor blister
      const bl = new THREE.Mesh(new THREE.SphereGeometry(1.2, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), gold); bl.position.set(-1.8, 5.5, -2); E.add(bl);
    }
    // nav lights
    this.extLights = [];
    const nl = (c, x, y, z, mode) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), new THREE.MeshBasicMaterial({ color: c.clone() })); m.position.set(x, y, z); E.add(m); this.extLights.push({ m, c, mode }); };
    nl(new THREE.Color(9, 0.4, 0.3), -6.95, 2.2, -10, 0); nl(new THREE.Color(0.3, 9, 1), 6.95, 2.2, -10, 0);
    nl(new THREE.Color(12, 12, 12), 0, 6.1, 12, 1); nl(new THREE.Color(12, 12, 12), 0, -1.3, -6, 1);
    this._greebles(E, [main, engS, neck, plume, ...this.rcs.map(r => r.puff)]);
    // floodlights on hull
    E.traverse(o => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
    E.visible = false;
  }

  // small plates and vents on the hull's flat faces: seeded (same ship every load), seated flush on the
  // surface, and never touching windows, lettering, lights, other fittings or each other
  _greebles(E, ignore) {
    let seed = 41; const rnd = (a, b) => { seed = (seed * 16807) % 2147483647; return a + (seed / 2147483647) * (b - a); };
    E.updateMatrixWorld(true);
    const skip = new Set(ignore);
    const blockers = [];
    E.traverse(o => { if (o.isMesh && !skip.has(o)) blockers.push(new THREE.Box3().setFromObject(o).expandByScalar(0.08)); });
    // the station's docking collar lands on the spine at z≈2
    blockers.push(new THREE.Box3(new THREE.Vector3(-2.8, 5, -0.8), new THREE.Vector3(2.8, 9, 4.8)));
    const placed = [], m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), b = new THREE.Box3();
    for (let tries = 0; tries < 4000 && placed.length < 140; tries++) {
      const face = rnd(0, 1), fore = rnd(0, 1) < 0.55;
      const z0 = fore ? -12.6 : 5.9, z1 = fore ? 3.5 : 18.0;   // flat runs of the main hull and engineering section
      const top = fore ? 5.5 : 5.9, side = fore ? 6.6 : 7.0, half = fore ? 4.2 : 4.4, yLo = fore ? 0.95 : 1.15, yHi = fore ? 3.05 : 3.25;
      if (face < 0.75 && face >= 0.45) sc.set(rnd(0.1, 0.25), rnd(0.3, 0.9), rnd(0.4, 2.4)); else sc.set(rnd(0.3, 1.6), rnd(0.08, 0.25), rnd(0.4, 2.6));
      const z = rnd(z0 + sc.z / 2, z1 - sc.z / 2);
      if (face < 0.45) p.set(rnd(-half + sc.x / 2, half - sc.x / 2), top + sc.y / 2 - 0.02, z);
      else if (face < 0.75) p.set((rnd(0, 1) < 0.5 ? -1 : 1) * (side + sc.x / 2 - 0.02), rnd(yLo + sc.y / 2, yHi - sc.y / 2), z);
      else p.set(rnd(-half + sc.x / 2, half - sc.x / 2), -1.5 - sc.y / 2 + 0.02, z);
      if (z1 - z0 < sc.z || yHi - yLo < sc.y) continue;
      b.setFromCenterAndSize(p, sc);
      if (blockers.some(k => k.intersectsBox(b)) || placed.some(k => k.intersectsBox(b))) continue;
      placed.push(b.clone().expandByScalar(0.12));
      m.compose(p, q, sc); placed.m = placed.m || []; placed.m.push(m.clone());
    }
    const gm = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), pbr('PaintedMetal012', { color: 0x9c9a96, repeat: 0.5, roughness: 0.9, metalness: 0.4, envMap: this.envMap, envMapIntensity: 0.4 }), placed.length);
    (placed.m || []).forEach((mm, i) => gm.setMatrixAt(i, mm));
    E.add(gm);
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
    this.plume.visible = thr > 0.01;
    this.plume.scale.set(0.7 + thr * 0.4, 0.4 + thr * 0.8, 0.7 + thr * 0.4);
    this.plume.position.z = 35 + 30 * (0.4 + thr * 0.8);
    this.engineLight.intensity = thr * 3000;
    this.throat.material.color.setRGB(0.4 + thr * 2, 0.6 + thr * 2.5, 1.2 + thr * 5);
    // RCS puffs
    for (const r of this.rcs) {
      if (r.life > 0) { r.life -= dt * 2.2; r.puff.material.opacity = Math.max(0, r.life) * 0.5; r.puff.scale.setScalar(0.5 + (1 - r.life) * 3); }
      else r.puff.material.opacity = 0;
    }
    for (const l of this.extLights) { const on = l.mode === 0 ? 1 : ((t % 1.7) < 0.07 ? 1 : 0.0); l.m.material.color.copy(l.c).multiplyScalar(on || 0.02); }
    // lighting & alarm
    this._lighting(dt, sys);
  }

  _lighting(dt, sys) {
    const t = this.time;
    const powered = (sys.genMW > 0.5 || sys.shore || sys.battery > 0.02);
    const brown = sys.brownout;
    const level = this.alarm;
    let k = powered ? 1 : 0.04;
    if (brown) k *= 0.55 + 0.45 * (Math.sin(t * 23) > 0.6 ? 0.4 : 1);
    if (this.flicker > 0) { this.flicker -= dt; k *= Math.random() < 0.5 ? 0.15 : 1; }
    for (const room in this.lights) for (const l of this.lights[room]) {
      if (l === this.reactorLight) continue;
      const base = l.userData.base;
      l.intensity = base.intensity * k * (level > 1 ? 0.45 : 1);
      l.color.copy(base.color);
      if (level > 1) l.color.lerp(new THREE.Color(1, 0.25, 0.2), 0.55);
    }
    const sw = this.M.stripWarm, st = this.M.stripTeal;
    sw.color.copy(sw.userData.base).multiplyScalar(k);
    st.color.copy(st.userData.base).multiplyScalar(k);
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
