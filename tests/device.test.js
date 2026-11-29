import { test } from "node:test";
import assert from "node:assert/strict";
import { detectTouch } from "../public/js/device.js";
import { autoPlan, clampQuality } from "../public/js/render/quality.js";

const env = ({ points = 0, coarse = false, fine = true, search = "" }) => ({
  location: { search },
  navigator: { maxTouchPoints: points },
  matchMedia: (q) => ({ matches: q === "(pointer: coarse)" ? coarse : q === "(any-pointer: fine)" ? fine : false }),
});

test("detectTouch: phones and iPads are touch, laptops (even with touch screens) are not", () => {
  assert.equal(detectTouch(env({ points: 5, coarse: true, fine: false })), true); // phone
  assert.equal(detectTouch(env({ points: 5, coarse: true, fine: true })), true); // iPad + keyboard/trackpad, coarse primary
  assert.equal(detectTouch(env({ points: 0, coarse: false, fine: true })), false); // desktop
  assert.equal(detectTouch(env({ points: 10, coarse: false, fine: true })), false); // touch-screen laptop
  assert.equal(detectTouch(env({ points: 0, search: "?touch=1" })), true);
  assert.equal(detectTouch(env({ points: 5, coarse: true, fine: false, search: "?touch=0" })), false);
  assert.equal(detectTouch({}), false);
});

test("clampQuality: touch devices never get high", () => {
  assert.equal(clampQuality("high", true), "medium");
  assert.equal(clampQuality("medium", true), "medium");
  assert.equal(clampQuality("low", true), "low");
  assert.equal(clampQuality("auto", true), "auto");
  assert.equal(clampQuality("high", false), "high");
  assert.equal(clampQuality("bogus", false), "auto");
});

test("autoPlan: touch starts on medium (never high), pixel ratio capped at 2", () => {
  const p = autoPlan("integrated", 3, 852, 393, true);
  assert.deepEqual([p.start, p.top], ["medium", "medium"]);
  assert.ok(p.maxPr <= 2 && p.startPr <= p.maxPr);
  assert.equal(autoPlan("discrete", 1, 1920, 1080).top, "high");
});
