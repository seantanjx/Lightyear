// Input: mouse "virtual stick" (pointer lock), keyboard, free look, gamepad.
// Produces one control frame per call to frame(dt); discrete actions go through onAction.

const STICK_DEADZONE = 0.05;
const STICK_TAU = 0.6; // s: return to centre once the mouse is idle
const MOUSE_GAIN = 0.004; // stick units per pixel at sensitivity 1
const LOOK_GAIN = 0.0025; // rad per pixel at sensitivity 1
const LOOK_TAU = 0.18; // s: free look springs back
const LOOK_MAX_YAW = (150 * Math.PI) / 180;
const LOOK_MAX_PITCH = (80 * Math.PI) / 180;
const PAD_DEADZONE = 0.12;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp1 = (v) => clamp(v, -1, 1);

const ACTION_KEYS = {
  KeyC: ["camera"],
  KeyN: ["nav"],
  KeyO: ["orbits"],
  KeyH: ["hud"],
  KeyM: ["mute"],
  Backquote: ["stats"],
  Escape: ["escape"],
};

export function createInput({ target, enabled = () => true, onAction = () => {}, onLock = () => {}, onLockError = () => {}, touch = null }) {
  const settings = { sensitivity: 1, invertY: false };
  const keys = new Set();
  const stick = { x: 0, y: 0 }; // x: right +, y: down + (raw mouse sense)
  const look = { yaw: 0, pitch: 0 }; // yaw: right +, pitch: up +
  let rmb = false;
  let lmb = false; // fire (only counts while pointer-locked)
  // A press fires one plasma bolt (the sim edge-detects `fire`) and holding charges a heavy shot, so a
  // press and release that both land between two frames must still show up: every press latches this
  // flag, and the next frame reports fire = true at least once, then clears it.
  let fireLatch = false;
  let alt = false;
  let moved = false;
  let locked = false;
  const padPrev = {};
  const inject = {}; // for automated tests: any control field set here is merged into the frame

  const freeLook = () => rmb || alt;

  function releaseAll() {
    keys.clear();
    rmb = false;
    lmb = false;
    fireLatch = false;
    alt = false;
    touch?.releaseAll();
  }

  // --- keyboard
  const typing = (e) => ["INPUT", "SELECT", "TEXTAREA"].includes(e.target?.tagName);
  window.addEventListener("keydown", (e) => {
    if (e.code === "AltLeft" || e.code === "AltRight") {
      alt = true;
      if (enabled()) e.preventDefault();
      return;
    }
    if (typing(e) && e.code !== "Escape" && !enabled()) return;
    keys.add(e.code);
    if (e.code === "Space" && !e.repeat && enabled()) fireLatch = true;
    if (e.code === "Tab") {
      if (!enabled()) return;
      e.preventDefault();
      if (!e.repeat) onAction("target", e.shiftKey ? -1 : 1);
      return;
    }
    const act = ACTION_KEYS[e.code];
    if (act) {
      if (e.code === "Escape" || enabled()) {
        e.preventDefault();
        if (!e.repeat) onAction(act[0]);
      }
      return;
    }
    if (enabled() && /^(Key[WSADQEFX]|Space|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/.test(e.code)) e.preventDefault();
  });
  window.addEventListener("keyup", (e) => {
    if (e.code === "AltLeft" || e.code === "AltRight") alt = false;
    keys.delete(e.code);
  });
  window.addEventListener("blur", releaseAll);

  // --- mouse
  document.addEventListener("mousemove", (e) => {
    if (!locked || !enabled()) return;
    const dx = e.movementX || 0;
    const dy = e.movementY || 0;
    if (dx === 0 && dy === 0) return;
    if (freeLook()) {
      look.yaw = clamp(look.yaw + dx * LOOK_GAIN * settings.sensitivity, -LOOK_MAX_YAW, LOOK_MAX_YAW);
      look.pitch = clamp(look.pitch - dy * LOOK_GAIN * settings.sensitivity, -LOOK_MAX_PITCH, LOOK_MAX_PITCH);
      return;
    }
    moved = true;
    stick.x += dx * MOUSE_GAIN * settings.sensitivity;
    stick.y += dy * MOUSE_GAIN * settings.sensitivity;
    const m = Math.hypot(stick.x, stick.y);
    if (m > 1) {
      stick.x /= m;
      stick.y /= m;
    }
  });
  document.addEventListener("mousedown", (e) => {
    if (e.button === 2 && enabled()) rmb = true;
    // The click that engages pointer lock arrives while !locked, so it never fires.
    if (e.button === 0 && enabled() && locked) {
      lmb = true;
      fireLatch = true;
    }
  });
  document.addEventListener("mouseup", (e) => {
    if (e.button === 2) rmb = false;
    if (e.button === 0) lmb = false;
  });
  document.addEventListener("contextmenu", (e) => e.preventDefault());
  target.addEventListener("click", () => {
    if (enabled() && !locked) requestLock();
  });

  // --- pointer lock
  document.addEventListener("pointerlockchange", () => {
    locked = document.pointerLockElement === target;
    if (!locked) {
      rmb = false;
      lmb = false;
      fireLatch = false;
      alt = false;
    }
    onLock(locked);
  });
  document.addEventListener("pointerlockerror", () => onLockError());

  function requestLock() {
    try {
      const r = target.requestPointerLock?.();
      if (r && typeof r.catch === "function") r.catch(() => onLockError());
    } catch {
      onLockError();
    }
  }
  function exitLock() {
    try {
      document.exitPointerLock?.();
    } catch {}
  }

  // --- gamepad
  const dz = (v) => (Math.abs(v) < PAD_DEADZONE ? 0 : Math.sign(v) * ((Math.abs(v) - PAD_DEADZONE) / (1 - PAD_DEADZONE)));
  function readPad() {
    let pad = null;
    try {
      pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p && p.connected);
    } catch {}
    if (!pad) return null;
    const b = (i) => pad.buttons[i]?.pressed ?? false;
    const edge = (name, i, fn) => {
      const now = b(i);
      if (now && !padPrev[name] && enabled()) fn();
      padPrev[name] = now;
    };
    edge("Y", 3, () => onAction("camera"));
    edge("RB", 5, () => (fireLatch = true));
    edge("DL", 14, () => onAction("target", -1));
    edge("DR", 15, () => onAction("target", 1));
    const ax = (i) => dz(pad.axes[i] ?? 0);
    return {
      yaw: ax(0),
      pitch: settings.invertY ? ax(1) : -ax(1),
      roll: ax(2),
      thrust: (pad.buttons[7]?.value ?? 0) > 0.2,
      brake: (pad.buttons[6]?.value ?? 0) > 0.2,
      boost: b(0),
      stop: b(1),
      align: b(2),
      fire: b(5),
    };
  }

  function frame(dt) {
    const k = (c) => (keys.has(c) ? 1 : 0);
    // Mouse stick: idle -> drift back to centre.
    if (!moved && !freeLook()) {
      const f = Math.exp(-dt / STICK_TAU);
      stick.x *= f;
      stick.y *= f;
    }
    moved = false;
    // Free look springs back when released.
    if (!freeLook()) {
      const f = Math.exp(-dt / LOOK_TAU);
      look.yaw *= f;
      look.pitch *= f;
      if (Math.abs(look.yaw) < 1e-4) look.yaw = 0;
      if (Math.abs(look.pitch) < 1e-4) look.pitch = 0;
    }
    // Deadzone on the stick magnitude, rescaled so the edge of the dead zone is 0.
    const m = Math.hypot(stick.x, stick.y);
    const s = m < STICK_DEADZONE ? 0 : (m - STICK_DEADZONE) / (1 - STICK_DEADZONE) / m;
    const sx = stick.x * s;
    const sy = stick.y * s;
    const pad = readPad();
    const tc = touch ? touch.frame(dt) : null; // touch controls merge like the gamepad

    const out = {
      pitch: clamp1((settings.invertY ? sy : -sy) + k("ArrowUp") - k("ArrowDown") + (pad?.pitch ?? 0) + (tc?.pitch ?? 0)),
      yaw: clamp1(sx + k("KeyD") + k("ArrowRight") - k("KeyA") - k("ArrowLeft") + (pad?.yaw ?? 0) + (tc?.yaw ?? 0)),
      roll: clamp1(k("KeyE") - k("KeyQ") + (pad?.roll ?? 0) + (tc?.roll ?? 0)),
      thrust: keys.has("KeyW") || !!pad?.thrust || !!tc?.thrust,
      brake: keys.has("KeyS") || !!pad?.brake || !!tc?.brake,
      boost: keys.has("ShiftLeft") || keys.has("ShiftRight") || !!pad?.boost || !!tc?.boost,
      stop: keys.has("KeyX") || !!pad?.stop || !!tc?.stop,
      align: keys.has("KeyF") || !!pad?.align || !!tc?.align,
      fire: lmb || keys.has("Space") || !!pad?.fire || !!tc?.fire || fireLatch,
      look: tc && (tc.look.yaw || tc.look.pitch) ? tc.look : { yaw: look.yaw, pitch: look.pitch },
      stick: { x: sx, y: sy },
    };
    fireLatch = false;
    for (const [key, v] of Object.entries(inject)) {
      if (typeof v === "boolean") out[key] = out[key] || v;
      else if (typeof v === "number") out[key] = clamp1(out[key] + v);
    }
    return out;
  }

  return {
    settings,
    inject,
    frame,
    releaseAll,
    requestLock,
    exitLock,
    get locked() {
      return locked;
    },
  };
}
