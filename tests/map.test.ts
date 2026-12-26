import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { MapCam } from '../src/ui/mapcam.ts';
import { drawMap, inside, outline, shores } from '../src/ui/map.ts';
import { LAND } from '../src/ui/land.ts';
import { earthAxes } from '../src/sim/orbit.ts';
import { Sim } from '../src/sim/sim.ts';
import { Autopilot } from '../src/sim/autopilot.ts';

const r = new Vector3(0, 6571e3, 0), n = new Vector3(0.2, 0, -1).normalize(), DEG = Math.PI / 180;
const run = (c: MapCam, t = 2, at = r) => { for (let i = 0; i < t * 60; i++) c.update(1 / 60, at, n); };
const fresh = () => { const c = new MapCam(); c.update(1 / 60, r, n); return c; };
const square = (c: MapCam) => Math.abs(c.face.dot(c.up)) + Math.abs(c.face.dot(c.right)) + Math.abs(c.up.dot(c.right)) + Math.abs(c.right.clone().cross(c.up).dot(c.face) - 1);
/** Where a point shows, in Earth radii from the middle. */
const seen = (c: MapCam, p: Vector3) => { const v = p.clone().sub(c.mid).divideScalar(6371e3); return [v.dot(c.right) * c.zoom, v.dot(c.up) * c.zoom]; };

describe('the big map', () => {
  it('takes hold without a jump, at any zoom', () => {
    for (const d of [0, -900]) { const c = fresh(); c.scroll(d); run(c); const f = c.face.clone(), u = c.up.clone(); c.drag(0, 0); run(c, 0.1); expect(c.free).toBe(true); expect(c.face.angleTo(f)).toBeLessThan(1e-3); expect(c.up.angleTo(u)).toBeLessThan(1e-3); }
  });
  it('turns the ground with the pointer', () => {
    const c = fresh(); c.R = 300; const p = c.face.clone().multiplyScalar(6371e3); c.drag(30, 0); run(c, 0.1); expect(seen(c, p)[0] * 300).toBeGreaterThan(20); expect(seen(c, p)[0] * 300).toBeLessThan(31);
    const e = fresh(); e.R = 300; const q = e.face.clone().multiplyScalar(6371e3); e.drag(0, 30); run(e, 0.1); expect(seen(e, q)[1] * 300).toBeLessThan(-28); expect(seen(e, q)[1] * 300).toBeGreaterThan(-31);
  });
  it('goes all the way round, never over the top, and stays square', () => {
    const c = fresh(); c.R = 300; for (let i = 0; i < 400; i++) { c.drag(17, 23); c.update(1 / 60, r, n); expect(square(c)).toBeLessThan(1e-9); } expect(c.up.dot(n)).toBeGreaterThan(0.05);
    for (let i = 0; i < 800; i++) { c.drag(-5, -23); c.update(1 / 60, r, n); } expect(c.up.dot(n)).toBeGreaterThan(0.05); expect(c.face.angleTo(n) / DEG).toBeGreaterThan(170);
  });
  it('holds still while the ship flies on, and rides along when left alone', () => {
    const on = r.clone().applyAxisAngle(n, 1), a = fresh(), f = a.face.clone(); run(a, 1, on); expect(a.face.angleTo(f)).toBeGreaterThan(0.5);
    const b = fresh(); b.drag(40, 0); run(b, 0.1); const g = b.face.clone(); run(b, 1, on); expect(b.face.angleTo(g)).toBeLessThan(1e-9);
  });
  it('zooms within limits, and closes on the ship', () => {
    const c = fresh(); c.scroll(-1e5); run(c); expect(c.zoom).toBeCloseTo(14, 1); expect(Math.hypot(...seen(c, r))).toBeLessThan(0.01); c.scroll(1e5); run(c); expect(c.zoom).toBeCloseTo(0.3, 2);
  });
  it('follows the ship while the view turns round it', () => {
    const c = fresh(); c.onShip = true; run(c); c.drag(200, 60); c.scroll(-600); const on = r.clone().applyAxisAngle(n, 2); run(c, 2, on); expect(Math.hypot(...seen(c, on))).toBeLessThan(1e-6);
  });
  it('glides back to where it started, even with the ship racing round', () => {
    const c = fresh(), f = c.face.clone(); c.drag(500, 200); c.scroll(-700); c.onShip = true; run(c); c.recentre(); let last = c.face.clone(), most = 0; const at = r.clone();
    for (let i = 0; i < 240; i++) { at.applyAxisAngle(n, 0.02); c.update(1 / 60, at, n); most = Math.max(most, c.face.angleTo(last)); last = c.face.clone(); }
    expect(most).toBeLessThan(0.35); expect(c.zoom).toBeCloseTo(1, 2); expect(c.face.angleTo(f.applyAxisAngle(n, 4.8))).toBeLessThan(0.02); expect(c.free).toBe(false);
  });
});

describe('land on the map', () => {
  const { north, lon0, lon90 } = earthAxes(), at = (v: Vector3): [number, number] => [(Math.atan2(v.dot(lon90), v.dot(lon0)) / DEG) * 4, (Math.asin(Math.max(-1, Math.min(1, v.dot(north)))) / DEG) * 4];
  const land = (lon: number, lat: number) => LAND.reduce((c, l) => c !== inside(l, lon * 4, lat * 4), false);
  it('knows land from sea', () => {
    for (const [lon, lat] of [[100, 67], [179, 67], [-177, 66], [0, -90], [120, -88], [-100, 40], [25, 5], [134, -25], [-60, -10]]) expect(land(lon, lat), `${lon} ${lat}`).toBe(true);
    for (const [lon, lat] of [[0, 90], [-150, 0], [-30, 30], [80, -30], [-150, 75], [0, -60], [170, 40]]) expect(land(lon, lat), `${lon} ${lat}`).toBe(false);
  });
  it('fills the right side of every coast, from any angle', () => {
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, any = () => { const z = rnd() * 2 - 1, a = rnd() * 2 * Math.PI, k = Math.sqrt(1 - z * z); return new Vector3(k * Math.cos(a), k * Math.sin(a), z); };
    const big = LAND.map((_, i) => i).filter((i) => LAND[i].length > 60); let wrong = 0, all = 0;
    for (let v = 0; v < 250; v++) {
      const face = v < 6 ? north.clone().multiplyScalar(v % 2 ? 1 : -1).addScaledVector(lon0, v * 0.03).normalize() : any(), right = new Vector3().crossVectors(any(), face).normalize(), up = new Vector3().crossVectors(face, right), back = at(face.clone().negate());
      const spots = Array.from({ length: 8 }, () => { let p = any(); while (p.dot(face) < 0.2) p = any(); return p; });
      for (const i of big) {
        const P = outline(shores()[i], right, up, face, 0.05), round = P !== null && inside(LAND[i], ...back);
        for (const p of spots) { const a = p.dot(right), b = p.dot(up); let c = round; if (P) for (let k = 0, j = P.length - 1; k < P.length; j = k++) if (P[k][1] > b !== P[j][1] > b && a < ((P[j][0] - P[k][0]) * (b - P[k][1])) / (P[j][1] - P[k][1]) + P[k][0]) c = !c; all++; if (c !== inside(LAND[i], ...at(p))) wrong++; }
      }
    }
    expect(wrong / all).toBeLessThan(0.001); // a spot right on a shore may go either way
  }, 60000);
});

describe('apogee and perigee on the map', () => {
  /** Draw the map on nothing, and hear what was written where. */
  const written = (s: Sim, cam: MapCam | null) => {
    const out: { t: string; x: number; y: number }[] = []; let tips = 0;
    const x = new Proxy({ measureText: (t: string) => ({ width: t.length * 7.5 }), createRadialGradient: () => ({ addColorStop() {} }), fillText: (t: string, a: number, b: number) => { out.push({ t, x: a, y: b }); }, closePath: () => { tips++; } } as Record<string, unknown>, { get: (o, k: string) => o[k] ?? (() => {}), set: () => true });
    drawMap(x as unknown as CanvasRenderingContext2D, cam ? 1600 : 200, cam ? 900 : 196, s, cam, 0.02); return { out, tips };
  };
  const check = (s: Sim, when: string) => { for (const turn of [0, 300, 600, 900, 901]) { const c = new MapCam(); written(s, c); if (turn > 900) c.scroll(-1e4); if (turn > 900) for (let i = 0; i < 60; i++) written(s, c); if (turn) { c.R = 300; c.drag(turn, 60); } const { out } = written(s, c); for (const w of ['Apogee', 'Perigee']) { const l = out.filter((o) => o.t.startsWith(w)); expect(l.length, `${w}, ${when}, turned ${turn}`).toBe(1); expect(l[0].x > 20 && l[0].x < 1580 && l[0].y > 100 && l[0].y < 700, `${w} on the picture, ${when}, turned ${turn}`).toBe(true); } } };
  it('shows both all the way up, round and down, from any side', () => {
    const b = new Sim({ scenario: 'booster', launch: true, wind: 'calm', seed: 4 }), a = new Autopilot(b); while (!b.separated) { a.update(); b.step(); }
    const s = b.shipAway(), q = new Autopilot(s); let next = 0; while (s.orbitAt < 0 && s.met < 700) { q.update(); s.step(); if (s.met > next) { check(s, `climbing at ${s.met.toFixed(0)} s`); next = s.met + 25; } } check(s, 'in orbit');
    const h = new Sim({ scenario: 'ship', orbit: true, seed: 1 }), p = new Autopilot(h); check(h, 'round orbit'); while (h.way) { p.update(); h.step(); if (p.phase === 'wait' && h.way && h.way.met - h.met > 200) h.coast(h.way.met - h.met - 150); } check(h, 'coming home');
  }, 40000);
  it('keeps them still on a round orbit while the ship moves on', () => {
    const s = new Sim({ scenario: 'ship', orbit: true, seed: 1 }), c = new MapCam(), at = () => written(s, c).out.find((o) => o.t.startsWith('Perigee'))!; c.drag(0, 0); at(); const p = at(); s.coast(900); const q = at(); expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeLessThan(60);
  });
});
