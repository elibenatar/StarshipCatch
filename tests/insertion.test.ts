import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { Autopilot } from '../src/sim/autopilot.ts';
import { Flight } from '../src/sim/flight.ts';
import { burnInfo, pointing } from '../src/sim/guide.ts';
import { insertion, TARGET } from '../src/sim/insertion.ts';
import { BAY } from '../src/sim/payload.ts';
import { coast, fromInertial, toInertial } from '../src/sim/orbit.ts';
import { scoreOrbit } from '../src/sim/score.ts';
import { DT, Sim } from '../src/sim/sim.ts';
import { DEG, type WindLevel } from '../src/sim/world.ts';
import { Input } from '../src/input.ts';

type Handler = (e: Partial<KeyboardEvent>) => void;
const on: Record<string, Handler[]> = {};
beforeAll(() => { vi.stubGlobal('addEventListener', (t: string, h: Handler) => (on[t] ??= []).push(h)); });
const key = (type: 'keydown' | 'keyup', code: string) => { for (const h of on[type]) h({ code, repeat: false, preventDefault() {} }); };
const tap = (code: string) => { key('keydown', code); key('keyup', code); };

/** Fly the launch to staging, and hand over the ship. */
function staged(wind: WindLevel = 'calm', seed = 1) {
  const b = new Sim({ scenario: 'booster', launch: true, wind, seed }), a = new Autopilot(b); while (!b.separated) { a.update(); b.step(); }
  const f = new Flight(); f.add('booster', b, a); const s = b.shipAway(); f.add('ship', s); f.active = 1; return { f, b, s };
}

describe('to orbit', () => {
  it('hands the ship over where it was, at the speed it had', () => {
    const { b, s } = staged(); expect(s.pointAt(0).distanceTo(b.other.pos)).toBeLessThan(1e-6); expect(s.vel.distanceTo(b.other.vel)).toBe(0); expect(s.met).toBe(b.met);
    expect(s.mass / 1e3).toBeCloseTo(b.other.mass / 1e3, 3); expect(s.lit).toBe(6);
  });
  for (const wind of ['calm', 'strong'] as const) it(`reaches 200 km on autopilot while the booster is caught, ${wind} wind`, () => {
    const { f, b, s } = staged(wind, 3), a = new Autopilot(s); let g = 0;
    while (s.met < 560) { a.update(); f.step(); g = Math.max(g, s.gLoad); }
    const o = s.orbit(); expect(s.orbitAt).toBeGreaterThan(400); expect(Math.abs(o.peri - TARGET.alt)).toBeLessThan(8e3); expect(Math.abs(o.apo - TARGET.alt)).toBeLessThan(8e3);
    expect(b.outcome).toBe('caught'); expect(g).toBeLessThan(3.8); expect(s.prop / 1e3).toBeGreaterThan(40); expect(s.crashReason).toBe('');
    // the satellites go out by themselves, and the door shuts behind them
    expect(f.coast(60)).toBe(0); while (s.met < 800 && !(s.payload!.done && !s.payload!.busy)) { a.update(); f.step(); } expect(s.payload!.out.length).toBe(BAY.count);
    // and it is a lasting orbit: half a day later it is the same one
    expect(f.coast(43200)).toBe(43200); expect(s.orbit().peri).toBeCloseTo(o.peri, 0);
    expect(scoreOrbit({ peri: o.peri, apo: o.apo, target: TARGET.alt, propLeft: s.prop, wind, fuel: 'extra', booster: b.outcome, sats: 20, of: 20 }).grade).toBe('S');
  }, 30000);

  it('can be flown to orbit by hand, chasing the marker with W and S', () => {
    for (const k of Object.keys(on)) on[k] = [];
    const { s } = staged('breezy', 2), input = new Input(() => s, () => {}); input.enabled = true; tap('Digit4'); const nose = new Vector3(), side = new Vector3();
    let w = '';
    for (let n = 0; s.orbitAt < 0 && s.met < 700 && !s.finished; n++) {
      const g = insertion(s); nose.set(0, 1, 0).applyQuaternion(s.q); side.set(1, 0, 0).applyQuaternion(s.q);
      const off = new Vector3().crossVectors(nose, g.dir).dot(side), beat = n % 60; // positive: needs W, a turn about body x
      if (beat === 0 && Math.abs(off) > 1.2 * DEG) { w = off > 0 ? 'KeyW' : 'KeyS'; key('keydown', w); } if (beat === 12 && w) { key('keyup', w); w = ''; }
      if (n % 30 === 0) { if (s.gLoad > 3.4) { key('keyup', 'ShiftLeft'); key('keydown', 'ControlLeft'); } else key('keyup', 'ControlLeft'); }
      if (s.ignited && g.gap < 6) tap('KeyX'); input.update(DT, s); s.step();
    }
    const o = s.orbit(); expect(s.orbitAt).toBeGreaterThan(0); expect(o.peri / 1e3).toBeGreaterThan(160); expect(o.apo / 1e3).toBeLessThan(290);
  }, 30000);

  it('says how to get there, and when to stop', () => {
    const { s } = staged(); expect(burnInfo(s)?.title).toBe('Orbit burn'); expect(pointing(s)!.off).toBeLessThan(40);
    const a = new Autopilot(s), left = insertion(s).left, t0 = s.met; while (s.orbitAt < 0 && s.met < 700) { a.update(); s.step(); } expect(Math.abs(s.orbitAt - t0 - left)).toBeLessThan(20); expect(burnInfo(s)).toBeNull(); expect(pointing(s)).toBeNull();
  }, 30000);
  it('falls back to Earth if the engines are cut early', () => {
    const { s } = staged(); while (s.met < 300) s.step(); s.cut(); while (!s.finished && s.met < 1500) s.step(); expect(s.orbitAt).toBe(-1); expect(s.outcome).not.toBe('flying');
  }, 30000);
});

describe('the payload', () => {
  const inOrbit = () => { const { s } = staged(); const a = new Autopilot(s); while (s.orbitAt < 0) { a.update(); s.step(); } s.setMode('pro'); return s; };
  it('opens on the key, sends satellites out one by one, and pauses', () => {
    const s = inOrbit(), y = s.payload!, m = s.mass, step = (t: number) => { for (let i = 0; i < t / DT; i++) s.step(); };
    s.stage(); step(BAY.door - 0.5); expect(y.door).toBeLessThan(1); expect(y.out.length).toBe(0); step(0.6 + BAY.slide); expect(y.out.length).toBe(1);
    step(BAY.gap * 3); expect(y.out.length).toBe(4); expect(Math.abs(m - s.mass - 4 * BAY.mass)).toBeLessThan(100);
    s.stage(); step(BAY.gap + BAY.door + 1); const n = y.out.length; expect(y.busy).toBe(false); step(20); expect(y.out.length).toBe(n);
    // they leave gently, in file, and never touch the ship or each other
    const gap = y.out.map((o) => o.pos.distanceTo(s.pos)); expect(Math.min(...gap)).toBeGreaterThan(20); for (let i = 1; i < gap.length; i++) expect(gap[i - 1] - gap[i]).toBeGreaterThan(3);
  });
  it('keeps the engines off while the door is open, and the door shut before orbit', () => {
    const { s: up } = staged(); up.stage(); expect(up.payload!.wanted).toBe(false);
    const s = inOrbit(); s.stage(); for (let i = 0; i < 240; i++) s.step(); s.ignite(); expect(s.ignited).toBe(false); expect(s.coastLimit()).toBe(0);
  });
  it('leaves clear of the hull', () => {
    const s = inOrbit(), y = s.payload!, [w, , d] = BAY.size; s.stage(); let least = Infinity; const v = new Vector3();
    while (y.out.length < 1) { s.step(); if (y.slide > 0) { const c = y.at(); for (const x of [-w / 2, w / 2]) for (const z of [-d / 2, d / 2]) { v.set(c.x + x, 0, c.z + z); if (v.z < -2.6 && v.z > -4.6) least = Math.min(least, 4.5 * Math.sin(BAY.arc) - Math.abs(v.x)); } } }
    expect(least).toBeGreaterThan(0.15);
  });
  it('carries drifting satellites through a jump in time', () => {
    const s = inOrbit(), y = s.payload!; s.stage(); while (y.out.length < 2) s.step(); s.stage(); while (y.busy) s.step();
    const o = y.out[0], want = coast(toInertial(o.pos, o.vel, s.met), 5000), p = new Vector3(), v = new Vector3(); fromInertial(want, s.met + 5000, p, v);
    expect(s.coast(5000)).toBe(5000); expect(o.pos.distanceTo(p)).toBeLessThan(1e-3); expect(o.pos.distanceTo(s.pos)).toBeLessThan(60e3);
  });
});
