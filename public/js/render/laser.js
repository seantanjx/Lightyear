// Mining laser visuals: one hitscan pulse per shot (a short, very bright bolt from each nose emitter to the contact
// point, a muzzle flash, an impact flash and a spark burst), rock-destruction effects. Everything that is not the beam itself (sparks, flashes, debris, dust, rock fragments) is
// anchored in WORLD space: particles keep a float64 origin in the system frame and are re-expressed
// relative to the ship every frame (like every other body), so they stay put as the ship flies past.
// All effects live in fixed pools; nothing is allocated per frame.
import * as THREE from "three";
import { fromFieldLocal } from "../asteroids.js";
import { LASER_PULSE_TIME } from "../sim.js";
import { LASER_EMITTERS_M } from "./hullprofile.js";
import { clamp } from "./util.js";

const M = 0.001;

// --- bolt -----------------------------------------------------------------------------------
// A pulse is a bright streak that races from the emitter to the contact point (uHead) with its tail close behind
// (uTail), both as fractions of the length, while everything fades out (uK).

const BEAM_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec2 aP;                 // x along the bolt 0..1, y across -1..1
uniform vec3 uA, uB;               // emitter and contact point, camera-relative (km)
uniform vec2 uW;                   // x: half width (km), y: minimum half width (px)
uniform float uPxK;                // km per pixel per km of distance
varying vec2 vUv;
void main() {
  vec3 P = mix(uA, uB, aP.x);
  vec3 axis = normalize(uB - uA);
  vec3 side = cross(axis, uA);     // the camera sits at the origin, so this is constant along the bolt
  side = length(side) > 1e-9 ? normalize(side) : vec3(0.0, 1.0, 0.0);
  float w = max(uW.x, length(P) * uPxK * uW.y);
  vUv = aP;
  gl_Position = projectionMatrix * viewMatrix * vec4(P + side * aP.y * w, 1.0);
  #include <logdepthbuf_vertex>
}`;

const BEAM_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uLen, uK, uHeat, uHead, uTail;
varying vec2 vUv;
void main() {
  #include <logdepthbuf_fragment>
  float y = abs(vUv.y);
  float xs = vUv.x;
  float seg = smoothstep(uTail - 0.02, uTail + 0.03, xs) * (1.0 - smoothstep(uHead - 0.015, uHead, xs));
  float lead = exp(-max(uHead - xs, 0.0) * 18.0);                          // brightest at the leading edge
  float core = exp(-y * y * 40.0);
  float mid = exp(-y * y * 6.0);
  vec3 col = vec3(1.0, 0.97, 0.92) * core * 6.0 + vec3(0.25, 0.80, 1.0) * mid * 1.6;
  col *= seg * (0.45 + 0.55 * lead) * uK * smoothstep(0.0, 0.003 / max(uLen, 1e-3), xs);
  col = mix(col, col * vec3(1.0, 0.82, 0.68), uHeat * 0.5);                // warms as the emitters heat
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

const FRAG_MAX = 256;                    // rock fragments alive at once (two shape meshes)
const _fwd = new THREE.Vector3(), _e = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _ax = new THREE.Vector3();

export function createLaser(R, { ship, asteroids, rig }) {
  const scene = R.scene;

  // Bolts: one ribbon per emitter, shown for LASER_PULSE_TIME after each shot.
  const beamGeo = new THREE.BufferGeometry();
  beamGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
  beamGeo.setAttribute("aP", new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), 2));
  beamGeo.setIndex([0, 1, 2, 2, 1, 3]);
  const beams = LASER_EMITTERS_M.map(() => {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3(0, 0, -1) }, uW: { value: new THREE.Vector2(0.0012, 4.5) },
        uPxK: { value: 0.002 }, uLen: { value: 1 }, uK: { value: 0 }, uHeat: { value: 0 }, uHead: { value: 1 }, uTail: { value: 0 },
      },
      vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(beamGeo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 7;
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  });
  // The latest pulse: contact point as an absolute system-frame position (it must not follow the ship), and its age.
  const pulse = { age: Infinity, ox: 0, oy: 0, oz: 0, sys: null };

  // Fixed glows: the two emitter lenses (heat colour + muzzle flash).
  const fixed = pointsObject(2, pointsMaterial(GLOW_FRAG, true, 5, 110), 8);
  scene.add(fixed.obj);
  fixed.obj.visible = false;

  // World-anchored effects.
  const glow = createWorldPoints(R, scene, { max: 1100, additive: true, minPx: 2.2, maxPx: 120, order: 9 });
  const dust = createWorldPoints(R, scene, { max: 260, additive: false, minPx: 3, maxPx: 220, order: 6 });
  let fxSys = null;

  // Light cast on the rock at the contact point. Created up front so the light count never changes.
  const hitLight = new THREE.PointLight(0xff8a40, 0, 0.7, 2);
  hitLight.position.set(0, 0, -1);
  scene.add(hitLight);

  // Rock fragments: two shape variants, fixed pools, compacted every frame.
  const fragMat = asteroids.kit.makeMaterial();
  const fragCap = FRAG_MAX / 2;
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

  let lightKick = 0;

  function dirRand(out) {
    let x, y, z, l;
    do { x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 1e-4);
    l = Math.sqrt(l);
    return out.set(x / l, y / l, z / l);
  }

  // A rock was destroyed: flash, glowing debris, tumbling fragments and a dust cloud, all at its world position.
  function explode(state, field, rock) {
    const sp = state.ship;
    if (field.sys !== sp.sys) return;
    const o = fromFieldLocal(field, [rock.x, rock.y, rock.z]);
    const r = rock.r;
    const dx = o[0] - sp.pos[0], dy = o[1] - sp.pos[1], dz = o[2] - sp.pos[2];
    const dist = Math.hypot(dx, dy, dz);

    glow.spawn(o[0], o[1], o[2], 0, 0, 0, 0.30, r * 1.4, r * 3.6, 0.9, 0.6, 0.3, 1, 0.35, 0.08, 0.02, 0, 0);
    glow.spawn(o[0], o[1], o[2], 0, 0, 0, 0.14, r * 0.8, r * 1.9, 1.8, 1.7, 1.5, 1, 1.0, 0.75, 0.5, 0, 0);

    const nd = Math.min(80, 30 + Math.floor(r * 14));
    for (let i = 0; i < nd; i++) {
      dirRand(_ax);
      const v = r * (0.5 + 1.7 * Math.random()), life = 0.9 + 1.4 * Math.random(), s0 = Math.max(0.003, r * 0.028 * (0.5 + Math.random()));
      glow.spawn(o[0], o[1], o[2], _ax.x * v, _ax.y * v, _ax.z * v, life, s0, s0 * 0.35, 1.9, 0.8 + 0.5 * Math.random(), 0.2, 1, 0.45, 0.06, 0.01, 0, 0.5);
    }
    for (let i = 0; i < 16; i++) {
      dirRand(_ax);
      const v = r * (0.08 + 0.4 * Math.random()), life = 2.4 + 1.2 * Math.random();
      dust.spawn(o[0] + _ax.x * r * 0.3, o[1] + _ax.y * r * 0.3, o[2] + _ax.z * r * 0.3, _ax.x * v, _ax.y * v, _ax.z * v, life,
        r * 0.7, r * (2.0 + 1.5 * Math.random()), 0.55, 0.50, 0.45, 0.5, 0.45, 0.42, 0.40, 0, 0.8);
    }
    const nf = 10 + Math.floor(Math.random() * 21);
    for (let k = 0; k < nf; k++) {
      const i = fhead++ % FRAG_MAX;
      dirRand(_ax);
      const v = r * (0.25 + 1.0 * Math.random());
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
    if (dist < 4) rig.bump((1 - dist / 4) * clamp(0.35 + r * 0.25, 0.35, 1));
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
      mesh.geometry.attributes.aHeat.array[n] = 0.75 * Math.max(0, 1 - fage[i] / 1.1) ** 1.5;   // freshly broken rock glows, then cools
    }
    fragMeshes.forEach((m, v) => {
      m.count = counts[v];
      m.instanceMatrix.needsUpdate = true;
      m.geometry.attributes.aHeat.needsUpdate = true;
    });
  }

  function setFixed(i, x, y, z, size, r, g, b, a) {
    fixed.pos[i * 3] = x; fixed.pos[i * 3 + 1] = y; fixed.pos[i * 3 + 2] = z;
    fixed.size[i] = size;
    fixed.col[i * 4] = r; fixed.col[i * 4 + 1] = g; fixed.col[i * 4 + 2] = b; fixed.col[i * 4 + 3] = a;
  }

  return {
    warm() {
      return [...beams, fixed.obj, glow.obj, dust.obj, ...fragMeshes];
    },
    update(state, frame) {
      const sp = state.ship;
      const dt = Math.min(frame.dt || 1 / 60, 0.1);
      const L = state.laser;
      const off = R.rig.camOff;
      if (sp.sys !== fxSys) { glow.clear(); dust.clear(); fage.fill(1e9); fxSys = sp.sys; }

      for (const ev of frame.events?.destroyed ?? []) {
        asteroids.hide(ev.field, ev.rock.seed);
        explode(state, ev.field, ev.rock);
      }

      const focal = 0.5 * R.size.h * R.size.pr / Math.tan(THREE.MathUtils.degToRad(R.camera.fov) / 2);
      const pxK = 1 / focal;
      for (const m of [glow.mat, dust.mat, fixed.obj.material]) m.uniforms.uFocal.value = focal;
      dust.mat.uniforms.uTint.value.set(R.light.color.r, R.light.color.g, R.light.color.b).multiplyScalar(clamp(R.light.radiance, 0.15, 2) * 0.4);

      const heat = L ? L.heat : 0;
      _fwd.set(0, 0, -1).applyQuaternion(rig.shipQ);

      // New shots: start a pulse; flash and spark burst where it lands.
      for (const shot of frame.events?.shots ?? []) {
        const px = shot.point[0], py = shot.point[1], pz = shot.point[2];
        pulse.age = 0; pulse.sys = sp.sys;
        pulse.ox = sp.pos[0] + px; pulse.oy = sp.pos[1] + py; pulse.oz = sp.pos[2] + pz;
        if (!shot.hit) continue;
        const d = Math.hypot(px, py, pz);
        const nudge = Math.max(0.004, d * 0.002);                       // towards the ship, so the rock does not swallow the sprites
        const nx = sp.pos[0] + px - _fwd.x * nudge, ny = sp.pos[1] + py - _fwd.y * nudge, nz = sp.pos[2] + pz - _fwd.z * nudge;
        const spot = Math.max(0.006, d * pxK * 11);                     // ~11 px, never smaller than 6 m
        const sparkScale = clamp(d * 0.03, 0.012, 0.6);                 // spray radius (km) that reads at this distance
        const hard = shot.hit.breakable ? 1 : 0.6;
        glow.spawn(nx, ny, nz, 0, 0, 0, 0.13, spot * 3.2, spot * 1.4, 7, 6, 4.4, 1, 3, 1.2, 0.5, 0, 0);       // white-hot flash
        glow.spawn(nx, ny, nz, 0, 0, 0, 0.30, spot * 2.2, spot * 3.4, 2.4, 0.9, 0.25, 0.9, 0.5, 0.1, 0.02, 0, 0); // orange bloom
        const n = shot.hit.breakable ? 34 : 22;
        for (let i = 0; i < n; i++) {
          dirRand(_ax);
          _ax.addScaledVector(_fwd, -1.7).normalize();
          const life = 0.25 + 0.6 * Math.random();
          const v = sparkScale * (0.6 + 1.8 * Math.random()) / life * hard;
          const hot = Math.random();
          glow.spawn(nx, ny, nz, _ax.x * v, _ax.y * v, _ax.z * v, life,
            sparkScale * 0.035, sparkScale * 0.015, 3.6 + hot, 2.2 + hot * 1.2, 0.8 + hot * 0.8, 1, 1.0, 0.2, 0.03, 0, 1.2);
        }
        lightKick = Math.max(lightKick, 0.05 * clamp(d / 8, 0.25, 4));
        hitLight.position.set(nx - sp.pos[0] - off.x, ny - sp.pos[1] - off.y, nz - sp.pos[2] - off.z);
      }
      if (sp.sys !== pulse.sys) pulse.age = Infinity;
      pulse.age += dt;
      const a = pulse.age / LASER_PULSE_TIME;
      const live = a < 1;
      const flash = live ? 1 - a : 0;
      ship.setLaserHeat(heat, flash > 0.3);

      // Bolt end: the stored contact point, ship-relative again.
      const bx = pulse.ox - sp.pos[0], by = pulse.oy - sp.pos[1], bz = pulse.oz - sp.pos[2];
      const head = clamp(a / 0.55, 0, 1), tail = clamp(a / 0.55 - 0.5, 0, 1);   // a streak half the path long racing to the target
      for (let i = 0; i < 2; i++) {
        const mesh = beams[i];
        const e = LASER_EMITTERS_M[i];
        _e.set(e[0] * M, e[1] * M, e[2] * M).applyQuaternion(rig.shipQ);
        const u = mesh.material.uniforms;
        u.uA.value.set(_e.x - off.x, _e.y - off.y, _e.z - off.z);
        u.uB.value.set(bx - off.x, by - off.y, bz - off.z);
        u.uLen.value = u.uB.value.distanceTo(u.uA.value);
        u.uK.value = flash ** 1.5;   // fast fade
        u.uHead.value = head; u.uTail.value = tail;
        u.uHeat.value = heat;
        u.uPxK.value = pxK;
        mesh.visible = live;

        // Lens glow: dull blue-grey when cold, red-orange as the laser heats; a white-cyan muzzle flash on each shot.
        const h2 = heat * heat;
        const f = flash * flash;
        const mx = _e.x - off.x, my = _e.y - off.y, mz = _e.z - off.z;
        const msize = Math.min(0.0030 + 0.0025 * heat + 0.004 * f, Math.hypot(mx, my, mz) * pxK * 34);   // never more than ~34 px
        const dim = 1 - R.rig.eased * 0.85;                                                            // the dash hides the emitters in first person
        setFixed(i, mx, my, mz, msize,
          (0.04 + 1.6 * h2 + f * (1.6 - h2 * 0.6)) * dim, (0.07 + 0.34 * h2 * h2 + f * (2.2 - h2)) * dim, (0.10 + 0.04 * h2 + f * (2.6 - 1.6 * h2)) * dim,
          heat > 0.02 || live ? 1 : 0.25);
      }

      // Light cast on the rock at the contact point: a kick per shot that dies away quickly.
      lightKick *= Math.exp(-dt * 14);
      hitLight.intensity = lightKick;
      fixed.obj.visible = true;
      fixed.geo.attributes.position.needsUpdate = fixed.geo.attributes.aSize.needsUpdate = fixed.geo.attributes.aColor.needsUpdate = true;

      glow.update(sp.pos, off, dt);
      dust.update(sp.pos, off, dt);
      updateFragments(sp, dt);
    },
  };
}
