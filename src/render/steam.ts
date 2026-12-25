import { Data3DTexture, LinearFilter, RedFormat, UnsignedByteType, Vector3 } from 'three';

/**
 * Pad steam as a real volume. A few hundred soft puffs are moved on the CPU and stamped into a coarse
 * density grid; the shader adds the billowing detail and lights it. Coordinates are the tower frame.
 */
const NX = 120, NY = 60, NZ = 120, CELL = 5;
export const STEAM_MIN = new Vector3(-270, -5, -300);
export const STEAM_SIZE = new Vector3(NX * CELL, NY * CELL, NZ * CELL);
const MAX = 240, S = 12; // x y z vx vy vz r grow age life dens lift

export class Steam {
  readonly tex: Data3DTexture;
  private readonly bytes = new Uint8Array(NX * NY * NZ);
  private readonly acc = new Float32Array(NX * NY * NZ);
  private readonly p: Float32Array;
  private next = 0;
  private due = 0;
  active = false;
  readonly wind = new Vector3();

  constructor(private readonly max = MAX) {
    this.p = new Float32Array(max * S);
    const t = new Data3DTexture(this.bytes, NX, NY, NZ);
    t.format = RedFormat; t.type = UnsignedByteType; t.unpackAlignment = 1;
    t.minFilter = t.magFilter = LinearFilter; t.needsUpdate = true;
    this.tex = t;
  }

  clear() { this.p.fill(0); this.acc.fill(0); this.bytes.fill(0); this.tex.needsUpdate = true; this.active = false; }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, r: number, grow: number, life: number, dens = 1, lift = 1) {
    this.p.set([x, y, z, vx, vy, vz, r, grow, 0, life, dens, lift], this.next * S);
    this.next = (this.next + 1) % this.max;
    this.active = true;
  }

  update(dt: number) {
    if (!this.active || dt <= 0) return;
    const p = this.p, W = this.wind;
    let n = 0;
    for (let o = 0; o < p.length; o += S) {
      if (p[o + 9] <= 0) continue;
      p[o + 8] += dt;
      if (p[o + 8] >= p[o + 9]) { p[o + 9] = 0; continue; }
      n++;
      const k = Math.exp(-dt * 0.62), a = p[o + 8];
      p[o + 3] = W.x + (p[o + 3] - W.x) * k; p[o + 5] = W.z + (p[o + 5] - W.z) * k;
      // hot steam: a ground-hugging rush, then it turns and climbs
      const lift = 8.8 * Math.min(1, a / 2.4) * Math.exp(-a / 13) * p[o + 11];
      p[o + 4] += (lift - p[o + 4]) * Math.min(1, dt * 0.9);
      p[o] += p[o + 3] * dt; p[o + 1] = Math.max(p[o + 6] * 0.42, p[o + 1] + p[o + 4] * dt); p[o + 2] += p[o + 5] * dt;
      p[o + 6] += p[o + 7] * dt * Math.exp(-a / 7);
    }
    this.due -= dt;
    if (this.due > 0) return;
    this.due = 0.05;
    this.stamp();
    if (!n) this.active = false;
  }

  private stamp() {
    const { acc, bytes, p } = this;
    acc.fill(0);
    for (let o = 0; o < p.length; o += S) {
      const life = p[o + 9]; if (life <= 0) continue;
      const f = p[o + 8] / life, r = p[o + 6] / CELL;
      const w = p[o + 10] * Math.min(1, p[o + 8] * 2.5) * (1 - f) ** 0.8;
      const cx = (p[o] - STEAM_MIN.x) / CELL - 0.5, cy = (p[o + 1] - STEAM_MIN.y) / CELL - 0.5, cz = (p[o + 2] - STEAM_MIN.z) / CELL - 0.5;
      const x0 = Math.max(1, Math.ceil(cx - r)), x1 = Math.min(NX - 2, Math.floor(cx + r));
      const y0 = Math.max(0, Math.ceil(cy - r)), y1 = Math.min(NY - 2, Math.floor(cy + r));
      const z0 = Math.max(1, Math.ceil(cz - r)), z1 = Math.min(NZ - 2, Math.floor(cz + r));
      const ir = 1 / (r * r);
      for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) {
        const e = ((z - cz) ** 2 + (y - cy) ** 2) * ir; if (e >= 1) continue;
        const row = (z * NY + y) * NX;
        for (let x = x0; x <= x1; x++) { const d = 1 - e - (x - cx) ** 2 * ir; if (d > 0) acc[row + x] += w * d * d; }
      }
    }
    for (let i = 0; i < acc.length; i++) { const v = acc[i]; bytes[i] = v <= 0 ? 0 : 255 * (1 - Math.exp(-v * 1.1)); }
    this.tex.needsUpdate = true;
  }
}

export const STEAM_GLSL = /* glsl */ `
uniform sampler3D tSteam; uniform vec3 uSMin, uSSize; uniform float uSteamOn;
float steamBase(vec3 p) {
  vec3 q = (p - uSMin) / uSSize;
  if (any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) return 0.0;
  return textureLod(tSteam, q, 0.0).r;
}
float steamDens(vec3 p, float fine) {
  float b = steamBase(p);
  if (b < 0.015) return 0.0;
  vec3 w = p - vec3(uCloudDrift.x * 0.6, uTime * 5.5, uCloudDrift.y * 0.6);
  float n1 = textureLod(tNoise3, w / 118.0, 0.0).r, n2 = textureLod(tNoise3, w / 37.0 + 0.31, 0.0).r;
  n1 = smoothstep(0.34, 0.80, n1); n2 = smoothstep(0.32, 0.82, n2);
  float d = b * 1.9 - (1.0 - n1) * 0.95 - (1.0 - n2) * 0.42;
  if (fine > 0.5 && d > -0.05) d -= (1.0 - smoothstep(0.3, 0.8, textureLod(tNoise3, w / 13.0 + 0.7, 0.0).g)) * 0.22;
  // hard where it is thick, wispy where it thins out
  return smoothstep(0.0, mix(0.45, 0.08, b), d) * mix(0.02, 0.26, b * b);
}
float steamShade(vec3 p) {
  if (uSteamOn < 0.5) return 1.0;
  float od = 0.0;
  for (int i = 0; i < 9; i++) od += steamBase(p + uSun * (8.0 + float(i) * 24.0)) * 24.0;
  return mix(0.25, 1.0, exp(-od * 0.03));
}
`;
