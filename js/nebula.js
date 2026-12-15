// The second sector: a dust complex near a dying star. The sky's centrepiece is the James Webb Space Telescope's
// NIRCam image of the Southern Ring Nebula, NGC 3132 (NASA, ESA, CSA, STScI): its white dwarf lights everything.
// Around the arena, a faint glowing fog over the whole sky; the dust columns themselves are volumetric (volume.js).
import * as THREE from 'three';

export const STAR_DIR = new THREE.Vector3(-0.28, 0.2, -1).normalize(); // toward the white dwarf at the nebula's heart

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
  // sky: the group that follows the camera (world.sky)
  constructor(scene, sky) {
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
      blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: false,
    }));
    bd.position.copy(STAR_DIR).multiplyScalar(D); bd.lookAt(0, 0, 0); bd.rotateZ(0.35);
    bd.renderOrder = -998; bd.frustumCulled = false;
    this.skyGrp.add(bd);
    // (all of the sky draws in the opaque pass, first, by renderOrder: it never paints over a ship)
    // the white dwarf itself: the light everything here is lit by
    const star = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTexture(), color: new THREE.Color(2.4, 2.9, 4.2), blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false, transparent: false }));
    star.position.copy(STAR_DIR).multiplyScalar(D * 0.99); star.scale.setScalar(D * 0.012); star.renderOrder = -997;
    this.skyGrp.add(star);
    // and its soft blue halo, lighting the inner shell
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTexture(), color: new THREE.Color(0.05, 0.075, 0.15), blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false, transparent: false }));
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
      side: THREE.BackSide, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, transparent: false,
    }));
    fog.renderOrder = -999.5; fog.frustumCulled = false;
    this.skyGrp.add(fog);

    // the near gas is volumetric now (volume.js): no knots to collide with
    this.rockList = [];
  }
  show(on) { this.skyGrp.visible = on; this.grp.visible = on; }
  update(dt) { this.time += dt; }
}
