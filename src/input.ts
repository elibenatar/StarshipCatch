import type { SasMode, Sim } from './sim/sim.ts';
import { clamp } from './sim/world.ts';

export type Action =
  | { type: 'pause' } | { type: 'restart' } | { type: 'camera' } | { type: 'recentre' } | { type: 'hud' } | { type: 'autopilot' } | { type: 'assist' } | { type: 'map' } | { type: 'switch' } | { type: 'warp'; d: number };

const AXES: Record<string, ['pitch' | 'yaw' | 'roll', number]> = {
  KeyW: ['pitch', 1], KeyS: ['pitch', -1], KeyD: ['yaw', 1], KeyA: ['yaw', -1], KeyE: ['roll', 1], KeyQ: ['roll', -1],
};
const UP = ['ShiftLeft', 'ShiftRight'], DOWN = ['ControlLeft', 'ControlRight'];
/** SAS modes on the number row, after the three engine groups. */
export const MODE_KEYS = (kind: 'booster' | 'ship', climbing = false, orbit = false): [string, SasMode, string][] => [
  ['4', 'hold', 'Hold'], ['5', 'retro', 'Retrograde'], ['6', 'up', 'Upright'],
  kind === 'booster' ? ['7', 'node', climbing ? 'Ascent' : 'Boostback'] : orbit ? ['7', 'node', 'Deorbit'] : climbing ? ['7', 'node', 'Ascent'] : ['7', 'belly', 'Bellyflop'], ['8', 'pro', 'Prograde'],
];

export class Input {
  private readonly down = new Set<string>();
  private readonly stick = { pitch: 0, yaw: 0, roll: 0 };
  enabled = false;

  constructor(private readonly sim: () => Sim | null, private readonly act: (a: Action) => void, private readonly onAuto: () => boolean = () => false) {
    addEventListener('keydown', (e) => this.key(e));
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.down.clear());
  }

  private key(e: KeyboardEvent) {
    if (!this.enabled || e.metaKey || e.altKey) return;
    const s = this.sim();
    const c = e.code;
    const tick = c === 'Backquote' || e.key === '`';
    if (tick || c in AXES || /^(Digit[1-8]|Space|Tab|Backspace|ShiftLeft|ShiftRight|ControlLeft|ControlRight|Comma|Period|Key[RFZXTGVCPHBM]|Escape)$/.test(c)) e.preventDefault();
    this.down.add(c);
    if (e.repeat) return;
    if (tick && c !== 'Backquote') return this.act({ type: 'autopilot' }); // some layouts move the key
    switch (c) { // these also work while paused
      case 'Escape': case 'KeyP': return this.act({ type: 'pause' });
      case 'Backspace': return this.act({ type: 'restart' });
      case 'Backquote': return this.act({ type: 'autopilot' });
      case 'KeyV': return this.act({ type: 'camera' });
      case 'KeyC': return this.act({ type: 'recentre' });
      case 'KeyB': return this.act({ type: 'assist' });
      case 'Tab': return this.act({ type: 'switch' });
      case 'KeyM': return this.act({ type: 'map' });
      case 'KeyH': return this.act({ type: 'hud' });
      case 'Comma': return this.act({ type: 'warp', d: -1 });
      case 'Period': return this.act({ type: 'warp', d: 1 });
    }
    if (!s || s.finished) return;
    // touching any flight control hands the vehicle back to the player
    if (this.onAuto() && (c in AXES || /^(Digit[1-8]|Space|Key[RZXT]|(Shift|Control)(Left|Right))$/.test(c))) this.act({ type: 'autopilot' });
    if (/^Digit[1-3]$/.test(c)) return s.setGroup(+c[5]);
    if (/^Digit[4-8]$/.test(c)) return s.setMode(MODE_KEYS(s.spec.kind, s.ascending)[+c[5] - 4][1]);
    // As in KSP, the throttle is the ignition: opening it lights the engines, closing it shuts them down.
    if (c === 'KeyZ') { s.input.throttle = 1; return s.ignite(); }
    if (c === 'KeyX') return this.cut(s);
    if (UP.includes(c)) return this.open(s);
    // held down it rests at minimum thrust, so a hover is not lost by accident; a fresh press cuts
    if (DOWN.includes(c) && s.ignited && s.input.throttle <= 0.001) return this.cut(s);
    if (c === 'Space') return s.stage();
    if (c === 'KeyT') return s.toggleSas();
    if (c === 'KeyR') s.rcs = !s.rcs;
  }

  /** Turn held keys into smooth stick and throttle travel. */
  update(dt: number, s: Sim) {
    const want = { pitch: 0, yaw: 0, roll: 0 };
    for (const [k, [a, v]] of Object.entries(AXES)) if (this.down.has(k)) want[a] += v;
    for (const a of ['pitch', 'yaw', 'roll'] as const) {
      const r = 10 * dt; // same speed both ways, so a short tap gives a proportionally small nudge
      this.stick[a] += clamp(want[a] - this.stick[a], -r, r);
      s.input[a] = this.stick[a];
    }
    const held = (keys: string[]) => (keys.some((k) => this.down.has(k)) ? 1 : 0), up = held(UP);
    if (up && !s.ignited) this.open(s);
    const t = up - held(DOWN);
    s.input.throttle = clamp(s.input.throttle + t * dt * 0.62, 0, 1);
  }
  private open(s: Sim) {
    if (s.ignited) return;
    s.input.throttle = 0;
    s.ignite();
  }
  private cut(s: Sim) {
    for (const k of UP) this.down.delete(k);
    s.cut();
    if (!s.ignited) s.input.throttle = 0;
  }
  release() { this.down.clear(); this.stick.pitch = this.stick.yaw = this.stick.roll = 0; }
}
