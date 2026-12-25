import { Vector3 } from 'three';
import { BOOSTER, FUEL, SHIP } from './specs.ts';
import type { Sim } from './sim.ts';
import { altitude, atmosphere, clamp, DEG, fieldAccel, upAt, type Air } from './world.ts';

/** The full vehicle on the pad: a loaded booster with a loaded ship and its payload on top. */
export const STACK = {
  length: BOOSTER.length + SHIP.length,
  boosterProp: 3650e3,
  shipProp: 1600e3,
  payload: 100e3,
  /** Middle of the launch mount, and the height of the engine plane while clamped to it. */
  padX: 22, padY: 13.6,
  /** Seconds before liftoff that the count begins, and that the engines light. */
  count: 12, light: 3,
  /** Most dynamic pressure the structure takes, and most of it times the angle off the wind, Pa and Pa rad. */
  maxQ: 42e3, maxLoad: 8.5e3,
  /** Lowest height the stages can part at. */
  minStage: 38e3,
};
export const SHIP_LOADED = SHIP.dryMass + STACK.payload + STACK.shipProp;
const A = Math.PI * BOOSTER.radius ** 2;

const curve = (pts: [number, number][]) => (x: number) => {
  let i = 1; while (i < pts.length - 1 && x > pts[i][0]) i++;
  const [a, b] = [pts[i - 1], pts[i]]; return a[1] + (b[1] - a[1]) * clamp((x - a[0]) / (b[0] - a[0]), 0, 1);
};
/** Drag area flying nose first. */
export const stackCdA = (() => { const c = curve([[0.6, 0.28], [0.9, 0.42], [1.1, 0.55], [1.6, 0.47], [3, 0.33], [6, 0.28]]); return (m: number) => c(m) * A; })();

/** Mass, balance point above the engine plane, and moments of inertia across and along the axis. */
export function stackBalance(prop: number) {
  // the booster's tanks empty downwards; the last few hundred tonnes sit where the landing flights have them
  const full = clamp((prop - 475e3) / (STACK.boosterProp - 475e3), 0, 1), at = BOOSTER.propCom + 21 * full, L = BOOSTER.length;
  const parts = [[BOOSTER.dryMass, BOOSTER.dryCom, 440], [prop, at, 60 + 260 * full], [SHIP.dryMass + STACK.payload, L + 25, 215], [STACK.shipProp, L + 17, 90]];
  let m = 0, h = 0; for (const [a, y] of parts) { m += a; h += a * y; } h /= m;
  let I = 0; for (const [a, y, k] of parts) I += a * (k + (y - h) ** 2);
  return { m, h, across: I, along: m * 12 };
}

/** Propellant to leave in the booster for the way home. */
export const reserve = (s: Sim) => FUEL[s.fuel].booster;

/** Angle above the horizon the path should have at a height, for a launch that parts at about 60 km. */
export const climbAngle = (() => { const c = curve([[0, 90], [350, 90], [1200, 86], [3000, 79], [6000, 70.5], [10e3, 62], [15e3, 55], [22e3, 48], [32e3, 41], [45e3, 35.5], [60e3, 31.5], [90e3, 24]]); return (h: number) => c(h) * DEG; })();

const up = new Vector3(), e = new Vector3(), air: Air = { rho: 0, p: 0, a: 300, T: 0 };
/** Which way the nose should point to follow the climb, due east from the pad. */
export function climbDir(pos: Vector3, vel: Vector3, va: Vector3, h: number, q: number, out = new Vector3()): Vector3 {
  upAt(pos, up); const v = vel.length(), want = climbAngle(h);
  e.set(1, 0, 0).addScaledVector(up, -up.x).normalize();
  // lean a little past the wanted angle to pull the path onto it
  const now = v > 40 ? Math.asin(clamp(vel.dot(up) / v, -1, 1)) : want;
  const el = clamp(want + (want - now) * 1.1, 8 * DEG, 90 * DEG);
  out.copy(up).multiplyScalar(Math.sin(el)).addScaledVector(e, Math.cos(el));
  out.z -= clamp((vel.z * 1.4 + pos.z * 0.012) / Math.max(v, 60), -0.12, 0.12); out.normalize();
  // as far off the wind as the loads allow, with half in hand
  const V = va.length();
  if (V > 60) {
    const w = e.copy(va).divideScalar(V), max = clamp((STACK.maxLoad * 0.45) / Math.max(q, 1), 3 * DEG, 17 * DEG), off = Math.acos(clamp(out.dot(w), -1, 1));
    if (off > max) out.addScaledVector(w, -out.dot(w)).normalize().multiplyScalar(Math.sin(max)).addScaledVector(w, Math.cos(max));
  }
  return out;
}
/** Throttle that keeps the loads down through the thick of the air. */
export const climbThrottle = (q: number) => clamp(1 - (q - 27e3) / 9e3, 0.35, 1);

export interface Climb { path: { p: Vector3; v: number; t: number }[]; /** Seconds until the booster is down to its reserve. */ stageIn: number }
/** The climb from here if flown as advised, up to staging. */
export function foresee(s: Sim): Climb {
  const p = s.pos.clone(), v = s.vel.clone(), a = new Vector3(), d = new Vector3(), va = new Vector3(), w = new Vector3(), keep = reserve(s), path: Climb['path'] = [];
  let prop = s.prop, t = 0, next = 0; const dt = 0.5, ship = SHIP_LOADED + BOOSTER.dryMass;
  while (prop > keep && t < 240) {
    const h = altitude(p); atmosphere(h, air); s.wind.mean(h, w); va.copy(v).sub(w);
    const V = va.length(), q = 0.5 * air.rho * V * V, th = climbThrottle(q), k = 0.35 + 0.65 * th, m = ship + prop;
    const T = 33 * k * (BOOSTER.thrustVac + (BOOSTER.thrustSL - BOOSTER.thrustVac) * Math.min(1, air.p / 101325));
    climbDir(p, v, va, h, q, d); fieldAccel(p, v, a).addScaledVector(d, T / m); if (V > 1) a.addScaledVector(va, (-q * stackCdA(V / air.a)) / m / V);
    v.addScaledVector(a, dt); p.addScaledVector(v, dt); t += dt; prop -= 33 * k * BOOSTER.mdot * dt;
    if (t >= next) { path.push({ p: p.clone(), v: v.length(), t }); next = t + 1; }
  }
  return { path, stageIn: t };
}
