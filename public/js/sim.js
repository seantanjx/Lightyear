// Flight model and save format. Pure functions, no DOM: tested with `node --test`.
//
// Position: the ship stores `sys` (id of the star system it is in) and `pos`, its float64
// offset from that star, like the bodies (see data.js on precision). It rebases to whichever
// star is nearest, so local coordinates near any planet stay small and exact.
//
// Drive: "well-limited" cruise. Holding thrust multiplies speed every second (boost
// multiplies much faster), so a ship goes from km/s to millions of c in seconds. Speed is
// capped by distance to the nearest surface (cap = MIN_CAP + d / WELL_TIME): you can never
// cover more than 1/WELL_TIME of the gap to anything per second. That makes 1800 ly
// crossable in about a minute, slows the ship on approach without manual braking, and
// stops it tunnelling through a planet. Asteroid fields count too: their boundary is a
// surface, and inside one the drive is held to the field's cap so rocks stay dodgeable.
//
// Attitude: pitch/yaw/roll inputs set target body rates; the actual rates follow with a
// short lag (rotational inertia). The velocity direction trails the nose slightly (flight
// assist), which gives drift in turns and lets impacts knock the ship off line.

import { add, dot, FORWARD, len, norm, qaxis, qconj, qfromTo, qmul, qnorm, qrot, scale, sub, UP } from "./vec.js";
import { BODIES, BODY_BY_ID, eclToWorld, FIELDS, STAR_LIST } from "./data.js";
import { dirFromFieldLocal, fieldCap, fieldDistance, fromFieldLocal, maxRockRadius, rockKey, sweep, toFieldLocal } from "./asteroids.js";

export const SCHEMA_VERSION = 2;

// Drive
export const THRUST_BASE = 6; // km/s^2: the additive floor of the multiplier near zero speed
export const THRUST_GROWTH = 3.5; // speed multiplier per second of thrust
export const BOOST_BASE = 40;
export const BOOST_GROWTH = 25; // with boost held
export const BRAKE_DECAY = 0.08; // speed multiplier per second of braking
export const STOP_DECAY = 1e-4; // all-stop
export const STOP_BELOW = 0.02; // km/s: braking below this stops the ship
export const MIN_CAP = 5; // km/s: speed limit right at a surface
export const WELL_TIME = 1.0; // s
export const ARRIVAL_RADII = 4; // arrived when within this many body radii of the centre
export const ARRIVAL_MIN_KM = 8000;

// Attitude
export const MAX_RATE = { pitch: 1.1, yaw: 0.8, roll: 1.9 }; // rad/s
export const RATE_TAU = 0.2; // s: rotational inertia
export const ASSIST_TAU = 0.3; // s: velocity direction follows the nose
export const ALIGN_GAIN = 2.5; // auto-align: rate input per rad of error

// Collisions
export const SHIP_RADIUS = 0.035; // km (a ~60 m ship)
export const IMPACT_KEEP = 0.3; // fraction of speed kept after hitting a rock
export const IMPACT_COOLDOWN = 0.6; // s: grazing the same rock doesn't stack penalties
const MAX_ROCK = Math.max(...FIELDS.map(maxRockRadius)); // collision search margin

// Mining laser: a hitscan beam from the nose. Continuous fire builds heat; at full heat it
// shuts off until it has cooled to LASER_RESUME. A rock takes laserTime(r) seconds of beam to
// break up (progress is kept while it stays the target), so pebbles pop and km-sized rocks
// need a burst or two. Rocks above LASER_MAX_R (the giants) are too massive to break.
export const LASER_RANGE = 60; // km
export const LASER_HEAT_TIME = 4; // s of continuous fire from cold to overheat
export const LASER_COOL_TIME = 2.5; // s from full heat to cold
export const LASER_RESUME = 0.35; // heat level at which an overheated laser comes back
export const LASER_MAX_R = 5; // km
export const laserTime = (r) => 0.25 + 0.3 * r * r; // s

// --- geometry --------------------------------------------------------------------

const starAbs = (sys) => BODY_BY_ID[sys].abs;

// Vector from the ship to a point given in some system's local frame, exact when the
// systems match (the usual case near anything you can see).
export function relFrom(ship, sys, local) {
  const d = sub(local, ship.pos);
  if (sys === ship.sys) return d;
  return add(sub(starAbs(sys), starAbs(ship.sys)), d);
}
export const relTo = (ship, body) => relFrom(ship, body.sys, body.local);

export function surfaceDistance(ship, body) {
  return Math.max(0, len(relTo(ship, body)) - body.radius);
}

export const forwardOf = (ship) => qrot(ship.quat, FORWARD);
export const upOf = (ship) => qrot(ship.quat, UP);

// Body-frame direction to a world-space vector: [right, up, back] components of the unit vector.
const toBody = (ship, v) => qrot(qconj(ship.quat), norm(v));

// Angle (rad) between the nose and the body.
export function angleTo(ship, body) {
  return Math.acos(Math.max(-1, Math.min(1, dot(forwardOf(ship), norm(relTo(ship, body))))));
}

export function nearestBody(ship, bodies = BODIES) {
  let best = null;
  let bestD = Infinity;
  for (const b of bodies) {
    const d = surfaceDistance(ship, b);
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }
  return { body: best, distance: bestD };
}

// Fields in the ship's system with their boundary distance (negative = inside), nearest first.
export function fieldsNear(ship, maxDist = Infinity) {
  const out = [];
  for (const f of FIELDS) {
    if (f.sys !== ship.sys) continue;
    const d = fieldDistance(f, toFieldLocal(f, ship.pos));
    if (d <= maxDist) out.push({ field: f, distance: d });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

export function speedCap(ship, bodies = BODIES) {
  let cap = MIN_CAP + nearestBody(ship, bodies).distance / WELL_TIME;
  for (const { field, distance } of fieldsNear(ship, cap * WELL_TIME)) {
    cap = Math.min(cap, fieldCap(field) + Math.max(0, distance) / WELL_TIME);
  }
  return cap;
}

export function arrivalRadius(body) {
  return Math.max(body.radius * ARRIVAL_RADII, body.radius + ARRIVAL_MIN_KM);
}

// Rebase the ship onto the nearest star's frame (keeps local coordinates small).
function rebase(ship) {
  const abs = add(starAbs(ship.sys), ship.pos);
  let best = ship.sys;
  let bestD = len(ship.pos);
  for (const s of STAR_LIST) {
    const d = len(sub(abs, s.abs));
    if (d < bestD * 0.999) {
      bestD = d;
      best = s.id;
    }
  }
  if (best !== ship.sys) {
    ship.pos = add(sub(starAbs(ship.sys), starAbs(best)), ship.pos);
    ship.sys = best;
  }
}

// Orientation whose nose points along `fwd` with `up` as close as possible to `upHint`.
export function lookQuat(fwd, upHint) {
  const q1 = qfromTo(FORWARD, norm(fwd));
  const curUp = qrot(q1, UP);
  const f = norm(fwd);
  const want = norm(sub(upHint, scale(f, dot(upHint, f))));
  if (len(want) < 1e-9) return q1;
  const ang = Math.atan2(dot(f, [curUp[1] * want[2] - curUp[2] * want[1], curUp[2] * want[0] - curUp[0] * want[2], curUp[0] * want[1] - curUp[1] * want[0]]), dot(curUp, want));
  return qnorm(qmul(qaxis(f, ang), q1));
}

// --- state -----------------------------------------------------------------------

export function newGame() {
  const earth = BODY_BY_ID.earth;
  // 3,000 km above the day side, Earth below. From that height the horizon dips 47°, so
  // the nose starts pitched 40° down along the orbit to put Earth in the opening shot.
  const toSun = norm(scale(earth.local, -1));
  const pos = add(earth.local, scale(toSun, earth.radius + 3000));
  const along = norm([toSun[2], 0, -toSun[0]]); // tangent in the ecliptic
  const dip = 40 * (Math.PI / 180);
  const fwd = add(scale(along, Math.cos(dip)), scale(toSun, -Math.sin(dip)));
  const quat = lookQuat(fwd, toSun);
  return {
    ship: newShip("sun", pos, quat),
    targetId: "moon",
    visited: new Set(["earth"]),
    stats: { distanceKm: 0, playSeconds: 0, impacts: 0, rocksDestroyed: 0 },
    settings: { camera: "third" },
    ...sessionState(),
  };
}

// Per-session state that is not saved: destroyed rocks (fields are deterministic, so they
// reform on reload, like drifting debris) and the laser.
function sessionState() {
  return {
    destroyed: new Set(),
    laser: { firing: false, heat: 0, overheated: false, hit: null, progress: 0, targetKey: null },
  };
}

function newShip(sys, pos, quat, speed = 0) {
  return {
    sys, pos, quat, speed,
    velDir: qrot(quat, FORWARD),
    rates: [0, 0, 0], // body-frame angular velocity (rad/s) about x (pitch), y (yaw), z (roll)
    limited: false,
    cap: Infinity,
    hitCooldown: 0,
    field: null, // id of the asteroid field the ship is inside
  };
}

// Direction auto-align steers along: straight at the target, unless a body is in the way,
// in which case aim past that body's limb with some margin.
export function alignVector(ship, target, bodies = BODIES) {
  const t = relTo(ship, target);
  const tl = len(t);
  const u = scale(t, 1 / tl);
  let blocker = null;
  let bestAlong = Infinity;
  for (const b of bodies) {
    if (b === target) continue;
    const r = relTo(ship, b);
    const along = dot(r, u);
    if (along <= 0 || along >= tl) continue;
    const perp = len(sub(r, scale(u, along)));
    if (perp < b.radius * 1.3 && along < bestAlong) {
      bestAlong = along;
      blocker = { r, along, b };
    }
  }
  if (!blocker) return t;
  const { r, along, b } = blocker;
  let side = sub(scale(u, along), r); // from the blocker's centre towards the line of sight
  if (len(side) < 1e-6 * b.radius) side = upOf(ship);
  return add(r, scale(norm(side), b.radius * 1.6));
}

const clamp1 = (v) => Math.max(-1, Math.min(1, v || 0));

// Advance the simulation by dt seconds.
// input: { pitch, yaw, roll } in -1..1 (pitch + = nose up, yaw + = nose right, roll + = right
// wing down), and booleans { thrust, brake, boost, stop, align, fire }.
// Returns { arrived: [body], impacts: [{ field, rock, speedBefore, speedAfter }],
//           destroyed: [{ field, rock }] }.
export function step(state, input, dt, bodies = BODIES) {
  const ship = state.ship;
  const events = { arrived: [], impacts: [], destroyed: [] };
  if (!state.destroyed) Object.assign(state, sessionState());

  // --- attitude
  let pitch = clamp1(input.pitch);
  let yaw = clamp1(input.yaw);
  const roll = clamp1(input.roll);
  const target = BODY_BY_ID[state.targetId];
  if (input.align && target && Math.abs(pitch) < 0.05 && Math.abs(yaw) < 0.05) {
    const d = toBody(ship, alignVector(ship, target, bodies)); // [right, up, back]
    const yawErr = Math.atan2(d[0], -d[2]);
    const pitchErr = Math.atan2(d[1], Math.hypot(d[0], d[2]));
    yaw = clamp1(yawErr * ALIGN_GAIN);
    pitch = clamp1(pitchErr * ALIGN_GAIN);
  }
  const want = [pitch * MAX_RATE.pitch, -yaw * MAX_RATE.yaw, -roll * MAX_RATE.roll];
  const k = 1 - Math.exp(-dt / RATE_TAU);
  for (let i = 0; i < 3; i++) ship.rates[i] += (want[i] - ship.rates[i]) * k;
  const w = len(ship.rates);
  if (w > 1e-9) ship.quat = qnorm(qmul(ship.quat, qaxis(ship.rates, w * dt)));
  const fwd = forwardOf(ship);
  ship.velDir = norm(add(ship.velDir, scale(sub(fwd, ship.velDir), 1 - Math.exp(-dt / ASSIST_TAU))));
  if (len(ship.velDir) < 0.5) ship.velDir = fwd;

  // --- speed
  if (input.stop) {
    ship.speed *= STOP_DECAY ** dt;
    if (ship.speed < STOP_BELOW) ship.speed = 0;
  } else if (input.thrust && !input.brake) {
    const [base, growth] = input.boost ? [BOOST_BASE, BOOST_GROWTH] : [THRUST_BASE, THRUST_GROWTH];
    ship.speed = Math.max(ship.speed + base * dt, ship.speed * growth ** dt);
  } else if (input.brake && !input.thrust) {
    ship.speed *= BRAKE_DECAY ** dt;
    if (ship.speed < STOP_BELOW) ship.speed = 0;
  }
  ship.cap = speedCap(ship, bodies);
  ship.limited = ship.speed > ship.cap;
  if (ship.limited) ship.speed = ship.cap;

  // --- move, with rock collisions
  const p0 = ship.pos;
  let p1 = add(p0, scale(ship.velDir, ship.speed * dt));
  ship.hitCooldown = Math.max(0, ship.hitCooldown - dt);
  ship.field = null;
  for (const { field, distance } of fieldsNear(ship, ship.speed * dt + MAX_ROCK + SHIP_RADIUS)) {
    if (distance < 0) ship.field = ship.field ?? field.id;
    const hit = sweep(field, toFieldLocal(field, p0), toFieldLocal(field, p1), SHIP_RADIUS, state.destroyed);
    if (!hit) continue;
    const { rock, normal } = hit;
    const n = dirFromFieldLocal(field, normal);
    // Stop at the contact point, pushed just clear of the rock.
    const centre = fromFieldLocal(field, [rock.x, rock.y, rock.z]);
    p1 = add(centre, scale(n, rock.r + SHIP_RADIUS + 0.002));
    // Glance off: reflect the velocity's inbound component, then tumble a little.
    const vn = dot(ship.velDir, n);
    if (vn < 0) ship.velDir = norm(sub(ship.velDir, scale(n, 1.6 * vn)));
    if (ship.hitCooldown === 0) {
      const before = ship.speed;
      ship.speed *= IMPACT_KEEP;
      ship.hitCooldown = IMPACT_COOLDOWN;
      const spin = (rock.seed % 1000) / 1000 - 0.5;
      ship.rates[0] += 1.2 * spin;
      ship.rates[1] += 0.8 * (((rock.seed >>> 10) % 1000) / 1000 - 0.5);
      ship.rates[2] += 2.0 * spin;
      state.stats.impacts = (state.stats.impacts ?? 0) + 1;
      events.impacts.push({ field, rock, speedBefore: before, speedAfter: ship.speed });
    }
    break;
  }
  const moved = len(sub(p1, p0));
  ship.pos = p1;
  state.stats.distanceKm += moved;
  state.stats.playSeconds += dt;

  // --- bodies: no passing through surfaces; arrivals
  for (const b of bodies) {
    const r = relTo(ship, b);
    const d = len(r);
    const floor = b.radius * 1.002 + SHIP_RADIUS;
    if (d < floor) {
      // Hit the surface: slide around it instead of passing through.
      const out = d > 0 ? scale(r, -1 / d) : upOf(ship);
      ship.pos = add(ship.pos, scale(out, floor - d));
      const vn = dot(ship.velDir, out);
      if (vn < 0) ship.velDir = norm(sub(ship.velDir, scale(out, vn)));
    }
    if (d < arrivalRadius(b) && !state.visited.has(b.id)) {
      state.visited.add(b.id);
      events.arrived.push(b);
    }
  }
  rebase(ship);
  fireLaser(state, !!input.fire, dt, events);
  return events;
}

// First rock along the nose within LASER_RANGE, or null:
// { field, rock, key, dist (km), point (world, ship-relative) }.
export function laserTarget(state) {
  const ship = state.ship;
  const fwd = forwardOf(ship);
  const end = add(ship.pos, scale(fwd, LASER_RANGE));
  let best = null;
  for (const { field } of fieldsNear(ship, LASER_RANGE + MAX_ROCK)) {
    const hit = sweep(field, toFieldLocal(field, ship.pos), toFieldLocal(field, end), 0, state.destroyed);
    if (hit && (!best || hit.t < best.t)) best = { ...hit, field };
  }
  if (!best) return null;
  const dist = best.t * LASER_RANGE;
  return { field: best.field, rock: best.rock, key: rockKey(best.field, best.rock), dist, point: scale(fwd, dist) };
}

function fireLaser(state, trigger, dt, events) {
  const L = state.laser;
  if (L.overheated && L.heat <= LASER_RESUME) L.overheated = false;
  L.firing = trigger && !L.overheated;
  if (!L.firing) {
    L.heat = Math.max(0, L.heat - dt / LASER_COOL_TIME);
    L.hit = null;
    return;
  }
  L.heat = Math.min(1, L.heat + dt / LASER_HEAT_TIME);
  if (L.heat >= 1) L.overheated = true;
  const hit = laserTarget(state);
  L.hit = hit;
  if (!hit) return;
  hit.breakable = hit.rock.r <= LASER_MAX_R;
  if (hit.key !== L.targetKey) {
    L.targetKey = hit.key;
    L.progress = 0;
  }
  if (!hit.breakable) return;
  L.progress += dt / laserTime(hit.rock.r);
  if (L.progress >= 1) {
    state.destroyed.add(hit.key);
    state.stats.rocksDestroyed = (state.stats.rocksDestroyed ?? 0) + 1;
    events.destroyed.push({ field: hit.field, rock: hit.rock });
    L.progress = 0;
    L.targetKey = null;
    L.hit = null;
  }
}

// --- saves -----------------------------------------------------------------------

export function toSave(state) {
  const { sys, pos, quat, speed } = state.ship;
  return {
    schema_version: SCHEMA_VERSION,
    saved_at: new Date().toISOString(),
    ship: { sys, pos: [...pos], quat: [...quat], speed },
    target_id: state.targetId,
    visited: [...state.visited],
    stats: {
      distance_km: state.stats.distanceKm, play_seconds: state.stats.playSeconds,
      impacts: state.stats.impacts ?? 0, rocks_destroyed: state.stats.rocksDestroyed ?? 0,
    },
    settings: { camera: state.settings?.camera === "first" ? "first" : "third" },
  };
}

const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const finiteVec = (v, n, fallback) => (Array.isArray(v) && v.length === n && v.every(Number.isFinite) ? [...v] : fallback);

function commonFromSave(save, fresh) {
  return {
    targetId: BODY_BY_ID[save.target_id] ? save.target_id : fresh.targetId,
    visited: new Set((save.visited ?? []).filter((id) => BODY_BY_ID[id])),
    stats: {
      distanceKm: finite(save.stats?.distance_km, 0),
      playSeconds: finite(save.stats?.play_seconds, 0),
      impacts: finite(save.stats?.impacts, 0),
      rocksDestroyed: finite(save.stats?.rocks_destroyed, 0),
    },
  };
}

// v1 was a flat 2D map (x, y in the ecliptic plane, stars placed by RA only). Its star
// positions don't exist in 3D, so place the ship at the same offset from whichever body it
// was nearest to in the v1 layout. Progress (visited, stats, target) carries over intact.
export function migrateV1(save) {
  const fresh = newGame();
  const s = save.ship ?? {};
  const x = finite(s.x, NaN);
  const y = finite(s.y, NaN);
  const common = commonFromSave(save, fresh);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { ...fresh, ...common };
  let best = null;
  let bestD = Infinity;
  for (const b of BODIES) {
    if (!b.legacy) continue;
    const d = Math.hypot(x - b.legacy[0], y - b.legacy[1]) - b.radius;
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }
  let off = eclToWorld([x - best.legacy[0], y - best.legacy[1], 0]);
  const minOff = best.radius + 3000;
  if (len(off) < minOff) off = scale(len(off) > 0 ? norm(off) : [1, 0, 0], minOff);
  const h = finite(s.heading, 0);
  const quat = lookQuat(eclToWorld([Math.cos(h), Math.sin(h), 0]), [0, 1, 0]);
  const ship = newShip(best.sys, add(best.local, off), quat, Math.max(0, finite(s.speed, 0)));
  return { ...fresh, ...common, ship, ...sessionState() };
}

// Rebuild state from a save, tolerating missing or junk fields (falls back to a new game's).
export function fromSave(save) {
  const fresh = newGame();
  if (!save) return fresh;
  if (save.schema_version === 1) return migrateV1(save);
  if (save.schema_version !== SCHEMA_VERSION) return fresh;
  const s = save.ship ?? {};
  const sys = BODY_BY_ID[s.sys]?.type === "star" ? s.sys : fresh.ship.sys;
  const pos = finiteVec(s.pos, 3, null);
  const quat = finiteVec(s.quat, 4, null);
  const ship = pos && sys === s.sys
    ? newShip(sys, pos, quat && Math.hypot(...quat) > 0.5 ? qnorm(quat) : fresh.ship.quat, Math.max(0, finite(s.speed, 0)))
    : fresh.ship;
  return {
    ship,
    ...commonFromSave(save, fresh),
    settings: { camera: save.settings?.camera === "first" ? "first" : "third" },
    ...sessionState(),
  };
}

// Unknown future versions must not be overwritten by an older client (see main.js).
export const isNewerSchema = (save) => Number.isFinite(save?.schema_version) && save.schema_version > SCHEMA_VERSION;
