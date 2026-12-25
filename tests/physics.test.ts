import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { altitude, atmosphere, groundXZ, R_EARTH } from '../src/sim/world.ts';
import { DT, Sim } from '../src/sim/sim.ts';
import { scoreCatch } from '../src/sim/score.ts';
import { TOWER } from '../src/sim/tower.ts';
import { Autopilot } from '../src/sim/autopilot.ts';

const run = (s: Sim, until: number, each: (s: Sim) => void = () => {}) => { while (s.t < until && !s.finished) { each(s); s.step(DT); } return s; };

describe('world', () => {
  it('matches the 1976 standard atmosphere', () => {
    expect(atmosphere(0).rho).toBeCloseTo(1.225, 3);
    expect(atmosphere(11000).p / 22632).toBeCloseTo(1, 2);
    expect(atmosphere(30000).rho / 0.01841).toBeCloseTo(1, 1);
    expect(atmosphere(60000).rho / 3.0968e-4).toBeCloseTo(1, 1);
  });
  it('measures altitude and range over a round Earth', () => {
    const a = 0.05, r = R_EARTH + 12000, p = new Vector3(r * Math.sin(a), r * Math.cos(a) - R_EARTH, 0);
    expect(altitude(p)).toBeCloseTo(12000, 0);
    expect(groundXZ(p).x).toBeCloseTo(R_EARTH * a, 0);
  });
});

describe('flight', () => {
  it('predicts where an unpowered booster comes down', () => {
    const s = new Sim({ scenario: 'booster', wind: 'calm', seed: 4 });
    run(s, 3); s.cut(); s.setMode('retro');
    run(s, 20);
    const at = s.pred!;
    run(s, 170);
    expect(Math.hypot(s.pred!.x - at.x, s.pred!.z - at.z)).toBeLessThan(at.x * 0.01);
  });
  it('gives the raw stick no attitude hold with SAS off', () => {
    const s = new Sim({ scenario: 'booster', wind: 'calm' });
    run(s, 3); s.toggleSas(); s.input.pitch = -1; run(s, 5); s.input.pitch = 0;
    const spin = s.w.length();
    run(s, 8);
    expect(spin).toBeGreaterThan(0.01);
    expect(s.w.length()).toBeGreaterThan(spin * 0.8);
  });
  it('burns the ship up if it turns its back to the heat', () => {
    const s = new Sim({ scenario: 'ship', wind: 'calm' });
    s.setMode('pro');
    run(s, 200);
    expect(s.outcome).toBe('crashed');
    expect(s.crashReason).toMatch(/Burned through|Broke up/);
  });
  it('loses the vehicle when nobody flies it', () => {
    for (const scenario of ['booster', 'ship'] as const) expect(run(new Sim({ scenario }), 900).outcome).toBe('crashed');
  });
  it('runs out of propellant', () => {
    const s = new Sim({ scenario: 'booster' });
    run(s, 60, (x) => { x.setGroup(3); x.input.throttle = 1; });
    expect(s.prop).toBe(0); expect(s.lit).toBe(0);
  });
});

describe('catch', () => {
  /** Drop a vehicle onto closed arms from a given height above the rails. */
  const drop = (kind: 'booster' | 'ship', h: number, v: number, x = 0) => {
    const s = Sim.parked(kind);
    s.outcome = 'flying'; s.pos.y += 0.2 + h; s.pos.x += x; s.vel.y = -v;
    return run(s, s.t + 30);
  };
  it('holds a gentle arrival', () => { for (const k of ['booster', 'ship'] as const) expect(drop(k, 0.3, 1.5).outcome).toBe('caught'); });
  it('breaks the arms on a hard one', () => { expect(drop('booster', 1, 8).crashReason).toMatch(/too hard/); });
  it('misses past the ends of the arms', () => { expect(drop('ship', 0.5, 1, 14).outcome).toBe('crashed'); });
  it('keeps the parked vehicle still', () => {
    const s = Sim.parked('booster'); const y = s.pos.y;
    for (let i = 0; i < 1200; i++) s.step(DT);
    expect(Math.abs(s.pos.y - y)).toBeLessThan(0.3);
    expect(Math.abs(s.pointAt(s.spec.catchY).x - TOWER.catchX)).toBeLessThan(0.5);
  });
  it('scores a perfect catch at the top and a rough one low', () => {
    const c = { kind: 'ship', wind: 'calm', x: 0, z: 0, v: 0.5, tilt: 0, roll: 0, propLeft: 0.6 } as const;
    expect(scoreCatch(c).total).toBe(1000);
    expect(scoreCatch({ ...c, x: 7, v: 5, tilt: 0.12, propLeft: 0.02 }).total).toBeLessThan(350);
  });
});

describe('after the catch', () => {
  for (const kind of ['booster', 'ship'] as const) it(`the ${kind} stays on the arms in a strong wind`, () => {
    const s = new Sim({ scenario: kind, wind: 'strong', seed: 3 }), a = new Autopilot(s); while (!s.finished) { a.update(); s.step(); }
    expect(s.outcome).toBe('caught'); const at = s.pos.clone(); for (let i = 0; i < 300 * 120; i++) s.step();
    expect(s.outcome).toBe('caught'); expect(s.pos.distanceTo(at)).toBe(0); expect(s.lit).toBe(0);
  });
});
