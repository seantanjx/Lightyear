// Image-based lighting: a PMREM of the Milky Way sky plus a bright disc for the nearest star,
// rebuilt when the star direction changes enough to matter. Metals reflect this.
import * as THREE from "three";
import { createSkyMaterial } from "./sky.js";

const REBUILD_COS = Math.cos(THREE.MathUtils.degToRad(5));
const MIN_INTERVAL_MS = 1200;

export function createEnvironment(R) {
  const scene = new THREE.Scene();
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), createSkyMaterial(9));
  dome.renderOrder = -1;
  const discMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false });
  const disc = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 8), discMat);
  scene.add(dome, disc);
  const pmrem = new THREE.PMREMGenerator(R.gl);
  let target = null;
  const lastDir = new THREE.Vector3(2, 0, 0);
  let lastStar = -1, lastRadiance = 0, lastBuild = -1e9;

  function build(light) {
    disc.position.copy(light.dir).multiplyScalar(0.8);
    discMat.color.copy(light.color).multiplyScalar(light.radiance * 3);
    const next = pmrem.fromScene(scene, 0, 0.1, 10);
    target?.dispose();
    target = next;
    R.scene.environment = next.texture;
    lastDir.copy(light.dir);
    lastStar = light.starIndex;
    lastRadiance = light.radiance;
  }

  return {
    // Rebuild when the nearest star changes, moves > 5 degrees, or its radiance changes by 25%.
    update(light, nowMs) {
      const stale = lastStar !== light.starIndex || lastDir.dot(light.dir) < REBUILD_COS
        || Math.abs(light.radiance / lastRadiance - 1) > 0.25;
      if (!target || (stale && nowMs - lastBuild > MIN_INTERVAL_MS)) {
        build(light);
        lastBuild = nowMs;
      }
    },
  };
}
