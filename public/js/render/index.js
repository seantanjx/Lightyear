// Lightyear 3D renderer. See the contract for the public API; internals are split by subject:
//   camera.js rig/FOV/shake · sky.js Milky Way + stars · stars.js catalogue stars + main light
//   planets.js bodies/atmospheres/rings · landscape.js landable terrain (quadtree tiles, terrainworker.js) ·
//   hoverfx.js landing gear/thrust/dust state · asteroids.js instanced fields · ship.js + cockpit.js
//   effects.js dust/particles/post · orbits.js · env.js IBL · quality.js presets + adaptive res
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { fromFieldLocal } from "../asteroids.js";
import { relFrom } from "../sim.js";
import { createAsteroids } from "./asteroids.js";
import { createCameraRig } from "./camera.js";
import { createDust, createFxaaPass, createParticles, createPostPass, warpAmount } from "./effects.js";
import { createEnvironment } from "./env.js";
import { createHoverFx } from "./hoverfx.js";
import { createLandscape } from "./landscape.js";
import { createLaser } from "./laser.js";
import { createOrbits } from "./orbits.js";
import { createPlanets } from "./planets.js";
import { AdaptiveResolution, PRESETS, PRESET_ORDER, autoPlan, clampQuality, detectGpu, maxPrFor } from "./quality.js";
import { IS_TOUCH } from "../device.js";
import { createShip } from "./ship.js";
import { createSky } from "./sky.js";
import { createStars } from "./stars.js";

const SPARKS = 70;

export async function createRenderer(canvas, options = { quality: "auto" }) {
  // Loading screen: progress(frac, message, creepUntil) yields a frame so the bar paints between chunks of work.
  const progress = options.progress ?? (() => Promise.resolve());
  await progress(0.16, "Igniting the Sun…");
  const gl = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance", logarithmicDepthBuffer: true });
  gl.toneMapping = THREE.ACESFilmicToneMapping;
  gl.toneMappingExposure = 0.62; // three's ACES pre-scales by 1/0.6; this keeps linear 1.0 near display white
  gl.info.autoReset = false;
  // Shadows: only the ship casts one, onto the terrain, in low hover. The map is refreshed by hand (see frame()).
  gl.shadowMap.enabled = true;
  gl.shadowMap.type = THREE.PCFSoftShadowMap;
  gl.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.0005, 1e10);
  const rig = createCameraRig(camera);

  const R = {
    gl, scene, camera, rig, size: { w: 1, h: 1, pr: 1 }, quality: PRESETS.high,
    // Shared unit spheres, rebuilt per quality. `near` is a much denser one for bodies that fill the view
    // (round silhouettes at low altitude); it is built on first use.
    sphere: { geometry: new THREE.SphereGeometry(1, 8, 6), near: null, nearSeg: [8, 6] },
    light: { dir: new THREE.Vector3(0, 1, 0), color: new THREE.Color(1, 1, 1), radiance: 1, starIndex: 0 },
  };

  await progress(0.24, "Mapping the Milky Way…");
  const sky = createSky(R);
  await progress(0.34, "Charting star systems…");
  const stars = createStars(R);
  await progress(0.42, "Discovering planets…");
  const planets = createPlanets(R);
  await progress(0.5, "Surveying landing sites…");
  const landscape = createLandscape(R);
  R.landscape = landscape;
  const orbits = createOrbits(R);
  await progress(0.57, "Seeding asteroid fields…");
  const asteroids = createAsteroids(R);
  await progress(0.64, "Building your spaceship…");
  const ship = createShip(R);
  scene.add(ship.root);
  const dust = createDust(R);
  const hoverfx = createHoverFx(R);
  const particles = createParticles(R);
  await progress(0.7, "Charging plasma cannons…");
  const laser = createLaser(R, { ship, asteroids, rig });
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  scene.add(sun);
  // Tight ortho shadow frustum (~240 m) around the ship, which sits at the origin; the light is 1 km out along the sun direction.
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -0.12, right: 0.12, top: 0.12, bottom: -0.12, near: 0.55, far: 1.45 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.0004;
  let shadowOn = false;
  await progress(0.74, "Calibrating optics…");
  const env = createEnvironment(R);
  const post = createPostPass();

  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(gl, rt);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.7, 1.0);
  composer.addPass(bloom);
  composer.addPass(post.pass);
  composer.addPass(new OutputPass());
  const fxaa = createFxaaPass();
  composer.addPass(fxaa.pass);
  const bloomSetSize = bloom.setSize.bind(bloom);

  // GPU timer queries give real GPU cost (headroom is observable); otherwise fall back to frame interval.
  const timer = gl.getContext().getExtension("EXT_disjoint_timer_query_webgl2");
  const ctx = gl.getContext();
  const pendingQueries = [];
  let gpuMs = 0;

  const stats = { terrain: landscape.stats, fps: 0, frameMs: 0, pixelRatio: 1, drawCalls: 0, triangles: 0, quality: options.quality ?? "auto", tier: "discrete", preset: "high", gpu: "" };
  let adaptive = null;
  let wantPr = 1;
  const gpuInfo = detectGpu(ctx);
  stats.gpu = gpuInfo.name;
  stats.tier = gpuInfo.tier;

  // name: "low" | "medium" | "high" | "auto". Auto picks the start preset and resolution from the GPU tier and screen
  // (quality.js autoPlan) and then lets AdaptiveResolution move the pixel ratio and, if that is not enough, the preset.
  function applyQuality(name) {
    name = clampQuality(name, IS_TOUCH);
    stats.quality = name;
    const plan = name === "auto" ? autoPlan(gpuInfo.tier, window.devicePixelRatio || 1, canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight, IS_TOUCH) : null;
    const presetName = plan ? plan.start : PRESETS[name] ? name : "high";
    applyPreset(presetName, plan);
    if (plan) {
      const level = PRESET_ORDER.indexOf(presetName);
      adaptive = new AdaptiveResolution(plan.startPr, Math.min(plan.maxPr, maxPrFor(presetName, IS_TOUCH)), !!timer, level, PRESET_ORDER.indexOf(plan.top));
      autoPlanNow = plan;
    } else { adaptive = null; autoPlanNow = null; }
    const max = Math.min(window.devicePixelRatio || 1, maxPrFor(presetName, IS_TOUCH));
    wantPr = adaptive ? adaptive.pr : max;
    resize();
  }
  let autoPlanNow = null;

  // Rebuilds everything that depends on the preset. Does not touch the resolution (the caller resizes).
  function applyPreset(presetName) {
    stats.preset = presetName;
    const preset = PRESETS[presetName];
    R.quality = preset;
    R.sphere.geometry.dispose();
    R.sphere.geometry = new THREE.SphereGeometry(1, ...preset.sphereSeg);
    R.sphere.near?.dispose();
    R.sphere.near = null;
    R.sphere.nearSeg = preset.sphereNear;
    for (const target of [composer.renderTarget1, composer.renderTarget2]) {
      if (target.samples !== preset.msaa) { target.samples = preset.msaa; target.dispose(); }
    }
    bloom.setSize = (w, h) => bloomSetSize(w * preset.bloomScale, h * preset.bloomScale);
    sky.setQuality(preset);
    dust.setQuality(preset);
    stars.setQuality();
    planets.setQuality();
    fxaa.pass.enabled = !!preset.fxaa;
    landscape.setQuality(preset);
    if (sun.shadow.mapSize.x !== preset.shadowMap) {
      sun.shadow.mapSize.set(preset.shadowMap, preset.shadowMap);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
      gl.shadowMap.needsUpdate = true;
    }
    asteroids.setQuality();
  }

  function resize() {
    const w = Math.max(1, canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, canvas.clientHeight || window.innerHeight);
    R.size = { w, h, pr: wantPr };
    gl.setPixelRatio(wantPr);
    gl.setSize(w, h, false);
    composer.setPixelRatio(wantPr);
    composer.setSize(w, h);
    fxaa.setSize(w * wantPr, h * wantPr);
    stats.pixelRatio = wantPr;
  }

  // --- gpu timing / adaptive resolution
  function beginGpu() {
    if (!timer || pendingQueries.length > 4) return null;
    const q = ctx.createQuery();
    ctx.beginQuery(timer.TIME_ELAPSED_EXT, q);
    return q;
  }
  function endGpu(q) {
    if (q) { ctx.endQuery(timer.TIME_ELAPSED_EXT); pendingQueries.push(q); }
  }
  function pollGpu() {
    while (pendingQueries.length) {
      const q = pendingQueries[0];
      if (!ctx.getQueryParameter(q, ctx.QUERY_RESULT_AVAILABLE)) break;
      pendingQueries.shift();
      if (!ctx.getParameter(timer.GPU_DISJOINT_EXT)) gpuMs = ctx.getQueryParameter(q, ctx.QUERY_RESULT) / 1e6;
      ctx.deleteQuery(q);
    }
  }

  applyQuality(stats.quality);

  // Compile every program once, up front, so the first planet/ring/rock does not hitch. The slow step, especially
  // on phones: the bar creeps toward 97% meanwhile.
  await progress(0.8, "Warming up shaders…", 0.97);
  const warm = [...stars.warm(), ...planets.warm(), ...landscape.warm(), ...hoverfx.warm(), ...asteroids.warm(), ...orbits.warm(), ...laser.warm()];
  const was = warm.map((o) => o.visible);
  warm.forEach((o) => (o.visible = true));
  if (gl.extensions.has("KHR_parallel_shader_compile")) await gl.compileAsync(scene, camera);
  else gl.compile(scene, camera);
  warm.forEach((o, i) => (o.visible = was[i]));

  const _v = new THREE.Vector3(), _qi = new THREE.Quaternion(), _c = new THREE.Vector2();
  let last = performance.now();
  let avgDelta = 16.7;

  function handleImpacts(state, frame) {
    for (const hit of frame.events?.impacts ?? []) {
      const rel = relFrom(state.ship, hit.field.sys, fromFieldLocal(hit.field, [hit.rock.x, hit.rock.y, hit.rock.z]));
      const l = Math.hypot(rel[0], rel[1], rel[2]) || 1;
      const dir = [rel[0] / l, rel[1] / l, rel[2] / l];
      rig.impact(hit.speedBefore);
      ship.flash();
      // Sparks fly off the hull on the side facing the rock, back away from it.
      const o = 0.022;
      for (let i = 0; i < SPARKS; i++) {
        const a = Math.random() * Math.PI * 2, spread = Math.random() * 0.9;
        const sx = Math.cos(a) * spread, sy = Math.sin(a) * spread;
        _v.set(-dir[0] + sx, -dir[1] + sy, -dir[2] + (sx - sy) * 0.3).normalize();
        const sp = 0.03 + Math.random() * 0.12;
        const hot = Math.random();
        particles.emit(dir[0] * o, dir[1] * o, dir[2] * o, _v.x * sp, _v.y * sp, _v.z * sp,
          0.35 + Math.random() * 0.6, 0.0005, 0.0002, 3.2 + hot * 2, 1.4 + hot * 1.8, 0.4 + hot * 1.4);
      }
    }
  }

  // RCS puffs: pitch/yaw fire radial nozzles at opposite ends, roll fires the tangential ones.
  const _n = new THREE.Vector3(), _d = new THREE.Vector3();
  function emitRcs(frame) {
    const inp = frame.input;
    if (!inp || (!inp.pitch && !inp.yaw && !inp.roll)) return;
    const fire = (q, dirArr) => {
      ship.hullToWorld(q.pos, _n);
      _d.set(dirArr[0], dirArr[1], dirArr[2]).applyQuaternion(ship.root.quaternion);
      const sp = 0.045;
      particles.emit(_n.x, _n.y, _n.z, _d.x * sp, _d.y * sp, _d.z * sp, 0.26, 0.0006, 0.0018, 0.8, 0.9, 1.1);
    };
    for (const q of ship.rcs) {
      const ax = Math.round(q.radial[0]), ay = Math.round(q.radial[1]);
      // pitch > 0: nose up -> exhaust down at the nose, up at the tail. yaw > 0: nose right -> exhaust left at the nose.
      if (Math.abs(inp.pitch) > 0.2 && ax === 0 && ay === (q.fore ? -Math.sign(inp.pitch) : Math.sign(inp.pitch))) fire(q, q.radial);
      if (Math.abs(inp.yaw) > 0.2 && ay === 0 && ax === (q.fore ? -Math.sign(inp.yaw) : Math.sign(inp.yaw))) fire(q, q.radial);
      if (Math.abs(inp.roll) > 0.2) fire(q, q.tang.map((c) => c * Math.sign(inp.roll)));
    }
  }

  const api = {
    stats,
    landscape, // introspection for tests
    scene, camera,
    ship,
    resize,
    setQuality(q) {
      if (q === stats.quality) return;
      applyQuality(q);
    },
    setOption(name, v) {
      if (name === "orbits") orbits.enabled = v;
    },
    // Screen position of a ship-relative world vector (km), using the most recent camera.
    project(rel) {
      _v.set(rel[0] - rig.camOff.x, rel[1] - rig.camOff.y, rel[2] - rig.camOff.z);
      const depth = _v.length();
      _v.applyQuaternion(_qi.copy(camera.quaternion).invert());
      const { w, h } = R.size;
      const behind = _v.z >= 0;
      if (behind) {
        const l = Math.hypot(_v.x, _v.y) || 1, far = Math.max(w, h) * 3;
        const dx = l > 1e-12 ? _v.x / l : 0, dy = l > 1e-12 ? _v.y / l : -1;
        return { x: w / 2 + dx * far, y: h / 2 - dy * far, onScreen: false, behind: true, depth };
      }
      const t = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      const nx = _v.x / -_v.z / (t * camera.aspect), ny = _v.y / -_v.z / t;
      return { x: (nx * 0.5 + 0.5) * w, y: (0.5 - ny * 0.5) * h, onScreen: Math.abs(nx) <= 1 && Math.abs(ny) <= 1, behind: false, depth };
    },
    frame(state, frame) {
      const now = performance.now();
      const delta = now - last;
      last = now;
      avgDelta += (Math.min(delta, 200) - avgDelta) * 0.05;
      stats.frameMs = avgDelta;
      stats.fps = 1000 / avgDelta;

      const dt = Math.min(frame.dt || 1 / 60, 0.1);
      rig.update(state, frame, R.size.w / R.size.h);
      camera.updateMatrixWorld();
      const sh = state.ship;
      const warp = warpAmount(sh.speed);

      sky.update(warp, sh.velDir);
      stars.update(state, frame);
      landscape.update(state, frame);
      planets.update(state, frame);
      orbits.update(state);
      asteroids.update(state, frame);
      sun.color.copy(R.light.color);
      sun.intensity = R.light.radiance * Math.PI;
      sun.position.copy(R.light.dir);
      env.update(R.light, now);
      ship.update(frame, rig.eased);
      laser.update(state, frame);
      handleImpacts(state, frame);
      emitRcs(frame);
      particles.update(dt);
      dust.update(sh, dt);
      const hv = hoverfx.update(state, frame, dt);
      ship.setHover(hv.gear, hv.thrust);
      // The ship's shadow: casters on (and the map refreshed every frame) only in low hover; one refresh with
      // them off clears the map so stale shadows never linger.
      if (hv.shadow !== shadowOn) {
        shadowOn = hv.shadow;
        ship.setShadowCasting(shadowOn);
        gl.shadowMap.needsUpdate = true;
      } else if (shadowOn) gl.shadowMap.needsUpdate = true;

      // The point we fly towards, for the post pass tint and chromatic aberration.
      const p = api.project([sh.velDir[0] * 1e6 + rig.camOff.x, sh.velDir[1] * 1e6 + rig.camOff.y, sh.velDir[2] * 1e6 + rig.camOff.z]);
      // Off-screen (a hovering ship's velocity points at the ground, or the pole) would put the centre screens away and the
      // chromatic term (proportional to the distance from it) would smear the whole frame: use the middle instead.
      const ok = p.onScreen && !p.behind;
      _c.set(ok ? p.x / R.size.w : 0.5, ok ? 1 - p.y / R.size.h : 0.5);
      post.set(warp, _c, R.size.w / R.size.h);

      pollGpu();
      gl.info.reset();
      const q = beginGpu();
      composer.render();
      endGpu(q);
      stats.drawCalls = gl.info.render.calls;
      stats.triangles = gl.info.render.triangles;

      if (adaptive) {
        const next = adaptive.sample(timer ? gpuMs : Math.min(delta, 100), now);
        if (next !== null && next !== wantPr) { wantPr = next; resize(); }
        const step = adaptive.takeStep();
        if (step && autoPlanNow) {
          // Slow at the resolution floor (or calm for a long time): move the whole preset one level.
          const level = Math.max(0, Math.min(adaptive.topLevel, adaptive.level + step));
          if (level !== adaptive.level) {
            adaptive.level = level;
            const name = PRESET_ORDER[level];
            applyPreset(name);
            const max = Math.min(autoPlanNow.maxPr, maxPrFor(name, IS_TOUCH));
            adaptive.retarget(max, step < 0 ? Math.min(max, 1) : Math.min(max, 1.25));
            wantPr = adaptive.pr;
            resize();
          }
        }
      }
    },
  };
  return api;
}
