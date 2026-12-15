// Alien swarm: drones that circle and pick at you, fighters that make attack runs and break away.
import * as THREE from 'three';
import { Trail } from './fx.js';

const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tv3 = new THREE.Vector3(), tq = new THREE.Quaternion(), tm = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);

export class Enemy {
  constructor(scene, type, def, model) {
    this.type = type; this.def = def;
    this.obj = new THREE.Group(); this.obj.add(model); scene.add(this.obj);
    this.pos = new THREE.Vector3(); this.vel = new THREE.Vector3(); this.quat = new THREE.Quaternion();
    this.trail = new Trail(scene, 18, def.trailW, def.trail);
    this.hp = def.hp; this.dead = false;
    this.seed = Math.random() * 100;
    this.orbit = new THREE.Vector3().randomDirection();
    this.fireT = 1 + Math.random() * 2; this.burst = 0; this.burstT = 0;
    this.state = 'attack'; this.stateT = 0; this.breakDir = new THREE.Vector3();
    this.hitT = 0; this.spawnT = 0;
  }
  place(pos, look) {
    this.pos.copy(pos);
    tm.lookAt(pos, look, UP); this.quat.setFromRotationMatrix(tm);
    this.vel.set(0, 0, -this.def.speed).applyQuaternion(this.quat);
    this.trail.reset(pos);
    this.spawnT = 0.6;
  }
  get forward() { return tv3.set(0, 0, -1).applyQuaternion(this.quat); }

  update(dt, w) {
    const d = this.def, P = w.player;
    this.stateT += dt; this.hitT = Math.max(0, this.hitT - dt); this.spawnT = Math.max(0, this.spawnT - dt);
    const toP = tv.copy(P.pos).sub(this.pos), dist = toP.length();
    let goal = tv2;
    if (this.type === 'drone') {
      // swarm: aim for a point circling the player, closer when the player is slow
      const t = w.time * 0.6 + this.seed;
      const off = this.orbit.clone().applyAxisAngle(UP, t).multiplyScalar(dist > 400 ? 60 : 140);
      goal.copy(P.pos).addScaledVector(P.vel, Math.min(1.2, dist / 400)).add(off).sub(this.pos);
    } else {
      // fighter: attack run at the player's lead point, then break hard and loop back
      if (this.state === 'attack') {
        goal.copy(P.pos).addScaledVector(P.vel, Math.min(1.5, dist / d.gun.speed)).sub(this.pos);
        if (dist < 110 || this.stateT > 12) { this.state = 'break'; this.stateT = 0; this.breakDir.randomDirection().addScaledVector(this.forward, 1.2).normalize(); }
      } else {
        goal.copy(this.breakDir).multiplyScalar(200);
        if (this.stateT > 2.6 + Math.sin(this.seed) * 0.8) { this.state = 'attack'; this.stateT = 0; }
      }
    }
    // separation from the swarm and avoidance of rocks
    for (const o of w.enemies) {
      if (o === this || o.dead) continue;
      const dd = this.pos.distanceToSquared(o.pos);
      if (dd < 900 && dd > 1e-4) goal.addScaledVector(tv3.copy(this.pos).sub(o.pos).normalize(), 220 / Math.sqrt(dd) * 30);
    }
    const rock = w.rocks.near(tv3.copy(this.pos).addScaledVector(this.vel, 0.7), 30);
    if (rock) goal.addScaledVector(tv3.copy(this.pos).sub(rock.p).normalize(), 400);
    // turn the velocity toward the goal at a limited rate
    const speed = d.speed * (this.type === 'fighter' && this.state === 'break' ? 1.15 : 1) * (dist > 900 ? 1.3 : 1);
    const want = goal.normalize();
    const cur = tv3.copy(this.vel).normalize();
    const angle = Math.acos(THREE.MathUtils.clamp(cur.dot(want), -1, 1));
    const maxA = d.turn * dt;
    if (angle > 1e-4) { const k = Math.min(1, maxA / angle); cur.lerp(want, k).normalize(); }
    this.vel.copy(cur).multiplyScalar(speed);
    this.pos.addScaledVector(this.vel, dt);
    // face along velocity, banking with the turn
    tm.lookAt(this.pos, tv.copy(this.pos).add(this.vel), UP); tq.setFromRotationMatrix(tm);
    this.quat.slerp(tq, 1 - Math.exp(-8 * dt));
    this.obj.position.copy(this.pos); this.obj.quaternion.copy(this.quat);
    const s = this.spawnT > 0 ? 1 - this.spawnT / 0.6 : 1; this.obj.scale.setScalar(Math.max(0.05, s));
    this.obj.updateMatrixWorld();
    this.trail.push(tv.set(...d.engine).applyMatrix4(this.obj.matrixWorld), dt, 0.04);

    // guns: bursts when the player is in front and in range
    this.fireT -= dt;
    if (this.burst > 0) {
      this.burstT -= dt;
      if (this.burstT <= 0) { this.burst--; this.burstT = d.gun.gap; w.enemyFire(this); }
    } else if (this.fireT <= 0 && dist < d.gun.range && this.spawnT <= 0) {
      const facing = this.forward.dot(tv.copy(P.pos).sub(this.pos).normalize());
      if (facing > Math.cos(d.gun.cone)) { this.burst = d.gun.burst; this.burstT = 0; this.fireT = 1 / d.gun.rate * (0.7 + Math.random() * 0.6) * w.fireScale; }
    }
  }
  dispose() { this.obj.parent && this.obj.parent.remove(this.obj); this.trail.dispose(); }
}

// rocks of the ring, as spheres in a spatial hash (scene space)
export class Rocks {
  constructor(list, cell = 120) {
    this.cell = cell; this.map = new Map(); this.list = list;
    for (const r of list) {
      const k = this.key(r.p.x, r.p.y, r.p.z);
      (this.map.get(k) || this.map.set(k, []).get(k)).push(r);
    }
  }
  key(x, y, z) { const c = this.cell; return Math.floor(x / c) + ',' + Math.floor(y / c) + ',' + Math.floor(z / c); }
  // the first rock whose surface is within `pad` of p
  near(p, pad = 0) {
    const c = this.cell, cx = Math.floor(p.x / c), cy = Math.floor(p.y / c), cz = Math.floor(p.z / c);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const l = this.map.get((cx + i) + ',' + (cy + j) + ',' + (cz + k)); if (!l) continue;
      for (const r of l) { const rr = r.r + pad; if (r.p.distanceToSquared(p) < rr * rr) return r; }
    }
    return null;
  }
}
