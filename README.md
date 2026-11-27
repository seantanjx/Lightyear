# Lightyear

Browser-based 3D space exploration game: fly a spacecraft between real planets and exoplanets, at real scale.

```bash
uv run server.py                  # http://127.0.0.1:8000
uv run server.py --host 0.0.0.0   # reachable from the LAN
```

No build step and no npm dependencies: plain ES modules in `public/`, with Three.js r170 vendored in
`public/vendor/three/` (MIT, see its LICENSE), served by a stdlib Python server.

## Controls

| Input | Action |
|-------|--------|
| Click | capture the mouse and fly; Esc releases and pauses |
| Mouse | pitch / yaw (virtual stick: the further you move, the harder it turns; it re-centres when idle) |
| W / S | thrust (speed multiplies ×3.5 per second) / brake |
| Shift + W | boost (×25 per second) |
| X | all-stop |
| A / D, ← / → | yaw |
| ↑ / ↓ | pitch |
| Q / E | roll |
| Left mouse / Space (hold) | fire the mining laser (heats up; breaks rocks up to 5 km radius, bigger ones are too massive) |
| F (hold) | auto-align on the target (steers around planets in the way) |
| Tab / Shift+Tab | next / previous target, nearest first; or click a row in the nav panel |
| C | third-person / first-person (cockpit) camera |
| Right mouse (hold) | free look |
| N / O / H | nav panel / orbit lines / hide HUD |
| M | mute |
| \` | FPS and renderer stats |

A gamepad works too (left stick, right stick roll, triggers thrust/brake, A boost, RB fire, D-pad left/right target).

## How it works

- **Real positions, in 3D.** Solar System planets sit at their mean longitude for 2026-11-27 (circular,
  static orbits); moons orbit in their planet's equatorial plane (IAU spin poles). Stars are at their real
  distance, right ascension and declination; exoplanets on their real semi-major axes (transiting systems
  edge-on to the Sun, as observed). Data: `public/js/data.js`.
- **Precision.** A float64 at 1800 ly has a resolution of ~4 km, so nothing is stored in absolute coordinates:
  bodies and the ship are a star-system id plus a local offset, and the ship rebases to the nearest star.
  Rendering uses a floating origin (the ship is always at 0,0,0) and a logarithmic depth buffer.
- **Well-limited drive.** Speed is capped at `5 km/s + (distance to the nearest surface) / 1 s`, so you
  accelerate freely in deep space (10¹⁰ c on the way to Kepler-452) and slow automatically on approach.
  Typical boosted trips from Earth with auto-align: Moon ~9 s, Mars ~24 s, Saturn ~40 s, Proxima b ~48 s,
  Kepler-452 b (1800 ly) ~66 s.
- **Asteroid fields.** Real belts are almost empty, so the game places dense debris clusters inside them
  (main belt, around Ceres/Vesta/Pallas, Jupiter's trojans, the Kuiper belt, Epsilon Eridani and Tau Ceti)
  and treats Saturn's rings as one. A field's boundary slows the drive like a surface, and inside it the
  drive is held to 120 km/s (12 km/s in the rings) so rocks stay dodgeable. Hitting one costs 70% of your
  speed and knocks the ship off line. Rocks are generated deterministically per grid cell
  (`public/js/asteroids.js`), so the simulation and the renderer agree without storing anything.
- **Navigation markers** for the 10 nearest bodies plus the current target only.
- **Persistence**: `data/save.json` on the server (atomic writes), so it survives clearing browser data and
  reboots. The browser autosaves every 5 s and on tab hide/close (`sendBeacon`); localStorage is only a
  fallback cache while the server is unreachable. The save carries `schema_version` (now 2; v1 saves
  migrate, keeping visited bodies, stats and target).

## Tests

```bash
npm test          # flight model, asteroid fields, save format (node --test)
uv run pytest     # server persistence
```
