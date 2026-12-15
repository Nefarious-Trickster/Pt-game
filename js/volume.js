// Volumetric gas for the dust sector: towering columns of dust and gas, kilometres tall, raymarched in world
// space so they have real depth and parallax as you fly. The same density field runs on the CPU, so the game
// knows when you are inside a column, and whether an enemy can see you through one.
//
// Rendering: the scene pass draws everything solid (layer 0), the gas is marched at reduced resolution up to the
// scene's depth and laid over it (colour + transmittance), then the glowing effects (layer FX) are drawn on top,
// depth-tested against the scene, so tracers and engines stay readable in the murk.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

export const FX_LAYER = 1;
const N = 64; // noise tile: 64^3, two channels

// ---- tileable 3D gradient noise, baked into a texture (R: soft fbm for shapes, G: ridged fbm for wisps)
function bakeNoise() {
  const data = new Uint8Array(N * N * N * 2);
  const rnd = (() => { let s = 0x2f6b1d3; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
  const octs = [4, 8, 16].map(P => {
    const g = new Float32Array(P * P * P * 3);
    for (let i = 0; i < P * P * P; i++) {
      let x, y, z, l; do { x = rnd() * 2 - 1; y = rnd() * 2 - 1; z = rnd() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 0.01);
      l = Math.sqrt(l); g[i * 3] = x / l; g[i * 3 + 1] = y / l; g[i * 3 + 2] = z / l;
    }
    return { P, g };
  });
  const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
  const perlin = (o, x, y, z) => {
    const { P, g } = o;
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), xf = x - xi, yf = y - yi, zf = z - zi;
    const u = fade(xf), v = fade(yf), w = fade(zf);
    let r = 0;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = (c >> 2) & 1;
      const ix = (xi + dx) % P, iy = (yi + dy) % P, iz = (zi + dz) % P, k = ((iz * P + iy) * P + ix) * 3;
      const d = g[k] * (xf - dx) + g[k + 1] * (yf - dy) + g[k + 2] * (zf - dz);
      r += d * (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
    }
    return r; // about -0.9..0.9
  };
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let f = 0, rg = 0, a = 0.5, an = 0;
    for (const o of octs) {
      const s = o.P / N, n = perlin(o, x * s, y * s, z * s);
      f += n * a; rg += (1 - Math.abs(n) * 1.6) * a; an += a; a *= 0.5;
    }
    f = f / an * 1.25 + 0.5; rg = rg / an;
    const k = ((z * N + y) * N + x) * 2;
    data[k] = Math.max(0, Math.min(255, Math.round(f * 255)));
    data[k + 1] = Math.max(0, Math.min(255, Math.round(rg * rg * 255)));
  }
  return data;
}

// the field's parameters, shared by the shader and the CPU copy
export const GAS = {
  S1: 1 / 16000, S2: 1 / 6200, SE: 1 / 2600, // shape scales (m^-1), erosion scale
  stretch: 0.72,                             // columns run toward the star: the field is squeezed along that axis
  cov: 0.62, band: 0.12,                    // coverage threshold and its soft band
  erode: 0.62,
  K: 0.0105,                                 // extinction per metre at full density: ~300 m of dust is opaque
  clear: 1500,                               // a clear bubble around the arrival point
};

export class Gas {
  constructor(starDir) {
    this.S = starDir.clone();
    this.data = bakeNoise();
    const t = this.tex = new THREE.Data3DTexture(this.data, N, N, N);
    t.format = THREE.RGFormat; t.type = THREE.UnsignedByteType;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.unpackAlignment = 1;
    t.needsUpdate = true;
    this.on = false;
    this.bolts = []; // lightning: {p: Vector3, t, i}
  }
  // trilinear sample, matching the GPU's LinearFilter + RepeatWrapping
  _s(u, v, w, ch) {
    const d = this.data;
    const x = u * N - 0.5, y = v * N - 0.5, z = w * N - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z), fx = x - x0, fy = y - y0, fz = z - z0;
    const m = i => ((i % N) + N) % N;
    const X0 = m(x0), X1 = m(x0 + 1), Y0 = m(y0), Y1 = m(y0 + 1), Z0 = m(z0), Z1 = m(z0 + 1);
    const at = (X, Y, Z) => d[((Z * N + Y) * N + X) * 2 + ch];
    const c00 = at(X0, Y0, Z0) * (1 - fx) + at(X1, Y0, Z0) * fx, c10 = at(X0, Y1, Z0) * (1 - fx) + at(X1, Y1, Z0) * fx;
    const c01 = at(X0, Y0, Z1) * (1 - fx) + at(X1, Y0, Z1) * fx, c11 = at(X0, Y1, Z1) * (1 - fx) + at(X1, Y1, Z1) * fx;
    return ((c00 * (1 - fy) + c10 * fy) * (1 - fz) + (c01 * (1 - fy) + c11 * fy) * fz) / 255;
  }
  // density 0..1 at a point (scene coordinates)
  density(p) {
    const S = this.S, a = p.x * S.x + p.y * S.y + p.z * S.z, k = a * GAS.stretch;
    const qx = p.x - S.x * k, qy = p.y - S.y * k, qz = p.z - S.z * k;
    const s = this._s(qx * GAS.S1, qy * GAS.S1, qz * GAS.S1, 0) * 0.62 + this._s(qx * GAS.S2 + 0.37, qy * GAS.S2 + 0.37, qz * GAS.S2 + 0.37, 0) * 0.38;
    let d = Math.min(1, Math.max(0, (s - GAS.cov) / GAS.band)); d = d * d * (3 - 2 * d);
    if (d <= 0) return 0;
    const e = this._s(p.x * GAS.SE + 0.71, p.y * GAS.SE + 0.71, p.z * GAS.SE + 0.71, 1);
    d = Math.min(1, Math.max(0, d * 1.45 - e * GAS.erode));
    const r = Math.hypot(p.x, p.y, p.z), c = Math.min(1, Math.max(0, (r - GAS.clear) / 1200));
    return d * c * c * (3 - 2 * c);
  }
  // transmittance along a segment (n samples)
  transmit(a, b, n = 14) {
    const len = a.distanceTo(b), dl = len / n, p = new THREE.Vector3();
    let od = 0;
    for (let i = 0; i < n; i++) { p.lerpVectors(a, b, (i + 0.5) / n); od += this.density(p) * GAS.K * dl; if (od > 6) break; }
    return Math.exp(-od);
  }
  // a point near `c`, at least `minD` from `from`, inside a column (for ambushes)
  hideout(from, c, minD, maxD, tries = 40) {
    const p = new THREE.Vector3();
    let best = null, bd = 0;
    for (let i = 0; i < tries; i++) {
      p.randomDirection().multiplyScalar(minD + Math.random() * (maxD - minD)); p.y *= 0.6; p.add(c);
      const d = this.density(p);
      if (d > bd) { bd = d; best = p.clone(); }
      if (d > 0.6) break;
    }
    return best || p.clone();
  }
}

const VOL_FRAG = `
  precision highp float; precision highp sampler3D;
  uniform sampler2D tDepth; uniform sampler3D uNoise;
  uniform mat4 uInvProj, uCamWorld; uniform vec3 uCam, uS, uStar, uAmb, uHazeCol, uLightP; uniform float uLogF, uTime, uLightI, uHaze;
  uniform vec2 uRes;
  varying vec2 vUv;
  const float S1 = ${GAS.S1}, S2 = ${GAS.S2}, SE = ${GAS.SE}, STR = ${GAS.stretch}, COV = ${GAS.cov}, BAND = ${GAS.band}, ERO = ${GAS.erode}, K = ${GAS.K}, CLR = ${GAS.clear.toFixed(1)};
  float shapeN(vec3 p){
    vec3 q = p - uS * (dot(p, uS) * STR);
    float s = texture(uNoise, q * S1).r * 0.62 + texture(uNoise, q * S2 + 0.37).r * 0.38;
    float d = smoothstep(COV, COV + BAND, s);
    float r = length(p); return d * smoothstep(CLR, CLR + 1200.0, r);
  }
  float dens(vec3 p, float lod){
    float d = shapeN(p);
    if (d <= 0.0) return 0.0;
    float e = lod < 1.0 ? texture(uNoise, p * SE + 0.71).g : 0.32;
    e = mix(e, 0.32, lod);
    return clamp(d * 1.45 - e * ERO, 0.0, 1.0);
  }
  float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  void main(){
    float dz = texture(tDepth, vUv).r;
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 vp = uInvProj * vec4(ndc, 0.5, 1.0); vec3 vd = normalize(vp.xyz / vp.w);
    float tMax = 34000.0;
    if (dz < 0.99999) { float w = exp2(dz * uLogF) - 1.0; tMax = min(tMax, w / max(1e-4, -vd.z)); }
    vec3 rd = normalize(mat3(uCamWorld) * vd), ro = uCam;
    // the phase: dust scatters forward, so its edges blaze when the star is behind it
    float mu = dot(rd, uS);
    float ph = 0.22 + 2.6 * pow(max(0.0, mu), 10.0) + 0.5 * pow(max(0.0, mu), 2.0);
    vec3 C = vec3(0.0); float T = 1.0;
    float j = hash(gl_FragCoord.xy);
    float t = 6.0;
    for (int i = 0; i < 120; i++) {
      if (t >= tMax) break;
      // long strides through empty space, short ones through the dust
      float dt = max(24.0, t * 0.075);
      if (shapeN(ro + rd * (t + dt * 0.5)) > 0.0) dt = max(14.0, t * 0.028);
      float seg = min(dt, tMax - t);
      vec3 p = ro + rd * (t + seg * j);
      // clear right around the camera, so your own ship is never veiled by the dust it's flying through
      float d = dens(p, smoothstep(140.0, 520.0, seg)) * smoothstep(20.0, 95.0, t + seg * j);
      // thin luminous gas everywhere: what makes far columns melt into the glow (aerial perspective)
      float sh = uHaze, sigma = sh;
      vec3 col = uHazeCol;
      if (d > 0.002) {
        float sd = d * K;
        // light from the star: two taps toward it for the column's own shadow
        float od = shapeN(p + uS * 320.0) * 320.0 + shapeN(p + uS * 1500.0) * 1200.0;
        float Tl = exp(-od * K * 0.55);
        vec3 lit = uStar * Tl * ph;
        // ionisation front: gas just inside a lit edge glows hot
        float front = Tl * Tl * d * (1.0 - d) * 4.0;
        // dust: dark in the cores, warm where light gets in
        vec3 dust = mix(vec3(0.22, 0.13, 0.09), vec3(0.62, 0.42, 0.3), (1.0 - d) * (1.0 - d)) * (lit * 0.75 + uAmb * (0.3 + 0.7 * (1.0 - d)));
        // glowing gas: hydrogen red at the lit fronts, oxygen teal in the thin lit wisps
        vec3 em = vec3(1.0, 0.3, 0.1) * front * 1.3 + vec3(0.2, 0.62, 0.95) * Tl * (1.0 - d) * (1.0 - d) * 0.35;
        // lightning inside the dust
        if (uLightI > 0.0) { vec3 lp = p - uLightP; em += vec3(0.6, 0.75, 1.0) * uLightI * d * exp(-dot(lp, lp) / 4.0e5); }
        col = (dust * sd + em * sd + uHazeCol * sh) / (sd + sh);
        sigma = sd + sh;
      }
      float a = 1.0 - exp(-sigma * seg);
      C += T * a * col; T *= 1.0 - a;
      if (T < 0.01) { T = 0.0; break; }
      t += dt;
    }
    if (dz >= 0.99999) { float a = 1.0 - exp(-uHaze * 6.0e4); C += T * a * uHazeCol; T *= 1.0 - a; }
    gl_FragColor = vec4(C, T);
  }`;

const COMP_FRAG = `
  precision highp float;
  uniform sampler2D tVol; uniform vec2 uLow; varying vec2 vUv;
  void main(){
    // a soft 9-tap gaussian upsample: the gas is smooth, and this hides the march's dither
    vec2 px = 1.1 / uLow;
    vec4 c = texture(tVol, vUv) * 0.25;
    c += (texture(tVol, vUv + vec2(px.x, 0.0)) + texture(tVol, vUv - vec2(px.x, 0.0)) + texture(tVol, vUv + vec2(0.0, px.y)) + texture(tVol, vUv - vec2(0.0, px.y))) * 0.125;
    c += (texture(tVol, vUv + px) + texture(tVol, vUv - px) + texture(tVol, vUv + vec2(px.x, -px.y)) + texture(tVol, vUv + vec2(-px.x, px.y))) * 0.0625;
    gl_FragColor = c;
  }`;
const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

// replaces RenderPass: scene (layer 0) -> gas -> effects (FX layer)
export class SceneVolumePass extends Pass {
  constructor(scene, camera, gas, bh) {
    super();
    this.scene = scene; this.camera = camera; this.gas = gas; this.bh = bh; this.needsSwap = false;
    this.scale = 0.5;
    this.low = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
    // a cheap depth-only pass of the solid scene at the gas's resolution: where each ray has to stop
    this.dlow = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: true });
    this.dlow.depthTexture = new THREE.DepthTexture(4, 4);
    this.depthMat = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.volMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: null }, uNoise: { value: gas.tex }, uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() },
        uCam: { value: new THREE.Vector3() }, uS: { value: gas.S }, uStar: { value: new THREE.Color(1.0, 1.05, 1.25) },
        uAmb: { value: new THREE.Color(0.07, 0.028, 0.022) }, uHazeCol: { value: new THREE.Color(0.035, 0.05, 0.07) }, uHaze: { value: 1 / 110000 },
        uLogF: { value: 1 }, uTime: { value: 0 }, uLightI: { value: 0 }, uLightP: { value: new THREE.Vector3() }, uRes: { value: new THREE.Vector2() },
      },
      vertexShader: VERT, fragmentShader: VOL_FRAG, depthTest: false, depthWrite: false, glslVersion: null,
    });
    this.compMat = new THREE.ShaderMaterial({
      uniforms: { tVol: { value: this.low.texture }, uLow: { value: new THREE.Vector2() } },
      vertexShader: VERT, fragmentShader: COMP_FRAG, depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.SrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.volQuad = new FullScreenQuad(this.volMat); this.compQuad = new FullScreenQuad(this.compMat);
  }
  setSize(w, h) { this.w = w; this.h = h; this._resizeLow(); }
  _resizeLow() {
    const lw = Math.max(2, Math.round(this.w * this.scale)), lh = Math.max(2, Math.round(this.h * this.scale));
    if (this.low.width !== lw || this.low.height !== lh) { this.low.setSize(lw, lh); this.dlow.setSize(lw, lh); }
    this.compMat.uniforms.uLow.value.set(lw, lh);
  }
  render(renderer, writeBuffer, readBuffer) {
    const cam = this.camera, scene = this.scene;
    const ac = renderer.autoClear; renderer.autoClear = false;
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    renderer.clear();
    // the black hole draws the whole background, with depth, before anything else
    if (this.bh && this.bh.on) this.bh.render(renderer, cam, this.renderToScreen ? null : readBuffer, this.w, this.h);
    cam.layers.set(0);
    renderer.render(scene, cam);
    if (this.gas.on) {
      const u = this.volMat.uniforms;
      this._resizeLow();
      const su = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(this.dlow); renderer.clear();
      scene.overrideMaterial = this.depthMat; renderer.render(scene, cam); scene.overrideMaterial = null;
      renderer.shadowMap.autoUpdate = su;
      u.tDepth.value = this.dlow.depthTexture;
      u.uInvProj.value.copy(cam.projectionMatrixInverse); u.uCamWorld.value.copy(cam.matrixWorld);
      u.uCam.value.setFromMatrixPosition(cam.matrixWorld); u.uLogF.value = Math.log2(cam.far + 1);
      renderer.setRenderTarget(this.low); this.volQuad.render(renderer);
      renderer.setRenderTarget(readBuffer); this.compQuad.render(renderer);
    }
    cam.layers.set(FX_LAYER);
    const su = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
    renderer.render(scene, cam);
    renderer.shadowMap.autoUpdate = su;
    cam.layers.set(0);
    renderer.autoClear = ac;
  }
}

// move glowing, additive, non-depth-writing things onto the FX layer (skipping the sky and the planets)
export function tagFx(root, skip) {
  root.traverse(o => {
    if (o.layers.mask === (1 << FX_LAYER)) return;
    for (const s of skip) if (o === s) return;
    const m = o.material; if (!m || Array.isArray(m)) return;
    if (m.blending === THREE.AdditiveBlending && m.depthWrite === false && m.depthTest !== false) {
      let p = o.parent; while (p) { if (skip.includes(p)) return; p = p.parent; }
      o.layers.set(FX_LAYER);
    }
  });
}
