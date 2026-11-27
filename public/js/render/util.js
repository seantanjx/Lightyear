// Shared helpers: floating-origin placement, colours, procedural canvas textures.
import * as THREE from "three";

export const COMPRESS_FROM = 5e8; // km: beyond this, objects are pulled in (same angular size)

// Result of placing a ship-relative vector in the scene: written into `out`, returns the
// uniform scale to apply to the object so it keeps its angular size, and the true distance.
// Compression is monotone (5e8..1e9 km) so depth order between distant bodies survives.
export const placed = { dist: 0, scale: 1 };
export function place(out, rx, ry, rz, camOff) {
  const x = rx - camOff.x, y = ry - camOff.y, z = rz - camOff.z;
  const d = Math.hypot(x, y, z);
  let k = 1;
  if (d > COMPRESS_FROM) k = (COMPRESS_FROM * (2 - COMPRESS_FROM / d)) / d;
  out.set(x * k, y * k, z * k);
  placed.dist = d;
  placed.scale = k;
  return placed;
}

// Blackbody-ish colour (sRGB 0..1) from temperature in K (Tanner Helland's fit).
export function tempToRGB(K) {
  const t = Math.min(40000, Math.max(1000, K)) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = (v) => Math.min(1, Math.max(0, v / 255));
  return [c(r), c(g), c(b)];
}
export function tempColor(K, target = new THREE.Color()) {
  const [r, g, b] = tempToRGB(K);
  return target.setRGB(r, g, b, THREE.SRGBColorSpace);
}

export const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// Deterministic PRNG (mulberry32) for procedural geometry and textures.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 3D value noise for CPU-side procedural geometry/textures, in [0,1].
export function makeNoise3(seed) {
  const r = rng(seed);
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = r(); }
  for (let i = 255; i > 0; i--) { const j = (r() * (i + 1)) | 0; [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const h = (x, y, z) => vals[perm[perm[perm[x & 255] + (y & 255)] + (z & 255)]];
  const s = (t) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const u = s(x - xi), v = s(y - yi), w = s(z - zi);
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(h(xi, yi, zi), h(xi + 1, yi, zi), u), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
      l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v),
      w,
    );
  };
}
export function fbm3(noise, x, y, z, oct = 4) {
  let a = 0.5, f = 1, s = 0;
  for (let i = 0; i < oct; i++) { s += a * noise(x * f, y * f, z * f); f *= 2.03; a *= 0.5; }
  return s;
}

export function canvasTexture(w, h, draw, { srgb = true, repeat = null } = {}) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  t.needsUpdate = true;
  return t;
}

// Height field (Float32Array w*h, 0..1) -> tangent-space normal map canvas texture.
export function normalFromHeight(h, w, hgt, strength = 2, tile = true) {
  const c = document.createElement("canvas");
  c.width = w; c.height = hgt;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(w, hgt);
  const at = (x, y) => {
    if (tile) { x = (x + w) % w; y = (y + hgt) % hgt; } else { x = clamp(x, 0, w - 1); y = clamp(y, 0, hgt - 1); }
    return h[y * w + x];
  };
  for (let y = 0; y < hgt; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * w + x) * 4;
      img.data[i] = (-dx / l * 0.5 + 0.5) * 255;
      img.data[i + 1] = (dy / l * 0.5 + 0.5) * 255; // flipY canvas: +y is down in image, up in uv
      img.data[i + 2] = (1 / l * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
