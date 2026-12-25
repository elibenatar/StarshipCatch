import {
  AdditiveBlending, CubeCamera, CustomBlending, DataTexture, DepthTexture, FloatType, GLSL3, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, NearestFilter, NoBlending, OneFactor, OneMinusSrcAlphaFactor,
  NoToneMapping, OrthographicCamera, PerspectiveCamera, PlaneGeometry, PMREMGenerator, RepeatWrapping, RGBAFormat, Scene, ShaderMaterial, SphereGeometry, BackSide,
  Texture, Vector2, Vector3, Vector4, WebGLCubeRenderTarget, WebGLRenderer, WebGLRenderTarget, Matrix4, LinearSRGBColorSpace, PCFShadowMap,
  ZeroFactor, type IUniform,
} from 'three';
import { buildLuts, transmittance, type Luts } from './luts.ts';
import { GROUND, SKY_COMMON, SKY_MAIN } from './sky.glsl.ts';
import { SAFE } from './safe.glsl.ts';
import { STEAM_GLSL, STEAM_MIN, STEAM_SIZE } from './steam.ts';
import { UltraPost } from './ultra/post.ts';
import { GpuClock, Pace } from './ultra/pace.ts';
import { altitude, clamp, upAt } from '../sim/world.ts';

/**
 * The menu calls these Low Quality, High Quality and Ultra. The names stay as saved in players' browsers;
 * Ultra is 'max' because 'ultra' was an older, lighter level that some browsers still remember.
 */
export type Quality = 'high' | 'extreme' | 'max';
export const QUALITY: Record<Quality, { scale: number; msaa: number; air: number; cloud: number; cloudScale: number; shadow: number; plume: number; particles: number }> = {
  high: { scale: 1, msaa: 4, air: 18, cloud: 40, cloudScale: 0.5, shadow: 4096, plume: 44, particles: 2600 },
  extreme: { scale: 1.25, msaa: 4, air: 32, cloud: 96, cloudScale: 0.6, shadow: 6144, plume: 90, particles: 4000 },
  // drawn at four fifths of the screen's size, more or less as the card allows, and rebuilt at full size over several frames
  max: { scale: 0.8, msaa: 4, air: 24, cloud: 60, cloudScale: 0.75, shadow: 6144, plume: 64, particles: 4000 },
};

const TRI_VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const RAY = /* glsl */ `
uniform vec3 uRight, uUpV, uFwd;
uniform vec2 uTan;
vec3 viewRay(vec2 uv) { vec2 p = uv * 2.0 - 1.0; return normalize(uFwd + uRight * p.x * uTan.x + uUpV * p.y * uTan.y); }
`;

const CLOUD_FRAG = /* glsl */ `
${SKY_COMMON}${RAY}
in vec2 vUv;
layout(location = 0) out vec4 oCol;
layout(location = 1) out vec4 oDist;
uniform int uSteps;
vec3 marchLight(vec3 p, float h) {
  float od = 0.0, st = 70.0, t = 0.0;
  for (int i = 0; i < 4; i++) {
    t += st; vec3 q = p + uSun * t;
    od += cloudDensity(q, h + dot(uSun, gU) * t, 1.5 + float(i)) * st; st *= 2.0;
  }
  vec3 e = vec3(exp(-od) * 0.72 + exp(-od * 0.22) * 0.24 + exp(-od * 0.05) * 0.04);
  return e;
}
void bank(vec3 rd, float muUp) {
#ifdef EXTREME
  if (uBank <= 0.0) return;
  vec3 c = vec3(-560.0 + uCloudDrift.x * 0.5, 450.0, -430.0 + uCloudDrift.y * 0.5), S = vec3(1350.0, 480.0, 1050.0);
  vec3 o = (uCam - c) / S, d = rd / S;
  float A = dot(d, d), B = dot(o, d), C = dot(o, o) - 1.0, D = B * B - A * C;
  if (D <= 0.0) return;
  float t0 = max((-B - sqrt(D)) / A, 0.0), t1 = (-B + sqrt(D)) / A, g = groundHit(muUp);
  if (g > 0.0) t1 = min(t1, g);
  if (t1 <= t0) return;
  const int N = 34; float dt = (t1 - t0) / float(N), t = t0 + dt * fract(ign(gl_FragCoord.xy + 17.0) + uFrame * 0.61803399);
  float T = 1.0, wd = 0.0, ws = 0.0; vec3 L = vec3(0.0);
  float mu = dot(uUp, uSun), ph = mix(hg(dot(rd, uSun), 0.6), hg(dot(rd, uSun), -0.15), 0.5) + 0.03;
  vec3 sun = uSunE * transTo(500.0, mu), amb = uSunE * (multiAt(500.0, mu) * 4.6 + transTo(500.0, mu) * vec3(0.02, 0.034, 0.058)) / PI;
  for (int i = 0; i < N; i++, t += dt) {
    vec3 p = uCam + rd * t; float h = p.y, b = bankDensity(p, h);
    if (b < 1e-6) continue;
    float od = 0.0; for (int j = 1; j < 5; j++) od += bankDensity(p + uSun * float(j * j) * 34.0, h + uSun.y * float(j * j) * 34.0) * float(2 * j - 1) * 34.0;
    vec3 S1 = sun * (exp(-od) * 0.7 + exp(-od * 0.25) * 0.3) * ph * 4.6 + amb * 0.95;
    float at = exp(-b * dt); L += T * S1 * mix(vec3(0.88, 0.82, 0.70), vec3(0.93, 0.94, 0.89), smoothstep(0.0, 1.4, od)) * 0.74 * (1.0 - at);
    float w = T * (1.0 - at); wd += t * w; ws += w; T *= at;
  }
  if (ws <= 0.0) return;
  // the bank sits below the cloud deck: in front of it from the ground, behind from above
  float dist = wd / ws, a = 1.0 - T;
  if (oCol.a < 0.001 || dist < oDist.x * 1000.0) oCol = vec4(L + oCol.rgb * T, 1.0 - (1.0 - oCol.a) * T); else oCol = vec4(oCol.rgb + L * (1.0 - oCol.a), 1.0 - (1.0 - oCol.a) * T);
  oDist.x = oDist.x < 20.0 ? mix(oDist.x, dist / 1000.0, a) : dist / 1000.0;
#endif
}
void deck(vec3 rd, float muUp);
void main() {
  vec3 rd = viewRay(vUv);
  float muUp = dot(rd, uUp);
  oCol = vec4(0.0); oDist = vec4(20.0, 0.0, 0.0, 1.0);
  deck(rd, muUp);
  bank(rd, muUp);
}
void deck(vec3 rd, float muUp) {
  vec2 a = shell(muUp, C_BOT), b = shell(muUp, C_TOP);
  float g = groundHit(muUp);
  float t0, t1;
  if (uAlt < C_BOT) { t0 = a.y; t1 = b.y; if (g > 0.0) return; }
  else if (uAlt > C_TOP) { if (b.y < 0.0) return; t0 = max(b.x, 0.0); t1 = a.y > 0.0 ? a.x : b.y; if (b.x < 0.0) return; }
  else { t0 = 0.0; t1 = muUp < 0.0 && a.x > 0.0 ? a.x : b.y; t1 = min(t1, 30000.0); }
  float far = uAlt > 30000.0 ? (uGlobe > 0.5 ? 1900000.0 : 900000.0) : 160000.0;
  if (t0 > far || t1 <= t0) return;
  anchor(uCam + rd * t0);
  t1 = min(t1, t0 + 26000.0);
  int N = uSteps;
  float span = t1 - t0, dt = span / float(N);
  float jit = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
  float lod = clamp(log2(max(t0, 1.0) / 14000.0) + log2(max(dt / 60.0, 1.0)) * 0.35, 0.0, 5.0);
#ifdef ULTRA
  lod = max(lod - 1.4, 0.0); // accumulation over frames pays for the finer levels
#endif
  float c = dot(rd, uSun);
  float ph = mix(hg(c, 0.72), hg(c, -0.18), 0.42) + 0.028;
  float T = 1.0, wd = 0.0, ws = 0.0; vec3 L = vec3(0.0);
  float mus = dot(normalize(uCam + rd * t0 + vec3(0.0, R_E, 0.0)), uSun);
  vec3 sun = uSunE * transTo(1800.0, mus);
  vec3 amb = uSunE * (multiAt(1800.0, mus) * 4.2 + transTo(1800.0, mus) * vec3(0.02, 0.035, 0.06)) / PI * 0.9;
#ifdef ULTRA
  // from high up the camera is balanced for raw sunlight on white cloud, not for its warmth through the air
  sun = mix(sun, vec3(dot(sun, vec3(0.30, 0.55, 0.15))), 0.72 * smoothstep(9000.0, 40000.0, uAlt) * smoothstep(0.05, 0.35, mus));
#endif
  float t = t0 + dt * jit;
  for (int i = 0; i < N; i++) {
    vec3 p = uCam + rd * t;
    float h = heightAt(muUp, t);
    float d = cloudDensity(p, h, lod);
    if (d > 0.00002) {
      vec3 lt = marchLight(p, h);
      float y = clamp((h - C_BOT) / (C_TOP - C_BOT), 0.0, 1.0);
#ifdef ULTRA
      // brighter crowns, bluer hollows: more relief than the lighter tiers
      vec3 S = sun * lt * ph * 5.4 * (1.0 - exp(-d * 260.0) * 0.55) + amb * vec3(0.92, 1.0, 1.12) * (0.24 + 0.80 * y);
#else
      vec3 S = sun * lt * ph * 4.4 * (1.0 - exp(-d * 260.0) * 0.55) + amb * (0.45 + 0.85 * y);
#endif
      vec3 fl = uFirePos - p; S += uFireCol * 0.08 / (dot(fl, fl) + 4000.0);
      float at = exp(-d * dt * 1.15);
      L += T * S * (1.0 - at); 
      float w = T * (1.0 - at); wd += t * w; ws += w;
      T *= at;
      if (T < 0.012) { T = 0.0; break; }
    }
    t += dt;
  }
  float fade = 1.0 - smoothstep(far * 0.55, far, t0);
  oCol = vec4(L, 1.0 - T) * fade;
  if (ws > 0.0) oDist.x = wd / ws / 1000.0;
}`;

const STEAM_FRAG = /* glsl */ `
${SKY_COMMON}${STEAM_GLSL}${RAY}
in vec2 vUv;
layout(location = 0) out vec4 oCol;
layout(location = 1) out vec4 oDist;
uniform sampler2D tDepth; uniform vec2 uNF;
void main() {
  oCol = vec4(0.0); oDist = vec4(20.0, 20.0, 0.0, 1.0);
  vec3 rd = viewRay(vUv);
  float z = textureLod(tDepth, vUv, 0.0).r;
  float scene = z >= 1.0 ? 1e6 : uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)) / max(dot(rd, uFwd), 0.05);
  float g = groundHit(dot(rd, uUp)); if (g > 0.0) scene = min(scene, g);
  oDist.g = min(scene, 20000.0) / 1000.0;
  vec3 i = 1.0 / rd, a = (uSMin - uCam) * i, b = (uSMin + uSSize - uCam) * i, lo = min(a, b), hi = max(a, b);
  float t0 = max(max(lo.x, lo.y), max(lo.z, 0.0)), t1 = min(min(hi.x, min(hi.y, hi.z)), scene);
  if (t1 <= t0) return;
  float jit = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
  float t = t0 + 5.0 * jit, T = 1.0, wd = 0.0, ws = 0.0; vec3 L = vec3(0.0);
  float mu = max(uSun.y, 0.0), c = dot(rd, uSun);
  float ph = mix(hg(c, 0.55), 0.0796, 0.55);
  vec3 sun = uSunE * transTo(60.0, uSun.y), sky = uSunE * (multiAt(60.0, uSun.y) * 5.4 + transTo(60.0, uSun.y) * vec3(0.022, 0.040, 0.075)) / PI;
  vec3 bounce = (sun * mu * 0.22 + sky) * vec3(0.30, 0.27, 0.22);
#ifdef ULTRA
  const float inner = 0.0; vec3 pad = vec3(1.0, 0.86, 0.66) * uNight * 0.020;
#else
  const float inner = 0.011; vec3 pad = vec3(1.0, 0.86, 0.66) * uNight * 0.035;
#endif
  for (int k = 0; k < 170; k++) {
    if (t > t1 || T < 0.015) break;
    vec3 p = uCam + rd * t;
    float bs = steamBase(p);
    float far = max(1.0, t * 0.0021);
    if (bs < 0.02) { t += 6.0 * far; continue; }
    float d = steamDens(p, far < 2.6 ? 1.0 : 0.0), dt = 2.1 * far;
    if (d > 0.0005) {
      // near shadowing from the detailed field gives the cauliflower its relief, the grid gives the bulk
      float od = steamDens(p + uSun * 2.5, 1.0) * 5.0 + steamDens(p + uSun * 7.5, 0.0) * 8.0 + steamDens(p + uSun * 16.0, 0.0) * 12.0;
      for (int j = 0; j < 5; j++) od += steamBase(p + uSun * (22.0 + float(j) * 17.0)) * 17.0 * 0.065;
      float lit = exp(-od * 1.0) * 0.66 + exp(-od * 0.22) * 0.25 + exp(-od * 0.05) * 0.09;
      float above = steamBase(p + vec3(0.0, 16.0, 0.0)) * 0.6 + steamBase(p + vec3(0.0, 40.0, 0.0)) * 0.4;
      vec3 S = sun * lit * (ph * 4.3) + sky * mix(0.88, 0.26, above) + bounce * 0.7 * exp(-max(p.y, 0.0) / 60.0) + pad;
      vec3 fl = uFirePos - p; S += uFireCol * vec3(1.0, 0.72, 0.62) * mix(0.05, inner, uNight) / (dot(fl, fl) + 260.0) * exp(-length(fl) * mix(0.0, 0.016, uNight));
#ifdef ULTRA
      // the engines burn inside the cloud: let it shade itself from their side as well
      if (uFireCol.r > 1.0) {
        vec3 src = vec3(uFirePos.x, max(uFirePos.y - 22.0, 14.0), uFirePos.z), to = src - p; float fd = length(to), fo = 0.0; to /= fd;
        fo = steamDens(p + to * 3.0, 0.0) * 6.0 + steamDens(p + to * 9.0, 0.0) * 9.0 + (steamBase(p + to * min(20.0, fd * 0.5)) + steamBase(p + to * min(38.0, fd * 0.8))) * 1.1;
        S += uFireCol * vec3(0.92, 0.78, 0.86) * mix(0.035, 0.30, uNight) * (exp(-fo) * 0.8 + exp(-fo * 0.2) * 0.2) / (fd * fd + 260.0);
      }
#endif
      float at = exp(-d * dt * 1.25), w = T * (1.0 - at);
      L += w * S * 0.97; wd += t * w; ws += w; T *= at;
    }
    t += dt;
  }
  oCol = vec4(L, 1.0 - T);
  if (ws > 0.0) oDist.r = wd / ws / 1000.0;
}`;

const CLOUD_RESOLVE = /* glsl */ `
precision highp float;
${SAFE}${RAY}
in vec2 vUv;
layout(location = 0) out vec4 oCol;
layout(location = 1) out vec4 oDist;
uniform sampler2D tRaw, tRawD, tHist, tHistD;
uniform mat4 uPrevVP;
uniform vec3 uCamDelta;
uniform float uBlend;
uniform vec2 uPx;
void main() {
  vec4 c = safe(textureLod(tRaw, vUv, 0.0)); float d = textureLod(tRawD, vUv, 0.0).r;
  vec4 mn = c, mx = c, mean = vec4(0.0); float dw = 0.0, ds = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vUv + vec2(x, y) * uPx; vec4 s = safe(textureLod(tRaw, o, 0.0));
    mn = min(mn, s); mx = max(mx, s); mean += s / 9.0;
    float a = s.a + 1e-4; ds += textureLod(tRawD, o, 0.0).r * a; dw += a;
  }
  d = ds / dw;
  vec3 rd = viewRay(vUv);
  vec4 q = uPrevVP * vec4(rd * d * 1000.0 + uCamDelta, 1.0);
  vec2 h = q.xy / q.w * 0.5 + 0.5;
  float ok = q.w > 0.0 && all(greaterThan(h, vec2(0.0))) && all(lessThan(h, vec2(1.0))) ? uBlend : 0.0;
  vec4 e = (mx - mn) * 0.35;
  vec4 hist = clamp(safe(textureLod(tHist, h, 0.0)), mn - e, mx + e);
  oCol = mix(mix(c, mean, 0.5), hist, ok);
  oDist = vec4(d, textureLod(tRawD, vUv, 0.0).g, 0.0, 1.0);
}`;

const COMPOSITE = /* glsl */ `
${SKY_COMMON}${STEAM_GLSL}${GROUND}${SKY_MAIN}${RAY}
in vec2 vUv;
out vec4 oCol;
uniform sampler2D tMesh, tDepth, tCloud, tCloudD;
uniform vec2 uNF;
uniform int uSteps;
#ifdef ULTRA
uniform float uMip;
#endif
void main() {
  vec3 rd = viewRay(vUv);
  float muUp = dot(rd, uUp);
  vec4 mesh = safe(textureLod(tMesh, vUv, 0.0));
  float jit = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
  vec4 cloud = textureLod(tCloud, vUv, 0.0); float tc = textureLod(tCloudD, vUv, 0.0).r * 1000.0;
  float tg = groundHit(muUp);
#ifdef ULTRA
  starPx = 2.0 * uTan.y / float(textureSize(tMesh, 0).y);
  if (tg > 0.0 && uAlt < -muUp * 4000.0) tg = uAlt / -muUp; // flat is more exact than round this close
#endif
  vec2 g = mapXZ(uCam + rd * max(tg, 0.0));
  vec2 gx = dFdx(g), gy = dFdy(g);
  anchor(uCam + rd * max(tg, 0.0));
#ifdef ULTRA
  groundMip = uMip; gx *= uMip; gy *= uMip; // resolve for the screen, not for the smaller size this is drawn at
#endif
  vec3 col = vec3(0.0);
  if (mesh.a < 0.998) {
    vec3 T = vec3(1.0);
    vec3 L = marchAir(rd, muUp, tg > 0.0 ? tg : 1e9, uSteps, jit, cloud, tc, T);
    vec3 bg = tg > 0.0 ? (cloud.a < 0.985 ? shadeGround(rd, tg, g, gx, gy, false) : vec3(0.0)) : stars(rd) + sunDisc(rd);
#ifdef EXTREME
    // ice cloud, seen from below against the sky or from above against the ground
    vec2 ci = shell(muUp, 9000.0); float tci = uAlt < 9000.0 ? (tg > 0.0 ? -1.0 : ci.y) : ci.x;
    if (tci > 0.0 && tci < 400000.0) {
      float ca = cirrus(flatXZ(uCam + rd * tci)) * (1.0 - smoothstep(150000.0, 400000.0, tci)) * (uAlt < 9000.0 ? 1.0 : 0.55);
      float cm = dot(uUp, uSun); vec3 cl = uSunE * (transTo(9000.0, cm) * (hg(dot(rd, uSun), 0.7) * 1.4 + 0.10) + multiAt(9000.0, cm) * 1.6);
      bg = mix(bg, cl, ca);
    }
#endif
#ifdef ULTRA
    // occlusion of the bare ground arrives in the mesh texture's empty pixels: this shader already uses all 16 texture units
    if (tg > 0.0 && tg < 2500.0 && mesh.a < 0.002) bg *= mix(1.0, mesh.r, 0.75);
#endif
    col = L + T * bg;
  }
  if (mesh.a > 0.002) {
    float z = textureLod(tDepth, vUv, 0.0).r;
    float vz = uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x));
    float tm = vz / max(dot(rd, uFwd), 0.05);
    vec3 T = vec3(1.0), L = vec3(0.0);
    if (tm > 60.0 && z < 1.0) L = marchAir(rd, muUp, tm, 6, 0.5, tc < tm ? cloud : vec4(0.0), tc, T);
#ifdef EXTREME
    // flying through cloud: the vehicle itself fades into the murk
    if (uAlt > C_BOT - 200.0 && uAlt < C_TOP + 200.0) {
      float cd = 0.0; for (int i = 0; i < 3; i++) { float tt = tm * (float(i) + 0.5) / 3.0; cd += cloudDensity(uCam + rd * tt, heightAt(muUp, tt), 0.0) / 3.0; }
      float ft = exp(-cd * tm * 0.55); vec3 fc = cloud.a > 0.05 ? cloud.rgb / cloud.a : uSunE * 0.06; T *= ft; L = L * ft + fc * (1.0 - ft);
    }
#endif
    col = col * (1.0 - mesh.a) + mesh.rgb * T + L * mesh.a;
  }
#ifdef ULTRA
  oCol = vec4(min(safe(col), vec3(6000.0)), 0.0); // alpha gathers the exhaust's coverage from here
#else
  oCol = vec4(min(safe(col), vec3(6000.0)), 1.0);
#endif
}`;

/** Lays the reduced-size steam over the finished frame, respecting the edges of whatever it passes behind. */
const STEAM_OVER = /* glsl */ `
${SKY_COMMON}${RAY}
in vec2 vUv; out vec4 oCol;
uniform sampler2D tDepth, tSt, tStD; uniform vec2 uNF, uStPx;
void main() {
  vec3 rd = viewRay(vUv);
  float z = textureLod(tDepth, vUv, 0.0).r, sd = z >= 1.0 ? 1e6 : uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)) / max(dot(rd, uFwd), 0.05);
  float tg = groundHit(dot(rd, uUp)); if (tg > 0.0) sd = min(sd, tg);
  sd = min(sd, 20000.0) / 1000.0;
  vec2 q = vUv / uStPx - 0.5, b = floor(q), f = q - b; vec4 st = vec4(0.0); float sw = 0.0;
  for (int j = 0; j < 4; j++) {
    vec2 o = vec2(j & 1, j >> 1), u = (b + o + 0.5) * uStPx;
    float w = mix(1.0 - f.x, f.x, o.x) * mix(1.0 - f.y, f.y, o.y) / (0.004 + abs(textureLod(tStD, u, 0.0).g - sd) / max(sd, 0.02));
    st += textureLod(tSt, u, 0.0) * w; sw += w;
  }
  oCol = st / max(sw, 1e-5);
}`;

const ENV_FRAG = /* glsl */ `
${SKY_COMMON}${STEAM_GLSL}${GROUND}${SKY_MAIN}
in vec3 vDir;
out vec4 oCol;
void main() {
  vec3 rd = normalize(vDir);
  float muUp = dot(rd, uUp);
  float tg = groundHit(muUp);
  vec2 g = mapXZ(uCam + rd * max(tg, 0.0)); anchor(uCam + rd * max(tg, 0.0));
  vec3 T = vec3(1.0);
  vec3 L = marchAir(rd, muUp, tg > 0.0 ? tg : 1e9, 10, 0.5, vec4(0.0), 0.0, T);
  float s = max(tg, 1.0) * 0.03;
  if (tg > 0.0) L += T * shadeGround(rd, tg, g, vec2(s, 0.0), vec2(0.0, s), true);
  float cov = tg > 0.0 ? 0.0 : uCover * 0.35 * smoothstep(0.02, 0.3, muUp) * step(uAlt, C_BOT);
  L = mix(L, uSunE * (multiAt(1500.0, dot(uUp, uSun)) * 2.0 + 0.05 * max(uSun.y, 0.0)), cov);
  oCol = vec4(min(safe(L), vec3(60.0)), 1.0);
}`;

const DOWN = /* glsl */ `
precision highp float;
${SAFE}
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc; uniform vec2 uPx; uniform float uFirst;
vec3 s(vec2 o) { vec3 c = textureLod(tSrc, vUv + o * uPx, 0.0).rgb; if (uFirst > 0.5) c = safe(c), c /= 1.0 + max(c.r, max(c.g, c.b)) * 0.012; return c; }
void main() {
  vec3 a = s(vec2(-1, -1)) + s(vec2(1, -1)) + s(vec2(-1, 1)) + s(vec2(1, 1));
  vec3 b = s(vec2(-2, -2)) + s(vec2(2, -2)) + s(vec2(-2, 2)) + s(vec2(2, 2));
  vec3 c = s(vec2(0, -2)) + s(vec2(-2, 0)) + s(vec2(2, 0)) + s(vec2(0, 2));
  oCol = vec4(s(vec2(0)) * 0.125 + a * 0.125 + b * 0.03125 + c * 0.0625, 1.0);
}`;
const UP = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc; uniform vec2 uPx; uniform float uGain;
void main() {
  vec3 c = textureLod(tSrc, vUv, 0.0).rgb * 4.0;
  for (int i = 0; i < 4; i++) {
    vec2 d = vec2(i < 2 ? -1.0 : 1.0, (i & 1) == 0 ? -1.0 : 1.0);
    c += textureLod(tSrc, vUv + d * uPx, 0.0).rgb + textureLod(tSrc, vUv + vec2(d.x * float(i & 1), d.y * float(1 - (i & 1))) * uPx, 0.0).rgb * 2.0;
  }
  oCol = vec4(c / 16.0 * uGain, 1.0);
}`;

const FINAL = /* glsl */ `
precision highp float;
${SAFE}
in vec2 vUv; out vec4 oCol;
uniform sampler2D tHdr, tBloom;
uniform vec3 uWB;
uniform float uExposure, uTime, uAspect, uGlare, uGrain, uHeat;
uniform vec3 uSunScr; // xy screen, z visible amount
uniform vec3 uSunTint;
vec3 agxCurve(vec3 x) {
  vec3 x2 = x * x, x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
vec3 agx(vec3 c) {
  const mat3 A = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 B = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  c = A * max(c, vec3(1e-10));
  c = clamp((log2(c) + 12.47393) / 16.5, 0.0, 1.0);
  c = agxCurve(c);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = pow(max(c, vec3(0.0)), vec3(1.32));
  c = mix(vec3(l), c, 1.3);
  return clamp(B * c, 0.0, 1.0);
}
vec3 punch(vec3 c) {
  // contrast about middle grey, then a film shoulder that keeps strong blues blue
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, 1.24), vec3(0.0));
  c = 0.18 * pow(c / 0.18, vec3(1.15));
  vec3 a = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  float L = dot(c, vec3(0.2126, 0.7152, 0.0722)), tL = (L * (2.51 * L + 0.03)) / (L * (2.43 * L + 0.59) + 0.14);
  vec3 h = c * (tL / max(L, 1e-5));
  c = clamp(mix(min(h, vec3(1.0)), a, 0.72), 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float n1(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 uv = vUv;
  vec3 c = safe(textureLod(tHdr, uv, 0.0).rgb);
  c = mix(c, textureLod(tBloom, uv, 0.0).rgb, 0.055);
  // lens response to the sun: soft veil and a few faint ghosts
  if (uSunScr.z > 0.0) {
    vec2 d = (uv - uSunScr.xy) * vec2(uAspect, 1.0);
    float r = length(d);
    vec3 v = uSunTint * uSunScr.z * uGlare * (0.012 / (r * r * 14.0 + 0.05) + 0.05 * exp(-r * 3.0));
    float a = atan(d.y, d.x);
    v += uSunTint * uSunScr.z * uGlare * 0.03 * pow(0.5 + 0.5 * cos(a * 6.0 + 0.4), 24.0) * exp(-r * 7.0);
    for (int i = 0; i < 4; i++) {
      float k = -0.35 - float(i) * 0.38;
      vec2 q = (uv - 0.5 - (uSunScr.xy - 0.5) * k) * vec2(uAspect, 1.0);
      float s = 0.03 + 0.028 * float(i);
      v += vec3(0.7, 0.9 - 0.12 * float(i), 0.55 + 0.15 * float(i)) * uSunScr.z * uGlare * 0.011 * smoothstep(s, s * 0.82, length(q));
    }
    c += v;
  }
  c *= uExposure;
  vec2 e = uv - 0.5;
  c *= 1.0 - dot(e, e) * 0.55;
#ifdef EXTREME
  c = punch(c * uWB * 0.62);
#else
  c = agx(c);
#endif
  c += (n1(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5) * uGrain;
  oCol = vec4(c, 1.0);
}`;

export class Pipeline {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  /** Additive and smoke effects, drawn after the atmosphere composite with manual depth tests. */
  readonly fx = new Scene();
  readonly camera = new PerspectiveCamera(45, 1, 1, 200000);
  readonly luts: Luts;
  /** Uniforms shared by every sky-aware shader. */
  readonly u: Record<string, IUniform>;
  readonly fxu: Record<string, IUniform>;
  quality: Quality;
  q: (typeof QUALITY)[Quality];
  exposure = 0.4;
  /** Channel gains for Extreme, so sunlit white reads as white on a clear afternoon. */
  readonly whiteBalance = new Vector3(1, 1, 1);
  dynScale = 1;
  readonly sun = new Vector3(0, 1, 0);
  sunIntensity = 21;

  private w = 0; private h = 0;
  private mesh!: WebGLRenderTarget; private hdr!: WebGLRenderTarget;
  private raw!: WebGLRenderTarget; private hist: WebGLRenderTarget[] = [];
  private sraw: WebGLRenderTarget | null = null; private shist: WebGLRenderTarget[] = [];
  private readonly envMat: ShaderMaterial;
  private base = './';
  private bloom: WebGLRenderTarget[] = [];
  private readonly mats: Record<'cloud' | 'steam' | 'over' | 'resolve' | 'comp' | 'down' | 'up' | 'final', ShaderMaterial>;
  private readonly quad: Mesh;
  private readonly quadScene = new Scene();
  private readonly ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly cube: WebGLCubeRenderTarget;
  private readonly cubeCam: CubeCamera;
  private readonly envScene = new Scene();
  private readonly pmrem: PMREMGenerator;
  private envRT: WebGLRenderTarget | null = null;
  private envAt = -1e9;
  private readonly prevCam = new Vector3();
  private readonly prevVP = new Matrix4();
  private frame = 0;
  private reset = true;
  /** The view itself jumped, as against the buffers being replaced. */
  private jumped = true;

  constructor(canvas: HTMLCanvasElement, quality: Quality) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false, depth: false });
    const r = this.renderer;
    r.toneMapping = NoToneMapping;
    r.outputColorSpace = LinearSRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;
    r.autoClear = false;
    r.setPixelRatio(1);
    this.quality = quality; this.q = QUALITY[quality];
    this.luts = buildLuts();
    const v = () => new Vector3();
    const blank = new Texture();
    this.u = {
      tTrans: { value: this.luts.trans }, tMulti: { value: this.luts.multi }, tNoise: { value: this.luts.noise2 }, tNoise3: { value: this.luts.noise3 },
      uSun: { value: this.sun }, uSunE: { value: v() }, uCam: { value: v() }, uUp: { value: new Vector3(0, 1, 0) }, uAlt: { value: 100 },
      uTime: { value: 0 }, uNight: { value: 0 }, uCover: { value: 0.5 }, uCloudDrift: { value: new Vector2() },
      uFirePos: { value: v() }, uFireCol: { value: v() }, uFrame: { value: 0 }, uPad: { value: 0 }, uHaze: { value: 1 }, uBank: { value: 0 },
      tSteam: { value: null }, uSMin: { value: STEAM_MIN }, uSSize: { value: STEAM_SIZE }, uSteamOn: { value: 0 }, tXA: { value: blank },
      tL0: { value: blank }, tL1: { value: blank }, tL2: { value: blank }, tM0: { value: blank }, tM12: { value: blank }, tGlobe: { value: blank }, uGlobe: { value: 0 }, uPole: { value: v() }, uLon0: { value: v() }, uLon90: { value: v() },
      uRight: { value: v() }, uUpV: { value: v() }, uFwd: { value: v() }, uTan: { value: new Vector2(1, 1) },
    };
    this.fxu = {
      tDepth: { value: null }, uRes: { value: new Vector2() }, uNF: { value: new Vector2() }, uTime: this.u.uTime, uFrame: this.u.uFrame,
      tNoise3: this.u.tNoise3, tNoise: this.u.tNoise, uFwdV: this.u.uFwd, tSt: { value: null }, tStD: { value: null }, uSteamOn: this.u.uSteamOn,
    };
    const mk = (fragmentShader: string, uniforms: Record<string, IUniform>) => new ShaderMaterial({
      vertexShader: TRI_VERT, fragmentShader, uniforms, glslVersion: GLSL3, depthTest: false, depthWrite: false, blending: NoBlending,
    });
    this.mats = {
      cloud: mk(CLOUD_FRAG, { ...this.u, uSteps: { value: 40 } }),
      steam: mk(STEAM_FRAG, { ...this.u, tDepth: { value: null }, uNF: this.fxu.uNF }),
      over: mk(STEAM_OVER, { ...this.u, tDepth: { value: null }, tSt: { value: null }, tStD: { value: null }, uStPx: { value: new Vector2() }, uNF: this.fxu.uNF }),
      resolve: mk(CLOUD_RESOLVE, { ...this.u, tRaw: { value: null }, tRawD: { value: null }, tHist: { value: null }, tHistD: { value: null }, uPrevVP: { value: new Matrix4() }, uCamDelta: { value: v() }, uBlend: { value: 0.9 }, uPx: { value: new Vector2() } }),
      comp: mk(COMPOSITE, { ...this.u, tMesh: { value: null }, tDepth: { value: null }, tCloud: { value: null }, tCloudD: { value: null }, uNF: this.fxu.uNF, uSteps: { value: 18 }, uMip: this.mip }),
      down: mk(DOWN, { tSrc: { value: null }, uPx: { value: new Vector2() }, uFirst: { value: 0 } }),
      up: mk(UP, { tSrc: { value: null }, uPx: { value: new Vector2() }, uGain: { value: 1 } }),
      final: mk(FINAL, { tHdr: { value: null }, tBloom: { value: null }, uExposure: { value: 0.4 }, uTime: this.u.uTime, uAspect: { value: 1 }, uGlare: { value: 1 }, uGrain: { value: 0.018 }, uHeat: { value: 0 }, uWB: { value: this.whiteBalance }, uSunScr: { value: v() }, uSunTint: { value: v() } }),
    };
    this.mats.up.blending = AdditiveBlending;
    Object.assign(this.mats.over, { blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, transparent: true });
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.mats.final);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    this.cube = new WebGLCubeRenderTarget(128, { type: HalfFloatType, format: RGBAFormat, generateMipmaps: true, minFilter: LinearMipmapLinearFilter });
    this.cubeCam = new CubeCamera(0.1, 10, this.cube);
    this.envMat = new ShaderMaterial({
      vertexShader: 'out vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: ENV_FRAG, uniforms: { ...this.u }, glslVersion: GLSL3, side: BackSide, depthWrite: false,
    });
    this.envScene.add(new Mesh(new SphereGeometry(5, 24, 12), this.envMat));
    this.setDefines();
    this.pmrem = new PMREMGenerator(r);
    this.scene.matrixWorldAutoUpdate = true;
  }

  /** The heavier landscape and effects, shared by the top two levels. */
  get extreme() { return this.quality !== 'high'; }
  /** The top level, with its own post chain. */
  get ultra() { return this.quality === 'max'; }
  post: UltraPost | null = null;
  /** Ultra's own resolution control. */
  readonly pace = new Pace();
  private clock: GpuClock | null = null;
  /** Sizes for the performance readout: drawn, and shown. */
  get sizes() { const c = this.renderer.domElement; return { w: this.w, h: this.h, cw: c.width, ch: c.height }; }
  /** Texture detail wanted per drawn pixel, below 1 because several frames share the work. */
  readonly mip = { value: 0.8 };
  private setDefines() {
    for (const m of [this.mats.cloud, this.mats.comp, this.mats.final, this.mats.steam, this.envMat]) {
      for (const [k, on] of [['EXTREME', this.extreme], ['ULTRA', this.ultra]] as const) {
        if (on === k in m.defines) continue;
        if (on) m.defines[k] = 1; else delete m.defines[k];
        m.needsUpdate = true;
      }
    }
    // Ultra keeps the exhaust's coverage in the frame's alpha, so the steam must leave it alone
    Object.assign(this.mats.over, { blendSrcAlpha: this.ultra ? ZeroFactor : null, blendDstAlpha: this.ultra ? OneFactor : null });
    if (this.ultra) { this.post ??= new UltraPost(this.renderer, this.u, this.fxu.uNF); }
    else if (this.post) { this.post.dispose(); }
  }

  private readonly tiles: Record<string, Texture> = {};
  private async tile(n: string) {
    if (this.tiles[n]) return;
    const r = await fetch(`${this.base}terrain/${n}.jpg`);
    if (!r.ok) throw new Error(`Terrain ${n}: ${r.status}`);
    // decoded off the main thread, first row north, matching the shader's z-south coordinate
    const t = new Texture(await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) as unknown as HTMLImageElement);
    t.flipY = false; t.needsUpdate = true;
    t.anisotropy = 16; t.generateMipmaps = true; t.minFilter = LinearMipmapLinearFilter;
    this.renderer.initTexture(t);
    this.tiles[n] = t;
  }
  /** Two masks need two channels each, so they share one texture: shaders only get sixteen. */
  private async maskPair(step: () => void) {
    const [far, near] = await Promise.all(['l2_mask', 'l1_mask'].map(async (n) => {
      const r = await fetch(`${this.base}terrain/${n}.jpg`); if (!r.ok) throw new Error(`Terrain ${n}: ${r.status}`);
      const b = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }), c = new OffscreenCanvas(b.width, b.height), x = c.getContext('2d', { willReadFrequently: true })!; x.drawImage(b, 0, 0); step(); return x.getImageData(0, 0, b.width, b.height);
    }));
    const d = new Uint8Array(far.data.length); for (let i = 0; i < d.length; i += 4) { d[i] = far.data[i]; d[i + 1] = far.data[i + 1]; d[i + 2] = near.data[i]; d[i + 3] = near.data[i + 1]; }
    const t = new DataTexture(d, far.width, far.height); t.minFilter = LinearMipmapLinearFilter; t.magFilter = LinearFilter; t.generateMipmaps = true; t.anisotropy = 16; t.needsUpdate = true;
    this.renderer.initTexture(t); this.u.tM12.value = t;
  }

  private globeAt = '';
  /** The rest of the Earth, fetched only for flights that leave. Sharper on Ultra. */
  async loadGlobe() {
    const size = this.ultra ? 'full' : 'half'; if (this.globeAt === size || this.globeAt === 'full') return;
    try {
      const r = await fetch(`${this.base}terrain/globe.jpg`); if (!r.ok) throw new Error(`Globe: ${r.status}`);
      const o = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' } as const, big = size === 'full' && this.renderer.capabilities.maxTextureSize >= 8192;
      const t = new Texture(await createImageBitmap(await r.blob(), big ? o : { ...o, resizeWidth: 4096, resizeHeight: 2048, resizeQuality: 'high' }) as unknown as HTMLImageElement);
      t.flipY = false; t.wrapS = RepeatWrapping; t.anisotropy = 16; t.generateMipmaps = true; t.minFilter = LinearMipmapLinearFilter; t.needsUpdate = true; this.renderer.initTexture(t);
      const old = this.u.tGlobe.value as Texture; this.u.tGlobe.value = t; if (this.globeAt) old.dispose(); this.globeAt = size;
    } catch (e) { console.error(e); }
  }
  /** Show the whole Earth, once it has arrived. */
  setGlobe(on: boolean) { this.u.uGlobe.value = on && this.globeAt ? 1 : 0; }

  /** Extreme uses a winter pass near the pad, with wetness and vegetation maps, fetched only when chosen. */
  private bindTiles() {
    const t = this.tiles, x = this.extreme && t.x0 && t.x0_mask && t.x0_aux, u = this.u;
    for (const [k, n] of [['tL0', x ? 'x0' : 'l0'], ['tM0', x ? 'x0_mask' : 'l0_mask'], ['tL1', 'l1'], ['tL2', 'l2'], ['tXA', 'x0_aux']]) if (t[n]) u[k].value = t[n];
  }
  private async loadExtra() {
    try { await Promise.all(['x0', 'x0_mask', 'x0_aux'].map((n) => this.tile(n))); this.bindTiles(); } catch (e) { console.error(e); }
  }

  async loadTerrain(base: string, onProgress: (f: number) => void) {
    this.base = base;
    const names = ['l0', 'l1', 'l2', 'l0_mask'], all = names.length + 2;
    let done = 0; const step = () => onProgress(++done / all);
    await Promise.all([...names.map(async (n) => { await this.tile(n); step(); }), this.maskPair(step)]);
    this.bindTiles();
    if (this.extreme) await this.loadExtra();
  }

  setQuality(q: Quality) {
    this.pace.reset();
    this.quality = q; this.q = QUALITY[q];
    this.setDefines();
    this.bindTiles();
    if (this.extreme) void this.loadExtra();
    this.w = 0; this.envAt = -1e9; this.resize();
  }

  resize() {
    const c = this.renderer.domElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(2, Math.round(c.clientWidth * dpr)), ch = Math.max(2, Math.round(c.clientHeight * dpr));
    const s = this.q.scale * this.dynScale;
    // cap at roughly 4K so a high-density display does not quadruple the work
    const cap = Math.min(1, Math.sqrt((3840 * 2160) / (cw * ch * s * s)));
    const w = Math.max(2, Math.round(cw * s * cap)), h = Math.max(2, Math.round(ch * s * cap));
    if (c.width !== cw || c.height !== ch) this.renderer.setSize(cw, ch, false);
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    for (const t of [this.mesh, this.hdr, this.raw, ...this.hist, this.sraw, ...this.shist, ...this.bloom]) { t?.depthTexture?.dispose(); t?.dispose(); }
    const o = { type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false } as const;
    const depth = new DepthTexture(w, h, FloatType);
    depth.minFilter = depth.magFilter = NearestFilter;
    this.mesh = new WebGLRenderTarget(w, h, { ...o, depthBuffer: true, samples: this.q.msaa, depthTexture: depth });
    this.hdr = new WebGLRenderTarget(w, h, o);
    const kw = Math.max(2, Math.round(w * this.q.cloudScale)), kh = Math.max(2, Math.round(h * this.q.cloudScale));
    this.raw = new WebGLRenderTarget(kw, kh, { ...o, count: 2 });
    this.hist = [0, 1].map(() => new WebGLRenderTarget(kw, kh, { ...o, count: 2 }));
    const aux = this.extreme ? [0, 1, 2].map(() => new WebGLRenderTarget(kw, kh, { ...o, count: 2 })) : [];
    this.sraw = aux[0] ?? null; this.shist = aux.slice(1);
    this.bloom = [];
    let bw = w, bh = h;
    for (let i = 0; i < 7 && bw > 8 && bh > 8 && !this.ultra; i++) { bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1); this.bloom.push(new WebGLRenderTarget(bw, bh, o)); }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.ultra) { const k = Math.min(1, Math.sqrt((3840 * 2160) / (cw * ch))); const oh = Math.round(ch * k); this.post!.resize(w, h, Math.round(cw * k), oh); this.mip.value = 0.8 * Math.min(1, h / oh); }
    this.fxu.tDepth.value = depth;
    this.fxu.uRes.value.set(w, h);
    this.reset = true;
  }

  private pass(m: ShaderMaterial, rt: WebGLRenderTarget | null) {
    this.quad.material = m;
    this.renderer.setRenderTarget(rt);
    this.renderer.render(this.quadScene, this.ortho);
  }

  /** Sun colour where the vehicle is, for the scene's directional light. */
  sunAt(p: Vector3, out: Vector3) {
    const up = upAt(p);
    return transmittance(altitude(p), up.dot(this.sun), out).multiplyScalar(this.sunIntensity);
  }
  cutHistory() { this.reset = this.jumped = true; }

  /** cam: camera position in the tower frame. The scene itself is drawn relative to `origin`. */
  render(cam: Vector3, origin: Vector3, time: number) {
    this.clock ??= new GpuClock(this.renderer.getContext() as WebGL2RenderingContext);
    this.clock.begin(); this.draw(cam, origin, time); this.clock.end();
  }
  /** GPU time of a recent frame, when known. */
  get gpuMs() { return this.clock?.last ?? null; }

  private draw(cam: Vector3, origin: Vector3, time: number) {
    this.resize();
    const { renderer: r, camera, u } = this;
    camera.position.copy(cam).sub(origin);
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    u.uRight.value.set(e[0], e[1], e[2]); u.uUpV.value.set(e[4], e[5], e[6]); u.uFwd.value.set(-e[8], -e[9], -e[10]);
    const ty = Math.tan((camera.fov * Math.PI) / 360);
    u.uTan.value.set(ty * camera.aspect, ty);
    const post = this.ultra ? this.post! : null, pe = camera.projectionMatrix.elements, p8 = pe[8], p9 = pe[9];
    if (post) {
      // every pass sees the same sub-pixel shift: rasterised ones through the projection, traced ones through the rays
      if (this.jumped) post.cut();
      const j = post.nextJitter();
      pe[8] = p8 + j.x; pe[9] = p9 + j.y; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      u.uFwd.value.addScaledVector(u.uRight.value, j.x * u.uTan.value.x).addScaledVector(u.uUpV.value, j.y * u.uTan.value.y);
    }
    u.uCam.value.copy(cam);
    upAt(cam, u.uUp.value);
    u.uAlt.value = Math.max(altitude(cam), 1.5);
    u.uTime.value = time;
    u.uFrame.value = this.frame % 64;
    const mu = u.uUp.value.dot(this.sun);
    u.uSunE.value.set(1, 0.975, 0.94).multiplyScalar(this.sunIntensity);
    this.fxu.uNF.value.set(camera.near, camera.far);

    // reflections: refresh about once a second, or at once after a cut
    if (time - this.envAt > 0.8 || this.reset || time < this.envAt) {
      this.envAt = time;
      this.cubeCam.update(r, this.envScene);
      const rt = this.pmrem.fromCubemap(this.cube.texture, this.envRT as never);
      this.envRT = rt;
      this.scene.environment = rt.texture;
    }

    r.setRenderTarget(this.mesh);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(this.scene, camera);
    const shaded = post ? post.occlusion(this.mesh.texture, this.mesh.depthTexture!, u.uSunE.value) : this.mesh.texture;

    // clouds: noisy half-resolution march, then temporal resolve
    this.mats.cloud.uniforms.uSteps.value = this.q.cloud;
    this.pass(this.mats.cloud, this.raw);
    const ru = this.mats.resolve.uniforms;
    ru.uPrevVP.value.copy(this.prevVP);
    ru.uCamDelta.value.copy(cam).sub(this.prevCam);
    ru.uPx.value.set(1 / this.raw.width, 1 / this.raw.height);
    const resolve = (raw: WebGLRenderTarget, hist: WebGLRenderTarget[], blend: number) => {
      const [prev, now] = this.frame & 1 ? [hist[0], hist[1]] : [hist[1], hist[0]];
      ru.tRaw.value = raw.textures[0]; ru.tRawD.value = raw.textures[1];
      ru.tHist.value = prev.textures[0]; ru.tHistD.value = prev.textures[1];
      ru.uBlend.value = this.reset ? 0 : blend;
      this.pass(this.mats.resolve, now);
      return now;
    };
    const cur = resolve(this.raw, this.hist, 0.9);
    const steamy = this.extreme && this.sraw && u.uSteamOn.value > 0.5;
    if (steamy) {
      this.mats.steam.uniforms.tDepth.value = this.mesh.depthTexture;
      this.pass(this.mats.steam, this.sraw);
      const st = resolve(this.sraw!, this.shist, 0.82);
      const c = this.mats.over.uniforms;
      c.tDepth.value = this.mesh.depthTexture;
      c.tSt.value = this.fxu.tSt.value = st.textures[0]; c.tStD.value = this.fxu.tStD.value = st.textures[1];
      c.uStPx.value.set(1 / st.width, 1 / st.height);
    }

    const cu = this.mats.comp.uniforms;
    cu.tMesh.value = shaded; cu.tDepth.value = this.mesh.depthTexture;
    cu.tCloud.value = cur.textures[0]; cu.tCloudD.value = cur.textures[1];
    cu.uSteps.value = this.q.air;
    this.pass(this.mats.comp, this.hdr);
    if (steamy) this.pass(this.mats.over, this.hdr);

    if (post) {
      // the broad soft volumes sit on layer 1: marched at half size, then blended in under the rest
      const half = this.fx.children.some((c) => c.visible && c.layers.isEnabled(1)), v = post.vol!;
      if (half) {
        this.fxu.uRes.value.set(v.width, v.height); camera.layers.set(1);
        r.setRenderTarget(v); r.setClearColor(0x000000, 0); r.clear(true, false, false); r.render(this.fx, camera);
        this.fxu.uRes.value.set(this.w, this.h); camera.layers.set(0);
        post.layVolumes(this.hdr, this.mesh.depthTexture!);
      }
    }
    r.setRenderTarget(this.hdr);
    r.render(this.fx, camera);

    if (post) {
      pe[8] = p8; pe[9] = p9; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      const g = this.mats.final.uniforms;
      this.sunGlare(g, mu);
      post.finish(this.hdr, this.mesh.depthTexture!, camera, cam, origin, this.exposure, this.whiteBalance, g.uSunScr.value, g.uSunTint.value);
      this.keep(camera, cam);
      return;
    }

    // bloom
    const d = this.mats.down.uniforms, b = this.bloom;
    let src = this.hdr;
    b.forEach((t, i) => {
      d.tSrc.value = src.texture; d.uPx.value.set(1 / src.width, 1 / src.height); d.uFirst.value = i === 0 ? 1 : 0;
      this.pass(this.mats.down, t); src = t;
    });
    const up = this.mats.up.uniforms;
    for (let i = b.length - 1; i > 0; i--) {
      up.tSrc.value = b[i].texture; up.uPx.value.set(1 / b[i].width, 1 / b[i].height); up.uGain.value = 0.62;
      this.pass(this.mats.up, b[i - 1]);
    }

    const fu = this.mats.final.uniforms;
    fu.tHdr.value = this.hdr.texture; fu.tBloom.value = b[0].texture;
    fu.uExposure.value = this.exposure; fu.uAspect.value = camera.aspect;
    this.sunGlare(fu, mu);
    this.pass(this.mats.final, null);
    this.keep(camera, cam);
  }

  /** Remember this view for the next frame's reprojection. */
  private keep(camera: PerspectiveCamera, cam: Vector3) {
    const rot = camera.matrixWorldInverse.clone().setPosition(0, 0, 0);
    this.prevVP.multiplyMatrices(camera.projectionMatrix, rot);
    this.prevCam.copy(cam);
    this.reset = this.jumped = false;
    this.frame++;
  }

  /** Set by the game each frame: 0 when a mesh hides the sun. */
  sunVisible = 1;
  private readonly scr = new Vector4();
  private sunGlare(fu: Record<string, IUniform>, mu: number) {
    const c = this.camera;
    this.scr.set(this.sun.x, this.sun.y, this.sun.z, 0).applyMatrix4(c.matrixWorldInverse);
    const front = this.scr.z < 0;
    this.scr.w = 1; this.scr.applyMatrix4(c.projectionMatrix);
    const x = (this.scr.x / this.scr.w) * 0.5 + 0.5, y = (this.scr.y / this.scr.w) * 0.5 + 0.5;
    const edge = front ? clamp(1.25 - Math.max(Math.abs(x - 0.5), Math.abs(y - 0.5)) * 1.7, 0, 1) : 0;
    const T = transmittance(this.u.uAlt.value, mu, fu.uSunTint.value);
    T.multiplyScalar(this.sunIntensity * 0.7);
    fu.uSunScr.value.set(x, y, edge * this.sunVisible);
  }
}
