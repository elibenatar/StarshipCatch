/**
 * Chooses how large Ultra draws. Temporal upscaling hides the changes, so this can move both ways freely:
 * down at once when frames run late, and back up within seconds rather than minutes.
 */
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export class Pace {
  static readonly MIN = 0.65;
  static readonly MAX = 1.25;
  scale = 1;
  /** Smoothed GPU time, ms, or 0 while unknown. */
  gpu = 0;
  private frame = 16.7; private late = 0; private spare = 0; private wait = 4; private sinceUp = 1e9; private hold = 0;

  reset() { this.scale = 1; this.gpu = 0; this.frame = 16.7; this.late = this.spare = 0; this.wait = 4; this.sinceUp = 1e9; this.hold = 1.5; }

  /** dt: seconds since the last frame. gpu: milliseconds the card spent on a recent frame, if it can tell. */
  update(dt: number, gpu: number | null): number {
    if (dt <= 0 || dt > 0.25) return this.scale; // a pause or a loading hitch says nothing about drawing
    this.sinceUp += dt; this.frame += (dt * 1000 - this.frame) * 0.06;
    if (gpu !== null) this.gpu += (gpu - this.gpu) * (this.gpu ? 0.08 : 1);
    if ((this.hold -= dt) > 0) return this.scale; // let the last change show in the timings
    if (this.gpu > 0) {
      // drawing time grows with the area, so the size that fits follows from one measurement; aim at 13 of 16.7 ms
      const fits = this.scale * Math.sqrt(13 / this.gpu);
      this.late = this.gpu > 15.2 ? this.late + dt : 0; this.spare = this.gpu < 10.8 ? this.spare + dt : 0;
      if (this.late > 0.4) this.set(Math.max(fits, this.scale - 0.3)); else if (this.spare > 1.5) this.set(Math.min(fits, this.scale + 0.12));
      return this.scale;
    }
    // no GPU clock: frames only show when things are too slow, so try upwards now and then and remember failures
    this.late = this.frame > 20 ? this.late + dt : 0; this.spare = this.frame < 17.6 ? this.spare + dt : 0;
    if (this.late > 0.8) {
      // the last step up was too far: go back to what worked, and leave it longer before trying again
      if (this.sinceUp < 5) { this.wait = Math.min(60, this.wait * 2); this.set(this.scale - 0.05); }
      else this.set(this.scale * clamp(Math.sqrt(16 / this.frame), 0.72, 0.94));
    } else if (this.spare > this.wait) { this.set(this.scale + 0.05); this.sinceUp = 0; }
    return this.scale;
  }
  private set(v: number) {
    v = clamp(Math.round(v * 20) / 20, Pace.MIN, Pace.MAX);
    this.late = this.spare = 0;
    if (Math.abs(v - this.scale) < 0.03) return;
    this.scale = v; this.hold = 0.7; this.frame = 16.7; if (this.gpu) this.gpu = 13;
  }
}

/** Reads how long the card itself spends on a frame, where the browser allows it. */
export class GpuClock {
  private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly waiting: WebGLQuery[] = []; private readonly free: WebGLQuery[] = []; private open: WebGLQuery | null = null;
  last: number | null = null;
  constructor(private readonly gl: WebGL2RenderingContext) { this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'); }
  begin() {
    if (!this.ext || this.waiting.length > 6) return;
    const q = this.free.pop() ?? this.gl.createQuery(); if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q); this.open = q;
  }
  end() {
    const { gl, ext } = this; this.last = null; if (!ext) return;
    if (this.open) { gl.endQuery(ext.TIME_ELAPSED_EXT); this.waiting.push(this.open); this.open = null; }
    const bad = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (this.waiting.length && (gl.getQueryParameter(this.waiting[0], gl.QUERY_RESULT_AVAILABLE) as boolean)) {
      const q = this.waiting.shift()!, ms = (gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6; this.free.push(q);
      if (!bad && ms > 0.05 && ms < 500) this.last = ms;
    }
  }
}
