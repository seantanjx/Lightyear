// Quality presets, GPU tier detection and the adaptive controller (pixel ratio first, then the whole preset).

// fxaa: cheap post-tonemap edge smoothing that replaces MSAA (tile-based / integrated GPUs pay a lot for MSAA).
// planetQ: octave budget of the planet shader (1 = all). terrain: quadtree LOD factor, finest tile spacing (smaller
// = deeper), tile cache size, worker count.
export const PRESETS = {
  low: { msaa: 0, fxaa: false, bloomScale: 0.5, bgStars: 8000, dust: 500, rockCap: 3500, sphereSeg: [48, 32], sphereNear: [160, 112], maxPr: 1, planetQ: 0.45, terrain: { k: 2.2, spacing: 0.021, cache: 450, workers: 2 }, shadowMap: 1024 },
  medium: { msaa: 0, fxaa: true, bloomScale: 0.5, bgStars: 9000, dust: 700, rockCap: 5000, sphereSeg: [64, 44], sphereNear: [192, 128], maxPr: 1.5, planetQ: 0.65, terrain: { k: 2.2, spacing: 0.014, cache: 650, workers: 2 }, shadowMap: 1024 },
  high: { msaa: 4, fxaa: false, bloomScale: 1, bgStars: 26000, dust: 1500, rockCap: 9000, sphereSeg: [128, 96], sphereNear: [384, 240], maxPr: 2, planetQ: 1, terrain: { k: 2.6, spacing: 0.007, cache: 1200, workers: 3 }, shadowMap: 2048 },
};
export const PRESET_ORDER = ["low", "medium", "high"];
// Pixel-ratio ceiling of a preset. Phone/tablet screens are small (~0.3 MP in CSS px), so medium may render at 2x
// there and still push far fewer pixels than a desktop; low stays at 1.25x.
export const maxPrFor = (name, touch) => (touch ? (name === "low" ? 1.25 : 2) : PRESETS[name].maxPr);
// The highest preset a device may use, by form factor (see autoPlan).
export const maxPresetFor = (touch) => (touch ? "medium" : "high");
// A requested quality name, clamped to what the device allows ("auto" passes through).
export function clampQuality(name, touch) {
  if (name === "auto") return name;
  if (!PRESETS[name]) return "auto";
  const top = PRESET_ORDER.indexOf(maxPresetFor(touch));
  return PRESET_ORDER.indexOf(name) > top ? PRESET_ORDER[top] : name;
}

// --- GPU tier ---------------------------------------------------------------------------------

// Classifies a WEBGL_debug_renderer_info renderer string. Integrated / mobile / software: Apple (M-series, and the
// masked "Apple GPU"), Intel (except Arc), AMD iGPUs ("Radeon Graphics", Vega, 680M/780M...), Mali, Adreno, PowerVR,
// SwiftShader and friends. Anything else (NVIDIA, Radeon RX / Pro, Arc, unknown) counts as discrete.
export function classifyGpu(name) {
  const s = String(name || "").toLowerCase();
  if (!s) return "discrete";
  if (/swiftshader|llvmpipe|softpipe|software|mali|adreno|powervr|videocore|apple|microsoft basic/.test(s)) return "integrated";
  if (/intel/.test(s)) return /\barc\b/.test(s) && /\ba\d{3}\b/.test(s) ? "discrete" : "integrated";
  if (/radeon|amd|\bati\b/.test(s)) {
    if (/\brx\b|\bpro\b|\bxt\b|\br[579]\b|\bvii\b|\bfury\b|\bnano\b|\bw\d{4}/.test(s)) return "discrete";
    if (/graphics|vega|\b\d{3,4}m\b/.test(s)) return "integrated";
    return "discrete";
  }
  return "discrete";
}

export function detectGpu(gl) {
  try {
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "";
    return { name: String(name || ""), tier: classifyGpu(name) };
  } catch { return { name: "", tier: "discrete" }; }
}

// Where auto starts. High DPI on a big screen is a cost of its own (4x the pixels of dpr 1 for the same window), so
// it starts lower and lets the controller climb. Returns { top: preset it may climb back to, start: preset to start on,
// maxPr, startPr }. Touch devices (phones/tablets) start on medium at up to 2x resolution (their screens are small, so
// that is still few pixels) and the controller drops to low only if frames actually run slow. High is never offered:
// tile GPUs pay heavily for its MSAA, and sustained load throttles them within minutes.
export function autoPlan(tier, dpr, cssW, cssH, touch = false) {
  if (touch) {
    const maxPr = Math.min(dpr, 2);
    return { top: "medium", start: "medium", maxPr, startPr: Math.min(maxPr, 1.5) };
  }
  const bigHiDpi = dpr >= 2 && cssW * cssH >= 1.0e6;
  if (tier === "integrated") {
    const maxPr = Math.min(dpr, 1.25);
    return { top: "medium", start: "medium", maxPr, startPr: bigHiDpi ? 1 : Math.min(maxPr, 1.25) };
  }
  const maxPr = Math.min(dpr, PRESETS.high.maxPr);
  return { top: "high", start: "high", maxPr, startPr: Math.min(maxPr, bigHiDpi ? 1.25 : 1.5) };
}

const STEP = 0.125;
const FLOOR_PR = 0.75;        // while a lower preset exists, resolution is not cut below this; frames still slow -> lower the preset
const MIN_PR = 0.5;           // the lowest preset has nothing left to give but resolution
const SLOW_MS = 18;
const WARMUP_MS = 2500;       // after (re)start: ignore the shader-compile / rebuild hitch
const FLOOR_SLOW_MS = 4000;   // slow for this long at the floor -> step the preset down
const CALM_MS = 60000;        // calm at full resolution for this long -> step the preset back up
const RETRY_LOCK_MS = 120000; // after a step down: no step up for this long, doubled each time a step up gets undone

// Adapts to frame cost in two layers. 1) Pixel ratio: lowers when the frame is slow, raises with headroom.
// `gpu` metrics (timer queries) measure real GPU time, so headroom is observable. Without them
// the only signal is the frame interval, which a vsync cap pins at ~16.7 ms; there we probe:
// step up after a long stable spell, and back off (and stop probing for a while) if it hurts.
// 2) Preset: when the pixel ratio sits at its floor and frames stay slow for ~4 s, `takeStep()` asks for the preset
// one level down; it asks for one level up only after a long calm spell at full resolution, with a lockout that grows
// whenever a step up is undone (so a borderline machine settles instead of oscillating).
export class AdaptiveResolution {
  constructor(startPr, maxPr, gpu, level = 0, topLevel = 0) {
    this.gpu = gpu;
    this.level = level;      // index into PRESET_ORDER of the active preset
    this.topLevel = topLevel; // highest level auto may climb to
    this.lockUntil = 0;
    this.fails = 0;
    this.lastUp = -1;
    this.step = 0;
    this.retarget(maxPr, startPr);
  }

  // New preset / resolution range: forget the cost measurements, keep the step history.
  retarget(maxPr, startPr = maxPr) {
    this.maxPr = maxPr;
    this.pr = Math.min(startPr, maxPr);
    this.ema = null;
    this.lastChange = 0;
    this.holdUpUntil = 0;
    this.lastRaise = -1;
    this.stableSince = 0;
    this.t0 = 0;
    this.floorSince = 0;
    this.calmSince = 0;
    this.step = 0;
  }

  get floor() { return this.level > 0 ? FLOOR_PR : MIN_PR; }

  setMax(maxPr) {
    this.maxPr = maxPr;
    this.pr = Math.min(this.pr, maxPr);
  }

  // -1 / +1: the preset should change by one level (consumes the request); 0 otherwise.
  takeStep() {
    const s = this.step;
    this.step = 0;
    return s;
  }

  // ms: frame cost sample; now: ms timestamp. Returns the new pixel ratio, or null.
  sample(ms, now) {
    if (!this.t0) this.t0 = now;
    if (now - this.t0 < WARMUP_MS) return null;
    this.ema = this.ema == null ? ms : this.ema + (ms - this.ema) * 0.06;
    const slow = this.ema > SLOW_MS;
    if (!slow && this.stableSince === 0) this.stableSince = now;
    if (slow) this.stableSince = 0;

    // Preset layer.
    const atFloor = this.pr <= this.floor + 1e-6;
    if (slow && atFloor) {
      if (!this.floorSince) this.floorSince = now;
      if (this.level > 0 && now - this.floorSince > FLOOR_SLOW_MS) this.#down(now);
    } else this.floorSince = 0;
    const full = this.pr >= this.maxPr - 1e-6;
    if (!slow && full && (!this.gpu || this.ema < 8)) {
      if (!this.calmSince) this.calmSince = now;
      if (this.level < this.topLevel && now > this.lockUntil && now - this.calmSince > CALM_MS) this.#up(now);
    } else this.calmSince = 0;
    if (this.step) return null;

    // Resolution layer.
    if (now - this.lastChange < 900) return null;
    if (slow && this.pr > this.floor) {
      if (this.lastRaise > 0 && now - this.lastRaise < 3000) this.holdUpUntil = now + 45000; // the raise hurt: stop probing
      return this.#set(Math.max(this.floor, this.pr - STEP * (this.ema > 26 ? 2 : 1)), now, 5000);
    }
    if (this.pr >= this.maxPr || now < this.holdUpUntil) return null;
    if (this.gpu) {
      const next = this.pr + STEP;
      // Cost scales with pixel count: only raise if the predicted cost stays comfortable.
      if (this.ema < 12 && this.ema * (next / this.pr) ** 2 < 15) return this.#raise(next, now);
    } else if (this.stableSince && now - this.stableSince > 8000) {
      return this.#raise(this.pr + STEP, now);
    }
    return null;
  }

  #down(now) {
    this.step = -1;
    if (this.lastUp > 0 && now - this.lastUp < 2 * CALM_MS) this.fails = Math.min(this.fails + 1, 4); // the step up did not hold
    this.lockUntil = now + RETRY_LOCK_MS * 2 ** this.fails;
  }

  #up(now) {
    this.step = 1;
    this.lastUp = now;
  }

  #raise(pr, now) {
    this.lastRaise = now;
    return this.#set(Math.min(this.maxPr, pr), now, 0);
  }

  #set(pr, now, holdUp) {
    this.pr = pr;
    this.lastChange = now;
    this.stableSince = 0;
    this.ema = null; // new resolution, new cost: re-measure
    if (holdUp) this.holdUpUntil = Math.max(this.holdUpUntil, now + holdUp);
    return pr;
  }
}
