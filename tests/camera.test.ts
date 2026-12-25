import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Quaternion } from 'three';
import { Cameras } from '../src/cameras.ts';
import { Autopilot } from '../src/sim/autopilot.ts';
import { Sim, DT } from '../src/sim/sim.ts';
import type { VehicleKind } from '../src/sim/specs.ts';

/** A camera on a real flight, with a mouse to drag it by. */
function rig(kind: VehicleKind, t: number, assist = false) {
  const on: Record<string, (e: unknown) => void> = {};
  const cams = new Cameras({ addEventListener: (n: string, f: (e: unknown) => void) => { on[n] = f; }, setPointerCapture() {} } as unknown as HTMLElement);
  const sim = new Sim({ scenario: kind, wind: 'calm', seed: 1 }), ap = new Autopilot(sim), cam = new PerspectiveCamera(), last = new Quaternion();
  cams.reset(); cams.assist = assist;
  const step = () => { ap.update(); sim.step(); sim.events.length = 0; };
  while (sim.t < t) step();
  const n = Math.round(1 / 60 / DT);
  /** One frame; returns how far the picture turned, in degrees. */
  const frame = (dx = 0, dy = 0) => {
    if (dx || dy) { on.pointerdown({ pointerId: 1, button: 0 }); on.pointermove({ movementX: dx, movementY: dy }); on.pointerup({}); }
    last.copy(cam.quaternion); for (let i = 0; i < n; i++) step();
    cams.update(sim, cam, 1 / 60); return (last.angleTo(cam.quaternion) * 180) / Math.PI;
  };
  frame();
  return { cams, sim, cam, frame };
}
const BELLY = 330;

describe('chase camera', () => {
  for (const assist of [false, true]) it(`goes over the top of the bellyflop without flipping${assist ? ', with HUD Assist' : ''}`, () => {
    const r = rig('ship', BELLY, assist); let worst = 0;
    for (let i = 0; i < 200; i++) worst = Math.max(worst, r.frame(0, 8)); // up and over, against the stop
    expect(r.cams.fwd.y).toBeLessThan(-0.998);
    for (let i = 0; i < 120; i++) worst = Math.max(worst, r.frame(4, i % 40 < 20 ? -6 : 6)); // and about, in and out of straight down
    expect(worst).toBeLessThan(5);
  });
  it('stays where the mouse left it, whatever the ship does', () => {
    const r = rig('ship', BELLY, true); for (let i = 0; i < 30; i++) r.frame(10, 3); for (let i = 0; i < 60; i++) r.frame();
    const az = r.cams.viewAz, y = r.cams.fwd.y; for (let i = 0; i < 60 * 40; i++) r.frame();
    expect(r.cams.viewAz).toBeCloseTo(az, 5); expect(Math.abs(r.cams.fwd.y - y)).toBeLessThan(0.02);
  });
  it('answers at once when dragged back from the stop', () => {
    const r = rig('ship', BELLY); for (let i = 0; i < 300; i++) r.frame(0, 8);
    const y = r.cams.fwd.y; for (let i = 0; i < 12; i++) r.frame(0, -8);
    expect(r.cams.fwd.y).toBeGreaterThan(y + 0.03);
  });
  it('glides back when recentred, the short way round', () => {
    const r = rig('ship', BELLY), far = r.cams.viewAz; for (let i = 0; i < 160; i++) r.frame(10, 2);
    r.cams.recentre(); let turned = 0, worst = 0; for (let i = 0; i < 240; i++) { const a = r.frame(); turned += a; worst = Math.max(worst, a); }
    expect(Math.abs(Math.atan2(Math.sin(r.cams.viewAz - far), Math.cos(r.cams.viewAz - far)))).toBeLessThan(0.15);
    expect(worst).toBeLessThan(15); expect(turned).toBeLessThan(230);
  });
  it('stays above ground at the catch', () => {
    const r = rig('booster', 270); for (let i = 0; i < 200; i++) { r.frame(0, -10); expect(r.cams.pos.y).toBeGreaterThan(2.9); }
  });
});

describe('tower camera', () => {
  for (const [kind, t] of [['ship', 340], ['booster', 235]] as const) it(`does not flip as the ${kind} comes down over it`, () => {
    const r = rig(kind, t); while (r.cams.name !== 'Tower') r.cams.next(r.sim); r.cams.cut(); r.frame(); let worst = 0;
    for (let i = 0; i < 60 * 70 && r.sim.outcome === 'flying'; i++) worst = Math.max(worst, r.frame());
    expect(worst).toBeLessThan(5);
  });
});
