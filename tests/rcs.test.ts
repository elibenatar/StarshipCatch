import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Particles } from '../src/render/fx.ts';
import { allot, PODS, Valves } from '../src/render/rcs.ts';
import { BOOSTER, SHIP } from '../src/sim/specs.ts';

describe('thrusters', () => {
  for (const spec of [BOOSTER, SHIP]) {
    const list = PODS[spec.kind].flatMap((p) => p.nozzles);
    for (const [name, axis] of [['pitch', 'x'], ['roll', 'y'], ['yaw', 'z']] as const) for (const s of [1, -1]) it(`${spec.kind}: the nozzles that fire for ${name} ${s > 0 ? '+' : '-'} turn it that way`, () => {
      const w = new Vector3(); w[axis] = s;
      const lv = allot(list, w, []), M = new Vector3();
      list.forEach((n, i) => M.add(n.pos.clone().sub(new Vector3(0, spec.dryCom, 0)).cross(n.dir).multiplyScalar(-lv[i])));
      expect(lv.some((v) => v > 0.5)).toBe(true);
      expect(M[axis] * s).toBeGreaterThan(0);
      // nothing fires against it, and on the pitch and yaw axes little goes sideways
      list.forEach((n, i) => { if (lv[i] > 0) expect(n.pos.clone().sub(new Vector3(0, spec.dryCom, 0)).cross(n.dir)[axis] * -s).toBeGreaterThan(0); });
      if (axis !== 'y') expect(Math.abs(M[axis === 'x' ? 'z' : 'x'])).toBeLessThan(Math.abs(M[axis]) * 0.12);
    });
    it(`${spec.kind}: is quiet with nothing asked`, () => { expect(allot(list, new Vector3(), []).every((v) => v === 0)).toBe(true); });
  }
  it('valves snap open and do not chatter', () => {
    const v = new Valves(1); let flips = 0, was = false;
    for (let i = 0; i < 120; i++) { v.update([i % 2 ? 0.16 : 0.08], 1 / 60); const on = v.flow[0] > 0.3; if (on !== was) flips++; was = on; }
    expect(flips).toBe(1); v.update([0], 0.1); v.update([0], 0.5); expect(v.flow[0]).toBe(0);
  });
});

it('a new puff is first drawn where it was put, however fast the vehicle goes', () => {
  const P = new Particles(4, {}), at = new Vector3(0, 50000, 0), dt = 1 / 60, x = () => (P.mesh.geometry.getAttribute('iPos').array as Float32Array)[0];
  P.emit({ pos: at, vel: new Vector3(3800, 0, 0), size: 1, grow: 0, life: 9, color: [1, 1, 1], alpha: 1, drag: 0 });
  P.update(dt, at, new Vector3(), new Vector3(0, 0, -1)); expect(x()).toBeCloseTo(0, 3);
  P.update(dt, at.clone().setX(3800 * dt), new Vector3(), new Vector3(0, 0, -1)); expect(x()).toBeCloseTo(0, 1);
});
