// Engine plume: a volumetric additive cone. The geometry is a tube (z in 0..1 along the exhaust,
// scaled by plume length); the fragment shader marches the view ray through it.
import { NOISE_GLSL } from "./noise.js";

export const PLUME_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uLen;
varying vec3 vP;
varying vec3 vCam;
void main() {
  vP = position * vec3(1.0, 1.0, uLen);                       // metres, z along the exhaust
  vec3 camLocal = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
  vCam = camLocal * vec3(1.0, 1.0, uLen);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;

export const PLUME_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uLen, uPower, uBoost, uTime, uSeed;
varying vec3 vP;
varying vec3 vCam;
${NOISE_GLSL}

// Emission at point p (x,y across, z along the exhaust, metres).
vec3 plume(vec3 p) {
  float t = p.z / uLen;
  if (t < 0.0 || t > 1.0) return vec3(0.0);
  float r = length(p.xy);
  float ang = atan(p.y, p.x);
  float turb = vnoise(vec3(cos(ang) * 1.5, sin(ang) * 1.5, p.z * 0.35 - uTime * 14.0 + uSeed));
  float R = 1.25 * (1.0 + 0.85 * t) * (1.0 - 0.3 * t * t) * (0.88 + 0.28 * turb);
  float shell = exp(-pow(r / R, 2.0) * 2.4);
  float coreR = R * (0.42 - 0.12 * t);
  float core = exp(-pow(r / coreR, 2.0) * 2.0);
  // Shock diamonds: periodic bright cells in the core, stronger when boosting.
  float cell = pow(0.5 + 0.5 * cos(p.z * 1.15 + uSeed), 5.0);
  float dia = cell * core * (0.6 + 1.4 * uBoost) * (1.0 - t) * smoothstep(0.03, 0.15, t);
  float fade = pow(1.0 - t, 1.3) * smoothstep(0.0, 0.03, t + 0.02);
  vec3 outer = mix(vec3(1.0, 0.30, 0.06), vec3(0.55, 0.62, 1.0), uBoost * 0.7);
  vec3 hot = mix(vec3(1.0, 0.82, 0.55), vec3(0.75, 0.88, 1.0), uBoost);
  vec3 c = outer * shell * 1.1 + hot * core * (1.6 + 1.6 * uBoost) + hot * dia * 2.2;
  return c * fade * (0.85 + 0.3 * turb);
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 o = vP;
  vec3 dir = o - vCam;
  float L = length(dir);
  dir /= L;
  // Distance until the ray leaves the bounding tube (radius 2.6) or the z range.
  float tEnd = 0.0;
  float a = dot(dir.xy, dir.xy), b = dot(o.xy, dir.xy), c = dot(o.xy, o.xy) - 2.6 * 2.6;
  float disc = b * b - a * c;
  tEnd = a > 1e-6 && disc > 0.0 ? (-b + sqrt(disc)) / a : 6.0;
  if (abs(dir.z) > 1e-4) {
    float tz = dir.z > 0.0 ? (uLen - o.z) / dir.z : (0.0 - o.z) / dir.z;
    tEnd = min(tEnd, max(tz, 0.0));
  }
  tEnd = min(tEnd, 40.0);
  const int N = 14;
  float dt = tEnd / float(N);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < N; i++) {
    vec3 p = o + dir * (dt * (float(i) + 0.5));
    acc += plume(p);
  }
  acc *= dt * 0.22 * uPower;
  gl_FragColor = vec4(acc, 1.0);
}`;
