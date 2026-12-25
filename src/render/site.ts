import { Color, CylinderGeometry, Group, InstancedMesh, Matrix4, Mesh, PlaneGeometry, Quaternion, ShadowMaterial, SphereGeometry, Vector3, type BufferGeometry, type Material } from 'three';
import { Builder, plate, type P3 } from './geo.ts';
import { cladding, concrete, lampMat, structure, tankMat } from './materials.ts';
import { PAD1, TOWER, type Tower } from '../sim/tower.ts';
import { mulberry32 } from '../sim/world.ts';

const solid = (g: BufferGeometry, m: Material, cast = true) => { const x = new Mesh(g, m); x.castShadow = cast; x.receiveShadow = true; return x; };
const CAP = 10; // height of the clad machinery head
const BAY = 5.9;

/** Lattice of one tower. Every face carries chevrons between heavy corner columns, with gusset plates. */
function towerFrame(b: Builder, top: number, thin: Builder) {
  const h = TOWER.half - 0.75, c: [number, number][] = [[-h, -h], [h, -h], [h, h], [-h, h]];
  for (const [x, z] of c) b.beam([x, 0, z], [x, top, z], 1.55);
  const n = Math.floor((top - 4) / BAY);
  for (let i = 0; i <= n; i++) {
    const y = 4 + i * BAY;
    for (let k = 0; k < 4; k++) {
      const [ax, az] = c[k], [bx, bz] = c[(k + 1) % 4], mx = (ax + bx) / 2, mz = (az + bz) / 2;
      b.beam([ax, y, az], [bx, y, bz], 0.62);
      if (i === n) continue;
      // chevron: from the middle of the lower beam up to both columns
      b.beam([mx, y, mz], [ax, y + BAY * 0.94, az], 0.5); b.beam([mx, y, mz], [bx, y + BAY * 0.94, bz], 0.5);
      const ry = ax === bx ? Math.PI / 2 : 0;
      b.box(mx, y + 0.35, mz, 2.3, 1.1, 0.16, ry);
      for (const [px, pz] of [[ax, az], [bx, bz]]) b.box(px + (mx - px) * 0.16, y + BAY * 0.9, pz + (mz - pz) * 0.16, 1.6, 1.3, 0.16, ry);
    }
    if (i % 2 === 0) thin.box(0, y, 0, h * 2, 0.12, h * 2);
  }
  // rails for the carriage on the outer corners, stairs, conduits
  for (const z of [-1, 1]) for (const x of [-1, 1]) thin.box(x * (h + 0.95), top * 0.5 + 20, z * (h + 0.35), 0.32, top - 44, 0.5);
  for (const [x, z] of [[-3, -3.6], [-0.6, -3.6], [-3, -1.6], [-0.6, -1.6]]) thin.beam([x, 2, z], [x, top - 4, z], 0.22);
  for (let y = 4; y < top - 8; y += 3) { thin.beam([-3, y, -3.6], [-0.6, y + 3, -3.6], 0.28, 0.9); thin.box(-1.8, y + 3, -2.6, 2.6, 0.1, 2.2); }
  for (let i = 0; i < 7; i++) thin.tube([-h - 0.9, 2, -3.6 + i * 1.1], [-h - 0.9, top - 4, -3.6 + i * 1.1], 0.17, 6);
}

/** Walkway handrail along a segment. */
function railing(b: Builder, a: P3, c: P3, posts = 8, h = 1.1) {
  for (const k of [0.5, 1]) b.beam([a[0], a[1] + h * k, a[2]], [c[0], c[1] + h * k, c[2]], 0.07);
  for (let i = 0; i <= posts; i++) { const t = i / posts, x = a[0] + (c[0] - a[0]) * t, y = a[1] + (c[1] - a[1]) * t, z = a[2] + (c[2] - a[2]) * t; b.beam([x, y, z], [x, y + h, z], 0.07); }
}

function towerHead(b: Builder, clad: Builder, thin: Builder, top: number) {
  // corrugated box that overhangs towards the arms, with a railed roof
  clad.box(1.3, top + CAP / 2, 0, 15.6, CAP - 1.4, 13.8);
  b.box(1.3, top + 0.35, 0, 16.2, 0.7, 14.4); b.box(1.3, top + CAP - 0.35, 0, 16.2, 0.7, 14.4);
  const x0 = -6.7, x1 = 9.3, z = 7.1, y = top + CAP;
  railing(thin, [x0, y, -z], [x1, y, -z], 12); railing(thin, [x0, y, z], [x1, y, z], 12); railing(thin, [x1, y, -z], [x1, y, z], 10); railing(thin, [x0, y, -z], [x0, y, z], 10);
  for (const [px, pz, h] of [[-5, -5, 5], [3, 4, 2.2], [6, -3, 1.8], [-2, 2, 3]]) thin.tube([px, y, pz], [px, y + h, pz], 0.09, 5);
  b.box(-1, y + 0.8, 1, 4, 1.6, 3); b.box(5, y + 0.55, -3, 2.4, 1.1, 2);
}

/** One chopstick, reaching along +x from its hinge at the origin. s = side (+1 south). Top chord level with the rail. */
function armGeo(s: number, b: Builder, thin: Builder, plank: Builder) {
  const L = TOWER.armLength, w = 2.3, r = 0.42;
  const za = s * 0.15, zb = s * w;
  const root = 9.2, depth = 6.4, deep = 16.6;
  const under = (x: number) => (x < root ? -depth - (deep - depth) * Math.pow(1 - x / root, 1.25) : -depth);
  for (const z of [za, zb]) {
    b.beam([-0.6, -0.55, z], [L, -0.55, z], 0.85, 0.7);
    b.tube([root, -depth, z], [L - 4.6, -depth, z], r, 8);
    b.tube([L - 4.6, -depth, z], [L - 0.7, -0.8, z], r, 8);
    b.tube([L - 4.6, -depth, z], [L - 6.4, -depth - 3.4, z * 0.8], 0.2, 6); // hanging bumper strut
    b.tube([L - 6.4, -depth - 3.4, z * 0.8], [L - 9.6, -depth, z], 0.2, 6);
    // deep triangular bracket at the root
    b.tube([root, -depth, z], [0, -deep, z], r * 1.15, 8);
    b.tube([root, -0.8, z], [0, -deep, z], r * 1.1, 8);
    b.tube([root * 0.42, -0.8, z], [0, -deep, z], r, 8);
    b.tube([0, -0.8, z], [0, -deep, z], r * 1.2, 8);
    // web
    const n = 5, x0 = root, x1 = L - 4.6;
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      b.tube([x, -0.8, z], [x, under(x), z], 0.27, 7);
      if (i < n) { const x2 = x0 + ((x1 - x0) * (i + 1)) / n; b.tube([i % 2 ? x : x2, -0.8, z], [i % 2 ? x2 : x, -depth, z], 0.3, 7); }
    }
  }
  for (let i = 0; i <= 9; i++) { const x = (L * i) / 9.4; b.beam([x, -0.6, za], [x, -0.6, zb], 0.34); if (x > root && x < L - 4) b.tube([x, -depth, za], [x, -depth, zb], 0.2, 6); }
  // landing rail on its shock absorbers along the inner edge
  b.box(L * 0.55, -0.2, 0, L * 0.86, 0.4, 1.7);
  for (let i = 0; i < 8; i++) b.box(L * (0.16 + i * 0.112), -0.5, 0, 0.8, 0.4, 0.9);
  b.box(L * 0.55, 0.1, s * 0.72, L * 0.84, 0.5, 0.14);
  // walkway with handrails and clutter on the outer side
  plank.box(L * 0.47, 0.02, s * 1.75, L * 0.86, 0.1, 1.05);
  railing(thin, [1.2, 0.05, s * 2.35], [L - 1.4, 0.05, s * 2.35], 16); railing(thin, [1.2, 0.05, s * 1.2], [L * 0.8, 0.05, s * 1.2], 12);
  const rnd = mulberry32(s > 0 ? 3 : 4);
  for (let i = 0; i < 9; i++) b.box(2 + rnd() * (L - 5), 0.45, s * 1.7, 0.6 + rnd() * 1.4, 0.7 + rnd() * 0.6, 0.6);
  // hinge barrel and actuator
  b.tube([0, 1.2, s * 0.9], [0, -deep - 0.8, s * 0.9], 0.75, 14, 0.75, false);
  b.beam([3.2, -3.4, zb], [-1.4, -3.4, s * 4.4], 0.6);
}

export class Site {
  readonly group = new Group();
  /** The factory, three kilometres up the road. */
  readonly far = new Group();
  private readonly arms: Group[] = [];
  private readonly carriage = new Group();
  private readonly cables: Mesh;
  private readonly block: Mesh;
  readonly shadow: Mesh;

  constructor() {
    const steel = structure(new Color(0.235, 0.25, 0.275), 0.55, 0.4), black = structure(new Color(0.045, 0.047, 0.052), 0.5, 0.4), thinMat = structure(new Color(0.11, 0.115, 0.125), 0.6, 0.4);
    const conc = concrete(), tank = tankMat(), lamp = lampMat(), pale = structure(new Color(0.5, 0.49, 0.47), 0.75, 0.1), clad = cladding(), plankMat = structure(new Color(0.42, 0.34, 0.2), 0.7, 0.2);
    const g = this.group;
    const T = TOWER.height - CAP;

    const makeTower = (x: number, z: number) => {
      const o = new Group(); o.position.set(x, 0, z);
      const t = new Builder(), cl = new Builder(), th = new Builder();
      towerFrame(t, T, th); towerHead(t, cl, th, T);
      // panelled lower half: full height on two faces, part way on the others
      const H = TOWER.half + 0.12;
      cl.box(H, 32, 0, 0.24, 64, 12.6); cl.box(0, 32, H, 12.6, 64, 0.24); cl.box(0, 23, -H, 12.6, 46, 0.24); cl.box(-H, 14, 0, 0.24, 28, 12.6);
      t.box(0, 3, 0, 15.5, 6, 15.5);
      o.add(solid(t.build(), steel), solid(cl.build(), clad), solid(th.build(), thinMat));
      return o;
    };
    g.add(makeTower(0, 0));

    // travelling carriage: two railed rings joined by dark tubes
    const c = new Builder(), cr = new Builder(), h = TOWER.half + 0.9;
    for (const y of [-0.6, -17]) {
      for (const z of [-h, h]) c.beam([-h, y, z], [h, y, z], 0.8);
      for (const x of [-h, h]) c.beam([x, y, -h], [x, y, h], 0.8);
      for (const z of [-1, 1]) { c.box(0, y + 0.42, z * (h + 0.5), 2 * h + 3.4, 0.1, 1.3); railing(cr, [-h - 1.6, y + 0.45, z * (h + 1.1)], [h + 1.2, y + 0.45, z * (h + 1.1)], 12); }
      c.box(-h - 0.5, y + 0.42, 0, 1.3, 0.1, 2 * h + 2); railing(cr, [-h - 1.1, y + 0.45, -h - 1], [-h - 1.1, y + 0.45, h + 1], 12);
    }
    for (const z of [-h, h]) { for (const x of [-h * 0.85, h]) c.tube([x, -0.6, z], [x, -17, z], 0.42, 8); c.tube([-h * 0.85, -17, z], [h, -0.6, z], 0.34, 8); c.tube([-h * 0.85, -0.6, z], [h, -17, z], 0.34, 8); }
    c.box(h + 0.4, 1.3, 0, 1.6, 2.2, 4);
    this.carriage.add(solid(c.build(), black), solid(cr.build(), thinMat));
    for (const side of [-1, 1]) {
      const a = new Group(), ab = new Builder(), at = new Builder(), ap = new Builder();
      a.position.set(TOWER.hingeX, 0, side * TOWER.hingeZ);
      armGeo(side, ab, at, ap);
      a.add(solid(ab.build(), black), solid(at.build(), thinMat), solid(ap.build(), plankMat));
      this.carriage.add(a); this.arms.push(a);
    }
    g.add(this.carriage);
    this.cables = solid(new CylinderGeometry(0.1, 0.1, 1, 5), thinMat, false); g.add(this.cables);
    const bl = new Builder(); bl.box(0, 0, 0, 1.5, 2.2, 2.2); bl.tube([0, 1, 0], [0, 3.4, 0], 0.5, 10, 0.2, false); bl.tube([0, -1, 0], [0, -2.4, 0], 0.35, 8);
    this.block = solid(bl.build(), black); g.add(this.block);

    // ship quick-disconnect arm, swung clear to the north
    const qd = new Builder(), qt = new Builder(), qy = 74, ql = 27;
    for (const x of [-2.1, 2.1]) {
      qd.beam([x, qy, -5], [x, qy, -5 - ql], 0.6); qd.beam([x, qy + 3.4, -5], [x, qy + 3.2, -5 - ql], 0.5);
      for (let i = 0; i < 9; i++) { const z0 = -5 - (ql * i) / 9, z1 = -5 - (ql * (i + 1)) / 9; qd.beam([x, qy + (i % 2 ? 3.4 : 0), z0], [x, qy + (i % 2 ? 0 : 3.4), z1], 0.28); qd.beam([x, qy, z1], [x, qy + 3.3, z1], 0.26); }
      qd.tube([x, qy - 9, -5.4], [x, qy - 0.2, -5 - ql * 0.62], 0.36, 8);
      for (let i = 1; i < 4; i++) qd.tube([x, qy - 9 + i * 2.2, -5.4 - i * 4.1], [x, qy, -5.4 - i * 4.1 + 1.6], 0.2, 6);
    }
    for (let i = 0; i < 7; i++) qd.beam([-2.1, qy, -7 - i * 4], [2.1, qy, -7 - i * 4], 0.3);
    qt.box(0, qy + 3.6, -5 - ql / 2, 4.4, 0.1, ql); railing(qt, [-2.2, qy + 3.6, -5], [-2.2, qy + 3.6, -5 - ql], 16); railing(qt, [2.2, qy + 3.6, -5], [2.2, qy + 3.6, -5 - ql], 16);
    const rq = mulberry32(21);
    for (let i = 0; i < 26; i++) qt.box(-1.6 + rq() * 3.2, qy + 4.1 + rq() * 0.8, -5 - ql * (0.45 + rq() * 0.55), 0.5 + rq(), 0.6 + rq() * 1.4, 0.5 + rq() * 1.2);
    for (let i = 0; i < 6; i++) qt.tube([-1.7 + i * 0.68, qy + 1.4, -5], [-1.7 + i * 0.68, qy + 1.4, -5 - ql], 0.16, 6);
    g.add(solid(qd.build(), black), solid(qt.build(), thinMat));

    // launch mount: a bunker with sloped flanks, a round opening and an open flame trench
    const m = new Builder(), mx = TOWER.catchX + 1, dk = new Builder();
    const flank = (sx: number, sz: number, ry: number) => m.add(plate([[-11.5, 0], [11.5, 0], [7.6, 15], [-7.6, 15]], 1.4, (u, v, t) => {
      const out = 14.5 - v * 0.42 + t; const x = u * Math.cos(ry) + out * Math.sin(ry), z = -u * Math.sin(ry) + out * Math.cos(ry); return [mx + x * sx, v, z * sz];
    }));
    flank(1, 1, Math.PI / 2); flank(1, 1, -Math.PI / 2); flank(1, 1, Math.PI);
    for (const s of [-1, 1]) m.add(plate([[-11.5, 0], [-4.5, 0], [-4.5, 15], [-7.6, 15]], 1.4, (u, v, t) => [mx + u * s, v, 14.5 - v * 0.42 + t]));
    for (let i = 0; i < 44; i++) { const a = (i / 44) * Math.PI * 2; dk.box(mx + 6.35 * Math.sin(a), 15.4, 6.35 * Math.cos(a), 1.0, 1.9, 2.3, a); }
    for (const [x, z, sx, sz] of [[-7.6, 0, 1.6, 15.2], [7.6, 0, 1.6, 15.2], [0, -7.6, 13.6, 1.6], [0, 7.6, 13.6, 1.6], [-5.9, -5.9, 3, 3], [5.9, -5.9, 3, 3], [-5.9, 5.9, 3, 3], [5.9, 5.9, 3, 3]]) dk.box(mx + x, 15.0, z, sx, 1.4, sz);
    dk.box(mx - 7, 17.2, -5.6, 3.4, 3.4, 3); dk.box(mx + 6.6, 16.8, 6.2, 2.4, 2.4, 2.4);
    for (let i = 0; i < 20; i++) { const a = (i / 20) * Math.PI * 2; dk.beam([mx + 5.6 * Math.sin(a), 16.3, 5.6 * Math.cos(a)], [mx + 5.0 * Math.sin(a), 17.4, 5.0 * Math.cos(a)], 0.42); }
    dk.add(plate([[-4.6, 0], [4.6, 0], [4.6, 25], [-4.6, 25]], 0.5, (u, v, t) => [mx + u, 13 - v * 0.52 + t, -8 + v * 1.05])); // deflector ramp
    g.add(solid(m.build(), clad), solid(dk.build(), black));

    // apron, roads, berms and the low blast wall
    const ap = new Builder();
    ap.box(20, -0.35, 0, 150, 0.9, 118); ap.box(-128, -0.4, 4, 160, 0.9, 92); ap.box(170, -0.42, 52, 170, 0.9, 18, -0.36);
    ap.box(PAD1.x, -0.35, PAD1.z, 140, 0.9, 110); ap.box(-300, -0.42, 78, 260, 0.86, 12, 0.32);
    g.add(solid(ap.build(), conc, false));
    const bm = new Builder();
    for (const [x, z, l, ry] of [[62, -56, 46, 0], [-20, -58, 40, 0], [92, 20, 60, Math.PI / 2]] as const) bm.add(plate([[-l / 2, 0], [l / 2, 0], [l / 2 - 7, 6.5], [-l / 2, 6.5]], 3.2, (u, v, t) => [x + u * Math.cos(ry) + (t * (1.6 - v / 6.5)) * Math.sin(ry), v, z - u * Math.sin(ry) + (t * (1.6 - v / 6.5)) * Math.cos(ry)]));
    g.add(solid(bm.build(), black));

    // tank farm west of the tower
    const k = new Builder(), caps = new SphereGeometry(1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    const vertical = (x: number, z: number, r: number, H: number) => { k.cyl(x, 0, z, r, H, 28); k.add(caps.clone(), new Matrix4().makeScale(r, r * 0.42, r).setPosition(x, H, z)); };
    for (let i = 0; i < 5; i++) vertical(-92 - i * 14.5, -22, 3.4, 27);
    for (let i = 0; i < 3; i++) vertical(-92 - i * 9.5, 30, 2.6, 24);
    const lying = (x: number, z: number, r: number, l: number) => {
      const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
      k.add(new CylinderGeometry(r, r, l, 24), new Matrix4().compose(new Vector3(x, r + 1.2, z), q, new Vector3(1, 1, 1)));
      for (const s of [-1, 1]) { k.add(new SphereGeometry(r, 18, 12), new Matrix4().makeScale(0.6, 1, 1).setPosition(x + (s * l) / 2, r + 1.2, z)); k.box(x + s * l * 0.32, 0.7, z, 1, 1.6, r * 1.5); }
    };
    for (let i = 0; i < 9; i++) lying(-170, -38 + i * 7.4, 2.1, 34);
    for (let i = 0; i < 6; i++) lying(-128, 6 + i * 5.4, 1.8, 30);
    g.add(solid(k.build(), tank));

    // pipe racks, sheds, pumps
    const pr = new Builder(), rk = new Builder();
    for (let i = 0; i < 8; i++) pr.tube([-150, 3 + (i % 2) * 1.1, 0 + i * 0.95], [8, 3 + (i % 2) * 1.1, 0 + i * 0.95], 0.32, 7);
    for (let i = 0; i < 16; i++) for (const z of [-0.6, 7.6]) rk.beam([-148 + i * 10, 0, z], [-148 + i * 10, 4.8, z], 0.36);
    for (let i = 0; i < 16; i++) rk.beam([-148 + i * 10, 2.4, -0.6], [-148 + i * 10, 2.4, 7.6], 0.3);
    for (let i = 0; i < 9; i++) for (let j = 0; j < 3; j++) { const x = -112 + i * 4.6, y = j * 3.2; rk.beam([x, 0, -46], [x, 9.6, -46], 0.3); rk.beam([x, 0, -38], [x, 9.6, -38], 0.3); rk.beam([-112, y + 3.2, -46 + 8 * (j % 2)], [-75, y + 3.2, -46 + 8 * (j % 2)], 0.26); }
    for (const [x, z] of [[-40, -44], [-28, -44], [-16, -44]]) { pr.tube([x, 0, z], [x, 24, z], 1.7, 16, 1.7, false); pr.add(new SphereGeometry(1.7, 14, 8), new Matrix4().makeTranslation(x, 24, z)); }
    const sh = new Builder(), rnd = mulberry32(9);
    // cabins, pump skids and parked trucks in loose rows either side of the farm
    const cab = new Builder();
    for (let i = 0; i < 34; i++) {
      const s = i % 2 ? 1 : -1, x = -226 + Math.floor(i / 2) * 11.4 + rnd() * 3, z = s * (55 + (i % 3) * 5 + rnd()), k = rnd();
      if (k < 0.2) continue;
      if (k < 0.55) { sh.box(x, 1.75, z, 8.5, 2.7, 2.5); sh.box(x, 3.2, z, 8.8, 0.18, 2.9); cab.box(x - 1.6, 1.55, z + s * -1.27, 0.95, 2.1, 0.08); cab.box(x + 1.5, 1.95, z + s * -1.27, 1.5, 0.9, 0.08); cab.box(x, 0.25, z, 8.2, 0.5, 2.2); }
      else if (k < 0.8) { cab.box(x, 0.5, z, 5.5, 0.5, 2.1); sh.tube([x - 2.2, 1.6, z], [x + 1.6, 1.6, z], 0.85, 12, 0.85, false); cab.box(x + 2.2, 1.5, z, 0.9, 1.6, 1.4); }
      else { sh.box(x + 2.4, 1.35, z, 1.9, 1.7, 2.0); cab.box(x - 0.6, 1.0, z, 4.2, 0.7, 2.0); cab.box(x, 0.45, z, 5.8, 0.6, 1.6); }
    }
    g.add(solid(cab.build(), black));
    sh.box(-38, 5, 32, 26, 10, 14); sh.box(-34, 3.4, -30, 18, 6.8, 10); sh.box(-68, 4, 0, 1.6, 8, 88);
    g.add(solid(pr.build(), tank), solid(rk.build(), black), solid(sh.build(), pale));

    // Pad 1: older tower, its ring mount on legs, arms parked low
    const p1 = makeTower(PAD1.x, PAD1.z), pa = new Builder();
    for (const s of [-1, 1]) { pa.beam([7, 44, s * 6], [40, 44, s * 13], 1.3); pa.beam([7, 38, s * 6], [36, 39, s * 12], 1.1); for (let i = 0; i < 7; i++) pa.beam([9 + i * 4.2, 38.4, s * (6.4 + i * 0.85)], [11 + i * 4.2, 44, s * (6.7 + i * 0.85)], 0.5); }
    pa.beam([7, 45, -8], [7, 45, 8], 1.2); pa.beam([7, 28, -8], [7, 28, 8], 1.2);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; pa.beam([36 + 9 * Math.sin(a), 0, 9 * Math.cos(a)], [36 + 8 * Math.sin(a), 18, 8 * Math.cos(a)], 2.3); }
    for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; pa.box(36 + 7.6 * Math.sin(a), 19, 7.6 * Math.cos(a), 2.4, 3.4, 4.4, a); }
    p1.add(solid(pa.build(), black)); g.add(p1);

    // floodlight masts and lamps
    const mast = new Builder(), bulbs: P3[] = [];
    for (const [x, z] of [[62, -52], [62, 52], [-18, -58], [-18, 60], [-120, -52], [-120, 50], [-210, 0], [PAD1.x - 50, PAD1.z - 45], [PAD1.x + 56, PAD1.z + 40]]) {
      mast.tube([x, 0, z], [x, 27, z], 0.42, 8, 0.2); mast.box(x, 27, z, 4.6, 0.5, 0.6);
      for (let i = 0; i < 4; i++) bulbs.push([x - 1.8 + i * 1.2, 26.4, z]);
    }
    for (let y = 14; y < TOWER.height - 16; y += 17.4) for (const s of [-1, 1]) { bulbs.push([6.5, y, s * 5.8]); bulbs.push([PAD1.x + 6.5, y, PAD1.z + s * 5.8]); }
    g.add(solid(mast.build(), steel));
    const im = new InstancedMesh(new SphereGeometry(0.34, 8, 6), lamp, bulbs.length);
    bulbs.forEach((b, i) => im.setMatrixAt(i, new Matrix4().makeTranslation(...b)));
    im.frustumCulled = false; g.add(im);

    // factory: two tall bays and the long low hall, laid out along the road
    const f = new Builder(), fx = -2850, fz = 1000, ry = Math.atan2(0.79, 0.61);
    const put = (u: number, v: number, w: number, H: number, d: number) => { const x = fx + u * 0.61 + v * 0.79, z = fz - u * 0.79 + v * 0.61; f.box(x, H / 2, z, w, H, d, ry); };
    put(-70, 10, 118, 116, 128); put(24, -20, 58, 92, 96); put(150, 40, 46, 92, 60); put(120, -60, 330, 26, 140); put(330, 20, 160, 18, 110); put(-190, -30, 90, 24, 80);
    this.far.add(solid(f.build(), clad, false));

    // invisible plane that carries shadows onto the traced ground
    const plane = new Mesh(new PlaneGeometry(1400, 1400), new ShadowMaterial({ opacity: 0.62 }));
    plane.rotation.x = -Math.PI / 2; plane.position.set(0, 0.02, 0); plane.receiveShadow = true; plane.renderOrder = 5;
    this.shadow = plane; g.add(plane);
  }

  update(t: Tower) {
    this.carriage.position.y = t.railY;
    this.arms[0].rotation.y = t.angle[0];
    this.arms[1].rotation.y = -t.angle[1];
    const top = TOWER.height - CAP + 0.6, y0 = t.railY + 7, l = top - y0;
    this.cables.scale.set(9, l, 9); this.cables.position.set(8.2, y0 + l / 2, 0);
    this.block.position.set(8.2, t.railY + 4.6, 0);
  }
}
