import { Matrix4, Quaternion, Vector3 } from 'three';
import {
  altitude, atmosphere, clamp, DEG, EARTH_SPIN, fieldAccel, groundXZ, LOCAL_ALT, mulberry32, ORBIT_ALT, R_EARTH, SHORELINE_X, smoothstep, upAt, Wind,
  type Air, type WindLevel,
} from './world.ts';
import { BAY, Payload } from './payload.ts';
import { fall, HOME, parkingOrbit, plan, type Fall, type Plan } from './deorbit.ts';
import { ascentCom, insertion, TARGET } from './insertion.ts';
import { BOOSTER, boosterCdA, finEff, FUEL, powerOf, SHIP, SHIP_ASCENT, SHIP_ORBIT, shipCdA, VAC_FLOW, VAC_THRUST, type FuelMargin, type VehicleKind, type VehicleSpec } from './specs.ts';
import { climbDir, SHIP_LOADED, STACK, stackBalance, stackCdA } from './ascent.ts';
import { PAD1, Tower, TOWER } from './tower.ts';
import { predict, type Prediction } from './predict.ts';
import { coast, fromInertial, orbit, spin, state, timeToDescend, toInertial, type Orbit } from './orbit.ts';
import { scoreCatch, type CatchReport } from './score.ts';

export type SasMode = 'hold' | 'node' | 'pro' | 'retro' | 'up' | 'belly';
export type Outcome = 'flying' | 'caught' | 'crashed' | 'splashdown';
export type SimEvent =
  | { type: 'callout'; text: string }
  | { type: 'orbit' } | { type: 'entry' } | { type: 'deploy'; n: number; of: number } | { type: 'separation' } | { type: 'liftoff' } | { type: 'ignition'; n: number } | { type: 'shutdown' }
  | { type: 'arms'; closing: boolean } | { type: 'contact'; v: number }
  | { type: 'caught' } | { type: 'crash'; reason: string; water: boolean; pos: Vector3; vel: Vector3 }
  | { type: 'splash'; pos: Vector3 };

export interface Inputs {
  /** Stick, -1..1. pitch +1 is W (nose down / away from view), yaw +1 is D, roll +1 is E. */
  pitch: number; yaw: number; roll: number;
  throttle: number;
  /** Direction the camera looks, as a heading: 0 north, 90 deg east. Tilt modes steer relative to it. */
  viewAz: number;
}

export interface EngineState { level: number; on: boolean; delay: number }

/** A vehicle already in flight, on its own: where it is in the tower frame, and what is left in the tanks. */
export interface Start { /** A loaded ship on its way up, rather than one coming home. */ ascent?: boolean; met: number; pos: Vector3; vel: Vector3; q: Quaternion; w?: Vector3; prop: number; propStart?: number; /** Back from orbit, and still carrying this much, kg. */ home?: number }
export interface SimOptions {
  scenario: VehicleKind; wind?: WindLevel; seed?: number; fuel?: FuelMargin;
  /** Begin on the pad, stacked under a ship. The scenario is then the booster's. */
  launch?: boolean;
  /** Begin in orbit, satellites gone, with the way home still ahead. The scenario is then the ship's. */
  orbit?: boolean;
  /** With orbit: begin right after a launch to this height, m, satellites still aboard. */
  loaded?: number;
  /** Begin from here instead of the scenario's usual opening. */
  from?: Start;
}

/** Switches for the debug menu. All off in a normal flight. */
export interface Cheats { /** The tanks never run dry. */ fuel: boolean; /** Nothing it hits can hurt it. */ crash: boolean; /** Heat and air loads do no harm. */ heat: boolean }
const HONEST: Cheats = { fuel: false, crash: false, heat: false };

export const DT = 1 / 120;
const HOT_STAGE = 2.6;
const SHIP_STACK_MASS = 1_720e3;

const v1 = new Vector3(), v2 = new Vector3(), v3 = new Vector3(), v4 = new Vector3();
const q1 = new Quaternion(), q2 = new Quaternion();
const m1 = new Matrix4();
const orb = state();
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);

export class Sim {
  spec: VehicleSpec;
  readonly wind: Wind;
  cheats = HONEST;
  tower = new Tower();
  /** False when another vehicle has the use of a shared tower. */
  drivesTower = true;
  readonly rng: () => number;

  // rigid body; pos is the centre of mass
  readonly pos = new Vector3();
  readonly vel = new Vector3();
  readonly q = new Quaternion();
  readonly w = new Vector3();
  prop: number;
  propStart: number;
  readonly fuel: FuelMargin;
  readonly engines: EngineState[];

  // pilot state
  readonly input: Inputs = { pitch: 0, yaw: 0, roll: 0, throttle: 0.6, viewAz: Math.PI / 2 };
  sas = true;
  mode: SasMode = 'hold';
  rcs = true;
  ignited = false;
  group = 1;
  aoa = 68 * DEG;
  private rollTrim = 0;

  // effectors, -1..1 about pitch, roll, yaw
  readonly gimbal = new Vector3();
  readonly surf = new Vector3();
  readonly jets = new Vector3();

  t = 0;
  met: number;
  outcome: Outcome = 'flying';
  endT = 0;
  events: SimEvent[] = [];
  separated = true;
  /** Flying as one with the ship, under the player's control. */
  stacked = false;
  /** A loaded ship, flying to orbit. */
  readonly ascending: boolean;
  /** Mission time at which it settled into a lasting orbit, or -1. */
  orbitAt = -1;
  /** Back from orbit, on the way down to the tower. */
  readonly home: boolean;
  /** In orbit: the next chance to go home, where it would come down with the engines off now, and the speed still to lose, m/s. */
  way: Plan | null = null; drop: Fall | null = null; toSlow = 0;
  private wayFor = ''; private looked = 0; private slowed = 0; private hot = false;
  /** What a ship on its way to orbit carries. */
  readonly payload: Payload | null;
  /** Another vehicle nearby to draw. */
  mate: Sim | null = null;
  /** The real ship this booster has just sent on its way, when it is being flown too. */
  partner: Sim | null = null;
  /** In orbit: heights of the lowest and highest points, as last left, m. */
  kept: { peri: number; apo: number } | null = null;
  /** Clamped to the launch mount. */
  held = false;
  private hotAt = -1;
  private balance = stackBalance(0);
  private qPeak = 0;
  report: CatchReport | null = null;
  crashReason = '';

  // derived, refreshed every step
  readonly air: Air = { rho: 0, p: 0, a: 300, T: 0 };
  readonly windV = new Vector3();
  readonly up = new Vector3(0, 1, 0);
  readonly acc = new Vector3();
  alt = 0; speed = 0; vs = 0; hs = 0; mach = 0; dynP = 0; thrust = 0; gLoad = 0;
  heat = 0; heatDamage = 0; private loadTime = 0;
  /** Air-relative velocity. */
  readonly va = new Vector3();
  pred: Prediction | null = null;
  private predAt = 0;
  /** Boostback node: velocity change that would put the impact point on target. */
  readonly node = new Vector3();
  private target = new Quaternion();
  private latched = false;
  private readonly xRef = new Vector3();
  readonly lift = new Vector3(0, 1, 0);

  // catch contact
  readonly pinLoad: [number, number] = [0, 0];
  private pinMissed: [boolean, boolean] = [false, false];
  private touchV = -1;
  private bothT = 0;
  private settleT = 0;
  private touch = { x: 0, z: 0, tilt: 0, roll: 0 };
  closest = Infinity;

  /** The departing Starship in the booster scenario. */
  readonly other = { pos: new Vector3(), vel: new Vector3(), q: new Quaternion(), prop: 1, speed: 0, alt: 0, mass: SHIP_STACK_MASS };
  private flags = new Set<string>();

  constructor(readonly opts: SimOptions) {
    this.fuel = opts.fuel ?? 'extra';
    this.rng = mulberry32(opts.seed ?? 1);
    this.wind = new Wind(opts.wind ?? 'breezy', this.rng);
    this.spec = opts.scenario === 'booster' ? BOOSTER : opts.from?.ascent ? SHIP_ASCENT : opts.orbit ? SHIP_ORBIT : opts.from?.home ? { ...SHIP, dryMass: SHIP.dryMass + opts.from.home } : SHIP;
    this.ascending = this.spec === SHIP_ASCENT || this.spec === SHIP_ORBIT; this.home = opts.from?.home !== undefined; this.payload = this.ascending ? new Payload(this) : null;
    this.engines = this.spec.engines.map(() => ({ level: 0, on: false, delay: 0 }));
    const j = () => this.rng() * 2 - 1;
    if (opts.from) {
      const f = opts.from;
      this.met = f.met; this.prop = f.prop; this.pos.copy(f.pos); this.vel.copy(f.vel); this.q.copy(f.q); if (f.w) this.w.copy(f.w);
      this.target.copy(this.q); this.latched = true;
      if (f.ascent) { this.group = 3; this.mode = 'node'; this.input.throttle = 1; }
      if (this.home) { this.lift.copy(upAt(this.pos, v1)); this.group = 3; this.setMode('belly'); this.aoa = HOME.aoa; }
    } else if (opts.orbit) {
      const o = opts.loaded ? parkingOrbit(620, opts.loaded) : parkingOrbit(3700 + j() * 40, 200e3 + j() * 6e3);
      this.met = o.met; this.pos.copy(o.pos); this.vel.copy(o.vel); this.prop = FUEL[this.fuel].ship + 7e3; if (!opts.loaded) this.payload!.gone = BAY.count; this.orbitAt = opts.loaded ? this.met : 485;
      this.refresh(); this.lookAlong(this.travel(v1).clone(), upAt(this.pos, v2).clone().negate()); this.mode = 'pro'; this.group = 1; this.input.throttle = 0;
    } else if (opts.launch) {
      this.met = -STACK.count; this.prop = STACK.boosterProp; this.separated = false; this.stacked = this.held = true;
      this.balance = stackBalance(this.prop);
      // belly to the east, the way it will lean, which also turns the catch pins to face the arms
      this.q.setFromRotationMatrix(m1.makeBasis(v1.set(0, 0, -1), v2.set(0, 1, 0), v3.set(1, 0, 0)));
      this.target.copy(this.q); this.latched = true; this.group = 3; this.mode = 'node'; this.input.throttle = 0;
      this.pos.set(STACK.padX, STACK.padY + this.com, 0);
      this.other.mass = SHIP_LOADED; this.followStack();
    } else if (opts.scenario === 'booster') {
      this.met = 144; this.prop = FUEL[this.fuel][opts.scenario]; this.separated = false;
      const gamma = 31 * DEG;
      this.place(57_000 + j() * 900, 65_000, 500 + j() * 500);
      upAt(this.pos, v1);
      const east = v2.set(1, 0, 0.012 * j()).addScaledVector(v1, -v1.x).normalize();
      this.vel.copy(east).multiplyScalar(1520 * Math.cos(gamma)).addScaledVector(v1, 1520 * Math.sin(gamma));
      this.lookAlong(this.vel, v1.clone().negate());
      this.input.throttle = 0.2; this.group = 1;
      this.ignited = true;
      for (const i of this.spec.groups[0]) { this.engines[i].on = true; this.engines[i].level = 0.52; }
      this.mode = 'hold'; this.target.copy(this.q); this.latched = true;
      const o = this.other;
      o.q.copy(this.q);
      o.pos.copy(this.pointAt(this.spec.length));
      o.vel.copy(this.vel);
    } else {
      this.met = 80_960; this.prop = FUEL[this.fuel][opts.scenario];
      this.place(-478_000 + j() * 9000, 60_500, j() * 9000);
      upAt(this.pos, v1);
      const aim = v2.set(-this.pos.x, 0, -this.pos.z + j() * 6000).addScaledVector(v1, -v2.dot(v1)).normalize();
      const V = 4350, g = -1.35 * DEG;
      this.vel.copy(aim).multiplyScalar(V * Math.cos(g)).addScaledVector(v1, V * Math.sin(g));
      this.lift.copy(v1);
      this.mode = 'belly';
      this.bellyAttitude(this.q, this.vel);
      this.input.throttle = 0.6; this.group = 3;
    }
    this.propStart = opts.from?.propStart ?? this.prop;
    this.refresh();
    this.xRef.copy(X).applyQuaternion(this.q);
    if (opts.from) this.updateGuidance(); // whoever takes over needs the target at once
    else this.pred = predict(this);
  }

  /** A vehicle already resting on the arms, for the menu scene. */
  static parked(scenario: VehicleKind, wind: WindLevel = 'calm'): Sim {
    const s = new Sim({ scenario, wind });
    s.prop = s.propStart * 0.08;
    s.separated = true; s.ignited = false; s.outcome = 'caught'; s.pred = null;
    for (const e of s.engines) { e.on = false; e.level = 0; }
    s.q.setFromRotationMatrix(m1.makeBasis(new Vector3(0, 0, -1), new Vector3(0, 1, 0), new Vector3(1, 0, 0)));
    s.w.set(0, 0, 0); s.vel.set(0, 0, 0);
    s.setMode('up');
    s.pos.set(TOWER.catchX, TOWER.railY - 0.2 - s.spec.catchY + s.com, 0);
    s.other.pos.set(0, 5e6, 0);
    s.refresh(); // or it would still glow from the re-entry it was made in
    for (let i = 0; i < 400; i++) s.tower.update(1 / 60, true, TOWER.catchX, 0, s.spec.radius);
    s.t = 100; s.events.length = 0;
    return s;
  }

  /** Put the CoM at surface coordinates (x, z) and the given altitude. */
  private place(x: number, alt: number, z: number) {
    const R = 6_371_000, s = Math.hypot(x, z), a = s / R, r = R + alt;
    this.pos.set((r * Math.sin(a) * x) / s, r * Math.cos(a) - R, (r * Math.sin(a) * z) / s);
  }

  private lookAlong(dir: Vector3, belly: Vector3) {
    const y = v3.copy(dir).normalize();
    const z = v4.copy(belly).addScaledVector(y, -belly.dot(y)).normalize();
    const x = new Vector3().crossVectors(y, z);
    this.q.setFromRotationMatrix(m1.makeBasis(x, y, z));
  }

  get mass() { return this.stacked ? this.balance.m : this.spec.dryMass + this.prop - (this.payload ? (BAY.count - this.payload.left) * BAY.mass : 0); }
  /** Height of the centre of mass above the engine plane. */
  get com() { return this.stacked ? this.balance.h : this.ascending ? ascentCom(this.prop) : (this.spec.dryMass * this.spec.dryCom + this.prop * this.spec.propCom) / this.mass; }
  /** From the engine plane to the tip of whatever is flying. */
  get length() { return this.stacked ? STACK.length : this.spec.length; }
  /** Seconds since hot staging began, negative before it. */
  get stageClock() { return !this.opts.launch ? this.t : this.hotAt < 0 ? -1 : this.t - this.hotAt; }
  /** World position of the point h metres up the axis from the engine plane. */
  pointAt(h: number, out = new Vector3()): Vector3 {
    return out.set(0, h - this.com, 0).applyQuaternion(this.q).add(this.pos);
  }
  /** Which side of the vehicle the catch hardware is on; index 0 is whichever pin faces north. */
  pin(side: 0 | 1, out = new Vector3()): Vector3 {
    v4.copy(X).applyQuaternion(this.q);
    const s = (v4.z < 0 ? 1 : -1) * (side === 0 ? 1 : -1);
    return out.set(s * this.spec.pinReach, this.spec.catchY - this.com, 0).applyQuaternion(this.q).add(this.pos);
  }
  get lit() { let n = 0; for (const e of this.engines) if (e.level > 0.05) n++; return n; }
  /** Tilt of the vehicle axis from vertical. */
  get tilt() { return Math.acos(clamp(v4.copy(Y).applyQuaternion(this.q).dot(this.up), -1, 1)); }
  /** Rotation needed to line the catch hardware up with the arms, -90..90 deg. */
  get rollError() {
    v4.copy(X).applyQuaternion(this.q);
    let a = Math.atan2(v4.x, -v4.z);
    if (a > Math.PI / 2) a -= Math.PI; else if (a < -Math.PI / 2) a += Math.PI;
    return a;
  }
  /** Lean at full stick: generous while fast, fine near the hover so a key tap is a nudge. */
  get stickTilt() {
    const fine = 0.28 + 0.013 * Math.max(0, this.wind.speed - 7); // a strong wind needs more to lean into
    // and more again when drifting fast sideways, so a bad approach can still be stopped
    const more = Math.max(smoothstep(14, 55, this.speed), 0.75 * smoothstep(5, 11, this.hs));
    return this.spec.tiltMax * (fine + (1 - fine) * more);
  }
  get finished() { return this.outcome !== 'flying'; }

  // --- pilot commands --------------------------------------------------------------------------

  setMode(m: SasMode) {
    if (m === 'belly' && this.spec.kind !== 'ship') return;
    if (m === 'node' && this.spec.kind !== 'booster' && !this.ascending) return;
    this.sas = true;
    this.mode = m;
    this.latched = false;
    this.rollTrim = 0;
    this.xRef.copy(X).applyQuaternion(this.q);
    if (m === 'belly') {
      // adopt the bank the ship currently has, so engaging the mode does not jerk it round
      v1.copy(this.flowDir(v2));
      v3.copy(Y).applyQuaternion(this.q).addScaledVector(v1, -v3.dot(v1));
      if (v3.lengthSq() > 0.02) this.lift.copy(v3).normalize(); else if (this.ascending || this.home) this.lift.copy(this.up);
      this.aoa = clamp(Math.acos(clamp(v4.copy(Y).applyQuaternion(this.q).dot(v1), -1, 1)), 55 * DEG, 95 * DEG);
    }
  }
  toggleSas() { this.sas = !this.sas; this.latched = false; }
  setGroup(g: number) {
    if (g === this.group) return;
    this.group = g;
    if (this.ignited) this.applyGroup();
  }
  ignite() {
    if (this.payload?.busy) { this.say('Close the payload door first: press Space'); return; }
    if (this.ignited || this.finished || !(this.separated || this.stacked) || this.prop <= 0 || this.bothT > 0.2) return;
    this.ignited = true;
    this.applyGroup();
    this.events.push({ type: 'ignition', n: this.spec.groups[this.group - 1].length });
  }
  cut() {
    if (!this.ignited || !(this.separated || this.stacked)) return;
    this.ignited = false;
    for (const e of this.engines) e.on = false;
    this.events.push({ type: 'shutdown' });
  }
  /** Shut down all but three engines, light the ship's, and part. */
  stage() {
    if (this.payload) {
      // in orbit the same key works the payload bay
      if (this.orbitAt < 0) { this.say('The payload door opens once you are in orbit'); return; }
      if (this.payload.done) { this.say('All satellites are away'); return; }
      this.payload.toggle(); this.say(this.payload.wanted ? 'Payload door opening' : 'Deployment paused. Closing the door'); return;
    }
    if (!this.stacked || this.held || this.finished) return;
    if (this.alt < STACK.minStage) { this.say(`Too low to stage. Climb past ${STACK.minStage / 1000} km`); return; }
    // the balance point moves down to the booster's own; the hull itself stays where it is
    const base = this.pointAt(0, new Vector3());
    this.hotAt = this.t; this.stacked = false; this.propStart = this.prop;
    this.pos.copy(base).add(v1.set(0, this.com, 0).applyQuaternion(this.q)); this.w.set(0, 0, 0);
    this.gimbal.set(0, 0, 0); this.surf.set(0, 0, 0); this.jets.set(0, 0, 0);
    this.group = 1; this.input.throttle = 0.2; if (this.prop > 0) { this.ignited = true; this.applyGroup(); }
    this.mode = 'hold'; this.sas = true; this.target.copy(this.q); this.latched = true; this.xRef.copy(X).applyQuaternion(this.q);
    this.predAt = 0; this.say('Main engine cutoff');
  }
  private applyGroup() {
    const on = new Set(this.spec.groups[this.group - 1]);
    this.engines.forEach((e, i) => {
      if (on.has(i) && !e.on) { e.on = true; e.delay = 0.08 + this.spec.engines[i].ring * 0.12 + this.rng() * 0.22; }
      else if (!on.has(i)) e.on = false;
    });
  }

  // --- attitude --------------------------------------------------------------------------------

  /** Direction of travel through the air; straight down when nearly stationary. */
  private flowDir(out: Vector3) {
    return this.speedAir > 12 ? out.copy(this.va).normalize() : out.copy(this.up).negate();
  }
  private get speedAir() { return this.va.length(); }
  /** Direction of travel for prograde and retrograde: along the orbit once in space, through the air below. */
  private travel(out: Vector3) {
    if (this.alt < ORBIT_ALT) return this.flowDir(out);
    return out.copy(this.vel).add(v4.set(this.pos.x, this.pos.y + R_EARTH, this.pos.z).cross(EARTH_SPIN).negate()).normalize();
  }

  private bellyAttitude(out: Quaternion, vel: Vector3, roll = 0) {
    const d = v1.copy(vel).normalize();
    this.lift.addScaledVector(d, -this.lift.dot(d)).normalize();
    const c = Math.cos(this.aoa), s = Math.sin(this.aoa);
    const y = v2.copy(d).multiplyScalar(c).addScaledVector(this.lift, s);
    const z = v3.copy(d).multiplyScalar(s).addScaledVector(this.lift, -c);
    out.setFromRotationMatrix(m1.makeBasis(v4.crossVectors(y, z), y, z));
    if (roll) out.multiply(q2.setFromAxisAngle(Y, roll));
  }

  /** Attitude the active SAS mode wants, with the stick folded in. */
  private desired(dt: number, out: Quaternion): void {
    const I = this.input;
    if (this.mode === 'belly') {
      this.aoa = clamp(this.aoa - I.pitch * (this.mach > 1.5 ? 5 : 11) * DEG * dt, 42 * DEG, 112 * DEG);
      const d = this.flowDir(v1);
      if (I.yaw) this.lift.applyAxisAngle(d, I.yaw * 16 * DEG * dt);
      this.rollTrim += clamp(I.roll * 28 * DEG - this.rollTrim, -40 * DEG * dt, 40 * DEG * dt);
      this.bellyAttitude(out, this.speedAir > 12 ? this.va : v2.copy(this.up).negate(), this.rollTrim);
      return;
    }
    const n = new Vector3();
    if (this.mode === 'up') n.copy(this.up);
    else if (this.mode === 'node' && this.stacked) climbDir(this.pos, this.vel, this.va, this.alt, this.dynP, n);
    else if (this.mode === 'node' && this.orbitAt >= 0) this.travel(n).negate();
    else if (this.mode === 'node' && this.ascending) insertion(this, n);
    else if (this.mode === 'node' && this.node.lengthSq() > 1) n.copy(this.node).normalize();
    else if (this.mode === 'pro') this.travel(n);
    else this.travel(n).negate();
    // tilt away from the reference, relative to the way the camera is looking
    const s = Math.sin(I.viewAz), c = Math.cos(I.viewAz);
    v1.set(s * I.pitch + c * I.yaw, 0, -c * I.pitch + s * I.yaw);
    if (v1.lengthSq() > 1) v1.normalize();
    v1.addScaledVector(n, -v1.dot(n));
    n.addScaledVector(v1, Math.tan(this.stickTilt)).normalize();
    // let the stick lead the vehicle only a little, so the target cannot wind up ahead of it
    if (I.roll) {
      v2.copy(X).applyQuaternion(this.q);
      const lead = Math.atan2(v3.crossVectors(v2, this.xRef).dot(n), v2.dot(this.xRef));
      if (lead * I.roll < 7 * DEG) this.xRef.applyAxisAngle(n, I.roll * 12 * DEG * dt);
    }
    const x = v2.copy(this.xRef).addScaledVector(n, -this.xRef.dot(n));
    if (x.lengthSq() < 0.01) x.copy(X).applyQuaternion(this.q).addScaledVector(n, -x.dot(n));
    x.normalize();
    this.xRef.copy(x);
    out.setFromRotationMatrix(m1.makeBasis(x, n, v3.crossVectors(x, n)));
  }

  /** Torque available from each effector set about body x, y, z. */
  private authority(gim: Vector3, sur: Vector3, rcs: Vector3) {
    const s = this.spec;
    let T = 0, Tr = 0;
    this.engines.forEach((e, i) => {
      const d = s.engines[i];
      if (d.gimbal) { const f = e.level * this.engineThrust(); T += f; Tr += f * Math.hypot(d.x, d.z); }
    });
    const sg = Math.sin(s.gimbalMax);
    gim.set(T * sg * this.com, this.lit > 1 ? Tr * sg * 0.5 : 0, T * sg * this.com);
    const q = this.dynP;
    if (this.stacked) sur.set(0, 0, 0); // the fins trail edge on
    else if (s.kind === 'booster') {
      // three fins near the top; only useful with air coming at them engines-first
      const face = clamp(-v4.copy(Y).applyQuaternion(this.q).dot(this.speedAir > 5 ? v3.copy(this.va).normalize() : v3.set(0, 0, 0)), 0, 1);
      const k = q * finEff(this.mach) * face;
      sur.set(k * 880, k * 130, k * 880);
    } else {
      sur.set(q * 1000, q * 260, q * 170);
    }
    if (this.rcs && this.prop > 0) rcs.set(...s.rcs); else rcs.set(0, 0, 0);
  }

  private engineThrust() {
    return this.spec.thrustVac + (this.spec.thrustSL - this.spec.thrustVac) * Math.min(1, this.air.p / 101325);
  }

  private inertia(out: Vector3) {
    const m = this.mass;
    if (this.stacked) return out.set(this.balance.across, this.balance.along, this.balance.across);
    if (this.spec.kind === 'booster') {
      const p = this.spec.dryMass * 440 + this.prop * 210;
      return out.set(p, m * 17, p);
    }
    if (this.ascending) { const x = this.spec.dryMass * 225 + this.prop * 95; return out.set(x, m * 14, x); }
    return out.set(m * 215, m * 15, m * 222);
  }

  private readonly aG = new Vector3(); private readonly aS = new Vector3(); private readonly aR = new Vector3();
  private readonly I = new Vector3();

  private control(dt: number): void {
    const { aG, aS, aR, I } = this;
    this.authority(aG, aS, aR);
    this.inertia(I);
    const tot = v1.copy(aG).add(aS).add(aR);
    const cmd = new Vector3();
    const st = this.input;
    if (this.outcome === 'caught' || (this.bothT > 0.2 && !this.ignited)) {
      cmd.set(0, 0, 0); // hanging on the arms: thrusters and fins safed
    } else if (!this.sas) {
      cmd.set(st.pitch, st.roll, st.yaw);
    } else {
      const err = new Vector3();
      const rateCmd = this.mode === 'hold' && (st.pitch || st.yaw || st.roll);
      const totC = tot.clone();
      if (rateCmd) {
        this.latched = false;
      } else if (this.mode === 'hold') {
        if (!this.latched && this.w.length() < 0.6 * DEG) { this.target.copy(this.q); this.latched = true; }
        if (this.latched) this.attitudeError(this.target, err);
      } else {
        this.desired(dt, this.target);
        this.attitudeError(this.target, err);
      }
      const e = err.length();
      const w = [this.w.x, this.w.y, this.w.z], a = [totC.x, totC.y, totC.z], i3 = [I.x, I.y, I.z];
      const er = [err.x, err.y, err.z], sk = [st.pitch, st.roll, st.yaw];
      const out = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const amax = Math.max(a[k] / i3[k], 1e-5);
        const lim = Math.min(this.spec.maxRate * (k === 1 ? 0.8 : 1), Math.sqrt(amax * 1.1));
        const kw = clamp(amax * 8, 2.4, 3.6);
        let wd: number;
        if (rateCmd) wd = sk[k] * lim;
        else {
          // share the braking-limited rate across axes so large slews follow one great circle
          const share = e > 1e-6 ? Math.abs(er[k]) / e : 0;
          const brake = Math.sqrt(2 * 0.55 * amax * Math.abs(er[k]));
          wd = Math.sign(er[k]) * Math.min(0.45 * kw * Math.abs(er[k]), brake, this.spec.maxRate * Math.max(share, 0.2));
        }
        out[k] = clamp(((wd - w[k]) * kw * i3[k]) / Math.max(a[k], 1), -1, 1);
      }
      cmd.set(out[0], out[1], out[2]);
    }
    const lag = (v: Vector3, tau: number) => v.lerp(cmd, 1 - Math.exp(-dt / tau));
    lag(this.gimbal, 0.11);
    lag(this.surf, 0.16);
    lag(this.jets, 0.05);
  }

  private attitudeError(target: Quaternion, out: Vector3) {
    q1.copy(this.q).invert().multiply(target);
    if (q1.w < 0) q1.set(-q1.x, -q1.y, -q1.z, -q1.w);
    const s = Math.hypot(q1.x, q1.y, q1.z);
    const k = s < 1e-9 ? 2 : (2 * Math.atan2(s, q1.w)) / s;
    return out.set(q1.x * k, q1.y * k, q1.z * k);
  }

  // --- dynamics --------------------------------------------------------------------------------

  private refresh() {
    upAt(this.pos, this.up);
    this.alt = altitude(this.pos);
    atmosphere(this.alt, this.air);
    this.wind.at(this.alt, this.t, this.windV);
    this.va.copy(this.vel).sub(this.windV);
    this.speed = this.vel.length();
    this.vs = this.vel.dot(this.up);
    this.hs = Math.sqrt(Math.max(0, this.speed * this.speed - this.vs * this.vs));
    const V = this.va.length();
    this.mach = V / this.air.a;
    this.dynP = 0.5 * this.air.rho * V * V;
    this.heat = clamp((Math.sqrt(this.air.rho) * V * V * V) / 1.55e9, 0, 1.5);
  }

  private stepEngines(dt: number): number {
    const s = this.spec;
    const power = powerOf(this.input.throttle, s.minThrottle);
    // burns as usual, so that it handles and stages as usual, but only down to a reserve
    if (this.cheats.fuel) this.prop = Math.max(this.prop, this.stacked ? 100e3 : this.ascending ? 60e3 : this.propStart * 0.3);
    if (this.prop <= 0 && this.ignited) { this.prop = 0; this.cut(); this.say('Propellant depleted'); }
    let sum = 0, vac = 0, i = 0;
    for (const e of this.engines) {
      let goal = 0;
      if (e.on) { if (e.delay > 0) e.delay -= dt; else goal = power; }
      const tau = goal > e.level ? (e.level < 0.3 ? 0.42 : 0.22) : e.on ? 0.22 : 0.13;
      e.level += (goal - e.level) * (1 - Math.exp(-dt / tau));
      if (goal === 0 && e.level < 0.01) e.level = 0;
      if (s.engines[i++].vac) vac += e.level; else sum += e.level;
    }
    if (vac > 0) { this.prop = Math.max(0, this.prop - (sum + vac * VAC_FLOW) * s.mdot * dt); return sum * this.engineThrust() + vac * s.thrustVac * VAC_THRUST; }
    this.prop = Math.max(0, this.prop - sum * s.mdot * dt);
    return sum * this.engineThrust();
  }

  step(dt = DT) {
    this.t += dt; this.met += dt;
    if (this.outcome === 'crashed' || this.outcome === 'splashdown') { this.stepOther(dt); this.updateTower(dt); return; }
    this.refresh();
    if (this.outcome === 'caught') {
      // held fast: the arms lock on, so no wind can work it loose
      this.vel.set(0, 0, 0); this.w.set(0, 0, 0); this.thrust = this.stepEngines(dt); this.gLoad = 1; this.gimbal.set(0, 0, 0); this.surf.set(0, 0, 0); this.jets.set(0, 0, 0);
      this.stepOther(dt); this.updateTower(dt); return;
    }
    if (this.stacked) { this.balance = stackBalance(this.prop); if (this.held) { this.stepPad(dt); return; } }
    else if (!this.separated) { this.stepStack(dt); return; }

    this.control(dt);
    const s = this.spec, m = this.mass;
    const T = this.stepEngines(dt);
    this.thrust = T;
    const F = new Vector3(), M = new Vector3();
    const { aG, aS, aR, I } = this;

    // engines: thrust along the axis plus the side force that makes the gimbal torque
    const h = this.com;
    const tx = this.gimbal.x * aG.x, tz = this.gimbal.z * aG.z;
    F.set(tz / h, T, -tx / h);
    M.set(tx, this.gimbal.y * aG.y, tz);

    // RCS and control surfaces
    M.x += this.jets.x * aR.x; M.y += this.jets.y * aR.y; M.z += this.jets.z * aR.z;
    M.x += this.surf.x * aS.x; M.y += this.surf.y * aS.y; M.z += this.surf.z * aS.z;

    // aerodynamics in body axes
    const vb = v1.copy(this.va).applyQuaternion(q1.copy(this.q).invert());
    const V = Math.max(vb.length(), 0.01), rho = this.air.rho, qd = this.dynP;
    const lat = Math.hypot(vb.x, vb.z);
    if (this.stacked) {
      const sa = lat / V, ca = Math.abs(vb.y) / V;
      F.y -= Math.sign(vb.y) * qd * stackCdA(this.mach) * ca * ca;
      if (lat > 0.01) {
        const N = qd * (s.radius * s.radius * Math.PI * 2.4 * sa * ca + 640 * sa * sa), nx = (-vb.x / lat) * N, nz = (-vb.z / lat) * N, arm = 80 - h;
        F.x += nx; F.z += nz; M.x += arm * nz; M.z -= arm * nx; // the air pushes on the ship's end, so the engines must hold it straight
      }
      const damp = 0.5 * rho * V * 9e5; M.x -= damp * this.w.x; M.z -= damp * this.w.z; M.y -= 0.5 * rho * V * 1.2e4 * this.w.y;
    } else if (s.kind === 'booster') {
      const sa = lat / V, ca = Math.abs(vb.y) / V;
      const first = vb.y < 0 ? boosterCdA(this.mach) : 60;
      // supersonic retropropulsion shields the base, so drag drops as thrust rises
      const shield = 1 - 0.55 * smoothstep(0.5, 4, T / Math.max(qd * 64, 1));
      F.y -= Math.sign(vb.y) * qd * first * ca * ca * (vb.y < 0 ? shield : 1);
      if (lat > 0.01) {
        const N = qd * (s.radius * s.radius * Math.PI * 2.6 * sa * ca + 900 * sa * sa);
        const nx = (-vb.x / lat) * N, nz = (-vb.z / lat) * N;
        F.x += nx; F.z += nz;
        const arm = 8; // centre of pressure sits above the CoM
        M.x += arm * nz; M.z -= arm * nx;
        const fa = 62 - h;
        F.x -= (this.surf.z * aS.z) / fa; F.z += (this.surf.x * aS.x) / fa;
      }
      const damp = 0.5 * rho * V * 3.1e5;
      M.x -= damp * this.w.x; M.z -= damp * this.w.z; M.y -= 0.5 * rho * V * 6e3 * this.w.y;
    } else {
      const A = shipCdA(this.mach);
      const fold = 1 - 0.0; // flap area is inside the drag curve
      F.z -= 0.5 * rho * lat * vb.z * A * fold;
      F.x -= 0.5 * rho * lat * vb.x * 400;
      F.y -= 0.5 * rho * Math.abs(vb.y) * vb.y * (vb.y > 0 ? 28 : 74);
      M.x += qd * 90 * (vb.y / V) * Math.sign(vb.z); // mild pitch instability the flaps must trim out
      const damp = 0.5 * rho * V * 1.6e5;
      M.x -= damp * this.w.x; M.z -= damp * this.w.z; M.y -= 0.5 * rho * V * 9e3 * this.w.y;
    }
    F.applyQuaternion(this.q);
    this.contact(dt, F, M);
    this.gLoad = F.length() / m / 9.80665;

    // integrate
    fieldAccel(this.pos, this.vel, this.acc).addScaledVector(F, 1 / m);
    if (this.alt > LOCAL_ALT) {
      // in space small errors have hours to add up, so step from the middle of the interval
      const pm = v2.copy(this.pos).addScaledVector(this.vel, dt / 2), vm = v3.copy(this.vel).addScaledVector(this.acc, dt / 2);
      fieldAccel(pm, vm, this.acc).addScaledVector(F, 1 / m);
      this.pos.addScaledVector(vm, dt); this.vel.addScaledVector(this.acc, dt);
    } else {
      this.vel.addScaledVector(this.acc, dt);
      this.pos.addScaledVector(this.vel, dt);
    }
    const w = this.w;
    w.x += ((M.x - (I.z - I.y) * w.y * w.z) / I.x) * dt;
    w.y += ((M.y - (I.x - I.z) * w.z * w.x) / I.y) * dt;
    w.z += ((M.z - (I.y - I.x) * w.x * w.y) / I.z) * dt;
    const wl = w.length();
    if (wl > 1e-9) this.q.multiply(q1.setFromAxisAngle(v1.copy(w).divideScalar(wl), wl * dt)).normalize();

    this.payload?.step(dt);
    if (this.orbitAt >= 0 && T > 0) this.brake(dt, T / m);
    if (this.stacked) this.followStack(); else this.stepOther(dt);
    this.updateTower(dt);
    this.updateGuidance();
    this.limits(dt);
    this.collide();
    this.callouts();
  }

  /** The ship rides on the booster's nose. */
  private followStack() {
    const o = this.other;
    o.pos.copy(this.pointAt(BOOSTER.length)); o.vel.copy(this.vel); o.q.copy(this.q); o.speed = this.speed; o.alt = this.alt;
  }

  /** On the mount: the count runs, waits for the engines, and lets go once they can lift the weight. */
  private stepPad(dt: number) {
    const T = this.stepEngines(dt); this.thrust = T; this.gLoad = 1;
    if (this.met > -STACK.light && !this.ignited) { this.met = -STACK.light; this.once('wait', () => this.say('Holding at T minus 3. Ready for ignition')); }
    else if (this.met > -10) this.once('ten', () => this.say('Ten seconds'));
    if (this.met >= 0) {
      if (T > this.mass * 9.80665 * 1.05) { this.held = false; this.met = 0; this.events.push({ type: 'liftoff' }); this.say('Liftoff'); }
      else { this.met = 0; this.once('weak', () => this.say('Clamps holding. Full throttle to lift off')); }
    }
    this.balance = stackBalance(this.prop); this.pos.set(STACK.padX, STACK.padY + this.com, 0); this.vel.set(0, 0, 0); this.w.set(0, 0, 0);
    this.refresh(); this.followStack(); this.updateTower(dt); this.updateGuidance();
  }

  /** Hot staging: both stages burning, still latched together. */
  private stepStack(dt: number) {
    const T = this.stepEngines(dt);
    this.thrust = T;
    const clock = this.stageClock, shipT = 14.5e6 * smoothstep(0.7, 2.2, clock);
    const axis = v1.copy(Y).applyQuaternion(this.q);
    const a = (T + shipT) / (this.mass + this.other.mass);
    fieldAccel(this.pos, this.vel, this.acc).addScaledVector(axis, a);
    this.gLoad = a / 9.80665;
    this.vel.addScaledVector(this.acc, dt);
    this.pos.addScaledVector(this.vel, dt);
    this.other.pos.copy(this.pointAt(this.spec.length));
    this.other.vel.copy(this.vel);
    this.other.speed = this.speed; this.other.alt = this.alt;
    this.once('hs', () => this.say('Hot staging: ship engines igniting'));
    if (clock >= HOT_STAGE) {
      this.separated = true;
      this.vel.addScaledVector(axis, -2.2); // exhaust pushes the booster back
      this.other.vel.addScaledVector(axis, 1.2);
      this.events.push({ type: 'separation' });
      this.say('Stage separation. Booster is yours');
      this.xRef.copy(X).applyQuaternion(this.q);
    }
    this.updateGuidance();
  }

  // --- orbit -----------------------------------------------------------------------------------

  /** The ship that has just left the booster, ready to be flown on. */
  shipAway(): Sim {
    const o = this.other, prop = Math.max(0, o.mass - SHIP_ASCENT.dryMass), pos = o.pos.clone().add(v1.set(0, ascentCom(prop), 0).applyQuaternion(o.q));
    const s = new Sim({ scenario: 'ship', wind: this.wind.level, seed: this.opts.seed, fuel: this.fuel, from: { ascent: true, met: this.met, pos, vel: o.vel, q: o.q, prop, propStart: STACK.shipProp } });
    s.ignited = true; s.engines.forEach((e) => { e.on = true; e.level = 0.95; }); s.mate = this; this.partner = s; return s;
  }

  /** The path it would follow with the engines off, seen from space. */
  orbit(): Orbit { return orbit(toInertial(this.pos, this.vel, this.met)); }
  /** Going round, not coming down: there is no landing point to predict. */
  get orbiting() { return this.alt > 100e3 && this.orbit().peri > 90e3; }

  /** Seconds it can jump ahead without missing anything: none under power, turning or in the air. */
  coastLimit(): number {
    if (this.payload && (this.payload.busy || this.payload.wanted)) return 0;
    if (this.finished || !this.separated || this.ignited || this.lit > 0 || this.alt < ORBIT_ALT) return 0;
    return timeToDescend(toInertial(this.pos, this.vel, this.met), ORBIT_ALT);
  }
  /** Jump ahead along the orbit by up to dt seconds, exactly, however long. Returns how far it went. */
  coast(dt: number): number {
    const T = Math.min(dt, this.coastLimit()); if (!(T > 0)) return 0;
    this.payload?.coast(this.met, T);
    const s = toInertial(this.pos, this.vel, this.met, orb);
    this.idle(T);
    fromInertial(coast(s, T, s), this.met, this.pos, this.vel);
    // it stops turning, and keeps pointing at the same stars unless told to follow something
    const g = spin(-T); this.q.premultiply(q1.setFromAxisAngle(g.axis, g.angle)); this.xRef.applyAxisAngle(g.axis, g.angle); this.lift.applyAxisAngle(g.axis, g.angle);
    this.w.set(0, 0, 0); this.gimbal.set(0, 0, 0); this.surf.set(0, 0, 0); this.jets.set(0, 0, 0);
    this.refresh();
    if (this.sas && (this.mode === 'pro' || this.mode === 'retro' || this.mode === 'up')) {
      const n = new Vector3(); if (this.mode === 'up') n.copy(this.up); else { this.travel(n); if (this.mode === 'retro') n.negate(); }
      this.q.premultiply(q1.setFromUnitVectors(v1.copy(Y).applyQuaternion(this.q), n)).normalize(); this.xRef.copy(X).applyQuaternion(this.q);
    }
    this.target.copy(this.q); this.latched = true;
    this.thrust = 0; this.gLoad = 0; this.predAt = 0;
    return T;
  }
  /** Speed the engines are taking off along the orbit. */
  private brake(dt: number, a: number) { const off = -v1.copy(Y).applyQuaternion(this.q).dot(this.travel(v2)) * a * dt; this.slowed += off; this.toSlow -= off; }
  /** In orbit: keep the next way home up to date, and while slowing down, how much is left to do. */
  private wayHome() {
    const o = this.orbit(), up = o.peri > 100e3, burning = this.lit > 0;
    if (up && !burning) {
      // a new orbit, or a chance gone by
      const key = `${Math.round(o.peri / 300)} ${Math.round(o.apo / 300)}`;
      // (with none to be had the search is long, and covers two days: looking again soon finds nothing new)
      if (key !== this.wayFor || this.met > (this.way ? this.way.met + 90 : this.looked + 20e3)) {
        this.looked = this.met;
        this.kept = { peri: o.peri, apo: o.apo }; this.wayFor = key; this.way = plan(this.pos, this.vel, this.met, this.mass, this.met + 60); this.slowed = 0; this.drop = null; this.predAt = this.t + 1;
      }
      this.toSlow = this.way ? this.way.dv : 0;
    } else if (burning) {
      if (!this.way) this.wayFor = ''; // a new orbit is being made
      // where it would come down after losing a little more: walk that little until it is the tower
      const n = this.travel(v1).clone(), vel = this.vel.clone().addScaledVector(n, -Math.max(this.toSlow, 0)), f = this.slowed > 0 ? fall(this.pos, vel, this.mass) : null;
      if (f) { this.drop = f; this.toSlow = clamp(this.toSlow + clamp(f.along / 58e3, -12, 12), 0, 400); }
    } else {
      this.way = null; this.toSlow = 0; this.wayFor = ''; if (!this.drop || this.predAt >= 0) this.drop = fall(this.pos, this.vel, this.mass); this.predAt = this.t + 1;
      if (this.alt < HOME.entry && this.vs < 0) this.once('entry', () => this.events.push({ type: 'entry' }));
    }
    this.travel(this.node).multiplyScalar(-this.toSlow);
  }
  /** The same ship set up for the way down, taking over as it nears the air. */
  comeHome(): Sim {
    const base = this.pointAt(0, new Vector3()), load = this.mass - SHIP.dryMass - this.prop, com = ((SHIP.dryMass + load) * SHIP.dryCom + this.prop * SHIP.propCom) / this.mass;
    const pos = base.add(v1.set(0, com, 0).applyQuaternion(this.q));
    const s = new Sim({ scenario: 'ship', wind: this.wind.level, seed: this.opts.seed, fuel: this.fuel, from: { home: load, met: this.met, pos, vel: this.vel, q: this.q, w: this.w, prop: this.prop } });
    s.input.throttle = 0; s.rcs = true; s.say('Falling towards the air. Belly first'); return s;
  }
  /** Let the clock run and nothing else. */
  idle(dt: number) { this.t += dt; this.met += dt; }

  private stepOther(dt: number) {
    if (this.spec.kind !== 'booster' || this.opts.from) return;
    const o = this.other;
    if (this.partner) { const p = this.partner; o.pos.copy(p.pointAt(0, v1)); o.vel.copy(p.vel); o.q.copy(p.q); o.mass = p.mass; o.prop = p.prop / p.propStart; o.speed = p.speed; o.alt = p.alt; return; }
    upAt(o.pos, v2);
    const vs = o.vel.dot(v2);
    const horiz = v3.copy(o.vel).addScaledVector(v2, -vs).normalize();
    const alt = altitude(o.pos);
    // simple ascent guidance: hold a climb that levels off at about 150 km
    const want = clamp((150e3 - alt) / 90, -50, 520);
    const pitch = clamp(0.12 + (want - vs) * 0.0035, -0.05, 0.62);
    const dir = v4.copy(horiz).multiplyScalar(Math.cos(pitch)).addScaledVector(v2, Math.sin(pitch));
    const cur = v1.copy(Y).applyQuaternion(o.q);
    q1.setFromUnitVectors(cur, dir);
    q2.identity().slerp(q1, clamp(dt * 0.25, 0, 1));
    o.q.premultiply(q2).normalize();
    const a = 14.5e6 / o.mass;
    fieldAccel(o.pos, o.vel, v3).addScaledVector(v1.copy(Y).applyQuaternion(o.q), a);
    o.vel.addScaledVector(v3, dt);
    o.pos.addScaledVector(o.vel, dt);
    o.mass = Math.max(260e3, o.mass - 4150 * dt);
    o.prop = clamp((o.mass - 260e3) / 1.5e6, 0, 1);
    o.speed = o.vel.length(); o.alt = altitude(o.pos);
  }

  // --- tower -----------------------------------------------------------------------------------

  private updateTower(dt: number) {
    if (!this.drivesTower) return;
    const s = this.spec;
    const c = this.pointAt(s.catchY, v2);
    const dy = c.y - this.tower.railY;
    const holding = this.pinLoad[0] > 0 || this.pinLoad[1] > 0 || this.outcome === 'caught';
    const inside = !this.isGone && c.x > 10.5 && c.x < 32 && Math.abs(c.z) < 6 && dy < 14 + Math.max(0, -this.vs) * 2.6 + (this.tower.state === 'open' ? 0 : 10) && dy > -1.2 && this.vs < 3;
    const close = holding || inside;
    const was = this.tower.state;
    this.tower.update(dt, close, clamp(c.x, 12, 32), c.z, s.radius);
    if (was === 'open' && this.tower.state !== 'open') {
      this.events.push({ type: 'arms', closing: true });
      this.say('Chopsticks closing');
    } else if (was !== 'open' && this.tower.state === 'open') this.events.push({ type: 'arms', closing: false });
  }
  private get isGone() { return this.outcome === 'crashed' || this.outcome === 'splashdown'; }

  /** Arm bumpers against the hull, and catch pins on the rails. Adds force (world) and torque (body). */
  private contact(dt: number, F: Vector3, M: Vector3) {
    this.pinLoad[0] = this.pinLoad[1] = 0;
    const railY = this.tower.railY, s = this.spec;
    if (Math.abs(this.pos.x) > 200 || Math.abs(this.pos.z) > 200 || this.pos.y > 400) return;
    const add = (f: Vector3, at: Vector3) => {
      F.add(f);
      const r = v3.copy(at).sub(this.pos);
      M.add(r.cross(f).applyQuaternion(q2.copy(this.q).invert()));
    };
    const W = this.mass * 9.80665;
    const axis = new Vector3().copy(Y).applyQuaternion(this.q);
    const wWorld = new Vector3().copy(this.w).applyQuaternion(this.q);

    // bumpers: the point of the hull axis level with the arms
    const base = this.pointAt(0, new Vector3());
    const along = (railY - base.y) / Math.max(axis.y, 0.2);
    if (along > 0 && along < this.length) {
      const c = new Vector3().copy(base).addScaledVector(axis, along);
      if (c.x > TOWER.hingeX - 1 && c.x < TOWER.hingeX + TOWER.armLength + 1) {
        const vc = new Vector3().copy(c).sub(this.pos);
        vc.crossVectors(wWorld, vc).add(this.vel);
        for (const side of [0, 1] as const) {
          const sg = side === 0 ? -1 : 1;
          const gap = this.tower.inner(side, c.x) - (sg * c.z + s.radius);
          if (gap < 0) {
            const into = sg * vc.z;
            if (gap < -1.6 || into > 4.5) { if (this.crash('Hit the tower arms')) return; continue; }
            add(new Vector3(0, 0, -sg * clamp(-gap * 1.1e6 + into * 4e5, 0, 3e6)), c);
          }
        }
      }
    }

    // pins on rails
    const k = W / 2 / 0.22, cd = 2 * Math.sqrt((k * this.mass) / 2) * 0.55;
    for (const side of [0, 1] as const) {
      const p = this.pin(side, new Vector3());
      const sink = railY - p.y;
      if (sink < -0.4) { this.pinMissed[side] = false; continue; }
      if (sink < 0 || this.pinMissed[side]) continue;
      const over = Math.abs(p.z) - this.tower.inner(side, p.x);
      const onRail = p.x > 9 && p.x < TOWER.hingeX + TOWER.armLength - 0.5 && over > 0.1 && over < 2.6;
      if (!onRail || sink > 2.2) {
        // an arm still swinging in can slip under a pin that is barely below the rail
        if (sink > 0.9) this.pinMissed[side] = true;
        continue;
      }
      const r = new Vector3().copy(p).sub(this.pos);
      const vp = new Vector3().crossVectors(wWorld, r).add(this.vel);
      if (this.touchV < 0) {
        this.touchV = Math.max(0, -vp.y);
        const c = this.pointAt(s.catchY, new Vector3());
        this.touch = { x: c.x - TOWER.catchX, z: c.z, tilt: this.tilt, roll: this.rollError };
        this.events.push({ type: 'contact', v: this.touchV });
        if (this.touchV > 6.5 && this.crash('Came down too hard and broke the arms')) return;
      }
      const N = clamp(sink * k - vp.y * cd, 0, W * 4);
      this.pinLoad[side] = N;
      const f = new Vector3(-vp.x, 0, -vp.z).multiplyScalar(this.mass * 0.9);
      const fl = f.length(), fm = N * 0.7;
      if (fl > fm) f.multiplyScalar(fm / fl);
      f.y = N;
      add(f, p);
      // rail friction and bumpers resist rolling and swinging on the pins
      M.x -= this.w.x * this.I.x * 0.35; M.y -= this.w.y * this.I.y * 1.2; M.z -= this.w.z * this.I.z * 0.6;
    }
    const level = [0, 1].every((i) => Math.abs(this.pin(i as 0 | 1, v2).y - railY) < 0.7);
    if ((this.pinLoad[0] > 0 || this.pinLoad[1] > 0) && level) {
      this.bothT += dt;
      if (this.bothT > 0.2 && this.ignited) { this.cut(); this.say('Contact. Engines off'); }
      if (this.vel.length() < 0.35 && this.w.length() < 0.03 && this.lit === 0 && this.pinLoad[0] > 0 && this.pinLoad[1] > 0) this.settleT += dt; else this.settleT = 0;
      if (this.settleT > 1.2 && this.outcome === 'flying') {
        this.outcome = 'caught'; this.endT = this.t;
        this.report = scoreCatch({ ...this.touch, v: this.touchV, propLeft: this.prop / this.propStart, fuel: this.fuel, wind: this.wind.level, kind: s.kind });
        this.events.push({ type: 'caught' });
        this.say(s.kind === 'booster' ? 'Super Heavy caught' : 'Starship caught');
      }
    } else this.bothT = 0;
  }

  // --- guidance information for the HUD --------------------------------------------------------

  private updateGuidance() {
    if (this.finished) return;
    if (this.t < this.predAt) return;
    this.predAt = this.t + (this.alt < 3000 ? 0.1 : 0.2);
    if (this.held) { this.pred = null; this.node.set(0, 1, 0); return; }
    if (this.ascending) {
      this.pred = null; if (this.orbitAt >= 0) { this.wayHome(); return; }
      insertion(this, this.node).dir.multiplyScalar(100);
      if (this.orbitAt < 0 && !this.ignited && this.lit === 0 && this.alt > 100e3 && this.orbit().peri > TARGET.floor) { this.orbitAt = this.met; this.spec = SHIP_ORBIT; this.group = 1; this.events.push({ type: 'orbit' }); this.say('Starship is in orbit'); this.wayHome(); }
      return;
    }
    if (this.orbiting && !this.home) { this.pred = null; this.node.set(0, 0, 0); return; }
    const pr = this.pred = predict(this);
    if (this.stacked) climbDir(this.pos, this.vel, this.va, this.alt, this.dynP, this.node).multiplyScalar(100);
    else if (this.spec.kind === 'booster' && this.alt > 20000) {
      // horizontal velocity change that moves the impact point onto the aim point
      const g = groundXZ(this.pos);
      const T = Math.max(20, pr.tImpact * 0.93);
      const ex = pr.aimX - pr.x, ez = pr.aimZ - pr.z;
      void g;
      this.node.set(ex / T, 0, ez / T);
      this.node.addScaledVector(this.up, -this.node.dot(this.up));
      const mag = this.node.length();
      this.node.addScaledVector(this.up, mag * 0.05);
    } else this.node.set(0, 0, 0);
    const d = Math.hypot(this.pos.x - TOWER.catchX, this.pos.z, this.pointAt(this.spec.catchY, v1).y - TOWER.railY);
    this.closest = Math.min(this.closest, d);
  }

  // --- failure modes ---------------------------------------------------------------------------

  private limits(dt: number) {
    if (this.finished) return;
    if (this.cheats.heat) { this.loadTime = this.heatDamage = 0; return; }
    const vb = v1.copy(this.va).applyQuaternion(q1.copy(this.q).invert());
    const V = Math.max(vb.length(), 1);
    if (this.stacked) {
      const load = this.dynP * Math.asin(clamp(Math.hypot(vb.x, vb.z) / V, 0, 1)), over = load > STACK.maxLoad || this.dynP > STACK.maxQ;
      this.loadTime = clamp(this.loadTime + (over ? dt : -dt), 0, 2);
      if (this.loadTime > 1) this.crash(this.dynP > STACK.maxQ ? 'Broke up: too fast in thick air' : 'Broke up: too far off the wind in thick air');
    } else if (this.spec.kind === 'booster') {
      const load = (this.dynP * Math.hypot(vb.x, vb.z)) / V;
      this.loadTime = clamp(this.loadTime + (load > 62e3 ? dt : -dt), 0, 2);
      if (this.loadTime > 0.7) this.crash('Broke up: too far off-axis at high speed');
    } else {
      if (this.heat > 0.16) {
        const exposed = clamp((0.6 - vb.z / V) / 0.6, 0, 1); // heat shield turned away from the flow
        this.heatDamage += exposed * this.heat * dt * 0.42;
      }
      const load = (this.dynP * Math.hypot(vb.x, vb.z)) / V;
      this.loadTime = clamp(this.loadTime + (load > 24e3 ? dt : -dt), 0, 2);
      if (this.heatDamage > 1) this.crash('Burned through: heat shield was not facing the airflow');
      else if (this.loadTime > 0.8) this.crash('Broke up from aerodynamic load');
    }
  }

  /** Lose the vehicle. Returns false when a cheat saved it; force overrides that. */
  crash(reason: string, force = false): boolean {
    if (this.isGone) return true;
    if (this.cheats.crash && !force) return false;
    const g = groundXZ(this.pos);
    const water = g.x > SHORELINE_X && this.alt < 100;
    this.outcome = 'crashed'; this.endT = this.t; this.crashReason = reason;
    for (const e of this.engines) { e.on = false; e.level = 0; }
    this.ignited = false; this.thrust = 0;
    this.events.push({ type: 'crash', reason, water, pos: this.pos.clone(), vel: this.vel.clone() }); return true;
  }

  private collide() {
    if (this.isGone || this.alt > 400) return;
    const s = this.spec, p = new Vector3();
    const g = groundXZ(this.pos);
    let low = Infinity;
    for (let i = 0; i <= 14; i++) {
      this.pointAt((this.length * i) / 14, p);
      low = Math.min(low, altitude(p) - (i === 0 || i === 14 ? Math.sin(this.tilt) * s.radius : 0));
      for (const b of [{ x: 0, z: 0, half: TOWER.half, height: TOWER.height }, PAD1]) {
        const dx = Math.max(Math.abs(p.x - b.x) - b.half, 0), dz = Math.max(Math.abs(p.z - b.z) - b.half, 0);
        if (p.y < b.height && Math.hypot(dx, dz) < s.radius - 0.3) {
          if (this.crash(b === PAD1 ? 'Hit the Pad 1 tower' : 'Hit the tower')) return;
        }
      }
    }
    if (this.outcome === 'caught') return;
    if (low <= 0 && this.cheats.crash) {
      // stand on whatever is there: out of it, no longer sinking, and soon at rest
      this.pos.addScaledVector(this.up, -low); if (this.vs < 0) this.vel.addScaledVector(this.up, -this.vs);
      this.vel.multiplyScalar(0.97); this.w.multiplyScalar(0.97); return;
    }
    if (low <= 0) {
      const soft = -this.vs < 9 && this.hs < 9;
      if (g.x > SHORELINE_X) {
        if (soft) {
          this.outcome = 'splashdown'; this.endT = this.t; this.crashReason = 'Soft splashdown in the Gulf';
          for (const e of this.engines) { e.on = false; e.level = 0; }
          this.ignited = false;
          this.events.push({ type: 'splash', pos: this.pos.clone() });
        } else this.crash('Hit the water');
      } else this.crash(soft ? 'Touched the ground: these vehicles have no legs' : 'Hit the ground');
    }
  }

  // --- callouts --------------------------------------------------------------------------------

  private say(text: string) { this.events.push({ type: 'callout', text }); }
  private once(k: string, f: () => void) { if (!this.flags.has(k)) { this.flags.add(k); f(); } }

  private callouts() {
    if (this.finished) return;
    if (this.ascending) { if (this.orbitAt >= 0) return; if (this.alt > 100e3) this.once('space', () => this.say('Past 100 km. In space')); if (this.speed > 5000) this.once('fast', () => this.say('5 kilometres a second')); return; }
    const b = this.spec.kind === 'booster';
    if (this.stacked) {
      if (this.pointAt(0, v1).y > TOWER.height) this.once('clear', () => this.say('Tower clear'));
      if (this.mach > 1) this.once('sonic', () => this.say('Supersonic'));
      this.qPeak = Math.max(this.qPeak, this.dynP);
      if (this.qPeak > 15e3 && this.dynP < this.qPeak * 0.94 && this.mach > 1.1) this.once('maxq', () => this.say('Through max Q'));
      if (this.prop <= FUEL[this.fuel].booster + 250e3) this.once('standby', () => this.say('Stand by for hot staging'));
      return;
    }
    if (b) {
      if (this.vs < 0) this.once('apo', () => this.say(`Apogee, ${(this.alt / 1000).toFixed(0)} km`));
      if (this.vs < 0 && this.alt < 40e3) this.once('fins', () => this.say('Grid fins have authority'));
    } else {
      if (this.heat > 0.3) this.hot = true;
      if (this.heat < 0.12 && this.hot) this.once('heat', () => this.say('Through peak heating'));
      if (this.alt < 12e3) this.once('belly', () => this.say('Bellyflop. Stay broadside, line up the impact point'));
    }
    if (this.vs < 0 && this.mach < 1 && this.alt < 40e3) this.once('sub', () => this.say(b ? 'Transonic' : 'Subsonic'));
    const p = this.pred;
    if (p && this.vs < 0 && this.alt < 15e3 && !this.ignited) {
      if (p.burnIn < 10) this.once('stby', () => this.say(b ? 'Stand by for landing burn' : 'Stand by for flip and landing burn'));
    }
  }
}

export { X as BODY_X, Y as BODY_Y, Z as BODY_Z };
