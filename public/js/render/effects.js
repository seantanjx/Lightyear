// Speed sensation and short-lived effects: space-dust streaks, hull particles (RCS puffs,
// impact sparks), and the final post pass (chromatic aberration, vignette, warp tint).
import * as THREE from "three";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { C_KM_S } from "../data.js";
import { clamp, rng, smoothstep } from "./util.js";

// Apparent speed of the dust (km/s) as a function of true speed: log-mapped so motion reads
// from a few km/s up to millions of c.
export const visualSpeed = (speed) => 0.045 * Math.log2(1 + speed);

// Warp amount 0..1: starts at 1 c, saturates around a few hundred c.
export const warpAmount = (speed) => smoothstep(0, 1, clamp(Math.log10(Math.max(speed, 1) / C_KM_S) / 2.5, 0, 1));

const DUST_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aEnd;
uniform vec3 uOffset, uTrail;
uniform float uBox, uAlpha;
varying float vA;
void main() {
  vec3 p = mod(position - uOffset + 0.5 * uBox, uBox) - 0.5 * uBox;   // wrap into a box around the camera
  float edge = 1.0 - clamp(length(p) / (0.5 * uBox), 0.0, 1.0);
  vA = uAlpha * edge * edge * (1.0 - aEnd) * smoothstep(0.0004, 0.004, length(p));
  gl_Position = projectionMatrix * viewMatrix * vec4(p + uTrail * aEnd, 1.0);
  #include <logdepthbuf_vertex>
}`;
const DUST_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying float vA;
void main() {
  #include <logdepthbuf_fragment>
  gl_FragColor = vec4(vec3(0.75, 0.85, 1.0) * vA, 1.0);
}`;

const PART_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute vec4 aColor;
uniform float uFocal;
varying vec4 vC;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aSize * uFocal / max(-mv.z, 1e-6), 1.0, 120.0);
  vC = aColor;
  #include <logdepthbuf_vertex>
}`;
const PART_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec4 vC;
void main() {
  #include <logdepthbuf_fragment>
  float r = length(gl_PointCoord * 2.0 - 1.0);
  float a = (1.0 - smoothstep(0.0, 1.0, r));
  gl_FragColor = vec4(vC.rgb * a * a * vC.a, 1.0);
}`;

export function createDust(R) {
  const MAX = 1500, BOX = 0.4; // km
  const rand = rng(31337);
  const pos = new Float32Array(MAX * 6), end = new Float32Array(MAX * 2);
  for (let i = 0; i < MAX; i++) {
    const x = (rand() - 0.5) * BOX, y = (rand() - 0.5) * BOX, z = (rand() - 0.5) * BOX;
    for (let k = 0; k < 2; k++) { pos.set([x, y, z], (i * 2 + k) * 3); end[i * 2 + k] = k; }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aEnd", new THREE.BufferAttribute(end, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uOffset: { value: new THREE.Vector3() }, uTrail: { value: new THREE.Vector3() }, uBox: { value: BOX }, uAlpha: { value: 0 } },
    vertexShader: DUST_VERT, fragmentShader: DUST_FRAG,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  R.scene.add(lines);
  const travel = new THREE.Vector3();
  return {
    setQuality(q) { geo.setDrawRange(0, Math.min(MAX, q.dust) * 2); },
    update(ship, dt) {
      const vs = visualSpeed(ship.speed);
      const u = mat.uniforms;
      // Dust moves opposite to the velocity: shift the wrap offset along +velDir.
      travel.set(ship.velDir[0], ship.velDir[1], ship.velDir[2]);
      const o = u.uOffset.value;
      o.set((o.x + travel.x * vs * dt) % BOX, (o.y + travel.y * vs * dt) % BOX, (o.z + travel.z * vs * dt) % BOX);
      u.uTrail.value.copy(travel).multiplyScalar(vs * 0.05);   // streak = distance travelled in 50 ms
      u.uAlpha.value = 0.9 * smoothstep(0.1, 12, ship.speed) * (1 - 0.6 * warpAmount(ship.speed));
      lines.visible = u.uAlpha.value > 0.005;
    },
  };
}

// Pooled additive particles in ship-relative world coordinates.
export function createParticles(R, MAX = 700) {
  const px = new Float32Array(MAX * 3), vel = new Float32Array(MAX * 3);
  const age = new Float32Array(MAX), life = new Float32Array(MAX), s0 = new Float32Array(MAX), s1 = new Float32Array(MAX);
  const col = new Float32Array(MAX * 3);
  const outP = new Float32Array(MAX * 3), outS = new Float32Array(MAX), outC = new Float32Array(MAX * 4);
  age.fill(1e9);
  let head = 0;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(outP, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aSize", new THREE.BufferAttribute(outS, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aColor", new THREE.BufferAttribute(outC, 4).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uFocal: { value: 1000 } },
    vertexShader: PART_VERT, fragmentShader: PART_FRAG,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 6;
  R.scene.add(points);

  return {
    // Position/velocity in ship-relative world axes (km, km/s); sizes in km.
    emit(x, y, z, vx, vy, vz, lifeS, size0, size1, r, g, b) {
      const i = head++ % MAX;
      px.set([x, y, z], i * 3); vel.set([vx, vy, vz], i * 3); col.set([r, g, b], i * 3);
      age[i] = 0; life[i] = lifeS; s0[i] = size0; s1[i] = size1;
    },
    update(dt) {
      const off = R.rig.camOff;
      mat.uniforms.uFocal.value = 0.5 * R.size.h * R.size.pr / Math.tan(THREE.MathUtils.degToRad(R.camera.fov) / 2);
      let n = 0;
      for (let i = 0; i < MAX; i++) {
        if (age[i] >= life[i]) continue;
        age[i] += dt;
        if (age[i] >= life[i]) continue;
        const t = age[i] / life[i];
        for (let k = 0; k < 3; k++) px[i * 3 + k] += vel[i * 3 + k] * dt;
        outP[n * 3] = px[i * 3] - off.x; outP[n * 3 + 1] = px[i * 3 + 1] - off.y; outP[n * 3 + 2] = px[i * 3 + 2] - off.z;
        outS[n] = s0[i] + (s1[i] - s0[i]) * t;
        outC[n * 4] = col[i * 3]; outC[n * 4 + 1] = col[i * 3 + 1]; outC[n * 4 + 2] = col[i * 3 + 2];
        outC[n * 4 + 3] = (1 - t) * (1 - t);
        n++;
      }
      geo.setDrawRange(0, n);
      geo.attributes.position.needsUpdate = geo.attributes.aSize.needsUpdate = geo.attributes.aColor.needsUpdate = true;
    },
  };
}

const POST_SHADER = {
  uniforms: { tDiffuse: { value: null }, uWarp: { value: 0 }, uCenter: { value: new THREE.Vector2(0.5, 0.5) }, uAspect: { value: 1 } },
  vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uWarp, uAspect;
    uniform vec2 uCenter;
    varying vec2 vUv;
    void main() {
      vec2 d = vUv - 0.5;
      d.x *= uAspect;
      float r = length(d);
      // Chromatic aberration grows towards the edges and with warp.
      vec2 off = (vUv - uCenter) * (0.0004 + 0.010 * uWarp) * (0.4 + r);
      vec3 col = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
      col *= 1.0 - smoothstep(0.38, 1.15, r) * (0.20 + 0.35 * uWarp);
      // Blue-shifted glow around the point we are flying towards.
      vec2 c = (vUv - uCenter) * vec2(uAspect, 1.0);
      col += vec3(0.03, 0.09, 0.30) * uWarp * exp(-dot(c, c) * 7.0);
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export function createPostPass() {
  const pass = new ShaderPass(POST_SHADER);
  return {
    pass,
    set(warp, center, aspect) {
      pass.uniforms.uWarp.value = warp;
      pass.uniforms.uCenter.value.copy(center);
      pass.uniforms.uAspect.value = aspect;
    },
  };
}

// Cheap FXAA (Lottes' FXAA 1.0 variant) for presets without MSAA. Runs after the tone-mapping OutputPass, on display values.
const FXAA_SHADER = {
  uniforms: { tDiffuse: { value: null }, uInv: { value: new THREE.Vector2(1 / 1280, 1 / 720) } },
  vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uInv;
    varying vec2 vUv;
    float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
    void main() {
      vec3 M = texture2D(tDiffuse, vUv).rgb;
      vec3 NW = texture2D(tDiffuse, vUv + vec2(-1.0, -1.0) * uInv).rgb;
      vec3 NE = texture2D(tDiffuse, vUv + vec2(1.0, -1.0) * uInv).rgb;
      vec3 SW = texture2D(tDiffuse, vUv + vec2(-1.0, 1.0) * uInv).rgb;
      vec3 SE = texture2D(tDiffuse, vUv + vec2(1.0, 1.0) * uInv).rgb;
      float lM = lum(M), lNW = lum(NW), lNE = lum(NE), lSW = lum(SW), lSE = lum(SE);
      float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
      float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
      if (lMax - lMin < max(0.04, lMax * 0.125)) { gl_FragColor = vec4(M, 1.0); return; }
      vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
      float reduce = max((lNW + lNE + lSW + lSE) * 0.03125, 1.0 / 128.0);
      dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), -6.0, 6.0) * uInv;
      vec3 A = 0.5 * (texture2D(tDiffuse, vUv + dir * (1.0 / 3.0 - 0.5)).rgb + texture2D(tDiffuse, vUv + dir * (2.0 / 3.0 - 0.5)).rgb);
      vec3 B = A * 0.5 + 0.25 * (texture2D(tDiffuse, vUv + dir * -0.5).rgb + texture2D(tDiffuse, vUv + dir * 0.5).rgb);
      float lB = lum(B);
      gl_FragColor = vec4((lB < lMin || lB > lMax) ? A : B, 1.0);
    }`,
};

export function createFxaaPass() {
  const pass = new ShaderPass(FXAA_SHADER);
  return {
    pass,
    setSize(w, h) { pass.uniforms.uInv.value.set(1 / w, 1 / h); }, // drawing-buffer pixels
  };
}
