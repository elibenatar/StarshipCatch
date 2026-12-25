import { CustomBlending, DynamicDrawUsage, GLSL3, InstancedBufferAttribute, InstancedBufferGeometry, BoxGeometry, Mesh, OneFactor, OneMinusSrcAlphaFactor, BackSide, ShaderMaterial, Vector3, type IUniform, type Quaternion } from 'three';
import type { VehicleKind } from '../sim/specs.ts';
import { clamp, DEG, lerp, smoothstep } from '../sim/world.ts';

/** One thruster. Body axes, metres from the engine plane; dir is the way its gas goes. */
export interface Nozzle {
  pos: Vector3; dir: Vector3;
  /** Helps push the nose sideways. */
  push: boolean;
  /** Roll it gives, +1 or -1 about the long axis, or 0. */
  roll: number;
}
/** A thruster port: a hole flush with the skin at heading az and height y. wide: how far a slanted bore stretches it round the hull. */
export interface Port extends Nozzle { az: number; y: number; wide: number }

/**
 * Ports come in threes, high up for leverage: one straight out and one slanted each way round the hull. They sit between
 * the booster's grid fins, and on the ship's flanks just leeward of the tiles and above the forward flaps.
 */
function ports(headings: number[], y: number, r: number, gap: number, slantedPush: boolean): Port[] {
  return headings.flatMap((deg) => [0, 1, -1].map((k): Port => {
    const az = deg * DEG + (k * gap) / r, n = new Vector3(Math.sin(az), 0, Math.cos(az)), t = new Vector3(Math.cos(az), 0, -Math.sin(az));
    // gas along +t pushes the hull along -t, which turns it backwards about y
    return { az, y, wide: k ? 1.2 : 1, pos: n.clone().multiplyScalar(r).setY(y), dir: n.clone().multiplyScalar(k ? 0.5 : 1).addScaledVector(t, k * 0.866), push: !k || slantedPush, roll: -k };
  }));
}
export const PORTS: Record<VehicleKind, Port[]> = {
  booster: ports([45, 135, 225, 315], 66.5, 4.5, 0.62, false),
  ship: ports([131, -131], 49, 2.51, 0.5, true),
};
export const PORT_R = 0.15;

/** How hard each nozzle should fire for a torque demand about body x, y and z (each -1 to 1). */
export function allot(list: Nozzle[], w: Vector3, out: number[]): number[] {
  // the nose goes the opposite way to the gas: gas along (w.z, 0, -w.x) makes the torque asked for
  const side = Math.hypot(w.x, w.z), dx = side > 1e-6 ? w.z / side : 0, dz = side > 1e-6 ? -w.x / side : 0;
  list.forEach((n, i) => {
    const along = n.push ? smoothstep(0.42, 0.52, n.dir.x * dx + n.dir.z * dz) * Math.min(side, 1) : 0;
    out[i] = clamp(along + Math.max(0, n.roll * w.y), 0, 1);
  });
  out.length = list.length;
  return out;
}

/** On-off valves: they snap open, stay open for a moment, and the gas takes a little longer to clear. */
export class Valves {
  readonly flow: number[]; private readonly open: boolean[]; private readonly held: number[];
  constructor(n: number) { this.flow = Array(n).fill(0); this.open = Array(n).fill(false); this.held = Array(n).fill(0); }
  update(want: number[], dt: number) {
    for (let i = 0; i < this.flow.length; i++) {
      this.held[i] += dt;
      const o = this.open[i] ? want[i] > 0.06 || this.held[i] < 0.09 : want[i] > 0.14;
      if (o !== this.open[i]) { this.open[i] = o; this.held[i] = 0; }
      const to = o ? 0.5 + 0.5 * want[i] : 0;
      this.flow[i] += (to - this.flow[i]) * (1 - Math.exp(-dt / (to > this.flow[i] ? 0.022 : 0.06)));
      if (this.flow[i] < 0.004) this.flow[i] = 0;
    }
  }
  clear() { this.flow.fill(0); this.open.fill(false); this.held.fill(0); }
}

const R0 = 0.14;
const VERT = /* glsl */ `
in vec3 iPos, iDir, iBend; in vec4 iJet; // flow, length, spread, seed
flat out vec3 vO, vE, vU, vV, vB; flat out vec4 vJ; out vec3 vW;
uniform vec3 uCamR;
void main() {
  vE = iDir; vU = normalize(abs(iDir.y) < 0.9 ? cross(iDir, vec3(0.0, 1.0, 0.0)) : cross(iDir, vec3(1.0, 0.0, 0.0))); vV = cross(vE, vU);
  float L = iJet.y, w = ${R0} + L * iJet.z * 1.9 + length(iBend) * L * L;
  vec3 p = vE * (position.x + 0.5) * L + (vU * position.y + vV * position.z) * 2.0 * w;
  vW = iPos + p; vO = uCamR - iPos; vJ = iJet; vB = iBend;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
}`;
const FRAG = /* glsl */ `
precision highp float; precision highp sampler3D;
flat in vec3 vO, vE, vU, vV, vB; flat in vec4 vJ; in vec3 vW; out vec4 oCol;
uniform sampler2D tDepth; uniform sampler3D tNoise3; uniform vec2 uRes, uNF; uniform vec3 uFwdV, uCamR; uniform float uTime, uFrame;
uniform vec3 uSunC, uAmbC, uSunD; uniform float uAir;
#ifdef EXTREME
uniform sampler2D tSt, tStD; uniform float uSteamOn;
#endif
float n3(vec3 p) { return textureLod(tNoise3, p, 0.0).r; }
void main() {
  vec3 rd = normalize(vW - uCamR);
  float L = vJ.y, tn = vJ.z, lean = length(vB) * L;
  // the part of the ray inside a cone round the jet, so that the steps are spent where the gas is
  float k = tn * 1.9 + lean, back = ${R0} * 1.9 / k, c2 = 1.0 / (1.0 + k * k);
  vec3 co = vO + vE * back; float dv = dot(rd, vE), cs = dot(co, vE);
  float a = dv * dv - c2, b = dv * cs - c2 * dot(rd, co), c = cs * cs - c2 * dot(co, co), q = b * b - a * c;
  float t0 = 0.0, t1 = 1e9;
  if (q < 0.0) { if (a < 0.0) discard; }
  else {
    q = sqrt(q); float x = (-b - q) / a, y = (-b + q) / a, lo = min(x, y), hi = max(x, y);
    if (a < 0.0) { t0 = max(lo, 0.0); t1 = hi; } else if (dv > 0.0) t0 = max(hi, 0.0); else t1 = lo;
  }
  float s0 = dot(vO, vE), sa = -s0 / dv, sb = (L - s0) / dv;
  t0 = max(t0, min(sa, sb)); t1 = min(t1, max(sa, sb));
  float z = textureLod(tDepth, gl_FragCoord.xy / uRes, 0.0).r;
  if (z < 1.0) t1 = min(t1, uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)) / max(dot(rd, uFwdV), 0.02));
  if (t1 <= t0) discard;
  const int N = 14;
  float dt = (t1 - t0) / float(N), t = t0 + dt * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uFrame * 0.61803399);
  float tau = 0.0, core = 0.0, V = mix(60.0, 34.0, uAir);
  for (int i = 0; i < N; i++, t += dt) {
    vec3 P = vO + rd * t; float s = dot(P, vE); vec3 off = P - vE * s - vB * s * s;
    float w = ${R0} + s * tn, f = s / L; vec2 uv = vec2(dot(off, vU), dot(off, vV));
    float n1 = n3(vec3(uv / 2.6 + vJ.w * 5.0, (s - uTime * V) / 7.0)), n2 = n3(vec3(uv.yx / 0.9 + vJ.w * 9.0, (s - uTime * V) / 2.4));
    // in air the edge boils more the further it goes; in vacuum it stays smooth, with faint streaks
    float rough = uAir * smoothstep(0.02, 0.5, f), nd = length(uv) / w * (1.0 + (0.55 - n1) * 1.5 * rough + (0.5 - n2) * 0.8 * rough);
    float d = exp(-nd * nd * 1.7) * pow(${R0} / w, mix(1.55, 1.12, uAir)) * pow(max(1.0 - f, 0.0), 1.6) * mix(1.0, smoothstep(0.25, 0.75, n1 * 0.6 + n2 * 0.4 + 0.25 * (1.0 - f)), 0.35 + 0.5 * rough);
    tau += d * dt; core += d * dt * exp(-s * 1.3);
  }
  float al = 1.0 - exp(-tau * vJ.x * mix(6.0, 5.6, uAir));
#ifdef EXTREME
  if (uSteamOn > 0.5) { vec2 su = gl_FragCoord.xy / uRes; al *= 1.0 - textureLod(tSt, su, 0.0).a * smoothstep(-10.0, 10.0, t0 - textureLod(tStD, su, 0.0).r * 1000.0); }
#endif
  if (al < 0.002) discard;
  // thin gas scatters sunlight forward, so a jet is brightest with the sun behind it
  float mu = dot(rd, uSunD), ph = 0.62 + 0.38 * mu * mu + 0.5 * pow(max(mu, 0.0), 6.0);
  vec3 col = vec3(0.95, 0.975, 1.0) * (uSunC * 0.32 * ph + uAmbC * 0.33) * (1.0 + 0.5 * (1.0 - exp(-core * 4.0)));
  oCol = vec4(col * al, al);
}`;

/** The jets themselves: small volumes fixed to the nozzles, so they turn and travel with the hull. */
export class RcsJets {
  readonly mesh: Mesh; readonly m: ShaderMaterial;
  private readonly g = new InstancedBufferGeometry();
  private readonly pos: InstancedBufferAttribute; private readonly dir: InstancedBufferAttribute; private readonly bend: InstancedBufferAttribute; private readonly jet: InstancedBufferAttribute;
  private kind: VehicleKind = 'booster'; private list: Nozzle[] = []; private valves = new Valves(0);
  private readonly want: number[] = [];

  /** light: the sun and sky colours the drifting puffs are lit with. */
  constructor(shared: Record<string, IUniform>, light: Record<string, IUniform>) {
    const box = new BoxGeometry(1, 1, 1), n = 12;
    this.g.index = box.index; this.g.setAttribute('position', box.attributes.position);
    const mk = (name: string, k: number) => { const a = new InstancedBufferAttribute(new Float32Array(n * k), k); a.setUsage(DynamicDrawUsage); this.g.setAttribute(name, a); return a; };
    this.pos = mk('iPos', 3); this.dir = mk('iDir', 3); this.bend = mk('iBend', 3); this.jet = mk('iJet', 4);
    this.m = new ShaderMaterial({
      glslVersion: GLSL3, vertexShader: VERT, fragmentShader: FRAG, side: BackSide, depthTest: false, depthWrite: false, transparent: true,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...shared, uSunC: light.uSunC, uAmbC: light.uAmbC, uSunD: light.uSunD, uCamR: { value: new Vector3() }, uAir: { value: 0 } },
    });
    this.mesh = new Mesh(this.g, this.m); this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 4;
    this.fit('booster');
  }
  setExtreme(on: boolean) { if (on === 'EXTREME' in this.m.defines) return; if (on) this.m.defines.EXTREME = 1; else delete this.m.defines.EXTREME; this.m.needsUpdate = true; }
  fit(kind: VehicleKind) { this.kind = kind; this.list = PORTS[kind]; this.valves = new Valves(this.list.length); this.mesh.visible = false; }

  /**
   * demand: torque asked of the thrusters. base: engine plane relative to the scene's origin. air: air velocity past the
   * hull, world axes. Calls `each` for every nozzle that is firing.
   */
  update(demand: Vector3, base: Vector3, q: Quaternion, cam: Vector3, pressure: number, air: Vector3, dynP: number, dt: number, each: (pos: Vector3, dir: Vector3, flow: number) => void) {
    allot(this.list, demand, this.want); this.valves.update(this.want, dt);
    const k = clamp((Math.log10(Math.max(pressure, 1)) - 2) / 3, 0, 1), big = this.kind === 'booster' ? 1.2 : 1; // 0 in vacuum, 1 at sea level
    const speed = air.length(), push = Math.min(dynP / 9000, 1) * 0.045;
    let c = 0;
    const p = new Vector3(), d = new Vector3(), b = new Vector3();
    this.list.forEach((n, i) => {
      const f = this.valves.flow[i]; if (f <= 0) return;
      p.copy(n.pos).applyQuaternion(q).add(base); d.copy(n.dir).applyQuaternion(q);
      b.set(0, 0, 0); if (speed > 1) b.copy(air).divideScalar(speed).addScaledVector(d, -d.dot(air) / speed).multiplyScalar(push);
      p.toArray(this.pos.array, c * 3); d.toArray(this.dir.array, c * 3); b.toArray(this.bend.array, c * 3);
      (this.jet.array as Float32Array).set([f, lerp(17, 8.5, k) * big * (0.55 + 0.45 * f), lerp(0.36, 0.085, k), (i * 0.618) % 1], c * 4);
      c++; each(p, d, f);
    });
    this.g.instanceCount = c; this.mesh.visible = c > 0;
    this.m.uniforms.uCamR.value.copy(cam); this.m.uniforms.uAir.value = k;
    this.pos.needsUpdate = this.dir.needsUpdate = this.bend.needsUpdate = this.jet.needsUpdate = true;
  }
}
