// Procedural audio (WebAudio), no asset files. Created on the first user gesture via init();
// every entry point is a safe no-op if AudioContext is unavailable or anything throws.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function createAudio() {
  let ctx = null;
  let failed = false;
  let volume = 0.7;
  let muted = false;
  let g = null; // node graph
  let whiteBuf = null;

  const safe = (fn) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };
  const masterTarget = () => (muted ? 0 : volume);

  function brownBuffer(seconds) {
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < n; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      d[i] = last * 3.5;
    }
    return buf;
  }
  function whiteBuffer(seconds) {
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }
  function loop(buf) {
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.start();
    return s;
  }
  const filter = (type, freq, q = 0.7) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  };
  const gain = (v = 0) => {
    const n = ctx.createGain();
    n.gain.value = v;
    return n;
  };

  function build() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      failed = true;
      return;
    }
    ctx = new AC();
    const master = gain(masterTarget());
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp);
    comp.connect(ctx.destination);
    whiteBuf = whiteBuffer(2);

    // Engine: brown noise through a lowpass + two detuned low saws.
    const engine = gain(0);
    const engLP = filter("lowpass", 120);
    loop(brownBuffer(4)).connect(engLP);
    engLP.connect(engine);
    const oscGain = gain(0.12);
    const oscLP = filter("lowpass", 160);
    for (const [f, det] of [[38, -7], [38.6, 9]]) {
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = f;
      o.detune.value = det;
      o.connect(oscLP);
      o.start();
    }
    oscLP.connect(oscGain);
    oscGain.connect(engine);
    engine.connect(master);

    // Whoosh: filtered white noise, scales with log speed.
    const whoosh = gain(0);
    const whBP = filter("bandpass", 900, 0.5);
    loop(whiteBuf).connect(whBP);
    whBP.connect(whoosh);
    whoosh.connect(master);

    // Ambient pad: two slow sines with a gentle tremolo.
    const pad = gain(0.02);
    for (const [f, det] of [[55, 0], [82.41, 5], [110.5, -6]]) {
      const o = ctx.createOscillator();
      o.type = "sine";
      o.frequency.value = f;
      o.detune.value = det;
      const og = gain(f < 100 ? 1 : 0.4);
      o.connect(og);
      og.connect(pad);
      o.start();
    }
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.08;
    const lfoGain = gain(0.008);
    lfo.connect(lfoGain);
    lfoGain.connect(pad.gain);
    lfo.start();
    pad.connect(master);

    // Hover thruster: breathy filtered noise (a wide bandpass plus a low rumble), silent until
    // update via hover(); a slow flutter keeps it from sounding like a static hiss.
    const hov = gain(0);
    const hovBP = filter("bandpass", 700, 0.45);
    loop(whiteBuf).connect(hovBP);
    const hovAir = gain(0.55);
    hovBP.connect(hovAir);
    hovAir.connect(hov);
    const hovLP = filter("lowpass", 180);
    loop(brownBuffer(4)).connect(hovLP);
    const hovRumble = gain(0.9);
    hovLP.connect(hovRumble);
    hovRumble.connect(hov);
    const flutter = ctx.createOscillator();
    flutter.frequency.value = 6.5;
    const flutterG = gain(0.05);
    flutter.connect(flutterG);
    flutterG.connect(hovAir.gain);
    flutter.start();
    hov.connect(master);

    g = { master, engine, engLP, oscGain, whoosh, whBP, pad, hov, hovBP };
  }

  function env(node, t, peak, attack, decay) {
    node.gain.cancelScheduledValues(t);
    node.gain.setValueAtTime(0.0001, t);
    node.gain.linearRampToValueAtTime(peak, t + attack);
    node.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }
  function tone(freq, t, dur, peak, type = "sine", freqEnd = null) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    const e = gain(0);
    env(e, t, peak, 0.005, dur);
    o.connect(e);
    e.connect(g.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  return {
    // Call from a user gesture (click / keydown).
    init() {
      if (ctx || failed) return;
      safe(build) ?? null;
      if (!g) failed = true;
      safe(() => ctx?.resume());
    },
    resume() {
      safe(() => ctx?.state === "suspended" && ctx.resume());
    },
    get ready() {
      return !!g;
    },
    setVolume(v) {
      volume = clamp(v, 0, 1);
      safe(() => g?.master.gain.setTargetAtTime(masterTarget(), ctx.currentTime, 0.05));
    },
    setMuted(m) {
      muted = !!m;
      safe(() => g?.master.gain.setTargetAtTime(masterTarget(), ctx.currentTime, 0.05));
    },
    get muted() {
      return muted;
    },
    // Per frame: { thrust, boost, speed (km/s), paused }
    update({ thrust, boost, speed, paused }) {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        const level = paused ? 0 : thrust ? (boost ? 1 : 0.6) : 0;
        g.engine.gain.setTargetAtTime(paused ? 0 : 0.05 + 0.5 * level, t, 0.15);
        g.engLP.frequency.setTargetAtTime(90 + 520 * level, t, 0.2);
        g.oscGain.gain.setTargetAtTime(0.1 + 0.25 * level, t, 0.2);
        const w = paused ? 0 : (Math.log10(1 + Math.max(0, speed)) / 16) ** 1.4;
        g.whoosh.gain.setTargetAtTime(0.22 * w, t, 0.2);
        g.whBP.frequency.setTargetAtTime(500 + 3200 * w, t, 0.2);
        g.pad.gain.setTargetAtTime(paused ? 0.01 : 0.02, t, 0.5);
      });
    },
    // One laser pulse (call per shot event): a sharp downward-swept saw "pew" plus a noise
    // crack at the front. Pitch rises a little with heat (0..1), so mashing the trigger
    // sounds strained.
    zap(heat = 0) {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        const k = 1 + 0.35 * clamp(heat, 0, 1);
        const dur = 0.14;
        const o = ctx.createOscillator();
        o.type = "sawtooth";
        o.frequency.setValueAtTime(1500 * k, t);
        o.frequency.exponentialRampToValueAtTime(260 * k, t + dur);
        const bp = filter("bandpass", 1800 * k, 1.1);
        const e = gain(0);
        env(e, t, 0.2, 0.002, dur);
        o.connect(bp);
        bp.connect(e);
        e.connect(g.master);
        o.start(t);
        o.stop(t + dur + 0.05);
        const src = ctx.createBufferSource();
        src.buffer = whiteBuf;
        const hp = filter("highpass", 3500);
        const ne = gain(0);
        env(ne, t, 0.1, 0.001, 0.035);
        src.connect(hp);
        hp.connect(ne);
        ne.connect(g.master);
        src.start(t);
        src.stop(t + 0.08);
      });
    },
    // A shot landed on a rock: a small dry tick.
    tick() {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime + 0.03;
        tone(190, t, 0.07, 0.35, "triangle", 90);
        const src = ctx.createBufferSource();
        src.buffer = whiteBuf;
        const bp = filter("bandpass", 2200, 1.5);
        const e = gain(0);
        env(e, t, 0.12, 0.001, 0.03);
        src.connect(bp);
        bp.connect(e);
        e.connect(g.master);
        src.start(t);
        src.stop(t + 0.06);
      });
    },
    // Per frame: { active (hovering, engines lit), thrust (m/s^2, ~ gravity + climb command) }.
    // 0 m/s^2 is a quiet idle, 40 m/s^2 (full climb authority) is a full roar.
    hover({ active, thrust = 0 }) {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        const k = Math.sqrt(clamp(thrust / 40, 0, 1));
        const level = active ? 0.15 + 0.85 * k : 0;
        g.hov.gain.setTargetAtTime(0.5 * level, t, active ? 0.12 : 0.25);
        g.hovBP.frequency.setTargetAtTime(450 + 1500 * level, t, 0.15);
      });
    },
    // Touchdown thump: a soft settle, or a hard crunch with noise and a deeper drop.
    touchdown({ hard = false, vDown = 0 } = {}) {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        const amp = hard ? clamp(0.6 + vDown * 1000 / 60, 0.6, 1) : 0.4;
        tone(hard ? 95 : 70, t, hard ? 0.5 : 0.28, 0.9 * amp, "sine", 30);
        const src = ctx.createBufferSource();
        src.buffer = whiteBuf;
        const lp = filter("lowpass", hard ? 1400 : 380);
        lp.frequency.exponentialRampToValueAtTime(80, t + (hard ? 0.4 : 0.2));
        const e = gain(0);
        env(e, t, (hard ? 0.7 : 0.25) * amp, 0.004, hard ? 0.4 : 0.18);
        src.connect(lp);
        lp.connect(e);
        e.connect(g.master);
        src.start(t);
        src.stop(t + 0.6);
      });
    },
    // Landing gear servo: a short rising whirr with a latch click at the end.
    gear() {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        const dur = 0.7;
        const o = ctx.createOscillator();
        o.type = "sawtooth";
        o.frequency.setValueAtTime(150, t);
        o.frequency.linearRampToValueAtTime(260, t + dur);
        const bp = filter("bandpass", 900, 2);
        bp.frequency.linearRampToValueAtTime(1500, t + dur);
        const e = gain(0);
        e.gain.setValueAtTime(0.0001, t);
        e.gain.linearRampToValueAtTime(0.09, t + 0.08);
        e.gain.setValueAtTime(0.09, t + dur - 0.06);
        e.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        const vib = ctx.createOscillator();
        vib.frequency.value = 34;
        const vibG = gain(14);
        vib.connect(vibG);
        vibG.connect(o.frequency);
        o.connect(bp);
        bp.connect(e);
        e.connect(g.master);
        o.start(t);
        vib.start(t);
        o.stop(t + dur + 0.05);
        vib.stop(t + dur + 0.05);
        tone(420, t + dur - 0.02, 0.06, 0.08, "square", 260);
      });
    },
    // Soft double beep: the laser is about to overheat / has overheated.
    warn() {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        tone(880, t, 0.12, 0.05, "sine");
        tone(880, t + 0.16, 0.12, 0.05, "sine");
      });
    },
    // Rock destroyed: crunchy noise burst + low boom, longer and deeper for bigger rocks.
    explode(r = 1) {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        const s = clamp(Math.log2(1 + Math.max(0, r)) / 3, 0.15, 1); // 0.15 (tiny) .. 1 (5 km)
        const dur = 0.35 + 0.9 * s;
        const crunch = ctx.createBufferSource();
        crunch.buffer = whiteBuf;
        const bp = filter("bandpass", 2400, 0.6);
        bp.frequency.exponentialRampToValueAtTime(300, t + dur);
        const ce = gain(0);
        env(ce, t, 0.5 * (0.5 + s), 0.003, dur * 0.8);
        // amplitude chatter gives the crackle
        const chat = ctx.createOscillator();
        chat.type = "square";
        chat.frequency.value = 38 + 30 * (1 - s);
        const chatG = gain(0.35);
        chat.connect(chatG);
        chatG.connect(ce.gain);
        chat.start(t);
        chat.stop(t + dur + 0.05);
        crunch.connect(bp);
        bp.connect(ce);
        ce.connect(g.master);
        crunch.start(t);
        crunch.stop(t + dur + 0.05);
        tone(130 - 60 * s, t, dur, 0.9 * (0.4 + 0.6 * s), "sine", 32);
      });
    },
    // Rock impact: noise burst + dropping sine, louder with the speed lost.
    impact(speedBefore) {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        const amp = clamp(0.35 + Math.log10(1 + Math.max(0, speedBefore)) / 4, 0.35, 1);
        const src = ctx.createBufferSource();
        src.buffer = whiteBuf;
        const lp = filter("lowpass", 700);
        lp.frequency.exponentialRampToValueAtTime(90, t + 0.4);
        const e = gain(0);
        env(e, t, 0.8 * amp, 0.004, 0.4);
        src.connect(lp);
        lp.connect(e);
        e.connect(g.master);
        src.start(t);
        src.stop(t + 0.6);
        tone(150, t, 0.45, 0.9 * amp, "sine", 38);
      });
    },
    blip() {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        tone(1100, t, 0.07, 0.07, "triangle", 1500);
      });
    },
    chime() {
      if (!g) return;
      safe(() => {
        const t = ctx.currentTime;
        [523.25, 659.25, 783.99].forEach((f, i) => tone(f, t + i * 0.13, 1.1, 0.12, "sine"));
      });
    },
  };
}
