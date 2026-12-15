// Ship and enemy definitions, and loading of their (downloaded, CC BY) models.
import * as THREE from 'three';
import { loadGLTF } from './materials.js';

const C = (r, g, b) => new THREE.Color(r, g, b);

export const SHIPS = {
  interceptor: {
    name: 'Hodbin', model: 's_hodbin', len: 26, rotY: Math.PI, radius: 8,
    hull: 140, shield: 90, shieldRegen: 10, shieldDelay: 4.5,
    turn: 1.5, rollRate: 2.1, accel: 1.25,
    cruise: 170, boost: 430, brake: 45, strafe: 50, boostDrain: 0.26, boostRegen: 0.2,
    warp: 2600,
    gun: { rate: 9, dmg: 11, speed: 1900, spread: 0.003, heat: 0.04, cool: 0.5, life: 2.2, color: C(6, 4.4, 2.6), len: 26, w: 0.24 },
    rail: { charge: 0.85, dmg: 140, range: 7000, cool: 2.2, color: C(2.4, 4.2, 9) },
    muzzles: [[-3.4, -1.2, -12.5], [3.4, -1.2, -12.5]],
    engines: [[-2.6, 0.6, 12.4], [2.6, 0.6, 12.4]],
    engineColor: C(1.3, 0.9, 0.55),
    cam: { back: 44, up: 10.5, look: 90 },
  },
};

export const ENEMIES = {
  drone: {
    name: 'Drone', model: 'e_drone', len: 8, rotY: Math.PI, radius: 4.4,
    hp: 26, speed: 210, turn: 2.4, score: 10,
    gun: { rate: 1.3, burst: 3, gap: 0.11, dmg: 6, speed: 520, spread: 0.03, range: 900, cone: 0.22, life: 2.2, color: C(1.4, 5.5, 1.2), len: 7, w: 0.55 },
    trail: C(0.5, 1.6, 0.4), trailW: 0.6, engine: [0, 0, 3],
  },
  fighter: {
    name: 'Fighter', model: 'e_fighter', len: 14, rotY: Math.PI, radius: 6.5,
    hp: 95, speed: 240, turn: 1.6, score: 30,
    gun: { rate: 0.32, burst: 4, gap: 0.12, dmg: 5, speed: 520, spread: 0.035, range: 1200, cone: 0.16, life: 2.2, color: C(6, 2.2, 4.5), len: 9, w: 0.6 },
    trail: C(1.6, 0.5, 1.3), trailW: 1.1, engine: [0, 0.5, 5.2],
  },
};

// a ready-to-clone model: centred, scaled to its length, nose along -Z
const cache = new Map();
export function shipModel(name, len, rotY, envMap) {
  if (!cache.has(name)) cache.set(name, loadGLTF(name).then(g => {
    const src = g.scene; src.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(src), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    const s = len / Math.max(size.x, size.z);
    const pivot = new THREE.Group(); pivot.add(src);
    src.position.sub(c); pivot.scale.setScalar(s);
    const holder = new THREE.Group(); holder.add(pivot); holder.rotation.y = rotY;
    src.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (envMap) { m.envMap = envMap; m.envMapIntensity = 0.9; }
        if (m.emissive && m.emissiveMap) m.emissiveIntensity = Math.max(m.emissiveIntensity, 2.2);
        // hulls exported as 'blend' but fully opaque: draw them solid, or anything transparent behind (the ring sheet) paints over them
        if (m.transparent && m.opacity >= 1 && !m.alphaMap) { m.transparent = false; m.depthWrite = true; }
        m.needsUpdate = true;
      }
    });
    const T = new THREE.Group(); T.add(holder);
    T.userData.size = size.multiplyScalar(s);
    return T;
  }));
  return cache.get(name);
}
export function setEnv(envMap) {
  for (const p of cache.values()) p.then(T => T.traverse(o => { if (!o.isMesh) return; for (const m of Array.isArray(o.material) ? o.material : [o.material]) { m.envMap = envMap; m.needsUpdate = true; } }));
}
