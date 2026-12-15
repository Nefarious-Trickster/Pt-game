// Combat effects: energy bolts, explosion particles, engine trails, shockwaves and a small light pool.
import * as THREE from 'three';

const LOGV_PARS = '#include <common>\n#include <logdepthbuf_pars_vertex>\n';
const LOGV = '\n#include <logdepthbuf_vertex>\n';
const LOGF_PARS = '#include <logdepthbuf_pars_fragment>\n';
const LOGF = '\n#include <logdepthbuf_fragment>\n';
const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tq = new THREE.Quaternion(), tm = new THREE.Matrix4(), ts = new THREE.Vector3(), Z = new THREE.Vector3(0, 0, 1);

// ------------------------------------------------------------------ bolts
export class Bolts {
  constructor(scene, max = 600) {
    const geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1, false); geo.rotateX(Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, new THREE.Color());
    this.mesh.frustumCulled = false; this.mesh.count = 0;
    scene.add(this.mesh);
    this.list = Array.from({ length: max }, () => ({ on: false, p: new THREE.Vector3(), prev: new THREE.Vector3(), v: new THREE.Vector3(), life: 0, dmg: 0, team: 0, len: 8, w: 0.35, col: new THREE.Color() }));
  }
  fire(pos, vel, { team, dmg, life = 1.6, len = 8, w = 0.35, color }) {
    const b = this.list.find(b => !b.on); if (!b) return null;
    b.on = true; b.p.copy(pos); b.prev.copy(pos); b.v.copy(vel); b.life = life; b.dmg = dmg; b.team = team; b.len = len; b.w = w; b.col.copy(color);
    return b;
  }
  update(dt, hit) {
    let n = 0;
    for (const b of this.list) {
      if (!b.on) continue;
      b.life -= dt;
      if (b.life <= 0) { b.on = false; continue; }
      b.prev.copy(b.p); b.p.addScaledVector(b.v, dt);
      if (hit(b)) { b.on = false; continue; }
      const sp = b.v.length();
      tq.setFromUnitVectors(Z, tv.copy(b.v).divideScalar(sp || 1));
      tm.compose(tv2.copy(b.p).addScaledVector(b.v, -b.len * 0.5 / (sp || 1)), tq, ts.set(b.w, b.w, b.len));
      this.mesh.setMatrixAt(n, tm); this.mesh.setColorAt(n, b.col); n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
  clear() { for (const b of this.list) b.on = false; }
}

// ------------------------------------------------------------------ particles (fire, sparks, smoke glow, debris embers)
export class Particles {
  constructor(scene, max = 4000) {
    this.max = max;
    const g = new THREE.BufferGeometry();
    this.aPos = new Float32Array(max * 3); this.aCol = new Float32Array(max * 4); this.aSize = new Float32Array(max);
    g.setAttribute('position', new THREE.BufferAttribute(this.aPos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('pcol', new THREE.BufferAttribute(this.aCol, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('psize', new THREE.BufferAttribute(this.aSize, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 800 } },
      vertexShader: LOGV_PARS + `attribute vec4 pcol; attribute float psize; varying vec4 vC; uniform float uScale;
        void main(){ vC=pcol; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_Position=projectionMatrix*mv;
          gl_PointSize = psize<=0.0 ? 0.0 : max(1.5, psize*uScale/max(0.5,-mv.z)); ${LOGV} }`,
      fragmentShader: LOGF_PARS + `varying vec4 vC; void main(){ ${LOGF} vec2 c=gl_PointCoord-0.5; float d=length(c)*2.0;
          float a = vC.a<0.0 ? smoothstep(1.0,0.0,d) : exp(-d*d*3.5);
          if(a<0.01) discard; gl_FragColor=vec4(vC.rgb*a*abs(vC.a),1.0); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(g, this.mat); this.points.frustumCulled = false; this.points.renderOrder = 5;
    scene.add(this.points);
    this.p = Array.from({ length: max }, () => ({ life: 0, max: 1, x: new THREE.Vector3(), v: new THREE.Vector3(), s0: 1, s1: 1, c0: new THREE.Color(), c1: new THREE.Color(), drag: 0, soft: false }));
    this.next = 0;
  }
  emit(pos, vel, life, s0, s1, c0, c1, drag = 0, soft = false) {
    const p = this.p[this.next]; this.next = (this.next + 1) % this.max;
    p.life = life; p.max = life; p.x.copy(pos); p.v.copy(vel); p.s0 = s0; p.s1 = s1; p.c0.copy(c0); p.c1.copy(c1); p.drag = drag; p.soft = soft;
  }
  update(dt) {
    const P = this.aPos, C = this.aCol, S = this.aSize;
    for (let i = 0; i < this.max; i++) {
      const p = this.p[i];
      if (p.life <= 0) { if (S[i] !== 0) S[i] = 0; continue; }
      p.life -= dt;
      if (p.drag) p.v.multiplyScalar(Math.exp(-p.drag * dt));
      p.x.addScaledVector(p.v, dt);
      const k = 1 - Math.max(0, p.life) / p.max;
      P[i * 3] = p.x.x; P[i * 3 + 1] = p.x.y; P[i * 3 + 2] = p.x.z;
      const f = p.life <= 0 ? 0 : (1 - k) * (1 - k);
      C[i * 4] = (p.c0.r + (p.c1.r - p.c0.r) * k); C[i * 4 + 1] = (p.c0.g + (p.c1.g - p.c0.g) * k); C[i * 4 + 2] = (p.c0.b + (p.c1.b - p.c0.b) * k);
      C[i * 4 + 3] = p.soft ? f : -f;
      S[i] = p.life <= 0 ? 0 : p.s0 + (p.s1 - p.s0) * Math.sqrt(k);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.pcol.needsUpdate = true; g.attributes.psize.needsUpdate = true;
  }
  clear() { for (const p of this.p) p.life = 0; }
}

// ------------------------------------------------------------------ ribbon trails (billboarded, fading)
const trailMat = () => new THREE.ShaderMaterial({
  uniforms: {},
  vertexShader: LOGV_PARS + `attribute float fade; attribute vec3 tcol; varying float vF; varying vec3 vC; varying float vS;
    attribute float side; void main(){ vF=fade; vC=tcol; vS=side; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_Position=projectionMatrix*mv; ${LOGV} }`,
  fragmentShader: LOGF_PARS + `varying float vF; varying vec3 vC; varying float vS; void main(){ ${LOGF} float e=1.0-abs(vS); gl_FragColor=vec4(vC*vF*vF*e*e,1.0); }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});
export class Trail {
  constructor(scene, n = 24, width = 0.8, color = new THREE.Color(1, 0.6, 0.3)) {
    this.n = n; this.width = width; this.color = color.clone();
    this.pts = Array.from({ length: n }, () => new THREE.Vector3()); this.count = 0;
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(n * 2 * 3); this.fade = new Float32Array(n * 2); this.col = new Float32Array(n * 2 * 3); this.side = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { this.side[i * 2] = -1; this.side[i * 2 + 1] = 1; }
    const idx = []; for (let i = 0; i < n - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    g.setIndex(idx);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('fade', new THREE.BufferAttribute(this.fade, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('tcol', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('side', new THREE.BufferAttribute(this.side, 1));
    this.mesh = new THREE.Mesh(g, Trail.mat || (Trail.mat = trailMat()));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 4;
    scene.add(this.mesh);
    this.t = 0; this.intensity = 1;
  }
  reset(p) { this.count = 0; if (p) { for (const q of this.pts) q.copy(p); } }
  push(p, dt, every = 0.03) {
    this.t += dt;
    if (this.count === 0 || this.t >= every) {
      this.t = 0;
      const last = this.pts.pop(); last.copy(p); this.pts.unshift(last);
      this.count = Math.min(this.n, this.count + 1);
    } else this.pts[0].copy(p);
  }
  update(cam) {
    const n = this.n, c = this.color, k = this.intensity;
    for (let i = 0; i < n; i++) {
      const a = this.pts[Math.min(i, this.count - 1)] || this.pts[0], b = this.pts[Math.min(i + 1, this.count - 1)] || a;
      const dir = tv.copy(i === 0 ? a : this.pts[i - 1] || a).sub(b); if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      const side = tv2.copy(a).sub(cam).cross(dir).normalize().multiplyScalar(this.width * (1 - i / n * 0.6));
      this.pos.set([a.x - side.x, a.y - side.y, a.z - side.z, a.x + side.x, a.y + side.y, a.z + side.z], i * 6);
      const f = i < this.count ? (1 - i / (n - 1)) * k : 0;
      this.fade[i * 2] = this.fade[i * 2 + 1] = f;
      this.col.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6);
    }
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.fade.needsUpdate = true; g.attributes.tcol.needsUpdate = true;
  }
  dispose() { this.mesh.parent && this.mesh.parent.remove(this.mesh); this.mesh.geometry.dispose(); }
}

// ------------------------------------------------------------------ flashes and shockwaves (camera-facing sprites)
function radialTex() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.2, 'rgba(255,255,255,0.6)'); g.addColorStop(0.5, 'rgba(255,255,255,0.15)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function ringTex() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d'), g = x.createRadialGradient(128, 128, 60, 128, 128, 128);
  g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.75, 'rgba(255,255,255,0.0)'); g.addColorStop(0.9, 'rgba(255,255,255,0.9)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
export class Flashes {
  constructor(scene, max = 48) {
    const glow = radialTex(), ring = ringTex();
    this.list = [];
    for (let i = 0; i < max; i++) {
      const m = new THREE.SpriteMaterial({ map: i % 3 === 2 ? ring : glow, color: 0xffffff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false });
      const s = new THREE.Sprite(m); s.visible = false; s.renderOrder = 6; scene.add(s);
      this.list.push({ s, ring: i % 3 === 2, life: 0, max: 1, s0: 1, s1: 1, col: new THREE.Color(), follow: null });
    }
  }
  add(pos, { size = 10, grow = 2, life = 0.3, color = new THREE.Color(4, 3, 2), ring = false, follow = null } = {}) {
    const f = this.list.find(f => f.life <= 0 && f.ring === ring); if (!f) return;
    f.life = f.max = life; f.s0 = size; f.s1 = size * grow; f.col.copy(color); f.follow = follow;
    f.s.position.copy(pos); f.s.visible = true;
  }
  update(dt) {
    for (const f of this.list) {
      if (f.life <= 0) continue;
      f.life -= dt;
      if (f.life <= 0) { f.s.visible = false; continue; }
      const k = 1 - f.life / f.max;
      if (f.follow) f.s.position.copy(f.follow);
      const sz = f.s0 + (f.s1 - f.s0) * (1 - (1 - k) * (1 - k));
      f.s.scale.set(sz, sz, 1);
      f.s.material.color.copy(f.col).multiplyScalar((1 - k) * (f.ring ? 1 : (1 - k)));
    }
  }
  clear() { for (const f of this.list) { f.life = 0; f.s.visible = false; } }
}

// ------------------------------------------------------------------ explosion recipes
const C = (r, g, b) => new THREE.Color(r, g, b);
export function explode(fx, pos, size = 1, vel = null, tint = null) {
  const { parts, flashes } = fx;
  const base = vel || tv.set(0, 0, 0);
  const hot = tint ? tint.clone().multiplyScalar(5) : C(7, 4.2, 1.6), warm = C(3.2, 1.0, 0.25), dark = C(0.25, 0.08, 0.03);
  for (let i = 0; i < 46 * Math.sqrt(size); i++) {
    const d = new THREE.Vector3().randomDirection(), sp = (12 + Math.random() * 40) * size;
    parts.emit(pos, d.multiplyScalar(sp).add(base), 0.7 + Math.random() * 0.9, 2.5 * size, (7 + Math.random() * 6) * size, hot, Math.random() < 0.5 ? warm : dark, 2.4, true);
  }
  for (let i = 0; i < 40 * Math.sqrt(size); i++) {
    const d = new THREE.Vector3().randomDirection(), sp = (70 + Math.random() * 160) * Math.sqrt(size);
    parts.emit(pos, d.multiplyScalar(sp).add(base), 0.5 + Math.random() * 1.1, 0.35, 0.15, C(8, 5, 2), C(2, 0.5, 0.1), 1.2, false);
  }
  flashes.add(pos, { size: 18 * size, grow: 2.2, life: 0.35, color: C(6, 4.5, 3) });
  flashes.add(pos, { size: 8 * size, grow: 9, life: 0.7, color: tint ? tint.clone().multiplyScalar(1.6) : C(1.6, 1.1, 0.8), ring: true });
}
export function sparks(fx, pos, dir, n = 8, color = C(6, 4, 1.5)) {
  for (let i = 0; i < n; i++) {
    const d = new THREE.Vector3().randomDirection().multiplyScalar(0.6).add(dir).normalize().multiplyScalar(40 + Math.random() * 90);
    fx.parts.emit(pos, d, 0.25 + Math.random() * 0.35, 0.3, 0.1, color, C(1.5, 0.3, 0.05), 3, false);
  }
  fx.flashes.add(pos, { size: 4, grow: 1.6, life: 0.12, color: color.clone().multiplyScalar(0.7) });
}

// ------------------------------------------------------------------ dynamic lights: a fixed pool so shaders never recompile
export class LightPool {
  constructor(scene, n = 4) {
    this.list = Array.from({ length: n }, () => { const l = new THREE.PointLight(0xffaa66, 0, 300, 2); scene.add(l); return { l, life: 0, max: 1, i0: 0 }; });
  }
  flash(pos, intensity = 2e4, life = 0.4, color = 0xffaa66, range = 300) {
    let best = this.list[0]; for (const x of this.list) if (x.life < best.life) best = x;
    best.l.position.copy(pos); best.l.color.set(color); best.l.distance = range; best.life = best.max = life; best.i0 = intensity;
  }
  update(dt) {
    for (const x of this.list) { if (x.life <= 0) { x.l.intensity = 0; continue; } x.life -= dt; const k = Math.max(0, x.life / x.max); x.l.intensity = x.i0 * k * k; }
  }
}

// railgun traces: a hot core line and a wide soft glow that fade over half a second
export class Beams {
  constructor(scene, n = 4) {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).translate(0, 0.5, 0).rotateX(Math.PI / 2); // along +Z, from 0 to 1
    this.list = [];
    for (let i = 0; i < n; i++) {
      const mk = () => new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      const core = mk(), glow = mk(); core.frustumCulled = glow.frustumCulled = false;
      core.visible = glow.visible = false; scene.add(core, glow);
      this.list.push({ core, glow, t: 0, life: 0.7, col: new THREE.Color() });
    }
    this.i = 0;
  }
  fire(from, to, color, w = 0.3) {
    const b = this.list[this.i = (this.i + 1) % this.list.length], len = from.distanceTo(to);
    for (const m of [b.core, b.glow]) { m.position.copy(from); m.lookAt(to); m.visible = true; }
    b.w = w; b.core.scale.set(0.12 + 0.4 * w, 0.12 + 0.4 * w, len); b.glow.scale.set(0.6 + 2 * w, 0.6 + 2 * w, len);
    b.col.copy(color); b.t = b.life;
  }
  update(dt) {
    for (const b of this.list) {
      if (b.t <= 0) continue;
      b.t -= dt; const k = Math.max(0, b.t / b.life);
      b.core.material.color.copy(b.col).multiplyScalar(1.6 * k * k);
      b.glow.material.color.copy(b.col).multiplyScalar(0.16 * k);
      b.glow.scale.x = b.glow.scale.y = 0.6 + 2 * (b.w || 0) + (1 - k) * (1.6 + 4 * (b.w || 0));
      if (b.t <= 0) b.core.visible = b.glow.visible = false;
    }
  }
}
