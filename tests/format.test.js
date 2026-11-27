import { test } from "node:test";
import assert from "node:assert/strict";
import { C_KM_S } from "../public/js/data.js";
import { angleDeg, compareSpeed, distance, duration, range, speedParts } from "../public/js/format.js";

test("compareSpeed picks the largest reference at or below the speed", () => {
  assert.equal(compareSpeed(0), "");
  assert.equal(compareSpeed(0.05), "");
  assert.equal(compareSpeed(3.9), "≈ 0.50× LEO orbital speed");
  assert.equal(compareSpeed(7.8), "≈ 1.0× LEO orbital speed");
  assert.equal(compareSpeed(14), "≈ 1.3× Earth escape velocity");
  assert.equal(compareSpeed(17.5), "≈ 1.0× Voyager 1");
  assert.equal(compareSpeed(40), "≈ 1.3× Earth around the Sun");
  assert.equal(compareSpeed(595), "≈ 3.1× Parker Solar Probe");
});

test("compareSpeed switches to light from 0.1 c and handles huge multiples", () => {
  assert.equal(compareSpeed(0.1 * C_KM_S), "≈ 0.10× light");
  assert.equal(compareSpeed(450 * C_KM_S), "≈ 450× light");
  assert.equal(compareSpeed(3e6 * C_KM_S), "≈ 3.00×10⁶× light");
});

test("speed and distance formatting", () => {
  assert.deepEqual(speedParts(12.3456), ["12.3", "km/s"]);
  assert.deepEqual(speedParts(2 * C_KM_S), ["2.00", "c"]);
  assert.equal(distance(1500), "1,500 km");
  assert.match(distance(5e8), /AU$/);
  assert.match(distance(1e14), /ly$/);
  assert.equal(duration(90), "1 m 30 s");
  assert.equal(angleDeg(Math.PI / 2), "90°");
  assert.equal(angleDeg(0.1), "5.7°");
});

test("range reads metres under 1 km and km above", () => {
  assert.equal(range(0.4567), "457 m");
  assert.equal(range(3.456), "3.46 km");
  assert.equal(range(42.34), "42.3 km");
});
