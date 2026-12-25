import { Vector3 } from 'three';
import { EARTH_SPIN, latLon, MU, R_EARTH } from './world.ts';

/**
 * Orbits. The simulation lives in a frame that turns with the Earth; here states are moved to one that does not, centred
 * on the Earth, where a coasting vehicle follows a conic exactly. The two frames coincide at mission time zero.
 */
export interface State { r: Vector3; v: Vector3 }
export const state = (): State => ({ r: new Vector3(), v: new Vector3() });

const AXIS = EARTH_SPIN.clone().normalize(), OMEGA = EARTH_SPIN.length();
const t1 = new Vector3();

/** pos, vel: tower frame, as the simulation holds them. t: mission time. */
export function toInertial(pos: Vector3, vel: Vector3, t: number, out = state()): State {
  out.r.copy(pos); out.r.y += R_EARTH;
  out.v.copy(vel).add(t1.crossVectors(EARTH_SPIN, out.r));
  out.r.applyAxisAngle(AXIS, OMEGA * t); out.v.applyAxisAngle(AXIS, OMEGA * t);
  return out;
}
export function fromInertial(s: State, t: number, pos: Vector3, vel: Vector3): void {
  pos.copy(s.r).applyAxisAngle(AXIS, -OMEGA * t);
  vel.copy(s.v).applyAxisAngle(AXIS, -OMEGA * t).sub(t1.crossVectors(EARTH_SPIN, pos));
  pos.y -= R_EARTH;
}
/** How far the ground turns in dt, as an axis and angle; a vehicle holding still in space turns the other way. */
export const spin = (dt: number) => ({ axis: AXIS, angle: OMEGA * dt });

/** The Earth's axes in the tower's frame: north, and the points on the equator at 0 and 90 degrees east. */
export function earthAxes() {
  const north = AXIS.clone(), lon0 = new Vector3(0, 1, 0).addScaledVector(north, -north.y).normalize().applyAxisAngle(north, -latLon(new Vector3()).lon);
  return { north, lon0, lon90: new Vector3().crossVectors(north, lon0) };
}

export interface Orbit {
  /** Semi-major axis, m; negative when escaping. */
  a: number; e: number;
  /** Heights of the lowest and highest points above the ground, m; apo is infinite when escaping. */
  peri: number; apo: number;
  /** Seconds for one turn; infinite when escaping. */
  period: number;
  /** Angle to the equator, radians. */
  inc: number;
  /** Angle travelled past the lowest point, radians, -pi to pi. */
  nu: number;
  /** Seconds until the lowest and highest points. */
  toPeri: number; toApo: number;
  /** Unit vectors: towards the lowest point, and along the direction of travel there. The path lies in their plane. */
  p: Vector3; q: Vector3;
}

/** The orbit a state is on, ignoring thrust and air. */
export function orbit({ r, v }: State): Orbit {
  const R = r.length(), V2 = v.lengthSq(), h = new Vector3().crossVectors(r, v), H = h.length();
  const a = 1 / (2 / R - V2 / MU), ev = new Vector3().crossVectors(v, h).divideScalar(MU).addScaledVector(r, -1 / R), e = ev.length();
  // a circular orbit has no lowest point, so call it here
  const p = e > 1e-9 ? ev.divideScalar(e) : r.clone().divideScalar(R), n = h.clone().divideScalar(Math.max(H, 1e-9)), q = new Vector3().crossVectors(n, p);
  const nu = Math.atan2(r.dot(q), r.dot(p)), slr = (H * H) / MU, closed = a > 0 && e < 1;
  const period = closed ? 2 * Math.PI * Math.sqrt((a * a * a) / MU) : Infinity;
  let toPeri = Infinity, toApo = Infinity;
  if (closed) { const past = sincePeri(nu, a, e); toPeri = past <= 0 ? -past : period - past; toApo = period / 2 - past; }
  else if (nu < 0) toPeri = -sincePeri(nu, a, e);
  return { a, e, peri: slr / (1 + e) - R_EARTH, apo: closed ? a * (1 + e) - R_EARTH : Infinity, period, inc: Math.acos(Math.min(1, Math.max(-1, n.dot(AXIS)))), nu, toPeri, toApo, p, q };
}

/** Seconds since the lowest point, negative before it. */
function sincePeri(nu: number, a: number, e: number): number {
  if (e < 1) { const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2)); return (E - e * Math.sin(E)) * Math.sqrt((a * a * a) / MU); }
  const F = 2 * Math.atanh(Math.min(Math.sqrt((e - 1) / (e + 1)) * Math.tan(nu / 2), 1 - 1e-15));
  return (e * Math.sinh(F) - F) * Math.sqrt((-a * a * a) / MU);
}

/** Seconds until a coasting vehicle next comes down through height h: zero if it is there already, infinite if it never does. */
export function timeToDescend(s: State, h: number): number {
  const o = orbit(s), rad = R_EARTH + h;
  if (s.r.length() <= rad) return 0;
  if (o.peri >= h || (o.period === Infinity && o.nu >= 0)) return Infinity;
  const slr = (o.peri + R_EARTH) * (1 + o.e), nu = -Math.acos(Math.min(1, Math.max(-1, (slr / rad - 1) / o.e))); // on the way down
  const wait = sincePeri(nu, o.a, o.e) - sincePeri(o.nu, o.a, o.e);
  return o.period === Infinity ? wait : ((wait % o.period) + o.period) % o.period;
}

/** Coast for dt seconds, any length, forwards or back, with no error building up. Universal variables, so any conic will do. */
export function coast(s: State, dt: number, out = state()): State {
  const R = s.r.length(), rv = s.r.dot(s.v), al = 2 / R - s.v.lengthSq() / MU, sm = Math.sqrt(MU);
  if (al > 0) { const T = 2 * Math.PI / (sm * al ** 1.5); dt -= T * Math.round(dt / T); }
  if (dt === 0) { out.r.copy(s.r); out.v.copy(s.v); return out; }
  let C = 0, S = 0;
  const stumpff = (z: number) => {
    if (Math.abs(z) < 1e-3) { C = 1 / 2 - z / 24 + (z * z) / 720 - (z * z * z) / 40320; S = 1 / 6 - z / 120 + (z * z) / 5040 - (z * z * z) / 362880; }
    else if (z > 0) { const w = Math.sqrt(z); C = (1 - Math.cos(w)) / z; S = (w - Math.sin(w)) / (z * w); }
    else { const w = Math.sqrt(-z); C = (Math.cosh(w) - 1) / -z; S = (Math.sinh(w) - w) / (-z * w); }
  };
  // time flown rises steadily with x, so a bracket always closes on the answer even where Newton's step would not
  const time = (x: number) => { const z = al * x * x; stumpff(z); return ((rv / sm) * x * x * C + (1 - al * R) * x * x * x * S + R * x) / sm; };
  const sg = Math.sign(dt);
  let lo = 0, hi = Math.max((sm * Math.abs(dt)) / R, 1); while (sg * time(sg * hi) < Math.abs(dt)) { lo = hi; hi *= 2; }
  let x = (lo + hi) / 2, rad = R;
  for (let i = 0; i < 80; i++) {
    const f = sg * time(sg * x) - Math.abs(dt), X = sg * x, z = al * X * X;
    rad = X * X * C + (rv / sm) * X * (1 - z * S) + R * (1 - z * C);
    if (f > 0) hi = x; else lo = x;
    const nx = x - (f * sm) / rad; if (Math.abs(nx - x) <= 1e-13 * x) { x = nx; break; }
    x = nx > lo && nx < hi ? nx : (lo + hi) / 2;
  }
  const X = sg * x, z = al * X * X; time(X);
  const f = 1 - (X * X * C) / R, g = dt - (X * X * X * S) / sm;
  const r1 = new Vector3().copy(s.r).multiplyScalar(f).addScaledVector(s.v, g); rad = r1.length();
  const fd = (sm / (rad * R)) * X * (z * S - 1), gd = 1 - (X * X * C) / rad;
  out.v.copy(s.v).multiplyScalar(gd).addScaledVector(s.r, fd); out.r.copy(r1);
  return out;
}
