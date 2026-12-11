import * as THREE from 'three';

const $ = s => document.querySelector(s);
export const EASE = {
  linear: t => t,
  inOut: t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2,
  inOutCubic: t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2,
  out: t => 1 - Math.pow(1 - t, 3),
  in: t => t * t * t,
  slow: t => t, // constant drift
};

export class Cinema {
  constructor(game) {
    this.g = game;
    this.active = null;
    this.subQueue = Promise.resolve();
  }

  // convert a point from a named space into scene coordinates
  toScene(space, v) {
    const g = this.g;
    if (typeof v === 'function') v = v();
    if (space === 'ship') return v.clone();
    const w = v.clone();
    if (space === 'station') { g.world.station.updateMatrix(); w.applyMatrix4(g.world.station.matrix); }
    if (space === 'world' || space === 'station') { g.world.root.updateMatrixWorld(); return g.world.root.localToWorld(w); }
    return w;
  }

  // spec: { space, from, to, lookFrom, lookTo (or look), fov, fovTo, dur, ease, roll, interior, exterior }
  shot(spec) {
    return new Promise(res => {
      this.active = { ...spec, t: 0, res };
      const g = this.g;
      g.ship.setInteriorVisible(spec.interior ?? (spec.space === 'ship' && !spec.exterior));
      g.ship.setExteriorVisible(spec.exterior ?? spec.space !== 'ship');
      g.player.mode = 'cinema';
      this.update(0);
    });
  }
  cut() { if (this.active) { const r = this.active.res; this.active = null; r(); } }

  update(dt) {
    const a = this.active; if (!a) return;
    a.t += dt;
    const k = Math.min(1, a.t / a.dur);
    const e = (a.ease || EASE.inOut)(k);
    const cam = this.g.camera;
    const from = this.toScene(a.space, a.from), to = this.toScene(a.space, a.to ?? a.from);
    cam.position.lerpVectors(from, to, e);
    const lookSpace = a.lookSpace || a.space;
    const lf = this.toScene(lookSpace, a.lookFrom ?? a.look), lt = this.toScene(lookSpace, a.lookTo ?? a.lookFrom ?? a.look);
    const look = lf.lerp(lt, e);
    cam.up.set(0, 1, 0);
    if (a.upSpace === 'world') { cam.up.copy(new THREE.Vector3(0, 1, 0).applyQuaternion(this.g.world.root.quaternion)); }
    cam.lookAt(look);
    const r0 = a.roll || 0, r1 = a.rollTo ?? r0, roll = r0 + (r1 - r0) * e;
    if (roll) cam.rotateZ(roll);
    if (a.shake) { cam.rotateX((Math.random() - 0.5) * a.shake * 0.01); cam.rotateY((Math.random() - 0.5) * a.shake * 0.01); }
    const fov = a.fov ?? 50, fovTo = a.fovTo ?? fov;
    cam.fov = fov + (fovTo - fov) * e; cam.updateProjectionMatrix();
    if (k >= 1 && !a.hold) { this.active = null; a.res(); }
  }

  end() {
    const g = this.g;
    this.active = null;
    g.camera.fov = g.baseFov; g.camera.updateProjectionMatrix();
    g.camera.up.set(0, 1, 0);
    g.ship.setInteriorVisible(true); g.ship.setExteriorVisible(false);
  }

  // ---------------------------------------------------------------- overlays
  letterbox(on) { $('#letterbox').classList.toggle('on', on); document.body.classList.toggle('cine', on); }
  fade(to, dur = 2) {
    const f = $('#fade'); f.style.transitionDuration = dur + 's'; f.style.opacity = to;
    return wait(dur * 1000);
  }
  async caption(text, sub = '', dur = 5) {
    const c = $('#caption'); c.innerHTML = text + (sub ? `<small>${sub}</small>` : '');
    c.classList.add('on'); await wait(dur * 1000); c.classList.remove('on'); await wait(1500);
  }
  async title(main, sub = '', dur = 6) {
    const t = $('#titlecard'); t.querySelector('.t-main').textContent = main; t.querySelector('.t-sub').textContent = sub;
    t.classList.add('on'); await wait(dur * 1000); t.classList.remove('on'); await wait(3000);
  }
  titleOn(main, sub = '') { const t = $('#titlecard'); t.querySelector('.t-main').textContent = main; t.querySelector('.t-sub').textContent = sub; t.classList.add('on'); }
  titleOff() { $('#titlecard').classList.remove('on'); }

  // subtitles; radio lines get a squelch and go to the comms log
  say(who, text, opts = {}) {
    const g = this.g;
    const dur = opts.dur ?? Math.max(1.6, 0.9 + text.split(/\s+/).length * 0.36);
    const radio = opts.radio ?? true;
    const subs = $('#subs');
    return new Promise(res => {
      if (radio) g.audio.radio(true);
      g.audio.duckMusic(0.55);
      let shown = text;
      if (opts.garble) shown = garble(text, opts.garble);
      subs.innerHTML = `<span class="line"><span class="who ${radio ? 'radio' : ''}">${who}</span>${shown}</span>`;
      subs.style.opacity = 1;
      if (radio && g.screens) g.screens.logComm(who, text);
      if (radio) g.commsLog.push({ who, text: shown });
      setTimeout(() => {
        subs.style.opacity = 0;
        if (radio) g.audio.radio(false);
        g.audio.duckMusic(1);
        setTimeout(res, opts.gap ?? 650);
      }, dur * 1000);
    });
  }
}

export function wait(ms) { return new Promise(r => setTimeout(r, ms)); }
function garble(text, amt) {
  return text.split('').map(c => c !== ' ' && Math.random() < amt ? (Math.random() < 0.5 ? '—' : '·') : c).join('');
}
