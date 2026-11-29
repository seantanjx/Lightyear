# Lightyear

Fly a spaceship between real planets and exoplanets, at real scale, in your browser. Start beside Earth, land on
the Moon, blast your way through asteroid swarms, and cross 1,800 light-years to Kepler-452 b, "Earth's cousin".

**[▶ Try it out](https://seantanjx.github.io/Lightyear/)** · works on desktop and phone · no install, no account

![Leaving Earth: the ship in chase view over a real-scale Earth](docs/img/earth.jpg)

## What's in it

- **The real neighbourhood.** The Sun, its planets, major moons and asteroids at their real distances and sizes,
  plus 18 nearby star systems (Proxima Centauri, TRAPPIST-1, Tau Ceti, Kepler-452...) placed by their real
  distance and position in the sky. New to AU and light-years? The
  [universe and physics guide](docs/universe-and-physics.md) explains every unit and maps where everything sits
  relative to Earth.
- **A drive that crosses light-years in a minute.** Speed builds the further you are from anything and bleeds
  off automatically on approach, so a trip to the Moon takes seconds and Kepler-452 b about a minute.
- **Landing.** Airless worlds (the Moon, Mercury, Ceres, Europa, Pluto...) have real surface gravity and terrain
  you can set down on. Under 4 m/s vertical, 6 m/s sideways and a slope under 25°, or you bounce.
- **Asteroids and plasma cannons.** Debris swarms at the Earth–Moon Lagrange points (the Kordylewski clouds),
  Earth, Mars, Jupiter and Neptune trojans, the main and Kuiper belts and Saturn's rings. Plasma bolts are real
  projectiles; hold fire to charge a heavy shot that cracks rocks up to 15 km across.
- **Real physics where it counts.** Float64 maths with per-star-system frames (precise to metres anywhere in a
  1,800 ly universe), real surface gravity, swept collision at 100+ km/s, and an honest list of where the game
  bends reality for fun. See the [guide](docs/universe-and-physics.md).
- **Phone-ready.** Touch controls with an on-screen joystick and throttle bar, or tilt steering, graphics that adapt to the device.

<table>
  <tr>
    <td width="50%"><a href="docs/img/heavy-shot.jpg"><img src="docs/img/heavy-shot.jpg" alt="A charged heavy plasma shot detonating in the Ceres debris field"></a><br><sub>A charged heavy shot detonating in the Ceres debris field</sub></td>
    <td width="50%"><a href="docs/img/rings.jpg"><img src="docs/img/rings.jpg" alt="Inside Saturn's rings, 128,000 km from the planet's centre"></a><br><sub>Inside Saturn's rings, 128,000 km from the planet's centre</sub></td>
  </tr>
  <tr>
    <td width="50%"><a href="docs/img/landing.jpg"><img src="docs/img/landing.jpg" alt="Hover mode 3 km above the Moon's craters, with the landing HUD"></a><br><sub>Hover mode over the Moon's craters, real lunar gravity (1.62 m/s²)</sub></td>
    <td width="50%"><a href="docs/img/phone-landing.jpg"><img src="docs/img/phone-landing.jpg" alt="The same landing on an iPhone, with the joystick, throttle and fire controls"></a><br><sub>On a phone: joystick, throttle bar and plasma cannon</sub></td>
  </tr>
</table>

## Play

- **Online:** <https://seantanjx.github.io/Lightyear/>
- **Offline:** download [`lightyear.html`](lightyear.html) and open it. That one file (about 1.3 MB) is the whole
  game, Three.js included; it needs no server and no internet.

Your progress is saved in the browser. Clearing site data deletes it, so the pause menu has **Export save** and
**Import save**.

On a phone, hold it in landscape. Tilt steering needs the HTTPS site (browsers only give motion sensors to
secure pages); the stick works everywhere.

## Controls

### Keyboard and mouse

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
| Left mouse / Space | fire a plasma bolt per click or press. Each bolt heats the weapon; rocks up to 5 km radius break after a few hits (the ring around the reticle shows one pip per hit), bigger ones are too massive. Hold to charge a heavy shot and release to fire it: it destroys rocks up to 15 km outright and shatters small rocks near the impact (1.5 s cooldown) |
| F (hold) | auto-align on the target (steers around planets in the way) |
| Tab / Shift+Tab | next / previous target (bodies and asteroid fields), nearest first; or click one in the nav panel |
| C | third-person / first-person (cockpit) camera |
| Right mouse (hold) | free look |
| N / O / H | nav panel / orbit lines / hide HUD |
| M | mute |
| \` | FPS and renderer stats |
| **Hover and landing** | within 8–30 km of an airless body the ship switches to hover mode |
| W / S | forward / back |
| Mouse up / down, ↑ / ↓ | climb / descend |
| Q / E | strafe left / right |
| A / D, ← / → | turn |
| X | hover hold (stop and hold altitude) |
| Shift | fast (×5 speed) |


### Touch (phones and tablets)

| Control | Action |
|---------|--------|
| Left joystick | steer in any direction (in hover mode: up/down climbs and descends, left/right turns) |
| Tilt (optional) | pause menu → Steering → tilt: turn the phone like a wheel to yaw, tip it to pitch |
| Throttle bar (right edge) | push up for thrust, all the way up for boost; pull down to brake; release and it springs to the middle (FWD / FAST / BACK in hover mode) |
| FIRE | tap for a bolt, hold to charge a heavy shot (ring fills), release to fire |
| ALIGN / STOP | toggle auto-align on target / all-stop (HOLD in hover mode) |
| ◀ ▶ above the joystick | roll (strafe in hover mode) |
| Top bar | pause, nav panel, camera, previous / next target |
| Drag on empty space | look around |

A gamepad works too (left stick, right stick roll, triggers thrust/brake, A boost, RB fire (hold to charge), D-pad left/right target).

## How it works

- **Real positions, in 3D.** Solar System planets sit at their mean longitude for 2026-11-27 (circular,
  static orbits); moons orbit in their planet's equatorial plane (IAU spin poles). Stars are at their real
  distance, right ascension and declination; exoplanets on their real semi-major axes (transiting systems
  edge-on to the Sun, as observed). Data: `public/js/data.js`.
- **Precision.** A float64 at 1800 ly has a resolution of 2 km, so nothing is stored in absolute coordinates:
  bodies and the ship are a star-system id plus a local offset, and the ship rebases to the nearest star.
  Rendering uses a floating origin (the ship is always at 0,0,0) and a logarithmic depth buffer.
- **Well-limited drive.** Speed is capped at `5 km/s + (distance to the nearest surface) / 1 s`, so you
  accelerate freely in deep space (10¹⁰ c on the way to Kepler-452) and slow automatically on approach.
  Typical boosted trips from Earth with auto-align: Moon ~9 s, Mars ~34 s, Saturn ~52 s, Proxima b ~48 s,
  Kepler-452 b (1800 ly) ~67 s.
- **Asteroid fields.** Real belts are almost empty, so the game places dense debris clusters inside them
  (the Earth–Moon L4/L5 Kordylewski clouds; Earth, Mars, Jupiter and Neptune trojans; near-Earth swarms; the main belt and around Ceres/Vesta/Pallas; the Hilda group; the Kuiper belt; Epsilon Eridani and Tau Ceti)
  and treats Saturn's rings as one. A field's boundary slows the drive like a surface, and inside it the
  drive is held to 120 km/s (12 km/s in the rings) so rocks stay dodgeable. The nav panel lists the nearest
  asteroid fields at any distance; click one (or Tab to it) to target it. The main and Kuiper belts are sparse and have no drive limit. Hitting one costs 70% of your
  speed and knocks the ship off line. Rocks are generated deterministically per grid cell
  (`public/js/asteroids.js`), so the simulation and the renderer agree without storing anything.
- **Landing.** Airless bodies (the Moon, Mercury, Ceres, Europa, Pluto...) have terrain generated by one
  function in `public/js/terrain.js`, shared by the simulation (collision, touchdown) and the renderer, so
  the ground you see is the ground you hit. Within 8-30 km of the surface (scaled by body size) the ship
  switches to hover mode: a VTOL lander with climb/descend, strafe and hover-hold, and a landing HUD.
  The cruise drive slows to ~0.5 km/s by the time you reach hover range; hover speed and thrust scale with
  altitude, and holding "descend" brings you from 30 km to a soft touchdown in ~40 s (the descent is never
  faster than you can still stop from). Shift turns that assist off.
  A touchdown is safe under 4 m/s vertical and 6 m/s horizontal on a slope of at most 25 degrees; anything
  harder bounces. First landings are saved (schema v3) and show up in the nav list and stats. Worlds with
  real atmospheres come later.
- **Navigation markers** for the 10 nearest bodies plus the current target only.
- **Persistence**: the save lives in the browser's `localStorage` (autosaved every 5 s and when the tab
  hides or closes). Clearing the site's data deletes it, so the pause menu has **Export save** (downloads a
  JSON file) and **Import save...** (replaces your progress with a file; this is also how to bring over an old
  `data/save.json` from the server version). The save carries `schema_version` (now 3; v1 and v2 saves
  migrate, keeping visited bodies, landings, stats and target).

## Develop

```bash
uv run build.py           # bundle public/ into lightyear.html
uv run build.py --check   # exit 1 if lightyear.html is out of date
npm test                  # flight model, weapon, asteroid fields, tilt maths, save format (node --test)
```

The sources are plain ES modules in `public/` with no npm dependencies; serve `public/` with any static server
to run them unbundled. `build.py` (Python stdlib) inlines the modules, stylesheet, web workers and the vendored,
hash-pinned Three.js r170 (`public/vendor/three/`) into the single file. Every push to `master` runs the tests,
checks the build is current and publishes `lightyear.html` to GitHub Pages.
