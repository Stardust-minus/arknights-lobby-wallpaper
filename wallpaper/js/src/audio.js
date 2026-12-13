// audio.js — the lobby BGM with Web Audio (the client: intro then loop on the DSP clock, no fade at the join; a change
// of track crossfades over the bank's crossfade, 1 s for every lobby track): a bank's intro then its loop, joined on the exact sample (the loop source
// starts intro.length samples after the intro, both on sample boundaries of a context running at the tracks' own rate,
// so nothing is resampled at the join), the loop by AudioBufferSourceNode.loop; a change of track crossfades over the
// bank's crossfade seconds; the volume; Wallpaper Engine's pause fades out and suspends, its resume picks up again.
// A plain browser lets audio start only after a gesture: the first click / key resumes the context (Wallpaper Engine
// has no such rule).
import { xhr, assetUrl } from './util/load.js';

const RATE = 44100;
const PAUSE_FADE = 0.4;

export class Bgm {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.volume = 0.8;
    this.track = null;      // { id, gain, sources, music }
    this.cache = new Map(); // id → Promise<{ intro, loop }>
    this.paused = false;
    this.want = null;       // the music asked for (null: silence)
    this.seq = 0;
  }

  _context() {
    if (this.ctx) return this.ctx;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    try { this.ctx = new AC({ sampleRate: RATE, latencyHint: 'playback' }); } catch { this.ctx = new AC(); }
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.ctx.destination);
    const resume = () => { if (!this.paused && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); };
    for (const ev of ['pointerdown', 'keydown', 'mousedown']) globalThis.addEventListener?.(ev, resume, { capture: true });
    return this.ctx;
  }

  /** Decoded intro (or null) and loop of a catalog music; the last few kept. */
  decode(music) {
    let p = this.cache.get(music.id);
    if (!p) {
      const ctx = this._context();
      const dec = (path) => (path ? xhr(assetUrl(path), 'arraybuffer').then((b) => ctx.decodeAudioData(b)) : Promise.resolve(null));
      // Ogg files carry seam padding (export/bgm_ogg.py): keep [start, start + samples) — scaled when the decoder
      // resampled a 48 kHz track to the context's rate
      const k = ctx.sampleRate / (Number(music.sampleRate) || ctx.sampleRate);
      const cut = (buf, start, n) => {
        if (!buf || (!start && !(n > 0))) return buf;
        const s0 = Math.round((Number(start) || 0) * k), len = Math.max(1, Math.min(n > 0 ? Math.round(n * k) : buf.length - s0, buf.length - s0));
        if (s0 === 0 && len === buf.length) return buf;
        const out = ctx.createBuffer(buf.numberOfChannels, len, buf.sampleRate);
        for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(s0, s0 + len), c);
        return out;
      };
      p = Promise.all([dec(music.intro), dec(music.loop)]).then(([intro, loop]) => ({
        intro: cut(intro, music.introStart, music.introSamples), loop: cut(loop, music.loopStart, music.loopSamples) }));
      p.catch(() => this.cache.delete(music.id));
      this.cache.set(music.id, p);
      while (this.cache.size > 4) { const k = this.cache.keys().next().value; if (k === music.id) break; this.cache.delete(k); }
    }
    return p;
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master && !this.paused) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
  }

  /** Play a catalog music (null: fade to silence). Same track: nothing changes. */
  async play(music) {
    this.want = music || null;
    if ((this.track?.id || null) === (music?.id || null)) return;
    const seq = ++this.seq;
    const ctx = this._context();
    if (!ctx) return;
    const old = this.track;
    if (!music) { this.track = null; if (old) this._fadeOut(old, old.music.crossfade); return; }
    let bufs;
    try { bufs = await this.decode(music); } catch (e) { console.warn('[bgm] decode failed', music.id, e?.message || e); return; }
    if (seq !== this.seq) return;
    const xf = Math.max(0, Number(music.crossfade) || 0);
    const gain = ctx.createGain();
    const level = Number.isFinite(music.volume) ? music.volume : 1;
    gain.connect(this.master);
    const sr = ctx.sampleRate;
    // on a sample boundary: the loop's start (t0 + intro.length / sr) is one too
    const t0 = Math.ceil((ctx.currentTime + 0.1) * sr) / sr;
    if (xf > 0 && old) { gain.gain.setValueAtTime(0, t0); gain.gain.linearRampToValueAtTime(level, t0 + xf); } else gain.gain.setValueAtTime(level, t0);
    const sources = [];
    let at = t0;
    if (bufs.intro) {
      const s = ctx.createBufferSource(); s.buffer = bufs.intro; s.connect(gain); s.start(at); sources.push(s);
      at = t0 + bufs.intro.length / sr;
    }
    const l = ctx.createBufferSource(); l.buffer = bufs.loop; l.loop = true; l.connect(gain); l.start(at); sources.push(l);
    this.track = { id: music.id, gain, sources, music, t0, loopAt: at };
    if (old) this._fadeOut(old, xf, t0);
  }

  _fadeOut(tr, secs, at) {
    const ctx = this.ctx, t = Math.max(at || 0, ctx.currentTime), d = Math.max(0.01, Number(secs) || 0.01);
    const g = tr.gain.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(0, t + d);
    for (const s of tr.sources) { try { s.stop(t + d + 0.05); } catch { /* not started */ } }
    setTimeout(() => { try { tr.gain.disconnect(); } catch { /* */ } }, (t + d - ctx.currentTime + 0.2) * 1000);
  }

  /** Wallpaper Engine's setPaused: fade out and suspend / resume and fade in. */
  setPaused(p) {
    this.paused = !!p;
    const ctx = this.ctx;
    if (!ctx) return;
    const g = this.master.gain, t = ctx.currentTime;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    if (p) {
      g.linearRampToValueAtTime(0, t + PAUSE_FADE);
      clearTimeout(this._susp);
      this._susp = setTimeout(() => { if (this.paused) ctx.suspend().catch(() => {}); }, PAUSE_FADE * 1000 + 50);
    } else {
      clearTimeout(this._susp);
      ctx.resume().catch(() => {}).then(() => {
        const t1 = ctx.currentTime;
        g.cancelScheduledValues(t1); g.setValueAtTime(0, t1); g.linearRampToValueAtTime(this.volume, t1 + PAUSE_FADE);
      });
    }
  }

  get state() { return this.ctx ? this.ctx.state : 'none'; }
}

/**
 * Offline check of the intro → loop join (tests): renders intro + loop scheduled as play() does and compares the
 * output with the two buffers laid end to end. Returns { maxDiff, samples }.
 */
export async function checkJoin(intro, loop, seconds = 1) {
  const sr = intro.sampleRate, ch = intro.numberOfChannels;
  const n = intro.length + Math.min(loop.length * 2, Math.round(seconds * sr));
  const off = new OfflineAudioContext(ch, n, sr);
  const a = off.createBufferSource(); a.buffer = intro; a.connect(off.destination); a.start(0);
  const b = off.createBufferSource(); b.buffer = loop; b.loop = true; b.connect(off.destination); b.start(intro.length / sr);
  const out = await off.startRendering();
  let maxDiff = 0;
  for (let c = 0; c < ch; c++) {
    const o = out.getChannelData(c), I = intro.getChannelData(c), L = loop.getChannelData(c);
    for (let i = Math.max(0, intro.length - 2048); i < n; i++) {
      const want = i < intro.length ? I[i] : L[(i - intro.length) % loop.length];
      const d = Math.abs(o[i] - want);
      if (d > maxDiff) maxDiff = d;
    }
  }
  return { maxDiff, samples: n };
}
