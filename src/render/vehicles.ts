import { BufferGeometry, Color, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, Quaternion, Vector3, type Material } from 'three';
import { Builder, lathe, plate, type P3 } from './geo.ts';
import { bellMat, boosterSteel, finMat, flapMat, shipHull, structure } from './materials.ts';
import { BOOSTER, SHIP, type EngineDef } from '../sim/specs.ts';
import type { Sim } from '../sim/sim.ts';
import { clamp, DEG } from '../sim/world.ts';

const mesh = (g: BufferGeometry, m: Material) => { const x = new Mesh(g, m); x.castShadow = x.receiveShadow = true; return x; };

/** Bell profile: throat at y=0, exit at y=-len. */
function bell(rExit: number, len: number, rThroat: number): BufferGeometry {
  const pts: [number, number][] = [];
  const n = 14;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([rExit - (rExit - rThroat) * Math.pow(t, 2.1), -len + len * t]);
  }
  pts.push([rThroat * 1.5, len * 0.12], [rThroat * 1.9, len * 0.3], [rThroat * 1.9, len * 0.62], [0.01, len * 0.66]);
  return lathe(pts, 28, 0.8);
}

class EngineSet {
  readonly group = new Group();
  private readonly meshes: { mesh: InstancedMesh; idx: number[]; len: number }[] = [];
  private readonly m = new Matrix4(); private readonly q = new Quaternion(); private readonly p = new Vector3(); private readonly one = new Vector3(1, 1, 1);

  constructor(private readonly defs: EngineDef[], y: number) {
    const mat = bellMat();
    for (const vac of [false, true]) {
      const idx = defs.map((d, i) => (d.vac === vac ? i : -1)).filter((i) => i >= 0);
      if (!idx.length) continue;
      const len = vac ? 3.0 : 1.75;
      const g = vac ? bell(1.18, len, 0.2) : bell(0.64, len, 0.19);
      g.setAttribute('aLit', new InstancedBufferAttribute(new Float32Array(idx.length), 1));
      const im = new InstancedMesh(g, mat, idx.length);
      im.castShadow = false; im.receiveShadow = true; im.frustumCulled = false;
      this.meshes.push({ mesh: im, idx, len });
      this.group.add(im);
    }
    this.group.position.y = y;
    this.update(0, 0, () => 0);
  }
  /** Swivel the gimballed engines; angles are about body x and z. */
  update(gx: number, gz: number, level: (i: number) => number) {
    for (const { mesh: im, idx, len } of this.meshes) {
      const lit = im.geometry.attributes.aLit as InstancedBufferAttribute;
      idx.forEach((i, k) => {
        lit.setX(k, level(i));
        const d = this.defs[i];
        this.q.identity();
        if (d.gimbal) this.q.setFromAxisAngle(this.p.set(gx, 0, gz).length() > 1e-5 ? this.p.normalize() : this.p.set(1, 0, 0), Math.hypot(gx, gz));
        this.m.compose(this.p.set(d.x, len * 0.0, d.z), this.q, this.one);
        im.setMatrixAt(k, this.m);
      });
      im.instanceMatrix.needsUpdate = true; lit.needsUpdate = true;
    }
  }
}

/** One waffle fin lying flat (airflow along y), rooted at the origin and reaching along +x. */
function gridFin(): BufferGeometry {
  const L = 7.4, W = 6.3, H = 0.72, t = 0.05;
  const half = (x: number) => (W / 2) * (x < 1.4 ? 0.62 + (0.38 * x) / 1.4 : x > L - 1.5 ? 1 - 0.26 * ((x - L + 1.5) / 1.5) ** 2 : 1);
  const b = new Builder();
  const blade = (x0: number, z0: number, x1: number, z1: number, th: number, h = H) => {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, l = Math.hypot(x1 - x0, z1 - z0);
    b.box(cx, 0, cz, l, h, th, -Math.atan2(z1 - z0, x1 - x0));
  };
  // rim
  const N = 10;
  for (let i = 0; i < N; i++) for (const s of [-1, 1]) {
    const a = 0.5 + ((L - 0.5) * i) / N, c = 0.5 + ((L - 0.5) * (i + 1)) / N;
    blade(a, s * half(a), c, s * half(c), 0.13, H + 0.12);
  }
  blade(0.5, -half(0.5), 0.5, half(0.5), 0.22, H + 0.25);
  blade(L, -half(L), L, half(L), 0.13, H + 0.12);
  // diagonal lattice clipped to the outline
  const cell = 1.05;
  const inside = (x: number, z: number) => x > 0.5 && x < L && Math.abs(z) < half(x);
  for (const s of [-1, 1]) for (let k = -14; k < 24; k++) {
    let start: [number, number] | null = null, last: [number, number] = [0, 0];
    for (let u = 0; u <= 260; u++) {
      const x = 0.5 + (u / 260) * (L - 0.5), z = s * (x - 0.5) - s * k * cell * Math.SQRT1_2 * 1.42;
      if (inside(x, z)) { if (!start) start = [x, z]; last = [x, z]; }
      else if (start) { if (Math.hypot(last[0] - start[0], last[1] - start[1]) > 0.3) blade(...start, ...last, t); start = null; }
    }
    if (start && Math.hypot(last[0] - start[0], last[1] - start[1]) > 0.3) blade(...start, ...last, t);
  }
  // root fairing and actuator shaft
  b.tube([-1.0, 0, 0], [0.7, 0, 0], 0.62, 14, 0.5, false);
  return b.build();
}

export interface VehicleModel {
  root: Group;
  engines: EngineSet;
  update(s: Sim): void;
}

export function buildBooster(): VehicleModel {
  const root = new Group();
  const steel = boosterSteel(), dark = structure(new Color(0.12, 0.12, 0.125), 0.6, 0.7), frame = structure(new Color(0.48, 0.47, 0.46), 0.42, 0.95);
  const R = BOOSTER.radius;
  // tank wall with domes visible through the hot-stage truss
  root.add(mesh(lathe([[R - 0.35, 0.02], [R + 0.02, 0.05], [R, 1.2], [R, 67.6], [R - 0.12, 67.75]], 128), steel));
  root.add(mesh(lathe([[R - 0.12, 67.7], [4.1, 68.5], [3.2, 69.35], [2.0, 69.95], [0.8, 70.2], [0.01, 70.25]], 96, 0.9), steel));
  // aft closeout behind the engines
  root.add(mesh(lathe([[R - 0.35, 0.02], [R - 0.42, 0.9], [0.01, 1.05]], 64), dark));

  // integrated hot-stage ring: open truss
  const hs = new Builder(), n = 28;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, c = ((i + 0.5) / n) * Math.PI * 2, d = ((i + 1) / n) * Math.PI * 2, r = R - 0.16;
    const at = (x: number, y: number): P3 => [r * Math.sin(x), y, r * Math.cos(x)];
    hs.beam(at(a, 67.6), at(c, 71.7), 0.17, 0.24);
    hs.beam(at(d, 67.6), at(c, 71.7), 0.17, 0.24);
  }
  root.add(mesh(hs.build(), frame));
  root.add(mesh(lathe([[R - 0.34, 71.62], [R + 0.03, 71.62], [R + 0.03, 72.3], [R - 0.34, 72.3], [R - 0.34, 71.62]], 96), frame));

  // chines, raceway and vents
  const ch = new Builder();
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const x = (R + 0.42) * Math.sin(a), z = (R + 0.42) * Math.cos(a);
    ch.box(x, 9.6, z, 1.7, 15.2, 1.0, a);
    ch.add(plate([[-0.85, 0], [0.85, 0], [0.45, 2.4], [-0.45, 2.4]], 0.7, (u, v, w) => {
      const rr = R + 0.3 + w; return [rr * Math.sin(a) + u * Math.cos(a), 17.2 + v, rr * Math.cos(a) - u * Math.sin(a)];
    }));
  }
  ch.box(1.1, 34, -(R + 0.12), 0.55, 64, 0.34);
  ch.box(1.9, 34, -(R + 0.02), 0.28, 64, 0.26);
  for (let i = 0; i < 10; i++) { const a = 0.35 + i * 0.63; ch.box((R + 0.1) * Math.sin(a), 44.5 + (i % 2) * 0.8, (R + 0.1) * Math.cos(a), 0.45, 0.6, 0.25, a); }
  root.add(mesh(ch.build(), steel));

  // three grid fins in a T, with the catch lugs beneath the two that face the arms
  const finG = gridFin(), fm = finMat();
  const fins = [Math.PI / 2, -Math.PI / 2, 0].map((a) => {
    const hold = new Group(); hold.rotation.y = a - Math.PI / 2; hold.position.set(0, 61.6, 0);
    const f = mesh(finG, fm); f.position.x = R + 0.55; hold.add(f); root.add(hold);
    return f;
  });
  const lug = new Builder();
  for (const s of [-1, 1]) {
    lug.box(s * (R + 0.55), BOOSTER.catchY + 0.42, 0, 1.75, 0.8, 1.5);
    lug.tube([s * (R + 0.2), BOOSTER.catchY + 0.42, 0], [s * (R + 0.3), BOOSTER.catchY + 3.0, 0], 1.0, 14, 0.7, false);
  }
  lug.tube([0, BOOSTER.catchY + 0.8, R - 0.1], [0, BOOSTER.catchY + 2.6, R + 0.2], 0.9, 14, 0.7, false);
  root.add(mesh(lug.build(), frame));

  const engines = new EngineSet(BOOSTER.engines, 0.9);
  root.add(engines.group);

  return {
    root, engines,
    update(s) {
      engines.update(s.gimbal.x * BOOSTER.gimbalMax, s.gimbal.z * BOOSTER.gimbalMax, (i) => s.engines[i].level);
      const d = 22 * DEG;
      // the two side fins do pitch and roll, the third yaw and roll
      fins[0].rotation.x = clamp(s.surf.x + s.surf.y * 0.6, -1, 1) * d;
      fins[1].rotation.x = clamp(-s.surf.x + s.surf.y * 0.6, -1, 1) * d;
      fins[2].rotation.x = clamp(s.surf.z + s.surf.y * 0.6, -1, 1) * d;
    },
  };
}

/** Nose radius at height y: a tangent-ogive-like curve above the barrel. */
const noseR = (y: number) => {
  const y0 = 37.6, y1 = SHIP.length, t = clamp((y - y0) / (y1 - y0), 0, 1);
  return SHIP.radius * Math.pow(Math.max(0, 1 - Math.pow(t, 2.05)), 0.62);
};

export function buildShip(): VehicleModel {
  const root = new Group();
  const hull = shipHull(), dark = structure(new Color(0.12, 0.12, 0.125), 0.6, 0.7), fm = flapMat(), frame = structure(new Color(0.45, 0.44, 0.43), 0.45, 0.95);
  const R = SHIP.radius;
  const prof: [number, number][] = [[R - 0.25, 0], [R, 0.04], [R, 37.6]];
  for (let i = 1; i <= 40; i++) { const y = 37.6 + (SHIP.length - 37.6) * Math.sin(((i / 40) * Math.PI) / 2); prof.push([Math.max(noseR(y), 0.01), y]); }
  root.add(mesh(lathe(prof, 160, 0.6), hull));
  root.add(mesh(lathe([[R - 0.25, 0], [R - 0.3, 2.9], [0.01, 3.1]], 64), dark));

  // lift/catch lugs, payload door outline, vents
  const d = new Builder();
  for (const s of [-1, 1]) {
    d.box(s * (R + 0.35), SHIP.catchY + 0.38, 0, 1.9, 0.75, 1.05);
    d.tube([s * R, SHIP.catchY + 0.4, 0], [s * (R + 0.1), SHIP.catchY + 2.0, 0], 0.7, 12, 0.35, false);
  }
  d.box(0, 34.2, -(R + 0.02), 7.6, 0.09, 0.12); d.box(0, 32.4, -(R + 0.02), 7.6, 0.09, 0.12);
  d.box(-0.9, 17, -(R + 0.1), 0.4, 30, 0.24);
  root.add(mesh(d.build(), frame));

  // flaps hinge along the hull; the group's y axis is the hinge line
  const mk = (poly: [number, number][], t: number) => mesh(plate(poly, t, (u, v, w) => [u, v, w * clamp(1.15 - u * 0.12, 0.35, 1)]), fm);
  const aftPoly: [number, number][] = [[0, 0], [4.3, 0.5], [4.55, 3.2], [4.35, 8.2], [1.2, 14.6], [0, 15.2]];
  const fwdPoly: [number, number][] = [[0, 0], [3.1, 0.7], [3.35, 2.6], [2.9, 5.2], [0.55, 7.7], [0, 7.8]];
  const flaps: { pivot: Group; s: number; fwd: boolean }[] = [];
  const hinge = new Builder();
  for (const s of [-1, 1]) {
    const aft = new Group(); aft.position.set(s * (R - 0.05), 0.9, 0.25);
    const g1 = new Group(); g1.scale.x = s; g1.add(mk(aftPoly, 0.75)); aft.add(g1); root.add(aft);
    flaps.push({ pivot: aft, s, fwd: false });
    hinge.tube([s * (R - 0.05), 0.9, 0.25], [s * (R - 0.05), 16.1, 0.25], 0.42, 14, 0.36, false);
    // forward flaps follow the narrowing nose and sit slightly to leeward
    const y0 = 40.6, y1 = 48.2, r0 = noseR(y0) * 0.985, r1 = noseR(y1) * 0.985, lee = -0.32;
    const f = new Group(); f.position.set(s * r0 * Math.cos(lee), y0, r0 * Math.sin(lee));
    const g2 = new Group(); g2.scale.x = s; g2.add(mk(fwdPoly, 0.55)); f.add(g2);
    const lean = new Group(); lean.position.copy(f.position); f.position.set(0, 0, 0);
    const dir = new Vector3(s * (r1 - r0) * Math.cos(lee), y1 - y0, (r1 - r0) * Math.sin(lee)).normalize();
    lean.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), dir);
    lean.add(f); root.add(lean);
    flaps.push({ pivot: f, s, fwd: true });
    hinge.tube([s * r0 * Math.cos(lee), y0, r0 * Math.sin(lee)], [s * r1 * Math.cos(lee), y1, r1 * Math.sin(lee)], 0.34, 14, 0.26, false);
  }
  root.add(mesh(hinge.build(), fm));

  const engines = new EngineSet(SHIP.engines, 2.6);
  root.add(engines.group);
  let fold = 0;
  return {
    root, engines,
    update(s) {
      const booster = s.spec.kind === 'booster';
      engines.update(booster ? 0 : s.gimbal.x * SHIP.gimbalMax, booster ? 0 : s.gimbal.z * SHIP.gimbalMax, (i) => (booster ? (s.t > 0.8 ? 1 : 0) : s.engines[i].level));
      // flaps lie folded back when upright, spread when broadside; differential folds steer
      const spread = booster ? 0.0 : clamp(1 - Math.abs(s.va.length() < 8 ? 1 : s.va.dot(this.root.userData.nose as Vector3) / s.va.length()) * 1.2, 0, 1);
      fold += (spread - fold) * 0.06;
      for (const f of flaps) {
        const u = booster ? 0 : (f.fwd ? 1 : -1) * -s.surf.x * 0.8 + f.s * s.surf.y * 0.7 + f.s * (f.fwd ? 1 : -1) * s.surf.z * 0.4;
        const open = clamp(18 + (1 - fold) * 46 - u * 22, 2, 80) * DEG;
        f.pivot.rotation.y = f.s * open; // swing towards the leeward (-z) side
      }
    },
  };
}
