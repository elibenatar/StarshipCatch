import {
  AdditiveBlending, CubeCamera, DepthTexture, FloatType, GLSL3, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, NearestFilter, NoBlending,
  NoToneMapping, OrthographicCamera, PerspectiveCamera, PlaneGeometry, PMREMGenerator, RGBAFormat, Scene, ShaderMaterial, SphereGeometry, BackSide,
  Texture, Vector2, Vector3, Vector4, WebGLCubeRenderTarget, WebGLRenderer, WebGLRenderTarget, Matrix4, LinearSRGBColorSpace, PCFShadowMap,
  type IUniform,
} from 'three';
import { buildLuts, transmittance, type Luts } from './luts.ts';
import { GROUND, SKY_COMMON, SKY_MAIN } from './sky.glsl.ts';
import { altitude, clamp, upAt } from '../sim/world.ts';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';
export const QUALITY: Record<Quality, { scale: number; msaa: number; air: number; cloud: number; cloudScale: number; shadow: number; plume: number; particles: number }> = {
  low: { scale: 0.7, msaa: 2, air: 10, cloud: 16, cloudScale: 0.33, shadow: 1024, plume: 20, particles: 900 },
  medium: { scale: 0.85, msaa: 4, air: 14, cloud: 26, cloudScale: 0.4, shadow: 2048, plume: 30, particles: 1600 },
  high: { scale: 1, msaa: 4, air: 18, cloud: 40, cloudScale: 0.5, shadow: 4096, plume: 44, particles: 2600 },
  ultra: { scale: 1.25, msaa: 4, air: 28, cloud: 64, cloudScale: 0.6, shadow: 4096, plume: 64, particles: 4000 },
};

const TRI_VERT = /* glsl */ `
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const RAY = /* glsl */ `
uniform vec3 uRight, uUpV, uFwd;
uniform vec2 uTan;
vec3 viewRay(vec2 uv) { vec2 p = uv * 2.0 - 1.0; return normalize(uFwd + uRight * p.x * uTan.x + uUpV * p.y * uTan.y); }
`;

const CLOUD_FRAG = /* glsl */ `
${SKY_COMMON}${RAY}
in vec2 vUv;
layout(location = 0) out vec4 oCol;
layout(location = 1) out vec4 oDist;
uniform int uSteps;
vec3 marchLight(vec3 p, float h) {
  float od = 0.0, st = 70.0, t = 0.0;
  for (int i = 0; i < 4; i++) {
    t += st; vec3 q = p + uSun * t;
    od += cloudDensity(q, h + uSun.y * t, 1.5 + float(i)) * st; st *= 2.0;
  }
  vec3 e = vec3(exp(-od) * 0.72 + exp(-od * 0.22) * 0.24 + exp(-od * 0.05) * 0.04);
  return e;
}
void main() {
  vec3 rd = viewRay(vUv);
  float muUp = dot(rd, uUp);
  oCol = vec4(0.0); oDist = vec4(20.0, 0.0, 0.0, 1.0);
  vec2 a = shell(muUp, C_BOT), b = shell(muUp, C_TOP);
  float g = groundHit(muUp);
  float t0, t1;
  if (uAlt < C_BOT) { t0 = a.y; t1 = b.y; if (g > 0.0) return; }
  else if (uAlt > C_TOP) { if (b.y < 0.0) return; t0 = max(b.x, 0.0); t1 = a.y > 0.0 ? a.x : b.y; if (b.x < 0.0) return; }
  else { t0 = 0.0; t1 = muUp < 0.0 && a.x > 0.0 ? a.x : b.y; t1 = min(t1, 30000.0); }
  float far = uAlt > 30000.0 ? 900000.0 : 160000.0;
  if (t0 > far || t1 <= t0) return;
  t1 = min(t1, t0 + 26000.0);
  int N = uSteps;
  float span = t1 - t0, dt = span / float(N);
  float jit = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
  float lod = clamp(log2(max(t0, 1.0) / 14000.0) + log2(max(dt / 60.0, 1.0)) * 0.35, 0.0, 5.0);
  float c = dot(rd, uSun);
  float ph = mix(hg(c, 0.72), hg(c, -0.18), 0.42) + 0.028;
  float T = 1.0, wd = 0.0, ws = 0.0; vec3 L = vec3(0.0);
  float mus = dot(normalize(uCam + rd * t0 + vec3(0.0, R_E, 0.0)), uSun);
  vec3 sun = uSunE * transTo(1800.0, mus);
  vec3 amb = uSunE * (multiAt(1800.0, mus) * 4.2 + transTo(1800.0, mus) * vec3(0.02, 0.035, 0.06)) / PI * 0.9;
  float t = t0 + dt * jit;
  for (int i = 0; i < N; i++) {
    vec3 p = uCam + rd * t;
    float h = heightAt(muUp, t);
    float d = cloudDensity(p, h, lod);
    if (d > 0.00002) {
      vec3 lt = marchLight(p, h);
      float y = clamp((h - C_BOT) / (C_TOP - C_BOT), 0.0, 1.0);
      vec3 S = sun * lt * ph * 4.4 * (1.0 - exp(-d * 260.0) * 0.55) + amb * (0.45 + 0.85 * y);
      vec3 fl = uFirePos - p; S += uFireCol * 0.08 / (dot(fl, fl) + 4000.0);
      float at = exp(-d * dt * 1.15);
      L += T * S * (1.0 - at); 
      float w = T * (1.0 - at); wd += t * w; ws += w;
      T *= at;
      if (T < 0.012) { T = 0.0; break; }
    }
    t += dt;
  }
  float fade = 1.0 - smoothstep(far * 0.55, far, t0);
  oCol = vec4(L, 1.0 - T) * fade;
  if (ws > 0.0) oDist.x = wd / ws / 1000.0;
}`;

const CLOUD_RESOLVE = /* glsl */ `
precision highp float;
${RAY}
in vec2 vUv;
layout(location = 0) out vec4 oCol;
layout(location = 1) out vec4 oDist;
uniform sampler2D tRaw, tRawD, tHist, tHistD;
uniform mat4 uPrevVP;
uniform vec3 uCamDelta;
uniform float uBlend;
uniform vec2 uPx;
void main() {
  vec4 c = textureLod(tRaw, vUv, 0.0); float d = textureLod(tRawD, vUv, 0.0).r;
  vec4 mn = c, mx = c, mean = vec4(0.0); float dw = 0.0, ds = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vUv + vec2(x, y) * uPx; vec4 s = textureLod(tRaw, o, 0.0);
    mn = min(mn, s); mx = max(mx, s); mean += s / 9.0;
    float a = s.a + 1e-4; ds += textureLod(tRawD, o, 0.0).r * a; dw += a;
  }
  d = ds / dw;
  vec3 rd = viewRay(vUv);
  vec4 q = uPrevVP * vec4(rd * d * 1000.0 + uCamDelta, 1.0);
  vec2 h = q.xy / q.w * 0.5 + 0.5;
  float ok = q.w > 0.0 && all(greaterThan(h, vec2(0.0))) && all(lessThan(h, vec2(1.0))) ? uBlend : 0.0;
  vec4 e = (mx - mn) * 0.35;
  vec4 hist = clamp(textureLod(tHist, h, 0.0), mn - e, mx + e);
  oCol = mix(mix(c, mean, 0.5), hist, ok);
  oDist = vec4(d, 0.0, 0.0, 1.0);
}`;

const COMPOSITE = /* glsl */ `
${SKY_COMMON}${GROUND}${SKY_MAIN}${RAY}
in vec2 vUv;
out vec4 oCol;
uniform sampler2D tMesh, tDepth, tCloud, tCloudD;
uniform vec2 uNF;
uniform int uSteps;
void main() {
  vec3 rd = viewRay(vUv);
  float muUp = dot(rd, uUp);
  vec4 mesh = textureLod(tMesh, vUv, 0.0);
  float jit = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803399);
  vec4 cloud = textureLod(tCloud, vUv, 0.0); float tc = textureLod(tCloudD, vUv, 0.0).r * 1000.0;
  float tg = groundHit(muUp);
  vec2 g = surfaceXZ(uCam + rd * max(tg, 0.0));
  vec2 gx = dFdx(g), gy = dFdy(g);
  vec3 col = vec3(0.0);
  if (mesh.a < 0.998) {
    vec3 T = vec3(1.0);
    vec3 L = marchAir(rd, muUp, tg > 0.0 ? tg : 1e9, uSteps, jit, cloud, tc, T);
    vec3 bg = tg > 0.0 ? (cloud.a < 0.985 ? shadeGround(rd, tg, g, gx, gy, false) : vec3(0.0)) : stars(rd) + sunDisc(rd);
    col = L + T * bg;
  }
  if (mesh.a > 0.002) {
    float z = textureLod(tDepth, vUv, 0.0).r;
    float vz = uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x));
    float tm = vz / max(dot(rd, uFwd), 0.05);
    vec3 T = vec3(1.0), L = vec3(0.0);
    if (tm > 60.0 && z < 1.0) L = marchAir(rd, muUp, tm, 6, 0.5, tc < tm ? cloud : vec4(0.0), tc, T);
    col = col * (1.0 - mesh.a) + mesh.rgb * T + L * mesh.a;
  }
  oCol = vec4(min(col, vec3(6000.0)), 1.0);
}`;

const ENV_FRAG = /* glsl */ `
${SKY_COMMON}${GROUND}${SKY_MAIN}
in vec3 vDir;
out vec4 oCol;
void main() {
  vec3 rd = normalize(vDir);
  float muUp = dot(rd, uUp);
  float tg = groundHit(muUp);
  vec2 g = surfaceXZ(uCam + rd * max(tg, 0.0));
  vec3 T = vec3(1.0);
  vec3 L = marchAir(rd, muUp, tg > 0.0 ? tg : 1e9, 10, 0.5, vec4(0.0), 0.0, T);
  float s = max(tg, 1.0) * 0.03;
  if (tg > 0.0) L += T * shadeGround(rd, tg, g, vec2(s, 0.0), vec2(0.0, s), true);
  float cov = tg > 0.0 ? 0.0 : uCover * 0.35 * smoothstep(0.02, 0.3, muUp) * step(uAlt, C_BOT);
  L = mix(L, uSunE * (multiAt(1500.0, dot(uUp, uSun)) * 2.0 + 0.05 * max(uSun.y, 0.0)), cov);
  oCol = vec4(min(L, vec3(60.0)), 1.0);
}`;

const DOWN = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc; uniform vec2 uPx; uniform float uFirst;
vec3 s(vec2 o) { vec3 c = textureLod(tSrc, vUv + o * uPx, 0.0).rgb; if (uFirst > 0.5) c /= 1.0 + max(c.r, max(c.g, c.b)) * 0.012; return c; }
void main() {
  vec3 a = s(vec2(-1, -1)) + s(vec2(1, -1)) + s(vec2(-1, 1)) + s(vec2(1, 1));
  vec3 b = s(vec2(-2, -2)) + s(vec2(2, -2)) + s(vec2(-2, 2)) + s(vec2(2, 2));
  vec3 c = s(vec2(0, -2)) + s(vec2(-2, 0)) + s(vec2(2, 0)) + s(vec2(0, 2));
  oCol = vec4(s(vec2(0)) * 0.125 + a * 0.125 + b * 0.03125 + c * 0.0625, 1.0);
}`;
const UP = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tSrc; uniform vec2 uPx; uniform float uGain;
void main() {
  vec3 c = textureLod(tSrc, vUv, 0.0).rgb * 4.0;
  for (int i = 0; i < 4; i++) {
    vec2 d = vec2(i < 2 ? -1.0 : 1.0, (i & 1) == 0 ? -1.0 : 1.0);
    c += textureLod(tSrc, vUv + d * uPx, 0.0).rgb + textureLod(tSrc, vUv + vec2(d.x * float(i & 1), d.y * float(1 - (i & 1))) * uPx, 0.0).rgb * 2.0;
  }
  oCol = vec4(c / 16.0 * uGain, 1.0);
}`;

const FINAL = /* glsl */ `
precision highp float;
in vec2 vUv; out vec4 oCol;
uniform sampler2D tHdr, tBloom;
uniform float uExposure, uTime, uAspect, uGlare, uGrain, uHeat;
uniform vec3 uSunScr; // xy screen, z visible amount
uniform vec3 uSunTint;
vec3 agxCurve(vec3 x) {
  vec3 x2 = x * x, x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
vec3 agx(vec3 c) {
  const mat3 A = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 B = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  c = A * max(c, vec3(1e-10));
  c = clamp((log2(c) + 12.47393) / 16.5, 0.0, 1.0);
  c = agxCurve(c);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = pow(max(c, vec3(0.0)), vec3(1.32));
  c = mix(vec3(l), c, 1.3);
  return clamp(B * c, 0.0, 1.0);
}
float n1(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 uv = vUv;
  vec3 c = textureLod(tHdr, uv, 0.0).rgb;
  c = mix(c, textureLod(tBloom, uv, 0.0).rgb, 0.055);
  // lens response to the sun: soft veil and a few faint ghosts
  if (uSunScr.z > 0.0) {
    vec2 d = (uv - uSunScr.xy) * vec2(uAspect, 1.0);
    float r = length(d);
    vec3 v = uSunTint * uSunScr.z * uGlare * (0.012 / (r * r * 14.0 + 0.05) + 0.05 * exp(-r * 3.0));
    float a = atan(d.y, d.x);
    v += uSunTint * uSunScr.z * uGlare * 0.03 * pow(0.5 + 0.5 * cos(a * 6.0 + 0.4), 24.0) * exp(-r * 7.0);
    for (int i = 0; i < 4; i++) {
      float k = -0.35 - float(i) * 0.38;
      vec2 q = (uv - 0.5 - (uSunScr.xy - 0.5) * k) * vec2(uAspect, 1.0);
      float s = 0.03 + 0.028 * float(i);
      v += vec3(0.7, 0.9 - 0.12 * float(i), 0.55 + 0.15 * float(i)) * uSunScr.z * uGlare * 0.011 * smoothstep(s, s * 0.82, length(q));
    }
    c += v;
  }
  c *= uExposure;
  vec2 e = uv - 0.5;
  c *= 1.0 - dot(e, e) * 0.55;
  c = agx(c);
  c += (n1(gl_FragCoord.xy + fract(uTime) * 91.7) - 0.5) * uGrain;
  oCol = vec4(c, 1.0);
}`;

export class Pipeline {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  /** Additive and smoke effects, drawn after the atmosphere composite with manual depth tests. */
  readonly fx = new Scene();
  readonly camera = new PerspectiveCamera(45, 1, 1, 200000);
  readonly luts: Luts;
  /** Uniforms shared by every sky-aware shader. */
  readonly u: Record<string, IUniform>;
  readonly fxu: Record<string, IUniform>;
  quality: Quality;
  q: (typeof QUALITY)[Quality];
  exposure = 0.4;
  dynScale = 1;
  readonly sun = new Vector3(0, 1, 0);
  sunIntensity = 21;

  private w = 0; private h = 0;
  private mesh!: WebGLRenderTarget; private hdr!: WebGLRenderTarget;
  private raw!: WebGLRenderTarget; private hist: WebGLRenderTarget[] = [];
  private bloom: WebGLRenderTarget[] = [];
  private readonly mats: Record<'cloud' | 'resolve' | 'comp' | 'down' | 'up' | 'final', ShaderMaterial>;
  private readonly quad: Mesh;
  private readonly quadScene = new Scene();
  private readonly ortho = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly cube: WebGLCubeRenderTarget;
  private readonly cubeCam: CubeCamera;
  private readonly envScene = new Scene();
  private readonly pmrem: PMREMGenerator;
  private envRT: WebGLRenderTarget | null = null;
  private envAt = -1e9;
  private readonly prevCam = new Vector3();
  private readonly prevVP = new Matrix4();
  private frame = 0;
  private reset = true;

  constructor(canvas: HTMLCanvasElement, quality: Quality) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false, depth: false });
    const r = this.renderer;
    r.toneMapping = NoToneMapping;
    r.outputColorSpace = LinearSRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;
    r.autoClear = false;
    r.setPixelRatio(1);
    this.quality = quality; this.q = QUALITY[quality];
    this.luts = buildLuts();
    const v = () => new Vector3();
    const blank = new Texture();
    this.u = {
      tTrans: { value: this.luts.trans }, tMulti: { value: this.luts.multi }, tNoise: { value: this.luts.noise2 }, tNoise3: { value: this.luts.noise3 },
      uSun: { value: this.sun }, uSunE: { value: v() }, uCam: { value: v() }, uUp: { value: new Vector3(0, 1, 0) }, uAlt: { value: 100 },
      uTime: { value: 0 }, uNight: { value: 0 }, uCover: { value: 0.5 }, uCloudDrift: { value: new Vector2() },
      uFirePos: { value: v() }, uFireCol: { value: v() }, uFrame: { value: 0 }, uPad: { value: 0 },
      tL0: { value: blank }, tL1: { value: blank }, tL2: { value: blank }, tM0: { value: blank }, tM1: { value: blank }, tM2: { value: blank },
      uRight: { value: v() }, uUpV: { value: v() }, uFwd: { value: v() }, uTan: { value: new Vector2(1, 1) },
    };
    this.fxu = {
      tDepth: { value: null }, uRes: { value: new Vector2() }, uNF: { value: new Vector2() }, uTime: this.u.uTime, uFrame: this.u.uFrame,
      tNoise3: this.u.tNoise3, tNoise: this.u.tNoise, uFwdV: this.u.uFwd,
    };
    const mk = (fragmentShader: string, uniforms: Record<string, IUniform>) => new ShaderMaterial({
      vertexShader: TRI_VERT, fragmentShader, uniforms, glslVersion: GLSL3, depthTest: false, depthWrite: false, blending: NoBlending,
    });
    this.mats = {
      cloud: mk(CLOUD_FRAG, { ...this.u, uSteps: { value: 40 } }),
      resolve: mk(CLOUD_RESOLVE, { ...this.u, tRaw: { value: null }, tRawD: { value: null }, tHist: { value: null }, tHistD: { value: null }, uPrevVP: { value: new Matrix4() }, uCamDelta: { value: v() }, uBlend: { value: 0.9 }, uPx: { value: new Vector2() } }),
      comp: mk(COMPOSITE, { ...this.u, tMesh: { value: null }, tDepth: { value: null }, tCloud: { value: null }, tCloudD: { value: null }, uNF: this.fxu.uNF, uSteps: { value: 18 } }),
      down: mk(DOWN, { tSrc: { value: null }, uPx: { value: new Vector2() }, uFirst: { value: 0 } }),
      up: mk(UP, { tSrc: { value: null }, uPx: { value: new Vector2() }, uGain: { value: 1 } }),
      final: mk(FINAL, { tHdr: { value: null }, tBloom: { value: null }, uExposure: { value: 0.4 }, uTime: this.u.uTime, uAspect: { value: 1 }, uGlare: { value: 1 }, uGrain: { value: 0.018 }, uHeat: { value: 0 }, uSunScr: { value: v() }, uSunTint: { value: v() } }),
    };
    this.mats.up.blending = AdditiveBlending;
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.mats.final);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    this.cube = new WebGLCubeRenderTarget(64, { type: HalfFloatType, format: RGBAFormat, generateMipmaps: true, minFilter: LinearMipmapLinearFilter });
    this.cubeCam = new CubeCamera(0.1, 10, this.cube);
    const sky = new Mesh(new SphereGeometry(5, 24, 12), new ShaderMaterial({
      vertexShader: 'out vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: ENV_FRAG, uniforms: { ...this.u }, glslVersion: GLSL3, side: BackSide, depthWrite: false,
    }));
    this.envScene.add(sky);
    this.pmrem = new PMREMGenerator(r);
    this.scene.matrixWorldAutoUpdate = true;
  }

  async loadTerrain(base: string, onProgress: (f: number) => void) {
    const names: [string, string][] = [['tL0', 'l0'], ['tL1', 'l1'], ['tL2', 'l2'], ['tM0', 'l0_mask'], ['tM1', 'l1_mask'], ['tM2', 'l2_mask']];
    let done = 0;
    await Promise.all(names.map(async ([k, n]) => {
      const r = await fetch(`${base}terrain/${n}.jpg`);
      if (!r.ok) throw new Error(`Terrain ${n}: ${r.status}`);
      // decoded off the main thread, first row north, matching the shader's z-south coordinate
      const t = new Texture(await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) as unknown as HTMLImageElement);
      t.flipY = false; t.needsUpdate = true;
      t.anisotropy = 16; t.generateMipmaps = true; t.minFilter = LinearMipmapLinearFilter;
      this.u[k].value = t;
      this.renderer.initTexture(t);
      onProgress(++done / names.length);
    }));
  }

  setQuality(q: Quality) { this.quality = q; this.q = QUALITY[q]; this.w = 0; this.resize(); }

  resize() {
    const c = this.renderer.domElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(2, Math.round(c.clientWidth * dpr)), ch = Math.max(2, Math.round(c.clientHeight * dpr));
    const s = this.q.scale * this.dynScale;
    // cap at roughly 4K so a high-density display does not quadruple the work
    const cap = Math.min(1, Math.sqrt((3840 * 2160) / (cw * ch * s * s)));
    const w = Math.max(2, Math.round(cw * s * cap)), h = Math.max(2, Math.round(ch * s * cap));
    if (c.width !== cw || c.height !== ch) this.renderer.setSize(cw, ch, false);
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    for (const t of [this.mesh, this.hdr, this.raw, ...this.hist, ...this.bloom]) { t?.depthTexture?.dispose(); t?.dispose(); }
    const o = { type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false } as const;
    const depth = new DepthTexture(w, h, FloatType);
    depth.minFilter = depth.magFilter = NearestFilter;
    this.mesh = new WebGLRenderTarget(w, h, { ...o, depthBuffer: true, samples: this.q.msaa, depthTexture: depth });
    this.hdr = new WebGLRenderTarget(w, h, o);
    const kw = Math.max(2, Math.round(w * this.q.cloudScale)), kh = Math.max(2, Math.round(h * this.q.cloudScale));
    this.raw = new WebGLRenderTarget(kw, kh, { ...o, count: 2 });
    this.hist = [0, 1].map(() => new WebGLRenderTarget(kw, kh, { ...o, count: 2 }));
    this.bloom = [];
    let bw = w, bh = h;
    for (let i = 0; i < 7 && bw > 8 && bh > 8; i++) { bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1); this.bloom.push(new WebGLRenderTarget(bw, bh, o)); }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.fxu.tDepth.value = depth;
    this.fxu.uRes.value.set(w, h);
    this.reset = true;
  }

  private pass(m: ShaderMaterial, rt: WebGLRenderTarget | null) {
    this.quad.material = m;
    this.renderer.setRenderTarget(rt);
    this.renderer.render(this.quadScene, this.ortho);
  }

  /** Sun colour where the vehicle is, for the scene's directional light. */
  sunAt(p: Vector3, out: Vector3) {
    const up = upAt(p);
    return transmittance(altitude(p), up.dot(this.sun), out).multiplyScalar(this.sunIntensity);
  }
  cutHistory() { this.reset = true; }

  /** cam: camera position in the tower frame. The scene itself is drawn relative to `origin`. */
  render(cam: Vector3, origin: Vector3, time: number) {
    this.resize();
    const { renderer: r, camera, u } = this;
    camera.position.copy(cam).sub(origin);
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    u.uRight.value.set(e[0], e[1], e[2]); u.uUpV.value.set(e[4], e[5], e[6]); u.uFwd.value.set(-e[8], -e[9], -e[10]);
    const ty = Math.tan((camera.fov * Math.PI) / 360);
    u.uTan.value.set(ty * camera.aspect, ty);
    u.uCam.value.copy(cam);
    upAt(cam, u.uUp.value);
    u.uAlt.value = Math.max(altitude(cam), 1.5);
    u.uTime.value = time;
    u.uFrame.value = this.frame % 64;
    const mu = u.uUp.value.dot(this.sun);
    u.uSunE.value.set(1, 0.975, 0.94).multiplyScalar(this.sunIntensity);
    this.fxu.uNF.value.set(camera.near, camera.far);

    // reflections: refresh about once a second, or at once after a cut
    if (time - this.envAt > 0.8 || this.reset || time < this.envAt) {
      this.envAt = time;
      this.cubeCam.update(r, this.envScene);
      const rt = this.pmrem.fromCubemap(this.cube.texture, this.envRT as never);
      this.envRT = rt;
      this.scene.environment = rt.texture;
    }

    r.setRenderTarget(this.mesh);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(this.scene, camera);

    // clouds: noisy half-resolution march, then temporal resolve
    this.mats.cloud.uniforms.uSteps.value = this.q.cloud;
    this.pass(this.mats.cloud, this.raw);
    const [prev, cur] = this.frame & 1 ? [this.hist[0], this.hist[1]] : [this.hist[1], this.hist[0]];
    const ru = this.mats.resolve.uniforms;
    ru.tRaw.value = this.raw.textures[0]; ru.tRawD.value = this.raw.textures[1];
    ru.tHist.value = prev.textures[0]; ru.tHistD.value = prev.textures[1];
    ru.uPrevVP.value.copy(this.prevVP);
    ru.uCamDelta.value.copy(cam).sub(this.prevCam);
    ru.uBlend.value = this.reset ? 0 : 0.9;
    ru.uPx.value.set(1 / this.raw.width, 1 / this.raw.height);
    this.pass(this.mats.resolve, cur);

    const cu = this.mats.comp.uniforms;
    cu.tMesh.value = this.mesh.texture; cu.tDepth.value = this.mesh.depthTexture;
    cu.tCloud.value = cur.textures[0]; cu.tCloudD.value = cur.textures[1];
    cu.uSteps.value = this.q.air;
    this.pass(this.mats.comp, this.hdr);

    r.setRenderTarget(this.hdr);
    r.render(this.fx, camera);

    // bloom
    const d = this.mats.down.uniforms, b = this.bloom;
    let src = this.hdr;
    b.forEach((t, i) => {
      d.tSrc.value = src.texture; d.uPx.value.set(1 / src.width, 1 / src.height); d.uFirst.value = i === 0 ? 1 : 0;
      this.pass(this.mats.down, t); src = t;
    });
    const up = this.mats.up.uniforms;
    for (let i = b.length - 1; i > 0; i--) {
      up.tSrc.value = b[i].texture; up.uPx.value.set(1 / b[i].width, 1 / b[i].height); up.uGain.value = 0.62;
      this.pass(this.mats.up, b[i - 1]);
    }

    const fu = this.mats.final.uniforms;
    fu.tHdr.value = this.hdr.texture; fu.tBloom.value = b[0].texture;
    fu.uExposure.value = this.exposure; fu.uAspect.value = camera.aspect;
    this.sunGlare(fu, mu);
    this.pass(this.mats.final, null);

    const rot = camera.matrixWorldInverse.clone().setPosition(0, 0, 0);
    this.prevVP.multiplyMatrices(camera.projectionMatrix, rot);
    this.prevCam.copy(cam);
    this.reset = false;
    this.frame++;
  }

  /** Set by the game each frame: 0 when a mesh hides the sun. */
  sunVisible = 1;
  private readonly scr = new Vector4();
  private sunGlare(fu: Record<string, IUniform>, mu: number) {
    const c = this.camera;
    this.scr.set(this.sun.x, this.sun.y, this.sun.z, 0).applyMatrix4(c.matrixWorldInverse);
    const front = this.scr.z < 0;
    this.scr.w = 1; this.scr.applyMatrix4(c.projectionMatrix);
    const x = (this.scr.x / this.scr.w) * 0.5 + 0.5, y = (this.scr.y / this.scr.w) * 0.5 + 0.5;
    const edge = front ? clamp(1.25 - Math.max(Math.abs(x - 0.5), Math.abs(y - 0.5)) * 1.7, 0, 1) : 0;
    const T = transmittance(this.u.uAlt.value, mu, fu.uSunTint.value);
    T.multiplyScalar(this.sunIntensity * 0.7);
    fu.uSunScr.value.set(x, y, edge * this.sunVisible);
  }
}
