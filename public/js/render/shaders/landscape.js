// Terrain shading: MeshLambertMaterial patched with onBeforeCompile so it keeps three's light and
// shadow chunks (the ship's shadow lands on the ground) and the logarithmic depth buffer.
// Per-vertex inputs from the tile worker: aTerr = (albedo, baked sun shadow, slope), aNoise =
// tile-local position + (tile centre mod 1.024 km), which the fragment noise treats as periodic.
//
// Sub-vertex detail: four octaves of periodic value noise (32 / 8 / 2 / 0.5 m cells). Each fades out
// as its cells approach the pixel size, so it costs nothing from orbit and adds albedo grain and
// bump relief where the vertex spacing (6-14 m) runs out.

const PARS = /* glsl */ `
uniform float uFade;
uniform float uAmbient;
uniform float uBump;
varying vec3 vTerr;
varying vec3 vNoise;
float gH;
float hashP(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
// Value noise on a lattice that wraps every n cells, so tiles agree with each other.
float pnoise(vec3 p, float n, float seed) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec3 a = mod(i, n) + seed, b = mod(i + 1.0, n) + seed;
  float x00 = mix(hashP(vec3(a.x, a.y, a.z)), hashP(vec3(b.x, a.y, a.z)), f.x);
  float x10 = mix(hashP(vec3(a.x, b.y, a.z)), hashP(vec3(b.x, b.y, a.z)), f.x);
  float x01 = mix(hashP(vec3(a.x, a.y, b.z)), hashP(vec3(b.x, a.y, b.z)), f.x);
  float x11 = mix(hashP(vec3(a.x, b.y, b.z)), hashP(vec3(b.x, b.y, b.z)), f.x);
  return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
}`;

const ALBEDO = /* glsl */ `
vec3 pm = vNoise * 1000.0;                       // metres, periodic in 1024
float fp = max(length(fwidth(pm)), 1e-5);        // metres per pixel
float w32 = smoothstep(1.0, 4.0, 32.0 / fp);
float w8 = smoothstep(1.0, 4.0, 8.0 / fp);
float w2 = smoothstep(1.0, 4.0, 2.0 / fp);
float w05 = smoothstep(1.0, 4.0, 0.5 / fp);
float n32 = w32 > 0.0 ? pnoise(pm / 32.0, 32.0, 3.0) : 0.5;
float n8 = w8 > 0.0 ? pnoise(pm / 8.0, 128.0, 11.0) : 0.5;
float n2 = w2 > 0.0 ? pnoise(pm / 2.0, 512.0, 23.0) : 0.5;
float n05 = w05 > 0.0 ? pnoise(pm / 0.5, 2048.0, 37.0) : 0.5;
gH = ((n32 - 0.5) * 1.8 * w32 + (n8 - 0.5) * 0.7 * w8 + (n2 - 0.5) * 0.24 * w2 + (n05 - 0.5) * 0.08 * w05) * uBump;
float vary = (n32 - 0.5) * 0.22 * w32 + (n8 - 0.5) * 0.16 * w8 + (n2 - 0.5) * 0.14 * w2 + (n05 - 0.5) * 0.12 * w05;
vec3 hue = mix(vec3(1.05, 1.0, 0.93), vec3(0.94, 0.99, 1.06), n8);
float steep = 1.0 - 0.38 * smoothstep(0.02, 0.22, vTerr.z);
diffuseColor.rgb *= vTerr.x * steep * (1.0 + vary) * mix(vec3(1.0), hue, 0.7 * w8);
`;

const BUMP = /* glsl */ `
{
  vec3 Pm = -vViewPosition * 1000.0;
  vec3 dpdx = dFdx(Pm), dpdy = dFdy(Pm);
  vec3 r1 = cross(dpdy, normal), r2 = cross(normal, dpdx);
  float det = dot(dpdx, r1);
  if (abs(det) > 1e-14) {
    vec3 grad = sign(det) * (dFdx(gH) * r1 + dFdy(gH) * r2);
    normal = normalize(abs(det) * normal - grad);
  }
}
`;

export function patchLandscape(shader, uniforms) {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nattribute vec3 aTerr;\nattribute vec3 aNoise;\nattribute vec3 aMorph;\nattribute vec3 aMorphN;\nuniform vec2 uMorph;\nvarying vec3 vTerr;\nvarying vec3 vNoise;")
    // Geomorphing (CDLOD): towards the far end of this level's range, slide to the parent-level shape.
    .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
      float gMorph = smoothstep(uMorph.x, uMorph.y, length((modelViewMatrix * vec4(position, 1.0)).xyz));
      objectNormal = normalize(mix(objectNormal, aMorphN, gMorph));`)
    .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed += aMorph * gMorph;\nvTerr = aTerr;\nvNoise = aNoise;");
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", "#include <common>\n" + PARS)
    // Dithered cross-fade against the planet sphere underneath.
    .replace("#include <logdepthbuf_fragment>", `
      if (uFade < 0.999) {
        float ig = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (ig > uFade) discard;
      }
      #include <logdepthbuf_fragment>`)
    .replace("#include <color_fragment>", ALBEDO)
    .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\n" + BUMP)
    // Baked terrain shadow on the sun's light only; a little starlight fill everywhere.
    .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
      reflectedLight.directDiffuse *= vTerr.y;
      reflectedLight.indirectDiffuse += diffuseColor.rgb * uAmbient;`);
}
