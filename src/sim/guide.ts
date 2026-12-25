import { Vector3 } from 'three';
import { clamp, DEG, groundXZ, lerp } from './world.ts';
import { powerOf } from './specs.ts';
import { TOWER } from './tower.ts';
import { approachSpeed, driftHold, groupFor, settleSpeed, thrustFor, waitHeight } from './autopilot.ts';
import { climbAngle, climbThrottle, foresee, reserve, STACK, type Climb } from './ascent.ts';
import { insertion, TARGET } from './insertion.ts';
import { BAY } from './payload.ts';
import { burnTime, HOME } from './deorbit.ts';
import type { Sim } from './sim.ts';

/** One box of the path. */
export interface Gate { p: Vector3; dir: Vector3; half: number; v: number; cue: 'burn' | 'flip' | null }
export interface BurnInfo {
  title: string; value: string;
  /** Bar, 0..1. */
  fill: number;
  tone: 'calm' | 'warn' | 'now' | 'good';
  left: string; right: string; note: string;
}
type Stage = 'off' | 'climb' | 'entry' | 'fall' | 'land' | 'hover';
interface Point { p: Vector3; v: number; cue?: Gate['cue'] }

const kmh = (v: number) => { const k = v * 3.6; return `${(Math.round(k / (k > 200 ? 10 : 5)) * (k > 200 ? 10 : 5)).toLocaleString('en-US')} km/h`; };
const tmp = new Vector3(), nose = new Vector3();

/** Half the width of the climb's lane at a speed. */
export const climbRoom = (v: number) => 22 + v * 0.02;
/** How far the pins are above the rails. */
const pinsAbove = (s: Sim) => s.pointAt(s.spec.catchY, tmp).y - TOWER.railY;
/** Centre of mass when hanging on the arms. */
const caughtAt = (s: Sim) => new Vector3(TOWER.catchX, TOWER.railY - s.spec.catchY + s.com, 0);
/** Working out where to point only makes sense on the way up and out. */
const outbound = (s: Sim) => s.spec.kind === 'booster' && (s.alt > 45e3 || (s.vs > 0 && s.alt > 20e3));

/**
 * Lays a path of boxes from the vehicle to the arms and judges how well it is being followed.
 * The boxes stay put in the world until they are passed; a new path is laid when the old one no
 * longer fits.
 */
export class Guide {
  gates: Gate[] = [];
  stage: Stage = 'off';
  /** 0 on course, 1 at the edge of the box, 2 and more is a miss in the making. */
  error = 0;
  lane: Point[] = [];
  private laidAt = -1e9;

  reset() { this.gates = []; this.lane = []; this.stage = 'off'; this.error = 0; this.laidAt = -1e9; }

  update(s: Sim) {
    const stage = this.stageOf(s);
    if (stage === 'off') { if (this.stage !== 'off') this.reset(); return; }
    const off = this.offLane(s), room = this.gates[0]?.half ?? 20, age = s.t - this.laidAt;
    const stale = stage === 'climb' ? age > 6 || off > room : stage === 'entry' ? age > 8 || off > room * 2
      : stage === 'fall' ? age > 5 || off > room
      : stage === 'land' ? off > room * 1.3 && age > 1.5 : off > 13 && age > 1.5;
    if (stage !== this.stage || stale || age < 0 || (!this.gates.length && age > 1)) {
      // keep the beat of the boxes when only refreshing the path
      const lead = stage === this.stage && stage !== 'hover' && this.gates.length ? this.gates[0].p.distanceTo(s.pos) : -1;
      this.stage = stage; this.lay(s, lead);
    }
    while (this.gates.length && tmp.subVectors(this.gates[0].p, s.pos).dot(this.gates[0].dir) < 0) this.gates.shift();
    this.error = this.judge(s, this.offLane(s));
  }

  private stageOf(s: Sim): Stage {
    if (s.stacked && !s.held && !s.finished) return s.prop > reserve(s) + 60e3 ? 'climb' : 'off';
    if (!s.separated || s.finished || !s.pred || outbound(s)) return 'off';
    if (s.spec.kind === 'ship' && s.mach > 1.05 && s.alt > 15e3) return 'entry';
    const c = caughtAt(s), near = Math.hypot(s.pos.x - c.x, s.pos.z) < 170 && Math.abs(s.pos.y - c.y) < 90;
    if (!s.ignited) return s.speed < 7 && s.pos.distanceTo(c) < 8 ? 'off' : 'fall'; // resting on the rails
    return near && s.speed < (this.stage === 'hover' ? 26 : 13) ? 'hover' : 'land';
  }

  /** Distance from the centre of mass to the path. */
  private offLane(s: Sim): number {
    let best = Infinity;
    for (let i = 1; i < this.lane.length; i++) {
      const a = this.lane[i - 1].p, b = this.lane[i].p, ab = tmp.subVectors(b, a), l2 = ab.lengthSq();
      const k = l2 > 0 ? clamp(((s.pos.x - a.x) * ab.x + (s.pos.y - a.y) * ab.y + (s.pos.z - a.z) * ab.z) / l2, 0, 1) : 0;
      best = Math.min(best, Math.hypot(a.x + ab.x * k - s.pos.x, a.y + ab.y * k - s.pos.y, a.z + ab.z * k - s.pos.z));
    }
    return best === Infinity ? 0 : best;
  }

  private judge(s: Sim, off: number): number {
    if (this.stage === 'climb') return s.speed < 60 ? 0 : Math.max(off / climbRoom(s.speed), Math.abs(climbAngle(s.alt) - Math.asin(clamp(s.vs / s.speed, -1, 1))) / (4.5 * DEG));
    const p = s.pred!, miss = Math.hypot(p.x - p.aimX, p.z - p.aimZ);
    if (this.stage === 'entry') { const g = groundXZ(s.pos); return miss / Math.max(1500, Math.hypot(g.x - p.aimX, g.z) * 0.05); }
    if (this.stage === 'fall') return miss / Math.max(45, s.alt * 0.022);
    if (this.stage === 'hover') return off / 9;
    // braking: outside the path, or coming in faster than the engines can stop
    const aim = -approachSpeed(s, pinsAbove(s) - waitHeight(s)), fast = -s.vs - aim;
    return Math.max(off / (this.gates[0]?.half ?? 20), fast / (aim * 0.3 + 9));
  }

  // --- laying the path ----------------------------------------------------------------------------

  private lay(s: Sim, lead: number) {
    this.laidAt = s.t;
    this.lane = [{ p: s.pos.clone(), v: s.speed }];
    if (this.stage === 'climb') for (const a of foresee(s).path) this.lane.push({ p: a.p, v: a.v });
    else if (this.stage === 'hover') this.layHover(s);
    else if (this.stage === 'land') this.layBraking(s, s.pos, s.vel);
    else this.layFall(s);
    this.placeGates(s, lead);
  }

  /** The unpowered fall as predicted, bent so that it ends on target, then the landing burn. */
  private layFall(s: Sim) {
    const p = s.pred!, path = p.path, T = Math.max(path[path.length - 1].t, 0.1), ex = p.aimX - p.x, ez = p.aimZ - p.z;
    const bent = (a: { p: Vector3; t: number }) => { const f = (a.t / T) ** 2; return new Vector3(a.p.x + ex * f, a.p.y, a.p.z + ez * f); };
    const burn = p.burnIn < Infinity ? p.burnAlt : -1;
    let last = { p: s.pos, h: s.alt, v: s.speed, t: 0 } as Point & { h: number; t: number };
    for (const a of path) {
      if (a.t <= 0) continue;
      if (burn > 0 && a.h <= burn) {
        const k = clamp((last.h - burn) / Math.max(last.h - a.h, 1), 0, 1);
        const from = bent(last), at = from.clone().lerp(bent(a), k), v = lerp(last.v, a.v, k);
        this.lane.push({ p: at, v, cue: s.spec.kind === 'ship' ? 'flip' : 'burn' });
        this.layBraking(s, at, bent(a).sub(from));
        return;
      }
      this.lane.push({ p: bent(a), v: a.v });
      last = a;
    }
  }

  /** From a point and heading, a curve that arrives straight down over the waiting point. */
  private layBraking(s: Sim, from: Vector3, heading: Vector3) {
    const end = caughtAt(s), hold = waitHeight(s), wait = new Vector3(TOWER.catchX + 36, end.y + hold, 0);
    const L = from.distanceTo(wait), a = heading.clone().setLength(L * 0.35).add(from), b = wait.clone(); b.y += L * 0.3;
    const n = 26;
    for (let i = 1; i <= n; i++) {
      const k = i / n, j = 1 - k;
      const p = new Vector3().addScaledVector(from, j * j * j).addScaledVector(a, 3 * j * j * k).addScaledVector(b, 3 * j * k * k).addScaledVector(wait, k * k * k);
      this.lane.push({ p, v: Math.abs(approachSpeed(s, p.y - wait.y)) });
    }
    this.layEntry(s);
  }

  /** The last slide between the arms and the drop onto the rails. */
  private layEntry(s: Sim, y = caughtAt(s).y + waitHeight(s)) {
    const end = caughtAt(s);
    this.lane.push({ p: new Vector3(end.x, y, 0), v: 3 }, { p: end, v: 1.5 });
  }

  private layHover(s: Sim) {
    const end = caughtAt(s), { x, z } = s.pos, y = end.y + waitHeight(s);
    const centred = Math.hypot(x - end.x, z) < 4;
    // from behind or beside the tower, round the outside first
    if (x < 44 && Math.abs(z) > 14) this.lane.push({ p: new Vector3(66, y, z < 0 ? -42 : 42), v: 6 });
    const lined = Math.abs(z) < 4 && x < end.x + 44;
    if (!lined) this.lane.push({ p: new Vector3(end.x + 36, y, 0), v: 4 });
    if (centred) this.lane.push({ p: end, v: 1.5 }); else this.layEntry(s, lined ? Math.max(Math.min(s.pos.y, y + 6), end.y + 6) : y);
  }

  private placeGates(s: Sim, lead: number) {
    this.gates = [];
    const ship = s.spec.kind === 'ship', hover = this.stage === 'hover';
    let need = lead, gone = 0;
    for (let i = 1; i < this.lane.length && this.gates.length < 15; i++) {
      const a = this.lane[i - 1], b = this.lane[i], len = a.p.distanceTo(b.p);
      if (len < 0.01) continue;
      const dir = b.p.clone().sub(a.p).divideScalar(len);
      const flat = Math.abs(dir.y) < 0.5;
      const size = (v: number) => {
        if (this.stage === 'climb') { return { gap: Math.max(110, v * 1.2), half: climbRoom(v) }; }
        // boxes come at an even beat, so they sit further apart the faster the vehicle goes
        const beat = v > 1500 ? 4.5 : v > 500 && ship ? 2.5 : 0.75, gap = Math.max(hover || (flat && v < 12) ? 9 : 26, v * beat);
        const half = v > 1500 ? gap * 0.075 : Math.max(ship && v > 40 ? 34 : flat && v < 12 ? 9 : 14, Math.min(gap * 0.15, ship ? 160 : 90));
        return { gap, half };
      };
      for (let at = 0; at < len;) {
        const v = lerp(a.v, b.v, at / len), { gap, half } = size(v);
        if (need < 0) need = gap * (hover ? 1 : 0.8);
        if (len - at < need - gone) { gone += len - at; break; }
        at += need - gone; gone = 0; need = gap;
        const w = lerp(a.v, b.v, at / len);
        this.gates.push({ p: a.p.clone().addScaledVector(dir, at), dir: dir.clone(), half, v: w, cue: null });
      }
      if (b.cue) {
        // give the cue its own box, and clear any plain one crowding it
        const { gap, half } = size(b.v);
        while (this.gates.length && this.gates[this.gates.length - 1].p.distanceTo(b.p) < gap * 0.45) this.gates.pop();
        this.gates.push({ p: b.p.clone(), dir: dir.clone(), half: half * 1.3, v: b.v, cue: b.cue }); gone = 0; need = gap;
      }
    }
  }
}

/** Where the boostback burn wants the nose, while there is still a burn to make. */
export function pointing(s: Sim): { dir: Vector3; off: number } | null {
  if (s.orbitAt >= 0) { if (s.finished || !s.way || s.payload?.busy || (!s.ignited && untilBurn(s) > 150) || s.node.length() < 0.5) return null; const dir = s.node.clone().normalize(); return { dir, off: Math.acos(clamp(nose.set(0, 1, 0).applyQuaternion(s.q).dot(dir), -1, 1)) / DEG }; }
  if (s.ascending && !s.finished && s.orbitAt < 0 && !insertion(s).done) { const dir = s.node.clone().normalize(); return { dir, off: Math.acos(clamp(nose.set(0, 1, 0).applyQuaternion(s.q).dot(dir), -1, 1)) / DEG }; }
  if (s.finished || !s.separated || !outbound(s)) return null;
  const dv = s.node.length();
  if (dv < 25) return null;
  const dir = s.node.clone().divideScalar(dv);
  return { dir, off: Math.acos(clamp(nose.set(0, 1, 0).applyQuaternion(s.q).dot(dir), -1, 1)) / DEG };
}

/** Engine group and throttle that would hold the wanted descent, as shown on the display. */
export function advise(s: Sim): { group: number; engines: number; power: number; throttle: number } {
  const h = pinsAbove(s), c = s.pointAt(s.spec.catchY, tmp), centred = Math.hypot(c.x - TOWER.catchX, c.z) < 3.2 && h < waitHeight(s) + 8;
  let need = thrustFor(s, centred ? settleSpeed(h) : approachSpeed(s, h - waitHeight(s)));
  if (driftHold(s)) need = Math.max(need, s.mass * 9.8 * 1.6);
  const group = groupFor(s, need), engines = s.spec.groups[group - 1].length, min = s.spec.minThrottle;
  const throttle = clamp((need / (engines * s.spec.thrustSL) - min) / (1 - min), 0, 1);
  return { group, engines, throttle, power: powerOf(throttle, min) };
}

/** Seconds the landing burn will take from the speed at which it is due to start. */
function brakingTime(s: Sim, height: number): number {
  let t = 0; const step = Math.max(height / 60, 2);
  for (let d = height; d > 1; d -= step) t += Math.min(step, d) / Math.max(-approachSpeed(s, d), 3);
  return t;
}

const plural = (n: number) => (n === 1 ? '1 engine' : `${n} engines`);

let seen: Climb = { path: [], stageIn: 0 }, seenAt = -1, seenBy: Sim | null = null;
/** Seconds until staging, worked out afresh a few times a second. */
function stageIn(s: Sim): number {
  if (seenBy !== s || s.t - seenAt > 0.5 || s.t < seenAt) { seen = foresee(s); seenAt = s.t; seenBy = s; }
  return Math.max(0, seen.stageIn - (s.t - seenAt));
}

function launchInfo(s: Sim): BurnInfo {
  if (s.held) {
    const T = Math.max(-s.met, 0), lit = s.ignited;
    return { title: 'Launch', value: `T−${Math.ceil(T)} s`, fill: clamp(1 - T / STACK.count, 0, 1), tone: T <= STACK.light + 0.05 ? (lit ? 'good' : 'now') : 'calm', left: s.group === 3 ? 'All 33 engines' : 'Press 3 for 33 engines', right: lit ? `${s.lit} lit` : '', note: lit ? (s.input.throttle > 0.8 ? 'Clamps release at zero' : 'Press Z for full throttle') : T <= STACK.light + 0.05 ? 'Light with Z' : 'Ignition at T−3, with Z' };
  }
  const t = stageIn(s), spare = s.prop - reserve(s), q = s.dynP / STACK.maxQ, want = powerOf(climbThrottle(s.dynP), s.spec.minThrottle), now = powerOf(s.input.throttle, s.spec.minThrottle);
  const low = s.alt < STACK.minStage;
  if (spare <= 0) return { title: 'Hot staging', value: low ? 'Too low' : 'Now', fill: 0, tone: 'now', left: low ? `Climb to ${STACK.minStage / 1000} km` : 'Press Space', right: '', note: 'Burning into the fuel for the way home' };
  return {
    title: t < 10 ? 'Hot staging' : 'Climb', value: t < 10 ? `in ${t.toFixed(1)} s` : `${Math.round(t)} s to staging`, fill: clamp(spare / (STACK.boosterProp - reserve(s)), 0, 1),
    tone: t < 10 || q > 0.85 ? 'warn' : 'calm', left: q > 0.25 ? `Air load ${Math.round(q * 100)}%` : `${Math.round(spare / 1000).toLocaleString('en-US')} t to burn`,
    right: want < 0.97 || (q > 0.25 && now < want - 0.1) ? `Throttle ${Math.round(want * 20) * 5}%` : 'Full throttle', note: t < 10 ? 'Space at zero' : s.mode === 'node' ? 'Following the climb' : 'Press 7 to follow the climb',
  };
}

/** Seconds until the burn that brings the ship home should start. */
export const untilBurn = (s: Sim) => (s.way ? s.way.met - burnTime(s) / 2 - s.met : Infinity);
/** A length of time, as short as it can be read. */
export const clockText = (t: number) => { const n = Math.max(0, Math.ceil(t)), h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, p = (x: number) => String(x).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(n % 60)}` : n < 60 ? `${n} s` : `${m}:${p(n % 60)}`; };
const reachText = (s: Sim) => { const d = s.drop; if (!d) return ''; const k = Math.round(Math.abs(d.along) / 1e3); return k < 250 && Math.abs(d.cross) < HOME.reach ? 'Heading for Starbase' : k >= 250 ? `Lands ${k.toLocaleString('en-US')} km ${d.along > 0 ? 'long' : 'short'}` : `Lands ${Math.round(Math.abs(d.cross) / 1e3)} km off to the side`; };

/** The burn that starts the way home, and the fall after it. */
function homeInfo(s: Sim): BurnInfo | null {
  const o = s.orbit(), aim = pointing(s), left = Math.max(s.toSlow, 0), secs = Math.max(1, Math.round(burnTime(s)));
  if (s.ignited && s.way) {
    const pw = powerOf(s.input.throttle, s.spec.minThrottle), n = s.spec.groups[s.group - 1].length, go = (left * s.mass) / (s.spec.thrustVac * pw * n), wrong = !!aim && aim.off > 90;
    return left < 0.7 ? { title: 'Deorbit burn', value: 'Cut now', fill: 0, tone: 'now', left: 'Press X', right: '', note: reachText(s) || 'Heading for Starbase' }
      : { title: 'Deorbit burn', value: `${left < 20 ? left.toFixed(1) : Math.round(left)} m/s`, fill: clamp(left / HOME.dv, 0, 1), tone: go < 4 ? 'warn' : 'calm', left: `Low point ${Math.round(o.peri / 1000).toLocaleString('en-US').replace('-', '−')} km`, right: `${Math.max(1, Math.round(go))} s to go`, note: wrong ? 'Pointing the wrong way: press 7' : go < 5 ? 'Cut with X at zero' : 'Hold the heading' };
  }
  if (!s.way && s.drop) return { title: 'Coming home', value: s.drop.entryIn > 0 ? `Air in ${clockText(s.drop.entryIn)}` : 'Meeting the air', fill: clamp(s.drop.entryIn / 900, 0, 1), tone: reachText(s).startsWith('H') ? 'good' : 'warn', left: reachText(s), right: '', note: `It turns belly first at ${HOME.entry / 1000} km` };
  if (!s.way) return { title: 'Way home', value: 'None found', fill: 0, tone: 'warn', left: 'This orbit never passes near Starbase', right: '', note: 'Bring it back towards 200 km, round' };
  const wait = untilBurn(s), soon = wait < 150;
  return { title: 'Deorbit burn', value: wait > 0 ? `in ${clockText(wait)}` : 'Now', fill: clamp(1 - wait / 600, 0, 1), tone: wait <= 0 ? 'now' : wait < 30 ? 'warn' : 'calm', left: `Lose ${Math.round(left)} m/s`, right: `Lasts about ${secs} s`,
    note: !soon ? 'Press . to speed up time' : aim && aim.off > 8 ? (s.mode === 'node' ? `Turning, ${Math.round(aim.off)}° to go` : 'Press 7 to point the engines ahead') : s.group !== 1 ? 'Press 1 for one engine' : wait > 0 ? 'Shift at zero' : 'Light with Shift' };
}

function orbitInfo(s: Sim): BurnInfo | null {
  if (s.orbitAt >= 0) {
    const y = s.payload; if (!y) return null; if (!y.busy && !y.wanted) return y.done || s.ignited || !s.way ? homeInfo(s) : null;
    return { title: 'Payload', value: `${y.out.length} of ${BAY.count} away`, fill: y.out.length / BAY.count, tone: y.done ? 'good' : 'calm', left: y.done ? 'Door closing' : y.door < 1 ? (y.wanted ? 'Door opening' : 'Door closing') : y.slide > 0 ? 'Sliding out' : 'Next in a moment', right: '', note: y.done ? 'All satellites are away' : 'Space pauses. V changes the view' };
  }
  const g = insertion(s), o = s.orbit(), high = `High point ${Math.round(o.apo / 1000).toLocaleString('en-US')} km`, low = `Low point ${Math.round(o.peri / 1000).toLocaleString('en-US').replace('-', '−')} km`;
  if (g.done || o.peri > TARGET.floor) return s.ignited ? { title: 'Orbit burn', value: 'Cut now', fill: 0, tone: 'now', left: 'Press X', right: '', note: `${low}, ${high.toLowerCase()}` } : null;
  const t = Math.round(g.left), now = powerOf(s.input.throttle, s.spec.minThrottle), want = powerOf(g.throttle, s.spec.minThrottle);
  return {
    title: 'Orbit burn', value: t < 10 ? `Cut in ${g.left.toFixed(1)} s` : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} to go`, fill: clamp(g.left / 340, 0, 1), tone: t < 10 ? 'warn' : 'calm',
    left: high, right: !s.ignited ? 'Engines off' : now > want + 0.12 ? `Throttle ${Math.round(want * 20) * 5}%` : s.group !== 3 ? 'Press 3 for all 6' : 'Full power',
    note: !s.ignited ? 'Light with Z' : s.mode === 'node' ? 'Following the climb to orbit' : 'Press 7 to follow the climb',
  };
}

/** What the burn counter says, or null when no burn is near. */
export function burnInfo(s: Sim): BurnInfo | null {
  if (s.stacked && !s.finished) return launchInfo(s);
  if (s.ascending && !s.finished) return orbitInfo(s);
  if (s.finished || !s.separated || !s.pred) return null;
  const ship = s.spec.kind === 'ship', p = s.pred;
  if (outbound(s)) {
    const dv = s.node.length(), aim = pointing(s);
    if (!aim) return s.ignited ? { title: 'Boostback burn', value: 'Cut now', fill: 0, tone: 'now', left: 'Press X', right: '', note: 'The impact point is on target' } : null;
    const burning = s.lit > 0 && aim.off < 40, thrust = burning && s.lit > 3 ? s.thrust : 13 * 0.85 * s.spec.thrustSL;
    const secs = Math.max(1, Math.round(((s.mass * 3300) / thrust) * (1 - Math.exp(-dv / 3300))));
    return {
      title: 'Boostback burn', value: `${Math.round(dv).toLocaleString('en-US')} m/s`, fill: clamp(dv / 1650, 0, 1), tone: burning && dv < 160 ? 'warn' : 'calm',
      left: s.group === 2 || dv < 160 ? (burning && dv < 160 ? 'Ease off with Ctrl' : '13 engines, full throttle') : 'Press 2 for 13 engines', right: burning ? `${secs} s to go` : `Lasts ${secs} s`,
      note: aim.off > 12 ? `Turn ${Math.round(aim.off)}° ${s.mode === 'node' ? 'more' : 'first: press 7'}` : !s.ignited ? 'Lined up. Light with Z' : dv < 160 ? 'Cut with X at zero' : 'Hold the heading',
    };
  }
  if (ship && s.mach > 1.05) return null;
  const h = pinsAbove(s);
  if (!s.ignited) {
    if (p.burnIn > 25) return null;
    const now = p.burnIn < 0.3, at = [...p.path].find((a) => a.h <= p.burnAlt)?.v ?? s.speed, secs = Math.round(brakingTime(s, Math.max(p.burnAlt - TOWER.railY, 60)) + (ship ? 3 : 0));
    return {
      title: ship ? 'Flip and landing burn' : 'Landing burn', value: now ? 'Now' : `in ${p.burnIn.toFixed(1)} s`, fill: clamp(1 - p.burnIn / 25, 0, 1), tone: now ? 'now' : p.burnIn < 9 ? 'warn' : 'calm',
      left: ship ? '3 engines, low throttle' : '13 engines, full throttle', right: `Lasts ${secs} s`,
      note: ship ? (s.group === 3 ? 'Tap Shift, then press 6 to flip' : 'Press 3, tap Shift, then 6 to flip') : s.group === 2 ? `Light with Z. Lose ${kmh(at)}` : `Press 2, then Z. Lose ${kmh(at)}`,
    };
  }
  if (ship && s.tilt > 35 * DEG) return { title: 'Flip', value: `${Math.round(s.tilt / DEG)}°`, fill: clamp(1 - s.tilt / (90 * DEG), 0, 1), tone: 'warn', left: s.mode === 'up' ? 'Coming upright' : 'Press 6 to flip', right: '', note: 'Low throttle until nearly upright' };
  const a = advise(s), advice = `${a.group !== s.group ? `Press ${a.group} for ${plural(a.engines)}` : 'Suggested throttle'}${a.group !== s.group ? ',' : ''} ${Math.round(a.power * 20) * 5}%`;
  const c = s.pointAt(s.spec.catchY, tmp), off = Math.hypot(c.x - TOWER.catchX, c.z);
  if (h < 45 && s.vs > -14) {
    const left = (s.prop * 3200) / (s.mass * 9.8);
    return {
      title: 'Hover', value: `${Math.round(left)} s left`, fill: clamp(left / 60, 0, 1), tone: left < 10 ? 'now' : left < 20 ? 'warn' : 'good',
      left: off > 3 ? `Slide in ${off.toFixed(0)} m` : 'Centred', right: h < 0 ? `Climb ${Math.ceil(-h)} m` : `${off > 3 ? 'Then down' : 'Down'} ${h.toFixed(0)} m`, note: advice,
    };
  }
  const aim = Math.max(-approachSpeed(s, h - waitHeight(s)), 0), fast = -s.vs - aim, slack = aim * 0.08 + 4;
  return {
    title: 'Landing burn', value: kmh(Math.max(-s.vs, 0)), fill: clamp(-s.vs / (ship ? 90 : 460), 0, 1), tone: fast > slack * 3 ? 'now' : fast > slack ? 'warn' : 'good',
    left: `Aim for ${kmh(aim)}`, right: fast > slack ? 'Too fast' : fast < -slack * 3 ? 'Too slow' : 'On speed', note: advice,
  };
}
