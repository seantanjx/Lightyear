// The universe: real bodies at real distances, in 3D.
//
// World frame (Three.js convention, Y up): x = ecliptic X (towards the March equinox),
// y = ecliptic north, z = -ecliptic Y. The ecliptic plane is the XZ plane.
//
// Precision: a float64 at 1.7e16 km (Kepler-452) has a ULP of 2 km, so absolute coordinates
// are useless for flying near a distant planet. Every body therefore lives in a *system*
// (its host star) and stores `local`, its float64 offset from that star. Only star positions
// (`abs`, relative to the Sun) are absolute. The ship does the same (sim.js).
//
// Solar System planets sit at their mean heliocentric longitude for GAME_EPOCH (circular,
// static orbits, in the ecliptic). Stars are placed at their real distance along their real
// right ascension and declination. Exoplanets sit on their real semi-major axis at a fixed
// pseudo-random angle; transiting systems get an orbit plane edge-on to the Sun, as observed.
// Moons orbit in their planet's equatorial plane (spin poles are IAU values).
//
// Units: km. Radii are approximate where only a mass or radius estimate exists. Asteroid
// mean longitudes are approximate (good to tens of degrees); everything else is close.

export const KM_PER_AU = 149_597_870.7;
export const KM_PER_LY = 9_460_730_472_580.8;
export const C_KM_S = 299_792.458;
export const R_EARTH = 6371;
export const R_JUPITER = 69_911;
export const R_SUN = 696_340;

const GAME_EPOCH = Date.UTC(2026, 10, 27); // the day the game was born
const J2000 = Date.UTC(2000, 0, 1, 12);
const DAYS = (GAME_EPOCH - J2000) / 86_400_000;
const DEG = Math.PI / 180;
const OBLIQUITY = 23.4393 * DEG;

// --- frames ---------------------------------------------------------------------

// Ecliptic (x, y, z-north) -> world (x, y-up, z).
export const eclToWorld = ([x, y, z]) => [x, z, -y];

// Equatorial unit vector from right ascension / declination (radians) -> world.
export function equatorialToWorld(ra, dec) {
  const x = Math.cos(dec) * Math.cos(ra);
  const y = Math.cos(dec) * Math.sin(ra);
  const z = Math.sin(dec);
  return eclToWorld([x, y * Math.cos(OBLIQUITY) + z * Math.sin(OBLIQUITY), -y * Math.sin(OBLIQUITY) + z * Math.cos(OBLIQUITY)]);
}

// Deterministic hash of a string -> [0, 1).
export function hash01(name) {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 2 ** 32;
}
// v1 used this unmixed FNV variant for exoplanet/Moon angles; kept for save migration.
function legacyHashAngle(name) {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) / 2 ** 32) * 2 * Math.PI;
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
// Two unit vectors spanning the plane with normal n.
function planeBasis(n) {
  const ref = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = unit(cross(ref, n));
  return [u, cross(n, u)];
}
const onCircle = (n, r, ang) => {
  const [u, v] = planeBasis(n);
  return [0, 1, 2].map((i) => r * (Math.cos(ang) * u[i] + Math.sin(ang) * v[i]));
};

const ECLIPTIC_NORTH = [0, 1, 0];
const pole = (raDeg, decDeg) => equatorialToWorld(raDeg * DEG, decDeg * DEG);

// --- catalogue ------------------------------------------------------------------
//
// look.kind is the renderer's surface model:
//   earth terran ocean rocky cratered mars venus hazy volcanic lava icy gas hotgas ice star
// look.atmo: [colour, density 0..1] or null.

const SOLAR_PLANETS = [
  // name, type, a (AU), mean longitude J2000 (deg), rate (deg/day), radius, colour, kind, atmo, pole RA/Dec, rotation (h)
  ["Mercury", "planet", 0.387, 252.25, 4.09233, 2440, "#a8a29e", "cratered", null, [281.01, 61.41], 1407.6],
  ["Venus", "planet", 0.723, 181.98, 1.60213, 6052, "#e7c58a", "venus", ["#f3d9a0", 0.9], [272.76, 67.16], -5832.5],
  ["Earth", "planet", 1.0, 100.46, 0.985609, 6371, "#4f8fe0", "earth", ["#6fa8ff", 0.6], [0, 90], 23.934],
  ["Mars", "planet", 1.524, 355.43, 0.524033, 3390, "#d0603a", "mars", ["#e8a27c", 0.2], [317.68, 52.89], 24.623],
  ["Jupiter", "gas giant", 5.203, 34.4, 0.083085, 69_911, "#d9b38c", "gas", ["#e8d2b0", 0.35], [268.06, 64.5], 9.925],
  ["Saturn", "gas giant", 9.537, 49.94, 0.03346, 58_232, "#e3cf9a", "gas", ["#efe0b8", 0.35], [40.59, 83.54], 10.656],
  ["Uranus", "ice giant", 19.19, 313.23, 0.011732, 25_362, "#9fdcde", "ice", ["#b8f0f0", 0.45], [257.31, -15.18], -17.24],
  ["Neptune", "ice giant", 30.07, 304.88, 0.005981, 24_622, "#4a6fe3", "ice", ["#6f95ff", 0.5], [299.36, 43.46], 16.11],
  ["Pluto", "dwarf planet", 39.48, 238.93, 0.003968, 1188, "#c9b6a0", "icy", null, [132.99, -6.16], -153.3],
  // Main-belt dwarf planet and protoplanets (longitudes approximate)
  ["Ceres", "dwarf planet", 2.767, 153.0, 0.214, 470, "#8f8a84", "cratered", null, [291.42, 66.76], 9.07],
  ["Vesta", "asteroid", 2.362, 307.0, 0.2716, 263, "#a59b8c", "cratered", null, [309.03, 42.23], 5.342],
  ["Pallas", "asteroid", 2.773, 215.0, 0.2135, 256, "#9a958c", "cratered", null, [33.0, -3.0], 7.81],
];

const RINGS = {
  Saturn: { inner: 74_500, outer: 136_800, color: "#d9c9a3", opacity: 0.9 },
  Uranus: { inner: 41_837, outer: 51_149, color: "#9aa7a8", opacity: 0.25 },
};

// parent, name, orbit radius (km), radius (km), colour, kind, atmo, type
const MOONS = [
  ["Earth", "Moon", 384_400, 1737, "#c8c8c8", "cratered", null, "moon"],
  ["Jupiter", "Io", 421_700, 1822, "#e8d36a", "volcanic", null, "moon"],
  ["Jupiter", "Europa", 671_034, 1561, "#d9cbb0", "icy", null, "moon"],
  ["Jupiter", "Ganymede", 1_070_412, 2634, "#9c9184", "cratered", null, "moon"],
  ["Jupiter", "Callisto", 1_882_709, 2410, "#6f665c", "cratered", null, "moon"],
  ["Saturn", "Enceladus", 237_948, 252, "#f2f4f6", "icy", null, "moon"],
  ["Saturn", "Titan", 1_221_870, 2575, "#d99a45", "hazy", ["#e0a050", 1.0], "moon"],
  ["Neptune", "Triton", 354_759, 1353, "#d8c4bd", "icy", ["#c0d0e0", 0.1], "moon"],
  ["Pluto", "Charon", 19_591, 606, "#9a948e", "cratered", null, "moon"],
];

// name, distance (ly), RA (h), Dec (deg), radius (R_sun), colour, T (K), L (L_sun), transiting, planets
// planets: [name, a (AU), radius (R_earth), type, colour, kind, atmo]
const STARS = [
  ["Proxima Centauri", 4.24, 14.495, -62.68, 0.154, "#ff8a5c", 3042, 0.0017, false, [
    ["Proxima d", 0.029, 0.8, "rocky planet", "#b9a58f", "rocky", null],
    ["Proxima b", 0.0485, 1.07, "rocky planet", "#c98d6b", "terran", ["#c9a0ff", 0.3]],
  ]],
  ["Alpha Centauri", 4.37, 14.66, -60.83, 1.22, "#fff1c9", 5790, 1.52, false, []],
  ["Barnard's Star", 5.96, 17.963, 4.69, 0.187, "#ff7a50", 3134, 0.0035, false, [
    ["Barnard b", 0.0188, 0.8, "rocky planet", "#a58e7a", "cratered", null],
  ]],
  ["Sirius", 8.6, 6.752, -16.72, 1.71, "#cfe0ff", 9940, 25.4, false, []],
  ["Epsilon Eridani", 10.5, 3.549, -9.46, 0.735, "#ffd29a", 5084, 0.34, false, [
    ["Epsilon Eridani b", 3.48, 11.2, "gas giant", "#c7a27a", "gas", ["#d8b890", 0.35]],
  ]],
  ["Ross 128", 11.0, 11.795, 0.8, 0.197, "#ff7f55", 3192, 0.0036, false, [
    ["Ross 128 b", 0.0496, 1.1, "rocky planet", "#b48a6c", "terran", ["#ffc0a0", 0.3]],
  ]],
  ["Tau Ceti", 11.9, 1.734, -15.94, 0.793, "#ffe6b0", 5344, 0.52, false, [
    ["Tau Ceti e", 0.538, 1.8, "super-Earth", "#c4a37f", "venus", ["#f0d8a8", 0.7]],
    ["Tau Ceti f", 1.334, 1.8, "super-Earth", "#8fa3b8", "icy", ["#c8dcf0", 0.3]],
  ]],
  ["Wolf 1061", 14.0, 16.506, -12.66, 0.307, "#ff8a5a", 3342, 0.01, false, [
    ["Wolf 1061 c", 0.089, 1.6, "super-Earth", "#a9947c", "terran", ["#ffd0b0", 0.35]],
  ]],
  ["Gliese 581", 20.5, 15.322, -7.72, 0.299, "#ff8556", 3480, 0.012, false, [
    ["Gliese 581 e", 0.0285, 1.1, "rocky planet", "#b3876a", "lava", null],
    ["Gliese 581 c", 0.0729, 1.6, "super-Earth", "#a07c66", "venus", ["#e8b890", 0.6]],
  ]],
  ["TRAPPIST-1", 40.7, 23.108, -5.04, 0.119, "#ff6a45", 2566, 0.00055, true, [
    ["TRAPPIST-1 b", 0.01154, 1.12, "rocky planet", "#b06b52", "lava", null],
    ["TRAPPIST-1 c", 0.0158, 1.1, "rocky planet", "#b98a6e", "venus", ["#e0a080", 0.5]],
    ["TRAPPIST-1 d", 0.02227, 0.79, "rocky planet", "#9aa6a0", "ocean", ["#a0c8ff", 0.4]],
    ["TRAPPIST-1 e", 0.02925, 0.92, "rocky planet", "#6f9ab5", "terran", ["#9cc4ff", 0.5]],
    ["TRAPPIST-1 f", 0.03849, 1.05, "rocky planet", "#7fa7c4", "ocean", ["#b0d0ff", 0.4]],
    ["TRAPPIST-1 g", 0.04683, 1.13, "rocky planet", "#8fb0c9", "icy", ["#c8e0ff", 0.3]],
    ["TRAPPIST-1 h", 0.06189, 0.76, "rocky planet", "#b7c3cc", "icy", null],
  ]],
  ["55 Cancri", 41.0, 8.884, 28.33, 0.943, "#ffdca0", 5196, 0.58, true, [
    ["55 Cancri e", 0.0154, 1.88, "lava world", "#e0643a", "lava", ["#ff8040", 0.3]],
    ["55 Cancri b", 0.115, 9.0, "gas giant", "#cfae86", "hotgas", ["#ffc890", 0.4]],
    ["55 Cancri c", 0.24, 7.0, "gas giant", "#bfa588", "gas", ["#e0c8a0", 0.35]],
    ["55 Cancri f", 0.77, 6.5, "gas giant", "#a9b59a", "gas", ["#c8d8b0", 0.35]],
    ["55 Cancri d", 5.76, 13.0, "gas giant", "#c8b79c", "gas", ["#e0d0b8", 0.35]],
  ]],
  ["LHS 1140", 48.8, 0.75, -15.27, 0.21, "#ff7c52", 3216, 0.0044, true, [
    ["LHS 1140 b", 0.0936, 1.73, "super-Earth", "#86a7bf", "ocean", ["#a8c8ff", 0.5]],
  ]],
  ["51 Pegasi", 50.6, 22.958, 20.77, 1.15, "#fff0c4", 5768, 1.36, false, [
    ["51 Pegasi b", 0.0527, 21.0, "hot Jupiter", "#e39a5c", "hotgas", ["#ffb070", 0.45]],
  ]],
  ["TOI-700", 101.4, 6.476, -65.58, 0.42, "#ff9a66", 3480, 0.023, true, [
    ["TOI-700 d", 0.163, 1.07, "rocky planet", "#7f9fae", "terran", ["#a0c0ff", 0.45]],
  ]],
  ["HD 209458", 159, 22.063, 18.88, 1.2, "#fff2cf", 6065, 1.77, true, [
    ["HD 209458 b", 0.047, 15.2, "hot Jupiter", "#e08a54", "hotgas", ["#ffa060", 0.5]],
  ]],
  ["Kepler-186", 579, 19.909, 43.95, 0.52, "#ffa070", 3755, 0.055, true, [
    ["Kepler-186 f", 0.432, 1.17, "rocky planet", "#8a9fb0", "terran", ["#b0c8ff", 0.45]],
  ]],
  ["Kepler-22", 635, 19.281, 47.88, 0.98, "#ffe2a8", 5518, 0.79, true, [
    ["Kepler-22 b", 0.849, 2.1, "super-Earth", "#6fa0c2", "ocean", ["#90c0ff", 0.55]],
  ]],
  ["Kepler-452", 1800, 19.738, 44.28, 1.11, "#ffe8b4", 5757, 1.2, true, [
    ["Kepler-452 b", 1.046, 1.6, "super-Earth", "#86aab8", "terran", ["#a0c8ff", 0.55]],
  ]],
];

// --- build ------------------------------------------------------------------------

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");

function buildBodies() {
  const bodies = [];
  const add = (b) => {
    b.id = slug(b.name);
    b.abs = b.sys === b.id ? b.abs : null; // filled below for non-stars
    bodies.push(b);
    return b;
  };

  const star = ({ name, abs, ly, radius, color, temperature, luminosity }) => {
    const id = slug(name);
    return add({
      name, type: "star", system: name === "Sun" ? "Solar System" : name, sys: id, parent: null,
      local: [0, 0, 0], abs, ly, radius, color, temperature, luminosity, orbit: 0,
      pole: ECLIPTIC_NORTH, rotationHours: 600, look: { kind: "star", atmo: null },
    });
  };

  const sun = star({ name: "Sun", abs: [0, 0, 0], ly: 0, radius: R_SUN, color: "#ffd76a", temperature: 5772, luminosity: 1 });
  sun.legacy = [0, 0];
  for (const [name, type, a, L0, rate, radius, color, kind, atmo, [pra, pdec], rot] of SOLAR_PLANETS) {
    const L = (L0 + rate * DAYS) * DEG;
    const r = a * KM_PER_AU;
    const b = add({
      name, type, system: "Solar System", sys: sun.id, parent: sun.id, orbit: r, radius, color,
      local: eclToWorld([r * Math.cos(L), r * Math.sin(L), 0]),
      pole: pole(pra, pdec), rotationHours: rot, look: { kind, atmo }, rings: RINGS[name] ?? null,
    });
    b.legacy = [r * Math.cos(L), r * Math.sin(L)];
  }
  const byName = (n) => bodies.find((b) => b.name === n);
  for (const [parentName, name, orbit, radius, color, kind, atmo, type] of MOONS) {
    const p = byName(parentName);
    // The Moon orbits near the ecliptic; the others in their planet's equatorial plane.
    const plane = name === "Moon" ? ECLIPTIC_NORTH : p.pole;
    const off = onCircle(plane, orbit, hash01(name) * 2 * Math.PI);
    add({
      name, type, system: p.system, sys: p.sys, parent: p.id, orbit, radius, color,
      local: [p.local[0] + off[0], p.local[1] + off[1], p.local[2] + off[2]],
      pole: plane, rotationHours: 0, look: { kind, atmo },
    });
    if (name === "Moon") {
      const ang = legacyHashAngle("Moon");
      bodies.at(-1).legacy = [p.legacy[0] + orbit * Math.cos(ang), p.legacy[1] + orbit * Math.sin(ang)];
    }
  }

  for (const [name, ly, raH, decDeg, rSun, color, temperature, luminosity, transiting, planets] of STARS) {
    const ra = (raH / 24) * 2 * Math.PI;
    const dir = equatorialToWorld(ra, decDeg * DEG);
    const d = ly * KM_PER_LY;
    const s = star({ name, abs: dir.map((c) => c * d), ly, radius: rSun * R_SUN, color, temperature, luminosity });
    s.legacy = [d * Math.cos(ra), d * Math.sin(ra)];
    // Orbit plane: transiting systems are seen edge-on from the Sun, so the orbit normal is
    // perpendicular to the line of sight; others get a pseudo-random tilt.
    const h = hash01(name + "/plane");
    let n;
    if (transiting) {
      const [u, v] = planeBasis(dir);
      n = unit([0, 1, 2].map((i) => Math.cos(h * 2 * Math.PI) * u[i] + Math.sin(h * 2 * Math.PI) * v[i]));
    } else {
      const z = 2 * hash01(name + "/z") - 1;
      const t = h * 2 * Math.PI;
      n = [Math.sqrt(1 - z * z) * Math.cos(t), z, Math.sqrt(1 - z * z) * Math.sin(t)];
    }
    s.pole = n;
    for (const [pname, a, rEarth, type, pcolor, kind, atmo] of planets) {
      const r = a * KM_PER_AU;
      const b = add({
        name: pname, type, system: name, sys: s.id, parent: s.id, orbit: r, radius: rEarth * R_EARTH, color: pcolor,
        local: onCircle(n, r, hash01(pname) * 2 * Math.PI), pole: n, rotationHours: 20 + hash01(pname + "/rot") * 40,
        look: { kind, atmo }, rings: null,
      });
      const ang = legacyHashAngle(pname);
      b.legacy = [s.legacy[0] + r * Math.cos(ang), s.legacy[1] + r * Math.sin(ang)];
    }
  }

  const byId = Object.fromEntries(bodies.map((b) => [b.id, b]));
  for (const b of bodies) {
    const st = byId[b.sys];
    b.abs = [st.abs[0] + b.local[0], st.abs[1] + b.local[1], st.abs[2] + b.local[2]];
  }
  return bodies;
}

export const BODIES = buildBodies();
export const BODY_BY_ID = Object.fromEntries(BODIES.map((b) => [b.id, b]));
export const STAR_LIST = BODIES.filter((b) => b.type === "star");

// --- asteroid fields ---------------------------------------------------------------
//
// Real belts are almost empty (mean spacing in the main belt is ~1e6 km), so there is
// nothing to dodge. Gameplay fields are dense *clusters* placed inside the real belts, plus
// Saturn's rings. Each field has a frame (centre in system-local km, orthonormal basis) and
// a rock profile; rocks themselves are generated on demand by asteroids.js.
//
// Inside a field the drive is limited to `cap` km/s (rocks must stay visible long enough to
// dodge), and the boundary counts as a surface for the well limit, so you slow on approach.

export const FIELD_PROFILES = {
  // Clusters: km-sized rocks you can see and dodge at ~100 km/s, plus sparse giants.
  cluster: {
    cap: 120,
    octaves: [
      { cell: 40, perCell: 2.1, rMin: 0.25, rMax: 4, view: 340 },
      { cell: 1500, perCell: 0.5, rMin: 8, rMax: 45, view: 9000 },
    ],
  },
  // Whole belts (main, Kuiper): sparse big rocks everywhere in the belt, so slowing down
  // anywhere in it shows asteroids. No drive limit; above sweepMaxSpeed rocks are passed in
  // a blur and don't collide (the clusters are where dodging happens).
  belt: {
    cap: Infinity,
    sweepMaxSpeed: 3000,
    octaves: [{ cell: 900, perCell: 0.5, rMin: 1.5, rMax: 30, view: 7000 }],
  },
  // Saturn's rings: dense boulders in a thin sheet. Slow, tight flying.
  ring: {
    cap: 12,
    octaves: [
      { cell: 2.5, perCell: 1.5, rMin: 0.01, rMax: 0.25, view: 45 },
      { cell: 30, perCell: 0.8, rMin: 0.3, rMax: 1.6, view: 400 },
    ],
  },
};

function buildFields() {
  const fields = [];
  const IDENT = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; // basis rows: x, y, z axes in system frame
  const cluster = (id, name, sys, center, radius) =>
    fields.push({ id, name, sys, shape: "sphere", profile: "cluster", center, radius, basis: IDENT, seed: Math.floor(hash01(id) * 2 ** 31) });
  const sunPlanet = (n) => BODY_BY_ID[n];

  // Debris clouds trail the big asteroids along their orbits (offset, so the body itself
  // stays reachable without crossing the field), plus scattered belt clusters.
  const trailing = (id, km) => {
    const p = sunPlanet(id).local;
    const t = unit([-p[2], 0, p[0]]); // opposite to the prograde direction
    return [p[0] + t[0] * km, p[1], p[2] + t[2] * km];
  };
  cluster("ceres-field", "Ceres debris field", "sun", trailing("ceres", 40_000), 14_000);
  cluster("vesta-field", "Vesta debris field", "sun", trailing("vesta", 30_000), 10_000);
  cluster("pallas-field", "Pallas debris field", "sun", trailing("pallas", 30_000), 9_000);
  for (let i = 0; i < 100; i++) {
    const h = (k) => hash01(`belt/${i}/${k}`);
    const r = (2.15 + h("r") * 1.1) * KM_PER_AU;
    const L = h("L") * 2 * Math.PI;
    const z = (h("z") - 0.5) * 0.12 * r;
    cluster(`belt-${i}`, `Belt cluster ${String(i + 1).padStart(2, "0")}`, "sun", eclToWorld([r * Math.cos(L), r * Math.sin(L), z]), 4000 + h("R") * 8000);
  }
  // Jupiter trojans, ±60° from Jupiter along its orbit.
  const jup = sunPlanet("jupiter").local;
  const jupL = Math.atan2(-jup[2], jup[0]);
  const jupR = Math.hypot(jup[0], jup[2]);
  for (const [tag, off] of [["L4", 60], ["L5", -60]]) {
    const L = jupL + off * DEG;
    cluster(`trojans-${tag}`, `Jupiter trojans (${tag})`, "sun", eclToWorld([jupR * Math.cos(L), jupR * Math.sin(L), 0]), 15_000);
  }
  // Trojan swarms at a body's L4 (60° ahead along its orbit) and L5 (60° behind), placed by rotating the body's
  // offset from what it orbits about the orbit normal. Positive rotation about ecliptic north is prograde here.
  const rotAbout = (v, n, a) => {
    const c = Math.cos(a), s = Math.sin(a), k = n[0] * v[0] + n[1] * v[1] + n[2] * v[2];
    const x = cross(n, v);
    return [0, 1, 2].map((i) => v[i] * c + x[i] * s + n[i] * k * (1 - c));
  };
  const lagrange = (id, name, bodyId, around, normal, radius) => {
    const b = sunPlanet(bodyId).local;
    const o = around ? sunPlanet(around).local : [0, 0, 0];
    const rel = [b[0] - o[0], b[1] - o[1], b[2] - o[2]];
    for (const [tag, deg] of [["L4", 60], ["L5", -60]]) {
      const p = rotAbout(rel, normal, deg * DEG);
      cluster(`${id}-${tag}`, `${name} (${tag})`, "sun", [o[0] + p[0], o[1] + p[1], o[2] + p[2]], radius);
    }
  };
  // Earth–Moon L4/L5: the Kordylewski clouds (real, faint dust clouds), ~384,000 km from both Earth and the Moon.
  lagrange("kordylewski", "Kordylewski cloud", "moon", "earth", ECLIPTIC_NORTH, 12_000);
  // Real trojan populations: Earth (2010 TK7, 2020 XL5), Mars (5261 Eureka and kin), Neptune (~30 known).
  lagrange("earth-trojans", "Earth trojans", "earth", null, ECLIPTIC_NORTH, 15_000);
  lagrange("mars-trojans", "Mars trojans", "mars", null, ECLIPTIC_NORTH, 12_000);
  lagrange("neptune-trojans", "Neptune trojans", "neptune", null, ECLIPTIC_NORTH, 18_000);
  // Near-Earth swarms (gameplay clusters standing in for the near-Earth asteroids, 0.9–1.4 AU).
  for (let i = 0; i < 8; i++) {
    const h = (k) => hash01(`nea/${i}/${k}`);
    const r = (0.9 + h("r") * 0.5) * KM_PER_AU;
    const L = h("L") * 2 * Math.PI;
    cluster(`nea-${i}`, `Near-Earth swarm ${i + 1}`, "sun", eclToWorld([r * Math.cos(L), r * Math.sin(L), (h("z") - 0.5) * 0.06 * r]), 5000 + h("R") * 6000);
  }
  // Hilda group: asteroids in 3:2 resonance with Jupiter at ~3.97 AU, bunched 60° ahead, 60° behind and opposite Jupiter.
  for (const [tag, off] of [["ahead", 60], ["behind", -60], ["opposite", 180]]) {
    const L = jupL + off * DEG;
    const r = 3.97 * KM_PER_AU;
    cluster(`hildas-${tag}`, `Hilda group (${tag} of Jupiter)`, "sun", eclToWorld([r * Math.cos(L), r * Math.sin(L), 0]), 14_000);
  }
  // Kuiper belt: around Pluto and Charon, plus scattered clusters.
  cluster("pluto-field", "Pluto debris field", "sun", trailing("pluto", 40_000), 12_000);
  for (let i = 0; i < 20; i++) {
    const h = (k) => hash01(`kuiper/${i}/${k}`);
    const r = (32 + h("r") * 16) * KM_PER_AU;
    const L = h("L") * 2 * Math.PI;
    cluster(`kuiper-${i}`, `Kuiper cluster ${i + 1}`, "sun", eclToWorld([r * Math.cos(L), r * Math.sin(L), (h("z") - 0.5) * 0.2 * r]), 8000 + h("R") * 12_000);
  }
  // Exo debris belts: Epsilon Eridani (~3 AU) and Tau Ceti (~10 AU), in each system's plane.
  for (const [starId, au, n] of [["epsilon-eridani", 3, 10], ["tau-ceti", 10, 8]]) {
    const st = BODY_BY_ID[starId];
    for (let i = 0; i < n; i++) {
      const h = (k) => hash01(`${starId}/${i}/${k}`);
      cluster(`${starId}-belt-${i}`, `${st.name} belt cluster ${i + 1}`, starId, onCircle(st.pole, au * KM_PER_AU * (0.9 + 0.2 * h("r")), h("L") * 2 * Math.PI), 5000 + h("R") * 7000);
    }
  }
  // Saturn's rings: field frame y axis = Saturn's pole.
  const sat = sunPlanet("saturn");
  const y = sat.pole;
  const x = planeBasis(y)[0];
  const z = cross(x, y); // right-handed: x × y = z
  fields.push({
    id: "saturn-rings", name: "Saturn's rings", sys: "sun", shape: "ring", profile: "ring",
    center: sat.local, inner: RINGS.Saturn.inner, outer: RINGS.Saturn.outer, halfThickness: 0.8,
    // Real gaps (km from Saturn's centre): the Cassini division and the Encke gap.
    gaps: [[117_580, 122_170], [133_400, 133_750]],
    basis: [x, y, z], seed: Math.floor(hash01("saturn-rings") * 2 ** 31),
  });
  // Ambient belts around the Sun (ecliptic plane; the frame's y axis is ecliptic north).
  const IDENT_B = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const [id, name, inner, outer, half] of [
    ["main-belt", "Main asteroid belt", 2.1, 3.3, 0.12],
    ["kuiper-belt", "Kuiper belt", 30, 50, 4],
  ]) {
    fields.push({
      id, name, sys: "sun", shape: "belt", profile: "belt", center: [0, 0, 0],
      inner: inner * KM_PER_AU, outer: outer * KM_PER_AU, halfThickness: half * KM_PER_AU,
      basis: IDENT_B, seed: Math.floor(hash01(id) * 2 ** 31),
    });
  }
  return fields;
}

export const FIELDS = buildFields();
export const FIELD_BY_ID = Object.fromEntries(FIELDS.map((f) => [f.id, f]));
