// Hover-mode effects: estimates belly thrust from the ship's motion, decides when the landing gear
// is down and when the ship casts a shadow, and kicks up ballistic dust (no air: the plume flies
// out in arcs under the body's gravity) when the thrusters fire close to the ground.
import * as THREE from "three";
import { BODY_BY_ID } from "../data.js";
import { GEAR_HEIGHT, HOVER_THRUST, relTo } from "../sim.js";
import { gravityOf } from "../terrain.js";
import { clamp } from "./util.js";

const MAX = 1600;
const DUST_ALT = 0.1; // km: thrusters start raising dust below this height
const GEAR_ALT = 0.6; // km: legs deploy below this
const SHADOW_ALT = 3; // km: the ship's shadow is rendered below this

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute float aAlpha;
uniform float uFocal;
varying float vA;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(aSize * uFocal / max(-mv.z, 1e-6), 1.0, 220.0);
  vA = aAlpha;
  #include <logdepthbuf_vertex>
}`;
const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
varying float vA;
void main() {
  #include <logdepthbuf_fragment>
  float r = length(gl_PointCoord * 2.0 - 1.0);
  float a = 1.0 - smoothstep(0.15, 1.0, r);
  gl_FragColor = vec4(uColor, a * a * vA);
}`;

export function createHoverFx(R) {
  const P = new Float64Array(MAX * 3), V = new Float64Array(MAX * 3);
  const age = new Float32Array(MAX).fill(1e9), life = new Float32Array(MAX), s0 = new Float32Array(MAX), s1 = new Float32Array(MAX), base = new Float32Array(MAX);
  const outP = new Float32Array(MAX * 3), outS = new Float32Array(MAX), outA = new Float32Array(MAX);
  let head = 0, carry = 0;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(outP, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aSize", new THREE.BufferAttribute(outS, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aAlpha", new THREE.BufferAttribute(outA, 1).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uFocal: { value: 1000 }, uColor: { value: new THREE.Color(0.5, 0.5, 0.5) } },
    vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 4;
  geo.setDrawRange(0, 0);
  R.scene.add(points);

  let prevVel = null, prevBody = null, thrust = 0;
  let bodyId = null, groundR = 0, g = 0; // dust: the body it was kicked up on, ground radius there, gravity km/s^2
  const colors = new Map();
  const _t1 = new THREE.Vector3(), _t2 = new THREE.Vector3(), _up = new THREE.Vector3();

  function emit(x, y, z, vx, vy, vz, lifeS, a0, a1, alpha) {
    const i = head++ % MAX;
    P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z;
    V[i * 3] = vx; V[i * 3 + 1] = vy; V[i * 3 + 2] = vz;
    age[i] = 0; life[i] = lifeS; s0[i] = a0; s1[i] = a1; base[i] = alpha;
  }

  // Ring of dust thrown radially along the ground from a point g0 (body-relative) with surface normal up.
  function kick(g0, up, count, speed, spread) {
    _up.set(up[0], up[1], up[2]);
    _t1.set(1, 0, 0);
    if (Math.abs(_up.x) > 0.9) _t1.set(0, 1, 0);
    _t1.cross(_up).normalize();
    _t2.crossVectors(_up, _t1);
    for (let k = 0; k < count; k++) {
      const a = Math.random() * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const r0 = (2 + Math.random() * spread) / 1000;
      const dx = _t1.x * ca + _t2.x * sa, dy = _t1.y * ca + _t2.y * sa, dz = _t1.z * ca + _t2.z * sa;
      const sp = 0.006 + Math.random() * speed; // km/s, most slow, a few fast
      const lift = 0.0003 + Math.random() * 0.0012;
      emit(g0[0] + dx * r0 + up[0] * 0.0004, g0[1] + dy * r0 + up[1] * 0.0004, g0[2] + dz * r0 + up[2] * 0.0004,
        dx * sp + up[0] * lift, dy * sp + up[1] * lift, dz * sp + up[2] * lift,
        1.5 + Math.random() * 2.5, (2.5 + Math.random() * 3) / 1000, (10 + Math.random() * 14) / 1000, 0.3 + Math.random() * 0.25);
    }
  }

  return {
    warm() { return [points]; },
    // Returns { gear, thrust, shadow } for the ship.
    update(state, frame, dt) {
      const ship = state.ship;
      const info = ship.mode === "hover" ? ship.surface : null;
      const res = { gear: false, thrust: 0, shadow: false };
      let shipFromBody = null;
      if (info) {
        const body = BODY_BY_ID[info.body];
        const rel = relTo(ship, body);
        shipFromBody = [-rel[0], -rel[1], -rel[2]];
        const l = Math.hypot(...shipFromBody);
        const up = [shipFromBody[0] / l, shipFromBody[1] / l, shipFromBody[2] / l];
        if (body.id !== bodyId) { bodyId = body.id; g = gravityOf(body) / 1000; }
        res.gear = info.alt < GEAR_ALT || !!ship.landed;
        res.shadow = info.alt < SHADOW_ALT;

        // Thrust vector = measured acceleration + gravity. Hover holds ~g; a climb or sideways push is more.
        let a = 0.3 * HOVER_THRUST;
        if (prevVel && prevBody === body.id && dt > 1e-4) {
          const ax = (ship.vel[0] - prevVel[0]) / dt + g * up[0];
          const ay = (ship.vel[1] - prevVel[1]) / dt + g * up[1];
          const az = (ship.vel[2] - prevVel[2]) / dt + g * up[2];
          a = Math.hypot(ax, ay, az);
        }
        prevVel = [...ship.vel];
        prevBody = body.id;
        const target = ship.landed ? 0 : Math.sqrt(clamp(a / (0.25 * HOVER_THRUST), 0, 1));
        thrust += (target - thrust) * (1 - Math.exp(-dt / 0.1));
        res.thrust = thrust < 0.02 ? 0 : thrust;

        // Dust off the ground point under the ship.
        const alt = info.alt;
        groundR = l - alt - GEAR_HEIGHT;
        if (alt < DUST_ALT && res.thrust > 0.12) {
          carry += 1800 * res.thrust * Math.pow(1 - alt / DUST_ALT, 0.8) * dt;
          const n = Math.floor(carry);
          carry -= n;
          const g0 = [shipFromBody[0] - up[0] * (alt + GEAR_HEIGHT), shipFromBody[1] - up[1] * (alt + GEAR_HEIGHT), shipFromBody[2] - up[2] * (alt + GEAR_HEIGHT)];
          kick(g0, up, n, 0.03 * res.thrust, 10 + 25 * (alt / DUST_ALT));
        }
        // A touchdown or a hard bounce throws a ring.
        for (const t of frame.events?.touchdowns ?? []) {
          if (t.body.id !== body.id) continue;
          const g0 = [shipFromBody[0] - up[0] * (alt + GEAR_HEIGHT), shipFromBody[1] - up[1] * (alt + GEAR_HEIGHT), shipFromBody[2] - up[2] * (alt + GEAR_HEIGHT)];
          kick(g0, up, t.hard ? 160 : 70, t.hard ? 0.03 : 0.012, 6);
        }
      } else {
        prevVel = null;
        prevBody = null;
        thrust = 0;
      }

      // Integrate: ballistic arcs fixed to the ground (body-relative), skidding when they land.
      const cam = R.rig.camOff;
      const ship0 = bodyId && info ? shipFromBody : null;
      let n = 0;
      if (bodyId) {
        const body = BODY_BY_ID[bodyId];
        const sf = ship0 ?? (() => { const rel = relTo(ship, body); return [-rel[0], -rel[1], -rel[2]]; })();
        for (let i = 0; i < MAX; i++) {
          if (age[i] >= life[i]) continue;
          age[i] += dt;
          if (age[i] >= life[i]) continue;
          const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
          const l = Math.hypot(x, y, z);
          const ix = x / l, iy = y / l, iz = z / l;
          V[i * 3] -= ix * g * dt; V[i * 3 + 1] -= iy * g * dt; V[i * 3 + 2] -= iz * g * dt;
          let nx = x + V[i * 3] * dt, ny = y + V[i * 3 + 1] * dt, nz = z + V[i * 3 + 2] * dt;
          const nl = Math.hypot(nx, ny, nz);
          if (nl < groundR) { // landed: drop the radial velocity, scrub the rest
            const vr = V[i * 3] * ix + V[i * 3 + 1] * iy + V[i * 3 + 2] * iz;
            if (vr < 0) { V[i * 3] -= ix * vr; V[i * 3 + 1] -= iy * vr; V[i * 3 + 2] -= iz * vr; }
            for (let k = 0; k < 3; k++) V[i * 3 + k] *= 0.6;
            const s = groundR / nl;
            nx *= s; ny *= s; nz *= s;
          }
          P[i * 3] = nx; P[i * 3 + 1] = ny; P[i * 3 + 2] = nz;
          const t = age[i] / life[i];
          outP[n * 3] = nx - sf[0] - cam.x; outP[n * 3 + 1] = ny - sf[1] - cam.y; outP[n * 3 + 2] = nz - sf[2] - cam.z;
          outS[n] = s0[i] + (s1[i] - s0[i]) * Math.sqrt(t);
          outA[n] = base[i] * (1 - t) * (1 - t) * Math.min(1, age[i] / 0.15);
          n++;
        }
        // Colour: the body's regolith lit by the star; dim where the sun is low.
        let c = colors.get(bodyId);
        if (!c) colors.set(bodyId, (c = new THREE.Color(body.color)));
        const up = Math.hypot(...sf) > 0 ? (sf[0] * R.light.dir.x + sf[1] * R.light.dir.y + sf[2] * R.light.dir.z) / Math.hypot(...sf) : 1;
        const lit = clamp(up * 1.4 + 0.2, 0.03, 1) * R.light.radiance * 0.8;
        mat.uniforms.uColor.value.copy(c).multiply(R.light.color).multiplyScalar(lit);
      }
      geo.setDrawRange(0, n);
      geo.attributes.position.needsUpdate = geo.attributes.aSize.needsUpdate = geo.attributes.aAlpha.needsUpdate = true;
      mat.uniforms.uFocal.value = 0.5 * R.size.h * R.size.pr / Math.tan(THREE.MathUtils.degToRad(R.camera.fov) / 2);
      return res;
    },
  };
}
