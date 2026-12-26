import { describe, expect, it } from 'vitest';
import { Box3 } from 'three';
import { parts } from '../src/render/satellites.ts';
import { BAY } from '../src/sim/payload.ts';

describe('the satellites', () => {
  const all = parts().map(([b]) => b.build()), box = new Box3(); for (const g of all) { g.computeBoundingBox(); box.union(g.boundingBox!); }
  it('fit through the door and lie flat in the stack', () => {
    const [w, , d] = BAY.size; expect(Math.max(-box.min.x, box.max.x)).toBeLessThan(w / 2 + 0.02); expect(Math.max(-box.min.z, box.max.z)).toBeLessThan(d / 2 + 0.03);
    expect(box.max.y - box.min.y).toBeLessThan(0.36); expect(Math.max(-box.min.y, box.max.y)).toBeLessThan(BAY.half - 0.3);
  });
  it('are sound and light enough to draw by the dozen', () => {
    let n = 0; for (const g of all) { const p = g.getAttribute('position').array; n += p.length / 9; expect(p.every(Number.isFinite)).toBe(true); } console.log('triangles each', n); expect(n).toBeLessThan(14000);
  });
});
