import * as THREE from 'three';

const EYE = 1.66, RADIUS = 0.28;
const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export class Player {
  constructor(camera, dom, audio) {
    this.camera = camera; this.dom = dom; this.audio = audio;
    this.pos = new THREE.Vector3(0, 0, 0);
    this.yaw = 0; this.pitch = 0;
    this.keys = {};
    this.mode = 'locked';          // walk | seat | locked | cinema
    this.seat = null;              // { pos, yaw, pitch, yawLim, pitchLim }
    this.bob = 0; this.stepPhase = 0; this.shake = 0; this.shakeT = 0;
    this.tween = null;
    this.vel = new THREE.Vector3();
    this.pointerLocked = false;
    this.lookEnabled = true;
    this.speedMul = 1;
    addEventListener('keydown', e => { this.keys[e.code] = true; });
    addEventListener('keyup', e => { this.keys[e.code] = false; });
    addEventListener('blur', () => { this.keys = {}; });
    document.addEventListener('pointerlockchange', () => { this.pointerLocked = document.pointerLockElement === this.dom; });
    document.addEventListener('mousemove', e => {
      if (!this.pointerLocked || !this.lookEnabled) return;
      if (this.mode !== 'walk' && this.mode !== 'seat') return;
      const s = 0.0022;
      this.yaw -= e.movementX * s; this.pitch -= e.movementY * s;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch));
      if (this.mode === 'seat' && this.seat) {
        const dy = wrapAngle(this.yaw - this.seat.yaw);
        this.yaw = this.seat.yaw + Math.max(-this.seat.yawLim, Math.min(this.seat.yawLim, dy));
        this.pitch = Math.max(this.seat.pitch - this.seat.pitchLim, Math.min(this.seat.pitch + this.seat.pitchLim, this.pitch));
      }
    });
  }

  lock() { if (!this.pointerLocked) { try { const p = this.dom.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (e) {} } }
  unlock() { if (document.pointerLockElement) document.exitPointerLock(); }

  setPose(pos, yaw, pitch = 0) { this.pos.copy(pos); this.yaw = yaw; this.pitch = pitch; }

  // smooth camera move to an eye pose, then call done
  moveTo(eye, yaw, pitch, dur = 1.2) {
    return new Promise(res => {
      const fromEye = this.camera.position.clone();
      this.tween = { t: 0, dur, fromEye, toEye: eye.clone(), fromYaw: this.yaw, toYaw: this.yaw + wrapAngle(yaw - this.yaw), fromPitch: this.pitch, toPitch: pitch, res };
    });
  }

  sit(seat) {
    this.mode = 'seat'; this.seat = seat;
    return this.moveTo(seat.eye, seat.yaw, seat.pitch, 1.0);
  }
  async stand(standPos, yaw) {
    this.seat = null; this.mode = 'locked';
    const fy = this.floor(standPos.x, standPos.z);
    await this.moveTo(new THREE.Vector3(standPos.x, fy + EYE, standPos.z), yaw ?? this.yaw, 0, 0.8);
    this.pos.set(standPos.x, fy, standPos.z);
    this.mode = 'walk';
  }
  // floor height under a point (baked nav map); 0 where there is none
  floor(x, z) { const h = this.ship ? this.ship.floorAt(x, z) : 0; return h ?? 0; }
  // put the player somewhere, on the floor
  place(p, yaw, pitch = 0) {
    this.pos.set(p.x, this.floor(p.x, p.z), p.z); this.yaw = yaw; this.pitch = pitch;
    this.camera.position.set(p.x, this.pos.y + EYE, p.z);
  }

  addShake(a) { this.shake = Math.min(1.2, this.shake + a); }

  canStand(x, z) { return this.ship ? this.ship.canStand(x, z, this.pos.y) : true; }

  update(dt) {
    const cam = this.camera;
    this.shakeT += dt;
    this.shake = Math.max(0, this.shake - dt * 0.8);
    if (this.tween) {
      const tw = this.tween; tw.t += dt / tw.dur;
      const k = ease(Math.min(1, tw.t));
      cam.position.lerpVectors(tw.fromEye, tw.toEye, k);
      this.yaw = tw.fromYaw + (tw.toYaw - tw.fromYaw) * k;
      this.pitch = tw.fromPitch + (tw.toPitch - tw.fromPitch) * k;
      this._applyRot();
      if (tw.t >= 1) { this.tween = null; tw.res(); }
      return;
    }
    if (this.mode === 'cinema') return;
    if (this.mode === 'walk') {
      const k = this.keys;
      const fwd = (k.KeyW || k.ArrowUp ? 1 : 0) - (k.KeyS || k.ArrowDown ? 1 : 0);
      const str = (k.KeyD || k.ArrowRight ? 1 : 0) - (k.KeyA || k.ArrowLeft ? 1 : 0);
      const run = k.ShiftLeft || k.ShiftRight;
      const speed = (run ? 4.2 : 2.3) * this.speedMul;
      const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
      const want = new THREE.Vector3(-sy * fwd + cy * str, 0, -cy * fwd - sy * str);
      if (want.lengthSq() > 1) want.normalize();
      want.multiplyScalar(speed);
      this.vel.lerp(want, Math.min(1, dt * 10));
      const nx = this.pos.x + this.vel.x * dt, nz = this.pos.z + this.vel.z * dt;
      if (this.canStand(nx, nz)) { this.pos.x = nx; this.pos.z = nz; }
      else if (this.canStand(nx, this.pos.z)) { this.pos.x = nx; this.vel.z *= 0.5; }
      else if (this.canStand(this.pos.x, nz)) { this.pos.z = nz; this.vel.x *= 0.5; }
      else this.vel.multiplyScalar(0.2);
      // follow the floor: steps and ramps
      const fy = this.ship ? this.ship.floorAt(this.pos.x, this.pos.z) : 0;
      if (fy != null) this.pos.y += (fy - this.pos.y) * Math.min(1, dt * 14);
      const sp = Math.hypot(this.vel.x, this.vel.z);
      if (sp > 0.3) {
        const prev = this.stepPhase;
        this.stepPhase += dt * sp * 1.9;
        if (Math.floor(prev / Math.PI) !== Math.floor(this.stepPhase / Math.PI)) this.audio.footstep(run);
      }
      this.bob += ((sp > 0.3 ? 1 : 0) - this.bob) * Math.min(1, dt * 6);
      const by = Math.abs(Math.sin(this.stepPhase)) * 0.045 * this.bob - 0.02 * this.bob;
      const bx = Math.cos(this.stepPhase) * 0.02 * this.bob;
      cam.position.set(this.pos.x + Math.cos(this.yaw) * bx, this.pos.y + EYE + by, this.pos.z - Math.sin(this.yaw) * bx);
    } else if (this.mode === 'seat' && this.seat) {
      cam.position.copy(this.seat.eye);
    }
    this._applyRot();
  }

  _applyRot() {
    const cam = this.camera;
    const s = this.shake * this.shake;
    const t = this.shakeT;
    const sx = s * 0.025 * (Math.sin(t * 37) + Math.sin(t * 23.3) * 0.6);
    const sy = s * 0.025 * (Math.sin(t * 31) + Math.sin(t * 19.1) * 0.6);
    cam.rotation.order = 'YXZ';
    cam.rotation.set(this.pitch + sy, this.yaw + sx, s * 0.01 * Math.sin(t * 13));
  }
}
export function wrapAngle(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
export { EYE };
