import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, PlaneGeometry, Quaternion, Vector3 } from 'three';
import { mulberry32 } from '../sim/world.ts';
import { surface } from './materials.ts';

/** Where the ground camera stands, and the patch of grassy dunes in front of it (Extreme only). */
export const DUNE_CAM = new Vector3(255, 0, 985);
const CX = 205, CZ = 800, HALF = 230;

const hash = (x: number, z: number) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
const noise = (x: number, z: number) => {
  const ix = Math.floor(x), iz = Math.floor(z); let u = x - ix, v = z - iz; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
  return (hash(ix, iz) * (1 - u) + hash(ix + 1, iz) * u) * (1 - v) + (hash(ix, iz + 1) * (1 - u) + hash(ix + 1, iz + 1) * u) * v;
};
export function duneHeight(x: number, z: number): number {
  const e = Math.max(Math.abs(x - CX), Math.abs(z - CZ)) / HALF;
  if (e >= 1) return 0;
  const n = noise(x / 34, z / 34) * 0.62 + noise(x / 13 + 7, z / 13) * 0.28 + noise(x / 5, z / 5 + 3) * 0.1;
  return Math.max(0, (n - 0.27) * 9.5) * Math.min(1, (1 - e) * 5) * (0.55 + 0.45 * Math.min(1, Math.max(0, (z - 620) / 220)));
}

export function buildDunes(): Group {
  const g = new Group();
  const pg = new PlaneGeometry(HALF * 2, HALF * 2, 220, 220); pg.rotateX(-Math.PI / 2); pg.translate(CX, 0, CZ);
  const p = pg.attributes.position as BufferAttribute;
  for (let i = 0; i < p.count; i++) p.setY(i, duneHeight(p.getX(i), p.getZ(i)) - 0.06);
  pg.computeVertexNormals();
  const soil = surface({ color: new Color(1, 1, 1), metalness: 0, roughness: 0.96 }, {
    body: /* glsl */ `
      float a = sn3(vec3(P.xz * 0.09, 1.0)), b = sn3(vec3(P.xz * 0.6, 2.0)), c = sn3(vec3(P.xz * 3.7, 3.0)), d = sn3(vec3(P.xz * 17.0, 4.0));
      float grassy = smoothstep(0.23, 0.44, a * 0.5 + b * 0.35 + c * 0.15 + (1.0 - N0.y) * -1.5);
      vec3 sand = vec3(0.36, 0.30, 0.215) * (0.8 + 0.3 * c), grass = mix(vec3(0.050, 0.070, 0.018), vec3(0.125, 0.105, 0.045), smoothstep(0.3, 0.8, b * 0.6 + c * 0.4));
      colMul = mix(sand, grass * (0.45 + 1.0 * d), grassy);
      bend += (vec3(d, 0.5, sn3(vec3(P.xz * 17.0, 9.0))) - 0.5) * vec3(1.0, 0.0, 1.0) * (0.3 + 0.9 * grassy) * smoothstep(0.4, 0.02, px);`,
  });
  const m = new Mesh(pg, soil); m.receiveShadow = true; g.add(m);

  // tussocks: a fan of tapered blades, instanced thickly near the camera and thinning outwards
  const r = mulberry32(12), pos: number[] = [], nor: number[] = [], col: number[] = [];
  for (let i = 0; i < 22; i++) {
    const a = r() * 6.283, l = 0.22 + r() * 0.42, w = 0.010 + r() * 0.012, lean = 0.35 + r() * 0.85, x = (r() - 0.5) * 0.5, z = (r() - 0.5) * 0.5;
    const s = Math.sin(a), c = Math.cos(a), tip = [x + s * lean * l, l * (1 - lean * 0.35), z + c * lean * l], mid = [x + s * lean * l * 0.36, l * 0.56, z + c * lean * l * 0.36];
    const A = [x - c * w, 0, z + s * w], B = [x + c * w, 0, z - s * w], C = [mid[0] - c * w * 0.75, mid[1], mid[2] + s * w * 0.75], D = [mid[0] + c * w * 0.75, mid[1], mid[2] - s * w * 0.75];
    for (const [t, k] of [[A, 0.5], [B, 0.5], [C, 0.95], [C, 0.95], [B, 0.5], [D, 0.95], [C, 0.95], [D, 0.95], [tip, 1.3]] as const) { pos.push(...(t as number[])); nor.push(s * 0.35, 0.94, c * 0.35); col.push(k, k, k); }
  }
  const tg = new BufferGeometry();
  tg.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3)); tg.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3)); tg.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  const N = 52000, im = new InstancedMesh(tg, new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: DoubleSide }), N);
  const mat = new Matrix4(), q = new Quaternion(), up = new Vector3(0, 1, 0), v = new Vector3(), sc = new Vector3(), tint = new Color();
  let k = 0;
  for (let i = 0; i < N * 6 && k < N; i++) {
    // fan out from the camera towards the pad
    const d = 1.6 + 300 * r() ** 2.0, a = Math.atan2(CX - 60 - DUNE_CAM.x, 420 - DUNE_CAM.z) + (r() - 0.5) * 2.1;
    const x = DUNE_CAM.x + Math.sin(a) * d, z = DUNE_CAM.z + Math.cos(a) * d;
    const cover = noise(x * 0.09, z * 0.09) * 0.5 + noise(x * 0.6, z * 0.6) * 0.5;
    if (cover < 0.31) continue;
    const h = duneHeight(x, z), s = (0.55 + r() * 0.8) * (0.8 + d * 0.006);
    mat.compose(v.set(x, h - 0.05, z), q.setFromAxisAngle(up, r() * 6.283), sc.set(s * (1 + d * 0.004), s, s * (1 + d * 0.004)));
    im.setMatrixAt(k, mat);
    const f = r(); im.setColorAt(k, f < 0.62 ? tint.setRGB(0.092 + r() * 0.05, 0.096 + r() * 0.04, 0.036) : f < 0.92 ? tint.setRGB(0.19 + r() * 0.09, 0.152 + r() * 0.06, 0.078) : tint.setRGB(0.12, 0.07, 0.05));
    k++;
  }
  im.count = k; im.receiveShadow = true; im.frustumCulled = false; g.add(im);
  return g;
}
