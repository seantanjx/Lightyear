// Quality presets and the adaptive-resolution controller.

export const PRESETS = {
  low: { msaa: 0, bloomScale: 0.5, bgStars: 8000, dust: 500, rockCap: 3500, sphereSeg: [48, 32], sphereNear: [160, 112], maxPr: 1, terrain: { k: 2.2, spacing: 0.021, cache: 600, workers: 2 }, shadowMap: 1024 },
  medium: { msaa: 2, bloomScale: 0.75, bgStars: 16000, dust: 900, rockCap: 6000, sphereSeg: [80, 56], sphereNear: [224, 144], maxPr: 1.5, terrain: { k: 2.3, spacing: 0.012, cache: 900, workers: 3 }, shadowMap: 2048 },
  high: { msaa: 4, bloomScale: 1, bgStars: 26000, dust: 1500, rockCap: 9000, sphereSeg: [128, 96], sphereNear: [384, 240], maxPr: 2, terrain: { k: 2.6, spacing: 0.007, cache: 1200, workers: 3 }, shadowMap: 2048 },
};

const STEP = 0.125;
const MIN_PR = 0.5;

// Lowers the pixel ratio when the frame is slow and raises it again when there is headroom.
// `gpu` metrics (timer queries) measure real GPU time, so headroom is observable. Without them
// the only signal is the frame interval, which a vsync cap pins at ~16.7 ms; there we probe:
// step up after a long stable spell, and back off (and stop probing for a while) if it hurts.
export class AdaptiveResolution {
  constructor(startPr, maxPr, gpu) {
    this.pr = Math.min(startPr, maxPr);
    this.maxPr = maxPr;
    this.gpu = gpu;
    this.ema = null;
    this.lastChange = 0;
    this.holdUpUntil = 0;
    this.lastRaise = -1;
    this.stableSince = 0;
  }

  setMax(maxPr) {
    this.maxPr = maxPr;
    this.pr = Math.min(this.pr, maxPr);
  }

  // ms: frame cost sample; now: ms timestamp. Returns the new pixel ratio, or null.
  sample(ms, now) {
    this.ema = this.ema == null ? ms : this.ema + (ms - this.ema) * 0.06;
    const slow = this.ema > 18;
    if (!slow && this.stableSince === 0) this.stableSince = now;
    if (slow) this.stableSince = 0;
    if (now - this.lastChange < 900) return null;

    if (slow && this.pr > MIN_PR) {
      if (this.lastRaise > 0 && now - this.lastRaise < 3000) this.holdUpUntil = now + 45000; // the raise hurt: stop probing
      return this.#set(Math.max(MIN_PR, this.pr - STEP * (this.ema > 26 ? 2 : 1)), now, 5000);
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
