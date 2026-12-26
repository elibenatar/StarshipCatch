import { Quaternion, Vector3 } from 'three';
import { coast as coastOrbit, fromInertial, spin, state, toInertial } from './orbit.ts';
import type { Sim } from './sim.ts';
import { clamp, fieldAccel, smoothstep } from './world.ts';

/** Flat-packed satellites, sent out one at a time through a slot in the ship's back. Body axes, metres from the engine plane. */
export const BAY = {
  count: 20,
  /** Each stands for a few of the real thing, so that together they are the 100 t the ship lifts, kg. */
  mass: 5000,
  /** The slot: its middle height, half its height, and half its width as an angle round the hull. */
  y: 33.3, half: 0.62, arc: 0.95,
  /** Seconds for the door to open, for one satellite to slide out, and between one and the next. */
  door: 7, slide: 3.4, gap: 6,
  /** Speed it leaves at, m/s, and how far it has slid by then. */
  speed: 1.5, travel: 5.8,
  size: [6.6, 0.26, 2.9] as const,
};
export interface Satellite { pos: Vector3; vel: Vector3; q: Quaternion; /** Turn rate, world axes. */ w: Vector3; t: number }

const a = new Vector3(), pm = new Vector3(), vm = new Vector3(), q1 = new Quaternion(), st = state();

export class Payload {
  /** 0 shut, 1 open. */
  door = 0;
  /** The player wants the door open and satellites going out. */
  wanted = false;
  /** How far the next one is through the slot, 0 to 1. */
  slide = 0;
  readonly out: Satellite[] = [];
  /** Sent out before the flight began. */
  gone = 0;
  private wait = 0;
  constructor(private readonly s: Sim) {}

  get left() { return BAY.count - this.gone - this.out.length; }
  get done() { return this.left === 0; }
  /** Moving parts are out, so the engines stay off. */
  get busy() { return this.door > 0; }

  /** A full load again. Those already sent out are cleared away. */
  reload() { this.out.length = 0; this.gone = 0; this.wait = 0; }

  toggle() { this.wanted = !this.wanted && !this.done; }

  step(dt: number) {
    if (this.out.length) this.drift(dt);
    const open = this.wanted && !this.done, clear = this.slide === 0;
    this.door = clamp(this.door + ((open || !clear ? 1 : -1) * dt) / BAY.door, 0, 1);
    if (this.door < 1 || this.done) return;
    if (clear) { if (!open || (this.wait -= dt) > 0) return; }
    // eased away, so that it is moving at its final speed as it lets go
    this.slide = Math.min(1, this.slide + dt / BAY.slide); if (this.slide >= 1) this.release();
  }

  /** Where the one in the slot sits, body axes. */
  at(out = new Vector3()): Vector3 { const k = this.slide; return out.set(0, BAY.y, 0.9 - BAY.travel * k * k * (2 - k) - 1.2 * smoothstep(0, 1, k)); }

  private release() {
    const s = this.s, r = this.at().sub(a.set(0, s.com, 0)), back = new Vector3(0, 0, -1).applyQuaternion(s.q); r.applyQuaternion(s.q);
    const n = this.out.length, wob = (k: number) => Math.sin(n * 12.9 + k * 4.1) * 0.5;
    const spinW = s.w.clone().applyQuaternion(s.q);
    this.out.push({ pos: s.pos.clone().add(r), vel: s.vel.clone().add(spinW.clone().cross(r)).addScaledVector(back, BAY.speed + wob(1) * 0.12), q: s.q.clone(), w: spinW.addScaledVector(new Vector3(wob(2), wob(3), wob(4)).applyQuaternion(s.q), 0.05), t: 0 });
    this.slide = 0; this.wait = BAY.gap - BAY.slide; if (this.done) this.wanted = false;
    s.events.push({ type: 'deploy', n: this.out.length, of: BAY.count });
  }

  private drift(dt: number) {
    for (const o of this.out) {
      o.t += dt; fieldAccel(o.pos, o.vel, a); pm.copy(o.pos).addScaledVector(o.vel, dt / 2); vm.copy(o.vel).addScaledVector(a, dt / 2);
      fieldAccel(pm, vm, a); o.pos.addScaledVector(vm, dt); o.vel.addScaledVector(a, dt);
      const w = o.w.length(); if (w > 1e-9) o.q.premultiply(q1.setFromAxisAngle(a.copy(o.w).divideScalar(w), w * dt)).normalize();
    }
  }
  /** Follow the ship through a jump in time. met: the time before it. */
  coast(met: number, dt: number) {
    const g = spin(-dt);
    for (const o of this.out) { o.t += dt; fromInertial(coastOrbit(toInertial(o.pos, o.vel, met, st), dt, st), met + dt, o.pos, o.vel); o.q.premultiply(q1.setFromAxisAngle(g.axis, g.angle)); }
  }
}
