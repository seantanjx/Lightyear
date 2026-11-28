// Asteroid fields: deterministic, on-demand rock generation and swept collision. Pure, no DOM.
//
// A field (data.js FIELDS) has a frame: `center` (system-local km) and `basis` (three
// orthonormal row vectors, the field's x/y/z axes in the system frame). Rocks live in
// field-local coordinates on a grid of cells per octave; each cell's rocks are a pure
// function of (field seed, octave, cell index), so the renderer and the simulation see the
// same rocks without storing any. Sphere fields use a 3D grid; ring fields a 2D grid in the
// ring plane (field-local y is the ring normal).

import { FIELD_PROFILES } from "./data.js";

// --- frames ------------------------------------------------------------------------

export function toFieldLocal(field, p) {
  const d0 = p[0] - field.center[0];
  const d1 = p[1] - field.center[1];
  const d2 = p[2] - field.center[2];
  const [bx, by, bz] = field.basis;
  return [d0 * bx[0] + d1 * bx[1] + d2 * bx[2], d0 * by[0] + d1 * by[1] + d2 * by[2], d0 * bz[0] + d1 * bz[1] + d2 * bz[2]];
}

export function fromFieldLocal(field, q) {
  const [bx, by, bz] = field.basis;
  return [0, 1, 2].map((i) => field.center[i] + q[0] * bx[i] + q[1] * by[i] + q[2] * bz[i]);
}

// Direction (no translation) field-local -> system.
export function dirFromFieldLocal(field, v) {
  const [bx, by, bz] = field.basis;
  return [0, 1, 2].map((i) => v[0] * bx[i] + v[1] * by[i] + v[2] * bz[i]);
}

export const profileOf = (field) => FIELD_PROFILES[field.profile];
export const fieldCap = (field) => profileOf(field).cap;
export const maxRockRadius = (field) => Math.max(...profileOf(field).octaves.map((o) => o.rMax));

// Distance (km) from field-local point q to the field's boundary; negative inside.
export function fieldDistance(field, q) {
  if (field.shape === "sphere") return Math.hypot(q[0], q[1], q[2]) - field.radius;
  const rho = Math.hypot(q[0], q[2]);
  const dr = Math.max(field.inner - rho, rho - field.outer);
  const dy = Math.abs(q[1]) - field.halfThickness;
  if (dr <= 0 && dy <= 0) return Math.max(dr, dy);
  return Math.hypot(Math.max(dr, 0), Math.max(dy, 0));
}

// --- hashing -----------------------------------------------------------------------

function mix(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}
function hashCell(seed, oct, ix, iy, iz) {
  let h = mix(seed ^ Math.imul(oct + 1, 0x9e3779b1));
  h = mix(h ^ Math.imul(ix | 0, 0x85ebca6b));
  h = mix(h ^ Math.imul(iy | 0, 0xc2b2ae35));
  h = mix(h ^ Math.imul(iz | 0, 0x27d4eb2f));
  return h;
}
// Small deterministic PRNG (mulberry32).
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Trilinear value noise in [0, 1].
function valueNoise(seed, x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const fx = x - xi, fy = y - yi, fz = z - zi;
  const s = (t) => t * t * (3 - 2 * t);
  const u = s(fx), v = s(fy), w = s(fz);
  const g = (a, b, c) => hashCell(seed, 97, xi + a, yi + b, zi + c) / 4294967296;
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(g(0, 0, 0), g(1, 0, 0), u), l(g(0, 1, 0), g(1, 1, 0), u), v),
    l(l(g(0, 0, 1), g(1, 0, 1), u), l(g(0, 1, 1), g(1, 1, 1), u), v),
    w,
  );
}

// Rock density multiplier 0..~1.3 at field-local point q.
export function density(field, q) {
  if (field.shape === "sphere") {
    const s2 = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2]) / (field.radius * field.radius);
    if (s2 >= 1) return 0;
    const k = field.radius / 4;
    const clump = valueNoise(field.seed, q[0] / k, q[1] / k, q[2] / k);
    return (1 - s2) ** 1.5 * (0.35 + 1.0 * clump);
  }
  const rho = Math.hypot(q[0], q[2]);
  if (rho < field.inner || rho > field.outer) return 0;
  if (field.shape === "belt") {
    if (Math.abs(q[1]) > field.halfThickness) return 0;
    // Thinner towards the edges and the top/bottom, with large-scale clumps.
    const k = 3e6;
    const edge = Math.min(1, (rho - field.inner) / (0.15 * (field.outer - field.inner)), (field.outer - rho) / (0.15 * (field.outer - field.inner)));
    return edge * (1 - (q[1] / field.halfThickness) ** 2) * (0.25 + valueNoise(field.seed, q[0] / k, q[1] / k, q[2] / k));
  }
  for (const [a, b] of field.gaps ?? []) if (rho > a && rho < b) return 0.03;
  // Ringlets: radial bands of varying density, like the real thing.
  const band = valueNoise(field.seed, rho / 900, 0.5, 0.5) * 0.7 + valueNoise(field.seed + 1, rho / 90, 0.5, 0.5) * 0.3;
  return 0.25 + band;
}

// --- rocks -------------------------------------------------------------------------

// Rocks of one cell. Each rock: { x, y, z (field-local km), r (km), seed (uint32), oct }.
function cellRocks(field, oi, ix, iy, iz, out) {
  const oct = profileOf(field).octaves[oi];
  const C = oct.cell;
  const ring = field.shape === "ring";
  const cx = (ix + 0.5) * C, cy = ring ? 0 : (iy + 0.5) * C, cz = (iz + 0.5) * C;
  const dens = density(field, [cx, cy, cz]);
  if (dens <= 0) return;
  const h = hashCell(field.seed, oi, ix, iy, iz);
  const rnd = rng(h);
  const e = oct.perCell * dens;
  const n = Math.floor(e) + (rnd() < e - Math.floor(e) ? 1 : 0);
  for (let k = 0; k < n; k++) {
    const x = (ix + rnd()) * C;
    const y = ring ? (rnd() * 2 - 1) * field.halfThickness : (iy + rnd()) * C;
    const z = (iz + rnd()) * C;
    const r = oct.rMin * (oct.rMax / oct.rMin) ** (rnd() ** 2.2);
    const q = [x, y, z];
    if (field.shape === "sphere" ? fieldDistance(field, q) > 0 : density(field, q) <= 0.031) continue;
    out.push({ x, y, z, r, seed: (h + Math.imul(k + 1, 0x9e3779b1)) >>> 0, oct: oi });
  }
}

// Visit every cell of octave oi overlapping the field-local box [lo, hi].
function forCells(field, oi, lo, hi, visit, maxCells = 200_000) {
  const C = profileOf(field).octaves[oi].cell;
  const ring = field.shape === "ring";
  const annulus = field.shape !== "sphere";
  const ext = annulus ? field.outer : field.radius;
  const yExt = annulus ? field.halfThickness : field.radius;
  const a0 = Math.floor(Math.max(lo[0], -ext) / C), a1 = Math.floor(Math.min(hi[0], ext) / C);
  const c0 = Math.floor(Math.max(lo[2], -ext) / C), c1 = Math.floor(Math.min(hi[2], ext) / C);
  let b0, b1;
  if (ring) {
    if (lo[1] > yExt || hi[1] < -yExt) return;
    b0 = b1 = 0;
  } else {
    b0 = Math.floor(Math.max(lo[1], -yExt) / C);
    b1 = Math.floor(Math.min(hi[1], yExt) / C);
  }
  if (a1 < a0 || b1 < b0 || c1 < c0) return;
  if ((a1 - a0 + 1) * (b1 - b0 + 1) * (c1 - c0 + 1) > maxCells) return; // never stall a frame
  for (let ix = a0; ix <= a1; ix++) for (let iy = b0; iy <= b1; iy++) for (let iz = c0; iz <= c1; iz++) visit(ix, iy, iz);
}

// All rocks of octave oi within `radius` km of field-local point q. Appends to and returns `out`.
export function rocksNear(field, oi, q, radius, out = []) {
  const C = profileOf(field).octaves[oi].cell;
  const rMax = profileOf(field).octaves[oi].rMax;
  const pad = radius + rMax;
  const tmp = [];
  forCells(field, oi, [q[0] - pad, q[1] - pad, q[2] - pad], [q[0] + pad, q[1] + pad, q[2] + pad], (ix, iy, iz) => {
    // Skip cells entirely outside the query sphere.
    const nx = Math.max(ix * C, Math.min(q[0], (ix + 1) * C)) - q[0];
    const nz = Math.max(iz * C, Math.min(q[2], (iz + 1) * C)) - q[2];
    const ny = field.shape === "ring" ? 0 : Math.max(iy * C, Math.min(q[1], (iy + 1) * C)) - q[1];
    if (nx * nx + ny * ny + nz * nz > pad * pad) return;
    tmp.length = 0;
    cellRocks(field, oi, ix, iy, iz, tmp);
    for (const r of tmp) {
      const dx = r.x - q[0], dy = r.y - q[1], dz = r.z - q[2];
      if (dx * dx + dy * dy + dz * dz <= (radius + r.r) ** 2) out.push(r);
    }
  });
  return out;
}

// Stable identity of a rock (its seed is a per-cell hash, unique in practice).
export const rockKey = (field, rock) => `${field.id}:${rock.seed}`;

// Earliest collision of a sphere of radius `pad` moving from p0 to p1 (field-local) with any
// rock. Rocks whose rockKey is in `skip` (destroyed ones) are ignored.
// Returns null or { t (0..1 along the segment), rock, normal (field-local, unit) }.
export function sweep(field, p0, p1, pad, skip = null) {
  const d = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  let best = null;
  const octs = profileOf(field).octaves;
  const tmp = [];
  for (let oi = 0; oi < octs.length; oi++) {
    const g = octs[oi].rMax + pad;
    const lo = [Math.min(p0[0], p1[0]) - g, Math.min(p0[1], p1[1]) - g, Math.min(p0[2], p1[2]) - g];
    const hi = [Math.max(p0[0], p1[0]) + g, Math.max(p0[1], p1[1]) + g, Math.max(p0[2], p1[2]) + g];
    forCells(field, oi, lo, hi, (ix, iy, iz) => {
      tmp.length = 0;
      cellRocks(field, oi, ix, iy, iz, tmp);
      for (const rock of tmp) {
        if (skip?.size && skip.has(rockKey(field, rock))) continue;
        const R = rock.r + pad;
        const m = [p0[0] - rock.x, p0[1] - rock.y, p0[2] - rock.z];
        const c = m[0] * m[0] + m[1] * m[1] + m[2] * m[2] - R * R;
        let t;
        if (c <= 0) t = 0; // already touching
        else {
          if (dd === 0) continue;
          const b = m[0] * d[0] + m[1] * d[1] + m[2] * d[2];
          if (b >= 0) continue; // moving away
          const disc = b * b - dd * c;
          if (disc < 0) continue;
          t = (-b - Math.sqrt(disc)) / dd;
          if (t > 1) continue;
        }
        if (!best || t < best.t) {
          const hit = [p0[0] + d[0] * t - rock.x, p0[1] + d[1] * t - rock.y, p0[2] + d[2] * t - rock.z];
          const l = Math.hypot(...hit) || 1;
          best = { t, rock, normal: [hit[0] / l, hit[1] / l, hit[2] / l] };
        }
      }
    });
  }
  return best;
}
