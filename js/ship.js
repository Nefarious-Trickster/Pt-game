import * as THREE from 'three';
import { pbr, swapEnv, loadGLTF } from './materials.js';
import { panelTexture, noiseTexture } from './world.js';
import { LOGV_PARS, LOGV, LOGF_PARS, LOGF, NOISE } from './shaders.js';

// Ship-local frame: +y up, -z forward, floor at y=0. Metres.
export const WALK = [
  // [x0, x1, z0, z1] walkable rectangles (already inset for body radius)
  [-3.8, 3.8, -12.9, -5.35],   // bridge
  [-0.6, 0.6, -5.7, -4.3],     // bridge door
  [-4.1, 4.1, -4.65, 2.65],    // commons
  [-0.7, 0.7, 2.4, 6.6],       // corridor
  [-5.1, 5.1, 6.35, 17.6],     // engineering
];
// obstacles: boxes [x0,x1,z0,z1] or circles {c:[x,z], r}
export const OBST = [
  [-1.9, 1.9, -14, -12.35],     // helm desk
  [-0.55, 0.55, -12.05, -11.1], // pilot chair
  { c: [0, -7.4], r: 1.05 },    // holotable
  [3.55, 4.3, -10.4, -6.6],     // engineering station desk
  [-4.3, -3.55, -10.0, -7.0],   // comms desk
  [-4.6, -2.75, -0.9, 2.7],     // bunk
  [2.85, 4.6, -4.7, -0.3],      // galley counter
  [-4.6, -3.45, -4.7, -2.4],    // personal desk
  [3.55, 4.6, 0.7, 2.7],        // lockers
  { c: [0, 13], r: 2.25 },      // reactor + rail
  [2.25, 4.0, 9.5, 11.4],       // pump A
  [2.25, 4.0, 14.6, 16.5],      // pump B
  [-5.6, -4.65, 8.2, 11.2],     // breaker cabinet
  [-5.6, -4.8, 13.0, 15.6],     // local console
  [-5.6, -3.4, 16.4, 18],       // battery racks
  [-5.6, -3.35, 6.6, 7.9],      // tool cart
  [-5.6, -4.8, 12.2, 13.0],     // tool chest
  [4.45, 5.6, 12.4, 13.6],      // shelf rack
  [4.2, 5.6, 8.2, 9.5],         // crates
  [-2.5, -0.5, 16.7, 18],       // supply crate
  [1.1, 2.3, 17.1, 18],         // gas bottles
  [-4.2, -2.8, 5.9, 6.75],      // utility cabinet port
  [2.8, 3.7, 5.9, 6.75],        // utility cabinet stbd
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
    this._bridge(); this._commons(); this._corridor(); this._engineering(); this._buildPool();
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
    const wallTex = panelTexture(1024, '#c7c3ba', '#8f8b84', 6);
    wallTex.wrapS = wallTex.wrapT = THREE.RepeatWrapping;
    const floorTex = gratingTexture();
    const darkTex = noiseTexture(256, [44, 48, 52], 16);
    this.M = {
      wall: pbr('MetalPlates001', { color: 0xf0e9dc, repeat: 1.4, roughness: 0.8, metalness: 0.12, normalScale: 0.7, envMap: env, envMapIntensity: 0.6 }),
      wallDark: pbr('MetalPlates004', { color: 0xc4cad0, roughness: 0.85, metalness: 0.3, envMap: env, envMapIntensity: 0.6 }),
      floor: pbr('DiamondPlate008A', { repeat: 1.5, roughness: 0.9, envMap: env, envMapIntensity: 0.8 }),
      dark: pbr('MetalPlates006', { color: 0x6a7078, roughness: 1.0, envMap: env, envMapIntensity: 0.7 }),
      trim: pbr('Metal032', { color: 0x3a3f45, roughness: 0.9, envMap: env, envMapIntensity: 0.8 }),
      accent: pbr('PaintedMetal012', { color: 0xe0773a, roughness: 1.0, metalness: 0.2, envMap: env, envMapIntensity: 0.4 }),
      chrome: pbr('Metal032', { color: 0xd8dce0, roughness: 0.45, envMap: env, envMapIntensity: 1.0 }),
      fabric: pbr('Fabric030', { color: 0x8a9aa6, repeat: 2 }),
      blanket: pbr('Fabric030', { color: 0xc08a64, repeat: 2.5 }),
      leather: pbr('Rubber004', { color: 0x9a9ca0, roughness: 0.8, envMap: env, envMapIntensity: 0.3 }),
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
  wall(axis, fixed, a0, a1, h, openings = [], mat = this.M.wall, t = 0.14, y0 = 0) {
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

  // ---------------------------------------------------------------- bridge
  _bridge() {
    const M = this.M, H = 3.2;
    // floor & ceiling with skylight
    this.slab(-4.2, 4.2, -14, -5, -0.07, M.floor);
    this.slab(-4.2, 4.2, -14, -5, H + 0.07, M.wall, [[-2.0, 2.0, -13.5, -10.6]]);
    // front wall with big window
    this.wall('x', -14, -4.2, 4.2, H, [[-3.6, 3.6, 0.95, 2.8]], M.wall);
    // side walls with windows
    this.wall('z', -4.2, -14, -5, H, [[-13.2, -10.2, 1.05, 2.45]], M.wall);
    this.wall('z', 4.2, -14, -5, H, [[-13.2, -10.2, 1.05, 2.45]], M.wall);
    // back wall with door
    this.wall('x', -5, -4.2, 4.2, H, [[-0.9, 0.9, 0, 2.35]], M.wall);
    // glass
    const gl = (w, h, x, y, z, ry = 0, rx = 0) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), M.glass); m.position.set(x, y, z); m.rotation.y = ry; m.rotation.x = rx; m.userData.noShadow = true; m.renderOrder = 5; this.interior.add(m); };
    gl(7.2, 1.85, 0, 1.875, -13.98);
    gl(3, 1.4, -4.18, 1.75, -11.7, Math.PI / 2); gl(3, 1.4, 4.18, 1.75, -11.7, -Math.PI / 2);
    gl(4, 2.9, 0, H + 0.02, -12.05, 0, Math.PI / 2);
    // window mullions & frame
    for (const x of [-1.2, 1.2]) this.box(0.09, 1.85, 0.16, x, 1.875, -13.95, M.trim);
    this.box(7.4, 0.12, 0.3, 0, 0.92, -13.9, M.trim); this.box(7.4, 0.12, 0.3, 0, 2.83, -13.9, M.trim);
    for (const x of [-0.7, 0.7]) this.box(0.08, 0.1, 2.9, x, H + 0.0, -12.05, M.trim);
    // ceiling beams
    for (const z of [-9.5, -6.5]) this.box(8.4, 0.22, 0.3, 0, H - 0.12, z, M.dark);
    this.box(0.25, 0.12, 8.8, -3.0, H - 0.07, -9.5, M.dark); this.box(0.25, 0.12, 8.8, 3.0, H - 0.07, -9.5, M.dark);
    // floor trims and light strips
    this.strip(0.05, 0.04, 8.6, -3.9, 0.04, -9.5, M.stripTeal); this.strip(0.05, 0.04, 8.6, 3.9, 0.04, -9.5, M.stripTeal);
    this.strip(7.6, 0.03, 0.05, 0, H - 0.25, -9.35, M.stripWarm); this.strip(7.6, 0.03, 0.05, 0, H - 0.25, -6.35, M.stripWarm);
    // lower front panels under window
    this.box(8.2, 0.9, 0.5, 0, 0.45, -13.7, M.wallDark);

    // helm desk
    const desk = new THREE.Group(); this.interior.add(desk);
    this.box(3.6, 0.85, 1.2, 0, 0.425, -13.1, M.dark);
    const top = this.box(3.7, 0.08, 0.9, 0, 0.92, -12.75, M.trim); top.rotation.x = -0.32;
    this.helmScreens = [
      this.screen(1.05, 0.62, -1.15, 1.22, -13.15, 0.32, -0.42),
      this.screen(1.2, 0.68, 0, 1.24, -13.23, 0, -0.42, [640, 360]),
      this.screen(1.05, 0.62, 1.15, 1.22, -13.15, -0.32, -0.42),
    ];
    for (const s of this.helmScreens) { const fr = this.box(s.mesh.geometry.parameters.width + 0.06, s.mesh.geometry.parameters.height + 0.06, 0.03, 0, 0, 0, M.trim, this.interior, { uv: false }); fr.position.copy(s.mesh.position); fr.rotation.copy(s.mesh.rotation); fr.translateZ(-0.02); }
    // throttle lever + stick
    this.box(0.18, 0.08, 0.4, 0.75, 0.98, -12.45, M.trim);
    this.throttleLever = this.box(0.05, 0.28, 0.05, 0.75, 1.1, -12.45, M.chrome);
    this.cyl(0.035, 0.035, 0.3, -0.75, 1.12, -12.45, M.trim);
    this.cyl(0.06, 0.06, 0.08, -0.75, 1.28, -12.45, M.accent);
    // button rows
    for (let i = 0; i < 12; i++) { const b = this.box(0.06, 0.02, 0.06, -0.5 + i * 0.09, 0.99, -12.42, i % 3 ? M.ledG : M.ledA, this.interior, { uv: false }); b.userData.noShadow = true; }
    // pilot chair
    this.prop('chair', 0, 0, -11.45, Math.PI, 0.92);
    this.interact('helm', 0, 0.9, -11.7, 1.4, 1.8, 1.4, { label: 'Take the helm' });

    // engineering station (starboard)
    this.box(0.75, 0.9, 3.6, 3.95, 0.45, -8.5, M.dark);
    const et = this.box(0.7, 0.06, 3.6, 3.8, 0.93, -8.5, M.trim); et.rotation.z = 0.25;
    this.engScreen = this.screen(2.4, 1.15, 4.12, 1.75, -8.5, -Math.PI / 2, 0, [768, 368]);
    this.box(0.04, 1.25, 2.52, 4.14, 1.75, -8.5, M.trim, this.interior, { uv: false });
    this.interact('engBridge', 3.5, 1.2, -8.5, 1.2, 1.6, 3.4, { label: 'Use engineering station' });
    // comms (port)
    this.box(0.75, 0.9, 3.0, -3.95, 0.45, -8.5, M.dark);
    this.commsScreen = this.screen(1.6, 0.95, -4.12, 1.7, -8.5, Math.PI / 2, 0, [512, 304]);
    this.box(0.04, 1.05, 1.72, -4.14, 1.7, -8.5, M.trim, this.interior, { uv: false });
    this.interact('comms', -3.6, 1.2, -8.5, 1.2, 1.6, 3.0, { label: 'Comms log' });
    this.prop('radio', -3.9, 0.9, -9.55, Math.PI / 2, 0.75);

    // holotable
    this.cyl(0.9, 1.05, 0.85, 0, 0.425, -7.4, M.dark, 40);
    this.cyl(0.98, 0.98, 0.05, 0, 0.87, -7.4, M.trim, 40);
    const ringGlow = new THREE.Mesh(new THREE.TorusGeometry(0.93, 0.012, 6, 80), M.stripTeal); ringGlow.rotation.x = Math.PI / 2; ringGlow.position.set(0, 0.9, -7.4); ringGlow.userData.noShadow = true; this.interior.add(ringGlow);
    this.holo = this._hologram(); this.holo.scale.setScalar(1.7); this.holo.position.set(0, 1.55, -7.4); this.interior.add(this.holo);

    // lights
    this.light('bridge', 0xffe9d2, 5, 9, 0, 2.9, -10.5);
    this.light('bridge', 0xffe0c0, 4, 8, 0, 2.9, -6.2);
    this.light('bridge', 0x7fe3d8, 1.6, 4, 0, 1.4, -12.3);
    this.light('bridge', 0x5fd0ff, 1.2, 3.5, 0, 1.5, -7.4);
  }

  _chair(x, z, ry) {
    const M = this.M, g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = ry; this.interior.add(g);
    const c = (geo, mat, px, py, pz, rx = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(px, py, pz); m.rotation.x = rx; g.add(m); return m; };
    c(new THREE.CylinderGeometry(0.08, 0.12, 0.45, 12), M.chrome, 0, 0.22, 0);
    c(new THREE.CylinderGeometry(0.35, 0.35, 0.04, 20), M.trim, 0, 0.02, 0);
    c(new RoundedBox(0.62, 0.12, 0.6), M.leather, 0, 0.5, 0);
    c(new RoundedBox(0.6, 0.85, 0.12), M.leather, 0, 0.98, 0.3, -0.15);
    c(new RoundedBox(0.34, 0.22, 0.1), M.leather, 0, 1.5, 0.38, -0.15);
    for (const s of [-1, 1]) c(new RoundedBox(0.08, 0.06, 0.45), M.trim, s * 0.36, 0.72, 0.02);
  }

  _hologram() {
    const g = new THREE.Group();
    const holoMat = (c, o = 1) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false });
    const planet = new THREE.Mesh(new THREE.SphereGeometry(0.16, 32, 20), new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: LOGV_PARS + `varying vec3 vN; varying vec3 vP; void main(){ vN=normalize(normalMatrix*normal); vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); ${LOGV} }`,
      fragmentShader: LOGF_PARS + `uniform float uTime; varying vec3 vN; varying vec3 vP; void main(){ ${LOGF} float f=pow(1.0-abs(vN.z),2.0); float b=0.5+0.5*sin(vP.y*120.0+uTime*0.5); float scan=0.6+0.4*sin(vP.y*600.0-uTime*6.0);
        vec3 c=vec3(0.3,1.6,1.5)*(f*1.2+b*0.25)*scan; gl_FragColor=vec4(c,1.0); }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    g.add(planet); this.holoPlanet = planet;
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.45, 96, 1), holoMat(new THREE.Color(0.25, 1.1, 1.0), 0.35)); ring.rotation.x = -Math.PI / 2; ring.material.side = THREE.DoubleSide; g.add(ring);
    const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.35, 0.002, 4, 120), holoMat(new THREE.Color(0.5, 2, 2))); ring2.rotation.x = Math.PI / 2; g.add(ring2);
    // ship marker & path
    this.holoShip = new THREE.Mesh(new THREE.ConeGeometry(0.012, 0.035, 4), holoMat(new THREE.Color(3, 2, 0.6)));
    g.add(this.holoShip);
    this.holoMoon = new THREE.Mesh(new THREE.SphereGeometry(0.025, 16, 10), holoMat(new THREE.Color(0.6, 1.8, 1.8), 0.8)); g.add(this.holoMoon);
    this.holoStation = new THREE.Mesh(new THREE.OctahedronGeometry(0.014), holoMat(new THREE.Color(2, 2, 2))); g.add(this.holoStation);
    const pathGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    this.holoPath = new THREE.Line(pathGeo, new THREE.LineDashedMaterial({ color: new THREE.Color(2.5, 1.6, 0.5), dashSize: 0.02, gapSize: 0.015, transparent: true, blending: THREE.AdditiveBlending }));
    g.add(this.holoPath);
    // light cone from table
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.9, 0.55, 48, 1, true), new THREE.ShaderMaterial({
      vertexShader: LOGV_PARS + `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); ${LOGV} }`,
      fragmentShader: LOGF_PARS + `varying vec2 vUv; void main(){ ${LOGF} float a=pow(1.0-vUv.y,2.0)*0.12; gl_FragColor=vec4(vec3(0.3,1.0,0.95)*a,1.0); }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    }));
    cone.position.y = -0.38; cone.scale.set(0.6, 0.6, 0.6); g.add(cone);
    g.traverse(o => o.userData.noShadow = true);
    return g;
  }

  // ---------------------------------------------------------------- commons
  _commons() {
    const M = this.M, H = 2.8;
    this.slab(-4.5, 4.5, -5, 3, -0.07, M.floor);
    this.slab(-4.5, 4.5, -5, 3, H + 0.07, M.wall);
    this.wall('z', -4.5, -5, 3, H, [[0.0, 1.3, 1.15, 1.75], [-3.0, -2.2, 1.2, 1.9]], M.wall);   // portholes
    this.wall('z', 4.5, -5, 3, H, [[-2.4, -1.6, 1.2, 1.9]], M.wall);
    this.wall('x', 3, -4.5, 4.5, H, [[-0.75, 0.75, 0, 2.3]], M.wall);
    // fill above bridge door/back (bridge is taller)
    const gl = (w, h, x, y, z, ry) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), M.glass); m.position.set(x, y, z); m.rotation.y = ry; m.userData.noShadow = true; this.interior.add(m); };
    gl(1.3, 0.6, -4.48, 1.45, 0.65, Math.PI / 2); gl(0.8, 0.7, -4.48, 1.55, -2.6, Math.PI / 2); gl(0.8, 0.7, 4.48, 1.55, -2.0, -Math.PI / 2);
    // bunk
    this.box(1.8, 0.45, 3.6, -3.65, 0.225, 0.85, M.dark);
    this.box(1.7, 0.18, 3.45, -3.65, 0.54, 0.85, M.fabric);
    const blanket = this.box(1.74, 0.07, 2.2, -3.62, 0.66, 1.4, M.blanket); blanket.rotation.z = 0.02;
    const pillow = new THREE.Mesh(new RoundedBox(0.8, 0.14, 0.42), M.fabric); pillow.position.set(-3.7, 0.7, -0.6); this.interior.add(pillow);
    this.box(1.8, 0.08, 3.6, -3.65, 2.1, 0.85, M.dark); // upper shelf
    this.strip(1.5, 0.03, 0.04, -3.65, 2.04, -0.9, M.stripWarm);
    this.light('commons', 0xffc890, 2.2, 3.8, -3.4, 1.9, 0.3);
    // personal desk + terminal
    this.prop('desk', -3.94, 0, -3.55, Math.PI / 2, 1.0);
    this.prop('lamp', -4.16, 0.86, -2.85, Math.PI * 0.75, 0.85);
    this.termScreen = this.screen(0.9, 0.55, -4.38, 1.25, -3.55, Math.PI / 2, 0, [480, 300]);
    this.interact('terminal', -3.9, 1.1, -3.55, 1.0, 1.0, 1.6, { label: 'Read messages' });
    this.cyl(0.045, 0.04, 0.1, -3.75, 0.84, -3.15, M.accent, 16); // mug
    // galley
    this.box(1.6, 0.92, 4.2, 3.7, 0.46, -2.5, M.wallDark);
    this.box(1.65, 0.05, 4.25, 3.7, 0.94, -2.5, M.chrome);
    this.light('commons', 0xffe0bb, 2.6, 5, 3.0, 2.5, -2.5);
    this.prop('microwave', 4.05, 0.965, -3.7, -Math.PI / 2, 0.55);
    this.prop('stool', 2.45, 0, -3.1, 0.3, 1.0); this.prop('stool', 2.5, 0, -1.7, -0.5, 1.0);
    // lockers + extinguisher
    for (let i = 0; i < 3; i++) { this.box(0.6, 2.3, 0.62, 4.1, 1.15, 0.95 + i * 0.64, M.wallDark); this.box(0.02, 0.18, 0.04, 3.79, 1.3, 1.15 + i * 0.64, M.chrome); }
    this.extinguisher = new THREE.Group();
    this.extinguisher.position.set(2.75, 0, 2.7); this.interior.add(this.extinguisher);
    this.prop('extinguisher', 0, 0, 0, Math.PI, 1.1, this.extinguisher);
    this.interact('extinguisher', 2.75, 0.5, 2.7, 0.6, 1.0, 0.5, { label: 'Take extinguisher' });
    // central light + table
    this.cyl(0.5, 0.5, 0.04, 0.9, 0.74, -1.6, M.trim, 32); this.cyl(0.05, 0.05, 0.72, 0.9, 0.36, -1.6, M.chrome, 12);
    this.light('commons', 0xffe4c4, 3.2, 7, 0, 2.6, -1.0);
    this.strip(0.04, 0.03, 7.4, -2.2, H - 0.05, -1, M.stripWarm); this.strip(0.04, 0.03, 7.4, 2.2, H - 0.05, -1, M.stripWarm);
    // pipes along ceiling
    for (const x of [-1.2, -1.0]) { const p = this.cyl(0.05, 0.05, 8, x, H - 0.15, -1, M.chrome, 10); p.rotation.x = Math.PI / 2; }
    this.interact('bunk', -3.6, 0.8, 0.8, 1.6, 0.8, 3.4, { label: 'Bunk' });
  }

  // ---------------------------------------------------------------- corridor
  _corridor() {
    const M = this.M, H = 2.5;
    this.slab(-1.1, 1.1, 3, 6, -0.07, M.floor);
    this.slab(-1.1, 1.1, 3, 6, H + 0.07, M.wallDark);
    this.wall('z', -1.1, 3, 6, H, [], M.wallDark);
    this.wall('z', 1.1, 3, 6, H, [], M.wallDark);
    // fill around corridor ends
    for (const z of [3.6, 4.6, 5.6]) this.box(2.2, 0.12, 0.12, 0, H - 0.06, z, M.dark);
    for (const x of [-1.0, 1.0]) { const p = this.cyl(0.06, 0.06, 3, x, 2.2, 4.5, M.chrome, 10); p.rotation.x = Math.PI / 2; const p2 = this.cyl(0.04, 0.04, 3, x * 0.98, 0.3, 4.5, M.accent, 8); p2.rotation.x = Math.PI / 2; }
    this.strip(0.03, 0.03, 2.8, -1.02, 0.08, 4.5, M.stripTeal); this.strip(0.03, 0.03, 2.8, 1.02, 0.08, 4.5, M.stripTeal);
    // junction box (fire site)
    this.box(0.12, 0.7, 0.6, 1.0, 1.3, 4.6, M.wallDark);
    this.junction = this.box(0.02, 0.5, 0.4, 0.93, 1.3, 4.6, M.accent);
    this.firePos = new THREE.Vector3(0.85, 1.2, 4.6);
    this.light('corridor', 0xcfe6ff, 1.8, 4.5, 0, 2.3, 4.5);
    this._door(0, -5, 1.8, 2.35); this._door(0, 6, 1.4, 2.3); this._door(0, 3, 1.5, 2.3);
    this.interact('fire', 0.7, 1.2, 4.6, 0.8, 1.4, 1.2, { label: 'Fight the fire', hold: 4 });
  }
  _door(x, z, w, h) {
    const M = this.M;
    const L = this.box(w / 2, h, 0.08, x - w / 4, h / 2, z, M.wallDark); const R = this.box(w / 2, h, 0.08, x + w / 4, h / 2, z, M.wallDark);
    const sL = this.box(0.04, h - 0.2, 0.1, x - 0.02, h / 2, z, M.accent); L.add(sL); sL.position.set(w / 4 - 0.02, 0, 0);
    this.doors.push({ L, R, x, z, w, open: 0 });
  }

  // ---------------------------------------------------------------- engineering
  _engineering() {
    const M = this.M, H = 4.6;
    this.slab(-5.5, 5.5, 6, 18, -0.07, M.floor);
    this.slab(-5.5, 5.5, 6, 18, H + 0.07, M.wallDark);
    this.wall('z', -5.5, 6, 18, H, [], M.wallDark);
    this.wall('z', 5.5, 6, 18, H, [[7.0, 8.0, 1.6, 2.4]], M.wallDark);
    this.wall('x', 6, -5.5, 5.5, H, [[-0.75, 0.75, 0, 2.3]], M.wallDark);
    this.wall('x', 18, -5.5, 5.5, H, [], M.wallDark);
    { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 0.8), M.glass); m.position.set(5.48, 2.0, 7.5); m.rotation.y = -Math.PI / 2; m.userData.noShadow = true; this.interior.add(m); }
    // ribs
    for (let z = 7; z <= 17; z += 2.5) { this.box(0.3, H, 0.3, -5.3, H / 2, z, M.dark); this.box(0.3, H, 0.3, 5.3, H / 2, z, M.dark); this.box(10.6, 0.3, 0.3, 0, H - 0.15, z, M.dark); }

    // reactor vessel
    const R = new THREE.Group(); R.position.set(0, 0, 13); this.interior.add(R); this.reactorGroup = R;
    const vessel = (r, h, y, mat) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 48), mat); m.position.y = y; R.add(m); return m; };
    vessel(1.5, 0.6, 0.3, M.dark); vessel(1.5, 0.6, H - 0.3, M.dark);
    vessel(1.25, 0.5, 1.0, M.chrome); vessel(1.25, 0.5, H - 1.0, M.chrome);
    // glass column with core
    const coreMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPower: { value: 0 }, uTemp: { value: 0 } },
      vertexShader: LOGV_PARS + `varying vec3 vP; varying vec3 vN; varying vec3 vV; void main(){ vP=position; vN=normalize(normalMatrix*normal); vec4 mv=modelViewMatrix*vec4(position,1.0); vV=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; ${LOGV} }`,
      fragmentShader: LOGF_PARS + NOISE + `uniform float uTime; uniform float uPower; uniform float uTemp; varying vec3 vP; varying vec3 vN; varying vec3 vV;
        void main(){ ${LOGF}
          float a=atan(vP.z,vP.x);
          float n=fbm3(vec3(a*2.0, vP.y*1.6-uTime*0.7, uTime*0.2));
          float rods=smoothstep(0.85,1.0,abs(sin(a*6.0)));
          float f=pow(max(0.0,dot(normalize(vN),normalize(vV))),1.5);
          vec3 cher=vec3(0.15,0.55,1.6);
          vec3 hot=vec3(1.6,0.6,0.2);
          vec3 c=mix(cher,hot,smoothstep(0.75,1.0,uTemp));
          float e=uPower*(0.65+0.5*n)*(0.5+0.8*f) + rods*0.15*uPower;
          gl_FragColor=vec4(c*e*2.2 + vec3(0.02,0.03,0.04),1.0); }`,
    });
    this.coreMat = coreMat;
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, H - 2.6, 48, 8, true), coreMat); core.position.y = H / 2; R.add(core); core.userData.noShadow = true;
    const glassC = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, H - 2.5, 48, 1, true), M.glass); glassC.position.y = H / 2; R.add(glassC); glassC.userData.noShadow = true;
    for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2; const b = new THREE.Mesh(new THREE.BoxGeometry(0.12, H - 2.5, 0.12), M.trim); b.position.set(Math.cos(a) * 1.2, H / 2, Math.sin(a) * 1.2); R.add(b); }
    // railing
    const rail = new THREE.Mesh(new THREE.TorusGeometry(2.1, 0.035, 8, 96), M.chrome); rail.rotation.x = Math.PI / 2; rail.position.y = 1.05; R.add(rail);
    const rail2 = rail.clone(); rail2.position.y = 0.55; R.add(rail2);
    for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; const p = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.05, 8), M.chrome); p.position.set(Math.cos(a) * 2.1, 0.525, Math.sin(a) * 2.1); R.add(p); }
    // floor ring glow
    const fr = new THREE.Mesh(new THREE.RingGeometry(1.55, 1.62, 96), this.M.stripTeal); fr.rotation.x = -Math.PI / 2; fr.position.y = 0.01; R.add(fr); fr.userData.noShadow = true;
    this.reactorLight = this.light('eng', 0x4fa8ff, 0, 12, 0, 2.3, 13);

    // coolant pipes to pumps
    const pipe = (x0, y0, z0, x1, y1, z1, r, mat = M.chrome) => {
      const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1);
      const len = a.distanceTo(b); const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 16), mat);
      m.position.copy(a).add(b).multiplyScalar(0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()); this.interior.add(m); return m;
    };
    this.pumpParts = {};
    for (const [id, z] of [['A', 10.45], ['B', 15.55]]) {
      const g = new THREE.Group(); g.position.set(3.1, 0, z); this.interior.add(g);
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.7, 1.3, 32), M.wallDark); body.position.y = 0.65; g.add(body);
      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.9, 24), M.accent); motor.position.y = 1.75; g.add(motor);
      const fan = new THREE.Mesh(new THREE.CylinderGeometry(0.43, 0.43, 0.08, 6), M.dark); fan.position.y = 2.25; g.add(fan);
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 0.3, 0.3) })); lamp.position.set(-0.64, 1.1, 0); g.add(lamp);
      const label = labelPlane('PUMP ' + id); label.position.set(-0.71, 0.7, 0); label.rotation.y = -Math.PI / 2; g.add(label);
      this.pumpParts[id] = { fan, lamp, body };
      pipe(3.1, 0.65, z, 1.3, 0.65, 13 + (z < 13 ? -0.7 : 0.7), 0.16);
      pipe(3.1, 2.25, z, 3.1, 4.4, z, 0.12);
    }
    // overhead loop to radiators
    pipe(3.1, 4.3, 10.45, 3.1, 4.3, 17.9, 0.14); pipe(-3.5, 4.3, 6.2, -3.5, 4.3, 17.9, 0.14, M.accent);
    pipe(0, H - 0.8, 13, 3.1, 4.3, 13, 0.18);
    // bleed valve wheel (pump A)
    this.valveWheel = new THREE.Group(); this.valveWheel.position.set(5.25, 1.45, 10.45); this.interior.add(this.valveWheel);
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.03, 10, 40), new THREE.MeshStandardMaterial({ color: 0xd23a26, roughness: 0.4, metalness: 0.3 })); wheel.rotation.y = Math.PI / 2; this.valveWheel.add(wheel);
    for (let i = 0; i < 3; i++) { const sp = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.5, 0.02), M.chrome); sp.rotation.x = i * Math.PI / 3; this.valveWheel.add(sp); }
    pipe(5.4, 1.45, 10.45, 3.7, 1.0, 10.45, 0.07);
    this.interact('valveA', 4.95, 1.45, 10.45, 0.7, 0.8, 0.8, { label: 'Bleed pump A', hold: 3.5 });

    // breaker cabinet (port)
    this.box(0.7, 2.2, 2.8, -5.05, 1.1, 9.7, M.wallDark);
    this.box(0.04, 2.0, 2.6, -4.69, 1.1, 9.7, M.trim, this.interior, { uv: false });
    const brkLabel = labelPlane('MAIN BREAKERS', 1.1); brkLabel.position.set(-4.66, 2.0, 9.7); brkLabel.rotation.y = Math.PI / 2; this.interior.add(brkLabel);
    this.breakers = {};
    for (const [b, z] of [['A', 9.1], ['B', 10.3]]) {
      const base = this.box(0.08, 0.5, 0.3, -4.64, 1.25, z, M.dark);
      const handle = new THREE.Group(); handle.position.set(-4.58, 1.25, z); this.interior.add(handle);
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 0.12), M.accent); h.position.x = 0.11; handle.add(h);
      const lampG = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 0.3, 0.3) })); lampG.position.set(-4.62, 1.62, z); this.interior.add(lampG);
      const lab = labelPlane('BUS ' + b, 0.36); lab.position.set(-4.63, 0.88, z); lab.rotation.y = Math.PI / 2; this.interior.add(lab);
      this.breakers[b] = { handle, lamp: lampG };
      this.interact('breaker' + b, -4.55, 1.25, z, 0.5, 0.8, 0.5, { label: 'Breaker ' + b });
    }
    // local console
    this.box(0.7, 1.0, 2.6, -5.1, 0.5, 14.3, M.dark);
    this.engLocalScreen = this.screen(2.2, 1.2, -5.38, 1.9, 14.3, Math.PI / 2, 0, [768, 420]);
    this.box(0.04, 1.3, 2.32, -5.4, 1.9, 14.3, M.trim, this.interior, { uv: false });
    this.interact('engLocal', -4.6, 1.2, 14.3, 1.0, 1.6, 2.6, { label: 'Reactor control panel' });
    // battery racks
    for (let i = 0; i < 3; i++) {
      this.box(0.75, 2.4, 0.55, -4.95 + i * 0.0, 1.2, 16.8 + i * 0.4 - 0.4, M.wallDark);
    }
    this.battLeds = [];
    for (let r = 0; r < 6; r++) for (let c = 0; c < 4; c++) { const l = this.box(0.02, 0.04, 0.04, -4.56, 0.6 + r * 0.3, 16.2 + c * 0.35, M.ledG, this.interior, { uv: false }); l.userData.noShadow = true; this.battLeds.push(l); }
    // radiator manual drive (aft wall)
    this.box(1.2, 1.4, 0.4, 3.0, 1.3, 17.75, M.wallDark);
    this.crank = new THREE.Group(); this.crank.position.set(3.0, 1.3, 17.5); this.interior.add(this.crank);
    const cw = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.035, 10, 40), M.accent); this.crank.add(cw);
    const ch = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.25, 8), M.chrome); ch.rotation.x = Math.PI / 2; ch.position.set(0.28, 0, -0.12); this.crank.add(ch);
    const crankLab = labelPlane('RADIATOR MANUAL DRIVE', 1.0); crankLab.position.set(3.0, 2.15, 17.54); crankLab.rotation.y = Math.PI; this.interior.add(crankLab);
    this.interact('crank', 3.0, 1.3, 17.3, 1.0, 1.2, 0.6, { label: 'Crank radiator wing', hold: 6 });
    // scanned props: the room should feel worked in
    this.prop('toolcart', -4.45, 0, 7.25, Math.PI / 2, 1.0);
    this.prop('toolchest', -5.1, 0, 12.6, Math.PI / 2, 1.0);
    this.prop('powerbox', -5.2, 1.55, 12.6, Math.PI / 2, 1.0);
    this.prop('rack', 5.0, 0, 13.0, -Math.PI / 2, 1.0);
    this.prop('crate', 4.95, 0, 8.55, -Math.PI / 2 + 0.1, 1.2); this.prop('crate', 4.95, 0.31, 8.6, -Math.PI / 2 - 0.08, 1.2);
    this.prop('bin', 4.75, 0, 9.14, -Math.PI / 2 - 0.25, 1.0);
    this.prop('milcrate', -1.5, 0, 17.22, Math.PI, 1.0);
    this.prop('lpg', 2.02, 0, 17.6, 0.4, 1.0); this.prop('lpg', 1.42, 0, 17.5, 2.1, 1.0);
    this.prop('pipes', 0.2, 1.0, 17.78, Math.PI, 1.0);
    this.prop('ubox2', -3.5, 0, 6.28, 0, 1.0); this.prop('ubox1', 3.25, 0, 6.28, 0, 1.0);
    this.prop('duct', -4.35, 3.55, 11.2, Math.PI / 2, 0.55); this.prop('duct', -4.35, 3.55, 13.5, Math.PI / 2, 0.55);
    // lights: cool fill + red emergency
    this.light('eng', 0xd8e8ff, 3.5, 10, -2.5, 4.2, 9);
    this.light('eng', 0xd8e8ff, 3.5, 10, -2.5, 4.2, 16.5);
    this.light('eng', 0xffd0a0, 2, 7, 3.5, 3.5, 8);
    for (let z = 7; z <= 17; z += 2.5) { this.strip(0.05, 0.05, 1.6, -5.12, 3.6, z + 1.25, M.stripTeal); this.strip(0.05, 0.05, 1.6, 5.12, 3.6, z + 1.25, M.stripTeal); }
    // rotating beacons for alarms
    this.beacons = [];
    for (const [x, y, z] of [[0, 3.05, -5.2], [0, 2.35, 3.15], [-4.9, 4.3, 7], [4.9, 4.3, 17]]) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.1, 0.14, 12), M.stripRed); b.position.set(x, y, z); b.userData.noShadow = true; this.interior.add(b);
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
      const near = player && Math.abs(player.pos.z - d.z) < 2.2 && Math.abs(player.pos.x - d.x) < 1.6;
      const target = near ? 1 : 0;
      const prev = d.open;
      d.open += (target - d.open) * Math.min(1, dt * 6);
      d.L.position.x = d.x - d.w / 4 - d.open * d.w * 0.48;
      d.R.position.x = d.x + d.w / 4 + d.open * d.w * 0.48;
      if (this.onDoor && ((prev < 0.05 && d.open >= 0.05) || (prev > 0.95 && d.open <= 0.95))) this.onDoor(d);
    }
    // reactor
    const p = sys.reactorMW / 110;
    this.coreMat.uniforms.uTime.value = t;
    this.coreMat.uniforms.uPower.value += (Math.min(1.3, p) - this.coreMat.uniforms.uPower.value) * Math.min(1, dt * 2);
    this.coreMat.uniforms.uTemp.value = Math.max(0, (sys.coreK - 700) / 500);
    this.reactorLight.intensity = 2 + p * 120;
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
    this.throttleLever.rotation.x = -0.6 + sys.throttleCmd * 1.2;
    // RCS puffs
    for (const r of this.rcs) {
      if (r.life > 0) { r.life -= dt * 2.2; r.puff.material.opacity = Math.max(0, r.life) * 0.5; r.puff.scale.setScalar(0.5 + (1 - r.life) * 3); }
      else r.puff.material.opacity = 0;
    }
    for (const l of this.extLights) { const on = l.mode === 0 ? 1 : ((t % 1.7) < 0.07 ? 1 : 0.0); l.m.material.color.copy(l.c).multiplyScalar(on || 0.02); }
    // hologram
    this.holo.rotation.y += dt * 0.12;
    this.holoPlanet.material.uniforms.uTime.value = t;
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
class RoundedBox extends THREE.BufferGeometry {
  constructor(w, h, d) {
    super();
    const g = new THREE.BoxGeometry(w, h, d, 6, 6, 6);
    const p = g.attributes.position, v = new THREE.Vector3();
    const r = Math.min(w, h, d) * 0.35, hw = w / 2 - r, hh = h / 2 - r, hd = d / 2 - r;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const c = new THREE.Vector3(Math.max(-hw, Math.min(hw, v.x)), Math.max(-hh, Math.min(hh, v.y)), Math.max(-hd, Math.min(hd, v.z)));
      const n = v.clone().sub(c); if (n.lengthSq() > 0) n.setLength(r); v.copy(c).add(n);
      p.setXYZ(i, v.x, v.y, v.z);
    }
    g.computeVertexNormals();
    this.copy(g);
  }
}
function gratingTexture() {
  const s = 512, c = document.createElement('canvas'); c.width = c.height = s; const g = c.getContext('2d');
  g.fillStyle = '#3a3e42'; g.fillRect(0, 0, s, s);
  const img = g.getImageData(0, 0, s, s), d = img.data;
  for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 18; d[i] += n; d[i + 1] += n; d[i + 2] += n; }
  g.putImageData(img, 0, 0);
  g.fillStyle = '#1d2023';
  for (let y = 0; y < s; y += 32) for (let x = 0; x < s; x += 32) { g.fillRect(x + 4, y + 4, 24, 3); g.fillRect(x + 4, y + 12, 24, 3); g.fillRect(x + 4, y + 20, 24, 3); }
  g.strokeStyle = '#55595d'; g.lineWidth = 3; g.strokeRect(1, 1, s - 2, s - 2);
  g.strokeStyle = '#26292c'; g.lineWidth = 2; g.beginPath(); g.moveTo(s / 2, 0); g.lineTo(s / 2, s); g.moveTo(0, s / 2); g.lineTo(s, s / 2); g.stroke();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  return t;
}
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
