// Touch controls: fixed 360-degree joystick (left), vertical throttle bar (right), round hold/toggle buttons,
// free-look drag, optional tilt steering.
// Builds its own DOM inside `root`; frame(dt) returns a partial control frame that input.js merges like the gamepad.
import { screenAngle, tiltControls, tiltPose, toScreen, upInDevice } from "./tilt.js";

const THR_DEAD = 0.15; // throttle rest band
const THR_BOOST = 0.85; // above this: thrust + boost
const STICK_DEADZONE = 0.08;
const LOOK_GAIN = 0.005; // rad per px at sensitivity 1
const LOOK_TAU = 0.18; // s: free look springs back
const LOOK_MAX_YAW = (150 * Math.PI) / 180;
const LOOK_MAX_PITCH = (80 * Math.PI) / 180;
const ALIGN_BREAK = 0.3; // steering deflection that cancels auto-align
const TILT_WAIT_MS = 1500;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clamp1 = (v) => clamp(v, -1, 1);

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function createTouchControls({ root, enabled = () => true, onAction = () => {}, settings = { sensitivity: 1, invertY: false } }) {
  let mode = "cruise";
  let steering = "stick";
  let throttle = 0; // -1 (brake) .. +1 (boost), 0 at rest
  let alignOn = false;
  let fireLatch = false;
  let charge = 0;
  const look = { yaw: 0, pitch: 0 };
  const ptrs = new Map(); // pointerId -> { kind: "stick"|"thr"|"look"|"btn"|"tap", btn?, x, y }
  const stick = { x: 0, y: 0 }; // x right +, y down +, unit disc
  let tiltPoseNow = null;
  let tiltNeutral = null;
  let tiltListening = false;
  let tiltEvents = 0;

  // --- DOM ------------------------------------------------------------------------------
  root.replaceChildren();
  const zoneL = h("div", "t-zone t-zone-l");
  zoneL.dataset.zone = "left";
  const zoneR = h("div", "t-zone t-zone-r");
  zoneR.dataset.zone = "right";
  const base = h("div", "t-stick");
  const knob = h("div", "t-knob rest");
  base.append(knob);

  // Throttle bar: zone backgrounds + tick labels + thumb; v in [-1, 1], up +.
  const thr = h("div", "t-throttle");
  thr.dataset.throttle = "1";
  const segs = {};
  for (const z of ["boost", "thrust", "rest", "brake"]) {
    segs[z] = h("i", `t-seg t-seg-${z}`);
    thr.append(segs[z]);
  }
  const thrLabels = {
    boost: h("span", "t-tick t-tick-boost", "BOOST"),
    thrust: h("span", "t-tick t-tick-thrust", "THRUST"),
    brake: h("span", "t-tick t-tick-brake", "BRAKE"),
  };
  const thumb = h("div", "t-thumb rest");
  thr.append(thrLabels.boost, thrLabels.thrust, thrLabels.brake, thumb);

  const labels = {}; // btn -> { glyph, cap } elements, for the hover relabel
  const btns = {};
  function button(name, cls, glyph, cap, parent) {
    const b = h("button", `t-btn ${cls}`);
    b.type = "button";
    b.dataset.btn = name;
    const g = h("b", "", glyph);
    b.append(g);
    let c = null;
    if (cap != null) {
      c = h("small", "", cap);
      b.append(c);
    }
    labels[name] = { g, c };
    btns[name] = b;
    parent.append(b);
    return b;
  }

  const top = h("div", "t-top");
  button("pause", "t-small", "II", "pause", top);
  button("nav", "t-small", "◎", "nav", top);
  button("camera", "t-small", "◉", "cam", top);
  button("prev", "t-small", "◀", "tgt", top);
  button("next", "t-small", "▶", "tgt", top);
  button("recenter", "t-small t-recenter", "⌖", "centre", top);

  const rollG = h("div", "t-roll");
  button("rollL", "t-hold", "◀", "roll", rollG);
  button("rollR", "t-hold", "▶", "roll", rollG);

  const cl = h("div", "t-cluster");
  button("align", "t-toggle t-a-align", "ALIGN", null, cl);
  button("stop", "t-hold t-a-stop", "STOP", null, cl);
  button("fire", "t-hold t-a-fire", "FIRE", null, cl);

  root.append(zoneL, zoneR, base, thr, top, rollG, cl);

  const HOLD = new Set(["rollL", "rollR", "stop", "fire"]);
  const TOGGLE = new Set(["align"]);

  function relabel() {
    const hv = mode === "hover";
    labels.rollL.c.textContent = labels.rollR.c.textContent = hv ? "strafe" : "roll";
    thrLabels.thrust.textContent = hv ? "FWD" : "THRUST";
    thrLabels.brake.textContent = hv ? "BACK" : "BRAKE";
    thrLabels.boost.textContent = hv ? "FAST" : "BOOST";
    labels.stop.g.textContent = hv ? "HOLD" : "STOP";
    root.classList.toggle("t-hover", hv);
  }
  relabel();

  const held = (name) => {
    for (const p of ptrs.values()) if (p.kind === "btn" && p.btn === name) return true;
    return false;
  };
  function paint() {
    for (const [name, b] of Object.entries(btns)) {
      const on = name === "align" ? alignOn : held(name);
      b.classList.toggle("on", on);
    }
  }

  // --- buttons --------------------------------------------------------------------------
  function press(name) {
    if (name === "fire") fireLatch = true;
  }

  function beginButton(e, name) {
    if (HOLD.has(name)) {
      ptrs.set(e.pointerId, { kind: "btn", btn: name });
      press(name);
    } else if (TOGGLE.has(name)) {
      ptrs.set(e.pointerId, { kind: "tap" });
      alignOn = !alignOn;
    } else {
      ptrs.set(e.pointerId, { kind: "tap" });
      if (name === "pause") onAction("escape");
      else if (name === "nav") onAction("nav");
      else if (name === "camera") onAction("camera");
      else if (name === "prev") onAction("target", -1);
      else if (name === "next") onAction("target", 1);
      else if (name === "recenter") recenter();
    }
    paint();
  }

  // --- pointers -------------------------------------------------------------------------
  const hasKind = (k) => [...ptrs.values()].some((p) => p.kind === k);

  const stickCentre = () => {
    const r = base.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width / 2 };
  };
  function moveStick(e) {
    const c = stickCentre();
    let dx = (e.clientX - c.x) / c.r;
    let dy = (e.clientY - c.y) / c.r;
    const m = Math.hypot(dx, dy);
    if (m > 1) {
      dx /= m;
      dy /= m;
    }
    stick.x = dx;
    stick.y = dy;
    // knob travels to the base rim
    const lim = c.r - knob.offsetWidth / 2;
    knob.style.transform = `translate(${dx * lim}px, ${dy * lim}px)`;
  }
  function setThrottle(v) {
    throttle = clamp1(v);
    const r = thr.getBoundingClientRect();
    const half = (r.height - thumb.offsetHeight) / 2;
    thumb.style.transform = `translateY(${-throttle * half}px)`;
    paintThrottle();
  }
  function throttleFromY(y) {
    const r = thr.getBoundingClientRect();
    const half = (r.height - thumb.offsetHeight) / 2;
    return (r.top + r.height / 2 - y) / half;
  }
  function paintThrottle() {
    const z = throttle > THR_BOOST ? "boost" : throttle > THR_DEAD ? "thrust" : throttle < -THR_DEAD ? "brake" : "rest";
    for (const [k, el] of Object.entries(segs)) el.classList.toggle("on", k === z);
    thr.dataset.zone = z;
  }
  function releaseStick() {
    stick.x = stick.y = 0;
    knob.classList.add("rest");
    knob.style.transform = "";
  }
  function releaseThrottle() {
    throttle = 0;
    thumb.classList.add("rest");
    thumb.style.transform = "";
    paintThrottle();
  }
  paintThrottle();

  root.addEventListener("pointerdown", (e) => {
    const b = e.target.closest?.("[data-btn]");
    const t = !b && e.target.closest?.("[data-throttle]");
    const z = !b && !t && e.target.closest?.("[data-zone]");
    if (!b && !t && !z) return;
    e.preventDefault();
    if (!enabled()) return;
    try {
      e.target.setPointerCapture?.(e.pointerId);
    } catch {}
    if (b) return beginButton(e, b.dataset.btn);
    if (t) {
      if (hasKind("thr")) return;
      ptrs.set(e.pointerId, { kind: "thr" });
      thumb.classList.remove("rest");
      setThrottle(throttleFromY(e.clientY));
      return;
    }
    const useStick = z.dataset.zone === "left" && steering === "stick" && !hasKind("stick");
    if (useStick) {
      ptrs.set(e.pointerId, { kind: "stick" });
      knob.classList.remove("rest");
      moveStick(e);
    } else {
      ptrs.set(e.pointerId, { kind: "look", x: e.clientX, y: e.clientY });
    }
  });

  function onMove(e) {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    if (p.kind === "stick") {
      moveStick(e);
    } else if (p.kind === "thr") {
      setThrottle(throttleFromY(e.clientY));
    } else if (p.kind === "look") {
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      look.yaw = clamp(look.yaw + dx * LOOK_GAIN * settings.sensitivity, -LOOK_MAX_YAW, LOOK_MAX_YAW);
      look.pitch = clamp(look.pitch - dy * LOOK_GAIN * settings.sensitivity, -LOOK_MAX_PITCH, LOOK_MAX_PITCH);
    } else if (p.kind === "btn") {
      // Slide-over: whichever hold button is under the finger is the one pressed.
      const under = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("[data-btn]");
      const name = under && HOLD.has(under.dataset.btn) ? under.dataset.btn : null;
      if (name !== p.btn) {
        p.btn = name;
        if (name) press(name);
        paint();
      }
    }
  }
  function onUp(e) {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    ptrs.delete(e.pointerId);
    if (p.kind === "stick") releaseStick();
    else if (p.kind === "thr") releaseThrottle();
    paint();
  }
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  // No page zoom/scroll/menus from the control layer.
  root.addEventListener("contextmenu", (e) => e.preventDefault());
  document.addEventListener("gesturestart", (e) => e.preventDefault());

  function releaseAll() {
    ptrs.clear();
    releaseStick();
    releaseThrottle();
    fireLatch = false;
    paint();
  }

  // --- tilt -----------------------------------------------------------------------------
  function onOrient(e) {
    if (e.beta == null || e.gamma == null) return;
    tiltEvents++;
    tiltPoseNow = tiltPose(toScreen(upInDevice(e.beta, e.gamma), screenAngle()));
  }
  function listenTilt() {
    if (tiltListening) return;
    tiltListening = true;
    window.addEventListener("deviceorientation", onOrient);
  }
  function recenter() {
    tiltNeutral = null; // the next frame captures the then-current pose
  }
  // Must be called from a user gesture (iOS). Resolves true once orientation events are flowing.
  function requestTiltPermission() {
    let perm = null;
    try {
      const DOE = window.DeviceOrientationEvent;
      if (typeof DOE?.requestPermission === "function") perm = DOE.requestPermission(); // synchronously, inside the gesture
    } catch {
      return Promise.resolve(false);
    }
    return (async () => {
      if (perm) {
        let r = "denied";
        try {
          r = await perm;
        } catch {}
        if (r !== "granted") return false;
      }
      listenTilt();
      const start = tiltEvents;
      const t0 = performance.now();
      while (tiltEvents === start && performance.now() - t0 < TILT_WAIT_MS) await new Promise((r) => setTimeout(r, 50));
      return tiltEvents > start;
    })();
  }

  // --- frame ----------------------------------------------------------------------------
  function frame(dt) {
    if (!hasKind("look")) {
      const f = Math.exp(-dt / LOOK_TAU);
      look.yaw *= f;
      look.pitch *= f;
      if (Math.abs(look.yaw) < 1e-4) look.yaw = 0;
      if (Math.abs(look.pitch) < 1e-4) look.pitch = 0;
    }
    let yaw = 0;
    let pitch = 0; // nose up +
    if (steering === "stick") {
      const m = Math.hypot(stick.x, stick.y);
      if (m >= STICK_DEADZONE) {
        const s = (m - STICK_DEADZONE) / (1 - STICK_DEADZONE) / m;
        yaw = stick.x * s;
        pitch = -stick.y * s;
      }
    } else if (tiltPoseNow) {
      if (!tiltNeutral) tiltNeutral = { ...tiltPoseNow };
      const c = tiltControls(tiltPoseNow, tiltNeutral, { sensitivity: 1 });
      yaw = c.yaw;
      pitch = c.pitch;
    }
    yaw = clamp1(yaw * settings.sensitivity);
    pitch = clamp1(pitch * settings.sensitivity);
    if (settings.invertY) pitch = -pitch;
    if (alignOn && Math.hypot(yaw, pitch) > ALIGN_BREAK) {
      alignOn = false;
      paint();
    }
    const out = {
      pitch,
      yaw,
      roll: (held("rollR") ? 1 : 0) - (held("rollL") ? 1 : 0),
      thrust: throttle > THR_DEAD,
      brake: throttle < -THR_DEAD,
      boost: throttle > THR_BOOST,
      stop: held("stop"),
      align: alignOn,
      fire: held("fire") || fireLatch,
      look: { yaw: look.yaw, pitch: look.pitch },
    };
    fireLatch = false;
    return out;
  }

  return {
    frame,
    releaseAll,
    recenter,
    requestTiltPermission,
    setMode(m) {
      const next = m === "hover" ? "hover" : "cruise";
      if (next === mode) return;
      mode = next;
      relabel();
    },
    setSteering(s) {
      steering = s === "tilt" ? "tilt" : "stick";
      root.classList.toggle("t-tilt", steering === "tilt");
      if (steering === "tilt") {
        listenTilt(); // Android needs no permission; iOS only delivers events once granted
        recenter();
      } else {
        for (const [id, p] of ptrs) if (p.kind === "stick") ptrs.delete(id);
        releaseStick();
      }
    },
    // Heavy-shot charge 0..1, drawn as a ring around FIRE.
    setCharge(c) {
      const v = Math.round(clamp(c || 0, 0, 1) * 100) / 100;
      if (v !== charge) {
        charge = v;
        btns.fire.style.setProperty("--c", v);
        btns.fire.classList.toggle("charging", v > 0);
      }
    },
    show(on) {
      root.hidden = !on;
    },
    get steering() {
      return steering;
    },
  };
}
