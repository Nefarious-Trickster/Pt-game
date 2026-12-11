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
    };
  }
  restore(s) {
    const g = this.g;
    g.sys.restore(s.sys); g.flight.restore(s.flight); g.flight.locked = s.locked; g.flight.target = s.target;
    g.hasExtinguisher = s.ext; g.ship.extinguisher.visible = !s.ext; if (!s.ext) g.enabledInteract.add('extinguisher');
    g.world.setDebris(s.debris); g.world.structure.visible = s.struct; g.maxThrottle = s.maxT;
    g.stopFire(); g.alarmOverride = null; g.muteAlarm = false;
    g.cinema.end(); g.cinema.letterbox(false);
    g.ui.closeEng(); g.ui.closeReader(); g.ui.setHelm(false); g.seatId = null;
    g.player.tween = null; g.player.seat = null;
    const p = s.ppos.clone(); if (!g.player.canStand(p.x, p.z)) p.set(0, 0, -10.4);
    g.player.setPose(p, s.yaw, 0); g.player.mode = 'walk';
    g.camera.position.set(p.x, EYE, p.z);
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

  // ---------------------------------------------------------------- title screen (before Begin)
  titleScreen() {
    const g = this.g;
    g.ship.setInteriorVisible(false); g.ship.setExteriorVisible(true);
    g.player.mode = 'cinema';
    g.cinema.shot({ space: 'world', from: V(21000, 8200, 31000), to: V(19000, 7400, 28500), look: V(-1500, 2600, 0), fov: 38, dur: 240, ease: EASE.linear, exterior: true, interior: false });
    setTimeout(() => g.cinema.fade(0, 4), 300);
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
    const g = this.g, s = g.sys;
    const order = this.steps.map(s => s.id);
    const after = k => order.indexOf(id) > order.indexOf(k);
    g.cinema.cut(); g.cinema.end(); $('#fade').style.opacity = 0;
    g.ui.setHud(true);
    if (after('reactor')) {
      s.closeBus('A'); s.closeBus('B');
      for (const l of ['life', 'helm', 'sensors', 'comms', 'drive', 'pumps', 'radiators', 'hab']) s.loads[l].on = true;
      s.pumpA.on = s.pumpB.on = true; s.radiators.cmd = true; s.radiators.deploy = 1;
      s.rodCmd = s.rodAct = 48; s.reactorMW = 50; s.coreK = 930; s.loopK = 590; s.genMW = 22; s.shore = false;
    }
    if (after('undock')) {
      g.flight.locked = false;
      const p = POS.station.clone().add(V(-600, -200, -500));
      g.flight.pos.copy(p); g.flight.quat.copy(quatLooking(p, POS.seamAbove));
    }
    if (after('burn')) { g.flight.pos.copy(POS.seamAbove.clone().add(V(300, 300, 400))); g.flight.quat.copy(quatLooking(g.flight.pos, POS.seamBelow)); }
    if (after('ring')) { g.flight.pos.copy(POS.seamBelow.clone().add(V(0, -100, 0))); g.flight.quat.copy(quatLooking(g.flight.pos, POS.ys)); }
    if (after('awe')) { const d = POS.ys.clone().sub(POS.seamBelow); g.flight.pos.copy(POS.seamBelow.clone().addScaledVector(d, 0.82)); g.flight.quat.copy(quatLooking(g.flight.pos, POS.buoy)); g.hasExtinguisher = true; }
    if (after('cruise')) { g.flight.pos.copy(POS.buoy.clone().add(V(500, 200, -600))); g.flight.quat.copy(quatLooking(g.flight.pos, POS.buoy)); }
    if (after('buoy')) { g.flight.pos.copy(POS.ysFar.clone().add(V(500, 100, -1200))); g.flight.quat.copy(quatLooking(g.flight.pos, POS.ys)); g.world.structure.visible = true; }
    g.player.setPose(V(0, 0, -10.4), 0); g.player.mode = 'walk'; g.camera.position.set(0, EYE, -10.4);
    g.audio.setMood('calm', 2);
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

    // ------------------------------------------------------------- opening cinematic
    step('opening', async () => {
      const c = g.cinema;
      g.sys.reset(); g.dockShip();
      g.ui.setHud(false);
      c.letterbox(true);
      await c.fade(1, 1.5);
      c.cut();
      g.audio.setMood('title', 3);
      // 1. Calder, wide
      const s1 = this.shot({ space: 'world', from: V(19500, 7800, 29000), to: V(17500, 7000, 26500), look: V(0, -500, 0), lookTo: V(-400, -300, 0), fov: 36, dur: 16, ease: EASE.linear, interior: false, exterior: true });
      c.fade(0, 4);
      await this.wait(4);
      c.caption('Calder', 'outer survey route', 6);
      await s1;
      // 2. Halvard station
      const s2 = this.shot({ space: 'station', from: V(-300, 90, -560), to: V(-230, 50, -470), look: V(10, -10, -120), lookTo: V(20, -8, -110), fov: 40, dur: 12, ease: EASE.linear });
      await this.wait(3);
      c.caption('Halvard Station', 'Calder high orbit', 5);
      await s2;
      // 3. the Wren at the dock
      g.audio.boom(0.6);
      const s3 = this.shot({ space: 'ship', from: V(-30, 9, -40), to: V(-25, 6.5, -46), look: V(0, 2, -4), lookTo: V(0, 2, -6), fov: 42, dur: 12, ease: EASE.linear, exterior: true, interior: false });
      await this.wait(3.5);
      c.titleOn('LONGLIGHT');
      await s3;
      // 4. along the hull
      await this.shot({ space: 'ship', from: V(-15, 2.5, 30), to: V(-10.5, 3.2, 9), look: V(0, 3.0, -10), lookTo: V(0, 2.6, -18), fov: 44, dur: 10, ease: EASE.inOut, exterior: true, interior: false });
      c.titleOff();
      await c.fade(1, 2.5);
      c.cut();
      await this.wait(1);
      c.titleOn('CHAPTER ONE', 'The Quiet');
      await this.wait(5);
      c.titleOff();
      await this.wait(2.5);
      // 5. inside, toward the bunk
      g.audio.setMood('quiet', 6);
      const s5 = this.shot({ space: 'ship', from: V(3.2, 2.2, -3.6), to: V(-0.8, 1.6, -0.2), look: V(-3.2, 0.9, 0.4), lookTo: V(-3.7, 0.8, 0.2), fov: 50, dur: 12, ease: EASE.inOut, interior: true, exterior: false });
      c.fade(0, 3);
      await s5;
      await c.fade(1, 1.2);
      c.cut(); c.end();
      c.letterbox(false);
    });

    // ------------------------------------------------------------- wake
    step('wake', async () => {
      const c = g.cinema, p = g.player;
      c.end();
      g.ui.setHud(false);
      p.mode = 'locked'; p.yaw = Math.PI; p.pitch = 1.25;
      g.camera.position.set(-3.7, 0.9, -0.35); p._applyRot();
      await c.fade(0, 3);
      await this.wait(2);
      await this.teo('Wren, Halvard.');
      await this.wait(2.5);
      await this.teo('Hey. You up?');
      await this.wait(1.2);
      await p.moveTo(V(-3.35, 1.2, 0.15), -Math.PI / 2 + 0.25, 0.05, 2.6);
      await this.teo('Okay. Um. Morning.');
      await p.moveTo(V(-2.4, EYE, 0.25), -Math.PI / 2 + 0.15, 0, 1.4);
      p.setPose(V(-2.4, 0, 0.25), -Math.PI / 2 + 0.15, 0); p.mode = 'walk';
      g.ui.setHud(true);
      p.lock();
      this.hint('WASD move · Shift run · mouse look · E interact · click if the mouse is free');
      await this.teo('So Nine still isn\'t talking. Since Tuesday. I think Tuesday.');
      await this.teo('They want you to go poke it.');
      await this.teo('Core\'s cold, so, start there. I\'ll find you a window.');
      this.obj('Go aft to Engineering and bring the reactor online.');
      g.audio.setMood('calm', 8);
      await this.until(() => p.pos.z > 6.6);
      this.hint(null);
    });

    // ------------------------------------------------------------- reactor startup
    step('reactor', async () => {
      const s = g.sys;
      g.ui.permissions.shore = true;
      this.obj('Close the main breakers: Bus A and Bus B (cabinet on the port wall).');
      await this.until(() => s.buses.A.closed && s.buses.B.closed);
      this.obj('Open the reactor control panel (port wall, behind the cabinet).');
      await this.until(() => g.ui.engOpen);
      this.obj('Switch on COOLANT PUMPS (Bus B), then start PUMP A and PUMP B.');
      await this.until(() => s.pumpA.run && s.pumpB.run);
      this.teo('I see flow. Okay.');
      this.obj('Switch on RADIATOR DRV (Bus B), then deploy the RADIATORS.');
      await this.until(() => s.radiators.deploy > 0.95);
      this.obj('Withdraw the control rods to about 35%.');
      await this.until(() => s.rodCmd >= 30);
      await this.teo('Slowly.');
      await this.teo('Sorry. I know. They make me say it.');
      this.obj('Wait for the generator to come up. Keep the core under 1000 K.');
      await this.until(() => s.genMW > 9);
      g.audio.powerUp();
      this.obj('Power the ship: LIFE SUPPORT, HELM / NAV, SENSORS, COMMS and MAIN DRIVE.');
      await this.until(() => ['life', 'helm', 'sensors', 'comms', 'drive'].every(id => s.loads[id].on && s.loads[id].powered));
      this.obj('Disconnect SHORE LINK. The ship runs on its own power now.');
      await this.until(() => !s.shore);
      await this.teo('And you\'re off our power. Clean.');
      await this.teo('Clamps are yours, whenever.');
      this.obj('Go to the bridge and take the helm.');
      await this.until(() => g.seatId === 'helm');
    });

    // ------------------------------------------------------------- undock
    step('undock', async () => {
      const c = g.cinema, f = g.flight;
      if (g.seatId !== 'helm') { this.obj('Go to the bridge and take the helm.'); await this.until(() => g.seatId === 'helm'); }
      this.obj('Release the docking clamps.');
      this.hint('Press SPACE to release the clamps');
      await this.on('key', k => k === 'Space');
      this.hint(null);
      g.audio.dock();
      g.player.addShake(0.5);
      await this.wait(1.2);
      c.letterbox(true);
      g.ui.setHelm(false); g.ui.setHud(false);
      // back away from the arm, then turn toward the Seam
      const st = g.world.station; st.updateMatrix();
      const away = V(1, 0, 0).applyQuaternion(st.quaternion);
      const p1 = f.pos.clone().addScaledVector(away, 90).add(V(0, -25, 0));
      const q2 = quatLooking(p1, POS.seamAbove);
      const fly1 = f.fly(p1, null, 15, { ease: EASE.inOut });
      const puffs = setInterval(() => { g.ship.puffRCS((Math.random() * 8) | 0); }, 180);
      await this.shot({ space: 'station', from: V(170, 40, -300), to: V(185, 30, -290), lookSpace: 'world', look: () => g.flight.pos, fov: 34, dur: 9, ease: EASE.linear, exterior: true, interior: false });
      this.teo('And you\'re clear.');
      await this.shot({ space: 'ship', from: V(-20, -7, 34), to: V(-17, -5, 28), look: V(0, 2, -6), fov: 46, dur: 6, ease: EASE.linear, exterior: true, interior: false });
      await fly1;
      const fly2 = f.fly(p1.clone().addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(q2), 40), q2, 11, { ease: EASE.inOut, qease: EASE.inOutCubic });
      await this.shot({ space: 'ship', from: V(26, 10, -36), to: V(30, 8, -28), look: V(0, 2, 4), fov: 40, dur: 11, ease: EASE.linear, exterior: true, interior: false });
      await fly2;
      clearInterval(puffs);
      c.end(); c.letterbox(false);
      g.player.mode = 'seat'; g.camera.position.copy(g.player.seat?.eye || V(0, 1.28, -11.5));
      g.ui.setHelm(true); g.ui.setHud(true);
      await this.teo('Um, talk to you on the other side of the ring, I guess.');
    });

    // ------------------------------------------------------------- burn to the Seam
    step('burn', async () => {
      const f = g.flight, s = g.sys;
      f.locked = false;
      f.target = { name: 'The Seam', pos: POS.seamAbove };
      this.obj('Point the ship at THE SEAM and burn.');
      this.hint('G align assist · W/S pitch · A/D yaw · R/F throttle · X cut thrust · E stand up');
      await this.teo('So you\'re going through the Seam, not around. Saves you like six hours.');
      await this.teo('It\'s fine. People do it.');
      await this.until(() => s.throttleAct > 0.05 || f.alignError() < 4);
      await this.teo('You\'ll want the core up a bit for the burn. Like fifty.');
      this.hint('More rods out = more power and more heat. Watch NET power, bottom left. Bus A carries the drive.');
      const d0 = f.range();
      await this.until(() => f.range() < d0 * 0.6 && f.speed > 40);
      this.hint(null);
      // ---- fault: pump A cavitation
      s.pumpA.cavitating = true;
      g.audio.setMood('tension', 3);
      await this.wait(2);
      await this.teo('Hey, your flow just dropped? Like a lot. Is that you?');
      this.obj('Pump A is cavitating. Bleed it at the red valve beside Pump A (Engineering, starboard).');
      this.hint('Or stop Pump A at a console and run on B for now. Pull the rods in if the core runs hot.');
      await this.until(() => !s.pumpA.cavitating);
      this.hint(null);
      g.audio.setMood('calm', 6);
      await this.teo('Okay, flow\'s back. Nice.');
      if (!s.pumpA.on) this.obj('Restart Pump A, then get back to the helm.'); else this.obj('Back to the helm. Continue to the Seam.');
      await this.until(() => f.range() < 1600);
    });

    // ------------------------------------------------------------- the Seam
    step('ring', async () => {
      const f = g.flight, s = g.sys, w = g.world;
      w.setDebris(true);
      f.target = { name: 'Through the Seam', pos: POS.seamBelow };
      g.maxThrottle = 0.06;
      await this.teo('Okay, this is where I lose you for a bit.');
      await this.teo('Deflector up before you go in. It\'s hungry, so turn some stuff off.');
      await this.teo('And go slow. Like walking pace. Ish.');
      this.obj('Raise the DEFLECTOR (Bus B), shedding loads to make room. Then take the ship through the Seam.');
      this.hint('Thrust is limited to 6% near the ring. HAB / GALLEY and SENSORS are the easiest loads to drop.');
      // comms fade as we get close to the ring plane
      this.tick = () => {
        const y = Math.abs(f.pos.y);
        const q = Math.max(0, Math.min(1, (y - 200) / 700));
        g.commsQuality = Math.round(q * 100);
        g.audio.setStatic(s.loads.comms.on && s.loads.comms.powered ? (1 - q) * 0.035 : 0);
        this.garble = (1 - q) * 0.7;
      };
      await this.until(() => f.ringHazard && Math.abs(f.pos.y) < 140);
      this.hint(null);
      await this.wait(7);
      // ---- the big one
      g.audio.setMood('tension', 1.5);
      g.onImpact(1.4, false);
      s.trip('B');
      g.player.addShake(1.2);
      s.throttleCmd = 0; f.vel.multiplyScalar(0.04);
      g.maxThrottle = 0;
      this.obj('BUS B TRIPPED. The deflector is down. Reset the breaker in Engineering. Hurry.');
      let crisis = true;
      const pelt = async () => { while (crisis) { await this.wait(2.5 + Math.random() * 2.5); if (crisis && !(s.loads.deflector.on && s.loads.deflector.powered)) g.onImpact(0.6 + Math.random() * 0.5, false); } };
      pelt().catch(() => {});
      await this.until(() => !s.buses.B.tripped);
      crisis = false;
      if (!s.loads.deflector.on) this.obj('Bus B is back. Switch the DEFLECTOR back on, then return to the helm.');
      else this.obj('Bus B is back. Return to the helm.');
      await this.until(() => g.player.pos.z < -0.5 || g.seatId === 'helm');
      // ---- fire behind you
      g.startFire();
      this.obj('Fire in the corridor junction. Grab the extinguisher in the commons and put it out.');
      await this.until(() => !g.fire.on);
      g.audio.setMood('calm', 8);
      g.maxThrottle = 0.06;
      this.obj('Fire\'s out. Back to the helm. Get through the ring.');
      await this.until(() => f.pos.y < -380);
      this.tick = null;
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
      await this.shot({ space: 'ship', from: V(-34, -16, 44), to: V(-26, -12, 32), look: V(0, 6, -12), lookTo: V(0, 22, -60), fov: 58, dur: 12, ease: EASE.linear, exterior: true, interior: false });
      const below = POS.seamBelow.clone();
      await this.shot({ space: 'world', from: below.clone().add(V(2600, -1500, 3200)), to: below.clone().add(V(2200, -1350, 2700)), look: V(0, -600, 0), fov: 50, dur: 14, ease: EASE.linear, exterior: true, interior: false });
      await this.shot({ space: 'ship', from: V(0.4, 1.35, -10.6), to: V(0.2, 1.3, -11.2), look: V(0.2, 4, -12.2), lookTo: V(0, 3.2, -16), fov: 70, dur: 10, ease: EASE.inOut, interior: true, exterior: false });
      await fly;
      c.end(); c.letterbox(false);
      g.flight.vel.set(0, 0, 0);
      if (g.seatId === 'helm') { g.player.mode = 'seat'; g.ui.setHelm(true); } else { g.player.mode = 'walk'; }
      g.ui.setHud(true);
      g.audio.setStatic(0.02);
      this.garble = 0.35;
      await this.teo('—en? Wren—');
      this.garble = 0.06;
      g.audio.setStatic(0.008);
      await this.teo('Okay. There you are.');
      this.garble = 0; g.audio.setStatic(0);
      g.commsQuality = 100;
      await this.teo('You good? Your telemetry looks... yeah. Mostly good.');
      if (g.sys.hull < 0.85) await this.teo('Hull\'s a bit, um. Yeah. We\'ll look at it when you\'re back.');
    });

    // ------------------------------------------------------------- the long burn to Ys
    step('cruise', async () => {
      const f = g.flight, s = g.sys;
      f.locked = false;
      f.target = { name: 'Ys', pos: POS.ys, radius: YS_R };
      g.audio.setMood('calm', 6);
      this.obj('Set course for Ys and burn.');
      if (g.seatId !== 'helm') this.hint('Take the helm on the bridge');
      await this.teo('Nine\'s in high orbit on the far side. You\'ll see it.');
      await this.teo('It\'s probably a board. It\'s always a board.');
      const d0 = f.range();
      await this.until(() => s.throttleAct > 0.15);
      this.hint('Long burn. You can leave the helm. The Wren holds her heading.');
      await this.until(() => f.range() < d0 * 0.75);
      this.hint(null);
      await this.teo('Hey, so, actually...');
      await this.teo('Nine just sent something. One packet.');
      await this.teo('It\'s not our format. It\'s just, like, garbage. Probably the board.');
      g.screens.logComm('RELAY 9', 'PKT 0001 · 4.2 kB · format not recognised');
      g.commsLog.push({ who: 'Relay 9', text: 'PKT 0001 · 4.2 kB · format not recognised · forwarded by Halvard' });
      await this.until(() => f.range() < d0 * 0.5);
      // ---- fault: radiator wing jams half shut
      s.radiators.jammed = true; s.radiators.deploy = 0.3;
      g.audio.clunk(V(5, 2, 12), 1.3);
      g.player.addShake(0.4);
      g.audio.setMood('tension', 3);
      await this.wait(3);
      this.obj('A radiator wing jammed half shut. Crank it out by hand (Engineering, aft wall). Pull the rods in until it\'s fixed.');
      await this.teo('You\'re running warm, is that—');
      await this.teo('Oh, wing two. Yeah, I see it.');
      await this.until(() => !s.radiators.jammed);
      g.audio.setMood('calm', 8);
      await this.teo('Better.');
      this.obj('Continue to Ys.');
      await this.until(() => f.range() < 7000);
      await this.teo('Okay, slow down, you\'re coming in pretty hot.');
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
      await this.teo('Okay, I\'ve got you and Nine on the same... hang on.');
      await this.shot({ space: 'world', from: POS.buoy.clone().addScaledVector(dishDir, -40).add(V(4, 6, 0)), to: POS.buoy.clone().addScaledVector(dishDir, -30).add(V(2, 4, 0)), look: POS.buoy.clone().addScaledVector(dishDir, 600), fov: 46, dur: 8, ease: EASE.linear, exterior: true, interior: false });
      c.end(); c.letterbox(false);
      g.player.mode = g.seatId === 'helm' ? 'seat' : 'walk'; if (g.seatId === 'helm') g.ui.setHelm(true);
      g.ui.setHud(true);
      await this.teo('Which way\'s the dish pointing?');
      await this.teo('That\'s... it\'s supposed to point at us.');
      await this.teo('It\'s pointed at, like, the dark side. At nothing.');
      await this.teo('Can you go look? Where it\'s pointing. Just look.');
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
      await this.shot({ space: 'ship', from: V(0, 1.3, -11.2), to: V(0, 1.32, -12.0), look: V(0, 1.6, -20), lookTo: V(0, 1.7, -22), fov: 62, dur: 9, ease: EASE.inOut, interior: true, exterior: false });
      this.garble = 0.5;
      this.teo('Wren, you\'re breaking up, what are you—', { gap: 0 });
      g.audio.boom(1.3);
      g.audio.setMood('reveal', 1);
      g.audio.swell([45, 52, 57, 60, 64], 18);
      w.wakeStructure();
      await this.shot({ space: 'ship', from: V(10, 7, 44), to: V(7, 5.5, 32), look: V(0, 2, -60), lookTo: V(0, 2, -90), fov: 50, dur: 16, ease: EASE.linear, exterior: true, interior: false });
      const sq = w.structure.quaternion;
      const n = V(0, 1, 0).applyQuaternion(sq);
      const side = V(1, 0, 0).applyQuaternion(sq);
      const wide = POS.ys.clone().addScaledVector(n, 3600).addScaledVector(side, 5200);
      await this.shot({ space: 'world', from: wide, to: wide.clone().lerp(POS.ys, 0.12), look: POS.ys, fov: 48, dur: 18, ease: EASE.linear, exterior: true, interior: false });
      this.garble = 0.85;
      g.audio.setStatic(0.05);
      this.teo('—ren— ...is that— ...', { gap: 0 });
      await this.shot({ space: 'ship', from: V(-2.6, 1.6, -9.6), to: V(-3.2, 1.65, -8.9), look: V(-4.1, 1.7, -8.5), fov: 46, dur: 8, ease: EASE.inOut, interior: true, exterior: false });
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
      g.player.setPose(V(0, 0, -10.2), 0, 0.12); g.player.mode = 'walk'; g.camera.position.set(0, EYE, -10.2);
      g.ui.setHud(true);
      await c.fade(0, 3);
      this.obj('End of Chapter One. Thank you for playing. The ship is yours. Fly around if you like.');
      g.flight.locked = false;
      f.target = { name: 'Ys', pos: POS.ys, radius: YS_R };
      g.audio.setMood('awe', 10);
      g.player.lock();
    });

    return S;
  }
}
