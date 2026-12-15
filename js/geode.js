// The Geode: a cell the size of a city block, riding a slow orbit over the disk.
// Its six pods are the weak points; burst them and the maw wakes: a beam that follows you,
// and a core you can only reach from in front of it. Hurt it badly and it dives for the hole to feed.
import * as THREE from 'three';
import { bakedParts, cellMaterial, cellUniforms, glowSprite, glowTexture, Beam, segDist } from './well.js';
import { gravityAt, BH_POS, BH_RS } from './blackhole.js';

const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tv3 = new THREE.Vector3(), tq = new THREE.Quaternion();
const V = (x, y, z) => new THREE.Vector3(x, y, z);
export const GEODE_SCALE = 430; // model units (radius ~1) -> metres
const MAW = V(-0.061, -0.468, 0.882).normalize();
const PODS = [[0.255, 0.755, -0.11], [-0.678, 0.09, -0.348], [0.662, 0.068, 0.625], [-0.339, -0.829, -0.059], [-0.154, 0.688, 0.729], [0.778, -0.154, -0.356]];
const SEED_MAX = 160;
let proto = null;
export async function loadGeode() { return proto || (proto = await bakedParts('b_geode')); }

export class Geode {
  constructor(scene, parts, pos, envMap) {
    this.scene = scene; this.name = 'THE GEODE';
    this.obj = new THREE.Group(); this.obj.position.copy(pos);
    this.inner = new THREE.Group(); this.inner.scale.setScalar(GEODE_SCALE);
    this.obj.add(this.inner); scene.add(this.obj);
    this.uni = cellUniforms();
    this.mat = cellMaterial(this.uni); this.mat.envMap = envMap || null;
    for (const g of parts) { const m = new THREE.Mesh(g, this.mat); m.frustumCulled = false; this.inner.add(m); }
    this.weak = PODS.map(p => ({ key: 'pod', p: V(...p), r: 0.095, hp: 380, max: 380, open: true, color: new THREE.Color(3.4, 1.5, 0.35) }));
    this.weak.push({ key: 'core', p: MAW.clone().multiplyScalar(0.28), r: 0.17, hp: 1500, max: 1500, open: false, color: new THREE.Color(0.6, 2.2, 3.6) });
    this.core = this.weak[6];
    for (const w of this.weak) {
      w.world = new THREE.Vector3(); w.vel = new THREE.Vector3();
      w.glow = glowSprite(w.color, w.r * (w.key === 'core' ? 3.2 : 2.6)); w.glow.position.copy(w.p).multiplyScalar(w.key === 'core' ? 1 : 1.04);
      this.inner.add(w.glow); if (!w.open) w.glow.visible = false;
    }
    this.mawLight = new THREE.PointLight(0x7fd8ff, 0, 2600, 1.6); this.mawLight.position.copy(MAW).multiplyScalar(1.5); this.inner.add(this.mawLight);
    this.beam = new Beam(scene, new THREE.Color(0.7, 2.4, 4.5), 24, 2.2);
    // seeds: glowing gold, they fall with everything else
    this.sd = { pos: new Float32Array(SEED_MAX * 3), vel: new Float32Array(SEED_MAX * 3), life: new Float32Array(SEED_MAX) };
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SEED_MAX * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.seedGeo = sg;
    this.seeds = new THREE.Points(sg, new THREE.PointsMaterial({ map: glowTexture(), size: 50, sizeAttenuation: true, color: new THREE.Color(3.2, 1.5, 0.4), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    this.seedCore = new THREE.Points(sg, new THREE.PointsMaterial({ map: glowTexture(), size: 15, sizeAttenuation: true, color: new THREE.Color(7, 6, 4), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    for (const s of [this.seeds, this.seedCore]) { s.frustumCulled = false; scene.add(s); }

    this.pos = this.obj.position; this.vel = new THREE.Vector3();
    // its orbit: around the hole's axis, over the disk
    const rel = tv.copy(pos).sub(BH_POS);
    this.R0 = Math.hypot(rel.x, rel.z); this.R = this.R0; this.H = rel.y; this.az = Math.atan2(rel.z, rel.x);
    this.feeding = false;
    this.spin = new THREE.Vector3(0.3, 1, 0.15).normalize();
    this.phase = 1; this.t = 0; this.act = null; this.actT = 3.5; this.cycle = 0; this.hurtT = 0;
    this.beamDir = new THREE.Vector3(); this.dead = false; this.dying = 0;
  }
  get hpK() { let h = 0, m = 0; for (const w of this.weak) { h += Math.max(0, w.hp); m += w.max; } return h / m; }
  worldOf(p, out) { return out.copy(p).applyMatrix4(this.inner.matrixWorld); }
  mawWorld(out) { return out.copy(MAW).transformDirection(this.inner.matrixWorld); }

  // w: { player, broodCount(), brood(pos, n), onWindup(kind), onSeed(pos), onBeamHit(dps*dt, dir), onSeedHit(dmg, vel, pos), onBody(dmg, vel), onPhase(n), onFeed(), onDeathBlast(pos, big), onDead() }
  update(dt, w) {
    const P = w.player; this.t += dt; this.uni.uTime.value = this.t;
    this.uni.uHit.value = Math.max(0, this.uni.uHit.value - dt * 4);
    if (this.dying > 0) return this._die(dt, w);
    // ---- the orbit: slow around the hole; in the last phase it spirals in to feed, and climbs back fed
    if (this.phase === 3) {
      if (this.feeding) { this.R = Math.min(this.R0, this.R + dt * 0.55 * BH_RS); if (this.R >= this.R0 - 1) this.feeding = false; }
      else {
        this.R = Math.max(3.5 * BH_RS, this.R - dt * 0.2 * BH_RS);
        if (this.R <= 3.5 * BH_RS + 1) {
          this.feeding = true; this.core.hp = Math.max(this.core.hp, this.core.max * 0.7);
          w.onFeed && w.onFeed(this);
        }
      }
    }
    this.az += dt * 115 / this.R;
    const goal = tv.set(Math.cos(this.az) * this.R, this.H + Math.sin(this.t * 0.13) * 120, Math.sin(this.az) * this.R).add(BH_POS);
    const prev = tv2.copy(this.pos);
    this.pos.lerp(goal, 1 - Math.exp(-0.9 * dt));
    this.vel.copy(this.pos).sub(prev).divideScalar(Math.max(1e-3, dt));
    // ---- facing: tumbles slowly while it has pods; once the maw is awake, it turns it on you
    const toP = tv.copy(P.pos).sub(this.pos), dP = toP.length(); toP.divideScalar(Math.max(1, dP));
    if (this.phase === 1) this.obj.quaternion.premultiply(tq.setFromAxisAngle(this.spin, dt * 0.09));
    else {
      const maw = this.mawWorld(tv2);
      const rate = this.act && this.act.kind === 'beam' && this.act.go ? (this.phase === 3 ? 0.27 : 0.2) : 0.45;
      const ang = Math.acos(THREE.MathUtils.clamp(maw.dot(toP), -1, 1));
      if (ang > 1e-3) {
        const axis = tv3.crossVectors(maw, toP); if (axis.lengthSq() < 1e-8) axis.set(0, 1, 0); axis.normalize();
        this.obj.quaternion.premultiply(tq.setFromAxisAngle(axis, Math.min(ang, rate * dt)));
      }
    }
    this.obj.updateMatrixWorld(true);
    for (const k of this.weak) { const pr = tv2.copy(k.world); this.worldOf(k.p, k.world); k.vel.copy(k.world).sub(pr).divideScalar(Math.max(1e-3, dt)); }
    for (const k of this.weak) if (k.glow.visible) k.glow.material.opacity = 0.6 + 0.25 * Math.sin(this.t * 2.3 + k.p.x * 7) + this.uni.uHit.value * 0.3;
    // the core can only be reached from in front of the maw
    const facing = this.mawWorld(tv2).dot(toP);
    if (this.phase >= 2) { this.core.open = this.phase === 3 || facing > 0.55; this.core.glow.visible = this.core.open; }
    this.uni.uMaw.value += ((this.phase >= 2 ? 0.45 : 0) + (this.act && this.act.kind === 'beam' ? (this.act.go ? 0.9 : (this.act.k || 0) * 0.7) : 0) - this.uni.uMaw.value) * Math.min(1, dt * 3);
    this.mawLight.intensity = this.uni.uMaw.value * 5e4;

    // ---- the act cycle
    if (!this.act) {
      this.actT -= dt;
      if (this.actT <= 0) {
        const list = this.phase === 1 ? ['seeds', 'seeds', 'brood'] : this.phase === 2 ? ['beam', 'seeds', 'beam', 'brood'] : ['beam', 'seeds'];
        let kind = list[this.cycle++ % list.length];
        if (kind === 'brood' && w.broodCount() > 14) kind = 'seeds';
        this.act = { kind, t: kind === 'beam' ? 2.4 : kind === 'brood' ? 1.4 : 1.3, go: false, k: 0 };
        w.onWindup(kind, this);
      }
    } else {
      const a = this.act; a.t -= dt;
      if (!a.go) a.k = Math.min(1, a.k + dt / 2.4);
      if (!a.go && a.t <= 0) {
        a.go = true;
        if (a.kind === 'seeds') {
          // each living pod spits one; they lean toward you, and the hole bends them
          const sp = this.phase === 1 ? 330 : 380;
          let n = 0;
          for (const k of this.weak) {
            if (k.key !== 'pod' || k.hp <= 0) continue;
            const aim = tv.copy(P.pos).addScaledVector(P.vel, k.world.distanceTo(P.pos) / sp * 0.8).sub(k.world).normalize();
            for (let j = 0; j < 2; j++) this._seed(k.world, tv2.copy(aim).add(tv3.randomDirection().multiplyScalar(0.07)).normalize(), sp * (0.9 + Math.random() * 0.15));
            n++;
          }
          if (!n) { const m = this.worldOf(tv3.copy(MAW).multiplyScalar(0.8), new THREE.Vector3()); for (let j = 0; j < 9; j++) this._seed(m, tv2.copy(toP).add(tv.randomDirection().multiplyScalar(0.12)).normalize(), sp); }
          w.onSeed(this.pos);
          a.t = 0.6;
        } else if (a.kind === 'brood') {
          w.brood(this.worldOf(tv3.copy(MAW).multiplyScalar(0.9), new THREE.Vector3()), this.phase === 1 ? 7 : 9);
          a.t = 1;
        } else if (a.kind === 'beam') a.t = this.phase === 3 ? 7 : 5.5;
      } else if (a.go && a.t <= 0) {
        this.act = null; this.actT = this.phase === 1 ? 3 + Math.random() * 1.5 : 2.2 + Math.random() * 1.4;
      }
    }
    // ---- the beam
    const a = this.act;
    if (a && a.kind === 'beam') {
      const from = this.worldOf(tv3.copy(MAW).multiplyScalar(0.8), new THREE.Vector3());
      const dir = this.mawWorld(this.beamDir), to = tv.copy(from).addScaledVector(dir, 7000);
      if (a.go) {
        this.beam.set(from, to, 1, this.t, 1);
        if (!P.dead && tv2.copy(P.pos).sub(from).dot(dir) > 0 && segDist(P.pos, from, to) < 30 + P.def.radius) w.onBeamHit(85 * dt, dir);
      } else this.beam.set(from, to, 0.08 + 0.12 * a.k * (0.5 + 0.5 * Math.sin(this.t * 30)), this.t, 0.25);
    } else this.beam.hide();
    // ---- body: you can't fly through it
    this.hurtT = Math.max(0, this.hurtT - dt);
    const r = 0.86 * GEODE_SCALE + P.def.radius, d = tv.copy(P.pos).sub(this.pos), dl = d.length();
    if (!P.dead && dl < r) {
      d.divideScalar(Math.max(1e-3, dl)); P.pos.copy(this.pos).addScaledVector(d, r);
      const vn = P.vel.dot(d); if (vn < 0) P.vel.addScaledVector(d, -vn * 1.5);
      if (this.hurtT <= 0) { w.onBody(16, this.vel); this.hurtT = 1; }
    }
    this._seedStep(dt, w);
  }
  _seed(from, dir, sp) {
    const S = this.sd; let i = -1; for (let k = 0; k < SEED_MAX; k++) if (S.life[k] <= 0) { i = k; break; } if (i < 0) return;
    S.life[i] = 9; S.pos[i * 3] = from.x; S.pos[i * 3 + 1] = from.y; S.pos[i * 3 + 2] = from.z;
    S.vel[i * 3] = dir.x * sp; S.vel[i * 3 + 1] = dir.y * sp; S.vel[i * 3 + 2] = dir.z * sp;
  }
  _seedStep(dt, w) {
    const S = this.sd, P = w.player, arr = this.seedGeo.attributes.position.array; let n = 0;
    this.seedIT = Math.max(0, (this.seedIT || 0) - dt);
    for (let i = 0; i < SEED_MAX; i++) {
      if (S.life[i] <= 0) continue;
      S.life[i] -= dt;
      const i3 = i * 3;
      tv.set(S.pos[i3], S.pos[i3 + 1], S.pos[i3 + 2]);
      // the pull of the hole, three times what it does to you: seeds arc
      gravityAt(tv2.copy(tv).sub(BH_POS), tv3); S.vel[i3] += tv3.x * 3 * dt; S.vel[i3 + 1] += tv3.y * 3 * dt; S.vel[i3 + 2] += tv3.z * 3 * dt;
      if (S.life[i] > 6.5) {
        const vx = S.vel[i3], vy = S.vel[i3 + 1], vz = S.vel[i3 + 2], sp = Math.hypot(vx, vy, vz);
        tv2.copy(P.pos).sub(tv).normalize(); tv3.set(vx / sp, vy / sp, vz / sp);
        const k = Math.min(1, 0.3 * dt / Math.max(0.05, tv3.angleTo(tv2)));
        tv3.lerp(tv2, k).normalize().multiplyScalar(sp); S.vel[i3] = tv3.x; S.vel[i3 + 1] = tv3.y; S.vel[i3 + 2] = tv3.z;
      }
      const rx = S.pos[i3] - P.pos.x, ry = S.pos[i3 + 1] - P.pos.y, rz = S.pos[i3 + 2] - P.pos.z;
      const ux = S.vel[i3] - P.vel.x, uy = S.vel[i3 + 1] - P.vel.y, uz = S.vel[i3 + 2] - P.vel.z, u2 = ux * ux + uy * uy + uz * uz;
      const tc = Math.min(dt, Math.max(0, -(rx * ux + ry * uy + rz * uz) / Math.max(1e-6, u2)));
      const qx = rx + ux * tc, qy = ry + uy * tc, qz = rz + uz * tc;
      S.pos[i3] += S.vel[i3] * dt; S.pos[i3 + 1] += S.vel[i3 + 1] * dt; S.pos[i3 + 2] += S.vel[i3 + 2] * dt;
      if (!P.dead && this.seedIT <= 0 && qx * qx + qy * qy + qz * qz < 20 * 20) { this.seedIT = 0.4; S.life[i] = 0; w.onSeedHit(13, tv.set(S.vel[i3], S.vel[i3 + 1], S.vel[i3 + 2]), tv2.set(S.pos[i3], S.pos[i3 + 1], S.pos[i3 + 2])); continue; }
      // swallowed
      if ((S.pos[i3] - BH_POS.x) ** 2 + (S.pos[i3 + 1] - BH_POS.y) ** 2 + (S.pos[i3 + 2] - BH_POS.z) ** 2 < (1.2 * BH_RS) ** 2) S.life[i] = 0;
      if (S.life[i] <= 0) continue;
      arr[n * 3] = S.pos[i3]; arr[n * 3 + 1] = S.pos[i3 + 1]; arr[n * 3 + 2] = S.pos[i3 + 2]; n++;
    }
    this.seedGeo.setDrawRange(0, n); this.seedGeo.attributes.position.needsUpdate = true;
    this.seeds.material.size = 50 * (0.85 + 0.15 * Math.sin(this.t * 8));
  }
  // nearest thing a segment hits: { k, p, body }; in the last phase the cracked shell passes hits to the core
  hitSegment(a, b) {
    if (this.dying > 0) return null;
    const ab = tv.copy(b).sub(a), L2 = Math.max(1e-6, ab.lengthSq());
    const t0 = THREE.MathUtils.clamp(tv2.copy(this.pos).sub(a).dot(ab) / L2, 0, 1);
    if (tv2.copy(a).addScaledVector(ab, t0).distanceToSquared(this.pos) > (1.15 * GEODE_SCALE) ** 2) return null;
    let best = null, bt = 2;
    const test = (c, r, k, body) => {
      const t = THREE.MathUtils.clamp(tv2.copy(c).sub(a).dot(ab) / L2, 0, 1);
      if (t < bt && tv2.copy(a).addScaledVector(ab, t).distanceToSquared(c) < r * r) { bt = t; best = { k, p: a.clone().addScaledVector(ab, t), body }; }
    };
    this.weak.forEach((w, k) => { if (w.hp > 0 && (w.open || w.key === 'pod')) test(w.world, w.r * GEODE_SCALE * 1.2, k, false); });
    if (best) return best;
    test(this.pos, 0.88 * GEODE_SCALE, this.phase === 3 ? 6 : -1, this.phase === 3);
    return best;
  }
  lineHit(from, dir, len) {
    const to = tv3.copy(from).addScaledVector(dir, len).clone();
    const h = this.hitSegment(from, to); if (h) h.t = h.p.distanceTo(from); return h;
  }
  // 'shut' | 'hit' | 'burst' | 'kill'
  damage(k, n, w) {
    const wp = this.weak[k];
    if (!wp.open || wp.hp <= 0) return 'shut';
    wp.hp -= n; this.uni.uHit.value = Math.min(1, this.uni.uHit.value + n / 80);
    if (wp.key === 'core' && this.phase === 2 && wp.hp < wp.max * 0.45) {
      // the shell cracks: it goes for the hole
      this.phase = 3; this.uni.uRage.value = 1; this.act = null; this.actT = 1.5; this.cycle = 0;
      w && w.onPhase(3);
    }
    if (wp.hp > 0) return 'hit';
    wp.glow.visible = false;
    this.uni.uDead.value[k].set(wp.p.x, wp.p.y, wp.p.z, wp.r);
    if (wp.key === 'core') { this.dying = 0.0001; this.act = null; this.beam.hide(); this.vel.set(0, 0, 0); return 'kill'; }
    if (this.weak.every(x => x.key !== 'pod' || x.hp <= 0)) {
      this.phase = 2; this.core.open = true; this.core.glow.visible = true; this.uni.uPod.value = 0.4;
      this.act = null; this.actT = 2; this.cycle = 0;
      w && w.onPhase(2);
    }
    return 'burst';
  }
  // dead, it falls: down the well, reddening, gone at the horizon
  _die(dt, w) {
    this.dying += dt;
    this.uni.uRage.value = Math.max(0, 1 - this.dying * 0.3); this.uni.uMaw.value *= Math.exp(-2 * dt); this.mawLight.intensity = 0;
    gravityAt(tv.copy(this.pos).sub(BH_POS), tv2);
    this.vel.addScaledVector(tv2, dt * 4);
    this.pos.addScaledVector(this.vel, dt);
    const rs = this.pos.distanceTo(BH_POS) / BH_RS;
    this.uni.uFade.value = Math.min(1, Math.max(0, (rs - 1.3) / 2.5));
    this.obj.quaternion.premultiply(tq.setFromAxisAngle(this.spin, dt * 0.3));
    this.obj.updateMatrixWorld(true);
    this._blastT = (this._blastT || 0) - dt;
    if (this._blastT <= 0 && this.dying < 3.5) {
      this._blastT = 0.16 + Math.random() * 0.2;
      w.onDeathBlast(this.worldOf(tv.randomDirection().multiplyScalar(0.8), new THREE.Vector3()), false);
    }
    if (this.dying >= 3.5 && !this._final) { this._final = true; w.onDeathBlast(this.worldOf(this.core.p, new THREE.Vector3()), true); }
    this._seedStep(dt, w);
    if (this.dying > 13 || rs < 1.2) { this.dispose(); w.onDead(); }
  }
  dispose() {
    if (this.dead) return; this.dead = true;
    this.scene.remove(this.obj, this.seeds, this.seedCore);
    this.mat.dispose(); this.beam.dispose();
    for (const k of this.weak) k.glow.material.dispose();
    this.seedGeo.dispose(); this.seeds.material.dispose(); this.seedCore.material.dispose();
  }
}
