import { Vector3, type PerspectiveCamera } from 'three';
import type { Sim } from '../sim/sim.ts';
import { DEG } from '../sim/world.ts';
import { TOWER } from '../sim/tower.ts';
import { burnInfo, climbRoom, Guide, pointing, type Gate } from '../sim/guide.ts';

const COURSE = '#8fe3b0', DRIFT = '#ffb547', MISS = '#ff7a66', CUE = '#ffb547', CATCH = '#f58bd8', POINT = '#8cc8ff';
const $ = (id: string) => document.getElementById(id) as HTMLElement;
type Pt = [number, number, number];

/** Light boxes, outlines and the burn counter. */
export class Assist {
  private readonly guide = new Guide();
  private slow = 0;
  private x!: CanvasRenderingContext2D;
  private put!: (v: Vector3) => Pt | null;
  private camPos = new Vector3();
  private tags: { t: string; p: Pt; col: string; a: number; rank: number }[] = [];

  reset() { this.guide.reset(); this.slow = 0; $('tel').classList.remove('step'); }

  draw(s: Sim, x: CanvasRenderingContext2D, w: number, h: number, cam: PerspectiveCamera, camPos: Vector3) {
    this.x = x; this.camPos = camPos;
    const inv = cam.quaternion.clone().invert(), f = h / 2 / Math.tan((cam.fov * DEG) / 2), q = new Vector3();
    this.put = (v) => { q.copy(v).sub(camPos).applyQuaternion(inv); return q.z > -0.5 ? null : [w / 2 + (q.x / -q.z) * f, h / 2 - (q.y / -q.z) * f, -q.z]; };
    x.save(); x.textBaseline = 'middle'; x.lineJoin = 'round'; x.shadowBlur = 0;
    const g = this.guide; g.update(s); this.tags.length = 0;
    const arms = g.stage === 'hover' || g.stage === 'land', beyond = arms && camPos.distanceTo(new Vector3(TOWER.catchX, s.pos.y, 0)) > camPos.distanceTo(s.pos);
    if (g.gates.length || arms) {
      // whatever lies beyond the vehicle is drawn first, then cut away where the vehicle covers it
      const away = s.pos.distanceTo(camPos), far = g.gates.map((a) => a.p.distanceTo(camPos) > away - 2);
      const paint = (behind: boolean) => { for (let i = g.gates.length - 1; i >= 0; i--) if (far[i] === behind) this.gate(g.gates[i], i, g.error); };
      if (beyond) this.catchOutline(s);
      paint(true); this.cutOut(s); paint(false);
      if (arms && !beyond) this.catchOutline(s);
      // cues first, then the nearest boxes; a tag that would land on another is left out
      const put: Pt[] = [];
      for (const t of this.tags.sort((a, b) => a.rank - b.rank)) {
        if (put.some((q) => Math.abs(q[1] - t.p[1]) < 19 && Math.abs(q[0] - t.p[0]) < 104)) continue;
        put.push(t.p); x.globalAlpha = t.a; this.label(t.t, t.p[0] + 9, t.p[1], t.col, t.rank < 0 ? 16 : 15);
      }
      x.globalAlpha = 1;
    }
    if (g.stage === 'climb') this.rails(s);
    const aim = pointing(s);
    if (aim && aim.off > 8) this.turn(s, aim.dir, aim.off);
    x.restore();
  }

  // --- mission step: the lower half of the panel at the top, folded away when nothing is coming up ---

  counter(s: Sim, dt: number, on: boolean) {
    const box = $('tel'); this.slow -= dt;
    if (on && this.slow > 0) return;
    this.slow = 0.1;
    const b = on ? burnInfo(s) : null;
    box.classList.toggle('step', !!b);
    if (!b) return;
    const set = (id: string, t: string) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
    set('b-title', b.title); set('b-value', b.value); set('b-left', b.left); set('b-right', b.right); set('b-note', b.note);
    if (box.dataset.tone !== b.tone) box.dataset.tone = b.tone;
    $('b-fill').style.transform = `scaleX(${b.fill})`;
  }

  // --- drawing ------------------------------------------------------------------------------------

  /** A bright line with a soft edge. Cheaper than a canvas shadow. */
  private glow(col: string, width: number, path: () => void) {
    const x = this.x, a = x.globalAlpha; x.strokeStyle = col;
    x.globalAlpha = a * 0.13; x.lineWidth = width + 9; path(); x.stroke();
    x.globalAlpha = a * 0.22; x.lineWidth = width + 4; path(); x.stroke();
    x.globalAlpha = a; x.lineWidth = width; path(); x.stroke();
  }
  private label(t: string, px: number, py: number, col: string, size = 15, al: CanvasTextAlign = 'left') {
    const x = this.x; x.font = `600 ${size}px "Barlow Semi Condensed", sans-serif`; x.textAlign = al; x.lineWidth = 3.5; x.strokeStyle = 'rgba(4,8,13,.7)'; x.strokeText(t, px, py); x.fillStyle = col; x.fillText(t, px, py);
  }

  private gate(g: Gate, i: number, error: number) {
    const x = this.x, r = new Vector3().crossVectors(g.dir, Math.abs(g.dir.y) > 0.7 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize(), u = new Vector3().crossVectors(r, g.dir);
    const C: Pt[] = [];
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const p = this.put(g.p.clone().addScaledVector(r, a * g.half).addScaledVector(u, b * g.half)); if (!p) return; C.push(p); }
    const xs = C.map((c) => c[0]), ys = C.map((c) => c[1]), wide = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (wide < 4) return;
    const col = g.cue ? CUE : i === 0 ? (error < 1 ? COURSE : error < 2.2 ? DRIFT : MISS) : COURSE;
    // fade in from the distance, and out again as the box sweeps past the camera
    x.globalAlpha = (g.cue ? 1 : Math.max(0.22, 1 - i * 0.075)) * Math.min(1, Math.max(0.12, 2.6 - wide / 700));
    this.glow(col, Math.min(1.5, 0.6 + wide / 260), () => { x.beginPath(); C.forEach((c, k) => (k ? x.lineTo(c[0], c[1]) : x.moveTo(c[0], c[1]))); x.closePath(); });
    if (wide > 14) this.glow(col, Math.min(4, 1.1 + wide / 90), () => {
      x.beginPath();
      C.forEach((c, k) => { const n = C[(k + 1) % 4], m = C[(k + 3) % 4], L = 0.24; x.moveTo(c[0] + (m[0] - c[0]) * L, c[1] + (m[1] - c[1]) * L); x.lineTo(c[0], c[1]); x.lineTo(c[0] + (n[0] - c[0]) * L, c[1] + (n[1] - c[1]) * L); });
    });
    // beside the top right corner, or the one nearest to it
    const e = C.reduce((m, c) => (c[0] - c[1] > m[0] - m[1] ? c : m));
    if (g.cue) this.tags.push({ t: g.cue === 'flip' ? 'Flip here' : 'Light engines', p: e, col: CUE, a: 1, rank: -1 });
    else if (i < 3 && wide > 70 && g.v > 14) { const k = g.v * 3.6, n = k > 200 ? 10 : 5; this.tags.push({ t: `${(Math.round(k / n) * n).toLocaleString('en-US')} km/h`, p: e, col, a: x.globalAlpha, rank: i }); }
    x.globalAlpha = 1;
  }

  /** The climb is too fast for boxes alone to show the way, so four lines run along the corners of its lane. */
  private rails(s: Sim) {
    const x = this.x, L = this.guide.lane, nose = new Vector3(0, 1, 0).applyQuaternion(s.q), from = s.length - s.com + 6, col = this.guide.error < 1 ? COURSE : this.guide.error < 2.2 ? DRIFT : MISS;
    if (L.length < 2) return;
    const side = new Vector3(), over = new Vector3(), dir = new Vector3(), p = new Vector3(), lines: Pt[][] = [[], [], [], []];
    for (let i = 1; i < L.length; i++) {
      const a = L[i - 1], b = L[i], len = a.p.distanceTo(b.p); if (len < 1) continue;
      dir.subVectors(b.p, a.p).divideScalar(len); side.set(0, 0, 1).addScaledVector(dir, -dir.z).normalize(); over.crossVectors(side, dir);
      for (let k = 0, n = Math.ceil(len / 45); k < n; k++) {
        p.copy(a.p).addScaledVector(dir, (len * k) / n);
        if (p.clone().sub(s.pos).dot(nose) < from) continue; // starts clear of the nose
        const h = climbRoom(a.v);
        [[1, 1], [1, -1], [-1, -1], [-1, 1]].forEach(([u, w], j) => { const q = this.put(p.clone().addScaledVector(side, u * h).addScaledVector(over, w * h)); if (q) lines[j].push(q); });
      }
      if (lines[0].length > 50) break;
    }
    x.globalAlpha = 0.6;
    for (const l of lines) if (l.length > 1) this.glow(col, 1.3, () => { x.beginPath(); l.forEach((q, i) => (i ? x.lineTo(q[0], q[1]) : x.moveTo(q[0], q[1]))); });
    x.globalAlpha = 1;
  }

  /** Clear the overlay where the vehicle stands in front of it. */
  private cutOut(s: Sim) {
    const x = this.x, a = this.put(s.pointAt(1.5)), b = this.put(s.pointAt(s.length - 3)); if (!a || !b) return;
    const f = this.put(s.pos.clone().add(new Vector3().subVectors(s.pos, this.camPos).cross(new Vector3(0, 1, 0)).setLength(s.spec.radius)));
    const c = this.put(s.pos); if (!f || !c) return;
    const r = Math.hypot(f[0] - c[0], f[1] - c[1]);
    x.save(); x.globalCompositeOperation = 'destination-out'; x.strokeStyle = '#000'; x.lineCap = 'round'; x.lineWidth = Math.max(2 * r, 1);
    x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0] + 0.01, b[1]); x.stroke(); x.restore();
  }

  /** Dashed silhouette standing on a point, along an axis. */
  private silhouette(base: Vector3, axis: Vector3, len: number, col: string): boolean {
    const x = this.x, side = new Vector3().crossVectors(axis, new Vector3().subVectors(this.camPos, base)).normalize().multiplyScalar(4.6);
    const C = [[1, -1], [len - 1, -1], [len - 1, 1], [1, 1]].map(([h, e]) => this.put(base.clone().addScaledVector(axis, h).addScaledVector(side, e)));
    if (C.some((c) => !c)) return false;
    const path = () => { x.beginPath(); C.forEach((c, i) => (i ? x.lineTo(c![0], c![1]) : x.moveTo(c![0], c![1]))); x.closePath(); };
    path(); x.fillStyle = col; const a = x.globalAlpha; x.globalAlpha = a * 0.13; x.fill(); x.globalAlpha = a;
    x.setLineDash([9, 6]); this.glow(col, 1.8, path); x.setLineDash([]);
    return true;
  }

  private catchOutline(s: Sim) {
    const base = new Vector3(TOWER.catchX, TOWER.railY - s.spec.catchY, 0), gap = s.pointAt(0).distanceTo(base);
    if (gap > 700) return;
    this.x.globalAlpha = Math.min(1, (700 - gap) / 300) * (gap < 6 ? Math.max(0.25, gap / 6) : 1);
    if (this.silhouette(base, new Vector3(0, 1, 0), s.spec.length, CATCH) && gap > 8) { const t = this.put(base.clone().setY(base.y + s.spec.length)), r = this.put(base.clone().setY(base.y + s.spec.length).add(new Vector3().subVectors(base, this.camPos).cross(new Vector3(0, 1, 0)).setLength(6.5))); if (t && r) this.label('Catch position', Math.max(t[0], r[0]) + 6, Math.max(t[1], 112) + 10, CATCH, 15); }
    this.x.globalAlpha = 1;
  }

  /** Where the vehicle should point, and which way to swing to get there. */
  private turn(s: Sim, dir: Vector3, off: number) {
    const x = this.x, L = s.spec.length, mid = s.pointAt(L / 2), nose = new Vector3(0, 1, 0).applyQuaternion(s.q);
    x.globalAlpha = Math.min(1, (off - 6) / 14);
    this.silhouette(mid.clone().addScaledVector(dir, -L / 2), dir, L, POINT);
    const tip = this.put(mid.clone().addScaledVector(dir, L / 2 + 8)); if (tip) this.label('Point here', tip[0], tip[1] - 14, POINT, 16, 'center');
    if (off > 18) {
      // an arc swept by the nose, through whichever side is shorter
      const ax = new Vector3().crossVectors(nose, dir); if (ax.lengthSq() < 1e-4) ax.set(0, 0, 1); ax.normalize();
      const P: Pt[] = []; for (let i = 0; i <= 14; i++) { const p = this.put(nose.clone().applyAxisAngle(ax, (off * DEG * (0.06 + 0.8 * (i / 14)))).multiplyScalar(L / 2 + 6).add(mid)); if (p) P.push(p); }
      if (P.length > 3) {
        const e = P[P.length - 1], b = P[P.length - 3], a = Math.atan2(e[1] - b[1], e[0] - b[0]);
        this.glow(POINT, 2.6, () => { x.beginPath(); P.forEach((p, i) => (i ? x.lineTo(p[0], p[1]) : x.moveTo(p[0], p[1]))); for (const d of [2.55, -2.55]) { x.moveTo(e[0], e[1]); x.lineTo(e[0] + 14 * Math.cos(a + d), e[1] + 14 * Math.sin(a + d)); } });
      }
    }
    x.globalAlpha = 1;
  }
}
