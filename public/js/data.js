// The universe: real bodies at real distances, flattened onto a 2D plane.
//
// Solar System planets sit at their mean heliocentric longitude for GAME_EPOCH (circular
// orbits, static for now). Other stars are placed at their true distance in the direction
// of their right ascension (declination is dropped to flatten the sky onto a plane), so
// distances are real and directions are roughly right. Exoplanets sit on their real
// semi-major axis around the host star, at a fixed pseudo-random angle.
//
// Units: km. Radii are approximate where only a mass or radius estimate exists.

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

// Deterministic angle for an exoplanet's position on its orbit.
function hashAngle(name) {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) / 2 ** 32) * 2 * Math.PI;
}

const SOLAR_PLANETS = [
  // name, type, a (AU), mean longitude at J2000 (deg), rate (deg/day), radius (km), colour
  ["Mercury", "planet", 0.387, 252.25, 4.09233, 2440, "#a8a29e"],
  ["Venus", "planet", 0.723, 181.98, 1.60213, 6052, "#e7c58a"],
  ["Earth", "planet", 1.0, 100.46, 0.985609, 6371, "#4f8fe0"],
  ["Mars", "planet", 1.524, 355.43, 0.524033, 3390, "#d0603a"],
  ["Jupiter", "gas giant", 5.203, 34.4, 0.083085, 69_911, "#d9b38c"],
  ["Saturn", "gas giant", 9.537, 49.94, 0.03346, 58_232, "#e3cf9a"],
  ["Uranus", "ice giant", 19.19, 313.23, 0.011732, 25_362, "#9fdcde"],
  ["Neptune", "ice giant", 30.07, 304.88, 0.005981, 24_622, "#4a6fe3"],
  ["Pluto", "dwarf planet", 39.48, 238.93, 0.003968, 1188, "#c9b6a0"],
];

// name, distance (ly), right ascension (hours), radius (solar radii), colour, planets
// planets: [name, a (AU), radius (Earth radii), type, colour]
const STARS = [
  ["Proxima Centauri", 4.24, 14.495, 0.154, "#ff8a5c", [
    ["Proxima d", 0.029, 0.8, "rocky planet", "#b9a58f"],
    ["Proxima b", 0.0485, 1.07, "rocky planet", "#c98d6b"],
  ]],
  ["Alpha Centauri", 4.37, 14.66, 1.22, "#fff1c9", []],
  ["Barnard's Star", 5.96, 17.963, 0.187, "#ff7a50", [
    ["Barnard b", 0.0188, 0.8, "rocky planet", "#a58e7a"],
  ]],
  ["Sirius", 8.6, 6.752, 1.71, "#cfe0ff", []],
  ["Epsilon Eridani", 10.5, 3.549, 0.735, "#ffd29a", [
    ["Epsilon Eridani b", 3.48, 11.2, "gas giant", "#c7a27a"],
  ]],
  ["Ross 128", 11.0, 11.795, 0.197, "#ff7f55", [
    ["Ross 128 b", 0.0496, 1.1, "rocky planet", "#b48a6c"],
  ]],
  ["Tau Ceti", 11.9, 1.734, 0.793, "#ffe6b0", [
    ["Tau Ceti e", 0.538, 1.8, "super-Earth", "#c4a37f"],
    ["Tau Ceti f", 1.334, 1.8, "super-Earth", "#8fa3b8"],
  ]],
  ["Wolf 1061", 14.0, 16.506, 0.307, "#ff8a5a", [
    ["Wolf 1061 c", 0.089, 1.6, "super-Earth", "#a9947c"],
  ]],
  ["Gliese 581", 20.5, 15.322, 0.299, "#ff8556", [
    ["Gliese 581 e", 0.0285, 1.1, "rocky planet", "#b3876a"],
    ["Gliese 581 c", 0.0729, 1.6, "super-Earth", "#a07c66"],
  ]],
  ["TRAPPIST-1", 40.7, 23.108, 0.119, "#ff6a45", [
    ["TRAPPIST-1 b", 0.01154, 1.12, "rocky planet", "#b06b52"],
    ["TRAPPIST-1 c", 0.0158, 1.1, "rocky planet", "#b98a6e"],
    ["TRAPPIST-1 d", 0.02227, 0.79, "rocky planet", "#9aa6a0"],
    ["TRAPPIST-1 e", 0.02925, 0.92, "rocky planet", "#6f9ab5"],
    ["TRAPPIST-1 f", 0.03849, 1.05, "rocky planet", "#7fa7c4"],
    ["TRAPPIST-1 g", 0.04683, 1.13, "rocky planet", "#8fb0c9"],
    ["TRAPPIST-1 h", 0.06189, 0.76, "rocky planet", "#b7c3cc"],
  ]],
  ["55 Cancri", 41.0, 8.884, 0.943, "#ffdca0", [
    ["55 Cancri e", 0.0154, 1.88, "lava world", "#e0643a"],
    ["55 Cancri b", 0.115, 9.0, "gas giant", "#cfae86"],
    ["55 Cancri c", 0.24, 7.0, "gas giant", "#bfa588"],
    ["55 Cancri f", 0.77, 6.5, "gas giant", "#a9b59a"],
    ["55 Cancri d", 5.76, 13.0, "gas giant", "#c8b79c"],
  ]],
  ["LHS 1140", 48.8, 0.75, 0.21, "#ff7c52", [
    ["LHS 1140 b", 0.0936, 1.73, "super-Earth", "#86a7bf"],
  ]],
  ["51 Pegasi", 50.6, 22.958, 1.15, "#fff0c4", [
    ["51 Pegasi b", 0.0527, 21.0, "hot Jupiter", "#e39a5c"],
  ]],
  ["TOI-700", 101.4, 6.476, 0.42, "#ff9a66", [
    ["TOI-700 d", 0.163, 1.07, "rocky planet", "#7f9fae"],
  ]],
  ["HD 209458", 159, 22.063, 1.2, "#fff2cf", [
    ["HD 209458 b", 0.047, 15.2, "hot Jupiter", "#e08a54"],
  ]],
  ["Kepler-186", 579, 19.909, 0.52, "#ffa070", [
    ["Kepler-186 f", 0.432, 1.17, "rocky planet", "#8a9fb0"],
  ]],
  ["Kepler-22", 635, 19.281, 0.98, "#ffe2a8", [
    ["Kepler-22 b", 0.849, 2.1, "super-Earth", "#6fa0c2"],
  ]],
  ["Kepler-452", 1800, 19.738, 1.11, "#ffe8b4", [
    ["Kepler-452 b", 1.046, 1.6, "super-Earth", "#86aab8"],
  ]],
];

function buildBodies() {
  const bodies = [];
  const add = (b) => {
    b.id = b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    bodies.push(b);
    return b;
  };

  const sun = add({ name: "Sun", type: "star", system: "Solar System", x: 0, y: 0, radius: R_SUN, color: "#ffd76a", parent: null, orbit: 0 });
  for (const [name, type, a, L0, rate, radius, color] of SOLAR_PLANETS) {
    const L = (L0 + rate * DAYS) * DEG;
    const r = a * KM_PER_AU;
    add({ name, type, system: "Solar System", x: r * Math.cos(L), y: r * Math.sin(L), radius, color, parent: sun.id, orbit: r });
  }
  const earth = bodies.find((b) => b.name === "Earth");
  const moonAngle = hashAngle("Moon");
  add({
    name: "Moon", type: "moon", system: "Solar System",
    x: earth.x + 384_400 * Math.cos(moonAngle), y: earth.y + 384_400 * Math.sin(moonAngle),
    radius: 1737, color: "#c8c8c8", parent: earth.id, orbit: 384_400,
  });

  for (const [name, ly, raHours, rSun, color, planets] of STARS) {
    const ra = (raHours / 24) * 2 * Math.PI;
    const d = ly * KM_PER_LY;
    const star = add({ name, type: "star", system: name, x: d * Math.cos(ra), y: d * Math.sin(ra), radius: rSun * R_SUN, color, parent: null, orbit: 0, ly });
    for (const [pname, a, rEarth, type, pcolor] of planets) {
      const ang = hashAngle(pname);
      const r = a * KM_PER_AU;
      add({ name: pname, type, system: name, x: star.x + r * Math.cos(ang), y: star.y + r * Math.sin(ang), radius: rEarth * R_EARTH, color: pcolor, parent: star.id, orbit: r });
    }
  }
  return bodies;
}

export const BODIES = buildBodies();
export const BODY_BY_ID = Object.fromEntries(BODIES.map((b) => [b.id, b]));
