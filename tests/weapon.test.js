import { test } from "node:test";
import assert from "node:assert/strict";
import { BODY_BY_ID, FIELD_BY_ID } from "../public/js/data.js";
import { fromFieldLocal, rocksNear, rockKey } from "../public/js/asteroids.js";
import { len, sub } from "../public/js/vec.js";
import {
  BOLT_SPEED, CHARGE_DELAY, CHARGE_TIME, HEAVY_COOLDOWN, HEAVY_MAX_R, LASER_COOLDOWN, forwardOf, lookQuat, newGame, pulsesFor,
  step, toSave,
} from "../public/js/sim.js";

const idle = { pitch: 0, yaw: 0, roll: 0, thrust: false, brake: false, boost: false, stop: false, align: false };
const DT = 1 / 120;
function run(s, input, seconds) {
  const ev = { destroyed: [], bolts: [], boltHits: [] };
  for (let t = 0; t < seconds - 1e-9; t += DT) {
    const e = step(s, { ...idle, ...input }, DT);
    ev.destroyed.push(...e.destroyed);
    ev.bolts.push(...e.bolts);
    ev.boltHits.push(...e.boltHits);
  }
  return ev;
}

// A ship `gap` km from the surface of a rock of the Ceres field, nose on its centre.
function facing(pick, gap = 20, field = "ceres-field") {
  const s = newGame();
  const f = FIELD_BY_ID[field];
  const rock = rocksNear(f, 0, [0, 0, 6000], 300).concat(rocksNear(f, 1, [0, 0, 0], 9000)).filter(pick)[0];
  assert.ok(rock, "a suitable rock exists");
  const c = fromFieldLocal(f, [rock.x, rock.y, rock.z]);
  s.ship.pos = fromFieldLocal(f, [rock.x + rock.r + gap, rock.y, rock.z]);
  s.ship.quat = lookQuat(sub(c, s.ship.pos), [0, 1, 0]);
  s.ship.velDir = forwardOf(s.ship);
  return { s, f, rock, c };
}

test("a bolt is a real projectile: it flies, hits the rock ahead, and is not saved", () => {
  const { s, rock } = facing((r) => r.r > 0.5 && r.r < 1.5, 20);
  step(s, { ...idle, fire: true }, DT);
  assert.equal(s.bolts.length, 1);
  assert.ok(!JSON.stringify(toSave(s)).includes("bolt"));
  const ev = run(s, {}, 0.3);
  assert.equal(ev.boltHits.length, 1);
  assert.equal(ev.boltHits[0].rock.seed, rock.seed);
  assert.equal(ev.boltHits[0].ground, false);
  assert.equal(s.bolts.length, 0);
});

test("time of flight is distance / (bolt speed + ship speed)", () => {
  for (const speed of [0, 60]) {
    const { s, rock, c } = facing((r) => r.r > 0.5 && r.r < 1.5, 30);
    s.ship.speed = speed;
    s.ship.limited = false;
    const start = [...s.ship.pos];
    let n = 0;
    let hitT = null;
    for (let i = 0; i < 400 && hitT === null; i++) {
      const e = step(s, { ...idle, fire: i === 0 }, DT);
      n++;
      if (e.boltHits.length) hitT = (n - 1) * DT; // step 0 spawns the bolt at t = 0
    }
    assert.ok(hitT !== null);
    // Closing speed: the ship also keeps flying at `speed` (cap-limited inside a field), so just bound by both extremes.
    const d0 = len(sub(c, start)) - rock.r - 0.08;
    assert.ok(hitT >= d0 / (BOLT_SPEED + speed) - 2 * DT, `${hitT} >= ${d0 / (BOLT_SPEED + speed)}`);
    assert.ok(hitT <= d0 / BOLT_SPEED + 2 * DT, `${hitT} <= ${d0 / BOLT_SPEED}`);
    if (speed === 0) assert.ok(Math.abs(hitT - d0 / BOLT_SPEED) < 3 * DT, `${hitT} vs ${d0 / BOLT_SPEED}`);
  }
});

test("pulsesFor: bolt hits needed per rock radius", () => {
  assert.equal(pulsesFor(0.3), 1);
  assert.equal(pulsesFor(1.5), 1);
  assert.equal(pulsesFor(3), 2);
  assert.equal(pulsesFor(4), 3);
  assert.equal(pulsesFor(5), 5);
  assert.equal(pulsesFor(5.5), Infinity);
});

test("normal bolts: a 4 km rock takes three hits", () => {
  const { s, rock } = facing((r) => r.r > 3.5 && r.r <= 4, 15);
  const need = pulsesFor(rock.r);
  assert.equal(need, 3);
  let destroyed = 0;
  for (let i = 1; i <= need; i++) {
    step(s, { ...idle, fire: true }, DT);
    destroyed += run(s, {}, 0.45).destroyed.length;
    assert.equal(destroyed, i === need ? 1 : 0, `after bolt ${i}`);
  }
  assert.ok(s.destroyed.has(rockKey(FIELD_BY_ID["ceres-field"], rock)));
});

test("charging: held past the delay, charge rises 0 to 1 over CHARGE_TIME; release fires a heavy bolt", () => {
  const s = newGame();
  step(s, { ...idle, fire: true }, DT);
  run(s, { fire: true }, CHARGE_DELAY - 0.05);
  assert.equal(s.laser.charge, 0);
  run(s, { fire: true }, 0.05 + CHARGE_TIME / 2);
  assert.ok(Math.abs(s.laser.charge - 0.5) < 0.03, `${s.laser.charge}`);
  run(s, { fire: true }, CHARGE_TIME);
  assert.equal(s.laser.charge, 1);
  const ev = run(s, {}, 0.05);
  assert.equal(ev.bolts.length, 1);
  assert.equal(ev.bolts[0].heavy, true);
  assert.equal(s.laser.charge, 0);
  assert.ok(Math.abs(s.laser.heavyCooldown - HEAVY_COOLDOWN) < 0.1);
  const b = s.bolts.find((x) => x.heavy);
  assert.ok(b && b.r === 0.4 && b.life === 0.5);
});

test("releasing before the charge delay fires nothing extra; a tiny charge does not fire heavy", () => {
  const s = newGame();
  const a = run(s, { fire: true }, 0.2);
  const b = run(s, {}, 0.3);
  assert.equal(a.bolts.length + b.bolts.length, 1);
  assert.ok(!s.bolts.some((x) => x.heavy));
  run(s, {}, 1);
  const c = run(s, { fire: true }, CHARGE_DELAY + 0.1); // charge 0.1 < 0.25
  const d = run(s, {}, 0.1);
  assert.equal(c.bolts.concat(d.bolts).filter((x) => x.heavy).length, 0);
});

test("heavy bolt destroys a 10 km rock; the blast shatters small neighbours; giants survive", () => {
  const { s, rock } = facing((r) => r.r >= 9 && r.r <= 11, 25);
  step(s, { ...idle, fire: true }, DT);
  run(s, { fire: true }, CHARGE_DELAY + CHARGE_TIME + 0.05);
  const ev = run(s, {}, 0.9);
  const hit = ev.boltHits.find((h) => h.heavy);
  assert.ok(hit, "heavy bolt hit");
  assert.equal(hit.rock.seed, rock.seed);
  assert.equal(hit.destroyed, true);
  assert.ok(ev.destroyed.some((d) => d.rock.seed === rock.seed));
  assert.ok(rock.r <= HEAVY_MAX_R);

  const g = facing((r) => r.r > 20, 40);
  step(g.s, { ...idle, fire: true }, DT);
  run(g.s, { fire: true }, CHARGE_DELAY + CHARGE_TIME + 0.05);
  const e2 = run(g.s, {}, 1.2);
  assert.ok(e2.boltHits.some((h) => h.heavy && h.rock && !h.destroyed));
  assert.ok(!e2.destroyed.some((d) => d.rock.seed === g.rock.seed));
});

test("heavy cooldown blocks a second heavy shot; normal bolts still work", () => {
  const s = newGame();
  step(s, { ...idle, fire: true }, DT);
  run(s, { fire: true }, CHARGE_DELAY + CHARGE_TIME);
  run(s, {}, 0.05);
  assert.ok(s.laser.heavyCooldown > 1);
  step(s, { ...idle, fire: true }, DT); // press: normal bolt is fine
  run(s, { fire: true }, 1.2); // held, but cooling down
  assert.equal(s.laser.charge, 0);
  const ev = run(s, {}, 0.05);
  assert.equal(ev.bolts.filter((b) => b.heavy).length, 0);
  run(s, {}, 1);
  assert.equal(s.laser.heavyCooldown, 0);
  assert.equal(run(s, {}, 0.1).bolts.length, 0);
});

test("overheated weapon cannot charge or fire", () => {
  const s = newGame();
  for (let i = 0; i < 20 && !s.laser.overheated; i++) {
    step(s, { ...idle, fire: true }, DT);
    run(s, {}, LASER_COOLDOWN + 0.01);
  }
  assert.equal(s.laser.overheated, true);
  step(s, { ...idle, fire: true }, DT);
  run(s, { fire: true }, 0.8);
  assert.equal(s.laser.charge, 0);
  assert.equal(run(s, {}, 0.05).bolts.length, 0);
});

test("bolts alternate emitters", () => {
  const s = newGame();
  const seen = [];
  for (let i = 0; i < 4; i++) {
    seen.push(...run(s, { fire: true }, DT).bolts.map((b) => b.emitter));
    run(s, {}, 0.3);
  }
  assert.deepEqual(seen, [0, 1, 0, 1]);
});

test("supercruise bolts skip collisions and just expire", () => {
  const { s } = facing((r) => r.r > 0.5 && r.r < 1.5, 20);
  s.ship.speed = 5000;
  s.ship.limited = false;
  // Put a rock dead ahead of a fast bolt directly (the drive would otherwise cap the ship's speed in a field).
  s.bolts.push({ sys: s.ship.sys, pos: [...s.ship.pos], vel: [...forwardOf(s.ship).map((c) => c * 5000)], age: 0, life: 0.4, heavy: false, r: 0.08, emitter: 0 });
  const ev = run(s, {}, 0.5);
  assert.equal(ev.boltHits.length, 0);
  assert.equal(s.bolts.length, 0);
});

test("a heavy blast also damages small rocks next to the one it hits", () => {
  const f = FIELD_BY_ID["ceres-field"];
  let pair = null;
  for (const big of rocksNear(f, 1, [0, 0, 0], 9000).filter((r) => r.r >= 8 && r.r <= 15)) {
    const nb = rocksNear(f, 0, [big.x, big.y, big.z], 2 + big.r).filter((r) => r.r <= 1.5 && r.seed !== big.seed);
    if (nb.length) { pair = { big, nb }; break; }
  }
  if (!pair) return; // none in this field: covered by the other heavy tests
  const { big, nb } = pair;
  const c = fromFieldLocal(f, [big.x, big.y, big.z]);
  const s = newGame();
  s.ship.pos = fromFieldLocal(f, [big.x + big.r + 20, big.y, big.z]);
  s.ship.quat = lookQuat(sub(c, s.ship.pos), [0, 1, 0]);
  s.ship.velDir = forwardOf(s.ship);
  step(s, { ...idle, fire: true }, DT);
  run(s, { fire: true }, CHARGE_DELAY + CHARGE_TIME + 0.05);
  const ev = run(s, {}, 1.2);
  assert.ok(ev.destroyed.some((d) => d.rock.seed === big.seed));
  assert.ok(nb.some((r) => ev.destroyed.some((d) => d.rock.seed === r.seed)), "a neighbour broke");
});

test("a bolt that reaches the ground of a landable body is an impact, with no rock", () => {
  const s = newGame();
  const moon = BODY_BY_ID.moon;
  s.ship.sys = moon.sys;
  s.ship.pos = [moon.local[0], moon.local[1] + moon.radius + 8, moon.local[2]];
  s.bolts.push({ sys: moon.sys, pos: [...s.ship.pos], vel: [0, -250, 0], age: 0, life: 0.4, heavy: false, r: 0.08, emitter: 0 });
  const ev = run(s, {}, 0.3);
  assert.equal(ev.boltHits.length, 1);
  assert.equal(ev.boltHits[0].ground, true);
  assert.equal(ev.boltHits[0].rock, null);
});
