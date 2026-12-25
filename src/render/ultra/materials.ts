import { Color, DoubleSide, MeshPhysicalMaterial, ShaderChunk, Vector3, type IUniform, type Material, type WebGLProgramParametersWithUniforms } from 'three';
import { NOISE, surf } from '../materials.ts';

/**
 * Hull and structure shading for the Ultra tier: anisotropic brushed steel, bevelled heat-shield tiles,
 * contact-hardening sun shadows and light from the exhaust and shock layer. The other tiers keep the
 * materials in ../materials.ts; meshes are switched between the two sets by `ultraFor`.
 */
export const tier = { on: false };

export const lit = {
  /** Width of the shadow map in metres, softness of the sun's edge (1 = bare solar disc), and a frame counter. */
  uShSpan: { value: 270 } as IUniform<number>, uShSoft: { value: 1 } as IUniform<number>, uShFrame: { value: 0 } as IUniform<number>,
  /** Drawn pixels per screen pixel, so surface detail is resolved for the screen. */
  uPxK: { value: 1 } as IUniform<number>,
  /** Light thrown up the hull by the exhaust. */
  uJet: { value: new Vector3() } as IUniform<Vector3>,
  /** Skin temperature from the airflow, 0..1, for the booster's fall. */
  uAero: { value: 0 } as IUniform<number>,
};

type Shader = WebGLProgramParametersWithUniforms;

// Hardware shadow samplers only answer "is it closer than this?", so the distance to the blocker is found by
// asking that at a ladder of depths. The filter then opens with distance, as the sun's half degree does.
const SHADOW = /* glsl */ `
uniform float uShSpan, uShSoft, uShFrame;
#ifdef USE_SHADOWMAP
float ultraShadow(sampler2DShadow m, vec2 size, float bias, vec4 sc) {
  vec3 p = sc.xyz / sc.w; p.z += bias;
  if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0 || p.z > 1.0) return 1.0;
  float phi = 6.2831853 * fract(interleavedGradientNoise(gl_FragCoord.xy) + uShFrame * 0.61803399), uvm = 1.0 / uShSpan;
  vec4 o = vec4(0.0); const vec4 rung = vec4(0.0, 3.0, 14.0, 50.0) / 890.0;
  for (int i = 0; i < 5; i++) {
    vec2 d = vogelDiskSample(i, 5, phi) * uvm * 0.55 * uShSoft;
    o += vec4(textureLod(m, vec3(p.xy + d * 0.35, p.z), 0.0), textureLod(m, vec3(p.xy + d, p.z - rung.y), 0.0), textureLod(m, vec3(p.xy + d, p.z - rung.z), 0.0), textureLod(m, vec3(p.xy + d, p.z - rung.w), 0.0));
  }
  o = 1.0 - o / 5.0;
  if (o.x + o.y + o.z + o.w <= 0.0) return 1.0;
  float gap = (o.y * 5.0 + o.z * 24.0 + o.w * 60.0) / max(max(o.x, o.y), max(o.z, max(o.w, 0.2))) + 0.6;
  float r = max(gap * 0.0047 * uShSoft, 0.7 * uShSpan / size.x) * uvm, s = 0.0;
  for (int i = 0; i < 14; i++) s += textureLod(m, vec3(p.xy + vogelDiskSample(i, 14, phi) * r, p.z - r * 0.02), 0.0);
  return s / 14.0;
}
#endif
`;
const LIGHTS = ShaderChunk.lights_fragment_begin.replace(
  /getShadow\( directionalShadowMap\[ i \],[^;]*?vDirectionalShadowCoord\[ i \] \)/,
  'ultraShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, vDirectionalShadowCoord[ i ] )',
);
if (!LIGHTS.includes('ultraShadow')) console.error('Ultra: three.js changed its shadow call; soft shadows are off');

/** Give a shader the Ultra sun shadows. Used for the site's ordinary materials as well as the hulls. */
export function softShadows(s: Shader) {
  Object.assign(s.uniforms, { uShSpan: lit.uShSpan, uShSoft: lit.uShSoft, uShFrame: lit.uShFrame });
  s.fragmentShader = s.fragmentShader.replace('#include <shadowmap_pars_fragment>', '#include <shadowmap_pars_fragment>\n' + SHADOW).replace('#include <lights_fragment_begin>', LIGHTS);
}

interface Patch { uniforms?: Record<string, IUniform>; head?: string; vert?: [string, string]; body: string }

/** Physical material with procedural surface code. Besides the usual hooks, `aniso` stretches highlights along `along`, and `cav` darkens ambient light. */
function hull(base: ConstructorParameters<typeof MeshPhysicalMaterial>[0], p: Patch): MeshPhysicalMaterial {
  const m = new MeshPhysicalMaterial({ ...base, anisotropy: 0.5 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uJet: lit.uJet, uTimeS: surf.uTime, uPxK: lit.uPxK }, p.uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vOP; varying vec3 vON;\n${p.vert?.[0] ?? ''}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef USE_INSTANCING\n vOP = (instanceMatrix * vec4(position, 1.0)).xyz;\n#else\n vOP = position;\n#endif\n vON = normal;\n' + (p.vert?.[1] ?? ''));
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vOP; varying vec3 vON;\nuniform mat3 normalMatrix; uniform vec3 uJet; uniform float uTimeS, uPxK;\n${NOISE}\n${p.head ?? ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 colMul = vec3(1.0), glow = vec3(0.0), bend = vec3(0.0), along = vec3(0.0, 1.0, 0.0), across = vec3(1.0, 0.0, 0.0); float roughAdd = 0.0, metalMul = 1.0, aniso = 0.0, cav = 1.0;
        float px = length(fwidth(vOP)) * uPxK; vec3 P = vOP, N0 = normalize(vON);
        { ${p.body} }
        diffuseColor.rgb *= colMul;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + roughAdd, 0.05, 1.0);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= metalMul;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + normalMatrix * bend);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += glow;')
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        // normals that change inside a pixel become roughness, so distant highlights hold still
        { vec3 dn = fwidth(normal); material.roughness = min(1.0, sqrt(pow2(material.roughness) + min(dot(dn, dn) * 0.30, 0.05))); }
        #ifdef USE_ANISOTROPY
        material.anisotropyT = normalize(normalMatrix * along); material.anisotropyT = normalize(material.anisotropyT - normal * dot(normal, material.anisotropyT));
        material.anisotropyB = cross(normal, material.anisotropyT); material.anisotropy = aniso;
        material.alphaT = mix(pow2(material.roughness), 1.0, pow2(aniso));
        #endif`)
      .replace('#include <aomap_fragment>', `
        // exhaust below lights the skirt and the undersides facing it
        { float y = max(P.y, 0.0), f = (0.10 + 0.9 * max(-N0.y, 0.0) + 0.16 * (1.0 - abs(N0.y))) / (1.0 + y * y * 0.09); reflectedLight.directDiffuse += (material.diffuseContribution + material.specularColorBlended * 0.55) * uJet * f; }
        reflectedLight.indirectDiffuse *= cav; reflectedLight.indirectSpecular *= mix(cav, 1.0, 0.25);`);
    softShadows(s);
  };
  m.customProgramCacheKey = () => 'ultra' + p.body + (p.head ?? '');
  return m;
}

// Rolled 304L in rings 1.83 m tall. Mill brushing runs round the hull, so reflections smear up and down it.
const STEEL = /* glsl */ `
  float ang = atan(P.x, P.z), arc = ang * 4.5;
  float ringY = P.y / 1.83, ry = fract(ringY), rid = floor(ringY), dr = min(ry, 1.0 - ry) * 1.83;
  float tone = sh1(vec3(rid, 7.0, 1.0)), tone2 = sh1(vec3(rid, 17.0, 4.0));
  vec3 tang = normalize(vec3(cos(ang), 0.0, -sin(ang))); across = tang;
  float mid = smoothstep(0.55, 0.05, px), near = smoothstep(0.12, 0.015, px), micro = smoothstep(0.010, 0.0012, px);
  // thin sheet over a frame: shallow dents that pull the reflected horizon about, tighter near the welds
  float o1 = sn3(vec3(arc * 0.55, P.y * 0.8, rid * 3.1)), o2 = sn3(vec3(arc * 1.6 + 7.0, P.y * 1.9, rid * 1.7)), o3 = sn3(vec3(arc * 4.3, P.y * 3.4, 11.0));
  bend += tang * ((o1 - 0.5) * 0.034 * smoothstep(0.6, 0.1, px) + (o2 - 0.5) * 0.024 * smoothstep(0.24, 0.05, px) + (o3 - 0.5) * 0.010 * near) + smoothstep(0.24, 0.05, px) * vec3(0.0, 1.0, 0.0) * ((o2 - 0.5) * 0.030 + (sn3(vec3(arc * 0.9, P.y * 2.2, 3.0)) - 0.5) * 0.026) * mid;
  // the sheet draws in slightly towards each girth weld
  bend.y += (ry < 0.5 ? 1.0 : -1.0) * exp(-dr * 7.0) * 0.045 * mid;
  // girth welds: a ground bead with straw and blue heat tint either side; one vertical seam per ring
  float bead = smoothstep(0.016, 0.005, dr) * smoothstep(0.16, 0.012, px), tint = exp(-dr * 26.0) * smoothstep(0.35, 0.03, px);
  float va = (sh1(vec3(rid, 31.0, 2.0)) - 0.5) * 28.274, dv = abs(arc - va), seam = smoothstep(0.014, 0.004, dv) * smoothstep(0.14, 0.012, px), tint2 = exp(-dv * 26.0) * smoothstep(0.35, 0.03, px);
  float wob = sn3(vec3(arc * 9.0, P.y * 9.0, 5.0));
  colMul *= mix(vec3(1.0), mix(vec3(0.74, 0.72, 0.86), vec3(0.98, 0.84, 0.62), wob), clamp(tint + tint2, 0.0, 1.0) * 0.55);
  colMul *= 1.0 - 0.30 * max(bead, seam); bend += vec3(0.0, 1.0, 0.0) * (ry < 0.5 ? 1.0 : -1.0) * bead * 0.16 * (0.6 + 0.8 * wob) + tang * sign(arc - va) * seam * 0.16;
  // no two rings came off the mill alike
  colMul *= 0.93 + 0.11 * tone; roughAdd += (tone2 - 0.5) * 0.10;
  // hairlines, handling smears and rain runs
  float hair = sn3(vec3(arc * 1.7, P.y * 240.0, 4.0)) - 0.5, hair2 = sn3(vec3(arc * 0.5, P.y * 46.0, 9.0)) - 0.5;
  roughAdd += hair * 0.16 * micro + hair2 * 0.07 * near; colMul *= 1.0 + hair * 0.16 * micro + hair2 * 0.05 * near;
  float smear = sn3(vec3(arc * 0.8, P.y * 0.42, 21.0)) * 0.6 + sn3(vec3(arc * 2.7, P.y * 1.1, 23.0)) * 0.4, run = sn3(vec3(arc * 5.0, P.y * 0.16, 2.0));
  roughAdd += (smear - 0.45) * 0.22 + (run - 0.5) * 0.09; colMul *= 1.0 - 0.10 * smoothstep(0.55, 0.85, run);
  aniso = 0.33;
`;

function booster() {
  return hull({ color: new Color(0.655, 0.615, 0.56), metalness: 1, roughness: 0.20 }, {
    uniforms: { uScorch: surf.uScorch, uHeatV: surf.uHeatV, uFrost: surf.uFrost, uLoaded: surf.uLoaded, uAero: lit.uAero }, head: 'uniform float uScorch, uHeatV, uFrost, uLoaded, uAero;',
    body: STEEL + /* glsl */ `
      // stringers are spot-welded from inside: each leaves a dimple, each row a faint ridge
      float st = abs(fract(arc / 0.52) - 0.5), belt = smoothstep(0.75, 0.6, abs(P.y - 46.3));
      float stitch = smoothstep(0.17, 0.12, st) * belt * smoothstep(0.35, 0.05, px);
      float ax = fract(arc / 0.775) - 0.5, ridge = exp(-ax * ax * 90.0) * step(P.y, 45.0) * step(8.0, P.y);
      vec2 dq = vec2(ax * 0.775, (fract(P.y / 0.125) - 0.5) * 0.125); float dim = smoothstep(0.020, 0.008, length(dq)) * step(P.y, 45.0) * step(8.0, P.y) * smoothstep(0.03, 0.004, px);
      bend += tang * (-ax * ridge * 0.16 * mid) ; colMul *= 1.0 - dim * 0.45; roughAdd += dim * 0.2;
      colMul *= 1.0 - stitch * 0.62; bend += tang * stitch * 0.1; roughAdd += stitch * 0.2; cav *= 1.0 - stitch * 0.4;
      colMul *= 1.0 - 0.45 * smoothstep(0.12, 0.05, abs(abs(P.y - 46.3) - 0.85)) * smoothstep(0.5, 0.05, px);
      // the fall drives soot up from the engines in tongues, and it gathers again under the fins
      float lick = sn3(vec3(arc * 0.75, P.y * 0.10, 4.0)) * 0.55 + sn3(vec3(arc * 2.3, P.y * 0.16, 14.0)) * 0.30 + sn3(vec3(arc * 7.0, P.y * 0.30, 6.0)) * 0.15;
      float soot = smoothstep(27.0, 3.0, P.y + (lick - 0.5) * 34.0) * 0.72 + smoothstep(59.0, 69.0, P.y + (lick - 0.5) * 12.0) * 0.45;
      // the chines shelter strips of clean metal
      soot *= uScorch * 1.5 * (0.55 + 0.75 * smoothstep(0.35, 0.7, run * 0.5 + lick * 0.5));
      soot = clamp(soot, 0.0, 0.9);
      colMul *= mix(vec3(1.0), vec3(0.20, 0.165, 0.14), soot); roughAdd += soot * 0.42; metalMul *= 1.0 - soot * 0.55; aniso *= 1.0 - soot;
      // heat has coloured the metal nearest the engines
      float ht = smoothstep(15.0, 4.0, P.y + (lick - 0.5) * 9.0) * uScorch;
      colMul *= mix(vec3(1.0), mix(vec3(0.95, 0.76, 0.52), vec3(0.62, 0.58, 0.88), smoothstep(0.45, 0.7, wob * 0.4 + lick * 0.6)), ht * 0.65 * (1.0 - soot));
      // frost over the cold LOX sump, thick and matt, scoured into runs
      float fr = smoothstep(0.42, 0.72, sn3(vec3(arc * 1.1, P.y * 0.75, 12.0)) * 0.55 + sn3(vec3(arc * 4.0, P.y * 1.6, 3.0)) * 0.30 + sn3(vec3(arc * 17.0, P.y * 6.0, 8.0)) * 0.15 + smoothstep(9.0, 5.8, P.y) * 0.36 - 0.20) * smoothstep(10.5, 7.0, P.y) * uFrost * 0.75;
      if (uLoaded > 0.01) {
        // full tanks: white all over, thinner across the gap between them, streaked where it has slid
        float ice = sn3(vec3(arc * 0.5, P.y * 0.10, 4.0)) * 0.45 + sn3(vec3(arc * 2.4, P.y * 0.32, 9.0)) * 0.35 + sn3(vec3(arc * 8.0, P.y * 0.9, 1.0)) * 0.20;
        float on = smoothstep(0.22, 0.44, ice) * smoothstep(5.2, 6.4, P.y) * smoothstep(67.0, 64.5, P.y) * (1.0 - 0.75 * smoothstep(1.6, 0.7, abs(P.y - 46.3)));
        fr = max(fr, on * uLoaded * (0.72 + 0.28 * ice));
      }
      colMul = mix(colMul, vec3(1.25, 1.29, 1.34), fr * 0.85); metalMul *= 1.0 - fr * 0.9; roughAdd += fr * 0.6; aniso *= 1.0 - fr;
      glow += vec3(1.0, 0.32, 0.09) * uHeatV * smoothstep(7.4, 5.4, P.y) * 0.35;
      // leading faces glow dully at the bottom of a fast fall
      glow += vec3(1.0, 0.16, 0.03) * uAero * smoothstep(6.6, 3.5, P.y) * (0.3 + 0.7 * lick) * 0.8;`,
  });
}

const HEX = /* glsl */ `
vec2 hexLocal;
vec3 hexCell(vec2 p) { // xy = cell id, z = distance to edge
  const vec2 s = vec2(1.0, 1.7320508);
  vec4 c = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
  vec4 r = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, c.xy) : vec4(h.zw, c.zw + 9.73);
  vec2 q = abs(r.xy); hexLocal = r.xy;
  return vec3(r.zw, 0.5 - max(dot(q, s * 0.5), q.x));
}
// silica tiles under black glass: every one set by hand at its own height and tilt, each a little different in finish
void tiles(vec2 uv, float px, float burnt, float hot, vec3 tang, vec3 upV) {
  vec3 h = hexCell(uv / 0.29);
  float r = sh1(vec3(h.xy, 3.0)), r2 = sh1(vec3(h.xy, 8.0)), r3 = sh1(vec3(h.xy, 15.0)), r4 = sh1(vec3(h.xy, 27.0));
  float near = smoothstep(0.10, 0.012, px), mid = smoothstep(0.42, 0.06, px);
  vec3 c = vec3(0.0195, 0.0195, 0.0215) * mix(1.0, 0.45 + 1.1 * r * r + 0.25 * r2, mix(0.45, 1.0, mid));
  vec2 pan = vec2(uv.x / 1.16, uv.y / 1.83); float pr = sh1(vec3(floor(pan), 21.0)); c *= 0.72 + 0.56 * pr;
  float rough = 0.36 + 0.30 * r3 * mix(0.5, 1.0, mid) + 0.10 * pr;
  float line = max(smoothstep(0.03, 0.0, min(fract(pan.x), 1.0 - fract(pan.x))) * 0.55, smoothstep(0.018, 0.0, min(fract(pan.y), 1.0 - fract(pan.y)))) * smoothstep(0.3, 0.05, px);
  c *= 1.0 - 0.45 * line; cavT *= 1.0 - 0.3 * line;
  // scorching: pale ash combed along the flow, rust bleeding from the pins, glaze burnt dull in patches
  float s1 = sn3(vec3(uv.x * 0.35, uv.y * 2.1, 5.0)), s2 = sn3(vec3(uv.x * 0.9, uv.y * 7.5, 9.0)), s3 = sn3(vec3(uv * 0.3, 14.0)), s4 = sn3(vec3(uv.x * 2.2, uv.y * 19.0, 3.0));
  float ash = smoothstep(0.36, 0.80, s1 * 0.50 + s2 * 0.28 + s3 * 0.32 + (s4 - 0.5) * 0.18) * burnt;
  c = mix(c, mix(vec3(0.125, 0.115, 0.10), vec3(0.19, 0.125, 0.055), smoothstep(0.60, 0.88, s3)) * (0.7 + 0.6 * s4), ash * (0.35 + 0.65 * pr) * 0.85);
  c = mix(c, vec3(0.007), smoothstep(0.62, 0.8, s2) * 0.55 * burnt); rough += ash * 0.34;
  // replacements: a few stark new ones, a rare white ablative patch, corners knocked off
  c = mix(c, vec3(0.009), step(0.965, r4) * 0.8); rough -= step(0.965, r4) * 0.12;
  c = mix(c, vec3(0.44, 0.43, 0.41), step(0.9972, r2));
  float chip = smoothstep(0.10, 0.06, h.z + sn3(vec3(uv * 21.0, 6.0)) * 0.16) * step(0.86, r4) * near; c = mix(c, vec3(0.30, 0.285, 0.26), chip * 0.7); rough += chip * 0.3;
  // rounded shoulders falling into the gap, pale filler proud of some of them
  float edge = smoothstep(0.055, 0.016, h.z) * near, bevel = smoothstep(0.13, 0.02, h.z) * near;
  float pale = edge * step(0.42, r3) * smoothstep(0.35, 0.6, sn3(vec3(uv * 5.0, 2.0)));
  c = mix(c * (1.0 - 0.82 * edge), vec3(0.22, 0.235, 0.26), pale * 0.75); cavT *= 1.0 - 0.55 * edge;
  vec2 d = hexLocal, dirE = normalize(d + 1e-4); float pin = 1.0;
  for (int i = 0; i < 3; i++) { float t = 2.0943951 * float(i) + 0.52; pin = min(pin, length(d - 0.22 * vec2(cos(t), sin(t)))); }
  c = mix(c, vec3(0.33, 0.34, 0.37), smoothstep(0.034, 0.02, pin) * near * 0.8); c *= 1.0 - 0.3 * smoothstep(0.06, 0.035, pin) * near;
  tileC = c; tileR = rough;
  tileN = (tang * (r - 0.5) + upV * (r2 - 0.5)) * 0.085 * smoothstep(0.14, 0.015, px) + (tang * dirE.x + upV * dirE.y) * bevel * 0.42 * (1.0 - pale)
        + (tang * (sn3(vec3(uv * 30.0, 1.0)) - 0.5) + upV * (sn3(vec3(uv * 30.0, 5.0)) - 0.5)) * 0.05 * smoothstep(0.02, 0.003, px);
  // gaps run hottest, some tiles hotter than their neighbours
  tileG = mix(vec3(1.0, 0.17, 0.03), vec3(1.0, 0.42, 0.14), clamp(hot * 0.55, 0.0, 1.0)) * hot * (0.62 + mid * (0.9 * r * r - 0.32) + 1.3 * edge);
}
`;
const HEAD = 'uniform float uHeatV, uChar, uPlasma; uniform vec3 uFlowB; float cavT = 1.0, tileR; vec3 tileC, tileN, tileG;\n';
const plasmaU = () => ({ uHeatV: surf.uHeatV, uChar: surf.uChar, uPlasma: surf.uPlasma, uFlowB: surf.uFlowB });
// The shock layer is a lamp as well as a heater: magenta light rakes round the flanks, the stagnation line incandesces.
const PLASMA = /* glsl */ `
  float toward = dot(normalize(N0 + bend * 0.6), uFlowB);
  vec3 wash = mix(vec3(0.45, 0.06, 0.40), vec3(1.0, 0.36, 0.40), smoothstep(-0.05, 0.7, toward)) * uPlasma * smoothstep(-0.25, 0.75, toward);
  // 1,400 degrees along the stagnation line, falling away quickly round the sides
  float hot = uPlasma * (pow(clamp(toward, 0.0, 1.0), 3.2) * 1.9 + 0.12 * smoothstep(-0.1, 0.7, toward));
`;

function ship() {
  return hull({ color: new Color(0.69, 0.68, 0.665), metalness: 1, roughness: 0.22 }, {
    uniforms: plasmaU(), head: HEAD + HEX,
    body: STEEL + /* glsl */ `
      float rad = max(length(P.xz), 0.3), side = P.z / rad;
      float edge = 0.02 + 0.05 * step(0.5, fract(P.y / 3.66)) - smoothstep(37.0, 47.0, P.y) * 0.34 - smoothstep(48.0, 52.0, P.y) * 0.8;
      float to = (edge - side) * rad;
      vec3 upV = normalize(cross(N0, tang)); if (upV.y < 0.0) upV = -upV;
      if (side > edge) {
        colMul = vec3(1.0); roughAdd = 0.0; bend = vec3(0.0); metalMul = 0.0; aniso = 0.0;
        ${PLASMA}
        tiles(vec2(ang * rad, P.y), px, uChar, hot, tang, upV);
        colMul = tileC / vec3(0.69, 0.68, 0.665); roughAdd = tileR - 0.22; bend = tileN; cav = cavT;
        glow += tileG * 0.34 + wash * (tileC * 3.0 + 0.030 + 0.07 * pow(max(1.0 - abs(toward), 0.0), 3.0));
      } else {
        float st = abs(fract(arc / 0.30) - 0.5);
        float rib = smoothstep(0.2, 0.13, st) * (smoothstep(0.5, 0.42, abs(P.y - 9.2)) + smoothstep(0.5, 0.42, abs(P.y - 23.4)) + smoothstep(0.5, 0.42, abs(P.y - 33.6))) * smoothstep(0.3, 0.04, px);
        colMul *= 1.0 - rib * 0.55; bend += tang * rib * 0.12; cav *= 1.0 - rib * 0.3;
        float dots = smoothstep(0.10, 0.05, length(vec2(fract(arc / 0.44) - 0.5, (fract(P.y / 0.22) - 0.5) * 0.5))) * step(0.72, sh1(vec3(floor(P.y / 1.83), floor(arc / 0.44), 2.0))) * smoothstep(0.04, 0.006, px);
        colMul *= 1.0 - dots * 0.5;
        // oxide colours creep in from the tile line: straw, bronze, then blue, broken up by the flow
        float n = sn3(vec3(arc * 0.7, P.y * 0.5, 7.0)) * 0.55 + sn3(vec3(arc * 2.6, P.y * 0.9, 3.0)) * 0.30 + sn3(vec3(arc * 9.0, P.y * 2.0, 13.0)) * 0.15;
        float heat = uChar * smoothstep(6.4, 0.1, to + (n - 0.5) * 5.2);
        vec3 ox = heat < 0.35 ? mix(vec3(1.0), vec3(0.98, 0.83, 0.52), heat / 0.35) : heat < 0.65 ? mix(vec3(0.98, 0.83, 0.52), vec3(0.62, 0.38, 0.34), (heat - 0.35) / 0.30) : mix(vec3(0.62, 0.38, 0.34), vec3(0.30, 0.38, 0.62), (heat - 0.65) / 0.35);
        colMul *= mix(vec3(1.0), ox, 0.9); roughAdd += heat * 0.16; aniso *= 1.0 - heat * 0.5;
        colMul *= 1.0 - 0.38 * uChar * smoothstep(0.52, 0.8, n) ;
        colMul *= 1.0 - 0.5 * smoothstep(0.35, 0.0, to) * smoothstep(0.5, 0.05, px); cav *= 1.0 - 0.4 * smoothstep(0.3, 0.0, to);
        ${PLASMA}
        glow += wash * colMul * 0.30;
      }
      // soot and heat around the skirt
      float sk = smoothstep(5.5, 0.3, P.y + (sn3(vec3(arc * 1.3, P.y * 0.5, 40.0)) - 0.5) * 5.0) * (0.35 + 0.4 * uChar); colMul *= mix(vec3(1.0), vec3(0.35, 0.31, 0.28), sk); roughAdd += sk * 0.25; aniso *= 1.0 - sk;
      glow += vec3(1.0, 0.32, 0.09) * uHeatV * smoothstep(1.6, 0.0, P.y) * 0.45;`,
  });
}

function flap(all: boolean) {
  return hull({ color: new Color(0.68, 0.675, 0.665), metalness: 1, roughness: 0.3 }, {
    uniforms: plasmaU(), head: HEAD + HEX,
    body: /* glsl */ `
      vec3 tang = vec3(1.0, 0.0, 0.0); along = tang; aniso = 0.45;
      bend += (vec3(sn3(P * 1.3), sn3(P * 1.3 + 4.0), 0.0) - 0.5) * 0.05;
      if (${all ? 'true' : 'N0.z > -0.5'}) {
        metalMul = 0.0; aniso = 0.0; ${PLASMA}
        // edges meet the flow first and run hottest; the broad face only smoulders in streaks
        float str = sn3(vec3(P.x * 0.5, P.y * 2.6, 3.0)) * 0.6 + sn3(vec3(P.x * 1.4, P.y * 8.0, 7.0)) * 0.4;
        hot = uPlasma * (0.10 + 0.55 * smoothstep(0.45, 0.8, str) + 2.2 * smoothstep(0.60, 0.05, abs(N0.z)));
        tiles(P.xy, px, uChar, hot, tang, vec3(0.0, 1.0, 0.0));
        colMul = tileC / vec3(0.68, 0.675, 0.665); roughAdd = tileR - 0.3; bend = tileN; cav = cavT;
        glow += tileG * 0.9 + wash * (tileC * 3.0 + 0.014);
      } else {
        float n = sn3(P * vec3(0.9, 2.0, 1.0)) * 0.6 + sn3(P * vec3(4.0, 9.0, 1.0)) * 0.4; vec2 g = abs(fract(P.xy / vec2(1.1, 0.9)) - 0.5);
        float seam = smoothstep(0.488, 0.497, max(g.x, g.y)) * smoothstep(0.2, 0.02, px);
        colMul *= (0.72 + 0.4 * n) * (1.0 - 0.45 * seam); roughAdd += (n - 0.5) * 0.25; cav *= 1.0 - seam * 0.4;
        colMul *= mix(vec3(1.0), vec3(0.80, 0.58, 0.40), uChar * smoothstep(0.45, 0.8, n) * 0.7);
        ${PLASMA} glow += wash * colMul * 0.22;
      }`,
  });
}

/** Grid fins: cast steel, blackened, with bright worn edges and a dull glow after a fast fall. */
function fin() {
  return hull({ color: new Color(0.20, 0.19, 0.185), metalness: 0.9, roughness: 0.46, side: DoubleSide }, {
    uniforms: { uAero: lit.uAero }, head: 'uniform float uAero;',
    body: /* glsl */ `
      float n = sn3(P * 0.8) * 0.5 + sn3(P * 3.1) * 0.3 + sn3(P * 13.0) * 0.2;
      colMul *= mix(vec3(0.42, 0.38, 0.36), vec3(1.35, 1.24, 1.12), n); roughAdd += (n - 0.5) * 0.4;
      bend += (vec3(sn3(P * 5.0), sn3(P * 5.0 + 3.0), sn3(P * 5.0 + 7.0)) - 0.5) * 0.16;
      float worn = smoothstep(0.18, 0.30, abs(P.y)) * smoothstep(0.45, 0.65, n); colMul *= 1.0 + worn * 1.6; roughAdd -= worn * 0.12;
      cav *= mix(1.0, 0.45, smoothstep(0.30, 0.0, abs(P.y)) * (1.0 - abs(N0.y)));
      glow += vec3(1.0, 0.15, 0.025) * uAero * smoothstep(0.1, -0.35, P.y) * (0.4 + 0.8 * n) * 1.3;`,
  });
}

/** Raptor bells: tube-wall ribs, hoop bands, oxide colours; the throat burns white and fades down the bell. */
function bell() {
  return hull({ color: new Color(0.26, 0.24, 0.235), metalness: 1, roughness: 0.34, side: DoubleSide }, {
    vert: ['attribute float aLit; varying float vLit; varying vec3 vBell;', 'vLit = aLit; vBell = position;'], head: 'varying float vLit; varying vec3 vBell;',
    body: /* glsl */ `
      float a = atan(vBell.x, vBell.z), n = sn3(P * 6.0), y = -vBell.y, rib = sin(a * 96.0);
      along = vec3(0.0, 1.0, 0.0); across = vec3(cos(a), 0.0, -sin(a)); aniso = 0.35;
      colMul *= 0.72 + 0.45 * n; roughAdd += (n - 0.5) * 0.2;
      if (gl_FrontFacing) {
        bend += across * rib * 0.10 * smoothstep(0.03, 0.004, px);
        float hoop = smoothstep(0.03, 0.015, abs(fract(y / 0.42) - 0.5) * 0.42) * step(0.1, y) * smoothstep(0.08, 0.01, px); colMul *= 1.0 + hoop * 0.5; bend.y += hoop * 0.1;
        // straw to violet to blue, hottest near the lip
        float ox = clamp(y / 1.8 + (n - 0.5) * 0.4, 0.0, 1.0);
        colMul *= mix(vec3(1.05, 0.98, 0.9), mix(vec3(1.0, 0.72, 0.42), vec3(0.50, 0.52, 0.90), smoothstep(0.45, 0.95, ox)), 0.7 * smoothstep(0.1, 0.6, ox));
        glow += vec3(1.0, 0.22, 0.05) * vLit * 0.8 * smoothstep(0.5, 1.8, y) + vec3(1.0, 0.30, 0.08) * vLit * 0.25;
      } else {
        colMul *= 0.35; roughAdd += 0.25; aniso = 0.0;
        float deep = exp(-y * 2.4);
        glow += (mix(vec3(1.0, 0.34, 0.14), vec3(1.0, 0.80, 0.70), deep) * (3.0 + 46.0 * deep) + vec3(0.75, 0.55, 1.0) * 3.0) * vLit * vLit * (0.92 + 0.08 * rib * smoothstep(0.03, 0.004, px));
      }`,
  });
}

const made = new Map<string, Material>();
const MAKE: Record<string, () => Material> = { booster, ship, flap: () => flap(false), tile: () => flap(true), fin, bell };
/** The Ultra counterpart of one of the standard hull materials, by its `userData.hull` tag. */
export function ultraFor(tag: string): Material {
  let m = made.get(tag);
  if (!m) made.set(tag, (m = MAKE[tag]()));
  return m;
}
