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

export function bearing(rad) {
  const deg = (rad * 180) / Math.PI;
  if (Math.abs(deg) < 0.5) return "dead ahead";
  return `${Math.abs(deg).toFixed(Math.abs(deg) < 10 ? 1 : 0)}° ${deg > 0 ? "right" : "left"}`;
}
