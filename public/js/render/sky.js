// The sky at infinity: Milky Way dome, background point stars, and warp star-streaks.
// Everything here rotates with the camera only (never translates).
import * as THREE from "three";
import { equatorialToWorld } from "../data.js";
import { NOISE_GLSL } from "./shaders/noise.js";
import { rng, tempColor } from "./util.js";

const DEG = Math.PI / 180;

// Galactic frame in world axes: x -> galactic centre, z -> north galactic pole, y = z cross x.
function galacticBasis() {
  const z = new THREE.Vector3(...equatorialToWorld(192.86 * DEG, 27.13 * DEG)).normalize();
  const gc = new THREE.Vector3(...equatorialToWorld(266.4 * DEG, -28.94 * DEG));
  const x = gc.sub(z.clone().multiplyScalar(gc.dot(z))).normalize(); // the two catalogue directions are ~90 deg apart; make exact
  const y = new THREE.Vector3().crossVectors(z, x);
  return { x, y, z };
}

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
}`;

const DOME_FRAG = /* glsl */ `
uniform vec3 uGx, uGy, uGz;
uniform float uGain;
varying vec3 vDir;
${NOISE_GLSL}
void main() {
  vec3 d = normalize(vDir);
  float gx = dot(d, uGx), gy = dot(d, uGy), gz = dot(d, uGz);
  float b = asin(clamp(gz, -1.0, 1.0));
  float l = atan(gy, gx);
  float ang = acos(clamp(gx, -1.0, 1.0));               // angle from the galactic centre
  // Thin disc, thick disc, bulge.
  float thin = exp(-pow(abs(b) / 0.085, 1.25));
  float thick = exp(-b * b / (2.0 * 0.30 * 0.30));
  float bulge = exp(-pow(ang / 0.42, 2.0)) * exp(-b * b / (2.0 * 0.22 * 0.22));
  // Patchy brightness along the band, stretched along the plane (z scaled up).
  vec3 q = vec3(gx, gy, gz * 3.5);
  float clumps = 0.45 + 1.1 * fbm(q * 3.0 + 4.0);
  float fine = fbm(q * 14.0 + 9.0);
  // Dust lanes: filamentary dark clumps hugging the plane, offset a little above it.
  float lane = smoothstep(0.52, 0.78, fbm(vec3(gx, gy, gz * 5.0 - 0.15) * 5.5 + 21.0));
  float laneMask = exp(-pow(abs(b - 0.012) / 0.07, 2.0));
  float dust = clamp(lane * laneMask * 1.15, 0.0, 0.92);
  float lum = (thin * 0.50 * clumps + thick * 0.10 + bulge * 1.25) * (0.75 + 0.5 * fine);
  lum *= 1.0 - dust;
  // Unresolved stellar grain.
  lum += 0.10 * thin * pow(vnoise(d * 160.0), 3.0) * (1.0 - dust);
  // Colour: warm bulge, bluish disc, faint pink emission regions.
  vec3 disc = vec3(0.60, 0.72, 1.00), core = vec3(1.0, 0.78, 0.52);
  float warm = clamp(bulge * 1.6 + 0.35 * smoothstep(1.6, 0.0, ang), 0.0, 1.0);
  vec3 col = mix(disc, core, warm);
  col += vec3(0.9, 0.25, 0.35) * 0.18 * smoothstep(0.62, 0.8, fbm(d * 6.0 + 31.0)) * thin;
  // Faint overall sky glow so the void is never pure black.
  vec3 glow = vec3(0.012, 0.016, 0.028);
  gl_FragColor = vec4((col * lum * 0.24 + glow * (0.6 + 0.4 * thick)) * uGain, 1.0);
}`;

export function createSkyMaterial(gain = 1) {
  const g = galacticBasis();
  return new THREE.ShaderMaterial({
    uniforms: { uGx: { value: g.x }, uGy: { value: g.y }, uGz: { value: g.z }, uGain: { value: gain } },
    vertexShader: DOME_VERT,
    fragmentShader: DOME_FRAG,
    side: THREE.BackSide, depthTest: false, depthWrite: false,
  });
}

const STAR_VERT = /* glsl */ `
attribute float aSize;
attribute vec3 aColor;
uniform float uPixelRatio;
varying vec3 vC;
void main() {
  gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelRatio;
  vC = aColor;
}`;
const STAR_FRAG = /* glsl */ `
varying vec3 vC;
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0);
  float a = 1.0 - smoothstep(0.0, 1.0, r);
  a *= a;
  gl_FragColor = vec4(vC * a, 1.0);
}`;

const WARP_VERT = /* glsl */ `
attribute float aEnd;       // 0 = tail, 1 = head
attribute vec3 aColor;
uniform vec3 uVel;          // direction of travel (world)
uniform float uK;           // streak stretch 0..1
varying vec3 vC;
void main() {
  vec3 d = normalize(position);
  vec3 perp = d - uVel * dot(d, uVel);
  vec3 p = mix(normalize(d - uK * perp), d, aEnd);
  float ahead = smoothstep(0.2, 0.95, dot(d, uVel));
  vC = aColor * mix(vec3(1.0), vec3(0.55, 0.75, 1.5), ahead) * aEnd;
  gl_Position = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(p, 1.0);
}`;
const WARP_FRAG = /* glsl */ `
uniform float uWarp;
varying vec3 vC;
void main() { gl_FragColor = vec4(vC * uWarp * 0.55, 1.0); }`;

export const BG_STAR_MAX = 26000;

export function createSky(R) {
  const group = new THREE.Group();

  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), createSkyMaterial(1));
  dome.renderOrder = -100;
  dome.frustumCulled = false;
  group.add(dome);

  // Background stars: density follows the galactic plane, colour from temperature.
  const g = galacticBasis();
  const rand = rng(0x5eed);
  const pos = new Float32Array(BG_STAR_MAX * 3), size = new Float32Array(BG_STAR_MAX), col = new Float32Array(BG_STAR_MAX * 3);
  const bright = [];
  const c = new THREE.Color();
  for (let n = 0; n < BG_STAR_MAX;) {
    const z = rand() * 2 - 1, th = rand() * Math.PI * 2, s = Math.sqrt(1 - z * z);
    const v = new THREE.Vector3(s * Math.cos(th), z, s * Math.sin(th));
    const lat = Math.asin(THREE.MathUtils.clamp(v.dot(g.z), -1, 1));
    if (rand() > 0.3 + 0.7 * Math.exp(-(lat * lat) / (2 * 0.3 * 0.3))) continue;
    const lum = rand() ** 7; // few bright, many faint
    const T = rand() < 0.15 ? 7000 + rand() * 18000 : 3200 + rand() * 4200;
    tempColor(T, c);
    const k = 0.28 + 2.6 * lum * lum;
    pos.set([v.x, v.y, v.z], n * 3);
    size[n] = 1.5 + 2.1 * lum ** 0.5;
    col.set([c.r * k, c.g * k, c.b * k], n * 3);
    if (lum > 0.2 && bright.length < 2600) bright.push(n);
    n++;
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  sg.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
  sg.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
  const starMat = new THREE.ShaderMaterial({
    uniforms: { uPixelRatio: { value: 1 } },
    vertexShader: STAR_VERT, fragmentShader: STAR_FRAG,
    blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
  });
  const stars = new THREE.Points(sg, starMat);
  stars.frustumCulled = false;
  stars.renderOrder = -99;
  group.add(stars);

  // Warp streaks: the brightest stars drawn as lines stretched away from the direction of travel.
  const wp = new Float32Array(bright.length * 6), we = new Float32Array(bright.length * 2), wc = new Float32Array(bright.length * 6);
  bright.forEach((idx, i) => {
    for (let k = 0; k < 2; k++) {
      wp.set(pos.subarray(idx * 3, idx * 3 + 3), (i * 2 + k) * 3);
      wc.set(col.subarray(idx * 3, idx * 3 + 3), (i * 2 + k) * 3);
      we[i * 2 + k] = k;
    }
  });
  const wg = new THREE.BufferGeometry();
  wg.setAttribute("position", new THREE.BufferAttribute(wp, 3));
  wg.setAttribute("aEnd", new THREE.BufferAttribute(we, 1));
  wg.setAttribute("aColor", new THREE.BufferAttribute(wc, 3));
  const warpMat = new THREE.ShaderMaterial({
    uniforms: { uVel: { value: new THREE.Vector3(0, 0, -1) }, uK: { value: 0 }, uWarp: { value: 0 } },
    vertexShader: WARP_VERT, fragmentShader: WARP_FRAG,
    blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
  });
  const streaks = new THREE.LineSegments(wg, warpMat);
  streaks.frustumCulled = false;
  streaks.renderOrder = -98;
  streaks.visible = false;
  group.add(streaks);

  R.scene.add(group);

  return {
    group,
    setQuality(q) { sg.setDrawRange(0, q.bgStars); },
    update(warp, velDir) {
      streaks.visible = warp > 0.01;
      warpMat.uniforms.uWarp.value = warp;
      warpMat.uniforms.uK.value = 0.4 + 0.45 * warp;
      warpMat.uniforms.uVel.value.set(velDir[0], velDir[1], velDir[2]);
      starMat.uniforms.uPixelRatio.value = R.size.pr;
    },
  };
}
