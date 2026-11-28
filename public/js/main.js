// Entry point: load the save, create the renderer, run the loop (input -> sim -> render -> HUD).
import { BODIES, BODY_BY_ID } from "./data.js";
import * as sim from "./sim.js";
import * as asteroids from "./asteroids.js";
import * as store from "./save.js";
import { createInput } from "./input.js";
import { GEAR_ALT_KM, createHud } from "./hud.js";
import { gravityOf } from "./terrain.js";
import { createAudio } from "./audio.js";
import { IS_TOUCH } from "./device.js";
import { createTouchControls } from "./touch.js";

const AUTOSAVE_MS = 5000;
const MAX_FRAME_DT = 0.1;
const MAX_SUBSTEP = 1 / 60;
const IDLE = { pitch: 0, yaw: 0, roll: 0, thrust: false, brake: false, boost: false, stop: false, align: false, fire: false };

const HOVER_THRUST_MS2 = sim.HOVER_THRUST * 1000; // m/s^2, full climb authority

const $ = (id) => document.getElementById(id);

async function boot() {
  document.documentElement.classList.toggle("touch", IS_TOUCH);
  const settings = store.loadSettings();
  const audio = createAudio();
  audio.setVolume(settings.volume);
  audio.setMuted(settings.muted);

  // Save: localStorage. A save from a newer client is never overwritten.
  const saved = await store.load();
  let readOnly = sim.isNewerSchema(saved);
  let state = sim.fromSave(saved);

  const canvas = $("view");
  let renderer;
  try {
    const mod = await import("./render/index.js");
    renderer = await mod.createRenderer(canvas, { quality: settings.quality });
  } catch (e) {
    console.error("renderer failed to start", e);
    hud0Error(`Renderer failed to start: ${e?.message ?? e}`);
    return;
  }
  renderer.setQuality(settings.quality);
  renderer.setOption("orbits", true);

  let started = false;
  let paused = true;
  let pausedAt = 0;
  let orbits = true;

  // Touch devices: on-screen controls (merged into the input frame like a gamepad); never pointer lock.
  let touch = null;
  if (IS_TOUCH) {
    touch = createTouchControls({ root: $("touch"), enabled: () => started && !paused, onAction: handleAction, settings });
    touch.setSteering(settings.steering);
  }

  const input = createInput({
    touch,
    target: canvas,
    enabled: () => started && !paused,
    onAction: handleAction,
    onLock: (locked) => {
      if (!locked && started && !paused) pause();
    },
    onLockError: () => {}, // run unlocked; a later click on the view retries
  });
  input.settings.sensitivity = settings.sensitivity;
  input.settings.invertY = settings.invertY;

  const hud = createHud({
    overlay: $("overlay"),
    actions: {
      setTarget: (id) => setTarget(id),
      newGame: () => newGame(),
      resume: () => resume(),
      exportSave: () => exportSave(),
      importSave: (file) => importSave(file),
    },
    onSetting: applySetting,
  });
  if (readOnly) {
    hud.setBanner("This save was written by a newer version of Lightyear. Running read-only: your progress will not be saved.");
  }

  // The menu shows the steering actually in effect (tilt can fall back to the stick without changing the stored choice).
  function syncUi() {
    hud.syncSettings({ ...settings, steering: touch?.steering ?? settings.steering }, state.settings.camera);
  }
  syncUi();

  // --- targets / settings / actions -----------------------------------------------------

  function setTarget(id) {
    if (state.targetId === id) return;
    state.targetId = id;
    audio.blip();
  }

  function cycleTarget(dir) {
    const ship = state.ship;
    const order = [...BODIES].sort((a, b) => sim.surfaceDistance(ship, a) - sim.surfaceDistance(ship, b));
    const i = order.findIndex((b) => b.id === state.targetId);
    setTarget(order[(i + dir + order.length) % order.length].id);
  }

  function applySetting(key, value) {
    if (key === "camera") {
      state.settings.camera = value === "first" ? "first" : "third";
      return;
    }
    settings[key] = value;
    if (key === "sensitivity") input.settings.sensitivity = value;
    else if (key === "invertY") input.settings.invertY = value;
    else if (key === "quality") renderer.setQuality(value);
    else if (key === "steering" && touch) {
      touch.setSteering(value);
      if (value === "tilt") {
        tiltFailed = false;
        enableTilt(); // inside the menu tap: iOS wants the permission request from a gesture
      }
    }
    else if (key === "volume") {
      settings.muted = false;
      audio.setMuted(false);
      audio.setVolume(value);
    }
    store.saveSettings(settings);
  }

  function handleAction(name, arg) {
    switch (name) {
      case "target": return cycleTarget(arg);
      case "camera": {
        state.settings.camera = state.settings.camera === "first" ? "third" : "first";
        syncUi();
        return;
      }
      case "nav": return hud.toggleNav();
      case "orbits": {
        orbits = !orbits;
        renderer.setOption("orbits", orbits);
        return hud.toast(`Orbit lines ${orbits ? "on" : "off"}`);
      }
      case "hud": return hud.toggleHidden();
      case "mute": {
        settings.muted = !settings.muted;
        audio.setMuted(settings.muted);
        store.saveSettings(settings);
        syncUi();
        return hud.toast(settings.muted ? "Sound off" : "Sound on");
      }
      case "stats": return hud.toggleStats();
      case "escape": {
        if (!started) return;
        if (!paused) pause();
        else if (performance.now() - pausedAt > 400) resume();
        return;
      }
    }
  }

  // Tilt steering: ask for motion permission (iOS) / wait for orientation events; fall back to the stick.
  let tiltFailed = false;
  function enableTilt() {
    touch.requestTiltPermission().then((ok) => {
      if (ok || tiltFailed) return;
      tiltFailed = true;
      touch.setSteering("stick"); // runtime only: the stored preference stays "tilt"
      syncUi();
      hud.toast("Tilt unavailable \u2014 using the stick", "warn");
    });
  }

  // Best effort, all of it: iOS Safari has neither fullscreen nor orientation lock.
  function enterFullscreen() {
    try {
      const r = document.documentElement.requestFullscreen?.({ navigationUI: "hide" });
      Promise.resolve(r)
        .catch(() => {})
        .then(() => screen.orientation?.lock?.("landscape"))
        .catch(() => {});
    } catch {}
  }

  function resume({ lock = true } = {}) {
    if (IS_TOUCH) {
      lock = false;
      touch.recenter();
      enterFullscreen();
      if (settings.steering === "tilt" && !tiltFailed) enableTilt();
    }
    started = true;
    paused = false;
    hud.showStart(false);
    hud.showPause(false);
    document.activeElement?.blur?.();
    audio.init();
    audio.resume();
    last = performance.now();
    if (lock) input.requestLock();
  }

  function pause() {
    if (paused) return;
    paused = true;
    pausedAt = performance.now();
    input.releaseAll();
    input.exitLock();
    syncUi();
    hud.showPause(true);
    persist();
  }

  async function newGame() {
    const warn = readOnly
      ? "This save was written by a newer version of Lightyear. Starting a new game will ERASE it. Continue?"
      : "Start a new game? Your current position and visited planets will be lost.";
    if (!confirm(warn)) return;
    await store.reset();
    const camera = state.settings.camera;
    state = sim.newGame();
    state.settings.camera = camera;
    readOnly = false;
    hud.setBanner(null);
    hud.resetTransient();
    lastTarget = state.targetId;
    persist();
  }

  // --- export / import ------------------------------------------------------------------
  function exportSave() {
    store.exportSave(sim.toSave(state));
    hud.notify("Save exported");
  }

  // Also how a player brings over an old v1/v2 server save (data/save.json): fromSave migrates.
  async function importSave(file) {
    let parsed;
    try {
      parsed = await store.importSaveFile(file);
    } catch (e) {
      return hud.notify(`Import failed: ${e?.message ?? e}`, "danger");
    }
    if (sim.isNewerSchema(parsed)) {
      return hud.notify("That save is from a newer version of Lightyear and can't be imported", "danger");
    }
    if (!confirm("Importing replaces your current progress with this save. Continue?")) return;
    let next;
    try {
      next = sim.fromSave(parsed);
    } catch (e) {
      return hud.notify(`Import failed: ${e?.message ?? e}`, "danger");
    }
    next.settings.camera = state.settings.camera;
    state = next;
    readOnly = false;
    hud.setBanner(null);
    hud.resetTransient();
    lastTarget = state.targetId;
    store.save(sim.toSave(state));
    hud.notify("Save imported");
  }

  // --- persistence ----------------------------------------------------------------------
  function persist() {
    if (!readOnly && started) store.save(sim.toSave(state));
  }
  function beacon() {
    if (!readOnly && started) store.saveBeacon(sim.toSave(state));
  }
  window.addEventListener("pagehide", beacon);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      beacon();
      if (started && !paused) pause();
    }
  });
  setInterval(() => {
    if (!paused) persist();
  }, AUTOSAVE_MS);

  // Portrait on a phone: the "rotate" overlay covers the game, so don't keep flying behind it.
  if (IS_TOUCH) {
    const portrait = window.matchMedia("(orientation: portrait)");
    portrait.addEventListener("change", () => {
      if (portrait.matches && started && !paused) pause();
    });
  }

  window.addEventListener("resize", () => {
    renderer.resize();
    hud.resize();
  });

  // --- loop -----------------------------------------------------------------------------
  let last = performance.now();
  let lastTarget = state.targetId;
  let wasOverheated = false;
  let wasHeat = 0;
  const HEAT_WARN = 0.85;
  const noEvents = () => ({ arrived: [], impacts: [], destroyed: [], touchdowns: [], shots: [] });

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(MAX_FRAME_DT, Math.max(0, (now - last) / 1000));
    last = now;
    const ev = noEvents();
    let ctl = null;
    let simInput = IDLE;
    if (!paused) {
      ctl = input.frame(dt);
      simInput = ctl;
      const n = Math.max(1, Math.ceil(dt / MAX_SUBSTEP));
      for (let i = 0; i < n; i++) {
        const e = sim.step(state, simInput, dt / n);
        ev.arrived.push(...e.arrived);
        ev.impacts.push(...e.impacts);
        ev.destroyed.push(...e.destroyed);
        ev.touchdowns.push(...(e.touchdowns ?? []));
        ev.shots.push(...(e.shots ?? []));
      }
    }
    touch?.setMode(state.ship.mode);
    const look = ctl?.look ?? { yaw: 0, pitch: 0 };
    renderer.frame(state, {
      dt: paused ? 0 : dt,
      time: now / 1000,
      input: simInput,
      camera: state.settings.camera,
      look,
      events: ev,
    });
    hud.update(state, ev, renderer, {
      now: now / 1000,
      stick: ctl?.stick ?? { x: 0, y: 0 },
      locked: input.locked,
      saveStatus: readOnly ? "read-only (newer save)" : saveStatusText(),
    });

    if (state.targetId !== lastTarget) lastTarget = state.targetId; // blip is played in setTarget
    for (const im of ev.impacts) audio.impact(im.speedBefore);
    if (ev.arrived.length) audio.chime();
    for (const d of ev.destroyed) audio.explode(d.rock.r);
    const L = state.laser;
    for (const sh of ev.shots) {
      audio.zap(L.heat);
      if (sh.hit) audio.tick();
    }
    if (!paused && ((L.overheated && !wasOverheated) || (L.heat >= HEAT_WARN && wasHeat < HEAT_WARN))) audio.warn();
    wasOverheated = L.overheated;
    wasHeat = L.heat;
    for (const td of ev.touchdowns) audio.touchdown(td);
    updateHoverAudio(ctl);
    audio.update({
      thrust: !!(ctl?.thrust && !ctl?.brake),
      boost: !!ctl?.boost,
      speed: state.ship.speed,
      paused,
    });
  }

  // Hover thruster roar (thrust estimated as gravity + climb command) and the gear servo
  // when the legs extend on the way down.
  let gearDown = null; // null until the first frame, so loading mid-hover stays quiet
  function updateHoverAudio(ctl) {
    const S = state.ship.mode === "hover" ? state.ship.surface : null;
    const active = !paused && !!S && !S.landed;
    let thrust = 0;
    if (active) {
      const b = BODY_BY_ID[S.body];
      const climb = Math.max(0, ctl?.pitch ?? 0) * HOVER_THRUST_MS2 * (ctl?.boost ? 3 : 1);
      thrust = (b ? gravityOf(b) : 0) + climb;
    }
    audio.hover({ active, thrust });
    const down = !!S && S.alt < GEAR_ALT_KM;
    if (down && gearDown === false && !paused) audio.gear();
    gearDown = down;
  }

  function saveStatusText() {
    const s = store.status;
    if (s.storage === "unavailable") return "storage unavailable — export your save!";
    if (!s.lastSavedAt) return "not saved yet";
    const t = new Date(s.lastSavedAt);
    const hhmm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
    return `saved in this browser · ${hhmm}`;
  }

  window.__lightyear = {
    get state() { return state; },
    set state(s) { state = s; },
    get renderer() { return renderer; },
    get paused() { return paused; },
    get started() { return started; },
    get readOnly() { return readOnly; },
    sim,
    asteroids, // for automated tests
    input,
    touch,
    hud,
    audio,
    store,
    settings,
    start: () => resume({ lock: false }),
    pause,
    resume,
  };
  requestAnimationFrame(frame);
}

function hud0Error(msg) {
  const b = $("banner");
  b.hidden = false;
  b.className = "error";
  b.textContent = msg;
}

boot().catch((e) => {
  console.error(e);
  hud0Error(`Failed to start: ${e?.message ?? e}`);
});
