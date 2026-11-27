// First-person interior: canopy frame, dashboard with emissive screens. Metres, ship frame
// (nose toward -Z); the eye sits at camera.js EYE_M.
import * as THREE from "three";
import { canvasTexture } from "./util.js";

function screenTexture(kind) {
  return canvasTexture(256, 160, (c, w, h) => {
    c.fillStyle = "#04121a"; c.fillRect(0, 0, w, h);
    c.strokeStyle = "#2fd4ff"; c.fillStyle = "#2fd4ff"; c.lineWidth = 2; c.font = "12px monospace";
    if (kind === 0) { // attitude + trajectory
      c.beginPath(); c.arc(w / 2, h / 2, 56, 0, 7); c.stroke();
      c.beginPath(); c.moveTo(w / 2 - 70, h / 2); c.lineTo(w / 2 + 70, h / 2); c.moveTo(w / 2, h / 2 - 70); c.lineTo(w / 2, h / 2 + 70); c.stroke();
      c.beginPath(); c.arc(w / 2, h / 2, 22, 0, 7); c.stroke();
      c.fillText("ATT  +0.0  +0.0", 10, 16); c.fillText("VEL", 10, h - 8);
    } else if (kind === 1) { // trace graphs
      for (let k = 0; k < 3; k++) {
        c.beginPath();
        for (let x = 0; x < w; x += 4) c.lineTo(x, 30 + k * 46 + Math.sin(x * (0.05 + k * 0.03) + k) * 12 + Math.sin(x * 0.17) * 4);
        c.stroke();
      }
      c.fillText("PROP  TEMP  RAD", 10, 14);
    } else { // bars
      for (let k = 0; k < 7; k++) { c.fillRect(14 + k * 34, h - 20 - (20 + ((k * 37) % 70)), 22, 20 + ((k * 37) % 70)); }
      c.fillText("POWER BUS", 10, 14);
    }
    c.globalAlpha = 0.12; c.fillStyle = "#fff";
    for (let y = 0; y < h; y += 3) c.fillRect(0, y, w, 1); // scanlines
  });
}

export function createCockpit() {
  const g = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x15171b, roughness: 0.55, metalness: 0.5 });
  const frame = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.4, metalness: 0.85 });
  const trim = new THREE.MeshStandardMaterial({ color: 0x8a8d93, roughness: 0.35, metalness: 0.9 });

  // Dashboard: sloped shelf with three screens and a key strip.
  const dash = new THREE.Mesh(new THREE.BoxGeometry(4.6, 1.1, 1.3), dark);
  dash.position.set(0, -1.4, -25.7);
  dash.rotation.x = 0.12;
  g.add(dash);
  const lip = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.1, 0.16), trim);
  lip.position.set(0, -0.86, -25.0);
  g.add(lip);
  [[-1.4, 0, 0.85], [0, 1, 1.25], [1.4, 2, 0.85]].forEach(([x, k, w]) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 0.62), new THREE.MeshBasicMaterial({ map: screenTexture(k), color: new THREE.Color(1.6, 1.6, 1.6) }));
    m.position.set(x, -0.74, -25.52);
    m.rotation.set(-0.95, -x * 0.12, 0);
    g.add(m);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(w + 0.1, w * 0.62 + 0.1, 0.05), frame);
    bezel.position.copy(m.position);
    bezel.rotation.copy(m.rotation);
    bezel.translateZ(-0.04);
    g.add(bezel);
  });
  const strip = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 0.08), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 1.2, 0.5) }));
  strip.position.set(0, -0.82, -25.08);
  strip.rotation.x = -0.4;
  g.add(strip);

  // Canopy frame: A-pillars, header, overhead ribs.
  const rib = (x0, y0, z0, x1, y1, z1, r = 0.07) => {
    const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, a.distanceTo(b), 8), frame);
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    g.add(m);
  };
  for (const s of [-1, 1]) {
    rib(s * 2.35, -0.95, -25.6, s * 2.1, 1.0, -26.9, 0.07);    // A-pillars
    rib(s * 2.1, 1.0, -26.9, s * 0.5, 1.95, -28.2, 0.07);
    rib(s * 2.35, -0.95, -25.6, s * 2.5, -0.5, -22.6, 0.08);  // side sill
    rib(s * 2.5, -0.5, -22.6, s * 2.25, 1.6, -23.2, 0.07);    // B-pillars
    rib(s * 1.0, -0.8, -26.2, s * 0.9, 1.3, -27.6, 0.05);     // central mullions
  }
  rib(-0.5, 1.95, -28.2, 0.5, 1.95, -28.2, 0.1);
  rib(-2.1, 1.0, -26.9, 2.1, 1.0, -26.9, 0.06);               // header
  for (let i = 0; i < 6; i++) {                               // overhead ribs
    const z = -23.2 - i * 0.9;
    rib(-2.2, 1.7 + i * 0.05, z, 0, 2.3 + i * 0.05, z, 0.05);
    rib(2.2, 1.7 + i * 0.05, z, 0, 2.3 + i * 0.05, z, 0.05);
  }
  // Headrest behind the eye.
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.1, 0.25), dark);
  seat.position.set(0, 0.2, -21.4);
  g.add(seat);
  return g;
}
