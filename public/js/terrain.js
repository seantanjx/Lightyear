// Terrain of the landable (airless) bodies: one deterministic height + albedo function shared by
// the simulation (touchdown, ground collision) and the renderer (every terrain tile is built
// from it in a worker), so the crater you saw from orbit is the one you land in. Pure, no DOM.
//
// Coordinates: a body's terrain frame has +y on its spin pole (axes from bodyFrame). Heights
// are km above the body's mean radius. `minWave` (km) is the shortest feature wavelength to
// include: coarse terrain tiles pass a large one and skip fine octaves; the sim passes FINEST.
//
// Landable bodies don't rotate in the game (their spin is frozen at the epoch), so a landed
// ship and the baked terrain lighting stay put.

import { BODY_BY_ID, BODIES, hash01 } from "./data.js";

export const FINEST = 0.004; // km: ~4 m features, below the terrain mesh's finest vertex spacing

// Surface gravity (m/s^2). Solar System values are real; exoplanets assume Earth density.
const GRAVITY = {
  moon: 1.62, mercury: 3.7, ceres: 0.28, vesta: 0.25, pallas: 0.21, io: 1.8, europa: 1.31,
  ganymede: 1.43, callisto: 1.24, enceladus: 0.113, charon: 0.29, pluto: 0.62, triton: 0.78,
};
export const gravityOf = (b) => GRAVITY[b.id] ?? 9.81 * (b.radius / 6371);

// Airless (or nearly) solid bodies. Atmospheric worlds come later (sky and haze rendering).
const SOLID = new Set(["cratered", "icy", "rocky", "volcanic", "lava"]);
export function landable(b) {
  return b.type !== "star" && SOLID.has(b.look.kind) && (!b.look.atmo || b.look.atmo[1] <= 0.15);
}
export const LANDABLE = BODIES.filter(landable);

// Relief amplitude (km): small bodies are relatively lumpier.
export const reliefOf = (b) => (b.radius < 600 ? 0.025 * b.radius : Math.max(3, 0.003 * b.radius));

// --- frame ---------------------------------------------------------------------------

const frames = new Map();
// Rows: the body's x, y (pole), z axes in the system (world) frame. Right-handed.
export function bodyFrame(b) {
  let f = frames.get(b.id);
  if (!f) {
    const y = b.pole;
    const ref = Math.abs(y[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const cx = [ref[1] * y[2] - ref[2] * y[1], ref[2] * y[0] - ref[0] * y[2], ref[0] * y[1] - ref[1] * y[0]];
    const l = Math.hypot(...cx);
    const x = cx.map((c) => c / l);
    const z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    f = [x, y, z];
    frames.set(b.id, f);
  }
  return f;
}
// World-frame vector -> terrain frame, and back.
export function toBodyFrame(b, v) {
  const [x, y, z] = bodyFrame(b);
  return [v[0] * x[0] + v[1] * x[1] + v[2] * x[2], v[0] * y[0] + v[1] * y[1] + v[2] * y[2], v[0] * z[0] + v[1] * z[1] + v[2] * z[2]];
}
export function fromBodyFrame(b, v) {
  const [x, y, z] = bodyFrame(b);
  return [0, 1, 2].map((i) => v[0] * x[i] + v[1] * y[i] + v[2] * z[i]);
}

// --- noise ---------------------------------------------------------------------------

function mix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}
function hash3(seed, x, y, z) {
  return mix32(seed ^ mix32(Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ Math.imul(z | 0, 0xcb1ab31f)));
}
// 12 edge gradients of a cube.
const G = [[1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1], [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1]];
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);

// 3D gradient noise, roughly in [-1, 1].
export function gnoise(seed, x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = fade(xf), v = fade(yf), w = fade(zf);
  let r = 0;
  for (let c = 0; c < 8; c++) {
    const dx = c & 1, dy = (c >> 1) & 1, dz = c >> 2;
    const g = G[hash3(seed, xi + dx, yi + dy, zi + dz) % 12];
    const d = g[0] * (xf - dx) + g[1] * (yf - dy) + g[2] * (zf - dz);
    r += d * (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
  }
  return r;
}

// --- surface -------------------------------------------------------------------------

const seeds = new Map();
const seedOf = (b) => {
  let s = seeds.get(b.id);
  if (s === undefined) seeds.set(b.id, (s = Math.floor(hash01(b.id + "/terrain") * 2 ** 31)));
  return s;
};

// Crater shape at normalised distance x (= distance / radius), for depth D.
function craterProfile(x, D, peak) {
  const rim = 0.18 * D;
  if (x < 1) {
    // Bowl with a flattened floor for big craters (peak > 0), raised towards the rim.
    const floor = peak > 0 ? Math.min(1, Math.max(0, (x - 0.35) / 0.65)) : x;
    let h = -D * (1 - floor * floor) + rim * x ** 6;
    if (peak > 0) h += peak * D * Math.exp(-((x / 0.14) ** 2));
    return h;
  }
  // Ejecta blanket: falls from the rim height to exactly 0 at x = 2. It must be continuous
  // and end by x = 2: the crater search only covers cells within ~2.1 radii (see surface()).
  if (x >= 2) return 0;
  const t = x - 1;
  return rim * (1 - t * t * (3 - 2 * t)) * (1 - 0.5 * t);
}

// Height (km above mean radius) and albedo (0..~1.3, 1 = the body's average) at unit direction
// d in the body's terrain frame. Writes into `out` ({ h, albedo }) and returns it.
export function surface(b, d, minWave = FINEST, out = { h: 0, albedo: 1 }) {
  const R = b.radius;
  const A = reliefOf(b);
  const seed = seedOf(b);
  const px = d[0] * R, py = d[1] * R, pz = d[2] * R;

  // Basins and highlands: smooth large-scale relief.
  let h = 0;
  let wave = R * 0.9;
  let amp = A * 0.55;
  for (let o = 0; o < 4 && wave >= minWave; o++, wave *= 0.5, amp *= 0.5) {
    h += amp * gnoise(seed + o, px / wave, py / wave, pz / wave);
  }

  // Maria: dark, smooth, low plains (lava-flooded basins) on cratered rocky bodies.
  let mare = 0;
  if (b.look.kind === "cratered" && R > 1000) {
    const m = gnoise(seed + 50, px / (R * 0.7), py / (R * 0.7), pz / (R * 0.7)) + 0.5 * gnoise(seed + 51, px / (R * 0.3), py / (R * 0.3), pz / (R * 0.3));
    mare = Math.min(1, Math.max(0, (m - 0.12) / 0.2));
    h -= mare * A * 0.35;
  }
  const icy = b.look.kind === "icy";

  // Craters: one level per halving of radius, from R/7 down to ~20 m. Each level is a 3D
  // lattice of cells of size 3r; a cell may hold one crater, projected onto the sphere. Only
  // the 2x2x2 nearest cells can reach p: any other cell's centre region is >= 0.7 cell = 2.1 rMax
  // away, and a crater's influence (rim + ejecta) ends at 2 r <= 2 rMax.
  let albedo = 1 - 0.38 * mare;
  let rMax = R / 7;
  const levels = Math.ceil(Math.log2(rMax / 0.02));
  for (let k = 0; k < levels; k++, rMax *= 0.5) {
    if (rMax * 0.6 < minWave) break;
    const cell = rMax * 3;
    // Fewer big craters on icy surfaces (resurfaced) and in maria (flooded after the big impacts).
    // Only cells whose centre lies near the surface shell show; densities account for that.
    const density = Math.min(1, (icy ? 0.3 : rMax > 10 ? 0.5 : 0.32) * 1.7) * (1 - mare * (rMax > 2 ? 0.75 : 0.2));
    const gx = px / cell - 0.5, gy = py / cell - 0.5, gz = pz / cell - 0.5;
    const bx = Math.floor(gx), by = Math.floor(gy), bz = Math.floor(gz);
    for (let c = 0; c < 8; c++) {
      const ix = bx + (c & 1), iy = by + ((c >> 1) & 1), iz = bz + (c >> 2);
      let s = hash3(seed + 1000 + k, ix, iy, iz);
      const rnd = () => (s = mix32(s + 0x9e3779b9)) / 4294967296;
      if (rnd() > density) continue;
      // Crater centre: a random point in the cell, NOT projected onto the sphere (projection
      // would pull in craters from cells stacked radially outside the 2x2x2 search and make
      // cliffs). A centre off the surface just makes a smaller, shallower crater.
      const cx = (ix + 0.2 + 0.6 * rnd()) * cell, cy = (iy + 0.2 + 0.6 * rnd()) * cell, cz = (iz + 0.2 + 0.6 * rnd()) * cell;
      const r = rMax * (0.55 + 0.45 * rnd());
      const dist = Math.hypot(px - cx, py - cy, pz - cz);
      if (dist >= r * 2) continue;
      const fresh = rnd() ** 2; // most craters are old and degraded
      // Small craters erode quickly (micrometeorite gardening): most are shallow dimples.
      const erosion = r < 1.5 ? 0.3 + 0.7 * fresh * fresh : 0.35 + 0.65 * fresh;
      const depth = Math.min(A * 0.9, r < 8 ? 0.3 * r : 0.3 * r * (8 / r) ** 0.6) * erosion * (icy ? 0.6 : 1);
      const x = dist / r;
      h += craterProfile(x, depth, r > 12 ? 0.25 : 0);
      // Fresh craters: bright ejecta.
      if (fresh > 0.7 && x < 2.5) albedo += (fresh - 0.7) * 1.2 * (x < 1 ? 0.6 : (2.5 - x) / 1.5);
    }
  }

  // Roughness down to minWave: hills, ridges, then rubble.
  wave = R * 0.9 / 16;
  amp = A * 0.05;
  for (let o = 0; wave >= minWave && o < 22; o++, wave *= 0.5) {
    const n = gnoise(seed + 100 + o, px / wave, py / wave, pz / wave);
    h += amp * (icy && o < 6 ? 1 - 2 * Math.abs(n) : n) * (1 - 0.6 * mare);
    amp *= 0.47;
  }
  // Albedo mottling.
  albedo *= 0.88 + 0.12 * gnoise(seed + 200, px / (R * 0.05), py / (R * 0.05), pz / (R * 0.05)) + 0.06 * gnoise(seed + 201, px / 3, py / 3, pz / 3);

  out.h = h;
  out.albedo = Math.max(0.2, albedo);
  return out;
}

export const heightAt = (b, d, minWave = FINEST) => surface(b, d, minWave).h;

// Ground below a point: { body, dir (terrain frame, unit), h (km), alt (km above ground),
// up (world unit vector), normal (world unit vector), slope (rad) }. `rel` is the world-frame
// vector from the body's centre to the point.
export function groundBelow(b, rel) {
  const r = Math.hypot(rel[0], rel[1], rel[2]);
  const up = [rel[0] / r, rel[1] / r, rel[2] / r];
  const d = toBodyFrame(b, up);
  const h = heightAt(b, d);
  // Surface normal from two nearby samples (~10 m away).
  const e = 0.01 / b.radius;
  const t1 = Math.abs(d[1]) < 0.9 ? [d[2], 0, -d[0]] : [0, -d[2], d[1]];
  const l1 = Math.hypot(...t1);
  const u = t1.map((c) => c / l1);
  const v = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
  const at = (a, c) => {
    const q = [d[0] + a * u[0] + c * v[0], d[1] + a * u[1] + c * v[1], d[2] + a * u[2] + c * v[2]];
    const l = Math.hypot(...q);
    return heightAt(b, [q[0] / l, q[1] / l, q[2] / l]);
  };
  const dhu = (at(e, 0) - h) / 0.01, dhv = (at(0, e) - h) / 0.01;
  const nb = [d[0] - dhu * u[0] - dhv * v[0], d[1] - dhu * u[1] - dhv * v[1], d[2] - dhu * u[2] - dhv * v[2]];
  const nl = Math.hypot(...nb);
  const normal = fromBodyFrame(b, nb.map((c) => c / nl));
  return { body: b, dir: d, h, alt: r - (b.radius + h), up, normal, slope: Math.acos(Math.min(1, (nb[0] * d[0] + nb[1] * d[1] + nb[2] * d[2]) / nl)) };
}

export const landableById = (id) => (BODY_BY_ID[id] && landable(BODY_BY_ID[id]) ? BODY_BY_ID[id] : null);
