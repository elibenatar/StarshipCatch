import type { Autopilot } from './autopilot.ts';
import { DT, type Sim } from './sim.ts';
import { Tower, TOWER } from './tower.ts';

export interface Craft { name: string; sim: Sim; pilot: Autopilot | null }

/** Several vehicles in the air at once, on one clock and sharing one tower. */
export class Flight {
  readonly craft: Craft[] = [];
  /** The one the player is flying. */
  active = 0;
  readonly tower = new Tower();

  get current(): Craft { return this.craft[this.active]; }
  get met() { return this.craft[0]?.sim.met ?? 0; }

  add(name: string, sim: Sim, pilot: Autopilot | null = null): Craft {
    if (this.craft.length && Math.abs(sim.met - this.met) > 1e-6) throw new Error(`${name} is on a different clock`);
    sim.tower = this.tower;
    const c = { name, sim, pilot }; this.craft.push(c); return c;
  }

  step(dt = DT) {
    // the arms answer to one vehicle: whichever still in flight, or already held, is closest
    let near: Craft | null = null, best = Infinity;
    for (const c of this.craft) {
      const s = c.sim, d = s.outcome === 'crashed' || s.outcome === 'splashdown' ? 1e12 : Math.hypot(s.pos.x - TOWER.catchX, s.pos.y - TOWER.railY, s.pos.z);
      if (d < best) { best = d; near = c; }
    }
    for (const c of this.craft) { c.sim.drivesTower = c === near; c.pilot?.update(); c.sim.step(dt); }
  }

  /** The longest jump that skips nothing: zero while any vehicle still in flight is under power or in the air. */
  coastLimit(): number { return Math.min(...this.craft.map((c) => (c.sim.finished ? Infinity : c.sim.coastLimit()))); }

  /** Jump ahead by up to dt seconds along everyone's orbits. Returns how far it went. */
  coast(dt: number): number {
    const t = Math.min(dt, this.coastLimit()); if (!(t > 0) || t === Infinity) return 0;
    for (const c of this.craft) if (c.sim.finished) c.sim.idle(t); else c.sim.coast(t);
    return t;
  }
}
