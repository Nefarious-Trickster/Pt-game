import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
// Photo-scanned PBR materials (ambientCG.com, CC0). Maps live in assets/mat/<id>_<kind>.jpg
const loader = new THREE.TextureLoader();
const cache = new Map();
const HAS = {
  DiamondPlate008A: 'col nrm rgh met ao', Fabric030: 'col nrm rgh ao', Metal032: 'col nrm rgh met',
  MetalPlates001: 'col nrm rgh met', MetalPlates004: 'col nrm rgh met', MetalPlates006: 'col nrm rgh met',
  PaintedMetal012: 'col nrm rgh met ao', Rubber004: 'col nrm rgh', SolarPanel002: 'col nrm rgh met',
};
function tex(id, kind, repeat) {
  const rr = Array.isArray(repeat) ? repeat : [repeat, repeat];
  const key = id + kind + rr.join('x');
  if (cache.has(key)) return cache.get(key);
  let base = cache.get(id + kind);
  if (!base) {
    base = loader.load(`assets/mat/${id}_${kind}.jpg`);
    base.wrapS = base.wrapT = THREE.RepeatWrapping;
    base.colorSpace = kind === 'col' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    base.anisotropy = 8;
    cache.set(id + kind, base);
  }
  let t = base;
  if (rr[0] !== 1 || rr[1] !== 1) { t = base.clone(); t.repeat.set(rr[0], rr[1]); }
  cache.set(key, t);
  return t;
}
// pbr('MetalPlates001', { repeat, color, roughness, metalness, normalScale, ...extra MeshStandardMaterial params })
export function pbr(id, o = {}) {
  const has = HAS[id].split(' ');
  const r = o.repeat ?? 1;
  const p = {
    map: tex(id, 'col', r),
    normalMap: tex(id, 'nrm', r),
    roughnessMap: tex(id, 'rgh', r),
    roughness: o.roughness ?? 1,
    metalness: o.metalness ?? (has.includes('met') ? 1 : 0),
  };
  if (has.includes('met')) p.metalnessMap = tex(id, 'met', r);
  if (has.includes('ao')) { p.aoMap = tex(id, 'ao', r); p.aoMapIntensity = 0.8; }
  const extra = { ...o }; delete extra.repeat; delete extra.normalScale;
  const m = new THREE.MeshStandardMaterial({ ...p, ...extra });
  m.normalScale.setScalar(o.normalScale ?? 1);
  return m;
}

// Poly Haven HDRI (CC0) -> prefiltered env map; swaps it onto every material under `roots` that used `oldEnv`
// binary assets ship as base64 JS modules (the host serves no .glb/.hdr)
export async function loadBin(name) {
  const mod = await import(`../assets/bin/${name}.js`);
  const s = atob(mod.default), n = s.length, u = new Uint8Array(n);
  for (let i = 0; i < n; i++) u[i] = s.charCodeAt(i);
  return u.buffer;
}
export function swapEnv(renderer, name, oldEnv, roots, onDone) {
  loadBin(name).then(buf => {
    const d = new RGBELoader().parse(buf);
    const hdr = new THREE.DataTexture(d.data, d.width, d.height, THREE.RGBAFormat, d.type);
    hdr.colorSpace = THREE.LinearSRGBColorSpace; hdr.flipY = true;
    hdr.minFilter = hdr.magFilter = THREE.LinearFilter; hdr.generateMipmaps = false; hdr.needsUpdate = true;
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    const pm = new THREE.PMREMGenerator(renderer);
    const env = pm.fromEquirectangular(hdr).texture;
    hdr.dispose(); pm.dispose();
    for (const r of roots) r.traverse(o => {
      if (!o.material) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m.envMap === oldEnv) { m.envMap = env; m.needsUpdate = true; }
    });
    onDone && onDone(env);
  }).catch(e => console.warn('env', e));
}

// glTF models shipped as base64 modules (assets/bin). Textures load through <img> + blob: URLs
// (allowed by the host's CSP) rather than fetch(), hence createImageBitmap is hidden during parse.
const gltfLoader = new GLTFLoader();
const models = new Map();
export function loadGLTF(name) {
  if (!models.has(name)) models.set(name, loadBin(name).then(buf => new Promise((res, rej) => {
    const cib = globalThis.createImageBitmap;
    globalThis.createImageBitmap = undefined;
    try { gltfLoader.parse(buf, '', res, rej); } finally { globalThis.createImageBitmap = cib; }
  })));
  return models.get(name);
}
// a geometry with plain float attributes and the mesh's transform baked in (undoes KHR_mesh_quantization)
export function bakeGeometry(mesh) {
  mesh.updateWorldMatrix(true, false);
  const src = mesh.geometry, g = new THREE.BufferGeometry();
  for (const k of ['position', 'normal', 'uv']) {
    const a = src.attributes[k]; if (!a) continue;
    const out = new Float32Array(a.count * a.itemSize);
    const get = [a.getX, a.getY, a.getZ, a.getW];
    for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) out[i * a.itemSize + c] = get[c].call(a, i);
    g.setAttribute(k, new THREE.BufferAttribute(out, a.itemSize));
  }
  if (src.index) g.setIndex(src.index.clone());
  g.applyMatrix4(mesh.matrixWorld);
  return g;
}
