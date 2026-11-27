// Camera rig: chase camera with rotation lag, cockpit camera, blend between them, free-look,
// speed-dependent FOV, boost shake and impact shake. The camera always sits at the scene
// origin; `camOff` (km, ship-relative world frame) is where it really is, and every object
// is placed relative to it (floating origin).
import * as THREE from "three";
import { clamp } from "./util.js";

const M = 0.001; // ship model is in metres; scene is km
export const EYE_M = new THREE.Vector3(0, 0.55, -22.4); // cockpit eye point in the ship frame
const CHASE_M = new THREE.Vector3(0, 18, 75);
const CHASE_TILT = THREE.MathUtils.degToRad(-2.5);
const BLEND_S = 0.6;
const THIRD_FOV = 65;
const FIRST_FOV = 75;

const _q = new THREE.Quaternion(), _look = new THREE.Quaternion(), _tilt = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, "YXZ");
const _v = new THREE.Vector3(), _third = new THREE.Vector3(), _first = new THREE.Vector3();
const _qT = new THREE.Quaternion(), _qF = new THREE.Quaternion();
const AXIS_X = new THREE.Vector3(1, 0, 0);

export function createCameraRig(camera) {
  const shipQ = new THREE.Quaternion();
  const chaseQ = new THREE.Quaternion();
  const headQ = new THREE.Quaternion();
  const camOff = new THREE.Vector3();
  let blend = 0; // 0 third, 1 first
  let fov = THIRD_FOV;
  let started = false;
  let shake = 0; // impact shake amplitude (m), decays
  let phase = 0;

  return {
    camOff,
    shipQ,
    // Eased blend factor 0 (third) .. 1 (first).
    get eased() { return blend * blend * (3 - 2 * blend); },

    impact(speedBefore) {
      shake = Math.max(shake, clamp(speedBefore / 60, 0.15, 1) * 2.2);
    },

    // Small shake from something nearby (rock destruction); amount 0..1.
    bump(amount) {
      shake = Math.max(shake, clamp(amount, 0, 1) * 1.1);
    },

    update(state, frame, aspect) {
      const dt = Math.min(frame.dt || 1 / 60, 0.1);
      const ship = state.ship;
      shipQ.set(ship.quat[0], ship.quat[1], ship.quat[2], ship.quat[3]);
      const target = frame.camera === "first" ? 1 : 0;
      if (!started) { chaseQ.copy(shipQ); headQ.copy(shipQ); blend = target; fov = target ? FIRST_FOV : THIRD_FOV; started = true; }
      chaseQ.slerp(shipQ, 1 - Math.exp(-dt / 0.15));
      headQ.slerp(shipQ, 1 - Math.exp(-dt / 0.07));

      blend = clamp(blend + Math.sign(target - blend) * Math.min(Math.abs(target - blend), dt / BLEND_S), 0, 1);
      const e = this.eased;

      // Free look: yaw > 0 looks right, pitch > 0 looks up. For the chase camera that orbits the ship.
      const look = frame.look ?? { yaw: 0, pitch: 0 };
      _look.setFromEuler(_e.set(look.pitch, -look.yaw, 0));

      // Third person
      _q.copy(chaseQ).multiply(_look);
      _third.copy(CHASE_M).multiplyScalar(M).applyQuaternion(_q);
      _qT.copy(_q).multiply(_tilt.setFromAxisAngle(AXIS_X, CHASE_TILT));
      // First person: eye fixed in the ship, head lags the hull a little.
      _first.copy(EYE_M).multiplyScalar(M).applyQuaternion(shipQ);
      _qF.copy(headQ).multiply(_look);

      camOff.copy(_third).lerp(_first, e);
      camera.quaternion.copy(_qT).slerp(_qF, e);

      // Shake: boost rumble plus decaying impact shake (smooth sines, not white noise).
      phase += dt;
      const boost = frame.input?.boost && frame.input?.thrust && ship.speed > 1 ? 1 : 0;
      shake *= Math.exp(-dt / 0.35);
      const amp = (boost * 0.25 + shake) * M;
      if (amp > 1e-9) {
        camOff.add(_v.set(Math.sin(phase * 47), Math.sin(phase * 53 + 1), Math.sin(phase * 61 + 2)).multiplyScalar(amp));
      }

      // FOV widens with log speed and boost.
      const s = clamp(Math.log10(ship.speed + 1) / 10.5, 0, 1);
      const thirdFov = THIRD_FOV + 12 * s + (boost ? 3 : 0);
      const tgt = THREE.MathUtils.lerp(thirdFov, FIRST_FOV + 8 * s, e);
      fov += (tgt - fov) * (1 - Math.exp(-dt / 0.25));
      if (Math.abs(camera.fov - fov) > 1e-3 || camera.aspect !== aspect) {
        camera.fov = fov;
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
    },
  };
}
