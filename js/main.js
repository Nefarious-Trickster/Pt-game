import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { AudioEngine } from './audio.js';
import { ShipSystems } from './systems.js';
import { World, POS, SUN_DIR } from './world.js';
import { Ship, ISL, SEALED } from './ship.js';
import { Player, EYE } from './player.js';
import { Flight } from './flight.js';
import { UI, Screens } from './ui.js';
import { Cinema, EASE, wait } from './cinema.js';
import { Story } from './story.js';

const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);

// replaces any non-finite / absurd HDR value before bloom, so one bad pixel can never bloom into a black block
const SanitizeShader = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
    void main(){ vec4 c = texture2D(tDiffuse, vUv);
      bvec4 bad = bvec4(c.r != c.r || c.r > 6.0e4, c.g != c.g || c.g > 6.0e4, c.b != c.b || c.b > 6.0e4, c.a != c.a);
      if (any(bad)) c = vec4(0.0, 0.0, 0.0, 1.0);
      gl_FragColor = vec4(min(max(c.rgb, 0.0), vec3(48.0)), 1.0); }`,
};

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null }, uTime: { value: 0 }, uAspect: { value: 1 },
    uSun: { value: new THREE.Vector2(-9, -9) }, uSunVis: { value: 0 },
    uVignette: { value: 0.55 }, uGrain: { value: 0.035 }, uCA: { value: 0.0025 }, uFlash: { value: 0 }, uRed: { value: 0 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uAspect, uSunVis, uVignette, uGrain, uCA, uFlash, uRed; uniform vec2 uSun; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
    void main(){
      vec2 uv=vUv, c=uv-0.5; float r=length(c*vec2(uAspect,1.0))/uAspect*1.4;
      vec2 off=c*uCA*(0.5+r);
      vec3 col=vec3(texture2D(tDiffuse,uv-off).r, texture2D(tDiffuse,uv).g, texture2D(tDiffuse,uv+off).b);
      if(uSunVis>0.001){
        vec2 d=uv-uSun; d.x*=uAspect;
        float streak=exp(-abs(d.y)*300.0)*exp(-abs(d.x)*2.2);
        col+=vec3(0.45,0.62,1.0)*streak*0.55*uSunVis;
        float glow=exp(-length(d)*9.0);
        col+=vec3(1.0,0.85,0.7)*glow*0.25*uSunVis;
        vec2 ax=vec2(0.5)-uSun;
        float ks[6]; ks[0]=0.45; ks[1]=0.72; ks[2]=1.05; ks[3]=1.32; ks[4]=1.7; ks[5]=2.1;
        float ss[6]; ss[0]=0.018; ss[1]=0.05; ss[2]=0.012; ss[3]=0.085; ss[4]=0.035; ss[5]=0.14;
        for(int i=0;i<6;i++){
          vec2 gp=uSun+ax*ks[i]; vec2 dd=(uv-gp); dd.x*=uAspect;
          float l=length(dd);
          float ring=smoothstep(ss[i],ss[i]*0.85,l)*(0.35+0.65*smoothstep(ss[i]*0.4,ss[i],l));
          vec3 gc=mix(vec3(0.3,0.6,1.0),vec3(1.0,0.6,0.3),float(i)/5.0);
          col+=gc*ring*0.05*uSunVis;
        }
      }
      // split toning
      float l=dot(col,vec3(0.299,0.587,0.114));
      col=mix(col,col*vec3(0.9,1.0,1.08),(1.0-smoothstep(0.0,0.5,l))*0.35);
      col=mix(col,col*vec3(1.05,1.0,0.94),smoothstep(0.5,1.0,l)*0.4);
      col=mix(col,col*vec3(1.25,0.55,0.5),uRed);
      col*=mix(1.0,smoothstep(1.25,0.25,r),uVignette);
      col+=(h(uv*vec2(1920.0,1080.0)+fract(uTime*7.13))-0.5)*uGrain;
      col+=uFlash;
      gl_FragColor=vec4(col,1.0);
    }`,
};

class Game {
  constructor() {
    this.clock = new THREE.Clock();
    this.paused = false; this.started = false;
    this.baseFov = 72;
    this.commsLog = [];
    this.hasExtinguisher = false;
    this.handlers = {};
    this.enabledInteract = new Set(['helm', 'engBridge', 'engLocal', 'comms', 'terminal', 'breakerA', 'breakerB', 'extinguisher', 'valveA', 'crank', 'fire']);
    this.hold = { id: null, t: 0 };
    this.quality = 'high';
    this.commsQuality = 100;

    const renderer = this.renderer = new THREE.WebGLRenderer({ antialias: false, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
    this.resCap = Math.min(1.5, devicePixelRatio);
    renderer.setPixelRatio(Math.min(1, this.resCap));
    renderer.setSize(innerWidth, innerHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    $('#app').appendChild(renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.baseFov, innerWidth / innerHeight, 0.05, 2.5e6);
    this.scene.add(this.camera);

    this.audio = new AudioEngine();
    this.sys = new ShipSystems();
    this.world = new World(this.scene, renderer);
    this.ship = new Ship(this.scene, renderer);
    this.player = new Player(this.camera, renderer.domElement, this.audio);
    this.player.ship = this.ship;
    this.liftPolicy = () => true;
    this.flight = new Flight();
    this.ui = new UI(this.sys, this.audio);
    this.screens = new Screens(this.ship);
    this.cinema = new Cinema(this);
    this._effects();
    this._post();
    this._input();
    this._sysEvents();
    this.ship.onDoor = d => this.audio.hiss(new THREE.Vector3(d.x, 1.5, d.z), 0.5, 0.12);
    this.raycaster = new THREE.Raycaster();
    this.interactMeshes = this.ship.interactables.map(i => i.mesh);
    // place ship at the dock
    this.dockShip();
    addEventListener('resize', () => this.resize());
    this.ui.onClose = () => this.leaveConsole();
    this.ui.onAction = (type, id) => this.story && this.story.event('ui', { type, id });
    this.story = new Story(this);
  }

  dockShip() {
    const st = this.world.station;
    st.updateMatrix();
    this.flight.pos.copy(this.world.dockLocal).applyMatrix4(st.matrix);
    this.flight.quat.copy(st.quaternion);
    this.flight.vel.set(0, 0, 0);
    this.flight.locked = true;
  }

  // ---------------------------------------------------------------- post
  _post() {
    const r = this.renderer;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4, stencilBuffer: true });
    const comp = this.composer = new EffectComposer(r, rt);
    comp.addPass(new RenderPass(this.scene, this.camera));
    comp.addPass(new ShaderPass(SanitizeShader));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.55, 0.6, 0.86);
    comp.addPass(this.bloom);
    comp.addPass(new OutputPass());
    this.grade = new ShaderPass(GradeShader);
    comp.addPass(this.grade);
    this.resize();
  }
  setQuality(q) {
    this.quality = q;
    this.resCap = q === 'high' ? Math.min(1.5, devicePixelRatio) : q === 'med' ? 1 : 0.75;
    this.renderer.setPixelRatio(Math.min(this.renderer.getPixelRatio(), this.resCap));
    this.renderer.shadowMap.enabled = q !== 'low';
    this.world.sun.castShadow = q !== 'low';
    this.world.sun.shadow.mapSize.set(q === 'high' ? 2048 : 1024, q === 'high' ? 2048 : 1024);
    if (this.world.sun.shadow.map) { this.world.sun.shadow.map.dispose(); this.world.sun.shadow.map = null; }
    this.scene.traverse(o => { if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach(m => m.needsUpdate = true); } });
    this.resize();
  }
  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(w, h);
      this.grade.uniforms.uAspect.value = w / h;
    }
  }

  // ---------------------------------------------------------------- particles: fire, smoke, sparks
  _effects() {
    const N = 160;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    g.setAttribute('life', new THREE.BufferAttribute(new Float32Array(N), 1));
    g.setAttribute('kind', new THREE.BufferAttribute(new Float32Array(N), 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uPR: { value: this.renderer.getPixelRatio() } },
      vertexShader: `#include <common>\n#include <logdepthbuf_pars_vertex>\nattribute float life; attribute float kind; varying float vL; varying float vK; uniform float uPR;
        void main(){ vL=life; vK=kind; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_Position=projectionMatrix*mv;
          float s = kind<0.5 ? (0.12+0.25*(1.0-life)) : kind<1.5 ? (0.25+0.9*(1.0-life)) : 0.03;
          gl_PointSize = s*900.0*uPR/max(0.3,-mv.z);\n#include <logdepthbuf_vertex>\n }`,
      fragmentShader: `#include <logdepthbuf_pars_fragment>\nvarying float vL; varying float vK;
        void main(){\n#include <logdepthbuf_fragment>\n vec2 c=gl_PointCoord-0.5; float d=length(c); if(vL<=0.0) discard;
          float a=smoothstep(0.5,0.0,d);
          vec3 col;
          if(vK<0.5){ col=mix(vec3(4.0,0.9,0.15),vec3(5.0,3.2,1.2),vL)*a*vL; gl_FragColor=vec4(col,1.0); }
          else if(vK<1.5){ gl_FragColor=vec4(vec3(0.02)*a, a*0.35*vL); }
          else { col=vec3(6.0,4.0,1.5)*a*vL; gl_FragColor=vec4(col,1.0); } }`,
      transparent: true, depthWrite: false, blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.fx = new THREE.Points(g, mat); this.fx.frustumCulled = false; this.fx.renderOrder = 10;
    this.ship.interior.add(this.fx);
    this.fxData = Array.from({ length: N }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), life: 0, kind: 0, decay: 1 }));
    this.fireLight = this.ship.vlight(0xff7a2a, 0, 6); this.fireLight.position.copy(this.ship.firePos);
    this.fire = { on: false, health: 0 };
  }
  spawn(kind, pos, vel, life, decay) {
    const d = this.fxData.find(f => f.life <= 0); if (!d) return;
    d.kind = kind; d.p.copy(pos); d.v.copy(vel); d.life = life; d.decay = decay;
  }
  sparks(pos, n = 24) {
    for (let i = 0; i < n; i++) this.spawn(2, pos, new THREE.Vector3((Math.random() - 0.5) * 4, Math.random() * 3, (Math.random() - 0.5) * 4), 1, 1.2 + Math.random());
    this.audio.sparks(pos);
  }
  _updateFx(dt) {
    if (this.fire.on) {
      const fp = this.ship.firePos;
      for (let i = 0; i < 3; i++) this.spawn(0, fp.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.3, (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.6)), new THREE.Vector3(-0.2 - Math.random() * 0.3, 0.8 + Math.random() * 0.8, (Math.random() - 0.5) * 0.3), 1, 1.6 + Math.random());
      if (Math.random() < 0.5) this.spawn(1, fp.clone().add(new THREE.Vector3(-0.2, 0.5, 0)), new THREE.Vector3(-0.3 * Math.random(), 0.5 + Math.random() * 0.4, (Math.random() - 0.5) * 0.4), 1, 0.25);
      this.fireLight.intensity = 6 + Math.random() * 5;
      this.sys.hull = Math.max(0, this.sys.hull - dt * 0.0025);
    } else this.fireLight.intensity *= 0.9;
    const pos = this.fx.geometry.attributes.position, life = this.fx.geometry.attributes.life, kind = this.fx.geometry.attributes.kind;
    this.fxData.forEach((d, i) => {
      if (d.life > 0) {
        d.life -= dt * d.decay;
        if (d.kind === 2) d.v.y -= 9.8 * dt;
        if (d.kind === 1) { d.v.y = Math.min(d.v.y, 0.6); if (d.p.y > 2.3) { d.v.y = 0; d.v.x *= 1.02; } }
        d.p.addScaledVector(d.v, dt);
        if (d.kind === 2 && d.p.y < 0.02) { d.p.y = 0.02; d.v.y *= -0.3; d.v.x *= 0.5; d.v.z *= 0.5; }
      }
      pos.setXYZ(i, d.p.x, d.p.y, d.p.z); life.setX(i, Math.max(0, d.life)); kind.setX(i, d.kind);
    });
    pos.needsUpdate = life.needsUpdate = kind.needsUpdate = true;
  }
  startFire() {
    this.fire.on = true; this.fire.health = 1; this.sys.fireActive = true;
    this.audio.setFire(true, this.ship.firePos);
    this.sparks(this.ship.firePos, 40);
    this.audio.clunk(this.ship.firePos, 0.7);
  }
  stopFire() { this.fire.on = false; this.sys.fireActive = false; this.audio.setFire(false); }

  // ---------------------------------------------------------------- input
  _input() {
    const dom = this.renderer.domElement;
    dom.addEventListener('click', () => {
      if (!this.started || this.paused) return;
      if (this.ui.engOpen || this.ui.readerOpen || this.liftOpen) return;
      if (this.player.mode === 'walk' || this.player.mode === 'seat') this.player.lock();
    });
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === dom;
      if (!locked && this.started && !this.ui.engOpen && !this.ui.readerOpen && !this.liftOpen && (this.player.mode === 'walk' || this.player.mode === 'seat') && !this._suppressPause) this.pause(true);
      this._suppressPause = false;
    });
    addEventListener('keydown', e => {
      if (!this.started) return;
      if (this.liftOpen && (e.code === 'Escape' || e.code === 'KeyE')) { this.closeLift(); return; }
      if (e.code === 'Escape' && (this.ui.engOpen || this.ui.readerOpen)) { this.leaveConsole(); return; }
      if (e.code === 'KeyP') { this.pause(!this.paused); return; }
      if (this.paused) return;
      if (e.code === 'KeyE' && !e.repeat) this.pressE();
      if (this.player.mode === 'seat' && this.seatId === 'helm') {
        if (e.code === 'KeyX') { this.sys.throttleCmd = 0; this.audio.click(); }
        if (e.code === 'KeyG' && !e.repeat) { this.flight.assist = !this.flight.assist; this.audio.blip(this.flight.assist ? 1400 : 900, 0.05); }
      }
      if (this.story) this.story.event('key', e.code);
    });
    $('#p-resume').addEventListener('click', () => this.pause(false));
    $('#v-music').addEventListener('input', e => this.audio.setMusicVolume(+e.target.value));
    $('#v-sfx').addEventListener('input', e => this.audio.setSfxVolume(+e.target.value));
    $('#v-q').addEventListener('change', e => this.setQuality(e.target.value));
    $('#go-retry').addEventListener('click', () => this.retry());
    $('#l-close').addEventListener('click', () => this.closeLift());
  }
  pause(on) {
    if (on === this.paused) return;
    this.paused = on;
    $('#pause').classList.toggle('on', on);
    if (on) { this.player.unlock(); this.audio.ctx && this.audio.ctx.suspend(); this.audio.rec && this.audio.rec.el.pause(); }
    else { this.audio.ctx && this.audio.ctx.resume(); this.audio.rec && this.audio.rec.el.play().catch(() => {}); if (this.player.mode === 'walk' || this.player.mode === 'seat') this.player.lock(); }
  }

  pressE() {
    if (this.ui.engOpen || this.ui.readerOpen) { this.leaveConsole(); return; }
    if (this.player.mode === 'seat') { this.leaveSeat(); return; }
    if (this.player.mode !== 'walk') return;
    const it = this.focus;
    if (!it) return;
    if (it.hold) { this.hold = { id: it.id, t: 0 }; return; }
    this.useInteract(it.id);
  }
  useInteract(id) {
    if (id.startsWith('lift:')) { this.openLift(id.slice(5)); return; }
    if (id.startsWith('sealed:')) { this.audio.deny(); this.story && this.story.event('use', id); return; }
    const h = this.handlers[id] || this.defaultHandlers[id];
    if (h) h();
    this.story && this.story.event('use', id);
  }

  get defaultHandlers() {
    return {
      helm: () => this.sitHelm(),
      engBridge: () => this.openConsole(this.ship.anchors.engBridgeEye, this.ship.anchors.engBridgeYaw),
      engLocal: () => this.openConsole(this.ship.anchors.engLocalEye, this.ship.anchors.engLocalYaw),
      comms: () => this.openComms(),
      terminal: () => this.openTerminal(),
      breakerA: () => this.breaker('A'),
      breakerB: () => this.breaker('B'),
      extinguisher: () => { this.hasExtinguisher = true; this.ship.extinguisher.visible = false; this.audio.clunk(null, 1.4); this.enabledInteract.delete('extinguisher'); },
    };
  }
  holdComplete(id) {
    if (id === 'valveA') {
      this.audio.hiss(this.ship.valveWheel.position, 2.5, 0.35);
      if (this.sys.pumpA.cavitating) { this.sys.pumpA.cavitating = false; this.audio.confirm(); }
    }
    if (id === 'crank') {
      if (this.sys.radiators.jammed) { this.sys.radiators.jammed = false; this.sys.radiators.cmd = true; this.audio.clunk(this.ship.crank.position, 0.8); this.audio.confirm(); }
    }
    if (id === 'fire') {
      if (this.hasExtinguisher && this.fire.on) { this.stopFire(); this.audio.confirm(); }
    }
    this.story && this.story.event('use', id);
  }
  breaker(b) {
    const bus = this.sys.buses[b];
    const pos = this.ship.breakers[b].handle.position;
    if (bus.tripped) { this.sys.resetBreaker(b); this.audio.clunk(pos, 1.2); this.sparks(pos.clone().add(new THREE.Vector3(0.1, 0, 0)), 10); }
    else if (bus.closed) { this.sys.openBus(b); this.audio.clunk(pos, 1); }
    else { this.sys.closeBus(b); this.audio.clunk(pos, 1.2); this.audio.powerUp(); }
  }

  async sitHelm() {
    this.seatId = 'helm';
    this.ui.setPrompt(null);
    await this.player.sit({ eye: this.ship.anchors.helmEye, yaw: 0, pitch: -0.04, yawLim: 1.3, pitchLim: 0.75 });
    this.ui.setHelm(true);
    this.story && this.story.event('seated', 'helm');
  }
  async leaveSeat() {
    this.ui.setHelm(false);
    this.flight.input.set(0, 0, 0);
    this.seatId = null;
    await this.player.stand(this.ship.anchors.helmStand, 0);
    this.story && this.story.event('stood', 'helm');
  }
  async openConsole(eye, yaw) {
    this.player.mode = 'locked';
    this._suppressPause = true;
    this.player.unlock();
    this.consoleReturn = this.player.pos.clone();
    await this.player.moveTo(eye, yaw, -0.08, 0.7);
    this.ui.openEng();
    this.story && this.story.event('console', 'eng');
  }
  async leaveConsole() {
    if (this.ui.readerOpen) { this.ui.closeReader(); this.player.mode = 'walk'; this.player.lock(); return; }
    if (!this.ui.engOpen) return;
    this.ui.closeEng();
    const p = this.consoleReturn || this.player.pos;
    await this.player.moveTo(new THREE.Vector3(p.x, p.y + EYE, p.z), this.player.yaw, 0, 0.5);
    this.player.pos.copy(p); this.player.mode = 'walk'; this.player.lock();
  }
  // ---------------------------------------------------------------- lifts between decks
  openLift(from) {
    const here = this.ship.lifts.find(l => l.key === from)?.deck || this.ship.active;
    this._suppressPause = true; this.player.unlock(); this.player.mode = 'locked'; this.liftOpen = true;
    this.ui.setPrompt(null);
    const rows = [];
    const order = ['bridge', 'quarters', 'lounge', 'hall', 'eng'];
    for (const id of order) {
      const d = ISL[id];
      const ok = id === here ? 'here' : this.liftPolicy(id, from);
      rows.push({ id, code: d.code, name: d.name, state: ok === 'here' ? 'YOU ARE HERE' : ok === true ? '' : ok, go: ok === true });
      for (const s of SEALED) if (s.after === id) rows.push({ code: s.code, name: s.name, state: 'SEALED', go: false });
    }
    $('#l-here').textContent = `${ISL[here].code} · ${ISL[here].name}`.toUpperCase();
    const list = $('#l-list'); list.innerHTML = '';
    for (const r of rows) {
      const b = document.createElement('button');
      b.className = 'l-row' + (r.go ? '' : ' off') + (r.state === 'YOU ARE HERE' ? ' here' : '');
      b.innerHTML = `<span class="l-code">${r.code}</span><span class="l-name">${r.name}</span><span class="l-state">${r.state}</span>`;
      if (r.go) b.addEventListener('click', () => this.rideLift(r.id, from));
      list.appendChild(b);
    }
    $('#lift').classList.add('on');
    this.audio.blip(1200, 0.04);
  }
  closeLift() {
    if (!this.liftOpen) return;
    this.liftOpen = false; $('#lift').classList.remove('on');
    this.player.mode = 'walk'; this.player.lock();
  }
  async rideLift(dest, from) {
    this.liftOpen = false; $('#lift').classList.remove('on');
    this.player.mode = 'locked';
    this.audio.blip(900, 0.06);
    this.audio.hiss(this.camera.position, 0.8, 0.12);
    await this.cinema.fade(1, 0.6);
    const fromDeck = this.ship.lifts.find(l => l.key === from)?.deck;
    const lifts = this.ship.lifts.filter(l => l.deck === dest);
    const L = (dest === 'hall' && fromDeck === 'eng' ? lifts.find(l => l.key === 'hallAft') : null) || lifts[0];
    this.ship.setDeck(dest);
    this.player.place(L.stand, L.yaw);
    this.audio.lift && this.audio.lift(1.6);
    await wait(1400);
    this.audio.clunk(null, 0.7);
    this.cinema.fade(0, 0.9);
    this.cinema.caption(ISL[dest].name, 'Deck ' + ISL[dest].code.slice(1), 2.5);
    this.player.mode = 'walk'; this.player.lock();
    this.story && this.story.event('deck', dest);
  }

  openComms() {
    this._suppressPause = true; this.player.unlock(); this.player.mode = 'locked';
    const html = this.commsLog.length ? this.commsLog.slice(-30).map(c => `<div class="msg"><div class="from">${c.who.toUpperCase()}</div>${c.text}</div>`).join('') : '<div class="msg">No traffic logged.</div>';
    this.ui.openReader('COMMS LOG · HALVARD', html);
  }
  openTerminal() {
    this._suppressPause = true; this.player.unlock(); this.player.mode = 'locked';
    this.ui.openReader('PERSONAL · 4 MESSAGES', this.story.terminalHTML());
    this.story && this.story.event('read', 'terminal');
  }

  // ---------------------------------------------------------------- systems events
  _sysEvents() {
    this.sys.on((type, d) => {
      if (type === 'trip') { const pos = this.ship.breakers[d.b].handle.position; this.sparks(pos.clone(), 30); this.audio.clunk(pos, 1.5); this.audio.powerDown(); this.ship.flicker = 1.2; }
      if (type === 'scram' || type === 'autoscram') { this.audio.powerDown(); this.audio.clunk(this.ship.anchors.reactor, 1.6); }
      if (type === 'meltdown') this.gameOver('CORE BREACH', 'The core went past its limits. Watch the trend lines and keep both pumps and radiators working.');
      if (type === 'brownout') this.ship.flicker = 0.6;
      if (this.story) this.story.event('sys', type, d);
    });
  }
  onImpact(strength, deflected) {
    this.audio.impact(strength);
    this.player.addShake(strength * (deflected ? 0.4 : 0.9));
    this.grade.uniforms.uFlash.value = deflected ? 0.02 : 0.05 * strength;
    if (!deflected) { this.sys.hull = Math.max(0, this.sys.hull - 0.03 * strength); this.ship.flicker = 0.3; }
    else this.sys.hull = Math.max(0, this.sys.hull - 0.002 * strength);
    if (Math.random() < 0.25) this.audio.creak();
    this.story && this.story.event('impact', strength);
  }

  gameOver(head, sub) {
    if (this.over) return;
    this.over = true;
    this.player.unlock();
    this.audio.setAlarm(0);
    $('#gameover .go-head').textContent = head; $('#gameover .go-sub').textContent = sub;
    setTimeout(() => $('#gameover').classList.add('on'), 1200);
    this.story.abort();
  }
  retry() {
    $('#gameover').classList.remove('on');
    this.over = false;
    this.story.retry();
  }

  // ---------------------------------------------------------------- main loop
  start() {
    this.renderer.setAnimationLoop(() => this.frame());
  }
  frame() {
    const raw = this.clock.getDelta();
    let dt = Math.min(0.05, raw);
    const time = this.clock.elapsedTime;
    if (!this.paused && !this.over) this.step(dt);
    else if (this.paused) dt = 0;
    this.grade.uniforms.uTime.value = time;
    // a resolution change resizes (and so clears) the canvas: do it before drawing, never between draw and present
    if (this._pendingPR) { this.renderer.setPixelRatio(this._pendingPR); this._pendingPR = 0; this.resize(); }
    this.world.starMat.uniforms.uPR.value = this.renderer.getPixelRatio();
    this._shadows();
    this.composer.render(dt);
    this._adapt(raw);
  }
  // the sun shadow only changes when the ship turns relative to the sun; redraw it then (and every few frames for doors)
  _shadows() {
    const sm = this.renderer.shadowMap; sm.autoUpdate = false;
    const q = this.flight.quat, lq = this._shQ || (this._shQ = new THREE.Quaternion(2, 0, 0, 0));
    this._shN = (this._shN || 0) + 1;
    if (Math.abs(q.dot(lq)) < 0.999999 || this._shN >= 4 || this.ship.visChanged) { sm.needsUpdate = true; lq.copy(q); this._shN = 0; this.ship.visChanged = false; }
  }
  // dynamic resolution: hold a smooth frame rate by trading render resolution
  _adapt(raw) {
    if (raw > 0.25 || document.hidden) { this._ad = null; return; }
    const a = this._ad || (this._ad = { t: 0, n: 0, sum: 0 });
    a.t += raw; a.n++; a.sum += raw;
    if (a.t < 1.2) return;
    const avg = a.sum / a.n; this._ad = null;
    const cap = this.resCap, cur = this.renderer.getPixelRatio();
    let next = cur;
    // lower only after two slow windows in a row (or one very slow one), and never more often than every 4 s:
    // each change reallocates the render targets, which must not happen constantly
    const now = performance.now();
    if (avg > 0.024) { this._badN = (this._badN || 0) + 1; if ((this._badN >= 2 || avg > 0.045) && now - (this._lastPR || 0) > 4000) { next = Math.max(0.5, cur - (avg > 0.04 ? 0.25 : 0.1)); this._badN = 0; } }
    else if (avg < 0.0175 && cur < cap) { this._goodN = (this._goodN || 0) + 1; if (this._goodN >= 3 && performance.now() > (this._noRaise || 0)) { next = Math.min(cap, cur + 0.1); this._goodN = 0; } }
    else { this._goodN = 0; this._badN = 0; }
    if (avg <= 0.024) this._badN = 0;
    if (next < cur && this._raisedAt && performance.now() - this._raisedAt < 4000) this._noRaise = performance.now() + 30000; // raising didn't hold: stop trying for a while
    if (Math.abs(next - cur) > 0.01) {
      if (next > cur) this._raisedAt = performance.now();
      this._pendingPR = next; this._lastPR = now;
    }
  }
  step(dt) {
    const sys = this.sys, flight = this.flight, player = this.player;
    // helm control
    if (player.mode === 'seat' && this.seatId === 'helm' && !flight.locked) {
      const k = player.keys;
      flight.input.set((k.KeyS ? 1 : 0) - (k.KeyW ? 1 : 0), (k.KeyA ? 1 : 0) - (k.KeyD ? 1 : 0), (k.KeyZ ? 1 : 0) - (k.KeyC ? 1 : 0));
      if (k.KeyR) sys.throttleCmd = Math.min(this.maxThrottle ?? 1, sys.throttleCmd + dt * 0.25);
      if (k.KeyF) sys.throttleCmd = Math.max(0, sys.throttleCmd - dt * 0.35);
    } else flight.input.set(0, 0, 0);
    if (this.maxThrottle != null) sys.throttleCmd = Math.min(sys.throttleCmd, this.maxThrottle);

    sys.step(dt);
    flight.update(dt, sys, this.ship, this.audio, (s, d) => this.onImpact(s, d));
    const crash = flight.crashCheck();
    if (crash) this.gameOver('IMPACT', crash === 'planet' ? 'The Wren went into Calder\'s atmosphere.' : 'The Wren hit the surface of Ys.');
    if (sys.hull <= 0) this.gameOver('HULL FAILURE', 'Too many hits. Keep the deflector powered in debris.');
    this.world.update(dt, flight.pos, flight.quat, this.camera);
    {
      const sun = this.world.sun, insideNow = this.ship.interior.visible;
      const want = insideNow ? 2.7 * this.ship.deckOpen() : 2.7;
      sun.intensity = want;
      if (insideNow) { const f = this.camera.position; sun.position.add(f); sun.target.position.copy(f); }
    }
    // soft fill from the camera side when looking at the ship from outside
    const fill = this.world.fill;
    const wantFill = this.ship.exterior.visible ? 0.9 : 0;
    fill.intensity += (wantFill - fill.intensity) * Math.min(1, dt * 3);
    if (fill.intensity > 0.01) { fill.position.copy(this.camera.position).add(new THREE.Vector3(0, 30, 0)); fill.target.position.set(0, 2, 0); }
    this.ship.update(dt, sys, player);
    this.ship.alarm = this.alarmOverride ?? sys.alarmLevel;
    this.ship.holo && this._holo();
    if (this.cinema.active) this.cinema.update(dt); else player.update(dt);
    this._updateFx(dt);
    this._interaction(dt);
    this.ship.updatePool(this.camera, dt);
    // audio
    const camPos = this.camera.getWorldPosition(new THREE.Vector3());
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion), up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    this.audio.setListener(camPos, fwd, up);
    const inside = this.ship.interior.visible;
    this.audio.updateShip(sys, dt, inside);
    this.audio.setAlarm(this.muteAlarm ? 0 : this.ship.alarm);
    this.audio.frame();
    // ui
    this.ui.updateAlerts();
    this._engT = (this._engT || 0) + dt;
    if (this._engT > 0.1) { this._engT = 0; this.ui.updateEng(); }
    if (this.ui.helm.classList.contains('on')) this.ui.updateHelm(flight, this.camera, sys);
    this.screens.update(dt, sys, flight, this);
    // post fx
    const gr = this.grade.uniforms;
    gr.uFlash.value *= Math.pow(0.02, dt);
    gr.uRed.value += (((this.ship.alarm > 1 && inside) ? 0.12 + 0.08 * Math.sin(performance.now() / 160) : 0) - gr.uRed.value) * Math.min(1, dt * 4);
    this._sunFlare(dt);
    this.world.dustMat.uniforms.uAmt.value = 0.15 + Math.min(0.6, flight.speed / 400);
    if (this.story) this.story.update(dt);
  }

  _holo() {
    const s = this.ship;
    const scale = 0.35 / 16800; // ring outer radius → 0.35
    const toHolo = v => new THREE.Vector3(v.x * scale, v.y * scale * 2.5, v.z * scale);
    s.holoShip.position.copy(toHolo(this.flight.pos));
    s.holoShip.quaternion.copy(this.flight.quat).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0)));
    const ysH = toHolo(POS.ys);
    const lim = 0.62;
    if (ysH.length() > lim) ysH.setLength(lim);
    s.holoMoon.position.copy(ysH);
    s.holoStation.position.copy(toHolo(POS.station));
    if (this.flight.target) {
      const tp = toHolo(this.flight.target.pos); if (tp.length() > lim) tp.setLength(lim);
      s.holoPath.geometry.setFromPoints([s.holoShip.position.clone(), tp]);
      s.holoPath.computeLineDistances(); s.holoPath.visible = true;
    } else s.holoPath.visible = false;
  }

  _interaction(dt) {
    const p = this.player;
    if (p.mode !== 'walk' || this.cinema.active) { this.focus = null; this.ui.setPrompt(null); this.hold.id = null; return; }
    this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
    this.raycaster.far = 2.4;
    const hits = this.raycaster.intersectObjects(this.interactMeshes, false);
    let it = null;
    for (const h of hits) { const cand = this.ship.interactables.find(i => i.mesh === h.object); if (cand && (this.enabledInteract.has(cand.id) || cand.id.startsWith('lift:') || cand.id.startsWith('sealed:'))) { it = cand; break; } }
    this.focus = it;
    if (!it) { this.ui.setPrompt(null); this.hold.id = null; return; }
    let label = (this.labels && this.labels[it.id]) || it.label;
    if (typeof label === 'function') label = label();
    if (it.id === 'fire' && !this.hasExtinguisher) label = 'You need the extinguisher (crew quarters)';
    if (it.id.startsWith('breaker')) { const bus = this.sys.buses[it.id.slice(-1)]; label = bus.tripped ? `Reset Bus ${it.id.slice(-1)} breaker` : bus.closed ? `Open Bus ${it.id.slice(-1)}` : `Close Bus ${it.id.slice(-1)}`; }
    if (this.hold.id === it.id) {
      if (!p.keys.KeyE) { this.hold.id = null; this.ui.setPrompt(label); return; }
      if (it.id === 'fire' && !this.hasExtinguisher) { this.hold.id = null; return; }
      this.hold.t += dt;
      if (it.id === 'valveA') this.ship.valveWheel.rotation.y += dt * 3;
      if (it.id === 'crank') this.ship.crank.rotation.y -= dt * 4;
      if (it.id === 'fire' && Math.random() < 0.6) { this.audio.hiss(this.ship.firePos, 0.2, 0.15); for (let i = 0; i < 2; i++) this.spawn(1, this.camera.position.clone().add(new THREE.Vector3(0.2, -0.4, 0).applyQuaternion(this.camera.quaternion)), this.ship.firePos.clone().sub(this.camera.position).normalize().multiplyScalar(3).add(new THREE.Vector3((Math.random() - .5), Math.random() * 0.4, (Math.random() - .5))), 1, 1.2); }
      if (it.id === 'crank' && Math.random() < dt * 3) this.audio.creak();
      const f = Math.min(1, this.hold.t / it.hold);
      this.ui.setPrompt(label, f);
      if (f >= 1) { this.hold.id = null; this.holdComplete(it.id); }
    } else this.ui.setPrompt(label + (it.hold ? '  (hold)' : ''));
  }

  _sunFlare(dt) {
    const cam = this.camera;
    const sunDir = SUN_DIR.clone().applyQuaternion(this.world.root.quaternion);
    const camDir = new THREE.Vector3(); cam.getWorldDirection(camDir);
    let vis = 0;
    if (sunDir.dot(camDir) > 0.2) {
      const p = cam.getWorldPosition(new THREE.Vector3()).add(sunDir.clone().multiplyScalar(1e5)).project(cam);
      if (Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1) {
        vis = 1 - Math.max(0, Math.max(Math.abs(p.x), Math.abs(p.y)) - 0.85) / 0.25;
        if (this.world.occludesSun(this.flight.pos)) vis = 0;
        if (vis > 0 && this.ship.interior.visible) {
          // inside, the sun is only seen through an open window
          const glass = this.ship.windows.filter(w => w.deck === this.ship.active && w.open > 0.5).map(w => w.glass);
          this.raycaster.set(cam.getWorldPosition(new THREE.Vector3()), sunDir); this.raycaster.far = 60;
          if (!glass.length || !this.raycaster.intersectObjects(glass, false).length) vis = 0;
        }
        if (vis > 0 && this.ship.exterior.visible) {
          this.raycaster.set(cam.getWorldPosition(new THREE.Vector3()), sunDir); this.raycaster.far = 200;
          if (this.raycaster.intersectObject(this.ship.exterior, true).length) vis = 0;
        }
        this.grade.uniforms.uSun.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5);
      }
    }
    const u = this.grade.uniforms.uSunVis;
    u.value += (Math.max(0, vis) - u.value) * Math.min(1, dt * 8);
  }
}

// ---------------------------------------------------------------- boot
const game = window.game = new Game();
game.start();
game.story.titleScreen();
(document.fonts ? document.fonts.ready : Promise.resolve()).then(() => {
  $('#s-load').textContent = '';
  $('#s-go').classList.add('ready');
});
$('#s-go').addEventListener('click', e => {
  if (game.started) return; // only ever starts once
  const btn = e.currentTarget;
  btn.disabled = true; btn.blur(); // no focus left behind for Space/Enter to re-trigger
  game.audio.init(); game.audio.resume();
  $('#start').classList.add('out');
  setTimeout(() => { $('#start').style.display = 'none'; }, 2600); // gone once the fade ends
  game.started = true;
  const skip = params.get('chapter') || params.get('step');
  game.story.begin(skip);
});
