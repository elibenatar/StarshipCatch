import { Quaternion, Vector3 } from 'three';
import type { Sim } from '../sim/sim.ts';
import { TOWER } from '../sim/tower.ts';
import { DEG, upAt } from '../sim/world.ts';

type C = CanvasRenderingContext2D;
export function fit(c: HTMLCanvasElement): [C, number, number] {
  const d = Math.min(devicePixelRatio || 1, 2), w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
  const x = c.getContext('2d')!;
  x.setTransform(d, 0, 0, d, 0, 0);
  x.clearRect(0, 0, w, h);
  return [x, w, h];
}

const qi = new Quaternion();

/** KSP-style ball: the centre is where the nose points, blue is sky, brown is ground. */
export function drawNavball(canvas: HTMLCanvasElement, s: Sim, showNode: boolean) {
  const [c, w, h] = fit(canvas);
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 17;
  qi.copy(s.q).invert();
  const up = upAt(s.pos), north = new Vector3(0, 0, -1).addScaledVector(up, up.z).normalize(), east = new Vector3().crossVectors(north, up);
  // body axes to screen: nose towards the viewer, belly down, pilot's right to the right
  const view = (d: Vector3) => { const b = d.clone().applyQuaternion(qi); return { x: -b.x, y: b.z, z: b.y }; };
  const P = (p: { x: number; y: number }) => [cx + p.x * R, cy + p.y * R] as const;

  c.save();
  c.beginPath(); c.arc(cx, cy, R, 0, 7); c.clip();
  const u = view(up), tilt = Math.hypot(u.x, u.y);
  const sky = '#3a5f80', ground = '#5d4a3a';
  c.fillStyle = tilt < 1e-3 && u.z < 0 ? ground : sky; c.fillRect(0, 0, w, h);
  if (tilt >= 1e-3) {
    // ground half: visible arc of the horizon closed around the rim on the down side
    const e1 = { x: -u.y / tilt, y: u.x / tilt }, e2 = { x: -u.z * u.x / tilt, y: -u.z * u.y / tilt };
    const down = Math.atan2(-u.y, -u.x);
    c.beginPath();
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI, co = Math.cos(a), si = Math.sin(a);
      const [x, y] = P({ x: e1.x * co + e2.x * si, y: e1.y * co + e2.y * si });
      if (i) c.lineTo(x, y); else c.moveTo(x, y);
    }
    const a0 = Math.atan2(-e1.y, -e1.x); // the arc ends at -e1; go round through `down` back to e1
    const ccw = Math.sin(down - a0) < 0;
    c.arc(cx, cy, R, a0, a0 + (ccw ? -Math.PI : Math.PI), ccw);
    c.closePath(); c.fillStyle = ground; c.fill();
  }
  const dir = (el: number, az: number) => new Vector3().addScaledVector(up, Math.sin(el)).addScaledVector(north, Math.cos(el) * Math.cos(az)).addScaledVector(east, Math.cos(el) * Math.sin(az));
  const line = (pts: Vector3[], a: number, lw: number) => {
    c.beginPath(); let on = false;
    for (const d of pts) { const p = view(d); if (p.z > 0.02) { const [x, y] = P(p); if (on) c.lineTo(x, y); else c.moveTo(x, y); on = true; } else on = false; }
    c.strokeStyle = `rgba(255,255,255,${a})`; c.lineWidth = lw; c.stroke();
  };
  for (let e = -80; e <= 80; e += 10) line(Array.from({ length: 73 }, (_, i) => dir(e * DEG, i * 5 * DEG)), e === 0 ? 0.9 : e % 30 === 0 ? 0.34 : 0.1, e === 0 ? 1.8 : 1);
  for (let a = 0; a < 360; a += 45) line(Array.from({ length: 33 }, (_, i) => dir((-80 + i * 5) * DEG, a * DEG)), a % 90 === 0 ? 0.34 : 0.1, 1);
  c.font = '600 11px "Barlow Semi Condensed", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
  const text = (t: string, d: Vector3, a = 0.9) => { const p = view(d); if (p.z > 0.25) { const [x, y] = P(p); c.fillStyle = `rgba(255,255,255,${a})`; c.fillText(t, x, y); } };
  ['N', '45', 'E', '135', 'S', '225', 'W', '315'].forEach((t, i) => text(t, dir(5 * DEG, i * 45 * DEG)));
  for (const e of [-60, -30, 30, 60]) for (let a = 0; a < 360; a += 90) text(String(Math.abs(e)), dir(e * DEG, (a + 8) * DEG), 0.7);
  const g = c.createRadialGradient(cx - R * 0.3, cy - R * 0.4, R * 0.1, cx, cy, R);
  g.addColorStop(0, 'rgba(255,255,255,.13)'); g.addColorStop(0.6, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.6)');
  c.fillStyle = g; c.fillRect(0, 0, w, h);
  c.restore();

  // markers; when behind the ball they sit faintly on the rim
  const mark = (d: Vector3, col: string, shape: 'pro' | 'retro' | 'node' | 'tower') => {
    const p = view(d.clone().normalize()); let a = 1, k = 1;
    if (p.z < 0.05) { const l = Math.hypot(p.x, p.y) || 1; p.x /= l; p.y /= l; a = 0.45; k = 0.7; }
    const [x, y] = P(p);
    c.save(); c.translate(x, y); c.scale(k, k); c.globalAlpha = a; c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 2.2;
    c.shadowColor = 'rgba(0,0,0,.8)'; c.shadowBlur = 3;
    c.beginPath();
    if (shape === 'node') { c.moveTo(0, -9); c.lineTo(8, 5); c.lineTo(-8, 5); c.closePath(); c.moveTo(2.4, 0); c.arc(0, 0, 2.4, 0, 7); }
    else if (shape === 'tower') { c.rect(-6, -6, 12, 12); c.moveTo(0, -3); c.lineTo(0, 3); c.moveTo(-3, 0); c.lineTo(3, 0); }
    else {
      c.arc(0, 0, 6.5, 0, 7);
      if (shape === 'pro') { c.moveTo(-6.5, 0); c.lineTo(-12, 0); c.moveTo(6.5, 0); c.lineTo(12, 0); c.moveTo(0, -6.5); c.lineTo(0, -12); }
      else { c.moveTo(-4.6, -4.6); c.lineTo(4.6, 4.6); c.moveTo(4.6, -4.6); c.lineTo(-4.6, 4.6); for (const t of [0.5, 2.6, 4.71]) { c.moveTo(6.5 * Math.cos(t), 6.5 * Math.sin(t)); c.lineTo(11 * Math.cos(t), 11 * Math.sin(t)); } }
    }
    c.stroke(); c.restore();
  };
  if (s.speed > 2) { mark(s.va, '#dff26a', 'pro'); mark(s.va.clone().negate(), '#dff26a', 'retro'); }
  mark(new Vector3(-s.pos.x, TOWER.railY - s.pos.y, -s.pos.z), '#f58bd8', 'tower');
  if (showNode && s.node.length() > 2) mark(s.node, '#8fd0ff', 'node');

  // fixed nose reticle
  c.strokeStyle = '#ffb547'; c.lineWidth = 2.6; c.lineCap = 'round'; c.beginPath();
  c.moveTo(cx - 26, cy); c.lineTo(cx - 11, cy); c.lineTo(cx, cy + 8); c.lineTo(cx + 11, cy); c.lineTo(cx + 26, cy); c.stroke();
  c.beginPath(); c.arc(cx, cy, 1.6, 0, 7); c.fillStyle = '#ffb547'; c.fill();
  // throttle runs up the left of the ball
  const a0 = Math.PI * 0.72, sweep = Math.PI * 0.56;
  c.lineWidth = 4; c.lineCap = 'butt';
  c.strokeStyle = 'rgba(255,255,255,.22)'; c.beginPath(); c.arc(cx, cy, R + 11, a0, a0 + sweep); c.stroke();
  c.strokeStyle = '#ffb547'; c.beginPath(); c.arc(cx, cy, R + 11, a0, a0 + sweep * (s.ignited ? Math.max(s.input.throttle, 0.02) : 0)); c.stroke();
}
