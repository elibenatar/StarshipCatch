import { describe, expect, it } from 'vitest';
import { fly, handover } from './harness.ts';

describe('the autopilot wins using only what a player has', () => {
  for (const scenario of ['booster', 'ship'] as const) {
    for (const wind of ['calm', 'breezy'] as const)
      for (const seed of [1, 2, 3])
        it(`${scenario}, ${wind} wind, seed ${seed}`, () => {
          const { s } = fly(scenario, seed, wind);
          expect(`${s.outcome} ${s.crashReason}`).toBe('caught ');
          expect(s.report!.v).toBeLessThan(4);
          expect(s.report!.total).toBeGreaterThan(600);
        });
    // strong wind is the hard setting: the simple demo pilot is allowed the odd loss
    it(`${scenario}, strong wind, most of the time`, () => {
      const won = [1, 2, 3, 4].filter((seed) => fly(scenario, seed, 'strong').s.outcome === 'caught').length;
      expect(won).toBeGreaterThanOrEqual(3);
    });
  }
});

describe('propellant margins', () => {
  for (const scenario of ['booster', 'ship'] as const)
    it(`${scenario} can be caught on every load, and more fuel leaves more over`, () => {
      const left = (['real', 'extra', 'plenty'] as const).map((f) => { const { s } = fly(scenario, 1, 'breezy', false, f); expect(s.outcome).toBe('caught'); return s.prop; });
      expect(left[0]).toBeLessThan(left[1]); expect(left[1]).toBeLessThan(left[2]);
    });
});

describe('the autopilot can take over mid-flight', () => {
  for (const [scenario, times] of [['booster', [4, 45, 150, 225, 262, 280]], ['ship', [60, 220, 370, 392, 408]]] as const) {
    it(`${scenario}, at any point`, () => {
      for (const at of times) expect(`${at} ${handover(scenario, 2, at, 0).outcome}`).toBe(`${at} caught`);
    });
    it(`${scenario}, after four seconds of wild stick before the landing burn`, () => {
      for (const at of times.slice(0, scenario === 'ship' ? 3 : 4)) expect(`${at} ${handover(scenario, 1, at).outcome}`).toBe(`${at} caught`);
    });
  }
});
