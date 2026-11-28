import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BODIES, BODY_BY_ID, C_KM_S, FIELD_BY_ID, KM_PER_LY } from "../public/js/data.js";
import { density, fieldDistance, fromFieldLocal, rocksNear, sweep, toFieldLocal } from "../public/js/asteroids.js";
import { dot, len, qrot, RIGHT, sub } from "../public/js/vec.js";
import {
  angleTo, forwardOf, fromSave, IMPACT_KEEP, LASER_COOLDOWN, LASER_MAX_R, laserTarget, pulsesFor, targetOf,
  lookQuat, newGame, relTo, SCHEMA_VERSION, speedCap, step, surfaceDistance, toSave, upOf,
  BOUNCE_MAX, GEAR_HEIGHT, hoverAlt, TOUCH_VS,
} from "../public/js/sim.js";

const idle = { pitch: 0, yaw: 0, roll: 0, thrust: false, brake: false, boost: false, stop: false, align: false };
const run = (state, input, seconds, dt = 1 / 60) => {
  const ev = { arrived: [], impacts: [], destroyed: [], bolts: [], boltHits: [] };
  for (let t = 0; t < seconds; t += dt) {
    const e = step(state, { ...idle, ...input }, dt);
    ev.arrived.push(...e.arrived);
    ev.impacts.push(...e.impacts);
    ev.destroyed.push(...e.destroyed);
    ev.bolts.push(...e.bolts);
    ev.boltHits.push(...e.boltHits);
  }
  return ev;
};
const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} vs ${b}`);

test("real distances in 3D: Proxima Centauri is 4.24 ly from the Sun, Kepler-452 1800 ly", () => {
  near(len(BODY_BY_ID["proxima-centauri"].abs) / KM_PER_LY, 4.24, 1e-9);
  near(len(BODY_BY_ID["kepler-452"].abs) / KM_PER_LY, 1800, 1e-6);
  // Proxima is far south of the ecliptic (dec -62.7°): its world y (ecliptic north) is clearly negative.
  assert.ok(BODY_BY_ID["proxima-centauri"].abs[1] < -0.3 * len(BODY_BY_ID["proxima-centauri"].abs));
});

test("every body sits in a system; moons orbit at their real distance", () => {
  for (const b of BODIES) assert.equal(BODY_BY_ID[b.sys].type, "star", b.id);
  near(len(sub(BODY_BY_ID.moon.local, BODY_BY_ID.earth.local)), 384_400, 1e-3);
  near(len(sub(BODY_BY_ID.titan.local, BODY_BY_ID.saturn.local)), 1_221_870, 1e-3);
});

test("new game: 3,000 km above Earth, Earth below and ahead", () => {
  const s = newGame();
  near(surfaceDistance(s.ship, BODY_BY_ID.earth), 3000, 1e-3);
  const down = relTo(s.ship, BODY_BY_ID.earth);
  const away = down.map((c) => -c / len(down));
  assert.ok(dot(upOf(s.ship), away) > 0.7, "roughly upright over Earth");
  assert.ok(dot(forwardOf(s.ship), away) < -0.5, "nose pitched down towards the horizon");
});

test("thrust accelerates, boost is much faster, brake and all-stop stop", () => {
  const a = newGame();
  run(a, { thrust: true }, 3);
  assert.ok(a.ship.speed > 50, `speed ${a.ship.speed}`);
  const b = newGame();
  run(b, { thrust: true, boost: true }, 3);
  assert.ok(b.ship.speed > 20 * a.ship.speed || b.ship.limited, `boost ${b.ship.speed}`);
  run(a, { brake: true }, 10);
  assert.equal(a.ship.speed, 0);
  run(b, { stop: true }, 4);
  assert.equal(b.ship.speed, 0);
});

test("speed is capped by distance to the nearest surface", () => {
  const s = newGame();
  run(s, { thrust: true, boost: true }, 5);
  assert.ok(s.ship.speed <= s.ship.cap + 1e-6); // cap evaluated where the step started
});

test("deep space allows faster than light", () => {
  const s = newGame();
  s.ship.pos = [2 * KM_PER_LY, 0.5 * KM_PER_LY, -3 * KM_PER_LY];
  run(s, { thrust: true, boost: true }, 10);
  assert.ok(s.ship.speed > 1000 * C_KM_S, `speed ${s.ship.speed / C_KM_S} c`);
});

test("rotation: yaw right turns the nose right, pitch up raises it", () => {
  const a = newGame();
  const right0 = qrot(a.ship.quat, RIGHT);
  run(a, { yaw: 1 }, 0.5);
  assert.ok(dot(forwardOf(a.ship), right0) > 0.2, "nose went right");
  const b = newGame();
  const up0 = upOf(b.ship);
  run(b, { pitch: 1 }, 0.5);
  assert.ok(dot(forwardOf(b.ship), up0) > 0.2, "nose rose");
});

test("auto-align points the nose at the target", () => {
  const s = newGame();
  s.targetId = "mars";
  run(s, { align: true }, 6);
  assert.ok(angleTo(s.ship, BODY_BY_ID.mars) < 0.01, `off by ${angleTo(s.ship, BODY_BY_ID.mars)}`);
});

test("can fly Earth to Proxima b in a few minutes with auto-align and boost", () => {
  const s = newGame();
  s.targetId = "proxima-b";
  const ev = run(s, { thrust: true, boost: true, align: true }, 240, 1 / 30);
  assert.ok(ev.arrived.some((b) => b.id === "proxima-b"), `still ${surfaceDistance(s.ship, BODY_BY_ID["proxima-b"]) / KM_PER_LY} ly away`);
  assert.equal(s.ship.sys, "proxima-centauri", "rebased onto the local star");
});

test("precision: near Kepler-452 b the ship moves smoothly at 0.1 km/s", () => {
  const s = newGame();
  const p = BODY_BY_ID["kepler-452-b"];
  s.ship.sys = p.sys;
  s.ship.pos = [p.local[0] + p.radius + 500, p.local[1], p.local[2]];
  s.ship.quat = lookQuat([0, 0, -1], [0, 1, 0]);
  s.ship.velDir = forwardOf(s.ship);
  s.ship.speed = 0.1;
  const steps = [];
  let prev = s.ship.pos;
  for (let i = 0; i < 60; i++) {
    step(s, idle, 1 / 60);
    steps.push(len(sub(s.ship.pos, prev)));
    prev = s.ship.pos;
  }
  for (const d of steps) near(d, 0.1 / 60, 1e-7); // 0.1 mm; absolute coordinates would step by ~4 km
});

test("the ship never ends up inside a body", () => {
  const s = newGame();
  s.ship.quat = lookQuat(relTo(s.ship, BODY_BY_ID.earth), [0, 1, 0]);
  s.ship.velDir = forwardOf(s.ship);
  run(s, { thrust: true, boost: true }, 20);
  assert.ok(len(relTo(s.ship, BODY_BY_ID.earth)) >= BODY_BY_ID.earth.radius);
});

// --- asteroids ---------------------------------------------------------------------

test("rock generation is deterministic and stays inside the field", () => {
  const f = FIELD_BY_ID["ceres-field"];
  const a = rocksNear(f, 0, [1000, 0, 0], 200);
  const b = rocksNear(f, 0, [1000, 0, 0], 200);
  assert.ok(a.length > 50, `only ${a.length} rocks`);
  assert.deepEqual(a, b);
  for (const r of a) assert.ok(fieldDistance(f, [r.x, r.y, r.z]) <= 0);
  const ring = FIELD_BY_ID["saturn-rings"];
  const rr = rocksNear(ring, 0, [100_000, 0, 0], 30);
  assert.ok(rr.length > 50);
  for (const r of rr) assert.ok(Math.abs(r.y) <= ring.halfThickness);
  assert.equal(density(ring, [120_000, 0, 0]) < 0.05, true, "Cassini division is (nearly) empty");
});

test("field frames round-trip", () => {
  const f = FIELD_BY_ID["saturn-rings"];
  const p = [1.2e9, 3e5, -4e8];
  const back = fromFieldLocal(f, toFieldLocal(f, p));
  assert.ok(len(sub(back, p)) < 1e-3);
});

test("sweep finds the first rock on a path", () => {
  const f = FIELD_BY_ID["ceres-field"];
  const [rock] = rocksNear(f, 0, [2000, 0, 0], 100);
  const p0 = [rock.x - 5, rock.y, rock.z];
  const p1 = [rock.x + 5, rock.y, rock.z];
  const hit = sweep(f, p0, p1, 0.035);
  assert.ok(hit);
  assert.ok(hit.t < 0.5);
});

test("asteroid fields slow the drive, and hitting a rock costs speed", () => {
  const s = newGame();
  const f = FIELD_BY_ID["ceres-field"];
  // Inside the field, far from Ceres itself.
  const startQ = [0, 0, 6000];
  s.ship.pos = fromFieldLocal(f, startQ);
  run(s, { thrust: true, boost: true }, 3);
  assert.ok(s.ship.speed <= 120 + 1e-9, `field cap: ${s.ship.speed}`);
  assert.equal(s.ship.field, "ceres-field");
  // Aim straight at a nearby rock.
  const [rock] = rocksNear(f, 0, startQ, 300).filter((r) => r.r > 1).sort((a, b) => b.r - a.r);
  const here = toFieldLocal(f, s.ship.pos);
  const aim = sub(fromFieldLocal(f, [rock.x, rock.y, rock.z]), s.ship.pos);
  void here;
  s.ship.quat = lookQuat(aim, [0, 1, 0]);
  s.ship.velDir = forwardOf(s.ship);
  s.ship.speed = 100;
  const ev = run(s, { thrust: true }, len(aim) / 100 + 1);
  assert.ok(ev.impacts.length >= 1, "hit something");
  near(ev.impacts[0].speedAfter, ev.impacts[0].speedBefore * IMPACT_KEEP, 1e-9);
  assert.equal(s.stats.impacts, ev.impacts.length);
});

// --- saves ---------------------------------------------------------------------------

test("save round-trips and tolerates junk", () => {
  const s = newGame();
  run(s, { thrust: true, yaw: 1, pitch: 0.3 }, 2);
  s.visited.add("mars");
  s.settings.camera = "first";
  const back = fromSave(JSON.parse(JSON.stringify(toSave(s))));
  assert.equal(back.ship.sys, s.ship.sys);
  assert.deepEqual(back.ship.pos, s.ship.pos);
  assert.ok(len(sub(back.ship.quat, s.ship.quat)) < 1e-12);
  assert.equal(back.ship.speed, s.ship.speed);
  assert.ok(back.visited.has("mars"));
  assert.equal(back.settings.camera, "first");
  const junk = fromSave({ schema_version: 2, ship: { sys: "atlantis", pos: "nope" }, target_id: "atlantis", visited: ["zzz"] });
  assert.equal(junk.targetId, "moon");
  assert.equal(junk.visited.size, 0);
  assert.ok(junk.ship.pos.every(Number.isFinite));
});

test("a real v1 save migrates without losing progress", () => {
  const v1 = JSON.parse(readFileSync(new URL("./fixtures/save_v1.json", import.meta.url)));
  const s = fromSave(v1);
  assert.deepEqual([...s.visited].sort(), [...v1.visited].sort());
  assert.equal(s.targetId, v1.target_id);
  near(s.stats.distanceKm, v1.stats.distance_km, 1e-6);
  near(s.stats.playSeconds, v1.stats.play_seconds, 1e-6);
  // It was ~3.6 million km from the Sun in v1; it should be the same distance from the Sun now.
  near(len(relTo(s.ship, BODY_BY_ID.sun)), Math.hypot(v1.ship.x, v1.ship.y), 1);
  assert.equal(toSave(s).schema_version, SCHEMA_VERSION);
});

test("a real v2 save reads into v3 with everything kept", () => {
  const v2 = JSON.parse(readFileSync(new URL("./fixtures/save_v2.json", import.meta.url)));
  const s = fromSave(v2);
  assert.deepEqual([...s.visited].sort(), [...v2.visited].sort());
  assert.deepEqual(s.ship.pos, v2.ship.pos);
  assert.equal(s.ship.sys, v2.ship.sys);
  near(s.stats.playSeconds, v2.stats.play_seconds, 1e-6);
  assert.equal(s.landed.size, 0);
  const back = toSave(s);
  assert.equal(back.schema_version, 3);
  assert.deepEqual(back.landed, []);
});

test("auto-align steers around a planet in the way (Ceres is behind Earth at the start)", () => {
  const s = newGame();
  s.targetId = "ceres";
  const ev = run(s, { thrust: true, boost: true, align: true }, 60, 1 / 30);
  assert.ok(ev.arrived.some((b) => b.id === "ceres"));
});

// --- mining laser --------------------------------------------------------------------

// A ship parked `gap` km from a rock of the Ceres field, nose on it.
function facingRock(pick, gap = 10) {
  const s = newGame();
  const f = FIELD_BY_ID["ceres-field"];
  const rock = rocksNear(f, 0, [0, 0, 6000], 300).filter(pick)[0];
  const c = fromFieldLocal(f, [rock.x, rock.y, rock.z]);
  s.ship.pos = fromFieldLocal(f, [rock.x + rock.r + gap, rock.y, rock.z]);
  s.ship.quat = lookQuat(sub(c, s.ship.pos), [0, 1, 0]);
  s.ship.velDir = forwardOf(s.ship);
  return { s, f, rock };
}
// Press and release the trigger n times, `gap` seconds apart.
function pulses(s, n, gap = 0.3) {
  const ev = { destroyed: [], bolts: [], boltHits: [] };
  for (let i = 0; i < n; i++) {
    const a = step(s, { ...idle, fire: true }, 1 / 60);
    ev.destroyed.push(...a.destroyed);
    ev.bolts.push(...a.bolts);
    ev.boltHits.push(...a.boltHits);
    const b = run(s, {}, gap);
    ev.destroyed.push(...b.destroyed);
    ev.boltHits.push(...b.boltHits);
  }
  return ev;
}

test("one laser pulse per press: holding the trigger fires once", () => {
  const s = newGame();
  const held = run(s, { fire: true }, 0.25);
  assert.equal(held.bolts.length, 1);
  run(s, {}, 0.1); // release
  assert.equal(pulses(s, 3).bolts.length, 3);
});

test("pulses break a rock after pulsesFor(r) hits, and broken rocks stop colliding", () => {
  const { s } = facingRock((r) => r.r > 3.1 && r.r < 4);
  const t = laserTarget(s);
  assert.ok(t, "rock in the beam");
  const need = pulsesFor(t.rock.r);
  assert.ok(need >= 2);
  assert.equal(pulsesFor(1.5), 1);
  assert.equal(pulsesFor(3), 2);
  assert.equal(pulsesFor(4), 3);
  assert.equal(pulsesFor(5), 5);
  assert.equal(pulsesFor(5.01), Infinity);
  let ev = pulses(s, need - 1);
  assert.equal(ev.destroyed.length, 0);
  near(s.laser.progress, (need - 1) / need, 1e-9);
  ev = pulses(s, 1);
  assert.equal(ev.destroyed.length, 1);
  assert.ok(s.destroyed.has(t.key));
  assert.equal(s.stats.rocksDestroyed, 1);
  const hits = run(s, { thrust: true }, 0.5).impacts.filter((i) => i.rock.seed === t.rock.seed);
  assert.equal(hits.length, 0);
});

test("rapid pulses overheat the laser, and it recovers", () => {
  const s = newGame();
  const ev = pulses(s, 20, LASER_COOLDOWN + 0.01);
  assert.equal(s.laser.overheated, true);
  assert.ok(ev.bolts.length < 20, `${ev.bolts.length} shots`);
  run(s, {}, 3);
  assert.equal(s.laser.overheated, false);
});

test("rocks too massive for the laser don't break", () => {
  const s = newGame();
  const f = FIELD_BY_ID["ceres-field"];
  const giant = rocksNear(f, 1, [0, 0, 0], 9000).find((r) => r.r > LASER_MAX_R);
  assert.ok(giant);
  const c = fromFieldLocal(f, [giant.x, giant.y, giant.z]);
  s.ship.pos = fromFieldLocal(f, [giant.x + giant.r + 5, giant.y, giant.z]);
  s.ship.quat = lookQuat(sub(c, s.ship.pos), [0, 1, 0]);
  const ev = pulses(s, 30, 0.5);
  assert.ok(!ev.destroyed.some((d) => d.rock.seed === giant.seed));
});

test("debris clusters are targetable and auto-align flies you to them", () => {
  const s = newGame();
  s.targetId = "field:vesta-field";
  assert.equal(targetOf(s.targetId).kind, "field");
  const back = fromSave(JSON.parse(JSON.stringify(toSave(s))));
  assert.equal(back.targetId, "field:vesta-field");
  let inside = false;
  for (let t = 0; t < 120 && !inside; t += 1 / 30) {
    step(s, { ...idle, thrust: true, boost: true, align: true }, 1 / 30);
    inside = s.ship.field === "vesta-field";
  }
  assert.ok(inside, "reached the field");
});

test("the main belt has sparse big rocks everywhere", () => {
  const f = FIELD_BY_ID["main-belt"];
  const rocks = rocksNear(f, 0, [2.7 * 1.495978707e8, 0, 0], 7000);
  assert.ok(rocks.length > 100, `${rocks.length}`);
  assert.equal(rocksNear(f, 0, [1.5 * 1.495978707e8, 0, 0], 7000).length, 0, "nothing inside the belt's inner edge");
});

// --- landing ---------------------------------------------------------------------------

import { groundBelow, LANDABLE } from "../public/js/terrain.js";
import { add as vadd, norm as vnorm, scale as vscale } from "../public/js/vec.js";

// Ship hovering `alt` km above the Moon's terrain at a fixed spot, level, stationary.
function overMoon(alt) {
  const s = newGame();
  const moon = BODY_BY_ID.moon;
  const dir = vnorm([0.3, 0.8, -0.5]);
  const g = groundBelow(moon, vscale(dir, moon.radius + 50));
  s.ship.pos = vadd(moon.local, vscale(dir, moon.radius + g.h + alt));
  s.ship.quat = lookQuat([dir[1], -dir[0], 0], dir);
  s.ship.velDir = forwardOf(s.ship);
  s.ship.speed = 0;
  return { s, moon };
}
const groundAlt = (s, b) => groundBelow(b, sub(s.ship.pos, b.local)).alt;

test("landable bodies are the airless ones", () => {
  const ids = LANDABLE.map((b) => b.id);
  for (const id of ["moon", "mercury", "ceres", "europa", "pluto"]) assert.ok(ids.includes(id), id);
  for (const id of ["earth", "mars", "venus", "jupiter", "titan", "sun"]) assert.ok(!ids.includes(id), id);
});

test("near the Moon the ship switches to hover mode and holds altitude", () => {
  const { s, moon } = overMoon(2);
  run(s, {}, 3);
  assert.equal(s.ship.mode, "hover");
  near(groundAlt(s, moon), 2, 0.05);
});

test("a gentle descent lands, is recorded, and holds; climbing takes off", () => {
  const { s, moon } = overMoon(1.5);
  const ev = { touchdowns: [] };
  for (let t = 0; t < 60 && !s.ship.landed; t += 1 / 60) ev.touchdowns.push(...step(s, { ...idle, pitch: -1 }, 1 / 60).touchdowns);
  assert.equal(s.ship.landed, "moon");
  assert.equal(ev.touchdowns.length, 1);
  assert.equal(ev.touchdowns[0].hard, false);
  assert.equal(ev.touchdowns[0].first, true);
  assert.ok(s.landed.has("moon"));
  near(groundAlt(s, moon), GEAR_HEIGHT, 1e-6);
  const parked = [...s.ship.pos];
  run(s, { yaw: 0.5 }, 2);
  assert.ok(len(sub(s.ship.pos, parked)) < 1e-9, "stays put while landed");
  run(s, { pitch: 1 }, 2);
  assert.equal(s.ship.landed, null);
  assert.ok(groundAlt(s, moon) > 0.05, "took off");
  assert.deepEqual(toSave(s).landed, ["moon"]);
});

test("a boosted dive is a hard landing: it bounces and never goes underground", () => {
  const { s, moon } = overMoon(1);
  const touches = [];
  let minAlt = Infinity;
  let maxUp = 0;
  for (let t = 0; t < 10; t += 1 / 60) {
    touches.push(...step(s, { ...idle, pitch: -1, boost: true }, 1 / 60).touchdowns);
    minAlt = Math.min(minAlt, groundAlt(s, moon));
    if (s.ship.surface) maxUp = Math.max(maxUp, s.ship.surface.vs);
  }
  assert.equal(touches[0].hard, true, "first contact of a boosted dive is hard");
  assert.ok(minAlt >= GEAR_HEIGHT - 1e-6, `went ${minAlt} km below the gear`);
  assert.ok(maxUp <= BOUNCE_MAX + 1e-9, `bounced up at ${maxUp} km/s`);
});

test("flying in from cruise, holding descend lands softly on every airless body tried", () => {
  for (const id of ["moon", "mercury", "ceres", "europa", "enceladus"]) {
    const s = newGame();
    s.targetId = id;
    let entered = false;
    let modeFlips = 0;
    const touches = [];
    for (let t = 0; t < 400 && !s.ship.landed; t += 1 / 30) {
      const was = s.ship.mode;
      touches.push(...step(s, entered ? { ...idle, pitch: -1 } : { ...idle, thrust: true, boost: true, align: true }, 1 / 30).touchdowns);
      if (s.ship.mode !== was) modeFlips++;
      entered ||= s.ship.mode === "hover";
    }
    assert.equal(s.ship.landed, id, `${id}: not landed`);
    assert.equal(modeFlips, 1, `${id}: switched modes ${modeFlips} times`);
    assert.ok(touches.every((x) => !x.hard), `${id}: hard touchdown`);
  }
});

test("climbing out of hover range returns to cruise", () => {
  const { s, moon } = overMoon(hoverAlt(BODY_BY_ID.moon) - 1);
  run(s, { pitch: 1, boost: true }, 30);
  assert.equal(s.ship.mode, "cruise");
  void moon;
  void TOUCH_VS;
});

test("cruising into a landable body hands over to hover before the ground", () => {
  const s = newGame();
  s.targetId = "moon";
  let minAlt = Infinity;
  for (let t = 0; t < 40; t += 1 / 30) {
    step(s, { ...idle, thrust: true, boost: true, align: true }, 1 / 30);
    minAlt = Math.min(minAlt, groundAlt(s, BODY_BY_ID.moon));
  }
  assert.equal(s.ship.mode, "hover");
  assert.ok(minAlt > 0, `min altitude ${minAlt}`);
});

test("terrain is continuous: no cliffs between 5 m samples (craters, cells, LOD all share it)", async () => {
  const T = await import("../public/js/terrain.js");
  for (const id of ["moon", "ceres", "europa"]) {
    const b = BODY_BY_ID[id];
    let worst = 0;
    for (let L = 0; L < 3; L++) {
      const z = Math.sin(L * 0.7), a = L * 1.1;
      const d = [Math.cos(a) * Math.sqrt(1 - z * z), z, Math.sin(a) * Math.sqrt(1 - z * z)];
      const t = vnorm([d[2], 0, -d[0]]);
      let prev = T.surface(b, d).h;
      for (let i = 1; i < 1500; i++) {
        const e = (i * 0.005) / b.radius;
        const h = T.surface(b, vnorm(d.map((c, k) => c + e * t[k]))).h;
        worst = Math.max(worst, Math.abs(h - prev));
        prev = h;
      }
    }
    assert.ok(worst < 0.012, `${id}: ${(worst * 1000).toFixed(0)} m step`);
  }
});
