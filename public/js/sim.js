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
import { BODIES, BODY_BY_ID, eclToWorld, FIELD_BY_ID, FIELDS, STAR_LIST } from "./data.js";
import { gravityOf, groundBelow, LANDABLE, landable, reliefOf } from "./terrain.js";
import { dirFromFieldLocal, fieldCap, fieldDistance, fromFieldLocal, maxRockRadius, profileOf, rocksNear, rockKey, sweep, toFieldLocal } from "./asteroids.js";

export const SCHEMA_VERSION = 3;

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

// Plasma bolts. A press fires one bolt (a real projectile, `state.bolts`, session-only), at most one per
// LASER_COOLDOWN. Each bolt adds LASER_PULSE_HEAT; at full heat the weapon locks out until it has cooled to
// LASER_RESUME. Holding the trigger past CHARGE_DELAY charges a heavy shot (CHARGE_TIME to full); releasing with
// at least CHARGE_MIN charge fires it, and the heavy shot then needs HEAVY_COOLDOWN before it can charge again.
// A rock breaks after pulsesFor(r) bolt hits (damage is remembered per rock). Rocks above LASER_MAX_R are too
// massive for normal bolts; a heavy bolt breaks rocks up to HEAVY_MAX_R outright and shatters small ones nearby.
export const LASER_RANGE = 60; // km: how far ahead the HUD lock ring looks
export const LASER_COOLDOWN = 0.2; // s between bolts
export const LASER_PULSE_HEAT = 0.15; // heat per bolt: ~2 bolts/s is sustainable, mashing overheats in ~2.5 s
export const LASER_COOL_RATE = 0.3; // heat shed per second
export const LASER_RESUME = 0.35; // heat level at which an overheated weapon comes back
export const LASER_PULSE_TIME = 0.15; // s the muzzle stays lit (laser.firing)
export const LASER_MAX_R = 5; // km
export const BOLT_SPEED = 250; // km/s, relative to the ship
export const BOLT_LIFE = 0.4; // s
export const BOLT_R = 0.08; // km collision radius
export const HEAVY_SPEED = 220;
export const HEAVY_LIFE = 0.5;
export const HEAVY_R = 0.4;
export const HEAVY_HEAT = 0.35;
export const HEAVY_COOLDOWN = 1.5; // s
export const HEAVY_MAX_R = 15; // km: biggest rock a heavy bolt destroys
export const HEAVY_BLAST = 4; // km beyond the hit rock's surface
export const HEAVY_SPLASH = 3; // damage to small rocks inside the blast
export const CHARGE_DELAY = 0.3; // s of holding before charging starts
export const CHARGE_TIME = 1.0; // s from 0 to full charge
export const CHARGE_MIN = 0.25; // least charge that fires a heavy shot on release
export const BOLT_SWEEP_MAX = 3000; // km/s: faster bolts (supercruise) skip rock and ground tests and just expire
export const pulsesFor = (r) => (r > LASER_MAX_R ? Infinity : Math.max(1, Math.ceil((r * r) / 6 - 1e-9)));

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
  // Landable bodies: arrive at hover range slowly enough for the lander to take over.
  for (const b of LANDABLE) {
    if (b.sys !== ship.sys || !bodies.includes(b)) continue;
    const alt = len(relTo(ship, b)) - b.radius;
    if (alt < cap * WELL_TIME) cap = Math.min(cap, HOVER_ENTRY + Math.max(0, alt - hoverAlt(b)) / WELL_TIME);
  }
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
    landed: new Set(), // bodies the ship has touched down on (progress, saved)
    stats: { distanceKm: 0, playSeconds: 0, impacts: 0, rocksDestroyed: 0 },
    settings: { camera: "third" },
    ...sessionState(),
  };
}

// Per-session state that is not saved: destroyed rocks (fields are deterministic, so they
// reform on reload, like drifting debris), the weapon and the bolts in flight.
function sessionState() {
  return {
    destroyed: new Set(),
    laser: {
      firing: false, heat: 0, overheated: false, hit: null, progress: 0, cooldown: 0, shotAge: Infinity, trigger: false, damage: new Map(),
      hold: 0, charge: 0, heavyCooldown: 0, emitter: 0,
    },
    bolts: [], // { sys, pos (system-local km), vel (km/s), age, life, heavy, r, emitter }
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
    mode: "cruise", // "hover" near a landable surface
    vel: [0, 0, 0], // hover mode: world velocity (km/s)
    heading: null, // hover mode: horizontal nose direction (world unit vector)
    landed: null, // id of the body the ship is resting on
    surface: null, // hover mode: { body, alt, vs, hs, slope, landed } for the HUD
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
    if (b === target || b === target.body) continue;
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

// --- targets ---------------------------------------------------------------------------
//
// A target id is a body id or "field:<id>" for a debris cluster. targetOf resolves either to
// { id, kind: "body" | "field", name, sys, local, radius, body?, field? }; relTo works on it.
export const FIELD_TARGET = "field:";
export function targetOf(id) {
  const b = BODY_BY_ID[id];
  if (b) return { id, kind: "body", name: b.name, sys: b.sys, local: b.local, radius: b.radius, body: b };
  if (typeof id === "string" && id.startsWith(FIELD_TARGET)) {
    const f = FIELD_BY_ID[id.slice(FIELD_TARGET.length)];
    if (f && f.shape === "sphere") return { id, kind: "field", name: f.name, sys: f.sys, local: f.center, radius: f.radius, field: f };
  }
  return null;
}

// Advance the simulation by dt seconds.
// input: { pitch, yaw, roll } in -1..1 (pitch + = nose up, yaw + = nose right, roll + = right
// wing down), and booleans { thrust, brake, boost, stop, align, fire }.
// Returns { arrived: [body], impacts: [{ field, rock, speedBefore, speedAfter }],
//           destroyed: [{ field, rock }], touchdowns: [...], bolts: [{ heavy, emitter }] (fired this step),
//           boltHits: [{ point (ship-relative km), heavy, rock, field, destroyed, ground, r, sys, world, up }] }.
export function step(state, input, dt, bodies = BODIES) {
  const ship = state.ship;
  const events = { arrived: [], impacts: [], destroyed: [], touchdowns: [], bolts: [], boltHits: [] };
  if (!state.destroyed) Object.assign(state, sessionState());
  if (!state.landed) state.landed = new Set();

  state.stats.playSeconds += dt;
  ship.field = null;

  // Hover mode near a landable surface; cruise everywhere else.
  const lb = landingBody(ship, bodies);
  const ground = lb ? groundBelow(lb, scale(relTo(ship, lb), -1)) : null;
  if (ship.mode !== "hover" && ground && ground.alt < hoverAlt(lb)) enterHover(ship, ground);
  else if (ship.mode === "hover" && (!ground || ground.alt > hoverAlt(lb) * HOVER_EXIT)) leaveHover(ship);
  if (ship.mode === "hover") hoverStep(state, input, dt, events, ground);
  else cruiseStep(state, input, dt, events, bodies);
  ship.surface = ground && ship.mode === "hover" ? surfaceInfo(ship, ground) : null;

  // --- bodies: no passing through surfaces; arrivals
  for (const b of bodies) {
    const r = relTo(ship, b);
    const d = len(r);
    if (d < arrivalRadius(b) && !state.visited.has(b.id)) {
      state.visited.add(b.id);
      events.arrived.push(b);
    }
    // Landable bodies: hover mode owns the ground; in cruise, stay above the highest terrain.
    if (landable(b) && ship.mode === "hover") continue;
    const floor = landable(b) ? b.radius + reliefOf(b) * 1.5 : b.radius * 1.002 + SHIP_RADIUS;
    if (d < floor) {
      // Hit the surface: slide around it instead of passing through.
      const out = d > 0 ? scale(r, -1 / d) : upOf(ship);
      ship.pos = add(ship.pos, scale(out, floor - d));
      const vn = dot(ship.velDir, out);
      if (vn < 0) ship.velDir = norm(sub(ship.velDir, scale(out, vn)));
    }
  }
  rebase(ship);
  stepBolts(state, dt, events, bodies);
  fireLaser(state, !!input.fire, dt, events);
  return events;
}

// Cruise: free attitude, velocity along the nose (with flight-assist lag), well-limited drive,
// asteroid collisions.
function cruiseStep(state, input, dt, events, bodies) {
  const ship = state.ship;
  // --- attitude
  let pitch = clamp1(input.pitch);
  let yaw = clamp1(input.yaw);
  const roll = clamp1(input.roll);
  const target = targetOf(state.targetId);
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
  for (const { field, distance } of fieldsNear(ship, ship.speed * dt + MAX_ROCK + SHIP_RADIUS)) {
    // Report the field that matters most: a cluster or the rings over an ambient belt.
    if (distance < 0 && (!ship.field || FIELD_BY_ID[ship.field].profile === "belt")) ship.field = field.id;
    const sweepMax = profileOf(field).sweepMaxSpeed;
    if (sweepMax && ship.speed > sweepMax) continue; // ambient belt rocks pass in a blur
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
  state.stats.distanceKm += len(sub(p1, p0));
  ship.pos = p1;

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

// Damage a breakable rock (hits = 1 per normal bolt, 3 from heavy splash); true if it broke.
function damageRock(state, field, rock, hits, events, heavy = false) {
  const key = rockKey(field, rock);
  if (state.destroyed.has(key)) return false;
  const dmg = (state.laser.damage.get(key) ?? 0) + hits;
  if (dmg >= pulsesFor(rock.r)) return destroyRock(state, field, rock, events, heavy);
  state.laser.damage.set(key, dmg);
  return false;
}

function destroyRock(state, field, rock, events, heavy = false) {
  const key = rockKey(field, rock);
  state.laser.damage.delete(key);
  state.destroyed.add(key);
  state.stats.rocksDestroyed = (state.stats.rocksDestroyed ?? 0) + 1;
  events.destroyed.push({ field, rock, heavy });
  return true;
}

// Heavy blast: every other small rock whose surface is within HEAVY_BLAST of `centre` (field-local) takes splash damage.
function heavyBlast(state, field, centre, radius, except, events) {
  const octs = profileOf(field).octaves;
  const found = [];
  for (let oi = 0; oi < octs.length; oi++) rocksNear(field, oi, centre, radius, found);
  for (const rk of found) {
    if (rk === except || rk.seed === except?.seed || rk.r > LASER_MAX_R) continue;
    damageRock(state, field, rk, HEAVY_SPLASH, events, true);
  }
}

// Advance every bolt by dt: swept collision against rocks (and the ground of landable bodies); the first hit
// ends the bolt. Bolts too fast for sensible tests (supercruise) just fly until they expire.
function stepBolts(state, dt, events, bodies) {
  const bolts = state.bolts;
  if (!bolts?.length) return;
  const ship = state.ship;
  let w = 0;
  for (let i = 0; i < bolts.length; i++) {
    const b = bolts[i];
    const p0 = b.pos;
    const p1 = add(p0, scale(b.vel, dt));
    b.age += dt;
    let hit = null; // { t, point (sys-local), field, rock, ground }
    if (len(b.vel) <= BOLT_SWEEP_MAX) {
      const travel = len(b.vel) * dt;
      for (const { field } of fieldsNear(b, travel + MAX_ROCK + b.r)) {
        const h = sweep(field, toFieldLocal(field, p0), toFieldLocal(field, p1), b.r, state.destroyed);
        if (h && (!hit || h.t < hit.t)) hit = { t: h.t, field, rock: h.rock, ground: false };
      }
      // Ground: sample the segment where it could reach the terrain.
      for (const body of LANDABLE) {
        if (body.sys !== b.sys || !bodies.includes(body)) continue;
        const reach = reliefOf(body) * 1.5 + 0.1;
        const d0 = len(sub(p0, body.local)), d1 = len(sub(p1, body.local));
        if (Math.min(d0, d1) - body.radius > reach + travel) continue;
        const n = Math.min(24, Math.max(1, Math.ceil(travel / 0.25)));
        for (let k = 1; k <= n; k++) {
          const t = k / n;
          if (hit && t >= hit.t) break;
          const q = add(p0, scale(sub(p1, p0), t));
          if (groundBelow(body, sub(q, body.local)).alt <= 0) { hit = { t, field: null, rock: null, ground: true, up: norm(sub(q, body.local)) }; break; }
        }
      }
    }
    if (!hit) {
      b.pos = p1;
      if (b.age < b.life) bolts[w++] = b;
      continue;
    }
    const point = add(p0, scale(sub(p1, p0), hit.t));
    let destroyed = false;
    let rr = 0;
    if (hit.rock) {
      const { field, rock } = hit;
      rr = rock.r;
      if (b.heavy) {
        if (rock.r <= HEAVY_MAX_R) destroyed = destroyRock(state, field, rock, events, true);
        const centre = destroyed ? [rock.x, rock.y, rock.z] : toFieldLocal(field, point);
        heavyBlast(state, field, centre, HEAVY_BLAST + (destroyed ? rock.r : 0), rock, events);
      } else if (rock.r <= LASER_MAX_R) {
        destroyed = damageRock(state, field, rock, 1, events);
      }
    }
    events.boltHits.push({
      point: relFrom(ship, b.sys, point), heavy: b.heavy, rock: hit.rock, field: hit.field, destroyed, ground: hit.ground, r: rr,
      sys: b.sys, world: point, up: hit.up ?? null, // where it happened in the system frame (effects anchor there)
    });
  }
  bolts.length = w;
}

function spawnBolt(state, heavy) {
  const ship = state.ship;
  const L = state.laser;
  const speed = heavy ? HEAVY_SPEED : BOLT_SPEED;
  const base = ship.mode === "hover" ? ship.vel : scale(ship.velDir, ship.speed);
  state.bolts.push({
    sys: ship.sys, pos: [...ship.pos], vel: add(base, scale(forwardOf(ship), speed)), age: 0,
    life: heavy ? HEAVY_LIFE : BOLT_LIFE, heavy, r: heavy ? HEAVY_R : BOLT_R, emitter: L.emitter,
  });
  L.emitter ^= 1;
  L.shotAge = 0;
  return { heavy, emitter: state.bolts.at(-1).emitter };
}

function fireLaser(state, trigger, dt, events) {
  const L = state.laser;
  if (!state.bolts) state.bolts = [];
  L.heat = Math.max(0, L.heat - LASER_COOL_RATE * dt);
  if (L.overheated && L.heat <= LASER_RESUME) L.overheated = false;
  L.cooldown = Math.max(0, L.cooldown - dt);
  L.heavyCooldown = Math.max(0, L.heavyCooldown - dt);
  L.shotAge += dt;
  // What the nose is on (for the HUD's lock ring), whether or not we fire.
  const hit = laserTarget(state);
  if (hit) hit.breakable = hit.rock.r <= LASER_MAX_R;
  L.hit = hit;
  L.progress = hit && hit.breakable ? (L.damage.get(hit.key) ?? 0) / pulsesFor(hit.rock.r) : 0;
  const pressed = trigger && !L.trigger; // rising edge: one bolt per press
  const released = !trigger && L.trigger;
  L.trigger = trigger;
  if (pressed) L.hold = 0;
  else if (trigger) L.hold += dt;

  // Charging: the trigger held past CHARGE_DELAY, unless locked out.
  const canCharge = trigger && !L.overheated && L.heavyCooldown === 0;
  const charge = canCharge ? Math.min(1, Math.max(0, (L.hold - CHARGE_DELAY) / CHARGE_TIME)) : 0;
  const releaseCharge = released ? L.charge : 0;
  L.charge = charge;

  if (pressed && L.cooldown === 0 && !L.overheated) {
    L.cooldown = LASER_COOLDOWN;
    L.heat = Math.min(1, L.heat + LASER_PULSE_HEAT);
    if (L.heat >= 1) L.overheated = true;
    events.bolts.push(spawnBolt(state, false));
  } else if (releaseCharge >= CHARGE_MIN && !L.overheated && L.heavyCooldown === 0) {
    L.cooldown = LASER_COOLDOWN;
    L.heavyCooldown = HEAVY_COOLDOWN;
    L.heat = Math.min(1, L.heat + HEAVY_HEAT);
    if (L.heat >= 1) L.overheated = true;
    events.bolts.push(spawnBolt(state, true));
  }
  L.firing = L.shotAge < LASER_PULSE_TIME;
}

// --- hover mode and landing ---------------------------------------------------------
//
// Within hoverAlt of a landable body's terrain the ship flies like a VTOL lander: it holds
// itself level (up = local vertical), W/S fly forward/back, Q/E (roll input) strafe, the
// pitch input (mouse up/down) commands climb/descent, yaw turns. Flight assist holds the
// commanded velocity against real surface gravity; climb authority is thrust minus gravity.
// Descent is automatically slowed near the ground unless boosting. A touchdown is safe below
// TOUCH_VS vertical and TOUCH_HS horizontal on slopes up to TOUCH_SLOPE; anything harder bounces.

export const HOVER_EXIT = 1.25; // leave hover above hoverAlt × this (hysteresis)
export const hoverAlt = (b) => Math.min(30, Math.max(8, 0.1 * b.radius)); // km
export const HOVER_ENTRY = 0.5; // km/s: the cruise drive arrives at hover range no faster than this
// Speeds and thrust authority grow with altitude (×(1 + alt / HOVER_SCALE_ALT), capped), so the
// descent from 30 km takes ~35 s but the last few hundred metres are gentle.
export const HOVER_SCALE_ALT = 1; // km
const hoverScale = (alt) => Math.min(12, 1 + Math.max(0, alt) / HOVER_SCALE_ALT);
export const HOVER_H_MAX = 0.3; // km/s horizontal near the ground (boost: ×5)
export const HOVER_H_ACC = 0.06; // km/s² (boost: ×5)
export const HOVER_V_MAX = 0.12; // km/s vertical near the ground (boost: ×4)
export const HOVER_THRUST = 0.04; // km/s² vertical thrust authority near the ground (gravity is subtracted)
export const BOUNCE_MAX = 0.02; // km/s: a hard landing bounces, but never back into orbit
export const HOVER_YAW = 0.9; // rad/s
export const DESCENT_ASSIST = 0.6; // max descent (km/s) per km of altitude, unless boosting
export const GEAR_HEIGHT = 0.012; // km from the ship's centre to the ground when resting on its legs
export const TOUCH_VS = 0.004; // km/s
export const TOUCH_HS = 0.006; // km/s
export const TOUCH_SLOPE = 25 * (Math.PI / 180);
const MAX_TILT = 20 * (Math.PI / 180); // cosmetic lean into horizontal acceleration

// Nearest landable body in the ship's system whose terrain could be within hover range.
export function landingBody(ship, bodies = BODIES) {
  let best = null;
  let bestD = Infinity;
  for (const b of LANDABLE) {
    if (b.sys !== ship.sys || !bodies.includes(b)) continue;
    const d = len(relTo(ship, b)) - b.radius;
    if (d < hoverAlt(b) * HOVER_EXIT + reliefOf(b) && d < bestD) {
      bestD = d;
      best = b;
    }
  }
  return best;
}

const horizontal = (v, up) => sub(v, scale(up, dot(v, up)));

function enterHover(ship, ground) {
  ship.mode = "hover";
  ship.vel = scale(ship.velDir, ship.speed);
  const h = horizontal(forwardOf(ship), ground.up);
  ship.heading = len(h) > 1e-6 ? norm(h) : norm(horizontal(upOf(ship), ground.up));
  if (len(ship.heading) < 0.5) ship.heading = norm(horizontal([1, 0, 0], ground.up));
}

function leaveHover(ship) {
  ship.mode = "cruise";
  ship.speed = len(ship.vel);
  ship.velDir = ship.speed > 1e-9 ? norm(ship.vel) : forwardOf(ship);
  ship.landed = null;
}

function surfaceInfo(ship, g) {
  const vs = dot(ship.vel, g.up);
  return { body: g.body.id, alt: g.alt - GEAR_HEIGHT, vs, hs: len(sub(ship.vel, scale(g.up, vs))), slope: g.slope, landed: ship.landed };
}

const approach = (v, target, maxStep) => v + Math.max(-maxStep, Math.min(maxStep, target - v));

function hoverStep(state, input, dt, events, g) {
  const ship = state.ship;
  const up = g.up;
  const gAcc = gravityOf(g.body) / 1000; // km/s²
  const boost = !!input.boost;
  const yaw = clamp1(input.yaw);
  ship.heading = norm(horizontal(qrot(qaxis(up, -yaw * HOVER_YAW * dt), ship.heading), up));
  const right = norm([ship.heading[1] * up[2] - ship.heading[2] * up[1], ship.heading[2] * up[0] - ship.heading[0] * up[2], ship.heading[0] * up[1] - ship.heading[1] * up[0]]);

  // Commanded velocity.
  const fwdCmd = input.stop ? 0 : (input.thrust ? 1 : 0) - (input.brake ? 1 : 0);
  const sideCmd = input.stop ? 0 : clamp1(input.roll);
  const k = hoverScale(g.alt);
  const hMax = HOVER_H_MAX * (boost ? 5 : 1) * k;
  const wantH = add(scale(ship.heading, fwdCmd * hMax), scale(right, sideCmd * hMax));
  let vsCmd = input.stop ? 0 : clamp1(input.pitch) * HOVER_V_MAX * (boost ? 4 : 1) * k;
  if (!boost) {
    // Descent assist: never faster than you can still stop from using 70% of the braking
    // authority below you. Authority is T·(1 + x/S) − g at altitude x, so the stopping speed is
    // v² = 2·0.7·∫₀ʰ (T·(1 + x/S) − g) dx (exact while hoverScale is uncapped, conservative above).
    const h = Math.max(0, g.alt - GEAR_HEIGHT);
    const v2 = 1.4 * (HOVER_THRUST * (h + (h * h) / (2 * HOVER_SCALE_ALT)) - gAcc * h);
    vsCmd = Math.max(vsCmd, -Math.max(TOUCH_VS * 0.6, Math.min(h * DESCENT_ASSIST, Math.sqrt(Math.max(0, v2)))));
  }

  // Taking off from the ground needs a climb command.
  if (ship.landed) {
    if (vsCmd <= 0) {
      ship.vel = [0, 0, 0];
      ship.rates = [0, -yaw * HOVER_YAW, 0];
      settleAttitude(ship, up, [0, 0, 0], dt);
      ship.speed = 0;
      return;
    }
    ship.landed = null;
  }

  // Horizontal: accelerate towards the command. Vertical: thrust minus gravity.
  const vs = dot(ship.vel, up);
  const vh = sub(ship.vel, scale(up, vs));
  const hAcc = HOVER_H_ACC * (boost ? 5 : 1) * (input.stop ? 2 : 1) * k;
  const dv = sub(wantH, vh);
  const dvl = len(dv);
  const stepH = dvl > hAcc * dt ? scale(dv, (hAcc * dt) / dvl) : dv;
  const thrust = HOVER_THRUST * (boost ? 3 : 1) * k;
  const accUp = thrust - gAcc; // best climb acceleration
  const accDown = thrust + gAcc; // best descent acceleration (thrust down + gravity)
  const vsNew = vs + Math.max(-accDown * dt, Math.min(Math.max(0, accUp) * dt, vsCmd - vs));
  ship.vel = add(add(vh, stepH), scale(up, vsNew));
  settleAttitude(ship, up, scale(stepH, 1 / Math.max(dt, 1e-6)), dt);
  ship.rates = [clamp1(input.pitch) * 0.3, -yaw * HOVER_YAW, -sideCmd * 0.3];

  const p0 = ship.pos;
  ship.pos = add(p0, scale(ship.vel, dt));
  state.stats.distanceKm += len(scale(ship.vel, dt));
  ship.speed = len(ship.vel);
  ship.velDir = ship.speed > 1e-9 ? norm(ship.vel) : forwardOf(ship);
  ship.cap = HOVER_H_MAX * 5;
  ship.limited = false;

  // Ground contact.
  const g1 = groundBelow(g.body, scale(relTo(ship, g.body), -1));
  if (g1.alt >= GEAR_HEIGHT) return;
  const vDown = -dot(ship.vel, g1.up);
  const hSpeed = len(horizontal(ship.vel, g1.up));
  ship.pos = add(ship.pos, scale(g1.up, GEAR_HEIGHT - g1.alt));
  const first = !state.landed.has(g.body.id);
  if (vDown <= TOUCH_VS && hSpeed <= TOUCH_HS && g1.slope <= TOUCH_SLOPE) {
    ship.vel = [0, 0, 0];
    ship.speed = 0;
    ship.landed = g.body.id;
    state.landed.add(g.body.id);
    events.touchdowns.push({ body: g.body, hard: false, first, vDown, slope: g1.slope });
  } else {
    // Bounce: lose most of the vertical speed and half the horizontal.
    const vn = dot(ship.vel, g1.normal);
    const hz = scale(horizontal(ship.vel, g1.up), 0.5);
    const hzl = len(hz);
    ship.vel = add(hzl > BOUNCE_MAX ? scale(hz, BOUNCE_MAX / hzl) : hz, scale(g1.normal, Math.min(BOUNCE_MAX, Math.max(0.003, -vn * 0.3))));
    state.stats.impacts = (state.stats.impacts ?? 0) + 1;
    events.touchdowns.push({ body: g.body, hard: true, first: false, vDown, slope: g1.slope });
  }
}

// Level the ship on the local vertical, leaning a little into horizontal acceleration.
function settleAttitude(ship, up, accH, dt) {
  const a = len(accH);
  const tilt = Math.min(MAX_TILT, Math.atan2(a, 0.05));
  const lean = a > 1e-9 ? scale(accH, Math.tan(tilt) / a) : [0, 0, 0];
  const shipUp = norm(add(up, lean));
  const want = lookQuat(norm(horizontal(ship.heading, shipUp)), shipUp);
  // nlerp towards the target attitude, taking the short way round.
  const q = ship.quat;
  const sgn = q[0] * want[0] + q[1] * want[1] + q[2] * want[2] + q[3] * want[3] < 0 ? -1 : 1;
  const k = 1 - Math.exp(-dt / 0.35);
  ship.quat = qnorm(q.map((c, i) => c + (sgn * want[i] - c) * k));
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
    landed: [...(state.landed ?? [])],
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
    targetId: targetOf(save.target_id) ? save.target_id : fresh.targetId,
    visited: new Set((save.visited ?? []).filter((id) => BODY_BY_ID[id])),
    landed: new Set((save.landed ?? []).filter((id) => BODY_BY_ID[id] && landable(BODY_BY_ID[id]))),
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
  // v2 -> v3 only added `landed` (absent in v2: nothing landed yet), so v2 reads as v3.
  if (save.schema_version !== 2 && save.schema_version !== SCHEMA_VERSION) return fresh;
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
