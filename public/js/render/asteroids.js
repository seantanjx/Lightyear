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

const VARIANTS = 6;
const REQUERY = 0.25;     // fraction of view radius
const QUERY_SCALE = 1.3;  // query radius = view * this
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

  function makeMaterial(view) {
    const fade = { value: view };
    const mat = new THREE.MeshStandardMaterial({ map: tex.map, normalMap: tex.normalMap, normalScale: new THREE.Vector2(1.1, 1.1), roughness: 0.95, metalness: 0 });
    mat.userData.fade = fade;
    mat.customProgramCacheKey = () => "rock-fade-spin";
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uFade = fade;
      shader.uniforms.uTime = timeU;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uFade, uTime;\nattribute float aSpin;")
        .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
          float sa = uTime * aSpin; float cs = cos(sa), sn = sin(sa);
          mat3 spinM = mat3(cs, 0.0, -sn, 0.0, 1.0, 0.0, sn, 0.0, cs);
          objectNormal = spinM * objectNormal;`)
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          transformed = spinM * transformed;
          vec4 ic = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          transformed *= 1.0 - smoothstep(uFade * 0.72, uFade, length(ic.xyz));`);
    };
    return mat;
  }

  function createPool(field, oi) {
    const prof = profileOf(field);
    const oct = prof.octaves[oi];
    const detail = oi === 0 ? 2 : 3;
    const cap = Math.ceil((oi === 0 ? R.quality.rockCap : R.quality.rockCap / 2) / VARIANTS * 1.5) + 32;
    const mat = makeMaterial(oct.view);
    const meshes = [];
    for (let v = 0; v < VARIANTS; v++) {
      const src = geos[detail][v];
      const g = new THREE.BufferGeometry();
      for (const name of ["position", "normal", "uv"]) g.setAttribute(name, src.attributes[name]);
      const spin = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
      spin.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute("aSpin", spin);
      const mesh = new THREE.InstancedMesh(g, mat, cap);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, _c.set(1, 1, 1));
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      group.add(mesh);
      meshes.push(mesh);
    }
    return { field, oi, oct, meshes, cap, anchor: null, ring: field.shape === "ring", mat, pending: false };
  }

  // Queries run in a worker (see rockworker.js); the pool keeps showing its current rocks
  // until the answer arrives. Without Worker support, fall back to querying inline.
  let worker = null;
  try {
    worker = new Worker(new URL("./rockworker.js", import.meta.url), { type: "module" });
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
    for (let k = 0; k < rocks.length; k += 5) {
      const rock = { x: rocks[k], y: rocks[k + 1], z: rocks[k + 2], r: rocks[k + 3], seed: rocks[k + 4] };
      const v = rock.seed % VARIANTS;
      const i = counts[v];
      if (i >= cap) continue;
      counts[v]++;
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
    update(state, frame) {
      const ship = state.ship;
      timeU.value = frame.time % 600;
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
