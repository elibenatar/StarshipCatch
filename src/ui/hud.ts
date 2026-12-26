import { Vector3, type PerspectiveCamera } from 'three';
import type { Sim } from '../sim/sim.ts';
import { clamp, DEG, groundXZ } from '../sim/world.ts';
import { TOWER } from '../sim/tower.ts';
import { climbAngle, reserve, STACK } from '../sim/ascent.ts';
import { insertion, TARGET } from '../sim/insertion.ts';
import { pointing, untilBurn } from '../sim/guide.ts';
import { drawMap, km } from './map.ts';
import { MapCam } from './mapcam.ts';
import { powerOf, type EngineDef } from '../sim/specs.ts';
import { MODE_KEYS } from '../input.ts';
import { drawNavball, fit } from './navball.ts';
import { Assist } from './assist.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const GOOD = '#8fe3b0', WARN = '#ffb547', BAD = '#ff7a66';
const rate = (v: number, ok: number, max: number) => (Math.abs(v) <= ok ? GOOD : Math.abs(v) <= max ? WARN : BAD);

function engineSvg(defs: EngineDef[]) {
  const k = defs.length > 10 ? 8.6 : 11.2, r = (d: EngineDef) => (d.vac ? 11 : defs.length > 10 ? 4.6 : 6);
  return `<svg viewBox="-46 -46 92 92" aria-hidden="true"><circle r="44" class="rim"/>${defs.map((d) => `<circle class="en" cx="${(d.x * k).toFixed(1)}" cy="${(d.z * k).toFixed(1)}" r="${r(d)}"/>`).join('')}</svg>`;
}

export function fmtDist(m: number) { return m >= 10000 ? `${(m / 1000).toFixed(0)} km` : m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m.toFixed(0)} m`; }

/** Which way an offset lies, in compass words. */
function compass(x: number, z: number) {
  const a = (Math.atan2(x, -z) / DEG + 360) % 360;
  return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(a / 45) % 8];
}

export class Hud {
  visible = true;
  guidance = true;
  /** Light boxes and burn counter, on top of the plain display. */
  assist = true;
  private readonly helper = new Assist();
  private ownDots: SVGElement[] = [];
  /** Wired by the game: clicking the autopilot label. */
  onAuto = () => {};
  onAssist = () => {};
  private calloutT = 0;
  private slow = 0;
  private modes: [HTMLElement, string][] = [];
  private stackedUp = false;
  private readonly trail: [number, number][] = [];

  build(s: Sim) {
    const b = s.spec.kind === 'booster';
    $('own-name').textContent = b ? 'Super Heavy' : 'Starship';
    $('own-eng').innerHTML = engineSvg(s.spec.engines);
    this.ownDots = [...$('own-eng').querySelectorAll<SVGElement>('.en')];
    const rows: [string, string, 'text' | 'bar'][] = b
      ? [['Speed', 'o-speed', 'text'], ['Altitude', 'o-alt', 'text']]
      : s.ascending ? [['High point', 'w-apo', 'text'], ['Low point', 'w-peri', 'text'], [s.orbitAt >= 0 ? 'Speed to lose' : 'Speed to add', 'w-dv', 'text'], ['Load', 'w-g', 'text'], ...(s.mate ? [['Super Heavy', 'w-mate', 'text']] as [string, string, 'text'][] : []), ...(s.mate || s.payload?.left ? [['Satellites', 'w-sats', 'text']] as [string, string, 'text'][] : [])]
      : [['Angle of attack', 'aoa', 'text'], ['Mach', 'mach', 'text'], ['Load', 'gload', 'text'], ['Heating', 'heat', 'bar'], ['Heat shield', 'shield', 'bar']];
    const dl = $('second'); dl.replaceChildren();
    const head = document.createElement('dd'); head.className = 'head'; head.id = 'o-head'; head.textContent = !b ? (s.ascending ? 'To orbit' : 'Re-entry') : s.stacked ? 'Starship, on top' : 'Starship, to orbit'; dl.append(head);
    for (const [label, id, kind] of rows) {
      const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = label;
      if (kind === 'bar') { const u = document.createElement('u'), f = document.createElement('s'); f.id = id; u.append(f); dd.append(u); } else dd.id = id;
      dl.append(dt, dd);
    }
    this.stackedUp = s.stacked;
    const m = $('modes'); m.replaceChildren(); this.modes = [];
    for (const [k, mode, label] of MODE_KEYS(s.spec.kind, s.stacked || s.ascending, s.orbitAt >= 0)) {
      const el = document.createElement('button');
      el.type = 'button'; el.tabIndex = -1;
      const kb = document.createElement('kbd'); kb.textContent = k; el.append(kb, label);
      el.addEventListener('click', () => { s.setMode(mode); el.blur(); });
      m.append(el); this.modes.push([el, mode]);
    }
    const g = $('groups'); g.replaceChildren();
    s.spec.groups.forEach((x, i) => {
      const el = document.createElement('button'); el.type = 'button'; el.tabIndex = -1; el.dataset.g = String(i + 1);
      const kb = document.createElement('kbd'); kb.textContent = String(i + 1); el.append(kb, String(x.length));
      el.title = x.length === 1 ? '1 engine' : `${x.length} engines`;
      el.addEventListener('click', () => { s.setGroup(i + 1); el.blur(); });
      g.append(el);
    });
    $('sas').onclick = () => s.toggleSas(); $('rcs').onclick = () => { s.rcs = !s.rcs; }; $('auto').onclick = () => this.onAuto(); $('assist').onclick = () => this.onAssist();
    this.trail.length = 0; $('callout').textContent = ''; $('hint').textContent = '';
    this.slow = 0; this.helper.reset();
  }

  callout(text: string) { const c = $('callout'); c.textContent = text; c.classList.add('on'); this.calloutT = 4; }

  update(s: Sim, dt: number, viewAz: number, cam: PerspectiveCamera, camPos: Vector3, warp: number, pilot: string | null) {
    const root = $('hud');
    root.classList.toggle('off', !this.visible);
    if (this.calloutT > 0 && (this.calloutT -= dt) <= 0) $('callout').classList.remove('on');
    if (!this.visible) return;
    const set = (id: string, t: string) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
    const booster = s.spec.kind === 'booster';

    set('speed', Math.round(s.speed * 3.6).toLocaleString('en-US'));
    const base = Math.max(0, s.alt - s.com);
    set('alt', s.alt >= 10000 ? (s.alt / 1000).toFixed(0) : s.alt >= 1000 ? (s.alt / 1000).toFixed(1) : base.toFixed(0));
    set('alt-u', s.alt >= 1000 ? 'km' : 'm');
    const f = clamp(s.prop / s.propStart, 0, 1);
    $('prop-bar').style.transform = `scaleX(${f})`;
    const low = s.prop < s.propStart * (booster ? 0.08 : s.ascending ? 0.03 : 0.25);
    $('fuel').classList.toggle('low', low); set('fuel-t', s.prop <= 0 ? 'Out of fuel' : low ? 'Fuel low' : 'Fuel left');
    set('prop', Math.round(s.prop / 1000).toLocaleString('en-US'));
    s.engines.forEach((e, i) => this.ownDots[i]?.classList.toggle('lit', e.level > 0.05));

    set('vs', `${s.vs < 0 ? '−' : '+'}${Math.abs(s.vs).toFixed(Math.abs(s.vs) < 20 ? 1 : 0)} m/s`);
    set('hs', `${s.hs.toFixed(s.hs < 20 ? 1 : 0)} m/s`);
    const T = s.met < 0 ? Math.ceil(-s.met) : s.met, hh = Math.floor(T / 3600), mm = Math.floor(T / 60) % 60, ss = Math.floor(T) % 60, p2 = (n: number) => String(n).padStart(2, '0');
    set('clock', `T${s.met < 0 ? '−' : '+'}${p2(hh)}:${p2(mm)}:${p2(ss)}`);
    set('warp', warp > 1 ? `${warp}× time` : '');
    $('auto').classList.toggle('on', pilot !== null); $('assist').classList.toggle('on', this.assist);
    this.helper.counter(s, dt, this.assist);

    // throttle
    const pw = s.ignited ? powerOf(s.input.throttle, s.spec.minThrottle) : 0;
    set('thr-n', s.ignited ? `${Math.round(pw * 100)}%` : 'Off');
    const n = s.spec.groups[s.group - 1].length;
    set('lit', String(s.lit));
    set('twr', ((n * powerOf(s.input.throttle, s.spec.minThrottle) * (s.ascending ? s.spec.thrustVac : s.spec.thrustSL)) / (s.mass * 9.807)).toFixed(2));
    if (this.stackedUp !== s.stacked && booster) { this.stackedUp = s.stacked; const e = this.modes.find((m) => m[1] === 'node')?.[0].lastChild; if (e) e.textContent = s.stacked ? 'Ascent' : 'Boostback'; set('o-head', s.stacked ? 'Starship, on top' : 'Starship, to orbit'); }
    for (const [el, m] of this.modes) el.classList.toggle('on', s.sas && s.mode === m);
    $('groups').querySelectorAll('button').forEach((b) => b.classList.toggle('on', +(b.dataset.g ?? 0) === s.group));
    $('sas').classList.toggle('on', s.sas); $('rcs').classList.toggle('on', s.rcs);

    if (booster) {
      const o = s.other;
      set('o-speed', `${Math.round(o.speed * 3.6).toLocaleString('en-US')} km/h`); set('o-alt', `${(o.alt / 1000).toFixed(0)} km`);
    } else if (s.ascending) {
      const o = s.orbit(), g = insertion(s).gap, m = s.mate;
      set('w-apo', km(o.apo)); set('w-peri', km(o.peri)); set('w-dv', s.orbitAt >= 0 ? (s.payload?.done && s.way ? `${Math.round(Math.max(s.toSlow, 0))} m/s` : 'None') : `${Math.round(Math.max(g, 0)).toLocaleString('en-US')} m/s`); set('w-g', `${s.gLoad.toFixed(1)} g`);
      if ($('w-sats')) set('w-sats', `${s.payload?.left ?? 0} aboard`); set('o-head', s.orbitAt < 0 ? 'To orbit' : s.way || !s.drop ? 'In orbit' : 'Coming home'); if (m) set('w-mate', m.outcome === 'caught' ? 'Caught' : m.finished ? 'Lost' : m.alt > 45e3 || m.vs > 0 ? 'Flying home' : m.ignited ? 'Landing burn' : 'Falling to the tower');
    } else {
      set('aoa', `${((s.mode === 'belly' ? s.aoa : Math.acos(clamp(new Vector3(0, 1, 0).applyQuaternion(s.q).dot(s.va) / Math.max(s.va.length(), 1), -1, 1))) / DEG).toFixed(0)}°`);
      set('mach', s.mach.toFixed(s.mach < 10 ? 1 : 0)); set('gload', `${s.gLoad.toFixed(1)} g`);
      $('heat').style.transform = `scaleX(${clamp(s.heat, 0, 1)})`;
      $('shield').style.transform = `scaleX(${clamp(1 - s.heatDamage, 0, 1)})`;
      $('shield').style.background = s.heatDamage > 0.5 ? BAD : s.heatDamage > 0.15 ? WARN : '';
    }

    drawNavball($<HTMLCanvasElement>('ball'), s, this.guidance && (booster || (s.ascending && (s.orbitAt < 0 || pointing(s) !== null))));
    const c = s.pointAt(s.spec.catchY), close = s.separated && !s.ascending && Math.hypot(c.x - TOWER.catchX, c.z) < 330 && s.alt < 900;
    this.mapped(s, dt);
    if (s.ascending) this.around(s); else if (close) this.arms(s, c, viewAz); else this.impact(s, viewAz);
    this.markers(s, cam, camPos, close);
    this.slow -= dt;
    if (this.slow <= 0) { this.slow = 0.15; set('hint', s.finished ? '' : pilot !== null ? `Autopilot: ${pilot}` : this.guidance ? this.hint(s, close) : ''); }
  }

  /** The map is open. */
  map = false;
  readonly mapCam = new MapCam();
  /** Whether the map covers the flight view. */
  mapUp(s: Sim) { return this.visible && this.map && (s.ascending || s.home); }
  private mapped(s: Sim, dt: number) {
    const c = $<HTMLCanvasElement>('map'), on = this.mapUp(s); if (c.hidden === on) c.hidden = !on;
    if (on) { const [x, w, h] = fit(c); x.clearRect(0, 0, w, h); drawMap(x, w, h, s, this.mapCam, dt); }
  }
  /** Side panel on the way to orbit: the Earth and the path round it. */
  private around(s: Sim) {
    const [x, w, h] = fit($<HTMLCanvasElement>('panel')); x.clearRect(0, 0, w, h); drawMap(x, w, h, s);
    const o = s.orbit(), up = s.orbitAt >= 0 && o.peri > 100e3, r = s.met - s.orbitAt;
    if (s.orbitAt >= 0 && !up) { this.side('Way down', s.drop ? `Lands in ${Math.round(s.drop.t / 60)} min` : 'Slowing down', '', 'M opens the map'); return; }
    this.side(up ? 'In orbit' : 'Path', up ? `${km(o.peri)} by ${km(o.apo)}` : o.peri > 0 ? 'Nearly there' : 'Not in orbit yet', up ? GOOD : '', up ? (r > o.period ? `${(r / o.period).toFixed(1)} times round` : `Once round in ${Math.round(o.period / 60)} min`) : 'M opens the map');
  }

  // --- side panel: impact point, then the arms ----------------------------------------------------

  private impact(s: Sim, az: number) {
    const [x, w, h] = fit($<HTMLCanvasElement>('panel')), cx = w / 2 - 8, cy = h / 2, R = Math.min(w, h) / 2 - 14;
    this.dial(x, cx, cy, R + 12);
    const p = s.pred; if (!p) { this.side(s.held ? 'On the pad' : 'In orbit', s.held ? 'Pad 2, Starbase' : '', '', s.held ? 'Impact point shows after liftoff' : ''); return; }
    const rad = (d: number) => Math.min(Math.log10(1 + d / 25) / Math.log10(1 + 4e5 / 25), 1.04) * R;
    const sn = Math.sin(az), cs = Math.cos(az);
    const at = (e: number, z: number): [number, number] => {
      const d = Math.hypot(e, z) || 1e-6, r = rad(d), r1 = (cs * e + sn * z) / d, f1 = (sn * e - cs * z) / d;
      return [cx + r1 * r, cy - f1 * r];
    };
    x.strokeStyle = 'rgba(255,255,255,.2)'; x.lineWidth = 1; x.font = '500 11px "Barlow Semi Condensed", sans-serif'; x.fillStyle = 'rgba(255,255,255,.55)'; x.textAlign = 'left'; x.textBaseline = 'middle';
    for (const [d, t] of [[100, '100 m'], [1000, '1 km'], [10000, '10'], [100000, '100']] as [number, string][]) { x.beginPath(); x.arc(cx, cy, rad(d), 0, 7); x.stroke(); x.fillText(t, cx + 3, cy - rad(d) + 7); }
    x.beginPath(); x.moveTo(cx - R, cy); x.lineTo(cx + R, cy); x.moveTo(cx, cy - R); x.lineTo(cx, cy + R); x.strokeStyle = 'rgba(255,255,255,.12)'; x.stroke();
    const [nx, ny] = at(0, -1e6), nl = Math.hypot(nx - cx, ny - cy); x.textAlign = 'center'; x.fillStyle = '#fff'; x.fillText('N', cx + ((nx - cx) / nl) * (R + 5), cy + ((ny - cy) / nl) * (R + 5));
    const ex = p.x - p.aimX, ez = p.z - p.aimZ, miss = Math.hypot(ex, ez);
    // vehicle
    const g = groundXZ(s.pos), [vx, vy] = at(g.x - p.aimX, g.z - p.aimZ);
    x.strokeStyle = 'rgba(255,255,255,.85)'; x.lineWidth = 1.6; x.beginPath(); x.moveTo(vx, vy - 6); x.lineTo(vx + 5, vy + 4); x.lineTo(vx - 5, vy + 4); x.closePath(); x.stroke();
    // impact point
    const [ix, iy] = at(ex, ez), col = s.stacked ? '#fff' : miss < 60 ? GOOD : miss < 600 ? WARN : BAD;
    const last = this.trail[this.trail.length - 1];
    if (!last || Math.hypot(last[0] - ix, last[1] - iy) > 2) { this.trail.push([ix, iy]); if (this.trail.length > 40) this.trail.shift(); }
    x.beginPath(); this.trail.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.strokeStyle = 'rgba(255,255,255,.3)'; x.lineWidth = 1.2; x.stroke();
    x.strokeStyle = col; x.lineWidth = 2.2; x.beginPath(); x.arc(ix, iy, 5.5, 0, 7); x.moveTo(ix - 10, iy); x.lineTo(ix + 10, iy); x.moveTo(ix, iy - 10); x.lineTo(ix, iy + 10); x.stroke();
    x.strokeStyle = '#f58bd8'; x.lineWidth = 2; x.strokeRect(cx - 5, cy - 5, 10, 10);
    if (s.stacked) { this.side('Impact point', `${fmtDist(miss)} downrange`, '', 'If the engines stopped now'); return; }
    this.side('Impact point', miss < 25 ? 'On target' : `${fmtDist(miss)} ${compass(ex, ez)} of target`, col,
      s.vs < 0 || s.spec.kind === 'ship' ? `Lands in ${Math.round(p.tImpact)} s` : s.node.length() > 3 ? `Boostback ${s.node.length().toFixed(0)} m/s to go` : `Lands in ${Math.round(p.tImpact)} s`);
  }

  private dial(x: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
    x.fillStyle = 'rgba(4,8,13,.5)'; x.strokeStyle = 'rgba(255,255,255,.28)'; x.lineWidth = 1;
    x.beginPath(); x.arc(cx, cy, r - 1, 0, 7); x.fill(); x.stroke();
  }

  private arms(s: Sim, c: Vector3, az: number) {
    const [x, w, h] = fit($<HTMLCanvasElement>('panel'));
    const near = Math.hypot(c.x - TOWER.catchX, c.z), span = clamp(near * 1.25, 30, 330), k = (Math.min(w, h) / 2 - 8) / span;
    const cx = w / 2 - 8, cy = h / 2, sn = Math.sin(az), cs = Math.cos(az);
    this.dial(x, cx, cy, Math.min(w, h) / 2 - 2);
    x.save(); x.beginPath(); x.arc(cx, cy, Math.min(w, h) / 2 - 3, 0, 7); x.clip();
    const at = (e: number, z: number): [number, number] => { e -= TOWER.catchX; return [cx + (cs * e + sn * z) * k, cy - (sn * e - cs * z) * k]; };
    const path = (pts: [number, number][], shut = false) => { x.beginPath(); pts.forEach((p, i) => { const [a, b] = at(...p); if (i) x.lineTo(a, b); else x.moveTo(a, b); }); if (shut) x.closePath(); };
    x.fillStyle = 'rgba(255,255,255,.22)'; path([[-6, -6], [6, -6], [6, 6], [-6, 6]], true); x.fill();
    const t = s.tower; x.lineWidth = Math.max(2, 1.8 * k); x.strokeStyle = t.state === 'open' ? 'rgba(255,255,255,.7)' : t.state === 'closing' ? WARN : GOOD; x.lineCap = 'round';
    for (const i of [0, 1] as const) { const d = i ? 1 : -1, a = t.angle[i]; path([[TOWER.hingeX, d * TOWER.hingeZ], [TOWER.hingeX + TOWER.armLength * Math.cos(a), d * (TOWER.hingeZ + TOWER.armLength * Math.sin(a))]]); x.stroke(); }
    const [tx, ty] = at(TOWER.catchX, 0); x.strokeStyle = '#f58bd8'; x.lineWidth = 1.6; x.beginPath(); x.arc(tx, ty, Math.max(4.5 * k, 4), 0, 7); x.stroke();
    const off = near, col = rate(off, 3, 8), [vx, vy] = at(c.x, c.z), r = Math.max(4.5 * k, 4);
    x.strokeStyle = col; x.fillStyle = 'rgba(255,255,255,.14)'; x.lineWidth = 2.2; x.beginPath(); x.arc(vx, vy, r, 0, 7); x.fill(); x.stroke();
    const p0 = s.pin(0), p1 = s.pin(1); path([[p0.x, p0.z], [p1.x, p1.z]]); x.lineWidth = 3; x.stroke();
    const [ax, ay] = at(c.x + s.vel.x * 2, c.z + s.vel.z * 2); x.strokeStyle = '#dff26a'; x.lineWidth = 2; x.beginPath(); x.moveTo(vx, vy); x.lineTo(ax, ay); x.stroke(); x.beginPath(); x.arc(ax, ay, 2.6, 0, 7); x.fillStyle = '#dff26a'; x.fill();
    x.restore();
    // height tape beside the plan view
    const dy = c.y - t.railY, H = h - 24, top = 12, hgt = (v: number) => top + H * (1 - clamp((Math.sign(v) * Math.sqrt(Math.abs(v)) + 3.2) / 20.5, 0, 1));
    x.strokeStyle = 'rgba(255,255,255,.35)'; x.lineWidth = 1; x.beginPath(); x.moveTo(w - 5, top); x.lineTo(w - 5, top + H); for (const v of [0, 25, 100, 300]) { x.moveTo(w - 9, hgt(v)); x.lineTo(w - 1, hgt(v)); } x.stroke();
    x.fillStyle = '#f58bd8'; x.fillRect(w - 11, hgt(0) - 1.5, 11, 3);
    x.fillStyle = rate(s.vs, dy < 30 ? 4.5 : 12 + dy * 0.3, dy < 30 ? 6.5 : 25 + dy * 0.6); x.beginPath(); x.moveTo(w - 6, hgt(dy)); x.lineTo(w - 15, hgt(dy) - 5); x.lineTo(w - 15, hgt(dy) + 5); x.fill();
    const roll = Math.abs(s.rollError / DEG), tilt = s.tilt / DEG;
    const bad = roll > 15 ? `Roll ${roll.toFixed(0)}° off` : tilt > 8 && dy < 40 ? `Tilt ${tilt.toFixed(0)}°` : '';
    this.side('Catch', `${off.toFixed(off < 20 ? 1 : 0)} m off centre`, col, bad || `Pins ${Math.abs(dy).toFixed(0)} m ${dy >= 0 ? 'above' : 'below'} the rails`);
  }

  private side(title: string, main: string, col: string, sub: string) {
    const set = (id: string, t: string) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
    set('p-title', title); set('p-main', main); set('p-sub', sub); $('p-main').style.color = col;
  }

  // --- markers drawn over the world ---------------------------------------------------------------

  private markers(s: Sim, cam: PerspectiveCamera, camPos: Vector3, close: boolean) {
    const [x, w, h] = fit($<HTMLCanvasElement>('world'));
    if (s.finished) return;
    if (this.assist) this.helper.draw(s, x, w, h, cam, camPos);
    if (!this.guidance) return;
    const v = new Vector3();
    const put = (px: number, py: number, pz: number) => {
      // follow the curve of the Earth for distant ground points
      v.set(px, py - (px * px + pz * pz) / 12742000, pz).sub(camPos);
      const d = v.length(); v.applyQuaternion(cam.quaternion.clone().invert());
      if (v.z > -0.1) return null;
      const f = h / 2 / Math.tan((cam.fov * DEG) / 2);
      return { x: w / 2 + (v.x / -v.z) * f, y: h / 2 - (v.y / -v.z) * f, d };
    };
    x.font = '500 13px "Barlow Semi Condensed", sans-serif'; x.textAlign = 'center'; x.shadowColor = 'rgba(0,0,0,.9)'; x.shadowBlur = 4;
    const t = put(TOWER.catchX, TOWER.railY, 0);
    if (t && t.d > 420 && !s.stacked && !s.ascending) { x.strokeStyle = x.fillStyle = '#f58bd8'; x.lineWidth = 1.8; x.strokeRect(t.x - 7, t.y - 7, 14, 14); x.fillText(`Tower ${fmtDist(t.d)}`, t.x, t.y - 14); }
    const p = s.pred;
    if (p && !s.stacked && Math.hypot(p.x, p.z) < 60000 && s.alt < 45000 && !close) {
      const i = put(p.x, 2, p.z);
      if (i) { const miss = Math.hypot(p.x - p.aimX, p.z - p.aimZ); x.strokeStyle = miss < 60 ? GOOD : miss < 600 ? WARN : BAD; x.lineWidth = 2; x.beginPath(); x.arc(i.x, i.y, 9, 0, 7); x.moveTo(i.x - 15, i.y); x.lineTo(i.x + 15, i.y); x.moveTo(i.x, i.y - 15); x.lineTo(i.x, i.y + 15); x.stroke(); }
    }
  }

  // --- coaching -----------------------------------------------------------------------------------

  private orbitHint(s: Sim): string {
    const y = s.payload!;
    if (s.orbitAt >= 0 && y.done && !y.busy && !(s.mate && !s.mate.finished)) {
      if (s.ignited) return s.toSlow < 0.7 ? 'Cut the engine with X' : 'Slowing down. Cut with X when the counter reaches zero';
      if (!s.way) return s.drop ? 'On the way down. Press . to speed up time' : 'This orbit never passes near Starbase';
      const w = untilBurn(s);
      return w > 150 ? 'Next, home. Press . to speed up time until the burn, M for the map' : s.mode !== 'node' ? 'Press 7 to point the engines ahead' : s.group !== 1 ? 'Press 1 for one engine' : w > 0 ? 'Tap Shift when the counter reaches zero' : 'Tap Shift to light the engine';
    }
    if (s.orbitAt >= 0) return y.busy ? (y.done ? 'All away. The door is closing' : 'Press V for the payload camera, and again to ride along on a satellite') : !y.done ? 'In orbit. Press Space to open the payload door' : s.mate && !s.mate.finished ? 'All satellites are away. Time warp opens up once Super Heavy is home' : 'All satellites are away';
    const g = insertion(s), o = s.orbit();
    if (!s.ignited) return s.prop <= 0 ? 'Out of propellant, short of orbit' : o.peri > -200e3 ? 'Not quite an orbit. Light the engines again with Z' : 'Engines are off. Press Z';
    if (g.done || o.peri > TARGET.alt - 12e3) return 'That is an orbit. Cut the engines with X';
    if (s.gLoad > 3.7) return 'Heavy load. Ease off with Ctrl';
    if (g.left < 12) return 'Get ready to cut the engines with X';
    if (s.group !== 3) return 'Press 3 for all six engines';
    if (s.mode === 'node') return 'Climbing to orbit. Ease off with Ctrl as it gets lighter';
    const off = Math.acos(clamp(new Vector3(0, 1, 0).applyQuaternion(s.q).dot(g.dir), -1, 1)) / DEG;
    return off > 6 ? 'Point at the blue marker, or press 7 to follow the climb' : 'On the climb. Keep the nose on the blue marker as it sinks to the horizon';
  }

  private launchHint(s: Sim): string {
    if (s.held) {
      if (s.group !== 3) return 'Press 3 for all 33 engines';
      if (!s.ignited) return s.met > -STACK.light - 0.05 ? 'Press Z to light the engines' : 'Counting down. Press Z at T−3 to light the engines';
      return s.input.throttle < 0.8 ? 'Full throttle with Z. The clamps let go at zero' : 'Engines building. The clamps let go at zero';
    }
    if (!s.ignited) return 'Engines are off. Press Z';
    if (s.prop <= reserve(s)) return s.alt < STACK.minStage ? 'Keep climbing: too low to stage' : 'Press Space to stage now';
    if (s.prop <= reserve(s) + 260e3) return 'Get ready to stage: Space when the climb counter reaches zero';
    if (s.dynP > 0.8 * STACK.maxQ) return 'Too fast for this air. Ease off with Ctrl';
    if (s.dynP > 26e3) return 'Max Q. Ease the throttle, and keep the nose on the direction of travel';
    if (s.alt < 400) return s.mode === 'node' ? 'Straight up until clear of the tower' : 'Straight up. Press 7 to follow the climb';
    if (s.mode === 'node') return 'Following the climb. Take over with 4, then W to lean east';
    const off = (climbAngle(s.alt) - Math.asin(clamp(s.vs / Math.max(s.speed, 1), -1, 1))) / DEG;
    return Math.abs(off) < 3 ? 'On the climb. Small taps of W keep it leaning over' : off < 0 ? 'Climbing too steeply. Tap W to lean east' : 'Too flat. Tap S to bring the nose up';
  }

  private hint(s: Sim, close: boolean): string {
    if (s.finished) return '';
    if (s.ascending) return this.orbitHint(s);
    const p = s.pred!, b = s.spec.kind === 'booster';
    const nose = new Vector3(0, 1, 0).applyQuaternion(s.q);
    if (b) {
      if (s.stacked) return this.launchHint(s);
      if (!s.separated) return 'Hot staging. You have control at separation';
      const dv = s.node.length();
      if (s.alt > 45e3 || (s.vs > 0 && s.alt > 20e3)) {
        if (dv > 25) {
          const off = Math.acos(clamp(nose.dot(s.node) / dv, -1, 1)) / DEG;
          if (off > 25) return s.mode === 'node' ? 'Flipping to the boostback heading' : 'Flip around: press 7 to hold the blue boostback marker, or fly it with S';
          if (!s.ignited) return 'Throttle up with Z or Shift to light the engines';
          if (s.group < 2 && dv > 120) return 'Press 2 for 13 engines, Z for full throttle';
          return dv < 160 ? 'Ease off with Ctrl. Cut with X as the impact point reaches the target' : 'Boostback burn. Watch the impact point come home';
        }
        if (s.ignited) return 'Cut the engines with X';
        return s.mode === 'up' || s.mode === 'retro' ? 'Coasting. Press . to speed up time' : 'Press 6 to stand upright for the fall';
      }
      if (!s.ignited) {
        if (p.burnIn < 9) return p.burnIn > 0.2 ? `Landing burn in ${p.burnIn.toFixed(1)} s: 13 engines (2), then Z` : 'Light the engines now: Z';
        return s.alt < 32e3 ? 'Steer the impact point with W A S D. Engines off, the booster slides away from its lean' : 'Press 5 for retrograde. Fins bite below 40 km';
      }
      if (s.group > 1) return s.vs > -80 ? 'Press 1: down to 3 engines' : s.mode === 'up' ? 'Braking. Lean with W A S D to steer' : 'Braking. Press 6 for upright, then lean to steer';
    } else {
      if (s.home && s.dynP < 40) return 'Falling towards the air, belly first. Press . to speed up time';
      const ok = s.home ? Math.max(1500, Math.hypot(s.pos.x, s.pos.z) * 0.012) : 1500;
      if (s.mach > 1.05 && s.alt > 15e3) return Math.abs(p.x - p.aimX) > ok || Math.abs(p.z - p.aimZ) > ok ? 'W to fly further, S to fall shorter, A and D to bank towards the target' : s.home && s.alt > 55e3 ? 'On course. Small corrections keep it there. Press . to speed up time' : 'On course. Small corrections keep it there';
      if (!s.ignited) {
        if (p.burnIn < 9) return p.burnIn > 0.2 ? `Flip in ${p.burnIn.toFixed(1)} s: 3 engines (3), tap Shift to light them low, then 6 for upright` : 'Flip now: tap Shift, then 6';
        if (Math.abs(s.lift.x + 1) > 0.35 && s.alt < 16e3) return 'Hold A or D to turn the nose west, towards the tower';
        return 'Bellyflop. W and S slide it forwards and back, Q and E sideways. Press . to speed up time';
      }
      if (s.mode !== 'up') return 'Press 6 to flip upright';
      if (s.tilt > 35 * DEG) return 'Flipping. Lean away from the drift, then throttle up';
      if (s.vs > -40 && s.group === 3) return 'Drop to 2 engines (2), then 1 for the hover';
    }
    if (close) {
      const c = s.pointAt(s.spec.catchY), off = Math.hypot(c.x - TOWER.catchX, c.z), dy = c.y - TOWER.railY;
      if (dy < -2) return 'Pins are below the rails. Climb, or divert to the sea';
      if (Math.abs(s.rollError) > 12 * DEG) return 'Use Q and E to line the pins up with the arms';
      if (off > 6 && dy < 45) return 'Hold height and slide in between the arms';
      return dy > 25 ? 'Come down slowly over the arms' : 'Let it settle on the rails, under 4 m/s';
    }
    return 'Balance throttle with Shift and Ctrl, lean with W A S D';
  }
}
