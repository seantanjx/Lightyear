// Shaders for catalogue stars: distant glare sprites, close-up photosphere, corona billboard.
import { NOISE_GLSL } from "./noise.js";

// --- sprites (one Points object, all stars) ---
export const GLARE_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute vec3 aColor;
uniform float uPixelRatio;
varying vec3 vC;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uPixelRatio;
  vC = aColor;
  #include <logdepthbuf_vertex>
}`;
export const GLARE_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec3 vC;
void main() {
  #include <logdepthbuf_fragment>
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r = length(p);
  float core = exp(-r * r * 22.0);
  float halo = exp(-r * 5.5) * 0.30;
  float spikes = 0.45 * (exp(-abs(p.x) * 40.0 - abs(p.y) * 3.0) + exp(-abs(p.y) * 40.0 - abs(p.x) * 3.0));
  float edge = 1.0 - smoothstep(0.75, 1.0, r);
  gl_FragColor = vec4(vC * (core + halo + spikes) * edge, 1.0);
}`;

// --- photosphere ---
export const STAR_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vObj;
varying vec3 vN;
varying vec3 vV;
void main() {
  vObj = position;
  vN = normalize(normalMatrix * position);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vV = -mv.xyz;
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;
export const STAR_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uTime, uSeed, uGain, uSpots;
varying vec3 vObj;
varying vec3 vN;
varying vec3 vV;
${NOISE_GLSL}
void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vObj);
  vec3 p = n + uSeed;
  // Granulation: two scales of convection cells that churn slowly, plus supergranule shading.
  float g1 = fbm(p * 22.0 + vec3(0.0, uTime * 0.03, 0.0));
  float g2 = vnoise(p * 70.0 + uTime * 0.05);
  float gran = 0.78 + 0.45 * g1 + 0.18 * g2;
  // A few dark spots with a penumbra.
  float s = fbm(p * 3.2 + 7.0);
  float spot = smoothstep(0.60, 0.68, s) * uSpots;
  float pen = smoothstep(0.55, 0.60, s) * uSpots;
  gran *= 1.0 - 0.55 * pen - 0.4 * spot;
  float mu = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
  float limb = 1.0 - 0.62 * (1.0 - mu) - 0.12 * (1.0 - mu) * (1.0 - mu);
  // Limb brightening of the hue: edges redder.
  vec3 col = uColor * gran * limb * uGain;
  col *= mix(vec3(1.0, 0.72, 0.5), vec3(1.0), mu * mu);
  gl_FragColor = vec4(col, 1.0);
}`;

// --- corona billboard ---
export const CORONA_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vP;
void main() {
  vP = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;
export const CORONA_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uTime, uSeed, uGain, uInner;   // uInner: star radius as a fraction of the quad half-size
varying vec2 vP;
${NOISE_GLSL}
void main() {
  #include <logdepthbuf_fragment>
  float r = length(vP) / uInner;              // 1 at the limb
  if (r < 0.98) discard;
  float ang = atan(vP.y, vP.x);
  float rays = fbm(vec3(cos(ang) * 2.4, sin(ang) * 2.4, uTime * 0.04 + uSeed));
  float streak = 0.55 + 0.9 * rays;
  float falloff = exp(-(r - 1.0) * 1.7) * 0.55 + exp(-(r - 1.0) * 0.45) * 0.10;
  float edge = 1.0 - smoothstep(0.85, 1.0, length(vP));
  gl_FragColor = vec4(uColor * falloff * streak * uGain * edge, 1.0);
}`;
