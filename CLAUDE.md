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

- Run: `uv run server.py [--host 0.0.0.0] [--port 8000] [--save-file data/save.json]`
- Test: `npm test` (flight model, `node --test`) and `uv run pytest` (server)
- No build step, no npm dependencies: `public/` is served as-is (ES modules).

## Layout

- `server.py`: static files + `GET/PUT/POST/DELETE /api/state` -> `data/save.json` (gitignored). Stdlib only.
- Pure, no DOM, tested under node: `public/js/data.js` (the universe: real bodies, km, per-system local coords,
  asteroid fields), `sim.js` (flight model, hover/landing, laser, save format), `asteroids.js` (deterministic
  rocks, swept collision), `terrain.js` (height/albedo of landable bodies), `vec.js` (float64 vector/quaternion maths).
- `terrain.js` is the single source of truth for ground: the sim collides with it and the renderer's tile workers
  build meshes from it. Never add a separate GLSL height function. It must stay continuous (a test checks it).
  Landable bodies don't spin (fixed `bodyFrame`), so the ground under a landed ship stays put.
- Browser: `render/` (Three.js scene, floating origin, log depth), `main.js` (loop), `hud.js`, `input.js`,
  `audio.js`, `save.js` (persistence), `format.js` (units).
- `public/vendor/three/`: Three.js r170 + the addons it needs, vendored (no CDN at runtime). An importmap in
  `index.html` maps `three` and `three/addons/`.
- Never store or render absolute coordinates: bodies and the ship are `sys` + local offset (float64 at 1800 ly
  has ~4 km resolution). Use `relTo` / `relFrom` from `sim.js`.
- Custom ShaderMaterials must include the `logdepthbuf_*` chunks (the renderer uses a logarithmic depth buffer).
- Saves carry `schema_version` (`sim.js` `SCHEMA_VERSION`). Bump it and migrate in `fromSave` when the
  shape changes; never silently drop a player's progress (`tests/fixtures/` holds real old saves).
