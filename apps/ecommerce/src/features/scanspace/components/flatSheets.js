import * as THREE from 'three';

/**
 * The room's ceiling and walls as clean flat pictures (cloud/holefill/flat_surfaces.py). The scan shows them as many
 * small bits of photos, torn and swollen here and there: what of it (and of the cloud's hole patches) is the surface
 * itself is not drawn, and the flat picture lies there. What stands off a wall stays as it was scanned.
 */

/** The most surfaces a room has: its ceiling and the walls that can be painted. */
const SHEETS = 17;
/** What lies farther (m) behind a surface is hidden by its picture; and a surface ends this far (m) past its corners. */
const BEHIND = 0.03;
const PAST = 0.03;
/** A cloud patch is the surface itself up to this far (m) before it. */
const PATCH_REACH = 0.3;
/** What lies as low (m) as this and looks up is the floor. */
const FLOOR = 0.05;
/** As far off (m) a surface is that the room has no flat picture of. */
const NOWHERE = 1000;

/** The uniforms every material of the scan and the patches shares: set once (setFlatSheets), seen by all. */
export function createSheetUniforms() {
  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat);
  blank.needsUpdate = true;
  const each = () => ({ value: Array.from({ length: SHEETS }, () => new THREE.Vector4()) });
  return {
    uSheets: { value: 0 },
    uSheetOff: each(),
    uSheetAlong: each(),
    uSheetUp: each(),
    uSheetBox: each(),
    uSheetScale: { value: new THREE.Vector2() },
    uSheetTold: { value: new THREE.Vector3(1, 0, 0) },
    uSheetMask: { value: blank }
  };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A surface's place in the uniforms: the ceiling comes first, wall 0 next. */
const placeOf = name => (name === 'ceiling' ? 0 : Number(name.slice(4)) + 1);

/**
 * The flat surface a cloud patch lies on, as `ownSheet` wants it: its place, or -1. It is told by where the patch lies and
 * which way it looks: the patches of a room can be older than its outline, and count its walls differently. `P`, `I`: the
 * patch's corners and triangles, `planes`: the file's surfaces.
 */
export function sheetUnder(P, I, planes) {
  const faces = [0, 0, 0];
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3];
    const [ux, uy, uz, vx, vy, vz] = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2], P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    faces[0] += uy * vz - uz * vy;
    faces[1] += uz * vx - ux * vz;
    faces[2] += ux * vy - uy * vx;
  }
  const area = Math.hypot(...faces);
  let [best, most] = [-1, 0];
  for (const [name, { o, u, v, n, size }] of Object.entries(planes || {})) {
    if (dot(faces, n) < 0.8 * area) continue;
    // (each corner on it counts, the nearer the more)
    let on = 0;
    for (let k = 0; k < P.length; k += 3) {
      const at = [P[k] - o[0], P[k + 1] - o[1], P[k + 2] - o[2]];
      const x = dot(at, u), y = dot(at, v);
      if (x > -PAST && x < size[0] + PAST && y > -PAST && y < size[1] + PAST) on += Math.max(0, PATCH_REACH - Math.abs(dot(at, n)));
    }
    if (on > most) [best, most] = [placeOf(name), on];
  }
  return best;
}

/** `flat`: { planes, shut, far, corner, mask: texture } (the file's extras and grey picture), or null: the scan as it is. */
export function setFlatSheets(uniforms, flat) {
  // (one that is missing is nowhere)
  const all = Object.entries(flat?.planes || {}).map(([name, plane]) => [placeOf(name), plane]).filter(([i]) => i < SHEETS);
  uniforms.uSheets.value = all.length ? Math.max(...all.map(([i]) => i)) + 1 : 0;
  for (const off of uniforms.uSheetOff.value) off.set(0, 0, 0, NOWHERE);
  if (!all.length) return;
  all.forEach(([i, { o, u, v, n, at, size }]) => {
    uniforms.uSheetOff.value[i].set(...n, -dot(o, n));
    uniforms.uSheetAlong.value[i].set(...u, -dot(o, u));
    uniforms.uSheetUp.value[i].set(...v, -dot(o, v));
    uniforms.uSheetBox.value[i].set(...size, ...at);
  });
  uniforms.uSheetScale.value.set(...all[0][1].scale);
  uniforms.uSheetTold.value.set(flat.shut, flat.far, flat.corner);
  uniforms.uSheetMask.value = flat.mask;
}

/** For a vertex shader: `onSheet(at, up)`: above 0 where `at`, a corner of the scan, is part of a flat surface (m short of
 * its front), `up`: how much it looks up. */
export const SHEET_GLSL = `
uniform float uSheets;
uniform vec4 uSheetOff[${SHEETS}];
uniform vec4 uSheetAlong[${SHEETS}];
uniform vec4 uSheetUp[${SHEETS}];
uniform vec4 uSheetBox[${SHEETS}];
uniform vec2 uSheetScale;
uniform vec3 uSheetTold;
uniform sampler2D uSheetMask;
float onSheet(vec3 at, float up) {
  float best = -1.0;
  vec2 near = vec2(1.0);
  if (up > 0.6 && at.y < ${FLOOR.toFixed(2)}) return best;
  vec4 at_ = vec4(at, 1.0);
  for (int i = 0; i < ${SHEETS}; i++) {
    if (float(i) >= uSheets) break;
    float off = dot(at_, uSheetOff[i]);
    if (off < -${BEHIND.toFixed(2)} || off > uSheetTold.y) continue;
    vec2 place = vec2(dot(at_, uSheetAlong[i]), dot(at_, uSheetUp[i]));
    vec2 kept = clamp(place, vec2(0.0), uSheetBox[i].xy);
    if (distance(place, kept) > ${PAST.toFixed(2)}) continue;
    float told = textureLod(uSheetMask, uSheetBox[i].zw + kept * uSheetScale, 0.0).r;
    if (told < uSheetTold.x * 0.5) continue;
    float reach = (told - uSheetTold.x) / (1.0 - uSheetTold.x) * uSheetTold.y;
    best = max(best, reach - off);
    // (where a thing stands on it the reach is next to nothing)
    if (reach > 0.02) near = off < near.x ? vec2(max(off, 0.0), near.x) : vec2(near.x, min(near.y, off));
  }
  // (in a corner the scan is rounded off)
  return max(best, uSheetTold.z - near.x - near.y);
}
`;

/**
 * A cloud patch belongs to one surface and lies along it: where that one's flat picture is, the patch is not drawn. For its
 * vertex shader: `ownSheet(at, own)`, `own`: see sheetUnder.
 */
export const PATCH_SHEET_VERTEX_GLSL = `
uniform vec4 uSheetOff[${SHEETS}];
uniform vec4 uSheetAlong[${SHEETS}];
uniform vec4 uSheetUp[${SHEETS}];
uniform vec4 uSheetBox[${SHEETS}];
varying vec3 vOwn;
varying vec4 vOwnBox;
void ownSheet(vec3 at, float own) {
  vOwn = vec3(${NOWHERE}.0, 0.0, 0.0);
  vOwnBox = vec4(0.0);
  int i = int(floor(own + 0.5));
  if (i < 0 || i >= ${SHEETS}) return;
  vec4 at_ = vec4(at, 1.0);
  vOwn = vec3(dot(at_, uSheetOff[i]), dot(at_, uSheetAlong[i]), dot(at_, uSheetUp[i]));
  vOwnBox = uSheetBox[i];
}
`;

/** ... and for its fragment shader: whether the flat picture is there. */
export const PATCH_ON_SHEET_GLSL = `
uniform vec2 uSheetScale;
uniform vec3 uSheetTold;
uniform sampler2D uSheetMask;
varying vec3 vOwn;
varying vec4 vOwnBox;
bool patchOnSheet() {
  if (vOwn.x < -${BEHIND.toFixed(2)} || vOwn.x > uSheetTold.y) return false;
  vec2 kept = clamp(vOwn.yz, vec2(0.0), vOwnBox.xy);
  if (distance(vOwn.yz, kept) > ${PAST.toFixed(2)}) return false;
  float told = textureLod(uSheetMask, vOwnBox.zw + kept * uSheetScale, 0.0).r;
  if (told < uSheetTold.x * 0.5) return false;
  return max((told - uSheetTold.x) / (1.0 - uSheetTold.x) * uSheetTold.y, ${PATCH_REACH.toFixed(2)}) > vOwn.x;
}
`;
