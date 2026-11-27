// Cube-sphere addressing shared by the terrain view (main thread) and terrain worker.
// A tile is (face, level, i, j): face 0..5, 2^level tiles per face edge. Cube coordinates a, b
// run -1..1 across a face; the equal-angle mapping tan(a * pi/4) keeps tiles near-square.
// Face axes satisfy u x v = n (outward), so (a, b) increasing is counter-clockwise from outside.

export const FACES = [
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
];

export const TILE_QUADS = 32; // quads per tile edge (33 x 33 vertices)
export const NOISE_PERIOD = 1.024; // km: the fragment detail noise repeats at this period (see shaders/landscape.js)

const QUARTER_PI = Math.PI / 4;

// Unit direction (terrain frame) for cube coordinates (a, b) on `face`. a, b may exceed [-1, 1]
// slightly: the continuation onto the neighbouring face is what border normals need.
export function cubeDir(face, a, b, out) {
  const F = FACES[face];
  const sa = Math.tan(a * QUARTER_PI), sb = Math.tan(b * QUARTER_PI);
  const x = F.n[0] + sa * F.u[0] + sb * F.v[0];
  const y = F.n[1] + sa * F.u[1] + sb * F.v[1];
  const z = F.n[2] + sa * F.u[2] + sb * F.v[2];
  const l = 1 / Math.hypot(x, y, z);
  out[0] = x * l; out[1] = y * l; out[2] = z * l;
  return out;
}

// Edge length (km, at the face centre) of a tile of this level on a body of radius R.
export const tileEdge = (R, level) => (R * Math.PI) / 2 / 2 ** level;
