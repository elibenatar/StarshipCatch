import { Autopilot } from './autopilot.ts';
import { Flight } from './flight.ts';
import { insertion } from './insertion.ts';
import { Sim } from './sim.ts';
import { FUEL, type FuelMargin } from './specs.ts';
import type { WindLevel } from './world.ts';

/** Places in the mission that the debug menu can start from. */
export type Spot = 'pad' | 'staging' | 'climb' | 'cutoff' | 'orbit' | 'deorbit' | 'entry' | 'ship' | 'belly' | 'flip' | 'shiparms' | 'booster' | 'burn' | 'boosterarms';
/** Which of the menu's missions each belongs to, which sets the sky, the score and what comes after. */
export const SPOTS: { id: Spot; name: string; group: string; mission: 'full' | 'home' | 'ship' | 'booster' }[] = [
  { id: 'pad', name: 'Lift-off', group: 'Launch', mission: 'full' }, { id: 'staging', name: 'Hot staging', group: 'Launch', mission: 'full' },
  { id: 'climb', name: 'Ship after staging', group: 'Launch', mission: 'full' }, { id: 'cutoff', name: 'End of orbit burn', group: 'Launch', mission: 'full' },
  { id: 'orbit', name: 'In orbit, satellites aboard', group: 'Orbit', mission: 'full' }, { id: 'deorbit', name: 'Deorbit burn', group: 'Orbit', mission: 'home' }, { id: 'entry', name: 'Meeting the air', group: 'Orbit', mission: 'home' },
  { id: 'ship', name: 'Re-entry, 60 km', group: 'Ship catch', mission: 'ship' }, { id: 'belly', name: 'Approach, 12 km', group: 'Ship catch', mission: 'ship' }, { id: 'flip', name: 'Before the flip', group: 'Ship catch', mission: 'ship' }, { id: 'shiparms', name: 'Over the arms', group: 'Ship catch', mission: 'ship' },
  { id: 'booster', name: 'Hot staging', group: 'Booster catch', mission: 'booster' }, { id: 'burn', name: 'Before landing burn', group: 'Booster catch', mission: 'booster' }, { id: 'boosterarms', name: 'Over the arms', group: 'Booster catch', mission: 'booster' },
];

/** A flight already at that point: flown there by the autopilot, not placed, so speeds, tanks and the other stage are all as they would be. alt: height of the orbit to start in, m. */
export function skipTo(spot: Spot, o: { wind: WindLevel; fuel: FuelMargin; seed: number; alt?: number }): { sim: Sim; flight: Flight | null } {
  const { mission } = SPOTS.find((p) => p.id === spot)!, base = { wind: o.wind, fuel: o.fuel, seed: o.seed };
  let sim = mission === 'full' && spot !== 'orbit' ? new Sim({ ...base, scenario: 'booster', launch: true }) : mission === 'booster' ? new Sim({ ...base, scenario: 'booster' }) : new Sim({ ...base, scenario: 'ship', orbit: mission !== 'ship', loaded: spot === 'orbit' ? o.alt ?? 200e3 : undefined });
  let ap = new Autopilot(sim), flight: Flight | null = null;
  const alone = () => { flight = new Flight(); flight.add('Starship', sim); };
  const fly = (there: () => boolean) => { for (let i = 0; i < 4e5 && !there() && !sim.finished; i++) { ap.update(); if (flight) flight.step(); else sim.step(); } };
  const over = () => fly(() => sim.pointAt(sim.spec.catchY).y < 260 && sim.speed < 24 && sim.tilt < 0.2 && sim.lit <= 3);
  if (sim.payload) alone();
  switch (spot) {
    case 'staging': fly(() => sim.prop <= FUEL[o.fuel].booster + 230e3); break;
    case 'climb': case 'cutoff': {
      fly(() => sim.events.some((e) => e.type === 'separation'));
      const b = sim, s = b.shipAway(), f = new Flight(); f.add('Super Heavy', b, new Autopilot(b)); f.add('Starship', s); f.active = 1; flight = f; sim = s; ap = new Autopilot(s);
      if (spot === 'cutoff') fly(() => insertion(sim).left < 25); break;
    }
    case 'deorbit': case 'entry':
      sim.step(); if (sim.way) flight!.coast(sim.way.met - sim.met - (spot === 'entry' ? 90 : 100));
      if (spot === 'entry') { fly(() => sim.events.some((e) => e.type === 'entry')); sim = sim.comeHome(); alone(); } break;
    case 'belly': fly(() => sim.alt < 12e3); break;
    case 'flip': fly(() => sim.alt < 1500); break;
    case 'burn': fly(() => sim.vs < 0 && sim.alt < 25e3 && !!sim.pred && sim.pred.burnIn < 10); break;
    case 'shiparms': case 'boosterarms': over(); break;
  }
  const I = sim.input; I.pitch = I.yaw = I.roll = 0;
  for (const c of (flight as Flight | null)?.craft ?? [{ sim }]) c.sim.events.length = 0;
  return { sim, flight };
}
