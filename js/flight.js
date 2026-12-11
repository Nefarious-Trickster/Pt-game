import * as THREE from 'three';
import { PLANET_R, POS, YS_R } from './world.js';

const VMAX = 720;
const tq = new THREE.Quaternion(), tv = new THREE.Vector3(), tv2 = new THREE.Vector3();

export class Flight {
  constructor() {
    this.pos = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.vel = new THREE.Vector3();
    this.ang = new THREE.Vector3();       // local angular velocity (pitch x, yaw y, roll z)
    this.input = new THREE.Vector3();     // -1..1 per axis from helm keys
    this.assist = false;
    this.target = null;                   // { name, pos: Vector3, radius }
    this.autopilot = null;                // scripted motion
    this.locked = true;                   // docked / no control
    this.dockedTo = null;
    this.ringHazard = 0;
    this.impactTimer = 2;
  }
  get forward() { return tv.set(0, 0, -1).applyQuaternion(this.quat).clone(); }
  get speed() { return this.vel.length(); }

  snapshot() { return { pos: this.pos.clone(), quat: this.quat.clone(), vel: this.vel.clone() }; }
  restore(s) { this.pos.copy(s.pos); this.quat.copy(s.quat); this.vel.copy(s.vel); this.ang.set(0, 0, 0); this.assist = false; }

  alignError() {
    if (!this.target) return null;
    const d = tv2.copy(this.target.pos).sub(this.pos).normalize();
    return Math.acos(Math.max(-1, Math.min(1, d.dot(this.forward)))) * 180 / Math.PI;
  }
  range() { return this.target ? Math.max(0, this.target.pos.distanceTo(this.pos) - (this.target.radius || 0)) : 0; }

  update(dt, sys, ship, audio, onImpact) {
    // scripted motion overrides
    if (this.autopilot) {
      const ap = this.autopilot;
      ap.t += dt;
      const k = Math.min(1, ap.t / ap.dur);
      const e = ap.ease ? ap.ease(k) : k;
      this.pos.lerpVectors(ap.fromPos, ap.toPos, e);
      if (ap.toQuat) this.quat.slerpQuaternions(ap.fromQuat, ap.toQuat, ap.qease ? ap.qease(k) : e);
      this.vel.copy(ap.toPos).sub(ap.fromPos).multiplyScalar(1 / ap.dur);
      if (k >= 1) { this.autopilot = null; if (ap.keepVel === false) this.vel.set(0, 0, 0); ap.res(); }
      return;
    }
    if (this.locked) { this.vel.set(0, 0, 0); this.ang.set(0, 0, 0); return; }

    // attitude: RCS needs helm power
    const helmOK = sys.loads.helm.on && sys.loads.helm.powered;
    const rcs = helmOK ? 1 : 0;
    const accel = 0.55;
    let want = this.input.clone();
    if (this.assist && this.target && helmOK) {
      // PD towards the target direction, in local frame
      const dW = tv2.copy(this.target.pos).sub(this.pos).normalize();
      const dL = dW.clone().applyQuaternion(tq.copy(this.quat).invert());
      const yawErr = Math.atan2(-dL.x, -dL.z);
      const pitchErr = Math.atan2(dL.y, Math.hypot(dL.x, dL.z));
      const kp = 1.2, kd = 1.6;
      want.x = THREE.MathUtils.clamp(pitchErr * kp - this.ang.x * kd, -1, 1) || want.x;
      want.y = THREE.MathUtils.clamp(yawErr * kp - this.ang.y * kd, -1, 1) || want.y;
      want.z = THREE.MathUtils.clamp(-this.ang.z * kd, -1, 1);
      if (this.input.lengthSq() > 0) want.add(this.input).clampScalar(-1, 1);
    }
    const maxRate = 0.42;
    for (const ax of ['x', 'y', 'z']) {
      const target = want[ax] * maxRate;
      const diff = target - this.ang[ax];
      this.ang[ax] += Math.sign(diff) * Math.min(Math.abs(diff), accel * dt * rcs);
    }
    if (rcs && want.lengthSq() > 0.05 && Math.random() < dt * 6) { ship.puffRCS((Math.random() * 8) | 0); if (Math.random() < 0.3) audio.thrusterPuff(); }
    const dq = tq.setFromEuler(new THREE.Euler(this.ang.x * dt, this.ang.y * dt, this.ang.z * dt, 'YXZ'));
    this.quat.multiply(dq).normalize();

    // translation: drive couples velocity toward the nose (flight-assisted)
    const thr = sys.throttleAct;
    const fwd = this.forward;
    const goal = fwd.multiplyScalar(thr * VMAX);
    const tau = thr > 0.01 ? 7 : 14;
    this.vel.lerp(goal, Math.min(1, dt / tau));
    this.pos.addScaledVector(this.vel, dt);

    // ring debris hazard
    const rc = Math.hypot(this.pos.x, this.pos.z);
    const inRing = rc > 8700 && rc < 16800 && Math.abs(this.pos.y) < 260;
    const nearSeam = this.pos.distanceTo(POS.seamCenter) < 2200 && Math.abs(this.pos.y) < 320;
    this.ringHazard = inRing || nearSeam ? 1 : 0;
    if (this.ringHazard) {
      const sp = this.speed;
      this.impactTimer -= dt * (0.25 + sp / 120);
      if (this.impactTimer <= 0) {
        this.impactTimer = 0.6 + Math.random() * 2.2;
        const defl = sys.loads.deflector.on && sys.loads.deflector.powered;
        const strength = Math.min(1.2, 0.3 + sp / 260) * (defl ? 0.35 : 1);
        onImpact(strength, defl);
      }
    }
  }

  // world-space bodies the ship can hit
  crashCheck() {
    if (this.pos.length() < PLANET_R * 1.02) return 'planet';
    if (this.pos.distanceTo(POS.ys) < YS_R * 1.01) return 'moon';
    return null;
  }

  fly(toPos, toQuat, dur, opts = {}) {
    return new Promise(res => {
      this.autopilot = { t: 0, dur, fromPos: this.pos.clone(), toPos: toPos.clone(), fromQuat: this.quat.clone(), toQuat: toQuat ? toQuat.clone() : null, ease: opts.ease, qease: opts.qease, keepVel: opts.keepVel, res };
    });
  }
}
