import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { Autopilot } from '../src/sim/autopilot.ts';
import { burnTime, HOME } from '../src/sim/deorbit.ts';
import { Flight } from '../src/sim/flight.ts';
import { burnInfo, pointing, untilBurn } from '../src/sim/guide.ts';
import { scoreCatch, scoreMission } from '../src/sim/score.ts';
import { DT, Sim } from '../src/sim/sim.ts';
import { SHIP } from '../src/sim/specs.ts';
import { DEG, type WindLevel } from '../src/sim/world.ts';
import { Input } from '../src/input.ts';

type Handler = (e: Partial<KeyboardEvent>) => void;
const on: Record<string, Handler[]> = {};
beforeAll(() => { vi.stubGlobal('addEventListener', (t: string, h: Handler) => (on[t] ??= []).push(h)); });
const key = (type: 'keydown' | 'keyup', code: string) => { for (const h of on[type]) h({ code, repeat: false, preventDefault() {} }); };
const tap = (code: string) => { key('keydown', code); key('keyup', code); };
const up = (seed = 1, wind: WindLevel = 'calm') => new Sim({ scenario: 'ship', orbit: true, seed, wind });
/** Step until something is so, jumping ahead when far from the burn. */
function until(s: Sim, a: Autopilot | null, done: () => boolean, limit = 4000) { const end = s.met + limit; while (!done() && !s.finished && s.met < end) { a?.update(); s.step(); if (a?.phase === 'wait' && s.way && s.way.met - s.met > 200) s.coast(s.way.met - s.met - 150); } }
const entered = (s: Sim) => s.events.some((e) => e.type === 'entry');

describe('the way home', () => {
  it('finds a burn less than one turn after launch, and it leads to the tower', () => {
    const s = up(); s.step(); const w = s.way!; expect(w.met).toBeGreaterThan(3900); expect(w.met).toBeLessThan(4600); expect(Math.abs(w.cross)).toBeLessThan(40e3);
    const a = new Autopilot(s); until(s, a, () => s.drop !== null && s.way === null); expect(s.orbit().peri).toBeLessThan(-50e3);
    expect(Math.abs(s.drop!.along)).toBeLessThan(80e3); expect(Math.abs(s.drop!.cross)).toBeLessThan(40e3); expect(s.way).toBeNull();
  });
  it('offers another chance the next day when one goes by', () => {
    const s = up(); s.step(); const first = s.way!.met; for (let i = 0; s.met < first + 95 && i < 50; i++) if (!s.coast(Math.min(first + 95 - s.met, 200))) s.step(); for (let i = 0; i < 300; i++) s.step();
    expect(s.way!.met).toBeGreaterThan(first + 60000); expect(s.way!.met).toBeLessThan(first + 100000); expect(Math.abs(s.way!.cross)).toBeLessThan(HOME.reach);
  });
  it('makes up for a late burn', () => {
    const s = up(3); s.step(); s.setMode('node'); while (s.met < s.way!.met - 200) s.coast(100); while (s.met < s.way!.met + 60) s.step(); s.setGroup(1); s.input.throttle = 0; s.ignite();
    let t = 0; while (s.ignited && t < 90) { s.step(); t += DT; if (s.toSlow < 0.5) s.cut(); } while (s.lit > 0) s.step(); for (let i = 0; i < 130; i++) s.step(); expect(Math.abs(s.drop!.along)).toBeLessThan(120e3);
  });
  it('says what to do, step by step', () => {
    const s = up(2); s.step(); expect(burnInfo(s)?.title).toBe('Deorbit burn'); expect(burnInfo(s)?.note).toMatch(/speed up/); expect(pointing(s)).toBeNull(); s.coast(untilBurn(s) - 100); for (let i = 0; i < 30; i++) s.step();
    expect(burnInfo(s)?.note).toBe('Press 7 to point the engines ahead'); expect(pointing(s)!.off).toBeGreaterThan(150); s.setMode('node'); until(s, null, () => pointing(s)!.off < 5, 60); expect(burnInfo(s)?.note).toBe('Shift at zero');
    until(s, null, () => untilBurn(s) <= 0, 100); expect(burnInfo(s)?.value).toBe('Now'); s.input.throttle = 0; s.ignite(); const want = burnTime(s); until(s, null, () => s.toSlow < 0.7, 60); expect(burnInfo(s)?.value).toBe('Cut now'); expect(want).toBeGreaterThan(5);
    s.cut(); until(s, null, () => s.drop !== null && !s.way, 20); expect(burnInfo(s)?.title).toBe('Coming home'); expect(burnInfo(s)?.left).toBe('Heading for Starbase');
  });
});

describe('re-entry', () => {
  const down = (s: Sim) => { const a = new Autopilot(s); until(s, a, () => entered(s)); return s.comeHome(); };
  it('hands over the same ship, in the same place', () => {
    const o = up(), h = down(o); expect(h.home).toBe(true); expect(h.ascending).toBe(false); expect(h.spec.dryMass).toBeCloseTo(SHIP.dryMass, 0); expect(h.mass).toBeCloseTo(o.mass, 0); expect(h.met).toBe(o.met);
    expect(h.pointAt(0).distanceTo(o.pointAt(0))).toBeLessThan(1e-3); expect(h.vel.distanceTo(o.vel)).toBe(0); expect(h.alt).toBeGreaterThan(120e3); expect(h.mode).toBe('belly'); expect(h.pred).not.toBeNull();
  });
  it('keeps the weight of satellites still aboard', () => {
    const s = up(); s.payload!.gone = 12; until(s, null, () => false, 1); expect(s.comeHome().spec.dryMass - SHIP.dryMass).toBeCloseTo(40e3, 0);
  });
  for (const [seed, wind] of [[1, 'calm'], [2, 'breezy'], [3, 'strong'], [4, 'strong']] as const) it(`ends on the arms, ${wind} wind, start ${seed}`, () => {
    const s = down(up(seed, wind)), a = new Autopilot(s); let g = 0; until(s, a, () => { g = Math.max(g, s.gLoad); return false; }); expect(s.crashReason).toBe(''); expect(s.outcome).toBe('caught'); expect(s.heatDamage).toBeLessThan(0.1); expect(g).toBeLessThan(4);
  }, 20000);
  it('burns up if it comes in back first', () => {
    const s = down(up(5)); s.setMode('hold'); s.q.multiply(s.q.clone().identity().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI)); s.w.set(0, 0, 0); until(s, null, () => false, 900); expect(s.crashReason).toMatch(/Burned|Broke/);
  }, 20000);
  it('can be steered back on course from a poor burn', () => {
    const s = up(6), a = new Autopilot(s); until(s, a, () => s.ignited); until(s, a, () => s.toSlow < 6); s.cut(); // stopped too soon: a long way past the tower
    until(s, null, () => entered(s)); expect(s.drop!.along).toBeGreaterThan(200e3); const h = s.comeHome(), b = new Autopilot(h); until(h, b, () => false); expect(h.outcome).toBe('caught');
  }, 20000);
});

describe('flying it by hand', () => {
  it('goes from orbit to the air on the keys the coaching names', () => {
    for (const k of Object.keys(on)) on[k] = [];
    const s = up(7), input = new Input(() => s, () => {}); input.enabled = true; s.step(); s.coast(untilBurn(s) - 100); const go = (done: () => boolean, t: number) => { const end = s.met + t; while (!done() && s.met < end) { input.update(DT, s); s.step(); } };
    tap('Digit7'); go(() => untilBurn(s) <= 0, 110); expect(pointing(s)!.off).toBeLessThan(3); tap('ShiftLeft'); expect(s.ignited).toBe(true); expect(s.lit + s.group).toBeLessThan(3);
    go(() => s.toSlow < 0.7, 60); tap('KeyX'); go(() => s.drop !== null && s.way === null, 10); expect(Math.abs(s.drop!.along)).toBeLessThan(150e3); go(() => entered(s), 1500); expect(entered(s)).toBe(true);
  }, 20000);
});

describe('both vehicles at once', () => {
  it('shows the booster the ship it really launched, whoever is flying it', () => {
    const b = new Sim({ scenario: 'booster', launch: true, wind: 'calm', seed: 4 }), a = new Autopilot(b); while (!b.separated) { a.update(); b.step(); }
    const f = new Flight(), s = b.shipAway(); f.add('Super Heavy', b, a); f.add('Starship', s, new Autopilot(s)); for (let i = 0; i < 120 * 60; i++) f.step();
    expect(b.other.pos.distanceTo(s.pointAt(0))).toBeLessThan(s.speed * DT * 2); expect(b.other.speed).toBeCloseTo(s.speed, -2);
  }, 20000);
  it('says so when an orbit never comes back over the tower, and does not keep searching', () => {
    const s = up(); s.step(); s.vel.applyAxisAngle(s.up.clone(), -8 * DEG); while (s.way) s.step(); expect(s.payload!.done || burnInfo(s)!.value === 'None found').toBe(true);
    let looks = 0; const o = s as unknown as { looked: number }; let last = o.looked; for (let i = 0; i < 120 * 10; i++) { s.step(); if (o.looked !== last) { looks++; last = o.looked; } } expect(looks).toBe(0);
    // leaning the orbit back while the engines burn is a new orbit, even at the same height
    s.setMode('pro'); s.input.throttle = 0; s.ignite(); for (let i = 0; i < 120 * 3; i++) s.step(); s.vel.applyAxisAngle(s.up.clone(), 8 * DEG); s.cut(); for (let i = 0; i < 120 * 4; i++) s.step(); expect(s.way).not.toBeNull();
  });
  it('adds the whole mission up', () => {
    const land = scoreCatch({ kind: 'ship', wind: 'calm', x: 0.3, z: 0.2, v: 1, tilt: 0.3 * DEG, roll: 0.5 * DEG, propLeft: 0.6 });
    const all = { peri: 199e3, apo: 203e3, target: 200e3, wind: 'calm' as const, fuel: 'extra' as const, booster: 'caught', sats: 20, of: 20 }; expect(scoreMission(all, land).total).toBeGreaterThan(980); expect(scoreMission({ ...all, booster: 'crashed', sats: 10 }, land).total).toBeLessThan(740);
  });
});
