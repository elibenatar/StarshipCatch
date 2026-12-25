import {
  BackSide, BoxGeometry, CustomBlending, DynamicDrawUsage, GLSL3, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, OneFactor, OneMinusSrcAlphaFactor,
  PlaneGeometry, Quaternion, ShaderMaterial, Vector3, type IUniform,
} from 'three';
import type { EngineDef } from '../sim/specs.ts';

/** Switch a material between the standard and Extreme versions of its shader. */
function toggle(m: ShaderMaterial, on: boolean) {
  if (on === 'EXTREME' in m.defines) return;
  if (on) m.defines.EXTREME = 1; else delete m.defines.EXTREME;
  m.needsUpdate = true;
}

const VOL_VERT = /* glsl */ `
out vec3 vL; out vec3 vW;
uniform mat4 uToLocal;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz; vL = (uToLocal * w).xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const VOL_HEAD = /* glsl */ `
precision highp float; precision highp sampler3D;
in vec3 vL; in vec3 vW; out vec4 oCol;
uniform sampler2D tDepth; uniform sampler3D tNoise3;
uniform vec2 uRes, uNF; uniform vec3 uFwdV; uniform float uTime, uFrame;
uniform vec3 uCamL, uCamW, uBoxA, uBoxB;
uniform int uSteps;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float sceneDist(vec3 rdW) {
  float z = textureLod(tDepth, gl_FragCoord.xy / uRes, 0.0).r;
  if (z >= 1.0) return 1e9;
  return uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)) / max(dot(rdW, uFwdV), 0.02);
}
bool span(vec3 rd, out float t0, out float t1) {
  vec3 i = 1.0 / rd, a = (uBoxA - uCamL) * i, b = (uBoxB - uCamL) * i, lo = min(a, b), hi = max(a, b);
  t0 = max(max(lo.x, lo.y), max(lo.z, 0.0)); t1 = min(hi.x, min(hi.y, hi.z));
  return t1 > t0;
}
float n3(vec3 p) { return textureLod(tNoise3, p, 0.0).r; }
#ifdef EXTREME
uniform sampler2D tSt, tStD; uniform float uSteamOn;
// what is left of an effect that begins a distance t away, behind the pad steam
float veil(float t) {
  if (uSteamOn < 0.5) return 1.0;
  vec2 u = gl_FragCoord.xy / uRes; float d = textureLod(tStD, u, 0.0).r * 1000.0, a = textureLod(tSt, u, 0.0).a;
  return 1.0 - a * smoothstep(-12.0, 12.0, t - d);
}
#endif
`;

const PLUME_FRAG = (n: number) => /* glsl */ `
${VOL_HEAD}
uniform float uE[${n}];
uniform vec3 uRing[3];       // radius, count, first index
uniform float uAfter; // unburnt methane flickering below the engines after shutdown
uniform float uVac, uWrap, uPower, uRc, uSeed, uNear;
float engine(int k, vec2 q, float s, out float lvl) {
  vec3 r = uRing[k];
  float st = 6.2831853 / r.y, a = atan(q.x, q.y);
  if (k == 0) a -= uSeed;
  float i = mod(floor(a / st + 0.5), r.y);
  lvl = uE[int(r.z + i + 0.5)];
  float c = i * st + (k == 0 ? uSeed : 0.0);
  return length(q - r.x * vec2(sin(c), cos(c)));
}
void main() {
  vec3 rd = normalize(vL - uCamL), rdW = normalize(vW - uCamW);
  float t0, t1;
  if (!span(rd, t0, t1)) discard;
  t1 = min(t1, sceneDist(rdW));
  if (t1 <= t0) discard;
  float dt = (t1 - t0) / float(uSteps), t = t0 + dt * fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
  vec3 L = vec3(0.0); float T = 1.0;
  float spread = mix(0.055, 0.72, uVac * uVac) + uWrap * 0.16;
  float len = mix(46.0, 120.0, uVac) * (0.45 + 0.55 * uPower) / (1.0 + uWrap * 1.6);
  float V = 95.0;
  float tIn = -1.0;
  for (int i = 0; i < uSteps; i++, t += dt) {
    vec3 p = uCamL + rd * t; float s = -p.y; vec2 q = p.xz; float rr = length(q);
    vec3 em = vec3(0.0); float ab = 0.0;
#ifdef EXTREME
    float dense = 1.0 - smoothstep(0.10, 0.34, uVac); // how much of the sea-level look applies
    if (s > 0.0 && dense > 0.0) {
      // separate, glassy violet streams with bright shock cells, fraying into pink wisps
      float Lj = mix(44.0, 78.0, uPower) / (1.0 + uWrap * 0.9);
      float w1 = n3(vec3(q / 11.0, (s - uTime * 120.0) / 30.0)), w2 = n3(vec3(q.yx / 3.1 + 0.4, (s - uTime * 150.0) / 9.0)), w3 = n3(vec3(q / 1.3, (s - uTime * 170.0) / 4.2));
      vec2 sway = (vec2(n3(vec3(0.2, 0.7, (s - uTime * 95.0) / 52.0)), n3(vec3(0.8, 0.1, (s - uTime * 95.0) / 47.0))) - 0.55) * smoothstep(12.0, 70.0, s) * 5.0;
      for (int k = 0; k < 3; k++) {
        if (uRing[k].y < 1.0) continue;
        float lv, d = engine(k, q + sway, s, lv);
        if (lv < 0.03) continue;
        float rj = 0.60 + s * 0.013 + 0.0004 * s * s;
        float edge = d + (w2 - 0.5) * (0.12 + s * 0.045) + (w3 - 0.5) * (0.05 + s * 0.016);
        float body = smoothstep(rj * 1.12, rj * 0.5, edge);
        float fray = smoothstep(Lj * (0.72 + 0.5 * w1) , Lj * 0.22, s + (w2 - 0.5) * s * 0.75);
        float cell = 3.3 * sqrt(0.45 + 0.7 * lv), ph = fract(s / cell + 0.1) - 0.5;
        float dia = exp(-ph * ph * 46.0) * exp(-d * d / (rj * rj) * 4.5) * exp(-s / 30.0);
        float rim = smoothstep(rj * 0.45, rj * 0.95, edge) * body;
        float a = smoothstep(4.0, Lj * 0.75, s);
        vec3 c = mix(vec3(0.70, 0.62, 1.0), vec3(1.0, 0.52, 0.60), a);
        c = mix(c, vec3(1.0, 0.44, 0.52), rim * 0.55);
        float m = body * fray * (0.35 + 0.65 * lv) * dense;
        em += c * m * (3.6 + 9.0 * exp(-s / 7.0)) + vec3(0.93, 0.90, 1.0) * dia * fray * lv * dense * 30.0;
        ab += m * 0.34;
      }
      // a thin pink breath of entrained air around the bundle
      float R = uRc + 0.5 + s * 0.05, h = exp(-pow(rr / R, 2.0) * 1.8) * smoothstep(0.35, 0.8, w1) * smoothstep(Lj * 1.05, Lj * 0.2, s) * uPower * dense;
      em += vec3(1.0, 0.46, 0.44) * h * 0.55; ab += h * 0.035;
    }
    if (uAfter > 0.01 && s > -1.5 && s < 26.0) {
      // lazy orange tongues of leftover propellant
      float a1 = n3(vec3(q / 3.4 + 0.2, (s - uTime * 11.0) / 6.0)), a2 = n3(vec3(q.yx / 1.3, (s - uTime * 15.0) / 2.6));
      vec2 lean = (vec2(n3(vec3(0.3, 0.1, uTime * 0.21 + s * 0.02)), n3(vec3(0.9, 0.5, uTime * 0.17 + s * 0.02))) - 0.55) * s * 0.7;
      float fl = exp(-dot(q + lean, q + lean) / 5.5) * smoothstep(0.50, 0.72, a1 * 0.6 + a2 * 0.4 + 0.10 * uAfter) * smoothstep(-1.5, 1.0, s) * smoothstep(26.0 * uAfter, 3.0, s + a1 * 7.0) * uAfter;
      em += mix(vec3(1.0, 0.26, 0.06), vec3(1.0, 0.62, 0.24), a2) * fl * 26.0; ab += fl * 0.7;
    }
    float old = 1.0 - dense;
#else
    const float old = 1.0;
#endif
    if (s > 0.0 && old > 0.01) {
      float R = uRc + s * spread;
      float w1 = n3(vec3(q / 13.0, (s - uTime * V) / 34.0)), w2 = n3(vec3(q.yx / 4.6 + 0.3, (s - uTime * V * 1.25) / 13.0));
      float turb = w1 * 0.65 + w2 * 0.35;
      float grow = smoothstep(0.0, 26.0, s);
      float nd = rr / (R * (1.0 + (turb - 0.55) * 0.9 * grow));
      float body = exp(-nd * nd * 2.4) * exp(-s / len) * smoothstep(0.0, 0.7, turb + 0.62 - s / (len * 3.2));
      float dens = body * pow(uRc / R, mix(0.5, 1.45, uVac)) * uPower;
      // fuel-rich methalox: violet by the nozzles, burning to orange-white in the air, pale blue in vacuum
      vec3 hot = mix(vec3(1.0, 0.50, 0.19), vec3(1.0, 0.76, 0.50), exp(-nd * nd * 5.0));
      vec3 near = vec3(0.70, 0.46, 0.92);
      vec3 cAir = mix(near, hot, smoothstep(1.0, 9.0, s));
      vec3 cVac = mix(vec3(0.92, 0.80, 0.86), vec3(0.30, 0.44, 0.92), smoothstep(0.02, 0.55, nd + s / 190.0));
      em += mix(cAir * 9.0 * (1.0 + 2.2 / uRc), cVac * 1.3, uVac) * dens * old;
      ab += dens * mix(0.13, 0.006, uVac) * old;
      // separate jets close to the nozzles, with shock diamonds at sea level
      if (s < 34.0) {
        for (int k = 0; k < 3; k++) {
          if (uRing[k].y < 1.0) continue;
          float lv, d = engine(k, q, s, lv);
          if (lv < 0.03) continue;
          lv *= old;
          float rj = 0.52 + s * mix(0.030, 0.42, uVac);
          float cell = 3.1 * sqrt(0.5 + lv);
          float ph = fract(s / cell + 0.12) - 0.5;
          float dia = exp(-ph * ph * 42.0) * exp(-s / 13.0) * (1.0 - smoothstep(0.1, 0.4, uVac));
          float core = exp(-d * d / (rj * rj) * 2.6) * exp(-s / mix(12.0, 9.0, uVac)) * lv;
          core *= pow(0.52 / rj, uVac * 1.3);
          em += core * (mix(vec3(0.86, 0.60, 0.92), vec3(0.62, 0.66, 1.0), uVac) * mix(17.0, 13.0, uVac) + vec3(1.0, 0.80, 0.68) * dia * 90.0 * exp(-d * d * 5.0));
          ab += core * 0.16 * (1.0 - uVac);
        }
      }
    }
    // supersonic retropropulsion: exhaust folds back up around the hull
    if (uWrap > 0.01) {
      float y = p.y, up = max(y, 0.0), o = rr - 4.6;
      float n = n3(vec3(q / 9.0, (y - uTime * 80.0) / 26.0)) * 0.7 + n3(vec3(q / 3.4, (y - uTime * 105.0) / 9.0)) * 0.3;
      float sh = exp(-pow(max(o, 0.0) / (1.1 + up * 0.10 + 1.3 * uWrap), 2.0)) * exp(-up / (4.0 + 12.0 * uWrap)) * smoothstep(-9.0, 0.0, y);
      float d = sh * smoothstep(0.42, 0.75, n + 0.12 * uWrap) * uWrap * uPower;
      em += mix(vec3(1.0, 0.34, 0.10), vec3(1.0, 0.70, 0.42), d) * d * 6.5; ab += d * 0.14;
    }
    if (tIn < 0.0 && ab > 0.004) tIn = t;
    float a = exp(-ab * dt);
    L += T * em * dt * 0.36; T *= a;
    if (T < 0.02) break;
  }
  L *= uNear;
#ifdef EXTREME
  float vl = veil(tIn < 0.0 ? t0 : tIn); L *= vl; T = 1.0 - (1.0 - T) * vl;
#endif
  oCol = vec4(L, 1.0 - T);
}`;

export class Plume {
  readonly mesh: Mesh;
  private readonly m: ShaderMaterial;
  private readonly inv = new Matrix4(); private readonly tr = new Matrix4();
  private readonly q = new Quaternion(); private readonly one = new Vector3(1, 1, 1);

  constructor(private readonly defs: EngineDef[], shared: Record<string, IUniform>, radius: [number, number, number]) {
    const count = [0, 0, 0];
    for (const d of defs) count[d.ring]++;
    const first = [0, count[0], count[0] + count[1]];
    const seed = Math.atan2(defs[0].x, defs[0].z);
    this.m = new ShaderMaterial({
      glslVersion: GLSL3, vertexShader: VOL_VERT, fragmentShader: PLUME_FRAG(defs.length), side: BackSide, depthTest: false, depthWrite: false,
      transparent: true, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: {
        ...shared, uToLocal: { value: this.inv }, uCamL: { value: new Vector3() }, uCamW: { value: new Vector3() }, uBoxA: { value: new Vector3() }, uBoxB: { value: new Vector3() }, uSteps: { value: 40 },
        uE: { value: new Array(defs.length).fill(0) }, uRing: { value: [0, 1, 2].map((k) => new Vector3(radius[k], count[k], first[k])) },
        uVac: { value: 0 }, uWrap: { value: 0 }, uPower: { value: 0 }, uRc: { value: 2 }, uSeed: { value: seed }, uNear: { value: 1 }, uAfter: { value: 0 },
      },
    });
    this.mesh = new Mesh(new BoxGeometry(1, 1, 1), this.m);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 2;
  }

  setExtreme(on: boolean) { toggle(this.m, on); }
  /** Leftover flame after shutdown, 0..1. */
  after = 0;

  /** base: engine exit plane relative to the scene origin; q: attitude including gimbal. */
  update(levels: number[], base: Vector3, q: Quaternion, cam: Vector3, pressure: number, wrap: number, steps: number, gain = 1) {
    const u = this.m.uniforms;
    let sum = 0, rc = 1.5;
    levels.forEach((l, i) => { sum += l; if (l > 0.1) rc = Math.max(rc, [1.7, 3.1, 4.7][this.defs[i].ring]); });
    this.mesh.visible = sum > 0.02 || this.after > 0.01;
    if (!this.mesh.visible) return;
    levels.forEach((l, i) => { u.uE.value[i] = l; });
    const on = levels.filter((l) => l > 0.05).length || 1;
    const vac = Math.min(1, Math.max(0, -Math.log10(Math.max(pressure, 0.01) / 101325) / 4.2));
    const power = Math.min(1, sum / on) * (on >= 13 ? 1 : on >= 3 ? 0.8 : 0.62);
    u.uAfter.value = this.after; u.uVac.value = vac; u.uWrap.value = wrap; u.uPower.value = power; u.uRc.value = rc; u.uSteps.value = steps; u.uNear.value = gain;
    const L = (vac > 0.3 ? 210 : 130) * (rc / 3.1) ** 0.4, W = Math.max(rc + L * (0.06 + 0.72 * vac * vac) * 1.15 + 5, wrap > 0 ? 20 + 22 * wrap : 0), H = wrap > 0.01 ? 45 : 0.5;
    u.uBoxA.value.set(-W, -L, -W); u.uBoxB.value.set(W, H, W);
    this.q.copy(q);
    this.tr.compose(base, this.q, this.one);
    this.inv.copy(this.tr).invert();
    u.uCamL.value.copy(cam).applyMatrix4(this.inv); u.uCamW.value.copy(cam);
    this.mesh.quaternion.copy(q);
    this.mesh.position.set(0, (H - L) / 2, 0).applyQuaternion(q).add(base);
    this.mesh.scale.set(2 * W, H + L, 2 * W);
    this.mesh.updateMatrixWorld();
  }
}

const PLASMA_FRAG = /* glsl */ `
${VOL_HEAD}
uniform vec3 uFlow;   // direction of travel, body axes
uniform float uHot;
float hull(float y) { float t = clamp((y - 37.6) / 14.5, 0.0, 1.0); return 4.5 * pow(max(1.0 - pow(t, 2.05), 0.0), 0.62); }
void main() {
  vec3 rd = normalize(vL - uCamL), rdW = normalize(vW - uCamW);
  float t0, t1;
  if (!span(rd, t0, t1)) discard;
  t1 = min(t1, sceneDist(rdW)); if (t1 <= t0) discard;
  float dt = (t1 - t0) / float(uSteps), t = t0 + dt * fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
  vec3 L = vec3(0.0); float od = 0.0;
  vec3 fp = normalize(uFlow - vec3(0.0, uFlow.y, 0.0)); vec3 lat = normalize(cross(vec3(0.0, 1.0, 0.0), fp));
  float drift = uFlow.y / max(length(uFlow.xz), 0.25);
  for (int i = 0; i < uSteps; i++, t += dt) {
    vec3 p = uCamL + rd * t;
    float r = length(p.xz), hr = hull(p.y);
    float face = dot(p.xz / max(r, 0.01), fp.xz);
#ifdef EXTREME
    // a hot sheet pressed against the belly, spilling past its edges and fading out through violet
    vec2 qe = vec2(r - hull(clamp(p.y, 0.0, 51.5)), max(-p.y, p.y - 52.0));
    float od2 = length(max(qe, vec2(0.0))) + min(max(qe.x, qe.y), 0.0);
    float fl1 = n3(vec3(p.x / 13.0, p.y / 15.0 + uTime * 0.6, (p.z + uTime * 26.0) / 20.0)), fl2 = n3(vec3(p.x / 4.0, p.y / 5.0, (p.z + uTime * 44.0) / 7.0));
    float ax = smoothstep(-7.0, 3.0, p.y) * smoothstep(60.0, 48.0, p.y);
    float front = smoothstep(0.42, 0.86, face), wide = smoothstep(0.18, 0.85, face);
    float o2 = max(od2, 0.0), k1 = exp(-pow(o2 / 0.85, 1.3)) * front, k2 = exp(-o2 / 4.6) * front, k3 = exp(-o2 / 12.5) * wide * smoothstep(0.6, 3.0, o2);
    vec3 e2 = vec3(1.0, 0.86, 0.80) * k1 * 2.0 + vec3(1.0, 0.20, 0.40) * k2 * (0.8 + 0.5 * fl1) * 0.36 + vec3(0.60, 0.20, 0.85) * k3 * (0.7 + 0.6 * fl1) * 0.030;
    // the sheet tears off the skirt and trails as a ribbon
    float bk = max(-dot(p, fp), 0.0), ry = p.y + 1.5 + bk * (drift + 0.32);
    float rib = exp(-pow(ry / (1.0 + bk * 0.05), 2.0)) * exp(-pow(dot(p, lat) / (3.4 + bk * 0.04), 4.0)) * exp(-bk / 17.0) * smoothstep(-3.0, 2.0, bk + 3.0 * front) * (0.6 + 0.8 * fl2);
    e2 += vec3(1.0, 0.36, 0.46) * rib * 0.8;
    float h3 = uHot * uHot * step(-0.35, od2);
    L += e2 * ax * h3 * dt * 0.62; od += (k1 * 0.05 + k2 * 0.003) * ax * h3 * dt;
    continue;
#endif
    float yend = smoothstep(-2.5, 1.0, p.y) * smoothstep(54.0, 50.0, p.y);
    float o = r - hr;
    // shock layer hugging the windward side
    float layer = exp(-pow((o - 0.55) / 0.75, 2.0)) * smoothstep(-0.25, 0.55, face) * yend;
    // luminous wake streaming off the edges
    float ahead = dot(p, fp), b = max(-ahead, 0.0), y0 = p.y + b * drift;
    float hw = hull(clamp(y0, 0.0, 52.0));
    float sl = dot(p, lat), e = abs(sl) - hw * 0.96;
    float yw = smoothstep(-3.0, 2.0, y0) * smoothstep(55.0, 47.0, y0);
    float n = n3(vec3(sl / 9.0, y0 / 11.0, (b - uTime * 150.0) / 60.0)) * 0.62 + n3(vec3(sl / 3.2, y0 / 3.6, (b - uTime * 190.0) / 24.0)) * 0.38;
    float behind = smoothstep(1.5, -1.5, ahead);
    float wake = exp(-pow(e / (0.7 + b * 0.05), 2.0)) * exp(-b / 15.0) * yw * smoothstep(0.40, 0.85, n) * behind;
    wake += 0.10 * exp(-pow(sl / (hw + 0.5 + b * 0.04), 4.0)) * exp(-b / 20.0) * smoothstep(3.0, 9.0, b) * yw * smoothstep(0.45, 0.85, n);
    float h2 = uHot * uHot;
    vec3 c1 = mix(vec3(1.0, 0.20, 0.10), vec3(1.0, 0.62, 0.46), uHot), c2 = mix(vec3(0.95, 0.20, 0.22), vec3(0.98, 0.42, 0.62), n);
    L += (c1 * layer * (0.7 + 0.6 * n) * 3.4 + c2 * wake * 1.5) * h2 * dt * 0.4;
    od += (layer * 0.10 + wake * 0.012) * h2 * dt;
  }
  oCol = vec4(L, 1.0 - exp(-od));
}`;

/** Re-entry glow around the ship. */
export class Plasma {
  readonly mesh: Mesh;
  private readonly m: ShaderMaterial;
  private readonly inv = new Matrix4(); private readonly tr = new Matrix4(); private readonly one = new Vector3(1, 1, 1);
  constructor(shared: Record<string, IUniform>) {
    this.m = new ShaderMaterial({
      glslVersion: GLSL3, vertexShader: VOL_VERT, fragmentShader: PLASMA_FRAG, side: BackSide, depthTest: false, depthWrite: false,
      transparent: true, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...shared, uToLocal: { value: this.inv }, uCamL: { value: new Vector3() }, uCamW: { value: new Vector3() }, uBoxA: { value: new Vector3(-30, -28, -52) }, uBoxB: { value: new Vector3(30, 80, 34) }, uSteps: { value: 40 }, uFlow: { value: new Vector3(0, 0, 1) }, uHot: { value: 0 } },
    });
    this.mesh = new Mesh(new BoxGeometry(60, 108, 86), this.m);
    this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 1;
  }
  setExtreme(on: boolean) { toggle(this.m, on); }
  update(hot: number, base: Vector3, q: Quaternion, flowBody: Vector3, cam: Vector3, steps: number) {
    this.mesh.visible = hot > 0.06;
    if (!this.mesh.visible) return;
    const u = this.m.uniforms;
    u.uHot.value = Math.min(hot, 1.1); u.uFlow.value.copy(flowBody); u.uSteps.value = Math.round(steps * 1.3);
    this.tr.compose(base, q, this.one); this.inv.copy(this.tr).invert();
    u.uCamL.value.copy(cam).applyMatrix4(this.inv); u.uCamW.value.copy(cam);
    this.mesh.quaternion.copy(q); this.mesh.position.set(0, 26, -9).applyQuaternion(q).add(base);
    this.mesh.updateMatrixWorld();
  }
}

const PART_VERT = /* glsl */ `
in vec3 iPos; in vec4 iCol; in vec4 iMisc; // misc: size, heat, rotation, seed
out vec2 vQ; out vec4 vC; out vec4 vM; out float vD; out vec3 vR;
void main() {
  vec4 v = viewMatrix * vec4(iPos, 1.0);
  float c = cos(iMisc.z), s = sin(iMisc.z);
  vec2 o = mat2(c, s, -s, c) * position.xy * iMisc.x;
  v.xy += o; vQ = position.xy; vC = iCol; vM = iMisc; vD = -v.z;
  vR = (vec4(position.xy, 0.0, 0.0) * viewMatrix).xyz;
  gl_Position = projectionMatrix * v;
}`;
const PART_FRAG = /* glsl */ `
precision highp float; precision highp sampler3D;
in vec2 vQ; in vec4 vC; in vec4 vM; in float vD; in vec3 vR; out vec4 oCol;
uniform sampler2D tDepth; uniform sampler3D tNoise3; uniform vec2 uRes, uNF; uniform float uTime;
uniform vec3 uSunC, uAmbC, uSunD, uFireRel, uFireC;
#ifdef EXTREME
uniform sampler2D tSt, tStD; uniform float uSteamOn;
#endif
void main() {
  float r = length(vQ); if (r > 1.0) discard;
  float z = textureLod(tDepth, gl_FragCoord.xy / uRes, 0.0).r;
  float vz = z >= 1.0 ? 1e9 : uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x));
  float soft = clamp((vz - vD) / max(vM.x * 0.6, 0.2), 0.0, 1.0);
  soft *= smoothstep(0.0, 1.0, (vD - uNF.x) / max(vM.x * 0.7, 0.5));
  float n = textureLod(tNoise3, vec3(vQ * 0.32 + vM.w * 7.0, vM.w * 3.0 + uTime * 0.03), 0.0).r;
  float n2 = textureLod(tNoise3, vec3(vQ * 0.8 + vM.w * 3.0, vM.w * 5.0 - uTime * 0.05), 0.0).g;
  float a = smoothstep(1.0, 0.15, r + (0.62 - n) * 1.1 + (0.5 - n2) * 0.35) * vC.a * soft;
#ifdef EXTREME
  if (uSteamOn > 0.5) { vec2 su = gl_FragCoord.xy / uRes; a *= 1.0 - textureLod(tSt, su, 0.0).a * smoothstep(-10.0, 10.0, vD - textureLod(tStD, su, 0.0).r * 1000.0); }
#endif
  if (a < 0.002) discard;
  float front = sqrt(max(1.0 - r * r, 0.0));
  float lit = 0.5 + 0.5 * dot(normalize(vR + 1e-4), uSunD);
  vec3 c = vC.rgb * (uSunC * (0.25 + 0.75 * lit) * 0.32 + uAmbC * 0.33) * (0.65 + 0.5 * n) * (0.75 + 0.25 * front);
  c += vC.rgb * uFireC * 0.02;
  float h = vM.y;
  vec3 fire = mix(vec3(1.0, 0.16, 0.03), vec3(1.0, 0.72, 0.36), clamp(h * 1.2 + n - 0.7, 0.0, 1.0)) * h * h * 55.0 * smoothstep(0.35, 0.75, n * 0.7 + h * 0.5);
  oCol = vec4(c * a + fire * a, a * (1.0 - 0.55 * clamp(h, 0.0, 1.0)));
}`;

export interface Puff {
  pos: Vector3; vel: Vector3; size: number; grow: number; life: number;
  color: [number, number, number]; alpha: number; heat?: number; cool?: number; drag?: number; rise?: number;
}

/** Camera-facing puffs simulated on the CPU in the tower frame. */
export class Particles {
  readonly mesh: Mesh;
  readonly m: ShaderMaterial;
  private readonly n: number;
  private readonly d: Float64Array; // px py pz vx vy vz age life size grow r g b a heat cool drag rise rot seed
  private static readonly S = 20;
  private next = 0;
  private readonly g = new InstancedBufferGeometry();
  private readonly pos: InstancedBufferAttribute; private readonly col: InstancedBufferAttribute; private readonly misc: InstancedBufferAttribute;
  readonly wind = new Vector3();
  private order: { i: number; z: number }[] = [];

  constructor(max: number, shared: Record<string, IUniform>) {
    this.n = max; this.d = new Float64Array(max * Particles.S);
    const q = new PlaneGeometry(2, 2);
    this.g.index = q.index; this.g.setAttribute('position', q.attributes.position);
    const mk = (k: number) => { const a = new InstancedBufferAttribute(new Float32Array(max * k), k); a.setUsage(DynamicDrawUsage); return a; };
    this.pos = mk(3); this.col = mk(4); this.misc = mk(4);
    this.g.setAttribute('iPos', this.pos); this.g.setAttribute('iCol', this.col); this.g.setAttribute('iMisc', this.misc);
    this.m = new ShaderMaterial({
      glslVersion: GLSL3, vertexShader: PART_VERT, fragmentShader: PART_FRAG, depthTest: false, depthWrite: false, transparent: true,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...shared, uSunC: { value: new Vector3() }, uAmbC: { value: new Vector3() }, uSunD: { value: new Vector3(0, 1, 0) }, uFireRel: { value: new Vector3() }, uFireC: { value: new Vector3() } },
    });
    this.mesh = new Mesh(this.g, this.m);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 3;
  }
  setExtreme(on: boolean) { toggle(this.m, on); }
  clear() { this.d.fill(0); }
  emit(p: Puff) {
    const S = Particles.S, o = this.next * S, d = this.d;
    this.next = (this.next + 1) % this.n;
    d[o] = p.pos.x; d[o + 1] = p.pos.y; d[o + 2] = p.pos.z; d[o + 3] = p.vel.x; d[o + 4] = p.vel.y; d[o + 5] = p.vel.z;
    d[o + 6] = 0; d[o + 7] = p.life; d[o + 8] = p.size; d[o + 9] = p.grow;
    d[o + 10] = p.color[0]; d[o + 11] = p.color[1]; d[o + 12] = p.color[2]; d[o + 13] = p.alpha;
    d[o + 14] = p.heat ?? 0; d[o + 15] = p.cool ?? 1; d[o + 16] = p.drag ?? 0.6; d[o + 17] = p.rise ?? 0;
    d[o + 18] = Math.random() * 6.283; d[o + 19] = Math.random();
  }
  update(dt: number, origin: Vector3, cam: Vector3, fwd: Vector3) {
    const S = Particles.S, d = this.d, W = this.wind, ord = this.order;
    ord.length = 0;
    for (let i = 0; i < this.n; i++) {
      const o = i * S;
      if (d[o + 7] <= 0) continue;
      d[o + 6] += dt;
      if (d[o + 6] >= d[o + 7]) { d[o + 7] = 0; continue; }
      const k = Math.exp(-d[o + 16] * dt);
      d[o + 3] = W.x + (d[o + 3] - W.x) * k; d[o + 4] = d[o + 4] * k + d[o + 17] * dt; d[o + 5] = W.z + (d[o + 5] - W.z) * k;
      d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
      if (d[o + 1] < 0.5) { d[o + 1] = 0.5; if (d[o + 4] < 0) d[o + 4] *= -0.12; }
      d[o + 8] += d[o + 9] * dt; d[o + 14] *= Math.exp(-dt * d[o + 15]);
      ord.push({ i, z: (d[o] - cam.x) * fwd.x + (d[o + 1] - cam.y) * fwd.y + (d[o + 2] - cam.z) * fwd.z });
    }
    ord.sort((a, b) => b.z - a.z);
    const P = this.pos.array as Float32Array, C = this.col.array as Float32Array, M = this.misc.array as Float32Array;
    ord.forEach(({ i }, k) => {
      const o = i * S, a = d[o + 6] / d[o + 7];
      P[k * 3] = d[o] - origin.x; P[k * 3 + 1] = d[o + 1] - origin.y; P[k * 3 + 2] = d[o + 2] - origin.z;
      C[k * 4] = d[o + 10]; C[k * 4 + 1] = d[o + 11]; C[k * 4 + 2] = d[o + 12];
      C[k * 4 + 3] = d[o + 13] * Math.min(1, a * 9) * (1 - a) ** 1.3;
      M[k * 4] = d[o + 8]; M[k * 4 + 1] = d[o + 14]; M[k * 4 + 2] = d[o + 18]; M[k * 4 + 3] = d[o + 19];
    });
    this.g.instanceCount = ord.length;
    this.mesh.visible = ord.length > 0;
    this.pos.needsUpdate = this.col.needsUpdate = this.misc.needsUpdate = true;
  }
}
