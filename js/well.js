// The things that live around the hole. None of them fly like the swarm:
//  · Scythes: black crescents in line astern, raking past at 600 m/s and carving wide turns back
//  · Lanterns: crystals in pairs, a beam strung between them, the pair turning like a blade
//  · Brood: little seed-cells that cling to the hull and drag you down the well; roll to shake them
import * as THREE from 'three';
import { Trail } from './fx.js';
import { loadGLTF } from './materials.js';
import { shipModel } from './ships.js';
import { gravityAt, BH_POS } from './blackhole.js';
import { LOGV_PARS, LOGV, LOGF_PARS, LOGF } from './shaders.js';

const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tv3 = new THREE.Vector3(), tq = new THREE.Quaternion(), tm = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0), Y = new THREE.Vector3(0, 1, 0);
const C = (r, g, b) => new THREE.Color(r, g, b);

export const WELL = {
  scythe: {
    name: 'Scythe', model: 'e_scythe', len: 34, rotY: 0, radius: 12, hp: 60, speed: 600, turn: 1.15, score: 25, big: true,
    gun: { rate: 0.55, burst: 3, gap: 0.07, dmg: 5, speed: 950, spread: 0.03, range: 1100, cone: 0.14, life: 2, color: C(4.5, 2.2, 6.5), len: 24, w: 0.6 },
    snd: ['beam_tr', 1.35], trail: C(0.9, 0.6, 2.0), trailW: 1.3, engine: [0, 0, 15],
  },
  lantern: {
    name: 'Lantern', model: 'e_lantern', len: 40, radius: 18, hp: 150, score: 40, big: true,
    gun: { dmg: 10, speed: 360, spread: 0.01, range: 2400, life: 7, color: C(3.2, 1.2, 6.5), len: 9, w: 3.6 },
    snd: ['pulse', 0.55],
  },
  brood: {
    name: 'Brood', model: 'e_brood', len: 11, radius: 9, hp: 12, score: 6, speed: 240,
    trail: C(2.2, 1.0, 0.25), trailW: 0.7, engine: [0, 0, 0],
  },
};

let glowTex = null;
export function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(255,255,255,0.55)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.12)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return (glowTex = new THREE.CanvasTexture(c));
}
export function glowSprite(color, size) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
  s.scale.setScalar(size); return s;
}

// ---------------------------------------------------------------- the cell material (geode and brood)
// pale shell from the scan's vertex colours; the yellow pods glow by themselves, the blue maw when it wakes
export function cellMaterial(uni, o = {}) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: o.roughness ?? 0.38, metalness: 0.0, envMapIntensity: 0.6 });
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, uni);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vM;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvM = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTime, uHit, uRage, uFade, uMaw, uPod; uniform vec4 uDead[7]; varying vec3 vM;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        vec3 vc = vColor.rgb;
        float pod = smoothstep(0.1, 0.35, vc.r + vc.g * 0.3 - vc.b * 1.3);
        float maw = smoothstep(0.14, 0.32, vc.b - vc.r) * (1.0 - pod);
        float dim = 1.0;
        for (int i = 0; i < 7; i++) if (uDead[i].w > 0.0) dim *= smoothstep(uDead[i].w * 0.8, uDead[i].w * 1.6, distance(vM, uDead[i].xyz));
        float beat = 0.7 + 0.3 * sin(uTime * 2.3 + vM.x * 7.0 + vM.y * 5.0);
        totalEmissiveRadiance += vec3(3.4, 1.4, 0.3) * pod * dim * beat * uPod * (1.0 + uHit * 1.8);
        totalEmissiveRadiance += vec3(0.35, 1.5, 2.8) * maw * uMaw * (0.8 + 0.2 * sin(uTime * 11.0 + vM.y * 30.0));
        float crack = smoothstep(0.82, 0.55, vc.g) * (1.0 - pod);
        totalEmissiveRadiance += vec3(3.0, 0.8, 0.15) * uRage * crack * (0.55 + 0.45 * sin(uTime * 6.0 + vM.y * 24.0 + vM.x * 9.0));
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.85, 0.7) * 0.07;
        totalEmissiveRadiance *= uFade;`);
  };
  return m;
}
export function cellUniforms() {
  return {
    uTime: { value: 0 }, uHit: { value: 0 }, uRage: { value: 0 }, uFade: { value: 1 }, uMaw: { value: 0 }, uPod: { value: 1 },
    uDead: { value: Array.from({ length: 7 }, () => new THREE.Vector4()) },
  };
}
// a glTF baked to float geometry in model space (undoes quantization), colour attribute kept
export async function bakedParts(name) {
  const g = await loadGLTF(name); g.scene.updateMatrixWorld(true);
  const parts = [];
  g.scene.traverse(o => {
    if (!o.isMesh) return;
    const src = o.geometry, geo = new THREE.BufferGeometry();
    for (const n of ['position', 'normal', 'color']) {
      const a = src.getAttribute(n); if (!a) continue;
      const k = n === 'color' ? 3 : a.itemSize, arr = new Float32Array(a.count * k);
      for (let i = 0; i < a.count; i++) for (let j = 0; j < k; j++) arr[i * k + j] = a.getComponent(i, j);
      geo.setAttribute(n, new THREE.BufferAttribute(arr, k));
    }
    if (src.index) geo.setIndex(Array.from(src.index.array));
    geo.applyMatrix4(o.matrixWorld);
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    parts.push(geo);
  });
  return parts;
}

// ---------------------------------------------------------------- beams: a soft-edged cylinder of light
function beamMat(color, pow) {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uK: { value: 1 }, uTime: { value: 0 }, uLen: { value: 100 }, uPow: { value: pow } },
    vertexShader: LOGV_PARS + `varying vec3 vN, vV; varying float vY;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); vY = position.y; gl_Position = projectionMatrix * mv;` + LOGV + `}`,
    fragmentShader: LOGF_PARS + `uniform vec3 uColor; uniform float uK, uTime, uLen, uPow; varying vec3 vN, vV; varying float vY;
      void main() {
        float f = pow(abs(dot(normalize(vN), normalize(vV))), uPow);
        float s = 0.78 + 0.22 * sin(vY * uLen * 0.045 - uTime * 38.0) * sin(vY * uLen * 0.011 + uTime * 9.0);
        float ends = smoothstep(0.0, 0.015, vY) * smoothstep(1.0, 0.985, vY);
        gl_FragColor = vec4(uColor * f * s * uK * ends, 1.0);` + LOGF + `}`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide,
  });
}
const BEAM_GEO = new THREE.CylinderGeometry(1, 1, 1, 18, 1, true).translate(0, 0.5, 0);
export class Beam {
  constructor(scene, color, width, endK = 7) {
    this.width = width; this.scene = scene;
    this.core = new THREE.Mesh(BEAM_GEO, beamMat(new THREE.Color(1, 1, 1).lerp(color, 0.35).multiplyScalar(2.2), 4));
    this.halo = new THREE.Mesh(BEAM_GEO, beamMat(color, 1.6));
    this.obj = new THREE.Group(); this.obj.add(this.halo, this.core);
    this.core.scale.set(0.32, 1, 0.32); this.halo.scale.set(1, 1, 1);
    for (const m of [this.core, this.halo]) { m.frustumCulled = false; m.renderOrder = 5; }
    this.obj.visible = false; scene.add(this.obj);
    this.ends = [glowSprite(color, width * endK), glowSprite(color, width * endK)];
    for (const e of this.ends) { e.visible = false; scene.add(e); }
  }
  set(a, b, k, t, wk = 1) {
    const d = tv.copy(b).sub(a), L = d.length();
    this.obj.visible = k > 0.01;
    for (const e of this.ends) e.visible = this.obj.visible;
    if (!this.obj.visible) return;
    this.obj.position.copy(a);
    this.obj.quaternion.setFromUnitVectors(Y, d.divideScalar(Math.max(1e-3, L)));
    const w = this.width * wk;
    this.obj.scale.set(w, L, w);
    for (const m of [this.core, this.halo]) { const u = m.material.uniforms; u.uK.value = k; u.uTime.value = t; u.uLen.value = L; }
    this.ends[0].position.copy(a); this.ends[1].position.copy(b);
    for (const e of this.ends) e.material.opacity = Math.min(1, k);
  }
  hide() { this.obj.visible = false; for (const e of this.ends) e.visible = false; }
  dispose() {
    this.scene.remove(this.obj, ...this.ends);
    this.core.material.dispose(); this.halo.material.dispose(); for (const e of this.ends) e.material.dispose();
  }
}
// distance from p to segment a-b
export function segDist(p, a, b) {
  const ab = tv3.copy(b).sub(a), t = THREE.MathUtils.clamp(tv2.copy(p).sub(a).dot(ab) / Math.max(1e-6, ab.lengthSq()), 0, 1);
  return tv2.copy(a).addScaledVector(ab, t).distanceTo(p);
}

// ---------------------------------------------------------------- models
let models = null;
export function loadWellModels(envMap) {
  if (models) return models;
  const lantern = shipModel('e_lantern', WELL.lantern.len, 0, envMap).then(T => {
    T.traverse(o => {
      if (!o.isMesh) return;
      const m = o.material; m.emissive = new THREE.Color(1, 1, 1); m.emissiveMap = m.map; m.emissiveIntensity = 1.3; m.roughness = 0.15; m.needsUpdate = true;
      o.castShadow = false;
    });
    return T;
  });
  const brood = bakedParts('e_brood').then(parts => {
    const uni = cellUniforms(); uni.uPod.value = 1.6;
    const mat = cellMaterial(uni, { roughness: 0.5 }); mat.envMap = envMap || null;
    const T = new THREE.Group();
    for (const g of parts) { const m = new THREE.Mesh(g, mat); m.scale.setScalar(WELL.brood.len / 2); T.add(m); }
    T.userData.uni = uni;
    return T;
  });
  return (models = Promise.all([shipModel('e_scythe', WELL.scythe.len, 0, envMap), lantern, brood]).then(([scythe, lantern, brood]) => ({ scythe, lantern, brood })));
}

// ---------------------------------------------------------------- common body
class Thing {
  constructor(scene, type, model) {
    this.type = type; this.def = WELL[type];
    this.obj = new THREE.Group(); this.obj.add(model); scene.add(this.obj);
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3(); this.quat = new THREE.Quaternion();
    this.trail = new Trail(scene, 20, this.def.trailW || 0.5, this.def.trail || C(0, 0, 0));
    if (!this.def.trail) this.trail.intensity = 0;
    this.hp = this.def.hp; this.dead = false; this.hitT = 0; this.spawnT = 0.7; this.seed = Math.random() * 100;
  }
  get forward() { return tv3.set(0, 0, -1).applyQuaternion(this.quat); }
  _place() {
    this.obj.position.copy(this.pos); this.obj.quaternion.copy(this.quat);
    const s = this.spawnT > 0 ? 1 - this.spawnT / 0.7 : 1; this.obj.scale.setScalar(Math.max(0.05, s));
    this.obj.updateMatrixWorld();
  }
  dispose() { this.obj.parent && this.obj.parent.remove(this.obj); this.trail.dispose(); }
}

// ---------------------------------------------------------------- scythes
export class Train {
  constructor() { this.members = []; this.hist = []; this.gap = 0.3; this._s = { p: new THREE.Vector3(), v: new THREE.Vector3() }; }
  leader() { return this.members.find(m => !m.dead); }
  slotOf(m) { let s = 0; for (const x of this.members) { if (x === m) return s; if (!x.dead) s++; } return s; }
  record(p, v, t) {
    this.hist.push({ p: p.clone(), v: v.clone(), t });
    while (this.hist.length > 600 || (this.hist.length && this.hist[0].t < t - 5)) this.hist.shift();
  }
  sample(t) {
    const h = this.hist; if (h.length < 2 || h[0].t > t) return null;
    for (let i = h.length - 1; i > 0; i--) if (h[i - 1].t <= t) {
      const a = h[i - 1], b = h[i], k = Math.min(1, (t - a.t) / Math.max(1e-4, b.t - a.t));
      this._s.p.copy(a.p).lerp(b.p, k); this._s.v.copy(a.v).lerp(b.v, k); return this._s;
    }
    return null;
  }
}
// a train of n, strung out behind pos along dir (already flying)
export function makeTrain(scene, model, n, pos, dir, now) {
  const T = new Train(), sp = WELL.scythe.speed;
  for (let i = 0; i < n; i++) {
    const s = new Scythe(scene, model.clone(), T);
    s.pos.copy(pos).addScaledVector(dir, -i * T.gap * sp); s.vel.copy(dir).multiplyScalar(sp);
    tm.lookAt(s.pos, tv.copy(s.pos).add(dir), UP); s.quat.setFromRotationMatrix(tm);
    s.trail.reset(s.pos); s.spawnT = 0.7 + i * 0.12;
    T.members.push(s);
  }
  for (let k = 40; k >= 0; k--) { const t = now - k * 0.05; T.record(tv2.copy(pos).addScaledVector(dir, -k * 0.05 * sp), tv.copy(dir).multiplyScalar(sp), t); }
  return T.members;
}
export class Scythe extends Thing {
  constructor(scene, model, train) {
    super(scene, 'scythe', model); this.train = train;
    this.state = 'attack'; this.stateT = 0; this.carve = new THREE.Vector3(); this.side = new THREE.Vector3().randomDirection();
    this.fireT = 1 + Math.random() * 1.5; this.burst = 0; this.burstT = 0; this.prevDir = new THREE.Vector3(0, 0, -1); this.bankUp = new THREE.Vector3(0, 1, 0);
  }
  update(dt, w) {
    const d = this.def, P = w.player, T = this.train;
    this.stateT += dt; this.hitT = Math.max(0, this.hitT - dt); this.spawnT = Math.max(0, this.spawnT - dt);
    const toP = tv.copy(P.pos).sub(this.pos), dist = toP.length();
    if (T.leader() === this) {
      const goal = tv2;
      if (this.state === 'attack') {
        // rake past the player: aim at a point a little to one side of where they'll be
        goal.copy(P.pos).addScaledVector(P.vel, Math.min(1.2, dist / (d.speed + 300))).addScaledVector(this.side, Math.min(120, dist * 0.12)).sub(this.pos);
        if (dist < 170 || this.stateT > 14) {
          this.state = 'carve'; this.stateT = 0;
          this.carve.randomDirection().cross(this.vel).normalize();
        }
      } else {
        // the carve: a long held turn about one axis, out and back around
        goal.copy(this.vel).applyAxisAngle(this.carve, 0.7);
        if (this.stateT > 2.8 + (this.seed % 1.4)) { this.state = 'attack'; this.stateT = 0; this.side.randomDirection(); }
      }
      const speed = d.speed * (dist > 2600 ? 1.3 : 1);
      const want = goal.normalize(), cur = tv3.copy(this.vel).normalize();
      const ang = Math.acos(THREE.MathUtils.clamp(cur.dot(want), -1, 1)), maxA = (this.state === 'carve' ? 0.95 : d.turn) * dt;
      if (ang > 1e-4) cur.lerp(want, Math.min(1, maxA / ang)).normalize();
      this.vel.copy(cur).multiplyScalar(speed);
      this.pos.addScaledVector(this.vel, dt);
      T.record(this.pos, this.vel, w.time);
    } else {
      // line astern: fly the leader's path, a beat behind the one in front
      const s = T.sample(w.time - T.slotOf(this) * T.gap);
      if (s) {
        this.vel.lerp(s.v, 1 - Math.exp(-6 * dt));
        this.pos.addScaledVector(this.vel, dt).lerp(s.p, 1 - Math.exp(-2.5 * dt));
      } else this.pos.addScaledVector(this.vel, dt);
    }
    // face along the path, banked into the turn
    const dir = tv2.copy(this.vel).normalize();
    const turn = tv3.copy(dir).sub(this.prevDir).divideScalar(Math.max(1e-3, dt)); this.prevDir.copy(dir);
    this.bankUp.lerp(tv.copy(UP).addScaledVector(turn, 2.2).normalize(), 1 - Math.exp(-5 * dt)).normalize();
    tm.lookAt(this.pos, tv.copy(this.pos).add(dir), this.bankUp); tq.setFromRotationMatrix(tm);
    this.quat.slerp(tq, 1 - Math.exp(-10 * dt));
    this._place();
    this.trail.push(tv.set(...d.engine).applyMatrix4(this.obj.matrixWorld), dt, 0.025);
    // needles on the way in
    this.fireT -= dt;
    if (this.burst > 0) { this.burstT -= dt; if (this.burstT <= 0) { this.burst--; this.burstT = d.gun.gap; w.enemyFire(this); } }
    else if (this.fireT <= 0 && this.state === 'attack' && dist < d.gun.range && dist > 150 && this.spawnT <= 0) {
      if (this.forward.dot(tv.copy(P.pos).sub(this.pos).normalize()) > Math.cos(d.gun.cone)) { this.burst = d.gun.burst; this.burstT = 0; this.fireT = 1 / d.gun.rate * (0.7 + Math.random() * 0.6) * w.fireScale; }
    }
  }
}

// ---------------------------------------------------------------- lanterns
export class LanternPair {
  constructor(scene, mid, axis, sep = 700) {
    this.mid = mid.clone(); this.mv = new THREE.Vector3(); this.axis = axis.clone().normalize();
    this.e1 = new THREE.Vector3().randomDirection().cross(this.axis).normalize();
    this.sep = sep; this.omega = (Math.random() < 0.5 ? -1 : 1) * 0.34; this.t = -1; this.warm = 0;
    this.beam = new Beam(scene, C(1.6, 0.7, 4.2), 9);
    this.members = [];
  }
  step(dt, w) {
    if (this.t === w.time) return; this.t = w.time;
    const P = w.player, alive = this.members.filter(m => !m.dead);
    if (!alive.length) { this.beam.hide(); return; }
    const toP = tv.copy(P.pos).sub(this.mid), dist = toP.length(); toP.divideScalar(Math.max(1, dist));
    if (alive.length === 2) {
      // close in until the player sits inside the blade's sweep, then hang there
      const sp = THREE.MathUtils.clamp((dist - 230) * 0.35, -50, 150);
      this.mv.lerp(tv2.copy(toP).multiplyScalar(sp), 1 - Math.exp(-0.8 * dt));
      this.mid.addScaledVector(this.mv, dt);
      // keep the player in the plane of the turn
      this.axis.addScaledVector(toP, -this.axis.dot(toP) * Math.min(1, dt * 0.6)).normalize();
      this.e1.applyAxisAngle(this.axis, this.omega * dt);
      this.e1.addScaledVector(this.axis, -this.e1.dot(this.axis)).normalize();
      const [a, b] = this.members;
      a.goal.copy(this.mid).addScaledVector(this.e1, this.sep / 2);
      b.goal.copy(this.mid).addScaledVector(this.e1, -this.sep / 2);
      const ready = this.members.every(m => m.spawnT <= 0);
      this.warm = ready ? Math.min(1, this.warm + dt / 1.6) : 0;
      const k = this.warm < 1 ? 0.15 + 0.15 * Math.sin(w.time * 40) * this.warm : 1;
      this.beam.set(a.pos, b.pos, k, w.time, this.warm < 1 ? 0.35 : 1);
      if (this.warm >= 1 && !P.dead && segDist(P.pos, a.pos, b.pos) < 14 + P.def.radius) w.beamHurt(70 * dt, tv.copy(b.pos).sub(a.pos).cross(this.axis));
    } else {
      // alone: it comes for you
      this.beam.hide();
      const m = alive[0], sp = THREE.MathUtils.clamp((dist - 480) * 0.4, -60, 170);
      this.mv.lerp(tv2.copy(toP).multiplyScalar(sp), 1 - Math.exp(-1 * dt));
      this.mid.addScaledVector(this.mv, dt);
      m.goal.copy(this.mid);
    }
  }
  dispose() { if (this.gone) return; this.gone = true; this.beam.dispose(); }
}
export function makePair(scene, model, mid, toward) {
  const axis = new THREE.Vector3().randomDirection(); axis.addScaledVector(toward, -axis.dot(toward)).normalize();
  const pair = new LanternPair(scene, mid, axis);
  for (let i = 0; i < 2; i++) {
    const l = new Lantern(scene, model.clone(), pair);
    l.pos.copy(mid).addScaledVector(pair.e1, (i ? -1 : 1) * pair.sep / 2); l.goal.copy(l.pos);
    pair.members.push(l);
  }
  return pair.members;
}
export class Lantern extends Thing {
  constructor(scene, model, pair) {
    super(scene, 'lantern', model); this.pair = pair; this.goal = new THREE.Vector3(); this.spawnT = 1.2;
    this.fireT = 2 + Math.random() * 2; this.spin = new THREE.Vector3().randomDirection(); this.prev = new THREE.Vector3();
    this.glow = glowSprite(C(1.4, 0.8, 3.2), 70); this.obj.add(this.glow);
  }
  get forward() { return tv3.copy(this._toP || tv3.set(0, 0, -1)); }
  update(dt, w) {
    const P = w.player;
    this.hitT = Math.max(0, this.hitT - dt); this.spawnT = Math.max(0, this.spawnT - dt);
    this.pair.step(dt, w);
    this.prev.copy(this.pos);
    this.pos.lerp(this.goal, 1 - Math.exp(-6 * dt));
    this.vel.copy(this.pos).sub(this.prev).divideScalar(Math.max(1e-3, dt));
    this.quat.multiply(tq.setFromAxisAngle(this.spin, dt * 0.5));
    this._place();
    this.glow.material.opacity = 0.5 + 0.3 * Math.sin(w.time * 3 + this.seed) + this.hitT * 3;
    // slow orbs, aimed: easy to see coming, hard to ignore
    this._toP = (this._toP || new THREE.Vector3()).copy(P.pos).sub(this.pos);
    const dist = this._toP.length(); this._toP.divideScalar(Math.max(1, dist));
    this.fireT -= dt;
    const alone = this.pair.members.some(m => m.dead);
    if (this.fireT <= 0 && dist < this.def.gun.range && this.spawnT <= 0) { this.fireT = (alone ? 1.3 : 3.2) * (0.8 + Math.random() * 0.4) * w.fireScale; w.enemyFire(this); }
  }
  dispose() { super.dispose(); this._gone = true; this.glow.material.dispose(); if (this.pair.members.every(m => m.dead || m._gone)) this.pair.dispose(); }
}

// ---------------------------------------------------------------- brood
// a loose cloud that drifts after you; one at a time a cell ripens (it glows hot), then darts straight
// at where you are. Read the glow, slip the dart. Shoot one and it bursts, and takes its neighbours with it.
export class Brood extends Thing {
  constructor(scene, model) {
    super(scene, 'brood', model);
    this.state = 'drift'; this.stateT = 0; this.wob = new THREE.Vector3().randomDirection(); this.spawnT = 0.4;
    this.aim = new THREE.Vector3(); this.passed = false; this.minD = 1e9;
    this.glow = glowSprite(C(3.4, 1.5, 0.35), 14); this.glow.material.opacity = 0.25; this.obj.add(this.glow);
    this.hold = new THREE.Vector3().randomDirection().multiplyScalar(170 + Math.random() * 120);
  }
  get ripe() { return this.state === 'ripen' || this.state === 'dart'; }
  update(dt, w) {
    const P = w.player, d = this.def;
    this.hitT = Math.max(0, this.hitT - dt); this.spawnT = Math.max(0, this.spawnT - dt); this.stateT += dt;
    // everything falls, them included
    gravityAt(tv.copy(this.pos).sub(BH_POS), tv2);
    if (this.state !== 'dart') this.vel.addScaledVector(tv2, dt);
    const toP = tv.copy(P.pos).sub(this.pos), dist = toP.length();
    if (this.state === 'drift') {
      // hang around the player at a few hundred metres, wobbling
      this.wob.applyAxisAngle(tv3.set(Math.sin(this.seed), 1, Math.cos(this.seed)).normalize(), dt * 1.3);
      const goal = tv2.copy(P.pos).add(this.hold).addScaledVector(this.wob, 22).sub(this.pos);
      const want = goal.multiplyScalar(0.9).clampLength(0, d.speed).add(P.vel);
      this.vel.addScaledVector(tv3.copy(want).sub(this.vel).clampLength(0, 260), dt);
      this.hold.applyAxisAngle(UP, dt * 0.25);
      if (this.stateT > 1.5 && dist < 520 && this.spawnT <= 0 && !P.dead && w.canRipen(this)) { this.state = 'ripen'; this.stateT = 0; w.onRipen && w.onRipen(this); }
    } else if (this.state === 'ripen') {
      // stop, swell, glow: it's coming
      this.vel.multiplyScalar(Math.exp(-3 * dt));
      if (this.stateT > 1.15) {
        this.state = 'dart'; this.stateT = 0; this.minD = 1e9; this.passed = false;
        const t = dist / 620;
        this.aim.copy(P.pos).addScaledVector(P.vel, t * 0.5).sub(this.pos).normalize();
        this.vel.copy(this.aim).multiplyScalar(620);
        w.onDart && w.onDart(this);
      }
    } else if (this.state === 'dart') {
      // straight, no steering: it goes where it went
      const r = 13 + P.def.radius;
      if (dist < r && !P.dead) { w.onBroodHit(this); return; }
      if (dist < this.minD) this.minD = dist; else if (!this.passed && this.minD < 70) { this.passed = true; w.onNearMiss && w.onNearMiss(); }
      if (this.stateT > 1.25) { this.state = 'drift'; this.stateT = -1.5; this.vel.multiplyScalar(0.25); }
    }
    this.pos.addScaledVector(this.vel, dt);
    tm.lookAt(this.pos, tv.copy(this.pos).add(this.vel), UP); tq.setFromRotationMatrix(tm);
    this.quat.slerp(tq, 1 - Math.exp(-4 * dt));
    // the tell: a hot swelling glow
    const k = this.state === 'ripen' ? Math.min(1, this.stateT / 1.15) : this.state === 'dart' ? 1 : 0;
    this.glow.material.opacity = 0.25 + 0.75 * k * (this.state === 'ripen' ? 0.7 + 0.3 * Math.sin(this.stateT * 40) : 1);
    this.glow.scale.setScalar(14 + 30 * k);
    this._place();
    if (this.state === 'ripen') this.obj.scale.multiplyScalar(1 + 0.25 * k);
    this.trail.intensity = this.state === 'dart' ? 2.2 : 0.6;
    this.trail.push(this.pos, dt, 0.03);
  }
  dispose() { super.dispose(); this.glow.material.dispose(); }
}
