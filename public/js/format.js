import { C_KM_S, KM_PER_AU, KM_PER_LY } from "./data.js";

function num(v, digits = 3) {
  if (v >= 1e6) return sci(v);
  if (v >= 100) return Math.round(v).toLocaleString("en-US");
  return v.toPrecision(digits);
}

function sci(v) {
  const e = Math.floor(Math.log10(v));
  return `${(v / 10 ** e).toFixed(2)}×10${superscript(e)}`;
}

const SUP = { "-": "⁻", 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
const superscript = (n) => String(n).split("").map((c) => SUP[c]).join("");

export function distance(km) {
  if (km < 1e6) return `${num(km)} km`;
  if (km < 0.05 * KM_PER_LY) return `${num(km / KM_PER_AU)} AU`;
  return `${num(km / KM_PER_LY)} ly`;
}

// Returns [value, unit] for the big speed readout.
export function speedParts(kmS) {
  if (kmS < 0.1 * C_KM_S) return [num(kmS), "km/s"];
  return [num(kmS / C_KM_S), "c"];
}

export function speedSecondary(kmS) {
  if (kmS === 0) return "stationary";
  if (kmS < 0.1 * C_KM_S) return `${(kmS / C_KM_S).toExponential(2)} c`;
  return `${num(kmS)} km/s`;
}

export function duration(s) {
  if (!Number.isFinite(s)) return "—";
  if (s < 60) return `${s.toFixed(0)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} m ${Math.floor(s % 60)} s`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} m`;
  const days = s / 86400;
  if (days < 365.25) return `${days.toFixed(1)} days`;
  return `${num(days / 365.25)} years`;
}

// Angle in radians -> "12.3°" (one decimal under 10°).
export function angleDeg(rad) {
  const deg = (rad * 180) / Math.PI;
  return `${deg.toFixed(deg < 10 ? 1 : 0)}°`;
}

// Reference speeds (km/s), ascending.
export const REFERENCE_SPEEDS = [
  { name: "LEO orbital speed", kmS: 7.8 },
  { name: "Earth escape velocity", kmS: 11.2 },
  { name: "Voyager 1", kmS: 17 },
  { name: "Earth around the Sun", kmS: 29.8 },
  { name: "Parker Solar Probe", kmS: 192 }, // fastest human-made object (2024)
  { name: "light", kmS: C_KM_S },
];

function multiplier(m) {
  if (m >= 1e6) return sci(m);
  if (m >= 100) return Math.round(m).toLocaleString("en-US");
  if (m >= 10) return m.toFixed(0);
  if (m >= 1) return m.toFixed(1);
  return m.toFixed(2);
}

// "≈ 3.1× Parker Solar Probe": compares against the largest reference speed at or below
// `kmS` (below LEO speed, against LEO speed; from 0.1 c up, against light). "" when the
// ship is too slow for a comparison to mean anything.
export function compareSpeed(kmS) {
  if (!(kmS >= 0.1)) return "";
  let ref = REFERENCE_SPEEDS[0];
  if (kmS >= 0.1 * C_KM_S) ref = REFERENCE_SPEEDS.at(-1);
  else for (const r of REFERENCE_SPEEDS.slice(0, -1)) if (kmS >= r.kmS) ref = r;
  return `≈ ${multiplier(kmS / ref.kmS)}× ${ref.name}`;
}

// Short range for the laser contact readout: metres under 1 km, else km.
export function range(km) {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(km < 10 ? 2 : 1)} km`;
}

// --- landing ---------------------------------------------------------------------------

// Altitude above ground as [value, unit]: metres below 10 km, otherwise km.
export function altitudeParts(km) {
  const a = Math.max(0, km);
  if (a < 10) return [String(Math.round(a * 1000)), "m"];
  if (a < 100) return [a.toFixed(1), "km"];
  return [Math.round(a).toLocaleString("en-US"), "km"];
}
export const altitude = (km) => altitudeParts(km).join(" ");

// km/s -> "3.2 m/s" (one decimal under 10 m/s). `signed` adds an explicit + for positive values.
export function metresPerSecond(kmS, signed = false) {
  const v = kmS * 1000;
  const a = Math.abs(v);
  const s = a < 10 ? a.toFixed(1) : Math.round(a).toLocaleString("en-US");
  const sign = v < 0 && Math.round(a * 10) > 0 ? "−" : signed && Math.round(a * 10) > 0 ? "+" : "";
  return `${sign}${s} m/s`;
}

// Surface gravity: "1.62 m/s² (0.17 g)".
export function gravity(ms2) {
  return `${ms2 < 10 ? ms2.toPrecision(3) : ms2.toFixed(1)} m/s² (${(ms2 / 9.80665).toFixed(2)} g)`;
}

// Judge a hover-mode surface reading against the touchdown limits.
// s: { vs (km/s, + up), hs (km/s), slope (rad) }; lim: { vs, hs, slope } (km/s, km/s, rad).
// vsLevel: "ok" | "warn" (descending faster than 2x the limit) | "danger" (faster than 4x).
// issues: which limits are exceeded; safe: none of them.
export function touchdownCheck(s, lim) {
  const down = Math.max(0, -s.vs);
  const vsLevel = down > 4 * lim.vs ? "danger" : down > 2 * lim.vs ? "warn" : "ok";
  const issues = [];
  if (down > lim.vs) issues.push("descent too fast");
  if (s.hs > lim.hs) issues.push("drifting");
  if (s.slope > lim.slope) issues.push("slope too steep");
  return { vsLevel, slopeBad: s.slope > lim.slope, issues, safe: issues.length === 0 };
}

// --- debris fields -----------------------------------------------------------------------

// A field's drive cap (km/s) as text: "120 km/s", or "none" for ambient belts (cap Infinity).
export function driveCap(capKmS) {
  return Number.isFinite(capKmS) ? `${num(capKmS)} km/s` : "none";
}

// How many laser pips to draw for a rock that takes `n` pulses: null (draw a plain arc
// instead) for too-massive rocks (Infinity) or more pulses than fit around the ring.
export const MAX_PIPS = 16;
export function pipCount(n) {
  return Number.isFinite(n) && n >= 1 && n <= MAX_PIPS ? Math.round(n) : null;
}
