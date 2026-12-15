// Reactor, coolant, thermal and electrical model for the Wren.
// Units are loosely real: MW thermal / MW electric, Kelvin, seconds.

export const LOAD_DEFS = [
  // id, label, bus, MW, critical
  ['life',      'LIFE SUPPORT', 'A', 1.8, true],
  ['helm',      'HELM / NAV',   'A', 1.4, true],
  ['sensors',   'SENSORS',      'A', 2.2, false],
  ['drive',     'MAIN DRIVE',   'A', 0,   false],   // variable
  ['deflector', 'DEFLECTOR',    'B', 14,  false],
  ['comms',     'COMMS',        'B', 1.6, false],
  ['hab',       'HAB / GALLEY', 'B', 2.4, false],
  ['radiators', 'RADIATOR DRV', 'B', 1.2, true],
  ['pumps',     'COOLANT PUMPS','B', 0,   true],    // variable (1.6 each)
];

export class ShipSystems {
  constructor() { this.reset(); this.listeners = []; this.t = 0; this.trend = []; this._trendT = 0; }

  reset() {
    this.rodCmd = 0; this.rodAct = 0;
    this.reactorMW = 0;          // thermal
    this.coreK = 300;            // core temperature
    this.loopK = 290;            // coolant loop temperature
    this.pumpA = { on: false, run: false, health: 1, cavitating: false };
    this.pumpB = { on: false, run: false, health: 1, cavitating: false };
    this.radiators = { cmd: false, deploy: 0, jammed: false, health: 1 };
    this.buses = { A: { closed: false, tripped: false, load: 0, rating: 34, over: 0 }, B: { closed: false, tripped: false, load: 0, rating: 26, over: 0 } };
    this.loads = {};
    for (const [id, label, bus, mw, crit] of LOAD_DEFS) this.loads[id] = { id, label, bus, mw, crit, on: crit && id !== 'pumps' ? false : false, powered: false, draw: 0 };
    this.shore = true;           // docked: station power
    this.battery = 0.86;         // 0..1
    this.batteryMWh = 6;         // capacity
    this.genMW = 0;
    this.demand = 0; this.supply = 0;
    this.throttleCmd = 0; this.throttleAct = 0;
    this.hull = 1;
    this.scrammed = false; this.meltdown = false;
    this.brownout = false;
    this.faults = new Set();
    this.lockScram = false;
    this.fireActive = false;
  }

  on(fn) { this.listeners.push(fn); }
  emit(type, data) { for (const l of this.listeners) l(type, data); }

  snapshot() {
    return JSON.parse(JSON.stringify({
      rodCmd: this.rodCmd, rodAct: this.rodAct, reactorMW: this.reactorMW, coreK: this.coreK, loopK: this.loopK,
      pumpA: this.pumpA, pumpB: this.pumpB, radiators: this.radiators, buses: this.buses, loads: this.loads,
      shore: this.shore, battery: this.battery, throttleCmd: 0, hull: this.hull, scrammed: this.scrammed,
    }));
  }
  restore(s) {
    Object.assign(this, JSON.parse(JSON.stringify(s)));
    this.meltdown = false; this.faults = new Set(); this.fireActive = false; this.throttleAct = 0;
    this.pumpA.cavitating = false; this.radiators.jammed = false;
  }

  setLoad(id, on) {
    const L = this.loads[id]; if (!L) return;
    L.on = on; this.emit('load', { id, on });
  }
  toggle(id) {
    // a pump or the radiator wings bring their own drive load on with them: one button, one job
    if (id === 'pumpA' || id === 'pumpB') { this[id].on = !this[id].on; if (this[id].on && !this.loads.pumps.on) this.setLoad('pumps', true); this.emit('pump', { id, on: this[id].on }); return; }
    if (id === 'radiators') { this.radiators.cmd = !this.radiators.cmd; if (this.radiators.cmd && !this.loads.radiators.on) this.setLoad('radiators', true); this.emit('radiators', { cmd: this.radiators.cmd }); return; }
    if (id === 'shore') { this.shore = !this.shore; this.emit('shore', { on: this.shore }); return; }
    this.setLoad(id, !this.loads[id].on);
  }
  closeBus(b) {
    const bus = this.buses[b];
    if (bus.tripped) return false;
    bus.closed = true; this.emit('bus', { b, closed: true }); return true;
  }
  openBus(b) { this.buses[b].closed = false; this.emit('bus', { b, closed: false }); }
  resetBreaker(b) { const bus = this.buses[b]; bus.tripped = false; bus.closed = true; bus.over = 0; this.faults.delete('trip' + b); this.emit('reset', { b }); }
  trip(b) { const bus = this.buses[b]; if (bus.tripped) return; bus.tripped = true; bus.closed = false; this.faults.add('trip' + b); this.emit('trip', { b }); }
  scram() {
    if (this.scrammed) return;
    this.scrammed = true; this.rodCmd = 0; this.emit('scram', {});
  }
  clearScram() { this.scrammed = false; this.emit('scramclear', {}); }

  // ---------------------------------------------------------------- step
  step(dt) {
    this.t += dt;
    const L = this.loads;

    // --- control rods move at a fixed rate
    if (this.scrammed) this.rodAct = Math.max(0, this.rodAct - 60 * dt);
    else { const d = this.rodCmd - this.rodAct; this.rodAct += Math.sign(d) * Math.min(Math.abs(d), 6 * dt); }

    // --- pumps need bus B power and the pump load switched in
    const pumpPower = L.pumps.powered;
    for (const p of [this.pumpA, this.pumpB]) p.run = p.on && pumpPower && p.health > 0.05;
    const flowA = this.pumpA.run ? this.pumpA.health * (this.pumpA.cavitating ? 0.35 : 1) : 0;
    const flowB = this.pumpB.run ? this.pumpB.health : 0;
    const flow = flowA + flowB; // 0..2
    this.flow = flow;

    // --- reactor kinetics: power chases a target set by rods, damped by temperature feedback
    const tempFeedback = Math.max(0.55, 1 - Math.max(0, this.coreK - 900) / 900);
    const target = Math.pow(this.rodAct / 100, 1.3) * 140 * tempFeedback;
    this.reactorMW += (target - this.reactorMW) * Math.min(1, dt / 3.5);
    if (this.reactorMW < 0.01) this.reactorMW = 0;

    // --- thermal: core heats from fission, coolant carries heat to the loop, radiators dump it
    const coreCap = 1.1, loopCap = 2.5; // MJ/K-ish
    const toLoop = flow * 0.085 * Math.max(0, this.coreK - this.loopK);
    const passive = 0.006 * (this.coreK - this.loopK);
    this.coreK += (this.reactorMW - toLoop - passive) * dt / coreCap;
    // radiators
    const rad = this.radiators;
    const radPowered = L.radiators.powered;
    if (!rad.jammed && radPowered) rad.deploy += (rad.cmd ? 1 : -1) * dt / 6;
    rad.deploy = Math.max(0, Math.min(1, rad.deploy));
    const radEff = 0.012 + rad.deploy * rad.health * 0.105;
    const dump = radEff * Math.max(0, this.loopK - 160);
    const genTake = this.genMW * 1.6; // turbine extracts work from the loop
    this.loopK += (toLoop + passive - dump - genTake * 0.0) * dt / loopCap;
    this.coreK = Math.max(this.loopK - 5, this.coreK);
    this.loopK = Math.max(260, this.loopK);

    // --- generator: needs a hot loop and flow
    const genAvail = this.loopK > 360 && flow > 0.2 ? Math.min(this.reactorMW * 0.42, (this.loopK - 360) * 0.22) : 0;
    this.genMW += (genAvail - this.genMW) * Math.min(1, dt / 2);

    // --- electrical demand
    const thr = this.throttleAct;
    L.drive.mw = L.drive.on ? 1 + thr * 30 : 0;
    L.pumps.mw = (this.pumpA.on ? 1.6 : 0) + (this.pumpB.on ? 1.6 : 0);
    let demand = 0;
    const busLoad = { A: 0, B: 0 };
    for (const id in L) {
      const l = L[id];
      const bus = this.buses[l.bus];
      const live = bus.closed && !bus.tripped;
      l.draw = l.on && live ? l.mw : 0;
      busLoad[l.bus] += l.draw;
      demand += l.draw;
    }
    this.buses.A.load = busLoad.A; this.buses.B.load = busLoad.B;
    const shoreMW = this.shore ? 12 : 0;
    this.supply = this.genMW + shoreMW;
    this.demand = demand;
    // battery covers the gap
    let net = this.supply - demand;
    const maxBatt = 18; // MW discharge limit
    let deficit = 0;
    if (net < 0) {
      const draw = Math.min(-net, maxBatt);
      if (this.battery > 0.001) { this.battery -= draw * dt / 3600 / this.batteryMWh * 20; /* accelerated for play */ deficit = -net - draw; }
      else deficit = -net;
    } else this.battery += Math.min(net, 4) * dt / 3600 / this.batteryMWh * 40;
    this.battery = Math.max(0, Math.min(1, this.battery));
    this.net = net;

    // brownout: shed loads by priority when deficit persists
    const wasBrown = this.brownout;
    this.brownout = deficit > 0.05;
    const order = ['hab', 'sensors', 'comms', 'deflector', 'drive', 'radiators', 'helm', 'pumps', 'life'];
    let short = deficit;
    for (const id in L) L[id].powered = L[id].draw > 0;
    for (const id of order) {
      if (short <= 0) break;
      const l = L[id];
      if (l.draw > 0) { l.powered = false; short -= l.draw; }
    }
    if (this.brownout && !wasBrown) this.emit('brownout', {});

    // --- breaker protection: sustained overload trips the bus
    for (const b of ['A', 'B']) {
      const bus = this.buses[b];
      if (bus.load > bus.rating) bus.over += dt; else bus.over = Math.max(0, bus.over - dt * 0.5);
      if (bus.over > 4) this.trip(b);
    }

    // --- drive throttle follows command only with drive power
    const drivePow = L.drive.powered && L.drive.on;
    const tcmd = drivePow ? this.throttleCmd : 0;
    this.throttleAct += (tcmd - this.throttleAct) * Math.min(1, dt / 1.5);

    // --- protection & failure
    if (!this.scrammed && this.coreK > 1180 && !this.lockScram) { this.scram(); this.emit('autoscram', {}); }
    if (this.coreK > 1420 && !this.meltdown) { this.meltdown = true; this.emit('meltdown', {}); }

    // --- warnings
    this.warn = {
      coreHot: this.coreK > 1000, coreCrit: this.coreK > 1120,
      loopHot: this.loopK > 760, lowFlow: this.reactorMW > 5 && flow < 0.6,
      battLow: this.battery < 0.2, brown: this.brownout,
      tripA: this.buses.A.tripped, tripB: this.buses.B.tripped,
      cav: this.pumpA.cavitating && this.pumpA.run, radJam: this.radiators.jammed,
      hull: this.hull < 0.5, fire: this.fireActive, scram: this.scrammed,
      overA: this.buses.A.over > 0.5, overB: this.buses.B.over > 0.5,
    };

    // trends
    this._trendT += dt;
    if (this._trendT > 0.5) {
      this._trendT = 0;
      this.trend.push([this.coreK, this.loopK, this.reactorMW, this.genMW, this.demand]);
      if (this.trend.length > 180) this.trend.shift();
    }
  }

  // the flying game: no reactor to babysit. Once online, every system is up and the drive follows the throttle.
  auto(dt, online) {
    this.t += dt;
    for (const id in this.loads) { const l = this.loads[id]; l.on = online; l.powered = online; l.draw = online ? l.mw : 0; }
    for (const b of ['A', 'B']) { const bus = this.buses[b]; bus.closed = online; bus.tripped = false; bus.over = 0; }
    this.pumpA.on = this.pumpA.run = this.pumpB.on = this.pumpB.run = online;
    this.radiators.cmd = online; this.radiators.jammed = false; this.radiators.deploy += ((online ? 1 : 0) - this.radiators.deploy) * Math.min(1, dt / 4);
    this.shore = !online; this.scrammed = false; this.brownout = false;
    this.rodAct = this.rodCmd = online ? 48 : 0;
    this.reactorMW += ((online ? 50 + this.throttleAct * 40 : 0) - this.reactorMW) * Math.min(1, dt / 3);
    this.coreK += ((online ? 900 : 300) - this.coreK) * Math.min(1, dt / 5);
    this.loopK += ((online ? 580 : 290) - this.loopK) * Math.min(1, dt / 5);
    this.genMW = this.reactorMW * 0.42; this.battery = 1; this.hull = 1; this.net = 4;
    this.loads.drive.mw = online ? 1 + this.throttleAct * 30 : 0;
    this.flow = online ? 2 : 0;
    this.throttleAct += ((online ? this.throttleCmd : 0) - this.throttleAct) * Math.min(1, dt / 1.5);
    this.warn = {};
  }

  get alarmLevel() {
    const w = this.warn || {};
    if (w.coreCrit || w.hull || w.fire || w.tripB || w.tripA || this.meltdown) return 2;
    if (w.coreHot || w.loopHot || w.lowFlow || w.battLow || w.brown || w.cav || w.radJam || w.scram || w.overA || w.overB) return 1;
    return 0;
  }
}
