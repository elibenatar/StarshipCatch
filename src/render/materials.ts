import { Color, DoubleSide, MeshStandardMaterial, type IUniform } from 'three';

const NOISE = /* glsl */ `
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
  };
  m.customProgramCacheKey = () => p.body + (p.head ?? '');
  return m;
}

/** Shared state the surfaces react to. */
export const surf = {
  uTime: { value: 0 } as IUniform<number>,
  /** Engine glow on the vehicle's base and nearby structure. */
  uHeatV: { value: 0 } as IUniform<number>,
  uScorch: { value: 0.6 } as IUniform<number>,
  uLamp: { value: 0 } as IUniform<number>,
};

// 304L-type stainless in rings about 1.83 m tall: weld lines, stringer dimples and gentle panel waviness
const STEEL = /* glsl */ `
  float ang = atan(P.x, P.z), arc = ang * 4.5;
  float ringY = P.y / 1.83, ry = fract(ringY), rid = floor(ringY);
  float weld = smoothstep(0.022, 0.0, min(ry, 1.0 - ry)) * smoothstep(0.35, 0.02, px);
  float wob = sn3(vec3(arc * 0.55, P.y * 0.8, rid)) - 0.5, wob2 = sn3(vec3(arc * 1.9, P.y * 2.2, rid + 9.0)) - 0.5;
  float fade = smoothstep(0.6, 0.03, px);
  vec3 tang = normalize(vec3(cos(ang), 0.0, -sin(ang)));
  bend += tang * (wob * 0.05 + wob2 * 0.022) * fade + vec3(0.0, 1.0, 0.0) * ((sn3(vec3(arc * 0.7, P.y * 1.7, 3.0)) - 0.5) * 0.055 * fade + (ry < 0.5 ? 1.0 : -1.0) * weld * 0.10);
  float st = fract(arc / 0.62), dimple = smoothstep(0.05, 0.0, abs(st - 0.5)) * step(0.25, fract(P.y / 0.11)) * smoothstep(0.05, 0.008, px);
  bend += tang * dimple * 0.05;
  float tone = sh1(vec3(rid, 7.0, 1.0));
  colMul *= 0.88 + 0.13 * tone; colMul *= 1.0 - weld * 0.28; colMul *= 1.0 - dimple * 0.08;
  float streak = sn3(vec3(arc * 5.0, P.y * 0.12, 2.0));
  roughAdd += (tone - 0.5) * 0.09 + (streak - 0.5) * 0.10 + weld * 0.15;
`;

export function boosterSteel() {
  return surface({ color: new Color(0.66, 0.655, 0.645), metalness: 1, roughness: 0.25 }, {
    uniforms: { uScorch: surf.uScorch, uHeatV: surf.uHeatV },
    head: 'uniform float uScorch, uHeatV;',
    body: STEEL + /* glsl */ `
      float soot = smoothstep(16.0, 1.0, P.y + (sn3(vec3(arc * 0.8, P.y * 0.25, 4.0)) - 0.5) * 9.0) * 0.75
                 + smoothstep(61.0, 72.0, P.y + (sn3(vec3(arc * 0.9, P.y * 0.3, 5.0)) - 0.5) * 7.0) * 0.45;
      soot *= uScorch * (0.65 + 0.5 * streak);
      colMul *= mix(vec3(1.0), vec3(0.20, 0.17, 0.15), clamp(soot, 0.0, 0.92)); roughAdd += soot * 0.28; metalMul *= 1.0 - soot * 0.45;
      float blue = smoothstep(9.0, 3.0, P.y) * sn3(vec3(arc * 0.5, P.y * 0.6, 8.0));
      colMul *= mix(vec3(1.0), vec3(0.86, 0.80, 1.05), blue * 0.5);
      glow += vec3(1.0, 0.32, 0.09) * uHeatV * smoothstep(2.6, 0.2, P.y) * 1.2;`,
  });
}

const HEX = /* glsl */ `
vec3 hexCell(vec2 p) { // xy = cell id, z = distance to edge
  const vec2 s = vec2(1.0, 1.7320508);
  vec4 c = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
  vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
  vec4 r = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, c.xy) : vec4(h.zw, c.zw + 9.73);
  vec2 q = abs(r.xy);
  return vec3(r.zw, 0.5 - max(dot(q, s * 0.5), q.x));
}
void tiles(vec2 uv, float px, inout vec3 colMul, inout float roughAdd, inout float metalMul, inout vec3 bend, vec3 tang) {
  vec3 h = hexCell(uv / 0.30);
  float r = sh1(vec3(h.xy, 3.0)), r2 = sh1(vec3(h.xy, 8.0));
  float gap = smoothstep(0.045, 0.012, h.z) * smoothstep(0.16, 0.02, px);
  float wear = smoothstep(0.55, 0.95, sn3(vec3(uv * 0.22, 4.0))) * 0.6 + smoothstep(0.7, 1.0, sn3(vec3(uv * 1.1, 9.0))) * 0.3;
  vec3 c = vec3(0.0135, 0.013, 0.0142) * (0.72 + 0.65 * r);
  c = mix(c, vec3(0.075, 0.069, 0.066), wear * (0.3 + 0.7 * r2) * 0.55);
  c = mix(c, vec3(0.52, 0.50, 0.47), step(0.9965, r2));
  colMul = c * mix(1.0, 0.25, gap) / vec3(0.68, 0.675, 0.665);
  metalMul = 0.0; roughAdd = 0.46 + 0.14 * r + wear * 0.12;
  float f = smoothstep(0.12, 0.015, px);
  bend += (tang * (r - 0.5) + vec3(0.0, 1.0, 0.0) * (r2 - 0.5)) * 0.045 * f;
}
`;

/** Ship hull: tiles on the windward (+z) side, steel to leeward. */
export function shipHull() {
  return surface({ color: new Color(0.68, 0.675, 0.665), metalness: 1, roughness: 0.24 }, {
    uniforms: { uHeatV: surf.uHeatV },
    head: 'uniform float uHeatV;\n' + HEX,
    body: STEEL + /* glsl */ `
      float rad = max(length(P.xz), 0.3), side = P.z / rad;
      float edge = 0.02 + 0.03 * step(0.5, fract(P.y / 1.4)) - smoothstep(37.0, 47.0, P.y) * 0.34 - smoothstep(48.0, 52.0, P.y) * 0.8;
      if (side > edge) {
        colMul = vec3(1.0); roughAdd = 0.0; bend = vec3(0.0);
        tiles(vec2(ang * rad, P.y), px, colMul, roughAdd, metalMul, bend, tang);
      }
      glow += vec3(1.0, 0.32, 0.09) * uHeatV * smoothstep(1.6, 0.0, P.y) * 0.6;`,
  });
}
/** Flaps: tiled windward face, steel leeward face. */
export function flapMat() {
  return surface({ color: new Color(0.68, 0.675, 0.665), metalness: 1, roughness: 0.33 }, {
    head: HEX,
    body: /* glsl */ `
      vec3 tang = vec3(1.0, 0.0, 0.0);
      bend += (vec3(sn3(P * 1.3), sn3(P * 1.3 + 4.0), 0.0) - 0.5) * 0.05;
      if (N0.z > -0.5) tiles(P.xy, px, colMul, roughAdd, metalMul, bend, tang);`,
  });
}

/** Grid fins: bare, heat-stained steel. */
export function finMat() {
  return surface({ color: new Color(0.42, 0.40, 0.385), metalness: 1, roughness: 0.46, side: DoubleSide }, {
    body: /* glsl */ `
      float n = sn3(P * 0.8) * 0.6 + sn3(P * 3.1) * 0.4;
      colMul *= mix(vec3(0.55, 0.50, 0.47), vec3(1.15, 1.08, 1.0), n);
      roughAdd += (n - 0.5) * 0.25; bend += (vec3(sn3(P * 5.0), sn3(P * 5.0 + 3.0), sn3(P * 5.0 + 7.0)) - 0.5) * 0.12;`,
  });
}

/** Raptor bells: dark regeneratively cooled steel that glows inside while lit. */
export function bellMat() {
  return surface({ color: new Color(0.44, 0.41, 0.40), metalness: 1, roughness: 0.36, side: DoubleSide }, {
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
