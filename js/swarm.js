// The swarm: bioluminescent motes that fly as one murmuration. Hundreds share one instanced mesh.
// The flock body flows around a drifting leader through a breathing, folding shape; streams peel off,
// dive through the player and curl back. They live in the planet's shadow: sunlight slowly burns them.
import * as THREE from 'three';
import { loadGLTF } from './materials.js';

const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tv3 = new THREE.Vector3(), tm = new THREE.Matrix4(), tq = new THREE.Quaternion();
const Z = new THREE.Vector3(0, 0, -1), ZERO = new THREE.Vector3();
const MOTE_LEN = 5.5;
let proto = null;

// one mote geometry, in float, centred, nose along -Z, MOTE_LEN long
export async function loadMote() {
  if (proto) return proto;
  const g = await loadGLTF('e_mote'); g.scene.updateMatrixWorld(true);
  let mesh = null; g.scene.traverse(o => { if (o.isMesh && !mesh) mesh = o; });
  const src = mesh.geometry, geo = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv']) {
    const a = src.getAttribute(name); if (!a) continue;
    const arr = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) arr[i * a.itemSize + k] = a.getComponent(i, k);
    geo.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  if (src.index) geo.setIndex(Array.from(src.index.array));
  geo.applyMatrix4(mesh.matrixWorld);
  geo.computeBoundingBox(); const bb = geo.boundingBox, c = bb.getCenter(new THREE.Vector3()), sz = bb.getSize(new THREE.Vector3());
  geo.translate(-c.x, -c.y, -c.z); geo.scale(MOTE_LEN / Math.max(sz.x, sz.z), MOTE_LEN / Math.max(sz.x, sz.z), MOTE_LEN / Math.max(sz.x, sz.z));
  geo.rotateY(Math.PI);
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  const mat = mesh.material.clone();
  mat.emissive = new THREE.Color(0.25, 1.0, 0.85); mat.emissiveIntensity = 1.6;
  if (!mat.emissiveMap && mat.map) mat.emissiveMap = mat.map;
  proto = { geo, mat };
  return proto;
}

let glowTex = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return (glowTex = new THREE.CanvasTexture(c));
}

export class Flock {
  constructor(scene, n, center, { hue = 0.47, speed = 230, hp = 10, aggression = 1 } = {}) {
    this.scene = scene; this.n = n; this.speed = speed; this.aggr = aggression;
    this.mesh = new THREE.InstancedMesh(proto.geo, proto.mat, n);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    const col = new THREE.Color().setHSL(hue, 0.8, 0.6);
    for (let i = 0; i < n; i++) this.mesh.setColorAt(i, col);
    scene.add(this.mesh);
    // a glow sprite per mote: what you see of them from a kilometre away
    const gp = new Float32Array(n * 3);
    this.glowGeo = new THREE.BufferGeometry(); this.glowGeo.setAttribute('position', new THREE.BufferAttribute(gp, 3).setUsage(THREE.DynamicDrawUsage));
    this.glowCol = new THREE.Color().setHSL(hue, 0.9, 0.55).multiplyScalar(3.2);
    this.glow = new THREE.Points(this.glowGeo, new THREE.PointsMaterial({ map: glowTexture(), size: 14, sizeAttenuation: true, color: this.glowCol, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    this.glow.frustumCulled = false; scene.add(this.glow);

    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3);
    this.hp = new Float32Array(n).fill(hp); this.alive = new Uint8Array(n).fill(1); this.alive_n = n;
    this.mode = new Uint8Array(n); this.modeT = new Float32Array(n); this.hitT = new Float32Array(n);
    this.home = new Float32Array(n * 3); // each mote's place in the flock's shape (unit sphere, flattened)
    for (let i = 0; i < n; i++) {
      tv.randomDirection().multiplyScalar(Math.cbrt(Math.random()));
      this.home.set([tv.x, tv.y * 0.35, tv.z], i * 3);
      tv.multiplyScalar(60).add(center);
      this.pos.set([tv.x, tv.y, tv.z], i * 3);
    }
    this.leader = center.clone(); this.lvel = new THREE.Vector3();
    this.center = center.clone(); this.radius = 80; this.t = Math.random() * 100; this.streamT = 4 + Math.random() * 3;
    this.spin = new THREE.Quaternion(); this.spinAxis = new THREE.Vector3().randomDirection(); this.burn = 0;
    this.dead = false;
  }
  // w: { player, time, sunlit(p) -> 0..1, onRam(i, flock), onDie(pos, burnt) }
  update(dt, w) {
    if (this.dead) return;
    const P = w.player, n = this.n, p = this.pos, v = this.vel;
    this.t += dt;
    // ---- leader: stalks the player at a standoff, sweeping around them
    const toP = tv.copy(P.pos).sub(this.leader), dP = toP.length();
    const side = tv2.copy(toP).cross(tv3.set(0, 1, 0)).normalize();
    const stand = 380 + 160 * Math.sin(this.t * 0.21);
    const goal = tv3.copy(P.pos).addScaledVector(toP.normalize(), -stand).addScaledVector(side, 260 * Math.sin(this.t * 0.33)).add(tv2.set(0, 120 * Math.sin(this.t * 0.17), 0));
    const lspeed = this.speed * (dP > 1500 ? 1.6 : 0.85);
    const want = goal.sub(this.leader); const wl = want.length(); if (wl > 1) want.multiplyScalar(Math.min(lspeed, wl * 0.6) / wl);
    this.lvel.lerp(want, 1 - Math.exp(-0.8 * dt));
    this.leader.addScaledVector(this.lvel, dt);
    // ---- the shape breathes and folds: size, flattening and a slow tumble
    const S = 55 + Math.sqrt(this.alive_n) * 9 + 30 * Math.sin(this.t * 0.7);
    tq.setFromAxisAngle(this.spinAxis, dt * 0.35); this.spin.premultiply(tq);
    if (Math.random() < dt * 0.1) this.spinAxis.randomDirection();
    const fold = Math.sin(this.t * 0.5) * 0.8;
    // ---- streams: a ribbon of motes peels off and dives through the player
    this.streamT -= dt;
    if (this.streamT <= 0 && dP < 1600 && !P.dead) {
      this.streamT = (3.5 + Math.random() * 3) / this.aggr;
      const k = Math.min(this.alive_n, 6 + Math.floor(Math.random() * 10 * this.aggr));
      let start = Math.floor(Math.random() * n), got = 0;
      for (let j = 0; j < n && got < k; j++) { const i = (start + j) % n; if (this.alive[i] && this.mode[i] === 0) { this.mode[i] = 1; this.modeT[i] = got * 0.07; got++; } }
    }
    // ---- motes
    let cx = 0, cy = 0, cz = 0, m = 0;
    const lit = w.sunlit(this.leader);
    this.burn = lit;
    const pv = P.vel;
    for (let i = 0; i < n; i++) {
      if (!this.alive[i]) continue;
      const i3 = i * 3;
      let ax, ay, az;
      if (this.mode[i] === 1) { // dive at where the player will be
        this.modeT[i] -= dt;
        if (this.modeT[i] > 0) { ax = this.leader.x - p[i3]; ay = this.leader.y - p[i3 + 1]; az = this.leader.z - p[i3 + 2]; }
        else {
          const lead = 0.6;
          ax = P.pos.x + pv.x * lead - p[i3]; ay = P.pos.y + pv.y * lead - p[i3 + 1]; az = P.pos.z + pv.z * lead - p[i3 + 2];
          const d = Math.hypot(ax, ay, az);
          if (d < 14 && !P.dead) { w.onRam(i, this); continue; }
          // overshoot: once past the player, curl home
          if (d < 60 && (ax * v[i3] + ay * v[i3 + 1] + az * v[i3 + 2]) < 0) { this.mode[i] = 2; this.modeT[i] = 2.5; }
        }
        const d = Math.hypot(ax, ay, az) || 1, sp = this.speed * 1.9;
        ax = ax / d * sp - v[i3]; ay = ay / d * sp - v[i3 + 1]; az = az / d * sp - v[i3 + 2];
        const k = 1 - Math.exp(-3.2 * dt);
        v[i3] += ax * k; v[i3 + 1] += ay * k; v[i3 + 2] += az * k;
      } else {
        if (this.mode[i] === 2 && (this.modeT[i] -= dt) <= 0) this.mode[i] = 0;
        // place in the shape
        tv.set(this.home[i3], this.home[i3 + 1] + fold * this.home[i3] * this.home[i3], this.home[i3 + 2]).applyQuaternion(this.spin);
        const wob = 0.25 * Math.sin(this.t * 1.3 + i * 0.37);
        const gx = this.leader.x + tv.x * S * (1 + wob), gy = this.leader.y + tv.y * S, gz = this.leader.z + tv.z * S * (1 - wob);
        ax = gx - p[i3]; ay = gy - p[i3 + 1]; az = gz - p[i3 + 2];
        const d = Math.hypot(ax, ay, az) || 1;
        // steer: a speed that grows with distance from its place, plus the flock's own motion
        const sp = Math.min(this.speed * 1.5, d * 1.4);
        const tx = this.lvel.x + ax / d * sp, ty = this.lvel.y + ay / d * sp, tz = this.lvel.z + az / d * sp;
        const k = 1 - Math.exp(-(this.mode[i] === 2 ? 1.2 : 2.2) * dt);
        v[i3] += (tx - v[i3]) * k; v[i3 + 1] += (ty - v[i3 + 1]) * k; v[i3 + 2] += (tz - v[i3 + 2]) * k;
        // separation from the neighbours in the list (cheap and enough to keep them from merging)
        for (const o of [1, 2, n - 1]) {
          const j3 = ((i + o) % n) * 3;
          const sx = p[i3] - p[j3], sy = p[i3 + 1] - p[j3 + 1], sz = p[i3 + 2] - p[j3 + 2], s2 = sx * sx + sy * sy + sz * sz;
          if (s2 < 64 && s2 > 1e-4) { const f = (8 - Math.sqrt(s2)) * 3 * dt; v[i3] += sx * f; v[i3 + 1] += sy * f; v[i3 + 2] += sz * f; }
        }
      }
      p[i3] += v[i3] * dt; p[i3 + 1] += v[i3 + 1] * dt; p[i3 + 2] += v[i3 + 2] * dt;
      // sunlight burns them, slowly
      if (lit > 0.5) { this.hp[i] -= dt * 0.18 * lit; if (this.hp[i] <= 0) { this.kill(i); w.onDie(tv.set(p[i3], p[i3 + 1], p[i3 + 2]), true); continue; } }
      if (this.hitT[i] > 0) this.hitT[i] -= dt;
      cx += p[i3]; cy += p[i3 + 1]; cz += p[i3 + 2]; m++;
    }
    if (m) this.center.set(cx / m, cy / m, cz / m);
    // bounding radius for cheap rejection
    let r2 = 0;
    for (let i = 0; i < n; i++) if (this.alive[i]) { const i3 = i * 3, dx = p[i3] - this.center.x, dy = p[i3 + 1] - this.center.y, dz = p[i3 + 2] - this.center.z; r2 = Math.max(r2, dx * dx + dy * dy + dz * dz); }
    this.radius = Math.sqrt(r2) + 6;
    if (this.alive_n < 3) { for (let i = 0; i < n; i++) if (this.alive[i]) { this.kill(i); w.onDie(tv.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]), true); } this.dispose(); }
  }
  // draw: orient each mote along its velocity
  sync() {
    if (this.dead) return;
    const p = this.pos, v = this.vel, gp = this.glowGeo.attributes.position.array;
    const one = tv3.set(1, 1, 1);
    for (let i = 0; i < this.n; i++) {
      const i3 = i * 3;
      if (!this.alive[i]) { tm.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, tm); gp[i3] = gp[i3 + 1] = gp[i3 + 2] = 1e7; continue; }
      tv.set(v[i3], v[i3 + 1], v[i3 + 2]); const l = tv.length();
      if (l > 1e-3) tq.setFromUnitVectors(Z, tv.divideScalar(l)); else tq.identity();
      const s = this.hitT[i] > 0 ? 1.35 : 1;
      tm.compose(tv2.set(p[i3], p[i3 + 1], p[i3 + 2]), tq, one.set(s, s, s));
      this.mesh.setMatrixAt(i, tm);
      gp[i3] = p[i3]; gp[i3 + 1] = p[i3 + 1]; gp[i3 + 2] = p[i3 + 2];
    }
    this.mesh.instanceMatrix.needsUpdate = true; this.glowGeo.attributes.position.needsUpdate = true;
    // brighter in the dark, dimmer (and singed) in the sun
    this.glow.material.color.copy(this.glowCol).multiplyScalar(1.15 - this.burn * 0.55);
  }
  // segment prev -> p (a bolt) against the motes; returns the index hit or -1
  hitSegment(a, b, pad = 2.6) {
    if (this.dead) return -1;
    // reject whole flock first
    const ab = tv.copy(b).sub(a), L2 = Math.max(1e-6, ab.lengthSq());
    const t0 = THREE.MathUtils.clamp(tv2.copy(this.center).sub(a).dot(ab) / L2, 0, 1);
    if (tv2.copy(a).addScaledVector(ab, t0).distanceToSquared(this.center) > this.radius * this.radius) return -1;
    const p = this.pos;
    for (let i = 0; i < this.n; i++) {
      if (!this.alive[i]) continue;
      const i3 = i * 3;
      tv2.set(p[i3] - a.x, p[i3 + 1] - a.y, p[i3 + 2] - a.z);
      const t = THREE.MathUtils.clamp(tv2.dot(ab) / L2, 0, 1);
      if (tv2.addScaledVector(ab, -t).lengthSq() < pad * pad) return i;
    }
    return -1;
  }
  // every mote within r of a ray (the railgun goes straight through them)
  lineHits(from, dir, len, r = 4) {
    const out = [];
    if (this.dead) return out;
    const tc = tv.copy(this.center).sub(from).dot(dir);
    if (tc < -this.radius || tc > len + this.radius || tv2.copy(from).addScaledVector(dir, tc).distanceTo(this.center) > this.radius + r) return out;
    const p = this.pos;
    for (let i = 0; i < this.n; i++) {
      if (!this.alive[i]) continue;
      tv2.set(p[i * 3] - from.x, p[i * 3 + 1] - from.y, p[i * 3 + 2] - from.z);
      const t = tv2.dot(dir); if (t < 0 || t > len) continue;
      if (tv2.addScaledVector(dir, -t).lengthSq() < r * r) out.push(i);
    }
    return out;
  }
  posOf(i, out) { return out.set(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]); }
  velOf(i, out) { return out.set(this.vel[i * 3], this.vel[i * 3 + 1], this.vel[i * 3 + 2]); }
  damage(i, n) { this.hp[i] -= n; this.hitT[i] = 0.08; return this.hp[i] <= 0; }
  kill(i) { if (!this.alive[i]) return; this.alive[i] = 0; this.alive_n--; }
  dispose() {
    if (this.dead) return; this.dead = true;
    this.scene.remove(this.mesh, this.glow); this.mesh.dispose(); this.glowGeo.dispose(); this.glow.material.dispose();
  }
}
