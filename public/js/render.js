// Canvas rendering: starfield, orbits, bodies, navigation lines, ship.
// The camera is centred on the ship; its scale (km per pixel) follows the ship's speed so
// the world always scrolls at roughly SCREEN_SPEED, from orbiting Earth to crossing 1800 ly.

import { BODIES, BODY_BY_ID, C_KM_S, KM_PER_AU, KM_PER_LY } from "./data.js";
import { distance } from "./format.js";

const FONT = "ui-monospace, \"SF Mono\", Menlo, Consolas, monospace";
export const MIN_KM_PER_PX = 25;
export const SCREEN_SPEED = 140; // px/s the world scrolls at, at the speed-driven zoom
export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 1e10;

export function targetKmPerPx(state) {
  return Math.max(MIN_KM_PER_PX, state.ship.speed / SCREEN_SPEED) * state.zoomFactor;
}

const starOf = (b) => {
  while (b && b.type !== "star") b = BODY_BY_ID[b.parent];
  return b;
};

// --- starfield ---------------------------------------------------------------

function makeLayer(n, depth, maxSize, seed) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const stars = [];
  for (let i = 0; i < n; i++) {
    const t = rnd();
    stars.push({
      x: rnd(), y: rnd(),
      size: 0.4 + rnd() * maxSize,
      alpha: 0.25 + rnd() * 0.65,
      tint: t < 0.12 ? "#ffd9b0" : t < 0.25 ? "#c9dcff" : "#ffffff",
    });
  }
  return { depth, stars, ox: 0, oy: 0 };
}

const layers = [makeLayer(260, 0.08, 0.8, 7), makeLayer(140, 0.25, 1.1, 99), makeLayer(60, 0.6, 1.5, 4242)];

const mod = (a, n) => ((a % n) + n) % n;

function drawStarfield(ctx, W, H, ship, kmPerPx, dt) {
  const pxSpeed = Math.min(600, ship.speed / kmPerPx);
  const vx = Math.cos(ship.heading) * pxSpeed;
  const vy = Math.sin(ship.heading) * pxSpeed;
  const warp = ship.speed > C_KM_S ? Math.log10(ship.speed / C_KM_S) + 1 : 0;
  for (const L of layers) {
    L.ox += vx * L.depth * dt;
    L.oy += vy * L.depth * dt;
    const len = warp * 9 * L.depth * 2;
    const ux = Math.cos(ship.heading);
    const uy = Math.sin(ship.heading);
    for (const s of L.stars) {
      const x = mod(s.x * W - L.ox, W);
      const y = mod(s.y * H - L.oy, H);
      ctx.globalAlpha = s.alpha;
      if (len > 1.5) {
        ctx.strokeStyle = s.tint;
        ctx.lineWidth = s.size;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - ux * len, y - uy * len);
        ctx.stroke();
      } else {
        ctx.fillStyle = s.tint;
        ctx.fillRect(x, y, s.size, s.size);
      }
    }
  }
  ctx.globalAlpha = 1;
}

// --- bodies --------------------------------------------------------------------

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v) => Math.max(0, Math.min(255, Math.round(f >= 0 ? v + (255 - v) * f : v * (1 + f))));
  return `rgb(${ch(n >> 16)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}

function drawOrbits(ctx, W, H, toScreen, kmPerPx) {
  const diag = Math.hypot(W, H);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(150,180,255,0.09)";
  for (const b of BODIES) {
    if (!b.parent) continue;
    const r = b.orbit / kmPerPx;
    if (r < 10 || r > 5e6) continue;
    const p = toScreen(BODY_BY_ID[b.parent]);
    if (Math.abs(Math.hypot(p.x - W / 2, p.y - H / 2) - r) > diag) continue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
    ctx.stroke();
  }
}

function drawBody(ctx, b, p, kmPerPx) {
  const real = b.radius / kmPerPx;
  if (b.type === "star") {
    const core = Math.max(real, 2.5);
    const glow = Math.max(core * 3, 14);
    const g = ctx.createRadialGradient(p.x, p.y, core * 0.5, p.x, p.y, glow);
    g.addColorStop(0, b.color);
    g.addColorStop(0.25, shade(b.color, -0.2) + "");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = 0.55;
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, glow, 0, 2 * Math.PI);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = shade(b.color, 0.6);
    ctx.beginPath();
    ctx.arc(p.x, p.y, core, 0, 2 * Math.PI);
    ctx.fill();
    return;
  }
  const r = Math.max(real, 1.8);
  const star = starOf(b);
  let lx = 0, ly = 0;
  if (star) {
    const d = Math.hypot(star.x - b.x, star.y - b.y) || 1;
    lx = (star.x - b.x) / d;
    ly = (star.y - b.y) / d;
  }
  if (r < 3) {
    ctx.fillStyle = shade(b.color, 0.2);
  } else {
    const g = ctx.createRadialGradient(p.x + lx * r * 0.45, p.y + ly * r * 0.45, r * 0.05, p.x, p.y, r);
    g.addColorStop(0, shade(b.color, 0.35));
    g.addColorStop(0.55, b.color);
    g.addColorStop(1, shade(b.color, -0.8));
    ctx.fillStyle = g;
  }
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, 2 * Math.PI);
  ctx.fill();
  if (b.name === "Saturn" && r > 4) {
    ctx.strokeStyle = "rgba(227,207,154,0.55)";
    ctx.lineWidth = Math.max(1, r * 0.18);
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, r * 2.1, r * 0.7, -0.4, 0, 2 * Math.PI);
    ctx.stroke();
  }
}

// --- navigation ---------------------------------------------------------------

// Clip the ray from the screen centre towards (x, y) to the inset viewport rectangle.
function clipToEdge(cx, cy, x, y, box) {
  const dx = x - cx;
  const dy = y - cy;
  let t = 1;
  if (dx > 0) t = Math.min(t, (box.right - cx) / dx);
  if (dx < 0) t = Math.min(t, (box.left - cx) / dx);
  if (dy > 0) t = Math.min(t, (box.bottom - cy) / dy);
  if (dy < 0) t = Math.min(t, (box.top - cy) / dy);
  return { x: cx + dx * t, y: cy + dy * t, clipped: t < 1 };
}

export function navSet(state, nearest) {
  const system = nearest.body?.system;
  return BODIES.filter((b) => b.id === state.targetId || b.type === "star" || b.system === system);
}

function drawNav(ctx, W, H, state, nearest, toScreen, insets, obstacles, time, placed) {
  const cx = W / 2;
  const cy = H / 2;
  const box = { left: insets.left, top: insets.top, right: W - insets.right, bottom: H - insets.bottom };
  const ship = state.ship;
  const items = navSet(state, nearest)
    .map((b) => ({ b, d: Math.max(0, Math.hypot(b.x - ship.x, b.y - ship.y) - b.radius), p: toScreen(b) }))
    .sort((a, z) => (a.b.id === state.targetId ? -1 : z.b.id === state.targetId ? 1 : a.d - z.d));

  for (const { b, d, p } of items) {
    const isTarget = b.id === state.targetId;
    if (Math.hypot(p.x - cx, p.y - cy) < 26) continue;
    const end = clipToEdge(cx, cy, p.x, p.y, box);
    const visited = state.visited.has(b.id);

    ctx.save();
    ctx.lineCap = "round";
    ctx.setLineDash(isTarget ? [1, 7] : [1, 9]);
    ctx.lineDashOffset = -time * (isTarget ? 24 : 10);
    ctx.lineWidth = isTarget ? 2.2 : 1.3;
    ctx.strokeStyle = isTarget ? "rgba(120,230,255,0.95)" : b.type === "star" ? "rgba(255,214,140,0.38)" : "rgba(190,205,255,0.32)";
    const ux = (end.x - cx) / (Math.hypot(end.x - cx, end.y - cy) || 1);
    const uy = (end.y - cy) / (Math.hypot(end.x - cx, end.y - cy) || 1);
    ctx.beginPath();
    ctx.moveTo(cx + ux * 22, cy + uy * 22);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();
    ctx.restore();

    if (end.clipped) {
      // chevron at the edge pointing the way
      const a = Math.atan2(uy, ux);
      ctx.save();
      ctx.translate(end.x, end.y);
      ctx.rotate(a);
      ctx.fillStyle = isTarget ? "#78e6ff" : "rgba(220,225,255,0.55)";
      ctx.beginPath();
      ctx.moveTo(6, 0);
      ctx.lineTo(-4, -5);
      ctx.lineTo(-4, 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const text = `${visited ? "✓ " : ""}${b.name}  ${distance(d)}`;
    ctx.font = isTarget ? `600 13px ${FONT}` : `11px ${FONT}`;
    const w = ctx.measureText(text).width;
    // Put the label beside the line end; if a HUD panel or another label is in the way,
    // slide it back along the line towards the ship until it is clear.
    const hits = (r, list) => list.some((o) => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
    const ax = end.clipped ? end.x : p.x;
    const ay = end.clipped ? end.y : p.y;
    const reach = Math.hypot(ax - cx, ay - cy);
    let rect = null;
    let lx = 0;
    let ly = 0;
    for (let back = 0; back < reach - 30; back += 18) {
      const x = ax - ux * back;
      const y = ay - uy * back;
      lx = end.clipped ? x - ux * 14 + (ux >= 0 ? -w - 4 : 4) : x + 10;
      ly = end.clipped ? y - uy * 14 + (uy >= 0 ? -6 : 14) : y - 10;
      lx = Math.max(box.left, Math.min(box.right - w, lx));
      ly = Math.max(box.top + 12, Math.min(box.bottom, ly));
      const r = { x: lx - 3, y: ly - 12, w: w + 6, h: 16 };
      if (!hits(r, obstacles) && !hits(r, placed)) {
        rect = r;
        break;
      }
      if (!isTarget && back > 60) break; // minor labels don't wander far from their line end
    }
    if (!rect) continue;
    placed.push(rect);
    if (isTarget) {
      ctx.fillStyle = "rgba(5,20,30,0.75)";
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }
    ctx.fillStyle = isTarget ? "#9ff0ff" : b.type === "star" ? "rgba(255,226,170,0.85)" : "rgba(215,222,255,0.8)";
    ctx.fillText(text, lx, ly);
  }
}

function drawShip(ctx, W, H, ship, input, time) {
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(ship.heading);
  if (input.up) {
    const f = 10 + Math.sin(time * 40) * 3 + Math.random() * 3;
    const g = ctx.createLinearGradient(-8, 0, -8 - f, 0);
    g.addColorStop(0, "rgba(140,220,255,0.95)");
    g.addColorStop(1, "rgba(80,120,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-7, -4);
    ctx.lineTo(-8 - f, 0);
    ctx.lineTo(-7, 4);
    ctx.closePath();
    ctx.fill();
  }
  if (input.down && ship.speed > 0) {
    ctx.fillStyle = "rgba(255,170,90,0.85)";
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(9, s * 6, 2 + Math.random() * 1.5, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  ctx.fillStyle = "#e9eef7";
  ctx.strokeStyle = "#7f8da6";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(14, 0);
  ctx.lineTo(-8, -8);
  ctx.lineTo(-4, 0);
  ctx.lineTo(-8, 8);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#56c8f0";
  ctx.beginPath();
  ctx.arc(4, 0, 2.2, 0, 2 * Math.PI);
  ctx.fill();
  ctx.restore();
}

// --- scale bar ----------------------------------------------------------------

export function scaleBar(kmPerPx, targetPx = 110) {
  const km = kmPerPx * targetPx;
  const [unit, per] = km < 1e6 ? ["km", 1] : km < 0.05 * KM_PER_LY ? ["AU", KM_PER_AU] : ["ly", KM_PER_LY];
  const v = km / per;
  const e = 10 ** Math.floor(Math.log10(v));
  const nice = [1, 2, 5, 10].map((m) => m * e).reduce((best, c) => (Math.abs(c - v) < Math.abs(best - v) ? c : best));
  const label = nice >= 1e6 ? nice.toExponential(0) : nice.toLocaleString("en-US", { maximumSignificantDigits: 3 });
  return { px: (nice * per) / kmPerPx, label: `${label} ${unit}` };
}

// --- frame ----------------------------------------------------------------------

export function render(ctx, W, H, state, view, input, nearest, insets, obstacles, time, dt) {
  const kmPerPx = view.kmPerPx;
  const ship = state.ship;
  const toScreen = (b) => ({ x: W / 2 + (b.x - ship.x) / kmPerPx, y: H / 2 + (b.y - ship.y) / kmPerPx });

  ctx.fillStyle = "#03050b";
  ctx.fillRect(0, 0, W, H);
  drawStarfield(ctx, W, H, ship, kmPerPx, dt);
  drawOrbits(ctx, W, H, toScreen, kmPerPx);

  const placed = [];
  for (const b of BODIES) {
    const p = toScreen(b);
    const r = Math.max(b.radius / kmPerPx, 3) * 3 + 20;
    if (p.x < -r || p.y < -r || p.x > W + r || p.y > H + r) continue;
    drawBody(ctx, b, p, kmPerPx);
  }
  drawNav(ctx, W, H, state, nearest, toScreen, insets, obstacles, time, placed);
  drawShip(ctx, W, H, ship, input, time);
}
