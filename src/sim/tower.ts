import { clamp, DEG } from './world.ts';

/** Pad 2 tower: arms reach east, towards the Gulf. */
export const TOWER = {
  half: 6,
  height: 146,
  hingeX: 7.2,
  hingeZ: 5.4,
  armLength: 26,
  armHalf: 0.9,
  open: 34 * DEG,
  minAngle: -13 * DEG,
  rate: 13 * DEG,
  /** Top of the landing rails when waiting for a catch. */
  railY: 126,
  /** Where the vehicle axis should come down. */
  catchX: 21,
};
/** The older Pad 1 tower stands between Pad 2 and the beach. */
export const PAD1 = { x: 312, z: 118, half: 6, height: 146 };

export type ArmsState = 'open' | 'closing' | 'closed';

export class Tower {
  /** Opening angle of the north (-z) and south (+z) arm; 0 is parallel, straight out from the tower. */
  readonly angle: [number, number] = [TOWER.open, TOWER.open];
  state: ArmsState = 'open';
  railY = TOWER.railY;

  /** Distance from the centre plane to the arm's inner face at x, on side s (-1 north, +1 south). */
  inner(side: 0 | 1, x: number): number {
    const a = this.angle[side];
    return TOWER.hingeZ + (x - TOWER.hingeX) * Math.tan(a) - TOWER.armHalf / Math.cos(a);
  }

  /** Swing towards the vehicle at (vx, vz), or back open. Returns true when both arms have arrived. */
  update(dt: number, close: boolean, vx: number, vz: number, radius: number): boolean {
    let done = true;
    for (const side of [0, 1] as const) {
      const s = side === 0 ? -1 : 1;
      let goal = TOWER.open;
      if (close) {
        const want = s * vz + radius + 0.3 + TOWER.armHalf;
        goal = clamp(Math.atan2(want - TOWER.hingeZ, vx - TOWER.hingeX), TOWER.minAngle, TOWER.open);
      }
      const d = goal - this.angle[side];
      const step = TOWER.rate * dt * clamp(Math.abs(d) / (4 * DEG), 0.12, 1);
      this.angle[side] += clamp(d, -step, step);
      if (Math.abs(goal - this.angle[side]) > 0.6 * DEG) done = false;
    }
    this.state = close ? (done ? 'closed' : 'closing') : 'open';
    return done;
  }
}
