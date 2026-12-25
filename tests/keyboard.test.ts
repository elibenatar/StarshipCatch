import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DT, Sim, type SasMode } from '../src/sim/sim.ts';
import { Autopilot } from '../src/sim/autopilot.ts';
import { Input, MODE_KEYS } from '../src/input.ts';
import type { WindLevel } from '../src/sim/world.ts';
import type { VehicleKind } from '../src/sim/specs.ts';

// Flies through the real keyboard handler. Decisions come from the demo pilot, but they reach the
// vehicle only as key presses: on/off, a quarter of a second at a time, and a beat late.
const REACTION = 0.2, BEAT = 0.25;
type Handler = (e: Partial<KeyboardEvent>) => void;
const on: Record<string, Handler[]> = {};
beforeAll(() => { vi.stubGlobal('addEventListener', (t: string, h: Handler) => (on[t] ??= []).push(h)); });
const send = (type: 'keydown' | 'keyup', code: string) => { for (const h of on[type]) h({ code, repeat: false, preventDefault() {} }); };

export function flyByKeys(scenario: VehicleKind, seed: number, wind: WindLevel = 'calm', watch?: (s: Sim, wanted: Sim['input']) => void) {
  for (const k of Object.keys(on)) on[k] = [];
  const sim = new Sim({ scenario, seed, wind });
  const input = new Input(() => sim, () => {});
  input.enabled = true;
  const queue: { at: number; f: () => void }[] = [];
  const later = (f: () => void) => queue.push({ at: sim.t + REACTION, f });
  const tap = (code: string) => later(() => { send('keydown', code); send('keyup', code); });
  const wanted = { pitch: 0, yaw: 0, roll: 0, throttle: sim.input.throttle, viewAz: -Math.PI / 2 };
  sim.input.viewAz = wanted.viewAz;
  let asked: unknown[] = [null, null, null];
  const once = (i: number, v: unknown, code: string) => { if (asked[i] !== v) { asked[i] = v; tap(code); } };
  const pilot = new Autopilot(new Proxy(sim, {
    get(t, k) {
      if (k === 'input') return wanted;
      if (k === 'setMode') return (m: SasMode) => once(0, m, `Digit${MODE_KEYS(scenario).find((x) => x[1] === m)![0]}`);
      if (k === 'setGroup') return (g: number) => once(1, g, `Digit${g}`);
      if (k === 'ignite') return () => { if (!t.ignited) once(2, 'on', 'ShiftLeft'); };
      if (k === 'cut') return () => { if (t.ignited) once(2, 'off', 'KeyX'); };
      const v = Reflect.get(t, k, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  }));
  const held = new Set<string>();
  const hold = (code: string, yes: boolean) => {
    if (yes === held.has(code)) return;
    if (yes) held.add(code); else held.delete(code);
    send(yes ? 'keydown' : 'keyup', code);
  };
  const past: (typeof wanted)[] = [];
  while (!sim.finished && sim.t < 700) {
    if (sim.separated) pilot.update();
    past.push({ ...wanted });
    const w = past[Math.max(0, past.length - 1 - Math.round(REACTION / DT))];
    while (queue.length && queue[0].at <= sim.t) queue.shift()!.f();
    const f = (sim.t % BEAT) / BEAT;
    for (const [v, plus, minus] of [[w.pitch, 'KeyW', 'KeyS'], [w.yaw, 'KeyD', 'KeyA'], [w.roll, 'KeyE', 'KeyQ']] as const) {
      hold(plus, v > 0.03 && f < Math.max(v, 0.12)); hold(minus, v < -0.03 && f < Math.max(-v, 0.12));
    }
    hold('ShiftLeft', sim.ignited && w.throttle - sim.input.throttle > 0.03); hold('ControlLeft', sim.ignited && sim.input.throttle - w.throttle > 0.03);
    input.update(DT, sim);
    sim.step();
    watch?.(sim, w);
  }
  return sim;
}

describe('flyable from the keyboard', () => {
  for (const scenario of ['booster', 'ship'] as const)
    for (const seed of [1, 2, 3])
      it(`${scenario}, seed ${seed}`, () => {
        const s = flyByKeys(scenario, seed);
        expect(`${s.outcome} ${s.crashReason}`).toBe('caught ');
      });
});

describe('autopilot key', () => {
  it('toggles, and any flight key hands control back', () => {
    for (const k of Object.keys(on)) on[k] = [];
    const sim = new Sim({ scenario: 'booster' }); let auto = false;
    const input = new Input(() => sim, (a) => { if (a.type === 'autopilot') auto = !auto; }, () => auto);
    input.enabled = true;
    send('keydown', 'Backquote'); expect(auto).toBe(true);
    send('keydown', 'KeyV'); send('keydown', 'Period'); expect(auto).toBe(true); // camera and time are not flight keys
    send('keydown', 'KeyW'); expect(auto).toBe(false);
    send('keydown', 'Backquote'); send('keydown', 'Digit2'); expect(auto).toBe(false); expect(sim.group).toBe(2);
    send('keydown', 'Backquote'); send('keydown', 'Backquote'); expect(auto).toBe(false);
  });
});

describe('throttle as ignition', () => {
  const rig = () => {
    for (const k of Object.keys(on)) on[k] = [];
    const sim = new Sim({ scenario: 'booster' });
    const input = new Input(() => sim, () => {}); input.enabled = true;
    const run = (t: number) => { for (let i = 0; i < t / DT; i++) { input.update(DT, sim); sim.step(); } };
    run(3); send('keydown', 'KeyX'); send('keyup', 'KeyX'); run(1);
    return { sim, run };
  };
  it('Z lights at full, X shuts down', () => {
    const { sim, run } = rig(); expect(sim.lit).toBe(0);
    send('keydown', 'KeyZ'); run(1.5); expect(sim.lit).toBe(3); expect(sim.input.throttle).toBe(1);
    send('keydown', 'KeyX'); run(1); expect(sim.lit).toBe(0); expect(sim.input.throttle).toBe(0);
  });
  it('a tap of Shift lights at minimum, holding Ctrl rests there, and a second Ctrl cuts', () => {
    const { sim, run } = rig();
    send('keydown', 'ShiftLeft'); send('keyup', 'ShiftLeft'); run(1); expect(sim.lit).toBe(3); expect(sim.input.throttle).toBe(0);
    send('keydown', 'ShiftLeft'); run(0.5); send('keyup', 'ShiftLeft'); expect(sim.input.throttle).toBeGreaterThan(0.2);
    send('keydown', 'ControlLeft'); run(3); send('keyup', 'ControlLeft'); expect(sim.ignited).toBe(true); expect(sim.input.throttle).toBe(0);
    send('keydown', 'ControlLeft'); expect(sim.ignited).toBe(false);
  });
  it('R switches RCS as in KSP, and leaves the engines alone; F and G do nothing', () => {
    const { sim, run } = rig(), was = sim.rcs;
    send('keydown', 'KeyR'); expect(sim.rcs).toBe(!was); run(0.5); send('keyup', 'KeyR'); expect(sim.lit).toBe(0);
    send('keydown', 'KeyR'); send('keyup', 'KeyR'); expect(sim.rcs).toBe(was);
    for (const k of ['KeyG', 'KeyF']) { send('keydown', k); run(0.5); send('keyup', k); }
    expect(sim.rcs).toBe(was); expect(sim.lit).toBe(0);
  });
});
