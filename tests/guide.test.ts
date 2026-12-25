import { describe, expect, it, vi } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { Autopilot } from '../src/sim/autopilot.ts';
import { advise, burnInfo, Guide, pointing } from '../src/sim/guide.ts';
import type { VehicleKind } from '../src/sim/specs.ts';
import type { WindLevel } from '../src/sim/world.ts';
import { TOWER } from '../src/sim/tower.ts';
import { handover } from './harness.ts';
import { Input, type Action } from '../src/input.ts';

const LOG = !!process.env.LOG;

/** Fly on autopilot with the assist watching; optionally take throttle and engine group from the assist. */
function watch(kind: VehicleKind, seed: number, wind: WindLevel = 'calm', follow = false) {
  const s = new Sim({ scenario: kind, seed, wind }), ap = new Autopilot(s), g = new Guide();
  const titles: string[] = [], stages: string[] = [], errors: Record<string, number[]> = {};
  let n = 0, cue = '', bad = 0, lit: { t: number; said: string } | null = null, prev = '', next = 0, few = 0, end: Guide['gates'] = [];
  while (!s.finished && s.t < 900) {
    ap.update();
    if (follow && ap.phase === 'landing' && s.ignited) { const a = advise(s); if (a.group !== s.group) s.setGroup(a.group); s.input.throttle = a.throttle; }
    s.step();
    if (n++ % 2) continue;
    g.update(s);
    const b = burnInfo(s);
    if (b && titles[titles.length - 1] !== b.title) titles.push(b.title);
    if (stages[stages.length - 1] !== g.stage) stages.push(g.stage);
    if (g.stage !== 'off') { (errors[g.stage] ??= []).push(g.error); if (!g.gates.length) few++; }
    for (const q of g.gates) { if (![q.p.x, q.p.y, q.p.z, q.dir.x, q.half, q.v].every(Number.isFinite)) bad++; if (q.cue) cue = q.cue; }
    if (b && /NaN|Infinity/.test(JSON.stringify(b))) bad++;
    if (s.ignited && g.stage === 'land' && !lit) lit = { t: s.t, said: prev };
    if (b) prev = b.value;
    if (g.gates.length) end = [...g.gates];
    if (LOG && s.t >= next) { next = s.t + (s.alt < 6000 ? 2 : 15); const q = g.gates[0]; console.log(kind, s.t.toFixed(0), g.stage, 'err', g.error.toFixed(2), 'gates', g.gates.length, q ? `next ${q.p.distanceTo(s.pos).toFixed(0)} m half ${q.half.toFixed(0)} v ${q.v.toFixed(0)}/${s.speed.toFixed(0)}` : '', b ? [b.title, b.value, b.left, b.right, b.note].join(' | ') : ''); }
  }
  return { s, titles, stages, errors, cue, bad, lit, few, end, n };
}
const share = (a: number[], ok: (v: number) => boolean) => a.filter(ok).length / a.length;

describe('HUD Assist', () => {
  for (const kind of ['booster', 'ship'] as const) {
    it(`lays a path a good ${kind} flight stays on`, () => {
      const r = watch(kind, 3);
      expect(r.s.outcome).toBe('caught');
      expect(r.bad).toBe(0);
      expect(r.cue).toBe(kind === 'ship' ? 'flip' : 'burn');
      expect(r.stages).toEqual([kind === 'ship' ? 'entry' : 'off', 'fall', 'land', 'hover', 'off']);
      // settles onto the path in the fall, and holds it through the burn and the slide
      expect(share(r.errors.fall.slice(-1200), (e) => e < 1)).toBeGreaterThan(0.95);
      expect(share(r.errors.land, (e) => e < 2)).toBeGreaterThan(0.9);
      expect(share(r.errors.hover, (e) => e < 2)).toBeGreaterThan(0.9);
      // the path ends where the vehicle hangs
      const last = r.end[r.end.length - 1].p;
      expect(Math.hypot(last.x - TOWER.catchX, last.z)).toBeLessThan(12);
      expect(r.few).toBeLessThan(400);
    }, 30000);
  }
  it('counts the booster down to each burn', () => {
    const r = watch('booster', 5);
    expect(r.titles).toEqual(['Boostback burn', 'Landing burn', 'Hover']);
    expect(r.lit!.said).toMatch(/^(Now|in 0\.)/);
  }, 30000);
  it('counts the ship down to the flip', () => {
    const r = watch('ship', 5);
    expect(r.titles.slice(0, 2)).toEqual(['Flip and landing burn', 'Flip']);
    expect(r.titles[r.titles.length - 1]).toBe('Hover');
  }, 30000);
  for (const [kind, wind] of [['booster', 'calm'], ['booster', 'strong'], ['ship', 'calm'], ['ship', 'strong']] as const) {
    it(`gives throttle advice that gets the ${kind} caught in ${wind} wind`, () => {
      expect(watch(kind, 7, wind, true).s.outcome).toBe('caught');
    }, 30000);
  }
  it('points the nose along the boostback burn, then lets go', () => {
    const s = new Sim({ scenario: 'booster', seed: 1, wind: 'calm' }), ap = new Autopilot(s);
    while (s.t < 4) { ap.update(); s.step(); }
    expect(pointing(s)!.off).toBeGreaterThan(60);
    while (s.t < 30) { ap.update(); s.step(); }
    expect(pointing(s)!.off).toBeLessThan(12);
    while (s.t < 70) { ap.update(); s.step(); }
    expect(pointing(s)).toBeNull();
    expect(burnInfo(s)).toBeNull();
  });
  for (const [kind, at] of [['booster', 235], ['booster', 262], ['ship', 330], ['ship', 392]] as const) {
    it(`keeps up with clumsy flying (${kind}, ${at} s)`, () => {
      const g = new Guide(); let bad = 0, none = 0, n = 0;
      handover(kind, 4, at, 4, 'extra', (s) => {
        g.update(s); n++;
        const b = burnInfo(s);
        if (!Number.isFinite(g.error) || g.gates.some((q) => ![q.p.x, q.p.y, q.p.z, q.half, q.v].every(Number.isFinite)) || /NaN|Infinity/.test(JSON.stringify(b))) bad++;
        if ((g.stage === 'fall' || g.stage === 'land') && !g.gates.length) none++;
      });
      expect(n).toBeGreaterThan(5); expect(bad).toBe(0); expect(none).toBeLessThan(3);
    }, 30000);
  }
  it('never tells a hovering player to cut, and B only toggles the assist', () => {
    const s = new Sim({ scenario: 'booster', seed: 2, wind: 'calm' }), ap = new Autopilot(s);
    while (s.t < 275) { ap.update(); s.step(); }
    for (let i = 0; i < 1200; i++) { ap.update(); s.step(); if (s.ignited) expect(burnInfo(s)!.value).not.toBe('Cut now'); }
    let key: (e: Partial<KeyboardEvent>) => void = () => {}; const acts: Action[] = [];
    vi.stubGlobal('addEventListener', (t: string, h: typeof key) => { if (t === 'keydown') key = h; });
    const input = new Input(() => s, (a) => acts.push(a), () => true); input.enabled = true;
    key({ code: 'KeyB', repeat: false, preventDefault() {} });
    expect(acts).toEqual([{ type: 'assist' }]); // and does not take control from the autopilot
    vi.unstubAllGlobals();
  }, 30000);
});
