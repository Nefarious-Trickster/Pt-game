// The third sector: a black hole and its accretion disk. Every pixel near the hole traces its light ray back
// through curved spacetime (Schwarzschild, bent by -1.5 h^2 r / r^5), so the disk's far side is lensed up over
// the shadow and the stars are smeared into arcs around it. Far from the hole, the bending is computed in
// closed form at full resolution, so the star field stays sharp.
//
// Rendering: the sky (Milky Way + catalogue stars) is baked once into a cube map. A reduced-resolution pass
// traces the rays near the hole and writes (disk light, transmittance) and (escaped direction, view depth);
// a full-resolution composite then looks the sky up along each escaped direction, adds the disk, and writes
// depth, so ships behind the hole or the disk are hidden by it.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

export const BH_RS = 1800;                    // Schwarzschild radius, metres
export const BH_POS = new THREE.Vector3(0, 0, 0);
export const DISK_IN = 3.0, DISK_OUT = 13.0;  // the disk, in units of Rs (inner edge at the last stable orbit)
// gameplay gravity: an inverse-square pull, 25 m/s^2 at 10 Rs. Circular orbit speed is sqrt(GK / r).
export const GK = 25 * (10 * BH_RS) ** 2;
export const HORIZON = BH_RS;
const RB = 16.0;                              // rays with impact parameter beyond this are bent in closed form

export function gravityAt(p, out) {
  const r2 = Math.max(p.lengthSq(), (0.5 * BH_RS) ** 2), r = Math.sqrt(r2);
  return out.copy(p).multiplyScalar(-GK / (r2 * r));
}
export function orbitSpeed(r) { return Math.sqrt(GK / r); }

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

// shared GLSL: closed-form weak-field bending (to second order) from the current point to infinity
const COMMON = `
  vec3 rotTo(vec3 d, vec3 to, float a) {
    vec3 w = to - d * dot(to, d); float l = length(w);
    if (l < 1e-6) return d;
    return d * cos(a) + (w / l) * sin(a);
  }
  vec3 weakBend(vec3 p, vec3 d) {
    float b = max(length(cross(p, d)), 1.2), s = dot(p, d), r = length(p);
    float a = (1.0 / b) * (1.0 - s / r) * (1.0 + 1.47 / b);
    return rotTo(d, -p, min(a, 1.4));
  }
  vec3 rayDir(vec2 uv) {
    vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
    return normalize((uCamWorld * vec4(normalize(v.xyz / v.w), 0.0)).xyz);
  }`;

const TRACE = `
  precision highp float; precision highp sampler3D;
  uniform mat4 uInvProj, uCamWorld; uniform vec3 uCam, uBH; uniform float uRs, uTime, uIn, uOut, uSpin, uT0, uDop, uK, uLum;
  uniform sampler3D uNoise;
  in vec2 vUv;
  layout(location = 0) out vec4 oDisk;
  layout(location = 1) out vec4 oDir;
  ${COMMON}
  // black-body colour at temperature T (K), normalised to unit luminance, with a little extra saturation
  vec3 bb(float T) {
    vec3 lam = vec3(0.61, 0.55, 0.465);
    vec3 e = 1.0 / (pow(lam, vec3(5.0)) * (exp(14388.0 / (lam * max(T, 800.0))) - 1.0));
    e /= max(dot(e, vec3(0.3, 0.59, 0.11)), 1e-12);
    e = pow(e, vec3(1.8));
    return e / max(dot(e, vec3(0.3, 0.59, 0.11)), 1e-6);
  }
  // the disk's gas: big clumps and gaps (x), fine sheared filaments (y)
  vec2 dnoise(float r, float phi, float seed) {
    vec2 c = vec2(cos(phi), sin(phi));
    float lr = log(r);
    float a = texture(uNoise, vec3(c * 0.42, lr * 3.0 + seed)).r;
    float b = texture(uNoise, vec3(c * 0.75, lr * 6.5 + seed * 2.3)).r;
    float d = texture(uNoise, vec3(c * 1.8, lr * 21.0 + seed * 3.1)).g;
    return vec2(a * 0.7 + b * 0.5, d);
  }
  // the disk where the ray crosses its plane: premultiplied light, and opacity
  vec4 disk(vec3 q, vec3 v, float ord) {
    float r = length(q.xz);
    if (r < uIn * 0.9 || r > uOut) return vec4(0.0);
    float x = r / uIn, xo = uOut / uIn, xr = (x - 1.0) / (xo - 1.0);
    float phi = atan(q.z, q.x);
    // Keplerian shear, with two phase-offset layers cross-faded so the spirals never wind up too tight
    float om = uSpin * pow(r, -1.5);
    float P = 90.0, t1 = mod(uTime, P), t2 = mod(uTime + P * 0.5, P);
    float w1 = 1.0 - abs(2.0 * t1 / P - 1.0);
    vec2 n = mix(dnoise(r, phi - om * t2, 0.37), dnoise(r, phi - om * t1, 0.0), w1);
    // the lensed images squeeze the whole disk into a sliver: there, its texture would only alias into beads
    n = mix(vec2(0.78, 0.45), n, ord * ord);
    float rho = smoothstep(0.5, 1.02, n.x + 0.16 * (1.0 - xr));
    float fine = 0.62 + 0.7 * n.y;
    // temperature: the thin-disk profile, peaking just outside the inner edge
    float Tk = uT0 * pow(x, -0.75) * pow(max(0.03, 1.0 - inversesqrt(x)), 0.25);
    // Doppler beaming and gravitational redshift: the side coming toward you burns hotter and brighter
    vec3 u = normalize(vec3(-q.z, 0.0, q.x));
    float beta = min(0.62, sqrt(0.5 / max(0.2, r - 1.0))), gam = inversesqrt(1.0 - beta * beta);
    float D = 1.0 / (gam * (1.0 - beta * dot(u, -v)));
    float s = mix(1.0, D * sqrt(max(0.05, 1.0 - 1.0 / r)), uDop);
    float T = Tk * s;
    float prof = smoothstep(0.9, 1.08, x) * (1.0 - smoothstep(xo * 0.45, xo, x));
    float lum = pow(Tk / 5000.0, 3.0) * s * s * (0.22 + 1.7 * rho) * fine * uK;
    lum = 5.0 * lum / (5.0 + lum); // a soft ceiling: the beamed side glows, it doesn't white the screen out
    float a = clamp((0.06 + 0.95 * rho) * prof * mix(1.0, 0.45, xr), 0.0, 0.96);
    // thin sheet: seen at a grazing angle it is optically thicker
    a = 1.0 - pow(1.0 - a, 1.0 / max(0.12, abs(normalize(v).y)));
    return vec4(bb(T) * lum * a * prof, a);
  }
  void main() {
    vec3 rd = rayDir(vUv);
    vec3 fwd = normalize((uCamWorld * vec4(0.0, 0.0, -1.0, 0.0)).xyz);
    vec3 ro = (uCam - uBH) / uRs;
    float b = length(cross(ro, rd)), r0 = length(ro), s0 = dot(ro, rd);
    oDisk = vec4(0.0, 0.0, 0.0, 1.0);
    if (b > ${RB.toFixed(1)} || (r0 > ${RB.toFixed(1)} && s0 > 0.0)) { oDir = vec4(weakBend(ro, rd), 0.0); return; }
    vec3 p = ro, v = rd; float L = 0.0;
    if (r0 > ${RB.toFixed(1)}) {
      // jump to the sphere, bending the ray by what the stretch outside it would have
      float s1 = -sqrt(${(RB * RB).toFixed(1)} - b * b);
      float a = (1.0 / b) * (s1 / ${RB.toFixed(1)} - s0 / r0) * (1.0 + 1.47 / b);
      p = ro + rd * (s1 - s0); L = s1 - s0;
      v = rotTo(rd, -ro, a);
    }
    vec3 col = vec3(0.0); float T = 1.0, depth = 0.0, ord = 1.0; bool cap = false;
    vec3 hh = cross(p, v); float h2 = dot(hh, hh);
    for (int i = 0; i < 200; i++) {
      float r = length(p);
      if (r < 1.0) { cap = true; if (depth == 0.0) depth = L; break; }
      if (r > ${(RB + 0.5).toFixed(1)} && dot(p, v) > 0.0) break;
      float dt = clamp(0.055 * r * clamp((r - 0.95) * 0.8, 0.25, 1.0), 0.01, 1.0);
      vec3 vh = v - 0.75 * h2 * p / pow(r, 5.0) * dt;
      vec3 pn = p + vh * dt;
      float rn = length(pn);
      vec3 vn = vh - 0.75 * h2 * pn / pow(rn, 5.0) * dt;
      if (p.y * pn.y < 0.0) {
        float f = p.y / (p.y - pn.y); vec3 q = mix(p, pn, f);
        vec4 d = disk(q, normalize(mix(v, vn, f)), ord);
        if (d.a > 0.0) {
          col += T * d.rgb * ord; ord *= 0.55;
          if (depth == 0.0 && d.a > 0.45) depth = L + f * length(pn - p);
          T *= 1.0 - d.a;
        }
      }
      L += length(pn - p); p = pn; v = vn;
      if (T < 0.01) { T = 0.0; break; }
    }
    vec3 dir = normalize(v);
    if (cap) T = 0.0; else dir = weakBend(p, dir);
    // a faint warm haze around the hole: light scattered off thin gas above the disk
    col += T * vec3(1.0, 0.55, 0.25) * uLum * exp(-max(0.0, b - 2.6) * 0.32) * 0.05;
    oDisk = vec4(col, T);
    oDir = vec4(dir, depth > 0.0 ? depth * uRs * max(0.05, dot(rd, fwd)) / 1000.0 : 0.0);
  }`;

const COMP = `
  precision highp float;
  uniform mat4 uInvProj, uCamWorld; uniform vec3 uCam, uBH; uniform float uRs, uLogF, uSkyK;
  uniform sampler2D tDisk, tDir; uniform samplerCube uSky; uniform vec2 uLow;
  varying vec2 vUv;
  ${COMMON}
  void main() {
    vec3 rd = rayDir(vUv), ro = (uCam - uBH) / uRs;
    float b = length(cross(ro, rd));
    // a small tent filter: the photon ring is thinner than a traced texel, so soften it rather than let it crawl
    vec2 px = 0.6 / uLow;
    vec4 dk = texture2D(tDisk, vUv) * 0.4 + (texture2D(tDisk, vUv + vec2(px.x, px.y)) + texture2D(tDisk, vUv - vec2(px.x, px.y)) + texture2D(tDisk, vUv + vec2(px.x, -px.y)) + texture2D(tDisk, vUv + vec2(-px.x, px.y))) * 0.15;
    vec4 dr = texture2D(tDir, vUv);
    vec3 dir = weakBend(ro, rd);
    if (b < 15.0) dir = normalize(mix(dr.xyz, dir, smoothstep(11.0, 15.0, b)));
    vec3 sky = textureCube(uSky, dir).rgb * uSkyK;
    gl_FragColor = vec4(dk.rgb + dk.a * sky, 1.0);
    // depth from the nearest traced texel: the hole and the disk hide what is behind them
    float w = texelFetch(tDir, ivec2(min(vUv * uLow, uLow - 1.0)), 0).a * 1000.0;
    gl_FragDepth = w > 0.0 ? log2(1.0 + w) / uLogF : 1.0;
  }`;

export class BlackHole {
  constructor(noiseTex) {
    this.on = false; this.scale = 0.5; this.time = 0;
    this.rt = new THREE.WebGLRenderTarget(4, 4, { count: 2, type: THREE.HalfFloatType, depthBuffer: false });
    for (const t of this.rt.textures) { t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; }
    this.trace = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: {
        uInvProj: { value: new THREE.Matrix4() }, uCamWorld: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() }, uBH: { value: BH_POS },
        uRs: { value: BH_RS }, uTime: { value: 0 }, uIn: { value: DISK_IN }, uOut: { value: DISK_OUT }, uSpin: { value: 0.85 }, uT0: { value: 9800 },
        uDop: { value: 0.6 }, uK: { value: 1.5 }, uLum: { value: 1 }, uNoise: { value: noiseTex },
      },
      vertexShader: VERT.replace('varying', 'out'), fragmentShader: TRACE, depthTest: false, depthWrite: false,
    });
    this.comp = new THREE.ShaderMaterial({
      uniforms: {
        uInvProj: this.trace.uniforms.uInvProj, uCamWorld: this.trace.uniforms.uCamWorld, uCam: this.trace.uniforms.uCam, uBH: { value: BH_POS },
        uRs: { value: BH_RS }, uLogF: { value: 1 }, uSkyK: { value: 1 }, tDisk: { value: this.rt.textures[0] }, tDir: { value: this.rt.textures[1] },
        uSky: { value: null }, uLow: { value: new THREE.Vector2() },
      },
      vertexShader: VERT, fragmentShader: COMP, depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth,
    });
    this.traceQuad = new FullScreenQuad(this.trace); this.compQuad = new FullScreenQuad(this.comp);
  }
  // the sky, as it would look with no hole: rendered once into a cube
  bake(renderer, world, size) {
    if (this.cube && this.cube.width === size) return;
    if (this.cube) this.cube.dispose();
    const rt = this.cube = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const cc = new THREE.CubeCamera(1000, 2e6, rt);
    const sky = world.sky, parent = sky.parent, pos = sky.position.clone(), q = sky.quaternion.clone(), vis = sky.visible;
    const tmp = new THREE.Scene(); tmp.add(sky); sky.visible = true; sky.position.set(0, 0, 0); sky.quaternion.identity(); sky.updateMatrixWorld(true);
    const sun = world.sunUniform.value.clone(); world.sunUniform.value.set(0, 0, 0);
    const pr = world.starMat.uniforms.uPR.value; world.starMat.uniforms.uPR.value = size / 1500;
    tmp.add(cc); cc.update(renderer, tmp);
    world.sunUniform.value.copy(sun); world.starMat.uniforms.uPR.value = pr;
    parent.add(sky); sky.position.copy(pos); sky.quaternion.copy(q); sky.visible = vis;
    this.comp.uniforms.uSky.value = rt.texture;
  }
  update(dt) { this.time += dt; this.trace.uniforms.uTime.value = this.time; }
  // draws the whole background (and its depth) into the current target
  render(renderer, camera, target, w, h) {
    const lw = Math.max(2, Math.round(w * this.scale)), lh = Math.max(2, Math.round(h * this.scale));
    if (this.rt.width !== lw || this.rt.height !== lh) this.rt.setSize(lw, lh);
    const u = this.trace.uniforms;
    u.uInvProj.value.copy(camera.projectionMatrixInverse); u.uCamWorld.value.copy(camera.matrixWorld);
    u.uCam.value.setFromMatrixPosition(camera.matrixWorld);
    this.comp.uniforms.uLogF.value = Math.log2(camera.far + 1); this.comp.uniforms.uLow.value.set(lw, lh);
    renderer.setRenderTarget(this.rt); this.traceQuad.render(renderer);
    renderer.setRenderTarget(target); this.compQuad.render(renderer);
  }
}
