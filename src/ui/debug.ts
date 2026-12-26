import { SPOTS, type Spot } from '../sim/skip.ts';
import type { Cheats } from '../sim/sim.ts';
import type { WindLevel } from '../sim/world.ts';
import type { TimeOfDay } from '../render/view.ts';

/** What the debug menu asks of the game. */
export interface DebugHost {
  readonly cheats: Cheats & { /** Time warp at any moment. */ warp: boolean };
  /** Speed of the clock, for slow motion. */
  slow: number;
  readonly now: { flying: boolean; bay: boolean; aboard: number; tod: TimeOfDay; wind: WindLevel };
  skip(spot: Spot, alt: number): void;
  reload(): void; refuel(): void; repair(): void; steady(): void; destroy(): void;
  sky(t: TimeOfDay): void; weather(w: WindLevel): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

/** The cheats and debug window. The flight goes on behind it, as in KSP. */
export class DebugMenu {
  private alt = 200;
  private readonly flying: HTMLButtonElement[] = [];
  private readonly picks: (() => void)[] = [];
  private bay!: HTMLButtonElement;

  constructor(private readonly root: HTMLElement, private readonly host: DebugHost) {
    const head = el('header'), shut = el('button', '', '×'); shut.setAttribute('aria-label', 'Close the debug menu'); shut.addEventListener('click', () => this.toggle(false));
    head.append(el('h2', '', 'Debug menu'), shut); root.append(head); this.movable(head);
    const body = el('div', 'body'); root.append(body);

    const skip = this.part(body, 'Skip to'); let row = el('div'), group = '';
    for (const p of SPOTS) {
      if (p.group !== group) { group = p.group; skip.append(el('h4', '', group)); row = el('div', 'grid'); skip.append(row); }
      row.append(this.button(p.name, () => host.skip(p.id, this.alt * 1000), false));
      if (p.id === 'orbit') row.lastElementChild!.classList.add('wide');
    }
    const h = el('label', 'slide'), r = el('input'), out = el('output', '', '200 km'); r.type = 'range'; r.min = '180'; r.max = '400'; r.step = '10'; r.value = '200'; r.addEventListener('input', () => { this.alt = +r.value; out.textContent = `${this.alt} km`; });
    h.append('Orbit height', r, out); [...skip.querySelectorAll('.grid')][1].after(h);

    const ship = this.part(body, 'Vehicle'), acts = el('div', 'grid'); ship.append(acts);
    this.bay = this.button('Reload Starlinks', () => host.reload()); this.bay.classList.add('wide'); acts.append(this.bay, this.button('Fill the tanks', () => host.refuel()), this.button('Repair heat shield', () => host.repair()), this.button('Stop spinning', () => host.steady()), this.button('Blow it up', () => host.destroy()));

    const on = this.part(body, 'Cheats');
    for (const [k, name] of [['fuel', 'Propellant never runs out'], ['crash', 'No crash damage'], ['heat', 'No heat or stress damage'], ['warp', 'Time warp at any moment']] as const) {
      const l = el('label', 'check'), c = el('input'); c.type = 'checkbox'; c.checked = host.cheats[k]; c.addEventListener('change', () => { host.cheats[k] = c.checked; }); l.append(c, el('span', '', name)); on.append(l);
    }
    const world = this.part(body, 'World');
    this.choice(world, 'Speed', [[1, 'Normal'], [0.5, '½'], [0.25, '¼'], [0.1, '⅒']], () => host.slow, (v) => { host.slow = v; });
    this.choice(world, 'Time of day', [['dawn', 'Dawn'], ['midday', 'Midday'], ['sunset', 'Sunset'], ['night', 'Night']], () => host.now.tod, (v) => host.sky(v));
    this.choice(world, 'Wind', [['calm', 'Calm'], ['breezy', 'Breezy'], ['strong', 'Strong']], () => host.now.wind, (v) => host.weather(v));
    body.append(el('p', 'note', 'Restart goes back to the last place you skipped to. Flights with cheats do not count towards your best scores.'));

    // the keyboard belongs to the vehicle: nothing in here keeps hold of it, or Space would press a button as well
    root.addEventListener('click', () => (document.activeElement as HTMLElement | null)?.blur()); root.addEventListener('change', () => (document.activeElement as HTMLElement | null)?.blur());
    addEventListener('keydown', (e) => { if (e.code === 'F12' && e.altKey) { e.preventDefault(); if (!e.repeat) this.toggle(); } });
  }

  get open() { return !this.root.hidden; }
  toggle(on = !this.open) { this.root.hidden = !on; this.update(); }
  /** Keep buttons and choices in step with the flight. */
  update() {
    if (!this.open) return;
    const n = this.host.now; for (const b of this.flying) b.disabled = !n.flying; this.bay.disabled = !n.flying || !n.bay;
    const t = n.flying && n.bay ? `Reload Starlinks (${n.aboard} aboard)` : 'Reload Starlinks (ship in space only)'; if (this.bay.textContent !== t) this.bay.textContent = t;
    for (const p of this.picks) p();
  }

  private part(to: HTMLElement, name: string) { const s = el('section'); s.append(el('h3', '', name)); to.append(s); return s; }
  private button(name: string, act: () => void, inFlight = true) { const b = el('button', '', name); b.type = 'button'; b.addEventListener('click', () => { act(); this.update(); }); if (inFlight) this.flying.push(b); return b; }
  private choice<T extends string | number>(to: HTMLElement, name: string, of: [T, string][], is: () => T, set: (v: T) => void) {
    const r = el('div', 'pick'), all = of.map(([v, t]) => { const b = el('button', '', t); b.type = 'button'; b.addEventListener('click', () => { set(v); this.update(); }); r.append(b); return [v, b] as const; });
    r.prepend(el('span', '', name)); to.append(r); this.picks.push(() => { const v = is(); for (const [k, b] of all) { b.classList.toggle('on', k === v); b.setAttribute('aria-pressed', String(k === v)); } });
  }
  /** Drag the window by its title. */
  private movable(head: HTMLElement) {
    let dx = 0, dy = 0, on = false;
    head.addEventListener('pointerdown', (e) => { if (e.target instanceof HTMLButtonElement) return; const b = this.root.getBoundingClientRect(); dx = e.clientX - b.left; dy = e.clientY - b.top; on = true; head.setPointerCapture(e.pointerId); });
    head.addEventListener('pointermove', (e) => { if (!on) return; this.root.style.left = `${Math.max(0, Math.min(innerWidth - 120, e.clientX - dx))}px`; this.root.style.top = `${Math.max(0, Math.min(innerHeight - 60, e.clientY - dy))}px`; });
    for (const t of ['pointerup', 'pointercancel'] as const) head.addEventListener(t, () => { on = false; });
  }
}
