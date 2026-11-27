// Faint orbit loops for the planets and moons of the ship's current system.
import * as THREE from "three";
import { BODIES, BODY_BY_ID } from "../data.js";
import { relFrom } from "../sim.js";

const SEGMENTS = 720;

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying float vDist;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;
const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uAlpha, uRadius;
varying float vDist;
void main() {
  #include <logdepthbuf_fragment>
  // Never dominate: fade out when the line is close (it is a polyline, and would run through the ship).
  float a = uAlpha * smoothstep(0.02, 0.5, vDist / uRadius);
  gl_FragColor = vec4(uColor * a, 1.0);
}`;

// Orbit plane normal: ecliptic for Sun planets and the Moon, the host's equator for other
// moons (body.pole already holds it), the star's pole for exoplanets.
const normalOf = (b) => (b.type === "moon" || b.parent !== "sun" ? b.pole : [0, 1, 0]);

function basis(n) {
  const ref = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = new THREE.Vector3(...ref).cross(new THREE.Vector3(...n)).normalize();
  const v = new THREE.Vector3(...n).cross(u);
  return [u, v];
}

export function createOrbits(R) {
  const group = new THREE.Group();
  R.scene.add(group);
  const lines = new Map();
  let enabled = true;

  function make(b) {
    const [u, v] = basis(normalOf(b));
    const pos = new Float32Array(SEGMENTS * 3);
    for (let i = 0; i < SEGMENTS; i++) {
      const a = (i / SEGMENTS) * Math.PI * 2, c = Math.cos(a) * b.orbit, s = Math.sin(a) * b.orbit;
      pos.set([c * u.x + s * v.x, c * u.y + s * v.y, c * u.z + s * v.z], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const moon = b.type === "moon";
    const line = new THREE.LineLoop(g, new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(moon ? 0.45 : 0.4, moon ? 0.6 : 0.6, 0.9) }, uAlpha: { value: 0 }, uRadius: { value: b.orbit } },
      vertexShader: VERT, fragmentShader: FRAG,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    }));
    line.frustumCulled = false;
    group.add(line);
    line.userData.alpha = moon ? 0.025 : 0.035;
    line.userData.normal = normalOf(b);
    lines.set(b.id, line);
    return line;
  }

  return {
    warm() { return [make(BODY_BY_ID.earth)]; },
    set enabled(v) { enabled = !!v; group.visible = enabled; },
    update(state) {
      if (!enabled) return;
      const ship = state.ship, off = R.rig.camOff;
      for (const l of lines.values()) l.visible = false;
      for (const b of BODIES) {
        if (b.type === "star" || b.sys !== ship.sys) continue;
        const line = lines.get(b.id) ?? make(b);
        const parent = BODY_BY_ID[b.parent];
        const rel = relFrom(ship, parent.sys, parent.local);
        line.position.set(rel[0] - off.x, rel[1] - off.y, rel[2] - off.z);
        // Seen edge-on (ship near the orbit's plane, e.g. anywhere in the ecliptic) a loop
        // collapses into a line across the screen: fade by the elevation above the plane.
        const n = line.userData.normal;
        const h = Math.abs(rel[0] * n[0] + rel[1] * n[1] + rel[2] * n[2]);
        const inPlane = Math.sqrt(Math.max(0, rel[0] ** 2 + rel[1] ** 2 + rel[2] ** 2 - h * h));
        const elev = Math.atan2(h, Math.abs(inPlane - b.orbit) + 1e-9);
        const fade = Math.min(1, Math.max(0, (elev - 0.035) / (0.17 - 0.035)));
        line.material.uniforms.uAlpha.value = line.userData.alpha * fade * fade * (3 - 2 * fade);
        line.visible = fade > 0;
      }
    },
  };
}
