import { clamp, DEG, type WindLevel } from './world.ts';
import type { FuelMargin, VehicleKind } from './specs.ts';

export interface CatchInput {
  kind: VehicleKind; wind: WindLevel;
  /** Offset of the vehicle axis from the catch point at first contact, m. */
  x: number; z: number;
  /** Vertical speed at contact, m/s. */
  v: number;
  tilt: number; roll: number;
  propLeft: number;
  fuel?: FuelMargin;
}
export interface CatchReport extends CatchInput {
  offset: number;
  parts: { label: string; value: string; points: number; max: number }[];
  total: number;
  grade: string;
}

const fall = (x: number, best: number, worst: number) => clamp(1 - (x - best) / (worst - best), 0, 1);
const WIND_BONUS: Record<WindLevel, number> = { calm: 1, breezy: 1.05, strong: 1.12 };

/** A tight tank earns more, a full one less. */
const FUEL_BONUS: Record<FuelMargin, number> = { real: 1.05, extra: 1, plenty: 0.92 };

export function scoreCatch(c: CatchInput): CatchReport {
  const offset = Math.hypot(c.x, c.z);
  const deg = (r: number) => Math.abs(r / DEG);
  const parts = [
    { label: 'Precision', value: `${offset.toFixed(1)} m off centre`, max: 350, points: 350 * fall(offset, 0.5, 9) },
    { label: 'Softness', value: `${c.v.toFixed(1)} m/s at contact`, max: 300, points: 300 * fall(c.v, 0.8, 6) },
    { label: 'Alignment', value: `${deg(c.tilt).toFixed(1)}° tilt, ${deg(c.roll).toFixed(1)}° roll`, max: 200, points: 120 * fall(deg(c.tilt), 0.5, 9) + 80 * fall(deg(c.roll), 1.5, 22) },
    { label: 'Propellant', value: `${(c.propLeft * 100).toFixed(0)}% left`, max: 150, points: 150 * clamp(c.propLeft / (c.kind === 'booster' ? 0.08 : 0.4), 0, 1) },
  ].map((p) => ({ ...p, points: Math.round(p.points) }));
  const total = Math.min(1000, Math.round(parts.reduce((s, p) => s + p.points, 0) * WIND_BONUS[c.wind] * FUEL_BONUS[c.fuel ?? 'extra']));
  const grade = total >= 930 ? 'S' : total >= 820 ? 'A' : total >= 680 ? 'B' : total >= 520 ? 'C' : 'D';
  return { ...c, offset, parts, total, grade };
}
