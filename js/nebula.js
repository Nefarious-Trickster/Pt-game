// The second sector: the shell of a dying star. The backdrop is the James Webb Space Telescope's NIRCam image
// of the Southern Ring Nebula, NGC 3132 (NASA, ESA, CSA, STScI). Around the arena: a faint glowing fog
// over the whole sky, drifting gas clouds for depth, and dark knots of gas and dust (the shell breaking up).
import * as THREE from 'three';

export const STAR_DIR = new THREE.Vector3(-0.28, 0.2, -1).normalize(); // toward the white dwarf at the nebula's heart

let wispTex = null;
// soft fbm cloud on a canvas: value noise, five octaves, faded at the edge
function wispTexture() {
  if (wispTex) return wispTex;
  const N = 256, c = document.createElement('canvas'); c.width = c.height = N;
  const x = c.getContext('2d'), img = x.createImageData(N, N);
  const G = 32, grid = new Float32Array((G + 1) * (G + 1) * 5);
  for (let i = 0; i < grid.length; i++) grid[i] = Math.random();
  const noise = (u, v, o) => {
    const s = 4 << o, gx = u * s, gy = v * s, x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
    const at = (i, j) => grid[(((j % G) * (G + 1) + (i % G)) + o * 997) % grid.length];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
  };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const u = i / N, v = j / N;
    let f = 0, a = 0.5; for (let o = 0; o < 5; o++) { f += noise(u, v, o) * a; a *= 0.5; }
    const r = Math.hypot(u - 0.5, v - 0.5) * 2, fall = Math.max(0, 1 - r * r) ** 1.6;
    const k = Math.max(0, f - 0.32) * 1.9 * fall;
    const p = (j * N + i) * 4; img.data[p] = img.data[p + 1] = img.data[p + 2] = 255; img.data[p + 3] = Math.min(255, k * 255);
  }
  x.putImageData(img, 0, 0);
  wispTex = new THREE.CanvasTexture(c); wispTex.colorSpace = THREE.SRGBColorSpace;
  return wispTex;
}
let dotTex = null;
function dotTexture() {
  if (dotTex) return dotTex;
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.08, 'rgba(255,255,255,0.8)'); gr.addColorStop(0.3, 'rgba(255,255,255,0.12)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  return (dotTex = new THREE.CanvasTexture(c));
}

export class Nebula {
  // sky: the group that follows the camera (world.sky); rockSrc: the ring's rock meshes, to borrow their scans
  constructor(scene, sky, rockSrc) {
    this.scene = scene;
    this.skyGrp = new THREE.Group(); this.skyGrp.visible = false; sky.add(this.skyGrp);
    this.grp = new THREE.Group(); this.grp.visible = false; scene.add(this.grp);
    this.time = 0;

    // ---- the Webb image, a vast window on the shell
    const tex = new THREE.TextureLoader().load('assets/tex/neb_southern_ring.jpg');
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const D = 600000, size = D * 1.9;
    const bd = new THREE.Mesh(new THREE.PlaneGeometry(size, size * 3815 / 4096), new THREE.ShaderMaterial({
      uniforms: { uTex: { value: tex }, uK: { value: 2.2 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform sampler2D uTex; uniform float uK; varying vec2 vUv;
        void main(){
          vec3 c = texture2D(uTex, vUv).rgb;
          // the frame dissolves into the sky: an elliptical fade, and the faint background pushed to black
          vec2 q = (vUv - 0.5) * vec2(1.0, 0.93) * 2.0;
          float fall = smoothstep(1.0, 0.55, length(q));
          c = max(c - 0.004, 0.0) * uK;
          // the cavity glows, but doesn't blind: roll its highlights off, and hollow the very centre a little
          c = c / (1.0 + max(c.r, max(c.g, c.b)) * 1.6);
          c *= mix(0.55, 1.0, smoothstep(0.05, 0.4, length(q)));
          gl_FragColor = vec4(c * fall, 1.0);
        }`,
      blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true,
    }));
    bd.position.copy(STAR_DIR).multiplyScalar(D); bd.lookAt(0, 0, 0); bd.rotateZ(0.35);
    bd.renderOrder = -998; bd.frustumCulled = false;
    this.skyGrp.add(bd);
    // the white dwarf itself: the light everything here is lit by
    const star = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTexture(), color: new THREE.Color(2.4, 2.9, 4.2), blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false }));
    star.position.copy(STAR_DIR).multiplyScalar(D * 0.99); star.scale.setScalar(D * 0.012); star.renderOrder = -997;
    this.skyGrp.add(star);
    // and its soft blue halo, lighting the inner shell
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTexture(), color: new THREE.Color(0.05, 0.075, 0.15), blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false }));
    halo.position.copy(star.position); halo.scale.setScalar(D * 0.07); halo.renderOrder = -997.5;
    this.skyGrp.add(halo);

    // ---- fog over the whole sky: we're inside the outer halo
    const fog = new THREE.Mesh(new THREE.SphereGeometry(700000, 64, 32), new THREE.ShaderMaterial({
      uniforms: { uStar: { value: STAR_DIR.clone() }, uTime: { value: 0 } },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uStar; uniform float uTime; varying vec3 vD;
        float h(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float n(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
        float fbm(vec3 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * n(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }
        void main(){
          vec3 d = normalize(vD);
          float f = fbm(d * 3.2), g = fbm(d * 7.0 + 4.0);
          float toward = max(0.0, dot(d, uStar));
          vec3 ember = vec3(1.0, 0.42, 0.16), rose = vec3(0.8, 0.25, 0.32), teal = vec3(0.18, 0.5, 0.75);
          vec3 c = mix(ember, rose, g) * smoothstep(0.38, 0.82, f) * 0.035;
          c += teal * smoothstep(0.5, 0.9, g) * 0.014;
          c *= 0.55 + 1.6 * pow(toward, 3.0);
          gl_FragColor = vec4(c, 1.0);
        }`,
      side: THREE.BackSide, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, transparent: true,
    }));
    fog.renderOrder = -999.5; fog.frustumCulled = false;
    this.skyGrp.add(fog);

    // ---- gas clouds a few kilometres out: they slide past as you fly, so the space has depth
    const cols = [new THREE.Color(1.0, 0.45, 0.16), new THREE.Color(0.95, 0.3, 0.32), new THREE.Color(0.2, 0.55, 0.85), new THREE.Color(1.0, 0.62, 0.3)];
    this.wisps = [];
    for (let i = 0; i < 26; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: wispTexture(), color: cols[i % cols.length].clone().multiplyScalar(0.55 + Math.random() * 0.6), transparent: true, opacity: 0.05 + Math.random() * 0.09, blending: THREE.AdditiveBlending, depthWrite: false }));
      const p = new THREE.Vector3().randomDirection(); p.y *= 0.45;
      s.position.copy(p.normalize().multiplyScalar(5000 + Math.random() * 20000));
      const sc = 4000 + Math.random() * 9000; s.scale.set(sc, sc * (0.5 + Math.random() * 0.6), 1);
      s.material.rotation = Math.random() * Math.PI * 2;
      this.grp.add(s); this.wisps.push(s);
    }

    // ---- knots: dark clumps of gas and dust, the shell breaking apart (they reuse the ring's rock scans)
    this.rockList = []; this.knots = [];
    const all = [];
    for (let tries = 0; all.length < 360 && tries < 6000; tries++) {
      const p = new THREE.Vector3().randomDirection().multiplyScalar(900 + Math.pow(Math.random(), 0.6) * 9000); p.y *= 0.5;
      const big = Math.random() < 0.06;
      const sc = big ? 60 + Math.random() * 90 : 6 + Math.pow(Math.random(), 2.5) * 40;
      const r = sc * 1.2;
      if (all.some(o => o.p.distanceTo(p) < o.r + r + 20)) continue;
      all.push({ p, r, s: new THREE.Vector3(sc, sc * (0.7 + Math.random() * 0.4), sc * (0.9 + Math.random() * 0.4)), q: new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6)) });
    }
    this.rockList = all.map(o => ({ p: o.p, r: o.r }));
    this._all = all; this._rockSrc = rockSrc;
  }
  // the ring's rock meshes have swapped to their scans by the time we jump: borrow them then
  _buildKnots() {
    if (this.knots.length) return;
    const all = this._all;
    this._rockSrc.forEach((src, v) => {
      const mine = all.filter((_, i) => i % 3 === v);
      const m = src.material.clone();
      m.color = new THREE.Color(0.34, 0.3, 0.33); m.roughness = 1;
      m.emissive = new THREE.Color(0.05, 0.018, 0.01);
      const im = new THREE.InstancedMesh(src.geometry, m, mine.length);
      const mt = new THREE.Matrix4();
      mine.forEach((o, i) => { mt.compose(o.p, o.q, o.s); im.setMatrixAt(i, mt); });
      im.frustumCulled = false;
      this.grp.add(im); this.knots.push(im);
    });
  }
  show(on) {
    if (on) this._buildKnots();
    this.skyGrp.visible = on; this.grp.visible = on;
  }
  update(dt) {
    this.time += dt;
    // the clouds turn, very slowly
    for (let i = 0; i < this.wisps.length; i++) this.wisps[i].material.rotation += dt * 0.004 * (i % 2 ? 1 : -1);
  }
}
