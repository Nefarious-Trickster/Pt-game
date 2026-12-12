import * as THREE from 'three';

// Exact box clipping for triangle meshes: cut a doorway through a wall, or lift a clean section out of a model.
// `toBox` maps the geometry's own space into box space, where the box is |x|<=h.x, |y|<=h.y, |z|<=h.z.
// mode 'out' keeps what lies outside the box (a hole), 'in' keeps only what lies inside (a section).
// Triangles that straddle a face are split along it, so edges come out straight. Returns null if nothing changed.
export function clipGeo(geo, toBox, h, mode = 'out') {
  const P = geo.attributes.position, idx = geo.index, nt = (idx ? idx.count : P.count) / 3;
  const names = Object.keys(geo.attributes), attrs = names.map(n => geo.attributes[n]), sizes = attrs.map(a => a.itemSize);
  const stride = sizes.reduce((s, v) => s + v, 0);
  const bp = new Float32Array(P.count * 3), v = new THREE.Vector3();
  for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(toBox); bp[i * 3] = v.x; bp[i * 3 + 1] = v.y; bp[i * 3 + 2] = v.z; }
  const out = []; let touched = false;
  const vert = i => { const a = new Float32Array(stride + 3); let o = 0; for (let k = 0; k < attrs.length; k++) for (let c = 0; c < sizes[k]; c++) a[o++] = attrs[k].getComponent(i, c); a[stride] = bp[i * 3]; a[stride + 1] = bp[i * 3 + 1]; a[stride + 2] = bp[i * 3 + 2]; return a; };
  const lerp = (a, b, t) => { const r = new Float32Array(a.length); for (let k = 0; k < a.length; k++) r[k] = a[k] + (b[k] - a[k]) * t; return r; };
  // keep the part of poly where s*coord[ax] <= hv (side=+1) or >= hv (side=-1)
  const clip = (poly, ax, s, hv, keepBelow) => {
    const res = [], d = p => (s * p[stride + ax] - hv) * (keepBelow ? 1 : -1);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], da = d(a), db = d(b);
      if (da <= 0) res.push(a);
      if ((da < 0 && db > 0) || (da > 0 && db < 0)) res.push(lerp(a, b, da / (da - db)));
    }
    return res;
  };
  const emit = poly => { for (let i = 1; i + 1 < poly.length; i++) out.push(poly[0], poly[i], poly[i + 1]); };
  const planes = [[0, 1, h.x], [0, -1, h.x], [1, 1, h.y], [1, -1, h.y], [2, 1, h.z], [2, -1, h.z]];
  for (let t = 0; t < nt; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3, i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    let inside = true, outside = false;
    for (let ax = 0; ax < 3 && !outside; ax++) {
      const a = bp[i0 * 3 + ax], b = bp[i1 * 3 + ax], c = bp[i2 * 3 + ax], hv = h.getComponent(ax);
      const mn = Math.min(a, b, c), mx = Math.max(a, b, c);
      if (mn >= hv || mx <= -hv) outside = true;
      if (mn < -hv || mx > hv) inside = false;
    }
    if (outside) { if (mode === 'out') out.push(vert(i0), vert(i1), vert(i2)); continue; }
    if (inside) { touched = true; if (mode === 'in') out.push(vert(i0), vert(i1), vert(i2)); continue; }
    touched = true;
    let poly = [vert(i0), vert(i1), vert(i2)];
    for (const [ax, s, hv] of planes) {
      if (mode === 'out') { const o = clip(poly, ax, s, hv, false); if (o.length >= 3) emit(o); }
      poly = clip(poly, ax, s, hv, true);
      if (poly.length < 3) break;
    }
    if (mode === 'in' && poly.length >= 3) emit(poly);
  }
  if (!touched && mode === 'out') return null;
  const g = new THREE.BufferGeometry(), n = out.length;
  let o = 0;
  for (let k = 0; k < attrs.length; k++) {
    const arr = new Float32Array(n * sizes[k]);
    for (let i = 0; i < n; i++) for (let c = 0; c < sizes[k]; c++) arr[i * sizes[k] + c] = out[i][o + c];
    g.setAttribute(names[k], new THREE.BufferAttribute(arr, sizes[k], attrs[k].normalized));
    o += sizes[k];
  }
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

// An axis-aligned-in-yaw box in some parent space: centre, half extents, yaw. Returns the matrix parent -> box space.
export function boxSpace(cx, cy, cz, yaw = 0) {
  return new THREE.Matrix4().makeRotationY(yaw).setPosition(cx, cy, cz).invert();
}
