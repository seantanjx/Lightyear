// The player's ship: a ~60 m long-range explorer, built procedurally in metres (nose toward -Z)
// and scaled to km. Exterior hull, engine plumes with a nozzle light, RCS quads, nav lights,
// and the cockpit interior for first person.
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { GEAR_HEIGHT } from "../sim.js";
import { createCockpit } from "./cockpit.js";
import { CREW_PROFILE, LASER_EMITTERS_M, hullRadius } from "./hullprofile.js";
import { PLUME_FRAG, PLUME_VERT } from "./shaders/plume.js";
import { canvasTexture, makeNoise3, normalFromHeight, rng } from "./util.js";

const M = 0.001;
const Y_AXIS = new THREE.Vector3(0, 1, 0);

// --- procedural textures ------------------------------------------------------------

function panelTextures() {
  const S = 512, rand = rng(77);
  const draw = (fill, lineCol, lineW, rivetCol, tone) => (c) => {
    c.fillStyle = fill; c.fillRect(0, 0, S, S);
    const cols = 8, rows = 8, pw = S / cols, ph = S / rows;
    for (let gy = 0; gy < rows; gy++) for (let gx = 0; gx < cols; gx++) {
      if (tone) { const t = (rand() - 0.5) * tone; c.fillStyle = `rgba(${t > 0 ? 255 : 0},${t > 0 ? 255 : 0},${t > 0 ? 255 : 0},${Math.abs(t)})`; c.fillRect(gx * pw, gy * ph, pw, ph); }
    }
    c.strokeStyle = lineCol; c.lineWidth = lineW;
    for (let i = 0; i <= cols; i++) { c.beginPath(); c.moveTo(i * pw, 0); c.lineTo(i * pw, S); c.stroke(); }
    for (let j = 0; j <= rows; j++) { c.beginPath(); c.moveTo(0, j * ph); c.lineTo(S, j * ph); c.stroke(); }
    c.fillStyle = rivetCol;
    for (let gy = 0; gy < rows; gy++) for (let gx = 0; gx < cols; gx++) for (const [ox, oy] of [[6, 6], [pw - 6, 6], [6, ph - 6], [pw - 6, ph - 6]]) {
      c.beginPath(); c.arc(gx * pw + ox, gy * ph + oy, 1.6, 0, 7); c.fill();
    }
  };
  const map = canvasTexture(S, S, (c) => {
    draw("#e9e8e3", "#8f8e89", 2, "#9d9c97", 0.07)(c);
    for (let i = 0; i < 60; i++) { c.fillStyle = `rgba(60,55,50,${0.03 + rand() * 0.05})`; c.fillRect(rand() * S, rand() * S, 2 + rand() * 3, 20 + rand() * 80); }
  }, { repeat: [3, 5] });
  const heightCanvas = document.createElement("canvas");
  heightCanvas.width = heightCanvas.height = S;
  const hc = heightCanvas.getContext("2d");
  draw("#b4b4b4", "#505050", 4, "#d8d8d8", 0)(hc);
  const img = hc.getImageData(0, 0, S, S).data;
  const h = new Float32Array(S * S);
  for (let i = 0; i < S * S; i++) h[i] = img[i * 4] / 255;
  const normalMap = normalFromHeight(h, S, S, 3);
  normalMap.repeat.set(3, 5);
  const roughnessMap = canvasTexture(S, S, draw("#007a00", "#00d200", 3, "#00a000", 0.0), { srgb: false, repeat: [3, 5] });
  return { map, normalMap, roughnessMap };
}

function foilNormal() {
  const S = 256, n = makeNoise3(9);
  const h = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const a = 1 - Math.abs(2 * n(x / 22, y / 22, 0.5) - 1);       // creases
    const b = 1 - Math.abs(2 * n(x / 9, y / 9, 3.5) - 1);
    h[y * S + x] = a * 0.7 + b * 0.3;
  }
  const t = normalFromHeight(h, S, S, 5);
  t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
  t.repeat.set(2, 2);
  return t;
}

function radiatorTexture() {
  return canvasTexture(256, 256, (c, w, h) => {
    c.fillStyle = "#d8dade"; c.fillRect(0, 0, w, h);
    c.strokeStyle = "#8c9096"; c.lineWidth = 1;
    for (let y = 0; y < h; y += 8) { c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
    c.lineWidth = 4; c.strokeStyle = "#5d6168";
    for (let x = 0; x <= w; x += w / 3) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
  }, { repeat: [1, 1] });
}

function glowTexture() {
  return canvasTexture(64, 64, (c) => {
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.25, "rgba(255,255,255,0.5)"); g.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  });
}

// --- geometry helpers -----------------------------------------------------------------

// Lathe around the Z axis from a [radius, z] profile.
function lathe(profile, seg = 40) {
  const g = new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), seg);
  g.rotateX(Math.PI / 2); // lathe y -> ship z
  return g;
}

function strut(a, b, r, seg = 6) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
  const g = new THREE.CylinderGeometry(r, r, A.distanceTo(B), seg, 1);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y_AXIS, B.clone().sub(A).normalize()));
  g.translate(...A.add(B).multiplyScalar(0.5).toArray());
  return g;
}

const capsule = (r, len) => {
  const pts = [];
  const cyl = len - 2 * r;
  for (let i = 0; i <= 8; i++) { const a = (i / 8) * Math.PI / 2; pts.push([Math.sin(a) * r, -cyl / 2 - Math.cos(a) * r]); }
  for (let i = 0; i <= 8; i++) { const a = (i / 8) * Math.PI / 2; pts.push([Math.cos(a) * r, cyl / 2 + Math.sin(a) * r]); }
  return lathe(pts.sort((p, q) => p[1] - q[1]), 32);
};

const RCS_ANGLES = [0, 90, 180, 270].map((d) => THREE.MathUtils.degToRad(d));

export function createShip(R) {
  const root = new THREE.Group();
  root.scale.setScalar(M);
  const exterior = new THREE.Group();
  root.add(exterior);

  const tex = panelTextures();
  const hull = new THREE.MeshPhysicalMaterial({
    color: 0xe2dfd8, map: tex.map, normalMap: tex.normalMap, normalScale: new THREE.Vector2(0.7, 0.7), roughnessMap: tex.roughnessMap,
    roughness: 1, metalness: 0.05, clearcoat: 0.25, clearcoatRoughness: 0.4, emissive: 0xff5522, emissiveIntensity: 0,
  });
  const foil = new THREE.MeshPhysicalMaterial({ color: 0xc99636, metalness: 1, roughness: 0.42, envMapIntensity: 0.7, normalMap: foilNormal(), normalScale: new THREE.Vector2(0.9, 0.9) });
  const titanium = new THREE.MeshStandardMaterial({ color: 0x8d9095, metalness: 1, roughness: 0.4, side: THREE.DoubleSide });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x2c2f35, metalness: 0.85, roughness: 0.5 });
  const radMat = new THREE.MeshStandardMaterial({ map: radiatorTexture(), color: 0x9a9ea6, metalness: 0.3, roughness: 0.5 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x04070b, metalness: 0.2, roughness: 0.04, emissive: new THREE.Color(0.1, 0.35, 0.6), emissiveIntensity: 0.35, clearcoat: 1 });
  const add = (geo, mat) => { const m = new THREE.Mesh(geo, mat); exterior.add(m); return m; };

  // Fuselage: crew module + nose.
  add(lathe(CREW_PROFILE, 56), hull);
  // Spine.
  add(lathe([[0.95, -12.2], [1.0, -11], [1.0, 22.5], [0.8, 23]], 24), hull);
  // Cockpit windows: a glass band hugging the nose cone, a hair outside the hull.
  const visor = [];
  for (let z = -29; z <= -23.2; z += 0.7) visor.push([hullRadius(z) + 0.05, z]);
  const band = new THREE.LatheGeometry(visor.map(([r, z]) => new THREE.Vector2(r, z)), 16, Math.PI - 0.62, 1.24).rotateX(Math.PI / 2);
  add(band, glass);
  // Crew module collar and docking ring.
  add(new THREE.TorusGeometry(3.25, 0.12, 8, 48).translate(0, 0, -17), darkMetal);
  add(new THREE.TorusGeometry(3.15, 0.12, 8, 48).translate(0, 0, -13.2), darkMetal);

  // Truss + tanks.
  const T = 3.4, frames = [-9, -3, 3, 9];
  const corners = [[T, T], [-T, T], [-T, -T], [T, -T]];
  const parts = [];
  for (const z of frames) {
    corners.forEach(([x, y], i) => {
      const [x2, y2] = corners[(i + 1) % 4];
      parts.push(strut([x, y, z], [x2, y2, z], 0.1), strut([0, 0, z], [x, y, z], 0.1));
    });
  }
  for (let f = 0; f < frames.length - 1; f++) corners.forEach(([x, y], i) => {
    const [x2, y2] = corners[(i + 1) % 4];
    parts.push(strut([x, y, frames[f]], [x2, y2, frames[f + 1]], 0.07, 5));
  });
  for (const [x, y] of corners) {
    for (const z of [-8, 0, 8]) parts.push(new THREE.TorusGeometry(2.14, 0.08, 6, 28).translate(x, y, z));
    parts.push(strut([x, y, -11], [0, 0, -11.5], 0.1)); // tank cradle to crew module
  }
  add(mergeGeometries(parts), darkMetal);
  for (const [x, y] of corners) add(capsule(2.1, 19).translate(x, y, 0), foil);

  // Radiators: two hinged-looking panels on booms, plus nav lights at their tips.
  const rads = [];
  for (const s of [-1, 1]) {
    rads.push(strut([0, 0, 16], [s * 17, 0, 16], 0.14));
    for (let k = 0; k < 3; k++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.12, 8.2), radMat);
      b.position.set(s * (4.2 + k * 4.7), 0, 16);
      exterior.add(b);
    }
  }
  add(mergeGeometries(rads), darkMetal);

  // Engine block, three bells with glowing throats.
  add(lathe([[0.9, 21.8], [4.2, 22.0], [4.6, 22.6], [4.6, 25.0], [3.8, 25.4], [0, 25.4]], 40), darkMetal);
  const bellPts = [], innerPts = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14, r = 0.45 + 1.15 * Math.sqrt(t), z = 25.3 + 5.3 * t;
    bellPts.push([r, z]); innerPts.push([r - 0.07, z]);
  }
  const bellGeo = lathe(bellPts, 28), innerGeo = lathe(innerPts, 28);
  const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.4, 0.1), side: THREE.BackSide });
  const NOZ = [[0, 2.4], [-2.08, -1.2], [2.08, -1.2]];
  const nozzleExit = 30.6;
  for (const [x, y] of NOZ) {
    const b = add(bellGeo, titanium); b.position.set(x, y, 0);
    const i = add(innerGeo, glowMat); i.position.set(x, y, 0);
  }

  // Mining-laser emitters: a dark collar and a glowing lens either side of the nose. The lens colour follows
  // laser heat (setLaserHeat): dull when cold, red-orange when hot.
  const lensMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.05, 0.07, 0.09), side: THREE.DoubleSide });
  const collarGeo = new THREE.CylinderGeometry(0.2, 0.3, 0.85, 14, 1, true).rotateX(Math.PI / 2);
  const lensGeo = new THREE.CircleGeometry(0.2, 14).rotateY(Math.PI).translate(0, 0, -0.43);
  for (const [x, y, z] of LASER_EMITTERS_M) {
    const c = add(collarGeo, darkMetal); c.position.set(x, y, z + 0.12);
    const l = add(lensGeo, lensMat); l.position.set(x, y, z + 0.12);
  }

  // RCS quads (merged): housing + four nozzles each.
  const rcsParts = [], rcs = [];
  for (const [zq, rq] of [[-13.6, 3.3], [24.0, 4.75]]) {
    RCS_ANGLES.forEach((a) => {
      const radial = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
      const tang = new THREE.Vector3(-Math.sin(a), Math.cos(a), 0); // roll exhaust direction: right quad +Y, top -X, left -Y, bottom +X
      const p = radial.clone().multiplyScalar(rq);
      const box = new THREE.BoxGeometry(0.5, 0.5, 0.9);
      box.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), radial));
      box.translate(p.x, p.y, zq);
      rcsParts.push(box);
      rcs.push({ pos: [p.x + radial.x * 0.3, p.y + radial.y * 0.3, zq], radial: radial.toArray(), tang: tang.toArray(), fore: zq < 0, angle: a });
    });
  }
  add(mergeGeometries(rcsParts), darkMetal);

  // High-gain antenna on a boom above the crew module.
  add(strut([0, 1.2, -12.8], [0, 6.4, -15.2], 0.12), darkMetal);
  const dish = add(new THREE.SphereGeometry(2.6, 32, 12, 0, Math.PI * 2, 0, 0.55).scale(1, 0.4, 1), hull);
  dish.material = new THREE.MeshStandardMaterial({ color: 0xe8e8e8, metalness: 0.5, roughness: 0.3, side: THREE.DoubleSide });
  dish.position.set(0, 6.7, -15.6);
  dish.rotation.x = -0.9;
  add(strut([0, 6.7, -15.6], [0, 8.4, -14.4], 0.07), darkMetal);

  // Nav lights.
  const glowTex = glowTexture();
  const lights = [];
  const navLight = (pos, color, strobe) => {
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(...color).multiplyScalar(5) }));
    core.position.set(...pos);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(...color), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    glow.scale.setScalar(3.2);
    glow.position.set(...pos);
    exterior.add(core, glow);
    lights.push({ core, glow, strobe, color: new THREE.Color(...color) });
  };
  navLight([-16.2, 0.2, 16], [1, 0.05, 0.03], false); // port, red
  navLight([16.2, 0.2, 16], [0.05, 1, 0.2], false);   // starboard, green
  navLight([0, 4.9, 23.8], [1, 1, 1], true);          // strobe
  navLight([0, -4.9, 23.8], [1, 1, 1], true);

  // Engine plumes + nozzle light.
  const plumeMat = new THREE.ShaderMaterial({
    uniforms: { uLen: { value: 10 }, uPower: { value: 0 }, uBoost: { value: 0 }, uTime: { value: 0 }, uSeed: { value: 0 } },
    vertexShader: PLUME_VERT, fragmentShader: PLUME_FRAG,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.FrontSide,
  });
  const plumeGeo = new THREE.CylinderGeometry(2.6, 2.6, 1, 20, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const plumes = NOZ.map(([x, y], i) => {
    const m = new THREE.Mesh(plumeGeo, plumeMat.clone());
    m.material.uniforms.uSeed.value = i * 2.1;
    m.position.set(x, y, nozzleExit);
    m.frustumCulled = false;
    m.renderOrder = 5;
    exterior.add(m);
    return m;
  });
  const nozzleLight = new THREE.PointLight(0xff8a40, 0, 0.06, 0);
  nozzleLight.position.set(0, 0, 34);
  root.add(nozzleLight);


  // --- landing gear and belly VTOL thrusters (hover mode) -------------------------------------
  // Four legs hinge off the lower tanks and swing out while hovering near the ground. Fully out, the
  // pad bottoms are exactly GEAR_M below the ship centre (sim.js GEAR_HEIGHT), along the ship's down axis.
  const GEAR_M = GEAR_HEIGHT * 1000;
  const PAD_T = 0.3;
  const LEG_DROP = GEAR_M - PAD_T - 4.9; // hinge height is y = -4.9
  const ALPHA_OUT = THREE.MathUtils.degToRad(30), ALPHA_IN = THREE.MathUtils.degToRad(165);
  const LEG_LEN = LEG_DROP / Math.cos(ALPHA_OUT);
  const gear = new THREE.Group();
  gear.visible = false;
  exterior.add(gear);
  const unitCyl = new THREE.CylinderGeometry(1, 1, 1, 10, 1).translate(0, 0.5, 0);
  const padGeo = new THREE.CylinderGeometry(0.95, 1.5, PAD_T, 20);
  const ballGeo = new THREE.SphereGeometry(0.46, 12, 8);
  const _A = new THREE.Vector3(), _B = new THREE.Vector3(), _D = new THREE.Vector3();
  const strutMesh = (mat) => { const m = new THREE.Mesh(unitCyl, mat); gear.add(m); return m; };
  const placeStrut = (m, a, b, r) => {
    _D.subVectors(b, a);
    const l = Math.max(_D.length(), 1e-4);
    m.position.copy(a);
    m.quaternion.setFromUnitVectors(Y_AXIS, _D.multiplyScalar(1 / l));
    m.scale.set(r, l, r);
  };
  const legs = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = {
      sx, hinge: new THREE.Vector3(sx * 4.9, -4.9, sz * 7.5), top: new THREE.Vector3(sx * 5.35, -2.7, sz * 7.5),
      sleeve: strutMesh(titanium), piston: strutMesh(darkMetal), brace: strutMesh(darkMetal), foot: new THREE.Vector3(),
      ball: new THREE.Mesh(ballGeo, darkMetal), pad: new THREE.Mesh(padGeo, darkMetal),
    };
    leg.ball.position.copy(leg.hinge);
    gear.add(leg.ball, leg.pad);
    legs.push(leg);
  }
  let gearAmount = 0; // 0 stowed .. 1 down
  function poseLegs(d) {
    const e = d * d * (3 - 2 * d);
    const s = THREE.MathUtils.smoothstep(d, 0, 0.15);
    const alpha = THREE.MathUtils.lerp(ALPHA_IN, ALPHA_OUT, e);
    const len = LEG_LEN * (0.45 + 0.55 * e);
    for (const l of legs) {
      _A.set(l.sx * Math.sin(alpha), -Math.cos(alpha), 0).multiplyScalar(len * s);
      l.foot.copy(l.hinge).add(_A);
      placeStrut(l.sleeve, l.hinge, _B.copy(l.hinge).lerp(l.foot, 0.55), 0.36 * s);
      placeStrut(l.piston, _B.copy(l.hinge).lerp(l.foot, 0.4), l.foot, 0.23 * s);
      placeStrut(l.brace, l.top, _A.copy(l.hinge).lerp(l.foot, 0.62), 0.14 * s);
      l.pad.position.set(l.foot.x, l.foot.y - PAD_T / 2, l.foot.z);
      l.pad.scale.setScalar(Math.max(s, 1e-3));
      l.ball.scale.setScalar(Math.max(s, 1e-3));
    }
    gear.visible = d > 0.002;
  }
  poseLegs(0);

  // Belly VTOL pods: two under the crew module, two on the spine, nozzles down (-Y).
  const PODS = [[-1.7, -2.9, -15.5], [1.7, -2.9, -15.5], [-1.2, -1.0, 12.5], [1.2, -1.0, 12.5]];
  const podParts = [];
  for (const [x, y, z] of PODS) {
    podParts.push(new THREE.CylinderGeometry(0.6, 0.6, 0.7, 14).translate(x, y - 0.35, z));
    podParts.push(new THREE.CylinderGeometry(0.36, 0.56, 0.5, 14, 1, true).translate(x, y - 0.95, z));
  }
  add(mergeGeometries(podParts), darkMetal);
  const vtolMat = new THREE.ShaderMaterial({
    uniforms: { uLen: { value: 6 }, uPower: { value: 0 }, uBoost: { value: 0 }, uTime: { value: 0 }, uSeed: { value: 0 } },
    vertexShader: PLUME_VERT, fragmentShader: PLUME_FRAG,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.FrontSide,
  });
  const vtol = PODS.map(([x, y, z], i) => {
    const m = new THREE.Mesh(plumeGeo, vtolMat.clone());
    m.material.uniforms.uSeed.value = 1.3 + i * 1.7;
    m.rotation.x = Math.PI / 2; // +Z (exhaust) -> -Y
    m.position.set(x, y - 1.2, z);
    m.frustumCulled = false;
    m.renderOrder = 5;
    m.visible = false;
    exterior.add(m);
    return m;
  });
  const vtolLight = new THREE.PointLight(0xffa860, 0, 0.07, 0);
  vtolLight.position.set(0, -9, 0);
  root.add(vtolLight);
  let gearTarget = 0, vtolPower = 0, vtolTarget = 0;

  // Cockpit interior (first person only).
  const cockpit = createCockpit();
  const dome = new THREE.PointLight(0xbfe4ff, 0, 0.012, 0);
  dome.position.set(0, 1.6, -23.5);
  root.add(cockpit, dome);
  cockpit.visible = false;

  const casters = [];
  exterior.traverse((o) => { if (o.isMesh && o.material.isMeshStandardMaterial) casters.push(o); });
  let power = 0, boost = 0, flash = 0;

  return {
    root,
    rcs,
    // Ship-local (metres) -> ship-relative world (km), for effects spawned on the hull.
    hullToWorld(v, out) { return out.set(v[0], v[1], v[2]).multiplyScalar(M).applyQuaternion(root.quaternion); },
    flash() { flash = 1; },
    // Hover-mode state from the renderer: legs out/in, belly thrust 0..1 (smoothed here).
    setHover(gearDown, thrust) { gearTarget = gearDown ? 1 : 0; vtolTarget = thrust; },
    // Lowest point of the extended gear in ship metres (negative y is down): -GEAR_HEIGHT * 1000 when fully out.
    gearBottomM() { return Math.min(...legs.map((l) => l.pad.position.y - PAD_T / 2)); },
    get gearAmount() { return gearAmount; },
    // Casting a shadow onto the ground (enabled by the renderer in low hover only).
    setShadowCasting(on) { for (const m of casters) m.castShadow = on; },
    setLaserHeat(heat, firing) {
      const h = Math.min(1, Math.max(0, heat));
      const k = h * h;
      lensMat.color.setRGB(0.05 + 3.2 * k + (firing ? 0.5 : 0), 0.07 + 0.7 * k * k + (firing ? 1.2 : 0), 0.09 + 0.05 * k + (firing ? 1.6 : 0));
    },
    update(frame, eased) {
      const dt = Math.min(frame.dt || 1 / 60, 0.1);
      root.quaternion.copy(R.rig.shipQ);
      root.position.set(-R.rig.camOff.x, -R.rig.camOff.y, -R.rig.camOff.z);
      exterior.visible = eased < 0.93;
      cockpit.visible = eased > 0.6;
      dome.intensity = cockpit.visible ? 0.6 : 0;

      // Engine state: idle glow, thrust, boost (smoothed so it ramps rather than snaps).
      const inp = frame.input ?? {};
      const thrusting = inp.thrust && !inp.brake && !inp.stop;
      const tgtP = thrusting ? (inp.boost ? 1.0 : 0.62) : 0.06;
      const tgtB = thrusting && inp.boost ? 1 : 0;
      power += (tgtP - power) * (1 - Math.exp(-dt / (tgtP > power ? 0.12 : 0.25)));
      boost += (tgtB - boost) * (1 - Math.exp(-dt / 0.2));
      const len = 3 + 17 * power * (1 + 1.1 * boost);
      for (const p of plumes) {
        const u = p.material.uniforms;
        u.uLen.value = len; u.uPower.value = 0.25 + 1.15 * power; u.uBoost.value = boost; u.uTime.value = frame.time;
        p.scale.set(1, 1, len);
      }
      glowMat.color.setRGB(0.12 + power * 1.6, 0.02 + power * 0.55 + boost * 0.9, 0.005 + boost * 1.1);
      nozzleLight.intensity = (0.4 + 7 * power) * (1 + boost * 0.8) * (exterior.visible ? 1 : 0);
      nozzleLight.color.setRGB(1, 0.55 + boost * 0.35, 0.25 + boost * 0.7);

      // Nav lights: steady red/green, white strobe flashes briefly every 1.5 s.
      const strobeOn = (frame.time % 1.5) < 0.09;
      for (const l of lights) {
        const k = l.strobe ? (strobeOn ? 1 : 0.02) : 1;
        l.core.material.color.copy(l.color).multiplyScalar(5 * k);
        l.glow.material.opacity = k;
        l.glow.scale.setScalar(l.strobe ? 4.5 : 3.2);
      }

      // Landing gear swings over 1.5 s.
      const dg = gearTarget - gearAmount;
      if (dg !== 0) {
        gearAmount += Math.sign(dg) * Math.min(Math.abs(dg), dt / 1.5);
        poseLegs(gearAmount);
      }
      // Belly thrusters: glow and plume follow the estimated hover thrust.
      vtolPower += (vtolTarget - vtolPower) * (1 - Math.exp(-dt / 0.12));
      const vp = vtolPower < 0.01 ? 0 : vtolPower;
      const vlen = 1.5 + 7.5 * vp;
      for (const p of vtol) {
        p.visible = vp > 0 && exterior.visible;
        const u = p.material.uniforms;
        u.uLen.value = vlen; u.uPower.value = 0.25 + 1.0 * vp; u.uTime.value = frame.time;
        p.scale.set(0.3, 0.3, vlen);
      }
      vtolLight.intensity = vp * 5 * (exterior.visible ? 1 : 0);

      flash = Math.max(0, flash - dt / 0.35);
      hull.emissiveIntensity = flash * flash * 1.6;
    },
  };
}
