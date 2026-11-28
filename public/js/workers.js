// Starting the game's web workers. In the single-file build (build.py) each worker is embedded
// as a self-contained source string in globalThis.__LY_WORKERS (no imports left) and started
// as a CLASSIC worker from a blob: URL: Chromium refuses module workers from blob: URLs on a
// file:// page. Unbundled (public/ served for debugging) it is the module file itself.
export function newWorker(name) {
  const src = globalThis.__LY_WORKERS?.[name];
  if (src) return new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
  return new Worker(new URL(`./render/${name}`, import.meta.url), { type: "module" });
}
