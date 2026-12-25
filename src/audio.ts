import type { Sim, SimEvent } from './sim/sim.ts';
import { clamp, smoothstep } from './sim/world.ts';

/** Everything is synthesised: filtered noise for engines and wind, short bursts for events. */
export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private engine!: { g: GainNode; f: BiquadFilterNode }; private crackle!: { g: GainNode; f: BiquadFilterNode };
  private sub!: { g: GainNode; f: BiquadFilterNode }; private wind!: { g: GainNode; f: BiquadFilterNode }; private jets!: { g: GainNode; f: BiquadFilterNode };
  volume = 0.7;

  /** Must be called from a click or key press. */
  start() {
    if (this.ctx) { void this.ctx.resume(); return; }
    try { this.ctx = new AudioContext(); } catch { return; }
    const c = this.ctx, n = c.sampleRate * 4;
    this.noise = c.createBuffer(1, n, c.sampleRate);
    const d = this.noise.getChannelData(0);
    let b = 0;
    for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; b = b * 0.97 + w * 0.03; d[i] = w * 0.35 + b * 3.2; }
    const comp = c.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 6;
    this.master = c.createGain(); this.master.gain.value = this.volume;
    this.master.connect(comp).connect(c.destination);
    const ch = (type: BiquadFilterType, freq: number, q: number, rate: number) => {
      const s = c.createBufferSource(); s.buffer = this.noise; s.loop = true; s.playbackRate.value = rate;
      const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
      const g = c.createGain(); g.gain.value = 0;
      s.connect(f).connect(g).connect(this.master); s.start(0, Math.random() * 3);
      return { g, f };
    };
    this.engine = ch('lowpass', 420, 0.4, 0.62); this.crackle = ch('bandpass', 1500, 0.6, 0.9); this.sub = ch('lowpass', 70, 1.2, 0.35);
    this.wind = ch('bandpass', 600, 0.5, 1); this.jets = ch('highpass', 2600, 0.5, 1.2);
  }
  setVolume(v: number) { this.volume = v; if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }

  update(s: Sim | null, dist: number, onboard: boolean, paused: boolean) {
    const c = this.ctx; if (!c) return;
    const set = (p: AudioParam, v: number, tau = 0.08) => p.setTargetAtTime(v, c.currentTime, tau);
    if (!s || paused) { for (const x of [this.engine, this.crackle, this.sub, this.wind, this.jets]) set(x.g.gain, 0, 0.15); return; }
    const air = clamp(s.air.rho / 0.9, 0, 1), hear = Math.max(Math.pow(air, 0.4), onboard ? 0.42 : 0.22);
    const near = clamp(140 / Math.max(dist, 60), 0.06, 1.4);
    const p = clamp(s.thrust / 3.2e7, 0, 1), k = Math.sqrt(p) * hear * Math.sqrt(near);
    set(this.engine.g.gain, k * 0.95); set(this.engine.f.frequency, 130 + 620 * air * (0.4 + 0.6 * p));
    set(this.crackle.g.gain, k * 0.34 * air * (0.55 + 0.45 * Math.random()), 0.02);
    set(this.sub.g.gain, k * 1.5);
    const q = clamp(s.dynP / 9e4, 0, 1);
    set(this.wind.g.gain, Math.pow(q, 0.6) * 0.5 * (s.finished ? 0.2 : 1)); set(this.wind.f.frequency, 260 + 1500 * Math.sqrt(q));
    const j = s.rcs && !s.finished ? Math.max(Math.abs(s.jets.x), Math.abs(s.jets.y), Math.abs(s.jets.z)) : 0;
    set(this.jets.g.gain, j > 0.12 && s.dynP < 12000 ? 0.07 * j * (0.4 + 0.6 * air) : 0, 0.03);
  }

  private burst(dur: number, freq: number, gain: number, type: BiquadFilterType = 'lowpass', to = freq * 0.3, delay = 0) {
    const c = this.ctx; if (!c) return;
    const t = c.currentTime + delay, s = c.createBufferSource(); s.buffer = this.noise;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.frequency.exponentialRampToValueAtTime(Math.max(to, 20), t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(this.master); s.start(t, Math.random() * 3, dur + 0.05);
  }
  private tone(freq: number, dur: number, gain: number, delay = 0, type: OscillatorType = 'sine') {
    const c = this.ctx; if (!c) return;
    const t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dur + 0.05);
  }

  event(e: SimEvent) {
    if (!this.ctx) return;
    switch (e.type) {
      case 'separation': this.burst(1.3, 300, 1.2); this.tone(48, 0.7, 0.6); break;
      case 'deploy': this.burst(0.35, 700, 0.35, 'bandpass', 200); this.tone(196, 0.3, 0.06, 0, 'triangle'); break;
      case 'liftoff': this.burst(3.2, 420, 1.5, 'lowpass', 60); this.tone(34, 2.6, 0.8); break;
      case 'ignition': this.burst(0.9, 900, 0.55 + 0.02 * e.n, 'lowpass', 160); break;
      case 'shutdown': this.burst(0.5, 500, 0.25, 'bandpass', 120); break;
      case 'arms': for (let i = 0; i < 3; i++) this.tone(78 + i * 31, 2.4, 0.05, i * 0.06, 'sawtooth'); break;
      case 'contact': {
        const v = smoothstep(0, 5, e.v) + 0.4;
        this.burst(0.7, 1800, 0.6 * v, 'bandpass', 300);
        for (const [f, d] of [[92, 2.2], [147, 1.7], [233, 1.2], [391, 0.9], [612, 0.6]]) this.tone(f, d, 0.13 * v, 0, 'triangle');
        break;
      }
      case 'caught': this.tone(660, 0.18, 0.08, 0.2); this.tone(880, 0.4, 0.08, 0.36); break;
      case 'crash': this.burst(4.5, 900, 2.6, 'lowpass', 40); this.burst(2.2, 2600, 0.7, 'bandpass', 200, 0.05); this.tone(38, 2.2, 1.1); break;
      case 'splash': this.burst(3, 1800, 0.9, 'lowpass', 200); break;
      case 'callout':
        this.tone(1180, 0.05, 0.03);
        if (e.text === 'Transonic' || e.text === 'Subsonic') { this.tone(52, 0.35, 0.9); this.burst(0.3, 260, 1.2); this.burst(0.3, 260, 1.0, 'lowpass', 80, 0.22); }
    }
  }
}
