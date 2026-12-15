// Recorded sound effects (Sonniss GDC bundles, royalty-free), shipped as base64 mp3 inside assets/bin/sfx.js.
export class Sfx {
  constructor(audio) { this.a = audio; this.buf = {}; this.last = {}; }
  async load() {
    const mod = await import('../assets/bin/sfx.js');
    const ctx = this.a.ctx;
    await Promise.all(Object.entries(mod.default).map(async ([k, b64]) => {
      const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      try { this.buf[k] = await ctx.decodeAudioData(bin.buffer); } catch (e) { console.warn('sfx', k, e); }
    }));
  }
  // one shot; minGap keeps rapid fire from stacking hundreds of voices
  play(name, { vol = 1, rate = 1, pan = 0, jitter = 0.06, minGap = 0, lp = 0 } = {}) {
    const ctx = this.a.ctx, b = this.buf[name];
    if (!ctx || !b || vol < 0.004) return null;
    const now = ctx.currentTime;
    if (minGap && now - (this.last[name] || 0) < minGap) return null;
    this.last[name] = now;
    const s = ctx.createBufferSource(); s.buffer = b;
    s.playbackRate.value = rate * (1 + (Math.random() * 2 - 1) * jitter);
    const g = ctx.createGain(); g.gain.value = vol;
    const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan));
    let n = s;
    if (lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; n.connect(f); n = f; }
    n.connect(g).connect(p).connect(this.a.sfx);
    s.start();
    return { s, g };
  }
  loop(name, vol = 0) {
    const ctx = this.a.ctx, b = this.buf[name];
    if (!ctx || !b) return null;
    const s = ctx.createBufferSource(); s.buffer = b; s.loop = true;
    const g = ctx.createGain(); g.gain.value = vol;
    s.connect(g).connect(this.a.sfx); s.start();
    return { s, g, set: (v, rate) => { g.gain.setTargetAtTime(v, ctx.currentTime, 0.08); if (rate) s.playbackRate.setTargetAtTime(rate, ctx.currentTime, 0.1); } };
  }
}
