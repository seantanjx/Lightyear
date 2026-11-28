// Form factor. A phone/tablet cannot be told from a laptop by its GPU string (an iPhone and an M1 Mac both report
// "Apple GPU"), so this looks at the input hardware instead: a touch screen with no fine pointer (mouse/trackpad).
// iPadOS reports itself as a Mac, so the check is on touch points, not the user agent. `?touch=1` / `?touch=0`
// forces it either way (testing on a desktop, or a touch laptop that wants the desktop controls).

export function detectTouch(env = globalThis) {
  try {
    const q = new URLSearchParams(env.location?.search ?? "").get("touch");
    if (q === "1") return true;
    if (q === "0") return false;
    const mm = (m) => !!env.matchMedia?.(m)?.matches;
    const points = env.navigator?.maxTouchPoints ?? 0;
    if (points <= 0) return false;
    // Primary pointer coarse, or no fine pointer at all (iPad with a keyboard still has a coarse primary).
    return mm("(pointer: coarse)") || !mm("(any-pointer: fine)");
  } catch {
    return false;
  }
}

export const IS_TOUCH = detectTouch();
