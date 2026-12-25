import { describe, expect, it } from 'vitest';
import { fly } from './harness.ts';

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
