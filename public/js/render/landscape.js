// Landable terrain: a chunked-LOD cube-sphere quadtree per airless body, built from terrain.js
// surface() in module workers. Each tile is 33 x 33 vertices plus skirts; tiles split while the
// camera is within K tile edges, down to ~6-14 m vertex spacing, and a parent keeps drawing
// until all four of its children are ready (never holes). Tile geometry is float32 relative to
// the tile centre; mesh.position carries the ship-relative offset computed in float64.
//
// The planet-sphere shader still draws bodies from afar; this takes over below ENTER_IN radii
// with a dithered cross-fade (planets.js reads `R.terrainFade`).
import * as THREE from "three";
import { relFrom } from "../sim.js";
import { bodyFrame, LANDABLE, reliefOf, toBodyFrame } from "../terrain.js";
import { cubeDir, TILE_QUADS as N, tileEdge } from "./cubesphere.js";
import { patchLandscape } from "./shaders/landscape.js";

const ENTER_IN = 3.6; // start drawing terrain inside this many radii (from the body centre)
const ENTER_OUT = 4.2; // and stop outside this many
const FADE_S = 1.4; // sphere <-> terrain cross-fade
const MAX_INSTALL = 6; // tiles uploaded per frame at most
const RELEASE_S = 25; // free a body's tiles this long after it goes out of range
const STALE_FRAMES = 3; // a queued request not renewed for this many frames is dropped

const NV = N + 1;
const CORE = NV * NV;
const VERTS = CORE + NV * 4;

// Shared index buffer: core grid + four skirts (wound outward).
const INDEX = (() => {
  const idx = [];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const a = y * NV + x, b = a + 1, c = a + NV, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  for (let x = 0; x < N; x++) { // bottom, outward = -v
    const a = x, b = x + 1, a2 = CORE + x, b2 = CORE + x + 1;
    idx.push(a, a2, b, b, a2, b2);
  }
  for (let x = 0; x < N; x++) { // top, outward = +v
    const a = N * NV + x, b = a + 1, a2 = CORE + NV + x, b2 = a2 + 1;
    idx.push(a, b, a2, b, b2, a2);
  }
  for (let y = 0; y < N; y++) { // left, outward = -u
    const a = y * NV, b = a + NV, a2 = CORE + 2 * NV + y, b2 = a2 + 1;
    idx.push(a, b, a2, b, b2, a2);
  }
  for (let y = 0; y < N; y++) { // right, outward = +u
    const a = y * NV + N, b = a + NV, a2 = CORE + 3 * NV + y, b2 = a2 + 1;
    idx.push(a, a2, b, b, a2, b2);
  }
  return new THREE.BufferAttribute(new Uint16Array(idx), 1);
})();

const _fwd = new THREE.Vector3(), _m = new THREE.Matrix4();
const BY_SYS = new Map();
for (const b of LANDABLE) {
  if (!BY_SYS.has(b.sys)) BY_SYS.set(b.sys, []);
  BY_SYS.get(b.sys).push(b);
}
const maxLevelFor = (R, spacing) => {
  let L = 2;
  while (L < 18 && tileEdge(R, L) / N > spacing) L++;
  return L;
};

export function createLandscape(R) {
  const group = new THREE.Group();
  R.scene.add(group);
  R.terrainFade = new Map();
  const terrains = new Map(); // body id -> BodyTerrain
  const params = { k: 2.4, spacing: 0.012, cache: 700, workers: 3 };
  let frameNo = 0;

  // --- workers ---------------------------------------------------------------------
  const pool = [];
  const idle = [];
  const inflight = new Map();
  const arrived = [];
  const pending = new Map(); // tile key -> node
  let jobId = 0;
  const stats = { arrived: 0, drawn: 0, cached: 0, queued: 0, inflight: 0, built: 0, workerMs: 0, workerMsMax: 0, level: 0, active: "", installed: 0 };

  function ensureWorkers() {
    while (pool.length < params.workers) {
      let w;
      try { w = new Worker(new URL("./terrainworker.js", import.meta.url), { type: "module" }); } catch { return; }
      w.onmessage = ({ data }) => {
        const job = inflight.get(data.id);
        inflight.delete(data.id);
        idle.push(w);
        if (job) arrived.push({ node: job, data });
        stats.built++;
        stats.workerMs += (data.ms - stats.workerMs) * 0.02;
        stats.workerMsMax = Math.max(stats.workerMsMax * 0.999, data.ms);
        pump();
      };
      w.onerror = (e) => console.error("terrain worker", e.message);
      pool.push(w);
      idle.push(w);
    }
  }

  function pump() {
    while (idle.length && pending.size) {
      let best = null, bp = Infinity;
      for (const node of pending.values()) {
        if (frameNo - node.req.frame > STALE_FRAMES) { pending.delete(node.key); node.state = 0; continue; }
        if (node.req.p < bp) { bp = node.req.p; best = node; }
      }
      if (!best) break;
      pending.delete(best.key);
      const w = idle.pop();
      const id = ++jobId;
      best.state = 1;
      inflight.set(id, best);
      w.postMessage({ id, bodyId: best.bt.b.id, face: best.face, level: best.level, i: best.i, j: best.j });
    }
    stats.queued = pending.size;
    stats.inflight = inflight.size;
    stats.arrived = arrived.length;
  }

  // --- bodies and tiles ------------------------------------------------------------
  function makeBody(b) {
    const f = bodyFrame(b);
    const color = new THREE.Color(b.color);
    const fadeU = { value: 0 }, ambU = { value: 0.011 }, bumpU = { value: 1 };
    const q = new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(new THREE.Vector3(...f[0]), new THREE.Vector3(...f[1]), new THREE.Vector3(...f[2])));
    const bt = {
      b, f, q, mats: [], matFor, fadeU, fade: 0, active: false, inactiveFor: 0, roots: [], tiles: [], installed: 0,
      maxLevel: maxLevelFor(b.radius, params.spacing), relief: reliefOf(b),
    };
    // One material per level (same program, own morph range): a tile is fully on its parent's shape where
    // the split rule would merge it back, i.e. from (2k - 0.75) tile edges, easing in over the last 30%.
    function matFor(level) {
      if (!bt.mats[level]) {
        const mat = new THREE.MeshLambertMaterial({ color });
        const e = tileEdge(b.radius, level);
        const end = level === 0 ? 1e30 : (2 * params.k - 0.75) * e;
        const morphU = { value: new THREE.Vector2(end - 0.3 * params.k * e, end) };
        mat.userData.morphU = morphU;
        mat.userData.level = level;
        mat.onBeforeCompile = (s) => patchLandscape(s, { uFade: fadeU, uAmbient: ambU, uBump: bumpU, uMorph: morphU });
        mat.customProgramCacheKey = () => "landscape";
        bt.mats[level] = mat;
      }
      return bt.mats[level];
    }
    for (let face = 0; face < 6; face++) bt.roots.push(makeNode(bt, null, face, 0, 0, 0));
    return bt;
  }

  function makeNode(bt, parent, face, level, i, j) {
    const b = bt.b, T = 2 ** level;
    const dir = cubeDir(face, -1 + (2 * i + 1) / T, -1 + (2 * j + 1) / T, [0, 0, 0]);
    const edge = tileEdge(b.radius, level);
    const r = b.radius + (parent ? parent.hmid : 0);
    const node = {
      bt, key: `${b.id}/${face}/${level}/${i}/${j}`, face, level, i, j, edge, parent, children: null, dir,
      C: [dir[0] * b.radius, dir[1] * b.radius, dir[2] * b.radius], P: [dir[0] * r, dir[1] * r, dir[2] * r],
      hmid: parent ? parent.hmid : 0, hmin: parent ? parent.hmin : -bt.relief * 1.4, hmax: parent ? parent.hmax : bt.relief * 1.4,
      // Until the tile is built its height is only known to within its parent's range: culling and the
      // split distance must allow for that (a tile in a crater floor is km from where its parent's mean says).
      hu: parent ? ((parent.hmax - parent.hmin) / 2 + 0.1 * edge) : bt.relief * 1.4, rb: 0.75 * edge + (parent ? ((parent.hmax - parent.hmin) / 2 + 0.1 * edge) : bt.relief * 1.4), state: 0, geom: null, used: 0, split: false, req: null,
    };
    bt.tiles.push(node);
    return node;
  }

  function children(node) {
    if (!node.children) {
      const l = node.level + 1, i = node.i * 2, j = node.j * 2;
      node.children = [makeNode(node.bt, node, node.face, l, i, j), makeNode(node.bt, node, node.face, l, i + 1, j),
        makeNode(node.bt, node, node.face, l, i, j + 1), makeNode(node.bt, node, node.face, l, i + 1, j + 1)];
    }
    return node.children;
  }

  function install({ node, data }) {
    const bt = node.bt;
    if (node.state === 2 || bt.dead) return;
    const g = new THREE.BufferGeometry();
    const attrs = { position: [data.positions, 3], normal: [data.normals, 3], aTerr: [data.terr, 3], aNoise: [data.noise, 3], aMorph: [data.morph, 3], aMorphN: [data.morphN, 3] };
    for (const [name, [arr, n]] of Object.entries(attrs)) {
      const a = new THREE.BufferAttribute(arr, n);
      a.onUpload(function () { this.array = null; }); // keep GPU memory only
      g.setAttribute(name, a);
    }
    g.setIndex(INDEX);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(...data.bc), data.radius);
    node.geom = g;
    node.C = data.center;
    node.P = [data.center[0] + data.bc[0], data.center[1] + data.bc[1], data.center[2] + data.bc[2]];
    node.hmid = Math.hypot(...node.P) - bt.b.radius;
    node.rb = data.radius;
    node.hmin = data.hmin;
    node.hmax = data.hmax;
    node.hu = 0;
    node.state = 2;
    bt.installed++;
    stats.installed++;
  }

  function dropGeometry(node) {
    node.geom?.dispose();
    node.geom = null;
    node.state = 0;
    node.bt.installed--;
  }

  function release(bt) {
    for (const n of bt.tiles) {
      pending.delete(n.key);
      if (n.state === 2) dropGeometry(n);
      else n.state = 0;
    }
    bt.dead = true; // in-flight results are ignored
    terrains.delete(bt.b.id);
    R.terrainFade.delete(bt.b.id);
  }

  // --- per-frame selection ---------------------------------------------------------
  const ctx = { camT: [0, 0, 0], camU: [0, 0, 1], camD: 1, rel: [0, 0, 0], off: null, fwd: _fwd, lim: 1, rmin: 1, ha: 0 };

  function culled(bt, node) {
    const R0 = bt.b.radius;
    // Horizon: the tile's direction is further from the camera's than the horizon plus its own angular radius.
    const cu = ctx.camU, d = node.dir;
    const cosA = Math.max(-1, Math.min(1, cu[0] * d[0] + cu[1] * d[1] + cu[2] * d[2]));
    if (Math.acos(cosA) - node.rb / R0 > ctx.ha) return true;
    // View cone (generous: turning the head should not pop tiles).
    const f = bt.f, P = node.P;
    const wx = ctx.rel[0] + P[0] * f[0][0] + P[1] * f[1][0] + P[2] * f[2][0] - ctx.off.x;
    const wy = ctx.rel[1] + P[0] * f[0][1] + P[1] * f[1][1] + P[2] * f[2][1] - ctx.off.y;
    const wz = ctx.rel[2] + P[0] * f[0][2] + P[1] * f[1][2] + P[2] * f[2][2] - ctx.off.z;
    const dist = Math.hypot(wx, wy, wz);
    if (dist <= node.rb) return false;
    const cosv = (wx * ctx.fwd.x + wy * ctx.fwd.y + wz * ctx.fwd.z) / dist;
    return Math.acos(Math.max(-1, Math.min(1, cosv))) > ctx.lim + Math.asin(node.rb / dist);
  }

  function request(node, D) {
    if (node.state === 2 || node.state === 1) return;
    node.req = { p: node.level * 1e6 + D, frame: frameNo };
    pending.set(node.key, node);
    node.state = 3; // queued
  }

  // Appends the tiles to draw for this subtree; false if it cannot be covered yet.
  function build(bt, node, out) {
    if (culled(bt, node)) return true;
    node.used = frameNo;
    const c = ctx.camT, P = node.P;
    const D = Math.hypot(c[0] - P[0], c[1] - P[1], c[2] - P[2]);
    const want = node.level < bt.maxLevel && D < params.k * (node.split ? 1.15 : 1) * node.edge;
    node.split = want;
    if (!want) {
      if (node.state === 2) { out.push(node); return true; }
      request(node, D);
      return false;
    }
    const mark = out.length;
    let ok = true;
    for (const ch of children(node)) if (!build(bt, ch, out)) ok = false;
    if (ok) return true;
    out.length = mark;
    if (node.state === 2) { out.push(node); return true; }
    request(node, D);
    return false;
  }

  // Draw pool.
  const meshes = [];
  let shown = 0;
  function meshAt(k) {
    if (!meshes[k]) {
      const m = new THREE.Mesh(new THREE.BufferGeometry(), null);
      m.receiveShadow = true;
      m.matrixAutoUpdate = true;
      group.add(m);
      meshes[k] = m;
    }
    return meshes[k];
  }

  function evict(bt) {
    if (bt.installed <= params.cache) return;
    // Least recently used first; keep anything seen in the last 20 frames unless memory is badly over budget.
    const cand = bt.tiles.filter((n) => n.state === 2 && n.used < frameNo - 1).sort((a, b) => a.used - b.used);
    let drop = bt.installed - Math.floor(params.cache * 0.85);
    const hard = bt.installed > params.cache * 1.5;
    for (const n of cand) {
      if (drop-- <= 0) break;
      if (!hard && n.used >= frameNo - 20) break;
      dropGeometry(n);
    }
  }

  const hoverZoom = () => Math.tan(THREE.MathUtils.degToRad(R.camera.fov) / 2);

  return {
    stats,
    _terrains: terrains,
    _ctx: ctx,
    // Draws nothing; a dummy tile mesh so the terrain program compiles at startup.
    warm() {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1e-4, 0, 0, 0, 1e-4, 0]), 3));
      g.setAttribute("normal", new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
      g.setAttribute("aTerr", new THREE.BufferAttribute(new Float32Array(9).fill(1), 3));
      g.setAttribute("aNoise", new THREE.BufferAttribute(new Float32Array(9), 3));
      g.setAttribute("aMorph", new THREE.BufferAttribute(new Float32Array(9), 3));
      g.setAttribute("aMorphN", new THREE.BufferAttribute(new Float32Array(9), 3));
      const m = new THREE.Mesh(g, makeBody(LANDABLE[0]).matFor(5));
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.visible = false;
      m.position.set(0, 0, -1e-3);
      group.add(m);
      return [m];
    },
    setQuality(preset) {
      const t = preset.terrain;
      if (!t) return;
      const respace = t.spacing !== params.spacing;
      Object.assign(params, t);
      for (const bt of terrains.values()) for (const mat of bt.mats) if (mat) {
        const e = tileEdge(bt.b.radius, mat.userData.level), end = mat.userData.level === 0 ? 1e30 : (2 * params.k - 0.75) * e;
        mat.userData.morphU.value.set(end - 0.3 * params.k * e, end);
      }
      ensureWorkers();
      if (respace) for (const bt of [...terrains.values()]) release(bt);
    },
    // Number of tiles still being fetched (tests wait for 0).
    busy() { return pending.size + inflight.size + arrived.length; },
    maxLevel(id) { return terrains.get(id)?.maxLevel ?? 0; },
    update(state, frame) {
      frameNo++;
      ensureWorkers();
      const ship = state.ship;
      const dt = Math.min(frame.dt || 1 / 60, 0.1);
      const cap = dt > 0.05 ? MAX_INSTALL * 4 : MAX_INSTALL; // a slow frame can afford more uploads
      for (let n = 0; n < cap && arrived.length; n++) install(arrived.shift());
      ctx.off = R.rig.camOff;
      _fwd.set(0, 0, -1).applyQuaternion(R.camera.quaternion);
      const tanH = hoverZoom();
      ctx.lim = Math.atan(tanH * Math.sqrt(1 + R.camera.aspect * R.camera.aspect)) * 1.25;
      let shownNow = 0, active = "";

      for (const b of BY_SYS.get(ship.sys) ?? []) {
        let bt = terrains.get(b.id);
        const rel = relFrom(ship, b.sys, b.local); // ship -> body centre (world)
        const cw = [ctx.off.x - rel[0], ctx.off.y - rel[1], ctx.off.z - rel[2]]; // camera from the body centre (world)
        const dC = Math.hypot(...cw);
        const near = dC < b.radius * (bt?.active ? ENTER_OUT : ENTER_IN);
        if (!bt) {
          if (!near) continue;
          bt = makeBody(b);
          terrains.set(b.id, bt);
        }
        bt.active = near;
        if (!near) {
          bt.inactiveFor += dt;
          bt.fade = Math.max(0, bt.fade - dt / FADE_S);
          if (bt.fade <= 0 && bt.inactiveFor > RELEASE_S) { release(bt); continue; }
        } else bt.inactiveFor = 0;
        if (!near && bt.fade <= 0) { R.terrainFade.set(b.id, 0); continue; }

        // Camera in the terrain frame.
        ctx.rel = rel;
        ctx.camT = toBodyFrame(b, cw);
        ctx.camD = dC;
        ctx.camU = [ctx.camT[0] / dC, ctx.camT[1] / dC, ctx.camT[2] / dC];
        ctx.rmin = b.radius - bt.relief * 1.4;
        ctx.ha = dC > ctx.rmin ? Math.acos(ctx.rmin / dC) : Math.PI;

        const out = [];
        let complete = true;
        for (const root of bt.roots) if (!build(bt, root, out)) complete = false;
        if (near && complete) bt.fade = Math.min(1, bt.fade + dt / FADE_S);
        R.terrainFade.set(b.id, bt.fade);
        bt.fadeU.value = bt.fade < 0.999 ? bt.fade : 1;
        evict(bt);

        if (bt.fade > 0) {
          const f = bt.f;
          for (const node of out) {
            const m = meshAt(shownNow++);
            m.geometry = node.geom;
            m.material = bt.matFor(node.level);
            const C = node.C;
            m.position.set(
              rel[0] + C[0] * f[0][0] + C[1] * f[1][0] + C[2] * f[2][0] - ctx.off.x,
              rel[1] + C[0] * f[0][1] + C[1] * f[1][1] + C[2] * f[2][1] - ctx.off.y,
              rel[2] + C[0] * f[0][2] + C[1] * f[1][2] + C[2] * f[2][2] - ctx.off.z);
            m.quaternion.copy(bt.q);
            m.visible = true;
            if (node.level > stats.level || shownNow === 1) stats.level = node.level;
          }
        }
        active = b.id;
      }
      for (let k = shownNow; k < shown; k++) meshes[k].visible = false;
      shown = shownNow;
      stats.drawn = shownNow;
      stats.active = active;
      stats.cached = [...terrains.values()].reduce((s, t) => s + t.installed, 0);
      pump();
      stats.arrived = arrived.length;
    },
  };
}
