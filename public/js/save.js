// Persistence. The server's data/save.json is the source of truth (it survives clearing the
// browser's site data and a reboot). localStorage is only a write-through cache so a save
// made while the server was unreachable is not lost, and is pushed back on the next load.

const URL = "/api/state";
const LOCAL_KEY = "lightyear.save";

export const status = { server: "unknown", lastSavedAt: null };

function readLocal() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY));
  } catch {
    return null;
  }
}

async function fetchServer() {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 3000);
  try {
    const r = await fetch(URL, { signal: ctl.signal });
    status.server = "ok";
    if (r.status === 204) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } catch (e) {
    status.server = "offline";
    return null;
  } finally {
    clearTimeout(t);
  }
}

const newer = (a, b) => (Date.parse(a?.saved_at) || 0) > (Date.parse(b?.saved_at) || 0);

export async function load() {
  const server = await fetchServer();
  const local = readLocal();
  if (local && newer(local, server)) {
    if (status.server === "ok") await push(local);
    return local;
  }
  if (server) status.lastSavedAt = server.saved_at;
  return server;
}

async function push(save) {
  try {
    const r = await fetch(URL, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(save),
    });
    status.server = r.ok ? "ok" : "error";
    if (r.ok) status.lastSavedAt = save.saved_at;
  } catch {
    status.server = "offline";
  }
}

export async function save(save) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(save));
  } catch {
    /* storage full or disabled: the server copy still counts */
  }
  await push(save);
}

// For page unload: fetch() may be cancelled, a beacon is not.
export function saveBeacon(save) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(save));
  } catch {}
  try {
    navigator.sendBeacon(URL, new Blob([JSON.stringify(save)], { type: "application/json" }));
  } catch {}
}

export async function reset() {
  localStorage.removeItem(LOCAL_KEY);
  try {
    await fetch(URL, { method: "DELETE" });
  } catch {}
}

// --- device-local settings (not part of the game save) -------------------------------

const SETTINGS_KEY = "lightyear.settings";
export const SETTINGS_DEFAULTS = { sensitivity: 1, invertY: false, quality: "auto", volume: 0.7, muted: false };

export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {};
    const num = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
    return {
      sensitivity: num(s.sensitivity, 0.2, 3, SETTINGS_DEFAULTS.sensitivity),
      invertY: s.invertY === true,
      quality: ["low", "medium", "high", "auto"].includes(s.quality) ? s.quality : SETTINGS_DEFAULTS.quality,
      volume: num(s.volume, 0, 1, SETTINGS_DEFAULTS.volume),
      muted: s.muted === true,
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
