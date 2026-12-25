import { Vector3 } from 'three';
import { coast, fromInertial, orbit, state, toInertial, type State } from './orbit.ts';
import type { Sim } from './sim.ts';
import { powerOf, shipCdA } from './specs.ts';
import { TOWER } from './tower.ts';
import { altitude, atmosphere, clamp, DEG, EARTH_SPIN, fieldAccel, MU, ORBIT_ALT, R_EARTH, upAt, type Air } from './world.ts';

/** The way home: when to slow down, and by how much, so that the fall ends at the tower. */
export const HOME = {
  /** Speed taken off, m/s: enough to come in steeply enough to stay in, shallow enough to stay cool. */
  dv: 95,
  /** Height at which the landing flight takes over from the orbital one. */
  entry: 125e3,
  /** Angle to the airflow the ship is expected to hold on the way in. */
  aoa: 68 * DEG,
  /** Throttle for the burn, one engine: gentle, so that it can be stopped on time. */
  throttle: 0.2,
  /** How far to one side the ship can steer on the way in, m. */
  reach: 170e3,
  /** Mission time at which the climb to orbit arranges for the ship to be back over the tower, s. */
  down: 6130,
};

const air: Air = { rho: 0, p: 0, a: 300, T: 0 };
const a = new Vector3(), d = new Vector3(), l = new Vector3(), w = new Vector3(), pm = new Vector3(), vm = new Vector3();

export interface Fall {
  /** Metres the ship would come down past the tower (positive) or short of it, and to the right of it, along its own track. */
  along: number; cross: number;
  /** Seconds until it is down, and until it meets the air. */
  t: number; entryIn: number;
  /** Where it comes down, in the tower's frame. */
  at: Vector3;
}

/** Where a ship let go here would come down, belly first and flying straight. null: it stays up. */
export function fall(pos: Vector3, vel: Vector3, mass: number): Fall | null {
  const p = pos.clone(), v = vel.clone(), far = new Vector3(), n = new Vector3();
  let t = 0, h = altitude(p), entryIn = 0; l.copy(upAt(p));
  const push = (at: Vector3, sp: Vector3) => {
    fieldAccel(at, sp, a); const hh = altitude(at); if (hh > 110e3) return;
    atmosphere(hh, air); const V = sp.length(); d.copy(sp).divideScalar(Math.max(V, 1)); l.addScaledVector(d, -l.dot(d)).normalize();
    const aoa = V / air.a > 0.95 ? HOME.aoa : 90 * DEG, sn = Math.sin(aoa), cs = Math.cos(aoa), q = 0.5 * air.rho * V * V, N = (q * sn * sn * shipCdA(V / air.a)) / mass, A = (q * cs * cs * 28) / mass;
    a.addScaledVector(d, -N * sn - A * cs).addScaledVector(l, N * cs - A * sn);
  };
  while (h > 100) {
    if (t > 9000 || h > 2e6) return null;
    const dt = h > 110e3 ? 4 : h > 30e3 ? 1 : 0.5;
    if (h > HOME.entry) entryIn = t;
    push(p, v); pm.copy(p).addScaledVector(v, dt / 2); vm.copy(v).addScaledVector(a, dt / 2);
    push(pm, vm); p.addScaledVector(vm, dt); v.addScaledVector(a, dt); t += dt; h = altitude(p);
    if (v.length() > 2500) far.copy(p);
  }
  // measured along the last part of its path over the ground
  far.y += R_EARTH; w.copy(p).setY(p.y + R_EARTH); n.crossVectors(far, w).normalize();
  const site = pm.set(TOWER.catchX, R_EARTH, 0).normalize(), cross = Math.asin(clamp(n.dot(site), -1, 1)) * R_EARTH; site.addScaledVector(n, -n.dot(site)).normalize(); w.normalize();
  return { along: Math.atan2(vm.crossVectors(site, w).dot(n), site.dot(w)) * R_EARTH, cross, t, entryIn, at: p };
}

/** Seconds the burn to slow down takes, as the ship is set up now. */
export const burnTime = (s: Sim) => (s.toSlow * s.mass) / (s.spec.thrustVac * powerOf(HOME.throttle, s.spec.minThrottle)) + 1;

export interface Plan { /** Mission time to light up, and speed to take off. */ met: number; dv: number; /** Mission time of landing. */ down: number; /** How far off to the side the path passes, m. */ cross: number }

/** Take dv off the orbital speed of a state, after coasting to mission time t, and see where that leads. */
function attempt(s: State, met: number, t: number, dv: number, mass: number): Fall | null {
  const b = coast(s, t - met, state()); b.v.addScaledVector(d.copy(b.v).normalize(), -dv);
  const p = new Vector3(), v = new Vector3(); fromInertial(b, t, p, v); return fall(p, v, mass);
}

/** The next chance to go home from this orbit, at or after mission time `from`, looking up to two days ahead. */
export function plan(pos: Vector3, vel: Vector3, met: number, mass: number, from = met): Plan | null {
  const s = toInertial(pos, vel, met), o = orbit(s); if (!(o.peri > ORBIT_ALT - 60e3) || o.apo > 2e6) return null;
  const turn = 2 * Math.PI * R_EARTH; let t = from;
  // the first burn time at which the fall ends under the pad's longitude; then once more each time round
  for (let i = 0; i < 36; i++) {
    let f = attempt(s, met, t, HOME.dv, mass); if (!f) return null;
    // later burns land further on: move by the miss until it closes, always forwards on the first look
    let miss = -f.along; if (miss < 0) miss += turn;
    for (let k = 0; k < 9 && Math.abs(miss) > 1500; k++) { t += miss / 7350; f = attempt(s, met, t, HOME.dv, mass); if (!f) return null; miss = -f.along; }
    if (Math.abs(f.cross) < HOME.reach) return { met: t, dv: HOME.dv, down: t + f.t, cross: f.cross };
    t += o.period * 0.9;
  }
  return null;
}

/** A round orbit at this height that comes back over the tower on time, with the ship where a launch would have it at mission time met. */
export function parkingOrbit(met: number, alt: number): { met: number; pos: Vector3; vel: Vector3 } {
  const axis = EARTH_SPIN.clone().normalize(), start = new Vector3(0, 1, 0), end = start.clone().applyAxisAngle(axis, EARTH_SPIN.length() * HOME.down), n = start.clone().cross(end).normalize();
  const r = R_EARTH + alt, v = Math.sqrt(MU / r), s = state(); s.r.copy(start).applyAxisAngle(n, 22 * DEG + ((met - 615) * v) / r).multiplyScalar(r); s.v.crossVectors(n, s.r).setLength(v);
  const pos = new Vector3(), vel = new Vector3(); fromInertial(s, met, pos, vel); return { met, pos, vel };
}
