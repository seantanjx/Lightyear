// Catalogue stars (data.js STAR_LIST): glare sprites at any distance, a granulated photosphere
// with corona when one is big enough to resolve. Also picks the nearest star and derives the
// scene's main light from it.
import * as THREE from "three";
import { KM_PER_AU, STAR_LIST, hash01 } from "../data.js";
import { relTo } from "../sim.js";
import { CORONA_FRAG, CORONA_VERT, GLARE_FRAG, GLARE_VERT, STAR_FRAG, STAR_VERT } from "./shaders/star.js";
import { clamp, place, tempColor } from "./util.js";

// Radiance factor seen by a surface at `dAU` from a star of `lum` L_sun. Compressed (E^0.12) so
// the scene is pleasant from Mercury to Neptune.
export const irradiance = (lum, dAU) => 0.9 * Math.pow(lum / (dAU * dAU), 0.12);

const SPHERE_PX = 2.5; // switch to the resolved photosphere above this apparent radius

export function createStars(R) {
  const n = STAR_LIST.length;
  const pos = new Float32Array(n * 3), size = new Float32Array(n), col = new Float32Array(n * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
  geo.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
  const glareMat = new THREE.ShaderMaterial({
    uniforms: { uPixelRatio: { value: 1 } },
    vertexShader: GLARE_VERT, fragmentShader: GLARE_FRAG,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
  });
  const glare = new THREE.Points(geo, glareMat);
  glare.frustumCulled = false;
  R.scene.add(glare);

  const colors = STAR_LIST.map((s) => tempColor(s.temperature));
  const tints = colors.map((c) => c.clone().lerp(new THREE.Color(1, 1, 1), 0.35));
  const quad = new THREE.PlaneGeometry(2, 2);
  const bodies = new Map(); // star id -> { sphere, corona }

  function body(i) {
    const s = STAR_LIST[i];
    let b = bodies.get(s.id);
    if (b) return b;
    const seed = hash01(s.id) * 40;
    const hdr = colors[i].clone().multiplyScalar(1.0);
    const sphere = new THREE.Mesh(R.sphere.geometry, new THREE.ShaderMaterial({
      uniforms: { uColor: { value: hdr }, uTime: { value: 0 }, uSeed: { value: seed }, uGain: { value: 3.2 }, uSpots: { value: s.temperature < 6500 ? 1 : 0 } },
      vertexShader: STAR_VERT, fragmentShader: STAR_FRAG,
    }));
    const corona = new THREE.Mesh(quad, new THREE.ShaderMaterial({
      uniforms: { uColor: { value: hdr }, uTime: { value: 0 }, uSeed: { value: seed }, uGain: { value: 1.6 }, uInner: { value: 1 / 7 } },
      vertexShader: CORONA_VERT, fragmentShader: CORONA_FRAG,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    }));
    sphere.visible = corona.visible = false;
    R.scene.add(sphere, corona);
    b = { sphere, corona };
    bodies.set(s.id, b);
    return b;
  }

  const _p = new THREE.Vector3();
  const focalPx = () => 0.5 * R.size.h * R.size.pr / Math.tan(THREE.MathUtils.degToRad(R.camera.fov) / 2);

  return {
    warm() {
      const b = body(0);
      return [b.sphere, b.corona];
    },
    // Meshes that need the shared sphere geometry after a quality change.
    setQuality() {
      for (const b of bodies.values()) b.sphere.geometry = R.sphere.geometry;
    },
    // Updates sprites and photospheres; returns the nearest star's light description.
    update(state, frame) {
      const ship = state.ship;
      const f = focalPx();
      glareMat.uniforms.uPixelRatio.value = R.size.pr;
      let nearest = -1, nearestD = Infinity, nearestRel = null;
      for (let i = 0; i < n; i++) {
        const s = STAR_LIST[i];
        const rel = relTo(ship, s);
        const pl = place(_p, rel[0], rel[1], rel[2], R.rig.camOff);
        const d = pl.dist, k = pl.scale;
        if (d < nearestD) { nearestD = d; nearest = i; nearestRel = rel; }
        const dAU = d / KM_PER_AU;
        const logF = Math.log10(s.luminosity / (dAU * dAU));
        // Flux -> sprite size/brightness on a log scale with a floor so every star shows.
        const px = clamp(2.5 + 3.4 * (logF + 13), 3.2, 64);
        const hdr = clamp(0.45 + 0.5 * (logF + 14), 0.5, 4.5);
        const apx = (s.radius / d) * f;
        const resolved = apx > SPHERE_PX;
        pos[i * 3] = _p.x; pos[i * 3 + 1] = _p.y; pos[i * 3 + 2] = _p.z;
        size[i] = resolved ? Math.min(64, 24 + apx * 0.2) : px;
        const c = colors[i], m = hdr * (resolved ? 0.5 : 1);
        col[i * 3] = c.r * m; col[i * 3 + 1] = c.g * m; col[i * 3 + 2] = c.b * m;
        const b = resolved || bodies.has(s.id) ? body(i) : null;
        if (b) {
          b.sphere.visible = b.corona.visible = resolved;
          if (resolved) {
            const sc = s.radius * k;
            b.sphere.position.copy(_p);
            b.sphere.scale.setScalar(sc);
            b.sphere.material.uniforms.uTime.value = frame.time;
            b.corona.position.copy(_p);
            b.corona.quaternion.copy(R.camera.quaternion);
            b.corona.scale.setScalar(sc * 7);
            b.corona.material.uniforms.uTime.value = frame.time;
          }
        }
      }
      geo.attributes.position.needsUpdate = geo.attributes.aSize.needsUpdate = geo.attributes.aColor.needsUpdate = true;
      const s = STAR_LIST[nearest];
      const dAU = nearestD / KM_PER_AU;
      const light = R.light;
      light.starIndex = nearest;
      light.dir.set(nearestRel[0], nearestRel[1], nearestRel[2]).normalize();
      light.color.copy(tints[nearest]);
      light.radiance = irradiance(s.luminosity, dAU);
    },
  };
}
