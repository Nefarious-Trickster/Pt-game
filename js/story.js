import * as THREE from 'three';
import { POS, YS_R, SUN_DIR } from './world.js';
import { EASE } from './cinema.js';
import { EYE } from './player.js';

const ABORT = Symbol('abort');
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const $ = s => document.querySelector(s);

function quatLooking(from, to, up = V(0, 1, 0)) {
  const m = new THREE.Matrix4().lookAt(from, to, up);   // -z toward target
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

export class Story {
  constructor(game) {
    this.g = game;
    this.gen = 0;
    this.waiters = [];     // { pred, res, rej, gen }
    this.timers = [];      // { t, res, rej, gen }
    this.listeners = [];   // { type, filter, res, rej, gen }
    this.cp = null;
    this.steps = this._steps();
  }

  // ---------------------------------------------------------------- runner helpers
  _guard(gen) { if (gen !== this.gen) throw ABORT; }
  wait(sec) { const gen = this.gen; return new Promise((res, rej) => this.timers.push({ t: sec, res, rej, gen })).then(() => this._guard(gen)); }
  until(pred) { const gen = this.gen; if (pred()) return Promise.resolve(); return new Promise((res, rej) => this.waiters.push({ pred, res, rej, gen })).then(() => this._guard(gen)); }
  on(type, filter) { const gen = this.gen; return new Promise((res, rej) => this.listeners.push({ type, filter, res, rej, gen })).then(v => { this._guard(gen); return v; }); }
  async say(who, text, opts) { const gen = this.gen; await this.g.cinema.say(who, text, opts); this._guard(gen); }
  async teo(text, opts = {}) { return this.say('Teo · Halvard', text, { garble: this.garble || 0, ...opts }); }
  shot(spec) { const gen = this.gen; return this.g.cinema.shot(spec).then(() => this._guard(gen)); }
  obj(t) { this.g.ui.objective(t); }
  hint(t) { this.g.ui.hint(t); }

  event(type, a, b) {
    for (const l of [...this.listeners]) {
      if (l.type === type && (!l.filter || l.filter(a, b))) { this.listeners.splice(this.listeners.indexOf(l), 1); l.res(a); }
    }
  }
  update(dt) {
    for (const t of [...this.timers]) { t.t -= dt; if (t.t <= 0) { this.timers.splice(this.timers.indexOf(t), 1); t.res(); } }
    for (const w of [...this.waiters]) { let ok = false; try { ok = w.pred(); } catch (e) { ok = false; } if (ok) { this.waiters.splice(this.waiters.indexOf(w), 1); w.res(); } }
    if (this.tick) this.tick(dt);
  }
  abort() {
    this.gen++;
    for (const arr of [this.timers, this.waiters, this.listeners]) { for (const w of arr) w.rej(ABORT); arr.length = 0; }
    this.tick = null;
  }

  snapshot() {
    const g = this.g;
    return {
      sys: g.sys.snapshot(), flight: g.flight.snapshot(), locked: g.flight.locked, target: g.flight.target,
      ppos: g.player.pos.clone(), yaw: g.player.yaw, ext: g.hasExtinguisher, debris: g.world.debrisVisible,
      struct: g.world.structure.visible, maxT: g.maxThrottle, mood: g.audio.mood,
      power: g.ship.power, shut: g.ship.windows.map(w => w.target), deck: g.ship.active, online: g.online,
    };
  }
  restore(s) {
    const g = this.g;
    g.sys.restore(s.sys); g.flight.restore(s.flight); g.flight.locked = s.locked; g.flight.target = s.target;
    g.hasExtinguisher = s.ext; g.ship.extinguisher.visible = !s.ext; if (!s.ext) g.enabledInteract.add('extinguisher');
    g.world.setDebris(s.debris); g.world.structure.visible = s.struct; g.maxThrottle = s.maxT;
    g.stopFire(); g.alarmOverride = null; g.muteAlarm = false;
    g.cinema.end(); g.cinema.letterbox(false);
    g.ui.closeEng(); g.ui.closeReader(); g.ui.setHelm(!!s.online);
    g.player.tween = null; g.online = !!s.online;
    g.ship.setPower(s.power || 'main'); g.ship.powerT = 99;
    if (s.shut) g.ship.windows.forEach((w, i) => { w.target = w.open = s.shut[i] ?? w.target; });
    g.ship.windows.forEach(w => { w.shutter.material.userData.u.uOpen.value = w.open; w.shutter.visible = w.open < 0.999; });
    this.seat(); g.player.lock();
    g.ui.setHud(true);
    g.audio.setMood(s.mood || 'calm', 3);
    g.audio.setStatic(0);
    this.garble = 0;
    $('#fade').style.opacity = 0;
  }
  retry() {
    this.abort();
    if (!this.cp) return;
    this.restore(this.cp.snap);
    this.run(this.cp.i, true);
  }

  async run(i, isRetry = false) {
    const gen = this.gen;
    for (; i < this.steps.length; i++) {
      const st = this.steps[i];
      if (!isRetry || i !== this.cp?.i) { if (st.cp !== false) this.cp = { i, snap: this.snapshot() }; }
      isRetry = false;
      this.curStep = st.id;
      try { await st.fn(); }
      catch (e) { if (e === ABORT) return; console.error(e); return; }
      if (gen !== this.gen) return;
    }
  }

  // the captain's chair: the whole game is played from here
  seat() {
    const g = this.g, A = g.ship.anchors;
    g.ship.setDeck('bridge');
    g.seatId = 'helm';
    g.player.seat = { eye: A.helmEye, yaw: 0, pitch: -0.04, yawLim: 1.3, pitchLim: 0.75 };
    g.player.mode = 'seat'; g.player.tween = null; g.player.yaw = 0; g.player.pitch = -0.04;
    g.camera.position.copy(A.helmEye); g.player._applyRot();
  }

  // ---------------------------------------------------------------- title screen (before Begin)
  titleScreen() {
    const g = this.g;
    // the menu sits on the dark bridge: emergency light only, the viewport shuttered
    this.darkShip();
    g.player.mode = 'cinema';
    const B = g.ship.anchors.helmEye;
    g.cinema.shot({ space: 'ship', from: V(B.x + 0.9, 2.2, B.z + 9.0), to: V(B.x - 0.5, 1.9, B.z + 5.5), look: V(B.x, 1.5, B.z - 4.0), fov: 48, dur: 240, ease: EASE.linear, interior: true, exterior: false });
    setTimeout(() => g.cinema.fade(0, 5), 300);
  }

  // the Wren before power is restored
  darkShip() {
    const g = this.g;
    g.ship.setPower('emergency');
    g.ship.setShutters('all', false, true);
    g.ship.windows.forEach(w => { w.shutter.material.userData.u.uOpen.value = 0; w.shutter.visible = true; });
  }

  begin(skip) {
    const g = this.g;
    g.audio.setMood('title', 4);
    let idx = 0;
    if (skip) { const k = this.steps.findIndex(s => s.id === skip); if (k >= 0) { idx = k; this.prep(skip); } }
    this.run(idx);
  }

  // fast-forward state for debug starts
  prep(id) {
    const g = this.g;
    const order = this.steps.map(s => s.id);
    const after = k => order.indexOf(id) > order.indexOf(k);
    g.cinema.cut(); g.cinema.end(); $('#fade').style.opacity = 0;
    g.ui.setHud(true);
    if (after('wake')) { g.online = true; g.ship.setPower('main'); g.ship.powerT = 99; g.ui.setHelm(true); }
    if (after('dawn')) { g.ship.setShutters('all', true, true); g.ship.windows.forEach(w => { w.shutter.material.userData.u.uOpen.value = 1; w.shutter.visible = false; }); }
    if (after('undock')) {
      g.flight.locked = false;
      const p = POS.station.clone().add(V(-600, -200, -500));
      g.flight.pos.copy(p); g.flight.quat.copy(quatLooking(p, POS.seamAbove));
    }
    if (after('burn')) { g.flight.pos.copy(POS.seamAbove.clone().add(V(300, 300, 400))); g.flight.quat.copy(quatLooking(g.flight.pos, POS.seamBelow)); }
    if (after('ring')) { g.flight.pos.copy(POS.seamBelow.clone().add(V(0, -100, 0))); g.flight.quat.copy(quatLooking(g.flight.pos, POS.ys)); }
    if (after('awe')) { const d = POS.ys.clone().sub(POS.seamBelow); g.flight.pos.copy(POS.seamBelow.clone().addScaledVector(d, 0.82)); g.flight.quat.copy(quatLooking(g.flight.pos, POS.buoy)); }
    if (after('cruise')) { g.flight.pos.copy(POS.buoy.clone().add(V(500, 200, -600))); g.flight.quat.copy(quatLooking(g.flight.pos, POS.buoy)); }
    if (after('buoy')) { g.flight.pos.copy(POS.ysFar.clone().add(V(500, 100, -1200))); g.flight.quat.copy(quatLooking(g.flight.pos, POS.ys)); g.world.structure.visible = true; }
    if (after('opening')) this.seat();
    g.audio.setMood(after('wake') ? 'calm' : 'quiet', 2);
  }

  terminalHTML() {
    const msgs = [
      ['SURVEY OFFICE · HALVARD', '3 days ago', 'Relay 9 (Ys, high orbit): no telemetry since 03:12 Tue. Assigned SV-41 WREN. Priority: routine. Standard reset procedure, see attached. Do not open the housing.'],
      ['Teo Okafor', '2 days ago', 'your french press is still here btw. in the galley. do you want me to send it out on the next tug or. i mean i could also just use it'],
      ['Ines (sister)', '6 days ago', 'mom asked if you got the package and I said yes because I assumed you did?? did you\n\nalso she wants a picture of "the planet". just send her one. any one. she won\'t know'],
      ['HALVARD OPS', '9 days ago', 'Reminder: dosimeter badges are due end of the month. Drop them in the tray outside medical. If you are off-station, bring them when you are back. Thanks.'],
    ];
    return msgs.map(([f, d, t]) => `<div class="msg"><div class="from">${f} · ${d}</div>${t.replace(/\n/g, '<br>')}</div>`).join('');
  }

  // ======================================================================== CHAPTER ONE
  _steps() {
    const g = this.g;
    const S = [];
    const step = (id, fn, cp = true) => S.push({ id, fn: fn.bind(this), cp });
    // ------------------------------------------------------------- opening: the dark bridge
    step('opening', async () => {
      const c = g.cinema, A = g.ship.anchors;
      g.sys.reset(); g.dockShip(); g.online = false;
      this.darkShip();
      g.ui.setHud(false); g.ui.setHelm(false);
      c.letterbox(true);
      await c.fade(1, 1.5);
      c.cut();
      g.audio.setMood('quiet', 4);
      const B = A.helmEye.x, BZ = A.helmEye.z;
      // the bridge, shutters down, emergency light only
      const s1 = this.shot({ space: 'ship', from: V(B - 1.1, 2.1, BZ + 9.0), to: V(B - 0.3, 1.8, BZ + 4.2), look: V(B, 1.4, BZ - 4.0), fov: 50, dur: 17, ease: EASE.linear });
      c.fade(0, 4);
      await this.wait(5);
      c.titleOn('LONGLIGHT');
      await this.wait(7);
      c.titleOff();
      await s1;
      // into the seat
      await this.shot({ space: 'ship', from: V(B + 0.6, 1.75, BZ + 2.2), to: V(B, A.helmEye.y, BZ), look: V(B, 1.35, BZ - 4.0), fov: 56, dur: 6, ease: EASE.inOut });
      c.end(); c.letterbox(false);
      this.seat();
      g.ui.setHud(true);
    });

    // ------------------------------------------------------------- wake the ship
    step('wake', async () => {
      g.player.lock();
      this.obj('Wake the ship.');
      this.hint('Press SPACE');
      await this.on('key', k => k === 'Space');
      this.hint(null); this.obj(null);
      g.audio.powerUp();
      g.audio.clunk(null, 1.2);
      g.player.addShake(0.35);
      await this.wait(0.9);
      g.online = true;
      g.ship.setPower('main');
      g.audio.boom(0.6);
      g.audio.setMood('title', 6);
      await this.wait(4);
      g.ui.setHelm(true);
      await this.wait(1.5);
    });


    // ------------------------------------------------------------- undock
    step('undock', async () => {
      const c = g.cinema, f = g.flight;
      this.obj('Release the docking clamps.');
      this.hint('Press SPACE to release the clamps');
      await this.on('key', k => k === 'Space');
      this.hint(null);
      this.obj(null);
      g.audio.dock();
      g.player.addShake(0.5);
      await this.wait(1.2);
      // blind, on instruments: back away from the arm, then come round toward the Seam
      c.letterbox(true); g.ui.setHud(false);
      const st = g.world.station; st.updateMatrix();
      const away = V(1, 0, 0).applyQuaternion(st.quaternion);
      const p1 = f.pos.clone().addScaledVector(away, 170).add(V(0, -40, 0));
      const q2 = quatLooking(p1, POS.seamAbove);
      const thump = setInterval(() => { g.audio.hiss(null, 0.35, 0.08); if (Math.random() < 0.3) g.player.addShake(0.08); }, 900);
      await f.fly(p1, null, 14, { ease: EASE.inOut });
      g.audio.clunk(null, 0.6);
      await f.fly(p1.clone().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(q2), 40), q2, 11, { ease: EASE.inOut, qease: EASE.inOutCubic });
      clearInterval(thump);
      c.letterbox(false); g.ui.setHud(true);
    });

    // ------------------------------------------------------------- dawn: the bridge shutters open
    step('dawn', async () => {
      const c = g.cinema, A = g.ship.anchors, B = A.helmEye;
      this.obj('Clear of the station. Open the viewport.');
      this.hint('Press V to open the shutters');
      await this.on('key', k => k === 'KeyV');
      this.hint(null); this.obj(null);
      await this.wait(0.4);
      c.letterbox(true);
      g.ui.setHelm(false); g.ui.setHud(false);
      g.audio.setMood('silence', 2);
      await this.wait(1.5);
      // the viewport's shutter rolls up
      const bw = g.ship.windows.filter(w => w.deck === 'bridge');
      for (const w of bw) { w.speed = 1 / 11; w.target = 1; }
      g.audio.shutter(11, 1);
      g.audio.riser(10, 0.4);
      const sh1 = this.shot({ space: 'ship', from: V(B.x, B.y + 0.05, B.z + 0.4), to: V(B.x, B.y + 0.15, B.z - 0.5), look: V(B.x, 1.2, B.z - 3.95), lookTo: V(B.x, 1.45, B.z - 8.95), fov: 58, dur: 13, ease: EASE.inOut });
      await this.wait(6);
      g.audio.setMood('awe', 2);
      g.audio.swell([45, 52, 57, 60, 64], 16);
      await sh1;
      // the whole bridge in the light
      const sh2 = this.shot({ space: 'ship', from: V(B.x - 1.2, 2.0, B.z + 8.0), to: V(B.x - 0.4, 1.9, B.z + 4.5), look: V(B.x, 1.4, B.z - 5), fov: 54, dur: 12, ease: EASE.linear });
      await this.wait(3);
      c.caption('Calder', 'Halvard Station, high orbit', 6);
      await sh2;
      // and every other shutter on the ship follows
      g.ship.setShutters('all', true);
      for (const w of g.ship.windows) if (w.deck !== 'bridge') w.speed = 1 / 7;
      const L = A.loungeView;
      g.audio.shutter(7, 0.7);
      await this.shot({ space: 'ship', from: L.from, to: L.to, look: L.look, fov: 50, dur: 8, ease: EASE.linear });
      c.end(); c.letterbox(false);
      this.seat();
      g.ui.setHelm(true); g.ui.setHud(true);
      g.audio.setMood('calm', 8);
    });
    // ------------------------------------------------------------- burn to the Seam
    step('burn', async () => {
      const f = g.flight, s = g.sys;
      f.locked = false;
      f.target = { name: 'The Seam', pos: POS.seamAbove };
      this.obj('Point the ship at THE SEAM and burn.');
      this.hint('W/S pitch · A/D yaw · R/F or mouse wheel throttle · G align assist');
      await this.until(() => s.throttleAct > 0.05 || f.alignError() < 4);
      await this.until(() => s.throttleAct > 0.3);
      this.hint(null);
      await this.until(() => f.range() < 3000);
    });

    // ------------------------------------------------------------- the Seam: a gap in the rings
    step('ring', async () => {
      const f = g.flight, w = g.world;
      w.setDebris(true);
      f.target = { name: 'Through the Seam', pos: POS.seamBelow };
      this.obj('Thread the Seam. Ease off the throttle.');
      g.audio.setMood('tension', 4);
      this.tick = () => { g.maxThrottle = f.ringHazard ? 0.18 : 0.45; };
      await this.until(() => f.ringHazard);
      this.hint('Thrust is held at 18% inside the ring');
      await this.wait(6);
      this.hint(null);
      await this.until(() => f.pos.y < -380);
      this.tick = null; g.maxThrottle = null;
    });


    // ------------------------------------------------------------- awe: under the rings
    step('awe', async () => {
      const c = g.cinema, f = g.flight;
      g.maxThrottle = null;
      g.sys.throttleCmd = 0;
      c.letterbox(true);
      g.ui.setHelm(false); g.ui.setHud(false);
      g.audio.setMood('awe', 2);
      g.audio.boom(1);
      const outPos = f.pos.clone().add(V(0, -260, 0)).addScaledVector(POS.ys.clone().sub(f.pos).normalize(), 160);
      const fly = f.fly(outPos, quatLooking(outPos, POS.ys), 34, { ease: EASE.inOut, qease: EASE.inOutCubic });
      await this.shot({ space: 'ship', from: V(-160, -70, 260), to: V(-130, -55, 200), look: V(0, 20, -40), lookTo: V(0, 60, -300), fov: 58, dur: 12, ease: EASE.linear, exterior: true, interior: false });
      const below = POS.seamBelow.clone();
      await this.shot({ space: 'world', from: below.clone().add(V(2600, -1500, 3200)), to: below.clone().add(V(2200, -1350, 2700)), look: V(0, -600, 0), fov: 50, dur: 14, ease: EASE.linear, exterior: true, interior: false });
      { const B = g.ship.anchors.helmEye; await this.shot({ space: 'ship', from: V(B.x, B.y, B.z + 0.4), to: V(B.x, B.y - 0.04, B.z - 0.2), look: V(B.x + 0.2, 2.6, B.z - 3.95), lookTo: V(B.x, 2.2, B.z - 10.95), fov: 70, dur: 10, ease: EASE.inOut, interior: true, exterior: false }); }
      await fly;
      c.end(); c.letterbox(false);
      g.flight.vel.set(0, 0, 0); g.sys.throttleCmd = 0; g.sys.throttleAct = 0;
      this.seat(); g.ui.setHelm(true);
      g.ui.setHud(true);
      g.audio.setStatic(0);
      g.commsQuality = 100;
    });
    // ------------------------------------------------------------- the long burn to Ys
    step('cruise', async () => {
      const f = g.flight, s = g.sys;
      f.locked = false;
      f.target = { name: 'Ys', pos: POS.ys, radius: YS_R };
      g.audio.setMood('calm', 6);
      this.obj('Set course for Ys and burn.');
      const d0 = f.range();
      await this.until(() => s.throttleAct > 0.15);
      await this.until(() => f.range() < d0 * 0.6);
      g.screens.logComm('RELAY 9', 'PKT 0001 · 4.2 kB · format not recognised');
      await this.until(() => f.range() < 7000);
      this.obj('Slow down and approach Ys.');
      await this.until(() => f.range() < 4200);
    });


    // ------------------------------------------------------------- relay nine
    step('buoy', async () => {
      const f = g.flight, c = g.cinema;
      f.target = { name: 'Relay Nine', pos: POS.buoy };
      this.obj('Find Relay Nine. Get within 600 m.');
      g.audio.setMood('quiet', 6);
      await this.until(() => f.range() < 600);
      g.sys.throttleCmd = 0;
      c.letterbox(true); g.ui.setHelm(false); g.ui.setHud(false);
      const hold = f.pos.clone().lerp(POS.buoy, 0.55);
      f.fly(hold, quatLooking(hold, POS.buoy), 14, { ease: EASE.out, keepVel: false });
      const bq = g.world.buoy.quaternion;
      const dishDir = V(0, 0, 1).applyQuaternion(bq);
      const camFrom = POS.buoy.clone().add(V(-30, 14, 0).applyQuaternion(bq)).addScaledVector(dishDir, -30);
      await this.shot({ space: 'world', from: camFrom, to: camFrom.clone().addScaledVector(dishDir, 8).add(V(0, -3, 0)), look: POS.buoy, lookTo: POS.buoy.clone().addScaledVector(dishDir, 40), fov: 40, dur: 9, ease: EASE.inOut, exterior: true, interior: false });
      await this.shot({ space: 'world', from: POS.buoy.clone().addScaledVector(dishDir, -40).add(V(4, 6, 0)), to: POS.buoy.clone().addScaledVector(dishDir, -30).add(V(2, 4, 0)), look: POS.buoy.clone().addScaledVector(dishDir, 600), fov: 46, dur: 8, ease: EASE.linear, exterior: true, interior: false });
      c.end(); c.letterbox(false);
      this.seat(); g.ui.setHelm(true);
      g.ui.setHud(true);
      g.world.structure.visible = true;
      f.target = { name: 'Nine\'s heading', pos: POS.ysFar };
      this.obj('Follow Nine\'s dish around to the night side of Ys.');
      this.tick = () => {
        const d = f.pos.distanceTo(POS.ysFar);
        const q = Math.max(0, Math.min(1, (d - 1400) / 2600));
        g.commsQuality = Math.round(q * 100);
        g.audio.setStatic((1 - q) * 0.04);
        this.garble = (1 - q) * 0.6;
      };
      await this.until(() => f.range() < 1500);
      this.tick = null;
    });

    // ------------------------------------------------------------- the reveal
    step('reveal', async () => {
      const f = g.flight, c = g.cinema, w = g.world;
      g.sys.throttleCmd = 0;
      const p = f.pos.clone();
      const q = quatLooking(p, POS.ys);
      f.fly(p.clone().lerp(POS.ysFar, 0.5), q, 18, { ease: EASE.out, qease: EASE.inOutCubic, keepVel: false });
      g.ui.setHelm(false); g.ui.setHud(false); c.letterbox(true);
      g.audio.setMood('silence', 3);
      g.audio.riser(9, 0.8);
      // POV: looking out of the window
      { const B = g.ship.anchors.helmEye; await this.shot({ space: 'ship', from: V(B.x, B.y, B.z), to: V(B.x, B.y + 0.02, B.z - 0.8), look: V(B.x, 1.5, B.z - 8.95), lookTo: V(B.x, 1.6, B.z - 11.95), fov: 62, dur: 9, ease: EASE.inOut, interior: true, exterior: false }); }
      this.garble = 0.5;
      g.audio.boom(1.3);
      g.audio.setMood('reveal', 1);
      g.audio.swell([45, 52, 57, 60, 64], 18);
      w.wakeStructure();
      await this.shot({ space: 'ship', from: V(40, 45, 250), to: V(30, 38, 190), look: V(0, 10, -300), lookTo: V(0, 10, -450), fov: 50, dur: 16, ease: EASE.linear, exterior: true, interior: false });
      const sq = w.structure.quaternion;
      const n = V(0, 1, 0).applyQuaternion(sq);
      const side = V(1, 0, 0).applyQuaternion(sq);
      const wide = POS.ys.clone().addScaledVector(n, 3600).addScaledVector(side, 5200);
      await this.shot({ space: 'world', from: wide, to: wide.clone().lerp(POS.ys, 0.12), look: POS.ys, fov: 48, dur: 18, ease: EASE.linear, exterior: true, interior: false });
      this.garble = 0.85;
      g.audio.setStatic(0.05);
      { const C = g.ship.anchors.commsView; await this.shot({ space: 'ship', from: C.from, to: C.to, look: C.look, fov: 46, dur: 8, ease: EASE.inOut, interior: true, exterior: false }); }
      g.screens.logComm('RELAY 9', 'CARRIER DETECTED · SOURCE: NOT RELAY 9');
      await this.wait(1);
      await c.fade(1, 4);
      g.audio.setStatic(0);
      c.cut(); c.end();
      await this.wait(1.5);
      c.titleOn('END OF CHAPTER ONE', 'Longlight continues');
      await this.wait(8);
      c.titleOff();
      await this.wait(3);
      c.letterbox(false);
      this.seat(); g.ui.setHelm(true);
      g.ui.setHud(true);
      await c.fade(0, 3);
      this.obj('End of Chapter One. The ship is yours. Fly anywhere.');
      g.flight.locked = false;
      f.target = { name: 'Ys', pos: POS.ys, radius: YS_R };
      g.audio.setMood('awe', 10);
      g.player.lock();
    });

    return S;
  }
}
