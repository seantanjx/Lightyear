// Module worker: asteroid queries off the main thread. A query walks ~10k grid cells (several
// ms), and at field speed one is due every ~0.7 s; on the main thread that is a dropped frame.
import { FIELD_BY_ID } from "../data.js";
import { rocksNear } from "../asteroids.js";

self.onmessage = ({ data: { id, fieldId, oi, q, radius, max } }) => {
  const rocks = rocksNear(FIELD_BY_ID[fieldId], oi, q, radius);
  if (rocks.length > max) {
    // Over budget: keep the nearest.
    const d2 = (r) => (r.x - q[0]) ** 2 + (r.y - q[1]) ** 2 + (r.z - q[2]) ** 2;
    rocks.sort((a, b) => d2(a) - d2(b));
    rocks.length = max;
  }
  const out = new Float64Array(rocks.length * 5);
  rocks.forEach((r, i) => out.set([r.x, r.y, r.z, r.r, r.seed], i * 5));
  self.postMessage({ id, rocks: out }, [out.buffer]);
};
