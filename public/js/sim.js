// Flight model and save format. Pure functions, no DOM: tested with `node --test`.
//
// The drive is "well-limited" cruise. Holding thrust multiplies speed every second, so a
// ship can go from km/s to millions of times light speed in under a minute. Speed is
// capped by distance to the nearest body's surface (cap = MIN_CAP + d / WELL_TIME): you can
// never cover more than 1/WELL_TIME of the gap to anything per second. That makes real
// interstellar distances crossable in about a minute, slows the ship on approach without
// manual braking, and stops it tunnelling through a planet in a single frame.

import { BODIES, BODY_BY_ID } from "./data.js";

export const SCHEMA_VERSION = 1;

export const TURN_RATE = 2.4; // rad/s
export const THRUST_GROWTH = 2.5; // speed multiplier per second of thrust
export const THRUST_BASE = 2; // km/s^2, the floor of the multiplier near zero speed
export const BRAKE_DECAY = 0.12; // speed multiplier per second of braking
export const STOP_BELOW = 0.05; // km/s: braking below this stops the ship
export const MIN_CAP = 3; // km/s: speed limit right at a surface
export const WELL_TIME = 1.5; // s
export const ARRIVAL_RADII = 4; // arrived when within this many body radii of the centre
export const ARRIVAL_MIN_KM = 8000;

export function surfaceDistance(ship, body) {
  return Math.max(0, Math.hypot(body.x - ship.x, body.y - ship.y) - body.radius);
}

// Angle (rad, -PI..PI) the ship must turn to face the body; positive = turn right.
export function bearingTo(ship, body) {
  const want = Math.atan2(body.y - ship.y, body.x - ship.x);
  let off = want - ship.heading;
  off = ((off + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return off;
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

export function speedCap(ship, bodies = BODIES) {
  return MIN_CAP + nearestBody(ship, bodies).distance / WELL_TIME;
}

export function arrivalRadius(body) {
  return Math.max(body.radius * ARRIVAL_RADII, body.radius + ARRIVAL_MIN_KM);
}

export function newGame() {
  const earth = BODY_BY_ID.earth;
  const out = Math.atan2(earth.y, earth.x); // pointing away from the Sun
  return {
    ship: {
      x: earth.x + (earth.radius + 3_000) * Math.cos(out),
      y: earth.y + (earth.radius + 3_000) * Math.sin(out),
      heading: out,
      speed: 0,
    },
    targetId: "mars",
    visited: new Set(["earth"]),
    stats: { distanceKm: 0, playSeconds: 0 },
    zoomFactor: 1,
  };
}

// Advance the simulation by dt seconds. input: {left, right, up, down} booleans.
// Returns the bodies newly arrived at this step (for notifications).
export function step(state, input, dt, bodies = BODIES) {
  const ship = state.ship;
  if (input.left) ship.heading -= TURN_RATE * dt;
  if (input.right) ship.heading += TURN_RATE * dt;
  const target = BODY_BY_ID[state.targetId];
  if (input.align && target && !input.left && !input.right) {
    const off = bearingTo(ship, target);
    ship.heading += Math.sign(off) * Math.min(Math.abs(off), TURN_RATE * dt);
  }
  ship.heading = ((ship.heading % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

  if (input.up && !input.down) {
    ship.speed = Math.max(ship.speed + THRUST_BASE * dt, ship.speed * THRUST_GROWTH ** dt);
  } else if (input.down && !input.up) {
    ship.speed *= BRAKE_DECAY ** dt;
    if (ship.speed < STOP_BELOW) ship.speed = 0;
  }

  const cap = speedCap(ship, bodies);
  ship.limited = ship.speed > cap;
  if (ship.limited) ship.speed = cap;

  const move = ship.speed * dt;
  ship.x += Math.cos(ship.heading) * move;
  ship.y += Math.sin(ship.heading) * move;
  state.stats.distanceKm += move;
  state.stats.playSeconds += dt;

  const arrived = [];
  for (const b of bodies) {
    const dx = ship.x - b.x;
    const dy = ship.y - b.y;
    const d = Math.hypot(dx, dy);
    const floor = b.radius * 1.02;
    if (d < floor) {
      // Hit the surface: slide around it instead of passing through.
      const k = floor / (d || 1);
      ship.x = b.x + (d ? dx * k : floor);
      ship.y = b.y + (d ? dy * k : 0);
    }
    if (d < arrivalRadius(b) && !state.visited.has(b.id)) {
      state.visited.add(b.id);
      arrived.push(b);
    }
  }
  return arrived;
}

export function toSave(state) {
  const { x, y, heading, speed } = state.ship;
  return {
    schema_version: SCHEMA_VERSION,
    saved_at: new Date().toISOString(),
    ship: { x, y, heading, speed },
    target_id: state.targetId,
    visited: [...state.visited],
    stats: { distance_km: state.stats.distanceKm, play_seconds: state.stats.playSeconds },
    zoom_factor: state.zoomFactor,
  };
}

const finite = (v, fallback) => (Number.isFinite(v) ? v : fallback);

// Rebuild state from a save, tolerating missing or junk fields (falls back to a new game's).
export function fromSave(save) {
  const fresh = newGame();
  if (!save || save.schema_version !== SCHEMA_VERSION) return fresh;
  const s = save.ship ?? {};
  return {
    ship: {
      x: finite(s.x, fresh.ship.x),
      y: finite(s.y, fresh.ship.y),
      heading: finite(s.heading, fresh.ship.heading),
      speed: Math.max(0, finite(s.speed, 0)),
    },
    targetId: BODY_BY_ID[save.target_id] ? save.target_id : fresh.targetId,
    visited: new Set((save.visited ?? []).filter((id) => BODY_BY_ID[id])),
    stats: {
      distanceKm: finite(save.stats?.distance_km, 0),
      playSeconds: finite(save.stats?.play_seconds, 0),
    },
    zoomFactor: finite(save.zoom_factor, 1),
  };
}
