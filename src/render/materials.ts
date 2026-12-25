import { Color, DoubleSide, MeshStandardMaterial, Vector3, type IUniform, type WebGLProgramParametersWithUniforms } from 'three';

export const NOISE = /* glsl */ `
float sh1(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float sn3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sh1(i), sh1(i + vec3(1,0,0)), f.x), mix(sh1(i + vec3(0,1,0)), sh1(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(sh1(i + vec3(0,0,1)), sh1(i + vec3(1,0,1)), f.x), mix(sh1(i + vec3(0,1,1)), sh1(i + vec3(1,1,1)), f.x), f.y), f.z);
}
`;

interface Patch {
  uniforms?: Record<string, IUniform>;
  /** Declarations for the fragment shader. */
  head?: string;
  /** Extra vertex declarations and code. */
  vert?: [string, string];
  /** Runs once, before colour: may set colMul, roughAdd, metalMul, glow and bend (object-space normal tilt). */
  body: string;
}

/** Set while the Ultra tier is on: a last change to every surface shader. Null leaves them exactly as written. */
export const ultraPatch: { fn: ((s: WebGLProgramParametersWithUniforms) => void) | null } = { fn: null };

/** MeshStandardMaterial with procedural surface code working in the part's own coordinates. */
export function surface(base: ConstructorParameters<typeof MeshStandardMaterial>[0], p: Patch): MeshStandardMaterial {
  const m = new MeshStandardMaterial(base);
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, p.uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vOP; varying vec3 vON;\n${p.vert?.[0] ?? ''}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n#ifdef USE_INSTANCING\n vOP = (instanceMatrix * vec4(position, 1.0)).xyz;\n#else\n vOP = position;\n#endif\n vON = normal;\n' + (p.vert?.[1] ?? ''));
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vOP; varying vec3 vON;\nuniform mat3 normalMatrix;\n${NOISE}\n${p.head ?? ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 colMul = vec3(1.0), glow = vec3(0.0), bend = vec3(0.0); float roughAdd = 0.0, metalMul = 1.0;
        float px = length(fwidth(vOP)); vec3 P = vOP, N0 = normalize(vON);
        { ${p.body} }
        diffuseColor.rgb *= colMul;`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + roughAdd, 0.04, 1.0);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= metalMul;')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + normalMatrix * bend);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += glow;');
    ultraPatch.fn?.(s);
  };
  m.customProgramCacheKey = () => p.body + (p.head ?? '') + (ultraPatch.fn ? 'ultra' : '');
  return m;
}

/** Shared state the surfaces react to. */
export const surf = {
  uTime: { value: 0 } as IUniform<number>,
  /** Engine glow on the vehicle's base and nearby structure. */
  uHeatV: { value: 0 } as IUniform<number>,
  uScorch: { value: 0.6 } as IUniform<number>,
  uLamp: { value: 0 } as IUniform<number>,
  /** Entry weathering 0..1, and light from the shock layer with the direction it comes from (body axes). */
  uChar: { value: 0 } as IUniform<number>,
  uPlasma: { value: 0 } as IUniform<number>,
  uFlowB: { value: new Vector3(0, 0, 1) } as IUniform<Vector3>,
  uFrost: { value: 1 } as IUniform<number>,
  /** Tanks full of cold propellant: frost from end to end. */
  uLoaded: { value: 0 } as IUniform<number>,
};

// Polished stainless in rings about 1.83 m tall: hairline welds, spot-welded stringers, gentle waviness
const STEEL = /* glsl */ `
  float ang = atan(P.x, P.z), arc = ang * 4.5;
  float ringY = P.y / 1.83, ry = fract(ringY), rid = floor(ringY);
  float weld = smoothstep(0.012, 0.0, min(ry, 1.0 - ry)) * smoothstep(0.22, 0.01, px);
  float fade = smoothstep(0.7, 0.03, px);
  vec3 tang = normalize(vec3(cos(ang), 0.0, -sin(ang)));
  // broad ripples bend the reflected horizon; the finest ones only show close up
  float w1 = sn3(vec3(arc * 0.42, P.y * 0.55, rid * 0.7)) - 0.5, w2 = sn3(vec3(arc * 1.7, P.y * 2.0, rid + 9.0)) - 0.5;
  bend += tang * (w1 * 0.034 + w2 * 0.013) * fade + vec3(0.0, 1.0, 0.0) * ((sn3(vec3(arc * 0.6, P.y * 1.5, 3.0)) - 0.5) * 0.03 * fade + (ry < 0.5 ? 1.0 : -1.0) * weld * 0.07);
  float tone = sh1(vec3(rid, 7.0, 1.0));
  colMul *= 0.965 + 0.05 * tone; colMul *= 1.0 - weld * 0.3;
  float streak = sn3(vec3(arc * 3.2, P.y * 0.09, 2.0)), grain = sn3(vec3(arc * 26.0, P.y * 0.5, 4.0));
  roughAdd += (tone - 0.5) * 0.03 + (streak - 0.5) * 0.09 + (grain - 0.5) * 0.05 * fade;
`;

export function boosterSteel() {
  return surface({ color: new Color(0.639, 0.602, 0.548), metalness: 1, roughness: 0.2 }, {
    uniforms: { uScorch: surf.uScorch, uHeatV: surf.uHeatV, uFrost: surf.uFrost, uLoaded: surf.uLoaded },
    head: 'uniform float uScorch, uHeatV, uFrost, uLoaded;',
    body: STEEL + /* glsl */ `
      // stringers: short dark stitches in a belt at the common dome, sparser rows elsewhere
      float st = abs(fract(arc / 0.52) - 0.5), belt = smoothstep(0.75, 0.6, abs(P.y - 46.3));
      float stitch = smoothstep(0.17, 0.12, st) * belt * smoothstep(0.35, 0.05, px);
      float rows = smoothstep(0.045, 0.0, abs(fract(arc / 1.55) - 0.5)) * step(0.35, fract(P.y / 0.16)) * smoothstep(0.05, 0.006, px) * step(P.y, 45.0);
      colMul *= 1.0 - stitch * 0.62 - rows * 0.2; bend += tang * (stitch * 0.1 + rows * 0.05); roughAdd += stitch * 0.2;
      colMul *= 1.0 - 0.45 * smoothstep(0.12, 0.05, abs(abs(P.y - 46.3) - 0.85)) * smoothstep(0.5, 0.05, px);
      // seam lines down the barrel and inspection covers
      float seam = smoothstep(0.05, 0.015, abs(arc - 0.6)) + smoothstep(0.05, 0.015, abs(arc + 5.2));
      colMul *= 1.0 - 0.35 * seam * smoothstep(0.3, 0.03, px) * step(P.y, 46.0);
      // faint soot, strongest under the fins and above the engines
      float soot = smoothstep(20.0, 4.0, P.y + (sn3(vec3(arc * 0.8, P.y * 0.2, 4.0)) - 0.5) * 12.0) * 0.30
                 + smoothstep(62.0, 70.0, P.y + (sn3(vec3(arc * 0.9, P.y * 0.3, 5.0)) - 0.5) * 7.0) * 0.28;
      soot *= uScorch * (0.55 + 0.7 * streak);
      colMul *= mix(vec3(1.0), vec3(0.36, 0.31, 0.27), clamp(soot, 0.0, 0.8)); roughAdd += soot * 0.26;
      // frost clings to the metal over the cold LOX sump
      float fr = smoothstep(0.42, 0.72, sn3(vec3(arc * 1.1, P.y * 0.75, 12.0)) * 0.65 + sn3(vec3(arc * 4.0, P.y * 2.4, 3.0)) * 0.35 + smoothstep(9.0, 5.8, P.y) * 0.36 - 0.20) * smoothstep(10.5, 7.0, P.y) * uFrost * 0.7;
      if (uLoaded > 0.01) {
        // full tanks: white all over, thinner across the gap between them, streaked where it has slid
        float ice = sn3(vec3(arc * 0.5, P.y * 0.10, 4.0)) * 0.45 + sn3(vec3(arc * 2.4, P.y * 0.32, 9.0)) * 0.35 + sn3(vec3(arc * 8.0, P.y * 0.9, 1.0)) * 0.20;
        float on = smoothstep(0.22, 0.44, ice) * smoothstep(5.2, 6.4, P.y) * smoothstep(67.0, 64.5, P.y) * (1.0 - 0.75 * smoothstep(1.6, 0.7, abs(P.y - 46.3)));
        fr = max(fr, on * uLoaded * (0.72 + 0.28 * ice));
      }
      colMul = mix(colMul, vec3(1.22, 1.24, 1.27), fr * 0.85); metalMul *= 1.0 - fr * 0.9; roughAdd += fr * 0.55;
      glow += vec3(1.0, 0.32, 0.09) * uHeatV * smoothstep(7.4, 5.4, P.y) * 0.5;`,
  });
}

const HEX = /* glsl */ `
vec3 hexCell(vec2 p) { // xy = cell id, z = distance to edge
  const vec2 s = vec2(1.0, 1.7320508);
  vec4 c = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
  vec4 r = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, c.xy) : vec4(h.zw, c.zw + 9.73);
  vec2 q = abs(r.xy);
  hexLocal = r.xy;
  return vec3(r.zw, 0.5 - max(dot(q, s * 0.5), q.x));
}
// uv.x runs round the hull with the airflow, uv.y along it
void tiles(vec2 uv, float px, float burnt, inout vec3 colMul, inout float roughAdd, inout float metalMul, inout vec3 bend, vec3 tang) {
  vec3 h = hexCell(uv / 0.29);
  float r = sh1(vec3(h.xy, 3.0)), r2 = sh1(vec3(h.xy, 8.0)), r3 = sh1(vec3(h.xy, 15.0));
  float near = smoothstep(0.10, 0.012, px);
  vec3 c = vec3(0.0155, 0.0155, 0.0175) * (0.8 + 0.42 * r);
  // blocks of tiles laid a course at a time read as faint panels from further off
  vec2 pan = vec2(uv.x / 1.16, uv.y / 1.83);
  float pr = sh1(vec3(floor(pan), 21.0));
  c *= 0.82 + 0.4 * pr;
  float line = max(smoothstep(0.03, 0.0, min(fract(pan.x), 1.0 - fract(pan.x))) * 0.55, smoothstep(0.018, 0.0, min(fract(pan.y), 1.0 - fract(pan.y)))) * smoothstep(0.3, 0.05, px);
  c *= 1.0 - 0.45 * line;
  // scorched: ash and rust drawn out along the flow
  float s1 = sn3(vec3(uv.x * 0.35, uv.y * 2.1, 5.0)), s2 = sn3(vec3(uv.x * 0.9, uv.y * 7.5, 9.0)), s3 = sn3(vec3(uv * 0.3, 14.0));
  float ash = smoothstep(0.40, 0.82, s1 * 0.55 + s2 * 0.3 + s3 * 0.35) * burnt;
  c = mix(c, mix(vec3(0.115, 0.105, 0.092), vec3(0.17, 0.125, 0.06), smoothstep(0.62, 0.9, s3)), ash * (0.45 + 0.55 * pr));
  c = mix(c, vec3(0.009), smoothstep(0.62, 0.8, s2) * 0.55 * burnt);
  c = mix(c, vec3(0.42, 0.41, 0.39), step(0.9975, r2));
  // pale gap filler standing proud on some edges, dark gaps on the rest, three pin caps a tile
  float edge = smoothstep(0.05, 0.018, h.z) * near;
  float pale = edge * step(0.42, r3) * smoothstep(0.35, 0.6, sn3(vec3(uv * 5.0, 2.0)));
  c = mix(c * (1.0 - 0.7 * edge), vec3(0.24, 0.255, 0.28), pale * 0.8);
  vec2 d = hexLocal; float pin = 1.0;
  for (int i = 0; i < 3; i++) { float t = 2.0943951 * float(i) + 0.52; pin = min(pin, length(d - 0.22 * vec2(cos(t), sin(t)))); }
  c = mix(c, vec3(0.36, 0.37, 0.40), smoothstep(0.034, 0.02, pin) * near * 0.85);
  colMul = c / vec3(0.68, 0.675, 0.665);
  metalMul = 0.0; roughAdd = 0.30 + 0.16 * r + ash * 0.25;
  bend += (tang * (r - 0.5) + vec3(0.0, 1.0, 0.0) * (r2 - 0.5)) * 0.055 * smoothstep(0.12, 0.015, px);
}
`;
const PLASMA_HEAD = 'uniform float uHeatV, uChar, uPlasma; uniform vec3 uFlowB; vec2 hexLocal;\n';
// light of the shock layer spilling round the hull: strongest on faces towards the flow
const PLASMA_GLOW = /* glsl */ `
  float toward = dot(N0, uFlowB);
  glow += mix(vec3(0.55, 0.07, 0.42), vec3(1.0, 0.30, 0.42), smoothstep(0.0, 0.8, toward)) * uPlasma * (0.10 * smoothstep(-0.1, 0.4, toward) + 0.75 * smoothstep(0.3, 1.0, toward));
`;
const plasmaU = () => ({ uHeatV: surf.uHeatV, uChar: surf.uChar, uPlasma: surf.uPlasma, uFlowB: surf.uFlowB });

/** Ship hull: tiles on the windward (+z) side, steel to leeward. */
export function shipHull() {
  return surface({ color: new Color(0.68, 0.675, 0.665), metalness: 1, roughness: 0.22 }, {
    uniforms: plasmaU(),
    head: PLASMA_HEAD + HEX,
    body: STEEL + /* glsl */ `
      float rad = max(length(P.xz), 0.3), side = P.z / rad;
      // the tile line steps in whole courses, then sweeps over the nose
      float edge = 0.02 + 0.05 * step(0.5, fract(P.y / 3.66)) - smoothstep(37.0, 47.0, P.y) * 0.34 - smoothstep(48.0, 52.0, P.y) * 0.8;
      float to = (edge - side) * rad; // metres of steel between here and the tiles
      if (side > edge) {
        colMul = vec3(1.0); roughAdd = 0.0; bend = vec3(0.0);
        tiles(vec2(ang * rad, P.y), px, uChar, colMul, roughAdd, metalMul, bend, tang);
      } else {
        // spot-weld rows, hatches, and heat tint creeping in from the tile line
        float st = abs(fract(arc / 0.30) - 0.5);
        float rib = smoothstep(0.2, 0.13, st) * (smoothstep(0.5, 0.42, abs(P.y - 9.2)) + smoothstep(0.5, 0.42, abs(P.y - 23.4)) + smoothstep(0.5, 0.42, abs(P.y - 33.6))) * smoothstep(0.3, 0.04, px);
        colMul *= 1.0 - rib * 0.55; bend += tang * rib * 0.12;
        float dots = smoothstep(0.10, 0.05, length(vec2(fract(arc / 0.44) - 0.5, (fract(P.y / 0.22) - 0.5) * 0.5))) * step(0.72, sh1(vec3(floor(P.y / 1.83), floor(arc / 0.44), 2.0))) * smoothstep(0.04, 0.006, px);
        colMul *= 1.0 - dots * 0.5;
        float n = sn3(vec3(arc * 0.7, P.y * 0.5, 7.0)) * 0.6 + sn3(vec3(arc * 2.6, P.y * 1.4, 3.0)) * 0.4;
        float heat = uChar * smoothstep(5.2, 0.2, to + (n - 0.5) * 3.4);
        vec3 tint = mix(vec3(0.42, 0.56, 1.0), vec3(1.0, 0.66, 0.20), smoothstep(0.35, 0.8, heat));
        tint = mix(tint, vec3(0.42, 0.24, 0.10), smoothstep(0.82, 1.0, heat));
        colMul *= mix(vec3(1.0), tint * 1.05, clamp(heat * 1.5, 0.0, 0.85)); roughAdd += heat * 0.12;
        colMul *= 1.0 - 0.28 * uChar * smoothstep(0.55, 0.85, n);
      }
      ${PLASMA_GLOW}
      glow += vec3(1.0, 0.32, 0.09) * uHeatV * smoothstep(1.6, 0.0, P.y) * 0.6;`,
  });
}

/** Flaps: tiled windward face and edges, steel leeward face. */
export function flapMat(allTiles = false) {
  return surface({ color: new Color(0.68, 0.675, 0.665), metalness: 1, roughness: 0.3 }, {
    uniforms: plasmaU(),
    head: PLASMA_HEAD + HEX,
    body: /* glsl */ `
      vec3 tang = vec3(1.0, 0.0, 0.0);
      bend += (vec3(sn3(P * 1.3), sn3(P * 1.3 + 4.0), 0.0) - 0.5) * 0.04;
      if (${allTiles ? 'true' : 'N0.z > -0.5'}) tiles(P.xy, px, uChar, colMul, roughAdd, metalMul, bend, tang);
      ${PLASMA_GLOW}`,
  });
}

/** Panelled steel sheet: corrugated heads, tower cladding, the factory. */
export function cladding() {
  return surface({ color: new Color(0.40, 0.415, 0.43), metalness: 0.25, roughness: 0.66 }, {
    body: /* glsl */ `
      bool wall = abs(N0.y) < 0.6;
      float u = abs(N0.x) > abs(N0.z) ? P.z : P.x;
      vec2 cell = vec2(u / 3.1, P.y / 5.9);
      float r = sh1(vec3(floor(cell), 5.0)), e = min(min(fract(cell.x), 1.0 - fract(cell.x)) * 3.1, min(fract(cell.y), 1.0 - fract(cell.y)) * 5.9);
      float n = sn3(vec3(u * 0.5, P.y * 0.11, 3.0)) * 0.6 + sn3(vec3(u * 1.9, P.y * 0.35, 8.0)) * 0.4;
      if (wall) {
        colMul *= 0.72 + 0.34 * r; colMul *= 1.0 - 0.5 * smoothstep(0.09, 0.03, e) * smoothstep(1.2, 0.05, px);
        float cor = sin(u * 13.0); bend += (abs(N0.x) > abs(N0.z) ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)) * cor * 0.16 * smoothstep(0.14, 0.02, px);
        float bolt = smoothstep(0.08, 0.05, length(vec2(fract(u / 0.62) - 0.5, (e - 0.25) * 1.6))) * smoothstep(0.06, 0.01, px);
        colMul *= 1.0 - 0.4 * bolt;
      }
      colMul *= 0.66 + 0.52 * n; roughAdd += (n - 0.5) * 0.2;
      float rust = smoothstep(0.64, 0.86, sn3(vec3(u * 0.9, P.y * 0.16, 11.0)));
      colMul *= mix(vec3(1.0), vec3(0.86, 0.68, 0.54), rust * 0.5);`,
  });
}

/** Grid fins: bare, heat-stained steel. */
export function finMat() {
  return surface({ color: new Color(0.20, 0.19, 0.185), metalness: 0.9, roughness: 0.5, side: DoubleSide }, {
    body: /* glsl */ `
      float n = sn3(P * 0.8) * 0.6 + sn3(P * 3.1) * 0.4;
      colMul *= mix(vec3(0.55, 0.50, 0.47), vec3(1.15, 1.08, 1.0), n);
      roughAdd += (n - 0.5) * 0.25; bend += (vec3(sn3(P * 5.0), sn3(P * 5.0 + 3.0), sn3(P * 5.0 + 7.0)) - 0.5) * 0.12;`,
  });
}

/** Raptor bells: dark regeneratively cooled steel that glows inside while lit. */
export function bellMat() {
  return surface({ color: new Color(0.24, 0.225, 0.22), metalness: 1, roughness: 0.38, side: DoubleSide }, {
    // each instance carries its own thrust level, so only burning engines glow
    vert: ['attribute float aLit; varying float vLit; varying float vBell;', 'vLit = aLit; vBell = position.y;'],
    head: 'varying float vLit; varying float vBell;',
    body: /* glsl */ `
      float n = sn3(P * 6.0); colMul *= 0.75 + 0.4 * n; roughAdd += (n - 0.5) * 0.2;
      colMul *= mix(vec3(1.0), vec3(0.75, 0.68, 0.85), smoothstep(-0.4, -1.2, P.y));
      if (!gl_FrontFacing) { colMul *= 0.35; roughAdd += 0.25; glow += mix(vec3(1.0, 0.42, 0.2), vec3(1.0, 0.78, 0.66), vLit) * vLit * 24.0; }
      else glow += vec3(1.0, 0.25, 0.06) * vLit * 0.5 * smoothstep(-0.2, -1.6, vBell);`,
  });
}

/** Painted structural steel with grime; used by the towers and pad equipment. */
export function structure(color: Color, rough = 0.62, metal = 0.35) {
  return surface({ color, metalness: metal, roughness: rough }, {
    body: /* glsl */ `
      float n = sn3(P * vec3(0.35, 0.09, 0.35)) * 0.6 + sn3(P * 1.7) * 0.4;
      colMul *= 0.66 + 0.55 * n; roughAdd += (n - 0.5) * 0.25;
      float rust = smoothstep(0.66, 0.86, sn3(P * vec3(1.1, 0.3, 1.1) + 11.0));
      colMul *= mix(vec3(1.0), vec3(0.78, 0.55, 0.42), rust * 0.55);`,
  });
}

export function concrete() {
  return surface({ color: new Color(0.40, 0.385, 0.36), metalness: 0, roughness: 0.93 }, {
    body: /* glsl */ `
      float n = sn3(vec3(P.xz * 0.045, 1.0)) * 0.5 + sn3(vec3(P.xz * 0.3, 2.0)) * 0.3 + sn3(vec3(P.xz * 2.3, 3.0)) * 0.2 * smoothstep(1.0, 0.1, px);
      colMul *= 0.55 + 0.8 * n;
      vec2 j = abs(fract(P.xz / 7.5) - 0.5);
      if (N0.y > 0.5) colMul *= 1.0 - 0.38 * smoothstep(0.487, 0.5, max(j.x, j.y)) * smoothstep(0.7, 0.05, px);
      float stain = smoothstep(0.55, 0.9, sn3(vec3(P.xz * 0.02, 7.0)));
      colMul *= mix(vec3(1.0), vec3(0.62, 0.56, 0.5), stain * 0.6);`,
  });
}

/** White tank farm paint. */
export function tankMat() {
  return surface({ color: new Color(0.78, 0.78, 0.76), metalness: 0.05, roughness: 0.42 }, {
    body: /* glsl */ `
      float n = sn3(P * vec3(0.9, 0.12, 0.9)); colMul *= 0.82 + 0.22 * n;
      colMul *= 1.0 - 0.3 * smoothstep(3.0, 0.0, P.y) * n; roughAdd += (n - 0.5) * 0.2;`,
  });
}

/** Lamps: dark by day, bright at night. */
export function lampMat() {
  return surface({ color: new Color(0.5, 0.5, 0.48), metalness: 0, roughness: 0.6 }, {
    uniforms: { uLamp: surf.uLamp }, head: 'uniform float uLamp;',
    body: 'glow += vec3(1.0, 0.88, 0.68) * uLamp * 16.0;',
  });
}
