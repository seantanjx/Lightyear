// Asteroid fields as instanced meshes. For each (field, octave) one pool of 6 InstancedMeshes
// (one per rock shape). Rocks are re-queried only when the ship has moved a quarter of the view
// radius from the last query centre; instances are stored relative to that anchor so float32
// stays precise even though ring coordinates are ~1e5 km, and the anchor itself is placed in
// float64 every frame.
import * as THREE from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { FIELDS } from "../data.js";
import { fieldsNear, relFrom } from "../sim.js";
import { fromFieldLocal, profileOf, rocksNear, toFieldLocal } from "../asteroids.js";
import { canvasTexture, fbm3, makeNoise3, normalFromHeight, rng } from "./util.js";
import { newWorker } from "../workers.js";

const VARIANTS = 6;
const HEAT_V = 1 << 20;
const REQUERY = 0.25;     // fraction of view radius
const QUERY_SCALE = 1.3;  // query radius = view * this
const pxK = { value: 1e-3 }; // km per pixel per km of distance (1 / focal length in px); updated every frame
const heatU = { uHeatP: { value: new THREE.Vector3() }, uHeatR: { value: 1 } }; // contact point (view space) and rock radius
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0); // hides an instance (destroyed rock)
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

// One rock shape: displaced icosahedron with smooth normals (computed after welding so there
// are no seams), elongated a little and dented.
function rockGeometry(variant, detail) {
  const noise = makeNoise3(1000 + variant * 31);
  const base = new THREE.IcosahedronGeometry(1, detail);
  const pos = base.attributes.position;
  const stretch = [1 + 0.35 * ((variant * 37) % 5) / 4, 0.8 + 0.2 * ((variant * 53) % 4) / 3, 1];
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    const lumps = fbm3(noise, v.x * 1.7 + variant, v.y * 1.7, v.z * 1.7, 4) - 0.5;
    const dents = Math.max(0, fbm3(noise, v.x * 3.5 + 9, v.y * 3.5 + variant, v.z * 3.5, 3) - 0.62) * 1.6;
    const r = 1 + lumps * 0.55 - dents * 0.5;
    pos.setXYZ(i, v.x * r * stretch[0], v.y * r * stretch[1], v.z * r * stretch[2]);
  }
  // Smooth normals via a welded copy, mapped back to the (uv-seamed) original by position.
  const welded = new THREE.BufferGeometry();
  welded.setAttribute("position", pos.clone());
  const w = mergeVertices(welded, 1e-4);
  w.computeVertexNormals();
  const key = (x, y, z) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
  const normals = new Map();
  for (let i = 0; i < w.attributes.position.count; i++) {
    normals.set(key(w.attributes.position.getX(i), w.attributes.position.getY(i), w.attributes.position.getZ(i)), i);
  }
  const n = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const j = normals.get(key(pos.getX(i), pos.getY(i), pos.getZ(i)));
    n[i * 3] = w.attributes.normal.getX(j); n[i * 3 + 1] = w.attributes.normal.getY(j); n[i * 3 + 2] = w.attributes.normal.getZ(j);
  }
  base.setAttribute("normal", new THREE.BufferAttribute(n, 3));
  w.dispose();
  return base;
}

function rockTextures() {
  const S = 256, n = makeNoise3(4242);
  const h = new Float32Array(S * S);
  const map = canvasTexture(S, S, (c) => {
    const img = c.createImageData(S, S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const f = fbm3(n, x / 40, y / 40, 1, 5), g = fbm3(n, x / 9, y / 9, 7, 3);
      const speck = n(x / 2.2, y / 2.2, 11) > 0.72 ? 0.18 : 0;
      const v = 0.52 + (f - 0.5) * 0.9 + (g - 0.5) * 0.35 + speck;
      h[y * S + x] = f * 0.7 + g * 0.3;
      const k = Math.max(0, Math.min(255, v * 255));
      const i = (y * S + x) * 4;
      img.data[i] = k; img.data[i + 1] = k * 0.97; img.data[i + 2] = k * 0.93; img.data[i + 3] = 255;
    }
    c.putImageData(img, 0, 0);
  });
  map.wrapS = map.wrapT = THREE.MirroredRepeatWrapping;
  const normalMap = normalFromHeight(h, S, S, 4);
  normalMap.wrapS = normalMap.wrapT = THREE.MirroredRepeatWrapping;
  return { map, normalMap };
}

export function createAsteroids(R) {
  const group = new THREE.Group();
  R.scene.add(group);
  const tex = rockTextures();
  // Small-rock octaves use fewer triangles: there are thousands of them.
  const geos = { 2: [], 3: [] };
  for (const d of [2, 3]) for (let v = 0; v < VARIANTS; v++) geos[d].push(rockGeometry(v, d));
  const timeU = { value: 0 };
  const pools = new Map();

  // state.destroyed holds keys `${field.id}:${seed}`; mirrored as field id -> Set(seed) so filtering a
  // few thousand rocks does not build a few thousand strings. Re-synced when the set changes.
  const deadSeeds = new Map();
  let deadSource = null, deadSize = -1;
  function syncDead(set) {
    if (!set || (set === deadSource && set.size === deadSize)) return;
    deadSource = set; deadSize = set.size;
    deadSeeds.clear();
    for (const key of set) {
      const c = key.lastIndexOf(":");
      const id = key.slice(0, c);
      if (!deadSeeds.has(id)) deadSeeds.set(id, new Set());
      deadSeeds.get(id).add(+key.slice(c + 1));
    }
  }

  // Hide one rock immediately (it was just destroyed); later queries filter it via deadSeeds.
  function hide(field, seed) {
    if (!deadSeeds.has(field.id)) deadSeeds.set(field.id, new Set());
    deadSeeds.get(field.id).add(seed);
    for (const pool of pools.values()) {
      if (pool.field !== field) continue;
      const loc = pool.index.get(seed);
      if (loc === undefined) continue;
      const mesh = pool.meshes[Math.floor(loc / HEAT_V)];
      mesh.setMatrixAt(loc % HEAT_V, ZERO);
      mesh.instanceMatrix.needsUpdate = true;
      pool.index.delete(seed);
    }
  }

  // Laser heating: the rock under the nose glows with the damage it has taken (laser.progress, which steps up per
  // pulse), snaps up to it, and cools slowly (HEAT_COOL per second) once it falls below that or is no longer targeted.
  const HEAT_COOL = 0.22;
  const heats = new Map(); // key -> 0..1
  function updateHeat(state, dt) {
    const L = state.laser;
    const want = L?.hit?.breakable ? L.hit.key : null;
    const target = want ? Math.min(1, L.progress * 1.05) : 0;
    if (want) {
      // Contact point in view space so the glow centres on the bolt; fragments (no contact) set uHeatR huge.
      const off = R.rig.camOff, p = L.hit.point;
      heatU.uHeatP.value.set(p[0] - off.x, p[1] - off.y, p[2] - off.z).applyMatrix4(R.camera.matrixWorldInverse);
      heatU.uHeatR.value = L.hit.rock.r;
      if (target > 0 && !heats.has(want)) heats.set(want, 0);
    }
    for (const [key, v0] of heats) {
      const t = key === want ? target : 0;
      const v = v0 < t ? v0 + (t - v0) * Math.min(1, dt * 14) : Math.max(t, v0 - dt * HEAT_COOL);
      const dead = v <= 0.002 || state.destroyed?.has(key);
      const c = key.lastIndexOf(":");
      const id = key.slice(0, c), seed = +key.slice(c + 1);
      for (const pool of pools.values()) {
        if (pool.field.id !== id) continue;
        const loc = pool.index.get(seed);
        if (loc === undefined) continue;
        const attr = pool.meshes[Math.floor(loc / HEAT_V)].geometry.attributes.aHeat;
        attr.array[loc % HEAT_V] = dead ? 0 : v;
        attr.needsUpdate = true;
      }
      if (dead) heats.delete(key); else heats.set(key, v);
    }
  }

  function makeMaterial(view, hu = heatU, minPx = 0) {
    const fade = { value: view };
    const minU = { value: minPx };
    const mat = new THREE.MeshStandardMaterial({ map: tex.map, normalMap: tex.normalMap, normalScale: new THREE.Vector2(1.1, 1.1), roughness: 0.95, metalness: 0 });
    mat.userData.fade = fade;
    mat.customProgramCacheKey = () => "rock-fade-spin-heat-px";
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFade = fade;
      shader.uniforms.uTime = timeU;
      shader.uniforms.uPxK = pxK; shader.uniforms.uMinPx = minU;
      shader.uniforms.uHeatP = hu.uHeatP; shader.uniforms.uHeatR = hu.uHeatR;
      // aHeat (0..1, per instance): the mining laser heats the targeted rock to an orange glow.
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vHeat;\nuniform vec3 uHeatP;\nuniform float uHeatR;")
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          if (vHeat > 0.002) {
            float cr = 1.0 - clamp(texture2D(map, vMapUv).r * 1.25, 0.0, 1.0);          // darker pits glow first
            float k = pow(vHeat, 2.0);
            float dc = length(-vViewPosition - uHeatP) / max(uHeatR, 1e-4);              // distance from the beam contact, in radii
            float near = uHeatR > 0.0 && uHeatR < 1e5 ? 0.25 + 0.75 * exp(-dc * dc * 1.1) : 1.0;
            vec3 hot = mix(vec3(1.0, 0.20, 0.03), vec3(1.0, 0.65, 0.28), smoothstep(0.6, 1.0, vHeat));
            totalEmissiveRadiance += hot * k * near * (0.5 + 2.6 * cr) * 1.3;
          }`);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uFade, uTime, uPxK, uMinPx;\nattribute float aSpin;\nattribute float aHeat;\nvarying float vHeat;")
        .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
          float sa = uTime * aSpin; float cs = cos(sa), sn = sin(sa);
          mat3 spinM = mat3(cs, 0.0, -sn, 0.0, 1.0, 0.0, sn, 0.0, cs);
          objectNormal = spinM * objectNormal;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vHeat = aHeat;
          transformed = spinM * transformed;
          vec4 ic = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          // Sparse ambient-belt rocks: never smaller than ~uMinPx pixels across, so they read as specks from afar.
          float rr = length(instanceMatrix[0].xyz);
          transformed *= max(1.0, uMinPx * length(ic.xyz) * uPxK / max(rr, 1e-9));
          transformed *= 1.0 - smoothstep(uFade * 0.72, uFade, length(ic.xyz));`);
    };
    return mat;
  }

  function createPool(field, oi) {
    const prof = profileOf(field);
    const oct = prof.octaves[oi];
    const belt = field.shape === "belt";
    const detail = oi === 0 && !belt ? 2 : 3; // belt rocks are few and big: the higher-detail shapes
    const cap = Math.ceil((oi === 0 ? R.quality.rockCap : R.quality.rockCap / 2) / VARIANTS * 1.5) + 32;
    const mat = makeMaterial(oct.view, heatU, belt ? 2.4 : 0);
    if (belt) mat.emissive.setRGB(0.05, 0.048, 0.044); // far from the Sun the rocks would be near-black specks: a faint self-light keeps them readable
    const meshes = [];
    for (let v = 0; v < VARIANTS; v++) {
      const src = geos[detail][v];
      const g = new THREE.BufferGeometry();
      for (const name of ["position", "normal", "uv"]) g.setAttribute(name, src.attributes[name]);
      const spin = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
      spin.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute("aSpin", spin);
      g.setAttribute("aHeat", new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage));
      const mesh = new THREE.InstancedMesh(g, mat, cap);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, _c.set(1, 1, 1));
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      group.add(mesh);
      meshes.push(mesh);
    }
    // index: rock seed -> variant * 2^20 + instance, so a rock can be hidden or heated without a search.
    return { field, oi, oct, meshes, cap, anchor: null, ring: field.shape === "ring", mat, pending: false, index: new Map() };
  }

  // Queries run in a worker (see rockworker.js); the pool keeps showing its current rocks
  // until the answer arrives. Without Worker support, fall back to querying inline.
  let worker = null;
  try {
    worker = newWorker("rockworker.js");
    worker.onmessage = ({ data }) => {
      const job = jobs.get(data.id);
      jobs.delete(data.id);
      if (job && job.pool.pending && pools.get(job.key) === job.pool) apply(job.pool, job.q, data.rocks);
    };
  } catch { worker = null; }
  const jobs = new Map();
  let jobId = 0;

  function requery(key, pool, q) {
    const max = Math.floor(pool.cap * VARIANTS * 0.66);
    const radius = pool.oct.view * QUERY_SCALE;
    if (!worker) {
      const rocks = rocksNear(pool.field, pool.oi, q, radius);
      const flat = new Float64Array(Math.min(rocks.length, max) * 5);
      rocks.slice(0, max).forEach((r, i) => flat.set([r.x, r.y, r.z, r.r, r.seed], i * 5));
      return apply(pool, q, flat);
    }
    pool.pending = true;
    const id = ++jobId;
    jobs.set(id, { key, pool, q });
    worker.postMessage({ id, fieldId: pool.field.id, oi: pool.oi, q, radius, max });
  }

  // rocks: Float64Array of [x, y, z, r, seed] per rock, field-local.
  function apply(pool, q, rocks) {
    const { field, meshes, cap } = pool;
    pool.pending = false;
    const [bx, by, bz] = field.basis;
    const counts = new Array(VARIANTS).fill(0);
    const dead = deadSeeds.get(field.id); // destroyed rocks (the worker cannot see state.destroyed)
    pool.index.clear();
    for (let k = 0; k < rocks.length; k += 5) {
      const rock = { x: rocks[k], y: rocks[k + 1], z: rocks[k + 2], r: rocks[k + 3], seed: rocks[k + 4] };
      if (dead && dead.has(rock.seed)) continue;
      const v = rock.seed % VARIANTS;
      const i = counts[v];
      if (i >= cap) continue;
      counts[v]++;
      pool.index.set(rock.seed, v * HEAT_V + i);
      meshes[v].geometry.attributes.aHeat.array[i] = 0;
      const rnd = rng(rock.seed);
      const dx = rock.x - q[0], dy = rock.y - q[1], dz = rock.z - q[2];
      _p.set(dx * bx[0] + dy * by[0] + dz * bz[0], dx * bx[1] + dy * by[1] + dz * bz[1], dx * bx[2] + dy * by[2] + dz * bz[2]);
      // Uniform random orientation (Shoemake).
      const u1 = rnd(), u2 = rnd() * 2 * Math.PI, u3 = rnd() * 2 * Math.PI;
      _q.set(Math.sqrt(1 - u1) * Math.sin(u2), Math.sqrt(1 - u1) * Math.cos(u2), Math.sqrt(u1) * Math.sin(u3), Math.sqrt(u1) * Math.cos(u3));
      _m.compose(_p, _q, _s.setScalar(rock.r));
      const mesh = meshes[v];
      mesh.setMatrixAt(i, _m);
      const lum = 0.55 + 0.55 * rnd(), carbon = rnd() < 0.25 ? 0.55 : 1;
      if (pool.ring) _c.setRGB(0.95 * lum, 0.93 * lum, 0.88 * lum);
      else _c.setRGB(1.0 * lum * carbon, 0.93 * lum * carbon, 0.84 * lum * carbon);
      mesh.setColorAt(i, _c);
      mesh.geometry.attributes.aSpin.array[i] = (rnd() - 0.5) * (pool.ring ? 0.5 : 0.25);
    }
    meshes.forEach((m, v) => {
      m.count = counts[v];
      m.instanceMatrix.needsUpdate = true;
      m.instanceColor.needsUpdate = true;
      m.geometry.attributes.aSpin.needsUpdate = true;
      m.geometry.attributes.aHeat.needsUpdate = true;
    });
    pool.anchor = q;
  }

  function drop(key, pool) {
    for (const m of pool.meshes) { group.remove(m); m.geometry.dispose(); m.dispose(); }
    pool.mat.dispose();
    pools.delete(key);
  }

  return {
    // Cap changes only affect pools created afterwards; rebuild by dropping them.
    setQuality() {
      for (const [key, pool] of [...pools]) drop(key, pool);
    },
    // One pool per material variant, built ahead of time so the first field does not hitch on shader compile.
    warm() {
      const f = FIELDS[0];
      const pool = createPool(f, 0);
      pools.set("warm", pool);
      return pool.meshes;
    },
    // Rock shapes and material for loose fragments (laser.js), no distance fade.
    kit: { geos: geos[2], makeMaterial: () => makeMaterial(1e12, { uHeatP: { value: new THREE.Vector3() }, uHeatR: { value: 1e6 } }) },
    hide,
    update(state, frame) {
      const ship = state.ship;
      timeU.value = frame.time % 600;
      pxK.value = 2 * Math.tan(THREE.MathUtils.degToRad(R.camera.fov) / 2) / (R.size.h * R.size.pr);
      syncDead(state.destroyed);
      updateHeat(state, Math.min(frame.dt || 1 / 60, 0.1));
      const near = fieldsNear(ship, 9500);
      const live = new Set();
      for (const { field, distance } of near) {
        const octs = profileOf(field).octaves;
        for (let oi = 0; oi < octs.length; oi++) {
          if (distance > octs[oi].view * 1.05) continue;
          const key = `${field.id}:${oi}`;
          live.add(key);
          let pool = pools.get(key);
          if (!pool) { pool = createPool(field, oi); pools.set(key, pool); }
          const q = toFieldLocal(field, ship.pos);
          const a = pool.anchor;
          if (!pool.pending && (!a || Math.hypot(q[0] - a[0], q[1] - a[1], q[2] - a[2]) > pool.oct.view * REQUERY)) requery(key, pool, q);
          if (!pool.anchor) continue;
          const rel = relFrom(ship, field.sys, fromFieldLocal(field, pool.anchor));
          const off = R.rig.camOff;
          for (const m of pool.meshes) m.position.set(rel[0] - off.x, rel[1] - off.y, rel[2] - off.z);
        }
      }
      for (const [key, pool] of [...pools]) {
        if (live.has(key)) continue;
        const d = near.find((n) => n.field === pool.field)?.distance ?? Infinity;
        if (d > pool.oct.view * 1.5) drop(key, pool);
        else {
          // Hysteresis band just outside the view radius: hide the rocks, keep the pool.
          for (const m of pool.meshes) m.count = 0;
          pool.anchor = null;
          pool.pending = false; // drops any answer still in flight for this pool
        }
      }
    },
  };
}
