// LONGLIGHT: third-person space combat. Phase 1: one fighter against the swarm, in the Seam of the rings.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SanitizeShader, GradeShader } from './post.js';
import { AudioEngine } from './audio.js';
import { World, POS, SUN_DIR, PLANET_R } from './world.js';
import { SHIPS, ENEMIES, shipModel, setEnv } from './ships.js';
import { Pilot } from './pilot.js';
import { Enemy, Rocks } from './enemies.js';
import { Bolts, Particles, Flashes, LightPool, explode, sparks } from './fx.js';
import { Hud } from './hud.js';
import { Sfx } from './sfx.js';

const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tq = new THREE.Quaternion(), tm = new THREE.Matrix4();
const IDQ = new THREE.Quaternion();
// the arena: the Seam, a gap in the rings, with the gas giant 13 km away
const ARENA = POS.seamCenter.clone();

class Game {
  constructor() {
    this.clock = new THREE.Clock();
    this.time = 0; this.playing = false; this.paused = false; this.state = 'menu';
    this.keys = {}; this.firing = false; this.mouse = { dx: 0, dy: 0 };
    this.enemies = []; this.wave = 0; this.score = 0; this.kills = 0; this.fireScale = 1;
    this.shake = 0; this.quality = 'high';

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: false, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
    this.resCap = Math.min(1.5, devicePixelRatio);
    r.setPixelRatio(Math.min(1, this.resCap)); r.setSize(innerWidth, innerHeight);
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    $('#app').appendChild(r.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.3, 2.5e6);
    this.scene.add(this.camera);

    this.world = new World(this.scene, r);
    this.world.setDebris(true);
    this.world.fill.intensity = 0;
    for (const l of this.world.stationLights || []) l.visible = false;
    this.world.sun.shadow.camera.far = 160;
    this.audio = new AudioEngine();
    this.sfx = new Sfx(this.audio);
    this.hud = new Hud();
    this.fx = { parts: new Particles(this.scene), flashes: new Flashes(this.scene) };
    this.bolts = new Bolts(this.scene);
    this.lights = new LightPool(this.scene, 4);
    this.camQ = new THREE.Quaternion(); this.camVel = new THREE.Vector3();
    this._post();
    this._input();
    addEventListener('resize', () => this.resize());
    this.ready = this._load();
  }

  async _load() {
    // the ring's rocks as collision spheres in arena space (the tumble only turns them)
    const list = [];
    for (const im of this.world.debris) for (const d of im.userData.data) list.push({ p: d.p.clone().sub(ARENA), r: 1.05 * Math.max(d.s.x, d.s.y, d.s.z) });
    this.rocks = new Rocks(list);
    const env = this.world.hwEnv;
    const def = SHIPS.interceptor;
    const [pm] = await Promise.all([shipModel(def.model, def.len, def.rotY, env), ...Object.values(ENEMIES).map(e => shipModel(e.model, e.len, e.rotY, env))]);
    this.player = new Pilot(this.scene, def, pm.clone());
    this.player.reset(this.spawnPoint(), new THREE.Quaternion().setFromRotationMatrix(tm.lookAt(this.spawnPoint(), V(0, 0, 0).add(V(400, 0, -1200)), V(0, 1, 0))));
    this.player.obj.visible = true;
    // the studio light swaps in once its HDRI decodes
    const swap = () => { if (this.world.hwEnv !== env) setEnv(this.world.hwEnv); else setTimeout(swap, 500); }; swap();
  }
  spawnPoint() { return V(0, 40, 600); }

  // ---------------------------------------------------------------- post
  _post() {
    const r = this.renderer, size = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    const comp = this.composer = new EffectComposer(r, rt);
    comp.addPass(new RenderPass(this.scene, this.camera));
    comp.addPass(new ShaderPass(SanitizeShader));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.7, 0.55, 0.82);
    comp.addPass(this.bloom);
    comp.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    this.grade.uniforms.uVignette.value = 0.45; this.grade.uniforms.uGrain.value = 0.028;
    comp.addPass(this.grade);
    this.resize();
  }
  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.composer.setPixelRatio(this.renderer.getPixelRatio()); this.composer.setSize(w, h);
    this.grade.uniforms.uAspect.value = w / h;
  }
  setQuality(q) {
    this.quality = q;
    this.resCap = q === 'high' ? Math.min(1.5, devicePixelRatio) : q === 'med' ? 1 : 0.75;
    this.renderer.setPixelRatio(Math.min(this.renderer.getPixelRatio(), this.resCap));
    this.world.sun.castShadow = q !== 'low';
    this.resize();
  }

  // ---------------------------------------------------------------- input
  _input() {
    const dom = this.renderer.domElement;
    const lock = () => { try { const p = dom.requestPointerLock(); p && p.catch && p.catch(() => {}); } catch (e) {} };
    this.lock = lock;
    dom.addEventListener('mousedown', e => {
      if (this.state !== 'play') return;
      if (document.pointerLockElement !== dom) lock();
      if (e.button === 0) this.firing = true;
    });
    addEventListener('mouseup', e => { if (e.button === 0) this.firing = false; });
    // With pointer lock, raw mouse deltas steer. If the frame refuses the lock, the cursor's offset from
    // the screen centre acts as a stick instead (see step()).
    this.cursor = { x: 0, y: 0 };
    addEventListener('mousemove', e => {
      this.cursor.x = e.clientX / innerWidth * 2 - 1; this.cursor.y = e.clientY / innerHeight * 2 - 1;
      if (document.pointerLockElement === dom && this.state === 'play' && !this.paused) { this.mouse.dx += e.movementX; this.mouse.dy += e.movementY; }
    });
    document.addEventListener('pointerlockchange', () => {
      const on = document.pointerLockElement === dom;
      document.body.classList.toggle('locked', on);
      if (on) this.hadLock = true;
      else if (this.hadLock && this.state === 'play' && !this.paused) this.pause(true);
    });
    addEventListener('keydown', e => {
      this.keys[e.code] = true;
      if (e.code === 'Space' && this.state === 'play') e.preventDefault();
      if (e.code === 'KeyP' || (e.code === 'Escape' && this.paused)) this.pause(!this.paused);
      if ((e.code === 'KeyR' || e.code === 'Enter') && this.state === 'dead' && this.deadT > 1.5) this.restart();
    });
    addEventListener('keyup', e => { this.keys[e.code] = false; });
    addEventListener('blur', () => { this.keys = {}; this.firing = false; });
    $('#p-resume').addEventListener('click', () => this.pause(false));
    $('#v-music').addEventListener('input', e => this.audio.setMusicVolume(+e.target.value));
    $('#v-sfx').addEventListener('input', e => this.audio.setSfxVolume(+e.target.value));
    $('#v-sens').addEventListener('input', e => { this.sens = +e.target.value; });
    $('#v-q').addEventListener('change', e => this.setQuality(e.target.value));
    $('#d-again').addEventListener('click', () => this.restart());
    this.sens = 1;
  }
  pause(on) {
    if (this.state !== 'play' || on === this.paused) return;
    this.paused = on;
    $('#pause').classList.toggle('on', on);
    this.firing = false;
    if (on) { this.hadLock = false; document.exitPointerLock && document.exitPointerLock(); this.audio.ctx && this.audio.ctx.suspend(); this.audio.rec && this.audio.rec.el.pause(); }
    else { this.audio.ctx && this.audio.ctx.resume(); this.audio.rec && this.audio.rec.el.play().catch(() => {}); this.lock(); }
  }

  // ---------------------------------------------------------------- run flow
  async begin() {
    await this.ready;
    this.audio.init(); this.audio.resume();
    this.sfx.load();
    this.engine = null;
    this.state = 'play'; this.playing = true;
    document.body.classList.add('playing'); setTimeout(() => document.body.classList.add('settled'), 30000);
    this.lock();
    this.restart(true);
  }
  restart(first) {
    for (const e of this.enemies) e.dispose();
    this.enemies = []; this.bolts.clear(); this.fx.parts.clear(); this.fx.flashes.clear();
    const sp = this.spawnPoint();
    this.player.reset(sp, new THREE.Quaternion().setFromRotationMatrix(tm.lookAt(sp, V(0, 0, 0), V(0, 1, 0))));
    this.camQ.copy(this.player.aim);
    this.wave = 0; this.score = 0; this.kills = 0; this.waveT = first ? 3.5 : 2.5; this.target = null; this.lead = null;
    this.state = 'play'; this.playing = true; this.deadT = 0;
    $('#dead').classList.remove('on');
    $('#score').textContent = '0';
    this.audio.setMood('tension', first ? 4 : 2);
    this.lock();
    this.banner('THE SEAM', 'Hold the gap', 3.2);
  }
  banner(head, sub, t = 2.6) {
    const b = $('#banner'); b.querySelector('.b-head').textContent = head; b.querySelector('.b-sub').textContent = sub || '';
    b.classList.remove('on'); void b.offsetWidth; b.classList.add('on');
    clearTimeout(this._bT); this._bT = setTimeout(() => b.classList.remove('on'), t * 1000);
  }
  nextWave() {
    this.wave++;
    const n = this.wave, P = this.player;
    const drones = Math.min(18, 3 + n * 2), fighters = n >= 2 ? Math.min(7, Math.floor(n * 0.75)) : 0;
    this.fireScale = Math.max(0.55, 1 - n * 0.05);
    this.banner('WAVE ' + n, drones + fighters + ' contacts');
    this.sfx.play('shriek', { vol: 0.5, rate: 0.8 });
    const groups = 1 + Math.min(3, Math.floor(n / 2));
    const fwd = P.forward.clone();
    for (let gi = 0; gi < groups; gi++) {
      const dir = fwd.clone().applyAxisAngle(V(0, 1, 0), (Math.random() - 0.5) * 2.4).add(V(0, (Math.random() - 0.5) * 0.5, 0)).normalize();
      const c = P.pos.clone().addScaledVector(dir, 800 + Math.random() * 400);
      const nd = Math.round(drones / groups), nf = Math.round(fighters / groups);
      for (let i = 0; i < nd + nf; i++) {
        const type = i < nf ? 'fighter' : 'drone';
        setTimeout(() => this.spawn(type, c.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(30 + Math.random() * 60))), i * 120 + gi * 900);
      }
    }
  }
  spawn(type, pos) {
    if (this.state !== 'play') return;
    const def = ENEMIES[type];
    shipModel(def.model, def.len, def.rotY).then(m => {
      if (this.state !== 'play') return;
      if (this.rocks.near(pos, def.radius * 2)) pos.y += 60;
      const e = new Enemy(this.scene, type, def, m.clone());
      e.place(pos, this.player.pos);
      this.enemies.push(e);
      this.fx.flashes.add(pos, { size: 14, grow: 0.2, life: 0.5, color: new THREE.Color(1.2, 4, 1.4) });
      this.fx.flashes.add(pos, { size: 4, grow: 6, life: 0.5, color: new THREE.Color(0.6, 1.8, 0.7), ring: true });
    });
  }

  // ---------------------------------------------------------------- combat
  playerFire() {
    const P = this.player, g = P.def.gun;
    const m = P.muzzle(tv2);
    // aim assist: if the lead point sits close to the nose, the guns converge on it
    let dir = P.forward.clone();
    if (this.lead) { const to = tv.copy(this.lead).sub(m).normalize(); if (to.dot(dir) > Math.cos(0.06)) dir.copy(to); }
    dir.add(new THREE.Vector3().randomDirection().multiplyScalar(g.spread)).normalize();
    this.bolts.fire(m, dir.multiplyScalar(g.speed).add(P.vel), { team: 0, dmg: g.dmg, life: g.life, len: g.len, w: g.w, color: g.color });
    this.fx.flashes.add(m, { size: 2.2, grow: 1.4, life: 0.06, color: g.color.clone().multiplyScalar(0.5) });
    P.shot();
    this.sfx.play(Math.random() < 0.5 ? 'gun1' : 'gun2', { vol: 0.3, rate: 1.05, jitter: 0.08 });
    this.shake = Math.max(this.shake, 0.05);
  }
  enemyFire(e) {
    const g = e.def.gun, P = this.player;
    const m = e.obj.position.clone().addScaledVector(e.forward, e.def.len * 0.5);
    const t = m.distanceTo(P.pos) / g.speed;
    const aim = P.pos.clone().addScaledVector(tv.copy(P.vel).sub(e.vel), t * (0.6 + Math.random() * 0.5)).sub(m).normalize();
    aim.add(new THREE.Vector3().randomDirection().multiplyScalar(g.spread)).normalize();
    this.bolts.fire(m, aim.multiplyScalar(g.speed).add(e.vel), { team: 1, dmg: g.dmg, life: g.life, len: g.len, w: g.w, color: g.color });
    const d = m.distanceTo(P.pos);
    if (d < 900) this.sfx.play(e.type === 'drone' ? 'alien1' : 'alien2', { vol: 0.25 * Math.min(1, 160 / d), pan: this.pan(m), minGap: 0.04 });
  }
  pan(p) { tv.copy(p).applyMatrix4(this.camera.matrixWorldInverse); return THREE.MathUtils.clamp(tv.x / Math.max(20, -tv.z + 20), -0.9, 0.9); }
  boltHit(b) {
    // segment prev -> p against spheres
    const seg = (c, r) => {
      const ab = tv.copy(b.p).sub(b.prev), ac = tv2.copy(c).sub(b.prev);
      const t = THREE.MathUtils.clamp(ac.dot(ab) / Math.max(1e-6, ab.lengthSq()), 0, 1);
      return ac.sub(ab.multiplyScalar(t)).lengthSq() < r * r;
    };
    if (b.team === 0) {
      for (const e of this.enemies) {
        if (e.dead || !seg(e.pos, e.def.radius)) continue;
        e.hp -= b.dmg; e.hitT = 0.1;
        sparks(this.fx, b.p.clone(), b.v.clone().normalize().negate(), 6, b.col.clone().multiplyScalar(0.8));
        this.hud.hit(e.hp <= 0);
        this.sfx.play('hit', { vol: 0.18, rate: 1.6, minGap: 0.03 });
        if (e.hp <= 0) this.kill(e);
        return true;
      }
    } else if (!this.player.dead && seg(this.player.pos, this.player.def.radius)) {
      this.hurt(b.dmg, b.v);
      return true;
    }
    if (((b.life * 30) | 0) % 2 === 0) { const r = this.rocks.near(b.p, 0); if (r) { sparks(this.fx, b.p.clone(), b.v.clone().normalize().negate(), 4, b.col.clone().multiplyScalar(0.6)); return true; } }
    return false;
  }
  hurt(n, fromVel) {
    const P = this.player;
    const res = P.damage(n);
    this.shake = Math.max(this.shake, res.hull > 0 ? 0.55 : 0.3);
    this.grade.uniforms.uFlash.value = Math.max(this.grade.uniforms.uFlash.value, res.hull > 0 ? 0.06 : 0.025);
    this.sfx.play('hit', { vol: res.hull > 0 ? 0.6 : 0.35, rate: res.hull > 0 ? 0.8 : 1.3, minGap: 0.05 });
    if (fromVel) {
      tv.copy(fromVel).negate().transformDirection(this.camera.matrixWorldInverse);
      this.hud.damageFrom(Math.atan2(-tv.y, tv.x));
    }
    sparks(this.fx, P.pos.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(2)), new THREE.Vector3().randomDirection(), 6, res.hull > 0 ? new THREE.Color(6, 3, 1) : new THREE.Color(1.5, 3.5, 6));
    if (P.hull <= 0) this.die();
  }
  kill(e) {
    e.dead = true;
    this.kills++; this.score += e.def.score * Math.max(1, this.wave);
    $('#score').textContent = this.score;
    const big = e.type === 'fighter';
    explode(this.fx, e.pos.clone(), big ? 1.5 : 0.9, e.vel.clone().multiplyScalar(0.3), big ? null : new THREE.Color(0.8, 1.6, 0.5));
    this.lights.flash(e.pos, big ? 6e4 : 3e4, big ? 0.6 : 0.4, big ? 0xff9a5a : 0xc8ff9a, 400);
    const d = e.pos.distanceTo(this.player.pos);
    this.sfx.play(big ? 'boomL' : 'boomS', { vol: Math.min(0.9, 180 / Math.max(60, d)), pan: this.pan(e.pos), rate: big ? 0.9 : 1.1 });
    this.shake = Math.max(this.shake, Math.min(0.5, 60 / Math.max(30, d)));
    e.dispose();
  }
  die() {
    const P = this.player;
    P.dead = true; P.obj.visible = false;
    for (const t of P.trails) t.intensity = 0;
    explode(this.fx, P.pos.clone(), 2.2, P.vel.clone().multiplyScalar(0.2));
    this.lights.flash(P.pos, 1e5, 1.0, 0xffa060, 500);
    this.sfx.play('boomL', { vol: 1, rate: 0.75 });
    this.shake = 1.2;
    this.state = 'dead'; this.deadT = 0; this.firing = false;
    this.audio.setMood('awe', 3);
    setTimeout(() => {
      $('#d-wave').textContent = this.wave; $('#d-score').textContent = this.score; $('#d-kills').textContent = this.kills;
      $('#dead').classList.add('on'); document.exitPointerLock && document.exitPointerLock();
    }, 1800);
  }

  // ---------------------------------------------------------------- frame
  start() { this.renderer.setAnimationLoop(() => this.frame()); }
  frame() {
    const raw = this.clock.getDelta();
    const dt = this.paused ? 0 : Math.min(0.05, raw);
    this.time += dt;
    if (this.player) this.step(dt);
    this.grade.uniforms.uTime.value = this.time;
    if (this._pendingPR) { this.renderer.setPixelRatio(this._pendingPR); this._pendingPR = 0; this.resize(); }
    this.world.starMat.uniforms.uPR.value = this.renderer.getPixelRatio();
    this.composer.render(dt);
    this._adapt(raw);
  }
  step(dt) {
    const P = this.player, k = this.keys;
    // ---- player
    if (this.state === 'play') {
      const sens = 0.0021 * (this.sens || 1);
      if (document.pointerLockElement !== this.renderer.domElement && !this.paused) {
        const st = v => Math.sign(v) * Math.max(0, Math.min(1, (Math.abs(v) - 0.05) / 0.75)) ** 1.5 * 1100 * dt;
        this.mouse.dx += st(this.cursor.x); this.mouse.dy += st(this.cursor.y);
      }
      P.look(this.mouse.dx, this.mouse.dy, sens);
      const inp = {
        boost: k.KeyW || k.Space, brake: k.KeyS, strafe: (k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0), lift: (k.KeyR ? 1 : 0) - (k.KeyF ? 1 : 0),
        roll: (k.KeyQ ? 1 : 0) - (k.KeyE ? 1 : 0), drift: k.ShiftLeft || k.ShiftRight,
      };
      const wasBoost = P.boosting, wasDrift = P.drifting;
      P.update(dt, inp);
      if (P.boosting && !wasBoost) { this.sfx.play('boost', { vol: 0.5, rate: 1.1 }); this.shake = Math.max(this.shake, 0.25); }
      if (wasDrift && !P.drifting) this.sfx.play('boost', { vol: 0.25, rate: 1.6 });
      if (this.firing && P.canFire()) this.playerFire();
      // rocks: bounce off, with damage by impact speed
      const r = this.rocks.near(P.pos, P.def.radius * 0.7);
      if (r) {
        const n = tv.copy(P.pos).sub(r.p).normalize();
        P.pos.copy(r.p).addScaledVector(n, r.r + P.def.radius * 0.7);
        const vn = P.vel.dot(n);
        if (vn < 0) { P.vel.addScaledVector(n, -vn * 1.6); this.hurt(Math.min(60, -vn * 0.18), null); }
      }
      // out of the arena: the hull can't take the ring's radiation for long
      const off = P.pos.length();
      this.outside = off > 2800;
      if (this.outside) this.hurt(dt * 6, null);
      if (tv.copy(P.pos).add(ARENA).length() < PLANET_R * 1.01) this.hurt(999, null);
      // collisions with enemies
      for (const e of this.enemies) if (!e.dead && e.pos.distanceTo(P.pos) < e.def.radius + P.def.radius * 0.7) { this.hurt(e.type === 'fighter' ? 40 : 20, e.vel); this.kill(e); }
    } else if (this.state === 'dead') this.deadT += dt;
    this.mouse.dx = this.mouse.dy = 0;

    // ---- waves
    if (this.state === 'play') {
      this.enemies = this.enemies.filter(e => !e.dead);
      if (this.enemies.length === 0) {
        this.waveT -= dt;
        if (this.waveT <= 0) { this.nextWave(); this.waveT = 4; }
      }
    }
    // ---- enemies
    const w = { player: P, enemies: this.enemies, rocks: this.rocks, time: this.time, fireScale: this.fireScale, enemyFire: e => this.enemyFire(e) };
    for (const e of this.enemies) {
      if (e.dead) continue;
      if (this.state === 'play') e.update(dt, w);
      if (this.rocks.near(e.pos, e.def.radius * 0.5)) { e.hp = 0; this.kill(e); }
    }
    // ---- target + lead pip
    this._tgtT = (this._tgtT || 0) - dt;
    if (this._tgtT <= 0) {
      this._tgtT = 0.15;
      const ad = P.aimDir(tv2); let best = null, bs = -1;
      for (const e of this.enemies) {
        if (e.dead) continue;
        const to = tv.copy(e.pos).sub(P.pos), d = to.length(); if (d > 1800) continue;
        const s = to.divideScalar(d).dot(ad) - d / 6000;
        if (s > bs) { bs = s; best = e; }
      }
      this.target = best;
    }
    if (this.target && !this.target.dead) {
      const g = P.def.gun, e = this.target;
      let t = e.pos.distanceTo(P.pos) / g.speed;
      const rv = tv.copy(e.vel).sub(P.vel);
      for (let i = 0; i < 2; i++) { const lp = tv2.copy(e.pos).addScaledVector(rv, t); t = lp.distanceTo(P.pos) / g.speed; }
      this.lead = (this.lead || new THREE.Vector3()).copy(e.pos).addScaledVector(rv, t);
    } else { this.target = null; this.lead = null; }

    // ---- bolts & effects
    this.bolts.update(dt, b => this.boltHit(b));
    this.fx.parts.update(dt); this.fx.flashes.update(dt); this.lights.update(dt);

    // ---- camera: follows the aim frame from behind the ship
    const c = P.def.cam, cam = this.camera;
    if (this.state === 'menu') {
      const a = this.time * 0.06;
      cam.position.copy(P.pos).add(V(Math.sin(a) * 34, 9 + Math.sin(a * 0.7) * 4, Math.cos(a) * 34));
      cam.lookAt(P.pos.clone().add(V(0, 2, -10)));
      P.obj.position.copy(P.pos); P.obj.updateMatrixWorld(true);
    } else {
      if (this.state === 'play') this.camQ.slerp(P.aim, 1 - Math.exp(-11 * dt));
      // a little lag on hard acceleration, so speed reads
      this.camVel.lerp(P.vel, 1 - Math.exp(-4 * dt));
      const lag = tv.copy(this.camVel).sub(P.vel).multiplyScalar(0.05).clampLength(0, 4);
      const off = tv2.set(0, c.up, c.back).applyQuaternion(this.camQ);
      if (this.state === 'dead') { this.camQ.multiply(tq.setFromAxisAngle(V(0, 1, 0), dt * 0.12)); off.set(0, c.up * 2, c.back * 3).applyQuaternion(this.camQ); }
      cam.position.copy(P.pos).add(off).add(lag);
      cam.quaternion.copy(this.camQ);
      // shake
      this.shake = Math.max(0, this.shake - dt * 1.6);
      const s = this.shake * this.shake, t = this.time;
      cam.rotateX(s * 0.03 * Math.sin(t * 41)); cam.rotateY(s * 0.03 * Math.sin(t * 37 + 1)); cam.rotateZ(s * 0.02 * Math.sin(t * 29));
      const fovT = 70 + P.speedK * 9 + (P.drifting ? 3 : 0);
      if (Math.abs(cam.fov - fovT) > 0.05) { cam.fov += (fovT - cam.fov) * (1 - Math.exp(-4 * dt)); cam.updateProjectionMatrix(); }
    }
    cam.updateMatrixWorld();
    for (const t of P.trails) t.update(cam.position);
    for (const e of this.enemies) e.trail.update(cam.position);

    // ---- world around the arena
    this.world.update(dt, ARENA, IDQ, cam);
    const sunDir = SUN_DIR;
    this.world.sun.position.copy(P.pos).addScaledVector(sunDir, 80); this.world.sun.target.position.copy(P.pos);
    this.world.sun.target.updateMatrixWorld();
    this.world.dust.position.copy(cam.position); this.world.dustMat.uniforms.uOff.value.copy(cam.position);
    this.world.dustMat.uniforms.uAmt.value = 0.25 + Math.min(0.75, P.vel.length() / 320);
    this._sunFlare(dt);
    // ---- audio
    if (this.audio.ready) {
      const a = this.audio, t = a.ctx.currentTime, sp = this.state === 'play' ? P.vel.length() : 0;
      a.engG.gain.setTargetAtTime(this.state === 'play' ? 0.16 + (P.boosting ? 0.22 : 0) : 0, t, 0.3);
      a.engLP.frequency.setTargetAtTime(80 + sp * 0.8, t, 0.3);
      a.engOsc.frequency.setTargetAtTime(30 + sp * 0.06, t, 0.3);
    }
    // ---- post
    const gr = this.grade.uniforms;
    gr.uFlash.value *= Math.pow(0.02, dt);
    const low = this.state === 'play' && P.hull < P.def.hull * 0.3 ? 0.08 + 0.05 * Math.sin(this.time * 6) : 0;
    gr.uRed.value += ((this.outside ? 0.15 : low) - gr.uRed.value) * Math.min(1, dt * 4);
    $('#warn').classList.toggle('on', !!this.outside && this.state === 'play');
    this.hud.draw(dt, this);
  }
  _sunFlare(dt) {
    const cam = this.camera, sunDir = SUN_DIR, camDir = tv.set(0, 0, -1).applyQuaternion(cam.quaternion);
    let vis = 0;
    if (sunDir.dot(camDir) > 0.2) {
      const p = tv2.copy(cam.position).addScaledVector(sunDir, 1e5).project(cam);
      if (Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1) {
        vis = 1 - Math.max(0, Math.max(Math.abs(p.x), Math.abs(p.y)) - 0.85) / 0.25;
        if (this.world.occludesSun(tv.copy(cam.position).add(ARENA))) vis = 0;
        this.grade.uniforms.uSun.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5);
      }
    }
    const u = this.grade.uniforms.uSunVis; u.value += (Math.max(0, vis) - u.value) * Math.min(1, dt * 8);
  }
  // dynamic resolution: hold a smooth frame rate by trading render resolution
  _adapt(raw) {
    if (raw > 0.25 || document.hidden) { this._ad = null; return; }
    const a = this._ad || (this._ad = { t: 0, n: 0, sum: 0 });
    a.t += raw; a.n++; a.sum += raw;
    if (a.t < 1.2) return;
    const avg = a.sum / a.n; this._ad = null;
    const cap = this.resCap, cur = this.renderer.getPixelRatio(), now = performance.now();
    let next = cur;
    if (avg > 0.022) { this._badN = (this._badN || 0) + 1; if ((this._badN >= 2 || avg > 0.045) && now - (this._lastPR || 0) > 4000) { next = Math.max(0.5, cur - (avg > 0.04 ? 0.25 : 0.1)); this._badN = 0; } }
    else if (avg < 0.0165 && cur < cap) { this._goodN = (this._goodN || 0) + 1; if (this._goodN >= 3 && now > (this._noRaise || 0)) { next = Math.min(cap, cur + 0.1); this._goodN = 0; } }
    else { this._goodN = 0; this._badN = 0; }
    if (next < cur && this._raisedAt && now - this._raisedAt < 4000) this._noRaise = now + 30000;
    if (Math.abs(next - cur) > 0.01) { if (next > cur) this._raisedAt = now; this._pendingPR = next; this._lastPR = now; }
  }
}

// ---------------------------------------------------------------- boot
const game = window.game = new Game();
game.start();
game.ready.then(() => { $('#s-load').textContent = ''; $('#s-go').classList.add('ready'); }).catch(e => { console.error(e); $('#s-load').textContent = 'failed to load'; });
$('#s-go').addEventListener('click', e => {
  if (game.state !== 'menu') return;
  const btn = e.currentTarget; btn.disabled = true; btn.blur();
  $('#start').classList.add('out');
  setTimeout(() => { $('#start').style.display = 'none'; }, 1600);
  game.begin();
});
