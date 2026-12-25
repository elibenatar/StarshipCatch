import { BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, Matrix4, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const Y = new Vector3(0, 1, 0);
export type P3 = [number, number, number];

/** Collects simple solids and merges them into one geometry, so a truss is a single draw call. */
export class Builder {
  private readonly parts: BufferGeometry[] = [];

  add(g: BufferGeometry, m?: Matrix4) {
    const h = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(h.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') h.deleteAttribute(k);
    if (m) h.applyMatrix4(m);
    this.parts.push(h);
    return this;
  }
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, ry = 0) {
    return this.add(new BoxGeometry(sx, sy, sz), new Matrix4().makeRotationY(ry).setPosition(cx, cy, cz));
  }
  /** Square beam from a to b. */
  beam(a: P3, b: P3, w: number, d = w) {
    const va = new Vector3(...a), dir = new Vector3(...b).sub(va), l = dir.length();
    const q = new Quaternion().setFromUnitVectors(Y, dir.divideScalar(l));
    const m = new Matrix4().compose(va.addScaledVector(dir, l / 2), q, new Vector3(1, 1, 1));
    return this.add(new BoxGeometry(w, l, d), m);
  }
  tube(a: P3, b: P3, r: number, seg = 8, r2 = r, open = true) {
    const va = new Vector3(...a), dir = new Vector3(...b).sub(va), l = dir.length();
    const q = new Quaternion().setFromUnitVectors(Y, dir.divideScalar(l));
    const m = new Matrix4().compose(va.addScaledVector(dir, l / 2), q, new Vector3(1, 1, 1));
    return this.add(new CylinderGeometry(r2, r, l, seg, 1, open), m);
  }
  cyl(cx: number, y0: number, cz: number, r: number, h: number, seg = 24, r2 = r) {
    return this.add(new CylinderGeometry(r2, r, h, seg), new Matrix4().makeTranslation(cx, y0 + h / 2, cz));
  }
  get empty() { return this.parts.length === 0; }
  build(): BufferGeometry {
    const g = mergeGeometries(this.parts, false)!;
    g.computeBoundingSphere();
    return g;
  }
}

/** Surface of revolution about y from [radius, y] pairs, with smooth normals along gentle bends only. */
/** skip leaves out the face between profile points i and i + 1 at step j round, for an opening. */
export function lathe(profile: [number, number][], seg = 96, crease = 0.5, skip?: (i: number, j: number) => boolean): BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
  const n = profile.length;
  const segN = profile.slice(1).map(([r, y], i) => {
    const dr = r - profile[i][0], dy = y - profile[i][1], l = Math.hypot(dr, dy) || 1;
    return [dy / l, -dr / l] as const;
  });
  for (let i = 0; i < n - 1; i++) {
    const avg = (a: readonly [number, number], b?: readonly [number, number]) => {
      if (!b || a[0] * b[0] + a[1] * b[1] < Math.cos(crease)) return a;
      const x = a[0] + b[0], y = a[1] + b[1], l = Math.hypot(x, y);
      return [x / l, y / l] as const;
    };
    const n0 = avg(segN[i], segN[i - 1]), n1 = avg(segN[i], segN[i + 1]);
    const base = pos.length / 3;
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
      const [r0, y0] = profile[i], [r1, y1] = profile[i + 1];
      pos.push(r0 * s, y0, r0 * c, r1 * s, y1, r1 * c);
      nor.push(n0[0] * s, n0[1], n0[0] * c, n1[0] * s, n1[1], n1[0] * c);
      uv.push(j / seg, y0, j / seg, y1);
      if (j < seg && !skip?.(i, j)) { const k = base + j * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  return g;
}

/** Flat plate: a polygon in the (u, v) plane given thickness t, mapped through `map`. */
export function plate(poly: [number, number][], t: number, map: (u: number, v: number, w: number) => P3): BufferGeometry {
  const tri: number[] = [];
  const push = (...p: P3[]) => { for (const q of p) tri.push(...q); };
  const n = poly.length;
  for (let i = 1; i < n - 1; i++) {
    push(map(...poly[0], t / 2), map(...poly[i], t / 2), map(...poly[i + 1], t / 2));
    push(map(...poly[0], -t / 2), map(...poly[i + 1], -t / 2), map(...poly[i], -t / 2));
  }
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    push(map(...a, t / 2), map(...a, -t / 2), map(...b, -t / 2));
    push(map(...a, t / 2), map(...b, -t / 2), map(...b, t / 2));
  }
  // a mirroring map turns the solid inside out; its signed volume tells, and swapping two corners puts it right
  let vol = 0;
  for (let i = 0; i < tri.length; i += 9) vol += tri[i] * (tri[i + 4] * tri[i + 8] - tri[i + 5] * tri[i + 7]) + tri[i + 1] * (tri[i + 5] * tri[i + 6] - tri[i + 3] * tri[i + 8]) + tri[i + 2] * (tri[i + 3] * tri[i + 7] - tri[i + 4] * tri[i + 6]);
  if (vol < 0) for (let i = 0; i < tri.length; i += 9) for (let k = 3; k < 6; k++) [tri[i + k], tri[i + k + 3]] = [tri[i + k + 3], tri[i + k]];
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(tri), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array((tri.length / 3) * 2), 2));
  g.computeVertexNormals();
  return g;
}
