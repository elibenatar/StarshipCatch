import { Vector3, type PerspectiveCamera } from 'three';
import type { Sim } from '../sim/sim.ts';
import { clamp, DEG, groundXZ } from '../sim/world.ts';
import { TOWER } from '../sim/tower.ts';
import { SHIP, powerOf, type EngineDef } from '../sim/specs.ts';
import { MODE_KEYS } from '../input.ts';
import { drawNavball, fit } from './navball.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const GOOD = '#6fe39a', WARN = '#ffc14d', BAD = '#ff6a55';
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
  private ownDots: SVGElement[] = []; private otherDots: SVGElement[] = [];
  private calloutT = 0;
  private slow = 0;
  private modes: [HTMLElement, string][] = [];
  private readonly trail: [number, number][] = [];

  build(s: Sim) {
    const b = s.spec.kind === 'booster';
    $('own-name').textContent = b ? 'Super Heavy' : 'Starship';
    $('own-eng').innerHTML = engineSvg(s.spec.engines);
    this.ownDots = [...$('own-eng').querySelectorAll<SVGElement>('.en')];
    $('other').hidden = !b; $('entry').hidden = b;
    if (b) { $('other-eng').innerHTML = engineSvg(SHIP.engines); this.otherDots = [...$('other-eng').querySelectorAll<SVGElement>('.en')]; }
    const m = $('modes'); m.replaceChildren(); this.modes = [];
    for (const [k, mode, label] of MODE_KEYS(s.spec.kind)) {
      const el = document.createElement('button');
      el.type = 'button'; el.tabIndex = -1;
      const kb = document.createElement('kbd'); kb.textContent = k; el.append(kb, label);
      el.addEventListener('click', () => { s.setMode(mode); el.blur(); });
      m.append(el); this.modes.push([el, mode]);
    }
    const g = $('groups'); g.replaceChildren();
    s.spec.groups.forEach((x, i) => {
      const el = document.createElement('button'); el.type = 'button'; el.tabIndex = -1; el.dataset.g = String(i + 1);
      const kb = document.createElement('kbd'); kb.textContent = String(i + 1); el.append(kb, x.length === 1 ? '1 engine' : `${x.length} engines`);
      el.addEventListener('click', () => { s.setGroup(i + 1); el.blur(); });
      g.append(el);
    });
    this.trail.length = 0; $('callout').textContent = ''; $('hint').textContent = '';
    this.slow = 0;
  }

  callout(text: string) { const c = $('callout'); c.textContent = text; c.classList.add('on'); this.calloutT = 4; }

  update(s: Sim, dt: number, viewAz: number, cam: PerspectiveCamera, camPos: Vector3, warp: number, demo: boolean) {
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
    const f = clamp(s.prop / s.spec.propCap, 0, 1);
    $('lox').style.transform = `scaleX(${f})`; $('ch4').style.transform = `scaleX(${clamp(f * 1.015, 0, 1)})`;
    $('fuel').classList.toggle('low', s.prop < s.spec.propCap * (booster ? 0.08 : 0.25));
    set('prop', `${(s.prop / 1000).toFixed(0)} t`);
    s.engines.forEach((e, i) => this.ownDots[i]?.classList.toggle('lit', e.level > 0.05));

    set('vs', `${s.vs < 0 ? '−' : '+'}${Math.abs(s.vs).toFixed(Math.abs(s.vs) < 20 ? 1 : 0)}`);
    set('hs', s.hs.toFixed(s.hs < 20 ? 1 : 0));
    const T = Math.abs(s.met), hh = Math.floor(T / 3600), mm = Math.floor(T / 60) % 60, ss = Math.floor(T) % 60, p2 = (n: number) => String(n).padStart(2, '0');
    set('clock', `T+${p2(hh)}:${p2(mm)}:${p2(ss)}`);
    set('warp', warp > 1 ? `${warp}× time` : demo ? 'Autopilot demo' : '');

    // throttle
    const pw = s.ignited ? powerOf(s.input.throttle, s.spec.minThrottle) : 0;
    $('thr').style.transform = `scaleY(${s.input.throttle})`;
    $('gauge').classList.toggle('lit', s.ignited);
    set('thr-n', s.ignited ? `${Math.round(pw * 100)}%` : 'Off');
    const n = s.spec.groups[s.group - 1].length;
    set('twr', ((n * powerOf(s.input.throttle, s.spec.minThrottle) * s.spec.thrustSL) / (s.mass * 9.807)).toFixed(2));
    for (const [el, m] of this.modes) el.classList.toggle('on', s.sas && s.mode === m);
    $('groups').querySelectorAll('button').forEach((b) => b.classList.toggle('on', +(b.dataset.g ?? 0) === s.group));
    $('sas').classList.toggle('on', s.sas); $('rcs').classList.toggle('on', s.rcs);

    if (booster) {
      const o = s.other;
      set('o-speed', Math.round(o.speed * 3.6).toLocaleString('en-US')); set('o-alt', (o.alt / 1000).toFixed(0));
      $('o-lox').style.transform = `scaleX(${o.prop})`; $('o-ch4').style.transform = `scaleX(${o.prop})`;
      for (const d of this.otherDots) d.classList.toggle('lit', s.t > 0.8);
    } else {
      set('aoa', `${((s.mode === 'belly' ? s.aoa : Math.acos(clamp(new Vector3(0, 1, 0).applyQuaternion(s.q).dot(s.va) / Math.max(s.va.length(), 1), -1, 1))) / DEG).toFixed(0)}°`);
      set('mach', s.mach.toFixed(s.mach < 10 ? 1 : 0)); set('gload', s.gLoad.toFixed(1));
      $('heat').style.transform = `scaleX(${clamp(s.heat, 0, 1)})`;
      $('shield').style.transform = `scaleX(${clamp(1 - s.heatDamage, 0, 1)})`;
      $('shield').style.background = s.heatDamage > 0.5 ? BAD : s.heatDamage > 0.15 ? WARN : '';
    }

    drawNavball($<HTMLCanvasElement>('ball'), s, this.guidance && booster);
    const c = s.pointAt(s.spec.catchY), close = Math.hypot(c.x - TOWER.catchX, c.z) < 330 && s.alt < 900;
    if (close) this.arms(s, c, viewAz); else this.impact(s, viewAz);
    this.markers(s, cam, camPos, close);
    this.slow -= dt;
    if (this.slow <= 0) { this.slow = 0.15; set('hint', this.guidance && !demo ? this.hint(s, close) : ''); }
  }

  // --- side panel: impact point, then the arms ----------------------------------------------------

  private impact(s: Sim, az: number) {
    const [x, w, h] = fit($<HTMLCanvasElement>('panel')), cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 12;
    const p = s.pred; if (!p) return;
    const rad = (d: number) => (Math.log10(1 + d / 25) / Math.log10(1 + 4e5 / 25)) * R;
    const sn = Math.sin(az), cs = Math.cos(az);
    const at = (e: number, z: number): [number, number] => {
      const d = Math.hypot(e, z) || 1e-6, r = rad(d), r1 = (cs * e + sn * z) / d, f1 = (sn * e - cs * z) / d;
      return [cx + r1 * r, cy - f1 * r];
    };
    x.strokeStyle = 'rgba(255,255,255,.2)'; x.lineWidth = 1; x.font = '500 11px "Barlow Semi Condensed", sans-serif'; x.fillStyle = 'rgba(255,255,255,.55)'; x.textAlign = 'left'; x.textBaseline = 'middle';
    for (const [d, t] of [[100, '100 m'], [1000, '1 km'], [10000, '10'], [100000, '100']] as [number, string][]) { x.beginPath(); x.arc(cx, cy, rad(d), 0, 7); x.stroke(); x.fillText(t, cx + 3, cy - rad(d) + 7); }
    x.beginPath(); x.moveTo(cx - R, cy); x.lineTo(cx + R, cy); x.moveTo(cx, cy - R); x.lineTo(cx, cy + R); x.strokeStyle = 'rgba(255,255,255,.12)'; x.stroke();
    const [nx, ny] = at(0, -1e6), nl = Math.hypot(nx - cx, ny - cy); x.textAlign = 'center'; x.fillStyle = '#fff'; x.fillText('N', cx + ((nx - cx) / nl) * (R + 6), cy + ((ny - cy) / nl) * (R + 6));
    const ex = p.x - p.aimX, ez = p.z - p.aimZ, miss = Math.hypot(ex, ez);
    // vehicle
    const g = groundXZ(s.pos), [vx, vy] = at(g.x - p.aimX, g.z - p.aimZ);
    x.strokeStyle = 'rgba(255,255,255,.85)'; x.lineWidth = 1.6; x.beginPath(); x.moveTo(vx, vy - 6); x.lineTo(vx + 5, vy + 4); x.lineTo(vx - 5, vy + 4); x.closePath(); x.stroke();
    // impact point
    const [ix, iy] = at(ex, ez), col = miss < 60 ? GOOD : miss < 600 ? WARN : BAD;
    const last = this.trail[this.trail.length - 1];
    if (!last || Math.hypot(last[0] - ix, last[1] - iy) > 2) { this.trail.push([ix, iy]); if (this.trail.length > 40) this.trail.shift(); }
    x.beginPath(); this.trail.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.strokeStyle = 'rgba(255,255,255,.3)'; x.lineWidth = 1.2; x.stroke();
    x.strokeStyle = col; x.lineWidth = 2.2; x.beginPath(); x.arc(ix, iy, 5.5, 0, 7); x.moveTo(ix - 10, iy); x.lineTo(ix + 10, iy); x.moveTo(ix, iy - 10); x.lineTo(ix, iy + 10); x.stroke();
    x.strokeStyle = '#ff5fd2'; x.lineWidth = 2; x.strokeRect(cx - 5, cy - 5, 10, 10);
    this.side('Impact point', miss < 25 ? 'On target' : `${fmtDist(miss)} ${compass(ex, ez)} of target`, col,
      s.vs < 0 || s.spec.kind === 'ship' ? `Lands in ${Math.round(p.tImpact)} s` : s.node.length() > 3 ? `Boostback ${s.node.length().toFixed(0)} m/s to go` : `Lands in ${Math.round(p.tImpact)} s`);
  }

  private arms(s: Sim, c: Vector3, az: number) {
    const [x, w, h] = fit($<HTMLCanvasElement>('panel'));
    const near = Math.hypot(c.x - TOWER.catchX, c.z), span = clamp(near * 1.25, 30, 330), k = (Math.min(w, h) / 2 - 8) / span;
    const cx = w / 2 - 8, cy = h / 2, sn = Math.sin(az), cs = Math.cos(az);
    const at = (e: number, z: number): [number, number] => { e -= TOWER.catchX; return [cx + (cs * e + sn * z) * k, cy - (sn * e - cs * z) * k]; };
    const path = (pts: [number, number][], shut = false) => { x.beginPath(); pts.forEach((p, i) => { const [a, b] = at(...p); if (i) x.lineTo(a, b); else x.moveTo(a, b); }); if (shut) x.closePath(); };
    x.fillStyle = 'rgba(255,255,255,.22)'; path([[-6, -6], [6, -6], [6, 6], [-6, 6]], true); x.fill();
    const t = s.tower; x.lineWidth = Math.max(2, 1.8 * k); x.strokeStyle = t.state === 'open' ? 'rgba(255,255,255,.7)' : t.state === 'closing' ? WARN : GOOD; x.lineCap = 'round';
    for (const i of [0, 1] as const) { const d = i ? 1 : -1, a = t.angle[i]; path([[TOWER.hingeX, d * TOWER.hingeZ], [TOWER.hingeX + TOWER.armLength * Math.cos(a), d * (TOWER.hingeZ + TOWER.armLength * Math.sin(a))]]); x.stroke(); }
    const [tx, ty] = at(TOWER.catchX, 0); x.strokeStyle = '#ff5fd2'; x.lineWidth = 1.6; x.beginPath(); x.arc(tx, ty, Math.max(4.5 * k, 4), 0, 7); x.stroke();
    const off = near, col = rate(off, 3, 8), [vx, vy] = at(c.x, c.z), r = Math.max(4.5 * k, 4);
    x.strokeStyle = col; x.fillStyle = 'rgba(255,255,255,.14)'; x.lineWidth = 2.2; x.beginPath(); x.arc(vx, vy, r, 0, 7); x.fill(); x.stroke();
    const p0 = s.pin(0), p1 = s.pin(1); path([[p0.x, p0.z], [p1.x, p1.z]]); x.lineWidth = 3; x.stroke();
    const [ax, ay] = at(c.x + s.vel.x * 2, c.z + s.vel.z * 2); x.strokeStyle = '#d7f03c'; x.lineWidth = 2; x.beginPath(); x.moveTo(vx, vy); x.lineTo(ax, ay); x.stroke(); x.beginPath(); x.arc(ax, ay, 2.6, 0, 7); x.fillStyle = '#d7f03c'; x.fill();
    // height tape beside the plan view
    const dy = c.y - t.railY, H = h - 24, top = 12, hgt = (v: number) => top + H * (1 - clamp((Math.sign(v) * Math.sqrt(Math.abs(v)) + 3.2) / 20.5, 0, 1));
    x.strokeStyle = 'rgba(255,255,255,.35)'; x.lineWidth = 1; x.beginPath(); x.moveTo(w - 12, top); x.lineTo(w - 12, top + H); for (const v of [0, 25, 100, 300]) { x.moveTo(w - 17, hgt(v)); x.lineTo(w - 7, hgt(v)); } x.stroke();
    x.fillStyle = '#ff5fd2'; x.fillRect(w - 20, hgt(0) - 1.5, 16, 3);
    x.fillStyle = rate(s.vs, dy < 30 ? 4.5 : 12 + dy * 0.3, dy < 30 ? 6.5 : 25 + dy * 0.6); x.beginPath(); x.moveTo(w - 14, hgt(dy)); x.lineTo(w - 24, hgt(dy) - 5); x.lineTo(w - 24, hgt(dy) + 5); x.fill();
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
    if (!this.guidance || s.finished) return;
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
    const t = put(TOWER.catchX, close ? TOWER.railY : 100, 0);
    if (t && t.d > 420) { x.strokeStyle = x.fillStyle = '#ff5fd2'; x.lineWidth = 1.8; x.strokeRect(t.x - 7, t.y - 7, 14, 14); x.fillText(`Tower ${fmtDist(t.d)}`, t.x, t.y - 14); }
    const p = s.pred;
    if (p && Math.hypot(p.x, p.z) < 60000 && s.alt < 45000 && !close) {
      const i = put(p.x, 2, p.z);
      if (i) { const miss = Math.hypot(p.x - p.aimX, p.z - p.aimZ); x.strokeStyle = miss < 60 ? GOOD : miss < 600 ? WARN : BAD; x.lineWidth = 2; x.beginPath(); x.arc(i.x, i.y, 9, 0, 7); x.moveTo(i.x - 15, i.y); x.lineTo(i.x + 15, i.y); x.moveTo(i.x, i.y - 15); x.lineTo(i.x, i.y + 15); x.stroke(); }
    }
  }

  // --- coaching -----------------------------------------------------------------------------------

  private hint(s: Sim, close: boolean): string {
    if (s.finished) return '';
    const p = s.pred!, b = s.spec.kind === 'booster';
    const nose = new Vector3(0, 1, 0).applyQuaternion(s.q);
    if (b) {
      if (!s.separated) return 'Hot staging. You have control at separation';
      const dv = s.node.length();
      if (s.vs > 0 || s.alt > 45e3) {
        if (dv > 25) {
          const off = Math.acos(clamp(nose.dot(s.node) / dv, -1, 1)) / DEG;
          if (off > 25) return s.mode === 'node' ? 'Flipping to the boostback heading' : 'Flip around: press 7 to hold the blue boostback marker, or fly it with S';
          if (!s.ignited) return 'Space to light the engines';
          if (s.group < 2 && dv > 120) return 'Press 2 for 13 engines, Z for full throttle';
          return dv < 160 ? 'Ease off with F. Cut with X as the impact point reaches the target' : 'Boostback burn. Watch the impact point come home';
        }
        if (s.ignited) return 'Cut the engines with X';
        return s.mode === 'up' || s.mode === 'retro' ? 'Coasting. Press . to speed up time' : 'Press 6 to stand upright for the fall';
      }
      if (!s.ignited) {
        if (p.burnIn < 9) return p.burnIn > 0.2 ? `Landing burn in ${p.burnIn.toFixed(1)} s: 13 engines (2), then Space` : 'Light the engines now: Space';
        return s.alt < 32e3 ? 'Steer the impact point with W A S D. Engines off, the booster slides away from its lean' : 'Press 5 for retrograde. Fins bite below 40 km';
      }
      if (s.group > 1) return s.vs > -80 ? 'Press 1: down to 3 engines' : 'Braking. Press 6 for upright, lean to steer';
    } else {
      if (s.mach > 1.05 && s.alt > 15e3) return Math.abs(p.x - p.aimX) > 1500 || Math.abs(p.z - p.aimZ) > 1500 ? 'W to fly further, S to fall shorter, A and D to bank towards the target' : 'On course. Small corrections keep it there';
      if (!s.ignited) {
        if (p.burnIn < 9) return p.burnIn > 0.2 ? `Flip in ${p.burnIn.toFixed(1)} s: 3 engines (3), low throttle, Space, then 6 for upright` : 'Flip now: Space, then 6';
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
    return 'Balance throttle with R and F, lean with W A S D';
  }
}
