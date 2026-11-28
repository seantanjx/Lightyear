import test from "node:test";
import assert from "node:assert/strict";
import { upInDevice, toScreen, tiltPose, tiltControls, screenAngle } from "../public/js/tilt.js";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);
const D = Math.PI / 180;
const poseOf = (beta, gamma, angle) => tiltPose(toScreen(upInDevice(beta, gamma), angle));

test("upInDevice: upright portrait, flat, upside down", () => {
  const u = upInDevice(90, 0);
  near(u.x, 0); near(u.y, 1); near(u.z, 0);
  const f = upInDevice(0, 0);
  near(f.z, 1);
  const r = upInDevice(0, -90); // landscape, device top to the left: up is device +x
  near(r.x, 1); near(r.y, 0, 1e-9);
});

test("toScreen: rotations", () => {
  const u = { x: 0.3, y: 0.8, z: 0.5 };
  const a = toScreen(u, 0);
  near(a.x, 0.3); near(a.y, 0.8);
  const b = toScreen(u, 90);
  near(b.x, -0.8); near(b.y, 0.3); near(b.z, 0.5);
  const c = toScreen(u, 270);
  near(c.x, 0.8); near(c.y, -0.3);
});

test("landscape upright poses are level in both orientations", () => {
  for (const [g, ang] of [[-90, 90], [90, 270]]) {
    const s = toScreen(upInDevice(0, g), ang);
    near(s.x, 0, 1e-9); near(s.y, 1); near(s.z, 0, 1e-9);
  }
});

for (const ang of [90, 270]) {
  // Landscape upright: device up vector is +-x. Build poses by rotating the screen-space up vector.
  const gammaUp = ang === 90 ? -90 : 90;
  const level = () => {
    const p = poseOf(0, gammaUp, ang);
    near(p.wheel, 0, 1e-9);
    return p;
  };
  test(`clockwise wheel -> yaw + (angle ${ang})`, () => {
    const n = level();
    // phone turned clockwise by 20 deg: world up appears rotated counter-clockwise on screen: s = (-sin, cos)
    const phi = 20 * D;
    const p = tiltPose({ x: -Math.sin(phi), y: Math.cos(phi), z: 0 });
    const c = tiltControls(p, n);
    assert.ok(c.yaw > 0.5 && c.yaw < 1, `yaw ${c.yaw}`);
    near(c.pitch, 0, 1e-9);
    const ccw = tiltControls(tiltPose({ x: Math.sin(phi), y: Math.cos(phi), z: 0 }), n);
    assert.ok(ccw.yaw < -0.5);
  });
  test(`device angles map to the right wheel direction (angle ${ang})`, () => {
    // Right side of the screen down => world up has a screen-left (x<0) component.
    // In landscape, device beta moves the screen's x: sx = -uy (90) / +uy (270), uy = sin(beta).
    const n = level();
    const sign = ang === 90 ? 1 : -1; // beta>0 : right side down for 90, left side down for 270
    const c = tiltControls(poseOf(15, gammaUp, ang), n);
    assert.ok(sign * c.yaw > 0.3, `yaw ${c.yaw}`);
  });
  test(`push yoke away -> pitch - (angle ${ang})`, () => {
    const n = level();
    const phi = 15 * D;
    // top edge leans away from the user: up vector gains negative z
    const away = tiltControls(tiltPose({ x: 0, y: Math.cos(phi), z: -Math.sin(phi) }), n);
    assert.ok(away.pitch < -0.4, `pitch ${away.pitch}`);
    near(away.yaw, 0, 1e-9);
    const back = tiltControls(tiltPose({ x: 0, y: Math.cos(phi), z: Math.sin(phi) }), n);
    assert.ok(back.pitch > 0.4);
  });
}

test("deadzone, rescale and clamp", () => {
  const n = { wheel: 0, nose: 0 };
  const opts = { range: 25 * D, deadzone: 2 * D, sensitivity: 1 };
  assert.equal(tiltControls({ wheel: 1.5 * D, nose: -1.9 * D }, n, opts).yaw, 0);
  assert.equal(tiltControls({ wheel: 1.5 * D, nose: -1.9 * D }, n, opts).pitch, 0);
  near(tiltControls({ wheel: 0, nose: 27 * D }, n, opts).pitch, 1);
  near(tiltControls({ wheel: 0, nose: 14.5 * D }, n, opts).pitch, 12.5 / 25);
  assert.equal(tiltControls({ wheel: 0, nose: 80 * D }, n, opts).pitch, 1);
  assert.equal(tiltControls({ wheel: 80 * D, nose: 0 }, n, opts).yaw, -1);
  near(tiltControls({ wheel: 0, nose: 14.5 * D }, n, { ...opts, sensitivity: 2 }).pitch, 1);
});

test("angle wrap across +-pi", () => {
  const n = { wheel: 179 * D, nose: 0 };
  // 181 deg == -179 deg: a 2 deg step, inside the deadzone
  const c = tiltControls({ wheel: -179 * D, nose: 0 }, n);
  assert.equal(c.yaw, 0);
  const d = tiltControls({ wheel: -170 * D, nose: 0 }, n); // +11 deg ccw-ish
  near(d.yaw, -(11 - 2) / 25);
});

test("screenAngle fallbacks", () => {
  assert.equal(screenAngle({ screen: { orientation: { angle: 90 } } }), 90);
  assert.equal(screenAngle({ orientation: -90 }), 270);
  assert.equal(screenAngle({}), 0);
});
