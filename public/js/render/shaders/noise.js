// GLSL noise library shared by sky, planets and stars. Hash-based (no sin), so identical on every GPU.
export const NOISE_GLSL = /* glsl */ `
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float vnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);   // quintic: no visible lattice creases
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y),
    f.z);
}
// 3D gradient (Perlin-style) noise, std ~0.2 like vnoise()-0.5 (peaks reach ~0.8).
// Gradients come from hash33, so there is no sin() and the result is identical on every GPU.
float gnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  #define GRAD(o) dot(hash33(i + o) * 2.0 - 1.0, f - o)
  float r = 1.05 * mix(
    mix(mix(GRAD(vec3(0,0,0)), GRAD(vec3(1,0,0)), u.x), mix(GRAD(vec3(0,1,0)), GRAD(vec3(1,1,0)), u.x), u.y),
    mix(mix(GRAD(vec3(0,0,1)), GRAD(vec3(1,0,1)), u.x), mix(GRAD(vec3(0,1,1)), GRAD(vec3(1,1,1)), u.x), u.y),
    u.z);
  #undef GRAD
  return r;
}
// Per-octave rotation decorrelates the lattice so value noise shows no axis-aligned blockiness.
const mat3 OCT = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
// Fixed-octave fbm, 0..1.
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = OCT * p * 2.03 + 11.7; a *= 0.5; }
  return s;
}
float fbm3(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = OCT * p * 2.03 + 11.7; a *= 0.5; }
  return s / 0.875;
}
vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
`;
