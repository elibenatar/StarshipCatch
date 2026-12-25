import { BackSide, BoxGeometry, CustomBlending, GLSL3, Matrix4, Mesh, OneFactor, OneMinusSrcAlphaFactor, Quaternion, ShaderMaterial, Vector3, type IUniform } from 'three';
import type { EngineDef } from '../../sim/specs.ts';
import { VOL_HEAD, VOL_VERT } from '../fx.ts';

/** Volumetric effects for the Ultra tier. Same interfaces as the standard ones in ../fx.ts, so the view can drive either. */

const PLUME = (n: number) => /* glsl */ `
#define EXTREME 1
${VOL_HEAD}
uniform float uE[${n}];
uniform vec3 uRing[3]; // radius, count, first index
uniform float uAfter, uVac, uWrap, uPower, uRc, uSeed, uNear, uExpand, uOn;
uniform vec3 uSunL, uSunB; // sunlight at the vehicle and its direction in body axes
#define TAU 6.2831853
float engine(int k, vec2 q, out float lvl) {
  vec3 r = uRing[k]; float st = TAU / r.y, a = atan(q.x, q.y) - (k == 0 ? uSeed : 0.0), i = mod(floor(a / st + 0.5), r.y);
  lvl = uE[int(r.z + i + 0.5)];
  float c = i * st + (k == 0 ? uSeed : 0.0);
  return length(q - r.x * vec2(sin(c), cos(c)));
}
float hgp(float c, float g) { float k = 1.0 - g * g; return k * 0.0796 / pow(1.0 + g * g - 2.0 * g * c, 1.5); }

// Air is thick: the jets stay together as separate streams, ring with shock cells, then burn out in a ragged tail.
void dense(vec2 q, float s, float w, inout vec3 em, inout float ab) {
  float Lj = mix(46.0, 82.0, uPower) / (1.0 + uWrap * 0.9);
  float w1 = n3(vec3(q / 11.0, (s - uTime * 120.0) / 30.0)), w2 = n3(vec3(q.yx / 3.1 + 0.4, (s - uTime * 150.0) / 9.0)), w3 = n3(vec3(q / 1.15, (s - uTime * 175.0) / 3.6));
  vec2 sway = (vec2(n3(vec3(0.2, 0.7, (s - uTime * 95.0) / 52.0)), n3(vec3(0.8, 0.1, (s - uTime * 95.0) / 47.0))) - 0.55) * smoothstep(12.0, 70.0, s) * 5.5;
  float mixIn = smoothstep(5.0, Lj * 0.6, s);
  for (int k = 0; k < 3; k++) {
    if (uRing[k].y < 1.0) continue;
    float lv, d = engine(k, q + sway, lv);
    if (lv < 0.03) continue;
    // under-expanded flow swells and pinches once per shock cell; the cells lengthen as the pressure outside falls
    float cell = 3.15 * sqrt(0.45 + 0.7 * lv) * uExpand, ph = fract(s / cell), damp = exp(-s / (26.0 * uExpand));
    float rj = (0.62 * (1.0 + 0.10 * (uExpand - 1.0)) + s * 0.012 + 0.00042 * s * s) * (1.0 - 0.13 * cos(TAU * ph) * damp);
    float edge = d + (w2 - 0.5) * (0.08 + s * 0.060) + (w3 - 0.5) * (0.05 + s * 0.028);
    float body = smoothstep(rj * 1.10, rj * 0.55, edge), x = edge / rj;
    float fray = smoothstep(Lj * (0.70 + 0.55 * w1), Lj * 0.20, s + (w2 - 0.5) * s * 0.85);
    // each diamond: oblique shocks closing to a bright disc, then a hot core fading downstream of it
    float tri = abs(2.0 * ph - 1.0), oblique = exp(-pow((x - tri * 0.80) * 7.0, 2.0)) * step(0.02, tri);
    float disc = exp(-pow((ph - 0.5) * cell / 0.17, 2.0)) * smoothstep(0.62, 0.30, x), after = step(0.5, ph) * exp(-(ph - 0.5) * 5.5) * smoothstep(0.50, 0.05, x);
    float shock = (disc * 1.0 + after * 0.42 + oblique * 0.13) * damp;
    float rim = smoothstep(0.50, 0.98, x) * body;
    // clear violet from burnt methane, going pink and then salmon where air gets in and the rest burns
    vec3 c = mix(vec3(0.62, 0.55, 1.0), vec3(1.0, 0.46, 0.50), mixIn); c = mix(c, vec3(1.0, 0.40, 0.36), rim * (0.25 + 0.55 * mixIn));
    float m = body * fray * (0.35 + 0.65 * lv) * w;
    em += c * m * (3.0 + 15.0 * exp(-s / 3.4) + 1.5 * rim * mixIn * smoothstep(0.35, 0.75, w3)) + mix(vec3(0.95, 0.90, 1.0), vec3(1.0, 0.86, 0.74), mixIn) * shock * fray * lv * w * 34.0;
    ab += m * 0.17;
  }
  float R = uRc + 0.6 + s * 0.055, rr = length(q), h = exp(-pow(rr / R, 2.0) * 1.7) * smoothstep(0.38, 0.8, w1 * 0.7 + w2 * 0.3) * smoothstep(Lj * 1.15, Lj * 0.2, s) * uPower * w;
  em += vec3(1.0, 0.42, 0.34) * h * 0.55; ab += h * 0.022;
}

// Air is gone: each jet balloons, neighbours collide in bright sheets, and the whole bundle opens into a
// feathered bell many times wider than the vehicle, lit from inside by the engines and outside by the sun.
void thin(vec2 q, float s, vec3 rd, float w, inout vec3 em, inout float ab) {
  float open = mix(0.16, 1.12, uVac * uVac), z0 = uRc / tan(open * 0.80), z = s + z0, rr = length(q);
  float th = atan(rr, z), u = th / open; if (u > 1.25) return;
  float rad = length(vec2(rr, z)) / z0, az = atan(q.x, q.y);
  // gas leaves the lip in filaments that keep their bearing as they rush outwards
  vec2 dir = vec2(sin(az), cos(az)); float lg = log(rad + 0.001);
  float f1 = n3(vec3(dir * 1.35, lg * 0.55 - uTime * 1.3 + u * 0.8)), f2 = n3(vec3(dir * 3.6 + u * 0.9, lg * 0.9 - uTime * 2.1)), f3 = n3(vec3(dir * 9.0, lg * 1.4 - uTime * 3.2 + u * 3.0));
  float fil = 0.35 + 1.05 * smoothstep(0.28, 0.80, f1 * 0.45 + f2 * 0.35 + f3 * 0.28);
  float petals = 1.0 + 0.30 * cos(az * uOn) * exp(-lg * 1.1) * smoothstep(0.1, 0.5, u);
  float feather = smoothstep(1.14, 0.35, u + (f2 - 0.5) * 0.42 * smoothstep(0.0, 1.0, lg));
  float core = pow(max(cos(min(u, 1.0) * 1.5708), 0.0), 1.55), shell = exp(-pow((u - 0.78 - (f1 - 0.5) * 0.30) / 0.15, 2.0));
  float fall = 1.0 / (rad * rad);
  float dens = (core * 1.0 + shell * 0.30) * feather * fil * petals * fall * uPower * w;
  // recombination glow: near-white at the lip, through lilac to a deep blue as it cools
  // dissolve well inside the box that bounds the march
  float room = smoothstep(1.0, 0.62, rr / uBoxB.x) * smoothstep(1.0, 0.55, s / -uBoxA.y) * exp(-s / 125.0); dens *= room;
  vec3 c = mix(vec3(1.0, 0.88, 0.94), vec3(0.42, 0.52, 1.0), smoothstep(0.0, 1.5, lg)); c = mix(c, vec3(0.20, 0.32, 0.95), smoothstep(1.2, 2.8, lg));
  em += c * dens * 11.0;
  // spent gas and ice haze in full sun
  float mu = dot(rd, uSunB), tail = (core * 0.55 + shell * 0.65) * feather * fil / (rad + 0.4) * uPower * w * room;
  em += uSunL * tail * (hgp(mu, 0.62) * 0.75 + 0.05) * 0.038;
  ab += dens * 0.030 + tail * 0.00045;
  // individual jets while they are still distinct
  if (s < 120.0) for (int k = 0; k < 3; k++) {
    if (uRing[k].y < 1.0) continue;
    float lv, d = engine(k, q, lv); if (lv < 0.03) continue;
    float rj = 0.55 + s * mix(0.05, 0.40, uVac), g = exp(-d * d / (rj * rj) * 2.3) * pow(0.55 / rj, 1.35) * lv * w * smoothstep(120.0, 12.0, s);
    float cl = fract(s / (4.4 * uExpand) + 0.05), kn = exp(-pow((cl - 0.5) * 7.0, 2.0)) * (1.0 - smoothstep(0.25, 0.8, uVac)) * exp(-s / 40.0);
    em += (mix(vec3(0.90, 0.78, 1.0), vec3(0.62, 0.70, 1.0), smoothstep(2.0, 24.0, s)) * 15.0 + vec3(1.0, 0.92, 0.95) * kn * 26.0) * g; ab += g * 0.05;
    // the seam where two neighbours meet
    float a = atan(q.x, q.y) - (k == 0 ? uSeed : 0.0), sm = abs(fract(a / TAU * uRing[k].y) - 0.5);
    em += vec3(0.80, 0.80, 1.0) * exp(-pow((0.5 - sm) * rr * TAU / uRing[k].y / (0.22 + s * 0.02), 2.0)) * exp(-pow((rr - uRing[k].x) / (0.5 + s * 0.30), 2.0)) * smoothstep(1.0, 6.0, s) * exp(-s / 16.0) * uPower * w * 1.6;
  }
}

void main() {
  vec3 rd = normalize(vL - uCamL), rdW = normalize(vW - uCamW);
  float t0, t1; if (!span(rd, t0, t1)) discard;
  t1 = min(t1, sceneDist(rdW)); if (t1 <= t0) discard;
  // Spend samples where the light is: spaced evenly by angle as seen from the brightest nearby point of the axis.
  float b = rd.y, den = max(1.0 - b * b, 1e-4), tn = (-dot(uCamL.xz, rd.xz)) / den; // nearest approach to the axis
  float sn = clamp(-(uCamL.y + b * tn), 0.5, mix(60.0, 14.0, uVac)); vec3 foc = vec3(0.0, -sn, 0.0);
  float tc = clamp(dot(foc - uCamL, rd), t0, t1), D = max(length(uCamL + rd * tc - foc), 1.2 + uRc * 0.35) * mix(1.0, 1.6, uVac);
  float aa = atan((t0 - tc) / D), ab1 = atan((t1 - tc) / D);
  float jit = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399), tp = t0;
  vec3 L = vec3(0.0); float T = 1.0, tIn = -1.0;
  float wT = smoothstep(0.12, 0.40, uVac), wD = 1.0 - smoothstep(0.16, 0.44, uVac);
  for (int i = 0; i < uSteps; i++) {
    float te = tc + D * tan(mix(aa, ab1, float(i + 1) / float(uSteps))), dt = te - tp, t = tp + dt * jit; tp = te;
    vec3 p = uCamL + rd * t; float s = -p.y; vec2 q = p.xz; vec3 em = vec3(0.0); float ab = 0.0;
    if (s > 0.0) { if (wD > 0.0) dense(q, s, wD, em, ab); if (wT > 0.0) thin(q, s, rd, wT, em, ab); }
    if (uAfter > 0.01 && s > -1.5 && s < 26.0) {
      float a1 = n3(vec3(q / 3.4 + 0.2, (s - uTime * 11.0) / 6.0)), a2 = n3(vec3(q.yx / 1.3, (s - uTime * 15.0) / 2.6));
      vec2 lean = (vec2(n3(vec3(0.3, 0.1, uTime * 0.21 + s * 0.02)), n3(vec3(0.9, 0.5, uTime * 0.17 + s * 0.02))) - 0.55) * s * 0.7;
      float fl = exp(-dot(q + lean, q + lean) / 5.5) * smoothstep(0.50, 0.72, a1 * 0.6 + a2 * 0.4 + 0.10 * uAfter) * smoothstep(-1.5, 1.0, s) * smoothstep(26.0 * uAfter, 3.0, s + a1 * 7.0) * uAfter;
      em += mix(vec3(1.0, 0.22, 0.04), vec3(1.0, 0.66, 0.26), a2) * fl * 24.0; ab += fl * 0.7;
    }
    if (uWrap > 0.01) {
      // supersonic retropropulsion: a blunt fireball that folds back round the hull
      float y = p.y, up = max(y, 0.0), rr = length(q), o = rr - 4.6;
      float n = n3(vec3(q / 9.0, (y - uTime * 80.0) / 26.0)) * 0.6 + n3(vec3(q / 3.4, (y - uTime * 105.0) / 9.0)) * 0.28 + n3(vec3(q / 1.2, (y - uTime * 130.0) / 3.4)) * 0.12;
      float sh = exp(-pow(max(o, 0.0) / (1.1 + up * 0.10 + 1.3 * uWrap), 2.0)) * exp(-up / (4.0 + 12.0 * uWrap)) * smoothstep(-9.0, 0.0, y), d = sh * smoothstep(0.42, 0.75, n + 0.12 * uWrap) * uWrap * uPower;
      em += mix(vec3(1.0, 0.27, 0.07), vec3(1.0, 0.72, 0.46), d) * d * 6.5; ab += d * 0.14;
    }
    if (tIn < 0.0 && ab > 0.004) tIn = t;
    L += T * em * dt * 0.36; T *= exp(-ab * dt); if (T < 0.02) break;
  }
  L *= uNear; float vl = veil(tIn < 0.0 ? t0 : tIn);
  oCol = vec4(min(L, vec3(900.0)) * vl, (1.0 - T) * vl);
}`;

const volume = (frag: string, uniforms: Record<string, IUniform>) => new ShaderMaterial({
  glslVersion: GLSL3, vertexShader: VOL_VERT, fragmentShader: frag, side: BackSide, depthTest: false, depthWrite: false, transparent: true,
  blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, uniforms,
});
const one = new Vector3(1, 1, 1);

/** A box-bounded volume carried by a vehicle. */
class Carried {
  readonly mesh: Mesh; protected readonly m: ShaderMaterial;
  private readonly inv = new Matrix4(); private readonly tr = new Matrix4(); private readonly qi = new Quaternion();
  constructor(frag: string, shared: Record<string, IUniform>, own: Record<string, IUniform>, order: number) {
    this.m = volume(frag, { ...shared, uToLocal: { value: this.inv }, uCamL: { value: new Vector3() }, uCamW: { value: new Vector3() }, uBoxA: { value: new Vector3() }, uBoxB: { value: new Vector3() }, uSteps: { value: 40 }, uSunB: { value: new Vector3(0, 1, 0) }, uSunL: { value: new Vector3() }, ...own });
    this.mesh = new Mesh(new BoxGeometry(1, 1, 1), this.m);
    this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = order;
  }
  /** Broad, soft shapes are drawn at half size; small sharp ones at full. */
  protected soft(on: boolean) { this.mesh.layers.set(on ? 1 : 0); }
  protected place(base: Vector3, q: Quaternion, cam: Vector3, a: [number, number, number], b: [number, number, number]) {
    const u = this.m.uniforms;
    u.uBoxA.value.set(...a); u.uBoxB.value.set(...b);
    this.tr.compose(base, q, one); this.inv.copy(this.tr).invert();
    u.uCamL.value.copy(cam).applyMatrix4(this.inv); u.uCamW.value.copy(cam);
    this.mesh.quaternion.copy(q); this.mesh.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2).applyQuaternion(q).add(base);
    this.mesh.scale.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); this.mesh.updateMatrixWorld();
  }
  /** Sunlight reaching the vehicle, and the way to the sun in world axes. */
  sun(light: Vector3, dir: Vector3, q: Quaternion) { this.m.uniforms.uSunL.value.copy(light); this.m.uniforms.uSunB.value.copy(dir).applyQuaternion(this.qi.copy(q).invert()); }
}

export class UltraPlume extends Carried {
  after = 0;
  constructor(private readonly defs: EngineDef[], shared: Record<string, IUniform>, radius: [number, number, number]) {
    const count = [0, 0, 0]; for (const d of defs) count[d.ring]++;
    const first = [0, count[0], count[0] + count[1]];
    super(PLUME(defs.length), shared, {
      uE: { value: new Array(defs.length).fill(0) }, uRing: { value: [0, 1, 2].map((k) => new Vector3(radius[k], count[k], first[k])) },
      uVac: { value: 0 }, uWrap: { value: 0 }, uPower: { value: 0 }, uRc: { value: 2 }, uSeed: { value: Math.atan2(defs[0].x, defs[0].z) }, uNear: { value: 1 }, uAfter: { value: 0 }, uExpand: { value: 1 }, uOn: { value: 3 },
    }, 2);
  }
  update(levels: number[], base: Vector3, q: Quaternion, cam: Vector3, pressure: number, wrap: number, steps: number, gain = 1) {
    const u = this.m.uniforms; let sum = 0, rc = 1.5, on = 0;
    levels.forEach((l, i) => { sum += l; u.uE.value[i] = l; if (l > 0.1) rc = Math.max(rc, [1.7, 3.1, 4.7][this.defs[i].ring]); if (l > 0.05) on++; });
    this.mesh.visible = sum > 0.02 || this.after > 0.01;
    if (!this.mesh.visible) return;
    const vac = Math.min(1, Math.max(0, -Math.log10(Math.max(pressure, 0.01) / 101325) / 4.2)), n = on || 1;
    u.uAfter.value = this.after; u.uVac.value = vac; u.uWrap.value = wrap; u.uPower.value = Math.min(1, sum / n) * (n >= 13 ? 1 : n >= 3 ? 0.8 : 0.62); u.uRc.value = rc; u.uSteps.value = steps; u.uNear.value = gain;
    this.soft(vac > 0.13); u.uExpand.value = Math.min(2.6, (101325 / Math.max(pressure, 9000)) ** 0.4); u.uOn.value = Math.max(3, Math.min(n, 13) - 3 || 3);
    const L = vac > 0.14 ? 130 + 260 * Math.min(1, (vac - 0.14) * 1.6) : 130, open = 0.16 + 0.96 * vac * vac, W = Math.max(rc + 9, vac > 0.14 ? Math.min(rc + L * Math.tan(Math.min(open, 0.95)) * 0.9, 380) : 0, wrap > 0 ? 20 + 22 * wrap : 0), H = wrap > 0.01 ? 45 : 0.5;
    this.place(base, q, cam, [-W, -L, -W], [W, H, W]);
  }
}

const PLASMA = /* glsl */ `
${VOL_HEAD}
uniform vec3 uFlow; uniform float uHot, uGain; uniform vec3 uSunL, uSunB;
float hull(float y) { float t = clamp((y - 37.6) / 14.5, 0.0, 1.0); return 4.5 * pow(max(1.0 - pow(t, 2.05), 0.0), 0.62); }
void main() {
  vec3 rd = normalize(vL - uCamL), rdW = normalize(vW - uCamW);
  float t0, t1; if (!span(rd, t0, t1)) discard;
  t1 = min(t1, sceneDist(rdW)); if (t1 <= t0) discard;
  // samples gathered towards the hull's axis, where the layer is thin and bright
  float den = max(1.0 - rd.y * rd.y, 1e-4), tc = clamp(-dot(uCamL.xz, rd.xz) / den, t0, t1), D = max(length(uCamL.xz + rd.xz * tc), 4.0) + 5.0;
  float a0 = atan((t0 - tc) / D), a1 = atan((t1 - tc) / D), jit = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399), tp = t0;
  vec3 L = vec3(0.0); float od = 0.0;
  vec3 fp = normalize(uFlow - vec3(0.0, uFlow.y, 0.0)), lat = normalize(cross(vec3(0.0, 1.0, 0.0), fp)); float drift = uFlow.y / max(length(uFlow.xz), 0.25), h3 = uHot * uHot;
  float flick = 0.86 + 0.28 * n3(vec3(uTime * 0.9, 0.3, 0.7));
  for (int i = 0; i < uSteps; i++) {
    float te = tc + D * tan(mix(a0, a1, float(i + 1) / float(uSteps))), dt = te - tp, t = tp + dt * jit; tp = te;
    vec3 p = uCamL + rd * t; float r = length(p.xz), face = dot(p.xz / max(r, 0.01), fp.xz), side = dot(p.xz, lat.xz) / max(r, 0.01);
    vec2 qe = vec2(r - hull(clamp(p.y, 0.0, 51.5)), max(-p.y, p.y - 52.0));
    float o = length(max(qe, vec2(0.0))) + min(max(qe.x, qe.y), 0.0); if (o < -0.35) continue;
    float o2 = max(o, 0.0), ax = smoothstep(-6.0, 3.0, p.y) * smoothstep(60.0, 48.0, p.y);
    // gas splits on the stagnation line and streams round both flanks: streaks follow it
    float run = atan(side, face) * 5.5;
    float wv = n3(vec3(p.y / 9.0, run / 12.0, 0.2)) * 3.0, st1 = n3(vec3((p.y + wv) / 1.25, (run * sign(side) - uTime * 9.0) / 17.0, o2 / 7.0)), st2 = n3(vec3((p.y + wv) / 0.42 + 0.3, (run * sign(side) - uTime * 14.0) / 13.0, 0.4)), big = n3(vec3(p.y / 14.0 + uTime * 0.35, run / 16.0, o2 / 12.0 - uTime * 0.5));
    float front = smoothstep(0.10, 0.80, face), wide = smoothstep(-0.12, 0.70, face), streak = 0.62 + 0.80 * smoothstep(0.35, 0.75, st1 * 0.5 + st2 * 0.5);
    // thin sheet: faint looked through, blinding looked along
    float k1 = exp(-pow(o2 / 0.55, 1.2)) * front, k2 = exp(-o2 / 2.6) * front, k3 = exp(-o2 / 8.5) * wide * smoothstep(0.3, 2.6, o2);
    float room = smoothstep(24.0, 2.0, o2); k2 *= room; k3 *= room; // gone before the box that bounds the march
    // a sheet of glowing gas is seen edge-on at the limb and through its thinnest side face-on
    float graze = 1.0 - abs(dot(rd.xz, p.xz) / max(r, 0.01)), limb = mix(0.16, 1.0, graze * graze); k1 *= mix(0.55, 1.15, graze); k2 *= limb; k3 *= limb;
    float ends = 1.0 + 1.3 * smoothstep(41.0, 51.0, p.y) + 0.6 * smoothstep(5.0, 0.0, p.y);
    vec3 e = mix(vec3(1.0, 0.46, 0.26), vec3(1.0, 0.84, 0.76), uHot * 0.8) * k1 * streak * (0.40 + 0.95 * face * face) * 0.70 * ends + mix(vec3(1.0, 0.34, 0.24), vec3(1.0, 0.30, 0.62), smoothstep(0.0, 2.5, o2)) * k2 * (0.35 + 1.0 * big) * mix(0.075, 0.29, smoothstep(0.3, 2.5, o2)) * ends + vec3(0.55, 0.20, 0.95) * k3 * (0.35 + 1.1 * big) * 0.050;
    // from behind, the layer shows as a thin envelope round the whole outline
    float halo = exp(-o2 / 3.0) * smoothstep(-1.15, 0.1, face) * graze * graze * (0.4 + 1.0 * big); e += vec3(1.0, 0.36, 0.40) * halo * 0.095;
    // torn off the skirt and flap roots, drawn out down the wake and breaking up
    float bk = max(-dot(p, fp), 0.0), ry = p.y + 1.5 + bk * (drift + 0.32), n1 = n3(vec3(p.x / 5.0, p.y / 5.0, (p.z + uTime * 44.0) / 9.0)), n2 = n3(vec3(p.x / 1.7, p.y / 1.7, (p.z + uTime * 60.0) / 3.6));
    float rib = exp(-pow(ry / (1.2 + bk * 0.10), 2.0)) * exp(-pow(dot(p, lat) / (3.4 + bk * 0.10), 2.0)) * exp(-bk / 8.0) * smoothstep(5.5, 1.5, dot(p, fp)) * smoothstep(40.0, 16.0, bk) * smoothstep(-60.0, -34.0, p.y) * smoothstep(-3.0, 2.0, bk + 3.0 * front) * smoothstep(0.34 + bk * 0.006, 0.8, n1 * 0.6 + n2 * 0.4 + 0.12);
    float wake = exp(-pow(dot(p, lat) / (5.4 + bk * 0.07), 2.0)) * exp(-bk / 26.0) * smoothstep(3.5, 11.0, bk) * smoothstep(60.0, 30.0, bk) * smoothstep(0.30, 0.95, n3(vec3(p.xy / 15.0, (p.z + uTime * 44.0) / 34.0))) * ax; // only broad forms: this far out the march is coarse
    e *= ax; // the sheet ends with the hull; what trails from it does not
    e += vec3(1.0, 0.44, 0.40) * rib * 0.16 + vec3(1.0, 0.36, 0.50) * wake * 0.085;
    L += e * h3 * dt; od += (k1 * 0.05 + k2 * 0.003) * ax * h3 * dt;
  }
  oCol = vec4(L * flick * uGain, 1.0 - exp(-od));
}`;

export class UltraPlasma extends Carried {
  constructor(shared: Record<string, IUniform>) { super(PLASMA, shared, { uFlow: { value: new Vector3(0, 0, 1) }, uHot: { value: 0 }, uGain: { value: 1 } }, 1); this.soft(true); }
  update(hot: number, base: Vector3, q: Quaternion, flow: Vector3, cam: Vector3, steps: number, gain = 1) {
    this.mesh.visible = hot > 0.05; if (!this.mesh.visible) return;
    const u = this.m.uniforms; u.uGain.value = gain; u.uHot.value = Math.min(hot, 1.1); u.uFlow.value.copy(flow); u.uSteps.value = steps + 24;
    this.place(base, q, cam, [-28, -62, -72], [28, 74, 30]);
  }
}

const VAPOUR = /* glsl */ `
${VOL_HEAD}
uniform float uCone, uTrail; uniform vec3 uSunL, uSunB, uSkyL;
void main() {
  vec3 rd = normalize(vL - uCamL), rdW = normalize(vW - uCamW);
  float t0, t1; if (!span(rd, t0, t1)) discard;
  t1 = min(t1, sceneDist(rdW)); if (t1 <= t0) discard;
  float dt = (t1 - t0) / float(uSteps), t = t0 + dt * fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399), T = 1.0, sum = 0.0;
  for (int i = 0; i < uSteps; i++, t += dt) {
    vec3 p = uCamL + rd * t; float r = length(p.xz), d = 0.0;
    if (uCone > 0.01) {
      // air expanding past the grid fins drops below its dew point in a skirt that snaps shut behind
      float y = p.y - 61.5, rs = 4.9 + max(y, 0.0) * 0.62, w = n3(vec3(p.xz / 5.0, (p.y - uTime * 60.0) / 9.0)), w2 = n3(vec3(p.xz / 1.6 + 0.3, (p.y - uTime * 85.0) / 5.0)), g = 0.5 + 0.5 * n3(vec3(p.xz / 13.0, uTime * 2.3));
      d += uCone * g * exp(-pow((r - rs) / (0.45 + max(y, 0.0) * 0.16), 2.0)) * smoothstep(-0.6, 2.0, y) * smoothstep(10.0, 1.5, y + (w - 0.5) * 11.0) * smoothstep(0.30, 0.78, w * 0.6 + w2 * 0.4) * 0.30;
    }
    if (uTrail > 0.01 && p.y > 62.0) {
      // vortices off the fin tips, winding slowly as they stretch away
      float y = p.y - 65.0, a = y * 0.055 - uTime * 0.4;
      for (int k = 0; k < 3; k++) { float b = float(k) * 1.5707963 + (k == 2 ? 3.1415926 : 0.0) + a * 0.15; vec2 c = vec2(cos(b), -sin(b)) * (9.0 + 0.012 * y) + vec2(sin(a * 5.0 + float(k)), cos(a * 5.0 + float(k))) * 0.02 * y; float rr = 0.26 + y * 0.010; d += uTrail * exp(-dot(p.xz - c, p.xz - c) / (rr * rr)) * smoothstep(0.0, 2.0, y) * exp(-y / 26.0) * 0.24 * (0.5 + n3(vec3(c / 9.0, (y - uTime * 40.0) / 7.0))) * 0.9; }
    }
    float a = 1.0 - exp(-d * dt); sum += T * a; T *= 1.0 - a;
  }
  float mu = dot(rd, uSunB), ph = (1.0 - 0.36) * 0.0796 / pow(1.36 - 1.2 * mu, 1.5) + 0.05;
  oCol = vec4((uSunL * ph * 1.5 + uSkyL) * sum, sum);
}`;

/** Condensation: the shock-collar at transonic speed, and tip vortices in moist low air. */
export class Vapour extends Carried {
  constructor(shared: Record<string, IUniform>) { super(VAPOUR, shared, { uCone: { value: 0 }, uTrail: { value: 0 }, uSkyL: { value: new Vector3() } }, 2); this.soft(true); }
  update(cone: number, trail: number, sky: Vector3, base: Vector3, q: Quaternion, cam: Vector3) {
    this.mesh.visible = cone > 0.01 || trail > 0.01; if (!this.mesh.visible) return;
    const u = this.m.uniforms; u.uCone.value = cone; u.uTrail.value = trail; u.uSkyL.value.copy(sky); u.uSteps.value = 60;
    this.place(base, q, cam, [-22, 58, -22], [22, trail > 0.01 ? 150 : 78, 22]);
  }
}
