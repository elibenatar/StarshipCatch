import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { Autopilot } from '../src/sim/autopilot.ts';
import { Flight } from '../src/sim/flight.ts';
import { coast, fromInertial, orbit, timeToDescend, toInertial, type State } from '../src/sim/orbit.ts';
import { DT, Sim, type Start } from '../src/sim/sim.ts';
import { altitude, DEG, EARTH_SPIN, fieldAccel, groundXZ, latLon, LOCAL_ALT, MU, R_EARTH } from '../src/sim/world.ts';

/** Above the tower at mission time met, moving at the given speed (seen from space) and climb angle, heading east. */
function over(alt: number, speed: number, met = 0, climb = 0): { pos: Vector3; vel: Vector3 } {
  const s = toInertial(new Vector3(0, alt, 0), new Vector3(), met), up = s.r.clone().normalize(), east = EARTH_SPIN.clone().cross(s.r).normalize();
  s.v.copy(east).multiplyScalar(speed * Math.cos(climb)).addScaledVector(up, speed * Math.sin(climb));
  const pos = new Vector3(), vel = new Vector3(); fromInertial(s, met, pos, vel); return { pos, vel };
}
const circular = (alt: number) => Math.sqrt(MU / (R_EARTH + alt));
const ship = (alt: number, speed: number, met = 1000, climb = 0) => new Sim({ scenario: 'ship', wind: 'calm', from: { met, ...over(alt, speed, met, climb), q: new Quaternion(), prop: 70e3 } });
/** Plain fourth-order integration of gravity alone, sharing no code with the closed-form coast. */
function march(s: State, t: number, n: number): State {
  const g = (r: Vector3) => r.clone().multiplyScalar(-MU / r.length() ** 3), r = s.r.clone(), v = s.v.clone(), h = t / n;
  for (let i = 0; i < n; i++) {
    const k1 = v.clone(), l1 = g(r), k2 = v.clone().addScaledVector(l1, h / 2), l2 = g(r.clone().addScaledVector(k1, h / 2)), k3 = v.clone().addScaledVector(l2, h / 2), l3 = g(r.clone().addScaledVector(k2, h / 2)), k4 = v.clone().addScaledVector(l3, h), l4 = g(r.clone().addScaledVector(k3, h));
    r.addScaledVector(k1.add(k4).addScaledVector(k2.add(k3), 2), h / 6); v.addScaledVector(l1.add(l4).addScaledVector(l2.add(l3), 2), h / 6);
  }
  return { r, v };
}

describe('frames', () => {
  it('goes to space axes and back without loss', () => {
    const p = new Vector3(4e6, -3e6, 5e6), v = new Vector3(3000, 6000, -2500), a = new Vector3(), b = new Vector3();
    fromInertial(toInertial(p, v, 54321), 54321, a, b); expect(a.distanceTo(p)).toBeLessThan(1e-6); expect(b.distanceTo(v)).toBeLessThan(1e-9);
  });
  it('a parked vehicle is carried east at the speed of the ground', () => {
    expect(toInertial(new Vector3(), new Vector3(), 0).v.length()).toBeCloseTo(7.2921159e-5 * R_EARTH * Math.cos(25.9973 * DEG), 6);
  });
  it('knows where on Earth it is', () => {
    const at = (x: number, y: number, z: number) => { const l = latLon(new Vector3(x, y, z)); return [l.lat / DEG, l.lon / DEG]; };
    expect(at(0, 0, 0)[0]).toBeCloseTo(25.9973, 6); expect(at(0, 0, 0)[1]).toBeCloseTo(-97.1571, 6);
    expect(at(0, 0, -111195)[0]).toBeCloseTo(26.997, 2); expect(at(100e3, 0, 0)[1]).toBeCloseTo(-96.157, 2);
    expect(at(0, -2 * R_EARTH, 0)[0]).toBeCloseTo(-25.9973, 5); expect(at(0, -2 * R_EARTH, 0)[1]).toBeCloseTo(82.8429, 5);
    expect(Math.hypot(groundXZ(new Vector3(1, -2 * R_EARTH, 0)).x) / 1e3).toBeCloseTo((Math.PI * R_EARTH) / 1e3, 0); // the far side is half a turn away
  });
  it('leaves gravity as it was where the landings happen', () => {
    const p = new Vector3(30e3, LOCAL_ALT - 2000, -20e3), v = new Vector3(), r = new Vector3(p.x, p.y + R_EARTH, p.z);
    expect(altitude(p)).toBeLessThan(LOCAL_ALT); expect(fieldAccel(p, v, new Vector3()).distanceTo(r.clone().multiplyScalar(-MU / r.length() ** 3))).toBeLessThan(1e-12);
  });
});

describe('orbits', () => {
  it('reads a 200 km orbit correctly', () => {
    const { pos, vel } = over(200e3, circular(200e3)), o = orbit(toInertial(pos, vel, 0));
    expect(o.peri / 1e3).toBeCloseTo(200, 3); expect(o.apo / 1e3).toBeCloseTo(200, 3); expect(o.period / 60).toBeCloseTo(88.35, 1);
    expect(o.inc / DEG).toBeCloseTo(25.9973, 3); // due east from the pad
  });
  it('coasts exactly on any path', () => {
    for (const [alt, sp, climb, t] of [[200e3, 7788, 0, 5000], [200e3, 9500, 0, 9000], [250e3, 6000, 0.3, 400], [200e3, 12500, 0.2, 20000], [200e3, Math.sqrt((2 * MU) / (R_EARTH + 200e3)), 0.1, 6000], [200e3, 9500, 0, -3000]]) {
      const { pos, vel } = over(alt, sp, 0, climb), s = toInertial(pos, vel, 0), a = coast(s, t), b = march(s, t, 20000);
      expect(a.r.distanceTo(b.r)).toBeLessThan(0.05); expect(a.v.distanceTo(b.v)).toBeLessThan(1e-4);
    }
  });
  it('does not drift, however the time is cut up', () => {
    const { pos, vel } = over(200e3, 7850, 0, 0.004), s = toInertial(pos, vel, 0), day = 86400, one = coast(s, day), many = { r: s.r.clone(), v: s.v.clone() };
    for (let i = 0; i < 8640; i++) coast(many, day / 8640, many);
    expect(many.r.distanceTo(one.r)).toBeLessThan(0.05);
    const a = orbit(s), b = orbit(many); expect(b.peri).toBeCloseTo(a.peri, 1); expect(b.apo).toBeCloseTo(a.apo, 1);
  });
  it('times the high point, the low point and the way down', () => {
    const { pos, vel } = over(200e3, 7950, 0, 0.01), s = toInertial(pos, vel, 0), o = orbit(s);
    expect(orbit(coast(s, o.toApo)).apo).toBeCloseTo(coast(s, o.toApo).r.length() - R_EARTH, 0); expect(coast(s, o.toPeri).r.length() - R_EARTH).toBeCloseTo(o.peri, 0);
    const d = over(200e3, 7700, 0, 0.02), e = toInertial(d.pos, d.vel, 0), t = timeToDescend(e, 180e3), at = coast(e, t);
    expect(at.r.length() - R_EARTH).toBeCloseTo(180e3, 1); expect(at.r.dot(at.v)).toBeLessThan(0);
    expect(timeToDescend(s, 100e3)).toBe(Infinity);
    const out = over(200e3, 12000, 0, 0.1); expect(timeToDescend(toInertial(out.pos, out.vel, 0), 180e3)).toBe(Infinity);
  });
});

describe('a ship in orbit', () => {
  it('holds a 200 km orbit for a whole turn, stepped the slow way', () => {
    const s = ship(200e3, circular(200e3)), want = coast(toInertial(s.pos, s.vel, s.met), 5301), n = Math.round(5301 / DT);
    s.sas = false; s.rcs = false;
    for (let i = 0; i < n; i++) s.step(5301 / n);
    const o = s.orbit(); expect(Math.abs(o.peri - 200e3)).toBeLessThan(0.5); expect(Math.abs(o.apo - 200e3)).toBeLessThan(0.5);
    expect(toInertial(s.pos, s.vel, s.met).r.distanceTo(want.r)).toBeLessThan(5); expect(s.outcome).toBe('flying'); expect(s.pred).toBeNull();
  }, 30000);
  it('jumps a day ahead and is where it should be, still pointing the right way', () => {
    const s = ship(220e3, circular(220e3)); s.setMode('pro'); const a = s.orbit(); expect(s.coast(86400)).toBe(86400);
    const b = s.orbit(); expect(b.peri).toBeCloseTo(a.peri, 0); expect(b.apo).toBeCloseTo(a.apo, 0); expect(s.met).toBeCloseTo(87400, 6);
    const v = toInertial(s.pos, s.vel, s.met).v.normalize(), nose = toInertial(new Vector3(0, -R_EARTH, 0), new Vector3(0, 1, 0).applyQuaternion(s.q), s.met).v.normalize();
    expect(nose.dot(v)).toBeGreaterThan(0.999999);
  });
  it('holds prograde along the orbit, not along the ground', () => {
    const s = ship(200e3, circular(200e3)); s.setMode('pro'); for (let i = 0; i < 120 * 120; i++) s.step();
    const nose = toInertial(new Vector3(0, -R_EARTH, 0), new Vector3(0, 1, 0).applyQuaternion(s.q), s.met).v.normalize();
    expect(Math.acos(Math.min(1, nose.dot(toInertial(s.pos, s.vel, s.met).v.normalize()))) / DEG).toBeLessThan(0.5);
  });
  it('will not jump under power, and stops at the edge of the air', () => {
    const s = ship(200e3, 7700, 1000, 0.01); expect(s.coast(1e6)).toBeGreaterThan(100); expect(s.alt / 1e3).toBeCloseTo(180, 1); expect(s.coast(10)).toBe(0);
    const p = ship(200e3, circular(200e3)); p.ignite(); expect(p.coastLimit()).toBe(0);
  });
});

describe('several vehicles at once', () => {
  it('lands the booster exactly as it would alone, with a ship in orbit overhead', () => {
    const solo = new Sim({ scenario: 'booster', seed: 3, wind: 'breezy' }), sp = new Autopilot(solo), f = new Flight(), b = new Sim({ scenario: 'booster', seed: 3, wind: 'breezy' });
    f.add('booster', b, new Autopilot(b)); const up = f.add('ship', ship(200e3, circular(200e3), b.met)).sim;
    expect(f.coast(60)).toBe(0); // the booster cannot skip ahead
    while (!solo.finished) { sp.update(); solo.step(); f.step(); }
    expect(b.outcome).toBe('caught'); expect(b.pos.toArray()).toEqual(solo.pos.toArray()); expect(b.t).toBe(solo.t);
    expect(up.met).toBeCloseTo(b.met, 9); expect(up.outcome).toBe('flying'); expect(Math.abs(up.orbit().peri - 200e3)).toBeLessThan(200);
    // with the booster home, the ship is free to jump
    expect(f.coast(3600)).toBe(3600); expect(up.met).toBeCloseTo(b.met, 6); expect(b.outcome).toBe('caught'); f.step(); expect(b.tower.state).toBe('closed');
  }, 30000);
  it('hands a vehicle over in mid-flight, and it still comes home', () => {
    const a = new Sim({ scenario: 'booster', seed: 2, wind: 'calm' }), pa = new Autopilot(a); while (!a.separated || a.t < 6) { pa.update(); a.step(); }
    const from: Start = { met: a.met, pos: a.pos, vel: a.vel, q: a.q, w: a.w, prop: a.prop, propStart: a.propStart }, b = new Sim({ scenario: 'booster', seed: 2, wind: 'calm', from }), pb = new Autopilot(b);
    while (!b.finished && b.t < 600) { pb.update(); b.step(DT); } expect(b.outcome).toBe('caught');
  });
  it('refuses vehicles on different clocks', () => {
    const f = new Flight(); f.add('a', ship(200e3, circular(200e3), 1000)); expect(() => f.add('b', ship(200e3, circular(200e3), 2000))).toThrow(/clock/);
  });
});
