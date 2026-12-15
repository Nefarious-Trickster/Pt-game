// The leviathan: the swarm's mother, a cephalopod half a kilometre long. Its two glowing head sacs
// are the weak points; with both burst, the heart in its mouth opens. It hangs at a distance,
// breathes slow spore volleys, sheds new flocks and, once wounded, lunges straight through you.
import * as THREE from 'three';
import { loadGLTF } from './materials.js';

const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tm = new THREE.Matrix4(), tq = new THREE.Quaternion();
const V = (x, y, z) => new THREE.Vector3(x, y, z);
export const BOSS_SCALE = 85; // model units -> metres (the model is ~5.4 units tall)
let proto = null;

// baked float geometry in model space (head up +Y, face +Z, tentacles trailing -Y/-Z)
export async function loadLeviathan() {
  if (proto) return proto;
  const g = await loadGLTF('b_ceph'); g.scene.updateMatrixWorld(true);
  const parts = [];
  g.scene.traverse(o => {
    if (!o.isMesh) return;
    const src = o.geometry, geo = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'tangent', 'uv']) {
      const a = src.getAttribute(name); if (!a) continue;
      const arr = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) arr[i * a.itemSize + k] = a.getComponent(i, k);
      geo.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
    }
    if (src.index) geo.setIndex(Array.from(src.index.array));
    geo.applyMatrix4(o.matrixWorld);
    parts.push({ geo, mat: o.material });
  });
  return (proto = parts);
}

let glowTex = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(255,255,255,0.55)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.12)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return (glowTex = new THREE.CanvasTexture(c));
}

const SPORE_MAX = 220;

export class Leviathan {
  constructor(scene, parts, pos, envMap) {
    this.scene = scene;
    this.obj = new THREE.Group(); this.obj.position.copy(pos);
    this.inner = new THREE.Group(); this.inner.rotation.x = 0.55; this.inner.scale.setScalar(BOSS_SCALE);
    this.obj.add(this.inner); scene.add(this.obj);
    this.uni = {
      uTime: { value: 0 }, uHit: { value: 0 }, uCharge: { value: 0 }, uRage: { value: 0 }, uFade: { value: 1 },
      uDead: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
    };
    for (const { geo, mat } of parts) {
      const m = mat.clone();
      m.emissiveIntensity = 2.6; m.envMap = envMap || null; m.envMapIntensity = 0.5;
      m.onBeforeCompile = sh => {
        Object.assign(sh.uniforms, this.uni);
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uTime; varying vec3 vM;')
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vM = position;
            float hang = max(0.0, -position.y - 0.35);
            transformed.x += sin(uTime * 1.25 + position.y * 1.6 + position.z * 0.9 + position.x * 2.0) * 0.13 * hang;
            transformed.z += cos(uTime * 0.95 + position.y * 1.3 + position.x * 1.7) * 0.11 * hang;
            transformed.y += sin(uTime * 0.7 + position.x * 3.0) * 0.04 * hang;`);
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float uHit, uCharge, uRage, uFade; uniform vec4 uDead[3]; varying vec3 vM;')
          .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
            float dim = 1.0;
            for (int i = 0; i < 3; i++) if (uDead[i].w > 0.0) dim *= smoothstep(uDead[i].w * 0.6, uDead[i].w * 1.6, distance(vM, uDead[i].xyz));
            vec3 rage = vec3(dot(totalEmissiveRadiance, vec3(0.4))) * vec3(2.4, 0.55, 1.5);
            totalEmissiveRadiance = mix(totalEmissiveRadiance, rage, uRage) * dim * (1.0 + uCharge * 2.2 + uHit * 1.6) * uFade;`);
      };
      const mesh = new THREE.Mesh(geo, m);
      mesh.frustumCulled = false; mesh.castShadow = false; mesh.receiveShadow = false;
      this.inner.add(mesh);
    }
    // weak points (model space). The heart is shut until both sacs burst.
    this.weak = [
      { key: 'sac', p: V(-0.62, 0.38, 0.62), r: 0.36, hp: 700, max: 700, open: true, color: new THREE.Color(0.6, 2.4, 3.2) },
      { key: 'sac', p: V(0.62, 0.38, 0.62), r: 0.36, hp: 700, max: 700, open: true, color: new THREE.Color(0.6, 2.4, 3.2) },
      { key: 'heart', p: V(0, -0.5, 0.78), r: 0.34, hp: 1100, max: 1100, open: false, color: new THREE.Color(3.2, 0.9, 2.2) },
    ];
    for (const w of this.weak) {
      w.world = new THREE.Vector3(); w.vel = new THREE.Vector3();
      w.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: w.color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
      w.glow.position.copy(w.p).add(V(0, 0, 0.1)); w.glow.scale.setScalar(w.r * 2.2);
      this.inner.add(w.glow);
      if (!w.open) w.glow.visible = false;
    }
    // body collision spheres (model space)
    this.body = [[V(0, 0.45, -0.05), 1.1], [V(0, -0.75, -0.35), 0.95], [V(0, -1.9, -1.2), 0.85], [V(0, -2.9, -2.4), 0.7]]
      .map(([p, r]) => ({ p, r, world: new THREE.Vector3() }));
    this.mouth = V(0, -0.55, 0.85);

    // spores: slow glowing seeds, one Points cloud
    this.sp = { pos: new Float32Array(SPORE_MAX * 3), vel: new Float32Array(SPORE_MAX * 3), life: new Float32Array(SPORE_MAX) };
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPORE_MAX * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.sporeGeo = sg;
    this.spores = new THREE.Points(sg, new THREE.PointsMaterial({ map: glowTexture(), size: 46, sizeAttenuation: true, color: new THREE.Color(1.2, 3.4, 3.0), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    this.spores.frustumCulled = false; scene.add(this.spores);
    this.sporeCore = new THREE.Points(sg, new THREE.PointsMaterial({ map: glowTexture(), size: 14, sizeAttenuation: true, color: new THREE.Color(6, 7, 7), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    this.sporeCore.frustumCulled = false; scene.add(this.sporeCore);

    this.pos = this.obj.position; this.vel = new THREE.Vector3();
    this.phase = 1; this.t = 0; this.orbitA = Math.random() * Math.PI * 2;
    this.act = null; this.actT = 4; this.cycle = 0; this.broodT = 9; this.callT = 2; this.hurtT = 0;
    this.dead = false; this.dying = 0;
  }
  get hpK() { let h = 0, m = 0; for (const w of this.weak) { h += Math.max(0, w.hp); m += w.max; } return h / m; }
  worldOf(p, out) { return out.copy(p).applyMatrix4(this.inner.matrixWorld); }

  // w: { player, flockCount(), brood(pos, n), onWindup(kind), onSpore(pos), onLunge(), onBody(dmg, vel), onSporeHit(dmg, vel), onCall(name, pos), onPhase(n), onDeathBlast(pos, big), onDead() }
  update(dt, w) {
    const P = w.player; this.t += dt; this.uni.uTime.value = this.t;
    this.uni.uHit.value = Math.max(0, this.uni.uHit.value - dt * 4);
    if (this.dying > 0) return this._die(dt, w);
    if (this.phase === 2) this.uni.uRage.value = Math.min(0.8, this.uni.uRage.value + dt * 0.35);
    const toP = tv.copy(P.pos).sub(this.pos), dP = toP.length();
    // ---- movement: drift on a slow orbit around the fight, or a straight lunge
    if (this.act && this.act.kind === 'lunge' && this.act.go) {
      this.vel.copy(this.act.dir).multiplyScalar(this.act.speed);
    } else {
      const R = this.phase === 1 ? 1500 : 1050, sp = (this.phase === 1 ? 130 : 190) * (dP > 2600 ? 2.6 : 1);
      this.orbitA += dt * (this.phase === 1 ? 0.05 : 0.08);
      const goal = tv2.set(Math.cos(this.orbitA) * R, Math.sin(this.t * 0.11) * 260, Math.sin(this.orbitA) * R).add(P.pos);
      const want = goal.sub(this.pos); const d = want.length();
      want.multiplyScalar(Math.min(sp, d * 0.25) / Math.max(1, d));
      this.vel.lerp(want, 1 - Math.exp(-0.6 * dt));
    }
    this.pos.addScaledVector(this.vel, dt);
    // ---- facing: watch the player; during a lunge, face along the charge
    const look = this.act && this.act.kind === 'lunge' && this.act.go ? tv2.copy(this.pos).add(this.act.dir) : P.pos;
    // Matrix4.lookAt(eye, target) puts +Z along eye - target: the creature's face (+Z) turns to the player
    tm.lookAt(look, this.pos, THREE.Object3D.DEFAULT_UP); tq.setFromRotationMatrix(tm);
    this.obj.quaternion.slerp(tq, 1 - Math.exp(-(this.act && this.act.go ? 2.5 : 0.7) * dt));
    this.obj.updateMatrixWorld(true);
    for (const b of this.body) this.worldOf(b.p, b.world);
    for (const k of this.weak) { const prev = tv2.copy(k.world); this.worldOf(k.p, k.world); k.vel.copy(k.world).sub(prev).divideScalar(Math.max(1e-3, dt)); }
    // weak point glows breathe
    for (const k of this.weak) if (k.glow.visible) k.glow.material.opacity = 0.55 + 0.25 * Math.sin(this.t * 2.2 + k.p.x * 3) + this.uni.uCharge.value * 0.4;

    // ---- the act cycle: volley, brood, (phase 2) lunge
    if (!this.act) {
      this.actT -= dt;
      if (this.actT <= 0) {
        const list = this.phase === 1 ? ['volley', 'volley', 'brood'] : ['volley', 'lunge', 'volley', 'lunge', 'brood'];
        let kind = list[this.cycle++ % list.length];
        if (kind === 'brood' && w.flockCount() >= (this.phase === 1 ? 1 : 2)) kind = 'volley';
        if (kind === 'lunge' && dP > 2600) kind = 'volley';
        this.act = { kind, t: kind === 'lunge' ? 2.1 : kind === 'brood' ? 1.6 : 1.4, go: false };
        w.onWindup(kind, this);
      }
    } else {
      const a = this.act; a.t -= dt;
      this.uni.uCharge.value = a.go ? Math.max(0, this.uni.uCharge.value - dt * 3) : Math.min(1, this.uni.uCharge.value + dt * 1.2);
      if (!a.go && a.t <= 0) {
        a.go = true;
        const mouth = this.worldOf(this.mouth, new THREE.Vector3());
        if (a.kind === 'volley') {
          // a fan aimed at where you'll be: hold your line and it finds you
          const sp = this.phase === 1 ? 360 : 430;
          const r = tv.copy(P.pos).sub(mouth), tt = r.length() / sp;
          const aim = tv2.copy(P.pos).addScaledVector(P.vel, tt * 0.9).sub(mouth).normalize();
          const side = new THREE.Vector3().crossVectors(aim, THREE.Object3D.DEFAULT_UP).normalize(), up = new THREE.Vector3().crossVectors(side, aim);
          const n = this.phase === 1 ? 7 : 11, ring = this.phase === 1 ? 0.055 : 0.07;
          this._spore(mouth, aim, sp);
          for (let i = 0; i < n - 1; i++) {
            const ang = i / (n - 1) * Math.PI * 2, rr = ring * (i % 2 ? 1 : 1.9);
            this._spore(mouth, tv.copy(aim).addScaledVector(side, Math.cos(ang) * rr).addScaledVector(up, Math.sin(ang) * rr).normalize(), sp * (0.92 + Math.random() * 0.1));
          }
          w.onSpore(mouth);
          a.t = 0.5;
        } else if (a.kind === 'brood') {
          w.brood(mouth, this.phase === 1 ? 26 : 22);
          a.t = 1.0;
        } else if (a.kind === 'lunge') {
          a.dir = tv.copy(P.pos).sub(this.pos).normalize().clone(); a.speed = 720; a.t = Math.min(4, (dP + 900) / 720); a.hit = false;
          w.onLunge(this);
        }
      } else if (a.go && a.t <= 0) {
        this.act = null; this.actT = this.phase === 1 ? 3.2 + Math.random() * 1.5 : 2.2 + Math.random() * 1.2;
        if (a.kind === 'lunge') this.vel.multiplyScalar(0.25);
      }
    }
    // ---- calls: the whale song carries for kilometres
    this.callT -= dt;
    if (this.callT <= 0) { this.callT = 6 + Math.random() * 6; w.onCall(['whale_hi', 'whale_lo', 'whale_mid', 'whale_ans'][(Math.random() * 4) | 0], this.pos); }

    // ---- body contact: you can't fly through it
    this.hurtT = Math.max(0, this.hurtT - dt);
    if (!P.dead) for (const b of this.body) {
      const r = b.r * BOSS_SCALE + P.def.radius, d = tv.copy(P.pos).sub(b.world), dl = d.length();
      if (dl < r) {
        d.divideScalar(Math.max(1e-3, dl));
        P.pos.copy(b.world).addScaledVector(d, r);
        const vn = P.vel.dot(d); if (vn < 0) P.vel.addScaledVector(d, -vn * 1.5);
        const lunging = this.act && this.act.kind === 'lunge' && this.act.go;
        if (lunging && !this.act.hit) { this.act.hit = true; P.vel.addScaledVector(d, 380); w.onBody(45, this.vel); this.hurtT = 1; }
        else if (this.hurtT <= 0) { w.onBody(14, this.vel); this.hurtT = 1; }
        break;
      }
    }
    this._sporeStep(dt, w);
  }
  _spore(from, dir, sp) {
    const S = this.sp; let i = -1; for (let k = 0; k < SPORE_MAX; k++) if (S.life[k] <= 0) { i = k; break; } if (i < 0) return;
    S.life[i] = 7; S.pos[i * 3] = from.x; S.pos[i * 3 + 1] = from.y; S.pos[i * 3 + 2] = from.z;
    S.vel[i * 3] = dir.x * sp; S.vel[i * 3 + 1] = dir.y * sp; S.vel[i * 3 + 2] = dir.z * sp;
  }
  _sporeStep(dt, w) {
    const S = this.sp, P = w.player, arr = this.sporeGeo.attributes.position.array; let n = 0;
    this.sporeIT = Math.max(0, (this.sporeIT || 0) - dt);
    for (let i = 0; i < SPORE_MAX; i++) {
      if (S.life[i] <= 0) continue;
      S.life[i] -= dt;
      const i3 = i * 3;
      // they lean toward you for their first seconds: a gentle seek, easy to out-turn
      if (S.life[i] > 5) {
        const vx = S.vel[i3], vy = S.vel[i3 + 1], vz = S.vel[i3 + 2], sp = Math.hypot(vx, vy, vz);
        tv.set(P.pos.x - S.pos[i3], P.pos.y - S.pos[i3 + 1], P.pos.z - S.pos[i3 + 2]).normalize();
        tv2.set(vx / sp, vy / sp, vz / sp); const k = Math.min(1, 0.22 * dt / Math.max(0.05, tv2.angleTo(tv)));
        tv2.lerp(tv, k).normalize().multiplyScalar(sp); S.vel[i3] = tv2.x; S.vel[i3 + 1] = tv2.y; S.vel[i3 + 2] = tv2.z;
      }
      // swept test against the ship this step
      const rx = S.pos[i3] - P.pos.x, ry = S.pos[i3 + 1] - P.pos.y, rz = S.pos[i3 + 2] - P.pos.z;
      const ux = S.vel[i3] - P.vel.x, uy = S.vel[i3 + 1] - P.vel.y, uz = S.vel[i3 + 2] - P.vel.z, u2 = ux * ux + uy * uy + uz * uz;
      const tc = Math.min(dt, Math.max(0, -(rx * ux + ry * uy + rz * uz) / Math.max(1e-6, u2)));
      const qx = rx + ux * tc, qy = ry + uy * tc, qz = rz + uz * tc;
      S.pos[i3] += S.vel[i3] * dt; S.pos[i3 + 1] += S.vel[i3 + 1] * dt; S.pos[i3 + 2] += S.vel[i3 + 2] * dt;
      if (!P.dead && this.sporeIT <= 0 && qx * qx + qy * qy + qz * qz < 19 * 19) { this.sporeIT = 0.5; S.life[i] = 0; w.onSporeHit(this.phase === 1 ? 12 : 15, tv.set(S.vel[i3], S.vel[i3 + 1], S.vel[i3 + 2]), tv2.set(S.pos[i3], S.pos[i3 + 1], S.pos[i3 + 2])); continue; }
      if (S.life[i] <= 0) continue;
      arr[n * 3] = S.pos[i3]; arr[n * 3 + 1] = S.pos[i3 + 1]; arr[n * 3 + 2] = S.pos[i3 + 2]; n++;
    }
    this.sporeGeo.setDrawRange(0, n); this.sporeGeo.attributes.position.needsUpdate = true;
    this.spores.material.size = 46 * (0.85 + 0.15 * Math.sin(this.t * 9));
  }
  // nearest thing a segment hits: { k: weak index, or -1 for the armoured body, p: hit point }
  hitSegment(a, b) {
    if (this.dying > 0) return null;
    const ab = tv.copy(b).sub(a), L2 = Math.max(1e-6, ab.lengthSq());
    // cheap reject
    const t0 = THREE.MathUtils.clamp(tv2.copy(this.pos).sub(a).dot(ab) / L2, 0, 1);
    if (tv2.copy(a).addScaledVector(ab, t0).distanceToSquared(this.pos) > (4.5 * BOSS_SCALE) ** 2) return null;
    let best = null, bt = 2;
    const test = (c, r, k) => {
      const t = THREE.MathUtils.clamp(tv2.copy(c).sub(a).dot(ab) / L2, 0, 1);
      if (t < bt && tv2.copy(a).addScaledVector(ab, t).distanceToSquared(c) < r * r) { bt = t; best = { k, p: a.clone().addScaledVector(ab, t) }; }
    };
    this.weak.forEach((w, k) => { if (w.hp > 0) test(w.world, w.r * BOSS_SCALE * 1.15, k); });
    if (best) return best;
    for (const s of this.body) test(s.world, s.r * BOSS_SCALE, -1);
    return best;
  }
  // a long line (the railgun): first hit along it
  lineHit(from, dir, len) {
    const to = tv.copy(from).addScaledVector(dir, len).clone();
    const h = this.hitSegment(from, to);
    if (h) h.t = h.p.distanceTo(from);
    return h;
  }
  // damage a weak point; returns 'shut' | 'hit' | 'burst' | 'kill'
  damage(k, n, w) {
    const wp = this.weak[k];
    if (!wp.open || wp.hp <= 0) return 'shut';
    wp.hp -= n; this.uni.uHit.value = Math.min(1, this.uni.uHit.value + n / 60);
    if (wp.hp > 0) return 'hit';
    wp.glow.visible = false;
    this.uni.uDead.value[k].set(wp.p.x, wp.p.y, wp.p.z, wp.r);
    if (wp.key === 'heart') { this.dying = 0.0001; this.act = null; return 'kill'; }
    if (this.weak.every(x => x.key !== 'sac' || x.hp <= 0)) {
      this.phase = 2; this.weak[2].open = true; this.weak[2].glow.visible = true; this.uni.uRage.value = 0.01;
      this.act = null; this.actT = 2.5; this.cycle = 1; // a lunge first
      w && w.onPhase(2);
    }
    return 'burst';
  }
  _die(dt, w) {
    this.dying += dt;
    this.uni.uRage.value = 1; this.uni.uCharge.value = Math.max(0, 1 - this.dying * 0.4);
    this.uni.uFade.value = Math.max(0, 1 - this.dying / 5);
    this.vel.multiplyScalar(Math.exp(-0.6 * dt)); this.pos.addScaledVector(this.vel, dt);
    this.obj.rotateX(dt * 0.05); this.obj.updateMatrixWorld(true);
    this._blastT = (this._blastT || 0) - dt;
    if (this._blastT <= 0 && this.dying < 4.2) {
      this._blastT = 0.18 + Math.random() * 0.2;
      const b = this.body[(Math.random() * this.body.length) | 0];
      const p = this.worldOf(b.p, new THREE.Vector3()).add(new THREE.Vector3().randomDirection().multiplyScalar(b.r * BOSS_SCALE * 0.8));
      w.onDeathBlast(p, false);
    }
    if (this.dying >= 4.2 && !this._final) { this._final = true; w.onDeathBlast(this.worldOf(this.weak[2].p, new THREE.Vector3()), true); }
    this._sporeStep(dt, w);
    if (this.dying > 6.5) { this.dispose(); w.onDead(); }
  }
  dispose() {
    if (this.dead) return; this.dead = true;
    this.scene.remove(this.obj, this.spores, this.sporeCore);
    this.obj.traverse(o => { if (o.material) o.material.dispose(); });
    this.sporeGeo.dispose(); this.spores.material.dispose(); this.sporeCore.material.dispose();
  }
}
