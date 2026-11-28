// Planets, moons, atmospheres and rings of the ship's current system. Each body is a dot until
// it is big enough to resolve, then a sphere with the uber-shader (shaders/planet.js).
import * as THREE from "three";
import { BODIES, BODY_BY_ID, KM_PER_AU, hash01 } from "../data.js";
import { relTo } from "../sim.js";
import { bodyFrame, landable, reliefOf } from "../terrain.js";
import { ATMO_FRAG, ATMO_VERT } from "./shaders/atmosphere.js";
import { KINDS, PLANET_FRAG, PLANET_VERT } from "./shaders/planet.js";
import { RING_FRAG, RING_VERT } from "./shaders/rings.js";
import { GLARE_VERT } from "./shaders/star.js";
import { irradiance } from "./stars.js";
import { clamp, place, tempColor } from "./util.js";

const DOT_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec3 vC;
void main() {
  #include <logdepthbuf_fragment>
  float r = length(gl_PointCoord * 2.0 - 1.0);
  gl_FragColor = vec4(vC * (1.0 - smoothstep(0.45, 1.0, r)), 1.0);
}`;

const SHELL = 1.03;
const BY_SYS = new Map();
for (const b of BODIES) {
  if (b.type === "star") continue;
  if (!BY_SYS.has(b.sys)) BY_SYS.set(b.sys, []);
  BY_SYS.get(b.sys).push(b);
}

const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const _p = new THREE.Vector3(), _L = new THREE.Vector3(), _pole = new THREE.Vector3();
const _q = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _m4 = new THREE.Matrix4(), _m = new THREE.Matrix4();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();

export function createPlanets(R) {
  const group = new THREE.Group();
  R.scene.add(group);
  const views = new Map();
  const starTint = new Map();

  // Distant dots for everything too small to resolve.
  const maxDots = Math.max(...[...BY_SYS.values()].map((l) => l.length));
  const dPos = new Float32Array(maxDots * 3), dSize = new Float32Array(maxDots), dCol = new Float32Array(maxDots * 3);
  const dGeo = new THREE.BufferGeometry();
  dGeo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
  dGeo.setAttribute("aSize", new THREE.BufferAttribute(dSize, 1));
  dGeo.setAttribute("aColor", new THREE.BufferAttribute(dCol, 3));
  const dotMat = new THREE.ShaderMaterial({
    uniforms: { uPixelRatio: { value: 1 } },
    vertexShader: GLARE_VERT, fragmentShader: DOT_FRAG,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
  });
  const dots = new THREE.Points(dGeo, dotMat);
  dots.frustumCulled = false;
  group.add(dots);

  const tint = (starId) => {
    let t = starTint.get(starId);
    if (!t) {
      const s = BODY_BY_ID[starId];
      t = tempColor(s.temperature).lerp(new THREE.Color(1, 1, 1), 0.35);
      starTint.set(starId, t);
    }
    return t;
  };

  const colors = new Map();
  const bodyColor = (b) => colors.get(b.id) ?? colors.set(b.id, new THREE.Color(b.color)).get(b.id);

  function makeView(b) {
    const sunU = { value: new THREE.Vector3() }, lightU = { value: new THREE.Vector3() };
    const atmo = b.look.atmo;
    const ringU = { value: new THREE.Vector4(0, 0, 0, hash01(b.id + "/ring") * 50) };
    const cassini = { value: b.id === "saturn" ? 1 : 0 };
    const mesh = new THREE.Mesh(R.sphere.geometry, new THREE.ShaderMaterial({
      uniforms: {
        uRotView: { value: new THREE.Matrix3() }, uLightView: lightU, uSun: sunU,
        uColor: { value: new THREE.Color(b.color) }, uKind: { value: KINDS[b.look.kind] ?? 3 },
        uSeed: { value: hash01(b.id) * 30 + 1 }, uTime: { value: 0 },
        uStorm: { value: b.id === "jupiter" || b.id === "neptune" ? 1 : 0 },
        uRadiusKm: { value: b.radius }, uAtmo: { value: new THREE.Vector4(1, 1, 1, 0) },
        uRing: ringU, uCassini: cassini, uQ: { value: R.quality.planetQ ?? 1 },
      },
      vertexShader: PLANET_VERT, fragmentShader: PLANET_FRAG,
    }));
    mesh.visible = false;
    group.add(mesh);
    const v = { b, mesh, sunU, lightU, atmoMesh: null, ring: null, landable: landable(b), spinPhase: hash01(b.id + "/spin") * Math.PI * 2 };
    if (atmo) {
      const c = new THREE.Color(atmo[0]);
      mesh.material.uniforms.uAtmo.value.set(c.r, c.g, c.b, atmo[1]);
      v.atmoMesh = new THREE.Mesh(R.sphere.geometry, new THREE.ShaderMaterial({
        uniforms: {
          uLightView: lightU, uSun: sunU, uColor: { value: c }, uCenterDir: { value: new THREE.Vector3() },
          uA: { value: 0 }, uAs: { value: 0 }, uDensity: { value: atmo[1] },
        },
        vertexShader: ATMO_VERT, fragmentShader: ATMO_FRAG,
        blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      }));
      v.atmoMesh.visible = false;
      group.add(v.atmoMesh);
    }
    if (b.rings) {
      const r = b.rings;
      ringU.value.set(r.inner, r.outer, r.opacity, ringU.value.w);
      const geo = new THREE.RingGeometry(r.inner / r.outer, 1, 192, 1);
      v.ring = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        uniforms: {
          uRotView: { value: new THREE.Matrix3() }, uLightView: lightU, uSun: sunU, uColor: { value: new THREE.Color(r.color) },
          uRadiusKm: { value: b.radius }, uK: { value: 1 }, uRing: ringU, uCassini: cassini,
        },
        vertexShader: RING_VERT, fragmentShader: RING_FRAG,
        side: THREE.DoubleSide, transparent: true, depthWrite: false,
      }));
      v.ring.visible = false;
      group.add(v.ring);
    }
    views.set(b.id, v);
    return v;
  }

  // Bodies that fill the view get the dense sphere so the horizon stays round; hysteresis avoids flapping.
  function nearSphere() {
    return R.sphere.near ??= new THREE.SphereGeometry(1, ...R.sphere.nearSeg);
  }
  function setGeometry(v, near) {
    v.near = near;
    const g = near ? nearSphere() : R.sphere.geometry;
    if (v.mesh.geometry !== g) v.mesh.geometry = g;
    if (v.atmoMesh && v.atmoMesh.geometry !== g) v.atmoMesh.geometry = g;
  }

  // Body orientation: +Y is the spin pole. Tidally locked moons (rotationHours 0) face their parent.
  function orient(v, frame) {
    const b = v.b;
    _pole.set(b.pole[0], b.pole[1], b.pole[2]);
    if (v.landable) {
      // Landable bodies do not spin: the terrain frame is fixed, and the terrain tiles use the same one.
      const [fx, fy, fz] = bodyFrame(b);
      v.mesh.quaternion.setFromRotationMatrix(_m.makeBasis(_x.set(...fx), _y.set(...fy), _z.set(...fz)));
    } else if (b.rotationHours === 0 && b.parent) {
      const p = BODY_BY_ID[b.parent];
      _x.set(p.local[0] - b.local[0], p.local[1] - b.local[1], p.local[2] - b.local[2]).normalize();
      _x.addScaledVector(_pole, -_x.dot(_pole)).normalize();
      _y.copy(_pole);
      _z.crossVectors(_x, _y);
      v.mesh.quaternion.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
    } else {
      const turns = frame.time / (Math.abs(b.rotationHours) * 3600);
      const ang = v.spinPhase + Math.sign(b.rotationHours) * turns * Math.PI * 2;
      v.mesh.quaternion.setFromUnitVectors(Y, _pole).multiply(_q.setFromAxisAngle(Y, ang));
    }
  }

  function setRotView(u, quat) {
    _q.copy(_qi).multiply(quat);
    u.value.setFromMatrix4(_m4.makeRotationFromQuaternion(_q));
  }

  const f = () => 0.5 * R.size.h * R.size.pr / Math.tan(THREE.MathUtils.degToRad(R.camera.fov) / 2);

  return {
    group,
    views,
    // Views for a terran planet with atmosphere and a ringed giant, so their shaders compile at startup.
    warm() {
      const out = [];
      for (const id of ["earth", "saturn"]) {
        const v = views.get(id) ?? makeView(BODY_BY_ID[id]);
        out.push(v.mesh, v.atmoMesh, v.ring);
      }
      const back = views.get("earth").atmoMesh.clone();
      back.material = back.material.clone();
      back.material.side = THREE.BackSide;
      group.add(back);
      out.push(back);
      return out.filter(Boolean);
    },
    setQuality() {
      for (const v of views.values()) {
        setGeometry(v, false);
        v.mesh.material.uniforms.uQ.value = R.quality.planetQ ?? 1;
      }
    },
    update(state, frame) {
      const ship = state.ship;
      const list = BY_SYS.get(ship.sys) ?? [];
      const focal = f();
      _qi.copy(R.camera.quaternion).invert();
      dotMat.uniforms.uPixelRatio.value = R.size.pr;
      let nd = 0;
      const seen = new Set();
      for (const b of list) {
        const rel = relTo(ship, b);
        const pl = place(_p, rel[0], rel[1], rel[2], R.rig.camOff);
        const d = pl.dist, k = pl.scale;
        const apx = (b.radius / d) * focal;
        const ringPx = b.rings ? (b.rings.outer / d) * focal : 0;
        const star = BODY_BY_ID[b.sys];
        const dStar = Math.hypot(b.local[0], b.local[1], b.local[2]);
        const radiance = irradiance(star.luminosity, dStar / KM_PER_AU);
        if (apx >= 1 || ringPx >= 1) {
          const v = views.get(b.id) ?? makeView(b);
          seen.add(v);
          _L.set(-b.local[0], -b.local[1], -b.local[2]).normalize().applyQuaternion(_qi);
          v.lightU.value.copy(_L);
          v.sunU.value.set(tint(b.sys).r, tint(b.sys).g, tint(b.sys).b).multiplyScalar(radiance);
          if (apx >= 1) {
            orient(v, frame);
            if (apx > (v.near ? 300 : 450) !== !!v.near) setGeometry(v, !v.near);
            else if (v.mesh.geometry !== (v.near ? R.sphere.near : R.sphere.geometry)) setGeometry(v, v.near);
            // Terrain tiles take over from the sphere (cross-fading); under them the sphere sinks below the
            // lowest ground so crater floors are not hidden by it.
            const tf = v.landable ? R.terrainFade?.get(b.id) ?? 0 : 0;
            v.mesh.position.copy(_p);
            v.mesh.scale.setScalar(b.radius * k * (tf > 0 ? 1 - 1.8 * reliefOf(b) / b.radius : 1));
            v.mesh.visible = tf < 1;
            const u = v.mesh.material.uniforms;
            u.uTime.value = frame.time;
            setRotView(u.uRotView, v.mesh.quaternion);
            if (v.atmoMesh) {
              const a = v.atmoMesh;
              a.visible = true;
              a.position.copy(_p);
              a.scale.setScalar(b.radius * k * SHELL);
              const au = a.material.uniforms;
              au.uCenterDir.value.copy(_p).normalize().applyQuaternion(_qi);
              const dc = _p.length();
              au.uA.value = (b.radius * k) / dc;
              au.uAs.value = (b.radius * k * SHELL) / dc;
              const inside = au.uAs.value > 1;
              const want = inside ? THREE.BackSide : THREE.FrontSide;
              if (a.material.side !== want) a.material.side = want;
            }
          } else {
            v.mesh.visible = false;
            if (v.atmoMesh) v.atmoMesh.visible = false;
          }
          if (v.ring) {
            const r = v.ring;
            r.visible = ringPx >= 1;
            r.position.copy(_p);
            r.scale.setScalar(b.rings.outer * k);
            r.quaternion.setFromUnitVectors(Z, _pole.set(b.pole[0], b.pole[1], b.pole[2]));
            const ru = r.material.uniforms;
            ru.uK.value = k;
            setRotView(ru.uRotView, r.quaternion);
          }
        }
        if (apx < 1) {
          dPos[nd * 3] = _p.x; dPos[nd * 3 + 1] = _p.y; dPos[nd * 3 + 2] = _p.z;
          dSize[nd] = clamp(apx * 2 + 1.4, 1.8, 3.4);
          const c = tint(b.sys), pc = bodyColor(b);
          const m = 0.7 + 0.5 * radiance;
          dCol[nd * 3] = pc.r * c.r * m; dCol[nd * 3 + 1] = pc.g * c.g * m; dCol[nd * 3 + 2] = pc.b * c.b * m;
          nd++;
        }
      }
      for (const v of views.values()) {
        if (seen.has(v)) continue;
        v.mesh.visible = false;
        if (v.atmoMesh) v.atmoMesh.visible = false;
        if (v.ring) v.ring.visible = false;
      }
      dGeo.setDrawRange(0, nd);
      dGeo.attributes.position.needsUpdate = dGeo.attributes.aSize.needsUpdate = dGeo.attributes.aColor.needsUpdate = true;
    },
  };
}
