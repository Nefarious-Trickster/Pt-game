// Flight HUD drawn on a 2D canvas: aim reticle, gun cross, enemy brackets, lead pip, bars, hit and damage markers.
import * as THREE from 'three';

const tv = new THREE.Vector3(), tv2 = new THREE.Vector3();
const TEAL = '#9fe8e0', WARM = '#ffb070', RED = '#ff5a4a', DIM = 'rgba(200,235,230,0.55)';

export class Hud {
  constructor() {
    this.cv = document.getElementById('hudcv');
    this.x = this.cv.getContext('2d');
    this.hitT = 0; this.killT = 0; this.dmg = []; // { ang, t }
    this.resize();
    addEventListener('resize', () => this.resize());
  }
  resize() { this.w = this.cv.width = innerWidth; this.h = this.cv.height = innerHeight; }
  // world point -> screen; z>1 means behind
  proj(p, cam) { tv.copy(p).project(cam); return { x: (tv.x * 0.5 + 0.5) * this.w, y: (-tv.y * 0.5 + 0.5) * this.h, behind: tv.z > 1, nx: tv.x, ny: tv.y }; }
  hit(kill) { this.hitT = 0.16; if (kill) this.killT = 0.35; }
  damageFrom(dirScreenAngle) { this.dmg.push({ a: dirScreenAngle, t: 0.9 }); }

  draw(dt, g) {
    const x = this.x, W = this.w, H = this.h, cam = g.camera, P = g.player;
    x.clearRect(0, 0, W, H);
    if (!g.playing || P.dead || g.wonShown || g.picking) return;
    x.lineCap = 'round';
    // enemies: brackets on screen, arrows at the edge when off it
    const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.42;
    for (const e of g.enemies) {
      if (e.dead || e.latched) continue;
      const s = this.proj(e.pos, cam), dist = e.pos.distanceTo(P.pos);
      const on = !s.behind && s.x > 0 && s.x < W && s.y > 0 && s.y < H;
      const col = e === g.target ? WARM : 'rgba(255,120,95,0.85)';
      if (on) {
        const r = Math.max(7, Math.min(40, 2600 * e.def.radius / Math.max(40, dist) / (cam.fov / 70)));
        x.strokeStyle = col; x.lineWidth = e === g.target ? 2 : 1.3;
        const q = r * 0.45;
        x.beginPath();
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { x.moveTo(s.x + sx * r, s.y + sy * (r - q)); x.lineTo(s.x + sx * r, s.y + sy * r); x.lineTo(s.x + sx * (r - q), s.y + sy * r); }
        x.stroke();
        if (e.hp < e.def.hp) { x.fillStyle = 'rgba(0,0,0,0.45)'; x.fillRect(s.x - r, s.y + r + 4, r * 2, 3); x.fillStyle = col; x.fillRect(s.x - r, s.y + r + 4, r * 2 * e.hp / e.def.hp, 3); }
        if (e === g.target) { x.fillStyle = WARM; x.font = '500 11px "IBM Plex Mono", monospace'; x.textAlign = 'left'; x.fillText(Math.round(dist) + ' m', s.x + r + 6, s.y - r + 9); }
      } else {
        let ax = s.nx, ay = -s.ny; if (s.behind) { ax = -ax; ay = -ay; }
        const a = Math.atan2(ay, ax), px = cx + Math.cos(a) * R, py = cy + Math.sin(a) * R;
        x.save(); x.translate(px, py); x.rotate(a); x.fillStyle = dist < 500 ? RED : 'rgba(255,120,95,0.6)';
        x.beginPath(); x.moveTo(9, 0); x.lineTo(-5, -6); x.lineTo(-5, 6); x.closePath(); x.fill(); x.restore();
      }
    }
    // swarms: a loose ring around each murmuration, an arrow when it's off screen
    for (const f of g.flocks || []) {
      if (f.dead) continue;
      const s = this.proj(f.center, cam), dist = f.center.distanceTo(P.pos);
      const on = !s.behind && s.x > 0 && s.x < W && s.y > 0 && s.y < H;
      if (on) {
        const r = Math.max(14, Math.min(H * 0.4, f.radius / Math.max(50, dist) * H * 0.9 / Math.tan(cam.fov * Math.PI / 360)));
        x.strokeStyle = 'rgba(140,255,225,0.45)'; x.lineWidth = 1.2; x.setLineDash([3, 7]);
        x.beginPath(); x.arc(s.x, s.y, r, 0, Math.PI * 2); x.stroke(); x.setLineDash([]);
        x.fillStyle = 'rgba(160,255,230,0.8)'; x.font = '500 10.5px "IBM Plex Mono", monospace'; x.textAlign = 'center';
        x.fillText(f.alive_n + '  ·  ' + (dist > 999 ? (dist / 1000).toFixed(1) + ' km' : Math.round(dist) + ' m'), s.x, s.y - r - 7);
      } else {
        let ax = s.nx, ay = -s.ny; if (s.behind) { ax = -ax; ay = -ay; }
        const a = Math.atan2(ay, ax), px = cx + Math.cos(a) * R, py = cy + Math.sin(a) * R;
        x.save(); x.translate(px, py); x.rotate(a); x.fillStyle = 'rgba(140,255,225,0.7)';
        x.beginPath(); x.moveTo(11, 0); x.lineTo(-6, -8); x.lineTo(-6, 8); x.closePath(); x.fill(); x.restore();
      }
    }
    // the warning: a spear gathering (red, pulsing), and its line once it's flying
    for (const f of g.flocks || []) {
      const st = f.stream; if (!st || f.dead) continue;
      const pulse = 0.55 + 0.45 * Math.sin(g.time * 22);
      if (!st.launched) {
        const s = this.proj(st.gather, cam);
        const on = !s.behind && s.x > 20 && s.x < W - 20 && s.y > 20 && s.y < H - 20;
        x.strokeStyle = `rgba(255,80,60,${pulse})`; x.fillStyle = `rgba(255,80,60,${pulse})`; x.lineWidth = 2.4;
        if (on) {
          const r = 16 + 10 * (st.t / 1.25);
          x.beginPath(); x.arc(s.x, s.y, r, 0, Math.PI * 2); x.stroke();
          x.font = '600 13px "IBM Plex Mono", monospace'; x.textAlign = 'center'; x.fillText('!', s.x, s.y + 5);
        } else {
          let ax = s.nx, ay = -s.ny; if (s.behind) { ax = -ax; ay = -ay; }
          const a = Math.atan2(ay, ax), px = cx + Math.cos(a) * R * 0.8, py = cy + Math.sin(a) * R * 0.8;
          x.save(); x.translate(px, py); x.rotate(a); x.beginPath(); x.moveTo(16, 0); x.lineTo(-8, -12); x.lineTo(-8, 12); x.closePath(); x.fill(); x.restore();
        }
        x.font = '600 11px "IBM Plex Mono", monospace'; x.textAlign = 'center'; x.fillStyle = `rgba(255,90,70,${pulse})`;
        x.fillText('INCOMING · MOVE', cx, cy - R * 0.62);
      }
    }
    // the leviathan: weak points, its bearing, its health, and what it's about to do
    const B = g.boss;
    if (B && !B.dead) {
      const pulse = 0.55 + 0.45 * Math.sin(g.time * 18);
      const s = this.proj(B.pos, cam), on = !s.behind && s.x > 0 && s.x < W && s.y > 0 && s.y < H;
      if (!on) {
        let ax = s.nx, ay = -s.ny; if (s.behind) { ax = -ax; ay = -ay; }
        const a = Math.atan2(ay, ax), px = cx + Math.cos(a) * R, py = cy + Math.sin(a) * R;
        x.save(); x.translate(px, py); x.rotate(a); x.fillStyle = 'rgba(210,150,255,0.85)';
        x.beginPath(); x.moveTo(15, 0); x.lineTo(-8, -11); x.lineTo(-8, 11); x.closePath(); x.fill(); x.restore();
      }
      if (!B.dying) for (const k of B.weak) {
        if (!k.open || k.hp <= 0) continue;
        const q = this.proj(k.world, cam); if (q.behind || q.x < 0 || q.x > W || q.y < 0 || q.y > H) continue;
        const heart = k.key === 'heart' || k.key === 'core', r = heart ? 15 : 11;
        x.strokeStyle = k.key === 'core' ? `rgba(140,225,255,${0.6 + 0.4 * pulse})` : k.key === 'pod' ? 'rgba(255,190,110,0.9)' : heart ? `rgba(255,140,210,${0.6 + 0.4 * pulse})` : 'rgba(150,240,255,0.9)'; x.lineWidth = 1.6;
        x.beginPath(); x.moveTo(q.x, q.y - r); x.lineTo(q.x + r, q.y); x.lineTo(q.x, q.y + r); x.lineTo(q.x - r, q.y); x.closePath(); x.stroke();
        x.lineWidth = 2.4; x.beginPath(); x.arc(q.x, q.y, r + 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * k.hp / k.max); x.stroke();
      }
      // health: one segment per weak point
      if (!B.dying) {
      const bw2 = Math.min(420, W * 0.34), bx2 = cx - bw2 / 2, by2 = 96, gap = 6, segW = (bw2 - gap * (B.weak.length - 1)) / B.weak.length;
      x.fillStyle = 'rgba(225,200,255,0.75)'; x.font = '500 9.5px "IBM Plex Mono", monospace'; x.textAlign = 'center';
      x.fillText(B.name || 'LEVIATHAN', cx, by2 - 6);
      B.weak.forEach((k, j) => {
        const sx = bx2 + j * (segW + gap);
        x.fillStyle = 'rgba(10,12,18,0.55)'; x.fillRect(sx, by2, segW, 4);
        x.fillStyle = k.key === 'heart' ? (k.open ? '#ff8cd2' : 'rgba(255,140,210,0.25)') : k.key === 'core' ? (k.open ? '#8fe6ff' : 'rgba(140,225,255,0.25)') : k.key === 'pod' ? '#ffbe6e' : '#8fe6ff';
        x.fillRect(sx, by2, segW * Math.max(0, k.hp) / k.max, 4);
      });
      }
      const a = B.act;
      if (a && !a.go && !B.dying) {
        x.font = '600 11px "IBM Plex Mono", monospace'; x.textAlign = 'center';
        if (a.kind === 'lunge') { x.fillStyle = `rgba(255,90,70,${pulse})`; x.fillText('IT\'S COMING · MOVE', cx, cy - R * 0.62); }
        else if (a.kind === 'volley') { x.fillStyle = `rgba(140,255,230,${pulse})`; x.fillText('SPORES · BREAK YOUR LINE', cx, cy - R * 0.62); }
        else if (a.kind === 'beam') { x.fillStyle = `rgba(140,225,255,${pulse})`; x.fillText('THE MAW IS WAKING · GET OUT OF ITS LINE', cx, cy - R * 0.62); }
        else if (a.kind === 'seeds') { x.fillStyle = `rgba(255,190,110,${pulse})`; x.fillText('SEEDS · THE PULL BENDS THEM', cx, cy - R * 0.62); }
      }
    }
    // lead pip on the target
    if (g.target && g.lead) {
      const s = this.proj(g.lead, cam);
      if (!s.behind) { x.strokeStyle = WARM; x.lineWidth = 1.5; x.beginPath(); x.arc(s.x, s.y, 6, 0, Math.PI * 2); x.stroke(); x.beginPath(); x.moveTo(s.x - 2, s.y); x.lineTo(s.x + 2, s.y); x.stroke(); }
    }
    // gun cross: where the nose (and the guns) point
    const gp = this.proj(tv2.copy(P.pos).addScaledVector(P.forward, 700), cam);
    if (!gp.behind) {
      x.strokeStyle = P.overheat > 0 ? RED : TEAL; x.lineWidth = 1.6;
      x.beginPath(); x.moveTo(gp.x - 11, gp.y); x.lineTo(gp.x - 4, gp.y); x.moveTo(gp.x + 4, gp.y); x.lineTo(gp.x + 11, gp.y); x.moveTo(gp.x, gp.y - 11); x.lineTo(gp.x, gp.y - 4); x.moveTo(gp.x, gp.y + 4); x.lineTo(gp.x, gp.y + 11); x.stroke();
    }
    // aim reticle (where you are steering) with the gun heat arc
    const ap = this.proj(tv2.copy(cam.position).addScaledVector(P.aimDir(tv), 1000), cam);
    x.strokeStyle = DIM; x.lineWidth = 1.4;
    x.beginPath(); x.arc(ap.x, ap.y, 18, 0, Math.PI * 2); x.stroke();
    if (P.heat > 0.02) { x.strokeStyle = P.overheat > 0 ? RED : P.heat > 0.75 ? WARM : TEAL; x.lineWidth = 3; x.beginPath(); x.arc(ap.x, ap.y, 24, Math.PI * 0.75, Math.PI * (0.75 + 0.5 * P.heat)); x.stroke(); }
    // hit / kill marker
    if (this.hitT > 0 || this.killT > 0) {
      this.hitT -= dt; this.killT -= dt;
      const k = this.killT > 0; x.strokeStyle = k ? WARM : '#ffffff'; x.lineWidth = k ? 2.6 : 1.8; const r0 = 6, r1 = k ? 16 : 12;
      x.beginPath(); for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { x.moveTo(ap.x + sx * r0, ap.y + sy * r0); x.lineTo(ap.x + sx * r1, ap.y + sy * r1); } x.stroke();
    }
    // damage direction arcs
    this.dmg = this.dmg.filter(d => (d.t -= dt) > 0);
    for (const d of this.dmg) { x.strokeStyle = `rgba(255,70,50,${Math.min(1, d.t * 1.5)})`; x.lineWidth = 6; x.beginPath(); x.arc(cx, cy, R * 0.55, d.a - 0.3, d.a + 0.3); x.stroke(); }
    // bars: shield, hull, boost
    const bw = Math.min(320, W * 0.26), bx = cx - bw / 2, by = H - 46;
    const bar = (y, k, col, label) => {
      x.fillStyle = 'rgba(10,16,18,0.5)'; x.fillRect(bx, y, bw, 5);
      x.fillStyle = col; x.fillRect(bx, y, bw * Math.max(0, k), 5);
      x.fillStyle = DIM; x.font = '500 9.5px "IBM Plex Mono", monospace'; x.textAlign = 'right'; x.fillText(label, bx - 8, y + 5.5);
    };
    bar(by, P.shield / P.def.shield, '#7fd6ff', 'SHIELD');
    bar(by + 11, P.hull / P.def.hull, P.hull < P.def.hull * 0.3 ? RED : '#f2efe6', 'HULL');
    bar(by + 22, P.boostE, P.boostLock > 0 ? RED : WARM, 'BOOST');
    // the well: how far down you are, how hard it pulls, and the disk's heat on the hull
    if (g.sector === 2) {
      const rs = g.player.pos.length() / g.bhRs, fl = 0.6 + 0.4 * Math.sin(g.time * 14);
      if (g.heat > 0.02) bar(by - 22, Math.min(1, g.heat), `rgba(255,150,80,${0.9 * fl})`, 'HEAT');
      x.font = '500 10.5px "IBM Plex Mono", monospace'; x.textAlign = 'center';
      const deep = rs < 3.2, ty = by - (g.heat > 0.02 ? 32 : 14);
      if (g.latched > 0) { x.fillStyle = `rgba(255,170,90,${fl})`; x.fillText(g.latched + ' ON THE HULL · ROLL HARD TO SHAKE THEM (Q / E)', cx, ty - 14); }
      x.fillStyle = deep ? `rgba(255,90,70,${fl})` : g.heat > 0.02 ? 'rgba(255,170,110,0.9)' : DIM;
      x.fillText(deep ? 'TOO DEEP · CLIMB OUT' : g.heat > 0.02 ? 'IN THE DISK · GET OUT OF THE PLANE' : 'HORIZON ' + ((rs - 1) * g.bhRs / 1000).toFixed(1) + ' km  ·  PULL ' + (g.pull / 9.81).toFixed(1) + ' g', cx, ty);
    }
    if (g.railCool > 0) bar(by - 11, 1 - g.railCool / P.def.rail.cool, 'rgba(150,200,255,0.5)', 'RAIL');
    // speed
    x.fillStyle = DIM; x.textAlign = 'left'; x.font = '500 11px "IBM Plex Mono", monospace';
    const sp = P.vel.length();
    x.fillText((sp > 999 ? (sp / 1000).toFixed(1) + ' km/s' : Math.round(sp) + ' m/s') + (P.warpK > 0.05 ? '  CRUISE' : P.drifting ? (g.sector === 2 ? '  FALLING' : '  DRIFT') : P.carry > 30 ? '  SLINGSHOT' : ''), bx + bw + 12, by + 10);
    if (g.railK > 0) { x.fillStyle = 'rgba(150,200,255,0.9)'; x.fillRect(bx, by + 22, bw * Math.min(1, g.railK / P.def.rail.charge), 2); }
  }
}
