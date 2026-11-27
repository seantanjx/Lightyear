import { BODIES, BODY_BY_ID, C_KM_S } from "./data.js";
import * as fmt from "./format.js";
import { render, scaleBar, targetKmPerPx, ZOOM_MAX, ZOOM_MIN } from "./render.js";
import * as store from "./save.js";
import { bearingTo, fromSave, nearestBody, newGame, speedCap, step, surfaceDistance, toSave } from "./sim.js";

const AUTOSAVE_MS = 5000;
const SPEED_BAR_MAX = Math.log10(1e11 * C_KM_S); // bar spans 1 km/s .. 10^11 c

const $ = (id) => document.getElementById(id);
const canvas = $("view");
const ctx = canvas.getContext("2d");
let W = 0;
let H = 0;

function resize() {
  const dpr = window.devicePixelRatio || 1;
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener("resize", resize);
resize();

// --- input --------------------------------------------------------------------

const input = { left: false, right: false, up: false, down: false, align: false };
const KEYMAP = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", KeyF: "align" };

let state = newGame();
const view = { logKmPx: Math.log(targetKmPerPx(state)) };

function setZoom(f) {
  state.zoomFactor = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, f));
}

function cycleTarget(dir) {
  const ship = state.ship;
  const order = [...BODIES].sort((a, b) => surfaceDistance(ship, a) - surfaceDistance(ship, b));
  const i = order.findIndex((b) => b.id === state.targetId);
  state.targetId = order[(i + dir + order.length) % order.length].id;
  renderNavList(true);
}

window.addEventListener("keydown", (e) => {
  if (KEYMAP[e.code]) {
    input[KEYMAP[e.code]] = true;
    e.preventDefault();
    return;
  }
  if (e.code === "Tab") {
    e.preventDefault();
    cycleTarget(e.shiftKey ? -1 : 1);
  } else if (e.key === "+" || e.key === "=") setZoom(state.zoomFactor / 1.25);
  else if (e.key === "-" || e.key === "_") setZoom(state.zoomFactor * 1.25);
  else if (e.key === "0") setZoom(1);
  else if (e.code === "KeyN") $("nav").classList.toggle("hidden");
});
window.addEventListener("keyup", (e) => {
  if (KEYMAP[e.code]) input[KEYMAP[e.code]] = false;
});
window.addEventListener("blur", () => Object.keys(input).forEach((k) => (input[k] = false)));
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  setZoom(state.zoomFactor * 1.15 ** Math.sign(e.deltaY));
}, { passive: false });

// --- HUD ------------------------------------------------------------------------

let toastTimer = 0;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

let navOrderKey = "";
function renderNavList(force = false) {
  const ship = state.ship;
  const stars = BODIES.filter((b) => b.type === "star").sort((a, b) => surfaceDistance(ship, a) - surfaceDistance(ship, b));
  const rows = [];
  for (const star of stars) {
    rows.push({ b: star, cls: "sys" });
    BODIES.filter((b) => b.system === star.system && b !== star)
      .sort((a, b) => a.orbit - b.orbit || a.name.localeCompare(b.name))
      .forEach((b) => rows.push({ b, cls: "planet" }));
  }
  const key = rows.map((r) => r.b.id).join() + state.targetId + state.visited.size;
  const list = $("n-list");
  if (force || key !== navOrderKey) {
    navOrderKey = key;
    list.replaceChildren(...rows.map(({ b, cls }) => {
      const li = document.createElement("li");
      li.className = cls + (b.id === state.targetId ? " active" : "") + (state.visited.has(b.id) ? " visited" : "");
      li.dataset.id = b.id;
      li.innerHTML = `<span class="n"></span><span class="d"></span>`;
      li.querySelector(".n").textContent = cls === "sys" && b.system !== "Solar System" ? b.system : b.name;
      li.addEventListener("click", () => {
        state.targetId = b.id;
        renderNavList(true);
      });
      return li;
    }));
  }
  for (const li of list.children) li.querySelector(".d").textContent = fmt.distance(surfaceDistance(ship, BODY_BY_ID[li.dataset.id]));
}

function updateHud(nearest) {
  const ship = state.ship;
  const target = BODY_BY_ID[state.targetId];
  const d = surfaceDistance(ship, target);
  $("t-name").textContent = target.name;
  $("t-kind").textContent = `${target.type}${target.type === "star" ? "" : ` · ${target.system}`}${state.visited.has(target.id) ? " · visited" : ""}`;
  $("t-dist").textContent = fmt.distance(d);
  $("t-bearing").textContent = fmt.bearing(bearingTo(ship, target));
  $("t-eta").textContent = ship.speed > 0 ? `${fmt.duration(d / ship.speed)} at this speed` : "—";

  const [v, unit] = fmt.speedParts(ship.speed);
  $("s-value").textContent = v;
  $("s-unit").textContent = unit;
  $("s-sub").textContent = fmt.speedSecondary(ship.speed);
  $("s-limit").hidden = !ship.limited;
  const cap = speedCap(ship);
  const pct = (kmS) => `${Math.min(100, Math.max(0, (Math.log10(Math.max(kmS, 1)) / SPEED_BAR_MAX) * 100))}%`;
  $("s-fill").style.width = pct(ship.speed);
  $("s-cap").style.left = pct(cap);
  $("s-capv").textContent = fmt.speedParts(cap).join(" ");

  $("n-system").textContent = nearest.body.system;
  $("n-stats").textContent = `${state.visited.size}/${BODIES.length} visited · ${fmt.distance(state.stats.distanceKm)} flown · ${fmt.duration(state.stats.playSeconds)} played`;
  const saved = store.status.lastSavedAt ? new Date(store.status.lastSavedAt).toLocaleTimeString() : "—";
  $("n-save").textContent = store.status.server === "ok" ? `saved ${saved}` : `server ${store.status.server}: saving locally`;
  renderNavList();

  const sb = scaleBar(view.kmPerPx);
  $("scale-bar").style.width = `${sb.px}px`;
  $("scale-label").textContent = sb.label;
}

// --- persistence -------------------------------------------------------------

const autosave = () => store.save(toSave(state));
const beacon = () => store.saveBeacon(toSave(state));
window.addEventListener("pagehide", beacon);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && beacon());

$("new-game").addEventListener("click", async () => {
  if (!confirm("Start a new game? Your current position and visited planets will be lost.")) return;
  await store.reset();
  state = newGame();
  renderNavList(true);
  autosave();
});

// --- loop ------------------------------------------------------------------------

const insets = () => ({ left: 20, top: 20, bottom: 70, right: $("nav").classList.contains("hidden") ? 20 : 300 });
// HUD panels that canvas labels must not hide behind (refreshed with the HUD).
let obstacles = [];
const measureObstacles = () =>
  (obstacles = ["target", "speed", "toast"].map((id) => $(id)).filter((el) => !el.hidden)
    .map((el) => el.getBoundingClientRect()).map((r) => ({ x: r.x - 6, y: r.y - 6, w: r.width + 12, h: r.height + 12 })));

let last = performance.now();
let hudAt = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  for (const b of step(state, input, dt)) toast(`Arrived at ${b.name}${b.type === "star" ? "" : ` · ${b.system}`}`);

  // Ease the zoom in log space so speed changes don't jolt the view.
  const want = Math.log(targetKmPerPx(state));
  view.logKmPx += (want - view.logKmPx) * Math.min(1, dt * 4);
  view.kmPerPx = Math.exp(view.logKmPx);

  const nearest = nearestBody(state.ship);
  render(ctx, W, H, state, view, input, nearest, insets(), obstacles, now / 1000, dt);
  if (now - hudAt > 100) {
    hudAt = now;
    updateHud(nearest);
    measureObstacles();
  }
  requestAnimationFrame(frame);
}

async function start() {
  const saved = await store.load();
  if (saved) state = fromSave(saved);
  view.logKmPx = Math.log(targetKmPerPx(state));
  view.kmPerPx = Math.exp(view.logKmPx);
  renderNavList(true);
  setInterval(autosave, AUTOSAVE_MS);
  if (!saved) autosave();
  window.__lightyear = { get state() { return state; }, view }; // for debugging and tests
  requestAnimationFrame(frame);
}
start();
