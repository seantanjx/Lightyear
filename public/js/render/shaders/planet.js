// The planet uber-shader: one program, surface model chosen by uKind (data.js look.kind).
// Terrain is 3D fbm on the object-space normal so features rotate with the body, with
// octave count driven by the pixel footprint so detail keeps appearing as you descend.
import { NOISE_GLSL } from "./noise.js";
import { RING_PROFILE_GLSL } from "./rings.js";

export const KINDS = {
  earth: 0, terran: 1, ocean: 2, rocky: 3, cratered: 4, mars: 5, venus: 6, hazy: 7,
  volcanic: 8, lava: 9, icy: 10, gas: 11, hotgas: 12, ice: 13,
};

export const PLANET_VERT = /* glsl */ `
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

export const PLANET_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform mat3 uRotView;          // object -> view rotation
uniform vec3 uLightView;        // unit vector to the host star, view space
uniform vec3 uSun;              // star colour * radiance
uniform vec3 uColor;            // body.color (linear)
uniform int uKind;
uniform float uSeed, uTime, uStorm, uRadiusKm;
uniform float uQ;               // quality 0..1: scales the fbm / relief / crater octave budget (1 = all)
uniform vec4 uAtmo;             // rgb, density
varying vec3 vObj;
varying vec3 vV;
${NOISE_GLSL}
${RING_PROFILE_GLSL}

float gFw;     // pixel footprint in unit-sphere coordinates, set once in uniform control flow
float gFmax;   // highest octave frequency: features are never finer than ~0.5 km (keeps float32 precise)
float gDet;    // detail grain from relief(), -1..1, for albedo variation up close

// Gradient-noise fbm, ~0..1 around 0.5. Each octave fades out as its cells shrink below ~4 px, so the
// loop ends early (and costs nothing) wherever the planet is small on screen; up close more octaves run.
float fbmG(vec3 p, float f0, int octs, float gain) {
  float a = 0.5, s = 0.0, f = f0;
  int lim = max(min(octs, 3), int(float(octs) * uQ + 0.5));   // the first (continent-scale) octaves always run
  for (int i = 0; i < 12; i++) {
    if (i >= lim || f > gFmax) break;
    float fade = 1.0 - smoothstep(0.09, 0.3, f * gFw);
    if (fade <= 0.0) break;
    // The first octaves stay value noise: gradient noise has no low-frequency energy, and the continent /
    // cloud-bank layout (what you see from afar) must not change. Gradient noise takes over below that.
    s += a * fade * (i < 3 ? vnoise(p * f) - 0.5 : gnoise(p * f));
    p = OCT * p; f *= 2.02; a *= gain;
  }
  return 0.5 + s * 1.15;
}
float fbmL(vec3 p, float f0, int octs) { return fbmG(p, f0, octs, 0.5); }

// Relief height in true-slope units (unit-sphere coordinates): octave k has slope ~ s * decay^k, so
// terrain keeps its character at every scale. Starts at f0, adds octaves as you descend (<= 10, up to
// gFmax). ridged > 0.5 gives creased mountain/ridge profiles. Also leaves a grain value in gDet.
float relief(vec3 p, float f0, float s, float decay, float ridged) {
  float h = 0.0, f = f0, a = s / f0, d = 0.0, w = 1.0;
  int lim = max(3, int(10.0 * uQ + 0.5));
  for (int i = 0; i < 10; i++) {
    if (i >= lim || f > gFmax) break;
    float fade = 1.0 - smoothstep(0.08, 0.3, f * gFw);
    if (fade <= 0.0) break;
    float g = gnoise(p * f);
    float v = ridged > 0.5 ? (0.35 - 2.0 * sqrt(g * g + 0.012)) * 0.7 : g;   // rounded creases, not razor edges
    h += a * fade * v;
    d += w * fade * g;
    p = OCT * p; f *= 2.05; a *= decay / 2.05; w *= 0.8;
  }
  gDet = clamp(d * 1.2, -1.0, 1.0);
  return h;
}

// Dune field: crest lines wander with warped phase; asymmetric (gentle windward, steep slip face).
float dunes(vec3 n, vec3 q, float k, float amp) {
  float fade = 1.0 - smoothstep(0.08, 0.3, k * 0.16 * gFw);
  if (fade <= 0.0) return 0.0;
  float ph = dot(n, normalize(vec3(0.3, 0.9, 0.3))) * k + gnoise(q * 14.0) * 5.0 + gnoise(q * 45.0) * 1.2;
  float s = fract(ph / 6.2832);
  float prof = s < 0.72 ? s / 0.72 : (1.0 - s) / 0.28;
  prof = prof * prof * (3.0 - 2.0 * prof);
  return prof * amp / k * 6.0 * fade;
}

// Crater field: sums bowls, rims and ejecta over several scales (up to 10, as fine as gFmax allows).
// Returns height with slopes that are scale-invariant; ejecta is a brightness mask.
float craters(vec3 p, int scales, out float ejecta) {
  float h = 0.0; ejecta = 0.0;
  float f = 4.0;
  int lim = max(min(scales, 3), int(float(scales) * uQ + 0.5));
  for (int i = 0; i < 10; i++) {
    if (i >= lim || f > gFmax * 0.7) break;
    float fade = 1.0 - smoothstep(0.08, 0.3, f * gFw);
    if (fade <= 0.0) break;
    vec3 q = p * f + float(i) * 7.31;
    vec3 base = floor(q + 0.5) - 1.0;           // 2x2x2 cells around the nearest lattice corner
    float dens = i < 4 ? 0.40 : 0.50;           // fine scales are sparser
    for (int z = 0; z < 2; z++) for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) {
      vec3 cell = base + vec3(float(x), float(y), float(z));
      float on = hash13(cell + 5.5);
      if (on < dens) continue;
      vec3 c = cell + hash33(cell);
      float rr = 0.12 + 0.22 * hash13(cell + 1.7);
      float dist = length(q - c);
      float t = dist / rr;
      // Everything must vanish within 0.5 cell, the reach of the 2x2x2 neighbourhood.
      float reach = 1.0 - smoothstep(0.30, 0.50, dist);
      float bowl = t < 1.0 ? -(1.0 - t * t) * 0.9 : 0.0;
      float rim = 0.35 * exp(-pow((t - 1.0) / 0.16, 2.0));
      float ej = exp(-max(t - 1.0, 0.0) * 2.4) * step(1.0, t);
      h += fade * reach * (bowl + rim) * rr / f * 0.55 * on;
      ejecta += fade * reach * ej * (on - dens);
    }
    f *= 2.3;
  }
  return h;
}

// Screen-space-derivative bump mapping in object space (unit-sphere coords).
vec3 bumpN(vec3 n, vec3 p, float h, float k) {
  vec3 dpx = dFdx(p), dpy = dFdy(p);
  float dhx = dFdx(h), dhy = dFdy(h);
  vec3 r1 = cross(dpy, n), r2 = cross(n, dpx);
  float det = dot(dpx, r1);
  vec3 grad = sign(det) * (dhx * r1 + dhy * r2);
  return normalize(abs(det) * n - k * grad);
}

// Surface outputs
vec3 sAlbedo; float sH; float sWater; float sCloud; float sCloudH; float sBump; vec3 sEmis; float sCity;

void surfTerran(vec3 n, vec3 q, int variant) {
  float sea = variant == 0 ? 0.545 : (variant == 2 ? 0.66 : 0.50 + (hash13(vec3(uSeed)) - 0.5) * 0.08);
  float h = fbmG(q, 1.5, 12, 0.54);              // rougher than 0.5: fractal coastlines at every scale
  float aa = fwidth(h) * 1.2;                    // anti-alias the coastline in screen space
  float land = smoothstep(sea - aa, sea + aa + 0.003, h);
  float shallow = smoothstep(sea - 0.075, sea, h);
  float lat = abs(n.y);
  vec3 deep = variant == 0 ? vec3(0.010, 0.040, 0.135) : uColor * uColor * 0.30;
  vec3 shal = variant == 0 ? vec3(0.035, 0.17, 0.27) : uColor * 0.55;
  vec3 water = mix(deep, shal, shallow * shallow);
  float elev = clamp((h - sea) / 0.36, 0.0, 1.0);
  // Mountains: creased relief on land, taller where the continent is high.
  float mtn = relief(q * 1.7, 24.0, 0.75, 0.84, 1.0) * smoothstep(0.02, 0.35, elev + 0.04);
  float moist = fbmL(q * 1.3 + 17.0, 2.0, 5);
  vec3 forest = vec3(0.060, 0.150, 0.045), grass = vec3(0.170, 0.250, 0.075);
  vec3 desert = vec3(0.440, 0.330, 0.170), rock = vec3(0.240, 0.205, 0.180);
  vec3 landc = mix(forest, grass, smoothstep(0.40, 0.65, moist));
  float arid = smoothstep(0.52, 0.42, moist) * smoothstep(0.85, 0.35, lat);
  landc = mix(landc, desert, arid);
  landc *= 1.0 + gDet * 0.28;
  landc = mix(landc, rock, smoothstep(0.40, 0.90, elev + gDet * 0.12));
  if (variant == 1) landc = mix(landc, uColor * 0.8, 0.45);
  float snowL = smoothstep(0.80, 0.90, lat + elev * 0.22 + (fbmL(q * 3.0, 1.0, 3) - 0.5) * 0.10);
  landc = mix(landc, vec3(0.80, 0.82, 0.85), snowL);
  landc = mix(landc, vec3(0.80, 0.82, 0.85), smoothstep(0.80, 0.97, elev + gDet * 0.2 + mtn * 6.0 - 0.08));   // snow-capped peaks
  float seaIce = smoothstep(0.86, 0.93, lat + (fbmL(q * 4.0, 1.0, 3) - 0.5) * 0.08);
  water = mix(water, vec3(0.72, 0.78, 0.84), seaIce);
  sAlbedo = mix(water, landc, land);
  sWater = (1.0 - land) * (1.0 - seaIce);
  // Continuous across the coast so bump mapping does not outline it; mountains only on land.
  sH = max(h - sea, 0.0) * 0.06 + mtn * land;
  sBump = 1.0;
  vec3 cp = rotY(n, uTime * 0.0035) + uSeed * 1.3;
  vec3 cw = vec3(gnoise(cp * 5.0), gnoise(cp * 5.0 + 7.3), gnoise(cp * 5.0 + 13.7)) * 0.10;   // wispy streaks
  if (variant != 2) {
    // Clouds with a faint shadow cast on the surface.
    float c = fbmG(cp + cw + vec3(3.0, 1.0, 7.0), 2.4, 12, 0.53);
    float edge = variant == 0 ? 0.53 : 0.57;
    float c1 = smoothstep(edge, edge + 0.15, c);
    sCloud = c1 * (0.94 - 0.1 * (1.0 - smoothstep(0.6, 0.8, c)));
    sCloudH = smoothstep(edge - 0.02, edge + 0.32, c) * 0.06;
  } else {
    float c = fbmG(cp + cw + 5.0, 2.8, 12, 0.53);
    sCloud = smoothstep(0.58, 0.78, c) * 0.85;
    sCloudH = smoothstep(0.56, 0.9, c) * 0.05;
  }
  vec3 Lo = uLightView * uRotView;               // star direction in object space
  if (variant == 0 && dot(n, Lo) < 0.12) {        // city lights: night side only
    float pop = smoothstep(0.52, 0.78, fbmL(q * 3.0 + 9.0, 1.0, 4)) * land * smoothstep(0.82, 0.55, lat);
    float dots = pow(vnoise(n * 380.0), 7.0) * 9.0 + pow(vnoise(n * 95.0), 4.0) * 1.2;
    sCity = pop * dots * (1.0 - smoothstep(0.1, 0.3, gFw * 380.0)) + pop * 0.05;
  }
}

void surfRocky(vec3 n, vec3 q, bool mars) {
  float h = fbmL(q, 1.3, 8);
  float maria = smoothstep(0.50, 0.62, fbmL(q * 0.8 + 4.0, 1.5, 5));
  float dust = fbmL(q * 5.0 + 2.0, 1.0, 6);
  float ej;
  float ch = craters(n, mars ? 6 : 8, ej);
  // Wrinkle ridges / hills, plus dune fields where the dust is deep (Mars).
  float rl = relief(q * 1.3 + 8.0, 10.0, mars ? 0.22 : 0.40, 0.80, mars ? 0.0 : 1.0);
  float dn = mars ? dunes(n, q, 900.0, 0.5) * smoothstep(0.42, 0.58, fbmL(q * 2.5 + 3.0, 1.0, 4)) : 0.0;
  vec3 c = uColor * (0.85 + 0.35 * dust);
  c = mix(c, uColor * vec3(0.52, 0.46, 0.44), maria * (mars ? 0.85 : 0.5));
  c *= (1.0 + ej * 0.25) * (1.0 + gDet * 0.22);
  c *= 1.0 + dn * (mars ? 0.5 : 0.0);
  if (mars) {
    float lat = abs(n.y);
    float cap = smoothstep(0.88, 0.93, lat + (fbmL(q * 4.0, 1.0, 5) - 0.5) * 0.08);
    c = mix(c, vec3(0.85, 0.86, 0.88), cap);
  }
  sAlbedo = c;
  sH = h * 0.03 + ch * 2.2 + rl + dn;
  sBump = 1.15;
}

void surfCratered(vec3 n, vec3 q) {
  float ej;
  float ch = craters(n, 9, ej);
  float rl = relief(q * 1.1 + 4.0, 22.0, 0.20, 0.82, 0.0);   // regolith roughness between craters
  float maria = smoothstep(0.52, 0.60, fbmL(q * 0.9 + 3.0, 1.2, 6));
  float v = fbmL(q * 6.0, 1.0, 8);
  vec3 c = uColor * (0.78 + 0.42 * v);
  c = mix(c, c * vec3(0.55, 0.57, 0.62), maria * 0.8);
  c *= (1.0 + ej * 0.55) * (1.0 + gDet * 0.20);
  sAlbedo = c;
  sH = ch * 3.0 + fbmL(q * 2.0, 1.0, 6) * 0.08 + rl;
  sBump = 1.15;
}

void surfVenus(vec3 n, vec3 q) {
  float lat = n.y;
  vec3 p = rotY(n, uTime * 0.004 * (1.0 - 0.4 * lat * lat));
  vec3 w = vec3(fbm3(p * 3.0 + uSeed), fbm3(p * 3.0 + 9.0 + uSeed), fbm3(p * 3.0 + 19.0 + uSeed)) - 0.5;
  float c = fbmL(p * vec3(1.0, 1.7, 1.0) * 2.0 + w * 1.3 + uSeed, 1.0, 12);
  float streak = fbmL(vec3(p.x * 2.0, p.y * 9.0, p.z * 2.0) + w * 0.8, 1.0, 10);
  vec3 c0 = uColor * vec3(1.05, 0.98, 0.85), c1 = uColor * vec3(0.78, 0.62, 0.42);
  sAlbedo = mix(c1, c0, smoothstep(0.30, 0.72, c * 0.6 + streak * 0.5));
  sH = 0.0; sBump = 0.0;
}

void surfHazy(vec3 n, vec3 q) {
  float v = fbmL(rotY(n, uTime * 0.002) * 2.0 + uSeed, 1.0, 11);
  float polar = smoothstep(0.55, 0.9, abs(n.y)) * 0.25;
  sAlbedo = uColor * (0.82 + 0.3 * v) * (1.0 - polar);
  sH = 0.0; sBump = 0.0;
}

void surfVolcanic(vec3 n, vec3 q) {
  float h = fbmL(q, 1.4, 8);
  float rl = relief(q * 1.2, 16.0, 0.35, 0.82, 1.0);
  float sulfur = fbmL(q * 4.0 + 1.0, 1.0, 7);
  vec3 c = mix(uColor * vec3(1.0, 0.95, 0.55), uColor * vec3(1.05, 0.7, 0.35), smoothstep(0.35, 0.65, sulfur));
  c = mix(c, vec3(0.88, 0.86, 0.78), smoothstep(0.62, 0.74, fbmL(q * 2.5 + 6.0, 1.0, 6)) * 0.7);
  c *= 1.0 + gDet * 0.15;
  float f = fbmL(q * 3.0 + 12.0, 1.0, 6);
  float cal = smoothstep(0.70, 0.76, f);                // dark calderas
  float rimC = smoothstep(0.64, 0.70, f) - cal;
  c = mix(c, vec3(0.05, 0.035, 0.03), cal);
  c = mix(c, vec3(0.65, 0.2, 0.05), rimC * 0.5);
  sEmis = vec3(1.0, 0.3, 0.05) * (cal * 0.9 + rimC * 0.25) * smoothstep(0.1, 0.0, gFw * 40.0 - 0.03) * 0.5;
  sAlbedo = c; sH = h * 0.03 + rl; sBump = 0.9;
}

void surfLava(vec3 n, vec3 q) {
  float h = fbmL(q, 1.6, 8);
  float rl = relief(q * 1.2, 16.0, 0.30, 0.82, 1.0);
  float v = fbmL(q * 2.5 + 3.0, 1.0, 8);
  float ridge = 1.0 - abs(fbmL(q * 1.8 + 11.0, 1.0, 10) * 2.0 - 1.0);
  float crack = smoothstep(0.86, 0.985, ridge);
  float hot = smoothstep(0.42, 0.62, fbmL(q * 0.9 + 21.0, 1.0, 5));
  float glow = crack * (0.3 + 0.9 * hot) + smoothstep(0.78, 0.9, 1.0 - v) * 0.18;
  sAlbedo = uColor * 0.16 * (0.7 + 0.6 * v) * (1.0 + gDet * 0.2);
  sEmis = vec3(1.0, 0.32, 0.04) * glow * 4.0 + vec3(1.0, 0.55, 0.15) * pow(crack, 3.0) * hot * 3.0;
  sH = h * 0.03 + ridge * 0.06 + rl; sBump = 1.0;
}

void surfIcy(vec3 n, vec3 q) {
  float v = fbmL(q * 3.0, 1.0, 8);
  float ridge = 1.0 - abs(fbmL(q * 3.4 + 7.0, 1.0, 8) * 2.0 - 1.0);
  float lin = smoothstep(0.90, 0.985, ridge);
  float fr = relief(q * 1.1 + 2.0, 18.0, 0.28, 0.82, 1.0);   // fracture lines and fine ice roughness
  vec3 c = mix(uColor, vec3(0.92, 0.96, 1.0), 0.35 + 0.3 * v);
  c = mix(c, vec3(0.50, 0.30, 0.18), lin * 0.7);
  float ej;
  float ch = craters(n, 6, ej);
  c *= (1.0 + ej * 0.15) * (1.0 + gDet * 0.12);
  sAlbedo = c;
  sH = v * 0.05 + lin * 0.05 + ch * 1.5 + fr; sBump = 0.9;
}

void surfGiant(vec3 n, bool hot, bool ice) {
  float lat = n.y;
  float sh = (hash13(vec3(uSeed)) > 0.5 ? 1.0 : -1.0);
  vec3 p = rotY(n, sh * uTime * 0.006 * (1.0 - 0.5 * lat * lat) * (ice ? 0.5 : 1.0));
  float warp = (fbm3(p * vec3(3.0, 9.0, 3.0) + uSeed) - 0.5) * (ice ? 0.05 : 0.14);
  // Finer shear eddies along the band edges.
  warp += (fbmL(p * vec3(14.0, 40.0, 14.0) + uSeed, 1.0, 8) - 0.5) * (ice ? 0.012 : 0.03);
  float bl = lat + warp;
  float freq = ice ? 5.0 : 11.0;
  float b1 = vnoise(vec3(bl * freq, uSeed, 0.5)), b2 = vnoise(vec3(bl * freq * 2.7 + 3.0, uSeed, 1.5));
  float bands = clamp(0.5 + (b1 - 0.5) * 1.5 + (b2 - 0.5) * 0.6, 0.0, 1.0);
  // Thin filaments between the main belts, each fading out below the pixel size.
  float k3 = freq * 7.0, k4 = freq * 19.0;
  float b3 = vnoise(vec3(bl * k3 + 5.0, uSeed, 2.5)), b4 = vnoise(vec3(bl * k4 + 9.0, uSeed, 3.5));
  bands = clamp(bands + (b3 - 0.5) * 0.30 * (1.0 - smoothstep(0.08, 0.3, k3 * gFw))
                      + (b4 - 0.5) * 0.20 * (1.0 - smoothstep(0.08, 0.3, k4 * gFw)), 0.0, 1.0);
  float turb = fbmG(p * vec3(5.0, 34.0, 5.0) + uSeed, 1.0, 12, 0.55);
  vec3 light = uColor * (ice ? vec3(1.08, 1.06, 1.04) : vec3(1.18, 1.10, 0.98));
  vec3 dark = uColor * (ice ? vec3(0.78, 0.86, 0.95) : vec3(0.62, 0.46, 0.34));
  vec3 c = mix(dark, light, bands);
  c *= 0.88 + 0.24 * turb;
  if (uStorm > 0.5) {
    // One large storm oval with a swirling interior.
    float lon = atan(n.z, n.x) + sh * uTime * 0.0012;
    float dl = abs(atan(sin(lon - 1.0), cos(lon - 1.0)));
    float lat0 = ice ? 0.22 : -0.32, rx = ice ? 0.35 : 0.30, ry = ice ? 0.14 : 0.115;
    float d2 = (dl * dl) / (rx * rx) + ((asin(clamp(lat, -1.0, 1.0)) - asin(lat0)) * (asin(clamp(lat, -1.0, 1.0)) - asin(lat0))) / (ry * ry);
    float inside = 1.0 - smoothstep(0.7, 1.0, d2);
    vec3 sp = rotY(n, (1.0 - d2) * 1.8);
    float swirl = fbmL(sp * vec3(9.0, 22.0, 9.0), 1.0, 9);
    vec3 storm = ice ? vec3(0.03, 0.06, 0.18) : mix(vec3(0.62, 0.25, 0.12), vec3(0.88, 0.58, 0.40), swirl);
    c = mix(c, storm, inside * 0.9);
    c = mix(c, c * 1.35, smoothstep(0.7, 1.0, d2) * (1.0 - smoothstep(1.0, 1.6, d2)) * 0.5);
  }
  if (ice) c = mix(c, c * vec3(0.9, 1.0, 1.05) + 0.03, smoothstep(0.6, 1.0, abs(lat)) * 0.5);
  if (hot) sEmis = vec3(1.0, 0.35, 0.08) * (0.02 + 0.12 * pow(1.0 - bands, 2.0)) ;
  sAlbedo = c; sH = 0.0; sBump = 0.0;
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vObj);
  gFw = length(fwidth(n));
  gFmax = min(uRadiusKm * 2.0, 16000.0);
  gDet = 0.0;
  vec3 q = n + uSeed * vec3(1.0, 0.73, 1.31);
  sAlbedo = uColor; sH = 0.0; sWater = 0.0; sCloud = 0.0; sCloudH = 0.0; sBump = 0.0; sEmis = vec3(0.0); sCity = 0.0;

  if (uKind == 0) surfTerran(n, q, 0);
  else if (uKind == 1) surfTerran(n, q, 1);
  else if (uKind == 2) surfTerran(n, q, 2);
  else if (uKind == 3) surfRocky(n, q, false);
  else if (uKind == 4) surfCratered(n, q);
  else if (uKind == 5) surfRocky(n, q, true);
  else if (uKind == 6) surfVenus(n, q);
  else if (uKind == 7) surfHazy(n, q);
  else if (uKind == 8) surfVolcanic(n, q);
  else if (uKind == 9) surfLava(n, q);
  else if (uKind == 10) surfIcy(n, q);
  else if (uKind == 11) surfGiant(n, false, false);
  else if (uKind == 12) surfGiant(n, true, false);
  else surfGiant(n, false, true);

  vec3 nb = sBump > 0.0 ? bumpN(n, n, sH, sBump) : n;
  vec3 Nv = normalize(uRotView * nb);
  vec3 Nc = Nv;
  if (uKind <= 2) Nc = normalize(uRotView * bumpN(n, n, sCloudH, 1.0));   // cloud pillows catch the light
  vec3 Ns = normalize(uRotView * n);
  vec3 L = uLightView;
  vec3 V = normalize(-vV);

  float sph = dot(Ns, L);
  float wrap = 0.04 + 0.28 * uAtmo.w;
  float diff = clamp((dot(Nv, L) + wrap) / (1.0 + wrap), 0.0, 1.0);
  diff *= smoothstep(-0.09 - 0.3 * wrap, 0.05, sph);   // relief still catches low sun just past the terminator

  // Ring shadow on the planet: trace towards the star to the ring plane (object y = 0).
  if (uRing.y > 0.0) {
    vec3 Lo = uLightView * uRotView;          // light direction in object space
    vec3 P = n * uRadiusKm;
    float t = -P.y / (abs(Lo.y) < 1e-4 ? 1e-4 : Lo.y);
    float r = length((P + Lo * t).xz);
    float shade = t > 0.0 ? ringDensity(r) * uRing.z : 0.0;
    diff *= 1.0 - 0.9 * shade;
  }

  vec3 albedo = sAlbedo;
  // Cloud layer: smooth, lit by the geometric normal, over the surface.
  float cl = sCloud;
  float cdiff = clamp((dot(Nc, L) + wrap) / (1.0 + wrap), 0.0, 1.0) * smoothstep(-0.12, 0.08, sph);
  vec3 col = albedo * uSun * diff * (1.0 - 0.55 * cl);

  // Ocean sun glint (clouds hide it).
  vec3 H = normalize(L + V);
  float nh = max(dot(Ns, H), 0.0);
  float spec = (pow(nh, 220.0) * 2.5 + pow(nh, 22.0) * 0.12) * sWater * (1.0 - cl) * smoothstep(0.0, 0.12, sph);
  col += uSun * spec;

  col = mix(col, vec3(0.95, 0.96, 0.98) * uSun * cdiff, cl);

  // Night side: faint starlight, city lights, own emission.
  col += albedo * 0.010;
  float night = 1.0 - smoothstep(-0.10, 0.08, sph);
  col += vec3(1.0, 0.68, 0.32) * sCity * night * (1.0 - cl * 0.85) * 1.6;
  col += sEmis;

  // Limb haze that ties the surface to the atmosphere shell.
  float mu = max(dot(Ns, V), 0.0);
  col += uAtmo.rgb * uSun * pow(1.0 - mu, 3.2) * uAtmo.w * 0.25 * smoothstep(-0.25, 0.35, sph);
  gl_FragColor = vec4(col, 1.0);
}`;
