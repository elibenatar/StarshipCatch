import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Autopilot } from '../src/sim/autopilot.ts';
import type { Flight } from '../src/sim/flight.ts';
import { BAY } from '../src/sim/payload.ts';
import { DT, Sim } from '../src/sim/sim.ts';
import { skipTo, SPOTS, type Spot } from '../src/sim/skip.ts';

const at = (id: Spot, alt?: number) => skipTo(id, { wind: 'breezy', fuel: 'extra', seed: 3, alt });
const ALL = { fuel: true, crash: true, heat: true };
/** Let the autopilot finish from here, coming home from orbit if need be. */
function finish({ sim, flight }: { sim: Sim; flight: Flight | null }) {
  let s = sim, a = new Autopilot(s); const end = s.met + 9000;
  while (!s.finished && s.met < end) {
    a.update(); if (flight) flight.step(); else s.step();
    if (s.events.splice(0).some((e) => e.type === 'entry')) { s = s.comeHome(); a = new Autopilot(s); flight = null; }
    if (flight && a.phase === 'wait' && s.way && s.way.met - s.met > 200) flight.coast(s.way.met - s.met - 150);
  }
  return s;
}

describe('skipping through the mission', () => {
  for (const p of SPOTS) if (p.id !== 'pad' && p.id !== 'staging' && p.id !== 'climb') it(`${p.group}, ${p.name}: starts sound and can be finished`, () => {
    const f = at(p.id), s = f.sim; expect(s.outcome).toBe('flying'); expect(s.heatDamage).toBeLessThan(0.05); expect(Math.hypot(s.input.pitch, s.input.yaw, s.input.roll)).toBe(0); expect(s.events.length).toBe(0);
    if (p.id === 'orbit' || p.id === 'cutoff') return; // flown home below, and by the mission tests
    expect(finish(f).outcome).toBe('caught');
  }, 30000);
  it('is just short of staging, on the pad, or just past staging', () => {
    expect(at('pad').sim.held).toBe(true); const s = at('staging').sim; expect(s.stacked).toBe(true); s.stage(); expect(s.stacked).toBe(false);
    const { sim: u, flight: f } = at('climb'); expect(u.spec.kind).toBe('ship'); expect(f!.craft.length).toBe(2); expect(f!.current.sim).toBe(u); expect(f!.craft[0].pilot).not.toBeNull();
  });
  it('starts in a round orbit at the height asked for, loaded, with a way home', () => {
    for (const km of [180, 200, 300, 400]) { const { sim: s, flight: f } = at('orbit', km * 1e3); f!.step(); const o = s.orbit(); expect(o.apo / 1e3).toBeCloseTo(km, 0); expect(o.peri / 1e3).toBeCloseTo(km, 0); expect(s.payload!.left).toBe(BAY.count); expect(s.way, `${km} km`).not.toBeNull(); }
  });
  it('sends the satellites out and comes home from there', () => { const s = finish(at('orbit')); expect(s.home).toBe(true); expect(s.outcome).toBe('caught'); }, 40000);
});

describe('reloading the satellites', () => {
  it('fills the bay again, as often as asked, and they still go out', () => {
    const { sim: s, flight: f } = at('orbit'), y = s.payload!, full = s.mass;
    for (let round = 0; round < 3; round++) {
      s.stage(); for (let i = 0; i < 160 / DT && !(y.done && !y.busy); i++) f!.step(); expect(y.out.length).toBe(BAY.count); expect(y.busy).toBe(false); expect(full - s.mass).toBeGreaterThan(99e3);
      y.reload(); expect(y.left).toBe(BAY.count); expect(y.out.length).toBe(0); expect(Math.abs(s.mass - full)).toBeLessThan(100);
    }
  }, 30000);
  it('works on a ship that had sent its own out before the start, and halfway through', () => {
    const { sim: s, flight: f } = at('deorbit'); expect(s.payload!.done).toBe(true); s.payload!.reload(); s.stage(); for (let i = 0; i < 12 / DT; i++) f!.step(); expect(s.payload!.out.length).toBe(1);
    s.payload!.reload(); for (let i = 0; i < 12 / DT; i++) f!.step(); expect(s.payload!.out.length).toBeGreaterThan(0); expect(s.payload!.left + s.payload!.out.length).toBe(BAY.count);
  });
});

describe('cheats', () => {
  it('change nothing while they are off', () => {
    const a = new Sim({ scenario: 'ship', seed: 9 }), b = new Sim({ scenario: 'ship', seed: 9 }), p = new Autopilot(a), q = new Autopilot(b); b.cheats = { fuel: false, crash: false, heat: false };
    for (let i = 0; i < 120 * 60; i++) { p.update(); a.step(); q.update(); b.step(); } expect(b.pos.distanceTo(a.pos)).toBe(0); expect(b.prop).toBe(a.prop);
  });
  it('keep the tanks from running dry', () => {
    const s = at('shiparms').sim; s.cheats = { ...ALL, crash: false }; s.input.throttle = 1; s.ignite(); for (let i = 0; i < 120 * 60; i++) s.step(); expect(s.prop).toBeGreaterThan(0); expect(s.ignited).toBe(true);
    const t = at('shiparms').sim; t.input.throttle = 1; for (let i = 0; i < 120 * 60 && !t.finished; i++) t.step(); expect(t.prop).toBe(0);
  });
  it('let a vehicle hit the ground and stay whole, then fly again', () => {
    for (const id of ['belly', 'burn'] as const) {
      const s = at(id).sim; s.cheats = { ...ALL }; s.cut(); for (let i = 0; i < 120 * 200; i++) s.step(); expect(s.outcome, id).toBe('flying'); expect(s.speed).toBeLessThan(1); expect(s.alt).toBeLessThan(80); expect(Number.isFinite(s.pos.x + s.q.x + s.w.x)).toBe(true);
      s.setMode('up'); s.setGroup(3); s.input.throttle = 1; s.ignite(); const h = s.alt; for (let i = 0; i < 120 * 12; i++) s.step(); expect(s.alt - h, id).toBeGreaterThan(50);
    }
    const c = at('belly').sim; c.cut(); for (let i = 0; i < 120 * 200 && !c.finished; i++) c.step(); expect(c.outcome).not.toBe('flying');
  }, 20000);
  it('let it come in backwards without burning', () => {
    const go = (heat: boolean) => { const s = at('ship').sim; s.cheats = { fuel: false, crash: false, heat }; s.sas = false; s.rcs = false; s.q.multiply(s.q.clone().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI)); for (let i = 0; i < 120 * 120 && !s.finished; i++) s.step(); return s; };
    expect(go(false).outcome).toBe('crashed'); expect(go(true).outcome).toBe('flying');
  });
  it('still blow it up when asked', () => { const s = at('belly').sim; s.cheats = { ...ALL }; expect(s.crash('x')).toBe(false); expect(s.crash('x', true)).toBe(true); expect(s.outcome).toBe('crashed'); });
});
