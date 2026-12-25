import { Color, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { BAY } from '../sim/payload.ts';
import type { Sim } from '../sim/sim.ts';
import { Builder } from './geo.ts';

/** Flat-packed satellites: the ones drifting away, the one on its way out, and the rest of the stack inside. */
export class Satellites {
  readonly group = new Group();
  private readonly parts: InstancedMesh[];
  private readonly m = new Matrix4(); private readonly p = new Vector3(); private readonly q = new Quaternion(); private readonly one = new Vector3(1, 1, 1);

  constructor() {
    const [w, h, d] = BAY.size, frame = new Builder(), cells = new Builder(), dish = new Builder();
    frame.box(0, 0, 0, w, h * 0.55, d);
    for (const s of [-1, 1]) { frame.box(s * (w / 2 - 0.09), 0.02, 0, 0.18, h, d); frame.box(0, 0.02, s * (d / 2 - 0.06), w, h * 0.9, 0.12); frame.tube([s * 1.9, -0.05, d / 2], [s * 1.9, -0.05, d / 2 + 0.22], 0.09, 10, 0.13, false); }
    frame.box(-2.35, 0.13, 0.7, 0.9, 0.16, 0.8); frame.box(2.5, 0.12, -0.6, 0.7, 0.14, 1.1); frame.tube([1.2, 0.1, 0.9], [1.2, 0.3, 0.9], 0.16, 12, 0.12, false);
    // the folded array: dark cells between bright lines
    for (let i = 0; i < 10; i++) for (let j = 0; j < 4; j++) cells.box(-w / 2 + 0.5 + i * 0.622, 0.085, -d / 2 + 0.42 + j * 0.69, 0.58, 0.05, 0.64);
    // flat antennas on the side that will face the ground
    for (let i = 0; i < 4; i++) dish.box(-2.35 + i * 1.57, -0.10, 0, 1.36, 0.07, 1.9);
    const n = BAY.count + 7;
    this.parts = [[frame, new MeshStandardMaterial({ color: new Color(0.52, 0.51, 0.49), metalness: 0.75, roughness: 0.42 })], [cells, new MeshStandardMaterial({ color: new Color(0.018, 0.028, 0.075), metalness: 0.55, roughness: 0.22 })], [dish, new MeshStandardMaterial({ color: new Color(0.80, 0.81, 0.83), metalness: 0.05, roughness: 0.5 })]].map(([b, m]) => {
      const x = new InstancedMesh((b as Builder).build(), m as MeshStandardMaterial, n); x.castShadow = x.receiveShadow = true; x.frustumCulled = false; x.count = 0; this.group.add(x); return x;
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
