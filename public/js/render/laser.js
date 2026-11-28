// Plasma weapon visuals. Bolts are real projectiles in the sim (state.bolts); each live bolt is drawn here as a
// camera-facing streak with a hot white core fading through orange to deep red, a trail behind it along its
// velocity relative to the ship, and (heavy bolts) a crackling corona and a sparking trail. The visual starts at the
// ship's emitter and converges onto the sim's path within ~0.05 s (the sim fires from the ship's centre).
// Impacts (events.boltHits): fireball, shockwave ring, sparks, a dust plume on the ground; destroyed rocks (events.destroyed)
// add glowing debris and tumbling fragments. Everything that is not a bolt or a charging effect is anchored in
// WORLD space: particles keep a float64 origin in the system frame and are re-expressed relative to the ship every
// frame (like every other body), so they stay put as the ship flies past. All effects live in fixed pools; nothing
// is allocated per frame.
import * as THREE from "three";
import { fromFieldLocal } from "../asteroids.js";
import { BOLT_SPEED, BOLT_SWEEP_MAX, HEAVY_SPEED, relFrom } from "../sim.js";
import { LASER_EMITTERS_M } from "./hullprofile.js";
import { clamp } from "./util.js";

const M = 0.001;

// --- bolt streak ----------------------------------------------------------------------------
// A ribbon from the tail (uA) to the head (uB), camera-relative km, padded past both ends so the round head and the
// fading tail have room. Width is the larger of the real width and a minimum in pixels, so a bolt reads at range.

const BOLT_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec2 aP;                 // x along 0..1 (padded segment), y across -1..1
uniform vec3 uA, uB;               // tail and head, camera-relative (km)
uniform vec3 uW;                   // core half width: x real (km), y minimum (px), z maximum (px, so a bolt close to the camera stays sane)
uniform float uPxK, uWide;         // km per pixel per km of distance; quad half width in core half widths
varying vec2 vS;                   // x: along, km from the tail; y: across -1..1
varying float vW, vLen;
void main() {
  vec3 axis = uB - uA;
  float L = length(axis);
  axis = L > 1e-9 ? axis / L : vec3(0.0, 0.0, -1.0);
  vec3 mid = 0.5 * (uA + uB);
  vec3 side = cross(axis, mid);    // the camera sits at the origin, so this is constant along the bolt
  side = length(side) > 1e-9 ? normalize(side) : vec3(0.0, 1.0, 0.0);
  float wMid = min(max(uW.x, length(mid) * uPxK * uW.y), length(mid) * uPxK * uW.z);
  float ext = wMid * 3.5;
  float s = mix(-ext, L + ext, aP.x);
  vec3 Pc = uA + axis * s;
  float dC = max(length(Pc), 1e-6);
  float w = min(max(uW.x, dC * uPxK * uW.y), dC * uPxK * uW.z);
  vec3 P = Pc + side * aP.y * w * uWide;
  vS = vec2(s, aP.y);
  vW = w;
  vLen = L;
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0);
  #include <logdepthbuf_vertex>
}`;

const BOLT_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uTime, uSeed, uK, uWide, uHeavy;
varying vec2 vS;
varying float vW, vLen;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  #include <logdepthbuf_fragment>
  float w = max(vW, 1e-9);
  float s = vS.x / w, L = max(vLen / w, 1e-3);
  float y = vS.y * uWide;                       // across, in core half widths
  float ay = abs(y);
  float t = clamp(s / L, 0.0, 1.0);             // 0 tail .. 1 head
  float ends = (s > L ? exp(-(s - L) * (s - L) * 0.35) : 1.0) * (s < 0.0 ? exp(-s * s * 0.5) : 1.0);
  float along = (0.10 + pow(t, 1.7)) * ends;
  float dx = s - L;
  float head = exp(-(dx * dx * 0.12 + y * y * 0.55));                    // round, white-hot head
  float core = exp(-y * y * 9.0) * along;
  float mid = exp(-y * y * 1.8) * along;
  float edge = exp(-y * y * 0.45) * along * (1.0 - smoothstep(0.55, 1.0, abs(vS.y)));
  float flick = 1.0 + 0.14 * sin(uTime * 71.0 + uSeed * 9.0 + s * 0.25) + 0.08 * sin(uTime * 113.0 + s * 0.7);
  vec3 white = vec3(1.0, 0.95, 0.85), orange = vec3(1.0, 0.45, 0.10), red = vec3(0.8, 0.08, 0.02);
  vec3 col = mix(orange * 3.0, white * 7.0, smoothstep(0.25, 1.0, t)) * core
           + orange * 3.2 * mid
           + red * 3.0 * edge
           + white * 9.0 * head;
  if (uHeavy > 0.0) {
    float n = vnoise(vec2(s * 0.30 - uTime * 16.0, vS.y * 3.2 + uSeed));
    float ridge = 1.0 - abs(2.0 * vnoise(vec2(s * 0.55 + uTime * 23.0, vS.y * 5.0 - uSeed)) - 1.0);
    float cor = exp(-y * y * 0.12) * (1.0 - smoothstep(0.45, 1.0, abs(vS.y))) * (0.25 + 1.6 * n * n) * (0.35 + 0.65 * t);
    col += (orange * 2.2 + red * 1.2) * cor * uHeavy;
    col += vec3(1.0, 0.7, 0.35) * pow(ridge, 7.0) * 3.2 * (1.0 - smoothstep(0.3, 1.0, abs(vS.y))) * (0.3 + 0.7 * t) * uHeavy;
  }
  col *= flick * uK;
  gl_FragColor = vec4(col, 1.0);
}`;

// --- shockwave ring (camera-facing) -----------------------------------------------------------

const RING_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec2 aP;                 // -1..1 on both axes
uniform vec3 uC, uRight, uUp;      // centre (camera-relative km) and the camera's axes
uniform float uR;                  // ring radius (km)
varying vec2 vUv;
void main() {
  vUv = aP * 1.8;
  vec3 P = uC + (uRight * aP.x + uUp * aP.y) * uR * 1.8;
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0);
  #include <logdepthbuf_vertex>
}`;
const RING_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uAge, uK, uSeed;
varying vec2 vUv;
void main() {
  #include <logdepthbuf_fragment>
  float r = length(vUv);
  float a = atan(vUv.y, vUv.x);
  float wob = 1.0 + 0.02 * sin(a * 7.0 + uSeed) + 0.015 * sin(a * 13.0 - uSeed * 2.0);
  float wd = mix(0.20, 0.07, uAge);
  float ring = exp(-pow((r * wob - 1.0) / wd, 2.0)) * (1.0 - smoothstep(1.25, 1.7, r));
  float disk = (1.0 - smoothstep(0.0, 1.0, r)) * 0.08;
  vec3 col = mix(vec3(3.2, 1.9, 0.9), vec3(1.5, 0.30, 0.05), uAge) * (ring * 1.4 + disk) * pow(1.0 - uAge, 1.4) * uK;
  gl_FragColor = vec4(col, 1.0);
}`;

// --- points (glows, sparks, dust) -------------------------------------------------------------

const PTS_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;             // km
attribute vec4 aColor;
uniform float uFocal, uMinPx, uMaxPx;
varying vec4 vC;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aSize * uFocal / max(-mv.z, 1e-6), uMinPx, uMaxPx) * step(0.0, aSize);
  vC = aColor;
  #include <logdepthbuf_vertex>
}`;
const GLOW_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec4 vC;
void main() {
  #include <logdepthbuf_fragment>
  float r = length(gl_PointCoord * 2.0 - 1.0);
  float a = (exp(-r * r * 4.5) + 0.3 * exp(-r * r * 1.0)) * (1.0 - smoothstep(0.75, 1.0, r));
  gl_FragColor = vec4(vC.rgb * (a * vC.a), 1.0);
}`;
const DUST_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uTint;
varying vec4 vC;
void main() {
  #include <logdepthbuf_fragment>
  float r = length(gl_PointCoord * 2.0 - 1.0);
  float a = pow(1.0 - smoothstep(0.0, 1.0, r), 1.6) * vC.a;
  gl_FragColor = vec4(vC.rgb * uTint * a, a);
}`;

function pointsMaterial(frag, additive, minPx, maxPx) {
  const m = new THREE.ShaderMaterial({
    uniforms: { uFocal: { value: 1000 }, uMinPx: { value: minPx }, uMaxPx: { value: maxPx }, uTint: { value: new THREE.Vector3(1, 1, 1) } },
    vertexShader: PTS_VERT, fragmentShader: frag, transparent: true, depthWrite: false,
  });
  if (additive) m.blending = THREE.AdditiveBlending;
  else {
    m.blending = THREE.CustomBlending; // premultiplied alpha
    m.blendEquation = THREE.AddEquation; m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor;
  }
  return m;
}

function pointsObject(max, mat, order) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(max * 3), size = new Float32Array(max), col = new Float32Array(max * 4);
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aColor", new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
  const obj = new THREE.Points(geo, mat);
  obj.frustumCulled = false;
  obj.renderOrder = order;
  return { obj, geo, pos, size, col };
}

// World-anchored particle pool. `orig` is the float64 spawn point in the system frame; offset/velocity are
// small float32 numbers relative to it, so precision holds anywhere in the system.
function createWorldPoints(R, scene, { max, additive, minPx, maxPx, order }) {
  const mat = pointsMaterial(additive ? GLOW_FRAG : DUST_FRAG, additive, minPx, maxPx);
  const out = pointsObject(max, mat, order);
  scene.add(out.obj);
  const orig = new Float64Array(max * 3);
  const off = new Float32Array(max * 3), vel = new Float32Array(max * 3);
  const age = new Float32Array(max).fill(1e9), life = new Float32Array(max), drag = new Float32Array(max);
  const sz = new Float32Array(max * 2), c0 = new Float32Array(max * 4), c1 = new Float32Array(max * 4);
  let head = 0;
  return {
    mat, obj: out.obj,
    clear() { age.fill(1e9); },
    // (ox,oy,oz): absolute system-frame position (km). Colours are rgba at birth and at death.
    spawn(ox, oy, oz, vx, vy, vz, lifeS, s0, s1, r0, g0, b0, a0, r1, g1, b1, a1, dragK) {
      const i = head++ % max;
      orig[i * 3] = ox; orig[i * 3 + 1] = oy; orig[i * 3 + 2] = oz;
      off[i * 3] = off[i * 3 + 1] = off[i * 3 + 2] = 0;
      vel[i * 3] = vx; vel[i * 3 + 1] = vy; vel[i * 3 + 2] = vz;
      age[i] = 0; life[i] = lifeS; drag[i] = dragK;
      sz[i * 2] = s0; sz[i * 2 + 1] = s1;
      c0[i * 4] = r0; c0[i * 4 + 1] = g0; c0[i * 4 + 2] = b0; c0[i * 4 + 3] = a0;
      c1[i * 4] = r1; c1[i * 4 + 1] = g1; c1[i * 4 + 2] = b1; c1[i * 4 + 3] = a1;
    },
    update(shipPos, camOff, dt) {
      let n = 0;
      for (let i = 0; i < max; i++) {
        if (age[i] >= life[i]) continue;
        age[i] += dt;
        if (age[i] >= life[i]) continue;
        const t = age[i] / life[i];
        const k = drag[i] > 0 ? Math.exp(-drag[i] * dt) : 1;
        for (let a = 0; a < 3; a++) {
          vel[i * 3 + a] *= k;
          off[i * 3 + a] += vel[i * 3 + a] * dt;
          out.pos[n * 3 + a] = orig[i * 3 + a] - shipPos[a] + off[i * 3 + a] - camOff.getComponent(a);
        }
        out.size[n] = sz[i * 2] + (sz[i * 2 + 1] - sz[i * 2]) * t;
        for (let a = 0; a < 4; a++) out.col[n * 4 + a] = c0[i * 4 + a] + (c1[i * 4 + a] - c0[i * 4 + a]) * t;
        n++;
      }
      out.geo.setDrawRange(0, n);
      out.geo.attributes.position.needsUpdate = out.geo.attributes.aSize.needsUpdate = out.geo.attributes.aColor.needsUpdate = true;
    },
  };
}

// --- the module --------------------------------------------------------------------------------

const FRAG_MAX = 384;                   // rock fragments alive at once (two shape meshes)
const MAX_BOLTS = 6;
const RING_MAX = 8;
const CH_N = 48;                        // charge sparks (half per emitter)
const BOLT_TRAIL_S = 0.04;              // trail length in seconds of relative flight
const CONVERGE_S = 0.05;                // the visual bolt joins the sim's path within this time
const _e = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _ax = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
const _mid = [0, (LASER_EMITTERS_M[0][1] + LASER_EMITTERS_M[1][1]) / 2, (LASER_EMITTERS_M[0][2] + LASER_EMITTERS_M[1][2]) / 2];

export function createLaser(R, { ship, asteroids, rig }) {
  const scene = R.scene;

  // Bolts: one camera-facing ribbon per live bolt (a pool; the sim has at most a few in flight).
  const boltGeo = new THREE.BufferGeometry();
  boltGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
  boltGeo.setAttribute("aP", new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), 2));
  boltGeo.setIndex([0, 1, 2, 2, 1, 3]);
  const boltMeshes = Array.from({ length: MAX_BOLTS }, (_, i) => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3(0, 0, -1) }, uW: { value: new THREE.Vector3(0.015, 2, 14) },
        uPxK: { value: 0.002 }, uWide: { value: 2.6 }, uTime: { value: 0 }, uSeed: { value: i * 3.7 }, uK: { value: 1 }, uHeavy: { value: 0 },
      },
      vertexShader: BOLT_VERT, fragmentShader: BOLT_FRAG,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(boltGeo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 7;
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  });

  // Shockwave rings: camera-facing billboards, world-anchored, expanding.
  const ringGeo = new THREE.BufferGeometry();
  ringGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
  ringGeo.setAttribute("aP", new THREE.BufferAttribute(new Float32Array([-1, -1, -1, 1, 1, -1, 1, 1]), 2));
  ringGeo.setIndex([0, 1, 2, 2, 1, 3]);
  const ringMeshes = Array.from({ length: RING_MAX }, () => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uC: { value: new THREE.Vector3() }, uRight: { value: new THREE.Vector3(1, 0, 0) }, uUp: { value: new THREE.Vector3(0, 1, 0) },
        uR: { value: 1 }, uAge: { value: 0 }, uK: { value: 1 }, uSeed: { value: 0 },
      },
      vertexShader: RING_VERT, fragmentShader: RING_FRAG,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(ringGeo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  });
  const rOrig = new Float64Array(RING_MAX * 3);
  const rAge = new Float32Array(RING_MAX).fill(1e9), rLife = new Float32Array(RING_MAX), rR0 = new Float32Array(RING_MAX);
  const rR1 = new Float32Array(RING_MAX), rK = new Float32Array(RING_MAX), rSeed = new Float32Array(RING_MAX);
  let rHead = 0;
  function ringSpawn(x, y, z, life, r0, r1, k) {
    const i = rHead++ % RING_MAX;
    rOrig[i * 3] = x; rOrig[i * 3 + 1] = y; rOrig[i * 3 + 2] = z;
    rAge[i] = 0; rLife[i] = life; rR0[i] = r0; rR1[i] = r1; rK[i] = k; rSeed[i] = Math.random() * 6.28;
  }

  // Fixed glows on the ship: the two emitter lenses (heat colour, muzzle flash, charge) and the charge sparks.
  const fixed = pointsObject(2, pointsMaterial(GLOW_FRAG, true, 5, 150), 8);
  scene.add(fixed.obj);
  fixed.obj.visible = false;
  const charge = pointsObject(CH_N, pointsMaterial(GLOW_FRAG, true, 2, 18), 8);
  scene.add(charge.obj);
  charge.obj.visible = false;
  // A glowing head sprite per bolt, sized in pixels: the ribbon foreshortens to almost nothing when you look along the
  // bolt (the chase camera always does), and this keeps it a fat plasma ball.
  const heads = pointsObject(MAX_BOLTS, pointsMaterial(GLOW_FRAG, true, 4, 110), 8);
  scene.add(heads.obj);
  heads.obj.visible = false;
  const chDir = new Float32Array(CH_N * 3), chPh = new Float32Array(CH_N), chR0 = new Float32Array(CH_N);
  for (let k = 0; k < CH_N; k++) {
    let x, y, z, l;
    do { x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 1e-3);
    l = Math.sqrt(l);
    chDir[k * 3] = x / l; chDir[k * 3 + 1] = y / l; chDir[k * 3 + 2] = z / l;
    chPh[k] = Math.random();
    chR0[k] = 0.016 + 0.022 * Math.random();
  }

  // World-anchored effects.
  const glow = createWorldPoints(R, scene, { max: 2600, additive: true, minPx: 2.2, maxPx: 320, order: 9 });
  const dust = createWorldPoints(R, scene, { max: 420, additive: false, minPx: 3, maxPx: 260, order: 6 });
  let fxSys = null;

  // Light cast on the rock at the latest impact, and a muzzle light on the hull. Created up front so the light count
  // never changes.
  const hitLight = new THREE.PointLight(0xff8a40, 0, 1, 2);
  hitLight.position.set(0, 0, -1);
  scene.add(hitLight);
  const muzzle = new THREE.PointLight(0xff7a30, 0, 0.15, 2);
  scene.add(muzzle);
  const lightO = [0, 0, 0];
  let lightKick = 0, lightDist = 1, muzzleKick = 0;

  // Rock fragments: two shape variants, fixed pools, compacted every frame.
  const fragMat = asteroids.kit.makeMaterial();
  const fragCap = FRAG_MAX;
  const fragMeshes = [0, 1].map((v) => {
    const src = asteroids.kit.geos[v * 2 + 1];
    const g = new THREE.BufferGeometry();
    for (const name of ["position", "normal", "uv"]) g.setAttribute(name, src.attributes[name]);
    g.setAttribute("aHeat", new THREE.InstancedBufferAttribute(new Float32Array(fragCap), 1).setUsage(THREE.DynamicDrawUsage));
    const mesh = new THREE.InstancedMesh(g, fragMat, fragCap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return mesh;
  });
  const fo = new Float64Array(FRAG_MAX * 3), foff = new Float32Array(FRAG_MAX * 3), fvel = new Float32Array(FRAG_MAX * 3);
  const fax = new Float32Array(FRAG_MAX * 3), fang = new Float32Array(FRAG_MAX), fspin = new Float32Array(FRAG_MAX);
  const fsize = new Float32Array(FRAG_MAX), fage = new Float32Array(FRAG_MAX).fill(1e9), flife = new Float32Array(FRAG_MAX);
  const fvar = new Uint8Array(FRAG_MAX);
  let fhead = 0;

  const flash = [0, 0];       // muzzle flash per emitter
  let clock = 0;
  let pxK = 0.002;            // km per pixel per km of distance
  let pq = 1;                 // particle budget factor from the quality preset

  function dirRand(out) {
    let x, y, z, l;
    do { x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 1e-4);
    l = Math.sqrt(l);
    return out.set(x / l, y / l, z / l);
  }

  // A rock was destroyed: flash, shockwave, glowing debris, tumbling fragments and a dust cloud, all at its world
  // position. A heavy blast does it bigger.
  function explode(state, field, rock, heavy) {
    const sp = state.ship;
    if (field.sys !== sp.sys) return;
    const o = fromFieldLocal(field, [rock.x, rock.y, rock.z]);
    const r = rock.r;
    const dx = o[0] - sp.pos[0], dy = o[1] - sp.pos[1], dz = o[2] - sp.pos[2];
    const dist = Math.hypot(dx, dy, dz);
    const K = heavy ? 1.9 : 1.4;
    const rv = Math.max(r, dist * pxK * 12);                  // never smaller than ~12 px on screen

    // Big glows lose brightness as they grow on screen, so a large rock close by does not white out the view.
    const kf = 1 / (1 + (rv * 3 * K) / (dist * pxK) / 220);
    glow.spawn(o[0], o[1], o[2], 0, 0, 0, 0.45, rv * 1.2, rv * 2.6 * (heavy ? 1.3 : 1), 1.5 * kf, 0.62 * kf, 0.2 * kf, 1, 0.4 * kf, 0.07 * kf, 0.02 * kf, 0, 0);
    glow.spawn(o[0], o[1], o[2], 0, 0, 0, 0.18, rv * 0.8, rv * 1.7 * (heavy ? 1.3 : 1), 4.0 * kf, 3.2 * kf, 2.1 * kf, 1, 1.4 * kf, 0.7 * kf, 0.26 * kf, 0, 0);
    ringSpawn(o[0], o[1], o[2], heavy ? 0.9 : 0.6, rv * 0.7, Math.min(rv * (heavy ? 2.4 : 1.9), dist * 0.7), heavy ? 0.8 * kf + 0.15 : 0.8);

    const nd = Math.ceil(Math.min(120, 30 + Math.floor(r * 14)) * K * pq);
    for (let i = 0; i < nd; i++) {
      dirRand(_ax);
      const v = r * (0.5 + 1.7 * Math.random()) * K, life = 0.9 + 1.4 * Math.random(), s0 = Math.max(0.003, r * 0.028 * (0.5 + Math.random()));
      glow.spawn(o[0], o[1], o[2], _ax.x * v, _ax.y * v, _ax.z * v, life, s0, s0 * 0.35, 2.0 * kf + 0.4, (0.8 + 0.5 * Math.random()) * kf + 0.15, 0.2, 1, 0.45, 0.06, 0.01, 0, 0.5);
    }
    const ndu = Math.ceil(16 * K * pq);
    for (let i = 0; i < ndu; i++) {
      dirRand(_ax);
      const v = r * (0.08 + 0.4 * Math.random()) * K, life = 2.4 + 1.2 * Math.random();
      dust.spawn(o[0] + _ax.x * r * 0.3, o[1] + _ax.y * r * 0.3, o[2] + _ax.z * r * 0.3, _ax.x * v, _ax.y * v, _ax.z * v, life,
        r * 0.6, Math.min(r * (1.2 + 0.8 * Math.random()), dist * pxK * 220), 0.55, 0.50, 0.45, 0.5, 0.45, 0.42, 0.40, 0, 0.8);
    }
    const nf = Math.ceil((10 + Math.floor(Math.random() * 21)) * K * (0.45 + 0.55 * pq));
    for (let k = 0; k < nf; k++) {
      const i = fhead++ % FRAG_MAX;
      dirRand(_ax);
      const v = r * (0.25 + 1.0 * Math.random()) * K;
      fo[i * 3] = o[0]; fo[i * 3 + 1] = o[1]; fo[i * 3 + 2] = o[2];
      foff[i * 3] = _ax.x * r * 0.3; foff[i * 3 + 1] = _ax.y * r * 0.3; foff[i * 3 + 2] = _ax.z * r * 0.3;
      fvel[i * 3] = _ax.x * v; fvel[i * 3 + 1] = _ax.y * v; fvel[i * 3 + 2] = _ax.z * v;
      dirRand(_ax);
      fax[i * 3] = _ax.x; fax[i * 3 + 1] = _ax.y; fax[i * 3 + 2] = _ax.z;
      fang[i] = Math.random() * 6.28; fspin[i] = (Math.random() - 0.5) * 7;
      fsize[i] = r * (0.03 + 0.10 * Math.random());
      fage[i] = 0; flife[i] = 2.0 + Math.random();
      fvar[i] = Math.random() < 0.5 ? 0 : 1;
    }
    const reach = heavy ? 45 : 5;
    if (dist < reach) rig.bump((1 - dist / reach) * clamp(0.35 + r * 0.25, 0.35, 1));
  }

  // A bolt landed: fireball (white-hot flash, orange body, dark red smoulder), expanding shockwave ring, sparks and
  // embers; a dust plume on the ground. Heavy bolts do everything ~3x and shake the camera.
  function impactFx(state, hit) {
    const sp = state.ship;
    if (hit.sys !== sp.sys) return;
    const heavy = !!hit.heavy;
    const S = heavy ? 3 : 1;
    const w = hit.world;
    const rx = w[0] - sp.pos[0], ry = w[1] - sp.pos[1], rz = w[2] - sp.pos[2];
    const d = Math.hypot(rx, ry, rz) || 1;
    const rr = hit.r || 0;
    const U = Math.max(heavy ? 0.7 + 0.04 * Math.min(rr, 15) : 0.2 + 0.03 * Math.min(rr, 5), d * pxK * (heavy ? 26 : 14)); // fireball radius, km
    const kf = 1 / (1 + (U * 3.6) / (d * pxK) / 260);                    // big glows dim as they grow on screen
    // Towards the ship, so the rock does not swallow the sprites; up from the ground.
    let nx = w[0], ny = w[1], nz = w[2];
    const toShip = _r.set(-rx / d, -ry / d, -rz / d);
    if (hit.ground && hit.up) {
      _u.set(hit.up[0], hit.up[1], hit.up[2]);
      nx += _u.x * U * 0.2; ny += _u.y * U * 0.2; nz += _u.z * U * 0.2;
    } else {
      const nudge = clamp(rr * 0.35, 0.02, 4);
      nx += toShip.x * nudge; ny += toShip.y * nudge; nz += toShip.z * nudge;
      _u.copy(toShip);
    }

    glow.spawn(nx, ny, nz, 0, 0, 0, 0.16, U * 1.4, U * 2.6, 8 * kf, 6.3 * kf, 4 * kf, 1, 2.6 * kf, 1.1 * kf, 0.4 * kf, 0, 0);          // white-hot flash
    glow.spawn(nx, ny, nz, 0, 0, 0, 0.45, U * 1.3, U * 3.0, 2.6 * kf, 1.05 * kf, 0.27 * kf, 1, 0.8 * kf, 0.14 * kf, 0.03 * kf, 0, 0);    // orange fireball
    glow.spawn(nx, ny, nz, 0, 0, 0, 0.8, U * 1.6, U * 3.0, 0.7 * kf, 0.13 * kf, 0.03 * kf, 0.8, 0.2 * kf, 0.03 * kf, 0.01 * kf, 0, 0);  // dark red smoulder
    const np = Math.ceil(6 * S * pq);
    for (let i = 0; i < np; i++) {
      dirRand(_ax);
      _ax.addScaledVector(_u, 0.9).normalize();
      const life = 0.4 + 0.45 * Math.random();
      const v = (U * (0.8 + 1.8 * Math.random())) / life;
      const sz = U * (0.7 + 0.6 * Math.random());
      glow.spawn(nx, ny, nz, _ax.x * v, _ax.y * v, _ax.z * v, life, sz, sz * 2.2, 2.2 * kf, (0.9 + 0.4 * Math.random()) * kf, 0.25 * kf, 0.9, 0.5 * kf, 0.07 * kf, 0.015 * kf, 0, 1.6);
    }
    const ns = Math.ceil((heavy ? 110 : 34) * pq);
    for (let i = 0; i < ns; i++) {
      dirRand(_ax);
      _ax.addScaledVector(_u, 1.1).normalize();
      const life = 0.3 + 0.8 * Math.random();
      const v = (U * (1.5 + 4.5 * Math.random())) / life;
      const hot = Math.random();
      glow.spawn(nx, ny, nz, _ax.x * v, _ax.y * v, _ax.z * v, life, U * 0.07, U * 0.025, 4 + hot, 2 + hot * 1.4, 0.7 + hot * 0.8, 1, 1.1, 0.2, 0.03, 0, 1.1);
    }
    ringSpawn(nx, ny, nz, heavy ? 0.85 : 0.5, U * 0.35, Math.min(U * (heavy ? 3.6 : 3.0), d * 0.7), heavy ? 0.8 * kf + 0.15 : 0.8);

    if (hit.ground) {
      const nu = Math.ceil((heavy ? 44 : 18) * pq);
      for (let i = 0; i < nu; i++) {
        dirRand(_ax);
        _ax.addScaledVector(_u, -_ax.dot(_u)).normalize();            // along the ground
        const sp1 = U * (0.8 + 2.2 * Math.random()), up1 = U * (0.4 + 1.8 * Math.random()), life = 1.8 + 1.8 * Math.random();
        dust.spawn(nx, ny, nz, _ax.x * sp1 + _u.x * up1, _ax.y * sp1 + _u.y * up1, _ax.z * sp1 + _u.z * up1, life,
          U * 0.8, U * (3 + 2.5 * Math.random()), 0.62, 0.58, 0.53, 0.6, 0.5, 0.47, 0.43, 0, 1.0);
      }
    }

    // Light on the nearby rocks, and shake.
    const k = (heavy ? 5 : 1.2) * U * U;
    if (k > lightKick * 0.5) {
      lightKick = k; lightDist = U * 10;
      lightO[0] = nx; lightO[1] = ny; lightO[2] = nz;
    }
    if (heavy && (hit.rock || hit.ground)) rig.bump(clamp(1.15 - d / 70, 0.3, 1));
    else if (d < 1.5) rig.bump(0.1);
  }

  function updateFragments(sp, dt) {
    const off = R.rig.camOff;
    const counts = [0, 0];
    for (let i = 0; i < FRAG_MAX; i++) {
      if (fage[i] >= flife[i]) continue;
      fage[i] += dt;
      if (fage[i] >= flife[i]) continue;
      const t = fage[i] / flife[i];
      const k = Math.exp(-0.25 * dt);
      for (let a = 0; a < 3; a++) { fvel[i * 3 + a] *= k; foff[i * 3 + a] += fvel[i * 3 + a] * dt; }
      fang[i] += fspin[i] * dt;
      _p.set(fo[i * 3] - sp.pos[0] + foff[i * 3] - off.x, fo[i * 3 + 1] - sp.pos[1] + foff[i * 3 + 1] - off.y, fo[i * 3 + 2] - sp.pos[2] + foff[i * 3 + 2] - off.z);
      _q.setFromAxisAngle(_ax.set(fax[i * 3], fax[i * 3 + 1], fax[i * 3 + 2]), fang[i]);
      const shrink = t > 0.6 ? 1 - ((t - 0.6) / 0.4) ** 1.5 : 1;
      _m.compose(_p, _q, _s.setScalar(fsize[i] * shrink));
      const v = fvar[i], mesh = fragMeshes[v], n = counts[v]++;
      mesh.setMatrixAt(n, _m);
      mesh.geometry.attributes.aHeat.array[n] = 0.9 * Math.max(0, 1 - fage[i] / 1.3) ** 1.5;   // freshly broken rock glows, then cools
    }
    fragMeshes.forEach((m, v) => {
      m.count = counts[v];
      m.instanceMatrix.needsUpdate = true;
      m.geometry.attributes.aHeat.needsUpdate = true;
    });
  }

  function updateRings(sp, off, focalRight, focalUp) {
    for (let i = 0; i < RING_MAX; i++) {
      const m = ringMeshes[i];
      const t = rAge[i] / rLife[i];
      if (!(t < 1)) { m.visible = false; continue; }
      const u = m.material.uniforms;
      const e = 1 - (1 - t) ** 2.4;
      u.uC.value.set(rOrig[i * 3] - sp.pos[0] - off.x, rOrig[i * 3 + 1] - sp.pos[1] - off.y, rOrig[i * 3 + 2] - sp.pos[2] - off.z);
      u.uRight.value.copy(focalRight); u.uUp.value.copy(focalUp);
      u.uR.value = rR0[i] + (rR1[i] - rR0[i]) * e;
      u.uAge.value = t; u.uK.value = rK[i]; u.uSeed.value = rSeed[i];
      m.visible = true;
    }
  }

  function setFixed(i, x, y, z, size, r, g, b, a) {
    fixed.pos[i * 3] = x; fixed.pos[i * 3 + 1] = y; fixed.pos[i * 3 + 2] = z;
    fixed.size[i] = size;
    fixed.col[i * 4] = r; fixed.col[i * 4 + 1] = g; fixed.col[i * 4 + 2] = b; fixed.col[i * 4 + 3] = a;
  }

  const emX = [0, 0], emY = [0, 0], emZ = [0, 0];
  const _right = new THREE.Vector3(), _up = new THREE.Vector3();

  return {
    warm() {
      return [...boltMeshes, ...ringMeshes, fixed.obj, charge.obj, heads.obj, glow.obj, dust.obj, ...fragMeshes];
    },
    update(state, frame) {
      const sp = state.ship;
      const dt = Math.min(frame.dt ?? 1 / 60, 0.1);
      const L = state.laser;
      const off = R.rig.camOff;
      clock += dt;
      if (sp.sys !== fxSys) {
        glow.clear(); dust.clear(); fage.fill(1e9); rAge.fill(1e9); fxSys = sp.sys;
      }

      const focal = 0.5 * R.size.h * R.size.pr / Math.tan(THREE.MathUtils.degToRad(R.camera.fov) / 2);
      pxK = 1 / focal;
      pq = clamp((R.quality.dust ?? 1500) / 1500, 0.35, 1);
      for (const m of [glow.mat, dust.mat, fixed.obj.material, charge.obj.material, heads.obj.material]) m.uniforms.uFocal.value = focal;
      dust.mat.uniforms.uTint.value.set(R.light.color.r, R.light.color.g, R.light.color.b).multiplyScalar(clamp(R.light.radiance, 0.15, 2) * 0.4);

      for (const ev of frame.events?.destroyed ?? []) {
        asteroids.hide(ev.field, ev.rock.seed);
        explode(state, ev.field, ev.rock, !!ev.heavy);
      }
      for (const b of frame.events?.bolts ?? []) {
        if (b.heavy) { flash[0] = flash[1] = 2.2; muzzleKick = Math.max(muzzleKick, 1); rig.bump(0.3); } else { flash[b.emitter] = Math.max(flash[b.emitter], 1); muzzleKick = Math.max(muzzleKick, 0.35); }
      }
      for (const h of frame.events?.boltHits ?? []) impactFx(state, h);

      const heat = L ? L.heat : 0;
      const chg = L && !frame.paused ? L.charge : 0;
      const pul = 0.85 + 0.15 * Math.sin(clock * 28);

      // Emitters: ship-relative positions (camera-relative), rotated with the hull.
      for (let i = 0; i < 2; i++) {
        const e = LASER_EMITTERS_M[i];
        _e.set(e[0] * M, e[1] * M, e[2] * M).applyQuaternion(rig.shipQ);
        emX[i] = _e.x - off.x; emY[i] = _e.y - off.y; emZ[i] = _e.z - off.z;
      }

      // Live bolts.
      const hover = sp.mode === "hover";
      const svx = hover ? sp.vel[0] : sp.velDir[0] * sp.speed, svy = hover ? sp.vel[1] : sp.velDir[1] * sp.speed, svz = hover ? sp.vel[2] : sp.velDir[2] * sp.speed;
      const shipFast = Math.hypot(svx, svy, svz) > BOLT_SWEEP_MAX;
      let nb = 0;
      for (const b of state.bolts ?? []) {
        if (nb >= MAX_BOLTS) break;
        if (b.sys !== sp.sys) continue;
        const mesh = boltMeshes[nb++];
        const rel = relFrom(sp, b.sys, b.pos);
        let vx = b.vel[0] - svx, vy = b.vel[1] - svy, vz = b.vel[2] - svz;
        let rs = Math.hypot(vx, vy, vz);
        const nominal = b.heavy ? HEAVY_SPEED : BOLT_SPEED;
        if (shipFast || rs < 1) { vx = b.vel[0]; vy = b.vel[1]; vz = b.vel[2]; rs = Math.hypot(vx, vy, vz) || 1; }
        const dx = vx / rs, dy = vy / rs, dz = vz / rs;
        const trail = Math.min(BOLT_TRAIL_S * Math.min(rs, nominal * 1.5), nominal * b.age + 0.0004);
        // Start at the emitter, converge onto the sim's path.
        const conv = Math.max(0, 1 - b.age / CONVERGE_S) ** 1.5;
        const e = b.heavy ? _mid : LASER_EMITTERS_M[b.emitter];
        _e.set(e[0] * M, e[1] * M, e[2] * M).applyQuaternion(rig.shipQ).multiplyScalar(conv);
        const hx = rel[0] + _e.x, hy = rel[1] + _e.y, hz = rel[2] + _e.z;
        const u = mesh.material.uniforms;
        u.uB.value.set(hx - off.x, hy - off.y, hz - off.z);
        u.uA.value.set(hx - dx * trail - off.x, hy - dy * trail - off.y, hz - dz * trail - off.z);
        u.uW.value.set(b.heavy ? 0.075 : 0.015, b.heavy ? 5.5 : 4, b.heavy ? 20 : 10);
        u.uWide.value = b.heavy ? 3.2 : 3.0;
        u.uPxK.value = pxK;
        u.uTime.value = clock;
        u.uHeavy.value = b.heavy ? 1 : 0;
        mesh.visible = true;
        const hd = Math.hypot(hx - off.x, hy - off.y, hz - off.z);
        const fl = 1 + 0.15 * Math.sin(clock * 61 + nb * 2.1) + 0.08 * Math.sin(clock * 97 + nb);
        const k = nb - 1;
        heads.pos[k * 3] = hx - off.x; heads.pos[k * 3 + 1] = hy - off.y; heads.pos[k * 3 + 2] = hz - off.z;
        heads.size[k] = hd * pxK * (b.heavy ? 56 : 20);
        heads.col[k * 4] = (b.heavy ? 4.2 : 3.2) * fl; heads.col[k * 4 + 1] = (b.heavy ? 2.0 : 1.5) * fl; heads.col[k * 4 + 2] = (b.heavy ? 0.7 : 0.5) * fl; heads.col[k * 4 + 3] = 1;

        // Sparking trail (heavy) / the odd ember (normal), left in the world behind the bolt.
        const ns = b.heavy ? (Math.random() < 0.6 ? 3 : 2) : (Math.random() < 0.3 ? 1 : 0);
        for (let k = 0; k < ns && dt > 0; k++) {
          const f = Math.random() * trail;
          dirRand(_ax);
          const v = (b.heavy ? 0.06 : 0.03) * (0.4 + Math.random());
          const sz = (b.heavy ? 0.012 : 0.006) * (0.6 + 0.8 * Math.random());
          glow.spawn(sp.pos[0] + hx - dx * f, sp.pos[1] + hy - dy * f, sp.pos[2] + hz - dz * f, _ax.x * v, _ax.y * v, _ax.z * v,
            0.25 + 0.3 * Math.random(), sz, sz * 0.3, 4, 1.7, 0.45, 1, 0.9, 0.12, 0.02, 0, 1.5);
        }
      }
      for (let i = nb; i < MAX_BOLTS; i++) boltMeshes[i].visible = false;
      heads.geo.setDrawRange(0, nb);
      heads.obj.visible = nb > 0;
      heads.geo.attributes.position.needsUpdate = heads.geo.attributes.aSize.needsUpdate = heads.geo.attributes.aColor.needsUpdate = true;

      // Emitter glows: heat colour, muzzle flash (orange), charge build-up (orange to white-hot).
      const dim = 1 - R.rig.eased * 0.85;                       // the dash hides the emitters in first person
      const h2 = heat * heat;
      const cp = chg * pul;
      let fmax = 0;
      for (let i = 0; i < 2; i++) {
        const f = flash[i];
        fmax = Math.max(fmax, f);
        const mx = emX[i], my = emY[i], mz = emZ[i];
        const dist = Math.hypot(mx, my, mz);
        const msize = Math.min(0.0030 + 0.0025 * heat + 0.0045 * Math.min(f, 1.6) + 0.011 * cp, dist * pxK * (34 + 80 * chg));
        setFixed(i, mx, my, mz, msize,
          (0.04 + 1.6 * h2 + f * 2.6 + cp * 3.0 + cp * cp * 2.0) * dim,
          (0.07 + 0.34 * h2 * h2 + f * 1.15 + cp * 1.4 + cp * cp * 2.2) * dim,
          (0.10 + 0.04 * h2 + f * 0.25 + cp * 0.35 + cp * cp * 1.8) * dim,
          heat > 0.02 || f > 0.02 || chg > 0 ? 1 : 0.25);
        flash[i] *= Math.exp(-dt * 14);
      }
      ship.setLaserHeat(Math.max(heat, chg * 0.9), fmax > 0.3);

      // Charge sparks drifting in to the emitters.
      if (chg > 0) {
        for (let k = 0; k < CH_N; k++) {
          const e = k & 1;
          const tau = (clock * 1.9 + chPh[k]) % 1;
          const rad = chR0[k] * (0.5 + 0.9 * chg) * (1 - tau) ** 1.4;
          charge.pos[k * 3] = emX[e] + chDir[k * 3] * rad;
          charge.pos[k * 3 + 1] = emY[e] + chDir[k * 3 + 1] * rad;
          charge.pos[k * 3 + 2] = emZ[e] + chDir[k * 3 + 2] * rad;
          charge.size[k] = 0.0016 * (0.5 + 0.8 * (1 - tau)) * dim;
          const a = chg * Math.sin(Math.PI * tau) * 1.2;
          charge.col[k * 4] = 3.4; charge.col[k * 4 + 1] = 1.7; charge.col[k * 4 + 2] = 0.6; charge.col[k * 4 + 3] = a;
        }
        charge.geo.setDrawRange(0, CH_N);
        charge.geo.attributes.position.needsUpdate = charge.geo.attributes.aSize.needsUpdate = charge.geo.attributes.aColor.needsUpdate = true;
      } else charge.geo.setDrawRange(0, 0);
      charge.obj.visible = chg > 0;

      // Muzzle light on the hull: a spike per shot, plus a steady glow while charging.
      _e.set(0, _mid[1] * M, (_mid[2] - 6) * M).applyQuaternion(rig.shipQ);
      muzzle.position.set(_e.x - off.x, _e.y - off.y, _e.z - off.z);
      muzzle.intensity = (muzzleKick * 0.0035 + cp * 0.0016) * dim;
      muzzleKick *= Math.exp(-dt / 0.05);

      // Light cast on the rock at the latest impact: a kick that dies away.
      lightKick *= Math.exp(-dt * 7);
      hitLight.intensity = lightKick;
      hitLight.distance = lightDist;
      hitLight.position.set(lightO[0] - sp.pos[0] - off.x, lightO[1] - sp.pos[1] - off.y, lightO[2] - sp.pos[2] - off.z);
      fixed.obj.visible = true;
      fixed.geo.attributes.position.needsUpdate = fixed.geo.attributes.aSize.needsUpdate = fixed.geo.attributes.aColor.needsUpdate = true;

      // Rings face the camera.
      _right.set(1, 0, 0).applyQuaternion(R.camera.quaternion);
      _up.set(0, 1, 0).applyQuaternion(R.camera.quaternion);
      for (let i = 0; i < RING_MAX; i++) rAge[i] += dt;
      updateRings(sp, off, _right, _up);

      glow.update(sp.pos, off, dt);
      dust.update(sp.pos, off, dt);
      updateFragments(sp, dt);
    },
  };
}
