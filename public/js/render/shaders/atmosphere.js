// Atmosphere shell: a ray-vs-sphere in-scatter approximation. All geometry is done in units of
// the planet's distance (angular quantities), because absolute view-space coordinates at 1e8+ km
// lose too much float32 precision.
export const ATMO_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vV;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vV = mv.xyz;
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;

export const ATMO_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uLightView, uSun, uColor;
uniform vec3 uCenterDir;       // unit direction to the planet centre (view space)
uniform float uA, uAs, uDensity; // planet and shell radius as fractions of the distance to the centre
varying vec3 vV;
void main() {
  #include <logdepthbuf_fragment>
  vec3 d = normalize(vV);
  vec3 cr = cross(d, uCenterDir);
  float s2 = dot(cr, cr);                       // sin^2 of the angle between ray and centre
  float m = dot(d, uCenterDir);
  float chord = uAs * uAs - s2;
  if (chord <= 0.0) discard;
  float ch = sqrt(chord);
  float t0 = max(m - ch, 0.0), t1 = m + ch;
  float ground = uA * uA - s2;
  if (ground > 0.0) t1 = min(t1, m - sqrt(ground));   // the planet blocks the far side
  if (t1 <= t0) discard;
  float thick = uAs - uA;
  // Density falls off exponentially with altitude of the ray's closest approach.
  float alt = clamp((sqrt(s2) - uA) / thick, 0.0, 1.0);
  float tau = uDensity * 0.15 * pow((t1 - t0) / thick, 1.6) * exp(-3.2 * alt);   // path length in shell thicknesses
  float amount = 1.0 - exp(-tau);
  // Surface normal at the middle of the chord decides how sunlit this part of the shell is.
  vec3 mid = d * (0.5 * (t0 + t1)) - uCenterDir;
  float sun = dot(normalize(mid), uLightView);
  float day = smoothstep(-0.22, 0.35, sun);
  float twi = exp(-pow((sun - 0.02) / 0.16, 2.0));      // sunset band along the terminator
  vec3 tint = mix(uColor, vec3(1.0, 0.42, 0.16), twi * 0.75);
  // Forward scattering: backlit limbs glow brighter.
  float fwd = pow(max(dot(d, uLightView), 0.0), 5.0);
  float k = day * (0.75 + 1.4 * fwd) + twi * 0.25;
  gl_FragColor = vec4(tint * uSun * k * amount * 1.6, 1.0);
}`;
