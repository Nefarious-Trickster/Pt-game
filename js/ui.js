import * as THREE from 'three';
import { LOAD_DEFS } from './systems.js';

const $ = s => document.querySelector(s);
const fmt = (v, d = 0) => (v == null || isNaN(v)) ? '—' : v.toFixed(d);
const fmtDist = d => d > 9999 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m';
const fmtT = s => { if (!isFinite(s) || s > 35999) return '—'; s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

export class UI {
  constructor(sys, audio) {
    this.sys = sys; this.audio = audio;
    this.engOpen = false; this.readerOpen = false;
    this.hud = $('#hud'); this.helm = $('#helm');
    this.prompt = $('#prompt'); this.promptLabel = $('#prompt .label'); this.holdCircle = $('#prompt .hold circle');
    this.cross = $('#crosshair');
    this._buildBuses();
    this._wire();
    this.alertEls = {};
    this.engT = 0;
    this.permissions = { rods: true, scram: true, shore: true }; // story can restrict
    this.onAction = null;
  }

  // ------------------------------------------------------------------ engineering console
  _buildBuses() {
    const wrap = $('#buses'); wrap.innerHTML = '';
    for (const b of ['A', 'B']) {
      const el = document.createElement('div'); el.className = 'bus';
      el.innerHTML = `<div class="bus-head"><span class="bl" id="bl-${b}">BUS ${b}</span><span id="bload-${b}">0.0 / ${this.sys.buses[b].rating} MW</span></div><div class="bus-meter"><i id="bm-${b}"></i></div><div class="loads" id="loads-${b}"></div>`;
      wrap.appendChild(el);
      const lw = el.querySelector('.loads');
      for (const [id, label, bus, , crit] of LOAD_DEFS) {
        if (bus !== b) continue;
        const btn = document.createElement('button'); btn.className = 'load' + (crit ? ' crit' : ''); btn.dataset.load = id;
        btn.innerHTML = `${label}<b id="ld-${id}">—</b>`;
        btn.addEventListener('click', () => {
          this.sys.toggle(id); this.audio.click(); this.onAction && this.onAction('load', id);
        });
        lw.appendChild(btn);
      }
    }
  }
  _wire() {
    const rod = $('#rod');
    rod.addEventListener('input', () => {
      if (!this.permissions.rods || this.sys.scrammed) { rod.value = this.sys.rodCmd; this.audio.deny(); return; }
      this.sys.rodCmd = +rod.value; this.onAction && this.onAction('rods', +rod.value);
    });
    document.querySelectorAll('#eng .tog').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.sys;
      if (id === 'shore' && !this.permissions.shore) { this.audio.deny(); return; }
      this.sys.toggle(id); this.audio.click(); this.onAction && this.onAction('toggle', id);
    }));
    $('#scram').addEventListener('click', () => {
      if (this.sys.scrammed) { this.sys.clearScram(); this.audio.confirm(); this.onAction && this.onAction('scramclear'); return; }
      if (!this.permissions.scram) { this.audio.deny(); return; }
      this.sys.scram(); this.audio.clunk(null, 1.2); this.onAction && this.onAction('scram');
    });
    $('#eng-close').addEventListener('click', () => this.onClose && this.onClose());
    $('#r-close').addEventListener('click', () => this.onClose && this.onClose());
  }
  openEng() { this.engOpen = true; $('#eng').classList.add('on'); $('#rod').value = this.sys.rodCmd; this.updateEng(true); }
  closeEng() { this.engOpen = false; $('#eng').classList.remove('on'); }
  openReader(title, html) { this.readerOpen = true; $('#r-title').textContent = title; $('#r-body').innerHTML = html; $('#reader').classList.add('on'); }
  closeReader() { this.readerOpen = false; $('#reader').classList.remove('on'); }

  updateEng(force) {
    if (!this.engOpen) return;
    const s = this.sys;
    $('#rod-cmd').textContent = s.scrammed ? 'SCRAM' : Math.round(s.rodCmd) + '%';
    $('#rod-act').textContent = 'actual ' + Math.round(s.rodAct) + '%';
    if (s.scrammed) $('#rod').value = 0;
    $('#scram').textContent = s.scrammed ? 'RESET SCRAM' : 'SCRAM';
    document.querySelectorAll('#eng .tog').forEach(b => {
      const id = b.dataset.sys;
      let on = false, fault = false;
      if (id === 'pumpA' || id === 'pumpB') { on = s[id].on; fault = s[id].on && !s[id].run || s[id].cavitating; }
      if (id === 'radiators') { on = s.radiators.cmd; fault = s.radiators.jammed; }
      if (id === 'shore') on = s.shore;
      b.classList.toggle('on', on); b.classList.toggle('fault', fault);
      if (id === 'radiators') {
        const r = s.radiators, pct = Math.round(r.deploy * 100), pow = s.loads.radiators.on && s.loads.radiators.powered;
        b.textContent = r.jammed ? 'RADIATORS JAMMED ' + pct + '%'
          : r.cmd && !pow ? 'RADIATORS · NO POWER'
          : r.cmd ? (pct >= 100 ? 'RADIATORS DEPLOYED' : 'DEPLOYING ' + pct + '%')
          : pct > 0 ? 'RETRACTING ' + pct + '%' : 'DEPLOY RADIATORS';
        b.classList.toggle('fault', fault || (r.cmd && !pow));
      }
      if ((id === 'pumpA' || id === 'pumpB') && s[id].on && !s[id].run && !(s.loads.pumps.on && s.loads.pumps.powered)) b.textContent = (id === 'pumpA' ? 'PUMP A' : 'PUMP B') + ' · NO POWER';
      else if (id === 'pumpA' || id === 'pumpB') b.textContent = id === 'pumpA' ? 'PUMP A' : 'PUMP B';
    });
    for (const b of ['A', 'B']) {
      const bus = s.buses[b];
      const bl = $('#bl-' + b); bl.textContent = 'BUS ' + b + (bus.tripped ? ' · TRIPPED' : bus.closed ? '' : ' · OPEN'); bl.classList.toggle('tripped', bus.tripped);
      $('#bload-' + b).textContent = bus.load.toFixed(1) + ' / ' + bus.rating + ' MW';
      const m = $('#bm-' + b); const f = bus.load / bus.rating;
      m.style.width = Math.min(100, f * 100) + '%'; m.className = f > 1 ? 'over' : f > 0.85 ? 'hot' : '';
    }
    for (const id in s.loads) {
      const l = s.loads[id], btn = document.querySelector(`[data-load="${id}"]`);
      btn.classList.toggle('on', l.on && l.powered);
      btn.classList.toggle('dead', l.on && !l.powered);
      $('#ld-' + id).textContent = l.on ? (l.powered ? l.mw.toFixed(1) + ' MW' : 'NO POWER') : 'off';
    }
    $('#e-gen').textContent = s.genMW.toFixed(1) + ' MWe';
    $('#e-shore').textContent = s.shore ? '12.0 MW · linked' : 'disconnected';
    $('#e-dem').textContent = s.demand.toFixed(1) + ' MW';
    $('#e-bat').textContent = Math.round(s.battery * 100) + '%' + (s.net < -0.05 ? '  ▼' : s.net > 0.05 && s.battery < 1 ? '  ▲' : '');
    $('#eng-clock').textContent = new Date().toTimeString().slice(0, 8);
    this._annunciator();
    this._mimic($('#eng-mimic'));
    this._trend($('#eng-trend'));
  }
  _annunciator() {
    const w = this.sys.warn || {}, el = $('#annunc');
    const items = [
      ['CORE TEMP', w.coreCrit ? 'red' : w.coreHot ? 'amber' : ''], ['LOOP TEMP', w.loopHot ? 'amber' : ''], ['LOW FLOW', w.lowFlow ? 'red' : ''],
      ['PUMP A CAV', w.cav ? 'amber' : ''], ['RAD JAM', w.radJam ? 'amber' : ''], ['SCRAM', w.scram ? 'red' : ''],
      ['BUS A TRIP', w.tripA ? 'red' : w.overA ? 'amber' : ''], ['BUS B TRIP', w.tripB ? 'red' : w.overB ? 'amber' : ''], ['BROWNOUT', w.brown ? 'red' : ''],
      ['BATT LOW', w.battLow ? 'amber' : ''], ['HULL', w.hull ? 'red' : ''], ['FIRE', w.fire ? 'red' : ''],
    ];
    if (!el.children.length) items.forEach(([n]) => { const d = document.createElement('div'); d.className = 'ann'; d.textContent = n; el.appendChild(d); });
    items.forEach(([, c], i) => el.children[i].className = 'ann ' + c);
  }
  _mimic(cv) { drawMimic(cv.getContext('2d'), cv.width, cv.height, this.sys, true); }
  _trend(cv) { drawTrend(cv.getContext('2d'), cv.width, cv.height, this.sys); }

  // ------------------------------------------------------------------ HUD
  setHud(on) { this.hud.classList.toggle('on', on); }
  setHelm(on) { this.helm.classList.toggle('on', on); }
  setPrompt(label, holdFrac = -1) {
    if (!label) { this.prompt.classList.remove('on'); this.cross.classList.remove('active'); return; }
    this.promptLabel.textContent = label;
    this.prompt.classList.add('on'); this.cross.classList.add('active');
    this.prompt.classList.toggle('holding', holdFrac >= 0);
    if (holdFrac >= 0) this.holdCircle.style.strokeDashoffset = 94.2 * (1 - holdFrac);
  }
  objective(text) {
    const o = $('#objective'), m = $('#mission');
    clearTimeout(this._missionT);
    if (!text) { o.classList.remove('on'); m.classList.remove('on'); return; }
    $('#objective .obj-text').textContent = text;
    o.classList.add('on'); o.classList.remove('flash'); void o.offsetWidth; o.classList.add('flash');
    // big popup over everything, then it settles into the corner
    $('#mission .m-text').textContent = text;
    m.classList.add('on');
    this._missionT = setTimeout(() => m.classList.remove('on'), 4200 + text.length * 25);
    this.audio.confirm ? this.audio.confirm() : this.audio.blip(1500, 0.03);
  }
  hint(text) { const h = $('#hint'); if (!text) { h.classList.remove('on'); return; } h.textContent = text; h.classList.add('on'); }

  updateAlerts() {
    const s = this.sys, w = s.warn || {};
    const list = {
      coreCrit: ['CORE OVERTEMP', 1], coreHot: ['CORE TEMP HIGH', 0], loopHot: ['COOLANT LOOP HOT', 0], lowFlow: ['LOW COOLANT FLOW', 1],
      cav: ['PUMP A CAVITATION', 0], radJam: ['RADIATOR WING JAMMED', 0], scram: ['REACTOR SCRAM', 1], tripA: ['BUS A TRIPPED', 1], tripB: ['BUS B TRIPPED', 1],
      brown: ['BROWNOUT · LOAD SHED', 1], battLow: ['BATTERY LOW', 0], hull: ['HULL INTEGRITY', 1], fire: ['FIRE · CORRIDOR', 1], overA: ['BUS A OVERLOAD', 0], overB: ['BUS B OVERLOAD', 0],
    };
    const wrap = $('#alerts');
    for (const k in list) {
      const active = !!w[k] && !(k === 'coreHot' && w.coreCrit);
      if (active && !this.alertEls[k]) { const d = document.createElement('div'); d.className = 'alert' + (list[k][1] ? ' crit' : ''); d.textContent = list[k][0]; wrap.appendChild(d); this.alertEls[k] = d; }
      if (!active && this.alertEls[k]) { this.alertEls[k].remove(); delete this.alertEls[k]; }
    }
    const set = (id, v, cls) => { const el = $(id); el.querySelector('b').textContent = v; el.className = 'sb ' + (cls || ''); };
    set('#sb-core', Math.round(s.coreK) + ' K', w.coreCrit ? 'crit' : w.coreHot ? 'warn' : '');
    set('#sb-power', (s.net >= 0 ? '+' : '') + s.net.toFixed(1) + ' MW', s.net < -0.2 ? 'warn' : '');
    set('#sb-batt', Math.round(s.battery * 100) + '%', s.battery < 0.2 ? 'crit' : s.battery < 0.4 ? 'warn' : '');
    set('#sb-hull', Math.round(s.hull * 100) + '%', s.hull < 0.5 ? 'crit' : s.hull < 0.8 ? 'warn' : '');
  }

  updateHelm(flight, camera, sys) {
    const tgt = flight.target;
    const err = flight.alignError();
    const set = (id, v, cls = '') => { const e = $(id); e.textContent = v; e.className = cls; };
    set('#h-vel', Math.round(flight.speed) + ' m/s');
    set('#h-tgt', tgt ? tgt.name : '—');
    const rng = flight.range();
    set('#h-rng', tgt ? fmtDist(rng) : '—');
    const closing = tgt ? flight.vel.dot(tgt.pos.clone().sub(flight.pos).normalize()) : 0;
    set('#h-eta', tgt && closing > 1 ? fmtT(rng / closing) : '—');
    set('#h-err', err == null ? '—' : err.toFixed(1) + '°', err != null && err < 3 ? 'ok' : err != null && err > 30 ? 'warn' : '');
    set('#h-assist', flight.assist ? 'ALIGN' : 'OFF', flight.assist ? 'ok' : '');
    set('#h-thr', Math.round(sys.throttleAct * 100) + '%');
    const dp = sys.loads.drive;
    set('#h-dpw', dp.on ? (dp.powered ? dp.mw.toFixed(1) + ' MW' : 'NO POWER') : 'OFF', dp.on && !dp.powered ? 'crit' : '');
    const df = sys.loads.deflector;
    set('#h-dfl', df.on ? (df.powered ? 'UP' : 'NO POWER') : 'OFF', df.on && df.powered ? 'ok' : (flight.ringHazard ? 'crit' : ''));
    $('#throttle .fill').style.width = (sys.throttleAct * 100) + '%';
    $('#throttle .cmd').style.left = (sys.throttleCmd * 100) + '%';
    // target marker
    const tm = $('#helm-target');
    if (tgt) {
      const p = this._project(tgt.pos, flight, camera);
      tm.style.display = 'block';
      tm.style.left = p.x + 'px'; tm.style.top = p.y + 'px';
      tm.classList.toggle('edge', p.edge);
      tm.querySelector('.lbl').textContent = tgt.name.toUpperCase() + '  ' + fmtDist(rng);
    } else tm.style.display = 'none';
    const vm = $('#helm-vel');
    if (flight.speed > 5) {
      const p = this._project(flight.pos.clone().add(flight.vel.clone().setLength(100000)), flight, camera);
      vm.style.display = p.edge ? 'none' : 'block'; vm.style.left = p.x + 'px'; vm.style.top = p.y + 'px';
    } else vm.style.display = 'none';
  }
  _project(worldPos, flight, camera) {
    const inv = flight.quat.clone().invert();
    const dir = worldPos.clone().sub(flight.pos).applyQuaternion(inv).normalize();
    const camPos = camera.getWorldPosition(new THREE.Vector3());
    const p = camPos.add(dir.multiplyScalar(1000)).project(camera);
    const camDir = new THREE.Vector3(); camera.getWorldDirection(camDir);
    const behind = dir.dot(camDir) < 0;
    let x = p.x, y = p.y;
    if (behind) { x = -x; y = -y; }
    let edge = behind || Math.abs(x) > 0.92 || Math.abs(y) > 0.88;
    if (edge) { const m = Math.max(Math.abs(x) / 0.92, Math.abs(y) / 0.88); x /= m; y /= m; }
    return { x: (x * 0.5 + 0.5) * innerWidth, y: (-y * 0.5 + 0.5) * innerHeight, edge };
  }
}

// ======================================================================== drawing for 2D panels & in-world screens
const C = { bg: '#04110f', grid: 'rgba(127,227,216,0.08)', teal: '#7fe3d8', teal2: '#2fb8aa', amber: '#ffb35c', red: '#ff5a4f', ink: '#d9e6ea', dim: '#5f7a7f' };

export function drawMimic(g, W, H, s, transparent) {
  g.clearRect(0, 0, W, H);
  if (!transparent) { g.fillStyle = C.bg; g.fillRect(0, 0, W, H); }
  g.lineWidth = 2; g.font = '500 12px "IBM Plex Mono", monospace';
  const flow = s.flow || 0, t = performance.now() / 1000;
  const hotCol = k => k > 1120 ? C.red : k > 1000 ? C.amber : C.teal;
  // core
  const cx = 90, cy = H / 2;
  g.strokeStyle = hotCol(s.coreK); g.beginPath(); g.roundRect(cx - 40, cy - 80, 80, 160, 10); g.stroke();
  const pw = Math.min(1, s.reactorMW / 140);
  const grd = g.createLinearGradient(0, cy + 78, 0, cy - 78); grd.addColorStop(0, 'rgba(80,160,255,0.55)'); grd.addColorStop(1, 'rgba(80,160,255,0.05)');
  g.fillStyle = grd; g.fillRect(cx - 36, cy + 76 - 152 * pw, 72, 152 * pw);
  // rods
  g.fillStyle = 'rgba(200,210,215,0.7)';
  for (let i = 0; i < 4; i++) g.fillRect(cx - 28 + i * 18, cy - 76, 6, 140 * (1 - s.rodAct / 100));
  g.fillStyle = C.ink; g.fillText('CORE', cx - 18, cy - 90);
  g.fillStyle = hotCol(s.coreK); g.fillText(Math.round(s.coreK) + ' K', cx - 28, cy + 100);
  g.fillStyle = C.dim; g.fillText(s.reactorMW.toFixed(1) + ' MWt', cx - 34, cy + 116);
  // loop pipes
  const pipe = (pts, active, col) => {
    g.strokeStyle = active ? col : 'rgba(127,227,216,0.18)'; g.lineWidth = 3; g.beginPath(); g.moveTo(...pts[0]); for (const p of pts.slice(1)) g.lineTo(...p); g.stroke();
    if (active) { g.setLineDash([6, 10]); g.lineDashOffset = -t * 40 * Math.max(0.3, flow); g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 1.5; g.stroke(); g.setLineDash([]); }
  };
  const loopCol = s.loopK > 760 ? C.amber : C.teal2;
  pipe([[cx + 40, cy - 50], [260, cy - 50], [260, 40], [430, 40]], flow > 0.05, loopCol);
  pipe([[430, H - 40], [260, H - 40], [260, cy + 50], [cx + 40, cy + 50]], flow > 0.05, loopCol);
  // pumps
  const pump = (x, y, p, name) => {
    const col = p.run ? (p.cavitating ? C.amber : C.teal) : p.on ? C.red : C.dim;
    g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 16, 0, 7); g.stroke();
    if (p.run) { g.save(); g.translate(x, y); g.rotate(t * 8); g.beginPath(); g.moveTo(-10, 0); g.lineTo(10, 0); g.moveTo(0, -10); g.lineTo(0, 10); g.stroke(); g.restore(); }
    g.fillStyle = col; g.fillText(name, x - 18, y + 32);
  };
  pump(200, cy + 50 - 0, s.pumpA, 'PMP A'); pump(200, cy + 50 + 0, s.pumpA, ''); // A sits on return line
  pump(320, H - 40, s.pumpB, 'PMP B');
  // radiators
  const rx = 440;
  g.strokeStyle = s.radiators.jammed ? C.amber : C.teal; g.lineWidth = 2;
  for (let i = 0; i < 5; i++) { const y = 40 + i * ((H - 80) / 4); g.beginPath(); g.moveTo(rx - 10, y); g.lineTo(rx - 10 + 90 * s.radiators.deploy + 10, y); g.stroke(); }
  g.beginPath(); g.moveTo(rx - 10, 40); g.lineTo(rx - 10, H - 40); g.stroke();
  g.fillStyle = C.ink; g.fillText('RADIATORS ' + Math.round(s.radiators.deploy * 100) + '%', rx - 20, 24);
  g.fillStyle = s.loopK > 760 ? C.amber : C.dim; g.fillText('LOOP ' + Math.round(s.loopK) + ' K', 270, cy + 4);
  // generator
  g.strokeStyle = s.genMW > 0.5 ? C.teal : C.dim; g.strokeRect(300, 60, 80, 40);
  g.fillStyle = s.genMW > 0.5 ? C.teal : C.dim; g.fillText('GEN', 326, 78); g.fillText(s.genMW.toFixed(1) + ' MWe', 306, 94);
}

export function drawTrend(g, W, H, s) {
  g.clearRect(0, 0, W, H);
  g.strokeStyle = C.grid; g.lineWidth = 1;
  for (let y = 0; y < H; y += H / 4) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  const tr = s.trend; if (tr.length < 2) return;
  const line = (idx, min, max, col) => {
    g.strokeStyle = col; g.lineWidth = 2; g.beginPath();
    tr.forEach((v, i) => { const x = W - (tr.length - 1 - i) * (W / 179); const y = H - (v[idx] - min) / (max - min) * H; i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  };
  // limits
  g.strokeStyle = 'rgba(255,90,79,0.4)'; g.setLineDash([4, 6]); const ly = H - (1180 - 250) / (1450 - 250) * H; g.beginPath(); g.moveTo(0, ly); g.lineTo(W, ly); g.stroke(); g.setLineDash([]);
  line(0, 250, 1450, C.amber); line(1, 250, 1450, C.teal2); line(3, 0, 60, C.teal); line(4, 0, 60, '#c9a7ff');
  g.font = '11px "IBM Plex Mono", monospace';
  [['CORE K', C.amber], ['LOOP K', C.teal2], ['GEN MW', C.teal], ['DEMAND', '#c9a7ff']].forEach(([n, c], i) => { g.fillStyle = c; g.fillText(n, 8 + i * 80, 14); });
}

export class Screens {
  constructor(ship) { this.ship = ship; this.t = 0; this.comms = []; this.terminalLines = []; }
  logComm(who, text) { this.comms.push({ who, text, at: new Date() }); if (this.comms.length > 14) this.comms.shift(); }
  update(dt, sys, flight, ctx) {
    this.t += dt; if (this.t < 0.25) return; this.t = 0;
    const sh = this.ship;
    const powered = sys.genMW > 0.5 || sys.shore || sys.battery > 0.02;
    const helmOn = powered && sys.loads.helm.on && sys.loads.helm.powered;
    // helm left: power
    this._panel(sh.helmScreens[0], helmOn || powered, (g, W, H) => {
      header(g, W, 'POWER');
      bar(g, 20, 60, W - 40, 'GEN', sys.genMW / 40, sys.genMW.toFixed(1) + ' MW');
      bar(g, 20, 110, W - 40, 'DEMAND', sys.demand / 40, sys.demand.toFixed(1) + ' MW', sys.demand > sys.supply ? C.amber : C.teal);
      bar(g, 20, 160, W - 40, 'BATTERY', sys.battery, Math.round(sys.battery * 100) + '%', sys.battery < 0.2 ? C.red : C.teal);
      bar(g, 20, 210, W - 40, 'BUS A', sys.buses.A.load / sys.buses.A.rating, sys.buses.A.tripped ? 'TRIP' : sys.buses.A.load.toFixed(1), sys.buses.A.tripped ? C.red : C.teal);
      bar(g, 20, 260, W - 40, 'BUS B', sys.buses.B.load / sys.buses.B.rating, sys.buses.B.tripped ? 'TRIP' : sys.buses.B.load.toFixed(1), sys.buses.B.tripped ? C.red : C.teal);
    });
    // helm centre: nav
    this._panel(sh.helmScreens[1], helmOn, (g, W, H) => {
      header(g, W, 'NAVIGATION');
      const tgt = flight.target;
      g.fillStyle = C.ink; g.font = '600 30px "IBM Plex Mono", monospace';
      g.fillText(Math.round(flight.speed) + ' m/s', 30, 110);
      g.font = '16px "IBM Plex Mono", monospace'; g.fillStyle = C.dim;
      g.fillText('TARGET  ' + (tgt ? tgt.name.toUpperCase() : '—'), 30, 160);
      g.fillText('RANGE   ' + (tgt ? fmtDist(flight.range()) : '—'), 30, 190);
      const e = flight.alignError(); g.fillText('ALIGN   ' + (e == null ? '—' : e.toFixed(1) + '°'), 30, 220);
      g.fillText('THRUST  ' + Math.round(sys.throttleAct * 100) + '%', 30, 250);
      // attitude ball
      const cx = W - 140, cy = 200, r = 90;
      g.strokeStyle = C.teal2; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.stroke();
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(flight.quat);
      const pitch = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(flight.quat);
      const roll = Math.atan2(new THREE.Vector3(1, 0, 0).applyQuaternion(flight.quat).y, up.y);
      g.save(); g.beginPath(); g.arc(cx, cy, r - 2, 0, 7); g.clip();
      g.translate(cx, cy); g.rotate(-roll);
      g.fillStyle = 'rgba(127,227,216,0.12)'; g.fillRect(-r, pitch * 120, 2 * r, r * 2);
      g.strokeStyle = C.teal; g.beginPath(); g.moveTo(-r, pitch * 120); g.lineTo(r, pitch * 120); g.stroke();
      for (let k = -3; k <= 3; k++) { if (!k) continue; g.strokeStyle = 'rgba(127,227,216,0.35)'; g.beginPath(); g.moveTo(-20, pitch * 120 + k * 22); g.lineTo(20, pitch * 120 + k * 22); g.stroke(); }
      g.restore();
      g.strokeStyle = C.amber; g.beginPath(); g.moveTo(cx - 30, cy); g.lineTo(cx - 10, cy); g.moveTo(cx + 10, cy); g.lineTo(cx + 30, cy); g.stroke();
    });
    // helm right: thermal
    this._panel(sh.helmScreens[2], helmOn || powered, (g, W, H) => {
      header(g, W, 'THERMAL');
      bar(g, 20, 60, W - 40, 'CORE', (sys.coreK - 250) / 1200, Math.round(sys.coreK) + ' K', sys.coreK > 1120 ? C.red : sys.coreK > 1000 ? C.amber : C.teal);
      bar(g, 20, 110, W - 40, 'LOOP', (sys.loopK - 250) / 800, Math.round(sys.loopK) + ' K', sys.loopK > 760 ? C.amber : C.teal);
      bar(g, 20, 160, W - 40, 'REACTOR', sys.reactorMW / 140, sys.reactorMW.toFixed(1) + ' MWt');
      bar(g, 20, 210, W - 40, 'RODS OUT', sys.rodAct / 100, Math.round(sys.rodAct) + '%');
      bar(g, 20, 260, W - 40, 'RADIATORS', sys.radiators.deploy, Math.round(sys.radiators.deploy * 100) + '%', sys.radiators.jammed ? C.amber : C.teal);
    });
    // engineering screens: mimic
    for (const scr of [sh.engScreen, sh.engLocalScreen]) this._panel(scr, powered, (g, W, H) => {
      header(g, W, 'POWER & THERMAL');
      g.save(); g.translate(20, 40); g.scale((W - 40) / 560, (H - 60) / 300); drawMimic(g, 560, 300, sys, true); g.restore();
    });
    // comms
    this._panel(sh.commsScreen, powered, (g, W, H) => {
      header(g, W, 'COMMS · HALVARD RELAY');
      g.font = '15px "IBM Plex Mono", monospace';
      let y = 60;
      const on = sys.loads.comms.on && sys.loads.comms.powered;
      g.fillStyle = on ? C.teal : C.red; g.fillText(on ? 'LINK  ' + (ctx.commsQuality ?? 100) + '%' : 'NO CARRIER', 20, y); y += 30;
      for (const c of this.comms.slice(-7)) { g.fillStyle = C.dim; g.fillText(c.who.toUpperCase(), 20, y); g.fillStyle = C.ink; wrapText(g, c.text, 120, y, W - 140, 18, 2); y += 38; }
    });
    // personal terminal
    this._panel(sh.termScreen, powered, (g, W, H) => {
      header(g, W, 'PERSONAL');
      g.font = '15px "IBM Plex Mono", monospace'; g.fillStyle = C.ink;
      g.fillText('4 messages', 20, 70); g.fillStyle = C.dim; g.fillText('2 unread', 20, 96);
      g.fillStyle = C.teal; g.fillText('[ E ] to read', 20, 150);
    });
  }
  _panel(scr, on, draw) {
    const g = scr.ctx, W = scr.canvas.width, H = scr.canvas.height;
    g.fillStyle = on ? C.bg : '#000'; g.fillRect(0, 0, W, H);
    if (on) {
      g.strokeStyle = C.grid; g.lineWidth = 1;
      for (let x = 0; x < W; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
      for (let y = 0; y < H; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
      draw(g, W, H);
      // scanlines
      g.fillStyle = 'rgba(0,0,0,0.12)'; for (let y = 0; y < H; y += 3) g.fillRect(0, y, W, 1);
    }
    scr.tex.needsUpdate = true;
  }
}
function header(g, W, text) {
  g.fillStyle = 'rgba(127,227,216,0.1)'; g.fillRect(0, 0, W, 34);
  g.fillStyle = C.teal; g.font = '600 15px "IBM Plex Mono", monospace'; g.fillText(text, 16, 23);
  g.fillStyle = C.dim; g.textAlign = 'right'; g.fillText('WREN', W - 16, 23); g.textAlign = 'left';
}
function bar(g, x, y, w, label, f, val, col = C.teal) {
  g.font = '14px "IBM Plex Mono", monospace'; g.fillStyle = C.dim; g.fillText(label, x, y);
  g.textAlign = 'right'; g.fillStyle = col; g.fillText(val, x + w, y); g.textAlign = 'left';
  g.fillStyle = 'rgba(255,255,255,0.07)'; g.fillRect(x, y + 10, w, 10);
  g.fillStyle = col; g.fillRect(x, y + 10, w * Math.max(0, Math.min(1, f)), 10);
}
function wrapText(g, text, x, y, maxW, lh, maxLines) {
  const words = text.split(' '); let line = '', n = 0;
  for (const w of words) { const test = line ? line + ' ' + w : w; if (g.measureText(test).width > maxW && line) { g.fillText(line, x, y); y += lh; line = w; if (++n >= maxLines) return; } else line = test; }
  g.fillText(line, x, y);
}
