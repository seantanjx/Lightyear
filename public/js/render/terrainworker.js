// Module worker: builds one terrain tile. Heights and albedo come from terrain.js surface(), the
// same function the simulation collides with, evaluated in float64; positions leave as Float32
// relative to the tile centre. Also bakes soft cast shadows (the body does not rotate, so the
// sun direction in its terrain frame is constant) and vertex normals from neighbouring heights.
import { BODY_BY_ID } from "../data.js";
import { FINEST, reliefOf, surface, toBodyFrame } from "../terrain.js";
import { cubeDir, NOISE_PERIOD, TILE_QUADS as N, tileEdge } from "./cubesphere.js";

const NV = N + 1; // vertices per edge
const G = N + 3; // samples per edge including a 1-vertex border ring (indices -1 .. N+1)
const NCORE = NV * NV;
const NSKIRT = NV * 4;
const VERTS = NCORE + NSKIRT;

const sunCache = new Map();
function sunOf(b) {
  let s = sunCache.get(b.id);
  if (!s) {
    const l = Math.hypot(...b.local);
    s = toBodyFrame(b, [-b.local[0] / l, -b.local[1] / l, -b.local[2] / l]);
    sunCache.set(b.id, s);
  }
  return s;
}

const dirs = new Float64Array(G * G * 3);
const hts = new Float64Array(G * G);
const alb = new Float32Array(G * G);
const pos = new Float64Array(G * G * 3);
const tmp = [0, 0, 0];
const out = { h: 0, albedo: 1 };
const dq = [0, 0, 0];

// Soft shadow factor (0 = in shadow, 1 = lit) at a surface point: march towards the sun in
// exponentially growing steps and compare the ray height with the terrain below it, sampled
// with a coarse minWave that grows with distance. The penumbra widens with distance.
const STEPS = 11;
function shadowAt(b, S, dx, dy, dz, h, spacing, hmax, minWave) {
  const R = b.radius;
  const cosz = dx * S[0] + dy * S[1] + dz * S[2];
  if (cosz < -0.12) return 0;
  const t0 = Math.max(spacing * 1.2, 0.01);
  const sinE = Math.max(cosz, 0.012);
  const tmax = Math.min(160, Math.max(t0 * 2, (hmax - h) / sinE + 0.5));
  const ratio = Math.pow(tmax / t0, 1 / (STEPS - 1));
  const px = dx * (R + h), py = dy * (R + h), pz = dz * (R + h);
  let shade = 1;
  let t = t0;
  for (let k = 0; k < STEPS; k++, t *= ratio) {
    const qx = px + S[0] * t, qy = py + S[1] * t, qz = pz + S[2] * t;
    const ql = Math.hypot(qx, qy, qz);
    const rayH = ql - R;
    if (rayH > hmax + 0.2) break;
    dq[0] = qx / ql; dq[1] = qy / ql; dq[2] = qz / ql;
    const sh = surface(b, dq, Math.max(minWave, t * 0.1), out).h; // never finer than the tile itself shows
    const open = (rayH - sh) / (0.06 * t + 0.004);
    const s = open <= 0 ? 0 : open >= 1 ? 1 : open * open * (3 - 2 * open);
    if (s < shade) shade = s;
    if (shade < 0.02) return 0;
  }
  return shade;
}

function build({ bodyId, face, level, i, j }) {
  const b = BODY_BY_ID[bodyId];
  const R = b.radius;
  const T = 2 ** level;
  const edge = tileEdge(R, level);
  const spacing = edge / N;
  const minWave = Math.max(FINEST, spacing * 1.4);
  const da = 2 / T / N;
  const a0 = -1 + (2 * i) / T, b0 = -1 + (2 * j) / T;

  // Tile centre on the mean sphere.
  cubeDir(face, a0 + (N / 2) * da, b0 + (N / 2) * da, tmp);
  const cx = tmp[0] * R, cyc = tmp[1] * R, cz = tmp[2] * R;

  // Heights, albedo, positions over the bordered grid.
  let hmin = Infinity, hmax = -Infinity;
  for (let gy = 0; gy < G; gy++) {
    for (let gx = 0; gx < G; gx++) {
      const k = gy * G + gx;
      cubeDir(face, a0 + (gx - 1) * da, b0 + (gy - 1) * da, tmp);
      dirs[k * 3] = tmp[0]; dirs[k * 3 + 1] = tmp[1]; dirs[k * 3 + 2] = tmp[2];
      surface(b, tmp, minWave, out);
      hts[k] = out.h;
      alb[k] = out.albedo;
      const r = R + out.h;
      pos[k * 3] = tmp[0] * r - cx; pos[k * 3 + 1] = tmp[1] * r - cyc; pos[k * 3 + 2] = tmp[2] * r - cz;
      if (gx >= 1 && gx <= N + 1 && gy >= 1 && gy <= N + 1) {
        if (out.h < hmin) hmin = out.h;
        if (out.h > hmax) hmax = out.h;
      }
    }
  }

  // Shadow grid: every `step` vertices, bilinear to the rest.
  const step = 4; // 9 x 9 shadow samples per tile: the march is the expensive part, and soft shadows need no more
  const SG = N / step + 1;
  const shadow = new Float32Array(SG * SG);
  const S = sunOf(b);
  const hcap = reliefOf(b) * 1.4;
  for (let sy = 0; sy < SG; sy++) {
    for (let sx = 0; sx < SG; sx++) {
      const k = (sy * step + 1) * G + (sx * step + 1);
      shadow[sy * SG + sx] = shadowAt(b, S, dirs[k * 3], dirs[k * 3 + 1], dirs[k * 3 + 2], hts[k], spacing, hcap, minWave);
    }
  }

  // Coarse (parent-level) shape for geomorphing. Even vertices coincide with the parent's vertices: sample
  // them with the parent's minWave. Odd vertices are the average of the parent's vertices they lie
  // between, so a fully morphed tile is exactly what the parent draws. Grid indices -2 .. N+2, step 2.
  const CG = N / 2 + 3; // 19
  const parentWave = level > 0 ? Math.max(FINEST, minWave * 2) : minWave;
  const cpos = new Float64Array(CG * CG * 3);
  for (let cy = 0; cy < CG; cy++) {
    for (let cx2 = 0; cx2 < CG; cx2++) {
      const k = cy * CG + cx2;
      cubeDir(face, a0 + (cx2 * 2 - 2) * da, b0 + (cy * 2 - 2) * da, tmp);
      const r = R + surface(b, tmp, parentWave, out).h;
      cpos[k * 3] = tmp[0] * r - cx; cpos[k * 3 + 1] = tmp[1] * r - cyc; cpos[k * 3 + 2] = tmp[2] * r - cz;
    }
  }
  const cnrm = new Float64Array(CG * CG * 3);
  for (let cy = 1; cy < CG - 1; cy++) {
    for (let cx2 = 1; cx2 < CG - 1; cx2++) {
      const k = cy * CG + cx2;
      const ex = cpos[(k + 1) * 3] - cpos[(k - 1) * 3], ey = cpos[(k + 1) * 3 + 1] - cpos[(k - 1) * 3 + 1], ez = cpos[(k + 1) * 3 + 2] - cpos[(k - 1) * 3 + 2];
      const fx = cpos[(k + CG) * 3] - cpos[(k - CG) * 3], fy = cpos[(k + CG) * 3 + 1] - cpos[(k - CG) * 3 + 1], fz = cpos[(k + CG) * 3 + 2] - cpos[(k - CG) * 3 + 2];
      let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      cnrm[k * 3] = nx / nl; cnrm[k * 3 + 1] = ny / nl; cnrm[k * 3 + 2] = nz / nl;
    }
  }
  const morph = new Float32Array(VERTS * 3);
  const morphN = new Float32Array(VERTS * 3);
  // Coarse grid index of fine vertex (x, y) is ((x + 2) / 2, (y + 2) / 2) for even x, y.
  const cidx = (x, y) => ((y + 2) >> 1) * CG + ((x + 2) >> 1);
  const coarseAt = (x, y, k, o, nrm) => { // writes coarse position and normal of vertex (x, y) into o[0..2], nrm[0..2]
    let ax, ay, bx, by;
    if (!(x & 1) && !(y & 1)) { ax = bx = x; ay = by = y; }
    else if (y & 1 && x & 1) { ax = x + 1; ay = y - 1; bx = x - 1; by = y + 1; }
    else if (x & 1) { ax = x - 1; bx = x + 1; ay = by = y; }
    else { ax = bx = x; ay = y - 1; by = y + 1; }
    const ia = cidx(ax, ay) * 3, ib = cidx(bx, by) * 3;
    for (let c = 0; c < 3; c++) { o[c] = (cpos[ia + c] + cpos[ib + c]) / 2; nrm[c] = cnrm[ia + c] + cnrm[ib + c]; }
    const l = Math.hypot(nrm[0], nrm[1], nrm[2]) || 1;
    nrm[0] /= l; nrm[1] /= l; nrm[2] /= l;
  };
  const cp = [0, 0, 0], cn = [0, 0, 0];

  const positions = new Float32Array(VERTS * 3);
  const normals = new Float32Array(VERTS * 3);
  const terr = new Float32Array(VERTS * 3);
  const noise = new Float32Array(VERTS * 3);
  const nox = ((cx % NOISE_PERIOD) + NOISE_PERIOD) % NOISE_PERIOD;
  const noy = ((cyc % NOISE_PERIOD) + NOISE_PERIOD) % NOISE_PERIOD;
  const noz = ((cz % NOISE_PERIOD) + NOISE_PERIOD) % NOISE_PERIOD;

  for (let y = 0; y < NV; y++) {
    for (let x = 0; x < NV; x++) {
      const v = y * NV + x;
      const k = (y + 1) * G + (x + 1);
      const px = pos[k * 3], py = pos[k * 3 + 1], pz = pos[k * 3 + 2];
      positions[v * 3] = px; positions[v * 3 + 1] = py; positions[v * 3 + 2] = pz;
      noise[v * 3] = px + nox; noise[v * 3 + 1] = py + noy; noise[v * 3 + 2] = pz + noz;
      // Normal from the neighbouring positions (outward by the face handedness).
      const ex = pos[(k + 1) * 3] - pos[(k - 1) * 3], ey = pos[(k + 1) * 3 + 1] - pos[(k - 1) * 3 + 1], ez = pos[(k + 1) * 3 + 2] - pos[(k - 1) * 3 + 2];
      const fx = pos[(k + G) * 3] - pos[(k - G) * 3], fy = pos[(k + G) * 3 + 1] - pos[(k - G) * 3 + 1], fz = pos[(k + G) * 3 + 2] - pos[(k - G) * 3 + 2];
      let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      normals[v * 3] = nx; normals[v * 3 + 1] = ny; normals[v * 3 + 2] = nz;
      const dxk = dirs[k * 3], dyk = dirs[k * 3 + 1], dzk = dirs[k * 3 + 2];
      // Bilinear shadow.
      const fxs = x / step, fys = y / step;
      const x0 = Math.min(SG - 2, Math.floor(fxs)), y0 = Math.min(SG - 2, Math.floor(fys));
      const tx = fxs - x0, ty = fys - y0;
      const s = (shadow[y0 * SG + x0] * (1 - tx) + shadow[y0 * SG + x0 + 1] * tx) * (1 - ty) + (shadow[(y0 + 1) * SG + x0] * (1 - tx) + shadow[(y0 + 1) * SG + x0 + 1] * tx) * ty;
      terr[v * 3] = alb[k];
      terr[v * 3 + 1] = s;
      terr[v * 3 + 2] = Math.max(0, 1 - (nx * dxk + ny * dyk + nz * dzk));
      coarseAt(x, y, k, cp, cn);
      morph[v * 3] = cp[0] - px; morph[v * 3 + 1] = cp[1] - py; morph[v * 3 + 2] = cp[2] - pz;
      morphN[v * 3] = cn[0]; morphN[v * 3 + 1] = cn[1]; morphN[v * 3 + 2] = cn[2];
    }
  }

  // Skirts: a copy of each edge vertex pushed down along the radial, to hide cracks between LODs.
  const depth = 0.4 * spacing + 0.001; // short: geomorphing leaves only sub-pixel cracks
  let sv = NCORE;
  const skirt = (x, y) => {
    const v = y * NV + x;
    const k = (y + 1) * G + (x + 1);
    const dxk = dirs[k * 3], dyk = dirs[k * 3 + 1], dzk = dirs[k * 3 + 2];
    positions[sv * 3] = positions[v * 3] - dxk * depth;
    positions[sv * 3 + 1] = positions[v * 3 + 1] - dyk * depth;
    positions[sv * 3 + 2] = positions[v * 3 + 2] - dzk * depth;
    for (const arr of [terr, noise, normals, morph, morphN]) {
      arr[sv * 3] = arr[v * 3]; arr[sv * 3 + 1] = arr[v * 3 + 1]; arr[sv * 3 + 2] = arr[v * 3 + 2];
    }
    sv++;
  };
  for (let x = 0; x < NV; x++) skirt(x, 0); // bottom (y = 0)
  for (let x = 0; x < NV; x++) skirt(x, N); // top
  for (let y = 0; y < NV; y++) skirt(0, y); // left
  for (let y = 0; y < NV; y++) skirt(N, y); // right

  // Bounding sphere (relative to the tile centre) around the box of all vertices, skirts included.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < VERTS; v++) {
    for (let a = 0; a < 3; a++) {
      const c = positions[v * 3 + a];
      if (c < lo[a]) lo[a] = c;
      if (c > hi[a]) hi[a] = c;
    }
  }
  const bc = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  let radius = 0;
  for (let v = 0; v < VERTS; v++) radius = Math.max(radius, Math.hypot(positions[v * 3] - bc[0], positions[v * 3 + 1] - bc[1], positions[v * 3 + 2] - bc[2]));

  return { positions, normals, terr, noise, morph, morphN, center: [cx, cyc, cz], bc, radius, hmin, hmax };
}

self.onmessage = ({ data }) => {
  const t0 = performance.now();
  const r = build(data);
  self.postMessage({ id: data.id, ...r, ms: performance.now() - t0 }, [r.positions.buffer, r.normals.buffer, r.terr.buffer, r.noise.buffer, r.morph.buffer, r.morphN.buffer]);
};
