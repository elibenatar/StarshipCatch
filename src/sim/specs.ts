import { clamp, DEG } from './world.ts';

export type VehicleKind = 'booster' | 'ship';
export interface EngineDef { x: number; z: number; ring: 0 | 1 | 2; gimbal: boolean; vac: boolean }

export interface VehicleSpec {
  kind: VehicleKind;
  length: number;
  radius: number;
  dryMass: number;
  propCap: number;
  dryCom: number;
  propCom: number;
  engines: EngineDef[];
  /** Engine indices lit by engine group 1, 2 and 3. */
  groups: number[][];
  thrustVac: number;
  thrustSL: number;
  mdot: number;
  minThrottle: number;
  gimbalMax: number;
  /** RCS torque about body x (pitch), y (roll), z (yaw), N m. */
  rcs: [number, number, number];
  /** Catch hardware: height above the engine plane, and reach from the axis. */
  catchY: number;
  pinReach: number;
  maxRate: number;
  tiltMax: number;
}

const ring = (n: number, r: number, k: 0 | 1 | 2, gimbal: boolean, phase = 0, vac = false): EngineDef[] =>
  Array.from({ length: n }, (_, i) => {
    const a = phase + (i / n) * Math.PI * 2;
    return { x: r * Math.sin(a), z: r * Math.cos(a), ring: k, gimbal, vac };
  });
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

// Public figures where SpaceX or press have given them (length, engine count, Raptor 3 thrust);
// dry masses and residual propellant are estimates tuned to reproduce flown timelines.
export type FuelMargin = 'real' | 'extra' | 'plenty';
/** Propellant aboard when a scenario starts, kg. The tight load leaves roughly what a clean flight needs. */
export const FUEL: Record<FuelMargin, Record<VehicleKind, number>> = {
  real: { booster: 405e3, ship: 38e3 },
  extra: { booster: 435e3, ship: 50e3 },
  plenty: { booster: 475e3, ship: 64e3 },
};

export const BOOSTER: VehicleSpec = {
  kind: 'booster',
  length: 72.3, radius: 4.5,
  dryMass: 290e3, propCap: FUEL.plenty.booster,
  dryCom: 27, propCom: 13,
  engines: [...ring(3, 1.0, 0, true), ...ring(10, 2.45, 1, true), ...ring(20, 4.02, 2, false)],
  groups: [range(3), range(13), range(33)],
  thrustVac: 2.70e6, thrustSL: 2.45e6, mdot: 2.70e6 / (350 * 9.80665),
  minThrottle: 0.35, gimbalMax: 15 * DEG,
  rcs: [5.5e6, 1.2e6, 5.5e6],
  catchY: 63.6, pinReach: 5.8,
  maxRate: 14 * DEG, tiltMax: 16 * DEG,
};

export const SHIP: VehicleSpec = {
  kind: 'ship',
  length: 52.1, radius: 4.5,
  dryMass: 145e3, propCap: FUEL.plenty.ship,
  dryCom: 22.5, propCom: 27,
  engines: [...ring(3, 1.0, 0, true, Math.PI), ...ring(3, 2.95, 1, false, 0, true)],
  groups: [[0], [0, 1], [0, 1, 2]],
  thrustVac: 2.70e6, thrustSL: 2.45e6, mdot: 2.70e6 / (350 * 9.80665),
  minThrottle: 0.35, gimbalMax: 15 * DEG,
  rcs: [2.2e6, 0.5e6, 2.2e6],
  catchY: 38.5, pinReach: 5.8,
  maxRate: 32 * DEG, tiltMax: 18 * DEG,
};

const curve = (pts: [number, number][]) => (x: number) => {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x < pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
};

/** Booster drag area falling engines-first, grid fins included. */
export const boosterCdA = curve([[0.6, 88], [0.9, 112], [1.15, 150], [1.8, 142], [4, 128]]);
/** Ship drag area broadside to the flow, flaps included. */
export const shipCdA = curve([[0.6, 700], [0.95, 800], [1.3, 830], [3, 760], [8, 720]]);
/** Grid fins lose bite near Mach 1. */
export const finEff = curve([[0.75, 1], [0.95, 0.6], [1.15, 0.6], [1.6, 0.9], [4, 0.8]]);

/** The ship as it leaves the booster: payload aboard, tanks full, and all six engines to use. */
export const SHIP_ASCENT: VehicleSpec = { ...SHIP, dryMass: SHIP.dryMass + 100e3, propCap: 1600e3, groups: [[0, 1, 2], [3, 4, 5], [0, 1, 2, 3, 4, 5]] };
/** The same ship once in orbit: small groups again, for the gentle burns there. */
export const SHIP_ORBIT: VehicleSpec = { ...SHIP_ASCENT, groups: [[0], [0, 1, 2], [0, 1, 2, 3, 4, 5]] };
/** A vacuum engine against a sea-level one: a little more push for a little less fuel. */
export const VAC_THRUST = 1.02, VAC_FLOW = 0.94;

export const powerOf = (throttle: number, min: number) => min + (1 - min) * clamp(throttle, 0, 1);
