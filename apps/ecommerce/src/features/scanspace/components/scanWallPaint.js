import * as THREE from 'three';
import { roomLight } from '../core/roomLight';
import { COLOUR_BLOCK, cornersByColour, DARKEST, LIGHT_BYTE, openingsOn, WALL_PIXEL, WALL_REACH, wallLayout, wallPaintMap } from '../core/wallPaint';
import { SPECK_ROW, wallSmudges } from '../core/wallSmudges';

/**
 * New paint in the photo room: the straight-on pictures core/wallPaint.js works from are drawn here, and its map is
 * laid on the walls by one shader part that the scan and the cloud's patches share.
 */

/** Walls that can be painted (the palette's width). */
export const PAINT_WALLS = 16;
/** `pick` for all walls at once. */
export const ALL_WALLS = 99;

/** The uniforms every painted material shares: set once, seen by all. */
export function createWallPaintUniforms(palette) {
  const blank = new THREE.DataTexture(new Uint8Array([LIGHT_BYTE, 0, 128, 0]), 1, 1, THREE.RGBAFormat);
  blank.needsUpdate = true;
  return {
    uWallPalette: { value: palette },
    uWallMap: { value: blank },
    uWallSmudges: { value: blank },
    uWallOld: { value: blank },
    uWallOldScale: { value: new THREE.Vector2(0, 0) },
    uWallAny: { value: 0 },
    uWallAt: { value: Array.from({ length: PAINT_WALLS }, () => new THREE.Vector4()) },
    uWallBox: { value: Array.from({ length: PAINT_WALLS }, () => new THREE.Vector4()) },
    uWallScale: { value: new THREE.Vector4(1, 1, 2.5, 0) },
    uWallBright: { value: 0.94 },
    uWallPick: { value: -1 },
    uWallGlow: { value: 0 }
  };
}

/** Puts a room's walls (wallFrames) and map (wallPaintSteps' result, or null: no paint yet) into the shared uniforms. */
export function setWallPaint(uniforms, frames, height, paint) {
  const shown = frames.slice(0, PAINT_WALLS);
  shown.forEach((f, i) => {
    uniforms.uWallAt.value[i].set(f.x, f.z, f.ux, f.uz);
    const tile = paint?.layout.tiles[i];
    // (length; which of the room's walls it is + 1, below 0 when the room is to its right; its place in the map)
    uniforms.uWallBox.value[i].set(f.length, sideOf(f) * (f.slot + 1), tile ? tile.x / paint.layout.width : 0, tile ? tile.y / paint.layout.height : 0);
  });
  const tile = paint?.layout.tiles[0];
  uniforms.uWallScale.value.set(paint ? 1 / WALL_PIXEL / paint.layout.width : 0, paint ? tile.h / height / paint.layout.height : 0, height, shown.length);
  if (paint) {
    uniforms.uWallMap.value = paint.texture;
    if (paint.smudges) uniforms.uWallSmudges.value = paint.smudges;
    uniforms.uWallBright.value = paint.bright;
    uniforms.uWallOld.value = paint.old;
    uniforms.uWallOldScale.value.copy(paint.oldScale);
  }
}

const sideOf = f => (f.nx * -f.uz + f.nz * f.ux >= 0 ? 1 : -1);

/**
 * For the crisp furniture's vertex shader: `wallBit(at, id)` is true for a speck (its number, and where it was scanned)
 * that is a smudge of the old wall (core/wallSmudges.js) before a wall painted since. (Without new paint it is what the
 * photos show there.)
 */
const NEAR_WALL = 0.55;
export const WALL_BIT_GLSL = `
uniform sampler2D uWallPalette;
uniform sampler2D uWallMap;
uniform sampler2D uWallSmudges;
uniform vec4 uWallAt[${PAINT_WALLS}];
uniform vec4 uWallBox[${PAINT_WALLS}];
uniform vec4 uWallScale;
uniform float uWallAny;
bool wallBit(vec3 at, int id) {
  if (uWallAny < 0.5 || uWallScale.x == 0.0) return false;
  if (texelFetch(uWallSmudges, ivec2(id % ${SPECK_ROW}, id / ${SPECK_ROW}), 0).r < 0.5) return false;
  float nearest = ${NEAR_WALL.toFixed(2)};
  float own = -1.0;
  for (int i = 0; i < ${PAINT_WALLS}; i++) {
    if (float(i) >= uWallScale.w) break;
    vec2 off = at.xz - uWallAt[i].xy;
    float along = dot(off, uWallAt[i].zw);
    if (along < 0.0 || along > uWallBox[i].x) continue;
    float front = dot(off, vec2(-uWallAt[i].w, uWallAt[i].z)) * sign(uWallBox[i].y);
    if (abs(front) > ${(WALL_REACH + NEAR_WALL).toFixed(2)}) continue;
    vec4 map = textureLod(uWallMap, uWallBox[i].zw + vec2(along, clamp(at.y, 0.0, uWallScale.z)) * uWallScale.xy, 0.0);
    float gap = abs(front - (map.b * 2.0 - 1.0) * ${WALL_REACH.toFixed(2)});
    if (gap < nearest && map.a < 0.5) {
      nearest = gap;
      own = abs(uWallBox[i].y) - 1.0;
    }
  }
  return own > -0.5 && textureLod(uWallPalette, vec2((own + 0.5) / ${PAINT_WALLS}.0, 0.25), 0.0).a > 0.5;
}
`;

/** For a fragment shader: `paintWall(colour, at, normal, eye, slot)`; slot -1: whichever wall it lies on, if any. */
export const WALL_PAINT_GLSL = `
uniform sampler2D uWallPalette;
uniform sampler2D uWallMap;
uniform vec4 uWallAt[${PAINT_WALLS}];
uniform vec4 uWallBox[${PAINT_WALLS}];
uniform vec4 uWallScale;
uniform sampler2D uWallOld;
uniform vec2 uWallOldScale;
uniform float uWallBright;
uniform float uWallPick;
uniform float uWallGlow;
float paintHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float paintNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(paintHash(i), paintHash(i + vec2(1.0, 0.0)), f.x), mix(paintHash(i + vec2(0.0, 1.0)), paintHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 paintWall(vec3 seen, vec3 at, vec3 normal, vec3 eye, float slot) {
  float wall = -1.0;
  float limit = slot < -0.5 ? 0.16 : 100.0;
  float nearest = limit;
  float best = 100.0;
  vec2 place = vec2(0.0);
  vec4 map = vec4(0.0);
  vec2 inward = vec2(0.0);
  float ahead = 0.0;
  float reach_ = 0.0;
  vec2 corner = vec2(0.0);
  for (int i = 0; i < ${PAINT_WALLS}; i++) {
    if (float(i) >= uWallScale.w) break;
    float own = abs(uWallBox[i].y) - 1.0;
    if (slot > -0.5 && abs(own - slot) > 0.5) continue;
    vec2 off = at.xz - uWallAt[i].xy;
    float along = dot(off, uWallAt[i].zw);
    if (slot < -0.5 && (along < -0.2 || along > uWallBox[i].x + 0.2)) continue;
    vec2 n = vec2(-uWallAt[i].w, uWallAt[i].z) * sign(uWallBox[i].y);
    float front = dot(off, n);
    if (slot < -0.5 && abs(front) > ${(WALL_REACH + 0.1).toFixed(2)}) continue;
    vec2 spot = vec2(clamp(along, 0.0, uWallBox[i].x), clamp(at.y, 0.0, uWallScale.z));
    vec4 here = texture2D(uWallMap, uWallBox[i].zw + spot * uWallScale.xy);
    float gap = abs(front - (here.b * 2.0 - 1.0) * ${WALL_REACH.toFixed(2)});
    // (a patch says which of the room's walls it is on: the part of it that is nearest)
    if (slot > -0.5) gap += abs(along - spot.x);
    // it looks into the room, and more so than up or down (a clean line along the ceiling and floor); right on the
    // wall, away from those lines, the scan's rough bits look anywhere
    float edge = min(at.y, uWallScale.z - at.y);
    float turned_ = dot(normal.xz, n) - abs(normal.y);
    // (and the sides of a bulge look along the wall: known by standing well away from its ends)
    float ends_ = min(along, uWallBox[i].x - along);
    if (slot < -0.5 && turned_ < 0.0 && (edge < 0.1 || gap > (ends_ > 0.2 ? 0.13 : 0.06))) continue;
    // (in a corner it is on the wall whose way it looks, not on the one it happens to be nearer to)
    float score = slot < -0.5 ? gap - 0.12 * clamp(turned_, 0.0, 1.0) : gap;
    if (gap < limit && score < best) {
      best = score;
      nearest = gap;
      wall = own;
      place = spot;
      map = here;
      inward = n;
      ahead = along;
      reach_ = uWallBox[i].x;
      corner = uWallBox[i].zw;
    }
  }
  if (wall < -0.5) return seen;
  vec3 col = seen;
  vec4 pal = texture2D(uWallPalette, vec2((wall + 0.5) / ${PAINT_WALLS}.0, 0.25));
  if (pal.a > 0.5) {
    // a patch lies behind everything on the wall: only doors and curtains stay as they are in it
    float share = slot < -0.5 ? smoothstep(0.4, 0.6, map.g) * (1.0 - smoothstep(0.1, 0.15, nearest)) : 1.0;
    share *= 1.0 - smoothstep(0.4, 0.6, map.a);
    if (share > 0.0) {
      float light = map.r * ${(255 / LIGHT_BYTE).toFixed(4)};
      float sheen = texture2D(uWallPalette, vec2((wall + 0.5) / ${PAINT_WALLS}.0, 0.75)).r;
      // a roller's fine grain, gone before it would shimmer, and the faint unevenness of a hand-painted wall
      float pixel = max(length(dFdx(at)), length(dFdy(at)));
      float grain = (paintNoise(place * 240.0) - 0.5) * 0.03 * (1.0 - smoothstep(0.0004, 0.0011, pixel)) + (paintNoise(place * 2.3 + wall * 7.0) - 0.5) * 0.02;
      // the wall's own small unevenness, as the photo shows it: what is a little lighter or darker than the wall round
      // it, in the same colour (marks and old paint are neither, and are covered)
      vec2 spot_ = (corner + place * uWallScale.xy) * uWallOldScale;
      vec4 old = texture2D(uWallOld, spot_);
      float all_ = seen.r + seen.g + seen.b + 0.004;
      float off_ = log(max(${DARKEST.toFixed(3)}, dot(seen, vec3(0.299, 0.587, 0.114)))) - (old.b - 1.0) * 4.0;
      float same_ = 1.0 - smoothstep(0.02, 0.06, abs(seen.r / all_ - old.r) + abs(seen.b / all_ - old.g));
      grain += off_ * exp(-off_ * off_ / 0.0144) * 0.2 * same_ * step(0.5, old.a);
      vec3 tint = texture2D(uWallOld, spot_ + vec2(0.0, 0.5)).rgb * ${(255 / 128).toFixed(5)};
      vec3 view = normalize(eye - at);
      float glance = pow(1.0 - clamp(dot(view.xz, inward), 0.0, 1.0), 4.0);
      vec3 paint = pal.rgb * light * tint * uWallBright * (1.0 + grain) + sheen * light * light * (0.05 + 0.45 * glance);
      col = mix(seen, clamp(paint, 0.0, 1.0), share);
    }
  }
  if (abs(uWallPick - wall) < 0.5 || uWallPick > ${ALL_WALLS - 1}.5) {
    // the chosen wall: a glow that goes as it was tapped, and one wall alone a thin line round it
    float ends = min(ahead, reach_ - ahead);
    float rim = min(ends, min(at.y, uWallScale.z - at.y));
    float line = step(0.0, rim) * (1.0 - smoothstep(0.010, 0.016, rim));
    col = mix(col, vec3(0.914, 0.42, 0.196), max(line * (uWallPick > ${ALL_WALLS - 1}.5 ? 0.0 : 0.8), uWallGlow * 0.3));
  }
  return col;
}
// A cloud patch: one that knows its wall (slot) is painted by the same map as the scan round it, so the two never
// differ; one that does not (small bits behind what stood there) like the scan, by where it lies and which way it looks
vec3 paintPatch(vec3 seen, vec3 at, vec3 eye, float slot) {
  if (slot > -0.5) return paintWall(seen, at, vec3(0.0), eye, floor(slot + 0.5));
  vec3 face = cross(dFdx(at), dFdy(at));
  face *= sign(dot(face, eye - at)) / max(length(face), 1e-12);
  return paintWall(seen, at, face, eye, -1.0);
}
`;

// A wall seen straight on: across the picture along it, up it, and nearer the farther it stands into the room
const FLAT_VERTEX = `
precision highp float;
uniform vec4 uWall;
uniform vec3 uFrame;
attribute vec3 aVertGain;
#ifdef PATCH
attribute vec4 aRect;
attribute float aSlot;
varying vec4 vRect;
uniform float uSlot;
#endif
varying vec2 vUv;
varying vec3 vGain;
varying float vFront;
varying float vFacing;
void main() {
  vUv = uv;
  vec2 off = position.xz - uWall.xy;
  vec2 n = vec2(-uWall.w, uWall.z) * uFrame.y;
  vFront = dot(off, n);
  gl_Position = vec4(dot(off, uWall.zw) / uFrame.x * 2.0 - 1.0, position.y / uFrame.z * 2.0 - 1.0, -vFront / 2.0, 1.0);
#ifdef PATCH
  vRect = aRect;
  vGain = vec3(1.0);
  vFacing = 1.0;
  if (abs(aSlot - uSlot) > 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
#else
  vGain = aVertGain;
  vFacing = dot(normal.xz, n);
#endif
}
`;

const FLAT_FRAGMENT = `
precision highp float;
uniform sampler2D uMap;
uniform float uDepths;
#ifdef PATCH
varying vec4 vRect;
#endif
varying vec2 vUv;
varying vec3 vGain;
varying float vFront;
varying float vFacing;
void main() {
  if (vFacing < 0.3 || abs(vFront) > ${WALL_REACH.toFixed(2)}) discard;
  if (uDepths > 0.5) {
    float depth = floor((vFront / ${(WALL_REACH * 2).toFixed(2)} + 0.5) * 65535.0 + 0.5);
    float high = floor(depth / 256.0);
#ifdef PATCH
    gl_FragColor = vec4(high / 255.0, (depth - high * 256.0) / 255.0, 0.0, 1.0);
#else
    gl_FragColor = vec4(high / 255.0, (depth - high * 256.0) / 255.0, 1.0, 1.0);
#endif
    return;
  }
#ifdef PATCH
  gl_FragColor = vec4(texture2D(uMap, clamp(vUv, vRect.xy, vRect.zw)).rgb, 1.0);
#else
  gl_FragColor = vec4(clamp(texture2D(uMap, vUv).rgb * vGain, 0.0, 1.0), 1.0);
#endif
}
`;

// The ceiling (seen from below) or the floor, laid flat: across the picture along x, up it along z
const ABOVE_VERTEX = `
precision highp float;
uniform vec4 uBox;
attribute vec3 aVertGain;
varying vec2 vUv;
varying vec3 vGain;
varying vec2 vHow;
void main() {
  vUv = uv;
  vGain = aVertGain;
  vHow = vec2(position.y, normal.y);
  gl_Position = vec4((position.xz - uBox.xy) / uBox.zw * 2.0 - 1.0, 0.0, 1.0);
}
`;
const ABOVE_FRAGMENT = `
precision highp float;
uniform sampler2D uMap;
uniform vec3 uLevel;
varying vec2 vUv;
varying vec3 vGain;
varying vec2 vHow;
void main() {
  if (vHow.x < uLevel.x || vHow.x > uLevel.y || vHow.y * uLevel.z < 0.6) discard;
  gl_FragColor = vec4(clamp(texture2D(uMap, vUv).rgb * vGain, 0.0, 1.0), 1.0);
}
`;
/** The ceiling and floor are looked at in cells this wide (m), and this far below and above their height. */
const ABOVE_CELL = 0.04;
const CEILING_NEAR = [-0.3, 0.4];
const FLOOR_NEAR = [-0.15, 0.1];

/** Draws `scene` into a part of `target` and reads it back (RGBA, rows bottom first). */
function drawn(renderer, scene, camera, target, { x, y, w, h }) {
  const before = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color());
  const clearAlpha = renderer.getClearAlpha();
  const autoClear = renderer.autoClear;
  try {
    target.viewport.set(x, y, w, h);
    target.scissor.set(x, y, w, h);
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    renderer.clear(true, true, false);
    renderer.render(scene, camera);
    const part = new Uint8Array(w * h * 4);
    renderer.readRenderTargetPixels(target, x, y, w, h, part);
    return part;
  } finally {
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(before);
    renderer.setClearColor(clear, clearAlpha);
  }
}

const flatTarget = (w, h) => {
  const target = new THREE.WebGLRenderTarget(w, h, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, stencilBuffer: false });
  target.scissorTest = true;
  return target;
};

/** The light along each wall, told by the scan's ceiling and floor (core/roomLight.js), in steps. */
function* lightOfRoom(renderer, scan, frames, height) {
  const [xs, zs] = [frames.map(f => f.x), frames.map(f => f.z)];
  const [minX, minZ] = [Math.min(...xs), Math.min(...zs)];
  const w = Math.max(4, Math.min(512, Math.ceil((Math.max(...xs) - minX) / ABOVE_CELL)));
  const h = Math.max(4, Math.min(512, Math.ceil((Math.max(...zs) - minZ) / ABOVE_CELL)));
  const scene = new THREE.Scene();
  const box = { value: new THREE.Vector4(minX, minZ, w * ABOVE_CELL, h * ABOVE_CELL) };
  const level = { value: new THREE.Vector3() };
  const materials = [];
  for (const { geometry, texture } of scan) {
    if (!texture || !geometry.index?.count) continue;
    const material = new THREE.ShaderMaterial({ uniforms: { uMap: { value: texture }, uBox: box, uLevel: level }, vertexShader: ABOVE_VERTEX, fragmentShader: ABOVE_FRAGMENT, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
    materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
  const target = flatTarget(w, h);
  const pictures = [];
  try {
    for (const [near, at, way] of [[CEILING_NEAR, height, -1], [FLOOR_NEAR, 0, 1]]) {
      level.value.set(at + near[0], at + near[1], way);
      pictures.push({ data: drawn(renderer, scene, new THREE.Camera(), target, { x: 0, y: 0, w, h }), w, h, minX, minZ, cell: ABOVE_CELL });
      yield;
    }
  } finally {
    target.dispose();
    for (const material of materials) material.dispose();
  }
  return yield* roomLight(pictures[0], pictures[1], frames);
}

/**
 * The walls' map for one room, in steps. `scan`: [{ geometry, texture }] of the room's photo sections as they show (no
 * furniture), `patches`: the same of the cloud's patches; `openings`: see openingsOn; `crisp`: the crisp furniture's file as
 * read, if any. Returns { texture, smudges, old, oldScale, layout, data, bright }.
 */
export function* wallPaintSteps(renderer, scan, patches, allFrames, height, openings, crisp) {
  const frames = allFrames.slice(0, PAINT_WALLS);
  const layout = wallLayout(frames, height);
  const lit = yield* lightOfRoom(renderer, scan, frames, height);
  const target = flatTarget(layout.width, layout.height);
  const scene = new THREE.Scene();
  const wall = { value: new THREE.Vector4() };
  const frame = { value: new THREE.Vector3() };
  const slot = { value: 0 };
  const depths = { value: 0 };
  const materials = [];
  const add = ({ geometry, texture }, isPatch) => {
    if (!texture || !geometry.index?.count) return;
    const material = new THREE.ShaderMaterial({
      defines: isPatch ? { PATCH: 1 } : {},
      uniforms: { uMap: { value: texture }, uWall: wall, uFrame: frame, uSlot: slot, uDepths: depths },
      vertexShader: FLAT_VERTEX,
      fragmentShader: FLAT_FRAGMENT,
      side: THREE.DoubleSide
    });
    materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
  };
  for (const part of scan) add(part, false);
  for (const part of patches) add(part, true);
  const [pixels, places] = [0, 1].map(() => new Uint8Array(layout.width * layout.height * 4));
  const camera = new THREE.Camera();
  try {
    for (let turn = 0; turn < frames.length * 2; turn++) {
      const i = turn >> 1;
      depths.value = turn % 2;
      const to = turn % 2 ? places : pixels;
      const f = frames[i];
      const tile = layout.tiles[i];
      wall.value.set(f.x, f.z, f.ux, f.uz);
      frame.value.set(f.length, sideOf(f), height);
      slot.value = f.slot;
      const part = drawn(renderer, scene, camera, target, tile);
      for (let y = 0; y < tile.h; y++) to.set(part.subarray(y * tile.w * 4, (y + 1) * tile.w * 4), ((tile.y + y) * layout.width + tile.x) * 4);
      yield;
    }
  } finally {
    target.dispose();
    for (const material of materials) material.dispose();
  }
  const map = yield* wallPaintMap(pixels, places, layout, openingsOn(frames, openings), lit);
  yield* cornersByColour(map, frames, layout, pixels, places);
  const smooth = (data, w, h) => {
    const made = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
    made.minFilter = THREE.LinearFilter;
    made.magFilter = THREE.LinearFilter;
    made.generateMipmaps = false;
    made.needsUpdate = true;
    return made;
  };
  const texture = smooth(map.data, map.width, map.height);
  const old = smooth(map.old.data, map.old.width, map.old.height * 2);
  const oldScale = new THREE.Vector2(map.width / (map.old.width * COLOUR_BLOCK), map.height / (map.old.height * COLOUR_BLOCK * 2));
  let smudges = null;
  if (crisp) {
    const data = yield* wallSmudges(crisp, frames, layout, map);
    smudges = new THREE.DataTexture(data, SPECK_ROW, data.length / SPECK_ROW, THREE.RedFormat);
    smudges.needsUpdate = true;
  }
  return { texture, smudges, old, oldScale, layout, data: map.data, bright: map.bright };
}
