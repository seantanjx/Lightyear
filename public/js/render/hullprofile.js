// Crew module profile [radius, z] in metres, nose first; shared by the exterior and the cockpit shell.
export const CREW_PROFILE = [[0, -31], [0.7, -30.7], [1.5, -29.6], [2.2, -27.4], [2.8, -24.5], [3.15, -21], [3.2, -16], [3.1, -13], [2.4, -12.4], [1.2, -12.1]];

// Hull radius at z (linear between profile points).
export function hullRadius(z) {
  for (let i = 1; i < CREW_PROFILE.length; i++) {
    const [r0, z0] = CREW_PROFILE[i - 1], [r1, z1] = CREW_PROFILE[i];
    if (z <= z1) return r0 + ((z - z0) / (z1 - z0)) * (r1 - r0);
  }
  return CREW_PROFILE.at(-1)[0];
}

// Mining-laser emitters, either side of the nose (metres, ship frame, beams leave towards -Z). Placed on the
// cone at z = -28 (hull radius ~2.0 m there) so they show from the chase camera and sit low and to the side of
// the first-person canopy view.
export const LASER_EMITTERS_M = [[-1.9, -0.55, -28.0], [1.9, -0.55, -28.0]];
