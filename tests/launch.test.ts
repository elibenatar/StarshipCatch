import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Autopilot } from '../src/sim/autopilot.ts';
import { climbAngle, foresee, reserve, STACK } from '../src/sim/ascent.ts';
import { burnInfo, Guide } from '../src/sim/guide.ts';
import { DT, Sim } from '../src/sim/sim.ts';
import type { WindLevel } from '../src/sim/world.ts';
import { DEG } from '../src/sim/world.ts';
import { Input } from '../src/input.ts';

const pad = (wind: WindLevel = 'calm', seed = 1) => new Sim({ scenario: 'booster', launch: true, wind, seed });
type Handler = (e: Partial<KeyboardEvent>) => void;
const on: Record<string, Handler[]> = {};
beforeAll(() => { vi.stubGlobal('addEventListener', (t: string, h: Handler) => (on[t] ??= []).push(h)); });
const key = (type: 'keydown' | 'keyup', code: string) => { for (const h of on[type]) h({ code, repeat: false, preventDefault() {} }); };
const tap = (code: string) => { key('keydown', code); key('keyup', code); };

describe('launch', () => {
  for (const [wind, seed] of [['calm', 1], ['breezy', 7], ['strong', 4]] as const) it(`goes from the pad to the arms on autopilot, ${wind} wind`, () => {
    const s = pad(wind, seed), a = new Autopilot(s); let q = 0, off = 0, stageAlt = 0;
    while (!s.finished && s.t < 700) {
      a.update(); s.step(); q = Math.max(q, s.stacked ? s.dynP : 0);
      if (s.stacked && s.pos.y < 220) off = Math.max(off, Math.hypot(s.pos.x - STACK.padX, s.pos.z));
      if (s.separated && !stageAlt) stageAlt = s.alt;
    }
    expect(s.outcome).toBe('caught'); expect(off).toBeLessThan(3); // clear of the tower
    expect(q / 1e3).toBeGreaterThan(24); expect(q / 1e3).toBeLessThan(33); expect(stageAlt / 1e3).toBeGreaterThan(45); expect(stageAlt / 1e3).toBeLessThan(60);
  }, 30000);

  it('waits at T minus 3 for the engines, and holds the clamps until they can lift it', () => {
    const s = pad(); for (let i = 0; i < 30 / DT; i++) s.step();
    expect(s.met).toBeCloseTo(-STACK.light, 6); expect(s.held).toBe(true);
    s.input.throttle = 0; s.ignite(); for (let i = 0; i < 8 / DT; i++) s.step(); expect(s.met).toBe(0); expect(s.held).toBe(true); expect(s.vel.length()).toBe(0);
    s.input.throttle = 1; for (let i = 0; i < 6 / DT; i++) s.step(); expect(s.held).toBe(false); expect(s.vs).toBeGreaterThan(5);
  });
  it('will not stage on the pad or in thick air', () => {
    const s = pad(), a = new Autopilot(s); s.stage(); expect(s.stacked).toBe(true);
    while (s.alt < 9e3) { a.update(); s.step(); } s.stage(); expect(s.stacked).toBe(true); expect(s.events.some((e) => e.type === 'callout' && /Too low/.test(e.text))).toBe(true);
  });
  it('parts without a jump: the hull stays put as the balance point moves', () => {
    const s = pad(), a = new Autopilot(s); while (s.stacked) { const p = s.pointAt(0), v = s.vel.clone(); a.update(); if (!s.stacked) { expect(s.pointAt(0).distanceTo(p)).toBeLessThan(1e-6); expect(s.vel.distanceTo(v)).toBe(0); break; } s.step(); }
    expect(s.separated).toBe(false); expect(s.propStart).toBe(s.prop); for (let i = 0; i < 3 / DT; i++) s.step(); expect(s.separated).toBe(true); expect(s.other.pos.distanceTo(s.pointAt(s.spec.length))).toBeLessThan(60);
  });
  it('breaks up when thrown sideways in thick air', () => {
    const s = pad(), a = new Autopilot(s); while (s.dynP < 26e3) { a.update(); s.step(); } s.setMode('hold'); s.input.pitch = 1; for (let i = 0; i < 25 / DT && !s.finished; i++) s.step();
    expect(s.outcome).toBe('crashed'); expect(s.crashReason).toMatch(/wind/);
  });

  it('can be flown by hand with the keyboard, without the ascent mode', () => {
    for (const k of Object.keys(on)) on[k] = [];
    const s = pad('breezy', 5), input = new Input(() => s, () => {}); input.enabled = true; let w = false;
    const step = () => { input.update(DT, s); s.step(); };
    while (s.met < -3) step();
    tap('KeyZ'); while (s.held) step(); while (s.alt < 450) step(); tap('Digit4');
    // tap W when the climb is steeper than advised, S when flatter, at most three times a second
    for (let n = 0; s.stacked && !s.finished && s.t < 300; n++) {
      const off = s.speed > 60 ? Math.asin(s.vs / s.speed) - climbAngle(s.alt) : 0, lead = s.tilt - (Math.PI / 2 - climbAngle(s.alt)), beat = n % 40;
      const want = off > 1 * DEG && lead < 5 * DEG ? 'KeyW' : off < -1 * DEG && lead > -5 * DEG ? 'KeyS' : '';
      if (beat === 0 && want) { key('keydown', want); w = true; } if (beat === 14 && w) { key('keyup', 'KeyW'); key('keyup', 'KeyS'); w = false; }
      if (s.dynP > 31e3) key('keydown', 'ControlLeft'); else { key('keyup', 'ControlLeft'); if (s.dynP < 24e3 && s.input.throttle < 1) key('keydown', 'ShiftLeft'); else key('keyup', 'ShiftLeft'); }
      if (s.prop <= reserve(s)) tap('Space'); step();
    }
    expect(s.crashReason).toBe(''); expect(s.alt / 1e3).toBeGreaterThan(40);
    const a = new Autopilot(s); while (!s.finished && s.t < 700) { a.update(); s.step(); } expect(s.outcome).toBe('caught');
  }, 30000);

  it('counts down to staging truthfully, and lays its lane along the climb', () => {
    const s = pad(), a = new Autopilot(s), g = new Guide(); let said = 0, at = 0, worst = 0;
    while (s.stacked) { a.update(); s.step(); if (!said && s.alt > 5e3) { said = foresee(s).stageIn; at = s.t; } if (!s.held && Math.round(s.t / DT) % 12 === 0) { g.update(s); if (s.speed > 90) worst = Math.max(worst, g.error); } }
    expect(Math.abs(s.t - at - said)).toBeLessThan(2); expect(worst).toBeLessThan(1);
    const p = pad(); expect(burnInfo(p)?.title).toBe('Launch'); expect(burnInfo(p)?.left).toContain('33');
  }, 30000);
});
