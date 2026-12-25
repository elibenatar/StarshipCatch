import { Vector3 } from 'three';
import { HOME } from './deorbit.ts';
import { SHIP_ASCENT, VAC_FLOW, VAC_THRUST } from './specs.ts';
import type { Sim } from './sim.ts';
import { clamp, EARTH_SPIN, MU, R_EARTH, upAt } from './world.ts';

/** The orbit a launch is trying for, and how low a lasting one can dip. */
export const TARGET = { alt: 200e3, floor: 160e3 };
/** Most acceleration the payload should feel, m/s2. */
const EASY = 34;

/** Balance point above the engine plane as the main tanks drain. */
export const ascentCom = (prop: number) => { const m = SHIP_ASCENT.dryMass, f = clamp(prop / SHIP_ASCENT.propCap, 0, 1); return (m * 26 + prop * (8 + 9.5 * f)) / (m + prop); };

const up = new Vector3(), v = new Vector3(), h = new Vector3();
/** Speeds as seen from space: along the ground and upwards, and the way "along" points. */
function motion(s: Sim) {
  upAt(s.pos, up); v.copy(EARTH_SPIN).cross(h.copy(s.pos).setY(s.pos.y + R_EARTH)).add(s.vel);
  const rise = v.dot(up); h.copy(v).addScaledVector(up, -rise); const along = h.length(); h.divideScalar(Math.max(along, 1));
  return { rise, along, r: R_EARTH + s.alt };
}
const side = new Vector3(), axis = EARTH_SPIN.clone().normalize();
/**
 * The orbit is tilted a touch north of due east, so that one turn of it later, when the Earth has carried Starbase along,
 * the ship passes straight over the tower again. Returns the speed across that path, positive to its left.
 */
function stray(s: Sim) {
  upAt(s.pos, up); side.set(0, 1, 0).applyAxisAngle(axis, EARTH_SPIN.length() * (HOME.down - s.met));
  const ahead = side.dot(h); side.crossVectors(up, side); // points left of the path
  return ahead < 0.05 || side.length() < 0.05 ? (side.set(0, 0, 0), 0) : v.dot(side.normalize());
}
const full = (s: Sim) => s.spec.groups[2].length === 6 ? s.spec.thrustVac * (3 + 3 * VAC_THRUST) : s.spec.thrustVac * 3;

export interface Insertion { dir: Vector3; /** Seconds of burn left at full power, held to the easy limit. */ left: number; throttle: number; /** Speed still to add, m/s. */ gap: number; done: boolean }
/** Where to point, how hard to push and when to stop, to end level at the target height. */
export function insertion(s: Sim, dir = new Vector3()): Insertion {
  const { rise, along, r } = motion(s), want = Math.sqrt(MU / (R_EARTH + TARGET.alt)), gap = want - along;
  const flow = s.spec.mdot * (3 + 3 * VAC_FLOW), ve = full(s) / flow, a = Math.min(full(s) / s.mass, EASY);
  // the rocket equation until the push has to be eased, then steady acceleration
  const easyMass = full(s) / EASY, first = s.mass > easyMass ? Math.min(ve * Math.log(s.mass / easyMass), Math.max(gap, 0)) : 0;
  const left = Math.max(0, (s.mass * (1 - Math.exp(-first / ve))) / flow + (Math.max(gap, 0) - first) / EASY);
  const sink = MU / (r * r) - (along * along) / r, T = Math.max(left, 1);
  const climb = T > 14 ? (6 * (TARGET.alt - s.alt)) / (T * T) - (4 * rise) / T : -rise / Math.max(T, 4);
  const sin = clamp((climb + sink) / a, -0.4, 0.82);
  const off = stray(s), over = clamp((-2.6 * off) / Math.max(T, 12) / a, -0.22, 0.22);
  dir.copy(h).multiplyScalar(Math.sqrt(1 - sin * sin)).addScaledVector(up, sin).addScaledVector(side, over).normalize();
  const throttle = clamp((Math.min(1, EASY / (full(s) / s.mass)) * (left < 5 ? 0.6 : 1) - s.spec.minThrottle) / (1 - s.spec.minThrottle), 0, 1);
  return { dir, left, throttle, gap, done: gap <= 1.5 };
}
