// Tilt steering maths: pure, no DOM (tested under node).
// DeviceOrientationEvent beta/gamma -> where "up" is in the device frame -> in the current screen frame -> a
// steering-wheel angle and a yoke angle, relative to a neutral pose captured at (re)centre.

const D2R = Math.PI / 180;

// World-up unit vector in device coords (x right, y toward the top edge, z out of the screen), from the W3C
// Z-X'-Y'' angles. Phone upright in portrait (beta 90, gamma 0) -> (0, 1, 0).
export function upInDevice(betaDeg, gammaDeg) {
  const b = betaDeg * D2R;
  const g = gammaDeg * D2R;
  return { x: -Math.cos(b) * Math.sin(g), y: Math.sin(b), z: Math.cos(b) * Math.cos(g) };
}

// Same vector in the displayed screen's coords (x right, y up on screen, z out of screen).
// angleDeg = screen.orientation.angle (90: device top points left; 270: device top points right).
export function toScreen(u, angleDeg) {
  const t = angleDeg * D2R;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return { x: u.x * c - u.y * s, y: u.x * s + u.y * c, z: u.z };
}

// wheel: rotation of "up" within the screen plane (0 = level; negative = phone turned clockwise, right side down).
// nose: how far the top edge leans back toward the user relative to the screen plane (positive = toward the user).
export function tiltPose(s) {
  return { wheel: Math.atan2(s.x, s.y), nose: Math.atan2(s.z, Math.hypot(s.x, s.y)) };
}

const wrap = (a) => {
  let r = a % (2 * Math.PI);
  if (r > Math.PI) r -= 2 * Math.PI;
  else if (r <= -Math.PI) r += 2 * Math.PI;
  return r;
};

// Deflection from the neutral pose -> { yaw, pitch } in [-1, 1].
// Turning the phone like a steering wheel clockwise -> yaw +. Pushing the yoke (top edge away from the player) -> pitch -.
export function tiltControls(pose, neutral, { range = 25 * D2R, deadzone = 2 * D2R, sensitivity = 1 } = {}) {
  const axis = (d) => {
    const m = Math.abs(d);
    if (m <= deadzone) return 0;
    const v = ((m - deadzone) * sensitivity) / range;
    return Math.sign(d) * Math.min(1, v);
  };
  const dWheel = wrap(pose.wheel - neutral.wheel);
  const dNose = wrap(pose.nose - neutral.nose);
  return { yaw: axis(-dWheel) || 0, pitch: axis(dNose) || 0 };
}

// Browser helper (reads globals, but only when called): current screen orientation angle in degrees.
export function screenAngle(env = globalThis) {
  const a = env.screen?.orientation?.angle;
  if (Number.isFinite(a)) return a;
  const w = env.orientation;
  return Number.isFinite(w) ? (w + 360) % 360 : 0;
}
