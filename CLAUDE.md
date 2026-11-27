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
- `public/js/data.js`: the universe (real bodies, km). `sim.js`: flight model + save format, pure, no DOM.
  `render.js`: canvas. `main.js`: input, HUD, loop. `save.js`: persistence. `format.js`: units.
- Saves carry `schema_version` (`sim.js` `SCHEMA_VERSION`). Bump it and migrate in `fromSave` when the
  shape changes; never silently drop a player's progress.
