import { Vector3 } from 'three';

/**
 * World frame: origin at the base of the Pad 2 tower, x east, y up, z south, metres.
 * It rotates with the Earth, so gravity is towards a point R below the origin and moving
 * objects feel a Coriolis acceleration.
 */
export const R_EARTH = 6_371_000;
export const MU = 3.986004418e14;
export const G0 = 9.80665;
const LAT = (25.9973 * Math.PI) / 180, LON = (-97.1571 * Math.PI) / 180;
const OMEGA_E = 7.2921159e-5;
export const EARTH_SPIN = new Vector3(0, Math.sin(LAT), -Math.cos(LAT)).multiplyScalar(OMEGA_E);

/** x of the beach east of the pad; beyond it is the Gulf. */
export const SHORELINE_X = 745;

/** Height above the sphere, numerically stable near the ground. */
export function altitude(p: Vector3): number {
  const h = p.y;
  const r = Math.sqrt(p.x * p.x + p.z * p.z + (R_EARTH + h) * (R_EARTH + h));
  return (p.x * p.x + p.z * p.z + h * h + 2 * R_EARTH * h) / (r + R_EARTH);
}

export function upAt(p: Vector3, out = new Vector3()): Vector3 {
  return out.set(p.x, p.y + R_EARTH, p.z).normalize();
}

/** Latitude and longitude under p, radians. */
export function latLon(p: Vector3): { lat: number; lon: number } {
  const n = upAt(p), s = Math.sin(LAT), c = Math.cos(LAT);
  // tower axes to Earth axes: y is up at the tower, z south
  return { lat: Math.asin(clamp(n.y * s - n.z * c, -1, 1)), lon: wrapPi(LON + Math.atan2(n.x, n.y * c + n.z * s)) };
}
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Ground position under p, as metres east and south of the tower along the surface. */
export function groundXZ(p: Vector3): { x: number; z: number } {
  const s = Math.hypot(p.x, p.z);
  if (s < 1) return { x: p.x, z: p.z };
  const r = Math.hypot(s, p.y + R_EARTH);
  const near = Math.asin(Math.min(1, s / r)), k = (R_EARTH * (p.y + R_EARTH >= 0 ? near : Math.PI - near)) / s;
  return { x: p.x * k, z: p.z * k };
}

/**
 * The turning frame also throws things outwards. On the ground that is already part of what we call down: the real Earth
 * bulges to suit, and this round one does not, so it would only make a hovering vehicle slide south. It therefore comes in
 * between these heights, above every landing flight and below every lasting orbit. From ORBIT_ALT up, orbits are exact.
 */
export const LOCAL_ALT = 140e3, ORBIT_ALT = 180e3;

/** Gravity plus the forces of the turning frame. */
export function fieldAccel(p: Vector3, v: Vector3, out: Vector3): Vector3 {
  const Y = p.y + R_EARTH;
  const r2 = p.x * p.x + p.z * p.z + Y * Y;
  const k = -MU / (r2 * Math.sqrt(r2));
  const w = EARTH_SPIN;
  out.set(
    k * p.x - 2 * (w.y * v.z - w.z * v.y),
    k * Y - 2 * (w.z * v.x - w.x * v.z),
    k * p.z - 2 * (w.x * v.y - w.y * v.x),
  );
  if (r2 > (R_EARTH + LOCAL_ALT) ** 2) {
    // -w x (w x r) = w^2 r - (w.r) w
    const f = smoothstep(LOCAL_ALT, ORBIT_ALT, Math.sqrt(r2) - R_EARTH), w2 = w.lengthSq() * f, d = (w.x * p.x + w.y * Y + w.z * p.z) * f;
    out.x += w2 * p.x - d * w.x; out.y += w2 * Y - d * w.y; out.z += w2 * p.z - d * w.z;
  }
  return out;
}

// --- US Standard Atmosphere 1976 -------------------------------------------------------------

const LAYERS: [number, number, number][] = [
  // base geopotential height [m], base temperature [K], lapse [K/m]
  [0, 288.15, -0.0065],
  [11000, 216.65, 0],
  [20000, 216.65, 0.001],
  [32000, 228.65, 0.0028],
  [47000, 270.65, 0],
  [51000, 270.65, -0.0028],
  [71000, 214.65, -0.002],
];
const RS = 287.053;
const BASE_P: number[] = [101325];
for (let i = 1; i < LAYERS.length; i++) {
  const [h0, t0, l] = LAYERS[i - 1];
  const dh = LAYERS[i][0] - h0;
  BASE_P[i] = l === 0
    ? BASE_P[i - 1] * Math.exp((-G0 * dh) / (RS * t0))
    : BASE_P[i - 1] * Math.pow((t0 + l * dh) / t0, -G0 / (RS * l));
}

export interface Air { rho: number; p: number; a: number; T: number }

export function atmosphere(alt: number, out: Air = { rho: 0, p: 0, a: 0, T: 0 }): Air {
  const z = Math.max(alt, -500);
  const h = (R_EARTH * z) / (R_EARTH + z);
  if (h < 84852) {
    let i = LAYERS.length - 1;
    while (i > 0 && h < LAYERS[i][0]) i--;
    const [h0, t0, l] = LAYERS[i];
    const T = t0 + l * (h - h0);
    const p = l === 0
      ? BASE_P[i] * Math.exp((-G0 * (h - h0)) / (RS * t0))
      : BASE_P[i] * Math.pow(T / t0, -G0 / (RS * l));
    out.T = T; out.p = p; out.rho = p / (RS * T); out.a = Math.sqrt(1.4 * RS * T);
  } else {
    const k = Math.exp(-(z - 86000) / 5700);
    out.T = 186.9; out.p = 0.3734 * k; out.rho = 6.958e-6 * k; out.a = 274.1;
  }
  return out;
}

// --- Wind ------------------------------------------------------------------------------------

export type WindLevel = 'calm' | 'breezy' | 'strong';
const WIND_SFC: Record<WindLevel, number> = { calm: 1, breezy: 7, strong: 13 };

/** Steady onshore wind with a jet-stream bulge aloft, plus smooth gusts near the ground. */
export class Wind {
  speed: number;
  private readonly dirX: number;
  private readonly dirZ: number;
  private readonly ph: number[];
  /** Change the weather, from the same direction. */
  set(level: WindLevel) { this.level = level; this.speed = WIND_SFC[level]; }
  constructor(public level: WindLevel, rng: () => number) {
    this.speed = WIND_SFC[level];
    const a = (rng() * 2 - 1) * 0.9; // mostly from the south-east, off the Gulf
    this.dirX = -Math.cos(a) * 0.8;
    this.dirZ = -Math.sin(a) - 0.35;
    const n = Math.hypot(this.dirX, this.dirZ);
    this.dirX /= n; this.dirZ /= n;
    this.ph = Array.from({ length: 6 }, () => rng() * 6.283);
  }
  /** Mean wind only: what a forecast, and so the impact predictor, can know. */
  mean(alt: number, out: Vector3): Vector3 {
    if (alt > 45000) return out.set(0, 0, 0);
    const h = Math.max(alt, 2);
    const low = this.speed * Math.min(1.7, Math.pow(h / 40, 0.16));
    const jet = this.speed * 2.2 * Math.exp(-(((h - 11000) / 5000) ** 2));
    const fade = h > 25000 ? Math.max(0, 1 - (h - 25000) / 20000) : 1;
    // the jet blows from the west, turning the profile with height
    return out.set((this.dirX * low + jet) * fade, 0, this.dirZ * low * fade);
  }
  at(alt: number, t: number, out: Vector3): Vector3 {
    this.mean(alt, out);
    if (alt < 6000) {
      const g = this.speed * 0.28 * Math.min(1, 1.2 - alt / 6000);
      const p = this.ph;
      out.x += g * (Math.sin(t * 0.53 + p[0]) * 0.6 + Math.sin(t * 1.31 + p[1]) * 0.4);
      out.z += g * (Math.sin(t * 0.47 + p[2]) * 0.6 + Math.sin(t * 1.57 + p[3]) * 0.4);
      out.y += g * 0.3 * Math.sin(t * 0.83 + p[4]);
    }
    return out;
  }
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const DEG = Math.PI / 180;
