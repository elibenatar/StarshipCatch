import {
  AdditiveBlending, CustomBlending, GLSL3, HalfFloatType, LinearFilter, Matrix3, Matrix4, Mesh, NoBlending, OneFactor, OneMinusSrcAlphaFactor, OrthographicCamera, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial, Vector2, Vector3, Vector4,
  WebGLRenderTarget, type IUniform, type PerspectiveCamera, type Quaternion, type Texture, type WebGLRenderer,
} from 'three';
import { SAFE } from '../safe.glsl.ts';
import { SKY_COMMON } from '../sky.glsl.ts';

/**
 * Everything the Ultra tier does to the picture after the scene is lit: ambient occlusion, temporal
 * anti-aliasing, edge-aware local exposure, selective bloom, heat shimmer, lens response and film curve.
 * No other tier touches this file.
 */
const VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const RAY = /* glsl */ `
uniform vec3 uRight, uUpV, uFwd; uniform vec2 uTan;
vec3 viewRay(vec2 uv) { vec2 p = uv * 2.0 - 1.0; return normalize(uFwd + uRight * p.x * uTan.x + uUpV * p.y * uTan.y); }
`;
const DIST = /* glsl */ `
uniform sampler2D tDepth; uniform vec2 uNF;
// distance along the ray to whatever is there: a mesh, the ground, or nothing
float sceneAt(vec2 uv, vec3 rd, out bool isMesh) {
  float z = textureLod(tDepth, uv, 0.0).r;
  isMesh = z < 1.0;
  if (isMesh) return uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)) / max(dot(rd, uFwd), 0.05);
  // close to the ground a flat plane is more exact than a sphere the size of the planet
  float mu = dot(rd, uUp); if (mu < -1e-3 && uAlt < -mu * 4000.0) return uAlt / -mu;
  float g = groundHit(mu);
  return g > 0.0 ? g : 1e7;
}
`;

/** Horizon-based ambient occlusion in world metres, over meshes and the traced ground alike. */
const AO = /* glsl */ `
${SKY_COMMON}${RAY}${DIST}
in vec2 vUv; out vec4 oCol;
uniform vec2 uPx; uniform float uRad;
// the depth belongs to the middle of its own pixel: rebuild the point along that ray, not along one half a pixel off
vec3 at(vec2 uv) { vec2 sz = vec2(textureSize(tDepth, 0)); uv = (floor(uv * sz) + 0.5) / sz; vec3 rd = viewRay(uv); bool m; return rd * sceneAt(uv, rd, m); }
void main() {
  vec3 P = at(vUv); float d = length(P);
  if (d > 2500.0) { oCol = vec4(1.0, 30000.0, 0.0, 1.0); return; } // half floats end at 65504
  // the nearer neighbour on each axis, so normals stay clean along silhouettes
  vec3 l = at(vUv - vec2(uPx.x, 0.0)) - P, r = at(vUv + vec2(uPx.x, 0.0)) - P, b = at(vUv - vec2(0.0, uPx.y)) - P, t = at(vUv + vec2(0.0, uPx.y)) - P;
  vec3 dx = abs(length(P + l) - d) < abs(length(P + r) - d) ? -l : r, dy = abs(length(P + b) - d) < abs(length(P + t) - d) ? -b : t;
  vec3 N = normalize(cross(dx, dy)), V = -P / d;
  if (dot(N, V) < 0.0) N = -N;
  float px = uRad / (d * uTan.y * 2.0) ;
  px = min(px, 0.16);
  if (px < uPx.y * 1.5) { oCol = vec4(1.0, d, 0.0, 1.0); return; }
  float n0 = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399), n1 = fract(ign(gl_FragCoord.yx + 37.0) + uFrame * 0.7548777);
  float occ = 0.0, open = 0.0;
  for (int s = 0; s < 2; s++) {
    float a = (float(s) + n0) / 2.0 * PI; vec2 dir = vec2(cos(a) * uTan.y / uTan.x, sin(a)) * px;
    vec3 T = normalize(uRight * cos(a) + uUpV * sin(a)); T = normalize(T - V * dot(T, V));
    vec3 ax = cross(T, V), Np = N - ax * dot(N, ax); float nl = length(Np); Np /= max(nl, 1e-4);
    float gam = sign(dot(Np, T)) * acos(clamp(dot(Np, V), -1.0, 1.0));
    float h1 = -1.0, h2 = -1.0;
    for (int i = 0; i < 4; i++) {
      float k = (float(i) + n1) / 4.0; k = max(k * k, uPx.y * 1.1 / px); // at least a pixel out
      vec3 A = at(vUv + dir * k) - P, B = at(vUv - dir * k) - P;
      float la = max(length(A), 1e-3), lb = max(length(B), 1e-3);
      // a point on the surface itself says nothing: ask for a little clearance, more at a distance
      float slack = 0.0015 * d;
      h1 = max(h1, mix(-1.0, dot(A / la, V), clamp(1.6 - la / uRad * 1.6, 0.0, 1.0) * step(slack, dot(A, N))));
      h2 = max(h2, mix(-1.0, dot(B / lb, V), clamp(1.6 - lb / uRad * 1.6, 0.0, 1.0) * step(slack, dot(B, N))));
    }
    float a1 = acos(clamp(h1, -1.0, 1.0)), a2 = -acos(clamp(h2, -1.0, 1.0));
    a1 = gam + min(a1 - gam, PI * 0.5); a2 = gam + max(a2 - gam, -PI * 0.5);
    occ += nl * 0.25 * ((-cos(2.0 * a1 - gam) + cos(gam) + 2.0 * a1 * sin(gam)) + (-cos(2.0 * a2 - gam) + cos(gam) + 2.0 * a2 * sin(gam)));
    open += nl * (cos(gam) + gam * sin(gam)); // the same slice with nothing in the way
  }
  // measured against open sky, so a flat surface is exactly unoccluded whichever way the slices fell
  float ao = clamp(occ / max(open, 1e-3), 0.0, 1.0);
  ao = mix(ao, 1.0, smoothstep(900.0, 2500.0, d));
  oCol = vec4(ao, d, 0.0, 1.0);
}`;
const AO_BLUR = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc; uniform vec2 uPx;
void main() {
  vec4 c = textureLod(tSrc, vUv, 0.0); float s = 0.0, w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 q = textureLod(tSrc, vUv + vec2(x, y) * uPx, 0.0).rg;
    float k = exp(-float(x * x + y * y) * 0.22) * max(0.0, 1.0 - abs(q.g - c.g) / (0.012 * c.g + 0.12));
    s += q.r * k; w += k;
  }
  oCol = vec4(s / max(w, 1e-4), c.g, 0.0, 1.0);
}`;

/** The lit meshes with their occlusion worked in. Pixels without a mesh carry the ground's occlusion instead. */
const AO_APPLY = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc, tAO; uniform vec3 uSunE;
void main() {
  vec4 m = textureLod(tSrc, vUv, 0.0); float ao = textureLod(tAO, vUv, 0.0).r;
  if (m.a < 0.002) { oCol = vec4(ao, ao, ao, 0.0); return; }
  // occlusion belongs to the ambient light: ease it off where the sun is plainly doing the work
  float l = dot(m.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(dot(uSunE, vec3(0.333)), 1e-3);
  oCol = vec4(m.rgb * mix(1.0, ao, mix(0.92, 0.42, smoothstep(0.01, 0.12, l))), m.a);
}`;

/**
 * Temporal anti-aliasing and upscaling. The scene arrives at a reduced, jittered resolution; the history is
 * kept at the screen's own, and each frame's samples are placed where they truly fell. Land and sky are
 * followed in the tower's frame, the vehicles in their own.
 */
const TAA = /* glsl */ `
${SKY_COMMON}${RAY}${DIST}
in vec2 vUv; out vec4 oCol;
uniform sampler2D tCur, tHist; uniform vec2 uIn, uPx, uJit; // input size, output pixel, this frame's shift in screen units
uniform mat4 uPrevVP; uniform vec3 uCamDelta; uniform float uAlpha;
// per vehicle: base relative to the camera now, then, and the rotation from now to then
uniform vec3 uB0[2], uB1[2], uAx[2]; uniform mat3 uRot[2]; uniform float uLen[2];
vec3 ycc(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
vec3 rgb(vec3 c) { float t = c.x - c.z; return vec3(t + c.y, c.x + c.z, t - c.y); }
vec3 comp(vec3 c) { c = safe(c); return c / (1.0 + max(c.r, max(c.g, c.b)) * 0.25); }
vec3 expd(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)) * 0.25, 1e-3); }
vec3 histAt(vec2 uv) {
  // Catmull-Rom in five taps: keeps the picture crisp however long it accumulates
  vec2 sz = 1.0 / uPx, p = uv * sz, c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, t0 = (c - 1.0) * uPx, t3 = (c + 2.0) * uPx, t12 = (c + w2 / w12) * uPx;
  vec4 r = vec4(comp(textureLod(tHist, vec2(t12.x, t0.y), 0.0).rgb), 1.0) * w12.x * w0.y + vec4(comp(textureLod(tHist, vec2(t0.x, t12.y), 0.0).rgb), 1.0) * w0.x * w12.y
         + vec4(comp(textureLod(tHist, t12, 0.0).rgb), 1.0) * w12.x * w12.y + vec4(comp(textureLod(tHist, vec2(t3.x, t12.y), 0.0).rgb), 1.0) * w3.x * w12.y
         + vec4(comp(textureLod(tHist, vec2(t12.x, t3.y), 0.0).rgb), 1.0) * w12.x * w3.y;
  return max(r.rgb / r.a, vec3(0.0));
}
void main() {
  // where this output pixel lies among the input's samples, once their shift is taken out
  vec2 off = uJit * 0.5, pin = (vUv - off) * uIn; ivec2 ic = ivec2(floor(pin)), hiP = ivec2(uIn) - 1;
  // reach of one sample, measured in output pixels: tight, so detail lands where it belongs
  float up = 1.0 / (uPx.y * uIn.y), tight = 2.9 * min(up * up, 4.0);
  vec3 sum = vec3(0.0), m1 = vec3(0.0), m2 = vec3(0.0), mn = vec3(1e9), mx = vec3(-1e9); float ws = 0.0, near = 0.0, fxA = 0.0, bestZ = 2.0; ivec2 bestP = ic;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 q = clamp(ic + ivec2(x, y), ivec2(0), hiP);
    vec4 t = safe(texelFetch(tCur, q, 0)); vec3 s = ycc(comp(max(t.rgb, vec3(0.0))));
    vec2 d = vec2(ic + ivec2(x, y)) + 0.5 - pin; float r2 = dot(d, d), w = exp(-r2 * tight) + 1e-4 * exp(-r2 * 2.0);
    sum += s * w; ws += w; near = max(near, exp(-r2 * tight)); fxA = max(fxA, t.a * step(dot(d, d), 1.0));
    m1 += s; m2 += s * s; mn = min(mn, s); mx = max(mx, s);
    // the closest thing in the neighbourhood decides the motion, so outlines move with their object
    float z = texelFetch(tDepth, q, 0).r; if (z < bestZ) { bestZ = z; bestP = q; }
  }
  vec3 cur = sum / ws; m1 /= 9.0; vec3 sd = sqrt(max(m2 / 9.0 - m1 * m1, vec3(0.0)));
  vec2 bu = (vec2(bestP) + 0.5) / uIn; bool m; float d = sceneAt(bu, viewRay(bu + off), m);
  vec3 rd = viewRay(vUv), P = rd * d, Q = P + uCamDelta;
  bool fx = fxA > 0.03; // exhaust and plasma have no depth: they ride with the vehicle
  for (int i = 0; i < 2; i++) {
    if (uLen[i] <= 0.0) continue;
    vec3 S = P;
    if (!m && fx) { float tc = dot(uB0[i] + uAx[i] * uLen[i] * 0.3, rd); if (tc < 0.0) continue; S = rd * tc; if (length(S - uB0[i]) > uLen[i] * 3.0) continue; }
    else if (!m) continue;
    vec3 o = S - uB0[i]; float h = dot(o, uAx[i]), r = length(o - uAx[i] * h);
    if (!fx && (h < -6.0 || h > uLen[i] + 4.0 || r > 10.5)) continue;
    Q = uRot[i] * o + uB1[i]; break;
  }
  vec4 q = uPrevVP * vec4(Q, 1.0); vec2 h = q.xy / q.w * 0.5 + 0.5;
  if (uAlpha >= 1.0 || q.w <= 0.0 || any(lessThan(h, vec2(0.0))) || any(greaterThan(h, vec2(1.0)))) { oCol = vec4(expd(clamp(rgb(cur), vec3(0.0), vec3(3.99))), 1.0); return; }
  // what holds still on screen may keep detail finer than this frame's samples can show; what moves is held closer to them
  float still = (1.0 - smoothstep(0.02, 0.6, length((h - vUv) / uPx))) * (fx ? 0.0 : 1.0); vec3 slack = (mx - mn) * 0.45 * still; float gm = mix(1.35, 2.6, still);
  vec3 H = ycc(safe(histAt(h))), lo = max(m1 - sd * gm, mn - slack), hi = min(m1 + sd * gm, mx + slack);
  // pull the history to the edge of what is plausible here, along the line to the mean
  vec3 dv = H - m1, un = abs(dv) / max(vec3(1e-5), max(hi - m1, m1 - lo)); float k = max(un.x, max(un.y, un.z)); if (k > 1.0) H = m1 + dv / k;
  // a sample that fell close by counts for more than one interpolated from its neighbours
  float a = max(uAlpha, fx ? 0.13 : 0.0) * (0.10 + 1.5 * near);
  oCol = vec4(expd(clamp(rgb(mix(H, cur, min(a, 1.0))), vec3(0.0), vec3(3.99))), 1.0);
}`;

/** Soft volumes are marched at half size; this lays them over the frame without bleeding across outlines. */
const VOLUME_UP = /* glsl */ `
precision highp float;
${SAFE}
in vec2 vUv; out vec4 oCol;
uniform sampler2D tVol, tDepth; uniform vec2 uPx, uNF;
float dist(vec2 u) { float z = textureLod(tDepth, u, 0.0).r; return z >= 1.0 ? 1e6 : uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)); }
void main() {
  float d = dist(vUv); vec2 q = vUv / uPx - 0.5, b = floor(q), f = q - b; vec4 s = vec4(0.0); float ws = 0.0;
  for (int j = 0; j < 4; j++) {
    vec2 o = vec2(j & 1, j >> 1), u = (b + o + 0.5) * uPx; float w = (mix(1.0 - f.x, f.x, o.x) * mix(1.0 - f.y, f.y, o.y) + 1e-3) / (0.01 + min(abs(dist(u) - d) / d, 1.0));
    s += safe(textureLod(tVol, u, 0.0)) * w; ws += w;
  }
  oCol = s / ws;
}`;

/** Mean and mean square of log luminance in 8 pixel blocks. */
const LUM = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc; uniform vec2 uPx; uniform float uExp;
void main() {
  vec2 s = vec2(0.0);
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec3 c = textureLod(tSrc, vUv + (vec2(x, y) * 2.0 - 3.0) * uPx, 0.0).rgb * uExp;
    float l = clamp(log2(dot(c, vec3(0.2126, 0.7152, 0.0722)) + 2e-3), -9.0, 7.0); s += vec2(l, l * l);
  }
  oCol = vec4(s / 16.0, 0.0, 1.0);
}`;
const BLUR = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc; uniform vec2 uPx;
void main() {
  vec4 s = textureLod(tSrc, vUv, 0.0) * 0.1964;
  s += (textureLod(tSrc, vUv + uPx * 1.411764, 0.0) + textureLod(tSrc, vUv - uPx * 1.411764, 0.0)) * 0.2969;
  s += (textureLod(tSrc, vUv + uPx * 3.294117, 0.0) + textureLod(tSrc, vUv - uPx * 3.294117, 0.0)) * 0.0945;
  s += (textureLod(tSrc, vUv + uPx * 5.176470, 0.0) + textureLod(tSrc, vUv - uPx * 5.176470, 0.0)) * 0.0104;
  oCol = s;
}`;

/** First bloom level: only what is far brighter than white gets in. */
const BRIGHT = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc; uniform vec2 uPx; uniform float uExp;
vec3 s(vec2 o) {
  vec3 c = textureLod(tSrc, vUv + o * uPx, 0.0).rgb * uExp; float l = max(c.r, max(c.g, c.b));
  float k = clamp(l - 1.9, 0.0, 2.4); k = k * k / 9.6; c *= max(k, l - 3.1) / max(l, 1e-4);
  return c / (1.0 + max(c.r, max(c.g, c.b)) * 0.05); // keeps single hot pixels from flickering
}
void main() {
  vec3 a = s(vec2(-1, -1)) + s(vec2(1, -1)) + s(vec2(-1, 1)) + s(vec2(1, 1)), b = s(vec2(-2, 0)) + s(vec2(2, 0)) + s(vec2(0, -2)) + s(vec2(0, 2));
  oCol = vec4(s(vec2(0)) * 0.2 + a * 0.13 + b * 0.07, 1.0);
}`;
const DOWN = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol; uniform sampler2D tSrc; uniform vec2 uPx;
vec3 s(vec2 o) { return textureLod(tSrc, vUv + o * uPx, 0.0).rgb; }
void main() {
  vec3 a = s(vec2(-1, -1)) + s(vec2(1, -1)) + s(vec2(-1, 1)) + s(vec2(1, 1)), b = s(vec2(-2, -2)) + s(vec2(2, -2)) + s(vec2(-2, 2)) + s(vec2(2, 2)), c = s(vec2(0, -2)) + s(vec2(-2, 0)) + s(vec2(2, 0)) + s(vec2(0, 2));
  oCol = vec4(s(vec2(0)) * 0.125 + a * 0.125 + b * 0.03125 + c * 0.0625, 1.0);
}`;
const UP = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol; uniform sampler2D tSrc; uniform vec2 uPx; uniform float uGain;
void main() {
  vec3 c = textureLod(tSrc, vUv, 0.0).rgb * 4.0;
  for (int i = 0; i < 4; i++) { vec2 d = vec2(i < 2 ? -1.0 : 1.0, (i & 1) == 0 ? -1.0 : 1.0); c += textureLod(tSrc, vUv + d * uPx, 0.0).rgb + textureLod(tSrc, vUv + (i < 2 ? vec2(d.x * float(i * 2 - 1) , 0.0) : vec2(0.0, float(i * 2 - 5))) * uPx, 0.0).rgb * 2.0; }
  oCol = vec4(c / 16.0 * uGain, 1.0);
}`;

const FINAL = /* glsl */ `
precision highp float; precision highp sampler3D;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tHdr, tBloom, tLum; uniform sampler3D tNoise3;
uniform vec3 uWB, uSunScr, uSunTint, uShA, uShB; // shimmer: screen ends of the exhaust, z = half width
uniform float uExp, uTime, uAspect, uShK, uGrain, uSpace; uniform vec2 uPx;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 squash(vec3 c) { return c / (1.0 + luma(c)); }
vec3 film(vec3 c) {
  // gentle S about middle grey; a real toe, and a shoulder that rolls hot colours towards white instead of clipping them
  float l = luma(c); c = max(mix(vec3(l), c, mix(1.13, 0.90, uSpace)), vec3(0.0));
  c = 0.18 * pow(c / 0.18, vec3(1.13));
  vec3 a = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  float L = luma(c), tL = (L * (2.51 * L + 0.03)) / (L * (2.43 * L + 0.59) + 0.14);
  vec3 h = c * (tL / max(L, 1e-5));
  c = mix(min(h, vec3(1.0)), a, 0.70);
  c = mix(c, vec3(tL), 0.55 * smoothstep(2.0, 14.0, L));
  return clamp(c, 0.0, 1.0);
}
float n1(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void main() {
  vec2 uv = vUv;
  // hot exhaust bends the light passing through and beside it
  if (uShK > 0.0) {
    vec2 A = uShA.xy, B = uShB.xy, asp = vec2(uAspect, 1.0), ab = (B - A) * asp, ap = (uv - A) * asp;
    float k = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-6), -0.05, 1.0), dist = length(ap - ab * k), wd = mix(uShA.z, uShB.z, k);
    float m = smoothstep(wd * 1.7, wd * 0.35, dist) * smoothstep(1.0, 0.35, k) * smoothstep(-0.05, 0.03, k);
    if (m > 0.001) {
      vec2 st = vec2(dot(ap, normalize(ab)), dot(ap, normalize(vec2(-ab.y, ab.x)))) / max(wd, 1e-3);
      vec3 w = textureLod(tNoise3, vec3(st * vec2(0.20, 0.34) - vec2(uTime * 1.9, 0.0), uTime * 0.21), 0.0).rgb, w2 = textureLod(tNoise3, vec3(st * vec2(0.6, 0.9) - vec2(uTime * 3.4, 0.0), uTime * 0.4), 0.0).rgb;
      uv += ((w.rg - 0.5) + (w2.rg - 0.5) * 0.5) * m * uShK * min(wd, 0.05) * 0.28 / asp;
    }
  }
  vec3 c = textureLod(tHdr, uv, 0.0).rgb * uExp;
  // contrast-adaptive sharpening, done in a compressed space so bright edges do not ring
  vec3 n = squash(textureLod(tHdr, uv + vec2(0.0, uPx.y), 0.0).rgb * uExp), s = squash(textureLod(tHdr, uv - vec2(0.0, uPx.y), 0.0).rgb * uExp), e = squash(textureLod(tHdr, uv + vec2(uPx.x, 0.0), 0.0).rgb * uExp), w = squash(textureLod(tHdr, uv - vec2(uPx.x, 0.0), 0.0).rgb * uExp), q = squash(c);
  vec3 mn = min(q, min(min(n, s), min(e, w))), mx = max(q, max(max(n, s), max(e, w)));
  vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0)) * -0.145;
  q = clamp(((n + s + e + w) * amp + q) / (1.0 + 4.0 * amp), 0.0, 0.9985); c = q / max(1.0 - luma(q), 1e-3);

  // local exposure: squeeze the broad light levels, leave the detail on top of them alone
  vec2 lm = textureLod(tLum, uv, 0.0).rg; float l = log2(luma(c) + 2e-3), var = max(lm.y - lm.x * lm.x, 0.0), ga = var / (var + 1.1);
  float base = lm.x + ga * (l - lm.x), mid = -2.3, dl = base - mid;
  c *= exp2(dl < 0.0 ? -dl * mix(0.11, 0.13, uSpace) * smoothstep(-8.5, -5.5, base) : -dl * 0.20);

  // bloom from engines, glints and plasma only; a breath of colour fringing where it is strongest
  vec2 off = (uv - 0.5) * 0.0045;
  vec3 b = vec3(textureLod(tBloom, uv + off, 0.0).r, textureLod(tBloom, uv, 0.0).g, textureLod(tBloom, uv - off, 0.0).b);
  c += b * 0.16;
  if (uSunScr.z > 0.0) {
    vec2 d = (uv - uSunScr.xy) * vec2(uAspect, 1.0); float r = length(d), a = atan(d.y, d.x);
    vec3 v = uSunTint * uSunScr.z * uExp * (0.0045 / (r * r * 16.0 + 0.012) + 0.012 * exp(-r * 4.0));
    // an iris leaves uneven spikes
    float sp = pow(abs(cos(a * 4.0 + 0.35)), 90.0) + 0.45 * pow(abs(cos(a * 4.0 + 1.13)), 160.0);
    v += uSunTint * uSunScr.z * uExp * sp * 0.055 * exp(-r * 9.0) * (0.75 + 0.25 * sin(a * 23.0));
    for (int i = 0; i < 5; i++) {
      float k = -0.28 - float(i) * 0.33, sz = 0.018 + 0.017 * float((i * 3) % 5);
      // red, green and blue come to focus at slightly different sizes
      vec3 x = vec3(length((uv - 0.5 - (uSunScr.xy - 0.5) * k) * vec2(uAspect, 1.0)), length((uv - 0.5 - (uSunScr.xy - 0.5) * (k + 0.012)) * vec2(uAspect, 1.0)), length((uv - 0.5 - (uSunScr.xy - 0.5) * (k + 0.024)) * vec2(uAspect, 1.0))) / sz;
      v += uSunScr.z * uExp * 0.010 * smoothstep(vec3(1.0), vec3(0.86), x) * (0.35 + 0.65 * x * x);
    }
    c += v;
  }
  vec2 cv = uv - 0.5; c *= 1.0 - dot(cv, cv) * 0.42;
  c = film(c * uWB * 0.66);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  // triangular dither hides banding in the sky; a trace of grain ties it together
  float g1 = n1(gl_FragCoord.xy + fract(uTime) * 311.0), g2 = n1(gl_FragCoord.xy + 71.0 + fract(uTime * 1.3) * 173.0);
  c += (g1 + g2 - 1.0) * (1.0 / 255.0 + uGrain * sqrt(max(luma(c), 0.0)) * (1.0 - luma(c)));
  oCol = vec4(c, 1.0);
}`;

/** A vehicle the anti-aliasing should follow. */
export interface Mover { base: Vector3; q: Quaternion; length: number }

const halton = (i: number, b: number) => { let f = 1, r = 0; for (; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); } return r; };

export class UltraPost {
  /** Set by the view each frame: vehicles in scene coordinates, and the exhaust for heat shimmer. */
  readonly movers: Mover[] = [];
  readonly shimmer = { from: new Vector3(), to: new Vector3(), r0: 1, r1: 1, k: 0 };
  readonly jitter = new Vector2();
  space = 0;

  private readonly mats: Record<'ao' | 'aoBlur' | 'aoApply' | 'volume' | 'taa' | 'lum' | 'blur' | 'bright' | 'down' | 'up' | 'final', ShaderMaterial>;
  private readonly quad: Mesh; private readonly scene = new Scene(); private readonly ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private ao: WebGLRenderTarget[] = []; private shaded: WebGLRenderTarget | null = null;
  /** Half-size target for the soft volumes. */
  vol: WebGLRenderTarget | null = null; private hist: WebGLRenderTarget[] = []; private lum: WebGLRenderTarget[] = []; private bloom: WebGLRenderTarget[] = [];
  private w = 0; private h = 0; private ow = 0; private oh = 0;
  private n = 0; private since = 0;
  private readonly was: { base: Vector3; q: Quaternion }[] = [];
  private readonly prevVP = new Matrix4(); private readonly prevCam = new Vector3(); private readonly prevOrigin = new Vector3();

  constructor(private readonly r: WebGLRenderer, u: Record<string, IUniform>, uNF: IUniform) {
    const mk = (fragmentShader: string, own: Record<string, IUniform>) => new ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms: own, glslVersion: GLSL3, depthTest: false, depthWrite: false, blending: NoBlending });
    const v = () => ({ value: null }), px = () => ({ value: new Vector2() });
    this.mats = {
      ao: mk(AO, { ...u, tDepth: v(), uNF, uPx: px(), uRad: { value: 4.5 } }),
      aoApply: mk(AO_APPLY, { tSrc: v(), tAO: v(), uSunE: { value: new Vector3() } }),
      volume: mk(VOLUME_UP, { tVol: v(), tDepth: v(), uPx: px(), uNF }),
      aoBlur: mk(AO_BLUR, { tSrc: v(), uPx: px() }),
      taa: mk(TAA, { ...u, tDepth: v(), uNF, tCur: v(), tHist: v(), uIn: px(), uPx: px(), uJit: { value: this.jitter }, uFwd: { value: new Vector3() }, uPrevVP: { value: new Matrix4() }, uCamDelta: { value: new Vector3() }, uAlpha: { value: 1 }, uB0: { value: [new Vector3(), new Vector3()] }, uB1: { value: [new Vector3(), new Vector3()] }, uAx: { value: [new Vector3(), new Vector3()] }, uRot: { value: [new Matrix3(), new Matrix3()] }, uLen: { value: [0, 0] } }),
      lum: mk(LUM, { tSrc: v(), uPx: px(), uExp: { value: 1 } }),
      blur: mk(BLUR, { tSrc: v(), uPx: px() }),
      bright: mk(BRIGHT, { tSrc: v(), uPx: px(), uExp: { value: 1 } }),
      down: mk(DOWN, { tSrc: v(), uPx: px() }),
      up: mk(UP, { tSrc: v(), uPx: px(), uGain: { value: 1 } }),
      final: mk(FINAL, { tHdr: v(), tBloom: v(), tLum: v(), tNoise3: u.tNoise3, uWB: { value: new Vector3(1, 1, 1) }, uSunScr: { value: new Vector3() }, uSunTint: { value: new Vector3() }, uShA: { value: new Vector3() }, uShB: { value: new Vector3() }, uShK: { value: 0 }, uExp: { value: 1 }, uTime: u.uTime, uAspect: { value: 1 }, uGrain: { value: 0.012 }, uSpace: { value: 0 }, uPx: px() }),
    };
    this.mats.up.blending = AdditiveBlending;
    Object.assign(this.mats.volume, { blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, transparent: true });
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.mats.final); this.quad.frustumCulled = false; this.scene.add(this.quad);
  }

  /** w, h: what the scene is drawn at. ow, oh: what reaches the screen. */
  resize(w: number, h: number, ow: number, oh: number) {
    const o = { type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false } as const;
    const rt = (a: number, b: number) => new WebGLRenderTarget(Math.max(2, Math.round(a)), Math.max(2, Math.round(b)), o), drop = (l: (WebGLRenderTarget | null)[]) => l.forEach((t) => t?.dispose());
    if (w !== this.w || h !== this.h) {
      drop([...this.ao, this.shaded, this.vol]); this.w = w; this.h = h;
      this.ao = [rt(w / 2, h / 2), rt(w / 2, h / 2)]; this.shaded = rt(w, h); this.vol = rt(w / 2, h / 2);
    }
    // the history belongs to the screen, so a change of internal resolution goes unnoticed
    if (ow === this.ow && oh === this.oh) return;
    drop([...this.hist, ...this.lum, ...this.bloom]); this.ow = ow; this.oh = oh;
    this.hist = [rt(ow, oh), rt(ow, oh)]; this.lum = [rt(ow / 8, oh / 8), rt(ow / 8, oh / 8)];
    this.bloom = []; for (let i = 1; i < 8 && Math.min(ow, oh) >> i > 4; i++) this.bloom.push(rt(ow / 2 ** i, oh / 2 ** i));
    this.cut();
  }
  dispose() {
    for (const t of [...this.ao, this.shaded, this.vol, ...this.hist, ...this.lum, ...this.bloom]) t?.dispose();
    this.ao = []; this.shaded = this.vol = null; this.hist = []; this.lum = []; this.bloom = []; this.w = this.h = this.ow = this.oh = 0;
  }
  cut() { this.since = 0; }

  private pass(m: ShaderMaterial, rt: WebGLRenderTarget | null) { this.quad.material = m; this.r.setRenderTarget(rt); this.r.render(this.scene, this.ortho); }

  /** Offset the frame by part of a pixel; returns it in clip units. */
  nextJitter(): Vector2 {
    this.n++;
    // enough distinct offsets that every screen pixel is hit squarely, even when drawing at half size
    const i = (this.n % 32) + 1;
    return this.jitter.set(((halton(i, 2) - 0.5) * 2) / this.w, ((halton(i, 3) - 0.5) * 2) / this.h);
  }

  /** Returns the mesh layer with occlusion applied. */
  occlusion(mesh: Texture, depth: Texture, sun: Vector3): Texture {
    const u = this.mats.ao.uniforms, [a, b] = this.ao;
    u.tDepth.value = depth; u.uPx.value.set(1 / a.width, 1 / a.height); this.pass(this.mats.ao, a);
    const s = this.mats.aoBlur.uniforms; s.tSrc.value = a.texture; s.uPx.value.set(1 / a.width, 1 / a.height); this.pass(this.mats.aoBlur, b);
    const p = this.mats.aoApply.uniforms; p.tSrc.value = mesh; p.tAO.value = b.texture; p.uSunE.value.copy(sun); this.pass(this.mats.aoApply, this.shaded);
    return this.shaded!.texture;
  }

  /** Blend the half-size volumes into the frame. */
  layVolumes(to: WebGLRenderTarget, depth: Texture) {
    const u = this.mats.volume.uniforms, v = this.vol!; u.tVol.value = v.texture; u.tDepth.value = depth; u.uPx.value.set(1 / v.width, 1 / v.height); this.pass(this.mats.volume, to);
  }

  /** From the finished linear frame to the screen. */
  finish(hdr: WebGLRenderTarget, depth: Texture, camera: PerspectiveCamera, cam: Vector3, origin: Vector3, exposure: number, wb: Vector3, sunScr: Vector3, sunTint: Vector3) {
    const { mats: m } = this, t = m.taa.uniforms, [prev, now] = this.n & 1 ? [this.hist[0], this.hist[1]] : [this.hist[1], this.hist[0]];
    const rot = camera.matrixWorldInverse.clone().setPosition(0, 0, 0), vp = new Matrix4().multiplyMatrices(camera.projectionMatrix, rot);
    t.tCur.value = hdr.texture; t.tHist.value = prev.texture; t.tDepth.value = depth; t.uIn.value.set(this.w, this.h); t.uPx.value.set(1 / this.ow, 1 / this.oh);
    // the true view direction: the shared one still carries this frame's jitter, and using it here would smear the history
    const e = camera.matrixWorld.elements; t.uFwd.value.set(-e[8], -e[9], -e[10]);
    t.uPrevVP.value.copy(this.prevVP); t.uCamDelta.value.copy(cam).sub(this.prevCam);
    for (let i = 0; i < 2; i++) {
      const v = this.movers[i], o = this.was[i];
      t.uLen.value[i] = v && o ? v.length : 0;
      if (!v || !o) continue;
      // scene coordinates are relative to a moving origin; the shader wants them relative to the camera
      t.uB0.value[i].copy(v.base).add(origin).sub(cam); t.uB1.value[i].copy(o.base).add(this.prevOrigin).sub(this.prevCam);
      t.uAx.value[i].set(0, 1, 0).applyQuaternion(v.q);
      t.uRot.value[i].setFromMatrix4(new Matrix4().makeRotationFromQuaternion(o.q.clone().multiply(v.q.clone().invert())));
    }
    this.since++;
    t.uAlpha.value = this.since <= 1 ? 1 : Math.max(1 / this.since, 0.085);
    this.pass(m.taa, now);
    this.prevVP.copy(vp); this.prevCam.copy(cam); this.prevOrigin.copy(origin);
    this.was.length = 0; for (const v of this.movers) this.was.push({ base: v.base.clone(), q: v.q.clone() });

    const lu = m.lum.uniforms; lu.tSrc.value = now.texture; lu.uPx.value.set(1 / this.ow, 1 / this.oh); lu.uExp.value = exposure; this.pass(m.lum, this.lum[0]);
    const bl = m.blur.uniforms;
    for (const k of [1, 2.4]) {
      bl.tSrc.value = this.lum[0].texture; bl.uPx.value.set(k / this.lum[0].width, 0); this.pass(m.blur, this.lum[1]);
      bl.tSrc.value = this.lum[1].texture; bl.uPx.value.set(0, k / this.lum[0].height); this.pass(m.blur, this.lum[0]);
    }

    const b = this.bloom, br = m.bright.uniforms, d = m.down.uniforms, up = m.up.uniforms;
    br.tSrc.value = now.texture; br.uPx.value.set(1 / this.ow, 1 / this.oh); br.uExp.value = exposure; this.pass(m.bright, b[0]);
    for (let i = 1; i < b.length; i++) { d.tSrc.value = b[i - 1].texture; d.uPx.value.set(1 / b[i - 1].width, 1 / b[i - 1].height); this.pass(m.down, b[i]); }
    for (let i = b.length - 1; i > 0; i--) { up.tSrc.value = b[i].texture; up.uPx.value.set(1 / b[i].width, 1 / b[i].height); up.uGain.value = 0.52; this.pass(m.up, b[i - 1]); }

    const f = m.final.uniforms;
    f.tHdr.value = now.texture; f.tBloom.value = b[0].texture; f.tLum.value = this.lum[0].texture; f.uExp.value = exposure; f.uWB.value.copy(wb); f.uAspect.value = camera.aspect; f.uSpace.value = this.space;
    f.uSunScr.value.copy(sunScr); f.uSunTint.value.copy(sunTint); f.uPx.value.set(1 / this.ow, 1 / this.oh);
    this.project(camera, f);
    this.pass(m.final, null);
  }

  private readonly p = new Vector4();
  private project(c: PerspectiveCamera, f: Record<string, IUniform>) {
    const s = this.shimmer; f.uShK.value = 0;
    if (s.k <= 0.01) return;
    for (const [at, r, out] of [[s.from, s.r0, f.uShA.value], [s.to, s.r1, f.uShB.value]] as [Vector3, number, Vector3][]) {
      this.p.set(at.x, at.y, at.z, 1).applyMatrix4(c.matrixWorldInverse); const z = -this.p.z;
      if (z < 2) return;
      this.p.applyMatrix4(c.projectionMatrix);
      out.set((this.p.x / this.p.w) * 0.5 + 0.5, (this.p.y / this.p.w) * 0.5 + 0.5, (r / z / Math.tan((c.fov * Math.PI) / 360)) * 0.5);
    }
    f.uShK.value = s.k;
  }
}
