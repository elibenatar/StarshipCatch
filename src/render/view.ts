import { Color, DirectionalLight, type Material, type Mesh, Object3D, PointLight, Quaternion, SpotLight, Vector3 } from 'three';
import type { Pipeline } from './pipeline.ts';
import { buildBooster, buildShip, type VehicleModel } from './vehicles.ts';
import { Site } from './site.ts';
import { buildDunes } from './dunes.ts';
import { Steam } from './steam.ts';
import { Particles, Plasma, Plume } from './fx.ts';
import { RcsJets } from './rcs.ts';
import { Column, Mist } from './launch.ts';
import { Satellites } from './satellites.ts';
import { surf, ultraPatch } from './materials.ts';
import { lit, softShadows, ultraFor } from './ultra/materials.ts';
import { UltraPlasma, UltraPlume, Vapour } from './ultra/fx.ts';
import { apron, buildScorch } from './ultra/pad.ts';
import { BOOSTER, SHIP } from '../sim/specs.ts';
import type { Sim, SimEvent } from '../sim/sim.ts';
import { SHORELINE_X, clamp, DEG, lerp, R_EARTH, smoothstep } from '../sim/world.ts';
import { earthAxes, spin } from '../sim/orbit.ts';
import { TOWER } from '../sim/tower.ts';

export type TimeOfDay = 'dawn' | 'midday' | 'sunset' | 'night';
/** Sun (or moon) elevation and heading, brightness, and camera exposure on the ground. */
const LIGHT: Record<TimeOfDay, { el: number; az: number; power: number; exp: number; night: number }> = {
  dawn: { el: 8, az: 112, power: 21, exp: 0.78, night: 0 },
  midday: { el: 50, az: 165, power: 21, exp: 0.36, night: 0 },
  sunset: { el: 6, az: 247, power: 21, exp: 0.85, night: 0 },
  night: { el: 38, az: 205, power: 0.2, exp: 5.6, night: 1 },
};

/** A clear winter afternoon, as in the footage Extreme is matched to: low sun over the flats to the south-west. */
const CLEAR_AFTERNOON = { el: 25, az: 230, power: 21, exp: 0.42, night: 0 };

const Y = new Vector3(0, 1, 0);
const a1 = new Vector3(), a2 = new Vector3(), a3 = new Vector3(), q1 = new Quaternion(), q2 = new Quaternion();
const rnd = (s = 1) => (Math.random() * 2 - 1) * s;

export class View {
  readonly site = new Site();
  readonly particles: Particles;
  private readonly jets: RcsJets;
  private readonly column: Column;
  private readonly mist: Mist;
  private readonly sats = new Satellites();
  readonly origin = new Vector3();
  private readonly booster = buildBooster();
  private readonly ship = buildShip();
  private readonly boosterPlume: Plume;
  private readonly shipPlume: Plume;
  private readonly plasma: Plasma;
  private readonly sunLight = new DirectionalLight(0xffffff, 1);
  private readonly fire = new PointLight(0xffb27a, 0, 0, 2);
  private readonly floods: SpotLight[] = [];
  tod: TimeOfDay = 'dawn';
  private extreme = false;
  private ultra = false;
  /** Built the first time Ultra is chosen. */
  private uFx: { booster: UltraPlume; ship: UltraPlume; plasma: UltraPlasma; vapour: Vapour } | null = null;
  private dunes: ReturnType<typeof buildDunes> | null = null;
  private scorch: Mesh | null = null;
  private readonly steamStd = new Steam();
  /** Ultra has room for more puffs, for the jet that hugs the ground all round the mount. */
  private steamMax: Steam | null = null;
  get steam() { return this.ultra && this.steamMax ? this.steamMax : this.steamStd; }
  /** The active camera is bolted to a vehicle. */
  hullCam = false;
  private wasLit = false; private after = 0; private linger = 0;
  private acc = { dust: 0, rcs: 0, stage: 0, vent: 0, burn: 0, jet: 0, jet2: 0, grit: 0, ember: 0 };
  private burnT = 0;
  private readonly crashPos = new Vector3();
  private crashWater = false;
  time = 0;

  constructor(readonly pipe: Pipeline) {
    const { scene, fx, fxu } = pipe;
    scene.add(this.site.group, this.booster.root, this.ship.root, this.sats.group);
    this.boosterPlume = new Plume(BOOSTER.engines, fxu, [1.0, 2.45, 4.02]);
    this.shipPlume = new Plume(SHIP.engines, fxu, [1.0, 2.95, 0]);
    this.plasma = new Plasma(fxu);
    this.particles = new Particles(4000, fxu);
    this.jets = new RcsJets(fxu, this.particles.m.uniforms);
    this.column = new Column(fxu, this.particles.m.uniforms); this.mist = new Mist(fxu, this.particles.m.uniforms);
    pipe.u.tSteam.value = this.steamStd.tex;
    const ax = earthAxes(); pipe.u.uPole.value.copy(ax.north); pipe.u.uLon0.value.copy(ax.lon0); pipe.u.uLon90.value.copy(ax.lon90);
    scene.add(this.site.far);
    fx.add(this.boosterPlume.mesh, this.shipPlume.mesh, this.plasma.mesh, this.particles.mesh, this.jets.mesh, this.column.mesh, this.mist.mesh);
    const L = this.sunLight;
    L.castShadow = true; L.shadow.normalBias = 0.12; L.shadow.bias = -0.0002; L.shadow.radius = 2.5;
    const c = L.shadow.camera; c.left = c.bottom = -135; c.right = c.top = 135; c.near = 10; c.far = 900;
    scene.add(L, L.target, this.fire);
    for (const [x, z] of [[78, -62], [78, 62], [-30, 74]]) {
      const s = new SpotLight(0xffe6c0, 0, 0, 0.72, 0.8, 2);
      s.userData.at = new Vector3(x, 14, z); s.target = new Object3D();
      scene.add(s, s.target); this.floods.push(s);
    }
  }

  /** The whole Earth is on show, for a flight that leaves. */
  globe = false;
  /** Mission time at which the sun stands where the chosen time of day puts it: launch, or the landing when that is the whole flight. */
  epoch = 0;
  /** Out in orbit day and night come and go; null while the time of day is the one chosen on the menu. */
  private orbitNight: boolean | null = null;
  private orbitSky(s: Sim) {
    const l = LIGHT[this.tod], e = l.el * DEG, a = l.az * DEG, sun = new Vector3(Math.cos(e) * Math.sin(a), Math.sin(e), -Math.cos(e) * Math.cos(a));
    if (this.extreme && this.tod === 'midday') { const c = CLEAR_AFTERNOON; sun.set(Math.cos(c.el * DEG) * Math.sin(c.az * DEG), Math.sin(c.el * DEG), -Math.cos(c.el * DEG) * Math.cos(c.az * DEG)); }
    if (l.night) sun.negate(); // a full moon stands opposite the sun
    const turn = spin(this.epoch - Math.max(s.met, 0)); sun.applyAxisAngle(turn.axis, turn.angle);
    // from up here the sun stays in sight until well below the level
    const k = R_EARTH / (R_EARTH + Math.max(s.alt, 0)), dark = sun.dot(s.up) < -Math.sqrt(1 - k * k) - 0.015;
    if (dark !== this.orbitNight) { this.orbitNight = dark; this.pipe.cutHistory(); }
    // the open ocean and the tropics are cloudier than a launch day on the coast
    this.pipe.u.uCover.value = lerp({ calm: 0.36, breezy: 0.45, strong: 0.55 }[s.wind.level], 0.395, smoothstep(4e5, 2e6, Math.hypot(s.pos.x, s.pos.y, s.pos.z)));
    this.pipe.sun.copy(dark ? sun.negate() : sun); this.pipe.sunIntensity = dark ? LIGHT.night.power * lerp(1, 0.35, smoothstep(70e3, 180e3, s.alt)) : LIGHT.midday.power; // darker up here, so the towns show
  }

  private get look() { if (this.orbitNight !== null) return this.orbitNight ? LIGHT.night : this.tod === 'night' ? LIGHT.midday : LIGHT[this.tod];
    return this.extreme && this.tod === 'midday' ? CLEAR_AFTERNOON : LIGHT[this.tod]; }

  /** Extreme swaps in the heavier effects; everything else is shared. */
  setExtreme(on: boolean) {
    if (on !== this.extreme) {
      this.extreme = on;
      for (const f of [this.boosterPlume, this.shipPlume, this.particles, this.jets, this.column, this.mist]) f.setExtreme(on);
      this.steam.clear();
      this.setTime(this.tod);
    }
    if (on && !this.dunes) { this.dunes = buildDunes(); this.site.group.add(this.dunes); }
  }

  /** Ultra builds on Extreme with its own hull materials, shadows and effects. */
  setUltra(on: boolean) {
    if (on === this.ultra) return;
    this.ultra = on;
    ultraPatch.fn = on ? softShadows : null; this.particles.setUltra(on);
    const swap = (o: Object3D) => {
      const m = o as Mesh; if (!m.isMesh) return;
      const std = (m.userData.std ?? m.material) as Material;
      if (std.userData?.hull) { m.userData.std = std; m.material = on ? ultraFor(std.userData.hull) : std; }
      else std.needsUpdate = true; // recompile with or without the soft shadows
    };
    for (const r of [this.booster.root, this.ship.root, this.site.group, this.site.far, this.sats.group]) r.traverse(swap);
    if (on) this.steamMax ??= new Steam(440);
    this.steam.clear(); this.pipe.u.tSteam.value = this.steam.tex;
    if (on && !this.scorch) { this.scorch = buildScorch(); this.site.group.add(this.scorch); }
    if (this.scorch) this.scorch.visible = on;
    if (on && !this.uFx) {
      const f = this.pipe.fxu;
      this.uFx = { booster: new UltraPlume(BOOSTER.engines, f, [1.0, 2.45, 4.02]), ship: new UltraPlume(SHIP.engines, f, [1.0, 2.95, 0]), plasma: new UltraPlasma(f), vapour: new Vapour(f) };
      this.pipe.fx.add(...Object.values(this.uFx).map((x) => x.mesh));
    }
    for (const o of [this.boosterPlume, this.shipPlume, this.plasma, ...(this.uFx ? Object.values(this.uFx) : [])]) o.mesh.visible = false;
    if (!on) this.pipe.scene.environmentIntensity = 1;
    const L = this.sunLight.shadow;
    L.normalBias = on ? 0.05 : 0.12; this.shadowBox(135);
  }

  private box = 135;
  private shadowBox(half: number) {
    if (half === this.box) return;
    this.box = half;
    const c = this.sunLight.shadow.camera; c.left = c.bottom = -half; c.right = c.top = half; c.updateProjectionMatrix();
  }

  /** Per-frame state only Ultra reads. */
  private ultraFrame(s: Sim, base: Vector3, camRel: Vector3, space: number, night: number) {
    const post = this.pipe.post!, booster = s.spec.kind === 'booster', air = clamp(s.air.rho / 1.2, 0, 1);
    const nearTower = Math.hypot(s.pos.x, s.pos.z) < 500 && s.pos.y < 700, together = booster && s.other.pos.distanceTo(s.pos) < 260;
    this.shadowBox(nearTower || together ? 135 : 47);
    lit.uPxK.value = Math.min(1, this.pipe.mip.value / 0.8);
    lit.uShSpan.value = this.box * 2; lit.uShFrame.value = (lit.uShFrame.value + 1) % 64;
    // a bare sun casts hard shadows; haze around it widens the light as the air thickens
    lit.uShSoft.value = 1 + 1.5 * air;
    post.space = space;
    // earthshine and moonlit cloud: enough fill to read the shape of the shaded side
    this.pipe.scene.environmentIntensity = night ? 2.6 : lerp(1, 1.5, space);
    post.movers.length = 0;
    if (s.outcome !== 'crashed') post.movers.push({ base: base.clone(), q: s.q, length: s.spec.length });
    if (booster && this.ship.root.visible) post.movers.push({ base: this.ship.root.position.clone(), q: s.other.q, length: SHIP.length });
    // the engines light the hull; the air heats it
    const pw = s.thrust / 8e6, x = this.uFx!, jet = night ? 0.12 : 1;
    lit.uJet.value.set(1, 0.62, 0.42).multiplyScalar(Math.sqrt(Math.max(pw, 0)) * 4.2 * jet);
    const aero = booster ? smoothstep(28e3, 75e3, s.dynP) * smoothstep(700, 1150, s.speed) : 0;
    lit.uAero.value += (aero - lit.uAero.value) * 0.02;
    // sunlight on everything the vehicle trails
    const sl = this.pipe.sunAt(s.pos, new Vector3());
    for (const [o, q] of [[x.booster, s.q], [x.ship, booster ? s.other.q : s.q], [x.plasma, s.q], [x.vapour, s.q]] as const) o.sun(sl, this.pipe.sun, q);
    // moist air condenses round the fins near the speed of sound, and in their tip vortices when pulling hard
    const wet = smoothstep(9000, 2500, s.alt) * (s.outcome === 'flying' && booster ? 1 : 0), m = s.mach;
    const cone = wet * smoothstep(0.86, 0.97, m) * smoothstep(1.22, 1.04, m), trail = wet * smoothstep(9e3, 30e3, s.dynP) * 0.8;
    x.vapour.update(cone, trail, a2.copy(sl).multiplyScalar(0.035).add(a3.set(0.25, 0.4, 0.62).multiplyScalar(night ? 0.02 : 1)), base, s.q, camRel);
    // hot gas shimmers only where there is air to bend the light through
    const down = a1.copy(Y).applyQuaternion(s.q).negate(), sh = post.shimmer;
    sh.k = s.thrust > 0 && s.outcome === 'flying' ? smoothstep(0.05, 0.4, air) : 0;
    sh.from.copy(base); sh.to.copy(base).addScaledVector(down, 95); sh.r0 = 3; sh.r1 = 11;
  }

  setTime(t: TimeOfDay) {
    this.tod = t; this.orbitNight = null;
    const l = this.look, e = l.el * DEG, a = l.az * DEG;
    this.pipe.sun.set(Math.cos(e) * Math.sin(a), Math.sin(e), -Math.cos(e) * Math.cos(a));
    this.pipe.sunIntensity = l.power;
    this.pipe.cutHistory();
  }

  setShadow(size: number) {
    const s = this.sunLight.shadow;
    if (s.mapSize.x === size) return;
    s.mapSize.set(size, size); s.map?.dispose(); s.map = null;
  }

  reset(s: Sim) {
    apron.uBurn.value = 0.75; apron.uWet.value = apron.uHotPad.value = 0;
    this.particles.clear(); this.steam.clear(); this.jets.fit(s.spec.kind); this.burnT = 0; this.after = 0; this.wasLit = false; this.linger = 0;
    this.acc = { dust: 0, rcs: 0, stage: 0, vent: 0, burn: 0, jet: 0, jet2: 0, grit: 0, ember: 0 };
    surf.uScorch.value = s.spec.kind === 'booster' ? 0.55 : 0.3;
    this.weather(s);
  }

  /** The cloud that goes with the wind. */
  weather(s: Sim) {
    this.pipe.u.uCover.value = { calm: this.extreme ? 0.35 : 0.36, breezy: 0.45, strong: 0.55 }[s.wind.level];
  }

  /** Carry on with another vehicle from the same flight. */
  follow(s: Sim) { this.jets.fit(s.spec.kind); this.after = 0; this.wasLit = false; }

  /** Build every shader before play starts. */
  prime() {
    const all = [this.booster.root, this.ship.root, this.sats.group, this.site.group, this.boosterPlume.mesh, this.shipPlume.mesh, this.plasma.mesh, this.particles.mesh, this.jets.mesh, this.column.mesh, this.mist.mesh, ...(this.ultra && this.uFx ? Object.values(this.uFx).map((x) => x.mesh) : [])];
    const was = all.map((o) => o.visible);
    all.forEach((o) => { o.visible = true; });
    this.pipe.renderer.compile(this.pipe.scene, this.pipe.camera);
    this.pipe.renderer.compile(this.pipe.fx, this.pipe.camera);
    all.forEach((o, i) => { o.visible = was[i]; });
  }

  /** Effects that fire once. */
  event(e: SimEvent, s: Sim) {
    if (e.type === 'separation') for (let i = 0; i < 70; i++) this.stagePuff(s, 1);
    if (e.type === 'crash') { this.crashPos.copy(e.pos); this.crashWater = e.water; this.burnT = 14; this.explode(e.pos, e.vel, e.water); }
    if (e.type === 'splash') this.splash(e.pos, 1);
  }

  private stagePuff(s: Sim, k: number) {
    const base = s.pointAt(s.spec.length - 2, new Vector3());
    const a = Math.random() * 6.283;
    const dir = a1.set(Math.sin(a), rnd(0.35), Math.cos(a)).applyQuaternion(s.q);
    this.particles.emit({
      pos: base.addScaledVector(dir, 4.6), vel: dir.clone().multiplyScalar(this.extreme ? 7 + Math.random() ** 3 * 46 : 60 + Math.random() * 90).add(s.vel),
      ...(this.ultra
        ? { size: 0.8, grow: 13, life: 0.14 + Math.random() * 0.34, color: [0.5, 0.3, 0.2] as [number, number, number], alpha: 0.42 * k, heat: 1.0, cool: 2.2, drag: 0 }
        : this.extreme
        ? { size: 0.9, grow: 9, life: 0.25 + Math.random() * 0.4, color: [0.5, 0.3, 0.2] as [number, number, number], alpha: 0.55 * k, heat: 0.86, cool: 1.5, drag: 0 }
        : { size: 1.6, grow: 34, life: 0.7 + Math.random() * 0.5, color: [0.6, 0.6, 0.66] as [number, number, number], alpha: 0.10 * k, heat: 0.72, cool: 3, drag: 0 }),
    });
    if (this.extreme && Math.random() < 0.35) this.particles.emit({ pos: base.clone(), vel: dir.clone().multiplyScalar(26 + Math.random() * 40).add(s.vel), size: 2, grow: 17, life: 1.1 + Math.random(), color: [0.9, 0.92, 0.97], alpha: 0.10 * k, drag: 0 });
  }

  private explode(at: Vector3, vel: Vector3, water: boolean) {
    const P = this.particles, drift = a2.copy(vel).multiplyScalar(0.12);
    for (let i = 0; i < 240; i++) {
      const d = new Vector3(rnd(), rnd() * 0.8 + 0.35, rnd()).normalize(), sp = 18 + Math.random() ** 2 * 120;
      P.emit({ pos: at.clone().addScaledVector(d, Math.random() * 16), vel: d.multiplyScalar(sp).add(drift), size: 5 + Math.random() * 8, grow: 9 + Math.random() * 10, life: 2.2 + Math.random() * 3, color: [0.09, 0.08, 0.075], alpha: 0.9, heat: 1.05, cool: 0.75 + Math.random() * 0.7, drag: 1.5, rise: 7 });
    }
    for (let i = 0; i < 130; i++) {
      const d = new Vector3(rnd(), rnd() * 0.5 + 0.5, rnd()).normalize();
      P.emit({ pos: at.clone().addScaledVector(d, Math.random() * 22), vel: d.multiplyScalar(10 + Math.random() * 34).add(drift), size: 10 + Math.random() * 12, grow: 6 + Math.random() * 6, life: 9 + Math.random() * 13, color: [0.11, 0.105, 0.10], alpha: 0.75, heat: 0.5, cool: 1.2, drag: 0.8, rise: 5 });
    }
    for (let i = 0; i < 160; i++) {
      const d = new Vector3(rnd(), rnd() + 0.45, rnd()).normalize();
      P.emit({ pos: at.clone(), vel: d.multiplyScalar(40 + Math.random() * 130).add(drift), size: 0.5 + Math.random() * 0.9, grow: 0, life: 2 + Math.random() * 4, color: [0.12, 0.11, 0.1], alpha: 1, heat: 1.1, cool: 0.35, drag: 0.25, rise: -9.8 });
    }
    if (water) this.splash(at, 1.6);
  }

  private splash(at: Vector3, k: number) {
    for (let i = 0; i < 260 * k; i++) {
      const a = Math.random() * 6.283, r = 4 + Math.random() * 14, up = 12 + Math.random() * 46 * k;
      this.particles.emit({ pos: new Vector3(at.x + Math.sin(a) * r, 1, at.z + Math.cos(a) * r), vel: new Vector3(Math.sin(a) * (4 + Math.random() * 16), up, Math.cos(a) * (4 + Math.random() * 16)), size: 2 + Math.random() * 4, grow: 5, life: 3 + Math.random() * 4, color: [0.85, 0.9, 0.93], alpha: 0.55, drag: 0.5, rise: -9.8 });
    }
  }

  /** Keep the wreck burning and the pad smoking. */
  private aftermath(dt: number) {
    if (this.burnT <= 0) return;
    this.burnT -= dt; this.acc.burn += dt * (this.crashWater ? 14 : 34);
    while (this.acc.burn > 1) {
      this.acc.burn--;
      const p = new Vector3(this.crashPos.x + rnd(16), Math.max(this.crashWater ? 1 : 2, Math.min(this.crashPos.y - 30, 4)), this.crashPos.z + rnd(16));
      this.particles.emit({ pos: p, vel: new Vector3(rnd(3), 9 + Math.random() * 9, rnd(3)), size: 4 + Math.random() * 5, grow: 4.5, life: 6 + Math.random() * 6, color: this.crashWater ? [0.75, 0.78, 0.8] : [0.08, 0.075, 0.07], alpha: 0.6, heat: this.crashWater ? 0.2 : 0.95, cool: 0.9, drag: 0.5, rise: 5 });
    }
  }

  /** Thruster jets, and in thick air the haze they leave behind. */
  private thrusters(s: Sim, dt: number, base: Vector3, camRel: Vector3) {
    const able = s.rcs && s.prop > 0 && s.outcome === 'flying', fade = 1 - smoothstep(9e3, 16e3, s.dynP), thin = Math.min(1, s.air.rho / 1.2);
    const want = new Vector3(); if (able) want.copy(s.jets).multiplyScalar(fade);
    this.acc.rcs += dt * 16 * smoothstep(0.1, 0.5, thin); const puffs = Math.floor(this.acc.rcs); this.acc.rcs -= puffs;
    this.jets.update(want, base, s.q, camRel, s.air.p, a3.copy(s.va).negate(), s.dynP, dt, (p, d, f) => {
      for (let i = 0; i < puffs; i++) this.particles.emit({ pos: p.clone().add(this.origin).addScaledVector(d, 3 + Math.random() * 3), vel: d.clone().multiplyScalar(16 + rnd(4)).add(s.vel).add(new Vector3(rnd(2), rnd(2), rnd(2))), size: 0.55, grow: 3.2, life: 0.7 + Math.random() * 0.5, color: [0.95, 0.97, 1], alpha: 0.13 * f, drag: 2.6 * thin });
    });
  }

  private emitters(s: Sim, dt: number) {
    const P = this.particles;
    // hot-staging fire venting through the truss
    if (s.spec.kind === 'booster' && !s.separated && s.stageClock > 0.6) { this.acc.stage += dt * (this.ultra ? 300 : 150) * smoothstep(0.6, 1.6, s.stageClock); while (this.acc.stage > 1) { this.acc.stage--; this.stagePuff(s, 0.8); } }
    // exhaust striking the pad or the sea
    const base = s.pointAt(0, a3), low = base.y;
    const atPad = this.extreme && Math.hypot(base.x - TOWER.catchX, base.z) < 190;
    if (atPad) this.padSteam(s, low, dt);
    if (s.thrust > 0 && low < 190 && Math.abs(base.x) < 60000 && !atPad) {
      const down = a1.copy(Y).applyQuaternion(s.q).negate();
      const k = smoothstep(190, 40, low) * clamp(s.thrust / 8e6, 0.25, 2);
      const x = base.x + (down.x / Math.max(-down.y, 0.4)) * low, z = base.z + (down.z / Math.max(-down.y, 0.4)) * low;
      const sea = x > SHORELINE_X;
      this.acc.dust += dt * 95 * k;
      while (this.acc.dust > 1) {
        this.acc.dust--;
        const big = s.stacked, a = big ? (Math.random() < 0.5 ? 0 : Math.PI) + rnd(1.0) : Math.random() * 6.283, sp = (26 + Math.random() * (big ? 80 : 46)) * Math.sqrt(k), steam = sea || Math.random() < 0.55;
        P.emit({ pos: new Vector3(x + Math.sin(a) * 7, 1.5 + Math.random() * 5, z + Math.cos(a) * 7), vel: new Vector3(Math.sin(a) * sp, 2 + Math.random() * 9, Math.cos(a) * sp), size: (4 + Math.random() * 4) * (big ? 2.2 : 1), grow: 6 + Math.random() * 7, life: (4 + Math.random() * 5) * (big ? 2 : 1), color: steam ? [0.86, 0.85, 0.84] : [0.50, 0.42, 0.33], alpha: big ? 0.2 : 0.34, drag: big ? 0.6 : 0.95, rise: big ? 5 + Math.random() * 6 : 1.7 });
      }
    }
    // cold vapour from the vents after the catch, and while falling
    const vent = s.outcome === 'caught' ? 14 : s.lit === 0 && s.speed < 60 ? 9 : 0;
    this.acc.vent += dt * vent;
    while (this.acc.vent > 1) {
      this.acc.vent--;
      const sd = Math.random() < 0.5 ? 1 : -1, hy = s.spec.kind === 'booster' ? (Math.random() < 0.5 ? 1.5 : 45) : 2;
      const dir = new Vector3(sd * 0.5, 0, -0.86).applyQuaternion(s.q);
      P.emit({ pos: s.pointAt(hy, new Vector3()).addScaledVector(dir, 4.8), vel: dir.clone().multiplyScalar(7 + Math.random() * 6).add(s.vel), size: 0.8, grow: 3.4, life: 2.6 + Math.random() * 1.6, color: [0.93, 0.95, 0.97], alpha: 0.26, drag: 1.4, rise: -0.7 });
    }
  }

  /** Water from the deck and exhaust in the trench: two great billows, one out of each side of the mount. */
  private padSteam(s: Sim, low: number, dt: number) {
    const huge = s.stacked && s.lit > 12 ? smoothstep(520, 160, low) : 0;
    if (huge > 0) this.liftoffCloud(huge, dt);
    const k = s.thrust > 0 ? clamp(s.thrust / 8e6, 0.35, 1.7) * smoothstep(420, 120, low) : 0;
    this.linger = k > 0.05 ? 1 : Math.max(0, this.linger - dt / 6);
    const rate = Math.max(k * 10, this.linger * 3.5);
    this.acc.dust += dt * rate;
    const mx = TOWER.catchX + 1, st = this.steam;
    st.wind.set(s.windV.x, 0, s.windV.z).multiplyScalar(0.55);
    while (this.acc.dust > 1) {
      this.acc.dust--;
      const side = Math.random() < 0.5 ? 0 : Math.PI, a = side + (Math.random() + Math.random() - 1) * 1.0, r = Math.random();
      const sp = (20 + 34 * r) * Math.sqrt(Math.max(k, 0.3)), sx = Math.sin(a), sz = Math.cos(a);
      st.emit(mx + sx * 13, 5 + Math.random() * 7, sz * 14, sx * sp, 2 + Math.random() * 4, sz * sp, 6 + 3 * Math.random(), 3.0 + 2.2 * Math.random(), 17 + 13 * Math.random(), 0.85 + 0.5 * Math.random(), 0.25 + 0.75 * Math.random());
      // a low skirt that stays on the ground and feeds the columns
      if (Math.random() < 0.8) st.emit(mx + sx * 20 + rnd(16), 5, sz * 26 + rnd(16), sx * sp * 1.1 + rnd(12), 0, sz * sp * 1.1, 7, 2.4, 18, 0.8, 0.2);
    }
    if (this.ultra) this.padJet(k, dt, mx);
  }

  /** All the engines at once: the trench throws a wall of cloud out of each end that turns and climbs past the tower. */
  private liftoffCloud(k: number, dt: number) {
    const mx = TOWER.catchX + 1; this.acc.jet2 += dt * 15 * k;
    while (this.acc.jet2 > 1) {
      this.acc.jet2--;
      const side = Math.random() < 0.5 ? 0 : Math.PI, a = side + (Math.random() + Math.random() - 1) * 0.75, sx = Math.sin(a), sz = Math.cos(a), r = Math.random(), sp = 70 + 105 * r;
      this.steam.emit(mx + sx * 22, 9 + Math.random() * 8, sz * 26, sx * sp, 2, sz * sp, 12 + 5 * Math.random(), 8 + 4 * Math.random(), 22 + 12 * Math.random(), 1.3, 2.0 + 2.6 * Math.random());
    }
  }

  /** Ultra: the wall jet. Exhaust that meets the deck turns and runs out flat in every direction, carrying dust, grit and spray. */
  private padJet(k: number, dt: number, mx: number) {
    apron.uBurn.value = Math.min(1, apron.uBurn.value + dt * k * 0.05); apron.uWet.value += ((k > 0.05 ? 1 : 0.7) * Math.min(1, apron.uWet.value + 0.3) - apron.uWet.value) * Math.min(1, dt * 0.25) * (k > 0.05 || apron.uWet.value > 0.2 ? 1 : 0);
    apron.uHotPad.value += (clamp(k, 0, 1) - apron.uHotPad.value) * Math.min(1, dt * (k > 0.05 ? 1.2 : 0.35));
    if (k < 0.05) return;
    this.acc.jet += dt * 13 * k; this.acc.grit += dt * 60 * k;
    while (this.acc.jet > 1) {
      this.acc.jet--;
      const a = Math.random() * 6.283, sx = Math.sin(a), sz = Math.cos(a), sp = (46 + 34 * Math.random()) * Math.sqrt(k);
      this.steam.emit(mx + sx * 17, 2.5, sz * 17, sx * sp, 0, sz * sp, 3.6, 5.2, 5 + 4 * Math.random(), 0.42, 0.03);
      // dust off the flats at the edge of the apron
      if (Math.random() < 0.7) this.particles.emit({ pos: new Vector3(mx + sx * (52 + rnd(16)), 1.5, sz * (52 + rnd(16))), vel: new Vector3(sx * sp * 0.55, 1.5 + Math.random() * 3, sz * sp * 0.55), size: 5, grow: 7, life: 4 + 3 * Math.random(), color: [0.52, 0.43, 0.32], alpha: 0.16, drag: 0.9, rise: 0.8 });
    }
    while (this.acc.grit > 1) {
      this.acc.grit--;
      const a = Math.random() * 6.283, sx = Math.sin(a), sz = Math.cos(a), sp = 30 + 70 * Math.random() ** 2, hot = Math.random() < 0.25;
      this.particles.emit({ pos: new Vector3(mx + sx * 13, 3 + Math.random() * 4, sz * 13), vel: new Vector3(sx * sp, 3 + Math.random() * 17, sz * sp), size: 0.07 + Math.random() * 0.16, grow: 0, life: 1.2 + Math.random() * 1.8, color: [0.10, 0.09, 0.08], alpha: 1, heat: hot ? 0.95 : 0, cool: 0.8, drag: 0.35, rise: -9.8 });
    }
  }

  /** Ultra: glowing flakes torn from the heat shield, streaming back in the wake. */
  private embers(s: Sim, dt: number) {
    const hot = clamp(s.heat, 0, 1); if (hot < 0.35 || s.outcome !== 'flying') return;
    this.acc.ember += dt * 26 * (hot - 0.3);
    const f = a1.copy(s.va).normalize(), body = new Vector3();
    while (this.acc.ember > 1) {
      this.acc.ember--;
      const y = Math.random() * 46, sd = Math.random() < 0.5 ? -1 : 1;
      body.set(sd * 4.6, y - s.com, 0.6).applyQuaternion(s.q).add(s.pos);
      this.particles.emit({ pos: body.clone(), vel: s.vel.clone().addScaledVector(f, -(60 + Math.random() * 150)).add(new Vector3(rnd(9), rnd(9), rnd(9))), size: 0.05 + 0.09 * Math.random(), grow: 0, life: 0.25 + Math.random() * 0.5, color: [0.2, 0.1, 0.05], alpha: 1, heat: 0.9 + 0.3 * Math.random(), cool: 2.2, drag: 0 });
    }
  }

  /** Place everything for this frame. cam is the camera in the tower frame. */
  update(s: Sim, dt: number, cam: Vector3, fwd: Vector3) {
    this.time += dt;
    this.pipe.setGlobe(this.globe); if (s.ascending || s.home) this.orbitSky(s);
    const P = this.pipe, u = P.u, booster = s.spec.kind === 'booster';
    this.origin.copy(s.pos);
    const O = this.origin, camRel = new Vector3().copy(cam).sub(O);
    const gone = s.outcome === 'crashed';

    // models
    const near = Math.hypot(cam.x, cam.y, cam.z);
    this.site.group.visible = near < 90000;
    this.site.group.position.copy(O).negate();
    if (this.dunes) this.dunes.visible = this.extreme && cam.y < 45 && Math.hypot(cam.x - 255, cam.z - 985) < 700;
    this.site.far.position.copy(O).negate(); this.site.far.visible = near < 60000;
    this.site.update(s.tower);
    const own: VehicleModel = booster ? this.booster : this.ship;
    const base = s.pointAt(0, new Vector3()).sub(O);
    own.root.visible = !gone;
    own.root.position.copy(base); own.root.quaternion.copy(s.q);
    own.root.userData.nose = a1.copy(Y).applyQuaternion(s.q).clone();
    own.update(s);
    const otherD = booster ? s.other.pos.distanceTo(cam) : 0;
    if (booster) {
      this.ship.root.visible = otherD < 60000;
      this.ship.root.position.copy(s.other.pos).sub(O); this.ship.root.quaternion.copy(s.other.q);
      this.ship.root.userData.nose = Y; this.ship.update(s);
    } else {
      const m = s.mate, d = m ? m.pos.distanceTo(cam) : 1e9; this.booster.root.visible = d < 60000 && m!.outcome !== 'crashed';
      if (m && this.booster.root.visible) { this.booster.root.position.copy(m.pointAt(0, new Vector3())).sub(O); this.booster.root.quaternion.copy(m.q); this.booster.update(m); }
    }

    this.sats.update(s, O);

    // hull state: heat, scorching, and the direction the air is coming from
    surf.uChar.value = booster ? 0 : s.ascending ? 0.04 : s.home ? 0.04 + 0.96 * smoothstep(72e3, 42e3, s.alt) : 0.12 + 0.88 * smoothstep(60e3, 40e3, s.alt);
    surf.uPlasma.value = booster || gone ? 0 : clamp(s.heat, 0, 1) ** 2 * (this.look.night ? 0.1 : 0.7);
    if (!booster) surf.uFlowB.value.copy(s.va).normalize().applyQuaternion(q2.copy(s.q).invert());
    surf.uFrost.value = booster ? 1 : 0;
    const full = booster && s.propStart > 1e6 ? smoothstep(0.02, 0.35, s.prop / s.propStart) : 0; surf.uLoaded.value = full;

    // leftover propellant burns lazily below the engines for a few seconds after shutdown
    const lit = s.lit > 0;
    if (this.wasLit && !lit && !gone && s.air.rho > 0.4) this.after = 1;
    if (lit || gone) this.after = 0;
    this.wasLit = lit; this.after = Math.max(0, this.after - dt / 6.5);

    // plumes
    const press = s.air.p, lv = s.engines.map((e) => (gone ? 0 : e.level));
    const steps = P.q.plume;
    q1.copy(s.q).multiply(q2.setFromAxisAngle(a1.set(1, 0, 0), s.gimbal.x * s.spec.gimbalMax * 0.9)).multiply(q2.setFromAxisAngle(a1.set(0, 0, 1), s.gimbal.z * s.spec.gimbalMax * 0.9));
    const facing = s.va.length() > 1 ? -a1.copy(Y).applyQuaternion(s.q).dot(s.va) / s.va.length() : 0;
    const wrap = s.thrust > 0 && facing > 0.4 ? clamp((s.dynP * 64 * 6) / Math.max(s.thrust, 1), 0, 1) * smoothstep(6e3, 45e3, s.dynP) : 0;
    const night = this.look.night, gain = night ? (this.ultra ? 0.30 : 0.16) : 1;
    const off = booster ? 0 : 0.55;
    const nozzle = a2.set(0, off, 0).applyQuaternion(s.q).add(base);
    const set = this.ultra ? this.uFx! : null, bp = set?.booster ?? this.boosterPlume, sp = set?.ship ?? this.shipPlume, glow = set?.plasma ?? this.plasma;
    const mine = booster ? bp : sp;
    mine.after = this.extreme ? this.after * (0.72 + 0.28 * Math.sin(this.time * 5.1) * Math.sin(this.time * 3.3)) : 0;
    mine.update(lv, nozzle, q1, camRel, press, wrap, steps, gain);
    // with all its engines lit the exhaust joins into one long flame, until the air gets too thin to feed it
    const many = booster && !gone ? smoothstep(16, 30, s.lit) * clamp(s.thrust / 7.5e7, 0, 1) : 0, high = smoothstep(2500, 13e3, s.alt);
    this.column.update(many * smoothstep(34e3, 17e3, s.alt), high, nozzle, q1, camRel, P.sun, Math.round(steps * 0.9), gain);
    const damp = smoothstep(9500, 5500, s.alt), collar = s.stacked ? damp * smoothstep(0.88, 0.97, s.mach) * smoothstep(1.16, 1.03, s.mach) : 0;
    this.mist.update(s.stacked ? full * smoothstep(12e3, 3500, s.alt) * (s.ignited ? 1 : 0.4) : 0, collar, s.speed, base, s.q, camRel, P.sun, Math.round(steps * 0.75));
    if (booster) {
      const o = s.other, k = smoothstep(0.6, 1.9, s.stageClock) * (otherD < 220000 ? 1 : 0);
      const at = a2.set(0, 0.2, 0).applyQuaternion(o.q).add(o.pos).sub(O);
      const early = 1 - smoothstep(HOT_END - 0.3, HOT_END + 1.4, s.stageClock);
      sp.update(s.partner ? s.partner.engines.map((e) => e.level * (otherD < 220000 ? 1 : 0)) : SHIP.engines.map(() => k), at, o.q, camRel, 8 + early * 2600, 0, steps, gain * (1 - early * 0.35));
    } else if (this.booster.root.visible && s.mate) {
      const m = s.mate; bp.update(m.engines.map((e) => e.level), a2.copy(this.booster.root.position), m.q, camRel, m.air.p, 0, steps, gain);
    } else bp.mesh.visible = false;

    // re-entry glow
    if (!booster && !gone) {
      const flow = new Vector3().copy(s.va).normalize().applyQuaternion(q2.copy(s.q).invert());
      glow.update(Math.pow(clamp(s.heat, 0, 1.2), 0.8), base, s.q, flow, camRel, steps, night ? 0.14 : 1); // the camera is wide open at night
    } else glow.mesh.visible = false;
    surf.uTime.value = this.time;
    surf.uHeatV.value += (clamp(s.lit / 13, 0, 1) - surf.uHeatV.value) * Math.min(1, dt * 0.7);

    // light
    P.sunAt(s.pos, a1);
    const m = Math.max(a1.x, a1.y, a1.z, 1e-6);
    this.sunLight.color.setRGB(a1.x / m, a1.y / m, a1.z / m); this.sunLight.intensity = m;
    const nearTower = Math.hypot(s.pos.x, s.pos.z) < 500 && s.pos.y < 700;
    const c = nearTower ? a2.set(20, 95, 0).sub(O).multiplyScalar(0.5) : a2.set(0, 0, 0);
    this.sunLight.target.position.copy(c);
    this.sunLight.position.copy(c).addScaledVector(P.sun, 420);
    const pw = s.thrust / 8e6;
    const flick = 0.92 + 0.08 * Math.sin(this.time * 61) * Math.sin(this.time * 37);
    const down = a3.copy(Y).applyQuaternion(s.q).negate();
    this.fire.position.copy(nozzle).addScaledVector(down, 14 + 6 * pw);
    this.fire.color = new Color(1, 0.66, 0.42);
    const lift = s.stacked ? 1 + 2.6 * smoothstep(420, 60, s.alt - s.com) : 1; // the whole cloud is lit from within
    this.fire.intensity = 5200 * Math.sqrt(pw) * flick * (night ? 0.12 : 1);
    if (gone && this.burnT > 0) { this.fire.position.copy(this.crashPos).sub(O).add(a3.set(0, 25, 0)); this.fire.intensity = 26000 * Math.exp(-(14 - this.burnT) * 0.9) * (night ? 0.12 : 1); }
    u.uFirePos.value.copy(this.fire.position).add(O);
    u.uFireCol.value.set(1, 0.62 - 0.12 * (lift - 1) / 2.6, 0.36 - 0.16 * (lift - 1) / 2.6).multiplyScalar(this.fire.intensity * 9 * lift);
    for (const f of this.floods) {
      f.position.copy(f.userData.at as Vector3).sub(O); f.target.position.set(6, 98, 0).sub(O);
      f.intensity = night * (this.ultra ? 6500 : 17000);
    }
    u.uNight.value = night; surf.uLamp.value = night || (this.tod !== 'midday' ? 0.12 : 0); u.uPad.value = night * 0.75;
    const drift = s.wind.speed * 1.3;
    u.uCloudDrift.value.set(this.time * drift * 0.8, this.time * drift * 0.5);

    // exposure: open up at night, stop down in space and in front of a big fire
    const E = this.look;
    const alt = Math.max(s.alt, 0), space = smoothstep(9000, 45000, alt);
    // coming home the sun has moved on, so go by how high it stands now
    const up = Math.asin(clamp(P.sun.y, -1, 1)) / DEG, low = s.home && !night ? (up < 7 ? lerp(1.5, 0.82, clamp(up / 7, 0, 1)) : up < 25 ? lerp(0.82, 0.42, (up - 7) / 18) : lerp(0.42, 0.36, clamp((up - 25) / 25, 0, 1))) : E.exp;
    let exp = lerp(low, night ? 6.5 : this.extreme ? 0.30 : 0.34, space);
    exp *= night ? lerp(1, 0.42, clamp(pw, 0, 1)) : 1;
    if (gone) exp *= lerp(1, 0.7, clamp(this.burnT / 14, 0, 1) ** 4);
    P.exposure += (exp - P.exposure) * Math.min(1, dt * 2.2 + (this.time < 0.5 ? 1 : 0));

    // air and steam
    P.sunAt(s.pos, a1);
    const wb = this.extreme && !night ? (this.tod === 'midday' ? 0.95 : 0.35) : 0, top = Math.max(a1.x, a1.y, a1.z, 1e-6);
    P.whiteBalance.set(lerp(1, a1.y / Math.max(a1.x, top * 0.05), wb), 1, lerp(1, a1.y / Math.max(a1.z, top * 0.05), wb));
    if (wb > 0 && this.ultra) {
      // graded much more lightly than Extreme: white cloud should look white from orbit
      const c = smoothstep(9000, 40000, s.alt); P.whiteBalance.multiply(a1.set(lerp(1, 0.94, c), lerp(1, 1.02, c), lerp(1, 1.02, c)));
    } else if (wb > 0) {
      // up high everything runs cool, the cameras bolted to the hull most of all
      const c = smoothstep(9000, 40000, s.alt), h = this.hullCam ? 1 : 0;
      P.whiteBalance.multiply(a1.set(lerp(1, lerp(0.80, 0.60, h), c), lerp(1, lerp(0.96, 0.90, h), c), lerp(1, lerp(1.34, 1.62, h), c)));
    }
    u.uHaze.value = this.extreme ? lerp(3.6, 1.25, space) : 1;
    u.uBank.value = this.extreme && booster && s.alt < 45000 ? 1 : 0;
    this.steam.update(dt);
    u.uSteamOn.value = this.extreme && this.steam.active && near < 25000 ? 1 : 0;

    // particles
    if (dt > 0) {
      s.wind.at(Math.max(s.alt, 5), s.t, this.particles.wind);
      this.emitters(s, dt);
      this.thrusters(s, dt, base, camRel);
      this.aftermath(dt);
      if (this.ultra && !booster) this.embers(s, dt);
    }
    if (this.ultra) this.ultraFrame(s, base, camRel, space, night);
    this.particles.update(dt, O, cam, fwd);
    const pu = this.particles.m.uniforms;
    pu.uSunC.value.copy(P.sunAt(s.pos, a1)); pu.uSunD.value.copy(P.sun);
    const amb = night ? 0.03 : 1; pu.uAmbC.value.set(3.4, 4.4, 6.0).multiplyScalar(amb * (0.35 + 0.65 * clamp(P.sun.y * 2.2, 0, 1)) * lerp(1, 0.25, space));
    if (night && s.pos.y < 400) pu.uAmbC.value.add(a2.set(0.5, 0.42, 0.32));
    pu.uFireC.value.set(1, 0.6, 0.34).multiplyScalar(Math.sqrt(pw) * (night ? 40 : 160));
    this.site.shadow.visible = near < 6000 && s.air.rho > 0.2;
  }

  /** True when the hull or tower does not block the sun as seen from the camera (coarse test). */
  sunClear(s: Sim, cam: Vector3): boolean {
    const d = this.pipe.sun;
    const seg = (p0: Vector3, p1: Vector3, r: number) => {
      for (let i = 0; i <= 12; i++) {
        a1.copy(p0).lerp(p1, i / 12).sub(cam);
        const t = a1.dot(d);
        if (t > 0 && a1.addScaledVector(d, -t).length() < r) return false;
      }
      return true;
    };
    if (s.outcome !== 'crashed' && !seg(s.pointAt(0, new Vector3()), s.pointAt(s.length, new Vector3()), 4.6)) return false;
    return Math.hypot(cam.x, cam.z) > 3000 || seg(new Vector3(0, 0, 0), new Vector3(0, TOWER.height, 0), 5);
  }
}
const HOT_END = 2.6;
