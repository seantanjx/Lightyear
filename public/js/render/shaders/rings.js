// Ring density profile (shared by the ring mesh and by ring shadows cast on the planet),
// plus the ring shader itself.
import { NOISE_GLSL } from "./noise.js";

// uRing = (inner km, outer km, opacity, seed); uCassini > 0.5 enables Saturn's real structure.
export const RING_PROFILE_GLSL = /* glsl */ `
uniform vec4 uRing;
uniform float uCassini;
float band(float r, float a, float b, float w) { return smoothstep(a - w, a + w, r) * (1.0 - smoothstep(b - w, b + w, r)); }
// Optical-depth-like density 0..1 at radius r (km from the planet's centre).
float ringDensity(float r) {
  float s = uRing.w;
  float fine = 0.5 * vnoise(vec3(r * 0.0016, s, 1.0)) + 0.3 * vnoise(vec3(r * 0.014, s, 2.0)) + 0.2 * vnoise(vec3(r * 0.11, s, 3.0));
  if (uCassini > 0.5) {
    float c = 0.26 * band(r, 74500.0, 92000.0, 600.0);                  // C ring
    float b = 0.98 * band(r, 92000.0, 117580.0, 400.0);                 // B ring
    float a = 0.72 * band(r, 122170.0, 136800.0, 300.0);                // A ring
    float cass = 0.06 * band(r, 117580.0, 122170.0, 300.0);             // Cassini division, not quite empty
    float encke = 1.0 - 0.95 * band(r, 133400.0, 133750.0, 60.0);       // Encke gap
    float base = c + b + a + cass;
    return clamp(base * encke * (0.55 + 0.9 * fine), 0.0, 1.0);
  }
  // Generic narrow ringlets (Uranus-style).
  float x = (r - uRing.x) / (uRing.y - uRing.x);
  float thin = smoothstep(0.64, 0.78, fine + 0.12 * sin(x * 40.0)) * 0.9;
  float outer = band(x, 0.94, 0.985, 0.01);
  return clamp(thin + outer, 0.0, 1.0) * band(x, 0.0, 1.0, 0.01);
}`;

export const RING_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vObj;
varying vec3 vV;
void main() {
  vObj = position;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vV = mv.xyz;
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;

export const RING_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform mat3 uRotView;
uniform vec3 uLightView, uSun, uColor;
uniform float uRadiusKm, uK;
varying vec3 vObj;
varying vec3 vV;
${NOISE_GLSL}
${RING_PROFILE_GLSL}
void main() {
  #include <logdepthbuf_fragment>
  // Ring geometry is unit-outer-radius in the object XY plane; Z is the pole.
  vec2 xy = vObj.xy * uRing.y;
  float r = length(xy);
  float dens = ringDensity(r);
  if (dens < 0.004) discard;
  vec3 P = uRotView * vec3(xy, 0.0);                 // planet-centred, view axes, km
  float b = dot(P, uLightView);
  float disc = b * b - (dot(P, P) - uRadiusKm * uRadiusKm);
  float shadow = b < 0.0 ? smoothstep(0.0, 0.04, disc / (uRadiusKm * uRadiusKm)) : 0.0;
  vec3 N = uRotView * vec3(0.0, 0.0, 1.0);
  vec3 V = normalize(-vV);
  float sunSide = dot(N, uLightView), viewSide = dot(N, V);
  bool lit = sunSide * viewSide > 0.0;
  // Seen from the unlit side only thin parts transmit light.
  float k = lit ? 1.0 : 0.12 + 0.55 * (1.0 - dens);
  float sunAngle = abs(sunSide);
  float tone = 0.8 + 0.45 * vnoise(vec3(r * 0.0021, uRing.w, 7.0)) + 0.15 * vnoise(vec3(r * 0.05, uRing.w, 9.0));
  vec3 col = uColor * tone * 2.4 * uSun * k * (1.0 - shadow) * (0.35 + 0.65 * smoothstep(0.0, 0.25, sunAngle));
  col += uColor * 0.01;
  float dist = length(vV) / uK;                       // true km to this fragment
  float alpha = dens * uRing.z * smoothstep(120.0, 3500.0, dist);
  gl_FragColor = vec4(col, alpha);
}`;
