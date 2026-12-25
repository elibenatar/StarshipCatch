/**
 * Guards against numbers a graphics card cannot draw. One pixel that is "not a number" turns into a black square
 * as soon as the bloom or the anti-aliasing blurs it, and cards disagree on what makes one: squaring a negative
 * number with pow() is fine on some and not on others. So shaders square with sq(), and buffers are read through safe().
 */
export const SAFE = /* glsl */ `
#ifndef SAFE_GLSL
#define SAFE_GLSL
float sq(highp float x) { return x * x; }
// tested on the bits, because compilers may assume such numbers never occur and drop an ordinary test
highp vec4 safe(highp vec4 c) { return mix(clamp(c, vec4(-60000.0), vec4(60000.0)), vec4(0.0), greaterThan(floatBitsToUint(c) & uvec4(0x7fffffffu), uvec4(0x7f800000u))); }
highp vec3 safe(highp vec3 c) { return safe(vec4(c, 0.0)).rgb; }
#endif
`;
