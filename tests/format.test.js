import { test } from "node:test";
import assert from "node:assert/strict";
import { C_KM_S } from "../public/js/data.js";
import { altitude, driveCap, pipCount, angleDeg, compareSpeed, distance, duration, gravity, metresPerSecond, range, speedParts, touchdownCheck } from "../public/js/format.js";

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

test("altitude reads metres under 10 km and km above", () => {
  assert.equal(altitude(0.3), "300 m");
  assert.equal(altitude(0.00049), "0 m");
  assert.equal(altitude(-1), "0 m");
  assert.equal(altitude(9.9996), "10000 m");
  assert.equal(altitude(12.34), "12.3 km");
  assert.equal(altitude(1234.5), "1,235 km");
});

test("metresPerSecond, gravity", () => {
  assert.equal(metresPerSecond(0.0019), "1.9 m/s");
  assert.equal(metresPerSecond(-0.0123), "−12 m/s");
  assert.equal(metresPerSecond(0.0123, true), "+12 m/s");
  assert.equal(metresPerSecond(0), "0.0 m/s");
  assert.equal(gravity(1.62), "1.62 m/s² (0.17 g)");
  assert.equal(gravity(9.81), "9.81 m/s² (1.00 g)");
});

test("touchdownCheck flags the limits", () => {
  const lim = { vs: 0.004, hs: 0.006, slope: 0.4363 };
  const ok = touchdownCheck({ vs: -0.003, hs: 0.001, slope: 0.1 }, lim);
  assert.equal(ok.safe, true);
  assert.equal(ok.vsLevel, "ok");
  assert.equal(touchdownCheck({ vs: 0.05, hs: 0, slope: 0 }, lim).safe, true); // climbing is fine
  assert.equal(touchdownCheck({ vs: -0.009, hs: 0, slope: 0 }, lim).vsLevel, "warn");
  assert.equal(touchdownCheck({ vs: -0.017, hs: 0, slope: 0 }, lim).vsLevel, "danger");
  const bad = touchdownCheck({ vs: -0.005, hs: 0.01, slope: 0.5 }, lim);
  assert.deepEqual(bad.issues, ["descent too fast", "drifting", "slope too steep"]);
  assert.equal(bad.slopeBad, true);
});

test("driveCap never prints Infinity", () => {
  assert.equal(driveCap(120), "120 km/s");
  assert.equal(driveCap(12), "12.0 km/s");
  assert.equal(driveCap(Infinity), "none");
});

test("pipCount falls back to an arc for huge or infinite pulse counts", () => {
  assert.equal(pipCount(1), 1);
  assert.equal(pipCount(16), 16);
  assert.equal(pipCount(17), null);
  assert.equal(pipCount(Infinity), null);
});
