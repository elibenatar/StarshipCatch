import { CircleGeometry, Color, Mesh, type IUniform, type MeshStandardMaterial } from 'three';
import { surface } from '../materials.ts';
import { TOWER } from '../../sim/tower.ts';

/** How burnt and how wet the apron round the launch mount is, 0..1. Both build up during the landing burn. */
export const apron = { uBurn: { value: 0.45 } as IUniform<number>, uWet: { value: 0 } as IUniform<number>, uHotPad: { value: 0 } as IUniform<number> };

/** Soot blown outwards in tongues, deluge water lying in the joints, and a dull glow where the exhaust lands. */
export function buildScorch(): Mesh {
  const m = surface({ color: new Color(0.03, 0.028, 0.026), metalness: 0, roughness: 0.9, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }, {
    uniforms: apron, head: 'uniform float uBurn, uWet, uHotPad;',
    body: /* glsl */ `
      float r = length(P.xz), a = atan(P.x, P.z);
      float t1 = sn3(vec3(sin(a) * 3.2, cos(a) * 3.2, r * 0.045)), t2 = sn3(vec3(sin(a) * 11.0, cos(a) * 11.0, r * 0.06 + 5.0)), n = sn3(vec3(P.xz * 0.35, 2.0)), n2 = sn3(vec3(P.xz * 2.1, 6.0));
      // two hard lobes north and south, where the mount lets the flow out, over a rounder stain
      float lobe = pow(abs(cos(a)), 3.0), reach = 15.0 + 30.0 * lobe * (0.55 + 0.9 * t1) + 13.0 * t2;
      float soot = smoothstep(reach + 9.0, reach * 0.35, r + (n - 0.5) * 9.0) * (0.55 + 0.45 * t2) * uBurn;
      float clean = smoothstep(0.62, 0.8, t2) * smoothstep(6.0, 20.0, r); soot *= 1.0 - clean * 0.55;
      float pool = smoothstep(0.40, 0.62, n * 0.7 + n2 * 0.3 + uWet * 0.30 - r * 0.0042) * uWet * smoothstep(58.0, 40.0, r);
      vec2 j = abs(fract((P.xz + 20.0) / 7.5) - 0.5); pool = max(pool, smoothstep(0.478, 0.496, max(j.x, j.y)) * uWet * smoothstep(58.0, 40.0, r));
      colMul = mix(vec3(1.0), vec3(1.5, 1.45, 1.35), pool); roughAdd -= pool * 0.84; bend += (vec3(n2, 0.0, sn3(vec3(P.xz * 2.1, 16.0))) - 0.5) * vec3(1.0, 0.0, 1.0) * 0.05 * pool;
      glow += vec3(1.0, 0.24, 0.05) * uHotPad * exp(-r * 0.13) * smoothstep(0.35, 0.8, n) * 1.2;
      diffuseColor.a = clamp(max(soot * 0.88, pool * 0.72), 0.0, 1.0) * smoothstep(62.0, 50.0, r);`,
  }) as MeshStandardMaterial;
  const g = new CircleGeometry(62, 96, 0, Math.PI * 2); g.rotateX(-Math.PI / 2);
  const o = new Mesh(g, m); o.position.set(TOWER.catchX + 1, 0.16, 0); o.receiveShadow = true; o.renderOrder = 1;
  return o;
}
