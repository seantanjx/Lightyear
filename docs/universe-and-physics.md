# Lightyear: the universe and the physics

This document describes what is in the Lightyear code: which real data it uses, which equations it runs, and where it
deliberately departs from reality. Every number below is read from the source, computed from it, measured by running
the game's own simulation headless, or a real-world comparison figure that is linked to its source (see
[Sources](#sources)).

**Conventions.** Symbols in `code font` (`KM_PER_LY`, `step()`) are names in the source. "Measured" means the game's
own `step()` was run headless at 60 Hz and timed (Appendix: [Reproducing the numbers](#reproducing-the-numbers)).

**Reading order.** Section 1 explains the units. Section 2 is the map and the catalogue. Section 3 is the engineering.
Section 4 is the consolidated list of departures from reality. The appendix shows how to rerun the measurements, and
the sources are listed at the end.

Source files referred to: `public/js/data.js` (the universe), `sim.js` (flight, landing, weapon, saves),
`terrain.js`, `asteroids.js`, `vec.js`, `format.js`, and `render/` (Three.js scene).

---

## 1. Units and terms

The game works in **kilometres** and **km/s** everywhere (`data.js` header: "Units: km"). Everything else is a
convenience unit built on those.

| Term | What it is | Value used by the code |
|---|---|---|
| **km, km/s** | Kilometre; kilometres per second. The sim's native units. | |
| **m/s, m/s²** | Metres per second (speed) and per second squared (acceleration). Used for surface gravity and touchdown speeds. | Gravity table is in m/s² (`terrain.js` `GRAVITY`); sim converts to km/s² by dividing by 1000. |
| **g** | Earth's standard gravity, 9.80665 m/s². The HUD shows gravity as "1.62 m/s² (0.17 g)" (`format.js` `gravity`). | `format.js` divides by 9.80665; exoplanet gravity scales from 9.81 (`terrain.js`). |
| **AU** (astronomical unit) | The mean Earth–Sun distance. It is the natural ruler for planetary systems. Light takes about 8.3 minutes to cross it. | `KM_PER_AU = 149,597,870.7` km (the IAU's exact definition). |
| **Light-second / -minute / -hour** | The distance light travels in that time. One light-second is 299,792.458 km. | `C_KM_S = 299,792.458` km/s (the exact SI value of *c*). |
| **ly** (light-year) | The distance light travels in one Julian year (365.25 days). A *distance*, not a time. | `KM_PER_LY = 9,460,730,472,580.8` km. It equals `C_KM_S × 365.25 × 86,400` exactly. |
| **ly vs AU** | 1 ly = 63,241.08 AU (`KM_PER_LY / KM_PER_AU`). The Sun–Earth gap is a very small step on the interstellar scale. | |
| **pc** (parsec) | Professional astronomers' unit, 3.2616 ly = 206,265 AU. The game does not use it; star distances are given in ly. | not in code |
| **c** | The speed of light. The HUD shows speed as a multiple of *c* once you pass 0.1 *c* (`format.js` `speedParts`), and in scientific notation above 10⁶ *c*. | |
| **Solar radius (R☉), Earth radius (R⊕), Jupiter radius** | Size yardsticks. A star or planet's radius expressed as a multiple of the Sun's, Earth's or Jupiter's. | `R_SUN = 696,340` km, `R_EARTH = 6,371` km, `R_JUPITER = 69,911` km. |
| **Solar luminosity (L☉)** | Power output of a star relative to the Sun. A star with 25.4 L☉ (Sirius) is 25 times as bright intrinsically. | The code stores L in L☉ and uses it only for lighting and brightness. |
| **Kelvin (K)** | Absolute temperature. The Sun's surface (photosphere) is about 5,772 K. Cooler stars are redder, hotter ones bluer. | Star `temperature` field; used to pick star colour (section 3.8). |
| **RA / Dec** | Right ascension and declination: longitude and latitude on the sky, fixed to Earth's equator and its poles' projection (the *equatorial* frame). RA is in hours (24 h = 360°); Dec in degrees, −90° to +90°. | Stars are stored as `[distance ly, RA hours, Dec degrees]`. |
| **Ecliptic** | The plane of Earth's orbit around the Sun. Most planets orbit close to it. Its northward normal is the "up" axis of the game world. | World Y axis = ecliptic north (`data.js` header). |
| **Obliquity** | The tilt between Earth's equator and the ecliptic: 23.44°. Needed to convert RA/Dec into the game's ecliptic-aligned frame. | `OBLIQUITY = 23.4393°` (the J2000 value is 23.4392911°). |
| **J2000** | The standard reference epoch: 2000-01-01 12:00. Orbital elements and star coordinates are quoted "at J2000". | `J2000 = Date.UTC(2000,0,1,12)`. |
| **Mean longitude** | An angle that advances at a constant rate around the orbit. It tells you roughly where a planet is along its orbit, without solving Kepler's equation. | Planet positions are computed from it (section 3.1). |
| **Semi-major axis (a)** | Half the long axis of an orbit; for a near-circle, just the orbit radius. | Stored in AU (planets, exoplanets) or km (moons). |
| **Lagrange points L4/L5** | Two stable spots in a two-body system, 60° ahead of and behind the smaller body on its orbit, forming an equilateral triangle with the two bodies. Junk accumulates there ("trojans"). | Used for asteroid-field placement (section 2.4). |
| **Trojan, Hilda, Kuiper belt** | Trojans share a planet's orbit at L4/L5. Hildas sit in a 3:2 orbital resonance with Jupiter at about 4 AU. The Kuiper belt is the icy-body belt from 30 to 50 AU. | |

### A feel for the scales

If the Sun–Earth distance (1 AU) were **1 cm**, then:

- The Earth–Moon distance would be 0.026 mm: about the width of a hair.
- Neptune would be 30 cm away.
- **1 light-year would be 632.4 m** (63,241 cm).
- **Proxima Centauri (4.24 ly) would be 2.68 km away.**
- TRAPPIST-1 (40.7 ly) would be 25.7 km away.
- Kepler-452 (1,800 ly) would be 1,138 km away.

(Computed from `KM_PER_LY / KM_PER_AU`.)

### Distance ladder (log scale)

Each arrow is the multiplication factor between the two distances. It is the same ruler throughout the game, which is
why the speed limit (section 3.3) has to scale with distance.

```mermaid
flowchart LR
  A["Earth to Moon<br/>384,400 km<br/>1.28 light-seconds"] -->|"x 389"| B["Sun to Earth<br/>1 AU = 1.50e8 km<br/>8.3 light-minutes"]
  B -->|"x 30"| C["Sun to Neptune<br/>30.07 AU = 4.50e9 km<br/>4.2 light-hours"]
  C -->|"x 8,900"| D["Proxima Centauri<br/>4.24 ly = 4.01e13 km"]
  D -->|"x 9.6"| E["TRAPPIST-1<br/>40.7 ly = 3.85e14 km"]
  E -->|"x 44"| F["Kepler-452<br/>1,800 ly = 1.70e16 km"]
```

Total span from the Moon to Kepler-452: 4.4×10¹⁰ in distance.

---

## 2. Map of the universe

### 2.0 How the game's coordinates relate to the Sun and Earth

- **The Sun is the origin.** Star positions (`abs`) are stored relative to the Sun, in km (`data.js`). Earth is just
  another body 1 AU from the Sun. Distances to stars are therefore Sun-to-star; the Earth-to-star distance differs by at
  most 1 AU out of ≥ 268,000 AU (4.24 ly), i.e. less than 0.0004 %.
- **World axes** (Three.js, Y up): x = ecliptic X (towards the March equinox), y = ecliptic north, z = −ecliptic Y
  (`data.js` header, `eclToWorld`).
- **Each star owns a local frame.** A body is stored as a star id (`sys`) plus a float64 offset from that star
  (`local`). Only the stars themselves have Sun-relative `abs` coordinates. Why: section 3.2.
- **The map is a snapshot with no motion.** Planets and moons sit where they were at a fixed date and do not orbit
  (section 3.1 and section 4).

### 2.1 Solar System

Orbit radius is the code's circular orbit radius (`a × KM_PER_AU`). "Light-time from Sun" is `a / c`.
"R (R⊕)" is radius divided by 6,371 km. Gravity is shown only for the bodies the game lets you land on (`landable()`).

| Body | Type | Orbit radius (AU) | Orbit radius (km) | Light-time from Sun | Radius (km) | R (R⊕) | Surface gravity (m/s²) |
|---|---|---|---|---|---|---|---|
| Mercury | planet | 0.387 | 57.9 million | 3.2 min | 2,440 | 0.38 | 3.7 (landable) |
| Venus | planet | 0.723 | 108.2 million | 6.0 min | 6,052 | 0.95 | not landable (thick atmosphere) |
| Earth | planet | 1.000 | 149.6 million | 8.3 min | 6,371 | 1.00 | not landable |
| Mars | planet | 1.524 | 228.0 million | 12.7 min | 3,390 | 0.53 | not landable (kind `mars`, atmosphere flagged) |
| Jupiter | gas giant | 5.203 | 778.4 million | 43.3 min | 69,911 | 10.97 | no surface |
| Saturn | gas giant | 9.537 | 1.427 billion | 1.32 h | 58,232 | 9.14 | no surface |
| Uranus | ice giant | 19.19 | 2.871 billion | 2.66 h | 25,362 | 3.98 | no surface |
| Neptune | ice giant | 30.07 | 4.498 billion | 4.17 h | 24,622 | 3.86 | no surface |
| Pluto | dwarf planet | 39.48 | 5.906 billion | 5.47 h | 1,188 | 0.19 | 0.62 (landable) |
| Ceres | dwarf planet (main belt) | 2.767 | 413.9 million | 23.0 min | 470 | 0.07 | 0.28 (landable) |
| Vesta | asteroid (main belt) | 2.362 | 353.4 million | 19.6 min | 263 | 0.04 | 0.25 (landable) |
| Pallas | asteroid (main belt) | 2.773 | 414.8 million | 23.1 min | 256 | 0.04 | 0.21 (landable) |

The Sun itself is a body with radius 696,340 km, 5,772 K, 1 L☉. (The IAU 2015 nominal solar radius is 695,700 km
([IAU 2015 Resolution B3](https://arxiv.org/abs/1510.07674)); the code's value is 0.09 % larger, which has no visible effect.)

Moons (orbit radius is distance from the planet's centre; light-time is that radius divided by *c*):

| Moon | Parent | Orbit radius (km) | Light-time | Radius (km) | Gravity (m/s²) | Landable |
|---|---|---|---|---|---|---|
| Moon | Earth | 384,400 | 1.28 s | 1,737 | 1.62 | yes |
| Io | Jupiter | 421,700 | 1.41 s | 1,822 | 1.8 | yes |
| Europa | Jupiter | 671,034 | 2.24 s | 1,561 | 1.31 | yes |
| Ganymede | Jupiter | 1,070,412 | 3.57 s | 2,634 | 1.43 | yes |
| Callisto | Jupiter | 1,882,709 | 6.28 s | 2,410 | 1.24 | yes |
| Enceladus | Saturn | 237,948 | 0.79 s | 252 | 0.113 | yes |
| Titan | Saturn | 1,221,870 | 4.08 s | 2,575 | n/a | no (thick atmosphere) |
| Triton | Neptune | 354,759 | 1.18 s | 1,353 | 0.78 | yes (atmosphere density flag 0.1) |
| Charon | Pluto | 19,591 | 0.07 s | 606 | 0.29 | yes |

Only the large, airless-or-nearly-airless solid bodies are landable. The rule is in `terrain.js` `landable()`: surface
kind in {cratered, icy, rocky, volcanic, lava} **and** atmosphere density ≤ 0.15. Io is flagged "volcanic" with no
atmosphere, so it is landable.

Rings: Saturn from 74,500 to 136,800 km from its centre; Uranus from 41,837 to 51,149 km (`RINGS`).

### 2.2 Stars and exoplanet systems, nearest first

"Star" columns are the code's values (`STARS` in `data.js`). The constellation, "why notable", and the plain-words
description are editorial and not in the code. The constellation is the IAU constellation containing each star's
J2000 position, found with a boundary lookup (`astropy.coordinates.get_constellation`) on the RA/Dec in the table.

All of these are *real* stars (plus the Sun). They sit at their real distance, along their real J2000 direction
(section 3.1). Brightness, colour and glare use the real temperature and luminosity (section 3.8).

| # | Star | Distance (ly) | Distance (km) | RA (h) | Dec (°) | Constellation | In plain words | T (K) | L (L☉) | R (R☉) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **Proxima Centauri** | 4.24 | 4.01×10¹³ | 14.495 | −62.68 | Centaurus | Faint red dwarf, the nearest star to the Sun. | 3,042 | 0.0017 | 0.154 |
| 2 | **Alpha Centauri** (component A only) | 4.37 | 4.13×10¹³ | 14.660 | −60.83 | Centaurus | Sun-like star; the nearest star system with Sun-like stars. | 5,790 | 1.52 | 1.22 |
| 3 | **Barnard's Star** | 5.96 | 5.64×10¹³ | 17.963 | +4.69 | Ophiuchus | Old red dwarf, the second-nearest star system. | 3,134 | 0.0035 | 0.187 |
| 4 | **Sirius** (component A only) | 8.6 | 8.14×10¹³ | 6.752 | −16.72 | Canis Major | Brightest star in Earth's night sky: hot, blue-white, 25 times the Sun's luminosity. | 9,940 | 25.4 | 1.71 |
| 5 | **Epsilon Eridani** | 10.5 | 9.93×10¹³ | 3.549 | −9.46 | Eridanus | Young, slightly cooler and dimmer than the Sun; has a giant planet and a dusty belt. | 5,084 | 0.34 | 0.735 |
| 6 | **Ross 128** | 11.0 | 1.04×10¹⁴ | 11.795 | +0.80 | Virgo | Quiet red dwarf. | 3,192 | 0.0036 | 0.197 |
| 7 | **Tau Ceti** | 11.9 | 1.13×10¹⁴ | 1.734 | −15.94 | Cetus | Nearby single star somewhat cooler than the Sun. | 5,344 | 0.52 | 0.793 |
| 8 | **Wolf 1061** | 14.0 | 1.32×10¹⁴ | 16.506 | −12.66 | Ophiuchus | Red dwarf with a small multi-planet system. | 3,342 | 0.010 | 0.307 |
| 9 | **Gliese 581** | 20.5 | 1.94×10¹⁴ | 15.322 | −7.72 | Libra | Red dwarf, host of an early "habitable-zone planet" controversy (2007). | 3,480 | 0.012 | 0.299 |
| 10 | **TRAPPIST-1** | 40.7 | 3.85×10¹⁴ | 23.108 | −5.04 | Aquarius | Tiny, cool ultracool dwarf barely larger than Jupiter, with seven Earth-sized planets. | 2,566 | 0.00055 | 0.119 |
| 11 | **55 Cancri** | 41.0 | 3.88×10¹⁴ | 8.884 | +28.33 | Cancer | Slightly cooler than the Sun; five planets, including a transiting lava world. | 5,196 | 0.58 | 0.943 |
| 12 | **LHS 1140** | 48.8 | 4.62×10¹⁴ | 0.750 | −15.27 | Cetus | Red dwarf with a large rocky/ocean-candidate planet. | 3,216 | 0.0044 | 0.210 |
| 13 | **51 Pegasi** | 50.6 | 4.79×10¹⁴ | 22.958 | +20.77 | Pegasus | Sun-like; the first Sun-like star found with a planet (1995). | 5,768 | 1.36 | 1.15 |
| 14 | **TOI-700** | 101.4 | 9.59×10¹⁴ | 6.476 | −65.58 | Dorado | Red dwarf with an Earth-sized planet in the habitable zone. | 3,480 | 0.023 | 0.42 |
| 15 | **HD 209458** | 159 | 1.50×10¹⁵ | 22.063 | +18.88 | Pegasus | Slightly hotter than the Sun; first transiting planet ever seen (1999). | 6,065 | 1.77 | 1.20 |
| 16 | **Kepler-186** | 579 | 5.48×10¹⁵ | 19.909 | +43.95 | Cygnus | Red dwarf; first Earth-sized planet found in a habitable zone (2014). | 3,755 | 0.055 | 0.52 |
| 17 | **Kepler-22** | 635 | 6.01×10¹⁵ | 19.281 | +47.88 | Cygnus | Sun-like; first Kepler planet confirmed in the habitable zone (2011). | 5,518 | 0.79 | 0.98 |
| 18 | **Kepler-452** | 1,800 | 1.70×10¹⁶ | 19.738 | +44.28 | Cygnus | Slightly brighter than the Sun; its planet was billed "Earth's older cousin" (2015). | 5,757 | 1.20 | 1.11 |

For scale: from the Sun's real direction in Cygnus, the three Kepler systems are in the patch of sky the Kepler space
telescope stared at, so they are all within about 10 degrees of one another on the sky but hundreds of ly apart in depth.

Exoplanets. "a" is the planet's published semi-major axis in AU (the orbit radius in the game), and "R" is the planet's
radius in Earth radii. **For many planets the radius is not measured**; where only a minimum mass exists (Proxima b and
d, Barnard b, Ross 128 b, Wolf 1061 c, Gliese 581 c/e, Tau Ceti e/f, 51 Peg b, 55 Cnc b/c/d/f) the radius in `data.js`
is an estimate ("Radii are approximate where only a mass or radius estimate exists", `data.js` header). The "look"
column is the renderer's surface model.

The semi-major axes and radii were compared with the default parameter sets of the
[NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/). Where a radius is measured, it agrees with the
archive to within about 7 % (the seven TRAPPIST-1 planets, LHS 1140 b, 55 Cancri e and Kepler-186 f agree to the digits
shown; TOI-700 d is the largest difference, 1.07 against 1.145 R⊕). The semi-major axes agree to
within 4 % apart from the cases below, and the differences between published solutions of the same planet are of
similar size (Gliese 581 c is 0.0729 AU in the code and 0.0718 AU in the archive; 55 Cancri f is 0.77 AU against
0.802 AU).

- **Barnard b.** The code's 0.0188 AU is the orbit of the 2.34-day planet that the archive lists as Barnard d (Basant et
  al. 2025). The 3.15-day planet that the archive and the original announcement (González Hernández et al. 2024) call
  Barnard b is at 0.0229 AU. The game's "Barnard b" is therefore a planet at roughly the right distance with the wrong
  name for its orbit.
- **Kepler-22 b.** The orbit (0.849 AU) and host-star values are those of the 2012 discovery paper (Borucki et al.),
  which gave a planet radius of 2.38 R⊕. The code's 2.1 R⊕ is the revised radius (Bonomo et al. 2023, the archive's
  default), which goes with a slightly smaller orbit (0.812 AU).
- **Kepler-452 b.** The code's 1.6 R⊕ and 1.046 AU are the archive's default values (Jenkins et al. 2015: 1.63 R⊕).
  The 1,800 ly distance is the Gaia-era value: the archive gives 551.7 ± 5.2 pc (1,799.5 ly), from Gaia DR2
  parallax-based distances. The 2015 discovery announcement quoted about 1,400 ly, which predates Gaia.
- **Tau Ceti e and f.** These are radial-velocity candidates ([Feng et al. 2017](https://arxiv.org/abs/1708.02051)) near the detection limit, and the
  archive currently lists only three of the proposed planets (f, g, h) and not e. Treat both as candidates, not
  established planets.

| Planet | a (AU) | a (km) | R (R⊕) | Type | Look | Landable? | Gravity (m/s², Earth-density assumption) |
|---|---|---|---|---|---|---|---|
| Proxima d | 0.0290 | 4.34×10⁶ | 0.80 | rocky planet | rocky, no atmosphere | yes | 7.85 |
| Proxima b | 0.0485 | 7.26×10⁶ | 1.07 | rocky planet | terran, thin atmosphere | no | n/a |
| Barnard b | 0.0188 | 2.81×10⁶ | 0.80 | rocky planet | cratered, no atmosphere | yes | 7.85 |
| Epsilon Eridani b | 3.48 | 5.21×10⁸ | 11.2 | gas giant | gas | no | n/a |
| Ross 128 b | 0.0496 | 7.42×10⁶ | 1.10 | rocky planet | terran | no | n/a |
| Tau Ceti e | 0.538 | 8.05×10⁷ | 1.8 | super-Earth | venus-like | no | n/a |
| Tau Ceti f | 1.334 | 2.00×10⁸ | 1.8 | super-Earth | icy, atmosphere | no | n/a |
| Wolf 1061 c | 0.089 | 1.33×10⁷ | 1.6 | super-Earth | terran | no | n/a |
| Gliese 581 e | 0.0285 | 4.26×10⁶ | 1.1 | rocky planet | lava, no atmosphere | yes | 10.79 |
| Gliese 581 c | 0.0729 | 1.09×10⁷ | 1.6 | super-Earth | venus-like | no | n/a |
| TRAPPIST-1 b | 0.01154 | 1.73×10⁶ | 1.12 | rocky planet | lava, no atmosphere | yes | 10.99 |
| TRAPPIST-1 c | 0.0158 | 2.36×10⁶ | 1.10 | rocky planet | venus-like | no | n/a |
| TRAPPIST-1 d | 0.02227 | 3.33×10⁶ | 0.79 | rocky planet | ocean | no | n/a |
| TRAPPIST-1 e | 0.02925 | 4.38×10⁶ | 0.92 | rocky planet | terran | no | n/a |
| TRAPPIST-1 f | 0.03849 | 5.76×10⁶ | 1.05 | rocky planet | ocean | no | n/a |
| TRAPPIST-1 g | 0.04683 | 7.01×10⁶ | 1.13 | rocky planet | icy, atmosphere | no | n/a |
| TRAPPIST-1 h | 0.06189 | 9.26×10⁶ | 0.76 | rocky planet | icy, no atmosphere | yes | 7.46 |
| 55 Cancri e | 0.0154 | 2.30×10⁶ | 1.88 | lava world | lava, atmosphere | no | n/a |
| 55 Cancri b | 0.115 | 1.72×10⁷ | 9.0 | gas giant | hot gas | no | n/a |
| 55 Cancri c | 0.24 | 3.59×10⁷ | 7.0 | gas giant | gas | no | n/a |
| 55 Cancri f | 0.77 | 1.15×10⁸ | 6.5 | gas giant | gas | no | n/a |
| 55 Cancri d | 5.76 | 8.62×10⁸ | 13.0 | gas giant | gas | no | n/a |
| LHS 1140 b | 0.0936 | 1.40×10⁷ | 1.73 | super-Earth | ocean | no | n/a |
| 51 Pegasi b | 0.0527 | 7.88×10⁶ | 21.0 | hot Jupiter | hot gas | no | n/a |
| TOI-700 d | 0.163 | 2.44×10⁷ | 1.07 | rocky planet | terran | no | n/a |
| HD 209458 b | 0.047 | 7.03×10⁶ | 15.2 | hot Jupiter | hot gas | no | n/a |
| Kepler-186 f | 0.432 | 6.46×10⁷ | 1.17 | rocky planet | terran | no | n/a |
| Kepler-22 b | 0.849 | 1.27×10⁸ | 2.1 | super-Earth | ocean | no | n/a |
| Kepler-452 b | 1.046 | 1.56×10⁸ | 1.6 | super-Earth | terran | no | n/a |

Notable planets, in one line each (editorial, not in code):

- **Proxima b**: nearest known exoplanet, found 2016, orbits in its star's habitable zone (the range of distances where liquid water could exist).
- **TRAPPIST-1**: seven Earth-sized planets packed inside 0.07 AU; the outermost orbit (0.062 AU) is about six times smaller than Mercury's (0.387 AU). Planets e, f, g are the ones usually described as habitable-zone.
- **55 Cancri e**: a hot "lava world" so close that its year lasts under a day.
- **51 Pegasi b** and **HD 209458 b**: "hot Jupiters", gas giants orbiting a few hundredths of an AU from their star.
- **Kepler-452 b**: roughly Earth's orbit (1.046 AU) around a Sun-like star; the farthest destination in the game, at 1,800 ly.

**What is real and what is invented about these systems.** The star distance, direction, temperature, luminosity and
radius are catalogue values from the literature (different catalogues differ by a few per cent). Each planet's
semi-major axis is a published one (see the comparison above). Everything else about the system
layout is invented by the game: the planet's angle around its orbit (a deterministic hash of its name,
`hash01(name)`), the orbit-plane tilt of non-transiting systems (a hash), the planet's rotation period (20 to 60 h by
hash), the planet's appearance (colour, "kind", atmosphere) and, where unmeasured, its radius. For transiting systems
(flag `transiting` in `data.js`), the orbit plane is set edge-on to the Sun, because that is how they were discovered.

### 2.3 In-game travel times

The drive model (section 3.3) gives an analytic travel time. For a trip of length D starting `d_dep` above the
departure body's surface and stopping at `d_arr` from the target, with the ship always at its speed cap:

    t ≈ ln(D / (2·d_dep)) + ln(D / (2·d_arr))   [seconds, with WELL_TIME = 1 s]  + ramp-up and turning

Measured by running `sim.js` `step()` at 60 Hz from a new game (3,000 km above Earth, per `newGame()`), holding thrust
and auto-align towards the target. The table gives elapsed game seconds until the code flagged the body "visited"
(within `arrivalRadius`, 4 radii or radius + 8,000 km, whichever is larger). Distances are from the starting position
to the body's centre at the game's fixed epoch:

| Destination | Distance from start | Boosted | Not boosted | Peak speed |
|---|---|---|---|---|
| Moon | 3.8×10⁵ km | 9 s | 13 s | 0.63 c |
| Mars | 1.5×10⁸ km (0.98 AU) | 34 s | 37 s | 173 c |
| Jupiter | 7.3×10⁸ km (4.9 AU) | 48 s | 51 s | 561 c |
| Saturn | 1.3×10⁹ km (8.9 AU) | 52 s | 55 s | 1.6×10³ c |
| Neptune | 4.4×10⁹ km (29.6 AU) | 43 s | 47 s | 5.2×10³ c |
| Proxima b | 4.24 ly | 48 s | 52 s | 6.7×10⁷ c |
| Alpha Centauri | 4.37 ly | 44 s | 48 s | 6.7×10⁷ c |
| Tau Ceti e | 11.9 ly | 57 s | 61 s | 1.9×10⁸ c |
| TRAPPIST-1 e | 40.7 ly | 79 s | 83 s | 5.2×10⁸ c |
| Kepler-452 b | 1,800 ly | 67 s | 70 s | 1.8×10¹⁰ c |

Notes. These are single deterministic runs from one starting pose, so they include the time to turn the nose to the
target and any detour around bodies in the way; they are indicative, not minima. Boost barely helps, because the cap,
not the thrust, is the limit for nearly the whole trip (section 3.3).

The analytic law above gives 49 s for TRAPPIST-1 e and 56 s for Kepler-452 b before the ramp-up and turning, against
79 s and 67 s measured, so the Kepler-452 run (67 s) is *shorter* than the TRAPPIST-1 run (79 s) even though it is 44×
farther. The difference is the departure leg. TRAPPIST-1 lies almost exactly in the ecliptic plane (ecliptic latitude
about +0.6°), so the ship leaves along the plane of the planets and the belts: tracing the run, the drive cap drops
well below the distance to any body's surface while the ship crosses debris fields, and speed falls and re-grows
several times between 15 s and 35 s. Kepler-452 lies about 64° above the ecliptic, clear of the fields, and the
speed grows without interruption. Trip times therefore depend on direction as well as distance.

For comparison: at Voyager 1's ~17 km/s relative to the Sun
([NASA](https://science.nasa.gov/mission/voyager/voyager-1/)), one light-year takes about 17,600 years
(9.46×10¹² km ÷ 17 km/s), so Proxima Centauri would take about 75,000 years.

### 2.4 Asteroid and debris fields

The game has 166 fields (`FIELDS`): 163 spherical "clusters", 1 ring, 2 ambient belts. The comment in `data.js` is
explicit: real belts are almost empty (mean spacing in the main belt is ~10⁶ km), so there is nothing to dodge; the
game therefore places dense *gameplay clusters* inside the real belts. Real-world locations are right; the density
is not.

| Field family | Count | Where | Real or stand-in? |
|---|---|---|---|
| Main asteroid belt (ambient) | 1 | 2.1 to 3.3 AU from the Sun, ±0.12 AU thick | Real location. Real belts have much sparser rocks (see density note below). |
| Belt clusters | 100 | Random positions 2.15 to 3.25 AU from the Sun, within ±6 % of the ecliptic height | Gameplay stand-in. |
| Ceres, Vesta, Pallas debris fields | 3 | 40,000 / 30,000 / 30,000 km behind each body along its orbit; radii 14,000 / 10,000 / 9,000 km | Gameplay stand-in. The bodies are real. |
| Jupiter trojans (L4, L5) | 2 | ±60° from Jupiter on its orbit, 5.2 AU, radius 15,000 km | Real population (Jupiter has thousands of trojans); the 15,000 km radius is a stand-in, since the real swarms spread over hundreds of millions of km. |
| Hilda group | 3 | 3.97 AU, 60° ahead, 60° behind and 180° opposite Jupiter, radius 14,000 km | Real population (asteroids in a 3:2 resonance with Jupiter), compressed to three clusters. |
| Earth–Moon L4 / L5 ("Kordylewski clouds") | 2 | 60° from the Moon around Earth, ~384,400 km from both Earth and Moon, radius 12,000 km | Real as a concept, but contested. A 2018 polarimetric imaging study ([Slíz-Balogh et al.](https://doi.org/10.1093/mnras/sty2630)) reported faint dust near L5; the clouds are extremely faint and their existence is still debated. The game makes them dense rock fields. |
| Earth trojans (L4, L5) | 2 | 60° ahead and behind Earth, ~1 AU from Earth and the Sun | Partial. The only two known Earth trojans, 2010 TK7 and 2020 XL5, are both at L4 ([ESA](https://www.esa.int/Space_Safety/Planetary_Defence/Newly_discovered_asteroid_just_second_of_its_kind)); no L5 Earth trojan is known. The L5 cluster is a gameplay mirror. |
| Mars trojans (L4, L5) | 2 | ±60° from Mars, 1.524 AU | Real population (5261 Eureka and relatives, per the code comment). |
| Neptune trojans (L4, L5) | 2 | ±60° from Neptune, 30.07 AU, radius 18,000 km | Real population (a few dozen known, most near L4). |
| Near-Earth swarms | 8 | 0.9 to 1.4 AU, random angles, radii 5,000 to 11,000 km | Gameplay stand-in for the near-Earth asteroids. |
| Kuiper belt (ambient) | 1 | 30 to 50 AU, ±4 AU thick | Real location, much denser than reality. |
| Kuiper clusters | 20 | 32 to 48 AU, random angles | Gameplay stand-in. |
| Pluto debris field | 1 | 40,000 km behind Pluto, radius 12,000 km | Gameplay stand-in. |
| Epsilon Eridani belt | 10 clusters | ~3 AU from the star, in the system's plane | Stand-in. Spitzer data indicate a warm dust belt near 3 AU, inside the orbit of ε Eri b ([Backman et al. 2009](https://arxiv.org/abs/0810.4564)); later Herschel modelling places the inner belt farther out (about 12 to 16 AU), so its radius is model-dependent. |
| Tau Ceti belt | 8 clusters | ~10 AU from the star | Stand-in. The star has a debris disc about ten times the mass of the Kuiper belt ([Lawler et al. 2014](https://arxiv.org/abs/1408.2791)); the 10 AU placement is the game's. |
| Saturn's rings | 1 | 74,500 to 136,800 km from Saturn's centre | Real radii (the C ring begins at 74,658 km and the A ring ends at 136,780 km in the [NASA ring fact sheet](https://nssdc.gsfc.nasa.gov/planetary/factsheet/satringfact.html)). Gaps at 117,580 to 122,170 km (the Cassini Division, between the B ring's outer edge at 117,507 km and the A ring's inner edge at 122,340 km) and 133,400 to 133,750 km (the Encke gap, listed at 133,410 km). Thickness and boulder sizes are not real (section 3.6). |

---

## 3. Physics and engineering

### 3.1 Real scale and real positions

**What is real.** Every distance, orbit radius and body radius is real, at 1:1 scale. Nothing is scaled down for
the player's convenience. A trip across the Solar System really is 30 AU long; the game makes it playable by allowing
speeds far beyond *c* (section 3.3), not by shrinking the universe.

**Solar System planet positions.** For each planet the code evaluates

    L = (L0 + rate × DAYS) × π/180
    position (ecliptic) = a × KM_PER_AU × (cos L, sin L, 0)

where `L0` is the mean longitude at J2000, `rate` is its rate in degrees per day, and `DAYS = 9,826.5` is the number of
days from J2000 (2000-01-01 12:00 UTC) to `GAME_EPOCH = 2026-11-27 00:00 UTC` (`data.js` `buildBodies`). The constants
for Mercury to Neptune and Pluto match the JPL ["approximate positions" Table 1](https://ssd.jpl.nasa.gov/planets/approx_pos.html)
(valid 1800 to 2050). Examples: Mercury a = 0.38709927 AU,
L0 = 252.25032°, rate 149,472.674° per Julian century = 4.09233°/day; Saturn a = 9.53667594 AU, L0 = 49.95424°;
the code's 9.537 AU and 49.94° agree. The one visible mismatch is Mars L0: the code has 355.43°, the JPL table
−4.55343° = 355.44657° (0.017° difference, about 70,000 km at Mars's distance; harmless). Longitudes for Ceres, Vesta
and Pallas are marked in the source "approximate (good to tens of degrees)".

The date is **a fixed constant**, the day the game was written, not today's date. So the solar system is a frozen
snapshot of 27 November 2026.

**This is not a full ephemeris.** The model uses mean longitude as if it were true longitude, on a circular orbit in
the ecliptic plane. Real orbits are slightly elliptical and inclined. The resulting error in the planet's *angular*
position is the equation of the centre, to first order up to about 2e radians (e = eccentricity). Using the JPL
eccentricities: Mercury e = 0.206 (up to about 24°), Venus 0.007 (0.8°), Earth 0.017 (1.9°), Mars 0.093
(10.7°), Jupiter 0.048 (5.5°), Saturn 0.054 (6.2°), Uranus 0.047 (5.4°), Neptune 0.009 (1.0°). Pluto (e = 0.2488,
[NASA](https://nssdc.gsfc.nasa.gov/planetary/factsheet/plutofact.html), up to about 28°) has the worst case. The orbit *radius* is the semi-major axis, ignoring that distance
varies as 1 ± e. So the map is right to a few degrees for most planets, off by ~10 to 25° for Mercury, Mars and Pluto,
and the planets' radial distance is off by up to ±e of a. It is a faithful *layout*, not a navigation-grade ephemeris.
Do not use it to predict a launch window.

**Moons and ring orientation.** A moon is placed at a hashed angle around its planet (`hash01(name)`), at its real
orbit radius, in its planet's equatorial plane, using the pole direction (RA/Dec of the pole axis) stored per planet in
`SOLAR_PLANETS`. The Moon is the exception: its orbit plane is the ecliptic, close to reality (the real tilt is about
5°, not in the code). Triton's real orbit is retrograde and inclined 157.3° to Neptune's equator
([NASA](https://nssdc.gsfc.nasa.gov/planetary/factsheet/neptuniansatfact.html)); the game puts it in the
equatorial plane, which makes no difference because nothing orbits (see section 4).

**Star positions.** Each star is placed along its direction from RA/Dec, at its distance (`buildBodies`):

    d = ly × KM_PER_LY
    û_eq = (cos δ cos α, cos δ sin α, sin δ)           α = RA in radians (hours/24 × 2π), δ = Dec
    ecliptic = R_x(ε) û_eq:
        x_ecl = x_eq
        y_ecl = y_eq cos ε + z_eq sin ε
        z_ecl = −y_eq sin ε + z_eq cos ε                 ε = OBLIQUITY = 23.4393°
    world = (x_ecl, z_ecl, −y_ecl)                       Y up = ecliptic north
    star.abs = d × world

That is the standard equatorial-to-ecliptic rotation about the x-axis (`equatorialToWorld`). RA/Dec are taken as J2000
coordinates; the stars do not have proper motion (sections 3.1 and 4). Check: the
in-game separation between Proxima Centauri and Alpha Centauri comes out at 0.2096 ly (13,258 AU), which agrees with
the current separation of about 13,000 AU (0.21 ly) from [Kervella et al. 2017](https://arxiv.org/abs/1611.03495),
who find Proxima close to the apastron of a 550,000-year orbit that ranges from about 4,300 AU to 13,000 AU.

**Earth's axial tilt** is in the data, not applied separately: Earth's spin pole is specified in equatorial
coordinates as RA 0, Dec +90°, and converting it through the same equatorial-to-ecliptic rotation produces the
23.44° tilt relative to the ecliptic.

**Spin.** Bodies that are *not* landable spin visually at their real rotation period (hours; negative for retrograde
rotation, like Venus, Uranus and Pluto) using wall-clock time, from a random initial phase (`planets.js` `orient`).
That is cosmetic: the phase is not synchronised to the real Earth's rotation. Tidally locked moons (rotation 0) face
their parent. The `look.kind` and colour are artistic, not data.

### 3.2 Numerical precision: how the game stays exact across 1,800 ly

A browser JavaScript number is a 64-bit float (IEEE 754 double): 53 bits of precision. The spacing between adjacent
representable values (the ULP, "unit in the last place") grows with magnitude, and at interstellar distances in
kilometres it becomes macroscopic. The spacing below was measured by incrementing the bit pattern of a double:

| Magnitude (km) | Equivalent | ULP (spacing between representable numbers) |
|---|---|---|
| 1.5×10⁸ | 1 AU | 3 cm (2⁻²⁵ km) |
| 4.5×10⁹ | Neptune | ~1 mm |
| 9.46×10¹² | 1 ly | 2 m (2⁻⁹ km) |
| 9.46×10¹⁴ | 100 ly | 125 m |
| 9.46×10¹⁵ | 1,000 ly | **2 km** |
| 1.70×10¹⁶ | **1,800 ly** | **2 km** |
| 1.89×10¹⁶ | 2,000 ly | 4 km |

A double has a 52-bit fraction, so in the binade [2ᵏ, 2ᵏ⁺¹) adjacent values are 2ᵏ⁻⁵² apart. Kepler-452 is
1,800 ly ≈ 1.70×10¹⁶ km away, which lies in [2⁵³, 2⁵⁴) km = [9.0×10¹⁵, 1.8×10¹⁶) km (952 to 1,904 ly), so the
ULP there is 2 km. Absolute coordinates at Kepler-452 therefore resolve **2 km**, with a worst-case rounding error of
1 km per axis. The spacing doubles to 4 km only beyond 2⁵⁴ km (about 1,904 ly). A ship about 60 m long
(`SHIP_RADIUS = 35 m`) and rocks tens of metres across cannot live in a frame with a 2 km grid.

**How the game avoids it.**

1. **Per-system local frames.** Each body is stored as `sys` (the id of its host star) plus `local`, a float64 offset
   from that star (`data.js`). Planets are at most ~10⁹ to 10¹⁰ km from their star, where the ULP is millimetres. The
   ship does the same: `ship.sys` and `ship.pos` (`sim.js`). A `rebase()` runs every step and moves the ship into the
   frame of whichever star is nearest (with 0.1 % hysteresis), so near any planet the coordinates are small and exact.
2. **Relative vectors, not absolute.** `relFrom(ship, sys, local)` returns the vector from the ship to a point: if the
   point is in the ship's system it is the plain difference `local − ship.pos` (exact); only for a point in another
   system does it add the difference of the two stars' absolute positions, which is accurate to about a
   couple of km (the 2 km ULP above), irrelevant at light-year range. The project rule is: never store or render absolute coordinates.
3. **Floating origin.** The GPU works in 32-bit floats (24-bit mantissa), which at 1 AU (1.5×10⁸ km) have a spacing of
   16 km, and 64 km at 10⁹ km. So the renderer never gives the GPU world coordinates. The camera sits at the scene
   origin, and every object is placed at its float64 ship-relative vector (`render/util.js` `place`, `camera.js`
   `camOff`). Meshes near the camera therefore have tiny float32 coordinates. Terrain tiles are float32 relative to the
   tile centre, with the offset carried in float64 (`render/landscape.js` header).
4. **Compression of very distant objects.** Beyond `COMPRESS_FROM = 5×10⁸` km an object is pulled towards the camera
   along its line of sight, keeping its angular size by scaling it by the same factor:

       d' = C (2 − C/d)       for d > C = 5×10⁸ km

   This is monotonic (d' → 2C = 10⁹ km as d → ∞), so depth order between distant bodies survives, and it keeps every
   object inside the camera's far plane of 10¹⁰ km.
5. **Logarithmic depth buffer.** The camera has near = 0.0005 km (0.5 m) and far = 10¹⁰ km, a ratio of 2×10¹³. A
   normal 24-bit depth buffer cannot represent that; the renderer sets `logarithmicDepthBuffer: true`, which gives
   roughly constant relative depth precision. The consequence for contributors: every custom `ShaderMaterial` must
   include the `logdepthbuf_*` shader chunks (documented in `CLAUDE.md`).

The sim itself (`sim.js`, `vec.js`) is pure float64 throughout; the float32 problem exists only on the GPU side.

### 3.3 Flight model (the "drive")

**Plain point.** This is an Elite-Dangerous-style "supercruise": a gameplay drive, deliberately **not** Newtonian and
**not** relativistic. There is no mass, no fuel, no delta-v, and the ship goes faster than light. It is designed so
a 1,800 ly trip takes about a minute and the ship slows itself on arrival.

**Speed growth** (`sim.js` `cruiseStep`, constants at the top of the file). While thrust is held, speed *v* (km/s)
updates each step as

    v ← max( v + base·dt , v · growth^dt )        (thrust:  base = THRUST_BASE = 6 km/s², growth = THRUST_GROWTH = 3.5 per s)
                                                  (boost:   base = BOOST_BASE = 40 km/s²,  growth = BOOST_GROWTH = 25 per s)

So speed is exponential in time (×3.5 per second, or ×25 per second with boost); the additive term gets the ship moving
from rest. Braking multiplies speed by 0.08 per second (`BRAKE_DECAY`); all-stop by 10⁻⁴ per second (`STOP_DECAY`),
and below 0.02 km/s the ship stops dead.

**Speed cap** (`speedCap`). The speed is clamped to

    cap = MIN_CAP + d / WELL_TIME        MIN_CAP = 5 km/s, WELL_TIME = 1 s

where `d` is the distance in km from the ship to the **nearest surface** of any body (stars included, in any system;
`surfaceDistance` = distance to the centre minus the body's radius). In words: you can never cover more than one
"second's worth" of the gap per second, so the distance to the nearest surface at most shrinks by a factor of *e* per
second; the code calls this a "well" limit. Properties:

- **Leaving a body:** speed rises, but only as fast as the distance does: d(t) ≈ (d₀+5)·eᵗ. The cap passes 1 *c* when d reaches 3×10⁵ km,
  which is ln(3×10⁵ / 3,000) ≈ 4.6 e-folds (about 5 s) after leaving 3,000 km altitude, then keeps compounding.
- **Cruise:** midway between two stars 1,800 ly apart, d ≈ 8.5×10¹⁵ km, so the cap is 8.5×10¹⁵ km/s, or
  2.8×10¹⁰ *c* (28 billion times light speed). The measured peak of 1.8×10¹⁰ *c* above is consistent.
- **Arriving:** the cap falls as the target's surface approaches, so the ship brakes itself automatically with the
  same exponential in reverse. Total time for a trip D long is approximately
  ln(D/2d_dep) + ln(D/2d_arr) seconds (section 2.3): the trip time grows with the *logarithm* of distance, which is why
  going from 40 ly to 1,800 ly (45× farther) adds only about 2·ln(45) ≈ 7.6 s.
- **It cannot tunnel through a planet.** In one 1/60 s step the ship moves at most (5 + d)/60 km, which is
  < d/60 + 0.09 km: far less than the gap to the surface. A hard floor (`radius × 1.002 + SHIP_RADIUS`, or radius
  + 1.5 × terrain relief for landable bodies) pushes it out of any body and slides the velocity along the surface.
- **Field caps.** Inside a debris cluster the cap drops to the cluster's value (`cluster` 120 km/s, Saturn's `ring`
  12 km/s) plus the distance to the field boundary, so the field edge also acts as a "surface" you slow towards.
  The ambient belts have no cap (`Infinity`).
- **Hover entry.** Within range of a landable body the cap drops to `HOVER_ENTRY = 0.5 km/s + (altitude − hoverAlt)`
  so that the ship arrives at hover range slowly enough for the landing system to take over.

**Attitude** (`cruiseStep`). Pitch/yaw/roll inputs set target body rates of 1.1, 0.8 and 1.9 rad/s (`MAX_RATE`). The
actual rates follow with a first-order lag (`RATE_TAU = 0.2 s`): `rate += (target − rate)(1 − e^(−dt/τ))`. The attitude
quaternion is integrated as `q ← q ⊗ q(axis, |ω|·dt)`. The velocity direction follows the nose with a lag of
`ASSIST_TAU = 0.3 s` (a "flight assist": the ship drifts in turns, and rock impacts knock it off line). Auto-align
steers at the target, or past the limb of a body in the way (`alignVector`: it aims 1.6 radii off the centre when the
line of sight passes within 1.3 radii of another body).

**Comparison with real spacecraft** (speeds relative to the Sun):

| Craft | Speed | In the game's terms |
|---|---|---|
| Earth's orbital speed around the Sun | 29.8 km/s | `format.js` reference list |
| Voyager 1 | ~17 km/s ([NASA](https://science.nasa.gov/mission/voyager/voyager-1/)) | The game's cap at 12 km above a surface; Voyager would need ~17,600 years per light-year. |
| Parker Solar Probe, perihelion record (24 Dec 2024) | ~192 km/s (430,000 mph, [NASA](https://science.nasa.gov/missions/parker-solar-probe/nasas-parker-solar-probe-makes-history-with-closest-pass-to-sun/)) | The cap at 187 km above any surface. 6.4×10⁻⁴ *c*. |
| Game cap at 1 AU from the Sun's surface | ~1.5×10⁸ km/s | ~500 *c* |
| Game cap at 1 ly | ~9.5×10¹² km/s | ~3.2×10⁷ *c* |

The HUD gives the player the same comparison: `format.js` `compareSpeed` prints e.g. "≈ 3.1× Parker Solar Probe"
using the reference speeds LEO orbital 7.8, Earth escape 11.2, Voyager 1 17, Earth around the Sun 29.8, Parker 192
km/s, and light. Later Parker perihelia repeat the December 2024 distance and speed rather than exceeding them.

**Not modelled in the drive:** relativity of any kind (time dilation, length contraction, relativistic aberration or
Doppler shift), light-travel delay (you see the Sun, and every star, as it is "now"), momentum, fuel, reaction mass,
the gravity of the bodies you pass, or orbital mechanics (nothing can be put "in orbit" in cruise). The "warp"
effects (star streaks, field-of-view widening, chromatic aberration) are cosmetic and driven by `log₁₀(speed / c)`
(`render/effects.js` `warpAmount`) and by `log₁₀(speed)` for the field of view (`camera.js`).

### 3.4 Hover and landing

**Plain point.** Close to a landable body the ship stops behaving like a spaceship and flies like a VTOL (vertical
take-off and landing) lander: it holds itself level, thrusts against real surface gravity, and you can set it down
gently or crash. This part of the model is closer to reality: gravity is real and per body.

**Hover range.** Hover mode starts within `hoverAlt(b) = min(30, max(8, 0.1 × R))` km of the terrain (30 km for
anything bigger than 300 km radius; 25 to 26 km for Vesta, Pallas and Enceladus), and ends above 1.25× that
(hysteresis). Outside it the ship is in cruise.

**Surface gravity** (`terrain.js`). For Solar System bodies it is a table of real values in m/s²: Moon 1.62, Mercury
3.7, Ceres 0.28, Vesta 0.25, Pallas 0.21, Io 1.8, Europa 1.31, Ganymede 1.43, Callisto 1.24, Enceladus 0.113, Charon
0.29, Pluto 0.62, Triton 0.78. For exoplanets it is estimated assuming Earth's mean density:

    g = 9.81 × (R / 6371 km)      [m/s²]

(Gravity at the surface is g = GM/R² = (4/3)πGρR, so at constant density ρ it scales linearly with R.) This gives
7.85 for Proxima d and Barnard b (0.8 R⊕), 10.79 for Gliese 581 e, 10.99 for TRAPPIST-1 b and 7.46 for
TRAPPIST-1 h. For small, hot, close-in planets whose real densities are unknown, this is an assumption, not data.
Gravity is constant with altitude; over the 30 km hover band on the Moon the real 1/r² variation is about 3.5 %.

**Commanded-velocity flight assist.** The player's inputs command a *velocity*, and the ship accelerates towards it
with limited authority (`hoverStep`):

- Horizontal command: up to `HOVER_H_MAX = 0.3 km/s` near the ground (×5 with boost), accelerated at
  `HOVER_H_ACC = 0.06 km/s²` (×5 with boost).
- Vertical command: up to `HOVER_V_MAX = 0.12 km/s` (×4 with boost). Vertical authority is
  thrust − gravity going up, thrust + gravity going down, with `HOVER_THRUST = 0.04 km/s²` (= **40 m/s²**).
- Authority and speed limits grow with altitude: they are multiplied by `hoverScale(alt) = min(12, 1 + alt/1 km)`, so
  at 11 km and above the ship has 12 times the authority; the last few hundred metres are gentle.
- Vertical velocity update: `vs ← vs + clamp(vsCmd − vs, −(T+g)·dt, +max(0, T−g)·dt)`, with T = authority.

For comparison: the Apollo Lunar Module's descent engine delivered about 45 kN (about 10,000 lbf) at full throttle and
could be throttled down to about 1,000 lbf ([Smithsonian NASM](https://airandspace.si.edu/collection-objects/rocket-engine-liquid-fuel-apollo-lunar-module-descent-engine/nasm_A19720824000)),
and the fully fuelled LM had a mass of about 15.1 t ([NASA NSSDC, Apollo 11 LM](https://nssdc.gsfc.nasa.gov/nmc/spacecraft/display.action?id=1969-059C)).
That is about 3 m/s² of acceleration at full thrust, roughly 1.9 times lunar gravity, rising as propellant burns off.
The game ship is a ~25:1 thrust-to-weight lander on the Moon (40 / 1.62) and ~3.6:1 on TRAPPIST-1 b; it is a game ship,
not a model of any real lander.

**Descent assist and its stopping-distance derivation.** Unless boost is held, the commanded descent speed is limited
so the ship can always still stop before the ground. The code comment states the idea; this is the derivation.

Let `x` be altitude above the touchdown point and `a(x)` the net braking deceleration available at that altitude.
Braking means thrusting upward at full authority `T(x) = T₀(1 + x/S)` (`T₀ = HOVER_THRUST`,
`S = HOVER_SCALE_ALT = 1 km`, valid while `hoverScale` is not capped). Gravity pulls the ship down, against the
braking, so the net deceleration is `a(x) = T(x) − g`. To stop at x = 0 from speed v at height h
under a varying deceleration:

    v dv/dx = −a(x)      ⟹      v² = 2 ∫₀ʰ a(x) dx = 2 ∫₀ʰ [ T₀(1 + x/S) − g ] dx = 2 [ T₀ (h + h²/(2S)) − g h ]

The code only uses 70 % of that authority, to leave margin, hence the factor 2 × 0.7 = 1.4:

    v_stop² = 1.4 [ T₀ (h + h²/(2S)) − g h ]               (units km, km/s², km/s)

The commanded descent speed (the pilot's command is clamped to this) is

    v_max(h) = max( 0.6·TOUCH_VS ,  min( DESCENT_ASSIST · h ,  v_stop(h) ) )

with `DESCENT_ASSIST = 0.6 km/s per km` (i.e. descent speed ≤ 0.6 s⁻¹ × altitude) and `0.6·TOUCH_VS = 2.4 m/s`,
which is the floor, so the ship never stalls just above the ground. Here `h` is altitude above the ground minus
`GEAR_HEIGHT = 12 m` (the distance from the ship's centre to its landing legs). The formula is exact up to
11 km (where `hoverScale` caps at 12); above that it overstates the available authority, but at those altitudes the
pilot's own command (≤ 12 × 0.12 = 1.44 km/s without boost) is already below the true stopping speed (≥ 2 km/s), so the
limit never binds there. The code comment puts it as "exact while hoverScale is uncapped, conservative above".

Worked example on the Moon (g = 0.00162 km/s², T₀ = 0.04): at h = 1 km, `v_stop² = 1.4(0.04×1.5 − 0.00162) = 0.0817`,
so v_stop = 286 m/s, and the 0.6·h term gives 600 m/s; the min is 286 m/s. At h = 100 m: v_stop = 75 m/s, 0.6·h =
60 m/s, so 60 m/s. At 10 m: 6 m/s. Below 4 m of altitude the floor of 2.4 m/s takes over.

Measured: holding "descend" from 29 km altitude with the sim: touchdown after **41 s** on the Moon, Mercury, Ceres
and TRAPPIST-1 b, each at **2.4 m/s** vertical speed, safe landing, regardless of gravity (1.62, 3.7, 0.28 and
10.99 m/s²). Moon trace: 24 km at 5 s (descending 1.44 km/s), 9.6 km at 15 s, 2.2 km at 25 s, 745 m at 30 s
(211 m/s), 71 m at 35 s (43 m/s), 3 m at 40 s (2.4 m/s). Enceladus is not in this list only because the test started at
29 km, outside its 25.2 km hover range.

**Touchdown limits** (`sim.js`). A landing is "safe" when all of: vertical speed ≤ `TOUCH_VS = 4 m/s`, horizontal speed
≤ `TOUCH_HS = 6 m/s`, ground slope ≤ `TOUCH_SLOPE = 25°`. Otherwise the ship bounces: it rebounds along the surface normal at 30 % of its impact normal speed (clamped to
between 3 m/s and `BOUNCE_MAX = 20 m/s`), keeps half of its horizontal speed (capped at 20 m/s), and counts an impact. The ground slope comes from the terrain normal, from two
samples 10 m away (`groundBelow`).

Real-world comparison. The game's limits (4 and 6 m/s; 25°) are more generous than Apollo's. NASA's analysis of the
Apollo 11 touchdown ([NTRS 20260001760](https://ntrs.nasa.gov/api/citations/20260001760/downloads/Apollo%2011%20LM%20Touchdown%20Dynamics%20VnV%20HLS.pdf))
lists footpad contact at 0.55 m/s vertical and 0.67 m/s horizontal on a slope of 0.079 (about 4.5°), and
[NASA TN D-6850](https://www.nasa.gov/wp-content/uploads/static/history/alsj/tnD6850LMLandingGearSubsytem.pdf) describes
a landing gear designed around touchdown conditions of up to 10 ft/s (3.05 m/s) vertical and 5 ft/s (1.5 m/s)
horizontal. The game's 4 m/s vertical limit is therefore slightly above the LM gear's nominal vertical design value, and
its 6 m/s horizontal limit is about four times the LM's.

**Why landable bodies do not spin.** `terrain.js` is a function of a *fixed* body-fixed frame (`bodyFrame`, set by the
pole direction). If a landable body rotated, the ground under a landed ship would move, so the ship's position
would have to be carried round by the rotation (or it would slide). The game freezes the spin of landable bodies.
The terrain, the baked sun shadows and the landed ship are all stationary. A consequence: the Sun's direction in the
sky is fixed for ever at any landing site (no day/night cycle). A landing site therefore has a constant Sun elevation: it is always lit or always dark.

### 3.5 Terrain

**Plain point.** There is one function that defines the ground, and both the physics and the graphics ask it.
`terrain.js` `surface(body, direction)` returns height (km above mean radius) and albedo (brightness) for any
point on a landable body. The collision code samples it; the renderer's worker threads sample it to build the mesh.
So the crater you saw from orbit is the crater you land in, and there is no separate GLSL height function (a project
rule in `CLAUDE.md`).

**What is real, and what is not.** The terrain is **procedural, not real topography**. There is no lunar elevation
data in the game: Tycho, Mare Imbrium and the Apollo sites do not exist as such. What is real is the *scale*: body
radius, gravity, and a relief amplitude: `reliefOf(b) = 0.025 R` for bodies under 600 km radius, otherwise
`max(3 km, 0.003 R)`. For the Moon that is 5.2 km; this amplitude is a tuning value, not fitted to lunar topography.

**The function.** The height is the sum of (all with a hash-seeded 3D gradient noise, Perlin's improved noise with the
12 cube-edge gradients and a quintic fade `6t⁵ − 15t⁴ + 10t³`):

1. *Basins and highlands*: four octaves, starting at wavelength 0.9 R, each halving wavelength and amplitude.
2. *Maria* (dark plains), on "cratered" bodies over 1,000 km radius: a smooth low-lying region.
3. *Craters*: one level per halving of radius, from R/7 down to about 20 m. Each level is a 3D lattice of cells of
   size 3r; a cell holds at most one crater; only the 2×2×2 nearest cells can reach a given point. The crater profile
   is a bowl with a raised rim and an ejecta blanket that falls smoothly to exactly 0 at 2 radii (the code comment
   points out this must be continuous and end by 2r, because the search covers only about 2.1 radii). Most craters are
   old, shallow and eroded; fresh ones add bright ejecta to the albedo.
4. *Roughness*: up to 22 further octaves down to the requested minimum wavelength (hills, ridges, then rubble).

A parameter `minWave` lets coarse tiles skip fine octaves; the sim uses `FINEST = 4 m`. A test in `tests/sim.test.js` ("terrain is continuous") checks that
the function has no cliffs between 5 m samples.

**Level of detail** (`render/landscape.js`). Each landable body has a cube-sphere quadtree: each tile is
33 × 33 vertices with skirts (to hide cracks), split when the camera is within K tile edges (K = 2.2 to 2.6 by
quality preset), down to a finest vertex spacing of 7 m (high), 14 m (medium) or 21 m (low). A parent tile keeps
drawing until its four children are ready (no holes); terrain takes over from the planet sphere inside 3.6 radii with
a dithered cross-fade. Tiles are built in web workers; geometry is float32 relative to the tile centre.

### 3.6 Asteroids

**Plain point.** Every asteroid field is *infinite and has no storage*: the rocks are a pure function of the field
seed and a grid cell index. Ask for the rocks in any region and you always get the same ones, so the physics and
the renderer agree without sharing any memory.

**Generation** (`asteroids.js`). Each field has a frame: centre, and an orthonormal basis. Rocks live in field-local
coordinates on a 3D grid (2D for rings) per "octave" of rock size. For one cell (ix, iy, iz) in octave `oi`:

1. `h = hashCell(seed, oi, ix, iy, iz)`: a 32-bit integer hash, built from the finaliser
   `h ^= h>>>16; h *= 0x7feb352d; h ^= h>>>15; h *= 0x846ca68b; h ^= h>>>16` applied between mixing steps.
2. A mulberry32 pseudo-random generator is seeded with `h`.
3. The expected count is `perCell × density(field, cellCentre)`; the integer count is floor(e) plus a Bernoulli trial
   on the fraction.
4. Each rock gets a uniform position inside the cell and a radius `r = rMin · (rMax/rMin)^(u^2.2)` (`u` uniform in
   [0,1]), which skews strongly to small rocks with few large ones (the shape of a size distribution that falls with size).
5. A rock is kept only if it is inside the field's shape.

`density()` shapes the field: clusters use `(1 − s²)^1.5 × (0.35 + noise)` where `s` is the fraction of the radius
(dense core, soft edge, clumpy); belts thin towards their edges and faces with large-scale noise; rings use radial
bands ("ringlets") with the gap regions at 3 % density.

Profiles (`FIELD_PROFILES`):

| Profile | Drive cap | Octave | Cell (km) | Rocks per cell | Radius range (km) | Draw distance (km) |
|---|---|---|---|---|---|---|
| cluster | 120 km/s | fine | 40 | 2.1 | 0.25 to 4 | 340 |
| | | coarse | 1,500 | 0.5 | 8 to 45 | 9,000 |
| belt (ambient) | none; no collision above 3,000 km/s | | 900 | 0.5 | 1.5 to 30 | 7,000 |
| ring (Saturn) | 12 km/s | fine | 2.5 | 1.5 | 0.01 to 0.25 | 45 |
| | | coarse | 30 | 0.8 | 0.3 to 1.6 | 400 |

Back-of-envelope: a belt cluster of radius 8,000 km contains on the order of 10⁷ rocks of the fine octave
(mean density about 8×10⁻⁶ rocks/km³, so spacing about 50 km), none of them stored.

**Collision: swept sphere** (`sweep`). The ship moves up to 120 km/s in a cluster (and far faster in an open belt);
one sim step is up to 1/60 s, i.e. 2 km per step against rocks of 0.25 to 45 km radius and a ship radius of
0.035 km. Testing the position only at the end of each step would let the ship pass through a rock in a single step
("tunnelling"). So the test is on the whole segment: each rock is inflated by the ship radius `R = r + pad`, and the
ray `p0 + t·d`, t ∈ [0, 1], is intersected with that sphere. With `m = p0 − centre`, `c = |m|² − R²`, `b = m·d`,
`dd = |d|²`: if `c ≤ 0` the ship already touches (t = 0); if `b ≥ 0` it is moving away; otherwise
`disc = b² − dd·c` and `t = (−b − √disc)/dd`, accepted if `0 ≤ t ≤ 1`. The earliest hit across all candidate rocks
(from the cells overlapping the padded bounding box of the segment) wins. Because the maths is exact for a straight
segment, there is no speed at which the ship can tunnel, up to the explicit cut-off below.

**Response** (`cruiseStep`): the ship is placed at the contact point (clear of the rock by 2 m), its direction
is reflected with a factor of 1.6 on the inbound component (`velDir −= 1.6 (v·n) n`), its speed is multiplied by
`IMPACT_KEEP = 0.3`, a random tumble is added to the angular rates, and a 0.6 s cooldown stops a grazing contact from
stacking penalties. This is not conserving momentum or energy; it is a gameplay penalty.

**Deliberate exceptions.**

- *Open belts*: above `sweepMaxSpeed = 3,000 km/s` the ship ignores the ambient belt's rocks ("passed in a blur"). The
  clusters, not the open belt, are where the dodging happens.
- *Density*: the ambient main belt has 0.5 rocks per 900 km cell times a density factor of about 0.25 to 1.25
  (the 0.25 + noise term, tapered to the edges): a rough mean spacing of 1,000 to 2,000 km. The real main belt's mean
  spacing is of the order of 10⁶ km (the figure the code comment gives; roughly 10⁶ asteroids spread over the belt's
  volume gives a few 10⁶ km). So the game's open belt is on the order of 10⁸ to 10⁹ times denser by volume than reality
  (the ratio of spacings, cubed). This is intentional and the comment says so.
- *Saturn's rings*: the game's ring sheet is ±0.8 km thick and has boulders from 10 m to 1.6 km in radius.
  NASA gives the real rings as generally about 10 m thick, made of particles "from smaller than a grain of sand to as
  large as mountains" ([NASA Cassini](https://science.nasa.gov/mission/cassini/science/rings/)). So the game's rings
  are roughly 100 times thicker and much coarser than the real ones, scaled for visibility and play.

### 3.7 Weapon: plasma bolts

**Plain point.** The weapon fires real projectiles that move through the same sim as the ship. They carry the ship's
velocity, and each step is swept-tested against rocks, so nothing you shoot can tunnel through a rock however fast it
moves.

**Kinematics** (`spawnBolt`). A bolt's velocity is

    v_bolt = v_ship + (forward direction) × muzzle speed

with muzzle speed `BOLT_SPEED = 250 km/s` for a normal bolt and `HEAVY_SPEED = 220 km/s` for a heavy one. This
is plain Galilean (classical) addition. It is exact for speeds ≪ *c* and is what the game uses everywhere; it is
meaningless at supercruise speeds of 10⁷ *c* and above, so the code deliberately gives up on collision tests there:

- Bolt lifetimes: `BOLT_LIFE = 0.4 s` (range 100 km relative to the ship) and `HEAVY_LIFE = 0.5 s` (110 km).
- Collision radius: `BOLT_R = 0.08 km`, `HEAVY_R = 0.4 km`.
- Every sim step (substep ≤ 1/60 s, which at 250 km/s is a 4.2 km move) each bolt is swept-sphere tested (`sweep`, the
  same routine as the ship) against rocks in nearby fields, with its own radius as padding, and sampled against the
  ground of landable bodies every ≤ 0.25 km along the segment (up to 24 samples). The first hit ends the bolt.
- **Bolts whose absolute speed exceeds `BOLT_SWEEP_MAX = 3,000 km/s`** (any shot fired at high supercruise) skip all
  collision tests and just fly until they expire.
- Bolts exist only in the session (not saved).

**Damage.** A normal bolt hits a rock of radius *r* ≤ `LASER_MAX_R = 5 km` for one hit. A rock needs

    hits = max(1, ceil(r² / 6))        (pulsesFor)

hits to break: a 1 km rock takes 1, 3 km takes 2, 5 km takes 5. Damage is remembered per rock for the session. Rocks
above 5 km radius are immune to normal bolts.

**Heavy shot.** Hold the trigger: after `CHARGE_DELAY = 0.3 s` the charge builds to full over `CHARGE_TIME = 1.0 s`.
Releasing with at least `CHARGE_MIN = 0.25` fires a heavy bolt (220 km/s, 0.5 s life, 0.4 km radius). It destroys any
rock up to `HEAVY_MAX_R = 15 km` outright. On any hit it also **splashes** `HEAVY_SPLASH = 3` damage to every other
rock of ≤ 5 km radius whose surface lies within `HEAVY_BLAST = 4 km` of the destroyed rock's surface (or of the impact
point, for a rock too big to break). After a heavy shot the weapon cannot charge again for `HEAVY_COOLDOWN = 1.5 s`.

**Heat** (`fireLaser`). Each bolt adds `LASER_PULSE_HEAT = 0.15`; a heavy shot adds `HEAVY_HEAT = 0.35`. Heat drains at
`LASER_COOL_RATE = 0.3 /s`. At full heat (1.0) the weapon locks out until it has cooled to `LASER_RESUME = 0.35`.
Minimum interval between bolts is `LASER_COOLDOWN = 0.2 s`; one bolt per trigger press (not auto-fire). Mashing the trigger
at the maximum 5 bolts/s adds heat at 0.75/s and loses 0.3/s, so it overheats in about 2.2 s; a sustained rate of
2 bolts/s is balanced (0.3 added, 0.3 shed), as the code comment says.

The HUD lock ring uses `LASER_RANGE = 60 km` to look ahead; that is only the sight, not the weapon's range.

Not modelled: bolt drop, recoil, any plasma physics; no collision with planets or moons in cruise (only rocks and
the ground of landable bodies).

### 3.8 Lighting and rendering

- **The nearest star is the light.** `render/stars.js` picks the nearest catalogue star and lights the scene from it,
  so near Proxima the light is red and dim; near the Sun it is white.
- **Star colour from temperature.** `render/util.js` `tempToRGB` uses Tanner Helland's well-known curve fit to
  blackbody colour for 1,000 to 40,000 K. It is an approximation to a blackbody locus, not a physically computed
  spectrum, and the colour is mixed 35 % toward white for the light.
- **Brightness is not inverse-square.** Real flux falls as L/d². The game uses the compressed
  `irradiance = 0.9 × (L/d²)^0.12`, "so the scene is pleasant from Mercury to Neptune" (code comment); at Neptune
  the real flux is 1/900 of Earth's, the game's is about 44 % of the value at 1 AU. The *sprite brightness* of distant
  stars does use the log of the true flux `log₁₀(L/d²)`, so a star's glare reflects its real luminosity and distance.
- **Stars resolve into discs** (photosphere shader with granulation, spots on cool stars, and a corona) once their
  apparent radius exceeds 2.5 pixels; otherwise they are glare sprites.
- **The background is procedural, not a star catalogue.** The ~26,000 background stars are random (seeded), more
  concentrated towards the galactic plane, with random temperatures. The Milky Way is a procedural noise shader, but
  its orientation is real: it is built in the galactic frame using the standard direction of the galactic centre
  (RA 266.4°, Dec −28.94°) and north galactic pole (RA 192.86°, Dec +27.13°). It is a sky at infinity and does
  not change as you travel, so from Kepler-452 you see the same background (only the 18 catalogue stars and the Sun,
  which are placed in real 3D, move correctly). Positions of the 18 real stars are exact; the faint stars are not
  real stars.
- **Planets** are drawn by one shader with per-"kind" surface models (rocky, gas giant, ice, etc.) from the table's
  colours; they are not textures from real imagery. Gas giants, rings and atmospheres are rendered with a procedural
  look. Planets are shaded by the host star's direction. There are no eclipses or planet-cast shadows (only the ship's
  shadow in low hover and baked sun shadows on terrain).
- **Output**: ACES filmic tone mapping, bloom, FXAA/MSAA by quality preset, adaptive resolution by GPU time.

---

## 4. Departures from reality (consolidated)

Only what is true of this code.

**Faster-than-light travel and no relativity.** The drive exceeds *c* by up to ~10¹⁰ with no time dilation, no
relativistic aberration or Doppler shift, no light-travel delay. It is by design: a 1,800 ly trip in about a minute.

**Non-Newtonian drive.** Speed grows exponentially while thrust is held and is capped by distance to the nearest
surface (`MIN_CAP + d/WELL_TIME`). No mass, momentum, fuel or delta-v. The ship brakes itself on approach.

**No dynamics of the universe.** Planets, moons and stars are **static**: there is no orbital motion, no passage of
in-game time, and no game calendar. Planet positions are a snapshot at `GAME_EPOCH` (2026-11-27). Stars have no proper
motion (e.g. Barnard's Star's real proper motion is about 10.4 arcseconds per year, the largest of any star ([NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/overview/Barnard%20star)); Proxima and Alpha Centauri keep their
J2000 relative positions).

**Orbits are simplified.** Circular, in the ecliptic, with the mean longitude used as the true longitude (angular error
up to ~2e radians: ~24° for Mercury, ~11° for Mars). No eccentricity in distance, no inclination. Moons and exoplanets
are at hash-derived angles; exoplanet orbit planes are random unless the system transits. Triton's retrograde,
inclined orbit is replaced by an equatorial plane.

**Exoplanet bodies are partly invented.** Real: star distance/direction/temperature/luminosity/radius and each
planet's semi-major axis. Invented or assumed: orbital phase, orbit tilt (non-transiting), rotation, appearance,
atmosphere, and the radius of every planet where only a minimum mass is known. A few catalogue entries are
candidates or mixed-vintage values (Tau Ceti e and f, Kepler-22 b, and the orbit of "Barnard b"; see section 2.2). Surface gravity assumes Earth's mean
density. Many multiple-star systems are shown as one star: Alpha Centauri A only (not B), Sirius A only (not the white
dwarf B), 55 Cancri A only.

**No gravity except in hover mode.** Gravity of bodies does not act on the ship in cruise; in hover it is a constant
real surface value. Landable bodies are frozen (no spin, no day/night). Thrust-to-weight is far higher than any
real lander (40 m/s² authority).

**Atmospheres.** Only airless or nearly airless bodies are landable. Earth, Venus, Mars and Titan are not (atmospheric landings are not supported). Atmosphere shells are visual only.

**Terrain is procedural**, not real topography (section 3.5).

**Asteroid and debris fields are dense on purpose.** The real populations are placed correctly, but densities are
hugely higher than real (≈10⁸ to 10⁹ times for the open belt). Rock collisions give up above 3,000 km/s in the open
belts. Saturn's ring thickness and boulder size are greatly exaggerated. Collision response is not momentum-conserving.

**Weapon.** Galilean velocity addition; bolts above 3,000 km/s absolute speed do not collide; heat, damage and
cooldowns are gameplay numbers.

**Lighting.** Compressed irradiance (exponent 0.12), blackbody-ish colour from a curve fit, no eclipses, background
stars are procedural.

**Rendering of scale.** Objects beyond 5×10⁸ km are pulled towards the camera, preserving angular size and depth order, so
what you see on screen has the right angles but not the true render-space distances.

**Time units.** Rotation uses wall-clock seconds at real periods for display only.

---

## Appendix: Reproducing the numbers

The tables come from importing the game's pure modules (`data.js`, `sim.js`, `terrain.js`) into Node; nothing needs
installing. The simulation is deterministic, so the travel times above repeat exactly. From the repository root:

```sh
node --input-type=module -e '
import { BODY_BY_ID, C_KM_S } from "./public/js/data.js";
import { newGame, step } from "./public/js/sim.js";
const idle = { pitch: 0, yaw: 0, roll: 0, thrust: false, brake: false, boost: false, stop: false, align: false };
for (const id of ["moon", "mars", "saturn", "proxima-b", "kepler-452-b"]) {
  const s = newGame(); s.targetId = id;
  let t = 0, peak = 0;
  for (;;) {
    const ev = step(s, { ...idle, thrust: true, boost: true, align: true }, 1 / 60);
    t += 1 / 60; peak = Math.max(peak, s.ship.speed);
    if (ev.arrived.some((b) => b.id === id) || t > 300) break;
  }
  console.log(id, t.toFixed(1) + " s", "peak " + (peak / C_KM_S).toExponential(2) + " c");
}'
```

Set `boost: false` for the "not boosted" column. Body ids are the lower-cased, hyphenated names (`BODY_BY_ID`). The
landing timings use the same loop with `hoverStep` active: start 29 km above a landable body (see `overMoon` in
`tests/sim.test.js`), hold descend, and read the elapsed time and vertical speed at touchdown. Positions, gravity and
hover ranges are read from `BODIES`, `FIELDS`, `gravityOf` and `hoverAlt`. The test suite (`npm test`) covers the flight
model, landing, saves, asteroids, terrain continuity and the weapon.

## Sources

- JPL, [Approximate positions of the planets](https://ssd.jpl.nasa.gov/planets/approx_pos.html) (orbital elements, eccentricities).
- NASA NSSDC, [Pluto fact sheet](https://nssdc.gsfc.nasa.gov/planetary/factsheet/plutofact.html) (eccentricity 0.2488);
  [Neptunian satellite fact sheet](https://nssdc.gsfc.nasa.gov/planetary/factsheet/neptuniansatfact.html) (Triton inclination);
  [Saturnian rings fact sheet](https://nssdc.gsfc.nasa.gov/planetary/factsheet/satringfact.html) (ring and gap radii);
  [Apollo 11 LM](https://nssdc.gsfc.nasa.gov/nmc/spacecraft/display.action?id=1969-059C) (vehicle mass).
- NASA, [Saturn's rings (Cassini)](https://science.nasa.gov/mission/cassini/science/rings/): thickness and particle sizes.
- NASA, [Voyager 1](https://science.nasa.gov/mission/voyager/voyager-1/): speed relative to the Sun, about 17 km/s.
- NASA, [Parker Solar Probe closest pass](https://science.nasa.gov/missions/parker-solar-probe/nasas-parker-solar-probe-makes-history-with-closest-pass-to-sun/): 430,000 mph on 24 December 2024.
- Smithsonian NASM, [Apollo LM descent engine](https://airandspace.si.edu/collection-objects/rocket-engine-liquid-fuel-apollo-lunar-module-descent-engine/nasm_A19720824000).
- NASA, [Apollo 11 LM touchdown dynamics](https://ntrs.nasa.gov/api/citations/20260001760/downloads/Apollo%2011%20LM%20Touchdown%20Dynamics%20VnV%20HLS.pdf)
  and [TN D-6850, LM landing gear](https://www.nasa.gov/wp-content/uploads/static/history/alsj/tnD6850LMLandingGearSubsytem.pdf).
- [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/): planet radii, semi-major axes, system distances
  and proper motion (queried through its TAP service).
- Borucki et al. 2012, [Kepler-22b: a 2.4 Earth-radius planet in the habitable zone](https://arxiv.org/abs/1112.1640);
  Bonomo et al. 2023, [A&A 677, A33](https://ui.adsabs.harvard.edu/abs/2023A&A...677A..33B) (revised Kepler-22 b radius);
  Jenkins et al. 2015, [AJ 150, 56](https://ui.adsabs.harvard.edu/abs/2015AJ....150...56J) (Kepler-452 b).
- Basant et al. 2025, [Barnard's Star planets](https://arxiv.org/abs/2503.08095); Feng et al. 2017, [Four planet candidates around tau Ceti](https://arxiv.org/abs/1708.02051);
  González Hernández et al. 2024, the first Barnard's Star planet (the archive's Barnard b).
- ESA, [Newly discovered asteroid just second of its kind](https://www.esa.int/Space_Safety/Planetary_Defence/Newly_discovered_asteroid_just_second_of_its_kind) (Earth trojans at L4).
- Slíz-Balogh et al. 2018, [MNRAS, Kordylewski dust cloud](https://doi.org/10.1093/mnras/sty2630).
- Kervella et al. 2017, [Proxima's orbit around Alpha Centauri](https://arxiv.org/abs/1611.03495).
- Backman et al. 2009, [Epsilon Eridani's planetary debris disk](https://arxiv.org/abs/0810.4564);
  Lawler et al. 2014, [The debris disc of solar analogue tau Ceti](https://arxiv.org/abs/1408.2791).
- Mamajek et al. 2015, [IAU 2015 Resolution B3, nominal conversion constants](https://arxiv.org/abs/1510.07674) (solar radius).
