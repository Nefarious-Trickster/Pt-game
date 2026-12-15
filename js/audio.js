// LONGLIGHT — generative score + ship sound. Everything is synthesized live with Web Audio.
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[(Math.random() * a.length) | 0];

// ---------------------------------------------------------------- progressions
// each chord: bass (midi), notes (voicing), scale (melody pool, upper register)
const PROG = {
  title: { bpm: 54, beats: 8, chords: [
    { bass: 40, notes: [56, 59, 63, 66, 68], scale: [71, 73, 75, 78, 80, 83] },        // Emaj9
    { bass: 37, notes: [56, 59, 61, 64, 68], scale: [68, 71, 73, 76, 80] },            // C#m9
    { bass: 33, notes: [57, 61, 63, 64, 68], scale: [69, 71, 73, 75, 76, 80] },        // Amaj7#11
    { bass: 35, notes: [54, 59, 61, 64, 66], scale: [71, 73, 76, 78, 83] },            // Bsus
  ]},
  calm: { bpm: 60, beats: 8, chords: [
    { bass: 38, notes: [57, 62, 64, 66, 69], scale: [74, 76, 78, 81, 83, 86] },        // Dadd9
    { bass: 43, notes: [59, 62, 66, 67, 73], scale: [74, 78, 79, 81, 85] },            // Gmaj7#11
    { bass: 35, notes: [54, 59, 62, 66, 73], scale: [71, 73, 74, 78, 81] },            // Bm9
    { bass: 33, notes: [57, 59, 64, 69, 71], scale: [71, 76, 78, 81, 83] },            // Asus2
  ]},
  awe: { bpm: 64, beats: 8, chords: [
    { bass: 33, notes: [57, 60, 64, 71, 72], scale: [69, 72, 76, 79, 81, 84] },        // Am(add9)
    { bass: 41, notes: [57, 60, 64, 65, 71], scale: [69, 72, 76, 77, 81] },            // Fmaj7#11
    { bass: 40, notes: [55, 60, 64, 67, 72], scale: [67, 72, 76, 79, 84] },            // C/E
    { bass: 43, notes: [55, 59, 62, 64, 67], scale: [67, 71, 74, 76, 79, 83] },        // G6
  ]},
  reveal: { bpm: 56, beats: 8, chords: [
    { bass: 33, notes: [57, 60, 64, 69, 71, 76], scale: [81, 83, 84, 88] },            // Am
    { bass: 41, notes: [57, 60, 65, 69, 72, 76], scale: [77, 81, 84, 88] },            // F
    { bass: 36, notes: [55, 60, 64, 67, 72, 79], scale: [76, 79, 84, 88] },            // C
    { bass: 31, notes: [55, 59, 62, 67, 71, 74], scale: [74, 79, 83, 86] },            // G
    { bass: 38, notes: [57, 62, 65, 69, 72, 77], scale: [77, 81, 84, 86] },            // Dm9
    { bass: 41, notes: [57, 60, 65, 69, 72, 79], scale: [77, 79, 84, 88] },            // F
    { bass: 40, notes: [56, 59, 64, 68, 71, 76], scale: [76, 80, 83, 88] },            // E
    { bass: 40, notes: [56, 59, 62, 64, 68, 71], scale: [76, 80, 83] },                // E7sus
  ]},
  tension: { bpm: 84, beats: 8, chords: [
    { bass: 26, notes: [50, 53, 57, 58], scale: [62, 65, 69, 70] },
    { bass: 26, notes: [50, 53, 58, 64], scale: [62, 64, 65, 70] },
    { bass: 27, notes: [51, 55, 58, 62], scale: [63, 67, 70] },
    { bass: 25, notes: [49, 52, 57, 58], scale: [61, 64, 69, 70] },
  ]},
  quiet: { bpm: 52, beats: 12, chords: [
    { bass: 38, notes: [62, 69, 74, 76], scale: [81, 83, 86, 88] },
    { bass: 34, notes: [62, 65, 69, 74], scale: [77, 81, 86] },
    { bass: 36, notes: [60, 67, 72, 74], scale: [79, 84, 86] },
    { bass: 33, notes: [61, 64, 69, 76], scale: [76, 81, 85] },
  ]},
};
PROG.silence = PROG.quiet;

const MIX = {
  silence: {},
  title:   { pad: .5, keys: .62, bell: .22, bass: .45, choir: .14, strings: .3 },
  calm:    { pad: .42, keys: .34, bell: .28, bass: .36, arp: .16, choir: .1, strings: .16 },
  quiet:   { pad: .3, bell: .26, bass: .22, keys: .18 },
  awe:     { organ: .52, arp: .34, choir: .34, bass: .48, strings: .36, pad: .22, tick: .16, bell: .12 },
  tension: { pad: .26, bass: .62, pulse: .42, strings: .22, tick: .28, organ: .0 },
  reveal:  { organ: .66, choir: .6, strings: .58, bass: .6, arp: .38, bell: .22, pad: .34, tick: .0 },
};
// recorded score: Kevin MacLeod (incompetech.com), CC BY 4.0. The synth score above stays as fallback + stingers.
const TRACKS = {
  // Scott Buckley (scottbuckley.com.au), CC BY 4.0
  title: ['sb_last_and_first_light'],
  calm: ['sb_cirrus', 'sb_adrift_among_infinite_stars', 'sb_hymn_to_the_dawn'],
  quiet: ['sb_permafrost', 'sb_the_long_dark'],
  tension: ['sb_decoherence', 'sb_the_encounter'],
  awe: ['sb_celestial', 'sb_age_of_wonder'],
  reveal: ['sb_aphelion'],
  // combat score: fighting in sunlight, in the planet's shadow, the leviathan, and the win
  light: ['sb_race_the_sun', 'sb_helios', 'sb_starfire', 'sb_terminus', 'sb_catalyst'],
  shadow: ['sb_eyes_in_the_void', 'sb_nightfall', 'sb_emergent'],
  boss: ['sb_goliath'],
  // the well: arriving at the hole, fighting around it, and what lives in it
  well: ['sb_penumbra', 'sb_luminance'],
  well_fight: ['sb_ignis', 'sb_sentinel', 'sb_decoherence'],
  boss2: ['sb_hyperion'],
  victory: ['sb_victor_lux'],
  silence: [],
};
const LAYERS = ['pad', 'organ', 'choir', 'strings', 'bass', 'arp', 'bell', 'keys', 'pulse', 'tick'];

export class AudioEngine {
  constructor() { this.ready = false; this.mood = 'silence'; }

  init() {
    if (this.ready) return;
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.ready = true;

    this.master = ctx.createGain(); this.master.gain.value = 0.85;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 3; comp.attack.value = 0.02; comp.release.value = 0.4; comp.knee.value = 10;
    this.master.connect(comp).connect(ctx.destination);

    this.musicVol = ctx.createGain(); this.musicVol.gain.value = 0.8;
    this.sfxVol = ctx.createGain(); this.sfxVol.gain.value = 0.8;
    this.musicVol.connect(this.master); this.sfxVol.connect(this.master);
    this.musicBus = ctx.createGain(); this.musicBus.gain.value = 0.55; this.musicBus.connect(this.musicVol);
    // ducking node for dialogue/alarms
    this.duck = ctx.createGain(); this.duck.gain.value = 1; this.duck.connect(this.musicBus);

    // reverbs: a huge hall for music, a tight metal room for the ship
    this.hall = ctx.createConvolver(); this.hall.buffer = this._impulse(7.5, 2.4, 0.0);
    this.hallRet = ctx.createGain(); this.hallRet.gain.value = 0.85;
    this.hall.connect(this.hallRet).connect(this.musicBus);
    this.room = ctx.createConvolver(); this.room.buffer = this._impulse(1.4, 3.5, 0.02);
    this.roomRet = ctx.createGain(); this.roomRet.gain.value = 0.35;
    this.room.connect(this.roomRet).connect(this.sfxVol);
    this.sfx = ctx.createGain(); this.sfx.connect(this.sfxVol); this.sfx.connect(this.room);

    // tempo delay for arps/bells
    this.delay = ctx.createDelay(3); this.delay.delayTime.value = 0.75;
    const fb = ctx.createGain(); fb.gain.value = 0.42;
    const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 2600;
    this.delay.connect(dlp).connect(fb).connect(this.delay);
    const dOut = ctx.createGain(); dOut.gain.value = 0.5;
    dlp.connect(dOut); dOut.connect(this.duck); dOut.connect(this.hall);

    this.layer = {};
    for (const name of LAYERS) {
      const g = ctx.createGain(); g.gain.value = 0;
      g.connect(this.duck);
      const send = ctx.createGain(); send.gain.value = { pad: .7, organ: .8, choir: .9, strings: .7, bass: .25, arp: .55, bell: 1, keys: .6, pulse: .25, tick: .5 }[name];
      g.connect(send).connect(this.hall);
      this.layer[name] = g;
    }
    this.layer.arp.connect(this.delay);
    this.layer.bell.connect(this.delay);

    this.noiseBuf = this._noise(4, 'white');
    this.brownBuf = this._noise(6, 'brown');
    this.pinkBuf = this._noise(5, 'pink');

    this.prog = PROG.silence; this.chordIdx = 0; this.beat = 0;
    this.nextBeat = ctx.currentTime + 0.2;
    this._sched = setInterval(() => this._tick(), 60);

    this._initAmbience();
  }

  resume() { if (this.ctx && this.ctx.state !== 'running') this.ctx.resume(); }
  setMusicVolume(v) { if (this.ready) this.musicVol.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1); }
  setSfxVolume(v) { if (this.ready) this.sfxVol.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1); }

  // ------------------------------------------------------------------ helpers
  _impulse(seconds, decay, predelay) {
    const ctx = this.ctx, rate = ctx.sampleRate, len = Math.floor(seconds * rate);
    const buf = ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / rate;
        if (t < predelay) { d[i] = 0; continue; }
        const env = Math.pow(1 - (t - predelay) / (seconds - predelay), decay);
        // darken the tail: one-pole lowpass whose coefficient drops over time
        const k = 0.65 - 0.55 * (t / seconds);
        lp = lp + k * ((Math.random() * 2 - 1) - lp);
        d[i] = lp * env * 1.6;
      }
    }
    return buf;
  }
  _noise(seconds, kind) {
    const ctx = this.ctx, len = Math.floor(seconds * ctx.sampleRate);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    let b = 0, p0 = 0, p1 = 0, p2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'brown') { b = (b + 0.02 * w) / 1.02; d[i] = b * 3.5; }
      else if (kind === 'pink') { p0 = 0.997 * p0 + 0.029591 * w; p1 = 0.985 * p1 + 0.032534 * w; p2 = 0.95 * p2 + 0.048056 * w; d[i] = (p0 + p1 + p2 + w * 0.1) * 0.9; }
      else d[i] = w;
    }
    return buf;
  }
  _src(buf, loop = true) { const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = loop; return s; }
  _env(g, t, a, peak, hold, r) {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setValueAtTime(peak, t + a + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + hold + r);
  }
  _pan(v) { const p = this.ctx.createStereoPanner(); p.pan.value = v; return p; }

  // ------------------------------------------------------------------ music
  setMood(name, fade = 6) {
    if (!this.ready) { this.mood = name; return; }
    this.mood = name;
    const recorded = this._recMood(name, fade);
    const mix = MIX[name] || {};
    const t = this.ctx.currentTime;
    for (const l of LAYERS) {
      const g = this.layer[l].gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      g.setTargetAtTime(recorded ? 0 : (mix[l] || 0), t, fade / 3);
    }
    this.pendingProg = PROG[name] || PROG.quiet;
    if (this.prog === PROG.silence) { this.prog = this.pendingProg; this.pendingProg = null; this.chordIdx = 0; this.beat = 0; }
  }
  // ---- recorded tracks: one HTMLAudio element per track, crossfaded through the duck bus
  _recMood(name, fade) {
    if (this.recFailed) return false;
    const list = TRACKS[name] || [];
    const cur = this.rec;
    if (cur && list.includes(cur.id) && !cur.fading) return true; // keep the current piece
    if (cur) this._recStop(cur, fade);
    this.rec = null;
    if (!list.length) return false;
    this.recIdx = this.recIdx || {};
    const i = this.recIdx[name] || 0; this.recIdx[name] = (i + 1) % list.length;
    this._recPlay(list[i], name, fade);
    return true;
  }
  _recPlay(id, mood, fade) {
    const ctx = this.ctx;
    const el = new Audio(`assets/music/${id}.mp3`);
    el.preload = 'auto';
    const src = ctx.createMediaElementSource(el);
    const g = ctx.createGain(); g.gain.value = 0;
    src.connect(g); g.connect(this.duck);
    const t = ctx.currentTime;
    g.gain.setTargetAtTime(0.95, t, Math.max(0.3, fade / 3));
    const rec = { id, el, g, mood, fading: false };
    this.rec = rec;
    el.addEventListener('ended', () => {
      if (this.rec !== rec) return;
      const list = TRACKS[this.mood] || [];
      this.rec = null; this._recStop(rec, 0.1);
      if (list.length) { const i = this.recIdx[this.mood] || 0; this.recIdx[this.mood] = (i + 1) % list.length; this._recPlay(list[i], this.mood, 4); }
    });
    el.addEventListener('error', () => {
      if (this.rec !== rec) return;
      this.recFailed = true; this.rec = null; const m = this.mood; this.mood = null; this.setMood(m, 3);
    });
    el.play().catch(() => {});
  }
  _recStop(rec, fade) {
    rec.fading = true;
    const t = this.ctx.currentTime;
    rec.g.gain.cancelScheduledValues(t); rec.g.gain.setValueAtTime(rec.g.gain.value, t);
    rec.g.gain.setTargetAtTime(0, t, Math.max(0.2, fade / 3));
    setTimeout(() => { rec.el.pause(); rec.el.src = ''; rec.g.disconnect(); }, (fade * 1.6 + 1) * 1000);
  }
  duckMusic(amount, time = 0.6) {
    if (!this.ready) return;
    this.duck.gain.setTargetAtTime(amount, this.ctx.currentTime, time / 3);
  }
  _active(l) { return (MIX[this.mood] || {})[l] > 0.01 || this.layer[l].gain.value > 0.01; }

  _tick() {
    const ctx = this.ctx;
    if (ctx.state !== 'running') { this.nextBeat = ctx.currentTime + 0.1; return; }
    while (this.nextBeat < ctx.currentTime + 0.4) {
      this._beat(this.nextBeat);
      this.nextBeat += 60 / this.prog.bpm;
    }
  }
  _beat(t) {
    const P = this.prog, spb = 60 / P.bpm;
    if (this.beat === 0) {
      if (this.pendingProg) { this.prog = this.pendingProg; this.pendingProg = null; this.chordIdx = 0; this.delay.delayTime.setValueAtTime(spb * 0.75, t); return this._beat(t); }
      const ch = P.chords[this.chordIdx % P.chords.length];
      const dur = spb * P.beats;
      this.chord = ch;
      if (this._active('pad')) ch.notes.forEach((n, i) => this.pad(t + i * 0.04, n, dur, this.layer.pad));
      if (this._active('strings')) ch.notes.slice(-3).forEach((n, i) => this.strings(t + 0.2 + i * 0.1, n + 12 * (i === 2 ? 1 : 0), dur));
      if (this._active('organ')) ch.notes.forEach(n => this.organ(t, n, dur));
      if (this._active('choir')) ch.notes.slice(1, 4).forEach((n, i) => this.choir(t + i * 0.15, n, dur));
      if (this._active('bass')) { this.bass(t, ch.bass, dur); }
      if (this._active('keys')) this._phrase(t, ch, spb, P.beats);
    }
    const ch = this.chord || P.chords[0];
    // per-beat parts
    if (this._active('arp')) {
      const tones = [...ch.notes.slice(-4)].map(n => n + 12);
      for (let h = 0; h < 2; h++) {
        const idx = (this.beat * 2 + h);
        const n = tones[idx % tones.length] + (idx % 8 >= 4 ? 0 : 0);
        this.arp(t + h * spb / 2, n, 0.5 + 0.5 * ((idx % 4) === 0));
      }
    }
    if (this._active('bell') && Math.random() < 0.18) this.bell(t + spb * pick([0, .5]), pick(ch.scale) + pick([0, 12]));
    if (this._active('pulse')) for (let h = 0; h < 2; h++) this.pulse(t + h * spb / 2, ch.bass + 12, (h === 0 && this.beat % 2 === 0) ? 1 : 0.6);
    if (this._active('tick')) this.tick(t, this.beat % 4 === 0);
    this.beat = (this.beat + 1) % P.beats;
    if (this.beat === 0) this.chordIdx++;
  }
  _phrase(t, ch, spb, beats) {
    // a loose, human melodic gesture — not every bar
    if (Math.random() < 0.35) return;
    const rhythms = [[0, 1.5, 2, 3.5], [0.5, 1, 2.5], [0, 2, 2.5, 3, 5], [1, 1.5, 3], [0, 3, 4.5]];
    const r = pick(rhythms);
    let idx = (Math.random() * ch.scale.length) | 0;
    r.forEach((b, i) => {
      if (b >= beats) return;
      idx = Math.max(0, Math.min(ch.scale.length - 1, idx + pick([-1, -1, 0, 1, 1, 2, -2])));
      this.keys(t + b * spb + rand(0, 0.03), ch.scale[idx] - 12, 0.6 + Math.random() * 0.4 - i * 0.05);
    });
    // a low chord tone to anchor
    this.keys(t, ch.notes[0], 0.45);
  }

  pad(t, n, dur, bus) {
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain(), lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 0.6;
    lp.frequency.setValueAtTime(260, t); lp.frequency.linearRampToValueAtTime(900 + Math.random() * 500, t + dur * 0.5); lp.frequency.linearRampToValueAtTime(500, t + dur + 4);
    const pan = this._pan(rand(-0.6, 0.6));
    g.connect(pan).connect(bus); lp.connect(g);
    for (const det of [-9, 0, 8]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det + rand(-2, 2);
      o.connect(lp); o.start(t); o.stop(t + dur + 6);
    }
    this._env(g, t, 2.6, 0.022, Math.max(0, dur - 2.6), 5);
  }
  strings(t, n, dur) {
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain(), lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400; lp.Q.value = 0.3;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 180;
    const vib = ctx.createOscillator(), vg = ctx.createGain(); vib.frequency.value = rand(4.6, 5.6); vg.gain.value = 7;
    vib.connect(vg);
    lp.connect(hp).connect(g).connect(this._pan(rand(-0.7, 0.7))).connect(this.layer.strings);
    for (const det of [-6, 5]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      vg.connect(o.detune); o.connect(lp); o.start(t); o.stop(t + dur + 6);
    }
    vib.start(t); vib.stop(t + dur + 6);
    this._env(g, t, 3.2, 0.018, Math.max(0, dur - 3), 4.5);
  }
  organ(t, n, dur) {
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain();
    g.connect(this._pan(rand(-0.4, 0.4))).connect(this.layer.organ);
    const H = [[1, 1], [2, .55], [3, .18], [4, .32], [6, .08], [8, .12]];
    for (const [h, a] of H) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f * h; o.detune.value = rand(-3, 3);
      const og = ctx.createGain(); og.gain.value = a;
      o.connect(og).connect(g); o.start(t); o.stop(t + dur + 5);
    }
    this._env(g, t, 1.6, 0.016, Math.max(0, dur - 1.6), 4);
  }
  choir(t, n, dur) {
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain(); g.connect(this._pan(rand(-0.6, 0.6))).connect(this.layer.choir);
    const mixIn = ctx.createGain(); mixIn.gain.value = 1;
    const vowels = [[700, 1150, 2600], [400, 1700, 2600], [600, 1000, 2400]];
    const v = pick(vowels);
    v.forEach((fr, i) => {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = fr; bp.Q.value = [7, 10, 12][i];
      const bg = ctx.createGain(); bg.gain.value = [1, .5, .25][i];
      mixIn.connect(bp).connect(bg).connect(g);
    });
    const vib = ctx.createOscillator(), vg = ctx.createGain(); vib.frequency.value = rand(4.8, 5.8); vg.gain.value = 9; vib.connect(vg);
    for (const det of [-11, 0, 10]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.detune.value = det;
      vg.connect(o.detune); o.connect(mixIn); o.start(t); o.stop(t + dur + 6);
    }
    vib.start(t); vib.stop(t + dur + 6);
    this._env(g, t, 3.5, 0.05, Math.max(0, dur - 3.5), 5);
  }
  bass(t, n, dur) {
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain(), lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 340;
    lp.connect(g).connect(this.layer.bass);
    const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = f;
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = f * 2; const g2 = ctx.createGain(); g2.gain.value = 0.3;
    o1.connect(lp); o2.connect(g2).connect(lp);
    for (const o of [o1, o2]) { o.start(t); o.stop(t + dur + 5); }
    this._env(g, t, 1.8, 0.12, Math.max(0, dur - 1.8), 3.5);
  }
  arp(t, n, vel) {
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain(); g.connect(this._pan(rand(-0.5, 0.5))).connect(this.layer.arp);
    const c = ctx.createOscillator(); c.type = 'sine'; c.frequency.value = f;
    const m = ctx.createOscillator(); m.frequency.value = f * 2; const mg = ctx.createGain();
    mg.gain.setValueAtTime(f * 1.4, t); mg.gain.exponentialRampToValueAtTime(1, t + 0.5);
    m.connect(mg).connect(c.frequency);
    c.connect(g); c.start(t); m.start(t); c.stop(t + 2); m.stop(t + 2);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05 * vel, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
  }
  bell(t, n) {
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain(); g.connect(this._pan(rand(-0.8, 0.8))).connect(this.layer.bell);
    const c = ctx.createOscillator(); c.frequency.value = f;
    const m = ctx.createOscillator(); m.frequency.value = f * 3.5; const mg = ctx.createGain();
    mg.gain.setValueAtTime(f * 2.2, t); mg.gain.exponentialRampToValueAtTime(0.5, t + 3);
    m.connect(mg).connect(c.frequency); c.connect(g);
    c.start(t); m.start(t); c.stop(t + 6); m.stop(t + 6);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.045, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + 5.5);
  }
  keys(t, n, vel = 0.7) {
    // warm FM electric-piano tone
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain(); g.connect(this._pan(rand(-0.35, 0.35))).connect(this.layer.keys);
    const c = ctx.createOscillator(); c.frequency.value = f;
    const m = ctx.createOscillator(); m.frequency.value = f; const mg = ctx.createGain();
    mg.gain.setValueAtTime(f * 2.4 * vel, t); mg.gain.exponentialRampToValueAtTime(f * 0.05, t + 1.2);
    m.connect(mg).connect(c.frequency);
    const c2 = ctx.createOscillator(); c2.frequency.value = f * 2.001; const g2 = ctx.createGain(); g2.gain.value = 0.12;
    c2.connect(g2).connect(g); c.connect(g);
    for (const o of [c, m, c2]) { o.start(t); o.stop(t + 5); }
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.06 * vel, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + 4.5);
  }
  pulse(t, n, vel) {
    const ctx = this.ctx, f = mtof(n);
    const g = ctx.createGain(), lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 6;
    lp.frequency.setValueAtTime(1400 * vel, t); lp.frequency.exponentialRampToValueAtTime(160, t + 0.22);
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
    o.connect(lp).connect(g).connect(this.layer.pulse); o.start(t); o.stop(t + 0.4);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.09 * vel, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
  }
  tick(t, accent) {
    const ctx = this.ctx, s = this._src(this.noiseBuf, false);
    const hp = ctx.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = accent ? 3200 : 5200; hp.Q.value = 3;
    const g = ctx.createGain(); s.connect(hp).connect(g).connect(this.layer.tick);
    g.gain.setValueAtTime(accent ? 0.35 : 0.18, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    s.start(t, Math.random() * 3); s.stop(t + 0.08);
  }

  // cinematic hits
  boom(gain = 1) {
    if (!this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(28, t + 4);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5 * gain, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 6);
    o.connect(g); g.connect(this.musicBus); g.connect(this.hall); o.start(t); o.stop(t + 6.2);
    const n = this._src(this.brownBuf, false), lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 400;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.6 * gain, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 3);
    n.connect(lp).connect(ng); ng.connect(this.hall); ng.connect(this.musicBus); n.start(t); n.stop(t + 3.2);
  }
  riser(dur = 6, gain = 1) {
    if (!this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const n = this._src(this.pinkBuf), bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2;
    bp.frequency.setValueAtTime(200, t); bp.frequency.exponentialRampToValueAtTime(6000, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.25 * gain, t + dur); g.gain.linearRampToValueAtTime(0, t + dur + 0.1);
    n.connect(bp).connect(g); g.connect(this.hall); g.connect(this.musicBus); n.start(t); n.stop(t + dur + 0.2);
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(440, t + dur);
    const lp = ctx.createBiquadFilter(); lp.frequency.setValueAtTime(300, t); lp.frequency.exponentialRampToValueAtTime(3000, t + dur);
    const og = ctx.createGain(); og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(0.05 * gain, t + dur); og.gain.linearRampToValueAtTime(0, t + dur + 0.05);
    o.connect(lp).connect(og); og.connect(this.hall); og.connect(this.musicBus); o.start(t); o.stop(t + dur + 0.1);
  }
  // a held, swelling chord for big reveals (independent of the scheduler)
  swell(notes, dur = 14) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    notes.forEach((n, i) => { this.organ(t + i * 0.08, n, dur); this.choir(t + 0.5 + i * 0.1, n + 12, dur); });
  }

  // ------------------------------------------------------------------ ship ambience & sfx
  _initAmbience() {
    const ctx = this.ctx;
    // hull rumble
    const r = this._src(this.brownBuf), rl = ctx.createBiquadFilter(); rl.type = 'lowpass'; rl.frequency.value = 140;
    this.rumbleG = ctx.createGain(); this.rumbleG.gain.value = 0;
    r.connect(rl).connect(this.rumbleG).connect(this.sfxVol); r.start();
    // electrical hum
    this.humG = ctx.createGain(); this.humG.gain.value = 0; this.humG.connect(this.sfxVol);
    for (const [f, a] of [[50, .5], [100, .3], [150, .12], [200, .06]]) { const o = ctx.createOscillator(); o.frequency.value = f; const g = ctx.createGain(); g.gain.value = a; o.connect(g).connect(this.humG); o.start(); }
    // air handling
    const v = this._src(this.pinkBuf), vb = ctx.createBiquadFilter(); vb.type = 'bandpass'; vb.frequency.value = 700; vb.Q.value = 0.6;
    this.ventG = ctx.createGain(); this.ventG.gain.value = 0; v.connect(vb).connect(this.ventG).connect(this.sfxVol); v.start();
    // engine burn
    const e = this._src(this.brownBuf), el = ctx.createBiquadFilter(); el.type = 'lowpass'; el.frequency.value = 90; el.Q.value = 1.5;
    this.engLP = el; this.engG = ctx.createGain(); this.engG.gain.value = 0;
    e.connect(el).connect(this.engG).connect(this.sfxVol); e.start();
    const eo = ctx.createOscillator(); eo.type = 'sawtooth'; eo.frequency.value = 38; const eog = ctx.createGain(); eog.gain.value = 0.06;
    const eol = ctx.createBiquadFilter(); eol.frequency.value = 120; eo.connect(eol).connect(eog).connect(this.engG); eo.start(); this.engOsc = eo;
    // reactor, spatial
    this.reactor = this._spatial(0, 2, 13, 2.5);
    this.reactorG = ctx.createGain(); this.reactorG.gain.value = 0; this.reactorG.connect(this.reactor);
    for (const [f, a] of [[60, .6], [120, .35], [180, .2], [240, .1], [397, .03]]) { const o = ctx.createOscillator(); o.frequency.value = f; o.detune.value = rand(-4, 4); const g = ctx.createGain(); g.gain.value = a; o.connect(g).connect(this.reactorG); o.start(); }
    const rn = this._src(this.pinkBuf), rbp = ctx.createBiquadFilter(); rbp.type = 'bandpass'; rbp.frequency.value = 320; rbp.Q.value = 1.2;
    const rng = ctx.createGain(); rng.gain.value = 0.6; rn.connect(rbp).connect(rng).connect(this.reactorG); rn.start();
    this.reactorWobble = ctx.createOscillator(); this.reactorWobble.frequency.value = 0.27; const rwg = ctx.createGain(); rwg.gain.value = 0.08;
    // pumps, spatial
    this.pumps = this._spatial(2.5, 1, 11, 2);
    this.pumpG = ctx.createGain(); this.pumpG.gain.value = 0; this.pumpG.connect(this.pumps);
    const pn = this._src(this.noiseBuf), pbp = ctx.createBiquadFilter(); pbp.type = 'bandpass'; pbp.frequency.value = 1400; pbp.Q.value = 4;
    const plfo = ctx.createOscillator(); plfo.frequency.value = 11; const plg = ctx.createGain(); plg.gain.value = 0.4;
    const pam = ctx.createGain(); pam.gain.value = 0.5; plfo.connect(plg).connect(pam.gain);
    pn.connect(pbp).connect(pam).connect(this.pumpG); pn.start(); plfo.start();
    this.cavG = ctx.createGain(); this.cavG.gain.value = 0; // cavitation rattle
    const cn = this._src(this.noiseBuf), chp = ctx.createBiquadFilter(); chp.type = 'highpass'; chp.frequency.value = 2500;
    const clfo = ctx.createOscillator(); clfo.type = 'square'; clfo.frequency.value = 17; const clg = ctx.createGain(); clg.gain.value = 0.5;
    const cam = ctx.createGain(); cam.gain.value = 0.5; clfo.connect(clg).connect(cam.gain);
    cn.connect(chp).connect(cam).connect(this.cavG).connect(this.pumps); cn.start(); clfo.start();
    // alarm
    this.alarmG = ctx.createGain(); this.alarmG.gain.value = 0; this.alarmG.connect(this.sfxVol); this.alarmG.connect(this.room);
    this.alarmOsc = ctx.createOscillator(); this.alarmOsc.type = 'square'; this.alarmOsc.frequency.value = 620;
    const alp = ctx.createBiquadFilter(); alp.type = 'lowpass'; alp.frequency.value = 1800;
    const agate = ctx.createGain(); agate.gain.value = 0;
    this.alarmOsc.connect(alp).connect(agate).connect(this.alarmG); this.alarmOsc.start();
    this.alarmGate = agate; this.alarmLevel = 0; this._alarmNext = 0;
    // fire, spatial (positioned when used)
    this.fire = this._spatial(0, 1, 4, 1.5);
    this.fireG = ctx.createGain(); this.fireG.gain.value = 0; this.fireG.connect(this.fire);
    const fn = this._src(this.pinkBuf), fbp = ctx.createBiquadFilter(); fbp.type = 'lowpass'; fbp.frequency.value = 900;
    fn.connect(fbp).connect(this.fireG); fn.start();
    // radio static bed
    this.staticG = ctx.createGain(); this.staticG.gain.value = 0;
    const sn = this._src(this.noiseBuf), sbp = ctx.createBiquadFilter(); sbp.type = 'bandpass'; sbp.frequency.value = 2400; sbp.Q.value = 0.8;
    sn.connect(sbp).connect(this.staticG).connect(this.sfx); sn.start();
  }
  _spatial(x, y, z, ref) {
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = ref; p.rolloffFactor = 1.3; p.maxDistance = 60;
    this._setPos(p, x, y, z);
    p.connect(this.sfx);
    return p;
  }
  _setPos(p, x, y, z) {
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
  }
  setListener(pos, fwd, up) {
    if (!this.ready) return;
    const L = this.ctx.listener;
    if (L.positionX) {
      const t = this.ctx.currentTime;
      L.positionX.setTargetAtTime(pos.x, t, 0.02); L.positionY.setTargetAtTime(pos.y, t, 0.02); L.positionZ.setTargetAtTime(pos.z, t, 0.02);
      L.forwardX.setTargetAtTime(fwd.x, t, 0.02); L.forwardY.setTargetAtTime(fwd.y, t, 0.02); L.forwardZ.setTargetAtTime(fwd.z, t, 0.02);
      L.upX.setTargetAtTime(up.x, t, 0.02); L.upY.setTargetAtTime(up.y, t, 0.02); L.upZ.setTargetAtTime(up.z, t, 0.02);
    } else { L.setPosition(pos.x, pos.y, pos.z); L.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z); }
  }

  // called every frame with ship state
  updateShip(s, dt, inside) {
    if (!this.ready) return;
    const t = this.ctx.currentTime, k = 0.25;
    const powered = s.genMW > 0.5 || s.shore;
    this.humG.gain.setTargetAtTime(inside ? (powered ? 0.012 : 0.003) : 0, t, k);
    this.ventG.gain.setTargetAtTime(inside && s.loads.life.on && s.loads.life.powered ? 0.05 : 0.0, t, 0.8);
    this.rumbleG.gain.setTargetAtTime(inside ? 0.12 + s.throttleAct * 0.25 : 0.04, t, k);
    this.reactorG.gain.setTargetAtTime(inside ? Math.min(0.5, s.reactorMW / 120 * 0.45 + (s.reactorMW > 1 ? 0.04 : 0)) : 0, t, 0.6);
    const pumps = (s.pumpA.run ? 1 : 0) + (s.pumpB.run ? 1 : 0);
    this.pumpG.gain.setTargetAtTime(inside ? pumps * 0.05 : 0, t, 0.4);
    this.cavG.gain.setTargetAtTime(inside && s.pumpA.cavitating && s.pumpA.run ? 0.25 : 0, t, 0.3);
    const thr = s.throttleAct;
    this.engG.gain.setTargetAtTime(thr > 0.01 ? (inside ? 0.25 : 0.4) * Math.sqrt(thr) : 0, t, 0.5);
    this.engLP.frequency.setTargetAtTime(70 + thr * 220, t, 0.5);
    this.engOsc.frequency.setTargetAtTime(32 + thr * 20, t, 0.5);
  }
  setAlarm(level) {
    if (!this.ready) return;
    this.alarmLevel = level;
    const t = this.ctx.currentTime;
    this.alarmG.gain.setTargetAtTime(level ? (level > 1 ? 0.09 : 0.05) : 0, t, 0.05);
  }
  frame() {
    if (!this.ready || !this.alarmLevel) return;
    const t = this.ctx.currentTime;
    if (t < this._alarmNext) return;
    const g = this.alarmGate.gain, f = this.alarmOsc.frequency;
    if (this.alarmLevel > 1) { // klaxon: two-tone whoop
      f.setValueAtTime(520, t); f.linearRampToValueAtTime(880, t + 0.55);
      g.setValueAtTime(0, t); g.linearRampToValueAtTime(1, t + 0.03); g.setValueAtTime(1, t + 0.55); g.linearRampToValueAtTime(0, t + 0.62);
      this._alarmNext = t + 0.9;
    } else { // master caution chime
      f.setValueAtTime(1046, t); g.setValueAtTime(0, t); g.linearRampToValueAtTime(0.6, t + 0.01); g.exponentialRampToValueAtTime(0.001, t + 0.35);
      f.setValueAtTime(784, t + 0.38); g.setValueAtTime(0.6, t + 0.38); g.exponentialRampToValueAtTime(0.001, t + 0.8);
      this._alarmNext = t + 2.6;
    }
  }
  setFire(on, pos) { if (!this.ready) return; if (pos) this._setPos(this.fire, pos.x, pos.y, pos.z); this.fireG.gain.setTargetAtTime(on ? 0.6 : 0, this.ctx.currentTime, 0.4); }
  setStatic(v) { if (this.ready) this.staticG.gain.setTargetAtTime(v, this.ctx.currentTime, 0.2); }

  _oneshot(build, dur) { if (!this.ready) return; const t = this.ctx.currentTime; build(this.ctx, t); }
  _out(pos) { return pos ? this._spatialOnce(pos) : this.sfx; }
  _spatialOnce(pos) { const p = this.ctx.createPanner(); p.panningModel = 'HRTF'; p.refDistance = 1.5; p.rolloffFactor = 1.2; this._setPos(p, pos.x, pos.y, pos.z); p.connect(this.sfx); return p; }

  click(pos) { this._oneshot((ctx, t) => {
    const s = this._src(this.noiseBuf, false), bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3800; bp.Q.value = 2;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.4, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
    s.connect(bp).connect(g).connect(this._out(pos)); s.start(t, Math.random()); s.stop(t + 0.05);
    const o = ctx.createOscillator(); o.frequency.value = 1900; const og = ctx.createGain(); og.gain.setValueAtTime(0.05, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    o.connect(og).connect(this._out(pos)); o.start(t); o.stop(t + 0.07);
  }); }
  blip(f = 1200, gain = 0.06) { this._oneshot((ctx, t) => {
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f, t);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    o.connect(g).connect(this.sfx); o.start(t); o.stop(t + 0.2);
  }); }
  // lift car: a low motor whir that rises and settles
  lift(dur = 1.6) { this._oneshot((ctx, t) => {
    const n = this._src(this.brownBuf, false), lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(90, t); lp.frequency.linearRampToValueAtTime(260, t + dur * 0.5); lp.frequency.linearRampToValueAtTime(80, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.9, t + 0.3); g.gain.setValueAtTime(0.9, t + dur - 0.4); g.gain.linearRampToValueAtTime(0, t + dur);
    n.connect(lp).connect(g).connect(this.sfx); n.start(t); n.stop(t + dur + 0.05);
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(110, t); o.frequency.linearRampToValueAtTime(165, t + dur * 0.5); o.frequency.linearRampToValueAtTime(100, t + dur);
    const og = ctx.createGain(); og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(0.035, t + 0.3); og.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(og).connect(this.sfx); o.start(t); o.stop(t + dur + 0.05);
  }); }
  // armoured window shutters: a heavy grinding roll with a deep motor under it
  shutter(dur = 8, gain = 1) { this._oneshot((ctx, t) => {
    const n = this._src(this.brownBuf, false), bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 180; bp.Q.value = 0.8;
    const am = ctx.createGain(); am.gain.value = 0.6; const lfo = ctx.createOscillator(); lfo.frequency.value = 9; const lg = ctx.createGain(); lg.gain.value = 0.4; lfo.connect(lg).connect(am.gain);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.9 * gain, t + 0.6); g.gain.setValueAtTime(0.9 * gain, t + dur - 1); g.gain.linearRampToValueAtTime(0, t + dur);
    n.connect(bp).connect(am).connect(g); g.connect(this.sfx); g.connect(this.hall); n.start(t); n.stop(t + dur + 0.1); lfo.start(t); lfo.stop(t + dur + 0.1);
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 46; const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 160;
    const og = ctx.createGain(); og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(0.12 * gain, t + 0.8); og.gain.setValueAtTime(0.12 * gain, t + dur - 1); og.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(lp).connect(og).connect(this.sfx); o.start(t); o.stop(t + dur + 0.1);
  }); setTimeout(() => this.clunk(null, 0.5), 150); setTimeout(() => this.clunk(null, 0.4), dur * 1000 - 200); }
  confirm() { this.blip(880, 0.05); setTimeout(() => this.blip(1320, 0.05), 90); }
  deny() { this.blip(300, 0.07); setTimeout(() => this.blip(240, 0.07), 110); }
  clunk(pos, big = 1) { this._oneshot((ctx, t) => {
    const out = this._out(pos);
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(140 * big, t); o.frequency.exponentialRampToValueAtTime(50, t + 0.15);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.7, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.32);
    const s = this._src(this.noiseBuf, false), bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 5;
    const sg = ctx.createGain(); sg.gain.setValueAtTime(0.5, t); sg.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    s.connect(bp).connect(sg).connect(out); s.start(t, Math.random()); s.stop(t + 0.14);
    // metallic ring
    for (const f of [823, 1271, 2107]) { const r = ctx.createOscillator(); r.frequency.value = f * rand(.97, 1.03); const rg = ctx.createGain(); rg.gain.setValueAtTime(0.025, t); rg.gain.exponentialRampToValueAtTime(0.0001, t + 0.9); r.connect(rg).connect(out); r.start(t); r.stop(t + 1); }
  }); }
  hiss(pos, dur = 1.2, gain = 0.4) { this._oneshot((ctx, t) => {
    const s = this._src(this.noiseBuf), hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.05); g.gain.setValueAtTime(gain, t + dur * 0.6); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(hp).connect(g).connect(this._out(pos)); s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }); }
  footstep(run) { this._oneshot((ctx, t) => {
    const s = this._src(this.noiseBuf, false), lp = ctx.createBiquadFilter(); lp.type = 'bandpass'; lp.frequency.value = rand(500, 800); lp.Q.value = 1.5;
    const g = ctx.createGain(); const a = run ? 0.22 : 0.13; g.gain.setValueAtTime(a, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    s.connect(lp).connect(g).connect(this.sfx); s.start(t, Math.random() * 3); s.stop(t + 0.1);
    const o = ctx.createOscillator(); o.frequency.value = rand(1400, 2200); const og = ctx.createGain(); og.gain.setValueAtTime(a * 0.06, t); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    o.connect(og).connect(this.sfx); o.start(t); o.stop(t + 0.26);
  }); }
  impact(strength = 1) { this._oneshot((ctx, t) => {
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(30, t + 0.5);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.8 * strength, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    o.connect(g).connect(this.sfx); o.start(t); o.stop(t + 0.75);
    const s = this._src(this.noiseBuf, false), bp = ctx.createBiquadFilter(); bp.type = 'lowpass'; bp.frequency.value = 2500;
    const sg = ctx.createGain(); sg.gain.setValueAtTime(0.5 * strength, t); sg.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    s.connect(bp).connect(sg).connect(this.sfx); s.start(t, Math.random()); s.stop(t + 0.45);
    for (const f of [311, 587, 991, 1460]) { const r = ctx.createOscillator(); r.frequency.value = f * rand(.95, 1.05); const rg = ctx.createGain(); rg.gain.setValueAtTime(0.03 * strength, t); rg.gain.exponentialRampToValueAtTime(0.0001, t + 1.8); r.connect(rg).connect(this.sfx); r.start(t); r.stop(t + 1.9); }
  }); }
  creak() { this._oneshot((ctx, t) => {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; const base = rand(60, 110);
    o.frequency.setValueAtTime(base, t); o.frequency.linearRampToValueAtTime(base * rand(0.8, 1.3), t + 1.2);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = rand(400, 900); bp.Q.value = 8;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.03, t + 0.3); g.gain.linearRampToValueAtTime(0, t + 1.3);
    o.connect(bp).connect(g).connect(this.sfx); o.start(t); o.stop(t + 1.4);
  }); }
  radio(open = true) { this._oneshot((ctx, t) => {
    const s = this._src(this.noiseBuf, false), bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2000; bp.Q.value = 1;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    s.connect(bp).connect(g).connect(this.sfx); s.start(t, Math.random()); s.stop(t + 0.2);
    const o = ctx.createOscillator(); o.frequency.value = open ? 1650 : 1250; const og = ctx.createGain(); og.gain.setValueAtTime(0.035, t + 0.02); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.connect(og).connect(this.sfx); o.start(t + 0.02); o.stop(t + 0.14);
  }); }
  thrusterPuff() { this._oneshot((ctx, t) => {
    const s = this._src(this.noiseBuf, false), bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 600; bp.Q.value = 0.7;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0, t); g.gain.linearRampToValueAtTime(0.12, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    s.connect(bp).connect(g).connect(this.sfx); s.start(t, Math.random()); s.stop(t + 0.4);
  }); }
  powerUp() { this._oneshot((ctx, t) => {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(40, t); o.frequency.exponentialRampToValueAtTime(220, t + 2.5);
    const lp = ctx.createBiquadFilter(); lp.frequency.setValueAtTime(200, t); lp.frequency.exponentialRampToValueAtTime(1200, t + 2.5);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.06, t + 2); g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    o.connect(lp).connect(g).connect(this.sfx); o.start(t); o.stop(t + 3.3);
  }); }
  powerDown() { this._oneshot((ctx, t) => {
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(30, t + 2.2);
    const lp = ctx.createBiquadFilter(); lp.frequency.value = 900;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.08, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
    o.connect(lp).connect(g).connect(this.sfx); o.start(t); o.stop(t + 2.5);
  }); }
  sparks(pos) { this._oneshot((ctx, t) => {
    for (let i = 0; i < 9; i++) {
      const tt = t + Math.random() * 0.5;
      const s = this._src(this.noiseBuf, false), hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3000;
      const g = ctx.createGain(); g.gain.setValueAtTime(0.25, tt); g.gain.exponentialRampToValueAtTime(0.001, tt + 0.03);
      s.connect(hp).connect(g).connect(this._out(pos)); s.start(tt, Math.random() * 3); s.stop(tt + 0.04);
    }
  }); }
  dock() { this._oneshot((ctx, t) => { this.clunk(null, 0.6); setTimeout(() => this.hiss(null, 2.2, 0.25), 200); }); }
}
