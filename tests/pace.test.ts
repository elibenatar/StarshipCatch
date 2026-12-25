import { describe, expect, it } from 'vitest';
import { Pace } from '../src/render/ultra/pace.ts';

/** A graphics card that needs `cost` ms at scale 1, of which a tenth does not depend on size, on a 60 Hz screen. */
function run(cost: (t: number) => number, seconds: number, clock: boolean, p = new Pace()) {
  const log: number[] = []; let changes = 0, last = p.scale;
  for (let t = 0; t < seconds;) {
    const ms = cost(t) * (0.1 + 0.9 * p.scale ** 2) * (0.97 + 0.06 * Math.abs(Math.sin(t * 37))), dt = Math.max(1, Math.ceil(ms / 16.67)) * 0.01667;
    p.update(dt, clock ? ms : null); t += dt; log.push(ms); if (p.scale !== last) { changes++; last = p.scale; }
  }
  return { p, changes, end: log.slice(-120).reduce((a, b) => a + b, 0) / 120 };
}

describe('Ultra resolution control', () => {
  for (const clock of [true, false]) {
    const how = clock ? 'with a GPU clock' : 'from frame times alone';
    it(`gives a fast card full size, ${how}`, () => { expect(run(() => 5, 60, clock).p.scale).toBe(Pace.MAX); });
    it(`settles a slower card under 16.7 ms, ${how}`, () => { const r = run(() => 22, 40, clock); expect(r.end).toBeLessThan(16.7); expect(r.p.scale).toBeGreaterThan(0.7); });
    it(`never goes below the floor, ${how}`, () => { expect(run(() => 90, 30, clock).p.scale).toBe(Pace.MIN); });
    it(`recovers after a rough patch, ${how}`, () => { expect(run((t) => (t < 8 ? 40 : 7), clock ? 24 : 70, clock).p.scale).toBeGreaterThanOrEqual(1); });
    it(`does not hunt up and down, ${how}`, () => { const p = new Pace(); run(() => 14, 20, clock, p); expect(run(() => 14, 60, clock, p).changes).toBeLessThan(clock ? 3 : 12); });
  }
  it('ignores pauses and loading hitches', () => { const p = new Pace(); p.reset(); for (let i = 0; i < 50; i++) p.update(0.4, null); expect(p.scale).toBe(1); });
});
