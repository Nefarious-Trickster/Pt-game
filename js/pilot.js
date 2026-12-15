// The player's fighter: mouse-aim arcade flight with a drift button, boost, guns, shield and hull.
import * as THREE from 'three';
import { Trail } from './fx.js';

const tq = new THREE.Quaternion(), tq2 = new THREE.Quaternion(), tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), te = new THREE.Euler();
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);

export class Pilot {
  constructor(scene, def, model) {
    this.def = def;
    this.obj = new THREE.Group(); this.bank = new THREE.Group();
    this.obj.add(this.bank); this.bank.add(model);
    scene.add(this.obj);
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion(); this.aim = new THREE.Quaternion();
    this.ang = new THREE.Vector3();
    this.extAcc = new THREE.Vector3(); this.carry = 0; this.momentum = false; // the well: outside pull, and speed kept from a fall
    this.trails = def.engines.map(() => new Trail(scene, 14, 0.42, def.engineColor));
    // engine glow sprites
    this.glows = def.engines.map(e => {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: Pilot.glowTex(), color: def.engineColor.clone().multiplyScalar(0.9), blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      s.position.set(...e); s.scale.setScalar(1.2); this.bank.add(s); return s;
    });
    this.reset();
  }
  static glowTex() {
    if (Pilot._g) return Pilot._g;
    const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,0.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 64, 64); return (Pilot._g = new THREE.CanvasTexture(c));
  }
  reset(pos = new THREE.Vector3(), quat = new THREE.Quaternion()) {
    const d = this.def;
    this.pos.copy(pos); this.quat.copy(quat); this.aim.copy(quat);
    this.vel.set(0, 0, -d.cruise).applyQuaternion(quat); this.ang.set(0, 0, 0);
    this.hull = d.hull; this.shield = d.shield; this.sinceHit = 99;
    this.boostE = 1; this.boostLock = 0; this.heat = 0; this.overheat = 0; this.fireT = 0; this.barrel = 0;
    this.extAcc.set(0, 0, 0); this.carry = 0;
    this.dead = false; this.drifting = false; this.throttle = 0.5; this.speedK = 0; this.warpK = 0;
    this.obj.visible = true;
    for (const t of this.trails) t.reset(pos);
  }
  get forward() { return tv.set(0, 0, -1).applyQuaternion(this.quat); }
  aimDir(out = new THREE.Vector3()) { return out.set(0, 0, -1).applyQuaternion(this.aim); }

  // mouse deltas (pixels) turn the aim frame; Q/E roll it
  look(dx, dy, sens) {
    tq.setFromAxisAngle(Y, -dx * sens); this.aim.multiply(tq);
    tq.setFromAxisAngle(X, -dy * sens); this.aim.multiply(tq);
    this.aim.normalize();
  }

  update(dt, inp) {
    const d = this.def;
    if (this.dead) return;
    // roll the aim frame
    if (inp.roll) { tq.setFromAxisAngle(Z, inp.roll * d.rollRate * dt); this.aim.multiply(tq).normalize(); }
    // keep the aim from swinging more than ~80 degrees off the nose (you can't aim behind you)
    tq.copy(this.quat).invert().multiply(this.aim);
    if (tq.w < 0) { tq.x = -tq.x; tq.y = -tq.y; tq.z = -tq.z; tq.w = -tq.w; }
    const ang = 2 * Math.acos(Math.min(1, tq.w));
    const LIM = 1.4;
    if (ang > LIM) { tq2.identity().slerp(tq, LIM / ang); this.aim.copy(this.quat).multiply(tq2); tq.copy(tq2); }
    // turn the ship toward the aim: angular velocity from the error rotation (local axes)
    const s = Math.sqrt(1 - Math.min(1, tq.w * tq.w));
    const a = 2 * Math.acos(Math.min(1, tq.w));
    const ax = s > 1e-5 ? tv2.set(tq.x / s, tq.y / s, tq.z / s) : tv2.set(0, 0, 0);
    const want = ax.multiplyScalar(a * 5.5);
    const maxR = d.turn * (this.drifting ? 1.25 : 1) * (inp.boost ? 0.8 : 1) * (this.warpK > 0.2 ? 0.45 : 1);
    want.x = THREE.MathUtils.clamp(want.x, -maxR, maxR); want.y = THREE.MathUtils.clamp(want.y, -maxR, maxR); want.z = THREE.MathUtils.clamp(want.z, -d.rollRate, d.rollRate);
    this.ang.lerp(want, 1 - Math.exp(-d.accel * 4 * dt));
    tq.setFromEuler(te.set(this.ang.x * dt, this.ang.y * dt, this.ang.z * dt, 'YXZ'));
    this.quat.multiply(tq).normalize();

    // speed: cruise, boost (W / Space), brake (S)
    this.boostLock = Math.max(0, this.boostLock - dt);
    const boosting = inp.boost && this.boostE > 0.02 && this.boostLock <= 0;
    if (boosting) { this.boostE = Math.max(0, this.boostE - d.boostDrain * dt); if (this.boostE <= 0.02) this.boostLock = 1.2; }
    else if (!inp.boost) this.boostE = Math.min(1, this.boostE + d.boostRegen * dt);
    this.boosting = boosting;
    // warp cruise: crosses kilometres in seconds; spools up slowly, drops fast
    this.warpK = (this.warpK || 0) + ((inp.warp ? 1 : 0) - (this.warpK || 0)) * (1 - Math.exp(-(inp.warp ? 0.55 : 3.5) * dt));
    const target = THREE.MathUtils.lerp(boosting ? d.boost : inp.brake ? d.brake : d.cruise, d.warp || d.boost, this.warpK * this.warpK);
    this.speedK += ((boosting ? 1 : inp.brake ? -1 : 0) - this.speedK) * (1 - Math.exp(-3 * dt));
    // drift: momentum is kept while the ship turns freely; letting go snaps the velocity back to the nose
    const wasDrift = this.drifting;
    this.drifting = !!inp.drift;
    // in the well, a free fall's speed is yours to keep when you take the stick again; it bleeds off slowly
    if (this.momentum && wasDrift && !this.drifting) this.carry = Math.min(1400, Math.max(this.carry, this.vel.length() - target));
    this.carry = Math.max(0, this.carry * Math.exp(-0.28 * dt) - 4 * dt);
    const fwd = this.forward.clone(), right = tv2.set(1, 0, 0).applyQuaternion(this.quat), up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.quat);
    if (this.drifting) {
      this.vel.multiplyScalar(Math.exp(-0.08 * dt));
      this.vel.addScaledVector(right, inp.strafe * d.strafe * 0.8 * dt).addScaledVector(up, inp.lift * d.strafe * 0.8 * dt);
    } else {
      const desired = fwd.multiplyScalar(target + this.carry).addScaledVector(right, inp.strafe * d.strafe).addScaledVector(up, inp.lift * d.strafe);
      this.vel.lerp(desired, 1 - Math.exp(-d.accel * (1 + this.warpK * 2) * dt));
    }
    this.vel.addScaledVector(this.extAcc, dt);
    this.pos.addScaledVector(this.vel, dt);

    // shield regenerates after a quiet spell
    this.sinceHit += dt;
    if (this.sinceHit > d.shieldDelay) this.shield = Math.min(d.shield, this.shield + d.shieldRegen * dt);
    if (d.hullRegen && this.shield >= d.shield) this.hull = Math.min(d.hull, this.hull + d.hullRegen * dt);
    // guns
    this.heat = Math.max(0, this.heat - d.gun.cool * dt * (this.overheat > 0 ? 1.4 : 1));
    if (this.overheat > 0) { this.overheat -= dt; if (this.overheat <= 0) this.heat = Math.min(this.heat, 0.6); }
    this.fireT -= dt;

    // pose: physics frame + a visual bank into turns and strafes
    this.obj.position.copy(this.pos); this.obj.quaternion.copy(this.quat);
    const bankT = -this.ang.y * 0.45 - inp.strafe * 0.35;
    this.bank.rotation.z += (bankT - this.bank.rotation.z) * (1 - Math.exp(-6 * dt));
    this.bank.rotation.x += ((-this.ang.x * 0.12) - this.bank.rotation.x) * (1 - Math.exp(-6 * dt));
    const thr = 0.55 + this.speedK * 0.45 + (boosting ? 0.25 : 0) + this.warpK * 0.8;
    for (const g of this.glows) g.scale.setScalar(0.9 + thr * 1.1 + Math.random() * 0.15);
    this.obj.updateMatrixWorld(true);
    this.def.engines.forEach((e, i) => { const t = this.trails[i]; t.intensity = 0.18 + Math.max(0, thr) * 0.5; t.push(tv.set(...e).applyMatrix4(this.bank.matrixWorld), dt, 0.02); });
  }
  canFire() { return this.fireT <= 0 && this.overheat <= 0 && !this.dead; }
  muzzle(out) { const m = this.def.muzzles[this.barrel = (this.barrel + 1) % this.def.muzzles.length]; return out.set(...m).applyMatrix4(this.bank.matrixWorld); }
  shot() {
    const g = this.def.gun;
    this.fireT = 1 / g.rate;
    this.heat += g.heat;
    if (this.heat >= 1) { this.heat = 1; this.overheat = 1.6; }
  }
  damage(n) {
    this.sinceHit = 0;
    const s = Math.min(this.shield, n); this.shield -= s; n -= s;
    this.hull = Math.max(0, this.hull - n);
    return { shield: s, hull: n };
  }
}
