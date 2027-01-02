import * as THREE from 'three';
import { PATCH_ON_SHEET_GLSL, PATCH_SHEET_VERTEX_GLSL, SHEET_GLSL } from './flatSheets';
import { ceilingLine } from '../core/ceilingLine';
import { isMovedFromScan } from '../core/scanObjects';
import { glowAt, roomBlocks, wallGlow } from '../core/wallGlow';
import { COLOUR_BLOCK, cornersByColour, FLAT_BYTE, LIGHT_BYTE, OPEN_BYTE, openingsOn, outerCorners, PIPE_OFF, PIPE_OUT, RECESS_IN, SHEET_ALONE, SHEET_SEEN, TOP_RANGE, WALL_GAP, WALL_PIXEL, WALL_REACH, wallLayout, wallPaintMap } from '../core/wallPaint';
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
    uWallEnds: { value: Array.from({ length: PAINT_WALLS }, () => new THREE.Vector2()) },
    uWallFlat: { value: Array.from({ length: PAINT_WALLS }, () => new THREE.Vector3()) },
    uWallTrim: { value: Array.from({ length: PAINT_WALLS }, () => new THREE.Vector2()) },
    uWallScale: { value: new THREE.Vector4(1, 1, 2.5, 0) },
    uWallBright: { value: 0.94 },
    uWallPick: { value: -1 },
    uWallGlow: { value: 0 },
    uWallSheets: { value: 0 }
  };
}

/** Puts a room's walls (wallFrames) and map (wallPaintSteps' result, or null: no paint yet) into the shared uniforms. */
export function setWallPaint(uniforms, frames, height, paint) {
  const shown = frames.slice(0, PAINT_WALLS);
  const outward = outerCorners(frames);
  shown.forEach((f, i) => {
    uniforms.uWallAt.value[i].set(f.x, f.z, f.ux, f.uz);
    const tile = paint?.layout.tiles[i];
    // (length; which of the room's walls it is + 1, below 0 when the room is to its right; its place in the map)
    uniforms.uWallBox.value[i].set(f.length, sideOf(f) * (f.slot + 1), tile ? tile.x / paint.layout.width : 0, tile ? tile.y / paint.layout.height : 0);
    uniforms.uWallEnds.value[i].set(...(paint?.ends[i] ?? [0, 0]));
    uniforms.uWallFlat.value[i].set(...(paint?.flat[i] ?? [0, 0, 0]));
    uniforms.uWallTrim.value[i].set(outward[i] ? SHEET_TRIM : 0, outward[(i + 1) % frames.length] ? SHEET_TRIM : 0);
  });
  const tile = paint?.layout.tiles[0];
  uniforms.uWallScale.value.set(paint ? 1 / WALL_PIXEL / paint.layout.width : 0, paint ? tile.h / height / paint.layout.height : 0, height, shown.length);
  uniforms.uWallSheets.value = paint?.sheets ? 1 : 0;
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
    if (gap < nearest && map.a < 0.5 && abs(map.a - ${(OPEN_BYTE[5] / 255).toFixed(4)}) > 0.03) {
      nearest = gap;
      own = abs(uWallBox[i].y) - 1.0;
    }
  }
  return own > -0.5 && textureLod(uWallPalette, vec2((own + 0.5) / ${PAINT_WALLS}.0, 0.25), 0.0).a > 0.5;
}
`;

/** A cloud patch this far (m) off the wall it names is painted as the wall it lies on. What looks like the old wall is
 * painted up to this much (m) above the ceiling's line. */
const PATCH_OFF = 0.2;
const TOP_BIT = 0.1;
/** The light of a bit that stands off the flat wall is the wall's this far (m) aside at most. */
const MOST_ASIDE = 0.4;

/** The sheet of paint behind a wall: in so many pieces along it and up it, this far (m) behind it, and ending this far (m)
 * short of a corner that stands out into the room (past which it would show). */
const SHEET_TRIM = 0.2;
/** Where the scan goes farther (m) than this off the wall's plane, there is no sheet. */
const SHEET_OFF = 0.2;
const SHEET_ACROSS = 32;
const SHEET_UP = 16;
const SHEET_BEHIND = 0.05;

/** The most (log) that the old wall's surface makes new paint darker or lighter. */
const MARK_DARK = '0.6';
const MARK_LIGHT = '0.05';
/** What is this far from the old wall's hue (shares of red and blue together), where something flat is on it, is no wall. */
const OTHER_HUE = ['0.025', '0.05'];
/** What stands so far (m) off a wall and differs so much in hue from it, though the scan has it as one with it: a broom. */
const LEANS_OFF = [0.015, 0.03];
const LEANS_HUE = [0.045, 0.08];
const TINT_EDGE = (COLOUR_BLOCK * WALL_PIXEL / 2 + 0.01).toFixed(3);

/** For a fragment shader: `paintWall(colour, at, normal, eye, slot)`; slot -1: whichever wall it lies on, if any (-2: the
 * same for a patch, which is no thing on the wall); ON_SHEET more than the wall's: its flat picture (flatSheets.js). */
export const ON_SHEET = 100;
export const WALL_PAINT_GLSL = `
uniform sampler2D uWallPalette;
uniform sampler2D uWallMap;
uniform vec4 uWallAt[${PAINT_WALLS}];
uniform vec4 uWallBox[${PAINT_WALLS}];
uniform vec2 uWallEnds[${PAINT_WALLS}];
uniform vec3 uWallFlat[${PAINT_WALLS}];
uniform vec2 uWallTrim[${PAINT_WALLS}];
uniform vec4 uWallScale;
uniform sampler2D uWallOld;
uniform vec2 uWallOldScale;
uniform float uWallBright;
uniform float uWallPick;
uniform float uWallGlow;
// (1: the walls have flat pictures of their own (flatSheets.js); what of the scan is drawn yet stands before them)
uniform float uWallSheets;
float paintHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float paintNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(paintHash(i), paintHash(i + vec2(1.0, 0.0)), f.x), mix(paintHash(i + vec2(0.0, 1.0)), paintHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// how unlike two colours are: 1 when they differ clearly; and an old wall's colour as it is kept (wallPaintMap's old)
float paintUnlike(vec3 a, vec3 b) {
  vec3 p = a / (a.r + a.g + a.b + 0.004);
  vec3 q = b / (b.r + b.g + b.b + 0.004);
  return (abs(p.r - q.r) + abs(p.b - q.b)) / 0.05 + abs(log((dot(a, vec3(0.299, 0.587, 0.114)) + 0.02) / (dot(b, vec3(0.299, 0.587, 0.114)) + 0.02))) / 1.2;
}
vec3 paintOld(vec3 kept) {
  vec3 share = vec3(kept.r, 1.0 - kept.r - kept.g, kept.g);
  return share * exp((kept.b - 1.0) * 4.0) / max(0.05, dot(share, vec3(0.299, 0.587, 0.114)));
}
vec3 paintWall(vec3 seen, vec3 at, vec3 normal, vec3 eye, float slot) {
  bool sheet_ = slot > ${ON_SHEET - 1}.5;
  // (where the walls have flat pictures, no patch that is still drawn is wall)
  if (uWallSheets > 0.5 && !sheet_ && abs(slot + 1.0) > 0.25) return seen;
  if (sheet_) slot -= ${ON_SHEET}.0;
  float wall = -1.0;
  float limit = slot < -0.5 ? 0.18 : 100.0;
  float nearest = limit;
  float best = 100.0;
  vec2 place = vec2(0.0);
  vec4 map = vec4(0.0);
  vec2 inward = vec2(0.0);
  float ahead = 0.0;
  float reach_ = 0.0;
  vec2 corner = vec2(0.0);
  vec2 ends = vec2(0.0);
  vec3 flat_wall = vec3(0.0);
  float stands = 0.0;
  vec2 way = vec2(0.0);
  for (int i = 0; i < ${PAINT_WALLS}; i++) {
    if (float(i) >= uWallScale.w) break;
    float own = abs(uWallBox[i].y) - 1.0;
    vec2 off = at.xz - uWallAt[i].xy;
    float along = dot(off, uWallAt[i].zw);
    if (along < -0.2 || along > uWallBox[i].x + 0.2) continue;
    vec2 n = vec2(-uWallAt[i].w, uWallAt[i].z) * sign(uWallBox[i].y);
    float front = dot(off, n);
    if (abs(front) > ${(WALL_REACH + 0.1).toFixed(2)}) continue;
    vec2 spot = vec2(clamp(along, 0.0, uWallBox[i].x), clamp(at.y, 0.0, uWallScale.z));
    vec4 here = texture2D(uWallMap, uWallBox[i].zw + spot * uWallScale.xy);
    float gap = front - (here.b * 2.0 - 1.0) * ${WALL_REACH.toFixed(2)};
    // (a pipe is no part of the next wall either, in whose corner it stands; what lies on the wall behind it is wall)
    if (abs(here.a - ${(OPEN_BYTE[5] / 255).toFixed(4)}) < 0.03) {
      if (slot < -0.5 && gap > ${PIPE_OFF.toFixed(3)} && gap < ${PIPE_OUT.toFixed(2)}) return seen;
      here.a = 0.0;
    }
    // (nor is what stands in a window or on shelves in the wall)
    if (slot < -0.5 && abs(here.a - ${(OPEN_BYTE[6] / 255).toFixed(4)}) < 0.015 && gap < -${RECESS_IN[0].toFixed(2)} && gap > -${RECESS_IN[1].toFixed(2)}) return seen;
    gap = abs(gap);
    // (a patch says which of the room's walls it is on: that one, unless it lies well off it)
    if (slot > -0.5) gap += abs(along - spot.x) + (abs(own - slot) > 0.5 ? ${PATCH_OFF.toFixed(2)} : 0.0);
    // it looks into the room, and more so than up or down (a clean line along the floor); right on the wall, away from
    // that line, the scan's rough bits look anywhere, as the sides of a bulge do
    float turned_ = dot(normal.xz, n) - abs(normal.y);
    if (slot < -0.5 && turned_ < 0.0 && (at.y < 0.1 || gap > 0.15)) continue;
    // (in a corner it is on the wall whose way it looks, not on the one it happens to be nearer to)
    // (round one that stands out into the room its place tells, which gives a straight edge)
    float out_ = max(step(0.01, uWallTrim[i].x) * (1.0 - smoothstep(0.06, 0.14, along)), step(0.01, uWallTrim[i].y) * (1.0 - smoothstep(0.06, 0.14, uWallBox[i].x - along)));
    float score = slot < -0.5 ? gap - 0.12 * clamp(turned_, -0.5, 1.0) * (1.0 - out_) : gap;
    // (and the scan's layers there, one behind the other, all change walls where the eye sees the flat walls meet)
    bool first_ = uWallTrim[i].x > 0.01 && along < 0.3;
    bool last_ = uWallTrim[i].y > 0.01 && along > uWallBox[i].x - 0.3;
    if (slot < -0.5 && (first_ || last_)) {
      vec2 from_ = eye.xz - uWallAt[i].xy;
      float start_ = dot(from_, uWallAt[i].zw);
      float off_ = dot(from_, n) - dot(uWallFlat[i], vec3(1.0, start_, eye.y));
      float hit_ = start_ + (along - start_) * off_ / max(off_ - front + dot(uWallFlat[i], vec3(1.0, along, at.y)), 0.001);
      if (off_ < 0.0 || (first_ && hit_ < uWallEnds[i].x) || (last_ && hit_ > uWallBox[i].x - uWallEnds[i].y)) score += 0.5;
    }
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
      ends = uWallEnds[i];
      flat_wall = uWallFlat[i];
      stands = front;
      way = uWallAt[i].zw;
    }
  }
  if (wall < -0.5) return seen;
  // the light's tint there, and the ceiling's height: the paint ends in one clean line below it, midway in the scan's
  // rounded edge (what looks down is rather the ceiling's)
  vec2 at_ = (corner + vec2(place.x, 0.25 * uWallScale.z) * uWallScale.xy) * uWallOldScale;
  vec2 up_ = vec2(0.0, 0.5 * uWallScale.z * uWallScale.y * uWallOldScale.y);
  vec3 there = texture2D(uWallOld, at_ + vec2(0.0, 0.5)).rgb;
  float below = uWallScale.z + (there.g * ${(255 / 127).toFixed(5)} - ${(128 / 127).toFixed(5)}) * ${TOP_RANGE.toFixed(2)} - at.y;
  float pixel = max(length(dFdx(at)), length(dFdy(at)));
  float under = 1.0;
  if (slot < -0.5) {
    // (and what has the old wall's colour there, not the ceiling's, is the wall's a little farther up)
    vec4 sky = texture2D(uWallOld, at_ + up_ + vec2(0.0, 0.5));
    float bit_ = sky.a > 0.5 ? clamp(paintUnlike(seen, sky.rgb) - paintUnlike(seen, paintOld(texture2D(uWallOld, at_ + up_ * 1.3).rgb)), 0.0, 1.0) : 0.0;
    under = smoothstep(-0.5, 0.5, (below - 0.005 - 0.6 * nearest - 0.02 * clamp(-normal.y, 0.0, 1.0) + ${TOP_BIT.toFixed(2)} * bit_) / max(pixel, 0.002));
  }
  // (a flat picture ends where the ceiling's does: only a moulding under it is left)
  else if (sheet_) under = smoothstep(-0.5, 0.5, (below + 0.015) / max(pixel, 0.002));
  vec3 col = seen;
  vec4 pal = texture2D(uWallPalette, vec2((wall + 0.5) / ${PAINT_WALLS}.0, 0.25));
  if (pal.a > 0.5) {
    // a patch lies behind everything on the wall: only doors and curtains stay as they are in it. So does what lies flat
    // on the wall's own surface where something stands off it: the wall, seen from the side
    float flat_ = slot > -0.5 ? 1.0 : (1.0 - smoothstep(0.015, 0.03, nearest)) * smoothstep(0.9, 0.97, dot(normal.xz, inward));
    float share = slot > -0.5 ? 1.0 : slot < -1.5 ? 1.0 - smoothstep(0.05, 0.08, nearest) : max(smoothstep(0.4, 0.6, map.g), flat_) * (1.0 - smoothstep(0.15, 0.18, nearest));
    share *= (1.0 - smoothstep(0.4, 0.6, map.a) * (1.0 - flat_ * (1.0 - smoothstep(0.7, 0.85, map.a)))) * under;
    if (share > 0.0) {
      // its light is the flat wall's where the eye sees it: the scan's sheets, one a little before the other, blend. (Past
      // a corner, in its rounded crease, it is that so far from the corner, whichever of its walls this counts to)
      vec3 look = at - eye;
      float toward = dot(look.xz, inward) - flat_wall.y * dot(look.xz, way) - flat_wall.z * look.y;
      vec3 aside = look * (flat_wall.x + flat_wall.y * ahead + flat_wall.z * at.y - stands) / (abs(toward) > 0.05 ? toward : 0.05);
      aside *= min(1.0, ${MOST_ASIDE.toFixed(2)} / max(length(aside), 0.001));
      vec2 lit_ = vec2(ahead + dot(aside.xz, way), max(at.y + aside.y, 0.0));
      vec2 past = vec2(ends.x - lit_.x, lit_.x - reach_ + ends.y);
      if (past.x > 0.0) lit_.x = ends.x + min(clamp(ahead - ends.x, min(nearest, 0.2), 0.2), past.x);
      else if (past.y > 0.0) lit_.x = reach_ - ends.y - min(clamp(reach_ - ends.y - ahead, min(nearest, 0.2), 0.2), past.y);
      float over_ = lit_.y - below - at.y;
      if (over_ > 0.0) lit_.y = below + at.y - min(clamp(below, min(nearest, 0.2), 0.2), over_);
      // (the shade under the ceiling lies under the real one, which is not everywhere at the room's height)
      lit_.y -= (below + at.y - uWallScale.z) * (1.0 - smoothstep(0.1, 0.6, below));
      lit_ = clamp(lit_, vec2(0.0), vec2(reach_, uWallScale.z));
      float light = texture2D(uWallMap, corner + lit_ * uWallScale.xy).r * ${(255 / LIGHT_BYTE).toFixed(4)};
      float sheen = texture2D(uWallPalette, vec2((wall + 0.5) / ${PAINT_WALLS}.0, 0.75)).r;
      vec3 tone = texture2D(uWallOld, (corner + vec2(lit_.x, clamp(0.5 * lit_.y, ${TINT_EDGE}, 0.5 * uWallScale.z - ${TINT_EDGE})) * uWallScale.xy) * uWallOldScale + vec2(0.0, 0.5)).rgb;
      // a roller's fine grain, gone before it would shimmer, and the faint unevenness of a hand-painted wall (the old
      // wall's marks are covered)
      float grain = (paintNoise(lit_ * 420.0) - 0.5) * 0.014 * (1.0 - smoothstep(0.0003, 0.0008, pixel)) + (paintNoise(lit_ * 2.3 + wall * 7.0) - 0.5) * 0.012;
      // where the old wall was clean its own surface shows, as it does under paint: its fine shades, cables and dents.
      // Little of what is brighter (chips, the photos' seams). A switch or a hook on it is not painted at all
      vec4 kept = texture2D(uWallOld, (corner + place * uWallScale.xy) * uWallOldScale);
      vec3 was = paintOld(kept.rgb);
      float mark = log((dot(seen, vec3(0.299, 0.587, 0.114)) + 0.015) / (dot(was, vec3(0.299, 0.587, 0.114)) + 0.015));
      mark = mark < 0.0 ? -${MARK_DARK} * (1.0 - exp(mark / ${MARK_DARK})) : ${MARK_LIGHT} * (1.0 - exp(-mark / ${MARK_LIGHT}));
      float clean = dot(seen, vec3(1.0)) > 0.02 ? kept.a * smoothstep(0.02, 0.2, below) : 0.0;
      light *= exp(mark * clean);
      vec3 hue_ = abs(seen / (seen.r + seen.g + seen.b + 0.01) - was / (was.r + was.g + was.b + 0.01));
      share *= 1.0 - smoothstep(${OTHER_HUE[0]}, ${OTHER_HUE[1]}, hue_.r + hue_.b) * smoothstep(${(FLAT_BYTE / 510).toFixed(3)}, ${(FLAT_BYTE / 255).toFixed(3)}, map.a);
      // (nor is a broom that leans on it, which the scan has as one with it: it stands off the wall and has another hue. In the
      // dark hues say little)
      if (slot > -1.5 && slot < -0.5) share *= 1.0 - smoothstep(${LEANS_HUE[0].toFixed(3)}, ${LEANS_HUE[1].toFixed(3)}, hue_.r + hue_.b) * smoothstep(${LEANS_OFF[0].toFixed(3)}, ${LEANS_OFF[1].toFixed(3)}, nearest) * smoothstep(0.55, 0.85, dot(seen, vec3(1.0)));
      vec3 tint = vec3(tone.r * ${(255 / 128).toFixed(5)}, 1.0, tone.b * ${(255 / 128).toFixed(5)});
      vec3 view = normalize(eye - at);
      float glance = pow(1.0 - clamp(dot(view.xz, inward), 0.0, 1.0), 4.0);
      vec3 paint = pal.rgb * light * tint * uWallBright * (1.0 + grain) + sheen * light * light * (0.05 + 0.45 * glance);
      // (near white it gets lighter ever more slowly, as in a photo, and stays that colour)
      float most_ = max(0.001, max(paint.r, max(paint.g, paint.b)));
      paint = max(paint, 0.0) * (most_ < 0.8 ? 1.0 : (1.0 - 0.2 * exp((0.8 - most_) / 0.2)) / most_);
      col = mix(seen, paint, share);
    }
  }
  if (abs(uWallPick - wall) < 0.5 || uWallPick > ${ALL_WALLS - 1}.5) {
    // the chosen wall: a glow that goes as it was tapped, and one wall alone a thin line round it
    float rim = min(min(ahead, reach_ - ahead), min(at.y, uWallScale.z - at.y));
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
  return paintWall(seen, at, face, eye, -2.0);
}
`;

// The sheet behind the walls: each corner of it is so far along a wall and up it, a little behind the farthest the scan
// shows round there; the walls without paint fold away to nothing
const SHEET_VERTEX = `
precision highp float;
attribute vec3 aSheet;
uniform float uMaxY;
uniform sampler2D uWallPalette;
uniform sampler2D uWallMap;
uniform vec4 uWallAt[${PAINT_WALLS}];
uniform vec4 uWallBox[${PAINT_WALLS}];
uniform vec2 uWallTrim[${PAINT_WALLS}];
uniform vec3 uWallFlat[${PAINT_WALLS}];
uniform vec4 uWallScale;
uniform float uWallAny;
uniform float uWallSheets;
varying vec3 vAt;
varying vec2 vMap;
varying vec2 vInward;
varying float vSlot;
varying float vPlane;
void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vAt = vec3(0.0);
  vMap = vec2(0.0);
  vInward = vec2(0.0);
  vSlot = 0.0;
  vPlane = 0.0;
  // (only for who stands in the room: from above, where the walls are cut off at uMaxY, its rough edge would show; and
  // where the walls' flat pictures close the gaps there is no need of it)
  if (uWallSheets > 0.5 || uMaxY < 500.0 || uWallAny < 0.5 || uWallScale.x == 0.0 || aSheet.x > uWallScale.w - 0.5) return;
  int i = int(aSheet.x + 0.5);
  vSlot = abs(uWallBox[i].y) - 1.0;
  if (textureLod(uWallPalette, vec2((vSlot + 0.5) / ${PAINT_WALLS}.0, 0.25), 0.0).a < 0.5) return;
  vec2 size = vec2(uWallBox[i].x, uWallScale.z);
  float back_ = 1.0;
  for (int x = -1; x < 2; x++) for (int y = -1; y < 2; y++) {
    vec2 near_ = clamp(aSheet.yz + vec2(x, y) / vec2(${SHEET_ACROSS}.0, ${SHEET_UP}.0), 0.0, 1.0) * size;
    back_ = min(back_, textureLod(uWallMap, uWallBox[i].zw + near_ * uWallScale.xy, 0.0).b);
  }
  vInward = vec2(-uWallAt[i].w, uWallAt[i].z) * sign(uWallBox[i].y);
  vec2 place = vec2(clamp(aSheet.y * size.x, min(uWallTrim[i].x, 0.5 * size.x), max(size.x - uWallTrim[i].y, 0.5 * size.x)), aSheet.z * size.y);
  vMap = uWallBox[i].zw + place * uWallScale.xy;
  vPlane = uWallFlat[i].x + uWallFlat[i].y * place.x + uWallFlat[i].z * place.y;
  float stands = max((back_ * 2.0 - 1.0) * ${WALL_REACH.toFixed(2)}, vPlane - ${SHEET_OFF.toFixed(2)}) - ${SHEET_BEHIND.toFixed(2)};
  vec2 at = uWallAt[i].xy + uWallAt[i].zw * place.x + vInward * stands;
  vAt = vec3(at.x, place.y, at.y);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(vAt, 1.0);
}
`;

const SHEET_FRAGMENT = `
precision highp float;
uniform float uShowPaint;
varying vec3 vAt;
varying vec2 vMap;
varying vec2 vInward;
varying float vSlot;
varying float vPlane;
${WALL_PAINT_GLSL}
void main() {
  // (not where a door or window is, nor where something stands: it may stand in a recess; nor from outside the room)
  vec4 here = texture2D(uWallMap, vMap);
  if (uShowPaint < 0.5 || dot(cameraPosition.xz - vAt.xz, vInward) < 0.0 || here.a > 0.7 || here.g < 0.9 || abs((here.b * 2.0 - 1.0) * ${WALL_REACH.toFixed(2)} - vPlane) > ${SHEET_OFF.toFixed(2)}) discard;
  gl_FragColor = vec4(paintWall(vec3(0.0), vAt, vec3(0.0), cameraPosition, floor(vSlot + 0.5)), 1.0);
}
`;

/**
 * New paint behind the painted walls of a room: small gaps that the scan and the cloud's patches leave between them show
 * it, not the dark behind the room. One mesh for any room, placed by the shared uniforms; `own`: { uShowPaint, uMaxY }.
 */
export function createWallSheet(uniforms, own) {
  const corners = (SHEET_ACROSS + 1) * (SHEET_UP + 1);
  const at = new Float32Array(PAINT_WALLS * corners * 3);
  const index = new Uint16Array(PAINT_WALLS * SHEET_ACROSS * SHEET_UP * 6);
  let [a, t] = [0, 0];
  for (let wall = 0; wall < PAINT_WALLS; wall++) {
    for (let y = 0; y <= SHEET_UP; y++) {
      for (let x = 0; x <= SHEET_ACROSS; x++) {
        const k = a / 3;
        at.set([wall, x / SHEET_ACROSS, y / SHEET_UP], a);
        a += 3;
        if (x === SHEET_ACROSS || y === SHEET_UP) continue;
        index.set([k, k + 1, k + SHEET_ACROSS + 1, k + 1, k + SHEET_ACROSS + 2, k + SHEET_ACROSS + 1], t);
        t += 6;
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('aSheet', new THREE.BufferAttribute(at, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1000);
  const material = new THREE.ShaderMaterial({ uniforms: { ...uniforms, ...own }, vertexShader: SHEET_VERTEX, fragmentShader: SHEET_FRAGMENT, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1; // (after the room: next to all of it lies behind what is drawn already)
  mesh.raycast = () => {};
  mesh.userData = { isBackingShell: true };
  return mesh;
}

// A wall seen straight on: across the picture along it, up it, and nearer the farther it stands into the room
const FLAT_VERTEX = `
precision highp float;
uniform vec4 uWall;
uniform vec3 uFrame;
uniform float uDepths;
attribute vec3 aVertGain;
#ifdef PATCH
attribute vec4 aRect;
attribute float aSlot;
attribute float aOwn;
varying vec4 vRect;
uniform float uSlot;
#endif
varying vec2 vUv;
varying vec3 vGain;
varying float vFront;
varying float vFacing;
varying vec3 vAt;
varying float vSheet;
#if defined(SHEETS) && defined(PATCH)
${PATCH_SHEET_VERTEX_GLSL}
#elif defined(SHEETS)
${SHEET_GLSL}
#endif
void main() {
  vUv = uv;
  vAt = position;
  vSheet = 0.0;
#if defined(SHEETS) && defined(PATCH)
  ownSheet(position, aOwn);
#elif defined(SHEETS)
  vSheet = onSheet(position, normal.y);
#endif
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
  // (how far off things stand the scan tells: the flat picture only where it has nothing, and what else fills holes only
  // where that is open)
#ifdef SHEET
  if (uDepths > 0.5) gl_Position.z = 0.95;
#elif defined(SHEETS) && defined(PATCH)
  if (uDepths > 0.5) gl_Position.z = 0.97;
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
varying vec3 vAt;
varying float vSheet;
#if defined(SHEETS) && defined(PATCH)
${PATCH_ON_SHEET_GLSL}
#endif
#ifdef SHEET
uniform sampler2D uSheetMask;
uniform vec3 uSheetTold;
#endif
void main() {
  if (vFacing < 0.3 || abs(vFront) > ${WALL_REACH.toFixed(2)} || (vSheet > 0.0 && uDepths < 0.5)) discard;
#if defined(SHEETS) && defined(PATCH)
  if (patchOnSheet()) discard;
#endif
#ifdef SHEET
  if (texture2D(uSheetMask, vUv).r < uSheetTold.x * 0.5) discard;
#endif
  if (uDepths > 0.5) {
    float depth = floor((vFront / ${(WALL_REACH * 2).toFixed(2)} + 0.5) * 65535.0 + 0.5);
    float high = floor(depth / 256.0);
#ifdef PATCH
    gl_FragColor = vec4(high / 255.0, (depth - high * 256.0) / 255.0, 0.0, 1.0);
#else
    gl_FragColor = vec4(high / 255.0, (depth - high * 256.0) / 255.0, 1.0, 1.0);
#endif
#ifdef SHEET
    gl_FragColor.b = ${(SHEET_ALONE / 255).toFixed(5)};
#endif
    return;
  }
#ifdef PATCH
  gl_FragColor = vec4(texture2D(uMap, clamp(vUv, vRect.xy, vRect.zw)).rgb, 1.0);
#else
  gl_FragColor = vec4(clamp(texture2D(uMap, vUv).rgb * vGain, 0.0, 1.0), 1.0);
#endif
#ifdef SHEET
  gl_FragColor.a = ${(SHEET_SEEN / 255).toFixed(5)};
#endif
}
`;

// The ceiling, seen from below and laid flat: across the picture along x, up it along z; its height in alpha
const ABOVE_VERTEX = `
precision highp float;
uniform vec4 uBox;
attribute vec3 aVertGain;
varying vec2 vUv;
varying vec3 vGain;
varying vec2 vHow;
varying float vSheet;
#ifdef SHEETS
${SHEET_GLSL}
#endif
void main() {
  vUv = uv;
  vSheet = 0.0;
#ifdef SHEETS
  vSheet = onSheet(position, normal.y);
#endif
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
varying float vSheet;
void main() {
  if (vSheet > 0.0 || vHow.x < uLevel.x || vHow.x > uLevel.y || vHow.y * uLevel.z < 0.6) discard;
  gl_FragColor = vec4(clamp(texture2D(uMap, vUv).rgb * vGain, 0.0, 1.0), (128.0 + 127.0 * (vHow.x - uLevel.x) / (uLevel.y - uLevel.x)) / 255.0);
}
`;
/** The ceiling is looked at in cells this wide (m), and this far below and above its height. */
const ABOVE_CELL = 0.04;
const CEILING_NEAR = [-0.3, 0.4];

/** Draws `scene` into a part of `target` and reads it back (RGBA, rows bottom first). */
export function drawn(renderer, scene, camera, target, { x, y, w, h }) {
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

export const flatTarget = (w, h) => {
  const target = new THREE.WebGLRenderTarget(w, h, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true, stencilBuffer: false });
  target.scissorTest = true;
  return target;
};

/** What a part of the room needs in its material besides: a flat sheet, or what is not drawn since there are such. */
const besideSheets = (part, sheets) => (sheets ? { defines: part.sheet ? { SHEET: 1 } : { SHEETS: 1 }, uniforms: sheets.uniforms } : { defines: {}, uniforms: {} });

/** The scan's ceiling along each wall (core/ceilingLine.js). */
function ceilingOf(renderer, scan, frames, height, sheets) {
  const [xs, zs] = [frames.map(f => f.x), frames.map(f => f.z)];
  const [minX, minZ] = [Math.min(...xs), Math.min(...zs)];
  const w = Math.max(4, Math.min(512, Math.ceil((Math.max(...xs) - minX) / ABOVE_CELL)));
  const h = Math.max(4, Math.min(512, Math.ceil((Math.max(...zs) - minZ) / ABOVE_CELL)));
  const scene = new THREE.Scene();
  const box = { value: new THREE.Vector4(minX, minZ, w * ABOVE_CELL, h * ABOVE_CELL) };
  const level = { value: new THREE.Vector3() };
  const materials = [];
  for (const part of scan) {
    const { geometry, texture } = part;
    if (!texture || !geometry.index?.count) continue;
    const { defines, uniforms } = besideSheets(part, sheets);
    const material = new THREE.ShaderMaterial({ defines, uniforms: { ...uniforms, uMap: { value: texture }, uBox: box, uLevel: level }, vertexShader: ABOVE_VERTEX, fragmentShader: ABOVE_FRAGMENT, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
    materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
  const target = flatTarget(w, h);
  try {
    level.value.set(height + CEILING_NEAR[0], height + CEILING_NEAR[1], -1);
    const data = drawn(renderer, scene, new THREE.Camera(), target, { x: 0, y: 0, w, h });
    return ceilingLine({ data, w, h, minX, minZ, cell: ABOVE_CELL, low: CEILING_NEAR[0], high: CEILING_NEAR[1] }, frames);
  } finally {
    target.dispose();
    for (const material of materials) material.dispose();
  }
}

/** Each photo is read back this small (pixels a side): enough for the light it throws. */
const PHOTO_SMALL = 128;

/** The photos of `textures`, small ([{ data: RGBA, w, h }], rows as in their uv), in steps. */
function* smallPhotos(renderer, textures) {
  const target = flatTarget(PHOTO_SMALL, PHOTO_SMALL);
  const material = new THREE.ShaderMaterial({ uniforms: { uMap: { value: null } }, vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: 'precision highp float; uniform sampler2D uMap; varying vec2 vUv; void main() { gl_FragColor = texture2D(uMap, vUv); }', depthTest: false, depthWrite: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene().add(mesh);
  const photos = new Map();
  try {
    for (const texture of textures) {
      if (!texture || photos.has(texture)) continue;
      material.uniforms.uMap.value = texture;
      photos.set(texture, { data: drawn(renderer, scene, new THREE.Camera(), target, { x: 0, y: 0, w: PHOTO_SMALL, h: PHOTO_SMALL }), w: PHOTO_SMALL, h: PHOTO_SMALL });
      yield;
    }
  } finally {
    target.dispose();
    material.dispose();
    mesh.geometry.dispose();
  }
  return photos;
}

/**
 * What wallGlowSteps needs of the room, in steps. `sections`: [{ positions, uvs, vertGains, indices, textures, page }] of
 * all the photo sections, furniture too (`page`: each corner's texture, or null: the first); `found`: the scan's pieces
 * (segmentScanObjects), or null.
 */
export function* roomForGlow(renderer, sections, found, paint, frames, height) {
  const photos = yield* smallPhotos(renderer, sections.flatMap(s => s.textures));
  const owners = sections.map(s => new Uint8Array(s.indices.length / 3));
  const ids = [null];
  for (const id of found?.triangles.keys() || []) {
    ids.push(id);
    for (const parts of [found.triangles, found.loose, found.extra]) {
      for (const { chunk, triangles } of parts?.get(id) || []) if (owners[chunk]) for (const t of triangles) owners[chunk][t] = Math.min(255, ids.length - 1);
    }
  }
  yield;
  const parts = sections.map((s, i) => ({ positions: s.positions, uvs: s.uvs, gains: s.vertGains, indices: s.indices, page: s.page, owner: owners[i], pictures: s.textures.map(texture => photos.get(texture)) }));
  const blocks = yield* roomBlocks(parts, frames, paint.layout, paint, height);
  return { ...blocks, pieces: new Map([...blocks.pieces].map(([n, bits]) => [ids[n], bits])) };
}

/** Where each of the scan's pieces stands now, for wallGlowSteps: `items` those in the room (one not in it is gone). */
export const glowPlaces = items => new Map(items.filter(item => item.scanSourceId !== undefined && !item.stored).map(item => [
  item.scanSourceId,
  item.scanOrigin && isMovedFromScan(item) ? { x: item.position.x, z: item.position.z, turn: item.rotation - item.scanOrigin.rotation, fromX: item.scanOrigin.x, fromZ: item.scanOrigin.z } : null
]));

/** A photo's middle grey is not its white: paint in the usual light shows this share of its colour, in the brightest at
 * most so much (log) more than all of it. Deep shade is lighter to the eye than it is: at most so much (log) darker. */
const GLOW_LEVEL = 0.8;
const GLOW_MOST = 0.16;
const GLOW_LEAST = 0.9;
const glowShown = glow => {
  const light = Math.log(glow * GLOW_LEVEL);
  return Math.exp(light < 0 ? -GLOW_LEAST * (1 - Math.exp(light / GLOW_LEAST)) : GLOW_MOST * (1 - Math.exp(-light / GLOW_MOST)));
};

/** The light on the walls as the room stands (`places`: glowPlaces), put into `paint` in steps. `room`: roomForGlow's. */
export function* wallGlowSteps(paint, room, frames, height, places) {
  const { layout, data, old } = paint;
  const walls = yield* wallGlow(room, frames, layout, paint, height, places);
  if (!walls) return;
  paint.shade ||= Uint8Array.from({ length: data.length / 4 }, (_, i) => data[i * 4]);
  const { width } = layout;
  const small = old.image;
  const now = data.slice();
  const tints = small.data.slice();
  const to = [0, 0, 0];
  for (const [i, { x: left, y: low, w, h }] of layout.tiles.entries()) {
    for (let y = -WALL_GAP; y < h + WALL_GAP; y++) {
      if (y % 12 === 11) yield;
      for (let x = -WALL_GAP; x < w + WALL_GAP; x++) {
        const k = (low + y) * width + left + x;
        if (left + x < 0 || left + x >= width || k < 0 || k >= paint.shade.length) continue;
        glowAt(walls[i], (x + 0.5) / w, (y + 0.5) / h, to);
        now[k * 4] = Math.min(255, Math.round(paint.shade[k] * glowShown(to[0])));
      }
    }
    for (let y = Math.floor(low / COLOUR_BLOCK); y < (low + h / 2) / COLOUR_BLOCK; y++) {
      for (let x = Math.floor(left / COLOUR_BLOCK); x < Math.min(small.width, (left + w) / COLOUR_BLOCK); x++) {
        glowAt(walls[i], ((x + 0.5) * COLOUR_BLOCK - left) / w, ((y + 0.5) * COLOUR_BLOCK - low) * 2 / h, to);
        const o = ((y + small.height / 2) * small.width + x) * 4;
        tints[o] = Math.round(128 * to[1]);
        tints[o + 2] = Math.round(128 * to[2]);
      }
    }
    yield;
  }
  data.set(now);
  small.data.set(tints);
  paint.texture.needsUpdate = true;
  old.needsUpdate = true;
}

/**
 * The walls' map for one room, in steps. `scan`: [{ geometry, texture }] of the room's photo sections as they show (no
 * furniture), `patches`: the same of the cloud's patches; `openings`: see openingsOn; `crisp`: the crisp furniture's file as
 * read, if any; `sheets`: { geometry, texture, uniforms } of the flat walls (flatSheetMesh.js), if any. Returns { texture, smudges, old, oldScale, layout, data, ends, flat, bright, sheets }.
 */
export function* wallPaintSteps(renderer, scanned, patches, allFrames, height, openings, crisp, sheets) {
  const scan = sheets ? [...scanned, { geometry: sheets.geometry, texture: sheets.texture, sheet: true }] : scanned;
  const frames = allFrames.slice(0, PAINT_WALLS);
  const layout = wallLayout(frames, height);
  const ceiling = ceilingOf(renderer, scan, frames, height, sheets);
  yield;
  const target = flatTarget(layout.width, layout.height);
  const scene = new THREE.Scene();
  const wall = { value: new THREE.Vector4() };
  const frame = { value: new THREE.Vector3() };
  const slot = { value: 0 };
  const depths = { value: 0 };
  const materials = [];
  const add = (part, isPatch) => {
    const { geometry, texture } = part;
    if (!texture || !geometry.index?.count) return;
    const { defines, uniforms } = besideSheets(part, sheets);
    const material = new THREE.ShaderMaterial({
      defines: isPatch ? { ...defines, PATCH: 1 } : defines,
      uniforms: { ...uniforms, uMap: { value: texture }, uWall: wall, uFrame: frame, uSlot: slot, uDepths: depths },
      vertexShader: FLAT_VERTEX,
      fragmentShader: FLAT_FRAGMENT,
      side: THREE.DoubleSide
    });
    materials.push(material);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    // (what the flat pictures stand in for is not drawn in the room, but it tells how far off things stand)
    const { whole } = geometry.userData;
    if (whole) {
      let count;
      mesh.onBeforeRender = () => {
        ({ count } = geometry.drawRange);
        geometry.drawRange.count = whole;
      };
      mesh.onAfterRender = () => {
        geometry.drawRange.count = count;
      };
    }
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
  // (a graphics side that cannot draw this says nothing)
  if (!pixels.some(v => v > 0)) throw new Error('the walls came out empty');
  const map = yield* wallPaintMap(pixels, places, layout, openingsOn(frames, openings), ceiling, outerCorners(frames));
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
  return { texture, smudges, old, oldScale, layout, data: map.data, ends: map.ends, flat: map.flat, bright: map.bright, sheets: !!sheets };
}
