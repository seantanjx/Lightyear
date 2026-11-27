import { test } from "node:test";
import assert from "node:assert/strict";
import { BODY_BY_ID, C_KM_S, KM_PER_LY } from "../public/js/data.js";
import { bearingTo, fromSave, newGame, speedCap, step, surfaceDistance, toSave } from "../public/js/sim.js";

const idle = { left: false, right: false, up: false, down: false, align: false };
const run = (state, input, seconds, dt = 1 / 60) => {
  const arrived = [];
  for (let t = 0; t < seconds; t += dt) arrived.push(...step(state, { ...idle, ...input }, dt));
  return arrived;
};

test("real distances: Proxima Centauri is 4.24 ly from the Sun", () => {
  const p = BODY_BY_ID["proxima-centauri"];
  assert.ok(Math.abs(Math.hypot(p.x, p.y) / KM_PER_LY - 4.24) < 1e-9);
});

test("thrust accelerates, brake stops", () => {
  const s = newGame();
  run(s, { up: true }, 3);
  assert.ok(s.ship.speed > 5, `speed ${s.ship.speed}`);
  run(s, { down: true }, 10);
  assert.equal(s.ship.speed, 0);
});

test("speed is capped by distance to the nearest surface", () => {
  const s = newGame();
  run(s, { up: true }, 5);
  assert.ok(s.ship.speed <= speedCap(s.ship) + 1e-6);
});

test("deep space allows faster than light", () => {
  const s = newGame();
  s.ship.x = 2 * KM_PER_LY;
  s.ship.y = -3 * KM_PER_LY;
  run(s, { up: true }, 30);
  assert.ok(s.ship.speed > C_KM_S, `speed ${s.ship.speed / C_KM_S} c`);
});

test("can fly Earth to Proxima b in a few minutes with face-target", () => {
  const s = newGame();
  s.targetId = "proxima-b";
  const arrived = run(s, { up: true, align: true }, 300, 1 / 30);
  assert.ok(arrived.some((b) => b.id === "proxima-b"), `still ${surfaceDistance(s.ship, BODY_BY_ID["proxima-b"]) / KM_PER_LY} ly away`);
});

test("the ship never ends up inside a body", () => {
  const s = newGame();
  const earth = BODY_BY_ID.earth;
  s.ship.heading = Math.atan2(earth.y - s.ship.y, earth.x - s.ship.x);
  run(s, { up: true }, 20);
  assert.ok(Math.hypot(s.ship.x - earth.x, s.ship.y - earth.y) >= earth.radius);
});

test("bearingTo is signed and wrapped", () => {
  const ship = { x: 0, y: 0, heading: 0 };
  assert.ok(Math.abs(bearingTo(ship, { x: 0, y: 1 }) - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(bearingTo({ ...ship, heading: 3 * Math.PI / 2 + 4 * Math.PI }, { x: 1, y: 0 }) - Math.PI / 2) < 1e-9);
});

test("save round-trips and tolerates junk", () => {
  const s = newGame();
  run(s, { up: true, right: true }, 2);
  s.visited.add("mars");
  const back = fromSave(JSON.parse(JSON.stringify(toSave(s))));
  assert.deepEqual(back.ship, { x: s.ship.x, y: s.ship.y, heading: s.ship.heading, speed: s.ship.speed });
  assert.ok(back.visited.has("mars"));
  const junk = fromSave({ schema_version: 1, ship: { x: "nope" }, target_id: "atlantis", visited: ["zzz"] });
  assert.equal(junk.targetId, "mars");
  assert.equal(junk.visited.size, 0);
  assert.ok(Number.isFinite(junk.ship.x));
  assert.equal(fromSave({ schema_version: 99 }).targetId, "mars");
});
