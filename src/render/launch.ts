import { BackSide, BoxGeometry, CustomBlending, GLSL3, Matrix4, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector3, type IUniform, type Quaternion } from 'three';
import { VOL_HEAD, VOL_VERT } from './fx.ts';

/** Effects only a fully fuelled stack makes: one long column of fire from all the engines, and ice and mist pouring off cold tanks. */

const COMMON = /* glsl */ `
${VOL_HEAD}
uniform vec3 uSunC, uAmbC, uSunB;
// the stretch of a ray inside a cone about the axis, radius r0 at y = 0 and growing by k for each metre down
bool cone(vec3 ro, vec3 rd, float r0, float k, inout float t0, inout float t1) {
  float R = r0 - k * ro.y, a = dot(rd.xz, rd.xz) - k * k * rd.y * rd.y, b = dot(ro.xz, rd.xz) + k * R * rd.y, c = dot(ro.xz, ro.xz) - R * R, d = b * b - a * c;
  if (abs(a) < 1e-6) return true;
  if (d < 0.0) return a < 0.0;
  d = sqrt(d); float x = (-b - d) / a, y = (-b + d) / a;
  if (a > 0.0) { t0 = max(t0, x); t1 = min(t1, y); }
  return t1 > t0;
}
float jitter() { return fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399); }
`;

const COLUMN = /* glsl */ `
${COMMON}
uniform float uPower, uThin, uLen, uNear;
void main() {
  vec3 rd = normalize(vL - uCamL), rdW = normalize(vW - uCamW);
  float t0, t1; if (!span(rd, t0, t1) || !cone(uCamL, rd, 7.5, 0.052, t0, t1)) discard;
  t1 = min(t1, sceneDist(rdW)); if (t1 <= t0) discard;
  float dt = (t1 - t0) / float(uSteps), t = t0 + dt * jitter(), T = 1.0, tIn = -1.0; vec3 L = vec3(0.0);
  for (int i = 0; i < uSteps; i++, t += dt) {
    vec3 p = uCamL + rd * t; float s = -p.y, f = s / uLen; if (s < 0.0) continue;
    vec2 sway = (vec2(n3(vec3(0.2, 0.7, (s - uTime * 95.0) / 88.0)), n3(vec3(0.8, 0.1, (s - uTime * 95.0) / 79.0))) - 0.5) * smoothstep(40.0, 260.0, s) * 15.0, q = p.xz + sway;
    float w1 = n3(vec3(q / 15.0, (s - uTime * 125.0) / 44.0)), w2 = n3(vec3(q.yx / 5.2 + 0.4, (s - uTime * 150.0) / 14.0)), w3 = n3(vec3(q / 1.9, (s - uTime * 170.0) / 5.0));
    // smooth where the jets have just joined, then boiling harder the further it goes
    float g = smoothstep(8.0, 130.0, s), R = 4.9 + s * 0.012 + 4.0 * smoothstep(60.0, uLen, s);
    float e = length(q) / R + ((w1 - 0.5) * 1.5 + (w2 - 0.5) * 1.35 + (w3 - 0.5) * 0.75) * g;
    float body = smoothstep(1.0, 0.62, e), heart = smoothstep(0.80, 0.10, e);
    float fire = body * smoothstep(1.0, 0.45, f + (w1 - 0.5) * 0.75 + (w2 - 0.5) * 0.25) * smoothstep(6.0, 52.0, s);
    // violet from the engines, pink as the leftover fuel finds air, then orange where it burns out sooty
    float tail = smoothstep(0.30, 0.82, f + (w2 - 0.5) * 0.3 + (0.5 - heart) * 0.16) * (1.0 - uThin * 0.92);
    vec3 c = mix(vec3(0.72, 0.60, 1.0), vec3(1.0, 0.47, 0.62), smoothstep(15.0, 120.0, s)); c = mix(c, vec3(1.0, 0.34, 0.52), uThin * 0.7); c = mix(c, vec3(1.0, 0.43, 0.13), tail);
    float hot = mix(1.0, 0.45, uThin) * (0.55 + 1.7 * heart * smoothstep(0.35, 0.7, w2 * 0.6 + w3 * 0.4)) * exp(-f * 1.1);
    vec3 em = c * fire * hot * 5.4 + vec3(1.0, 0.90, 0.86) * fire * heart * heart * (0.5 + 1.0 * smoothstep(0.4, 0.7, w2)) * exp(-f * 2.0) * mix(7.0, 0.6, uThin);
    // brown smoke, only where the fire has gone out
    float smoke = smoothstep(1.35, 0.5, e * 0.82) * smoothstep(0.42, 0.95, f) * smoothstep(1.0, 0.80, s / -uBoxA.y) * (1.0 - fire) * (1.0 - uThin);
    float ab = fire * mix(0.16, 0.05, uThin) + smoke * 0.020;
    em += vec3(0.50, 0.33, 0.17) * (uSunC * 0.055 + uAmbC * 0.09) * smoke * 0.10;
    if (tIn < 0.0 && ab > 0.004) tIn = t;
    L += T * em * uPower * dt * 0.36; T *= exp(-ab * uPower * dt); if (T < 0.02) break;
  }
  L *= uNear;
#ifdef EXTREME
  float vl = veil(tIn < 0.0 ? t0 : tIn); L *= vl; T = 1.0 - (1.0 - T) * vl;
#endif
  oCol = safe(vec4(L, 1.0 - T));
}`;

const MIST = /* glsl */ `
${COMMON}
uniform float uIce, uCone, uFall, uShoulder;
void main() {
  vec3 rd = normalize(vL - uCamL), rdW = normalize(vW - uCamW);
  float t0, t1, wide = uCone > 0.01 ? 17.0 : 8.6; if (!span(rd, t0, t1) || !cone(uCamL, rd, wide, 0.0, t0, t1)) discard;
  t1 = min(t1, sceneDist(rdW)); if (t1 <= t0) discard;
  float dt = (t1 - t0) / float(uSteps), t = t0 + dt * jitter(), T = 1.0; vec3 L = vec3(0.0);
  for (int i = 0; i < uSteps; i++, t += dt) {
    vec3 p = uCamL + rd * t; float r = length(p.xz), o = r - 4.5; if (o < -0.2) continue;
    vec2 n = p.xz / max(r, 0.01); float d = 0.0;
    if (uIce > 0.01 && p.y < 66.0) {
      // it clings near the top and billows out as it slides down the tank
      float far = smoothstep(66.0, 6.0, p.y), th = 0.35 + 3.3 * far * far;
      float a = n3(vec3(p.xz / 5.5, (p.y + uTime * uFall) / 13.0)), b = n3(vec3(p.xz / 1.7 + 0.3, (p.y + uTime * uFall * 1.1) / 4.2)), c = n3(vec3(p.xz / 0.6, (p.y + uTime * uFall * 1.2) / 1.5));
      float lump = a * 0.5 + b * 0.33 + c * 0.17;
      d += smoothstep(0.0, 0.16, lump - 0.38 - 0.34 * o / th) * smoothstep(66.0, 58.0, p.y) * smoothstep(1.0, 7.0, p.y) * uIce * mix(0.5, 1.5, far);
    }
    if (uCone > 0.01) for (int k = 0; k < 2; k++) {
      // damp air condenses in the low pressure behind each shoulder, up to a sharp shock
      float y0 = k == 0 ? uShoulder : 65.0, s = y0 - p.y, len = k == 0 ? 24.0 : 11.0; if (s < 0.0 || s > len) continue;
      float x = s / len, rim = 4.6 + 5.2 * sqrt(max(x, 0.0)) * (k == 0 ? 1.0 : 0.7), v = n3(vec3(n * 1.3, s / 7.0 - uTime * 1.5)) * 0.6 + n3(vec3(n * 4.0, s / 2.0 - uTime * 3.0)) * 0.4;
      d += exp(-sq((r - rim) / (0.5 + 1.6 * x))) * smoothstep(0.0, 0.3, x) * smoothstep(1.0, 0.55, x + (v - 0.5) * 0.7) * uCone * smoothstep(0.30, 0.75, v) * 0.42;
    }
    if (d <= 0.001) continue;
    float lit = 0.5 + 0.5 * dot(vec3(n.x, 0.0, n.y), uSunB); lit = mix(0.12, 1.0, lit * lit);
    vec3 col = vec3(0.96, 0.98, 1.0) * (uSunC * 0.30 * lit + uAmbC * 0.30);
    float ab = d * 1.15; L += T * col * (1.0 - exp(-ab * dt)); T *= exp(-ab * dt); if (T < 0.02) break;
  }
#ifdef EXTREME
  float vl = veil(t0); L *= vl; T = 1.0 - (1.0 - T) * vl;
#endif
  oCol = safe(vec4(L, 1.0 - T));
}`;

const one = new Vector3(1, 1, 1);
class Volume {
  readonly mesh: Mesh; readonly m: ShaderMaterial; private readonly tr = new Matrix4();
  constructor(frag: string, shared: Record<string, IUniform>, light: Record<string, IUniform>, own: Record<string, IUniform>, order: number) {
    this.m = new ShaderMaterial({
      glslVersion: GLSL3, vertexShader: VOL_VERT, fragmentShader: frag, side: BackSide, depthTest: false, depthWrite: false, transparent: true, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...shared, uSunC: light.uSunC, uAmbC: light.uAmbC, uSunB: { value: new Vector3(0, 1, 0) }, uToLocal: { value: new Matrix4() }, uCamL: { value: new Vector3() }, uCamW: { value: new Vector3() }, uBoxA: { value: new Vector3() }, uBoxB: { value: new Vector3() }, uSteps: { value: 40 }, ...own },
    });
    this.mesh = new Mesh(new BoxGeometry(1, 1, 1), this.m); this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = order;
  }
  setExtreme(on: boolean) { if (on === 'EXTREME' in this.m.defines) return; if (on) this.m.defines.EXTREME = 1; else delete this.m.defines.EXTREME; this.m.needsUpdate = true; }
  protected place(base: Vector3, q: Quaternion, cam: Vector3, W: number, y0: number, y1: number, sun: Vector3) {
    const u = this.m.uniforms, inv = u.uToLocal.value as Matrix4;
    u.uBoxA.value.set(-W, y0, -W); u.uBoxB.value.set(W, y1, W);
    inv.copy(this.tr.compose(base, q, one)).invert();
    u.uCamL.value.copy(cam).applyMatrix4(inv); u.uCamW.value.copy(cam); u.uSunB.value.copy(sun).transformDirection(inv);
    this.mesh.quaternion.copy(q); this.mesh.position.set(0, (y0 + y1) / 2, 0).applyQuaternion(q).add(base); this.mesh.scale.set(2 * W, y1 - y0, 2 * W); this.mesh.updateMatrixWorld();
  }
}

/** The merged exhaust of a full set of engines. */
export class Column extends Volume {
  constructor(shared: Record<string, IUniform>, light: Record<string, IUniform>) { super(COLUMN, shared, light, { uPower: { value: 0 }, uThin: { value: 0 }, uLen: { value: 300 }, uNear: { value: 1 } }, 1); }
  /** power 0..1; thin: 0 at the ground, 1 where the air no longer feeds the fire. */
  update(power: number, thin: number, base: Vector3, q: Quaternion, cam: Vector3, sun: Vector3, steps: number, gain: number) {
    this.mesh.visible = power > 0.01; if (!this.mesh.visible) return;
    const u = this.m.uniforms, L = 330 + 90 * thin; u.uPower.value = power; u.uThin.value = thin; u.uLen.value = L; u.uNear.value = gain; u.uSteps.value = steps;
    this.place(base, q, cam, 34, -L * 1.35, 0, sun);
  }
}
/** Ice and cold vapour sliding down the tanks, and the collar of cloud near the speed of sound. */
export class Mist extends Volume {
  constructor(shared: Record<string, IUniform>, light: Record<string, IUniform>) { super(MIST, shared, light, { uIce: { value: 0 }, uCone: { value: 0 }, uFall: { value: 20 }, uShoulder: { value: 112 } }, 3); }
  update(ice: number, cone: number, speed: number, base: Vector3, q: Quaternion, cam: Vector3, sun: Vector3, steps: number) {
    this.mesh.visible = ice > 0.01 || cone > 0.01; if (!this.mesh.visible) return;
    const u = this.m.uniforms; u.uIce.value = ice; u.uCone.value = cone; u.uFall.value = 9 + Math.min(speed, 160) * 0.35; u.uSteps.value = steps;
    this.place(base, q, cam, 18, 0, cone > 0.01 ? 126 : 67, sun);
  }
}
