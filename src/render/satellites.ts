import { Color, Group, InstancedMesh, Matrix4, Quaternion, SphereGeometry, TorusGeometry, Vector3, type MeshStandardMaterial } from 'three';
import { BAY } from '../sim/payload.ts';
import type { Sim } from '../sim/sim.ts';
import { Builder, type P3 } from './geo.ts';
import { surface } from './materials.ts';

/*
 * One face is a plain, nearly mirror-bright sheet, crossed by a few seams, that picks up the blue of the Earth. The other
 * is packed with machinery round the folded solar array, and brackets and actuators stand off both short ends.
 * In its own axes the sheet faces -y and the machinery +y; x is the long way.
 */
const HEAD = /* glsl */ `
varying mat3 vInst;
// a line of half-width w metres at distance d, which fades instead of breaking up when it is thinner than a pixel
float ln(float d, float w, float px) { float h = max(w, px * 0.6); return smoothstep(h + px * 0.6, max(h - px * 0.6, 0.0), abs(d)) * min(1.0, w / h); }
float grid(float x, float s, float w, float px) { return ln((fract(x / s + 0.5) - 0.5) * s, w, px); }
`;
/** Surface code in the satellite's own axes, which stays put on it as it drifts and turns. tilt leans the surface. */
function skin(color: P3, metalness: number, roughness: number, body: string): MeshStandardMaterial {
  return surface({ color: new Color(...color), metalness, roughness }, {
    head: HEAD, vert: ['varying mat3 vInst;', '#ifdef USE_INSTANCING\n vOP = position; vInst = mat3(instanceMatrix);\n#else\n vInst = mat3(1.0);\n#endif'],
    body: `vec3 tilt = vec3(0.0); ${body} bend = vInst * tilt;`,
  });
}

const SHEET = /* glsl */ `
  // seams between the sheets, and an access cover with its row of fasteners
  float seam = max(max(ln(abs(P.x) - 0.99, 0.011, px), ln(P.z - 0.02, 0.009, px) * step(abs(P.x), 0.99)), ln(abs(P.z) - 1.33, 0.008, px));
  vec2 c = abs(P.xz - vec2(-1.9, 0.62)) - vec2(0.52, 0.34); seam = max(seam, ln(max(c.x, c.y), 0.005, px) * 0.8);
  c = abs(P.xz - vec2(2.05, -0.55)) - vec2(0.3, 0.5); seam = max(seam, ln(max(c.x, c.y), 0.005, px) * 0.8);
  vec2 f = vec2(fract(P.x / 0.165 + 0.5) - 0.5, 0.0) * 0.165; f.y = abs(P.z) - 1.375;
  float dots = smoothstep(0.011 + px, 0.011, length(f)) * smoothstep(0.05, 0.008, px);
  // thin sheet is never quite flat: every piece leans its own way, and dimples between its supports
  vec3 id = vec3(floor(P.x / 1.98 + 0.5), step(0.02, P.z), 3.0);
  tilt += vec3(sh1(id) - 0.5, 0.0, sh1(id + 7.0) - 0.5) * 0.045;
  tilt += vec3(sn3(vec3(P.xz * 1.5, 1.0)) - 0.5, 0.0, sn3(vec3(P.xz * 1.5, 9.0)) - 0.5) * 0.05;
  float smear = sn3(vec3(P.x * 1.1, P.z * 5.0, 2.0)) * 0.6 + sn3(vec3(P.xz * 3.1, 6.0)) * 0.4;
  colMul *= (0.78 + 0.16 * sh1(id + 2.0)) * (0.80 + 0.32 * smear) * (1.0 - 0.82 * seam) * (1.0 - 0.5 * dots); roughAdd += 0.16 * smear + 0.4 * seam;
`;
const CELLS = /* glsl */ `
  // folded solar array: small dark cells under glass, wired in strings, with a gap at each fold
  float up = step(0.5, abs(N0.y)), cx = 0.158, cz = 0.079; vec3 id = vec3(floor(P.x / cx), floor(P.z / cz), 1.0);
  float gap = max(grid(P.x + cx * 0.5, cx, 0.0022, px), grid(P.z + cz * 0.5, cz, 0.0018, px)) * up, fold = grid(P.x, 0.79, 0.011, px) * up;
  colMul *= 0.75 + 0.5 * sh1(id) * smoothstep(0.12, 0.02, px); colMul = mix(colMul, vec3(9.0, 7.5, 4.4), gap * 0.5); colMul = mix(colMul, vec3(0.3), fold);
  tilt += vec3(sh1(id + 3.0) - 0.5, 0.0, sh1(id + 5.0) - 0.5) * 0.02 * up; roughAdd += 0.25 * fold + 0.12 * gap;
  // from the side, a stack of thin leaves
  colMul *= mix(0.4 + 6.0 * step(0.62, fract(P.y / 0.021)) * smoothstep(0.02, 0.004, px), 1.0, up);
`;
const FOIL = /* glsl */ `
  // crumpled blanket: small flat facets, each catching the light its own way
  vec3 q = P * 13.0 + sn3(P * 31.0) * 0.8, i = floor(q), g = fract(q) - 0.5; float a = sn3(q), b = sn3(q * 2.7 + 5.0);
  tilt += (vec3(sn3(q + 11.0), sn3(q + 23.0), sn3(q + 37.0)) - 0.5) * 1.1 + (vec3(sn3(q * 2.7), b, sn3(q * 2.7 + 9.0)) - 0.5) * 0.55;
  colMul *= 0.62 + 0.55 * a; roughAdd += 0.12 * b;
`;
const DARK = /* glsl */ `
  // black anodised plate: milled pockets, scuffs, and rows of bolts
  float n = sn3(P * vec3(5.0, 9.0, 5.0)), up = step(0.5, N0.y);
  vec2 k = (fract(P.xz / vec2(0.31, 0.27)) - 0.5) * vec2(0.31, 0.27), e = abs(k) - vec2(0.125, 0.105); float pocket = smoothstep(0.006 + px, 0.0, max(e.x, e.y)) * up;
  colMul *= (0.7 + 0.6 * n) * (1.0 - 0.45 * pocket); colMul += up * 1.6 * ln(max(e.x, e.y), 0.004, px) * smoothstep(0.08, 0.01, px);
  roughAdd += 0.2 * (n - 0.5);
`;
const BRIGHT = /* glsl */ `
  float n = sn3(P * vec3(3.0, 11.0, 7.0)), m = sn3(P * 47.0);
  colMul *= 0.72 + 0.42 * n; roughAdd += 0.22 * (n - 0.4) + 0.1 * m * smoothstep(0.05, 0.01, px); tilt += (vec3(m, n, sn3(P * 23.0)) - 0.5) * 0.05;
`;

/** The solids of one satellite, sorted by what they are made of. */
export function parts() {
  const [w, , d] = BAY.size, X = w / 2 - 0.36, Z = d / 2, sheet = new Builder(), cells = new Builder(), foil = new Builder(), dark = new Builder(), bright = new Builder(), black = new Builder(), white = new Builder();
  const ball = (b: Builder, x: number, y: number, z: number, r: number, sy = 1) => b.add(new SphereGeometry(r, 14, 10), new Matrix4().makeScale(1, sy, 1).setPosition(x, y, z));
  const hoop = (b: Builder, x: number, y: number, z: number, r: number, t: number) => b.add(new TorusGeometry(r, t, 6, 20), new Matrix4().makeRotationX(Math.PI / 2).setPosition(x, y, z));
  // the bright sheet and the deck it is fixed to
  sheet.box(0, -0.115, 0, 2 * X, 0.012, d - 0.02);
  dark.box(0, -0.085, 0, 2 * X - 0.04, 0.045, d - 0.08);
  // edge rails, in lengths, with the lugs that the stack rests on
  for (const s of [-1, 1]) {
    for (const [x, l] of [[-2.55, 0.5], [-1.45, 0.9], [-0.55, 0.36], [0.75, 0.8], [1.7, 0.42], [2.72, 0.3]]) (l > 0.6 ? dark : bright).box(x, -0.045, s * (Z - 0.035), l, 0.04, 0.03);
    for (const x of [-2.2, 0.1, 2.3]) { bright.box(x, -0.02, s * (Z - 0.06), 0.15, 0.15, 0.06); bright.cyl(x, -0.1, s * (Z - 0.05), 0.034, 0.235, 10); dark.box(x + 0.13, 0.0, s * (Z - 0.07), 0.08, 0.08, 0.07); }
    for (let i = 0; i < 11; i++) if (i % 4 !== 2) (i % 3 ? black : bright).box(-2.6 + i * 0.5 + s * 0.07, -0.02, s * (Z - 0.05), 0.07, 0.07, 0.05);
    for (const z of [-0.8, 0.1, 0.75]) bright.box(s * (X - 0.02), -0.04, z, 0.03, 0.045, 0.32);
  }
  // the solar array, folded flat, under two hold-down bars
  cells.box(-0.68, 0.035, -0.84, 3.95, 0.12, 0.88);
  for (const x of [-1.86, 0.5]) { bright.box(x, 0.102, -0.84, 0.05, 0.018, 0.98); for (const z of [-1.35, -0.34]) bright.cyl(x, -0.05, z, 0.045, 0.17, 10); }
  // its hinge line and mast, along the middle
  bright.tube([-2.7, 0.03, 0.03], [2.2, 0.03, 0.03], 0.033, 8); for (let i = 0; i < 9; i++) (i % 2 ? dark : bright).box(-2.55 + i * 0.58, 0.03, 0.03, 0.09, 0.1, 0.1);
  // radiators, painted white, and a row of radio boxes between the array and the mast
  white.box(1.72, 0.05, -0.98, 0.72, 0.1, 0.62); white.box(-2.42, 0.005, 1.12, 0.42, 0.11, 0.4); white.box(0.72, -0.02, 1.12, 0.5, 0.08, 0.34);
  for (let i = 0; i < 8; i++) (i % 3 === 1 ? foil : i % 3 ? dark : white).box(-2.3 + i * 0.53, 0.0, -0.18, i % 3 === 1 ? 0.4 : 0.3, 0.1 + (i % 2) * 0.04, 0.2);
  // avionics, batteries and tank in the other half
  foil.box(-2.05, 0.02, 0.52, 0.98, 0.16, 0.66); foil.box(1.92, 0.0, 0.98, 0.74, 0.14, 0.56); foil.box(-0.12, 0.0, 1.13, 0.56, 0.13, 0.3);
  dark.box(-0.98, 0.02, 0.42, 0.72, 0.17, 0.5); for (let i = 0; i < 9; i++) dark.box(-1.27 + i * 0.072, 0.115, 0.42, 0.018, 0.045, 0.46);
  dark.box(2.55, 0.02, 0.42, 0.46, 0.17, 0.52); black.box(1.86, -0.01, 0.42, 0.66, 0.12, 0.34); black.box(-1.0, -0.02, 1.0, 0.8, 0.1, 0.36);
  black.tube([0.3, 0.05, 0.72], [1.36, 0.05, 0.72], 0.125, 18, 0.125); for (const x of [0.3, 1.36]) ball(black, x, 0.05, 0.72, 0.125); for (const x of [0.5, 1.16]) bright.tube([x - 0.02, 0.05, 0.72], [x + 0.02, 0.05, 0.72], 0.132, 18);
  // reaction wheels
  for (const [x, z] of [[0.05, 0.33], [0.45, 0.33], [0.85, 0.33], [1.25, 0.33]]) { dark.cyl(x, -0.06, z, 0.155, 0.13, 20); hoop(bright, x, 0.07, z, 0.14, 0.014); bright.cyl(x, 0.06, z, 0.04, 0.03, 10); }
  // wiring
  const wire = (b: Builder, r: number, ...p: P3[]) => { for (let i = 1; i < p.length; i++) b.tube(p[i - 1], p[i], r, 5); };
  wire(black, 0.017, [-2.8, 0.0, 0.16], [-1.5, 0.02, 0.15], [-0.4, 0.03, 0.17], [1.5, 0.02, 0.14], [2.75, 0.0, 0.15]); wire(black, 0.012, [-1.5, 0.05, 0.52], [-1.35, 0.13, 0.55], [-1.2, 0.1, 0.72], [-0.7, 0.03, 0.86], [-0.3, 0.05, 1.02]);
  wire(foil, 0.013, [1.36, 0.05, 0.72], [1.55, 0.09, 0.78], [1.62, 0.05, 1.1], [1.5, -0.02, 1.3], [0.2, -0.03, 1.32], [-1.3, -0.02, 1.3]); wire(black, 0.014, [2.2, 0.08, 0.42], [2.32, 0.12, 0.36], [2.36, 0.08, 0.1], [2.5, 0.02, -0.3], [2.6, 0.0, -1.1]);
  dark.box(2.52, 0.0, -0.75, 0.46, 0.13, 0.9); foil.box(2.52, 0.085, -0.95, 0.38, 0.05, 0.4); dark.box(-2.78, 0.0, -0.75, 0.2, 0.12, 1.0);
  // thruster: a short ring facing out along one edge, and its cathode
  bright.tube([-0.12, 0.0, Z - 0.16], [-0.12, 0.0, Z + 0.005], 0.085, 20, 0.1); black.tube([-0.12, 0.0, Z - 0.1], [-0.12, 0.0, Z - 0.02], 0.082, 20, 0.08, false); black.tube([0.08, 0.03, Z - 0.14], [0.03, 0.02, Z + 0.0], 0.018, 8);
  // short ends: hinges, latches, laser terminals and actuators standing off on brackets
  for (const s of [-1, 1]) {
    const e = s * X, o = s * (w / 2);
    for (const z of [-1.12, -0.42, 0.3, 1.08]) {
      bright.beam([e - s * 0.1, -0.06, z], [o - s * 0.12, 0.0, z], 0.035, 0.06); bright.beam([e - s * 0.05, 0.07, z + 0.12], [o - s * 0.14, 0.0, z + 0.02], 0.022);
      dark.tube([o - s * 0.13, 0.0, z - 0.11], [o - s * 0.13, 0.0, z + 0.11], 0.062, 12, 0.062, false); bright.tube([o - s * 0.13, 0.0, z - 0.135], [o - s * 0.13, 0.0, z + 0.135], 0.024, 8, 0.024, false);
    }
    bright.tube([o - s * 0.08, -0.03, -1.25], [o - s * 0.08, -0.03, 1.2], 0.016, 6); wire(black, 0.012, [e, 0.03, -0.9], [o - s * 0.16, 0.09, -0.8], [o - s * 0.2, 0.06, -0.5], [e, 0.0, -0.2]);
    for (const z of [-0.77, 0.7]) { dark.box(e + s * 0.13, 0.01, z, 0.18, 0.13, 0.22); ball(bright, e + s * 0.2, 0.09, z, 0.075, 0.9); black.tube([e + s * 0.21, 0.09, z], [e + s * 0.3, 0.12, z], 0.045, 12, 0.05, false); }
  }
  // star trackers, looking out past the edge
  for (const x of [-0.62, -0.42]) { black.tube([x, 0.05, 1.22], [x + 0.03, 0.13, 1.4], 0.05, 12, 0.07); bright.tube([x, 0.04, 1.2], [x + 0.005, 0.065, 1.255], 0.056, 12, 0.056, false); }
  return [
    [sheet, skin([0.80, 0.85, 0.92], 0.74, 0.15, SHEET)], [cells, skin([0.010, 0.013, 0.030], 0.1, 0.13, CELLS)], [foil, skin([0.93, 0.87, 0.76], 0.86, 0.28, FOIL)],
    [dark, skin([0.21, 0.212, 0.225], 0.45, 0.46, DARK)], [bright, skin([0.76, 0.76, 0.75], 0.72, 0.34, BRIGHT)], [black, skin([0.04, 0.04, 0.045], 0.1, 0.42, 'roughAdd += 0.15 * (sn3(P * 19.0) - 0.5);')], [white, skin([0.80, 0.80, 0.78], 0, 0.55, 'float n = sn3(P * 6.0); colMul *= 0.84 + 0.2 * n; roughAdd += 0.1 * n;')],
  ] as const;
}

/** Flat-packed satellites: the ones drifting away, the one on its way out, and the rest of the stack inside. */
export class Satellites {
  readonly group = new Group();
  private readonly parts: InstancedMesh[];
  private readonly m = new Matrix4(); private readonly p = new Vector3(); private readonly q = new Quaternion(); private readonly one = new Vector3(1, 1, 1);

  constructor() {
    this.parts = parts().map(([b, m]) => {
      const x = new InstancedMesh(b.build(), m, BAY.count + 7); // they are shaded by the ship, but are too thin to shade themselves: the shadow map would only speckle them
      x.receiveShadow = true; x.frustumCulled = false; x.count = 0; this.group.add(x); return x;
    });
    this.group.visible = false;
  }

  /** origin: the scene's, tower frame. */
  update(s: Sim, origin: Vector3) {
    const y = s.payload; this.group.visible = !!y && (y.busy || y.out.length > 0) && s.outcome !== 'crashed'; if (!this.group.visible || !y) return;
    let n = 0; const put = () => { this.m.compose(this.p, this.q, this.one); for (const x of this.parts) x.setMatrixAt(n, this.m); n++; };
    for (const o of y.out) { this.p.copy(o.pos).sub(origin); this.q.copy(o.q); put(); }
    if (y.busy) {
      this.q.copy(s.q); const base = s.pointAt(0, new Vector3()).sub(origin), at = (v: Vector3) => this.p.copy(v).applyQuaternion(s.q).add(base);
      if (y.left > 0) { at(y.at()); put(); }
      for (let i = 0; i < Math.min(y.left - 1, 6); i++) { at(new Vector3(0, BAY.y + 0.72 + i * 0.32, 0.9)); put(); }
    }
    for (const x of this.parts) { x.count = n; x.instanceMatrix.needsUpdate = true; }
  }
}
