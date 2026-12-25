import { ClampToEdgeWrapping, Data3DTexture, DataTexture, DataUtils, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType, Vector3 } from 'three';
import { mulberry32 } from '../sim/world.ts';

/** Atmosphere coefficients per metre, shared by the CPU tables and the shaders. */
export const ATM = {
  R: 6371000,
  top: 100000,
  ray: [5.802e-6, 13.558e-6, 33.1e-6],
  hr: 8000,
  mieS: 3.4e-6,
  mieA: 4.4e-7,
  hm: 1300,
  ozone: [0.65e-6, 1.881e-6, 0.085e-6],
};

function extinction(h: number, out: number[]) {
  const r = Math.exp(-h / ATM.hr), m = Math.exp(-h / ATM.hm), o = Math.max(0, 1 - Math.abs(h - 25000) / 15000);
  for (let i = 0; i < 3; i++) out[i] = ATM.ray[i] * r + (ATM.mieS + ATM.mieA) * m + ATM.ozone[i] * o;
}

export const TW = 256, TH = 64;
const trans = new Float32Array(TW * TH * 3);

function computeTransmittance() {
  const e = [0, 0, 0];
  for (let j = 0; j < TH; j++) {
    const h = ATM.top * (j / (TH - 1)) ** 2;
    for (let i = 0; i < TW; i++) {
      const u = (i / (TW - 1)) * 2 - 1;
      const mu = Math.sign(u) * u * u; // finer near the horizon
      const r = ATM.R + h, b = r * mu;
      const ground = mu < 0 && b * b - (2 * ATM.R * h + h * h) > 0;
      const k = (j * TW + i) * 3;
      if (ground) { trans[k] = trans[k + 1] = trans[k + 2] = 0; continue; }
      const rt = ATM.R + ATM.top;
      const len = -b + Math.sqrt(Math.max(0, b * b - r * r + rt * rt));
      const N = 40; let a0 = 0, a1 = 0, a2 = 0;
      for (let s = 0; s < N; s++) {
        const t0 = len * (s / N) ** 1.6, t1 = len * ((s + 1) / N) ** 1.6, t = (t0 + t1) / 2;
        const hh = Math.sqrt(r * r + t * t + 2 * b * t) - ATM.R;
        extinction(Math.max(hh, 0), e);
        a0 += e[0] * (t1 - t0); a1 += e[1] * (t1 - t0); a2 += e[2] * (t1 - t0);
      }
      trans[k] = Math.exp(-a0); trans[k + 1] = Math.exp(-a1); trans[k + 2] = Math.exp(-a2);
    }
  }
}

/** Sunlight reaching height h with the sun at cosine mu from the zenith. */
export function transmittance(h: number, mu: number, out = new Vector3()): Vector3 {
  const v = Math.sqrt(Math.min(Math.max(h, 0) / ATM.top, 1)) * (TH - 1);
  const u = (Math.sign(mu) * Math.sqrt(Math.abs(mu)) * 0.5 + 0.5) * (TW - 1);
  const i = Math.min(TW - 2, Math.floor(u)), j = Math.min(TH - 2, Math.floor(v)), fu = u - i, fv = v - j;
  const g = (c: number) => {
    const a = (jj: number, ii: number) => trans[(jj * TW + ii) * 3 + c];
    return (a(j, i) * (1 - fu) + a(j, i + 1) * fu) * (1 - fv) + (a(j + 1, i) * (1 - fu) + a(j + 1, i + 1) * fu) * fv;
  };
  return out.set(g(0), g(1), g(2));
}

const MS = 32;
const multi = new Float32Array(MS * MS * 3);

/** Multiple-scattering table after Hillaire 2020: isotropic light per unit sun, by height and sun angle. */
function computeMulti() {
  const e = [0, 0, 0], T = new Vector3();
  for (let j = 0; j < MS; j++) for (let i = 0; i < MS; i++) {
    const h = ATM.top * (j / (MS - 1)) ** 2 * 0.6 + 5, mu = (i / (MS - 1)) * 2 - 1;
    const sx = Math.sqrt(1 - mu * mu);
    const L = [0, 0, 0], F = [0, 0, 0];
    const dirs = 32;
    for (let d = 0; d < dirs; d++) {
      const cy = 1 - (2 * (d + 0.5)) / dirs, ph = d * 2.399963, s = Math.sqrt(1 - cy * cy), cx = s * Math.cos(ph);
      const r = ATM.R + h, b = r * cy, dg = b * b - (2 * ATM.R * h + h * h);
      const ground = cy < 0 && dg > 0;
      const rt = ATM.R + ATM.top;
      const len = ground ? -b - Math.sqrt(dg) : -b + Math.sqrt(b * b - r * r + rt * rt);
      const N = 14, tr = [1, 1, 1];
      for (let k = 0; k < N; k++) {
        const t0 = len * (k / N) ** 1.7, t1 = len * ((k + 1) / N) ** 1.7, t = (t0 + t1) / 2, dt = t1 - t0;
        const y = r + t * cy, x = t * cx;
        const rr = Math.hypot(y, t * s), hh = Math.max(rr - ATM.R, 0);
        extinction(hh, e);
        transmittance(hh, (y * mu + x * sx) / rr, T);
        const Ts = [T.x, T.y, T.z];
        const dr = Math.exp(-hh / ATM.hr), dm = Math.exp(-hh / ATM.hm);
        for (let c = 0; c < 3; c++) {
          const sc = ATM.ray[c] * dr + ATM.mieS * dm, at = Math.exp(-e[c] * dt), w = (tr[c] * (1 - at)) / e[c];
          L[c] += (w * sc * Ts[c]) / (4 * Math.PI);
          F[c] += w * sc;
          tr[c] *= at;
        }
      }
      if (ground) {
        transmittance(0, mu, T);
        const Ts = [T.x, T.y, T.z];
        for (let c = 0; c < 3; c++) L[c] += (tr[c] * Ts[c] * Math.max(mu, 0) * 0.12) / Math.PI;
      }
    }
    for (let c = 0; c < 3; c++) multi[(j * MS + i) * 3 + c] = L[c] / dirs / (1 - Math.min(0.95, F[c] / dirs));
  }
}

function half(src: Float32Array, w: number, h: number) {
  const d = new Uint16Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) d[i * 4 + c] = DataUtils.toHalfFloat(src[i * 3 + c]);
    d[i * 4 + 3] = DataUtils.toHalfFloat(1);
  }
  const t = new DataTexture(d, w, h, RGBAFormat, HalfFloatType);
  t.minFilter = t.magFilter = LinearFilter;
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

/** Tileable Perlin-Worley-like volume for cloud and plume detail: r billowy base, g fine erosion. */
function noiseVolume(n = 64) {
  const rng = mulberry32(77);
  const worley = (f: number) => {
    const pts = new Float32Array(f * f * f * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = rng();
    const out = new Float32Array(n * n * n);
    for (let z = 0, o = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++, o++) {
      const fx = (x / n) * f, fy = (y / n) * f, fz = (z / n) * f;
      const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
      let best = 9;
      for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const k = (((iz + c + f) % f) * f + ((iy + b + f) % f)) * f + ((ix + a + f) % f);
        const dx = ix + a + pts[k * 3] - fx, dy = iy + b + pts[k * 3 + 1] - fy, dz = iz + c + pts[k * 3 + 2] - fz;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < best) best = d;
      }
      out[o] = 1 - Math.min(1, Math.sqrt(best));
    }
    return out;
  };
  const a = worley(4), b = worley(8), c = worley(16);
  const data = new Uint8Array(n * n * n * 4);
  for (let i = 0; i < n * n * n; i++) {
    data[i * 4] = 255 * (a[i] * 0.625 + b[i] * 0.25 + c[i] * 0.125);
    data[i * 4 + 1] = 255 * (b[i] * 0.65 + c[i] * 0.35);
    data[i * 4 + 2] = 255 * c[i];
    data[i * 4 + 3] = 255;
  }
  const t = new Data3DTexture(data, n, n, n);
  t.format = RGBAFormat; t.type = UnsignedByteType;
  t.wrapS = t.wrapT = t.wrapR = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Tileable 2D value-noise fbm in four channels, mipmapped so ground detail filters itself. */
function noise2D(n = 256) {
  const rng = mulberry32(5);
  const data = new Uint8Array(n * n * 4);
  for (let c = 0; c < 4; c++) {
    const acc = new Float32Array(n * n);
    let amp = 0.5;
    for (let f = c === 3 ? 32 : 4 << c; f <= n; f *= 2) {
      const g = new Float32Array(f * f).map(() => rng());
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const fx = (x / n) * f, fy = (y / n) * f, ix = Math.floor(fx), iy = Math.floor(fy);
        let u = fx - ix, v = fy - iy; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
        const s = (a: number, b: number) => g[((iy + b) % f) * f + ((ix + a) % f)];
        acc[y * n + x] += amp * ((s(0, 0) * (1 - u) + s(1, 0) * u) * (1 - v) + (s(0, 1) * (1 - u) + s(1, 1) * u) * v);
      }
      amp *= 0.5;
    }
    let lo = 9, hi = -9;
    for (const v of acc) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (let i = 0; i < n * n; i++) data[i * 4 + c] = (255 * (acc[i] - lo)) / (hi - lo);
  }
  const t = new DataTexture(data, n, n, RGBAFormat);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

export function buildLuts() {
  computeTransmittance();
  computeMulti();
  return { trans: half(trans, TW, TH), multi: half(multi, MS, MS), noise3: noiseVolume(), noise2: noise2D() };
}
export type Luts = ReturnType<typeof buildLuts>;
