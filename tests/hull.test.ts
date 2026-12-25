import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DoubleSide, InstancedMesh, Matrix4, Mesh, Vector3, type Material } from 'three';
import type { VehicleModel } from '../src/render/vehicles.ts';

/** Every triangle of a model in its own frame, with whether it is drawn from both sides. */
function triangles(v: VehicleModel) {
  const pos: number[] = [], both: boolean[] = [], a = new Vector3(), m = new Matrix4();
  v.root.updateMatrixWorld(true);
  v.root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    const g = o.geometry, p = g.attributes.position, ix = g.index, two = (o.material as Material).side === DoubleSide;
    for (let k = 0; k < (o instanceof InstancedMesh ? o.count : 1); k++) {
      m.copy(o.matrixWorld); if (o instanceof InstancedMesh) { const i = new Matrix4(); o.getMatrixAt(k, i); m.multiply(i); }
      const flip = m.determinant() < 0, n = ix ? ix.count : p.count;
      for (let t = 0; t < n; t += 3) {
        for (const c of flip ? [0, 2, 1] : [0, 1, 2]) { a.fromBufferAttribute(p, ix ? ix.getX(t + c) : t + c).applyMatrix4(m); pos.push(a.x, a.y, a.z); }
        both.push(two);
      }
    }
  });
  return { pos: new Float64Array(pos), both };
}

/** What a ray meets first: nothing, a surface that is drawn, or the undrawn back of one, which shows as a hole. */
function first({ pos, both }: ReturnType<typeof triangles>, o: Vector3, d: Vector3) {
  let best = Infinity, hole = false;
  for (let i = 0, k = 0; i < pos.length; i += 9, k++) {
    const ax = pos[i], ay = pos[i + 1], az = pos[i + 2], ux = pos[i + 3] - ax, uy = pos[i + 4] - ay, uz = pos[i + 5] - az, vx = pos[i + 6] - ax, vy = pos[i + 7] - ay, vz = pos[i + 8] - az;
    const px = d.y * vz - d.z * vy, py = d.z * vx - d.x * vz, pz = d.x * vy - d.y * vx, det = ux * px + uy * py + uz * pz;
    if (Math.abs(det) < 1e-12) continue;
    const sx = o.x - ax, sy = o.y - ay, sz = o.z - az, u = (sx * px + sy * py + sz * pz) / det; if (u < 0 || u > 1) continue;
    const qx = sy * uz - sz * uy, qy = sz * ux - sx * uz, qz = sx * uy - sy * ux, v = (d.x * qx + d.y * qy + d.z * qz) / det; if (v < 0 || u + v > 1) continue;
    const t = (vx * qx + vy * qy + vz * qz) / det; if (t > 1e-6 && t < best) { best = t; hole = det < 0 && !both[k]; }
  }
  return best === Infinity ? 'nothing' : hole ? 'hole' : 'solid';
}

/** Even, repeatable points in the unit square. */
const spread = (i: number) => [(i * 0.754877666) % 1, (i * 0.569840291) % 1];

describe('hulls are closed', () => {
  let models: Record<string, ReturnType<typeof triangles>>;
  beforeAll(async () => {
    const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    const { buildBooster, buildShip } = await import('../src/render/vehicles.ts');
    models = { booster: triangles(buildBooster()), ship: triangles(buildShip()) };
  });

  for (const name of ['booster', 'ship']) {
    it(`${name}: no sky through the engine bay, looking up from below`, () => {
      const seen = { nothing: 0, hole: 0, solid: 0 }, o = new Vector3(), d = new Vector3();
      for (let i = 1; i <= 1500; i++) {
        const [a, b] = spread(i), r = 4.1 * Math.sqrt(a), t = b * Math.PI * 2, [e, f] = spread(i * 7);
        const at = new Vector3(r * Math.sin(t), 3, r * Math.cos(t)); // a point on the engine bay's roof, from up to 45 degrees off the axis
        d.set((e - 0.5) * 1.4, 1, (f - 0.5) * 1.4).normalize(); o.copy(at).addScaledVector(d, -60);
        seen[first(models[name], o, d)]++;
      }
      expect(seen).toEqual({ nothing: 0, hole: 0, solid: 1500 });
    });
    it(`${name}: no inside-out surface from any side`, () => {
      const L = name === 'ship' ? 52 : 72, o = new Vector3(), d = new Vector3(), bad: string[] = [];
      for (let i = 1; i <= 3000; i++) {
        const [a, b] = spread(i), [e, f] = spread(i * 3 + 1), y = a * 2 - 1, s = Math.sqrt(1 - y * y), t = b * Math.PI * 2;
        const at = new Vector3((e - 0.5) * 14, f * L, (((i * 0.3819) % 1) - 0.5) * 14);
        d.set(s * Math.sin(t), y, s * Math.cos(t)); o.copy(at).addScaledVector(d, -120);
        if (first(models[name], o, d) === 'hole') bad.push(`near ${at.toArray().map((v) => v.toFixed(1))} looking along ${d.toArray().map((v) => v.toFixed(2))}`);
      }
      expect(bad).toEqual([]);
    });
  }
});
