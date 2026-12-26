import { Matrix4, Quaternion, Vector3 } from 'three';
import { clamp, DEG, smoothstep } from '../sim/world.ts';

const NEAR = 14, FAR = 0.3, STEEP = 86 * DEG;
const m4 = new Matrix4(), q1 = new Quaternion();

/**
 * How the big map is looked at. Untouched, it rides along with the ship, and zooming in closes on the ship. A drag takes
 * hold of it: from then on it keeps still against the stars, while the ship and the ground move, until it is recentred.
 */
export class MapCam {
  /** Towards the viewer, and the axes of the picture. */
  readonly face = new Vector3(0, 0, 1); readonly right = new Vector3(1, 0, 0); readonly up = new Vector3(0, 1, 0);
  /** What sits in the middle, from the centre of the Earth. */
  readonly mid = new Vector3();
  /** Set by a drag: the direction looked from, and the axis that sideways drags turn about. */
  private held: { face: Vector3; pole: Vector3 } | null = null;
  private readonly shown = new Quaternion(); private readonly start = new Quaternion(); private glide = 0; private fresh = true;
  private want = 1; zoom = 1;
  /** Keeps the ship in the middle instead of the Earth. */
  onShip = false; private near = 0;
  /** On the last picture: the Earth's radius and where the ship was, in pixels. */
  R = 300; ship: [number, number] = [0, 0];

  get free() { return this.held !== null; }
  reset() { this.held = null; this.onShip = false; this.want = this.zoom = 1; this.near = this.glide = 0; this.fresh = true; }
  /** Glide back to the view it opened with. */
  recentre() { this.held = null; this.onShip = false; this.want = 1; this.glide = 1; this.start.copy(this.shown); }
  scroll(d: number) { this.want = clamp(this.want * Math.exp(-d * 0.0014), FAR, NEAR); }

  /** Turn by a mouse movement, in pixels. The ground under the pointer keeps up with it until the globe is small on the screen. */
  drag(dx: number, dy: number) {
    if (!this.held) {
      // carry on exactly from what is shown: the pole that gives this very picture
      const el = clamp(this.lean, -STEEP, STEEP); this.glide = 0;
      this.held = { face: this.face.clone(), pole: this.up.clone().multiplyScalar(Math.cos(el)).addScaledVector(this.face, Math.sin(el)).normalize() };
    }
    const { face, pole } = this.held, k = this.near > 0.5 ? 0.0052 : Math.min(0.0062, 1 / this.R);
    const side = face.clone().addScaledVector(pole, -face.dot(pole)).normalize().applyAxisAngle(pole, -dx * k), el = clamp(Math.asin(clamp(face.dot(pole), -1, 1)) + dy * k, -STEEP, STEEP);
    face.copy(side).multiplyScalar(Math.cos(el)).addScaledVector(pole, Math.sin(el)).normalize();
  }
  /** How far the view looks down on the plane of the orbit, radians. */
  private lean = 0;

  /** r: the ship from the centre of the Earth. n: square to its orbit. */
  update(dt: number, r: Vector3, n: Vector3) {
    const ease = (rate: number) => 1 - Math.exp(-dt * rate);
    this.zoom *= Math.pow(this.want / this.zoom, ease(13)); this.near += ((this.onShip ? 1 : 0) - this.near) * ease(7); if (Math.abs(this.near - (this.onShip ? 1 : 0)) < 1e-3) this.near = this.onShip ? 1 : 0;
    this.mid.copy(r).multiplyScalar(this.near);
    const up = n.clone().normalize();
    if (this.held) { this.face.copy(this.held.face); up.copy(this.held.pole); } else this.face.copy(r).normalize().multiplyScalar(0.86).addScaledVector(up, 0.5 * (1 - smoothstep(1.1, 3, this.zoom) * (1 - this.near))).normalize();
    this.lean = Math.asin(clamp(this.face.dot(n) / n.length(), -1, 1));
    this.right.crossVectors(up, this.face).normalize(); this.up.crossVectors(this.face, this.right);
    if (this.held || this.fresh || this.glide < 1e-3) { this.glide = 0; this.fresh = false; }
    else {
      // on the way back: turn from what was shown towards the opening view
      this.glide *= 1 - ease(5); q1.setFromRotationMatrix(m4.makeBasis(this.right, this.up, this.face)); this.shown.slerpQuaternions(this.start, q1, 1 - this.glide);
      this.right.set(1, 0, 0).applyQuaternion(this.shown); this.up.set(0, 1, 0).applyQuaternion(this.shown); this.face.set(0, 0, 1).applyQuaternion(this.shown); return;
    }
    this.shown.setFromRotationMatrix(m4.makeBasis(this.right, this.up, this.face));
  }

  /** Take the mouse. told: hears what a double click did. */
  listen(el: HTMLElement, told: (t: string) => void) {
    let on = -1, x = 0, y = 0;
    el.addEventListener('pointerdown', (e) => { if (on >= 0) return; on = e.pointerId; x = e.clientX; y = e.clientY; el.setPointerCapture(on); });
    el.addEventListener('pointermove', (e) => { if (e.pointerId !== on) return; const dx = e.clientX - x, dy = e.clientY - y; x = e.clientX; y = e.clientY; if (dx || dy) this.drag(dx, dy); });
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) el.addEventListener(t, (e) => { if (e.pointerId === on) on = -1; });
    el.addEventListener('contextmenu', (e) => e.preventDefault()); // either button turns the globe
    el.addEventListener('wheel', (e) => { e.preventDefault(); this.scroll(e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY); }, { passive: false });
    el.addEventListener('dblclick', (e) => {
      const b = el.getBoundingClientRect(), hit = Math.hypot(e.clientX - b.left - this.ship[0], e.clientY - b.top - this.ship[1]) < 30;
      if (hit !== this.onShip) { this.onShip = hit; told(hit ? 'Following Starship' : 'Centred on the Earth'); }
    });
  }
}
