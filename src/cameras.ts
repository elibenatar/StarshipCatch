import { Matrix4, Vector3, type PerspectiveCamera } from 'three';
import type { Sim } from './sim/sim.ts';
import { TOWER } from './sim/tower.ts';
import { STACK } from './sim/ascent.ts';
import { DUNE_CAM, duneHeight } from './render/dunes.ts';
import { clamp, DEG, lerp, smoothstep, upAt } from './sim/world.ts';

export type CameraName = 'Chase' | 'Flap' | 'Onboard' | 'Ship' | 'Tower' | 'Ground' | 'Drone' | 'Payload' | 'Satellite';
const VIEWS: Record<'booster' | 'ship' | 'orbit', CameraName[]> = {
  orbit: ['Chase', 'Payload', 'Satellite', 'Flap', 'Onboard'],
  booster: ['Chase', 'Onboard', 'Ship', 'Tower', 'Ground', 'Drone'],
  ship: ['Chase', 'Flap', 'Onboard', 'Tower', 'Ground', 'Drone'],
};

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Straight down is allowed; straight up is not, since the ground is in the way. */
const LOW = -80 * DEG, TOP = 90 * DEG;

/**
 * Owns the view: a chase camera plus fixed and onboard shots.
 *
 * The chase camera frames the flight by itself until the mouse takes it. From then on it is a free camera: heading and
 * elevation are held against the horizon, whatever the vehicle does, until it is recentred.
 */
export class Cameras {
  index = 0;
  readonly pos = new Vector3();
  readonly fwd = new Vector3(0, 0, -1);
  /** Where the mouse has put the view, or null while the camera frames itself. */
  private free: { az: number; el: number } | null = null;
  /** The view as shown, which glides after the above. Headings run on past a full turn, so easing never goes the long way. */
  private vAz = 0; private vEl = 0.2;
  private was: Sim | null = null;
  private readonly lag = new Vector3();
  private tall = 0;
  private zoom = 1; private vZoom = 1; private orbiting = false;
  /** Lowest elevation that keeps the camera above ground. */
  private floor = LOW;
  private az = 0; private el = 0.2; private fresh = true;
  private shakeT = 0;
  /**
   * How much of the engines' and the air's shaking reaches the camera. The fixed cameras are on steady mounts. In a launch
   * it is all there off the pad and has nearly gone 20 seconds up, and backing the chase camera away calms it at any time.
   */
  private rattle(s: Sim) {
    if (this.name === 'Tower' || this.name === 'Ground' || this.name === 'Drone') return 0;
    return (s.stacked || s.ascending ? lerp(0.08, 1, smoothstep(20, 10, s.met)) : 1) * (this.name === 'Chase' ? Math.pow(Math.max(this.vZoom, 1), -1.5) : 1);
  }
  /** Heading the camera looks along, for view-relative steering. */
  viewAz = 0;

  constructor(el: HTMLElement) {
    let drag = false;
    el.addEventListener('pointerdown', (e) => { drag = true; el.setPointerCapture(e.pointerId); });
    el.addEventListener('contextmenu', (e) => e.preventDefault()); // either button turns the view
    el.addEventListener('pointerup', () => { drag = false; });
    el.addEventListener('pointercancel', () => { drag = false; });
    el.addEventListener('pointermove', (e) => {
      if (!drag || !this.orbiting) return;
      const f = this.free ??= { az: this.vAz, el: this.vEl };
      f.az += e.movementX * 0.0052;
      f.el = clamp(f.el + e.movementY * 0.0042, this.floor, TOP);
    });
    el.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom = clamp(this.zoom * Math.exp(e.deltaY * 0.0011), 0.35, 9); }, { passive: false });
  }
  private kind: 'booster' | 'ship' | 'orbit' = 'booster';
  /** Which satellite the satellite camera rides on. */
  private rider = -1;
  /** Set for Extreme, where the ground camera stands among real dunes. */
  dunes = false;
  /** With HUD Assist on, the chase camera looks along the path. */
  assist = false;
  get hull() { return this.name === 'Flap' || this.name === 'Ship' || this.name === 'Onboard' || this.name === 'Payload'; }
  get name(): CameraName { return VIEWS[this.kind][this.index]; }
  next(s: Sim) {
    this.index = (this.index + 1) % VIEWS[this.kind].length;
    if (this.name === 'Ship' && !this.shipNear(s)) this.index++;
    this.rider = (s.payload?.out.length ?? 0) - 1; if (this.name === 'Satellite' && this.rider < 0) this.index++;
  }
  /** The view from the departing ship only makes sense until it has gone. */
  private shipNear(s: Sim) { return s.stageClock < 60 && s.other.pos.distanceTo(s.pos) < 30000; }
  /** Hand the view back to the camera, which glides to its own framing. */
  recentre() { this.free = null; this.zoom = 1; }
  cut() { this.fresh = true; }
  reset() { this.index = 0; this.recentre(); this.cut(); }

  /** Heading and elevation the chase camera settles to in each phase of flight. */
  private auto(s: Sim): [number, number] {
    const [az, el] = this.plain(s), booster = s.spec.kind === 'booster';
    if (!this.assist || !s.separated || s.ascending || s.vs > 0 && s.alt > 20e3 || s.outcome !== 'flying') return [az, el];
    // look down the path in the fall, then ease out to see the arms over the top of the vehicle
    const h = s.pointAt(s.spec.catchY).y - TOWER.railY, fall = clamp(Math.asin(clamp(-s.vs / Math.max(s.speed, 1), 0, 1)) + 9 * DEG, 14 * DEG, 81 * DEG);
    const k = smoothstep(90, 650, h) * smoothstep(12, 60, s.speed), into = booster ? smoothstep(60e3, 40e3, s.alt) : 1;
    const heading = !booster && s.alt > 24e3 ? az - 26 * DEG : az;
    return [heading, lerp(el, lerp(38 * DEG, fall, k), into)];
  }
  private plain(s: Sim): [number, number] {
    if (s.ascending) return [34 * DEG, 11 * DEG];
    if (s.stageClock < 0) return [8 * DEG, lerp(2, 9, smoothstep(300, 9000, s.alt)) * DEG]; // from the south, leaning away to the right
    if (s.spec.kind === 'booster') {
      // side-on for staging and boostback, then from the sea looking in at the tower
      const k = s.vs < 0 || s.alt < 20e3 ? smoothstep(60e3, 30e3, s.alt) : 0;
      return [lerp(8, -90, k) * DEG, lerp(9, s.alt < 1500 ? lerp(5, 16, clamp(s.alt / 1500, 0, 1)) : 16, k) * DEG];
    }
    if (s.alt > 24e3) return [Math.atan2(s.vel.x, -s.vel.z) + 38 * DEG, 13 * DEG];
    const k = smoothstep(24e3, 14e3, s.alt);
    return [lerp(128, 270 - 24 * smoothstep(1200, 3500, s.alt), k) * DEG, lerp(13, s.alt < 1200 ? lerp(4, 20, clamp(s.alt / 1200, 0, 1)) : 20, k) * DEG];
  }

  /** dt runs with the flight; `hand` is the time by which the mouse is followed, which goes on in a pause. */
  update(s: Sim, cam: PerspectiveCamera, dt: number, menuOrbit = -1, hand = dt) {
    if (this.was && this.was !== s && !this.fresh && s.mate === this.was) {
      // carried over from one vehicle to the other: slide across instead of jumping
      this.lag.copy(this.was.pointAt(this.was.spec.length * 0.5)).sub(s.pointAt(s.spec.length * 0.46)); this.index = 0; if (this.lag.length() > 1500) this.lag.set(0, 0, 0);
    } else if (this.fresh) this.lag.set(0, 0, 0);
    // the same ship, turned from orbiting to landing: stay with the camera in use
    if (s.home && this.kind === 'orbit') this.index = Math.max(0, VIEWS.ship.indexOf(this.name));
    this.was = s; this.lag.multiplyScalar(Math.exp(-hand * 1.6));
    this.kind = s.ascending ? 'orbit' : s.spec.kind;
    if ((this.name === 'Ship' && !this.shipNear(s)) || (this.name === 'Satellite' && !s.payload?.out.length)) { this.index = 0; this.fresh = true; }
    const booster = s.spec.kind === 'booster', name = this.name;
    const up = upAt(s.pos);
    // take in the ship as well while it is on top, and close in on the booster as they part
    const tall = s.stacked ? 1 : 0; this.tall = this.fresh ? tall : this.tall + (tall - this.tall) * (1 - Math.exp(-hand * 0.8));
    const mid = s.pointAt(lerp(s.spec.length * (booster ? 0.5 : 0.46), STACK.length * 0.5, booster ? this.tall : 0), new Vector3()).add(this.lag);
    let fov = 46;
    let camUp = up.clone();
    const [az0, el0] = this.auto(s);
    const cut = this.fresh; this.fresh = false;
    if (cut) { this.az = az0; this.el = el0; }
    this.az = wrap(this.az + wrap(az0 - this.az) * Math.min(1, dt * 0.55));
    this.el += (el0 - this.el) * Math.min(1, dt * 0.55);
    const follow = cut ? 1 : 1 - Math.exp(-hand * (this.free ? 22 : 4));
    // nearest turn of the camera's own heading, or exactly what the mouse asked for
    const toAz = this.free ? this.free.az : this.vAz + wrap(this.az - this.vAz), toEl = this.free ? this.free.el : clamp(this.el, LOW, TOP);
    this.vAz += (toAz - this.vAz) * follow; this.vEl += (toEl - this.vEl) * follow;
    this.vZoom *= Math.pow(this.zoom / this.vZoom, cut ? 1 : 1 - Math.exp(-hand * 14));
    this.orbiting = menuOrbit < 0 && (name === 'Chase' || s.outcome === 'crashed');

    if (menuOrbit >= 0) {
      // slow drift on the sunlit side, framed so the tower stands clear of the menu column
      const a = 1.25 + Math.sin(menuOrbit * 0.03) * 0.5, r = 196;
      this.pos.set(14 + Math.sin(a) * r, 92 + Math.sin(menuOrbit * 0.05) * 12, Math.cos(a) * r);
      this.look(new Vector3(8 - Math.cos(a) * 15, 104, Math.sin(a) * 15), camUp, cam, 41);
      return;
    }

    if (name === 'Chase' || s.outcome === 'crashed') {
      const az = this.vAz, d = lerp(booster ? 138 : 112, 320, this.tall) * this.vZoom;
      // near the ground, stop at its surface instead of sinking in
      this.floor = s.alt < 5000 ? Math.max(LOW, Math.asin(clamp((3 - mid.y) / d, -1, 1))) : LOW;
      const el = Math.max(this.vEl, this.floor);
      const e = new Vector3(1, 0, 0).addScaledVector(up, -up.x).normalize(), n = new Vector3().crossVectors(up, e);
      const f = new Vector3().addScaledVector(n, Math.cos(az)).addScaledVector(e, Math.sin(az));
      this.pos.copy(mid).addScaledVector(f, -Math.cos(el) * d).addScaledVector(up, Math.sin(el) * d);
      // level by construction: the camera's own up leans over with it, so nothing special happens straight above
      camUp = up.clone().multiplyScalar(Math.cos(el)).addScaledVector(f, Math.sin(el));
      // aim a little low so the flight display does not cover the vehicle
      this.look(mid.addScaledVector(up, -0.075 * d), camUp, cam, fov, s, dt);
      this.viewAz = wrap(az);
    } else if (name === 'Flap' || name === 'Ship') {
      // out at the tip of a forward flap, looking back along the hull: belly below, Earth beyond
      const q = booster ? s.other.q : s.q, at = booster ? s.other.pos : s.pointAt(0, new Vector3());
      this.pos.set(-8.3, 44.6, 1.6).applyQuaternion(q).add(at);
      const to = new Vector3(booster ? -4.2 : -5.8, 0, booster ? 5.2 : 8.8).applyQuaternion(q).add(at);
      this.look(to, new Vector3(...(booster ? [0.35, 0, -1] : [0.75, 0, -0.65]) as [number, number, number]).applyQuaternion(q), cam, 80, s, dt);
      this.viewAz = wrap(this.vAz);
      cam.near = 0.25; cam.updateProjectionMatrix();
    } else if (name === 'Satellite') {
      // looking back at the ship over the top of a satellite, with the rest of the string following
      const o = s.payload!.out[Math.min(Math.max(this.rider, 0), s.payload!.out.length - 1)], away = new Vector3().subVectors(o.pos, mid).normalize();
      this.pos.copy(o.pos).addScaledVector(up, 1.5).addScaledVector(away, 5.2);
      this.look(mid.clone().addScaledVector(up, -0.04 * mid.distanceTo(this.pos)), camUp, cam, clamp(62 * this.vZoom, 16, 90), s, dt); this.viewAz = wrap(this.vAz); cam.near = 0.3; cam.updateProjectionMatrix();
    } else if (name === 'Payload') {
      // on the edge of a forward flap, looking down the back of the ship at the payload door
      this.pos.set(-6.4, 44.2, -6.8).applyQuaternion(s.q).add(s.pointAt(0, new Vector3()));
      this.look(new Vector3(-0.4, 29.5, -5.4).applyQuaternion(s.q).add(s.pointAt(0, new Vector3())), new Vector3(-0.35, 0.1, -1).applyQuaternion(s.q), cam, 74, s, dt);
      this.viewAz = wrap(this.vAz); cam.near = 0.25; cam.updateProjectionMatrix();
    } else if (name === 'Onboard') {
      const R = s.spec.radius;
      const local = booster ? new Vector3(-2.2, 60.5 - s.com, -(R + 2.7)) : new Vector3(-5.4, 41.5 - s.com, -4.6);
      const at = booster ? new Vector3(-0.6, 4 - s.com, -(R - 2.2)) : new Vector3(-3.6, 4 - s.com, -3.6);
      this.pos.copy(local.applyQuaternion(s.q)).add(s.pos);
      camUp = new Vector3(0, 0, -1).applyQuaternion(s.q);
      this.look(at.applyQuaternion(s.q).add(s.pos), camUp, cam, 74, s, dt);
      this.viewAz = wrap(this.vAz);
    } else {
      const spot = { Tower: new Vector3(10.6, 148.4, -6.6), Ground: new Vector3(DUNE_CAM.x, this.dunes ? duneHeight(DUNE_CAM.x, DUNE_CAM.z) + 1.9 : 5, DUNE_CAM.z), Drone: new Vector3(128, 152, 138) }[name as 'Tower' | 'Ground' | 'Drone'];
      this.pos.copy(spot);
      const d = mid.distanceTo(spot), size = lerp(s.spec.length, STACK.length, this.tall);
      fov = clamp((2 * Math.atan((size * (name === 'Tower' ? 1.1 : 1.5)) / 2 / d)) / DEG, 0.35, name === 'Tower' ? 78 : 52);
      if (name === 'Drone' && d < 420 && !s.stacked) { // take in the arms as well for a catch
         const k = smoothstep(420, 160, d); mid.lerp(new Vector3(14, 108, 0), k * 0.5); fov = lerp(fov, 46, k); }
      this.look(mid, this.level(mid.clone().sub(spot).normalize(), cut, dt), cam, fov * clamp(this.vZoom, 0.35, 2.5), s, dt);
      this.viewAz = Math.atan2(this.fwd.x, -this.fwd.z);
    }
  }

  private readonly held = new Vector3(0, 1, 0);
  /**
   * Which way is up for a fixed camera looking along f. Level, except when it looks nearly straight up or down, where level
   * swings right round as the vehicle goes over: there it keeps the roll it has, and eases back to level further on.
   */
  private level(f: Vector3, cut: boolean, dt: number): Vector3 {
    const y = Math.abs(f.y), flat = y > 0.9995 ? new Vector3(0, 0, -1) : new Vector3(0, 1, 0); flat.addScaledVector(f, -flat.dot(f)).normalize();
    const u = this.held.addScaledVector(f, -this.held.dot(f)); if (cut || u.length() < 0.05) return u.copy(flat);
    u.normalize(); const k = smoothstep(0.985, 0.75, y), off = Math.atan2(new Vector3().crossVectors(u, flat).dot(f), clamp(u.dot(flat), -1, 1));
    const step = off * (1 - Math.exp(-dt * 25 * k * k)), most = 0.6 * dt; // never faster than 35 degrees a second
    return u.applyAxisAngle(f, clamp(step, -most, most)).normalize();
  }

  private readonly m = new Matrix4();
  private look(at: Vector3, up: Vector3, cam: PerspectiveCamera, fov: number, s?: Sim, dt = 0) {
    this.fwd.copy(at).sub(this.pos).normalize();
    if (Math.abs(this.fwd.dot(up)) > 0.999) up = new Vector3(0, 0, -1);
    this.m.lookAt(new Vector3(), this.fwd, up);
    cam.quaternion.setFromRotationMatrix(this.m);
    if (s && s.outcome === 'flying') {
      // airframe and sound shake
      const k = this.rattle(s) * (clamp(s.thrust / 3.2e7, 0, 1) * 0.0016 * Math.min(1, s.air.rho * 2 + 0.25) + clamp(s.dynP / 1.5e5, 0, 1) * 0.0011);
      this.shakeT += dt * 38;
      const t = this.shakeT;
      cam.rotateX((Math.sin(t * 1.3) + Math.sin(t * 2.1 + 1)) * k); cam.rotateY((Math.sin(t * 1.7 + 2) + Math.sin(t * 0.9)) * k); cam.rotateZ(Math.sin(t * 1.1) * k * 0.6);
      this.fwd.set(0, 0, -1).applyQuaternion(cam.quaternion);
    }
    const d = at.distanceTo(this.pos);
    cam.near = clamp(d * 0.012, 0.35, 60); cam.far = Math.max(60000, d * 3);
    cam.fov = fov;
    cam.updateProjectionMatrix();
  }
}
