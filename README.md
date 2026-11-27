# Lightyear

Browser-based space exploration game: fly a ship between real planets and exoplanets.

```bash
uv run server.py                  # http://127.0.0.1:8000
uv run server.py --host 0.0.0.0   # reachable from the LAN
```

No build step: the game is plain ES modules in `public/`, served by a stdlib Python server.

## Controls

| Key | Action |
|-----|--------|
| ↑ / ↓ | thrust (speed multiplies ×2.5 per second) / brake |
| ← / → | turn |
| F | turn to face the current target (hold) |
| Tab / Shift+Tab | next / previous target, nearest first; or click a row in the nav panel |
| + / − / wheel, 0 | zoom, back to auto zoom |
| N | hide the nav panel |

## How it works

- **Real distances.** Solar System planets sit at their mean longitude for 2026-11-27 (circular, static orbits).
  Other stars are at their true distance in the direction of their right ascension (declination dropped to
  flatten the sky); exoplanets on their real semi-major axes. Data: `public/js/data.js`.
- **Well-limited drive.** Speed is capped at `3 km/s + (distance to the nearest surface) / 1.5 s`, so you
  accelerate freely in deep space (10¹⁰ c on the way to Kepler-452) and slow automatically on approach.
  Typical trips from Earth: Moon ~20 s, Mars ~40 s, Proxima b ~90 s, Kepler-452 b (1800 ly) ~110 s.
- **Camera** zoom follows speed, so the world always scrolls at about the same rate.
- **Navigation lines**: the target (bright, flowing), every star, and every body in the current system.
- **Persistence**: `data/save.json` on the server (atomic writes), so it survives clearing browser data and
  reboots. The browser autosaves every 5 s and on tab hide/close (`sendBeacon`); localStorage is only a
  fallback cache while the server is unreachable. The save carries `schema_version`.

## Tests

```bash
npm test          # flight model + save format (node --test)
uv run pytest     # server persistence
```
