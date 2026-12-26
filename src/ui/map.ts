import { Vector3 } from 'three';
import { coast as ahead, earthAxes, orbit, spin, toInertial } from '../sim/orbit.ts';
import { TARGET } from '../sim/insertion.ts';
import type { Sim } from '../sim/sim.ts';
import { DEG, R_EARTH } from '../sim/world.ts';
import { LAND } from './land.ts';
import type { MapCam } from './mapcam.ts';

const km = (m: number) => `${m < 0 ? '−' : ''}${Math.abs(m / 1000) < 1000 ? Math.abs(m / 1000).toFixed(0) : Math.round(Math.abs(m) / 1000).toLocaleString('en-US')} km`;

// coastlines as directions in the tower's axes, worked out once
let coast: Vector3[][] | null = null;
export function shores(): Vector3[][] {
  if (coast) return coast;
  const { north, lon0: zero, lon90: east } = earthAxes();
  return coast = LAND.map((r) => { const o: Vector3[] = []; for (let i = 0; i < r.length; i += 2) { const lo = (r[i] / 4) * DEG, la = (r[i + 1] / 4) * DEG; o.push(new Vector3().addScaledVector(zero, Math.cos(la) * Math.cos(lo)).addScaledVector(east, Math.cos(la) * Math.sin(lo)).addScaledVector(north, Math.sin(la))); } return o; });
}

let axes: ReturnType<typeof earthAxes> | null = null;
/** Whether a ring of longitudes and latitudes, in quarter degrees, goes round a point: counts the shores met on the way to the North Pole, which is at sea. */
export function inside(r: ArrayLike<number>, px: number, py: number): boolean {
  let c = false; const n = r.length, near = (d: number) => d - 1440 * Math.round(d / 1440);
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) { const a = near(r[j] - px), d = near(r[i] - r[j]); if (a > 0 !== a + d > 0 && r[j + 1] - (a / d) * (r[i + 1] - r[j + 1]) > py) c = !c; }
  return c;
}
/** A coast as seen on a globe of radius one, x right and y up, or null when it is all round the back. What is round the back is pressed to the rim, never more than arc from point to point. */
export function outline(ring: Vector3[], right: Vector3, up: Vector3, face: Vector3, arc: number): [number, number][] | null {
  let seen = false, last = NaN; const P: [number, number][] = [];
  const add = (d: Vector3) => {
    const a = d.dot(right), b = d.dot(up); if (d.dot(face) >= 0) { seen = true; last = NaN; P.push([a, b]); return; }
    const to = Math.atan2(b, a), turn = Math.atan2(Math.sin(to - last), Math.cos(to - last)), n = Math.floor(Math.abs(turn) / arc);
    for (let i = 1; i <= n; i++) { const c = last + (turn * i) / (n + 1); P.push([Math.cos(c), Math.sin(c)]); }
    last = to; P.push([Math.cos(to), Math.sin(to)]);
  };
  for (const d of ring) add(d); add(ring[0]);
  return seen ? P : null;
}

/** Room the flight display takes above and below the big map. */
const ABOVE = 146, BELOW = 270;

/** The Earth seen from above and to one side of the vehicle, with the path round it. cam: for the big map, with labels, that the mouse can turn; dt: seconds since the last picture. */
export function drawMap(x: CanvasRenderingContext2D, w: number, h: number, s: Sim, cam: MapCam | null = null, dt = 0) {
  const st = toInertial(s.pos, s.vel, s.met), o = orbit(st), n = new Vector3().crossVectors(o.p, o.q), big = cam !== null;
  const clear = Math.max(260, h - ABOVE - BELOW), size = big ? Math.min(Math.max(300, w * 0.6), clear) : Math.min(w, h);
  const reach = Math.max(R_EARTH + TARGET.alt, Math.min(o.apo, 4e7) + R_EARTH);
  // north up, so an eastward orbit runs left to right across the near side
  let face: Vector3, right: Vector3, upW: Vector3, k = (size / 2 - (big ? 62 : 13)) / reach, cx = w / 2, cy = big ? ABOVE + clear / 2 : h / 2;
  if (cam) { cam.update(dt, st.r, n); ({ face, right, up: upW } = cam); k *= cam.zoom; cx -= cam.mid.dot(right) * k; cy += cam.mid.dot(upW) * k; cam.R = R_EARTH * k; }
  else { face = st.r.clone().normalize().multiplyScalar(0.86).addScaledVector(n, 0.5).normalize(); right = new Vector3().crossVectors(n, st.r).normalize(); upW = new Vector3().crossVectors(face, right); }
  const hidden = (v: Vector3) => v.dot(face) < 0 && Math.hypot(v.dot(right), v.dot(upW)) < R_EARTH;
  const at = (v: Vector3): [number, number] => [cx + v.dot(right) * k, cy - v.dot(upW) * k];
  const turned = spin(s.met), R = R_EARTH * k;
  x.save(); x.lineJoin = 'round';
  x.beginPath(); x.arc(cx, cy, R, 0, 7); const g = x.createRadialGradient(cx - R * 0.3, cy - R * 0.4, R * 0.1, cx, cy, R); g.addColorStop(0, '#1c4a78'); g.addColorStop(1, '#0c2340'); x.fillStyle = g; x.fill();
  x.save(); x.clip(); x.fillStyle = '#4a6b56'; x.strokeStyle = 'rgba(210,235,215,.45)'; x.lineWidth = big ? 1 : 0.6;
  const v = new Vector3(), { north, lon0, lon90 } = axes ??= earthAxes();
  // the point on the ground exactly behind the globe, in quarter degrees: land that covers it reaches right round the rim
  const rG = right.clone().applyAxisAngle(turned.axis, -turned.angle), uG = upW.clone().applyAxisAngle(turned.axis, -turned.angle), fG = face.clone().applyAxisAngle(turned.axis, -turned.angle); // the view, as the turning ground has it
  v.copy(fG).negate(); const backX = (Math.atan2(v.dot(lon90), v.dot(lon0)) / DEG) * 4, backY = (Math.asin(Math.max(-1, Math.min(1, v.dot(north)))) / DEG) * 4;
  const arc = Math.min(0.12, Math.sqrt(5 / R));
  for (const [k0, ring] of shores().entries()) {
    const P = outline(ring, rG, uG, fG, arc); if (!P) continue;
    x.beginPath(); P.forEach((p, i) => (i ? x.lineTo(cx + p[0] * R, cy - p[1] * R) : x.moveTo(cx + p[0] * R, cy - p[1] * R))); x.closePath(); if (big) x.stroke();
    if (inside(LAND[k0], backX, backY)) { x.moveTo(cx + R, cy); x.arc(cx, cy, R, 0, 7); x.closePath(); } x.fill('evenodd');
  }
  x.restore();
  x.strokeStyle = 'rgba(140,200,255,.55)'; x.lineWidth = big ? 2 : 1; x.beginPath(); x.arc(cx, cy, R, 0, 7); x.stroke();
  // the orbit being aimed for
  const trace = (rad: (nu: number) => number, from: number) => {
    x.beginPath(); let pen = false;
    const N = big ? 1080 : 360;
    for (let i = 0; i <= N; i++) {
      const nu = from + (i / N) * Math.PI * 2, r = rad(nu); v.copy(o.p).multiplyScalar(Math.cos(nu) * r).addScaledVector(o.q, Math.sin(nu) * r);
      if (!(r > R_EARTH) || r > 6e7 || hidden(v)) { pen = false; continue; }
      const [a, b] = at(v); if (pen) x.lineTo(a, b); else x.moveTo(a, b); pen = true;
    }
    x.stroke();
  };
  if (o.peri < TARGET.floor) { x.setLineDash(big ? [6, 7] : [3, 4]); x.strokeStyle = 'rgba(245,139,216,.85)'; x.lineWidth = big ? 1.8 : 1.2; trace(() => R_EARTH + TARGET.alt, 0); x.setLineDash([]); }
  // the path if the engines stopped now, above ground only
  const slr = (o.peri + R_EARTH) * (1 + o.e); x.strokeStyle = o.peri > TARGET.floor ? '#8fe3b0' : '#ffb547'; x.lineWidth = big ? 2.8 : 2; trace((nu) => slr / (1 + o.e * Math.cos(nu)), o.nu);
  const mark = (p: Vector3, col: string, label: string, below = false, inward = false) => {
    if (hidden(p)) return;
    const [a, b] = at(p); x.fillStyle = col; x.beginPath(); x.arc(a, b, big ? 5 : 2.6, 0, 7); x.fill(); if (!big) return;
    const d = Math.hypot(a - cx, b - cy) || 1, u = (a - cx) / d, l = (b - cy) / d; x.font = '600 16px "Barlow Semi Condensed", sans-serif'; x.textAlign = u > 0.3 ? 'left' : u < -0.3 ? 'right' : 'center'; x.textBaseline = 'middle'; x.strokeStyle = 'rgba(4,8,13,.85)'; x.lineWidth = 4;
    const out = inward ? -20 : below ? 40 : 22; x.strokeText(label, a + u * 14, b + l * out); x.fillText(label, a + u * 14, b + l * out);
  };
  if (o.e > 0.0004) { if (o.peri > 0) mark(o.p.clone().multiplyScalar(R_EARTH + o.peri), '#8cc8ff', `Low ${km(o.peri)}`); if (o.apo < 5e7) mark(o.p.clone().multiplyScalar(-(R_EARTH + o.apo)), '#8cc8ff', `High ${km(o.apo)}`, Math.abs(o.nu) > 2.6); }
  if (s.way && s.payload?.done && s.way.met - s.met < o.period) mark(ahead(st, s.way.met - s.met).r, '#ffb547', 'Burn');
  if (s.drop && big && Math.hypot(s.drop.along, s.drop.cross) > 400e3) mark(s.drop.at.clone().setY(s.drop.at.y + R_EARTH).applyAxisAngle(turned.axis, spin(s.met + s.drop.t).angle), '#ff7a66', 'Lands', true, true);
  if (big) mark(new Vector3(0, R_EARTH, 0).applyAxisAngle(turned.axis, turned.angle), '#f58bd8', 'Starbase', false, true);
  // the vehicle
  const [a, b] = at(st.r), z = big ? 9 : 5; x.save(); x.translate(a, b);
  if (cam) { cam.ship = [a, b]; x.rotate(Math.atan2(-st.v.dot(upW), st.v.dot(right))); if (hidden(st.r)) x.globalAlpha = 0.4; } // faint when it is round the far side
  x.fillStyle = '#fff'; x.strokeStyle = 'rgba(4,8,13,.8)'; x.lineWidth = 2; x.beginPath(); x.moveTo(z * 1.4, 0); x.lineTo(-z, -z * 0.8); x.lineTo(-z * 0.5, 0); x.lineTo(-z, z * 0.8); x.closePath(); x.stroke(); x.fill(); x.restore();
  if (cam) {
    x.font = '500 15px "Barlow Semi Condensed", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineWidth = 4; x.strokeStyle = 'rgba(4,8,13,.85)'; x.fillStyle = 'rgba(255,255,255,.72)';
    const t = `Drag to turn, scroll to zoom, double-click ${cam.onShip ? 'away from the ship for the Earth' : 'the ship to follow it'}, C to recentre`; x.strokeText(t, w / 2, ABOVE + clear + 8); x.fillText(t, w / 2, ABOVE + clear + 8);
  }
  x.restore();
}
export { km };
