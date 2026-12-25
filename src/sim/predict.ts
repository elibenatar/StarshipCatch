import { Vector3 } from 'three';
import { altitude, atmosphere, DEG, fieldAccel, groundXZ, upAt, type Air } from './world.ts';
import { boosterCdA, shipCdA } from './specs.ts';
import { TOWER } from './tower.ts';
import type { Sim } from './sim.ts';

export interface Prediction {
  /** Unpowered impact point, metres east and south of the tower. */
  x: number; z: number;
  tImpact: number;
  vImpact: number;
  /** Point the player should steer the impact marker onto. */
  aimX: number; aimZ: number;
  /** Altitude at which to light the landing burn, and seconds until then. */
  burnAlt: number; burnIn: number;
  /** Trajectory samples: position in the tower frame, altitude, speed and time from now. */
  path: { p: Vector3; h: number; v: number; t: number }[];
}

/** How far the flip and landing burn carry the ship towards its nose, m. */
export const SHIP_LEAD = 170;

const air: Air = { rho: 0, p: 0, a: 300, T: 0 };
const p = new Vector3(), v = new Vector3(), a = new Vector3(), va = new Vector3(), w = new Vector3(), l = new Vector3(), d = new Vector3(), up = new Vector3();

/** Fly the vehicle forward with engines off and its present trim held, to see where it comes down. */
export function predict(s: Sim): Prediction {
  const ship = s.spec.kind === 'ship';
  p.copy(s.pos); v.copy(s.vel); l.copy(s.lift);
  const m = s.mass;
  const path: Prediction['path'] = [];
  const floor = TOWER.railY - s.spec.catchY + s.com;
  // thrust used for the "light it now" cue
  const n = ship ? 3 : 13;
  const aNet = (0.8 * n * s.spec.thrustSL) / m - 9.8;
  const extra = ship ? 4.7 : 0.9; // seconds lost to the flip, or to engine start
  let t = 0, burnAlt = -1, burnIn = Infinity, next = 0;
  let h = altitude(p);
  // a powered or climbing vehicle can stay up a long while; the cap only bounds the loop
  for (let i = 0; i < 4000 && h > floor; i++) {
    const V0 = v.length();
    const dt = h > 90e3 ? 1 : h > 30e3 ? 0.4 : h > 6000 ? 0.2 : Math.min(0.12, Math.max(0.02, h / 4000));
    atmosphere(h, air);
    s.wind.mean(h, w);
    va.copy(v).sub(w);
    const V = va.length();
    fieldAccel(p, v, a);
    const q = 0.5 * air.rho * V * V, M = V / air.a;
    const vs = v.dot(upAt(p, up));
    if (vs < 0 && h < 20e3) {
      // drag shares the braking, though less of it once the exhaust shields the base
      const drag = ship ? 0 : (0.4 * q * boosterCdA(M)) / m;
      const stop = (V * V) / (2 * Math.max(aNet + drag, 1)) + extra * -vs + 25;
      if (burnAlt < 0) {
        if (h - floor < stop) { burnAlt = h; burnIn = t; }
      } else if (h - floor > stop * 1.05) { burnAlt = -1; burnIn = Infinity; } // only a fast point far up
    }
    if (V > 0.1) {
      d.copy(va).divideScalar(V);
      if (ship) {
        const aoa = M > 0.95 ? s.aoa : s.alt < 14e3 ? s.aoa : 90 * DEG;
        l.addScaledVector(d, -l.dot(d)).normalize();
        const sn = Math.sin(aoa), cs = Math.cos(aoa);
        const N = (q * sn * sn * shipCdA(M)) / m;
        const Ax = (q * cs * Math.abs(cs) * (cs > 0 ? 28 : 74)) / m;
        a.addScaledVector(d, -N * sn - Ax * cs).addScaledVector(l, N * cs - Ax * sn);
      } else a.addScaledVector(d, (-q * boosterCdA(M)) / m);
    }
    v.addScaledVector(a, dt);
    p.addScaledVector(v, dt);
    if (s.home) p.addScaledVector(a, -dt * dt / 2); // from orbit there is far to go, and coarse steps add up
    t += dt;
    h = altitude(p);
    if (t >= next) {
      path.push({ p: p.clone(), h, v: v.length(), t });
      next = t + (V0 > 1500 ? 4 : 2);
    }
  }
  const g = groundXZ(p);
  path.push({ p: p.clone(), h, v: v.length(), t });
  // Aim off to the seaward side. For the booster the aim point walks in to the arms on the way
  // down; the ship's stays offshore, because the flip throws it towards its nose.
  const out = ship ? SHIP_LEAD : Math.min(300, Math.max(0, (s.alt - 1200) * 0.025));
  return {
    x: g.x, z: g.z, tImpact: t, vImpact: v.length(),
    aimX: TOWER.catchX + out, aimZ: 0,
    burnAlt: Math.max(burnAlt, 0), burnIn, path,
  };
}
