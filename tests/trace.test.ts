import { it } from 'vitest';
import { fly } from './harness.ts';
import type { VehicleKind } from '../src/sim/specs.ts';
import type { WindLevel } from '../src/sim/world.ts';

// Prints one flight's telemetry: TRACE=booster:1:calm npx vitest run tests/trace.test.ts
const spec = process.env.TRACE?.split(':');
it.skipIf(!spec)('trace', () => {
  const { s, events } = fly(spec![0] as VehicleKind, +spec![1], spec![2] as WindLevel, true);
  for (const e of events) console.log(e.type, 'text' in e ? e.text : 'reason' in e ? e.reason : '');
  console.log(s.outcome, s.crashReason, 't', s.t.toFixed(1), JSON.stringify(s.report));
});

// One line per flight over many seeds: SWEEP=ship npx vitest run tests/trace.test.ts
it.skipIf(!process.env.SWEEP)('sweep', () => {
  for (const wind of ['calm', 'breezy', 'strong'] as const)
    for (let seed = 1; seed <= 5; seed++) {
      const { s } = fly(process.env.SWEEP as VehicleKind, seed, wind);
      const r = s.report;
      console.log(process.env.SWEEP, wind, seed, s.outcome, s.crashReason, 't', s.t.toFixed(0), 'prop', (s.prop / 1e3).toFixed(0), r ? `off ${r.offset.toFixed(1)} v ${r.v.toFixed(1)} tilt ${(r.tilt * 57.3).toFixed(1)} roll ${(r.roll * 57.3).toFixed(1)} score ${r.total} ${r.grade}` : `closest ${s.closest.toFixed(0)}`);
    }
});
