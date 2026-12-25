import { BufferGeometry, CanvasTexture, Color, DoubleSide, Float32BufferAttribute, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion, SphereGeometry, Vector3, type Material } from 'three';
import { Builder, lathe, plate, type P3 } from './geo.ts';
import { bellMat, boosterSteel, finMat, flapMat, shipHull, structure } from './materials.ts';
import { BOOSTER, SHIP, type EngineDef } from '../sim/specs.ts';
import type { Sim } from '../sim/sim.ts';
import { clamp, DEG } from '../sim/world.ts';
import { PORTS, PORT_R, type Port } from './rcs.ts';

/** Names the material's counterpart in the Ultra set. */
const tag = <T extends Material>(m: T, name: string) => { m.userData.hull = name; return m; };
const mesh = (g: BufferGeometry, m: Material) => { const x = new Mesh(g, m); x.castShadow = x.receiveShadow = true; return x; };

/** Bell profile: throat at y=0, exit at y=-len. */
function bell(rExit: number, len: number, rThroat: number): BufferGeometry {
  const pts: [number, number][] = [];
  const n = 14;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push([rExit - (rExit - rThroat) * Math.pow(t, 2.1), -len + len * t]);
  }
  const k = rExit > 1 ? 0.62 : 1; // powerhead: chamber, pumps, a collar
  pts.push([rThroat * 1.7, len * 0.04], [0.34, len * 0.10], [0.36, len * 0.34 * k], [0.47, len * 0.38 * k], [0.47, len * 0.56 * k], [0.33, len * 0.62 * k], [0.33, len * 0.9 * k], [0.01, len * 0.94 * k]);
  return lathe(pts, 24, 0.8);
}

class EngineSet {
  readonly group = new Group();
  private readonly meshes: { mesh: InstancedMesh; idx: number[]; len: number }[] = [];
  private readonly m = new Matrix4(); private readonly q = new Quaternion(); private readonly p = new Vector3(); private readonly one = new Vector3(1, 1, 1);

  constructor(private readonly defs: EngineDef[], y: number) {
    const mat = tag(bellMat(), 'bell');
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

/** Sooty paint for the engine bays: matt, so that it does not mirror the sky and pass for a hole. */
const bay = () => structure(new Color(0.17, 0.155, 0.145), 0.9, 0.05);
/** A shell hidden above an engine bay's roof. Its only job is to keep sunlight from creeping in at the roof's edge. */
const lightPlug = (r: number, y0: number, y1: number) => lathe([[0.01, y1], [r, y1], [r, y0]], 64);

/** One waffle fin lying flat (airflow along y), rooted at the origin and reaching along +x. */
function gridFin(): BufferGeometry {
  const L = 4.5, W = 4.3, H = 0.62, t = 0.05;
  const half = (x: number) => (W / 2) * (x < 0.9 ? 0.6 + (0.4 * x) / 0.9 : x > L - 0.9 ? 1 - 0.3 * ((x - L + 0.9) / 0.9) : 1);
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
  const cell = 0.78;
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

/** Thruster ports: dark round holes with a thin lip, laid on the curve of the skin. radius: of the hull at a height. */
function thrusterPorts(ports: Port[], radius: (y: number) => number): Group {
  const N = 28, g = new Group();
  const patch = (r0: number, r1: number, lift: number, m: Material) => {
    const pos: number[] = [], nor: number[] = [], idx: number[] = [];
    for (const p of ports) {
      const slope = (radius(p.y + 0.1) - radius(p.y - 0.1)) / 0.2, c = 1 / Math.hypot(1, slope), base = pos.length / 3;
      for (let i = 0; i <= N; i++) for (const r of [r0, r1]) {
        const a = (i / N) * Math.PI * 2, y = p.y + r * Math.cos(a) * c, R = radius(y) + lift, h = p.az + (r * p.wide * Math.sin(a)) / R;
        pos.push(R * Math.sin(h), y, R * Math.cos(h)); nor.push(c * Math.sin(h), -slope * c, c * Math.cos(h));
        if (i < N && r === r0) { const k = base + i * 2; idx.push(k, k + 1, k + 2, k + 2, k + 1, k + 3); }
      }
    }
    const b = new BufferGeometry(); b.setAttribute('position', new Float32BufferAttribute(pos, 3)); b.setAttribute('normal', new Float32BufferAttribute(nor, 3)); b.setIndex(idx);
    const x = new Mesh(b, m); x.receiveShadow = true; g.add(x);
  };
  patch(0, PORT_R, 0.014, new MeshBasicMaterial({ color: 0x000000, side: DoubleSide }));
  patch(PORT_R, PORT_R + 0.025, 0.014, new MeshStandardMaterial({ color: 0x4a4744, roughness: 0.5, metalness: 0.9, side: DoubleSide }));
  return g;
}

export interface VehicleModel {
  root: Group;
  engines: EngineSet;
  update(s: Sim): void;
}

export function buildBooster(): VehicleModel {
  const root = new Group();
  const steel = tag(boosterSteel(), 'booster'), dark = structure(new Color(0.05, 0.05, 0.055), 0.6, 0.6), frame = structure(new Color(0.62, 0.62, 0.62), 0.4, 0.9), white = structure(new Color(0.72, 0.73, 0.74), 0.55, 0.3);
  const R = BOOSTER.radius;
  // tank wall, forward dome visible through the hot-stage truss
  root.add(mesh(lathe([[R - 0.3, 5.5], [R, 5.55], [R, 68.2], [R - 0.12, 68.35]], 160), steel));
  root.add(mesh(lathe([[R - 0.12, 68.35], [4.1, 68.9], [3.2, 69.65], [2.0, 70.2], [0.8, 70.45], [0.01, 70.5]], 160, 0.9), steel));
  // thrust section: a pale collar bristling with fittings, then the engines hang below it in the open
  root.add(mesh(lathe([[R - 0.75, 3.3], [R - 0.12, 3.5], [R - 0.1, 4.25], [R + 0.12, 4.35], [R + 0.12, 4.95], [R - 0.08, 5.05], [R - 0.08, 5.6]], 128, 0.5), white));
  // closing plate, listed from the centre out so that it faces down, towards the engines
  root.add(mesh(new Builder().add(lathe([[0.01, 3.2], [R - 1.2, 3.1], [R - 0.75, 3.3]], 128)).add(lightPlug(R - 0.2, 3.55, 5.2)).build(), bay()));
  const sk = new Builder(), sw = new Builder();
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
    sk.box((R + 0.1) * s, 4.65, (R + 0.1) * c, 0.34, 0.5, 0.3, a);
    if (i % 2) sk.tube([(R - 0.1) * s, 4.3, (R - 0.1) * c], [(R - 0.35) * s, 2.5, (R - 0.35) * c], 0.11, 6, 0.11, false);
    else sw.box((R + 0.02) * s, 3.85, (R + 0.02) * c, 0.4, 0.55, 0.22, a);
  }
  // blast shields between the outer engines
  for (let i = 0; i < 20; i++) { const a = ((i + 0.5) / 20) * Math.PI * 2; sk.box(4.05 * Math.sin(a), 2.35, 4.05 * Math.cos(a), 0.5, 1.9, 0.7, a); }
  sk.add(lathe([[4.12, 3.35], [4.12, 2.8], [4.2, 2.8], [4.35, 3.3], [4.12, 3.35]], 64));
  for (let i = 0; i < 8; i++) { const a = 0.2 + (i / 8) * Math.PI * 2; sw.tube([(R + 0.1) * Math.sin(a), 5.0, (R + 0.1) * Math.cos(a)], [(R + 0.28) * Math.sin(a + 0.1), 6.7, (R + 0.28) * Math.cos(a + 0.1)], 0.16, 7, 0.16, false); }
  root.add(mesh(sk.build(), dark), mesh(sw.build(), white));

  // integrated hot-stage ring: open zigzag truss under a tubular rim
  const hs = new Builder(), hk = new Builder(), n = 24;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, c = ((i + 0.5) / n) * Math.PI * 2, d = ((i + 1) / n) * Math.PI * 2, r = R - 0.16;
    const at = (x: number, y: number): P3 => [r * Math.sin(x), y, r * Math.cos(x)];
    hs.beam(at(a, 68.5), at(c, 71.7), 0.2, 0.26); hs.beam(at(d, 68.5), at(c, 71.7), 0.2, 0.26);
    hk.box((R + 0.02) * Math.sin(a), 67.9, (R + 0.02) * Math.cos(a), 0.32, 0.75, 0.16, a);
  }
  root.add(mesh(hs.build(), frame), mesh(hk.build(), dark));
  root.add(mesh(lathe([[R - 0.3, 71.6], [R + 0.05, 71.6], [R + 0.05, 71.95], [R - 0.1, 72.3], [R - 0.3, 72.3], [R - 0.3, 71.6]], 128), frame));

  // four long chines low on the hull, blade-edged and tapering to a point
  const ch = new Builder();
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2, s = Math.sin(a), c = Math.cos(a);
    const to = (u: number, v: number, o: number): P3 => [(R + o) * s + u * c, v, (R + o) * c - u * s];
    for (const sd of [-1, 1]) ch.add(plate([[0, 5.8], [1, 5.8], [1, 23.2], [0, 27.4]], 0.06, (u, v, w) => { const k = u; return to(sd * (1.05 * (1 - k)) + w, v, 0.02 + 1.12 * k); }));
    ch.add(plate([[-0.05, 5.8], [0.05, 5.8], [0.05, 23.2], [-0.05, 23.2]], 0.1, (u, v, w) => to(u, v, 1.12 + w)));
    ch.add(plate([[-1.05, 0], [1.05, 0], [0, 1.12]], 0.05, (u, v, w) => to(u, 5.8 + w, v)));
  }
  ch.box(1.1, 26, -(R + 0.08), 0.42, 41, 0.24);
  for (let i = 0; i < 10; i++) { const a = 0.35 + i * 0.63; ch.box((R + 0.06) * Math.sin(a), 44.3 + (i % 2) * 0.8, (R + 0.06) * Math.cos(a), 0.4, 0.5, 0.16, a); }
  for (const a of [0.35, 2.5, 4.4]) ch.tube([(R - 0.1) * Math.sin(a), 49.6, (R - 0.1) * Math.cos(a)], [(R + 0.22) * Math.sin(a), 49.6, (R + 0.22) * Math.cos(a)], 0.5, 18, 0.46, false);
  root.add(mesh(ch.build(), steel));

  // three grid fins in a T, with the catch lugs beneath the two that face the arms
  const finG = gridFin(), fm = tag(finMat(), 'fin'), fy = BOOSTER.catchY + 1.65;
  const fins = [Math.PI / 2, -Math.PI / 2, 0].map((a) => {
    const hold = new Group(); hold.rotation.y = a - Math.PI / 2; hold.position.set(0, fy, 0);
    const f = mesh(finG, fm); f.position.x = R + 0.35; hold.add(f); root.add(hold);
    return f;
  });
  const lug = new Builder();
  for (const s of [-1, 1]) {
    lug.box(s * (R + 0.55), BOOSTER.catchY + 0.42, 0, 1.75, 0.8, 1.3);
    lug.tube([s * (R + 0.1), BOOSTER.catchY + 0.42, 0], [s * (R + 0.15), BOOSTER.catchY + 2.7, 0], 0.8, 14, 0.6, false);
  }
  lug.tube([0, BOOSTER.catchY + 0.6, R - 0.1], [0, BOOSTER.catchY + 2.4, R + 0.1], 0.75, 14, 0.6, false);
  root.add(mesh(lug.build(), dark));

  root.add(thrusterPorts(PORTS.booster, () => R));

  const engines = new EngineSet(BOOSTER.engines, 1.75);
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

/** Painted hull number, wrapped onto the steel. */
function hullNumber(text: string, y: number, ang: number, h: number, r: number): Mesh {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.font = '700 230px "Barlow Semi Condensed", "Arial Narrow", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 256, 138);
  // chipped by the ride up
  x.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 260; i++) { x.globalAlpha = 0.25 + ((i * 37) % 60) / 100; x.fillRect((i * 197) % 512, (i * 101) % 256, 1 + (i % 4), 1 + (i % 7)); }
  const t = new CanvasTexture(c); t.anisotropy = 8;
  const w = h * 2, seg = 12, pos: number[] = [], uv: number[] = [], nor: number[] = [], idx: number[] = [];
  // reads along the hull with its top towards the flap, as it is painted
  for (let i = 0; i <= seg; i++) for (const v of [0, 1]) { const a = ang + ((i / seg - 0.5) * h) / r; pos.push(r * Math.sin(a), y + (v - 0.5) * w, r * Math.cos(a)); nor.push(Math.sin(a), 0, Math.cos(a)); uv.push(1 - v, i / seg); }
  for (let i = 0; i < seg; i++) { const k = i * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  const m = new Mesh(g, new MeshStandardMaterial({ map: t, alphaTest: 0.4, color: 0xd8dadd, roughness: 0.6, metalness: 0, side: DoubleSide }));
  m.receiveShadow = true; return m;
}

/** Nose radius at height y: a tangent-ogive-like curve above the barrel. */
const noseR = (y: number) => {
  const y0 = 37.6, y1 = SHIP.length, t = clamp((y - y0) / (y1 - y0), 0, 1);
  return SHIP.radius * Math.pow(Math.max(0, 1 - Math.pow(t, 2.05)), 0.62);
};

export function buildShip(): VehicleModel {
  const root = new Group();
  const hull = tag(shipHull(), 'ship'), fm = tag(flapMat(), 'flap'), frame = structure(new Color(0.45, 0.44, 0.43), 0.45, 0.95);
  const R = SHIP.radius;
  const prof: [number, number][] = [[R - 0.25, 0], [R, 0.04], [R, 37.6]];
  for (let i = 1; i <= 40; i++) { const y = 37.6 + (SHIP.length - 37.6) * Math.sin(((i / 40) * Math.PI) / 2); prof.push([Math.max(noseR(y), 0.01), y]); }
  root.add(mesh(lathe(prof, 160, 0.6), hull));
  // the engine bay: its roof, then the inside of the skirt, listed from the centre out so that they face the engines
  const eb = new Builder().add(lathe([[0.01, 3.1], [R - 0.3, 2.9], [R - 0.25, 0]], 160)).add(lightPlug(R - 0.3, 2.9, 4.6));
  // spokes and a ring under the roof, and housings round the flap hinges
  for (let i = 0; i < 12; i++) { const a = ((i + 0.5) / 12) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a); eb.beam([1.75 * s, 2.98, 1.75 * c], [(R - 0.32) * s, 2.86, (R - 0.32) * c], 0.11, 0.2); }
  eb.add(lathe([[1.68, 3.0], [1.68, 2.84], [1.84, 2.84], [1.84, 3.0]], 48));
  for (const s of [-1, 1]) eb.tube([s * (R - 0.22), 0.86, 0.25], [s * (R - 0.22), 3.0, 0.25], 0.4, 14, 0.4, false);
  root.add(mesh(eb.build(), bay()));

  // lift/catch lugs, payload door outline, vents
  const d = new Builder();
  for (const s of [-1, 1]) {
    d.tube([s * (R - 0.2), SHIP.catchY + 0.38, -0.25], [s * (R + 0.95), SHIP.catchY + 0.38, -0.25], 0.26, 16, 0.22, false);
  }
  // payload door seams, lifting points and antenna covers
  for (const y of [32.4, 34.2]) for (let i = 0; i < 7; i++) { const a = Math.PI + (i - 3) * 0.27; d.box((R + 0.01) * Math.sin(a), y, (R + 0.01) * Math.cos(a), 1.22, 0.07, 0.05, a); }
  for (let i = 0; i < 14; i++) { const a = Math.PI - 1.1 + (i % 5) * 0.55, y = 5 + i * 2.6; d.box((R + 0.05) * Math.sin(a), y, (R + 0.05) * Math.cos(a), 0.5, 0.36, 0.14, a); }
  d.box(-0.9, 17, -(R + 0.1), 0.4, 30, 0.24);
  root.add(mesh(d.build(), frame));
  for (const s of [-1, 1]) root.add(hullNumber('S46', 12.6, s * (Math.PI / 2 + 0.42), 1.75, R + 0.015));

  // tiled fairings that carry the airflow round the lugs
  const fair = new Builder();
  for (const s of [-1, 1]) fair.add(new SphereGeometry(1, 28, 16), new Matrix4().makeScale(0.42, 2.1, 0.7).setPosition(s * (R - 0.06), SHIP.catchY + 0.9, 0.15));
  root.add(mesh(fair.build(), tag(flapMat(true), 'tile')));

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

  root.add(thrusterPorts(PORTS.ship, noseR));

  const engines = new EngineSet(SHIP.engines, 2.3);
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
