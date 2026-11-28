// Persistence, entirely in the browser: the save lives in localStorage. There is no server.
// Clearing the site's data (or the browser cache, in some browsers) deletes it, so the player
// can export the save to a file and import it back (also how an old server save is brought over).
// We ask for persistent storage so the browser doesn't evict it under storage pressure.

import { IS_TOUCH } from "./device.js";

const LOCAL_KEY = "lightyear.save";

export const status = { storage: "unknown", lastSavedAt: null, persistent: false };

function read() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY));
  } catch {
    return null;
  }
}

function write(save) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(save));
    status.storage = "ok";
    status.lastSavedAt = save.saved_at;
    return true;
  } catch {
    status.storage = "unavailable"; // private mode, storage disabled or full
    return false;
  }
}

export async function load() {
  try {
    status.persistent = (await navigator.storage?.persisted?.()) || (await navigator.storage?.persist?.()) || false;
  } catch {
    status.persistent = false;
  }
  const save = read();
  status.storage = save ? "ok" : status.storage === "unknown" ? "empty" : status.storage;
  if (save) status.lastSavedAt = save.saved_at ?? null;
  return save;
}

export async function save(save) {
  write(save);
}

// For page unload: localStorage writes are synchronous, so this is the same as save().
export function saveBeacon(save) {
  write(save);
}

export async function reset() {
  try {
    localStorage.removeItem(LOCAL_KEY);
  } catch {}
  status.lastSavedAt = null;
}

// Download the save as a JSON file.
export function exportSave(save) {
  const blob = new Blob([JSON.stringify(save, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `lightyear-save-${(save.saved_at ?? new Date().toISOString()).slice(0, 10)}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// Read a save file chosen by the player. Resolves to the parsed save object; throws on a file
// that isn't a Lightyear save. The caller migrates it with sim.fromSave and writes it back.
export async function importSaveFile(file) {
  const save = JSON.parse(await file.text());
  if (!save || typeof save !== "object" || !Number.isFinite(save.schema_version)) {
    throw new Error("Not a Lightyear save file");
  }
  return save;
}

// --- device-local settings (not part of the game save) -------------------------------

const SETTINGS_KEY = "lightyear.settings";
// steering: touch devices only, "stick" (on-screen virtual stick) or "tilt" (device orientation).
export const SETTINGS_DEFAULTS = { sensitivity: 1, invertY: false, quality: "auto", volume: 0.7, muted: false, steering: "stick" };

// touch: phones/tablets never get the high preset (render/quality.js clampQuality), so a stored "high" reads as medium.
export function loadSettings(touch = IS_TOUCH) {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {};
    const num = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
    return {
      sensitivity: num(s.sensitivity, 0.2, 3, SETTINGS_DEFAULTS.sensitivity),
      invertY: s.invertY === true,
      quality: ["low", "medium", "high", "auto"].includes(s.quality) ? (touch && s.quality === "high" ? "medium" : s.quality) : SETTINGS_DEFAULTS.quality,
      volume: num(s.volume, 0, 1, SETTINGS_DEFAULTS.volume),
      muted: s.muted === true,
      steering: s.steering === "tilt" ? "tilt" : "stick",
    };
  } catch {
    return { ...SETTINGS_DEFAULTS };
  }
}

export function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
}
