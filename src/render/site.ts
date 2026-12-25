import { Color, CylinderGeometry, Group, InstancedMesh, Matrix4, Mesh, PlaneGeometry, Quaternion, ShadowMaterial, SphereGeometry, Vector3, type BufferGeometry, type Material } from 'three';
import { Builder, type P3 } from './geo.ts';
import { concrete, lampMat, structure, tankMat } from './materials.ts';
import { PAD1, TOWER, type Tower } from '../sim/tower.ts';
import { mulberry32 } from '../sim/world.ts';

const solid = (g: BufferGeometry, m: Material, cast = true) => { const x = new Mesh(g, m); x.castShadow = cast; x.receiveShadow = true; return x; };

function towerFrame(b: Builder, top: number) {
  const h = TOWER.half - 0.7, c: [number, number][] = [[-h, -h], [h, -h], [h, h], [-h, h]];
  for (const [x, z] of c) b.beam([x, 0, z], [x, top, z], 1.35);
  const step = 8.7, n = Math.floor((top - 6) / step);
  for (let i = 0; i <= n; i++) {
    const y = 5 + i * step;
    for (let k = 0; k < 4; k++) {
      const [ax, az] = c[k], [bx, bz] = c[(k + 1) % 4];
      b.beam([ax, y, az], [bx, y, bz], 0.72);
      if (i < n) {
        const s = i % 2 === 0;
        b.beam(s ? [ax, y, az] : [bx, y, bz], s ? [bx, y + step, bz] : [ax, y + step, az], 0.5);
        if (k !== 1) b.beam(s ? [bx, y, bz] : [ax, y, az], s ? [ax, y + step, az] : [bx, y + step, bz], 0.34);
      }
    }
    if (i % 2 === 0) b.box(0, y, 0, h * 2, 0.18, h * 2);
  }
  // stair core and conduits
  b.box(-1.6, top / 2, -2.4, 2.6, top - 4, 2.2);
  for (let i = 0; i < 5; i++) b.tube([-h - 0.95, 2, -3 + i * 1.2], [-h - 0.95, top - 8, -3 + i * 1.2], 0.2, 7);
  // crown with pulley block and lightning mast
  b.box(0, top + 0.6, 0, 13.6, 1.4, 13.6);
  b.box(2.2, top + 2.6, 0, 9.5, 2.6, 5.6);
  b.beam([6.2, top + 2.4, -2], [9.2, top + 1.2, -2], 0.7); b.beam([6.2, top + 2.4, 2], [9.2, top + 1.2, 2], 0.7);
  b.tube([-3, top + 1, -3], [-3, top + 17, -3], 0.22, 6, 0.06);
}

/** One chopstick: a braced box truss reaching along +x from its hinge at the origin. s = side (+1 south). */
function armGeo(s: number): BufferGeometry {
  const b = new Builder(), L = TOWER.armLength, w = 1.5, H = 4.4;
  const y = (x: number) => -0.55 - H * (1 - 0.5 * (x / L)); // underside rises towards the tip
  const z0 = 0, z1 = s * w;
  for (const z of [z0, z1]) { b.beam([0, -0.45, z], [L, -0.45, z], 0.62); b.beam([0, y(0), z], [L, y(L), z], 0.56); }
  const n = 8;
  for (let i = 0; i <= n; i++) {
    const x = (L * i) / n;
    for (const z of [z0, z1]) b.beam([x, -0.45, z], [x, y(x), z], 0.36);
    b.beam([x, -0.45, z0], [x, -0.45, z1], 0.3); b.beam([x, y(x), z0], [x, y(x), z1], 0.3);
    if (i < n) {
      const x2 = (L * (i + 1)) / n;
      for (const z of [z0, z1]) b.beam(i % 2 ? [x, -0.45, z] : [x, y(x), z], i % 2 ? [x2, y(x2), z] : [x2, -0.45, z], 0.3);
      b.beam([x, -0.45, z0], [x2, -0.45, z1], 0.22);
    }
  }
  // hinge barrel, actuator
  b.tube([0, 1.6, s * 0.7], [0, y(0) - 1.6, s * 0.7], 0.95, 16, 0.95, false);
  b.beam([2.2, -2.6, z1], [-1.4, -2.6, s * 4.2], 0.55);
  // landing rail on its shock absorbers, along the inner edge
  b.box(L * 0.54, -0.18, 0, L * 0.86, 0.34, 1.75);
  for (let i = 0; i < 7; i++) b.box(L * (0.16 + i * 0.125), -0.42, 0, 0.7, 0.36, 0.8);
  return b.build();
}

export class Site {
  readonly group = new Group();
  private readonly arms: Group[] = [];
  private readonly carriage = new Group();
  private readonly cables: Mesh;
  readonly shadow: Mesh;

  constructor() {
    const steel = structure(new Color(0.21, 0.215, 0.225), 0.6, 0.45), armMat = structure(new Color(0.14, 0.142, 0.15), 0.55, 0.5);
    const conc = concrete(), tank = tankMat(), lamp = lampMat(), pale = structure(new Color(0.55, 0.54, 0.51), 0.75, 0.1);
    const g = this.group;

    // Pad 2 tower
    const t = new Builder(); towerFrame(t, TOWER.height - 4);
    g.add(solid(t.build(), steel));
    // travelling carriage and chopsticks
    const c = new Builder(), h = TOWER.half + 0.5;
    for (const z of [-h, h]) for (const y of [2.2, -6.2]) c.beam([-h * 0.7, y, z], [h, y, z], 0.95);
    for (const y of [2.2, -6.2]) c.beam([h, y, -h], [h, y, h], 0.95);
    for (const z of [-h, h]) { c.beam([h, 2.2, z], [h, -6.2, z], 0.95); c.beam([-h * 0.7, 2.2, z], [-h * 0.7, -6.2, z], 0.8); c.beam([-h * 0.7, -6.2, z], [h, 2.2, z], 0.55); }
    c.box(h + 0.3, 3.6, 0, 1.6, 1.8, 3.4);
    this.carriage.add(solid(c.build(), armMat));
    for (const side of [-1, 1]) {
      const a = new Group();
      a.position.set(TOWER.hingeX, 0, side * TOWER.hingeZ);
      a.add(solid(armGeo(side), armMat));
      this.carriage.add(a); this.arms.push(a);
    }
    g.add(this.carriage);
    this.cables = solid(new CylinderGeometry(0.16, 0.16, 1, 6), armMat, false);
    g.add(this.cables);

    // launch mount: flat-topped steel deck on a concrete box above the flame trench
    const m = new Builder(), mx = TOWER.catchX + 1;
    for (const z of [-11.5, 11.5]) m.box(mx, 8.2, z, 25, 16.4, 3.4);
    m.box(mx - 11, 8.2, 0, 3, 16.4, 23);
    g.add(solid(m.build(), conc));
    const deck = new Builder();
    for (let i = 0; i < 40; i++) { const a = (i / 40) * Math.PI * 2; deck.box(mx + 5.9 * Math.sin(a), 18, 5.9 * Math.cos(a), 1.05, 3, 2.1, a); }
    deck.box(mx - 9, 18, 0, 6.5, 2.6, 25); deck.box(mx + 9.2, 18, 0, 6.5, 2.6, 25); deck.box(mx, 18, -10, 13, 2.6, 5); deck.box(mx, 18, 10, 13, 2.6, 5);
    for (let i = 0; i < 20; i++) { const a = (i / 20) * Math.PI * 2; deck.beam([mx + 6.1 * Math.sin(a), 19.4, 6.1 * Math.cos(a)], [mx + 5.1 * Math.sin(a), 20.4, 5.1 * Math.cos(a)], 0.5); }
    // ridge of the water-cooled deflector
    deck.add(new CylinderGeometry(0.2, 11, 11, 4, 1), new Matrix4().makeRotationY(Math.PI / 4).setPosition(mx, 4.5, 0));
    g.add(solid(deck.build(), steel));

    // concrete apron and roads
    const ap = new Builder();
    ap.box(20, -0.35, 0, 150, 0.9, 118); ap.box(-128, -0.4, 4, 160, 0.9, 92); ap.box(170, -0.42, 52, 170, 0.9, 18, -0.36);
    ap.box(PAD1.x, -0.35, PAD1.z, 140, 0.9, 110); ap.box(-300, -0.42, 78, 260, 0.86, 12, 0.32);
    g.add(solid(ap.build(), conc, false));

    // tank farm west of the tower
    const k = new Builder(), caps = new SphereGeometry(1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    const vertical = (x: number, z: number, r: number, H: number) => { k.cyl(x, 0, z, r, H, 28); k.add(caps.clone(), new Matrix4().makeScale(r, r * 0.42, r).setPosition(x, H, z)); };
    for (let i = 0; i < 5; i++) vertical(-92 - i * 14.5, -22, 5.6, 32);
    for (let i = 0; i < 3; i++) vertical(-92 - i * 14.5, 28, 5.6, 32);
    const lying = (x: number, z: number, r: number, l: number) => {
      const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
      k.add(new CylinderGeometry(r, r, l, 24), new Matrix4().compose(new Vector3(x, r + 1.2, z), q, new Vector3(1, 1, 1)));
      for (const s of [-1, 1]) { k.add(new SphereGeometry(r, 18, 12), new Matrix4().makeScale(0.6, 1, 1).setPosition(x + (s * l) / 2, r + 1.2, z)); k.box(x + s * l * 0.32, 0.7, z, 1, 1.6, r * 1.5); }
    };
    for (let i = 0; i < 7; i++) lying(-170, -34 + i * 9.4, 2.1, 26);
    for (let i = 0; i < 4; i++) lying(-60, 40 + i * 6, 1.8, 20);
    g.add(solid(k.build(), tank));

    // pipe racks, berm, sheds, pumps
    const pr = new Builder();
    for (let i = 0; i < 6; i++) pr.tube([-150, 3 + (i % 2) * 1.1, 2 + i * 0.95], [8, 3 + (i % 2) * 1.1, 2 + i * 0.95], 0.32, 7);
    for (let i = 0; i < 16; i++) { pr.beam([-148 + i * 10, 0, 1.4], [-148 + i * 10, 4.8, 1.4], 0.36); pr.beam([-148 + i * 10, 0, 7.4], [-148 + i * 10, 4.8, 7.4], 0.36); pr.beam([-148 + i * 10, 2.4, 1.4], [-148 + i * 10, 2.4, 7.4], 0.3); }
    for (const [x, z] of [[-40, -44], [-28, -44], [-16, -44]]) { pr.tube([x, 0, z], [x, 24, z], 1.7, 16, 1.7, false); pr.add(new SphereGeometry(1.7, 14, 8), new Matrix4().makeTranslation(x, 24, z)); }
    g.add(solid(pr.build(), pale));
    const sh = new Builder(), rnd = mulberry32(9);
    for (let i = 0; i < 26; i++) {
      const x = -230 + rnd() * 190, z = (rnd() > 0.5 ? 1 : -1) * (52 + rnd() * 22);
      sh.box(x, 1.4 + rnd(), z, 5 + rnd() * 9, 2.8 + rnd() * 2.6, 2.6 + rnd() * 4, rnd() * 0.3);
    }
    sh.box(-38, 5, 32, 26, 10, 14); sh.box(-34, 3.4, -30, 18, 6.8, 10);
    // the wall that shields the farm from the pad
    sh.box(-72, 6, 0, 2.2, 12, 88);
    g.add(solid(sh.build(), pale));

    // Pad 1: older tower, its ring mount on legs, arms parked open
    const p1 = new Builder(); towerFrame(p1, PAD1.height - 4);
    for (const s of [-1, 1]) for (const y of [84, 80]) p1.beam([7, y, s * 6], [38, y, s * 22], 1.3);
    p1.beam([7, 86, -7], [7, 86, 7], 1.2); p1.beam([7, 79, -7], [7, 79, 7], 1.2);
    const olm: P3 = [36, 0, 0];
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; p1.beam([olm[0] + 9 * Math.sin(a), 0, 9 * Math.cos(a)], [olm[0] + 8 * Math.sin(a), 18, 8 * Math.cos(a)], 2.3); }
    for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; p1.box(olm[0] + 7.6 * Math.sin(a), 19, 7.6 * Math.cos(a), 2.4, 3.4, 4.4, a); }
    const tower1 = solid(p1.build(), steel); tower1.position.set(PAD1.x, 0, PAD1.z); g.add(tower1);

    // floodlight masts and lamps
    const mast = new Builder(), bulbs: P3[] = [];
    for (const [x, z] of [[62, -52], [62, 52], [-18, -58], [-18, 60], [-120, -46], [-120, 50], [-210, 0], [PAD1.x - 50, PAD1.z - 45], [PAD1.x + 56, PAD1.z + 40]]) {
      mast.tube([x, 0, z], [x, 27, z], 0.42, 8, 0.2); mast.box(x, 27, z, 4.6, 0.5, 0.6);
      for (let i = 0; i < 4; i++) bulbs.push([x - 1.8 + i * 1.2, 26.4, z]);
    }
    for (let y = 14; y < TOWER.height - 6; y += 17.4) for (const s of [-1, 1]) { bulbs.push([6.1, y, s * 5.4]); bulbs.push([PAD1.x + 6.1, y, PAD1.z + s * 5.4]); }
    g.add(solid(mast.build(), steel));
    const im = new InstancedMesh(new SphereGeometry(0.42, 8, 6), lamp, bulbs.length);
    bulbs.forEach((b, i) => im.setMatrixAt(i, new Matrix4().makeTranslation(...b)));
    im.frustumCulled = false; g.add(im);

    // invisible plane that carries shadows onto the traced ground
    const plane = new Mesh(new PlaneGeometry(1400, 1400), new ShadowMaterial({ opacity: 0.62 }));
    plane.rotation.x = -Math.PI / 2; plane.position.set(0, 0.02, 0); plane.receiveShadow = true; plane.renderOrder = 5;
    this.shadow = plane; g.add(plane);
  }

  update(t: Tower) {
    this.carriage.position.y = t.railY;
    this.arms[0].rotation.y = t.angle[0];
    this.arms[1].rotation.y = -t.angle[1];
    const top = TOWER.height - 1, l = top - t.railY - 4;
    this.cables.scale.set(6, l, 1.5); this.cables.position.set(7.4, t.railY + 4 + l / 2, 0);
  }
}
