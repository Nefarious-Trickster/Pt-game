import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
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
export function swapEnv(renderer, url, oldEnv, roots, onDone) {
  new RGBELoader().load(url, hdr => {
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    const pm = new THREE.PMREMGenerator(renderer);
    const env = pm.fromEquirectangular(hdr).texture;
    hdr.dispose(); pm.dispose();
    for (const r of roots) r.traverse(o => {
      if (!o.material) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m.envMap === oldEnv) { m.envMap = env; m.needsUpdate = true; }
    });
    onDone && onDone(env);
  });
}
