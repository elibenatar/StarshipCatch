import { Sim, type SimEvent } from '../src/sim/sim.ts';
import { Autopilot } from '../src/sim/autopilot.ts';
import type { FuelMargin, VehicleKind } from '../src/sim/specs.ts';
import { mulberry32, type WindLevel } from '../src/sim/world.ts';

/** Fly a whole scenario on autopilot. */
export function fly(scenario: VehicleKind, seed: number, wind: WindLevel, log = false, fuel: FuelMargin = 'extra') {
  const s = new Sim({ scenario, seed, wind, fuel });
  const ap = new Autopilot(s);
  const events: SimEvent[] = [];
  let next = 0, phase = '';
  while (!s.finished && s.t < 900) {
    ap.update();
    s.step();
    events.push(...s.events.splice(0));
    if (log && (s.t >= next || ap.phase !== phase)) {
      phase = ap.phase; next = s.t + (s.alt < 3000 ? 2 : 10);
      const p = s.pred!, c = s.pointAt(s.spec.catchY);
      console.log(`${s.t.toFixed(1)} ${ap.phase} alt ${s.alt.toFixed(0)} V ${s.speed.toFixed(0)} vs ${s.vs.toFixed(0)} M${s.mach.toFixed(1)} q ${(s.dynP / 1e3).toFixed(1)}k g ${s.gLoad.toFixed(1)} heat ${s.heat.toFixed(2)}/${s.heatDamage.toFixed(2)} | c ${c.x.toFixed(0)},${c.z.toFixed(0)} pred ${p.x.toFixed(0)},${p.z.toFixed(0)} aim ${p.aimX.toFixed(0)} tI ${p.tImpact.toFixed(0)} burn ${p.burnAlt.toFixed(0)}/${p.burnIn.toFixed(1)} | node ${s.node.length().toFixed(0)} tilt ${(s.tilt * 57.3).toFixed(1)} aoa ${(s.aoa * 57.3).toFixed(0)} roll ${(s.rollError * 57.3).toFixed(1)} prop ${(s.prop / 1e3).toFixed(0)}t thr ${s.input.throttle.toFixed(2)} g${s.group} lit ${s.lit}`);
    }
  }
  return { s, events };
}


/** Autopilot to time `at`, then a few seconds of ham-fisted flying, then a fresh autopilot takes over. */
export function handover(scenario: VehicleKind, seed: number, at: number, fumble = 4, fuel: FuelMargin = 'extra', watch?: (s: Sim, a: Autopilot) => void) {
  const s = new Sim({ scenario, seed, wind: 'calm', fuel });
  let ap = new Autopilot(s);
  while (!s.finished && s.t < at) { ap.update(); s.step(); }
  const r = mulberry32(seed * 1000 + at);
  const I = s.input, stick = () => { I.pitch = r() * 2 - 1; I.yaw = r() * 2 - 1; I.roll = r() * 2 - 1; };
  s.setMode('hold'); stick();
  if (s.ignited && r() < 0.5) I.throttle = r();
  for (let next = s.t + 1.3; !s.finished && s.t < at + fumble;) { if (s.t > next) { stick(); next += 1.3; } s.step(); }
  ap = new Autopilot(s);
  for (let next = 0; !s.finished && s.t < 900;) { ap.update(); s.step(); if (watch && s.t > next) { next = s.t + 1; watch(s, ap); } }
  return s;
}
