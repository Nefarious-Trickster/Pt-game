// The swarm: bioluminescent motes that fly as one murmuration. Hundreds share one instanced mesh.
// The flock body flows around a drifting leader through a breathing, folding shape; streams peel off,
// dive through the player and curl back.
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
    // each flock glows its own colour (the ring's swarm is teal; others burn warmer)
    const mat = proto.mat.clone(); mat.emissive = new THREE.Color().setHSL(hue, 0.78, 0.5).multiplyScalar(1.15);
    this.mesh = new THREE.InstancedMesh(proto.geo, mat, n);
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
    this.hp = new Float32Array(n).fill(hp); this.alive = new Uint8Array(n).fill(1); this.alive_n = n; this.n0 = n;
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
  // w: { player, canStream(flock), onWindup(flock), onLaunch(flock), onNearMiss(flock, d), onRam(i, flock), onDie(pos) }
  update(dt, w) {
    if (this.dead) return;
    const P = w.player, n = this.n, p = this.pos, v = this.vel;
    this.t += dt;
    // ---- leader: stalks the player at a standoff, sweeping around them
    const toP = tv.copy(P.pos).sub(this.leader), dP = toP.length();
    const side = tv2.copy(toP).cross(tv3.set(0, 1, 0)).normalize();
    const stand = 230 + 110 * Math.sin(this.t * 0.21);
    const goal = tv3.copy(P.pos).addScaledVector(toP.normalize(), -stand).addScaledVector(side, 170 * Math.sin(this.t * 0.33)).add(tv2.set(0, 80 * Math.sin(this.t * 0.17), 0));
    const lspeed = this.speed * (dP > 1500 ? 1.6 : 0.85);
    const want = goal.sub(this.leader); const wl = want.length(); if (wl > 1) want.multiplyScalar(Math.min(lspeed, wl * 0.6) / wl);
    this.lvel.lerp(want, 1 - Math.exp(-0.8 * dt));
    this.leader.addScaledVector(this.lvel, dt);
    // ---- the shape breathes and folds: size, flattening and a slow tumble
    const S = 55 + Math.sqrt(this.alive_n) * 9 + 30 * Math.sin(this.t * 0.7);
    tq.setFromAxisAngle(this.spinAxis, dt * 0.35); this.spin.premultiply(tq);
    if (Math.random() < dt * 0.1) this.spinAxis.randomDirection();
    const fold = Math.sin(this.t * 0.5) * 0.8;
    // ---- streams: a ribbon of motes gathers into a spear (the telegraph), then commits to a straight run
    // at where the player is heading. It does not home: strafing, boosting or drifting off the line dodges it.
    this.streamT -= dt;
    if (this.streamT <= 0 && dP < 1500 && dP > 250 && !P.dead && !this.stream && w.canStream(this)) {
      this.streamT = (5 + Math.random() * 4) / this.aggr;
      const k = Math.min(this.alive_n - 2, 5 + Math.floor(Math.random() * 6 * this.aggr));
      if (k > 2) {
        const gather = tv.copy(P.pos).sub(this.leader).normalize().multiplyScalar(S * 1.4).add(this.leader);
        this.stream = { gather: gather.clone(), t: 1.25, launched: false, members: [], dir: new THREE.Vector3(), from: gather.clone(), closest: 1e9, done: false };
        let start = Math.floor(Math.random() * n), got = 0;
        for (let j = 0; j < n && got < k; j++) { const i = (start + j) % n; if (this.alive[i] && this.mode[i] === 0) { this.mode[i] = 1; this.modeT[i] = got; this.stream.members.push(i); got++; } }
        w.onWindup(this);
      }
    }
    const st = this.stream;
    if (st) {
      st.t -= dt;
      if (!st.launched && st.t <= 0) {
        // aim once: where the player will be when the spear arrives
        // true intercept: |P + V t - G| = sp t. Hold your line and it finds you; change it and it can't.
        const sp = this.speed * 2.1, r = tv.copy(P.pos).sub(st.gather);
        const a = P.vel.lengthSq() - sp * sp, b = 2 * r.dot(P.vel), c = r.lengthSq();
        const disc = b * b - 4 * a * c;
        let tt = disc > 0 ? (-b - Math.sqrt(disc)) / (2 * a) : r.length() / sp;
        if (!(tt > 0)) tt = r.length() / sp;
        const aim = tv2.copy(P.pos).addScaledVector(P.vel, tt);
        st.dir.copy(aim).sub(st.gather).normalize();
        st.from.copy(st.gather); st.launched = true; st.speed = sp; st.life = 2600 / sp;
        // each mote converges on its own point near the aim: a narrow cone, not a single file
        for (const i of st.members) if (this.alive[i]) {
          this.mode[i] = 3; const i3 = i * 3;
          tv3.set(aim.x + (Math.random() - 0.5) * 22 - p[i3], aim.y + (Math.random() - 0.5) * 22 - p[i3 + 1], aim.z + (Math.random() - 0.5) * 22 - p[i3 + 2]).normalize().multiplyScalar(sp);
          v[i3] = tv3.x; v[i3 + 1] = tv3.y; v[i3 + 2] = tv3.z;
        }
        w.onLaunch(this);
      }
      if (st.launched) {
        st.life -= dt;
        // how close the spear's head came: a near miss is worth knowing about
        const rel = tv.copy(P.pos).sub(st.from), along = rel.dot(st.dir);
        const travelled = (2600 / st.speed - st.life) * st.speed;
        if (Math.abs(along - travelled) < 60) st.closest = Math.min(st.closest, rel.addScaledVector(st.dir, -along).length());
        if (!st.done && travelled > along + 40) { st.done = true; if (st.closest < 45 && !st.hit) w.onNearMiss(this, st.closest); }
        if (st.life <= 0) { for (const i of st.members) if (this.mode[i] === 3) { this.mode[i] = 2; this.modeT[i] = 2; } this.stream = null; }
      }
    }
    // ---- motes
    let cx = 0, cy = 0, cz = 0, m = 0;
    for (let i = 0; i < n; i++) {
      if (!this.alive[i]) continue;
      const i3 = i * 3;
      let ax, ay, az;
      if (this.mode[i] === 1 || this.mode[i] === 3) {
        if (this.mode[i] === 1) { // gathering into the spear: tight knot, shivering
          const j = this.modeT[i];
          ax = st.gather.x + Math.sin(this.t * 9 + j) * 3 - p[i3]; ay = st.gather.y + Math.cos(this.t * 7 + j * 1.7) * 3 - p[i3 + 1]; az = st.gather.z + Math.sin(this.t * 8 + j * 2.3) * 3 - p[i3 + 2];
          const d = Math.hypot(ax, ay, az) || 1, sp = Math.min(this.speed * 2.2, d * 4);
          const k = 1 - Math.exp(-6 * dt);
          v[i3] += (this.lvel.x + ax / d * sp - v[i3]) * k; v[i3 + 1] += (this.lvel.y + ay / d * sp - v[i3 + 1]) * k; v[i3 + 2] += (this.lvel.z + az / d * sp - v[i3 + 2]) * k;
        } else { // committed: straight line, no homing
          // swept test over this step (they move ~20 m a frame relative to the ship)
          const rx = p[i3] - P.pos.x, ry = p[i3 + 1] - P.pos.y, rz = p[i3 + 2] - P.pos.z;
          const ux = v[i3] - P.vel.x, uy = v[i3 + 1] - P.vel.y, uz = v[i3 + 2] - P.vel.z, u2 = ux * ux + uy * uy + uz * uz;
          const tc = u2 > 1e-6 ? Math.min(dt, Math.max(0, -(rx * ux + ry * uy + rz * uz) / u2)) : 0;
          const qx = rx + ux * tc, qy = ry + uy * tc, qz = rz + uz * tc;
          if (qx * qx + qy * qy + qz * qz < 144 && !P.dead) { if (st) st.hit = true; w.onRam(i, this); continue; }
        }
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
      if (this.hitT[i] > 0) this.hitT[i] -= dt;
      cx += p[i3]; cy += p[i3 + 1]; cz += p[i3 + 2]; m++;
    }
    if (m) this.center.set(cx / m, cy / m, cz / m);
    // bounding radius for cheap rejection
    let r2 = 0;
    for (let i = 0; i < n; i++) if (this.alive[i]) { const i3 = i * 3, dx = p[i3] - this.center.x, dy = p[i3 + 1] - this.center.y, dz = p[i3 + 2] - this.center.z; r2 = Math.max(r2, dx * dx + dy * dy + dz * dz); }
    this.radius = Math.sqrt(r2) + 6;
    if (this.alive_n < Math.max(3, Math.ceil(this.n0 * 0.18))) { for (let i = 0; i < n; i++) if (this.alive[i]) { this.kill(i); w.onDie(tv.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]), this); } this.dispose(); }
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
    // the spear brightens as it gathers
    this.glow.material.color.copy(this.glowCol).multiplyScalar(this.stream && !this.stream.launched ? 1.25 + Math.sin(this.t * 30) * 0.15 : 1);
  }
  // segment prev -> p (a bolt) against the motes; returns the index hit or -1
  hitSegment(a, b, pad = 4) {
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
    this.scene.remove(this.mesh, this.glow); this.mesh.material.dispose(); this.mesh.dispose(); this.glowGeo.dispose(); this.glow.material.dispose();
  }
}
