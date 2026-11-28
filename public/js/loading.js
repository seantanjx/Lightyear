// Loading screen: a progress bar over the real start-up steps (save, renderer, scene, shader warm-up).
// Each step yields one frame so the bar actually paints between synchronous chunks of work; the long
// shader warm-up creeps toward its end mark meanwhile. Static markup lives in index.html (#loading), so the
// screen is up before any script runs.

const $ = (id) => document.getElementById(id);

export function createLoading() {
  const root = $("loading");
  const fill = $("ld-fill");
  const msg = $("ld-msg");
  const pct = $("ld-pct");
  let shown = 0;
  let creep = null;

  function draw(v) {
    shown = Math.max(shown, Math.min(1, v));
    if (fill) fill.style.transform = `scaleX(${shown.toFixed(4)})`; // compositor-animated: moves even while JS is busy
    if (pct) pct.textContent = `${Math.floor(shown * 100)}%`;
    root?.setAttribute("aria-valuenow", String(Math.floor(shown * 100)));
  }

  // Next frame, or 50 ms if frames aren't running (a background tab never fires requestAnimationFrame).
  const frame = () => new Promise((r) => {
    const t = setTimeout(r, 50);
    requestAnimationFrame(() => { clearTimeout(t); setTimeout(r, 0); });
  });

  // frac: progress at the start of this step; until: where the bar may creep to while the step runs.
  function step(frac, text, until = frac) {
    clearInterval(creep);
    draw(frac);
    if (msg && text) msg.textContent = text;
    if (until > frac) creep = setInterval(() => draw(shown + (until - shown) * 0.04), 100);
    return frame();
  }

  function done() {
    clearInterval(creep);
    draw(1);
    if (msg) msg.textContent = "Ready for launch";
    if (!root) return;
    root.classList.add("done");
    setTimeout(() => root.remove(), 600);
  }

  function fail(text) {
    clearInterval(creep);
    root?.classList.add("failed");
    if (msg) msg.textContent = text;
  }

  return { step, done, fail };
}
