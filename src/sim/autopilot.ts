import { Vector3 } from 'three';
import { clamp, DEG, groundXZ, lerp, smoothstep } from './world.ts';
import { insertion } from './insertion.ts';
import { burnTime, HOME } from './deorbit.ts';
import { climbThrottle, reserve, STACK } from './ascent.ts';
import { TOWER } from './tower.ts';
import type { Sim } from './sim.ts';

/** How much further out the ship starts its flip in a strong wind, m. */
const EXTRA = 55;
/** Vertical speed to hold at height d above the waiting point: brake hard, arrive slowly. */
export function approachSpeed(s: Sim, d: number): number {
  const ship = s.spec.kind === 'ship', g = 9.8, m = s.mass, T = s.spec.thrustSL;
  const many = (0.78 * (ship ? 3 : 13) * T) / m - g, few = Math.max((0.8 * (ship ? 2 : 3) * T) / m - g, 2);
  const slow = Math.sqrt(2 * few * (ship ? 0.36 : 0.5) * Math.max(d, 0) + 1.2);
  const fast = d > 90 ? Math.sqrt(slow * slow + 2 * many * 0.8 * (d - 90)) : slow;
  return d < 0 ? clamp(-d * 0.5, 0, 4) : -Math.min(fast, 30 + d);
}
/** Vertical speed for the last few metres onto the rails, pins h above them. */
export const settleSpeed = (h: number) => -clamp(1.2 + (h - 1) * 0.2, 1.2, 4.5);
/** Height above the rails to wait at until centred. */
export const waitHeight = (s: Sim) => 14 + s.wind.speed * 0.9;

/** Thrust that brings the vertical speed to the target, N. */
export function thrustFor(s: Sim, target: number): number {
  return (s.mass * (9.8 + clamp((target - s.vs) * 1.6, -7, 80))) / Math.max(Math.cos(s.tilt), 0.6);
}
/** Leaning only steers while the engines push: the ship keeps some thrust on until its drift is gone. */
export const driftHold = (s: Sim) => s.spec.kind === 'ship' && Math.hypot(s.vel.x, s.vel.z) > 7 && s.vs < -12;
/** Engine group that suits a wanted thrust, starting from the one selected. */
export function groupFor(s: Sim, need: number): number {
  const T = s.spec.thrustSL, n = need / T;
  if (s.spec.kind === 'booster') {
    const g = Math.min(s.group, 2);
    if (g === 2 && n < 3 * 0.8 && -s.vs < 75) return 1;
    if (g === 1 && n > 3 * 1.05 && s.vs < -45) return 2;
    return g;
  }
  if (s.group === 3 && n < 1.75) return 2;
  if (s.group === 2 && n < 0.82) return 1;
  if (s.group === 1 && n > 1.12) return 2;
  if (s.group === 2 && n > 2.2) return 3;
  return s.group;
}

/**
 * Flies a scenario using only what a player has: stick, throttle, engine groups and SAS modes.
 * It can start from any point in a flight, so the player can hand over and take back at will.
 */
export class Autopilot {
  phase = '';
  private committed = false;
  private lined = false;
  private ix = 0; private iz = 0;
  private lastT = 0;
  private latched = 0;

  constructor(private readonly s: Sim) { if (s.separated) this.engage(); }

  /** Work out from the state of the vehicle which part of the flight this is, and pick it up there. */
  private engage() {
    const s = this.s, p = s.pred;
    s.rcs = true; if (s.ascending) return;
    if (!p || s.finished) return;
    const slow = s.speed < 70 && s.alt < 1200;
    if (s.spec.kind === 'booster') {
      if (s.alt > 45e3 || s.vs > 5) {
        if (s.node.length() > 12 && s.alt > 30e3) return; // starts with the flip
        s.cut(); s.setMode('up'); this.go('coast');
      } else if (slow || (s.ignited && p.burnIn < 3)) this.go('landing');
      else { s.cut(); s.setMode('retro'); this.go('glide'); }
      return;
    }
    if (s.tilt < 40 * DEG && (slow || (s.ignited && p.burnIn < 4))) this.go('landing');
    else if (s.alt < 5000 && (slow || p.burnIn < 0.5 || (s.ignited && p.burnIn < 3))) this.startFlip();
    else { s.cut(); s.setMode('belly'); this.go('entry'); }
  }

  private startFlip() {
    // low throttle through the flip: thrust while horizontal only throws the ship sideways
    const s = this.s, I = s.input;
    s.setGroup(3); I.throttle = 0.1; s.ignite(); s.setMode('up');
    I.pitch = I.yaw = I.roll = 0;
    this.go('flip');
  }

  /** What it is doing, for the display. */
  get status(): string {
    const w: Record<string, string> = {
      insertion: 'climbing to orbit', orbit: 'holding in orbit', deploy: 'sending out the satellites', wait: 'waiting for the way home', deorbit: 'slowing down to come home', descent: 'falling towards the air', count: 'counting down', ascent: 'climbing', maxq: 'easing through max Q',
      flip: this.s.spec.kind === 'ship' ? 'flipping upright' : 'turning to burn back', boostback: 'boostback burn', coast: 'coasting', glide: 'steering the fall',
      entry: this.s.mach > 1.05 ? 'managing range' : 'bellyflop', landing: this.committed ? 'settling onto the arms' : 'landing burn',
    };
    return w[this.phase] ?? 'standing by';
  }

  private go(phase: string) { this.phase = phase; this.latched = this.s.t; }

  /** Ask for a lean towards world direction (x east, z south), as a fraction of full stick. */
  private lean(x: number, z: number) {
    const I = this.s.input, sn = Math.sin(I.viewAz), cs = Math.cos(I.viewAz);
    const n = Math.max(1, Math.hypot(x, z));
    x /= n; z /= n;
    I.pitch = sn * x - cs * z;
    I.yaw = cs * x + sn * z;
  }

  update() {
    const s = this.s, I = s.input;
    if (s.finished) { I.pitch = I.yaw = I.roll = 0; return; }
    if (s.spec.kind === 'booster') this.booster(); else this.ship();
  }

  /** Off the pad, up through the air, and staging with enough left to come home. */
  private launch() {
    const s = this.s, I = s.input; I.pitch = I.yaw = I.roll = 0;
    if (s.mode !== 'node' || !s.sas) s.setMode('node');
    if (s.held && s.met < -STACK.light - 0.2) { this.phase = 'count'; return; }
    this.phase = s.dynP > 24e3 ? 'maxq' : 'ascent';
    if (s.group !== 3) s.setGroup(3);
    I.throttle = climbThrottle(s.dynP); if (!s.ignited) s.ignite();
    if (s.prop <= reserve(s)) s.stage();
  }

  private booster() {
    const s = this.s, I = s.input, p = s.pred!;
    if (s.stacked) { this.launch(); return; }
    if (!s.separated) { this.phase = ''; return; }
    const ex = p.x - p.aimX, ez = p.z - p.aimZ;
    const nose = new Vector3(0, 1, 0).applyQuaternion(s.q);
    switch (this.phase) {
      case '':
        // a long burn is worth flipping on the engines; for a trim the thrusters turn it for free
        if (s.node.length() > 200) { s.setGroup(1); I.throttle = 0.5; s.ignite(); } else s.cut();
        I.pitch = I.yaw = 0; s.setMode('node'); this.go('flip');
        break;
      case 'flip':
        if (nose.dot(s.node) / s.node.length() > Math.cos(25 * DEG)) { s.setGroup(s.node.length() > 60 ? 2 : 1); I.throttle = 0.4; s.ignite(); this.go('boostback'); }
        if (s.vs < 0 && s.alt < 40e3) { s.cut(); s.setMode('retro'); this.go('glide'); }
        break;
      case 'boostback': {
        const dv = s.node.length();
        I.throttle = clamp(dv / 260, 0.05, 0.75);
        if (dv < 60) s.setGroup(1);
        if (dv < 1.2 || (dv < 25 && nose.dot(s.node) < 0) || (s.vs < 0 && s.alt < 40e3)) { s.cut(); s.setMode('up'); this.go('coast'); }
        break;
      }
      case 'coast':
        if (s.vs < 0 && s.alt < 45e3) { s.setMode('retro'); this.go('glide'); }
        break;
      case 'glide': {
        // engines off, the body glides away from its lean, so lean towards the error
        const gain = 1 / clamp(p.tImpact * 9, 60, 900);
        this.lean(ex * gain, ez * gain);
        if (p.burnIn <= 0) {
          s.setGroup(2); I.throttle = 0.8; s.ignite(); this.go('landing');
        }
        break;
      }
      case 'landing':
        if (!s.ignited) s.ignite();
        this.land();
        break;
    }
    if (this.phase !== 'landing') this.trimRoll();
  }

  /** Up to the target height, round to orbital speed, and stop. */
  private toOrbit() {
    const s = this.s, I = s.input; I.pitch = I.yaw = I.roll = 0;
    if (s.orbitAt >= 0) { this.goHome(); return; }
    if (this.phase === 'orbit') { this.phase = 'orbit'; if (s.ignited) s.cut(); if (s.mode !== 'pro') s.setMode('pro'); return; }
    const g = insertion(s); this.phase = 'insertion';
    if (s.mode !== 'node' || !s.sas) s.setMode('node'); if (s.group !== 3) s.setGroup(3);
    I.throttle = g.throttle; if (!s.ignited && !g.done) s.ignite();
    if (g.done) { s.cut(); this.phase = 'orbit'; }
  }

  /** Satellites out, wait for the moment, slow down, and turn belly first for the air. */
  private goHome() {
    const s = this.s, I = s.input, y = s.payload!, hold = (m: 'pro' | 'node' | 'belly') => { if (s.mode !== m || !s.sas) s.setMode(m); };
    if (!y.done || y.busy) { if (s.ignited) s.cut(); hold('pro'); if (s.met > s.orbitAt + 8 && !y.wanted && !y.done && y.door === 0) s.stage(); this.phase = y.busy ? 'deploy' : 'orbit'; return; }
    const w = s.way;
    if (!w) { if (s.ignited) s.cut(); hold('belly'); s.aoa = HOME.aoa; this.phase = 'descent'; return; }
    const T = burnTime(s), wait = w.met - T / 2 - s.met;
    if (s.ignited) { this.phase = 'deorbit'; hold('node'); I.throttle = s.toSlow < 6 ? 0 : HOME.throttle; if (s.toSlow < 0.6) s.cut(); return; }
    this.phase = wait < 80 ? 'deorbit' : 'wait'; hold(wait < 80 ? 'node' : 'pro');
    if (wait <= 0 && wait > -60) { s.setGroup(1); I.throttle = HOME.throttle; s.ignite(); }
  }

  private ship() {
    if (this.s.ascending) { this.toOrbit(); return; }
    const s = this.s, I = s.input, p = s.pred!;
    // a strong wind carries it on towards the tower after the flip, so start further out
    const ex = p.x - p.aimX - (s.wind.speed > 10 ? EXTRA : 0), ez = p.z - p.aimZ;
    if (this.phase === '') this.go('entry');
    if (this.phase === 'entry') {
      const g = groundXZ(s.pos);
      const v = new Vector3().copy(s.va).normalize();
      if (s.mach > 1.05) {
        // range with angle of attack, cross-range with bank
        const dirX = v.x, dirZ = v.z, n = Math.hypot(dirX, dirZ) || 1;
        const along = (ex * dirX + ez * dirZ) / n;
        const cross = (-ex * dirZ + ez * dirX) / n; // positive: landing right of target
        const togo = Math.max(3000, Math.hypot(p.aimX - g.x, p.aimZ - g.z));
        // far out a small change of angle moves the landing a long way, so answer gently
        const firm = lerp(14, 2.5, smoothstep(700e3, 2000e3, togo));
        const want = clamp(68 * DEG + (along / togo) * firm, 48 * DEG, 90 * DEG);
        I.pitch = clamp((s.aoa - want) * 8, -1, 1);
        const bankWant = clamp(-(cross / togo) * Math.max(firm, 7), -45 * DEG, 45 * DEG);
        const right = new Vector3().crossVectors(v, s.up).normalize();
        const over = new Vector3().crossVectors(right, v);
        const bank = Math.atan2(s.lift.dot(right), s.lift.dot(over));
        I.yaw = clamp((bankWant - bank) * 2.5, -1, 1);
        I.roll = 0;
      } else {
        // skydive: turn the nose so the pins will line up, then slide fore-aft and sideways
        const l = s.lift;
        // nose to the west, so the flip carries the ship in from the sea towards the tower
        const psi = Math.atan2(-l.z, -l.x);
        I.yaw = s.alt < 16e3 ? clamp(-psi * 2, -1, 1) : 0;
        const T = Math.max(6, p.tImpact);
        const along = (ex * l.x + ez * l.z) / T, side = (-ex * l.z + ez * l.x) / T;
        const vx = s.vel.x * l.x + s.vel.z * l.z, sv = -s.vel.x * l.z + s.vel.z * l.x;
        const want = 90 * DEG + clamp(along * 1.6 + (T < 12 ? vx * 0.4 : 0), -22, 20) * DEG;
        I.pitch = clamp((s.aoa - want) * 6, -1, 1);
        I.roll = clamp(-side * 0.45 + (T < 25 ? sv * 0.12 : 0), -1, 1);
      }
      if (s.alt < 5000 && p.burnIn <= 0) {
        this.startFlip();
      }
    } else if (this.phase === 'flip') {
      // rotate past vertical, leaning against the sideways speed the burn is adding
      const vh = Math.max(Math.hypot(s.vel.x, s.vel.z), 1);
      this.lean(-s.vel.x / vh, -s.vel.z / vh);
      if (s.tilt < 30 * DEG || s.t - this.latched > 7) this.go('landing');
    } else { if (!s.ignited) s.ignite(); this.land(); }
  }

  /** Powered descent onto the arms. */
  private land() {
    const s = this.s, I = s.input;
    if (s.mode !== 'up') s.setMode('up');
    const dt = Math.min(s.t - this.lastT, 0.05); this.lastT = s.t;
    const c = s.pointAt(s.spec.catchY);
    const h = c.y - TOWER.railY;
    const ex = TOWER.catchX - c.x, ez = -c.z;
    const off = Math.hypot(ex, ez);
    const g = 9.8, m = s.mass, Tmax = s.spec.thrustSL;
    // brake hard to a slow approach speed, hold above the arms until centred, then settle
    const vh = Math.hypot(s.vel.x, s.vel.z);
    // take the time to centre properly while there is propellant to hover on
    const hover = (s.prop * 3200) / (m * g), fussy = hover > 35;
    if (!this.committed && off < (fussy ? 2.4 : 3.2) && vh < (fussy ? 1.3 : 2.2)) this.committed = true;
    else if (this.committed && (off > 6 || h < -1.5)) this.committed = false; // go round again
    const hold = this.committed ? 0 : waitHeight(s);
    const d = h - hold;
    let need = thrustFor(s, this.committed ? settleSpeed(h) : approachSpeed(s, d));
    if (driftHold(s)) need = Math.max(need, m * g * 1.6);
    const grp = groupFor(s, need);
    if (grp !== s.group) s.setGroup(grp);
    const n = s.spec.groups[s.group - 1].length;
    I.throttle = clamp((need / (n * Tmax) - s.spec.minThrottle) / (1 - s.spec.minThrottle), 0, 1);

    const n0 = new Vector3(0, 1, 0).applyQuaternion(s.q);
    // push of the wind on the side of the vehicle, to be leaned into
    const wk = (-0.5 * s.air.rho * Math.hypot(s.va.x, s.va.z) * (s.spec.kind === 'booster' ? 900 : 550)) / m;
    const windX = wk * s.va.x, windZ = wk * s.va.z;

    // lean to arrive over the arms with no sideways speed
    let ax: number, az: number;
    if (s.vs < -28) {
      // braking burn: constant-time-to-go guidance to zero offset and zero velocity
      const bst = s.spec.kind === 'booster';
      const tgo = Math.max(((2.2 * Math.max(d, 10)) / -s.vs + 0.5) * 0.8, 2);
      // stop short on the seaward side; the last slide in is done slowly
      const short = bst ? 90 : 75;
      // and upwind, so the wind helps the slide rather than starting it early
      const W = (0.5 * s.air.rho * Math.hypot(s.windV.x, s.windV.z) * (s.spec.kind === 'booster' ? 900 : 550)) / m;
      const up = s.spec.kind === 'booster' ? 150 : s.wind.speed > 10 ? 110 : 60;
      const px = s.windV.x * W, pz = s.windV.z * W;
      ax = (6 * (ex + short - px * up)) / (tgo * tgo) - (4 * s.vel.x) / tgo - px;
      az = (6 * (ez - clamp(pz * 45, -9, 9))) / (tgo * tgo) - (4 * s.vel.z) / tgo - pz;
    } else {
      // steer the centre of mass, led by the push the present lean is about to give
      // wait off the arm tips until lined up with the gap, then slide straight in
      if (Math.abs(ez) < 3.2 && Math.abs(s.vel.z) < 1.6) this.lined = true;
      else if (Math.abs(ez) > 7 && -ex > 9) this.lined = false;
      let lx = TOWER.catchX + (this.lined ? 0 : 38) - s.pos.x, lz = -s.pos.z;
      // from behind or beside the tower, go round it rather than through it
      const round = (s.pos.z < 0 ? -1 : 1) * 42;
      if (s.pos.x < 13 && Math.abs(s.pos.z) < 30) { lx = Math.min(-24 - s.pos.x, 0); lz = round - s.pos.z; }
      else if (s.pos.x < 44 && Math.abs(s.pos.z) > 12) { lx = 62 - s.pos.x; lz = round - s.pos.z; }
      const vx = s.vel.x + n0.x * g * 0.9, vz = s.vel.z + n0.z * g * 0.9;
      const [kp, acc] = s.spec.kind === 'booster' ? [0.13, 0.7] : [0.17, 0.9];
      // come in no faster than can be stopped: a strong wind towards the tower uses up most of the lean there is
      const soft = (push: number) => (s.wind.speed > 10 && s.spec.kind === 'ship' ? clamp((g * Math.tan(s.spec.tiltMax * 0.35) - push) * 0.6, 0.12, acc) : acc);
      const close = (e: number, push = 0) => Math.sign(e) * Math.min(kp * Math.abs(e), Math.sqrt(soft(push * Math.sign(e)) * Math.abs(e)), 14);
      // a slow trim takes out whatever steady push the wind estimate misses; it fades away from the
      // target so it cannot wind up during the approach
      if (Math.hypot(lx, lz) < 7 && vh < 1.5) {
        this.ix = clamp(this.ix + lx * 0.015 * dt, -0.35, 0.35); this.iz = clamp(this.iz + lz * 0.015 * dt, -0.35, 0.35);
      } else { const k = Math.exp(-dt / 2); this.ix *= k; this.iz *= k; }
      ax = (close(lx, windX) - vx) * 0.5 - windX + this.ix;
      az = (close(lz, windZ) - vz) * 0.5 - windZ + this.iz;
    }
    const eff = Math.max(s.thrust / m, 4);
    const full = Math.tan(s.stickTilt);
    this.lean(ax / eff / full, az / eff / full);
    this.trimRoll();
  }

  private trimRoll() {
    // positive roll error means body x points east of north; rolling left (Q) brings it back
    this.s.input.roll = clamp(this.s.rollError * 6, -1, 1);
  }
}
