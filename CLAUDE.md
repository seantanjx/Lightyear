# CLAUDE.md

## What this is

Browser-based space exploration game: fly a ship between real planets and exoplanets

## Obsidian project note

`~/obsidian/Projects/Lightyear/Lightyear.md`: read it before work, add a dated log entry after meaningful work.

## Conventions

- Python: `uv` only (`uv run`, `uv add`). Never `pip install` or `python -m venv`.
- No Co-Authored-By / AI attribution lines in commit messages.
- Secrets never go in git; a gitleaks pre-commit hook is installed (`.githooks/pre-commit`, enabled via `core.hooksPath`).

## Commands

- Build: `uv run build.py` -> `lightyear.html`, the whole game in one file (open it directly, no server).
  `uv run build.py --check` fails if it is stale; rebuild and commit it with any change under `public/`.
- Test: `npm test` (sim, asteroids, terrain, saves, formatting; `node --test`). End-to-end: Playwright on
  `file://<repo>/lightyear.html` (Python Playwright via `uv run --no-project --with playwright`).
- No npm dependencies. Three.js r170 (minified) and its addons are vendored in `public/vendor/three/`, sha256-pinned
  in build.py `VENDOR_SHA256`, and embedded in the build (blob: URLs + an importmap), so the file runs offline.
- Deploy: `.github/workflows/pages.yml` runs the tests and `build.py --check` on every push to master and publishes
  `lightyear.html` as https://seantanjx.github.io/Lightyear/.
- Docs: `docs/universe-and-physics.md` (units, the map, the physics; keep it in step with data.js/sim.js).

## Layout

- No server. Saves live in the browser (localStorage, `save.js`) with export/import to a JSON file.
- `build.py` (stdlib) bundles `public/` into `lightyear.html`: modules become scoped functions, so source must keep
  to declaration exports only (no `export default/let/{}`), no import cycles, no top-level await (the build checks).
  Workers are embedded and started via `public/js/workers.js` `newWorker()` (classic worker from a blob when bundled).
- Pure, no DOM, tested under node: `public/js/data.js` (the universe: real bodies, km, per-system local coords,
  asteroid fields), `sim.js` (flight model, hover/landing, laser, save format), `asteroids.js` (deterministic
  rocks, swept collision), `terrain.js` (height/albedo of landable bodies), `vec.js` (float64 vector/quaternion maths).
- `terrain.js` is the single source of truth for ground: the sim collides with it and the renderer's tile workers
  build meshes from it. Never add a separate GLSL height function. It must stay continuous (a test checks it).
  Landable bodies don't spin (fixed `bodyFrame`), so the ground under a landed ship stays put.
- Browser: `render/` (Three.js scene, floating origin, log depth), `main.js` (loop), `loading.js` (loading screen), `hud.js`, `input.js`, `touch.js`,
  `audio.js`, `save.js` (persistence), `format.js` (units).
- `public/vendor/three/`: Three.js r170 + the addons it needs, vendored (no CDN at runtime). An importmap in
  `index.html` maps `three` and `three/addons/`.
- Never store or render absolute coordinates: bodies and the ship are `sys` + local offset (float64 at 1800 ly
  has 2 km resolution). Use `relTo` / `relFrom` from `sim.js`.
- Custom ShaderMaterials must include the `logdepthbuf_*` chunks (the renderer uses a logarithmic depth buffer).
- Saves carry `schema_version` (`sim.js` `SCHEMA_VERSION`). Bump it and migrate in `fromSave` when the
  shape changes; never silently drop a player's progress (`tests/fixtures/` holds real old saves).
