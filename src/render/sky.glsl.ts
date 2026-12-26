import { ATM } from './luts.ts';
import { SAFE } from './safe.glsl.ts';
const f = (x: number) => { const s = x.toExponential(6); return s.includes('.') ? s : s.replace('e', '.0e'); };
const v3 = (a: number[]) => `vec3(${a.map(f).join(',')})`;

/** Sky, sea, land and clouds: everything that is not a mesh is ray traced from these functions. */
export const SKY_COMMON = /* glsl */ `
precision highp float;
precision highp sampler3D;
${SAFE}
#define PI 3.14159265
#define R_E ${f(ATM.R)}
#define H_TOP ${f(ATM.top)}
const vec3 RAY = ${v3(ATM.ray)};
const vec3 OZO = ${v3(ATM.ozone)};
const float MIE_S = ${f(ATM.mieS)};
const float MIE_E = ${f(ATM.mieS + ATM.mieA)};

uniform sampler2D tTrans, tMulti, tNoise;
uniform sampler3D tNoise3;
uniform vec3 uSun;          // unit vector to the sun
uniform vec3 uSunE;         // sunlight above the atmosphere
uniform vec3 uCam;          // camera, tower frame, m
uniform vec3 uUp;           // local vertical at the camera
uniform float uAlt;         // camera altitude, m
uniform float uTime;
uniform float uNight;       // 0 day .. 1 night
uniform float uCover;       // cloud amount
uniform vec2 uCloudDrift;
uniform vec3 uFirePos;      // engine glow, tower frame
uniform vec3 uFireCol;
uniform float uFrame;
uniform float uHaze;        // extra low-level haze, 1 = clean marine air
uniform float uBank;        // old launch smoke hanging over the site
uniform float uGlobe;       // 1 when the whole Earth is on show rather than just the country round the pad
uniform vec3 uPole, uLon0, uLon90; // the Earth's axes: north, and longitudes 0 and 90 east on the equator

vec3 transTo(float h, float mu) {
  return textureLod(tTrans, vec2(sign(mu) * sqrt(abs(mu)) * 0.5 + 0.5, sqrt(clamp(h / H_TOP, 0.0, 1.0))) * vec2(255.0/256.0, 63.0/64.0) + vec2(0.5/256.0, 0.5/64.0), 0.0).rgb;
}
vec3 multiAt(float h, float mu) {
  return textureLod(tMulti, vec2(mu * 0.5 + 0.5, sqrt(clamp(h / (H_TOP * 0.6), 0.0, 1.0))) * (31.0/32.0) + 0.5/32.0, 0.0).rgb;
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float hash21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float hash31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }

// Height and local vertical a distance t along a ray, without subtracting two Earth radii.
float heightAt(float muUp, float t) {
  float r = R_E + uAlt;
  float q = uAlt * (2.0 * R_E + uAlt) + t * t + 2.0 * r * muUp * t;
  return q / (R_E + sqrt(max(R_E * R_E + q, 0.0)));
}
// Distance to the sphere at height H; x = near, y = far; negative means none.
vec2 shell(float muUp, float H) {
  float b = (R_E + uAlt) * muUp;
  float c = (uAlt - H) * (2.0 * R_E + uAlt + H);
  float d = b * b - c;
  if (d < 0.0) return vec2(-1.0);
  float s = sqrt(d);
  float qv = b < 0.0 ? -b + s : -b - s;
  float t0 = c / (abs(qv) < 1e-3 ? 1e-3 : qv), t1 = qv;
  return vec2(min(t0, t1), max(t0, t1));
}
float groundHit(float muUp) {
  if (muUp >= 0.0) return -1.0;
  vec2 s = shell(muUp, 0.0);
  return s.y < 0.0 ? -1.0 : max(s.x, 0.0);
}
// Surface distance east and south of the tower.
vec2 surfaceXZ(vec3 p) {
  float x2 = dot(p.xz, p.xz) / (R_E * R_E);
  return p.xz * (1.0 + x2 * (1.0 / 6.0 + x2 * 0.075));
}
// Clouds and ground detail are laid out on a flat map. Near the pad it is metres east and south of the tower; far away it
// becomes a strip map along the pad's latitude. Round any one spot the map is a plain linear one, set up here.
vec3 gP0 = vec3(0.0), gE = vec3(1.0, 0.0, 0.0), gU = vec3(0.0, 1.0, 0.0), gS = vec3(0.0, 0.0, 1.0); vec2 gC0 = vec2(0.0); float gSeam = 1.0;
#define PAD_LAT 0.45373847
#define PAD_LON -1.69571128
#define STRIP 0.89881000
vec2 flatXZ(vec3 p) { vec3 d = p - gP0; return gC0 + vec2(dot(d, gE), dot(d, gS)); }
vec2 sunLean() { return vec2(dot(uSun, gE), dot(uSun, gS)) / max(dot(uSun, gU), 0.12); }
vec2 latLon(vec3 n) { return vec2(asin(clamp(dot(n, uPole), -1.0, 1.0)), atan(dot(n, uLon90), dot(n, uLon0))); }
vec2 mapXZ(vec3 p) {
  if (uGlobe < 0.5) return surfaceXZ(p);
  vec3 n = normalize(p + vec3(0.0, R_E, 0.0)); float arc = R_E * acos(clamp(n.y, -1.0, 1.0)), k = smoothstep(7.0e5, 1.6e6, arc);
  vec2 near = arc < 1.7e6 ? surfaceXZ(p) : vec2(0.0); if (k <= 0.0) return near;
  vec2 l = latLon(n); float dl = l.y - PAD_LON; dl -= 6.2831853 * floor(dl / 6.2831853 + 0.5);
  return mix(near, vec2(dl * STRIP, PAD_LAT - l.x) * R_E, k);
}
void anchor(vec3 p) {
  if (uGlobe < 0.5) return;
  gP0 = p; gC0 = mapXZ(p); gU = normalize(p + vec3(0.0, R_E, 0.0));
  float arc = R_E * acos(clamp(gU.y, -1.0, 1.0)), k = smoothstep(7.0e5, 1.6e6, arc);
  vec3 e = normalize(cross(uPole, gU)), xa = vec3(1.0, 0.0, 0.0) - gU * gU.x, za = vec3(0.0, 0.0, 1.0) - gU * gU.z;
  gE = mix(normalize(xa + 1e-5), e * STRIP / max(length(cross(uPole, gU)), 0.2), k); gS = mix(normalize(za + 1e-5), cross(e, gU), k);
  // the strip's two ends meet over India; keep the join in clear air
  gSeam = smoothstep(0.0, 5.0e5, 3.14159265 * STRIP * R_E - abs(gC0.x));
}
float phaseR(float c) { return 0.0596831 * (1.0 + c * c); }
float hg(float c, float g) { float k = 1.0 - g * g; return k / (12.5663706 * pow(1.0 + g * g - 2.0 * g * c, 1.5)); }
float phaseM(float c) { return hg(c, 0.78) * 0.85 + hg(c, 0.2) * 0.15; }

// --- clouds ----------------------------------------------------------------------------------
#define C_BOT 1150.0
#define C_TOP 2500.0
// Clear air over the tower, so that a catch can be seen from the start: the line of sight down to it crosses the clouds
// within 900 m of the pad. Taken off the noise before that is cut into clouds, with a wandering edge, so that even in an
// overcast it is a break in the cloud and not a round hole.
float openSky(vec2 xz) {
  float r = length(xz); if (r > 8500.0) return 0.0;
  vec2 p = xz + uCloudDrift; float far = smoothstep(900.0, 2600.0, r);
  r += far * ((textureLod(tNoise, p / 15000.0 + 0.23, 0.0).r - 0.5) * 6500.0 + (textureLod(tNoise, p / 5200.0 + 0.61, 0.0).g - 0.5) * 2200.0);
  return 1.2 * smoothstep(5200.0, 1500.0, r);
}
#ifdef ULTRA
// The broad shape alone: enough for shadows and shafts, at a third of the price.
float cloudCoverLo(vec2 xz) {
  vec2 p = xz + uCloudDrift, w = (textureLod(tNoise, p / 93000.0 + 0.71, 0.0).rg - 0.5) * 15000.0;
  float m = textureLod(tNoise, (p + w) / 61000.0, 0.0).r * 0.44 + textureLod(tNoise, (p + w * 0.4) / 17000.0 + 0.37, 0.0).g * 0.27 + textureLod(tNoise, p / 420000.0 + 0.11, 0.0).r * 0.55;
  return smoothstep(1.03 - uCover, 1.33 - uCover, m - openSky(xz)) * gSeam;
}
#endif
float cloudCover(vec2 xz) {
  float gap = openSky(xz); if (gap >= 1.2) return 0.0;
  vec2 p = xz + uCloudDrift;
  float a = textureLod(tNoise, p / 61000.0, 0.0).r, b = textureLod(tNoise, p / 17000.0 + 0.37, 0.0).g;
  float c = textureLod(tNoise, p / 420000.0 + 0.11, 0.0).r;
#ifdef ULTRA
  // swirl the fields into each other and let finer cells chew the edges, so decks fray instead of ending in beads
  vec2 w = (textureLod(tNoise, p / 93000.0 + 0.71, 0.0).rg - 0.5) * 15000.0;
  a = textureLod(tNoise, (p + w) / 61000.0, 0.0).r; b = textureLod(tNoise, (p + w * 0.4) / 17000.0 + 0.37, 0.0).g;
  float broad = a * 0.44 + b * 0.27 + c * 0.55; if (broad < 0.80 - uCover) return 0.0; // clear sky: no detail could change that
  float d1 = textureLod(tNoise, (p + w * 0.15) / 5200.0 + 0.13, 0.0).b, d2 = textureLod(tNoise, p / 1700.0 + 0.53, 0.0).r;
  float m = a * 0.44 + b * 0.27 + c * 0.55 + (d1 - 0.5) * 0.10;
  // looked down on, a deck is really thousands of small cells; from below that detail belongs to the 3D noise instead
  float over = smoothstep(5000.0, 16000.0, uAlt);
  if (over > 0.0) {
    // two turned copies at unrelated sizes, or the small tiles would show as a lattice
    vec2 r1 = mat2(0.809, 0.588, -0.588, 0.809) * p, r2 = mat2(0.309, -0.951, 0.951, 0.309) * p;
    float e2 = textureLod(tNoise, r1 / 7300.0, 0.0).b + textureLod(tNoise, r2 / 11900.0 + 0.4, 0.0).b, e3 = textureLod(tNoise, r1 / 2900.0 + 0.6, 0.0).b + textureLod(tNoise, r2 / 4700.0 + 0.2, 0.0).b;
    m += over * ((d1 - 0.5) * 0.18 - (d2 - 0.5) * 0.085 + (e2 - 1.0) * 0.26 + (e3 - 1.0) * 0.12 - 0.072);
  }
  return smoothstep(1.03 - uCover, mix(1.33, 1.25, over) - uCover, m - gap) * gSeam;
#else
  float n = a * 0.44 + b * 0.27 + c * 0.55 - gap;
  return smoothstep(1.04 - uCover, 1.30 - uCover, n) * gSeam;
#endif
}
float cloudDensity(vec3 p, float h, float lod) {
  float y = (h - C_BOT) / (C_TOP - C_BOT);
  if (y < 0.0 || y > 1.0) return 0.0;
#ifdef ULTRA
  vec2 fp = flatXZ(p); float cov = lod > 2.4 ? cloudCoverLo(fp) : cloudCover(fp);
#else
  vec2 fp = flatXZ(p); float cov = cloudCover(fp);
#endif
  if (cov < 0.01) return 0.0;
  float prof = smoothstep(0.0, 0.09, y) * smoothstep(0.35 + 0.65 * cov, 0.12, y);
  vec3 q = vec3(fp.x + uCloudDrift.x, h, fp.y + uCloudDrift.y);
  vec4 n = textureLod(tNoise3, q / vec3(3300.0, 2400.0, 3300.0), lod);
  float d = cov * prof - (1.0 - n.r) * 0.62;
  if (d <= 0.0) return 0.0;
#ifdef EXTREME
  if (lod < 1.2) d -= (1.0 - textureLod(tNoise3, q / 190.0 + vec3(0.0, -uTime * 0.006, 0.0), 0.0).g) * 0.12 * (1.3 - cov);
#endif
  if (lod < 2.5) {
    float e = textureLod(tNoise3, q / 610.0 + vec3(0.0, -uTime * 0.004, 0.0), lod).g;
    d -= (1.0 - e) * 0.22 * (1.0 - y * 0.4);
  }
  return max(d, 0.0) * 0.055;
}
#ifdef EXTREME
// thin ice cloud at 9 km, combed out by the wind
float cirrus(vec2 xz) {
  vec2 p = xz + uCloudDrift * 2.0;
  vec2 wv = (textureLod(tNoise, p / 190000.0, 0.0).rg - 0.5) * 9000.0;
  vec2 q = mat2(0.82, 0.57, -0.57, 0.82) * (p + wv);
  float a = textureLod(tNoise, q / vec2(210000.0, 34000.0), 0.0).r, b = textureLod(tNoise, q / vec2(52000.0, 9000.0) + 0.3, 0.0).g;
  float c = textureLod(tNoise, p / 160000.0 + 0.6, 0.0).r, f = textureLod(tNoise, q / vec2(15000.0, 2600.0), 0.0).b;
  float d = a * 0.5 + b * 0.34 + f * 0.16;
  return smoothstep(0.52, 1.05, d + (c - 0.5) * 1.0) * 0.11;
}
// launch smoke from a few minutes ago: a broad, soft, slightly brown bank blowing away inland, and gone from round the tower
#define BANK_AT vec3(-560.0 - uCloudDrift.x * 0.5, 450.0, -430.0 - uCloudDrift.y * 0.5)
float bankDensity(vec3 p, float h) {
  vec3 q = (vec3(p.x, h, p.z) - BANK_AT) / vec3(1350.0, 480.0, 1050.0);
  float e = 1.0 - dot(q, q);
  if (e <= 0.0) return 0.0;
  vec3 w = vec3(p.x + uCloudDrift.x * 0.5, h, p.z + uCloudDrift.y * 0.5);
  float n = textureLod(tNoise3, w / 1500.0, 0.0).r * 0.62 + textureLod(tNoise3, w / 420.0, 0.0).r * 0.38;
  float d = e * 1.10 - (1.0 - n) * 1.34 - 1.2 * smoothstep(1000.0, 500.0, length(p.xz));
  d -= (1.0 - textureLod(tNoise3, w / 130.0, 0.0).g) * 0.12;
  return smoothstep(0.0, 0.55, d) * 0.0052 * uBank;
}
#endif
float cloudShadow(vec2 xz) {
  vec2 p = xz + sunLean() * 1600.0;
  return 1.0 - 0.72 * smoothstep(0.35, 0.85, cloudCover(p));
}
`;

/** Ground, sea and night lights for a view ray that reaches the surface. */
export const GROUND = /* glsl */ `
uniform sampler2D tL0, tL1, tL2, tM0, tM12; // tM12 holds two masks: the widest in rg, the next in ba
uniform sampler2D tGlobe;
uniform float uPad; // floodlights
#ifdef ULTRA
float groundMip = 1.0; // how much finer than a pixel the caller is asking for; waves should not follow
#endif
#ifdef EXTREME
uniform sampler2D tXA; // wetness and vegetation; in Extreme tL0 and tM0 hold the matching winter pass
#endif
vec3 decodeAlbedo(vec3 c) { return pow(c, vec3(2.2)) * 0.6; }
vec4 noiseAt(vec2 p, vec2 gx, vec2 gy, float s) { return textureGrad(tNoise, p / s, gx / s, gy / s); }
const mat2 M1 = mat2(0.809, 0.588, -0.588, 0.809), M2 = mat2(0.309, -0.951, 0.951, 0.309);
// two rotated scales averaged, so the tile never lines up with itself
vec4 noiseMix(vec2 p, vec2 gx, vec2 gy, float s) { return (noiseAt(M1 * p, M1 * gx, M1 * gy, s) + noiseAt(M2 * p + 31.0, M2 * gx, M2 * gy, s * 2.63)) * 0.5; }

#ifdef EXTREME
// smooth (B-spline) magnification, so contours drawn through the 10 m texels come out as curves
vec4 smoothTex(sampler2D t, vec2 uv, vec2 gx, vec2 gy) {
  vec2 q = uv * 2048.0 - 0.5, f = fract(q), i = q - f + 0.5;
  vec2 w0 = f * (-0.5 + f * (0.5 - f / 6.0)) + 1.0 / 6.0, w1 = 2.0 / 3.0 + f * f * (-1.0 + 0.5 * f), w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 a = w0 + w1, b = w2 + w3, p = (i + w1 / a - 1.0) / 2048.0, r = (i + w3 / b + 1.0) / 2048.0;
  return (textureGrad(t, p, gx, gy) * a.x + textureGrad(t, vec2(r.x, p.y), gx, gy) * b.x) * a.y + (textureGrad(t, vec2(p.x, r.y), gx, gy) * a.x + textureGrad(t, r, gx, gy) * b.x) * b.y;
}
#endif
vec3 skyAmbient(float mu) {
  vec3 m = multiAt(50.0, mu);
  vec3 t = transTo(0.0, mu);
  return uSunE * (m * 5.2 + t * vec3(0.018, 0.034, 0.068) * smoothstep(-0.1, 0.4, mu));
}
vec3 skyMirror(vec3 d, float mu) {
  // cheap reflected sky: blue overhead, bright towards the horizon and the sun
  float y = clamp(dot(d, gU), 0.0, 1.0), c = dot(d, uSun);
  vec3 m = multiAt(50.0, mu), t = transTo(200.0, mu);
  vec3 zen = m * 1.1 + t * vec3(0.012, 0.028, 0.066);
  vec3 hor = m * 2.4 + t * vec3(0.05, 0.062, 0.075);
  return uSunE * (mix(hor, zen, pow(y, 0.42)) + t * 0.02 * hg(c, 0.76));
}

vec3 shadeGround(vec3 rd, float t, vec2 g, vec2 gx, vec2 gy, bool rough) {
  float r = max(abs(g.x), abs(g.y));
  vec3 up = normalize(uCam + rd * t + vec3(0.0, R_E, 0.0));
  // nested imagery, finest level that covers the point
  vec2 u2 = (g - vec2(-300000.0, 0.0)) / 1310720.0 + 0.5, u1 = g / 163840.0 + 0.5, u0 = g / 20480.0 + 0.5;
  float w2 = 1.0 - smoothstep(0.455, 0.497, max(abs(u2.x - 0.5), abs(u2.y - 0.5)));
  float w1 = 1.0 - smoothstep(0.40, 0.49, max(abs(u1.x - 0.5), abs(u1.y - 0.5)));
  float w0 = 1.0 - smoothstep(0.36, 0.49, max(abs(u0.x - 0.5), abs(u0.y - 0.5)));
  vec3 alb = vec3(0.016, 0.043, 0.058); vec2 mask = vec2(1.0, 0.0);
  if (uGlobe > 0.5) {
    anchor(uCam + rd * t);
    if (gU.y < 0.92) { w2 = w1 = w0 = 0.0; } // the flat maps repeat on the far side
  }
  if (uGlobe > 0.5 && w2 < 1.0) {
    vec2 l = latLon(up), uv = vec2(l.y / 6.2831853 + 0.5, clamp((0.7853982 - l.x) / 1.5707963, 0.002, 0.998) * 0.5);
    vec2 a = vec2(gx.x / (6.2831853 * R_E * STRIP), gx.y / (3.1415927 * R_E)), b = vec2(gy.x / (6.2831853 * R_E * STRIP), gy.y / (3.1415927 * R_E));
    vec3 land = decodeAlbedo(textureGrad(tGlobe, uv, a, b).rgb), aux = textureGrad(tGlobe, uv + vec2(0.0, 0.5), a, b).rgb;
    // the picture has a point every 5 to 10 km; break the ground up below that, or it looks like felt
    float fp = max(length(gx), length(gy)), rough1 = noiseMix(g, gx, gy, 61000.0).r, rough2 = noiseMix(g + 900.0, gx, gy, 17000.0).g, rough3 = noiseMix(g, gx, gy, 5200.0).b;
    float grain = (rough1 - 0.5) * 0.55 + (rough2 - 0.5) * 0.65 + (rough3 - 0.5) * 0.7; land *= clamp(1.0 + grain * 1.5, 0.35, 1.8);
    land = mix(land, land * vec3(0.80, 0.92, 0.72), smoothstep(0.50, 0.66, rough2) * 0.5);
    float shore = smoothstep(0.35, 0.65, aux.r + (rough3 - 0.5) * 0.35 * smoothstep(9000.0, 1500.0, fp));
    vec3 sea = mix(vec3(0.010, 0.030, 0.050), vec3(0.022, 0.075, 0.095), aux.b * aux.b * aux.b * 0.6);
    float town = aux.g * (0.45 + 1.4 * smoothstep(0.52, 0.86, rough3 * 0.7 + rough2 * 0.3 + aux.g * 0.30));
    alb = mix(land * 1.7 + vec3(0.020, 0.021, 0.005), sea, shore); mask = vec2(shore, min(town, 1.0) * (1.0 - shore));
  }
  if (w2 > 0.0) {
    vec2 a = gx / 1310720.0, b = gy / 1310720.0;
    alb = mix(alb, decodeAlbedo(textureGrad(tL2, u2, a, b).rgb), w2);
    mask = mix(mask, textureGrad(tM12, u2, a, b).rg, w2);
  } else if (uGlobe < 0.5 && (g.x < -940000.0 || abs(g.y) > 640000.0 && g.x < 300000.0)) {
    // beyond the data: dry land with some variation
    float n = textureLod(tNoise, g / 900000.0, 0.0).r;
    float land = smoothstep(0.42, 0.5, n + 0.12);
    alb = mix(alb, mix(vec3(0.09, 0.10, 0.06), vec3(0.2, 0.16, 0.11), n), land); mask.x = 1.0 - land;
  }
  if (w1 > 0.0) {
    vec2 a = gx / 163840.0, b = gy / 163840.0;
    alb = mix(alb, decodeAlbedo(textureGrad(tL1, u1, a, b).rgb), w1);
    mask = mix(mask, textureGrad(tM12, u1, a, b).ba, w1);
  }
#ifndef EXTREME
  if (w0 > 0.0) {
    vec2 a = gx / 20480.0, b = gy / 20480.0;
    alb = mix(alb, decodeAlbedo(textureGrad(tL0, u0, a, b).rgb), w0);
    mask = mix(mask, textureGrad(tM0, u0, a, b).rg, w0);
  }
#endif
  float px = max(length(gx), length(gy));
  float open = 1.0; // open water, as against a film on the flats
  float veg = 0.0;
#ifdef EXTREME
  float hz = 0.0;
  if (w0 > 0.0) {
    // bend the 10 m imagery by a few metres of noise, so its edges break up instead of blurring
    float fine = smoothstep(45.0, 6.0, px);
    vec2 jw = ((noiseMix(g, gx, gy, 131.0).rg - 0.5) * 18.0 + (noiseMix(g + 9.0, gx, gy, 29.0).gb - 0.5) * 5.0) * fine;
    vec2 ux = (g + jw) / 20480.0 + 0.5, a = gx / 20480.0, b = gy / 20480.0;
#ifdef ULTRA
    // smooth magnification only matters where a texel is bigger than a pixel
    bool big = px < 9.0;
    vec3 xa = decodeAlbedo(big ? smoothTex(tL0, ux, a, b).rgb : textureGrad(tL0, ux, a, b).rgb); vec2 xm = big ? smoothTex(tM0, ux, a, b).rg : textureGrad(tM0, ux, a, b).rg, aux = big ? smoothTex(tXA, ux, a, b).rg : textureGrad(tXA, ux, a, b).rg;
#else
    vec3 xa = decodeAlbedo(smoothTex(tL0, ux, a, b).rgb); vec2 xm = smoothTex(tM0, ux, a, b).rg, aux = smoothTex(tXA, ux, a, b).rg;
#endif
    // restore the local contrast the satellite's optics took away
    vec3 blur = decodeAlbedo(textureGrad(tL0, ux, a + vec2(0.0030, 0.0), b + vec2(0.0, 0.0030)).rgb);
#ifdef ULTRA
    xa = max(xa + (xa - blur) * mix(0.62, 0.0, smoothstep(3.0, 20.0, px)), xa * 0.35);
#else
    xa = max(xa + (xa - blur) * 0.85, xa * 0.35);
#endif
    float n1 = noiseMix(g + 40.0, gx, gy, 47.0).g, n2 = noiseMix(g + 80.0, gx, gy, 9.0).b;
    float nz = (n1 * 0.65 + n2 * 0.35 - 0.5) * fine;
    float deep = smoothstep(0.5 - 0.10, 0.5 + 0.10, xm.x + nz * 0.5);
    float film = smoothstep(0.79, 0.86, aux.r + nz * 0.6) * (1.0 - smoothstep(0.42, 0.6, aux.g));
    // tidal rills: long, thin channels draining along the flats, holding a little water where the ground is low
    vec2 gr = vec2(g.x * 0.30 + g.y * 0.10, g.y - g.x * 0.12) + (n1 - 0.5) * 16.0;
    vec4 rn = noiseMix(gr, gx + vec2(7.0, 0.0), gy + vec2(0.0, 7.0), 150.0), rm = noiseMix(gr + 55.0, gx, gy, 311.0);
    float low = smoothstep(0.27, 0.36, aux.r + (rm.g - 0.5) * 0.30) * (1.0 - smoothstep(-260.0, 60.0, g.x)) * smoothstep(60.0, 12.0, px);
    float bed = smoothstep(0.070, 0.035, abs(rn.g - 0.5)) * low, wet = smoothstep(0.030, 0.022, abs(rn.g - 0.5) + (n2 - 0.5) * 0.010) * low;
    film = max(film, wet * 0.9);
    veg = smoothstep(0.38, 0.52, aux.g + nz * 0.95) * (1.0 - film);
    float sea = smoothstep(0.0, 260.0, g.x - 780.0);
    float xl = dot(xa, vec3(0.3, 0.6, 0.1));
    xa = mix(xa, vec3(xl) * vec3(1.14, 0.99, 0.80), 0.50 * (1.0 - sea)) * (rough ? 0.95 : 1.75) + 0.010;
    xa = mix(xa, mix(xa, vec3(0.012, 0.040, 0.060), 0.62), sea);
    // wet mud is darker and warmer than dry; marsh grass is olive with straw through it
    float damp = smoothstep(0.55, 0.8, aux.r) * (1.0 - film);
    xa *= mix(1.0, 0.72, damp * 0.8);
    vec3 grass = mix(vec3(0.096, 0.088, 0.049), vec3(0.225, 0.178, 0.112), smoothstep(0.35, 0.75, n1 * 0.6 + n2 * 0.4));
    xa = mix(xa, mix(xa * vec3(1.12, 0.98, 0.9), grass, 0.42), veg * fine);
    // dried crust against darker damp mud, with firm edges
#ifdef ULTRA
    const vec4 CR = vec4(0.38, 0.62, 0.84, 1.08); // softer than the lighter tiers, where it can read as a printed pattern
#else
    const vec4 CR = vec4(0.46, 0.54, 0.72, 1.18);
#endif
    float crust = smoothstep(CR.x, CR.y, n1 * 0.55 + n2 * 0.2 + noiseMix(g + 21.0, gx, gy, 173.0).r * 0.25 + (aux.r - 0.5) * -0.25);
    xa *= mix(1.0, mix(CR.z, CR.w, crust), (1.0 - veg) * (1.0 - film) * smoothstep(20.0, 4.0, px) * (1.0 - sea));
    xa = min(xa, vec3(0.44, 0.40, 0.34));
    xa *= mix(1.0, 0.58, bed * (1.0 - film));
    alb = mix(alb, xa, w0);
    mask = mix(mask, vec2(max(deep, film), xm.y), w0);
    open = mix(1.0, max(deep * smoothstep(0.35, 0.8, xm.x), sea), w0);
    hz = w0;
  }
  float water = mix(smoothstep(0.35, 0.65, mask.x), mask.x, hz);
#else
  float water = smoothstep(0.35, 0.65, mask.x);
#endif
  vec3 n = up;
  if (!rough && px < 60.0) {
    // procedural detail below the 10 m imagery
    float k = 1.0 - water;
    vec4 a = noiseMix(g, gx, gy, 71.0), b = noiseMix(g + 7.0, gx, gy, 419.0), c = noiseMix(g, gx, gy, 11.7);
    alb *= mix(1.0, 0.30 + 0.95 * a.r + 0.55 * b.b, k * 0.75);
    alb *= mix(1.0, 0.7 + 0.6 * c.g, k * 0.6 * smoothstep(1.2, 0.1, px));
    // scrub on the darker, vegetated ground
    float scrub = smoothstep(0.54, 0.66, a.b) * k * smoothstep(0.16, 0.07, alb.r);
    alb = mix(alb, vec3(0.028, 0.038, 0.016), scrub * 0.75);
#ifdef EXTREME
#ifdef ULTRA
    vec4 t1 = vec4(0.5), t2 = vec4(0.5); if (px < 0.9) { t1 = noiseMix(g, gx, gy, 5.3); t2 = noiseMix(g + 5.0, gx, gy, 2.1); }
#else
    vec4 t1 = noiseMix(g, gx, gy, 5.3), t2 = noiseMix(g + 5.0, gx, gy, 2.1);
#endif
#ifdef ULTRA
    float tuft = smoothstep(0.85, 0.10, px) * k; // finer sampling would show this small tile repeating
#else
    float tuft = smoothstep(4.0, 0.25, px) * k;
#endif
    alb *= mix(1.0, 0.45 + 1.1 * t1.g, tuft * mix(0.35, 0.85, veg)) * mix(1.0, 0.6 + 0.8 * t2.r, tuft * 0.6 * smoothstep(1.0, 0.1, px));
    n = normalize(n + vec3(t1.r - 0.5, 0.0, t1.b - 0.5) * tuft * mix(0.35, 1.5, veg));
#endif
    float bush = smoothstep(0.55, 0.68, noiseMix(g + 3.0, gx, gy, 37.0).g) * k * smoothstep(3.0, 0.3, px) * smoothstep(0.42, 0.2, alb.r);
    alb = mix(alb, alb * vec3(0.38, 0.45, 0.30), bush * 0.8);
    n = normalize(n + vec3(a.g - 0.5, 0.0, a.b - 0.5) * 0.35 * k * smoothstep(8.0, 0.3, px));
  }
  float mu = dot(up, uSun);
  float shadow = rough ? 1.0 : cloudShadow(g);
#ifdef EXTREME
  if (!rough && dot(g, g) < 160000.0) shadow *= steamShade(vec3(g.x, 1.0, g.y));
#endif
  vec3 sunL = uSunE * transTo(0.0, mu) * shadow;
  vec3 amb = skyAmbient(mu) * mix(1.0, 0.75, 1.0 - shadow);
  vec3 col = alb * (sunL * max(dot(n, uSun), 0.0) + amb) / PI;

  if (water > 0.0) {
    // wind sea: normals from drifting noise, widening into roughness with distance
    float ripple = smoothstep(90.0, 0.4, px);
    vec2 w = vec2(0.0);
    if (!rough && ripple > 0.0) {
#ifdef ULTRA
      gx /= groundMip; gy /= groundMip;
#endif
      vec2 d1 = vec2(-0.8, 0.55) * uTime, d2 = vec2(-0.45, -0.9) * uTime;
      vec4 a = noiseMix(g + d1 * 5.0, gx, gy, 97.0), b = noiseMix(g + d2 * 2.2, gx, gy, 31.0), c = noiseMix(g + d1 * 11.0, gx, gy, 383.0);
      w = ((a.rg - 0.5) * 0.24 + (b.gb - 0.5) * 0.21 + (c.rg - 0.5) * 0.17) * ripple * mix(0.10, 1.0, open);
    }
    vec3 wn = normalize(up + gE * w.x + gS * w.y);
    vec3 v = -rd;
    float nv = max(dot(wn, v), 0.03);
    float fres = 0.02 + 0.98 * pow(max(1.0 - nv, 0.0), 5.0);
    fres *= mix(mix(0.62, 1.0, ripple), 0.92, 1.0 - open); // unresolved waves tilt towards the viewer at grazing angles
    vec3 rdir = reflect(rd, wn); rdir += gU * (abs(dot(rdir, gU)) - dot(rdir, gU));
    vec3 refl = skyMirror(rdir, mu) * mix(0.8, 1.0, shadow);
    vec3 h = normalize(v + uSun);
    float a2 = mix(0.0035, mix(0.018, 0.006, ripple), open), nh = max(dot(wn, h), 0.0);
    float dd = nh * nh * (a2 - 1.0) + 1.0;
    float spec = a2 / (PI * dd * dd) * 0.25 / max(nv, 0.15) * (0.02 + 0.98 * pow(max(1.0 - max(dot(v, h), 0.0), 0.0), 5.0));
    alb *= mix(0.62, 1.0, open);
    vec3 body = alb * (sunL * max(mu, 0.0) + amb) / PI;
    vec3 wc = body * (1.0 - fres) + refl * fres + sunL * spec * max(mu, 0.0);
    // surf along the beach by the pad
    if (!rough && r < 9000.0) {
      // cubic fitted to the waterline in the imagery, 14 m rms
      float km = g.y * 0.001;
      float sh = g.x - (732.0 + km * (77.3 + km * (3.37 - km * 0.572)) + 9.0 * sin(g.y * 0.006));
      float wav = noiseAt(g + vec2(uTime * 1.2, 0.0), gx, gy, 90.0).r;
      float s1 = fract(sh / 46.0 + uTime * 0.045 + wav * 0.8);
      float foam = smoothstep(0.82, 0.99, s1) * smoothstep(210.0, 20.0, sh) * smoothstep(-25.0, 8.0, sh) * smoothstep(0.35, 0.65, noiseAt(g, gx, gy, 14.0).r + wav * 0.3);
      wc = mix(wc, 0.7 * (sunL * max(mu, 0.0) + amb) / PI, foam * 0.85 * smoothstep(9.0, 2.0, px) + 0.12 * smoothstep(2.0, 9.0, px) * smoothstep(210.0, 20.0, sh) * smoothstep(-25.0, 8.0, sh));
    }
    col = mix(col, wc, water);
  }
  // engine light and pad floodlights
  vec3 P = vec3(g.x, 0.0, g.y);
  vec3 L = uFirePos - P; float d2 = dot(L, L);
  col += (alb * (1.0 - water) + 0.03 * water) / PI * uFireCol * max(L.y, 0.0) / (sqrt(d2) * (d2 + 400.0));
  // towns light up wherever the sun has gone down
  // (at night uSun is the moon, so it says nothing about them)
  float dusk = uGlobe > 0.5 ? max(uNight, smoothstep(0.02, -0.12, mu)) : uNight;
  if (dusk > 0.0) {
    vec2 q = g - vec2(110.0, 10.0);
    col += alb * vec3(1.0, 0.86, 0.66) * uPad * 2.4 * exp(-dot(q, q) / 52000.0) * step(0.0, gU.y);
    vec2 cell = floor(g / 55.0);
    float spark = px < 55.0 ? step(0.74, hash21(cell)) * smoothstep(17.0, 3.0, length(fract(g / 55.0) * 55.0 - 27.5)) * 6.0 : 1.0;
    spark = mix(spark, 0.55 + noiseAt(g, gx, gy, 2600.0).g * 0.9, smoothstep(12.0, 55.0, px));
    vec3 lc = mix(vec3(1.0, 0.62, 0.28), vec3(1.0, 0.88, 0.7), hash21(cell + 3.0));
    col += lc * mask.g * mask.g * spark * dusk * 0.26;
  }
  return col;
}
`;

/** The full view: marches the air once, dropping clouds and surface in at the right depth. */
export const SKY_MAIN = /* glsl */ `
#ifdef ULTRA
// Stars by brightness class, each a small round disc, over the band of the galaxy with its dust lane.
float starPx = 0.0009; // angle one pixel covers, set by the caller
vec3 starLayer(vec3 d, float n, float keep, float gain) {
  vec3 p = d * n, c = floor(p); float h = hash31(c + n);
  if (h < keep) return vec3(0.0);
  vec3 o = (vec3(hash31(c + 1.7), hash31(c + 2.9), hash31(c + 4.1)) - 0.5) * 0.7, q = normalize(c + 0.5 + o);
  float mag = pow((h - keep) / (1.0 - keep), 3.2), a = length(d - q) * n, t = hash31(c + 9.3);
  vec3 col = t < 0.5 ? mix(vec3(1.0, 0.66, 0.42), vec3(1.0, 0.93, 0.85), t * 2.0) : mix(vec3(1.0, 0.97, 0.95), vec3(0.62, 0.75, 1.0), t * 2.0 - 1.0);
  // never smaller than a pixel, or they would twinkle in and out as the view turns
  float rad = max(0.10, starPx * n * 1.15);
  return col * smoothstep(rad, rad * 0.25, a) * (0.10 + mag * 2.4) * gain * max(0.10 / rad, 0.35);
}
vec3 stars(vec3 d) {
  const vec3 G = vec3(0.4838, 0.7446, -0.4600); // pole of the galaxy
  float lat = dot(d, G); vec3 e1 = normalize(cross(G, vec3(0.0, 1.0, 0.0))), e2 = cross(G, e1); float lon = atan(dot(d, e2), dot(d, e1));
  vec2 g = vec2(lon * 0.55, lat * 1.6);
  float n1 = textureLod(tNoise, g * 0.9, 0.0).r, n2 = textureLod(tNoise, g * 3.1 + 0.4, 0.0).g, n3 = textureLod(tNoise, g * vec2(1.4, 5.0) + 0.7, 0.0).b;
  float core = 0.45 + 0.55 * exp(-sq(abs(lon) * 0.8)), band = exp(-sq(lat / (0.13 + 0.07 * core))) * core;
  float dust = smoothstep(0.42, 0.72, n3 * 0.7 + n2 * 0.4) * exp(-sq((lat - 0.015) / 0.055));
  vec3 way = mix(vec3(0.62, 0.72, 1.0), vec3(1.0, 0.82, 0.62), core) * band * (0.35 + 1.1 * n1 * n2 * 2.0) * (1.0 - 0.85 * dust) * 0.0011;
  float crowd = 1.0 + band * 1.6;
  return ((starLayer(d, 150.0, 0.9972, 0.34) + starLayer(d, 260.0, 1.0 - 0.0075 * crowd, 0.060)) + way * 6.0) * max(uNight, 0.3 * smoothstep(30000.0, 70000.0, uAlt));
}
#else
vec3 stars(vec3 d) {
  vec3 p = d * 260.0, c = floor(p), f = fract(p) - 0.5;
  float h = hash31(c);
  if (h < 0.9935) return vec3(0.0);
  float b = pow((h - 0.9935) / 0.0065, 3.0);
  float s = smoothstep(0.32, 0.0, length(f - (vec3(hash31(c + 1.0), hash31(c + 2.0), hash31(c + 3.0)) - 0.5) * 0.4));
  return mix(vec3(1.0, 0.8, 0.62), vec3(0.72, 0.84, 1.0), hash31(c + 9.0)) * s * (0.05 + b * 1.4) * 0.05;
}
#endif
// Light and transmittance along the view ray up to tMax. cloud = (premultiplied light, coverage), tc its distance.
vec3 marchAir(vec3 rd, float muUp, float tMax, int N, float jitter, vec4 cloud, float tc, inout vec3 T) {
  vec2 top = shell(muUp, H_TOP);
  float t0 = uAlt > H_TOP ? max(top.x, 0.0) : 0.0;
  float t1 = min(tMax, top.y);
  vec3 L = vec3(0.0);
  bool cl = cloud.a > 0.001;
  if (top.y < 0.0 || t1 <= t0) { return L; }
  float c = dot(rd, uSun), pr = phaseR(c), pm = phaseM(c);
  float mu0 = dot(uUp, uSun), prev = t0, span = t1 - t0;
  float ex = uAlt > 30000.0 && muUp < 0.0 ? 0.75 : 1.8; // concentrate samples where the air is dense
#ifdef ULTRA
  float shade = 1.0;
#endif
  for (int i = 0; i < N; i++) {
    float a = float(i + 1) / float(N);
    float te = t0 + span * pow(a, ex), dt = te - prev;
    float t = prev + dt * (0.3 + 0.4 * jitter);
    if (cl && tc < te) { L += T * cloud.rgb; T *= 1.0 - cloud.a; cl = false; }
    prev = te;
    float h = max(heightAt(muUp, t), 0.0);
    float mus = ((R_E + uAlt) * mu0 + t * c) / (R_E + h);
    float dr = exp(-h / ${f(ATM.hr)}), dm = exp(-h / ${f(ATM.hm)}) * uHaze, dz = max(0.0, 1.0 - abs(h - 25000.0) / 15000.0);
    vec3 ext = RAY * dr + MIE_E * dm + OZO * dz;
    vec3 sc = RAY * dr * pr + MIE_S * dm * pm;
#ifdef ULTRA
    // direct light is cut off under the clouds, which draws shafts through the haze; the horizon keeps a warm Mie skirt
    float beam = 1.0;
    if (h < C_BOT && dt < 9000.0) {
      if ((i & 1) == 0 || i < 2) { vec2 q = flatXZ(uCam + rd * t) + sunLean() * 1600.0; shade = 1.0 - 0.72 * smoothstep(0.35, 0.85, cloudCoverLo(q)); }
      beam = mix(1.0, shade, 0.85 * smoothstep(C_BOT, 700.0, h));
    }
    vec3 S = uSunE * (sc * transTo(h, mus) * beam + (RAY * dr + MIE_S * dm) * multiAt(h, mus));
#else
    vec3 S = uSunE * (sc * transTo(h, mus) + (RAY * dr + MIE_S * dm) * multiAt(h, mus));
#endif
    vec3 at = exp(-ext * dt);
    L += T * S * (1.0 - at) / max(ext, vec3(1e-9));
    T *= at;
  }
  if (cl) { L += T * cloud.rgb; T *= 1.0 - cloud.a; }
  return L;
}
vec3 sunDisc(vec3 rd) {
  float c = dot(rd, uSun);
  float a = acos(clamp(c, -1.0, 1.0));
  float x = a / 0.0068;
  return x < 1.0 ? uSunE * 900.0 * sqrt(1.0 - 0.72 * x * x) : vec3(0.0);
}
`;
