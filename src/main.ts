import { Vector3 } from 'three';
import { Pipeline, type Quality } from './render/pipeline.ts';
import { View, type TimeOfDay } from './render/view.ts';
import { DT, Sim, type SimEvent } from './sim/sim.ts';
import { Autopilot } from './sim/autopilot.ts';
import { Flight } from './sim/flight.ts';
import { TARGET } from './sim/insertion.ts';
import { BAY } from './sim/payload.ts';
import { scoreMission, scoreOrbit, type CatchReport } from './sim/score.ts';
import type { FuelMargin, VehicleKind } from './sim/specs.ts';
import type { WindLevel } from './sim/world.ts';
import { Cameras } from './cameras.ts';
import { Input, type Action } from './input.ts';
import { Hud } from './ui/hud.ts';
import { Sound } from './audio.ts';
import { DebugMenu } from './ui/debug.ts';
import { SPOTS, skipTo, type Spot } from './sim/skip.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
type State = 'menu' | 'fly' | 'pause' | 'result';
/** What the menu offers: the whole flight, pad to arms, or any part of it. */
type Mission = 'full' | 'orbit' | 'home' | 'launch' | VehicleKind;
const fromPad = (m: Mission) => m === 'full' || m === 'orbit' || m === 'launch', toSpace = (m: Mission) => m === 'full' || m === 'orbit', craft = (m: Mission): VehicleKind => (fromPad(m) ? 'booster' : m === 'home' ? 'ship' : (m as VehicleKind));
/** Mission time at which a ship back from its first turn of the Earth is caught. */
const LANDS = 6370;
/** Time warp steps. The last ones jump along the orbit instead of flying every moment of it. */
const WARPS = [1, 2, 4, 8, 50, 250, 1000];
interface Setup { scenario: Mission; tod: TimeOfDay; wind: WindLevel; fuel: FuelMargin; quality: Quality; guidance: boolean; assist: boolean }

const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(`starship-catch:${k}`); return v ? (JSON.parse(v) as T) : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(`starship-catch:${k}`, JSON.stringify(v)); } catch { /* storage may be blocked */ } },
};

/** Saved menu choices. Graphics levels that no longer exist fall back to the lower of the two. */
function savedSetup(): Partial<Setup> {
  const s = store.get<Partial<Setup>>('setup', {});
  return s.quality ? { ...s, quality: s.quality === 'extreme' || s.quality === 'max' ? s.quality : 'high' } : s;
}

const CONTROLS: [string, string[]][] = [
  ['Pitch and yaw', ['W', 'A', 'S', 'D']], ['Roll', ['Q', 'E']], ['Throttle up, down', ['Shift', 'Ctrl']], ['Full throttle, cut engines', ['Z', 'X']],
  ['Engine groups', ['1', '2', '3']], ['Hot staging, payload', ['Space']], ['Switch vehicle', ['Tab']], ['SAS modes', ['4', '…', '8']], ['SAS, RCS on or off', ['T', 'R']],
  ['Autopilot on or off', ['`']], ['HUD Assist on or off', ['B']], ['Time warp', [',', '.']], ['Change camera, recentre', ['V', 'C']], ['Orbit and zoom', ['Drag', 'Scroll']], ['Pause, restart', ['Esc', 'Backspace']], ['Hide display, map', ['H', 'M']], ['Performance readout', ['F2']],
];

function controlsInto(el: HTMLElement) {
  const h = document.createElement('h3'); h.textContent = 'Controls';
  const dl = document.createElement('dl');
  for (const [t, keys] of CONTROLS) {
    const r = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = t;
    for (const k of keys) { const kb = document.createElement(k === '…' ? 'span' : 'kbd'); kb.textContent = k; if (k === '`') kb.className = 'sym'; else if (k === ',' || k === '.') kb.className = 'sym low'; dd.append(kb); }
    r.append(dt, dd); dl.append(r);
  }
  el.replaceChildren(h, dl);
}

class Game {
  state: State = 'menu';
  sim: Sim;
  ap: Autopilot | null = null;
  /** Started as a demo, so a restart is a demo too. */
  private demo = false;
  /** The autopilot has flown some of this attempt. */
  private assisted = false;
  /** HUD Assist was on for some of this attempt. */
  private aided = false;
  setup: Setup;
  readonly hud = new Hud();
  readonly sound = new Sound();
  readonly cams: Cameras;
  readonly input: Input;
  warp = 1;
  private last = 0;
  private menuT = 0;
  private shown = false;
  /** Both stages at once, after staging on the way to orbit. */
  private flight: Flight | null = null;
  private upFor = 0;
  /** How the first part of the mission went, once the ship has turned for the landing. */
  private record: { peri: number; apo: number; booster: string | null; sats: number } | null = null;
  /** Watching the autopilot: what it was last doing, which sets how fast time runs. */
  private watched = '';
  /** The part of the mission being flown: the menu's choice, or wherever the debug menu went. */
  private mission: Mission = 'booster';
  /** Debug menu: its switches, and where it last skipped to, which is where a restart goes back to. */
  readonly cheats = { fuel: false, crash: false, heat: false, warp: false };
  slow = 1;
  private spot: { id: Spot; alt: number } | null = null;
  /** A cheat was used in this attempt. */
  private cheated = false;
  private sky2: { tod?: TimeOfDay; wind?: WindLevel } = {};
  private readonly debug: DebugMenu;
  private seed = (Date.now() % 100000) + 1;
  private ema = 16; private slowFor = 0; private fastFor = 0; private raiseAfter = 10;

  constructor(readonly pipe: Pipeline, readonly view: View) {
    this.cams = new Cameras($('view')); this.hud.mapCam.listen($('map'), (t) => this.hud.callout(t));
    this.input = new Input(() => (this.state === 'fly' ? this.sim : null), (a) => this.action(a), () => this.ap !== null);
    this.hud.onAuto = () => this.action({ type: 'autopilot' }); this.hud.onAssist = () => this.action({ type: 'assist' });
    this.setup = { scenario: 'booster', tod: 'dawn', wind: 'calm', fuel: 'extra', quality: 'high', guidance: true, assist: true, ...savedSetup() };
    this.sim = this.waiting();
    this.wireMenu(); this.debug = this.wireDebug(); $('gear').addEventListener('click', () => this.debug.toggle(true));
    addEventListener('keydown', (e) => { if (e.code === 'F2') { e.preventDefault(); const r = $('perf'); r.hidden = !r.hidden; } });
    this.toMenu();
  }

  // --- menu ---------------------------------------------------------------------------------------

  private wireMenu() {
    const form = $<HTMLFormElement>('setup');
    const apply = (k: keyof Setup) => {
      const f = new FormData(form);
      const before = this.setup;
      this.setup = { scenario: f.get('scenario') as Mission, tod: f.get('tod') as TimeOfDay, wind: f.get('wind') as WindLevel, fuel: f.get('fuel') as FuelMargin, quality: f.get('quality') as Quality, guidance: f.get('guidance') !== null, assist: f.get('assist') !== null };
      store.set('setup', this.setup);
      if (k === 'tod') this.view.setTime(this.setup.tod);
      if (k === 'quality') this.quality();
      if (before.scenario !== this.setup.scenario || k === 'wind') { this.sim = this.waiting(); this.view.reset(this.sim); this.pipe.cutHistory(); }
    };
    for (const [k, v] of Object.entries(this.setup)) {
      const el = form.elements.namedItem(k);
      if (el instanceof RadioNodeList) el.value = String(v); else if (el instanceof HTMLInputElement) el.checked = Boolean(v);
    }
    form.addEventListener('change', (e) => apply((e.target as HTMLInputElement).name as keyof Setup));
    // plain clicks: a sandboxed frame may refuse form submission
    form.addEventListener('submit', (e) => e.preventDefault());
    $('fly').addEventListener('click', () => { void this.setFull(true); this.begin(false); });
    form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); void this.setFull(true); this.begin(false); } });
    $('demo').addEventListener('click', () => this.begin(true));
    $('resume').addEventListener('click', () => { if (this.full) void this.setFull(true); this.action({ type: 'pause' }); });
    $('again').addEventListener('click', () => this.begin(this.demo, true));
    $('r-stay').addEventListener('click', () => this.carryOn());
    $('r-again').addEventListener('click', () => this.again());
    for (const id of ['quit', 'r-menu']) $(id).addEventListener('click', () => this.toMenu());
    $('result').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === $('result')) { if (this.sim.orbitAt >= 0 && !this.sim.finished) this.carryOn(); else this.again(); } });
    $('full').addEventListener('click', () => void this.setFull(!document.fullscreenElement));
    document.addEventListener('fullscreenchange', () => {
      const on = !!document.fullscreenElement; $('full').textContent = on ? 'Exit full screen' : 'Full screen';
      // some browsers keep Esc to themselves and just leave full screen: treat that as the pause it was meant to be
      if (!on) { this.leftFull = performance.now(); if (this.state === 'fly') this.action({ type: 'pause' }); }
    });
    const vol = $<HTMLInputElement>('volume');
    this.sound.volume = store.get('volume', 0.7); vol.value = String(this.sound.volume);
    vol.addEventListener('input', () => { this.sound.setVolume(+vol.value); store.set('volume', +vol.value); });
    controlsInto($('controls')); controlsInto($('controls2'));
    // Ctrl is the throttle and W the stick, and outside full screen a browser takes the two together as "close the tab"
    addEventListener('beforeunload', (e) => { if (this.state !== 'fly' || this.sim.finished) return; e.preventDefault(); this.action({ type: 'pause' }); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.state === 'fly') this.action({ type: 'pause' }); });
  }

  private wireDebug(): DebugMenu {
    const g = this, every = (f: (s: Sim) => void) => { for (const s of new Set([g.sim, ...(g.flight?.craft.map((c) => c.sim) ?? [])])) f(s); }, used = () => { g.cheated = true; };
    return new DebugMenu($('debug'), {
      cheats: g.cheats, get slow() { return g.slow; }, set slow(v) { g.slow = v; },
      get now() { const y = g.sim.payload; return { flying: (g.state === 'fly' || g.state === 'pause') && !g.sim.finished, bay: !!y && g.sim.orbitAt >= 0, aboard: y?.left ?? 0, tod: g.view.tod, wind: g.sim.wind.level }; },
      skip: (id, alt) => { g.spot = { id, alt }; g.seed++; g.enter(g.ap !== null && (g.state === 'fly' || g.state === 'pause')); },
      reload: () => { used(); g.sim.payload!.reload(); if (g.upFor > 0) g.upFor = 0; g.hud.build(g.sim); g.hud.callout(`${BAY.count} satellites aboard. Space opens the door`); },
      refuel: () => { used(); /* a full load in orbit would be far too heavy to land */ g.sim.prop = g.sim.orbitAt >= 0 ? Math.max(g.sim.prop, 100e3) : g.sim.propStart; g.hud.callout('Tanks filled'); }, repair: () => { used(); g.sim.heatDamage = 0; g.hud.callout('Heat shield repaired'); },
      steady: () => { used(); g.sim.w.set(0, 0, 0); }, destroy: () => { used(); g.sim.crash('Blown up from the debug menu', true); },
      sky: (v) => { g.sky2.tod = v; g.view.setTime(v); }, weather: (v) => { used(); g.sky2.wind = v; every((s) => s.wind.set(v)); g.view.weather(g.sim); },
    });
  }

  /** The player is flying in full screen, so a resumed flight should be too. */
  private full = false;
  private leftFull = -1e9;
  private async setFull(on: boolean) {
    this.full = on;
    try {
      if (!on) { if (document.fullscreenElement) await document.exitFullscreen(); return; }
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      // with the keyboard captured, Ctrl works as KSP's throttle-down without Ctrl+W closing the tab, and Esc pauses without leaving full screen
      await (navigator as unknown as { keyboard?: { lock?: (k: string[]) => Promise<void> } }).keyboard?.lock?.(['ControlLeft', 'ControlRight', 'KeyW', 'KeyT', 'KeyN', 'Escape']);
    } catch { /* refused by the browser or frame */ }
  }

  private quality() {
    this.pipe.setQuality(this.setup.quality);
    this.view.setShadow(this.pipe.q.shadow); this.view.setExtreme(this.pipe.extreme); this.view.setUltra(this.pipe.ultra);
    if (this.pipe.ultra) this.view.prime(); // compile its effects now, not at the first ignition
    this.cams.dunes = this.pipe.extreme;
    this.pipe.dynScale = 1;
  }

  private show(s: State) {
    this.state = s;
    $('menu').hidden = s !== 'menu'; $('pause').hidden = s !== 'pause'; $('result').hidden = s !== 'result';
    this.input.enabled = s === 'fly' || s === 'pause';
    if (s !== 'fly') this.input.release();
  }

  /** The scene behind the menu: a stack on the pad, or a vehicle back on the arms. */
  private waiting(): Sim {
    const m = this.setup.scenario;
    return fromPad(m) ? new Sim({ scenario: 'booster', launch: true, wind: this.setup.wind }) : Sim.parked(craft(m), this.setup.wind);
  }

  /** Another go, in new conditions, from the same place. */
  private again() { this.seed++; this.begin(this.demo, true); }

  /** From the results in orbit, on to the way home. */
  private carryOn() { this.shown = false; this.upFor = -1e9; this.show('fly'); }

  toMenu() {
    this.view.globe = false;
    void this.setFull(false);
    this.ap = null; this.warp = 1; this.sky2 = {}; this.spot = null;
    this.sim = this.waiting();
    this.quality(); this.view.setTime(this.setup.tod); this.view.reset(this.sim);
    this.hud.visible = false;
    const best = store.get<Record<string, number>>('best', {});
    document.querySelectorAll<HTMLElement>('[data-best]').forEach((e) => { const b = best[e.dataset.best!]; e.textContent = b ? `Best score ${b}.` : ''; });
    this.pipe.cutHistory();
    this.show('menu');
  }

  /** Start the mission chosen on the menu, or, for a restart, the last place skipped to. */
  begin(demo: boolean, same = false) { if (!same) { this.seed++; this.spot = null; } this.enter(demo); }

  private enter(demo: boolean) {
    this.sound.start();
    const wind = this.sky2.wind ?? this.setup.wind, tod = this.sky2.tod ?? this.setup.tod, spot = this.spot, m = this.mission = spot ? SPOTS.find((p) => p.id === spot.id)!.mission : this.setup.scenario; let flight: Flight | null = null;
    if (spot) ({ sim: this.sim, flight } = skipTo(spot.id, { wind, fuel: this.setup.fuel, seed: this.seed, alt: spot.alt }));
    else this.sim = new Sim({ scenario: craft(m), launch: fromPad(m), orbit: m === 'home', wind, fuel: this.setup.fuel, seed: this.seed });
    this.cheated = spot !== null;
    this.demo = this.assisted = demo; this.flight = flight; this.hud.map = false; this.hud.mapCam.reset(); this.upFor = 0; this.record = null; this.watched = '';
    if (m === 'home' && !this.flight) { this.flight = new Flight(); this.flight.add('Starship', this.sim); }
    this.ap = demo ? new Autopilot(this.sim) : null;
    this.view.globe = toSpace(m) || m === 'home'; this.view.epoch = m === 'home' ? LANDS : 0; if (this.view.globe) void this.pipe.loadGlobe();
    this.view.setTime(tod); this.view.reset(this.sim);
    this.cams.reset(); this.pipe.cutHistory();
    this.hud.build(this.sim); this.hud.visible = true; this.hud.guidance = this.setup.guidance; this.hud.assist = this.cams.assist = this.aided = this.setup.assist;
    this.warp = 1; this.shown = false;
    this.show('fly');
    ($('view') as HTMLElement).focus?.();
    (document.activeElement as HTMLElement | null)?.blur();
  }

  private action(a: Action) {
    if (this.state !== 'fly' && this.state !== 'pause') return;
    switch (a.type) {
      case 'pause':
        if (this.state === 'pause' && performance.now() - this.leftFull < 250) break; // the same Esc that left full screen
        this.show(this.state === 'fly' ? 'pause' : 'fly'); if (this.state === 'pause') $('resume').focus(); break;
      case 'autopilot': {
        if (this.state !== 'fly' || this.sim.finished) break;
        this.input.release();
        if (this.ap) { this.ap = null; this.demo = false; this.hud.callout('You have control'); break; }
        this.sim.input.viewAz = this.cams.viewAz;
        this.ap = new Autopilot(this.sim); this.assisted = true;
        this.hud.callout('Autopilot has control. ` or any flight key takes it back');
        break;
      }
      case 'assist':
        this.setup.assist = this.hud.assist = this.cams.assist = !this.hud.assist; this.aided ||= this.hud.assist;
        store.set('setup', this.setup); ($<HTMLFormElement>('setup').elements.namedItem('assist') as HTMLInputElement).checked = this.hud.assist;
        this.hud.callout(`HUD Assist ${this.hud.assist ? 'on' : 'off'}`); break;
      case 'restart': this.begin(this.demo, true); break;
      case 'camera': this.cams.next(this.sim); this.pipe.cutHistory(); this.hud.callout(`${this.cams.name} camera`); break;
      case 'recentre': if (this.hud.mapUp(this.sim)) this.hud.mapCam.recentre(); else this.cams.recentre(); break;
      case 'switch': this.swap(); break;
      case 'map': if (this.sim.ascending || this.sim.home) this.hud.map = !this.hud.map; else this.hud.callout('The map opens once you are flying the ship to orbit'); break;
      case 'hud': this.hud.visible = !this.hud.visible; this.hud.update(this.sim, 0, 0, this.pipe.camera, this.cams.pos, 1, null); break;
      case 'warp': {
        const i = WARPS.indexOf(this.warp) + a.d, top = this.topWarp;
        if (a.d > 0 && !this.canWarp()) { this.hud.callout('Time warp needs engines off, away from the ground'); break; }
        if (a.d > 0 && i > top && this.sim.orbitAt >= 0 && this.sim.mate && !this.sim.mate.finished) this.hud.callout('Faster once Super Heavy is home');
        this.warp = WARPS[Math.max(0, Math.min(top, i))];
      }
    }
  }

  private canWarp() {
    const s = this.sim, p = s.pred; if (this.cheats.warp && !s.finished) return true;
    return s.separated && !s.finished && s.lit === 0 && s.alt > 2500 && (!p || p.burnIn > 9 || s.vs > 0);
  }

  /** Falling home, above the air: too low to jump along the orbit, but with nothing going on. */
  private get falling() { const s = this.sim; return s.ascending && s.orbitAt >= 0 && !s.way && s.lit === 0 && !!this.flight?.craft.every((c) => c.sim === s || c.sim.finished); }
  /** Fastest time warp for now, as a step in WARPS. */
  private get topWarp() { return this.falling ? 4 : this.flight && this.flight.coastLimit() > 0 ? WARPS.length - 1 : 3; }

  /** Fly the other vehicle. An autopilot takes the one left behind. */
  private swap() {
    const f = this.flight, to = f?.craft.find((c) => c.sim !== this.sim);
    if (!f || !to) { this.hud.callout(toSpace(this.mission) && this.sim.stacked ? 'You can switch vehicles after staging' : 'There is only one vehicle to fly'); return; }
    if (to.sim.finished) { this.hud.callout(to.sim.outcome === 'caught' ? `${to.name} is already home` : `${to.name} is lost`); return; }
    const was = f.current, auto = this.ap; this.input.release(); const I = was.sim.input; I.pitch = I.yaw = I.roll = 0;
    was.pilot = was.sim.finished ? null : auto ?? new Autopilot(was.sim);
    this.ap = auto ? to.pilot ?? new Autopilot(to.sim) : null; to.pilot = null; f.active = f.craft.indexOf(to); this.sim = to.sim;
    this.warp = Math.min(this.warp, 8); this.hud.map = false; this.hud.mapCam.reset(); this.view.follow(to.sim); this.hud.build(to.sim); this.cams.reset(); this.pipe.cutHistory();
    this.hud.callout(this.ap ? `${to.name}, on autopilot` : `You have ${to.name}`);
  }

  /** The ship is about to meet the air: the same ship, set up for the landing, and a tower cleared for it. */
  private comeHome() {
    const old = this.sim, b = old.mate, s = old.comeHome(), f = new Flight();
    this.record = b && old.kept ? { ...old.kept, booster: b.outcome, sats: BAY.count - old.payload!.left } : null;
    f.add('Starship', s); this.flight = f; this.sim = s; this.hud.map = false; this.warp = Math.min(this.warp, 8);
    s.input.viewAz = this.cams.viewAz; this.ap = this.ap ? new Autopilot(s) : null; this.input.release(); this.view.follow(s); this.hud.build(s);
  }

  /** The ship is away: fly it on, and leave the booster to find its own way home. */
  private goUp() {
    const b = this.sim, s = b.shipAway(), f = new Flight();
    f.add('Super Heavy', b, new Autopilot(b)); f.add('Starship', s); f.active = 1; this.flight = f; this.sim = s;
    this.ap = this.ap ? new Autopilot(s) : null; this.input.release(); this.view.follow(s); this.hud.build(s);
    this.hud.callout(this.ap ? 'Stage separation' : 'Stage separation. You have the ship. Tab for the booster');
  }

  // --- loop ---------------------------------------------------------------------------------------

  private events() {
    for (const e of this.sim.events.splice(0) as SimEvent[]) {
      this.view.event(e, this.sim); this.sound.event(e);
      if (e.type === 'callout') this.hud.callout(e.text);
      if (e.type === 'separation' && toSpace(this.mission)) { this.goUp(); break; }
      if (e.type === 'orbit') this.hud.build(this.sim); // engine groups and modes change up here
      if (e.type === 'entry') { this.comeHome(); break; }
    }
    // word from the other vehicle, which is out of sight
    for (const c of this.flight?.craft ?? []) if (c.sim !== this.sim) for (const e of c.sim.events.splice(0))
      if (e.type === 'caught') this.hud.callout(`${c.name} caught at the tower`); else if (e.type === 'crash' || e.type === 'splash') this.hud.callout(`${c.name} lost`); else if (e.type === 'orbit') this.hud.callout(`${c.name} is in orbit`);
  }

  frame(now: number) {
    const real = Math.min((now - this.last) / 1000 || 0, 0.25);
    this.last = now;
    const dt = Math.min(real, 0.05); // a slow machine gets slow motion, not a lurch
    let s = this.sim; const flying = this.state === 'fly' || this.state === 'result';
    if (this.state === 'menu') { this.menuT += dt; this.advance(dt); this.sim.events.length = 0; }
    if (flying) {
      const c = this.cheats; if (c.fuel || c.crash || c.heat || c.warp || this.slow !== 1) this.cheated = true;
      s.cheats = c; for (const o of this.flight?.craft ?? []) o.sim.cheats = c;
      if (this.warp > 1 && !this.canWarp()) this.warp = 1;
      if (this.demo && this.ap) this.watch();
      if (this.ap) this.ap.update(); else { s.input.viewAz = this.cams.viewAz; this.input.update(dt, s); }
      this.advance(dt * this.warp * this.slow);
      this.events(); s = this.sim;
      if (this.mission === 'orbit' && s.ascending && s.orbitAt >= 0 && !this.shown && s.payload!.done && !s.payload!.busy && (this.upFor += dt) > 5) { this.shown = true; this.warp = 1; this.results(); }
      const next = this.flight?.craft.find((c) => c.sim !== s && !c.sim.finished);
      if (s.finished && next) { if (s.t - s.endT > 4) { this.swap(); s = this.sim; } }
      else if (s.finished && !this.shown && s.t - s.endT > (s.outcome === 'caught' ? 3.2 : 4)) { this.shown = true; this.results(); }
    }
    const simDt = this.state === 'pause' ? 0 : dt * (flying ? Math.min(this.warp, 8) * this.slow : 1);
    this.cams.update(s, this.pipe.camera, this.state === 'pause' ? 0.0001 : dt, this.state === 'menu' ? this.menuT : -1, dt);
    this.view.hullCam = this.cams.hull;
    this.view.update(s, simDt, this.cams.pos, this.cams.fwd);
    this.pipe.sunVisible += ((this.view.sunClear(s, this.cams.pos) ? 1 : 0) - this.pipe.sunVisible) * Math.min(1, dt * 14);
    // the map covers everything, so there is no need to draw what is behind it
    const map = (this.state === 'fly' || this.state === 'pause') && this.hud.mapUp(s); if (this.mapWas && !map) this.pipe.cutHistory(); this.mapWas = map;
    if (!map) this.pipe.render(this.cams.pos, this.view.origin, this.view.time);
    if (this.state === 'fly' || this.state === 'pause') this.hud.update(s, dt, this.cams.viewAz, this.pipe.camera, this.cams.pos, this.warp, this.ap?.status ?? null);
    else $('hud').classList.add('off');
    if ((this.debugT += real) > 0.2) { this.debugT = 0; this.debug.update(); }
    this.sound.update(this.state === 'menu' ? null : s, this.cams.pos.distanceTo(s.pos), this.cams.name === 'Onboard' || this.cams.name === 'Flap', this.state === 'pause');
    if (!map) this.adapt(real);
    this.readout(real);
  }

  /** For someone just watching: hurry through the quiet parts. */
  private watch() {
    const p = this.ap!.phase, s = this.sim, slow = s.home && s.alt < 34e3, k = p === 'wait' && (!(this.flight && this.flight.coastLimit() > 0) || (this.mission === 'orbit' && this.upFor >= 0)) ? '' : slow ? 'low' : p;
    if (k === this.watched) return;
    this.watched = k; this.warp = k === 'wait' ? 250 : k === 'descent' ? 50 : k === 'entry' && s.home ? 8 : 1;
  }

  private advance(t: number) {
    if (this.warp > 8 && this.flight && !this.falling) {
      // stop in good time for the burn that brings the ship home
      const w = this.sim.way && this.sim.payload?.done ? this.sim.way.met - 100 - this.sim.met : -1, go = w > 0 ? Math.min(t, w) : t;
      if (this.flight.coast(go) < t) { this.warp = 1; this.hud.callout(go < t ? 'Time to get ready for the deorbit burn' : 'Back to real time'); } return;
    }
    const n = Math.ceil(t / DT), h = t / Math.max(n, 1), f = this.flight;
    for (let i = 0; i < n; i++) { if (this.ap && i > 0) this.ap.update(); if (f) f.step(h); else this.sim.step(h); }
  }

  private mapWas = false; private debugT = 0;
  private perf = { t: 0, n: 0, gpu: 0, g: 0 };
  /** F2: frame rate, the card's own time per frame, and the size being drawn. */
  private readout(real: number) {
    const e = $('perf'), p = this.perf, g = this.pipe.gpuMs; if (e.hidden) return;
    p.t += real; p.n++; if (g !== null) { p.gpu += g; p.g++; }
    if (p.t < 0.5) return;
    const s = this.pipe.sizes;
    e.textContent = `${Math.round(p.n / p.t)} fps · ${p.g ? `GPU ${(p.gpu / p.g).toFixed(1)} ms` : 'GPU time not available'} · drawn ${s.w} × ${s.h} · shown ${s.cw} × ${s.ch}`;
    this.perf = { t: 0, n: 0, gpu: 0, g: 0 };
  }

  /** Trade resolution for frame rate so flying stays smooth. */
  private adapt(real: number) {
    if (this.pipe.ultra) { this.pipe.dynScale = this.pipe.pace.update(real, this.pipe.gpuMs); return; }
    if (real <= 0 || real > 0.2) return;
    this.ema += (real * 1000 - this.ema) * 0.05;
    const p = this.pipe;
    this.slowFor = this.ema > 20.5 ? this.slowFor + real : 0;
    this.fastFor = this.ema < 17.4 ? this.fastFor + real : 0;
    if (this.slowFor > 1.5 && p.dynScale > 0.5) { p.dynScale = Math.max(0.5, p.dynScale - (this.ema > 33 ? 0.2 : 0.1)); this.slowFor = 0; this.raiseAfter = Math.min(120, this.raiseAfter * 2); }
    else if (this.fastFor > this.raiseAfter && p.dynScale < 1) { p.dynScale = Math.min(1, p.dynScale + 0.1); this.fastFor = 0; }
  }

  private results() {
    const s = this.sim, up = s.orbitAt >= 0 && !s.finished, box = $('r-score'), rec = this.record; let r: CatchReport | null = s.report;
    const whole = !!r && !!rec, board = whole ? 'full' : s.home ? 'home' : this.mission;
    if (r && rec) r = scoreMission({ ...rec, target: TARGET.alt, wind: s.wind.level, fuel: s.fuel, of: BAY.count }, r);
    if (up) { const o = s.orbit(), b = s.mate; r = scoreOrbit({ peri: o.peri, apo: o.apo, target: TARGET.alt, propLeft: s.prop, wind: s.wind.level, fuel: s.fuel, booster: !b ? 'lost' : b.finished ? b.outcome : null, sats: s.payload!.out.length, of: BAY.count }); }
    $('r-stay').hidden = !up; $('r-again').classList.toggle('main', !up);
    const booster = s.spec.kind === 'booster';
    box.replaceChildren();
    if (r) {
      $('r-title').textContent = up ? 'In orbit, satellites away' : whole ? 'Mission complete' : booster ? 'Booster caught' : 'Starship caught';
      const best = store.get<Record<string, number>>('best', {}), old = best[board] ?? 0;
      const fresh = !this.assisted && !this.cheated && r.total > old;
      if (fresh) { best[board] = r.total; store.set('best', best); }
      $('r-text').textContent = this.cheated ? 'The debug menu was used, so this does not count towards your best.' : this.assisted ? (this.demo ? 'Flown by the autopilot.' : 'The autopilot flew part of this, so it does not count towards your best.') : fresh && old ? `New best, up from ${old}.` : old && !fresh ? `Your best is ${old}.` : up ? 'First orbit on the board.' : whole ? 'First whole mission on the board.' : 'First catch on the board.';
      if (this.aided && !this.demo) $('r-text').textContent += ' HUD Assist was on.';
      const t = document.createElement('div'); t.className = 'total'; t.textContent = String(r.total);
      const g = document.createElement('small'); g.textContent = `of 1000, grade ${r.grade}`; t.append(g); box.append(t);
      for (const p of r.parts) {
        const l = document.createElement('div'); l.className = 'line';
        for (const [tag, v] of [['span', p.label], ['span', p.value], ['b', String(p.points)]] as const) { const e = document.createElement(tag); e.textContent = v; l.append(e); }
        box.append(l);
      }
    } else {
      $('r-title').textContent = s.outcome === 'splashdown' ? 'Soft splashdown' : 'Vehicle lost';
      const c = s.closest < 5000 ? ` Closest to the catch point: ${s.closest.toFixed(0)} m.` : '';
      $('r-text').textContent = `${s.outcome === 'splashdown' ? 'Down in one piece, but in the Gulf rather than the arms' : s.crashReason}.${c}`;
    }
    this.show('result');
    // focus the panel, not a button: a player still pressing Space should not restart by accident
    $('result').focus();
  }
}

async function boot() {
  const bar = $('load-bar');
  try {
    const setup = savedSetup();
    await new Promise((r) => setTimeout(r, 30)); // let the loading screen paint before the heavy work
    const pipe = new Pipeline($<HTMLCanvasElement>('view'), setup.quality ?? 'high');
    await pipe.loadTerrain('./', (f) => { bar.style.transform = `scaleX(${f * 0.85})`; });
    $('load-text').textContent = 'Preparing the pad';
    await new Promise((r) => setTimeout(r, 30));
    const view = new View(pipe);
    const game = new Game(pipe, view);
    // compile every effect up front so the first ignition does not stutter
    game.view.prime();
    game.frame(performance.now());
    bar.style.transform = 'scaleX(1)';
    $('load').classList.add('done');
    if (import.meta.env.DEV) Object.assign(window, { game, Vector3 });
    const loop = (t: number) => { requestAnimationFrame(loop); game.frame(t); };
    requestAnimationFrame(loop);
  } catch (e) {
    console.error(e);
    $('load-text').textContent = 'Could not start. This needs a browser with WebGL 2 and hardware acceleration switched on.';
  }
}
void boot();
