import * as THREE from 'three';
import { cornersByColour, LIGHT_BYTE, openingsOn, WALL_PIXEL, WALL_REACH, wallLayout, wallPaintMap } from '../core/wallPaint';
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
      vec3 view = normalize(eye - at);
      float glance = pow(1.0 - clamp(dot(view.xz, inward), 0.0, 1.0), 4.0);
      vec3 paint = pal.rgb * light * uWallBright * (1.0 + grain) + sheen * light * light * (0.05 + 0.45 * glance);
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

/**
 * The walls' map for one room, in steps. `scan`: [{ geometry, texture }] of the room's photo sections as they show (no
 * furniture), `patches`: the same of the cloud's patches; `openings`: see openingsOn; `crisp`: the crisp furniture's file as
 * read, if any. Returns { texture, smudges, layout, data, bright }.
 */
export function* wallPaintSteps(renderer, scan, patches, allFrames, height, openings, crisp) {
  const frames = allFrames.slice(0, PAINT_WALLS);
  const layout = wallLayout(frames, height);
  const target = new THREE.WebGLRenderTarget(layout.width, layout.height, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
    stencilBuffer: false
  });
  target.scissorTest = true;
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
  const clear = new THREE.Color();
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
      const before = renderer.getRenderTarget();
      renderer.getClearColor(clear);
      const clearAlpha = renderer.getClearAlpha();
      const autoClear = renderer.autoClear;
      try {
        target.viewport.set(tile.x, tile.y, tile.w, tile.h);
        target.scissor.set(tile.x, tile.y, tile.w, tile.h);
        renderer.setRenderTarget(target);
        renderer.setClearColor(0x000000, 0);
        renderer.autoClear = false;
        renderer.clear(true, true, false);
        renderer.render(scene, camera);
        const part = new Uint8Array(tile.w * tile.h * 4);
        renderer.readRenderTargetPixels(target, tile.x, tile.y, tile.w, tile.h, part);
        for (let y = 0; y < tile.h; y++) to.set(part.subarray(y * tile.w * 4, (y + 1) * tile.w * 4), ((tile.y + y) * layout.width + tile.x) * 4);
      } finally {
        renderer.autoClear = autoClear;
        renderer.setRenderTarget(before);
        renderer.setClearColor(clear, clearAlpha);
      }
      yield;
    }
  } finally {
    target.dispose();
    for (const material of materials) material.dispose();
  }
  const map = yield* wallPaintMap(pixels, places, layout, openingsOn(frames, openings));
  yield* cornersByColour(map, frames, layout, pixels, places);
  const texture = new THREE.DataTexture(map.data, map.width, map.height, THREE.RGBAFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  let smudges = null;
  if (crisp) {
    const data = yield* wallSmudges(crisp, frames, layout, map);
    smudges = new THREE.DataTexture(data, SPECK_ROW, data.length / SPECK_ROW, THREE.RedFormat);
    smudges.needsUpdate = true;
  }
  return { texture, smudges, layout, data: map.data, bright: map.bright };
}
