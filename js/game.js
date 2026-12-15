// LONGLIGHT: third-person space combat. Phase 1: one fighter against the swarm, in the Seam of the rings.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SanitizeShader, GradeShader } from './post.js';
import { AudioEngine } from './audio.js';
import { World, POS, SUN_DIR, PLANET_R } from './world.js';
import { SHIPS, ENEMIES, shipModel, setEnv } from './ships.js';
import { Pilot } from './pilot.js';
import { Enemy, Rocks } from './enemies.js';
import { Bolts, Particles, Flashes, LightPool, Beams, explode, sparks } from './fx.js';
import { Hud } from './hud.js';
import { Sfx } from './sfx.js';
import { Flock, loadMote } from './swarm.js';
import { Leviathan, loadLeviathan, BOSS_SCALE } from './boss.js';
import { buildDef, offer, ROMAN, UPGRADES } from './upgrades.js';
import { Gas, SceneVolumePass, tagFx } from './volume.js';
import { BlackHole, BH_RS, BH_POS, DISK_IN, DISK_OUT, gravityAt } from './blackhole.js';
import { loadWellModels, makeTrain, makePair, Brood } from './well.js';
import { Geode, loadGeode } from './geode.js';

const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const tv = new THREE.Vector3(), tv2 = new THREE.Vector3(), tv3 = new THREE.Vector3(), tq = new THREE.Quaternion(), tm = new THREE.Matrix4();
const IDQ = new THREE.Quaternion();
// the arena: the Seam, a gap in the rings, with the gas giant 13 km away
const ARENA = POS.seamCenter.clone();

class Game {
  constructor() {
    this.clock = new THREE.Clock();
    this.time = 0; this.playing = false; this.paused = false; this.state = 'menu';
    this.keys = {}; this.firing = false; this.mouse = { dx: 0, dy: 0 };
    this.enemies = []; this.flocks = []; this.wave = 0; this.light = 1; this.score = 0; this.kills = 0; this.fireScale = 1;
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
    this.beams = new Beams(this.scene);
    this.camQ = new THREE.Quaternion(); this.camVel = new THREE.Vector3();
    this.gas = new Gas(V(0, 1, 0));
    this.bh = new BlackHole(this.gas.tex);
    this.grav = new THREE.Vector3(); this.pull = 0; this.heat = 0; this.latched = 0; this.bhRs = BH_RS;
    this._post();
    this._input();
    addEventListener('resize', () => this.resize());
    this.ready = this._load();
  }

  async _load() {
    // the ring's rocks as collision spheres in arena space (the tumble only turns them)
    const list = [];
    for (const im of this.world.debris) for (const d of im.userData.data) list.push({ p: d.p.clone().sub(ARENA), r: 1.05 * Math.max(d.s.x, d.s.y, d.s.z) });
    this.rocks = this.ringRocks = new Rocks(list);
    this.sector = 1;
    const env = this.world.hwEnv;
    const def = SHIPS.interceptor;
    const ek = Object.keys(ENEMIES);
    const [pm, , lev, ...em] = await Promise.all([shipModel(def.model, def.len, def.rotY, env), loadMote(), loadLeviathan(), ...ek.map(k => shipModel(ENEMIES[k].model, ENEMIES[k].len, ENEMIES[k].rotY, env))]);
    this.levParts = lev;
    this._mcache = Object.fromEntries(ek.map((k, i) => [k, em[i]]));
    this.sunI0 = this.world.sun.intensity;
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
    comp.addPass(this.volPass = new SceneVolumePass(this.scene, this.camera, this.gas, this.bh));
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
    this.bh.scale = this.bhBase = q === 'high' ? 0.6 : q === 'med' ? 0.5 : 0.4;
    if (this.sector === 2) this.bh.bake(this.renderer, this.world, q === 'high' ? 1536 : 1024);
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
      if (e.button === 2) this.railHeld = true;
    });
    dom.addEventListener('contextmenu', e => e.preventDefault());
    addEventListener('mouseup', e => { if (e.button === 0) this.firing = false; if (e.button === 2) this.railHeld = false; });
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
      else if (this.hadLock && this.state === 'play' && !this.paused && !this.picking && !$('#won').classList.contains('on')) this.pause(true);
    });
    addEventListener('keydown', e => {
      this.keys[e.code] = true;
      if (e.code === 'Space' && this.state === 'play') e.preventDefault();
      if (e.code === 'KeyP' || (e.code === 'Escape' && this.paused)) this.pause(!this.paused);
      if ((e.code === 'KeyR' || e.code === 'Enter') && this.state === 'dead' && this.deadT > 1.5) { if (this.ck) this.restart(false, true); else this.retry(); }
      if (e.code === 'KeyC' && this.state === 'play' && !this.paused && !e.repeat) { if (this.won && this.sector === 1 && !this.boss) this.jump(); else if (!this.jumpT) this.setWarp(!this.warp); }
      if (e.code === 'KeyX' && this.state === 'play') this.railHeld = true;
      if (this.picking && /^Digit[123]$/.test(e.code)) this.choose(+e.code.slice(5) - 1);
    });
    addEventListener('keyup', e => { this.keys[e.code] = false; if (e.code === 'KeyX') this.railHeld = false; });
    addEventListener('blur', () => { this.keys = {}; this.firing = false; this.railHeld = false; });
    $('#p-resume').addEventListener('click', () => this.pause(false));
    $('#v-music').addEventListener('input', e => this.audio.setMusicVolume(+e.target.value));
    $('#v-sfx').addEventListener('input', e => this.audio.setSfxVolume(+e.target.value));
    $('#v-sens').addEventListener('input', e => { this.sens = +e.target.value; });
    $('#v-q').addEventListener('change', e => this.setQuality(e.target.value));
    $('#d-again').addEventListener('click', () => this.retry());
    $('#d-boss').addEventListener('click', () => this.restart(false, true));
    $('#w-again').addEventListener('click', () => this.retry());
    for (const id of ['#p-levels', '#d-levels', '#w-levels']) $(id).addEventListener('click', () => this.showLevels());
    $('#w-jump').addEventListener('click', () => this.jump());
    $('#w-stay').addEventListener('click', () => { $('#won').classList.remove('on'); this.wonShown = false; this.hadLock = false; this.lock(); });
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
  async begin(level = 1) {
    await this.ready;
    this.audio.init(); this.audio.resume();
    this.sfx.load().then(() => {
      this.loops = { engine: this.sfx.loop('engine', 0), amb: this.sfx.loop('jupiter', 0.0), swarm: this.sfx.loop('swarm_amb', 0) };
      this.loops.amb.set(0.32);
    });
    this.audio.engG && this.audio.engG.gain.setValueAtTime(0, this.audio.ctx.currentTime);
    this.state = 'play'; this.playing = true;
    document.body.classList.add('playing'); setTimeout(() => document.body.classList.add('settled'), 30000);
    this.lock();
    this.startLevel(level, true);
  }
  // ---- levels: I the ring, II the veil
  startLevel(level, first) {
    this.level = level;
    if (level === 2) {
      this.restart(false);
      // starting cold in the well: three refits to make up for the ring you skipped
      this.bonusPicks = 2;
      this.arrive(false);
    } else { this.bonusPicks = 0; this.restart(first); }
  }
  retry() { this.startLevel(this.level || 1); }
  showLevels() {
    this.inMenu = true; this.firing = false; this.railHeld = false; this.keys = {};
    for (const id of ['#pause', '#dead', '#won', '#pick']) $(id).classList.remove('on');
    this.paused = false; this.wonShown = false; this.picking = false;
    const s = $('#start'); s.style.display = ''; s.classList.add('menu'); s.classList.remove('out');
    document.querySelectorAll('.lvl').forEach(b => b.classList.toggle('here', +b.dataset.level === this.level));
    this.hadLock = false; document.exitPointerLock && document.exitPointerLock();
  }
  hideLevels() {
    this.inMenu = false;
    const s = $('#start'); s.classList.add('out'); setTimeout(() => { if (!this.inMenu) s.style.display = 'none'; }, 900);
    this.audio.ctx && this.audio.ctx.resume(); this.audio.rec && this.audio.rec.el.play().catch(() => {});
    if (this.state === 'dead') $('#dead').classList.add('on'); else { this.hadLock = false; this.lock(); }
  }
  pickLevel(level) {
    this.hideLevels();
    this.startLevel(level);
    this.hadLock = false; this.lock();
  }
  restart(first, atBoss) {
    for (const e of this.enemies) e.dispose();
    for (const f of this.flocks) f.dispose();
    if (this.boss) { this.boss.dispose(); this.boss = null; }
    this.won = false; this.wonShown = false; $('#won').classList.remove('on');
    this.enemies = []; this.flocks = []; this.bolts.clear(); this.fx.parts.clear(); this.fx.flashes.clear();
    if (!(atBoss && this.ck)) this.picks = [];
    else this.picks = this.ck.picks.slice();
    this.player.def = buildDef(SHIPS.interceptor, this.picks); this.refits();
    this.picking = false; $('#pick').classList.remove('on');
    const sp = this.spawnPoint();
    this.player.reset(sp, new THREE.Quaternion().setFromRotationMatrix(tm.lookAt(sp, V(0, 0, 0), V(0, 1, 0))));
    this.camQ.copy(this.player.aim);
    this.wave = 0; this.clearedWave = 0; this.pickedWave = 0; this.spawnQ = []; this.spearGap = 3; this.score = 0; this.kills = 0; this.waveT = first ? 3.5 : 2.5; this.target = null; this.lead = null;
    this.state = 'play'; this.playing = true; this.deadT = 0; this.runT = 0;
    $('#dead').classList.remove('on');
    $('#score').textContent = '0';
    this.audio.setMood('light', first ? 4 : 2);
    this.warp = false; this.railK = 0; this.railCool = 0; this.passT = 0;
    this.lock();
    this.jumpT = 0; this.heat = 0;
    if (atBoss && this.ck && this.ck.sector === 2) {
      this.score = this.ck.score; this.kills = this.ck.kills; this.runT = this.ck.runT; $('#score').textContent = this.score;
      this.arrive(true);
      // the checkpoint in the well: straight back to the geode
      if (this.ck.boss) { this.wave = 7; this.clearedWave = 7; this.pickedWave = 7; this.waveT = 3; }
      return;
    }
    if (this.sector !== 1) this.setSector(1);
    if (atBoss && this.ck) {
      // the checkpoint: straight back to the leviathan, with the score you brought to it
      this.wave = 3; this.clearedWave = 3; this.pickedWave = 3; this.waveT = 2; this.score = this.ck.score; this.kills = this.ck.kills; this.runT = this.ck.runT;
      $('#score').textContent = this.score;
      return;
    }
    this.ck = null;
    this.banner('THE SEAM', 'Hold the rings', 3.2);
  }
  banner(head, sub, t = 2.6) {
    const b = $('#banner'); b.querySelector('.b-head').textContent = head; b.querySelector('.b-sub').textContent = sub || '';
    b.classList.remove('on'); void b.offsetWidth; b.classList.add('on');
    clearTimeout(this._bT); this._bT = setTimeout(() => b.classList.remove('on'), t * 1000);
  }
  nextWave() {
    this.wave++;
    const n = this.wave, P = this.player;
    if (n === 4 && !this.won) return this.spawnBoss();
    if (this.sector === 2) return n === 8 ? this.spawnGeode() : this.wellWave(n - 4);
    const flocks = n >= 3 ? 2 : 1, size = [0, 40, 50, 40][Math.min(3, n)] || 46, fighters = n >= 2 ? Math.min(4, n - 1) : 0, drones = 0;
    this.fireScale = Math.max(0.8, 1 - n * 0.04);
    this.banner('WAVE ' + n, flocks > 1 ? flocks + ' swarms rising' : 'The swarm is rising');
    for (let fi = 0; fi < flocks; fi++) {
      const dir = P.forward.clone().applyAxisAngle(V(0, 1, 0), (fi - (flocks - 1) / 2) * 1.1 + (Math.random() - 0.5) * 0.5).normalize();
      const c = P.pos.clone().addScaledVector(dir, 2400 + Math.random() * 1200);
      this.flocks.push(new Flock(this.scene, size, c, { hue: [0.47, 0.53, 0.42][fi % 3], speed: 200 + n * 10, aggression: 0.65 + n * 0.15 }));
    }
    this.sfx.play('insectoid', { vol: 0.55, rate: 0.85 });
    if (fighters) setTimeout(() => this.sfx.play('roar', { vol: 0.35, rate: 0.7, lp: 1800 }), 700);
    this.setWarp(false);
    const groups = 1 + Math.min(3, Math.floor(n / 2));
    const fwd = P.forward.clone();
    for (let gi = 0; gi < groups; gi++) {
      const dir = fwd.clone().applyAxisAngle(V(0, 1, 0), (Math.random() - 0.5) * 2.4).add(V(0, (Math.random() - 0.5) * 0.5, 0)).normalize();
      const c = P.pos.clone().addScaledVector(dir, 2200 + Math.random() * 1300);
      const nd = Math.round(drones / groups), nf = Math.round(fighters / groups);
      for (let i = 0; i < nd + nf; i++) {
        const type = i < nf ? 'fighter' : 'drone';
        this.spawnQ.push({ t: (i * 120 + gi * 900) / 1000, type, pos: c.clone().add(new THREE.Vector3().randomDirection().multiplyScalar(30 + Math.random() * 60)) });
      }
    }
  }
  // a point inside the planet's shadow, closest to the battle (scene coords)
  nightPoint() {
    if (!this._night) {
      const u = tv2.copy(ARENA).addScaledVector(SUN_DIR, -ARENA.dot(SUN_DIR)).normalize();
      this._night = SUN_DIR.clone().multiplyScalar(-7000).addScaledVector(u, 4500).sub(ARENA);
    }
    return this._night;
  }
  sunlit(p) { return this.world.occludesSun(tv3.copy(p).add(ARENA)) ? 0 : 1; }
  bossHooks() {
    if (this._bw) return this._bw;
    const P = this.player, B = () => this.boss;
    return (this._bw = {
      player: P,
      flockCount: () => this.flocks.filter(f => !f.dead).length,
      brood: (pos, n) => {
        const f = new Flock(this.scene, n, pos.clone(), { hue: 0.5 + (Math.random() - 0.5) * 0.08, speed: 235, aggression: 0.9 });
        this.flocks.push(f);
        this.fx.flashes.add(pos, { size: 160, grow: 1.5, life: 0.8, color: new THREE.Color(0.4, 2.2, 2.0) });
        this.sfx.play('insectoid', { vol: 0.7, rate: 0.75, pan: this.pan(pos) });
      },
      onWindup: kind => {
        const p = B().pos;
        if (kind === 'lunge') { this.sfx.play('roar', { vol: 0.9, rate: 0.6, pan: this.pan(p) }); this.shake = Math.max(this.shake, 0.4); }
        else if (kind === 'volley') this.sfx.play('whale_mid', { vol: 0.55, rate: 1.15, pan: this.pan(p) });
        else this.sfx.play('whale_ans', { vol: 0.6, rate: 0.9, pan: this.pan(p) });
      },
      onSpore: pos => {
        this.fx.flashes.add(pos, { size: 90, grow: 1.2, life: 0.5, color: new THREE.Color(0.6, 2.6, 2.4) });
        this.sfx.play('ethereal', { vol: 0.5, rate: 1.6, pan: this.pan(pos) }); this.sfx.play('pulse', { vol: 0.5, rate: 0.5, pan: this.pan(pos) });
      },
      onLunge: () => { this.sfx.play('vortex', { vol: 0.9, rate: 0.6 }); this.sfx.play('fly_pass', { vol: 0.8, rate: 0.55 }); },
      onBody: (dmg, v) => { this.hurt(dmg, v); this.shake = Math.max(this.shake, dmg > 30 ? 1.1 : 0.5); if (dmg > 30) this.sfx.play('boom1', { vol: 0.8, rate: 0.6 }); },
      onSporeHit: (dmg, v, p) => { explode(this.fx, p.clone(), 0.4, new THREE.Vector3(), new THREE.Color(0.6, 2.6, 2.4)); this.hurt(dmg, v); },
      onCall: (name, p) => {
        const d = p.distanceTo(P.pos);
        this.sfx.play(name, { vol: Math.min(0.85, 900 / Math.max(300, d)), rate: 0.85 + Math.random() * 0.2, pan: this.pan(p), lp: d > 2500 ? 1400 : 0 });
      },
      onPhase: () => {
        this.banner('', 'The heart is open', 2.4);
        this.sfx.play('roar', { vol: 1, rate: 0.5 }); this.sfx.play('giant', { vol: 0.8, rate: 0.7 });
        this.shake = Math.max(this.shake, 0.9);
        P.shield = P.def.shield; // a breath before the worst of it
      },
      onDeathBlast: (p, big) => {
        explode(this.fx, p, big ? 6 : 1.6, new THREE.Vector3(), big ? new THREE.Color(3, 1.2, 2.4) : new THREE.Color(0.6, 2.6, 2.4));
        this.lights.flash(p, big ? 4e6 : 4e5, big ? 1.6 : 0.5, big ? 0xff9ad0 : 0x80ffe8, big ? 4000 : 1500);
        const d = p.distanceTo(P.pos);
        this.sfx.play(big ? 'boom1' : ['boom2', 'boom3'][(Math.random() * 2) | 0], { vol: Math.min(1, 1600 / Math.max(400, d)) * (big ? 1 : 0.6), rate: big ? 0.45 : 0.6 + Math.random() * 0.2, pan: this.pan(p) });
        if (big) { this.sfx.play('whale_lo', { vol: 1, rate: 0.6 }); this.shake = Math.max(this.shake, 1.3); this.slowmo = 0.45; }
      },
      onDead: () => this.victory(),
    });
  }
  victory() {
    this.won = true;
    // the swarm dies with its mother
    for (const f of this.flocks) for (let i = 0; i < f.n; i++) if (f.alive[i]) this.killMote(f, i, true);
    this.audio.setMood('victory', 2.5);
    this.score += 2500; $('#score').textContent = this.score;
    setTimeout(() => this.showWon(false), 5000);
  }
  // ---- sectors: 1 the ring of the gas giant, 2 the well: a black hole and its disk
  setSector(n) {
    this.sector = n;
    const W = this.world, well = n === 2;
    W.root.visible = !well; W.sky.visible = !well; W.setDebris(!well);
    this.bh.on = well;
    if (well) this.bh.bake(this.renderer, W, this.quality === 'high' ? 1536 : 1024);
    if (this.player) { this.player.momentum = well; this.player.extAcc.set(0, 0, 0); }
    this.rocks = well ? (this._noRocks || (this._noRocks = new Rocks([]))) : this.ringRocks;
    this.heat = 0;
    W.dustMat.uniforms.uAmt.value = 0.3;
    // the disk lights everything: warm, from the hole's direction, and a hot glow from below
    W.sun.color.set(well ? 0xffcf9a : 0xfff1de);
    W.planetshine.color.set(well ? 0x3a2a24 : 0x6a7c90); W.planetshine.groundColor.set(well ? 0x7a4422 : 0x1b130d); W.planetshine.intensity = well ? 0.45 : 0.12;
    // the disk is a huge bright surface: a gentler bloom, or it floods the frame
    this.bloom.strength = well ? 0.4 : 0.7; this.bloom.threshold = well ? 1.3 : 0.82;
    this.light = 1;
  }
  get sunDir() { return this.sector === 2 ? (this._bhDir || (this._bhDir = new THREE.Vector3())).copy(BH_POS).sub(this.player.pos).normalize() : SUN_DIR; }
  // the jump: cruise spools to full, the sky whites out, and you come out somewhere else
  jump() {
    if (this.jumpT > 0 || this.sector !== 1) return;
    $('#won').classList.remove('on'); this.wonShown = false;
    this.jumpT = 3.2; this.warp = true;
    this.sfx.play('techrise', { vol: 0.6, rate: 0.6 }); this.sfx.play('vortex', { vol: 1, rate: 0.75 });
    setTimeout(() => this.sfx.play('vortex', { vol: 0.8, rate: 1.2 }), 1400);
    this.audio.setMood('silence', 2.5);
    this.hadLock = false; this.lock();
  }
  arrive(fromCk) {
    const P = this.player;
    this.setSector(2);
    this.wellModels = loadWellModels(this.world.hwEnv); loadGeode();
    for (const f of this.flocks) f.dispose(); this.flocks = [];
    for (const e of this.enemies) e.dispose(); this.enemies = [];
    if (this.boss) { this.boss.dispose(); this.boss = null; }
    this.bolts.clear();
    // out beyond the disk's rim, a little above its plane, with the galaxy's core behind the hole
    const sp = this.wellSpawn(), q = new THREE.Quaternion().setFromRotationMatrix(tm.lookAt(sp, BH_POS.clone().add(V(0, -0.15 * BH_RS, 0)), V(0, 1, 0)));
    const hull = P.hull, shield = P.shield;
    P.reset(sp, q); this.camQ.copy(P.aim);
    if (!fromCk) { P.hull = hull; P.shield = shield; P.warpK = 1; P.vel.multiplyScalar(6); }
    this.warp = false; this.jumpT = 0; this.won = false;
    this.wave = 4; this.clearedWave = 4; this.pickedWave = fromCk ? 4 : 0; this.waveT = fromCk ? 5 : 16;
    this.grade.uniforms.uFlash.value = fromCk ? 0 : 0.9;
    this.audio.setMood('well', fromCk ? 2 : 1.5);
    if (!fromCk) {
      this.sfx.play('humdown', { vol: 0.7, rate: 0.7 }); this.sfx.play('boom2', { vol: 0.4, rate: 0.4 });
      this.shake = Math.max(this.shake, 0.8);
      setTimeout(() => this.banner('THE WELL', 'everything falls', 6), 1200);
      this.ck = { sector: 2, score: this.score, kills: this.kills, runT: this.runT, picks: this.picks.slice() };
    }
  }
  // gravity, the disk's heat, and the horizon
  wellStep(dt) {
    const P = this.player, r = P.pos.distanceTo(BH_POS), rs = r / BH_RS;
    gravityAt(tv.copy(P.pos).sub(BH_POS), this.grav);
    this.pull = this.grav.length();
    P.extAcc.copy(this.grav);
    // the disk: a sheet of plasma at millions of degrees. Skim it and the hull cooks
    const y = Math.abs(P.pos.y - BH_POS.y), rr = Math.hypot(P.pos.x - BH_POS.x, P.pos.z - BH_POS.z) / BH_RS;
    const inDisk = rr > DISK_IN * 0.92 && rr < DISK_OUT && y < 140 + rr * 8;
    this.heat = Math.max(0, Math.min(1.2, this.heat + (inDisk ? dt * 0.9 : -dt * 0.5)));
    if (inDisk) { this.hurt(dt * (30 + 90 * Math.max(0, 1 - (rr - DISK_IN) / 6)), null); this.shake = Math.max(this.shake, 0.25); }
    // too deep and nothing gets out; at the horizon, nothing is left
    if (rs < 1.06) this.hurt(9999, null);
    else if (rs < 1.7) this.hurt(dt * 60 * (1.7 - rs), null);
    this.latched = 0;
    this.outside = rs > 40;
    if (this.outside) P.vel.addScaledVector(tv.copy(P.pos).sub(BH_POS).normalize(), -Math.min(400, (rs - 40) * BH_RS * 0.2 + 60) * dt);
  }
  wellSpawn() { return V(0.29, 0, 0.957).multiplyScalar(19 * BH_RS).add(V(0, 3.6 * BH_RS, 0)); }
  // the end of the road, for now: the well is quiet too
  finale() {
    this.won = true;
    this.audio.setMood('victory', 2.5);
    this.score += 4000; $('#score').textContent = this.score;
    setTimeout(() => this.showWon(true), 3500);
  }
  showWon(final) {
    if (!this.won || this.player.dead) return;
    $('#w-score').textContent = this.score; $('#w-kills').textContent = this.kills;
    $('#w-time').textContent = Math.floor(this.runT / 60) + ':' + String(Math.floor(this.runT % 60)).padStart(2, '0');
    $('#won').classList.toggle('final', !!final);
    $('#won .d-head').textContent = final ? 'THE WELL IS QUIET' : 'THE SEAM IS QUIET';
    $('#won').classList.add('on'); this.wonShown = true; this.firing = false; document.exitPointerLock && document.exitPointerLock();
  }
  // refit: one of three, between waves; time stands still while you choose
  showPick() {
    this.offerList = offer(this.picks);
    if (!this.offerList.length) return;
    const box = $('#pick-cards'); box.innerHTML = '';
    this.offerList.forEach((u, i) => {
      const c = document.createElement('button'); c.className = 'card k-' + u.kind;
      c.innerHTML = `<div class="c-key">${i + 1}</div><div class="c-kind">${{ rail: 'RAILGUN', gun: 'CANNON', def: 'HULL & SHIELD', fly: 'FLIGHT' }[u.kind]}</div><div class="c-name">${u.name}${u.max > 1 ? ' <span>' + ROMAN[u.level] + '</span>' : ''}</div><div class="c-text">${u.text}</div>`;
      c.addEventListener('click', () => this.choose(i));
      box.appendChild(c);
    });
    this.picking = true; this.firing = false; this.railHeld = false; this.keys = {};
    $('#pick .pk-head').textContent = this.bonusPicks > 0 || this._bonusRun ? 'REFIT · ' + (3 - this.bonusPicks) + ' OF 3' : 'REFIT';
    this._bonusRun = this.bonusPicks > 0;
    $('#banner').classList.remove('on');
    $('#pick').classList.add('on');
    document.exitPointerLock && document.exitPointerLock();
    this.sfx.play('ui_lock', { vol: 0.3, rate: 0.8 }); this.sfx.play('humdown', { vol: 0.25, rate: 1.3 });
  }
  choose(i) {
    const u = this.offerList && this.offerList[i]; if (!this.picking || !u) return;
    const P = this.player, old = P.def;
    this.picks.push(u.id);
    P.def = buildDef(SHIPS.interceptor, this.picks);
    P.hull = Math.min(P.def.hull, P.hull + Math.max(0, P.def.hull - old.hull)); P.shield = P.def.shield;
    this.picking = false; $('#pick').classList.remove('on'); this.waveT = Math.max(this.waveT, 2.5);
    this.sfx.play('techrise', { vol: 0.45, rate: 1.1 }); this.sfx.play('rail_charge', { vol: 0.2, rate: 1.6 });
    this.banner('', u.name + (u.max > 1 ? ' ' + ROMAN[u.level] : ''), 1.6);
    this.refits();
    if (this.bonusPicks > 0) { this.bonusPicks--; this.showPick(); return; }
    this.hadLock = false; this.lock();
  }
  refits() {
    const c = {}; for (const id of this.picks) c[id] = (c[id] || 0) + 1;
    $('#p-refits').textContent = Object.keys(c).length ? 'Refits: ' + Object.entries(c).map(([id, n]) => UPGRADES.find(u => u.id === id).name + (n > 1 ? ' ' + ROMAN[n] : '')).join(' · ') : '';
  }
  // arc slug: the rail's impact bursts through the swarm around it
  arcBurst(p) {
    const r = this.player.def.rail.arc; if (!r) return;
    let n = 0;
    for (const f of this.flocks) for (let i = 0; i < f.n; i++) if (f.alive[i] && f.posOf(i, tv3).distanceToSquared(p) < r * r) { this.killMote(f, i, n++ > 2); }
    this.fx.flashes.add(p, { size: r * 0.5, grow: 3, life: 0.35, color: new THREE.Color(0.8, 1.8, 4), ring: true });
    this.fx.flashes.add(p, { size: r * 0.4, grow: 0.5, life: 0.25, color: new THREE.Color(1.2, 2.2, 4.5) });
    if (n) this.sfx.play('boom2', { vol: 0.45, rate: 1.5 });
  }
  // the well's waves: things that live around the hole (well.js)
  wellWave(k) {
    const P = this.player;
    if (k === 1) this.audio.setMood('well_fight', 3);
    this.fireScale = Math.max(0.75, 0.95 - k * 0.06);
    this.banner('WAVE ' + k, k === 1 ? 'SHIFT · fall   release · slingshot' : '', k === 1 ? 4 : 2.6);
    this.setWarp(false);
    const plan = [null, { trains: [4], pairs: 1, brood: [] }, { trains: [3], pairs: 2, brood: [9] }, { trains: [4, 3], pairs: 1, brood: [9, 9] }][Math.min(3, k)];
    const fwd = P.forward.clone(), now = this.time;
    this.spawnPending = (this.spawnPending || 0) + 1;
    this.wellModels.then(M => {
      this.spawnPending--;
      if (this.state !== 'play' || this.sector !== 2) return;
      const side = new THREE.Vector3().crossVectors(fwd, V(0, 1, 0)).normalize();
      plan.trains.forEach((n, i) => this.spawnQ.push({ t: 0.6 + i * 5, fn: () => {
        // they come in from far off, already at speed, across your bow
        const fwd = P.forward.clone(), side = new THREE.Vector3().crossVectors(fwd, V(0, 1, 0)).normalize();
        const from = P.pos.clone().addScaledVector(fwd, 3200).addScaledVector(side, (i % 2 ? -1 : 1) * 2200).add(V(0, (Math.random() - 0.5) * 900, 0));
        const dir = P.pos.clone().sub(from).normalize();
        for (const e of makeTrain(this.scene, M.scythe, n, from, dir, this.time)) this.enemies.push(e);
        this.sfx.play('fly_pass', { vol: 0.5, rate: 0.6, pan: this.pan(from) });
      } }));
      for (let i = 0; i < plan.pairs; i++) {
        const mid = P.pos.clone().addScaledVector(fwd, 1700 + i * 500).addScaledVector(side, (i - (plan.pairs - 1) / 2) * 1600).add(V(0, (Math.random() - 0.5) * 500, 0));
        for (const e of makePair(this.scene, M.lantern, mid, P.pos.clone().sub(mid).normalize())) { this.enemies.push(e); this.spawnFx(e.pos, new THREE.Color(1.6, 0.8, 4)); }
        this.sfx.play('ethereal', { vol: 0.5, rate: 0.7, pan: this.pan(mid) });
      }
      plan.brood.forEach((n, i) => this.spawnQ.push({ t: 3 + i * 7, fn: () => this.broodCloud(P.pos.clone().addScaledVector(P.forward, -1400).addScaledVector(side, (i ? -1 : 1) * 900).add(V(0, 500, 0)), n) }));
    });
  }
  broodCloud(pos, n) {
    this.spawnPending = (this.spawnPending || 0) + 1;
    this.wellModels.then(M => {
      this.spawnPending--;
      if (this.state !== 'play' || this.sector !== 2) return;
      // a loose cloud that keeps together: shoot into it early for chains
      const hold = new THREE.Vector3().randomDirection().multiplyScalar(230);
      for (let i = 0; i < n; i++) {
        const b = new Brood(this.scene, M.brood.clone());
        b.hold.copy(hold).add(tv.randomDirection().multiplyScalar(25 + Math.random() * 45));
        b.pos.copy(pos).add(tv.randomDirection().multiplyScalar(20 + Math.random() * 60));
        b.vel.copy(tv.randomDirection().multiplyScalar(120));
        b.trail.reset(b.pos);
        this.enemies.push(b);
      }
      this.spawnFx(pos, new THREE.Color(3, 1.4, 0.3));
      this.sfx.play('insectoid', { vol: 0.6, rate: 1.25, pan: this.pan(pos) });
    });
  }
  spawnFx(pos, col) {
    this.fx.flashes.add(pos, { size: 30, grow: 0.3, life: 0.6, color: col });
    this.fx.flashes.add(pos, { size: 8, grow: 7, life: 0.6, color: col.clone().multiplyScalar(0.5), ring: true });
  }
  // the geode: a cell the size of a city block, riding an orbit over the disk ahead of you
  spawnGeode() {
    const P = this.player;
    // a few kilometres off, between you and the hole, on an orbit of its own
    const rel = P.pos.clone().sub(BH_POS), rr = Math.hypot(rel.x, rel.z), az0 = Math.atan2(rel.z, rel.x);
    const R = THREE.MathUtils.clamp(rr - 1500, 6 * BH_RS, 22 * BH_RS), az = az0 + 3000 / R;
    const H = Math.sign(rel.y || 1) * THREE.MathUtils.clamp(Math.abs(rel.y) - 400, 1.0 * BH_RS, 3 * BH_RS);
    const pos = V(Math.cos(az) * R, H, Math.sin(az) * R).add(BH_POS);
    this.ck = { sector: 2, boss: true, score: this.score, kills: this.kills, runT: this.runT, picks: this.picks.slice() };
    this.spawnPending = (this.spawnPending || 0) + 1;
    loadGeode().then(parts => {
      this.spawnPending--;
      if (this.state !== 'play' || this.sector !== 2) return;
      this.boss = new Geode(this.scene, parts, pos, this.world.hwEnv);
      this.setWarp(false);
      this.audio.setMood('boss2', 3);
      this.banner('THE GEODE', '', 4);
      this.sfx.play('giant', { vol: 0.9, rate: 0.75 }); setTimeout(() => this.sfx.play('ethereal', { vol: 0.8, rate: 0.5 }), 900);
      this.shake = Math.max(this.shake, 0.5);
    });
  }
  geodeHooks() {
    if (this._gw) return this._gw;
    const P = this.player, B = () => this.boss;
    return (this._gw = {
      player: P,
      broodCount: () => this.enemies.filter(e => e.type === 'brood' && !e.dead).length,
      brood: (pos, n) => this.broodCloud(pos, n),
      onWindup: kind => {
        const p = B().pos;
        if (kind === 'beam') { this.sfx.play('techrise', { vol: 0.8, rate: 0.45, pan: this.pan(p) }); this.sfx.play('vortex', { vol: 0.6, rate: 0.6 }); }
        else if (kind === 'seeds') this.sfx.play('ethereal', { vol: 0.5, rate: 1.3, pan: this.pan(p) });
        else this.sfx.play('insectoid', { vol: 0.6, rate: 0.8, pan: this.pan(p) });
      },
      onSeed: p => this.sfx.play('pulse', { vol: 0.5, rate: 0.45, pan: this.pan(p) }),
      onBeamHit: (n, dir) => this.beamHurt(n, dir),
      onSeedHit: (n, v, p) => { this.hurt(n, v); explode(this.fx, p.clone(), 0.4, null, new THREE.Color(3, 1.4, 0.3)); },
      onBody: (n, v) => this.hurt(n, v),
      onPhase: n => {
        if (n === 2) { this.banner('', 'THE MAW IS OPEN', 2.6); this.sfx.play('roar', { vol: 0.8, rate: 0.5 }); }
        else { this.banner('', 'IT’S GOING FOR THE HOLE · STOP IT FEEDING', 3.2); this.sfx.play('giant', { vol: 1, rate: 0.6 }); this.shake = Math.max(this.shake, 0.8); }
      },
      onFeed: () => { this.banner('', 'IT FED', 2); this.sfx.play('humdown', { vol: 0.9, rate: 0.5 }); },
      onDeathBlast: (p, big) => {
        explode(this.fx, p, big ? 6 : 1.8, new THREE.Vector3(), big ? new THREE.Color(1.2, 2.6, 4) : new THREE.Color(3, 1.4, 0.4));
        this.lights.flash(p, big ? 4e6 : 4e5, big ? 1.6 : 0.5, big ? 0x9fe0ff : 0xffb060, big ? 4000 : 1500);
        const d = p.distanceTo(P.pos);
        this.sfx.play(big ? 'boom1' : ['boom2', 'boom3'][(Math.random() * 2) | 0], { vol: Math.min(1, 1600 / Math.max(400, d)) * (big ? 1 : 0.6), rate: big ? 0.45 : 0.6 + Math.random() * 0.2, pan: this.pan(p) });
        if (big) {
          this.sfx.play('giant', { vol: 1, rate: 0.5 }); this.shake = Math.max(this.shake, 1.3); this.slowmo = 0.45;
          // its brood die with it
          for (const e of this.enemies) if (!e.dead && e.type === 'brood') this.kill(e);
        }
      },
      onDead: () => this.finale(),
    });
  }
  nearMiss() {
    const P = this.player;
    this.sfx.play('pass1', { vol: 0.7, rate: 1.15 }); this.sfx.play('pass3', { vol: 0.4, rate: 0.8 });
    this.shake = Math.max(this.shake, 0.45); this.slowmo = 0.45;
    if (P.def.nerve) { P.shield = Math.min(P.def.shield, P.shield + P.def.nerve); P.boostE = 1; P.boostLock = 0; }
    this.score += 5 * Math.max(1, this.wave); $('#score').textContent = this.score;
    this.banner('', 'NEAR MISS  +' + 5 * Math.max(1, this.wave), 1.1);
  }
  // continuous damage (beams): no camera kick every frame, just a steady burn
  beamHurt(n, dir) {
    const P = this.player; if (P.dead) return;
    const res = P.damage(n);
    this.shake = Math.max(this.shake, 0.35);
    this.grade.uniforms.uFlash.value = Math.max(this.grade.uniforms.uFlash.value, 0.05);
    this.sfx.play(res.hull > 0 ? 'boom3' : 'shield_hit', { vol: 0.4, rate: 1.6, minGap: 0.18 });
    if (dir) { tv.copy(dir).negate().transformDirection(this.camera.matrixWorldInverse); this.hud.damageFrom(Math.atan2(-tv.y, tv.x)); }
    if (P.hull <= 0) this.die();
  }
  // the mother of the swarm: wakes far out, ahead, and comes to you
  spawnBoss() {
    const P = this.player;
    const dir = P.forward.clone().setY(0).normalize().applyAxisAngle(V(0, 1, 0), (Math.random() - 0.5) * 0.8);
    const pos = P.pos.clone().addScaledVector(dir, 4200).add(V(0, 500, 0));
    this.ck = { score: this.score, kills: this.kills, runT: this.runT, picks: this.picks.slice() };
    this.boss = new Leviathan(this.scene, this.levParts, pos, this.world.hwEnv);
    this.setWarp(false);
    this.audio.setMood('boss', 3);
    this.banner('LEVIATHAN', '', 4);
    this.sfx.play('giant', { vol: 0.9, rate: 0.55 }); setTimeout(() => this.sfx.play('whale_lo', { vol: 0.9, rate: 0.8 }), 900);
    this.shake = Math.max(this.shake, 0.6);
  }
  spawn(type, pos) {
    if (this.state !== 'play') return;
    const def = ENEMIES[type], mc = this._mcache || (this._mcache = {});
    const make = m => {
      mc[type] = m;
      if (this.state !== 'play') return;
      if (this.rocks.near(pos, def.radius * 2)) pos.y += 60;
      const e = new Enemy(this.scene, type, def, m.clone());
      e.place(pos, this.player.pos);
      this.enemies.push(e);
      this.fx.flashes.add(pos, { size: 14, grow: 0.2, life: 0.5, color: new THREE.Color(1.2, 4, 1.4) });
      this.fx.flashes.add(pos, { size: 4, grow: 6, life: 0.5, color: new THREE.Color(0.6, 1.8, 0.7), ring: true });
    };
    if (mc[type]) make(mc[type]); else { this.spawnPending = (this.spawnPending || 0) + 1; shipModel(def.model, def.len, def.rotY).then(m => { this.spawnPending--; make(m); }); }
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
    this.sfx.play('auto', { vol: 0.34, rate: 0.92, jitter: 0.07 });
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
    const snd = e.def.snd || (e.type === 'drone' ? ['pulse', 1.7] : ['beam_tr', 0.75]);
    if (d < 1400) this.sfx.play(snd[0], { vol: 0.22 * Math.min(1, 220 / d), rate: snd[1], pan: this.pan(m), minGap: 0.05, lp: 2400 });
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
        if (e.dead || e.latched || !seg(e.pos, e.def.radius)) continue;
        e.hp -= b.dmg; e.hitT = 0.1;
        sparks(this.fx, b.p.clone(), b.v.clone().normalize().negate(), 6, b.col.clone().multiplyScalar(0.8));
        this.hud.hit(e.hp <= 0);
        this.sfx.play('shield_hit', { vol: 0.1, rate: 2.4, minGap: 0.04 });
        if (e.hp <= 0) this.kill(e);
        return true;
      }
      if (this.boss) {
        const h = this.boss.hitSegment(b.prev, b.p);
        if (h) { this.hitBoss(h, b.dmg, b.v, false); return true; }
      }
      for (const f of this.flocks) {
        const i = f.hitSegment(b.prev, b.p, b.team === 0 ? 7 : 4); if (i < 0) continue;
        sparks(this.fx, b.p.clone(), b.v.clone().normalize().negate(), 4, new THREE.Color(0.6, 3, 2.4));
        if (f.damage(i, b.dmg)) this.killMote(f, i); else this.sfx.play('shield_hit', { vol: 0.07, rate: 2.6, minGap: 0.05 });
        this.hud.hit(!f.alive[i]);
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
    if (res.hull > 0) this.sfx.play('boom3', { vol: 0.55, rate: 1.5, minGap: 0.08 });
    else this.sfx.play('shield_hit', { vol: 0.4, rate: 1.1, minGap: 0.06 });
    if (this.warp) this.setWarp(false);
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
    const big = e.type === 'fighter' || !!e.def.big;
    const tint = { drone: new THREE.Color(0.8, 1.6, 0.5), lantern: new THREE.Color(2, 0.9, 4.5), brood: new THREE.Color(3, 1.4, 0.3), scythe: new THREE.Color(2.2, 1.6, 3.4) }[e.type] || null;
    explode(this.fx, e.pos.clone(), e.type === 'lantern' ? 2.2 : big ? 1.5 : e.type === 'brood' ? 0.6 : 0.9, e.vel.clone().multiplyScalar(0.3), tint);
    this.lights.flash(e.pos, big ? 6e4 : 3e4, big ? 0.6 : 0.4, e.type === 'lantern' ? 0xb08cff : big ? 0xff9a5a : 0xc8ff9a, 400);
    const d = e.pos.distanceTo(this.player.pos);
    const v = Math.min(0.9, 260 / Math.max(80, d));
    this.sfx.play(big ? 'boom1' : 'boom2', { vol: v, pan: this.pan(e.pos), rate: big ? 0.9 : 1.15, lp: d > 800 ? 1200 : 0 });
    this.sfx.play('alien_death', { vol: v * 0.6, pan: this.pan(e.pos), rate: big ? 0.75 : 1.2, minGap: 0.1 });
    this.shake = Math.max(this.shake, Math.min(0.5, 60 / Math.max(30, d)));
    e.dispose();
    // a brood cell bursts and sets off the ones beside it
    if (e.type === 'brood') {
      this.fx.flashes.add(e.pos, { size: 20, grow: 6, life: 0.35, color: new THREE.Color(3, 1.4, 0.3), ring: true });
      let n = 0;
      for (const o of this.enemies) if (!o.dead && o.type === 'brood' && !o._pop && o.pos.distanceTo(e.pos) < 120) {
        o._pop = true; n++;
        this.spawnQ.push({ t: 0.07 + n * 0.05, fn: () => { if (!o.dead) { o.hp = 0; this.kill(o); } } });
      }
      if (n >= 2 && !e._pop) this.banner('', 'CHAIN  ×' + (n + 1), 1);
    }
  }
  // a hit on the leviathan: weak points take it, the armoured hide shrugs it off
  hitBoss(h, dmg, v, rail) {
    const B = this.boss, nrm = v.clone().normalize().negate();
    if (h.k < 0 || !B.weak[h.k].open) {
      sparks(this.fx, h.p.clone(), nrm, rail ? 14 : 3, new THREE.Color(1.2, 1.4, 1.6));
      this.sfx.play('shield_hit', { vol: rail ? 0.4 : 0.05, rate: rail ? 0.6 : 3, minGap: 0.06 });
      return;
    }
    const well = this.sector === 2;
    const r = B.damage(h.k, h.body ? dmg * 0.6 : dmg, well ? this.geodeHooks() : this.bossHooks());
    const col = B.weak[h.k].color.clone();
    sparks(this.fx, h.p.clone(), nrm, rail ? 26 : 6, col);
    this.hud.hit(r === 'burst' || r === 'kill');
    this.score += Math.round(dmg * 0.2); $('#score').textContent = this.score;
    this.sfx.play('alien_death', { vol: rail ? 0.6 : 0.12, rate: rail ? 0.7 : 1.5 + Math.random() * 0.3, minGap: 0.07, pan: this.pan(h.p) });
    if (r === 'burst') {
      explode(this.fx, h.p.clone(), 3, new THREE.Vector3(), col);
      this.lights.flash(h.p, 2e6, 0.8, 0x80e8ff, 2500);
      this.sfx.play('boom1', { vol: 0.9, rate: 0.55 }); this.sfx.play(well ? 'ethereal' : 'whale_hi', { vol: 1, rate: 0.7 });
      this.shake = Math.max(this.shake, 0.8);
      this.score += 500; $('#score').textContent = this.score;
    }
    if (r === 'kill') { this.sfx.play(well ? 'giant' : 'roar', { vol: 1, rate: 0.45 }); this.shake = Math.max(this.shake, 1); }
  }
  killMote(f, i, quiet) {
    const p = f.posOf(i, new THREE.Vector3()), v = f.velOf(i, new THREE.Vector3()).multiplyScalar(0.3);
    f.kill(i);
    this.kills++; this.score += 2 * Math.max(1, this.wave); $('#score').textContent = this.score;
    explode(this.fx, p, 0.35, v, new THREE.Color(0.5, 2.2, 1.8));
    const d = p.distanceTo(this.player.pos);
    if (!quiet) this.sfx.play('alien_death', { vol: Math.min(0.5, 120 / Math.max(60, d)), rate: 1.6 + Math.random() * 0.4, pan: this.pan(p), minGap: 0.05 });
  }
  die() {
    const P = this.player;
    P.dead = true; P.obj.visible = false;
    for (const t of P.trails) t.intensity = 0;
    explode(this.fx, P.pos.clone(), 2.2, P.vel.clone().multiplyScalar(0.2));
    this.lights.flash(P.pos, 1e5, 1.0, 0xffa060, 500);
    this.sfx.play('boom1', { vol: 1, rate: 0.7 }); this.sfx.play('boom2', { vol: 0.8, rate: 0.6 });
    if (this.railSnd) { this.railSnd.g.gain.value = 0; this.railSnd = null; }
    this.shake = 1.2;
    this.state = 'dead'; this.deadT = 0; this.firing = false;
    this.audio.setMood('awe', 3);
    const deathN = this.deathN = (this.deathN || 0) + 1;
    setTimeout(() => {
      if (this.state !== 'dead' || this.inMenu || this.deathN !== deathN) return; // retried or left meanwhile
      $('#dead').classList.toggle('boss', !!this.ck);
      $('#d-boss').textContent = this.ck && this.ck.sector === 2 && !this.ck.boss ? 'Back to the Well' : 'Face it again';
      $('#d-wave').textContent = this.wave > 4 ? this.wave - 4 : this.wave; $('#d-score').textContent = this.score; $('#d-kills').textContent = this.kills;
      $('#dead').classList.add('on'); document.exitPointerLock && document.exitPointerLock();
    }, 1800);
  }

  setWarp(on) {
    if (on === !!this.warp) return;
    if (on && (this.enemies.some(e => !e.dead && e.pos.distanceTo(this.player.pos) < 1600) || this.flocks.some(f => f.center.distanceTo(this.player.pos) < 1400) || (this.boss && this.boss.pos.distanceTo(this.player.pos) < 3000))) { this.banner('', 'Too close to the swarm to cruise', 1.4); return; }
    this.warp = on;
    if (on) { this.sfx.play('techrise', { vol: 0.5, rate: 0.8 }); this.sfx.play('vortex', { vol: 0.9, rate: 1.1 }); }
    else if (this.player.warpK > 0.2) { this.sfx.play('humdown', { vol: 0.5, rate: 0.9 }); this.shake = Math.max(this.shake, 0.35); }
  }
  // railgun: hold to charge, release to fire a hitscan slug down the aim line
  railStep(dt) {
    const P = this.player, R = P.def.rail;
    this.railCool = Math.max(0, this.railCool - dt);
    if (this.railHeld && this.railCool <= 0) {
      if (this.railK === 0) { this.railSnd = this.sfx.play('rail_charge', { vol: 0.5, jitter: 0 }); if (this.warp) this.setWarp(false); }
      this.railK += dt;
      const m = P.obj.localToWorld(tv2.set(0, -1.2, -13));
      this.fx.flashes.add(m, { size: 1 + 5 * Math.min(1, this.railK / R.charge), grow: 0, life: 0.05, color: R.color.clone().multiplyScalar(0.4) });
    } else if (this.railK > 0) {
      if (this.railK >= R.charge) this.railFire(); else if (this.railSnd) this.railSnd.g.gain.setTargetAtTime(0, this.audio.ctx.currentTime, 0.04);
      this.railK = 0; this.railSnd = null;
    }
  }
  railFire() {
    const P = this.player, R = P.def.rail;
    const from = P.obj.localToWorld(new THREE.Vector3(0, -1.2, -13));
    let dir = P.aimDir(new THREE.Vector3());
    // it's hitscan: snap to whatever sits nearest the aim line, where it is now (not the cannon's lead point)
    let snap = null, sa = Math.cos(0.075);
    const consider = p => { const to = tv.copy(p).sub(from), d = to.length(); if (d < 30 || d > R.range) return; const c = to.dot(dir) / d; if (c > sa) { sa = c; snap = p; } };
    for (const e of this.enemies) if (!e.dead && !e.latched) consider(e.pos);
    if (this.boss && !this.boss.dying) for (const k of this.boss.weak) if (k.open && k.hp > 0) consider(k.world);
    if (snap) dir.copy(snap).sub(from).normalize();
    // the boss stops the slug; everything else along the line takes it
    let ht = R.range, bh = null;
    if (this.boss) { bh = this.boss.lineHit(from, dir, ht); if (bh) ht = bh.t; }
    const hits = [];
    for (const e of this.enemies) {
      if (e.dead || e.latched) continue;
      const t = tv.copy(e.pos).sub(from).dot(dir); if (t < 0 || t > ht) continue;
      if (tv.copy(from).addScaledVector(dir, t).distanceTo(e.pos) < Math.max(e.def.radius * 2, e.def.radius + 9)) hits.push(e);
    }
    const to = from.clone().addScaledVector(dir, ht);
    this.beams.fire(from, to, R.color, 0.7);
    if (bh) this.hitBoss(bh, R.dmg, dir.clone().multiplyScalar(2000), true);
    this.fx.flashes.add(from, { size: 16, grow: 2.5, life: 0.22, color: R.color.clone().multiplyScalar(0.7) });
    this.fx.flashes.add(from, { size: 6, grow: 9, life: 0.3, color: R.color.clone().multiplyScalar(0.4), ring: true });
    this.lights.flash(from, 1.2e5, 0.35, 0x9cc4ff, 500);
    this.sfx.play('rail_fire', { vol: 0.9, rate: 0.8, jitter: 0.03 }); this.sfx.play('rail_fire2', { vol: 0.75, rate: 0.85 }); this.sfx.play('boom2', { vol: 0.35, rate: 0.5 });
    this.shake = Math.max(this.shake, 0.9);
    this.grade.uniforms.uFlash.value = Math.max(this.grade.uniforms.uFlash.value, 0.04);
    P.vel.addScaledVector(dir, -40); // recoil
    this.railCool = R.cool;
    // the slug goes straight through the swarm
    let pierced = 0, firstMote = null;
    for (const f of this.flocks) for (const i of f.lineHits(from, dir, ht, 8)) { if (!firstMote) firstMote = f.posOf(i, new THREE.Vector3()); this.killMote(f, i, pierced++ > 2); }
    let killed = 0;
    for (const e of hits) {
      e.hp -= R.dmg; e.hitT = 0.2;
      const p = from.clone().addScaledVector(dir, tv.copy(e.pos).sub(from).dot(dir));
      sparks(this.fx, p, dir.clone().negate(), 22, R.color.clone());
      this.fx.flashes.add(p, { size: 22, grow: 3, life: 0.3, color: R.color.clone().multiplyScalar(0.8) });
      if (e.hp <= 0) { this.kill(e); killed++; }
    }
    if (R.arc) { if (hits.length || bh) this.arcBurst(hits.length ? hits[0].pos.clone() : to); else if (firstMote) this.arcBurst(firstMote); }
    if (pierced || hits.length) this.hud.hit(killed > 0 || pierced > 0);
    if (pierced) this.sfx.play('boom2', { vol: 0.5, rate: 1.3 });
    // a kill lands with a beat of stillness
    if (killed) { this.slowmo = Math.max(this.slowmo || 0, 0.22); this.shake = Math.max(this.shake, 1); }
    if (killed >= 2) this.banner('', 'PIERCED  ×' + killed, 1.1);
  }

  // ---------------------------------------------------------------- frame
  start() { this.renderer.setAnimationLoop(() => this.frame()); }
  frame() {
    const raw = this.clock.getDelta();
    // near misses slow time for a moment
    this.slowmo = Math.max(0, (this.slowmo || 0) - raw);
    const dt = this.paused || this.picking || this.inMenu ? 0 : Math.min(0.05, raw) * (this.slowmo > 0 ? 0.35 + 0.65 * (1 - this.slowmo / 0.45) : 1);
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
      this.runT += dt;
      const sens = 0.0021 * (this.sens || 1);
      if (document.pointerLockElement !== this.renderer.domElement && !this.paused) {
        const st = v => Math.sign(v) * Math.max(0, Math.min(1, (Math.abs(v) - 0.05) / 0.75)) ** 1.5 * 1100 * dt;
        this.mouse.dx += st(this.cursor.x); this.mouse.dy += st(this.cursor.y);
      }
      P.look(this.mouse.dx, this.mouse.dy, sens);
      const inp = {
        boost: k.KeyW || k.Space, brake: k.KeyS, strafe: (k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0), lift: (k.KeyR ? 1 : 0) - (k.KeyF ? 1 : 0),
        roll: (k.KeyQ ? 1 : 0) - (k.KeyE ? 1 : 0), drift: k.ShiftLeft || k.ShiftRight, warp: this.warp && !k.KeyS,
      };
      if (this.warp && k.KeyS) this.setWarp(false);
      const wasBoost = P.boosting, wasDrift = P.drifting;
      P.update(dt, inp);
      if (P.boosting && !wasBoost) { this.sfx.play('pass3', { vol: 0.4, rate: 0.7 }); this.shake = Math.max(this.shake, 0.25); }
      if (wasDrift && !P.drifting) this.sfx.play('pass2', { vol: 0.35, rate: 1.2 });
      if (this.firing && P.canFire()) { if (this.warp) this.setWarp(false); this.playerFire(); }
      this.railStep(dt);
      // rocks: bounce off, with damage by impact speed
      const r = this.rocks.near(P.pos, P.def.radius * 0.7);
      if (r) {
        const n = tv.copy(P.pos).sub(r.p).normalize();
        P.pos.copy(r.p).addScaledVector(n, r.r + P.def.radius * 0.7);
        const vn = P.vel.dot(n);
        if (vn < 0) { P.vel.addScaledVector(n, -vn * 1.6); this.hurt(Math.min(25, -vn * 0.1), null); }
      }
      // out of the arena: the hull can't take the ring's radiation for long
      if (this.sector === 2) this.wellStep(dt);
      else {
        const off = tv.copy(P.pos).add(ARENA).length();
        this.outside = off > 36000;
        // a current pulls you back in rather than killing you
        if (this.outside) P.vel.addScaledVector(tv.normalize(), -Math.min(400, (off - 36000) * 0.2 + 60) * dt);
        if (tv.copy(P.pos).add(ARENA).length() < PLANET_R * 1.01) this.hurt(999, null);
      }
      // the jump: spool, white out, arrive
      if (this.jumpT > 0) {
        this.warp = true; this.jumpT -= dt;
        this.shake = Math.max(this.shake, 0.15 + 0.5 * Math.max(0, 1 - this.jumpT / 1.5));
        if (this.jumpT < 0.7) this.grade.uniforms.uFlash.value = Math.max(this.grade.uniforms.uFlash.value, 1 - this.jumpT / 0.7);
        if (this.jumpT <= 0) this.arrive(false);
      }
      // collisions with enemies
      for (const e of this.enemies) if (!e.dead && e.type !== 'brood' && e.pos.distanceTo(P.pos) < e.def.radius + P.def.radius * 0.7) { this.hurt(e.type === 'fighter' || e.def.big ? 40 : 20, e.vel); this.kill(e); }
    } else if (this.state === 'dead') this.deadT += dt;
    this.mouse.dx = this.mouse.dy = 0;

    // ---- waves
    if (this.state === 'play') {
      for (const q of this.spawnQ) if ((q.t -= dt) <= 0) { if (q.fn) q.fn(); else this.spawn(q.type, q.pos); }
      this.spawnQ = this.spawnQ.filter(q => q.t > 0);
      this.enemies = this.enemies.filter(e => !e.dead);
      this.flocks = this.flocks.filter(f => !f.dead);
      if (this.enemies.length === 0 && this.flocks.length === 0 && this.spawnQ.length === 0 && !this.spawnPending && !this.boss && !this.won) {
        // a cleared wave patches the ship up: full shields, some hull back
        if (this.wave > 0 && this.clearedWave !== this.wave) {
          this.clearedWave = this.wave; this.waveT = 6;
          P.shield = P.def.shield; P.hull = Math.min(P.def.hull, P.hull + P.def.hull * 0.45);
          this.banner('WAVE ' + (this.wave > 4 ? this.wave - 4 : this.wave) + ' CLEARED', 'Shields restored · hull patched', 3);
          this.sfx.play('techrise', { vol: 0.4, rate: 0.7 });
        }
        this.waveT -= dt;
        if (this.wave > 0 && this.pickedWave !== this.wave && this.waveT < 3) { this.pickedWave = this.wave; this.showPick(); }
        if (this.waveT <= 0 && !this.won) { this.nextWave(); this.waveT = 4; }
      }
    }
    // ---- enemies
    const w = this._ew || (this._ew = {
      player: P, enemies: null, rocks: null, time: 0, fireScale: 1, enemyFire: e => this.enemyFire(e),
      beamHurt: (n, dir) => this.beamHurt(n, dir),
      // brood: at most two ripening or darting at once, and a beat between each
      canRipen: () => this.time > (this._ripenAt || 0) && this.enemies.filter(e => e.type === 'brood' && !e.dead && e.ripe).length < 2 && ((this._ripenAt = this.time + 0.7), true),
      onRipen: e => this.sfx.play('ui_lock', { vol: Math.min(0.5, 120 / Math.max(60, e.pos.distanceTo(P.pos))), rate: 0.55, pan: this.pan(e.pos) }),
      onDart: e => this.sfx.play('fly_pass', { vol: Math.min(0.7, 200 / Math.max(80, e.pos.distanceTo(P.pos))), rate: 1.5, pan: this.pan(e.pos) }),
      onBroodHit: e => { this.hurt(9, e.vel); e.hp = 0; this.kill(e); },
      onNearMiss: () => this.nearMiss(),
    });
    w.enemies = this.enemies; w.rocks = this.rocks; w.time = this.time; w.fireScale = this.fireScale;
    for (const e of this.enemies) {
      if (e.dead) continue;
      if (this.state === 'play') e.update(dt, w);
      if (this.rocks.near(e.pos, e.def.radius * 0.5)) { e.hp = 0; this.kill(e); }
      // the hole takes whatever strays too close
      else if (this.sector === 2 && !e.latched && e.pos.distanceToSquared(BH_POS) < (1.3 * BH_RS) ** 2) {
        this.kill(e);
        if (!this._swallowed) { this._swallowed = true; this.banner('', 'SWALLOWED', 1.4); }
      }
    }
    if (this.wellModels && this._bu) this._bu.uTime.value = this.time;
    if (this.wellModels && !this._bu) this.wellModels.then(M => { this._bu = M.brood.userData.uni; });
    // ---- the swarm
    const G = this;
    const fw = this._fw || (this._fw = {
      get player() { return G.player; },
      // only one spear in the air at a time, with a breather between them
      canStream: () => this.spearGap <= 0 && !this.flocks.some(f => f.stream),
      onWindup: f => { this.sfx.play('insectoid', { vol: 0.55, rate: 1.25, pan: this.pan(f.stream.gather) }); this.sfx.play('ui_lock', { vol: 0.25, rate: 0.7 }); },
      onLaunch: f => { this.sfx.play('fly_pass', { vol: 0.5, rate: 1.3, pan: this.pan(f.stream.gather) }); this.spearGap = Math.max(1.2, 3.2 - this.wave * 0.4); },
      onNearMiss: () => this.nearMiss(),
      onRam: (i, f) => {
        const p = f.posOf(i, new THREE.Vector3()), v = f.velOf(i, new THREE.Vector3());
        f.kill(i); explode(this.fx, p, 0.3, v.clone().multiplyScalar(0.2), new THREE.Color(0.5, 2.2, 1.8));
        this.hurt(8 + 2.5 * Math.min(3, this.wave), v);
      },
      // the flock breaks when it's thinned out: the stragglers burn out together
      onDie: (p, f) => {
        explode(this.fx, p.clone(), 0.3, new THREE.Vector3(), new THREE.Color(0.5, 2.2, 1.8));
        this.kills++; this.score += 2 * Math.max(1, this.wave); $('#score').textContent = this.score;
        if (!f._broke) {
          f._broke = true;
          this.sfx.play('alien_death', { vol: 0.6, rate: 0.7 }); this.sfx.play('ethereal', { vol: 0.35, rate: 1.1 });
          this.banner('', 'FLOCK BROKEN', 1.6);
        }
      },
    });
    this.spearGap = Math.max(0, (this.spearGap || 0) - dt);
    for (const f of this.flocks) { if (this.state === 'play') f.update(dt, fw); f.sync(); }
    if (this.boss) {
      if (this.state === 'play' || this.boss.dying > 0) this.boss.update(dt, this.sector === 2 ? this.geodeHooks() : this.bossHooks());
      if (this.boss && this.boss.dead) this.boss = null;
    }
    // ---- sunlight: the ship drinks it; the planet's shadow starves it
    if (this.state === 'play' && this.sector === 1) {
      const lit = this.sunlit(P.pos);
      this.light += (lit - this.light) * (1 - Math.exp(-1.6 * dt));
      const mood = this.audio.mood;
      if (this.light < 0.3 && mood === 'light') this.audio.setMood('shadow', 4);
      else if (this.light > 0.75 && mood === 'shadow') this.audio.setMood('light', 4);
    }
    this.world.sun.intensity = (this.sunI0 || 2.7) * (0.04 + 0.96 * this.light);
    // ---- target + lead pip
    this._tgtT = (this._tgtT || 0) - dt;
    if (this._tgtT <= 0) {
      this._tgtT = 0.15;
      const ad = P.aimDir(tv2); let best = null, bs = -1;
      for (const e of this.enemies) {
        if (e.dead || e.latched) continue;
        const to = tv.copy(e.pos).sub(P.pos), d = to.length(); if (d > 6000) continue;
        const s = to.divideScalar(d).dot(ad) - d / 24000;
        if (s > bs) { bs = s; best = e; }
      }
      // swarm motes: sample them against the aim cone (hunters win ties: they're the bigger threat)
      const mp = this._mp || (this._mp = { pos: new THREE.Vector3(), vel: new THREE.Vector3(), def: { radius: 3, hp: 10 }, hp: 10, dead: false, mote: null });
      let mb = null, ms = bs + 0.004;
      for (const f of this.flocks) {
        if (f.dead || f.center.distanceTo(P.pos) - f.radius > 2500) continue;
        for (let i = 0; i < f.n; i++) {
          if (!f.alive[i]) continue;
          f.posOf(i, tv).sub(P.pos); const d = tv.length(); if (d > 2500 || d < 20) continue;
          const s = tv.divideScalar(d).dot(ad) - d / 24000;
          if (s > ms) { ms = s; mb = [f, i]; }
        }
      }
      if (mb) { mp.mote = mb; mp.dead = false; best = mp; }
      // the leviathan's open weak points beat everything else in the cone
      if (this.boss && !this.boss.dying) {
        this._wpp = this._wpp && this._wpp.length === this.boss.weak.length ? this._wpp : this.boss.weak.map(() => ({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), def: { radius: 30, hp: 1 }, hp: 1, dead: false, wp: null }));
        let wb = null, ws = -1;
        this.boss.weak.forEach((k, j) => {
          if (!k.open || k.hp <= 0) return;
          const to = tv.copy(k.world).sub(P.pos), d = to.length(); if (d > 6000) return;
          const s = to.divideScalar(d).dot(ad);
          if (s > 0.94 && s > ws) { ws = s; wb = j; }
        });
        if (wb !== null) { const pr = this._wpp[wb]; pr.wp = wb; pr.dead = false; best = pr; }
      }
      if (best && (best !== this.target || (best.mote && this._lastMote !== best.mote[1])) && best.pos.distanceTo(P.pos) < 2500) this.sfx.play('ui_lock', { vol: 0.1, rate: 1.2, minGap: 0.5 });
      this._lastMote = best && best.mote ? best.mote[1] : -1;
      this.target = best;
    }
    if (this.target && this.target.wp !== undefined && this.target.wp !== null) {
      const k = this.boss && this.boss.weak[this.target.wp];
      if (!k || k.hp <= 0 || this.boss.dying) this.target.dead = true; else { this.target.pos.copy(k.world); this.target.vel.copy(k.vel); }
    }
    if (this.target && this.target.mote) {
      const [f, i] = this.target.mote;
      if (f.dead || !f.alive[i]) this.target.dead = true; else { f.posOf(i, this.target.pos); f.velOf(i, this.target.vel); }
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
    this.fx.parts.update(dt); this.fx.flashes.update(dt); this.lights.update(dt); this.beams.update(dt);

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
      const lag = tv.copy(this.camVel).sub(P.vel).multiplyScalar(0.03).clampLength(0, 9);
      const off = tv2.set(0, c.up, c.back).applyQuaternion(this.camQ);
      if (this.state === 'dead') { this.camQ.multiply(tq.setFromAxisAngle(V(0, 1, 0), dt * 0.12)); off.set(0, c.up * 2, c.back * 3).applyQuaternion(this.camQ); }
      cam.position.copy(P.pos).add(off).add(lag);
      cam.quaternion.copy(this.camQ);
      // shake
      this.shake = Math.max(0, this.shake - dt * 1.6);
      const s = this.shake * this.shake, t = this.time;
      cam.rotateX(s * 0.03 * Math.sin(t * 41)); cam.rotateY(s * 0.03 * Math.sin(t * 37 + 1)); cam.rotateZ(s * 0.02 * Math.sin(t * 29));
      const fovT = 66 + P.speedK * 8 + (P.drifting ? 3 : 0) + P.warpK * 24;
      if (Math.abs(cam.fov - fovT) > 0.05) { cam.fov += (fovT - cam.fov) * (1 - Math.exp(-4 * dt)); cam.updateProjectionMatrix(); }
    }
    cam.updateMatrixWorld();
    for (const t of P.trails) t.update(cam.position);
    for (const e of this.enemies) e.trail.update(cam.position);

    // ---- world around the arena
    this.world.update(dt, ARENA, IDQ, cam);
    if (this.sector === 2) this.bh.update(dt);
    this._fxT = (this._fxT || 0) - dt;
    if (this._fxT <= 0) { this._fxT = 0.5; tagFx(this.scene, [this.world.sky, this.world.root]); }
    const sunDir = this.sunDir;
    this.world.sun.position.copy(P.pos).addScaledVector(sunDir, 80); this.world.sun.target.position.copy(P.pos);
    this.world.sun.target.updateMatrixWorld();
    this.world.dust.position.copy(cam.position); this.world.dustMat.uniforms.uOff.value.copy(cam.position);
    this.world.dustMat.uniforms.uAmt.value = 0.25 + Math.min(0.75, P.vel.length() / 450);
    this._sunFlare(dt);
    // ---- audio
    if (this.audio.ready) {
      const play = this.state === 'play', L = this.loops;
      if (L) {
        L.engine.set(play ? 0.22 + P.speedK * 0.12 + (P.boosting ? 0.18 : 0) + P.warpK * 0.25 : 0, 0.8 + P.speedK * 0.12 + (P.boosting ? 0.12 : 0) + P.warpK * 0.35);
        // the swarm's hum swells with how many of them are close
        let near = 0; for (const e of this.enemies) { const d = e.pos.distanceTo(P.pos); if (d < 1500) near += 1 - d / 1500; }
        for (const f of this.flocks) { const d = Math.max(0, f.center.distanceTo(P.pos) - f.radius); if (d < 1500) near += (1 - d / 1500) * Math.min(6, f.alive_n / 20); }
        L.swarm.set(play ? Math.min(0.45, near * 0.07) : 0);
      }
      // close passes
      this.passT -= dt;
      if (play && this.passT <= 0) for (const e of this.enemies) {
        const d = e.pos.distanceTo(P.pos), rv = tv.copy(e.vel).sub(P.vel).length();
        if (d < 70 && rv > 150) { this.sfx.play(e.type === 'fighter' ? 'pass1' : 'fly_pass', { vol: 0.5, rate: 1 + rv / 1200, pan: this.pan(e.pos) }); this.passT = 0.6; break; }
      }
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
    const cam = this.camera, sunDir = this.sunDir, camDir = tv.set(0, 0, -1).applyQuaternion(cam.quaternion);
    let vis = 0;
    if (sunDir.dot(camDir) > 0.2) {
      const p = tv2.copy(cam.position).addScaledVector(sunDir, 1e5).project(cam);
      if (Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1) {
        vis = 1 - Math.max(0, Math.max(Math.abs(p.x), Math.abs(p.y)) - 0.85) / 0.25;
        if (this.sector === 1 && this.world.occludesSun(tv.copy(cam.position).add(ARENA))) vis = 0;
        this.grade.uniforms.uSun.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5);
      }
    }
    if (this.sector === 2) vis = 0;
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
    // near the hole, the ray tracer gives up resolution first: the disk is soft light anyway
    if (this.bh.on) {
      const bh = this.bh, base = this.bhBase || 0.6;
      if (avg > 0.022 && bh.scale > 0.3) { bh.scale = Math.max(0.28, bh.scale - 0.08); return; }
      if (avg < 0.015 && bh.scale < base) bh.scale = Math.min(base, bh.scale + 0.04);
    }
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
game.ready.then(() => { $('#s-load').textContent = ''; $('#s-levels').classList.add('ready'); }).catch(e => { console.error(e); $('#s-load').textContent = 'failed to load'; });
// level select: the first pick launches the game; later, it swaps levels mid-session
document.querySelectorAll('.lvl').forEach(b => b.addEventListener('click', e => {
  const level = +b.dataset.level; b.blur();
  if (game.state === 'menu') {
    if (game._launching) return; game._launching = true;
    $('#start').classList.add('out');
    setTimeout(() => { $('#start').style.display = 'none'; }, 1600);
    game.begin(level);
  } else game.pickLevel(level);
}));
$('#s-back').addEventListener('click', () => game.hideLevels());
