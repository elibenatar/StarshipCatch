import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';

const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : []));

describe('shaders', () => {
  // pow() of a negative number is undefined: some cards return "not a number", which spreads into black squares
  it('square with sq(), never with pow()', () => {
    const bad: string[] = [];
    for (const f of files('src/render')) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/(?<![\w.])pow\(/g)) {
        let d = 1, k = m.index + m[0].length, comma = k; for (; d > 0 && k < s.length; k++) { if (s[k] === '(') d++; else if (s[k] === ')') d--; else if (s[k] === ',' && d === 1) comma = k + 1; }
        if (/^\s*[24]\.0?\s*$/.test(s.slice(comma, k - 1))) bad.push(`${f}: ${s.slice(m.index, k)}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('the menu scene', () => {
  it('shows vehicles that have cooled down', () => { for (const k of ['ship', 'booster'] as const) { const s = Sim.parked(k); expect(s.heat).toBeLessThan(1e-3); expect(s.alt).toBeLessThan(200); } });
});
