// HUD: 2D overlay markers + DOM panels. Reads sim state, never writes it (target changes go
// through actions.setTarget).
import { BODIES, BODY_BY_ID, C_KM_S, FIELD_BY_ID, KM_PER_AU, R_EARTH, STAR_LIST } from "./data.js";
import { fromFieldLocal, profileOf } from "./asteroids.js";
import { HEAVY_COOLDOWN, TOUCH_HS, TOUCH_SLOPE, TOUCH_VS, angleTo, fieldsNear, forwardOf, pulsesFor, relFrom, relTo, targetOf } from "./sim.js";
import { gravityOf, landable } from "./terrain.js";
import { len, scale } from "./vec.js";
import * as fmt from "./format.js";
import { IS_TOUCH } from "./device.js";

const MONO = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';
const ACCENT = "#78e6ff";
const WARN = "#ffb35c";
const INK = "#e2ebf8";
const NEAR_COUNT = 10;
const FIELD_MARKER_KM = 2e6;
const NAV_FIELDS = 8; // nearest asteroid fields listed in the nav panel (any distance; Tab cycles them too)
const KICK_S = 0.22; // reticle flash after each bolt
const HITMARK_S = 0.3; // hit marker after a bolt lands on a rock
const PLASMA = "#ff8a3d";
const SPEED_BAR_MAX = Math.log10(1e11 * C_KM_S); // bar spans 1 km/s .. 10^11 c
const DOM_MS = 100;
const ARRIVAL_MS = 6000;
const LADDER_ALT_KM = 2; // the touchdown ladder appears below this altitude
export const GEAR_ALT_KM = 0.6; // legs extend below this altitude (audio cue lives in main.js)
const LIMITS = { vs: TOUCH_VS, hs: TOUCH_HS, slope: TOUCH_SLOPE };
const HINT_CRUISE = "Esc pause · Tab target · Space/LMB fire (hold to charge) · N nav · H hide HUD";
const HINT_HOVER = "W/S fwd/back · mouse ↕ climb/descend · Q/E strafe · X hover hold · Shift fast";

export const CONTROLS = [
  ["W / S", "thrust / brake"],
  ["Shift", "boost (while thrusting)"],
  ["X", "all-stop"],
  ["Mouse", "steer (virtual stick)"],
  ["A D · ← →", "yaw"],
  ["↑ ↓", "pitch (↑ nose up)"],
  ["Q E", "roll"],
  ["LMB / Space", "fire a plasma bolt; hold to charge a heavy shot"],
  ["F (hold)", "auto-align on target"],
  ["Tab / ⇧Tab", "next / previous target"],
  ["Right-drag / Alt", "free look"],
  ["C", "camera 1st / 3rd"],
  ["N", "navigation panel"],
  ["O", "orbit lines"],
  ["H", "hide HUD"],
  ["M", "mute"],
  ["`", "fps / stats"],
  ["Esc", "pause"],
  ["Gamepad", "sticks, RT/LT, A B X Y, RB fire, D-pad ◀ ▶ target"],
  { head: "Hover & landing (within 8–30 km of airless bodies)" },
  ["W / S", "forward / back"],
  ["Mouse ↕ · ↑ ↓", "climb / descend"],
  ["Q / E", "strafe left / right"],
  ["A D · ← →", "turn"],
  ["X", "hover hold"],
  ["Shift", "fast (×5 speed)"],
  { note: "Safe touchdown: under 4 m/s down, 6 m/s sideways, on a slope under 25°." },
];

export const CONTROLS_TOUCH = [
  ["Left joystick", "any direction: up/down pitch, left/right yaw"],
  ["Tilt mode", "turn the phone like a wheel to yaw; push the top away to dive"],
  ["Re-centre", "top bar (tilt mode): set the current pose as neutral"],
  ["Throttle bar (right)", "push up: thrust, all the way up: boost · pull down: brake · release: rest (speed holds)"],
  ["◀ ▶ (above joystick)", "roll (hold)"],
  ["STOP", "all-stop (hold)"],
  ["ALIGN", "toggle auto-align on target (off when you steer)"],
  ["FIRE", "tap: plasma bolt · hold: charge a heavy shot (ring), release to fire"],
  ["Drag on empty space", "free look"],
  ["Top bar", "pause · nav · camera · previous / next target"],
  { head: "Hover & landing (within 8–30 km of airless bodies)" },
  ["Joystick up / down", "climb / descend"],
  ["Joystick left / right", "turn"],
  ["Throttle FWD / BACK", "forward / back (top: FAST, ×5 speed)"],
  ["◀ ▶ (above joystick)", "strafe"],
  ["HOLD", "hover hold"],
  { note: "Safe touchdown: under 4 m/s down, 6 m/s sideways, on a slope under 25°." },
];

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
// Ambient belts (main, Kuiper) have no drive limit: an "asteroid belt", not a debris field.
const isBelt = (field) => field.shape === "belt" || !Number.isFinite(profileOf(field).cap);

function controlsTable(el, rows = CONTROLS) {
  const dl = document.createElement("dl");
  dl.style.display = "contents";
  for (const row of rows) {
    if (!Array.isArray(row)) {
      const div = document.createElement("div");
      div.className = row.head ? "c-head" : "c-note";
      div.textContent = row.head ?? row.note;
      dl.append(div);
      continue;
    }
    const [k, v] = row;
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    dl.append(dt, dd);
  }
  el.replaceChildren(dl);
}

export function createHud({ overlay, actions, onSetting }) {
  const ctx = overlay.getContext("2d");
  let W = 0;
  let H = 0;
  let prevField = null;
  let lastDom = 0;
  let hidden = false;
  let arrivalTimer = 0;
  let flashTimer = 0;
  let prevMode = "cruise";
  let pings = []; // { t0, n } rock-destroyed pings near the reticle
  let kicks = []; // { t0, heavy } bolts fired, for the reticle flash
  let hitMarks = []; // { t0, kill, heavy } bolts that landed on a rock
  const cache = new Map(); // element -> last text, to skip redundant DOM writes

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    W = overlay.clientWidth || window.innerWidth;
    H = overlay.clientHeight || window.innerHeight;
    overlay.width = Math.round(W * dpr);
    overlay.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();

  const setText = (el, text) => {
    if (cache.get(el) === text) return;
    cache.set(el, text);
    el.textContent = text;
  };

  // --- static DOM ---------------------------------------------------------------------
  controlsTable($("start-controls"), IS_TOUCH ? CONTROLS_TOUCH : CONTROLS);
  controlsTable($("pause-controls"), IS_TOUCH ? CONTROLS_TOUCH : CONTROLS);
  if (IS_TOUCH) {
    $("start-go").textContent = "Tap to fly";
    $("nav").classList.add("hidden"); // an overlay on touch, opened from the top bar
    $("lbl-sens").textContent = "Steering sensitivity";
    $("lbl-inv").textContent = "Invert Y (stick/tilt up = nose down)";
  }

  const navRows = new Map(); // id -> { li, d } for the star-system list
  for (const star of STAR_LIST) {
    const { li, d } = makeRow(star);
    navRows.set(star.id, { li, d });
    $("n-star-list").append(li);
  }
  function makeRow(b) {
    const li = document.createElement("li");
    li.dataset.id = b.id;
    const n = document.createElement("span");
    n.className = "n";
    n.textContent = b.type === "star" && b.id !== "sun" ? b.system : b.name;
    const d = document.createElement("span");
    d.className = "d";
    li.append(n, d);
    return { li, d };
  }
  for (const list of [$("n-near"), $("n-fields"), $("n-star-list")]) {
    list.addEventListener("click", (e) => {
      const li = e.target.closest("li");
      if (li) actions.setTarget(li.dataset.id);
    });
  }
  $("new-game").addEventListener("click", () => actions.newGame());
  $("pause-new").addEventListener("click", () => actions.newGame());
  $("resume").addEventListener("click", () => actions.resume());
  $("export-save").addEventListener("click", () => actions.exportSave());
  $("import-save").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // so choosing the same file again still fires
    if (file) actions.importSave(file);
  });
  $("start").addEventListener("click", () => actions.resume());

  for (const [id, key, read] of [
    ["set-sens", "sensitivity", (el) => Number(el.value)],
    ["set-inv", "invertY", (el) => el.checked],
    ["set-quality", "quality", (el) => el.value],
    ["set-volume", "volume", (el) => Number(el.value)],
    ["set-camera", "camera", (el) => el.value],
    ["set-steer", "steering", (el) => el.value],
  ]) {
    $(id).addEventListener("input", (e) => {
      const v = read(e.target);
      if (key === "sensitivity") $("set-sens-v").textContent = v.toFixed(1);
      if (key === "volume") $("set-volume-v").textContent = `${Math.round(v * 100)}%`;
      onSetting(key, v);
      e.target.blur?.();
    });
  }

  // Phones/tablets never get the high preset: drop it from the menu.
  if (IS_TOUCH) for (const o of [...$("set-quality").options]) if (o.value === "high") o.remove();

  function syncSettings(settings, camera) {
    $("set-sens").value = settings.sensitivity;
    $("set-sens-v").textContent = settings.sensitivity.toFixed(1);
    $("set-inv").checked = settings.invertY;
    $("set-quality").value = settings.quality;
    $("set-volume").value = settings.muted ? 0 : settings.volume;
    $("set-volume-v").textContent = `${Math.round((settings.muted ? 0 : settings.volume) * 100)}%`;
    $("set-camera").value = camera;
    $("set-steer").value = settings.steering ?? "stick";
  }

  // --- toasts / flash / arrival ----------------------------------------------------------
  function toast(msg, kind = "info") {
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    const box = $("toasts");
    box.append(el);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => el.remove(), 4000);
  }

  // Toast, plus a line in the pause card (toasts sit behind the pause screen).
  function notify(msg, kind = "info") {
    toast(msg, kind);
    const el = $("pause-msg");
    el.textContent = msg;
    el.className = `small pause-msg ${kind}`;
    el.hidden = false;
  }

  function flashImpact() {
    const f = $("flash");
    clearTimeout(flashTimer);
    f.className = "on";
    flashTimer = setTimeout(() => (f.className = "fade"), 60);
  }

  function orbitText(b) {
    if (b.type === "star") return null;
    const parent = BODY_BY_ID[b.parent];
    const o = b.orbit >= 1e7 ? `${(b.orbit / KM_PER_AU).toPrecision(3)} AU` : `${Math.round(b.orbit).toLocaleString("en-US")} km`;
    return `${o} from ${parent?.name ?? "star"}`;
  }

  function showCard(title, kind, rows, countText, countClass = "") {
    const card = $("arrival");
    const h = document.createElement("h3");
    h.textContent = title;
    const k = document.createElement("div");
    k.className = "a-kind";
    k.textContent = kind;
    const dl = document.createElement("dl");
    for (const [key, v] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = key;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    }
    const count = document.createElement("div");
    count.className = `a-count ${countClass}`.trim();
    count.textContent = countText;
    card.replaceChildren(h, k, dl, count);
    card.hidden = false;
    card.style.animation = "none";
    void card.offsetWidth; // restart the entrance animation
    card.style.animation = "";
    clearTimeout(arrivalTimer);
    arrivalTimer = setTimeout(() => (card.hidden = true), ARRIVAL_MS);
  }

  function showArrival(b, state) {
    const rows = [["Radius", `${Math.round(b.radius).toLocaleString("en-US")} km (${(b.radius / R_EARTH).toPrecision(3)} R⊕)`]];
    const orbit = orbitText(b);
    if (orbit) rows.push(["Orbit", orbit]);
    if (b.type === "star") {
      rows.push(["Temperature", `${Math.round(b.temperature).toLocaleString("en-US")} K`]);
      rows.push(["Luminosity", `${b.luminosity < 0.01 ? b.luminosity.toExponential(1) : b.luminosity.toPrecision(3)} L☉`]);
    }
    if (b.id !== "sun") rows.push(["From the Sun", fmt.distance(len(b.abs))]);
    if (landable(b)) rows.push(["Surface", `landable · g = ${gravityOf(b).toPrecision(3)} m/s²`]);
    showCard(`Arrived: ${b.name}`, `${b.type}${b.type === "star" ? "" : ` · ${b.system}`}`, rows, `${state.visited.size} / ${BODIES.length} discovered`);
  }

  function onTouchdown(td, state) {
    const b = td.body;
    const name = b?.name ?? "?";
    if (td.hard) {
      toast("HARD LANDING — bounced", "danger");
      flashImpact();
    } else if (td.first) {
      const g = gravityOf(b);
      showCard(
        `First landing — ${name}`,
        `${b.type} · ${b.system}`,
        [
          ["Gravity", fmt.gravity(g)],
          ["Touchdown speed", fmt.metresPerSecond(td.vDown)],
          ["Slope", fmt.angleDeg(td.slope)],
        ],
        `${state.landed.size} landed`,
      );
    } else {
      toast("Touchdown", "info");
    }
  }

  // --- overlay drawing -----------------------------------------------------------------
  function bracket(x, y, h, arm, lw, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.moveTo(x + sx * h, y + sy * (h - arm));
      ctx.lineTo(x + sx * h, y + sy * h);
      ctx.lineTo(x + sx * (h - arm), y + sy * h);
    }
    ctx.stroke();
  }

  function textWithHalo(text, x, y, font, color) {
    ctx.font = font;
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(2,5,12,0.75)";
    ctx.lineJoin = "round";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  // Place a two-line label near (x, y) without overlapping earlier labels. Returns false if no room.
  function label(placed, x, y, half, line1, line2, color, big) {
    const f1 = `${big ? 700 : 600} ${big ? 13 : 11}px ${MONO}`;
    const f2 = `11px ${MONO}`;
    ctx.font = f1;
    const w1 = ctx.measureText(line1).width;
    ctx.font = f2;
    const w = Math.max(w1, ctx.measureText(line2).width) + 2;
    const h = 28;
    const cands = [
      [x + half + 6, y - 13],
      [x - half - 6 - w, y - 13],
      [x - w / 2, y + half + 4],
      [x - w / 2, y - half - 4 - h],
    ];
    for (const [lx, ly] of cands) {
      const r = { x: lx - 2, y: ly - 2, w: w + 4, h: h + 4 };
      if (lx < 4 || ly < 4 || lx + w > W - 4 || ly + h > H - 4) continue;
      if (placed.some((p) => overlaps(p, r))) continue;
      placed.push(r);
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      textWithHalo(line1, lx, ly, f1, color);
      textWithHalo(line2, lx, ly + 14, f2, "rgba(190,205,225,0.9)");
      return true;
    }
    return false;
  }

  function edgeArrow(p, text, sub, placed) {
    const cx = W / 2;
    const cy = H / 2;
    let dx = p.x - cx;
    let dy = p.y - cy;
    if (Math.hypot(dx, dy) < 1e-3) {
      dx = 0;
      dy = 1;
    }
    const m = 54;
    const s = Math.min((cx - m) / Math.max(Math.abs(dx), 1e-6), (cy - m) / Math.max(Math.abs(dy), 1e-6));
    const ax = cx + dx * s;
    const ay = cy + dy * s;
    const ang = Math.atan2(dy, dx);
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(ang);
    ctx.fillStyle = ACCENT;
    ctx.strokeStyle = "rgba(2,5,12,0.8)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-9, -10);
    ctx.lineTo(-4, 0);
    ctx.lineTo(-9, 10);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.restore();
    // label sits inward of the arrow
    const lx = ax - Math.cos(ang) * 30;
    const ly = ay - Math.sin(ang) * 22;
    ctx.font = `700 12px ${MONO}`;
    const w = Math.max(ctx.measureText(text).width, 60);
    const bx = clamp(lx - w / 2, 6, W - w - 6);
    const by = clamp(ly - 13, 6, H - 32);
    placed.push({ x: bx - 2, y: by - 2, w: w + 4, h: 30 });
    ctx.textBaseline = "top";
    ctx.textAlign = "center";
    textWithHalo(text, bx + w / 2, by, `700 12px ${MONO}`, ACCENT);
    textWithHalo(sub, bx + w / 2, by + 14, `11px ${MONO}`, "rgba(190,205,225,0.9)");
    ctx.textAlign = "left";
  }

  function diamond(x, y, r, color, lw = 2) {
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
    ctx.stroke();
  }

  const DANGER = "#ff8d8d";
  const PING_S = 1.3;

  // Weapon HUD around the nose reticle: charge ring, heat bar, lock ring with progress, contact distance,
  // and "+1 rock" pings. Falls back to screen centre if the nose is off-screen.
  function drawLaser(state, nose, now) {
    const L = state.laser;
    if (!L) return;
    const on = nose.onScreen && !nose.behind;
    const cx = on ? nose.x : W / 2;
    const cy = on ? nose.y : H / 2;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";

    // Reticle kick: a ring that snaps outward and a bright core on each pulse.
    kicks = kicks.filter((k) => now - k.t0 < KICK_S);
    for (const k of kicks) {
      const a = (now - k.t0) / KICK_S;
      ctx.globalAlpha = (1 - a) * 0.9;
      ctx.strokeStyle = k.heavy ? "#ffd9a8" : PLASMA;
      ctx.lineWidth = (k.heavy ? 4 : 2.5) * (1 - a) + 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 8 + (k.heavy ? 40 : 24) * a, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(cx, cy, 4 * (1 - a), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Hit marker: four ticks round the reticle when a bolt lands on a rock (longer and white on a kill).
    hitMarks = hitMarks.filter((k) => now - k.t0 < HITMARK_S);
    for (const k of hitMarks) {
      const a = (now - k.t0) / HITMARK_S;
      const r0 = 10 + 6 * a, r1 = r0 + (k.kill || k.heavy ? 12 : 7);
      ctx.globalAlpha = 1 - a;
      ctx.strokeStyle = k.kill ? "#ffffff" : PLASMA;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        const u = Math.SQRT1_2;
        ctx.moveTo(cx + dx * u * r0, cy + dy * u * r0);
        ctx.lineTo(cx + dx * u * r1, cy + dy * u * r1);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Charge ring: fills (orange, then white-hot) while a heavy shot charges; pulses once it is ready.
    if (L.charge > 0) {
      const c = clamp(L.charge, 0, 1);
      const full = c >= 1;
      const pulse = full ? 0.7 + 0.3 * Math.sin(now * 20) : 1;
      ctx.lineCap = "round";
      ctx.lineWidth = 6;
      ctx.strokeStyle = "rgba(2,5,12,0.55)";
      ctx.beginPath();
      ctx.arc(cx, cy, 36, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 4;
      ctx.globalAlpha = pulse;
      ctx.strokeStyle = full ? "#fff1d6" : c >= 0.25 ? PLASMA : "#b5602a";
      ctx.beginPath();
      ctx.arc(cx, cy, 36, -Math.PI / 2, -Math.PI / 2 + c * Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.lineCap = "butt";
    }

    // Lock ring: what the nose is on. Breakable rocks get one pip per pulse still needed
    // (filled = pulses landed); rocks needing more than MAX_PIPS pulses fall back to an arc.
    const hit = L.hit;
    if (hit) {
      const R = 26;
      const color = hit.breakable ? ACCENT : DANGER;
      const TAU = Math.PI * 2;
      const top = -Math.PI / 2;
      let sub;
      if (!hit.breakable) {
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(2,5,12,0.55)";
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.setLineDash([6, 6]);
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, TAU);
        ctx.stroke();
        ctx.setLineDash([]);
        sub = "TOO MASSIVE";
      } else {
        const p = clamp(L.progress, 0, 1);
        const need = pulsesFor(hit.rock.r);
        const n = fmt.pipCount(need);
        if (n) {
          const filled = Math.round(p * n);
          const gap = n > 1 ? Math.min(0.12, (TAU / n) * 0.3) : 0;
          const seg = TAU / n;
          for (const [lw, dark] of [[5, true], [3, false]]) {
            for (let i = 0; i < n; i++) {
              const a0 = top + i * seg + gap / 2;
              const a1 = top + (i + 1) * seg - gap / 2;
              if (dark) ctx.strokeStyle = "rgba(2,5,12,0.55)";
              else ctx.strokeStyle = i < filled ? ACCENT : "rgba(226,235,248,0.28)";
              ctx.lineWidth = lw;
              ctx.beginPath();
              ctx.arc(cx, cy, R, a0, a1);
              ctx.stroke();
            }
          }
          sub = `${filled}/${n} hits`;
        } else {
          ctx.lineWidth = 3;
          ctx.strokeStyle = "rgba(2,5,12,0.55)";
          ctx.beginPath();
          ctx.arc(cx, cy, R, 0, TAU);
          ctx.stroke();
          ctx.strokeStyle = ACCENT;
          ctx.beginPath();
          ctx.arc(cx, cy, R, top, top + p * TAU);
          ctx.stroke();
          sub = `${Math.round(p * 100)}% · ${Number.isFinite(need) ? need : "?"} hits`;
        }
      }
      const tx = cx + R + 10;
      textWithHalo(fmt.range(hit.dist), tx, cy - 2, `600 12px ${MONO}`, INK);
      textWithHalo(sub, tx, cy + 13, `700 11px ${MONO}`, color);
    }

    // Heat bar under the reticle.
    if (L.heat > 0.01 || L.overheated) {
      const w = 84;
      const h = 5;
      const x = cx - w / 2;
      const y = cy + 40;
      const color = L.overheated ? DANGER : L.heat > 0.7 ? WARN : ACCENT;
      ctx.fillStyle = "rgba(2,5,12,0.6)";
      ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.fillRect(x, y, w, h);
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w * clamp(L.heat, 0, 1), h);
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.fillRect(x + w * 0.35 - 0.5, y - 2, 1, h + 4); // resume threshold
      ctx.textAlign = "center";
      if (L.overheated) {
        const blink = 0.65 + 0.35 * Math.sin(now * 10);
        ctx.globalAlpha = blink;
        textWithHalo("OVERHEAT", cx, y + 19, `700 12px ${MONO}`, DANGER);
        ctx.globalAlpha = 1;
      } else {
        textWithHalo("PLASMA", cx, y + 19, `600 11px ${MONO}`, "rgba(190,205,225,0.8)");
      }
      ctx.textAlign = "left";
    }

    // Heavy shot status: a small cooldown bar, or HEAVY READY (white-hot RELEASE at full charge).
    {
      const w = 84;
      const y = cy + (L.heat > 0.01 || L.overheated ? 74 : 40);
      const x = cx - w / 2;
      ctx.textAlign = "center";
      if (L.heavyCooldown > 0) {
        const f = 1 - clamp(L.heavyCooldown / HEAVY_COOLDOWN, 0, 1);
        ctx.fillStyle = "rgba(2,5,12,0.6)";
        ctx.fillRect(x - 1, y - 1, w + 2, 4);
        ctx.fillStyle = "rgba(255,255,255,0.12)";
        ctx.fillRect(x, y, w, 2);
        ctx.fillStyle = "#b5602a";
        ctx.fillRect(x, y, w * f, 2);
        textWithHalo("HEAVY", cx, y + 14, `600 10px ${MONO}`, "rgba(190,205,225,0.55)");
      } else if (L.overheated) {
        // the OVERHEAT label already says it
      } else if (L.charge >= 1) {
        textWithHalo("RELEASE", cx, y + 14, `700 11px ${MONO}`, "#fff1d6");
      } else if (L.charge > 0) {
        textWithHalo(L.charge >= 0.25 ? "HEAVY READY" : "CHARGING", cx, y + 14, `700 10px ${MONO}`, PLASMA);
      } else {
        textWithHalo("HEAVY READY", cx, y + 14, `600 10px ${MONO}`, "rgba(255,170,100,0.6)");
      }
      ctx.textAlign = "left";
    }

    // Destroy pings.
    pings = pings.filter((p) => now - p.t0 < PING_S);
    for (const p of pings) {
      const a = (now - p.t0) / PING_S;
      ctx.globalAlpha = 1 - a * a;
      textWithHalo("+1 rock", cx + 24, cy - 24 - 22 * a - p.slot * 14, `700 13px ${MONO}`, "#8dffb0");
    }
    ctx.globalAlpha = 1;
  }

  // Touchdown ladder beside the reticle: a vertical-speed tape (green band = safe descent
  // rate) and a SAFE TOUCHDOWN indicator. Only while hovering below LADDER_ALT_KM.
  const TAPE_H = 150;
  const TAPE_MAX = 120; // m/s shown either way, on a log-ish scale so the 4 m/s limit stays readable
  function drawLadder(state, nose) {
    const S = state.ship.surface;
    if (state.ship.mode !== "hover" || !S || S.landed || S.alt >= LADDER_ALT_KM) return;
    const on = nose.onScreen && !nose.behind;
    const cx = on ? nose.x : W / 2;
    const cy = on ? nose.y : H / 2;
    const chk = fmt.touchdownCheck(S, LIMITS);
    const color = chk.vsLevel === "danger" ? DANGER : chk.vsLevel === "warn" ? WARN : chk.safe ? "#8dffb0" : INK;
    const x = cx + 118;
    const y0 = cy - TAPE_H / 2;
    const px = (ms) => {
      const v = clamp(ms, -TAPE_MAX, TAPE_MAX);
      return cy - ((Math.sign(v) * Math.log1p(Math.abs(v) / 2)) / Math.log1p(TAPE_MAX / 2)) * (TAPE_H / 2); // m/s -> y
    };
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(2,5,12,0.45)";
    ctx.fillRect(x - 4, y0 - 4, 10, TAPE_H + 8);
    ctx.fillStyle = "rgba(141,255,176,0.55)"; // safe descent band: 0 .. -TOUCH_VS
    ctx.fillRect(x - 4, px(0), 10, px(-TOUCH_VS * 1000) - px(0));
    ctx.strokeStyle = "rgba(226,235,248,0.7)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const v of [-100, -30, -10, -4, -2, 0, 2, 4, 10, 30, 100]) {
      const y = px(v);
      ctx.moveTo(x + 6, y);
      ctx.lineTo(x + (v === 0 || Math.abs(v) === 4 ? 14 : 10), y);
    }
    ctx.stroke();
    for (const v of [-100, -30, -10, -4, 0, 10, 30]) textWithHalo(v > 0 ? `+${v}` : `${v}`, x + 18, px(v), `11px ${MONO}`, "rgba(190,205,225,0.9)");
    const vy = px(S.vs * 1000);
    ctx.fillStyle = color;
    ctx.strokeStyle = "rgba(2,5,12,0.8)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - 5, vy);
    ctx.lineTo(x - 17, vy - 7);
    ctx.lineTo(x - 17, vy + 7);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
    ctx.textAlign = "center";
    textWithHalo("V/S m/s", x, y0 - 14, `11px ${MONO}`, "rgba(190,205,225,0.9)");
    textWithHalo(fmt.altitude(S.alt), x, y0 + TAPE_H + 16, `700 12px ${MONO}`, INK);
    // Indicator above the reticle (the laser heat bar owns the space below it).
    const msg = chk.safe ? "SAFE TOUCHDOWN" : chk.issues[0].toUpperCase();
    textWithHalo(msg, cx, cy - 34, `700 12px ${MONO}`, chk.safe ? "#8dffb0" : chk.vsLevel === "danger" ? DANGER : WARN);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  function drawOverlay(state, near, renderer, extra) {
    ctx.clearRect(0, 0, W, H);
    if (hidden) return;
    const ship = state.ship;
    const focal = H / 2 / Math.tan(((renderer.fov ?? 65) * Math.PI) / 360);
    const placed = [...obstacles];
    const target = targetOf(state.targetId);
    const now = extra.now;

    // Target first, so its label gets priority. A field target is marked at its centre, with
    // the distance to its boundary.
    const tEntry = entryFor(near, ship, target);
    const tp = renderer.project(tEntry.rel);
    const items = [];
    if (tp.onScreen && !tp.behind) {
      const half = clamp((target.radius / Math.max(tEntry.dist + target.radius, 1)) * focal + 8, 16, 90);
      items.push({ b: target, p: tp, half, entry: tEntry, isTarget: true });
    }
    for (const e of near.top) {
      if (e.b === target.body) continue;
      const p = renderer.project(e.rel);
      if (!p.onScreen || p.behind) continue;
      const half = clamp((e.b.radius / Math.max(e.dist + e.b.radius, 1)) * focal + 6, 8, 70);
      items.push({ b: e.b, p, half, entry: e, isTarget: false });
    }

    // While mining, the lock ring and heat bar own the space around the nose: drop
    // non-target markers there instead of piling labels onto the ring.
    if (state.laser?.firing || state.laser?.hit) {
      const f = forwardOf(ship);
      const nose = renderer.project([f[0] * 1e9, f[1] * 1e9, f[2] * 1e9]);
      for (let i = items.length - 1; i >= 0; i--) {
        if (!items[i].isTarget && Math.hypot(items[i].p.x - nose.x, items[i].p.y - nose.y) < 110) items.splice(i, 1);
      }
      placed.push({ x: nose.x - 110, y: nose.y - 60, w: 220, h: 120 });
    }

    // Keep labels off every bracket, then place them (target first).
    for (const it of items) {
      const h = it.half + (it.isTarget ? 8 : 2);
      placed.push({ x: it.p.x - h, y: it.p.y - h, w: 2 * h, h: 2 * h });
    }
    if (!(tp.onScreen && !tp.behind)) {
      edgeArrow(tp, target.name, fmt.distance(tEntry.dist), placed);
    }
    const fontKeep = ctx.font;
    for (const it of items) {
      const color = it.isTarget ? ACCENT : "rgba(226,235,248,0.82)";
      const pulse = it.isTarget ? 0.8 + 0.2 * Math.sin(now * 4) : 1;
      ctx.globalAlpha = pulse;
      if (it.isTarget) {
        bracket(it.p.x, it.p.y, it.half + 4, Math.max(8, it.half * 0.4), 5, "rgba(2,5,12,0.55)");
        bracket(it.p.x, it.p.y, it.half + 4, Math.max(8, it.half * 0.4), 2.5, ACCENT);
        ctx.globalAlpha = 1;
        ctx.fillStyle = ACCENT;
        ctx.beginPath();
        ctx.moveTo(it.p.x, it.p.y - it.half - 14);
        ctx.lineTo(it.p.x - 5, it.p.y - it.half - 22);
        ctx.lineTo(it.p.x + 5, it.p.y - it.half - 22);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.shadowColor = "rgba(0,0,0,0.8)";
        ctx.shadowBlur = 3;
        bracket(it.p.x, it.p.y, it.half, Math.max(4, it.half * 0.35), 1.25, color);
        ctx.shadowBlur = 0;
        ctx.globalAlpha = 1;
      }
      label(placed, it.p.x, it.p.y, it.half + (it.isTarget ? 4 : 0), it.b.name, fmt.distance(it.entry.dist), color, it.isTarget);
    }
    ctx.font = fontKeep;
    ctx.globalAlpha = 1;

    // Nearest asteroid field within range (unless we are inside one).
    if (!ship.field) {
      const f = fieldsNear(ship, FIELD_MARKER_KM).find((x) => x.distance > 0 && x.field.shape !== "belt" && `field:${x.field.id}` !== target.id);
      if (f) {
        const rel = relFrom(ship, f.field.sys, fromFieldLocal(f.field, [0, 0, 0]));
        const p = renderer.project(rel);
        if (p.onScreen && !p.behind) {
          diamond(p.x, p.y, 11, WARN);
          ctx.fillStyle = WARN;
          ctx.fillRect(p.x - 1, p.y - 5, 2, 6);
          ctx.fillRect(p.x - 1, p.y + 3, 2, 2);
          label(placed, p.x, p.y, 12, f.field.name, `hazard · ${fmt.distance(f.distance)}`, WARN, false);
        }
      }
    }

    // Nose reticle, velocity marker, stick.
    const nose = renderer.project(scale(forwardOf(ship), 1e9));
    if (nose.onScreen && !nose.behind) {
      ctx.strokeStyle = "rgba(120,230,255,0.9)";
      ctx.lineWidth = 1.5;
      ctx.shadowColor = "rgba(0,0,0,0.8)";
      ctx.shadowBlur = 3;
      ctx.beginPath();
      ctx.arc(nose.x, nose.y, 3, 0, Math.PI * 2);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx.moveTo(nose.x + dx * 9, nose.y + dy * 9);
        ctx.lineTo(nose.x + dx * 15, nose.y + dy * 15);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    if (ship.speed > 0.5) {
      const v = renderer.project(scale(ship.velDir, 1e9));
      if (v.onScreen && !v.behind) {
        ctx.strokeStyle = "rgba(141,255,176,0.9)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(v.x, v.y, 7, 0, Math.PI * 2);
        ctx.moveTo(v.x - 7, v.y);
        ctx.lineTo(v.x - 14, v.y);
        ctx.moveTo(v.x + 7, v.y);
        ctx.lineTo(v.x + 14, v.y);
        ctx.moveTo(v.x, v.y - 7);
        ctx.lineTo(v.x, v.y - 14);
        ctx.stroke();
      }
    }
    drawLaser(state, nose, extra.now);
    drawLadder(state, nose);
    if (extra.locked) {
      const R = 70;
      ctx.strokeStyle = "rgba(120,230,255,0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, R, 0, Math.PI * 2);
      ctx.stroke();
      // stick.x right +, stick.y down +: the dot sits where the mouse has pushed it
      ctx.fillStyle = "rgba(120,230,255,0.85)";
      ctx.beginPath();
      ctx.arc(W / 2 + extra.stick.x * R, H / 2 + extra.stick.y * R, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Distance entry for any target: bodies come from the precomputed list, fields are computed
  // here (rel = to the field centre, dist = to its boundary).
  function entryFor(near, ship, target) {
    if (target.kind === "body") return near.all.get(target.id);
    const rel = relTo(ship, target);
    return { b: target, rel, dist: Math.max(0, len(rel) - target.radius) };
  }

  // --- nearby bodies ---------------------------------------------------------------------
  function computeNear(state) {
    const ship = state.ship;
    const all = new Map();
    const list = [];
    for (const b of BODIES) {
      const rel = relTo(ship, b);
      const e = { b, rel, dist: Math.max(0, len(rel) - b.radius) };
      all.set(b.id, e);
      list.push(e);
    }
    list.sort((x, y) => x.dist - y.dist);
    return { all, top: list.slice(0, NEAR_COUNT), sorted: list };
  }

  // --- DOM panels (10 Hz) -----------------------------------------------------------------
  let nearKey = "";
  let fieldsKey = "";
  let obstacles = []; // rects of visible HUD panels; labels avoid them
  function measureObstacles() {
    obstacles = ["target", "speed", "lander", "nav", "arrival"]
      .map((id) => $(id))
      .filter((el) => el && !el.hidden && el.offsetParent !== null)
      .map((el) => el.getBoundingClientRect())
      .map((r) => ({ x: r.x - 4, y: r.y - 4, w: r.width + 8, h: r.height + 8 }));
  }
  // Hover mode swaps the velocity panel for the landing readout.
  function updateLander(state) {
    const ship = state.ship;
    const S = ship.mode === "hover" ? ship.surface : null;
    $("speed").hidden = !!S;
    $("lander").hidden = !S;
    setText($("hint"), S ? HINT_HOVER : HINT_CRUISE);
    if (!S) return;
    const body = BODY_BY_ID[S.body];
    const [alt, unit] = fmt.altitudeParts(S.alt);
    setText($("l-body"), body.name);
    setText($("l-alt"), alt);
    setText($("l-altu"), unit);
    const chk = fmt.touchdownCheck(S, LIMITS);
    const vs = $("l-vs");
    setText(vs, `${S.vs > 0.00005 ? "↑" : S.vs < -0.00005 ? "↓" : "·"} ${fmt.metresPerSecond(Math.abs(S.vs))}`);
    vs.className = chk.vsLevel;
    setText($("l-hs"), fmt.metresPerSecond(S.hs));
    setText($("l-slope"), fmt.angleDeg(S.slope));
    $("l-slope").className = chk.slopeBad ? "danger" : "";
    setText($("l-g"), fmt.gravity(gravityOf(body)));
    const st = $("l-status");
    if (S.landed) {
      setText(st, `LANDED · ${body.name}`);
      st.className = "l-status landed";
    } else if (S.alt < LADDER_ALT_KM) {
      setText(st, chk.safe ? "SAFE TOUCHDOWN" : `NOT SAFE · ${chk.issues.join(", ")}`);
      st.className = `l-status ${chk.safe ? "ok" : chk.vsLevel === "danger" ? "danger" : "warn"}`;
    } else {
      setText(st, "limits: 4 m/s down · 6 m/s sideways · 25° slope");
      st.className = "l-status muted";
    }
  }

  function updateDom(state, near, renderer, extra) {
    const ship = state.ship;
    const target = targetOf(state.targetId);
    const te = entryFor(near, ship, target);
    const isField = target.kind === "field";

    setText($("t-name"), target.name);
    setText($("t-kind"), isField ? `debris field · ${BODY_BY_ID[target.sys]?.system ?? target.sys}` : `${target.body.type}${target.body.type === "star" ? "" : ` · ${target.body.system}`}`);
    $("t-badge").hidden = isField || !state.visited.has(target.id);
    setText($("t-dist"), fmt.distance(te.dist));
    setText($("t-eta"), ship.speed > 0.01 ? fmt.duration(te.dist / ship.speed) : "—");
    setText($("t-angle"), fmt.angleDeg(angleTo(ship, target)));
    $("t-note").hidden = !isField;
    if (isField) setText($("t-note"), `drive held to ${fmt.driveCap(profileOf(target.field).cap)} inside`);

    const [v, unit] = fmt.speedParts(ship.speed);
    setText($("s-value"), v);
    setText($("s-unit"), unit);
    setText($("s-sub"), fmt.speedSecondary(ship.speed));
    setText($("s-cmp"), fmt.compareSpeed(ship.speed) || " ");
    $("s-limit").hidden = !ship.limited;
    const fieldNow = ship.field ? FIELD_BY_ID[ship.field] : null;
    $("s-field").hidden = !fieldNow;
    if (fieldNow) setText($("s-field"), isBelt(fieldNow) ? "ASTEROID BELT" : "DEBRIS FIELD");
    const pct = (kmS) => `${clamp((Math.log10(Math.max(kmS, 1)) / SPEED_BAR_MAX) * 100, 0, 100)}%`;
    $("s-fill").style.width = pct(ship.speed);
    const capOk = Number.isFinite(ship.cap);
    $("s-cap").hidden = !capOk;
    if (capOk) $("s-cap").style.left = pct(ship.cap);
    setText($("s-capv"), capOk ? fmt.speedParts(ship.cap).join(" ") : "—");

    updateLander(state);

    // Nearby list: 10 nearest + the target if it is not among them.
    const rows = near.top.map((e) => e.b);
    if (target.body && !rows.includes(target.body)) rows.push(target.body);
    const key = rows.map((b) => b.id).join();
    const list = $("n-near");
    if (key !== nearKey) {
      nearKey = key;
      list.replaceChildren(...rows.map((b) => makeRow(b).li));
    }
    for (const li of list.children) {
      const b = BODY_BY_ID[li.dataset.id];
      setText(li.lastChild, fmt.distance(near.all.get(b.id).dist));
      li.classList.toggle("active", b.id === state.targetId);
      li.classList.toggle("visited", state.visited.has(b.id));
      li.classList.toggle("landed", state.landed?.has(b.id) ?? false);
    }
    // Debris fields: the nearest few in this system (boundary distance), plus a targeted
    // field that is further away.
    const fl = fieldsNear(ship)
      .filter((x) => x.field.shape === "sphere")
      .slice(0, NAV_FIELDS);
    if (isField && !fl.some((x) => x.field === target.field)) fl.push({ field: target.field, distance: te.dist });
    const fkey = fl.map((x) => x.field.id).join();
    const flist = $("n-fields");
    if (fkey !== fieldsKey) {
      fieldsKey = fkey;
      flist.replaceChildren(
        ...fl.map((x) => {
          const li = document.createElement("li");
          li.dataset.id = `field:${x.field.id}`;
          const n = document.createElement("span");
          n.className = "n";
          n.textContent = x.field.name;
          const dd = document.createElement("span");
          dd.className = "d";
          li.append(n, dd);
          return li;
        }),
      );
    }
    $("n-fields-head").hidden = fl.length === 0;
    const fdist = new Map(fl.map((x) => [`field:${x.field.id}`, x.distance]));
    for (const li of flist.children) {
      const dist = fdist.get(li.dataset.id);
      setText(li.lastChild, dist < 0 ? "inside" : fmt.distance(dist));
      li.classList.toggle("active", li.dataset.id === state.targetId);
    }
    for (const [id, { li, d }] of navRows) {
      setText(d, fmt.distance(near.all.get(id).dist));
      li.classList.toggle("active", id === state.targetId);
      li.classList.toggle("visited", state.visited.has(id));
      li.classList.toggle("landed", state.landed?.has(id) ?? false);
    }
    setText($("n-system"), near.sorted[0].b.system);
    setText(
      $("n-stats"),
      `${state.visited.size} / ${BODIES.length} visited · ${fmt.distance(state.stats.distanceKm)} flown\n` +
        `${fmt.duration(state.stats.playSeconds)} played · ${state.stats.impacts ?? 0} impacts\n` +
        `${state.stats.rocksDestroyed ?? 0} ${(state.stats.rocksDestroyed ?? 0) === 1 ? "rock" : "rocks"} destroyed · ${state.landed?.size ?? 0} landed`,
    );
    $("n-stats").style.whiteSpace = "pre-line";
    setText($("n-save"), extra.saveStatus);

    if (!$("stats").hidden) {
      const s = renderer.stats ?? {};
      setText($("stats"), `${(s.fps ?? 0).toFixed(0)} fps · ${(s.frameMs ?? 0).toFixed(1)} ms · ×${(s.pixelRatio ?? 1).toFixed(2)} · ${s.drawCalls ?? 0} calls · ${s.quality ?? ""}`);
    }
  }

  // --- per-frame entry point -----------------------------------------------------------------
  // extra: { now (s), stick {x,y: -1..1, y down +}, locked, saveStatus }
  function update(state, ev, renderer, extra) {
    for (const im of ev.impacts) {
      const pct = im.speedBefore > 0 ? Math.round((1 - im.speedAfter / im.speedBefore) * 100) : 70;
      toast(`IMPACT −${pct}% speed`, "danger");
      flashImpact();
    }
    for (const b of ev.arrived) showArrival(b, state);
    for (const td of ev.touchdowns ?? []) onTouchdown(td, state);
    const mode = state.ship.mode;
    if (mode === "hover" && prevMode !== "hover") toast("HOVER MODE", "info");
    prevMode = mode;
    for (const b of ev.bolts ?? []) kicks.push({ t0: extra.now, heavy: !!b.heavy });
    for (const h of ev.boltHits ?? []) if (h.rock) hitMarks.push({ t0: extra.now, kill: !!h.destroyed, heavy: !!h.heavy });
    for (const _ of ev.destroyed ?? []) {
      const live = pings.filter((p) => extra.now - p.t0 < 0.3).length;
      pings.push({ t0: extra.now, slot: Math.min(live, 3) });
    }
    const f = state.ship.field;
    if (f && !prevField) {
      const field = FIELD_BY_ID[f];
      if (field && isBelt(field)) toast(`Entering the ${field.name.replace(/^Main/, "main")}`, "info");
      else toast(`DEBRIS FIELD — drive held to ${field ? fmt.driveCap(profileOf(field).cap) : "?"}, avoid the rocks`, "warn");
    }
    prevField = f;

    const near = computeNear(state);
    drawOverlay(state, near, renderer, extra);
    const t = performance.now();
    if (t - lastDom >= DOM_MS) {
      lastDom = t;
      measureObstacles();
      updateDom(state, near, renderer, extra);
    }
  }

  return {
    update,
    resize,
    toast,
    notify,
    syncSettings,
    showStart: (on) => ($("start").hidden = !on),
    showPause(on) {
      $("pause").hidden = !on;
      if (on) $("pause-msg").hidden = true;
    },
    setBanner(text, kind = "warn") {
      const b = $("banner");
      b.hidden = !text;
      b.textContent = text ?? "";
      b.className = kind === "error" ? "error" : "";
    },
    toggleNav: () => $("nav").classList.toggle("hidden"),
    toggleStats: () => ($("stats").hidden = !$("stats").hidden),
    toggleHidden() {
      hidden = !hidden;
      document.body.classList.toggle("hud-hidden", hidden);
      return hidden;
    },
    hideArrival: () => ($("arrival").hidden = true),
    resetTransient() {
      prevField = null;
      prevMode = "cruise";
      pings = [];
      kicks = [];
      hitMarks = [];
      nearKey = "";
      fieldsKey = "";
      $("pause-msg").hidden = true;
      $("arrival").hidden = true;
      $("toasts").replaceChildren();
    },
  };
}
