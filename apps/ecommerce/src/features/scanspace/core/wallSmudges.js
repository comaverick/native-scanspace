import { dropSpecks, grow, WALL_PIXEL, WALL_REACH } from './wallPaint.js';

/**
 * Smudges of the old wall among the crisp furniture's specks. Before the wall as it was nobody sees them; before new
 * paint they would be a pale fringe round the piece. A speck close to a wall and in its old colour is one when it lies
 * outside the piece's own outline, seen straight at the wall: a pale screen in its dark frame is the piece's. So are
 * specks of any colour that float beside the piece, no part of it, and those that lie right on the wall behind it.
 */

/** Specks a row of the packed file (see readPackedSplats). */
export const SPECK_ROW = 1024;
/** How far (m) before the wall a smudge can be. */
const FAR = 0.5;
/** This near (m) the wall's surface lies the old wall itself, its shade too, when half of the piece stands off it by more than OFF. */
const ON_WALL = 0.04;
const OFF = 0.1;
/** Gaps in a piece's outline up to twice this (pixels) are closed; its rim, so wide, may be smudged itself. */
const CLOSE = 2;
const RIM = 1;
/** A pixel is the piece's when this many of its specks are for each one like the wall. */
const MOST = 1;
/** Of the pale specks round a smudge (VOTE pixels each way) this share has the wall's very colour. */
const VOTE = 2;
const VERY = 0.45;
/** A fringe is a band: a patch wider than twice this (pixels) is a pale thing itself, and stays; so does one over BAND_CLOSE
 * that stands off the wall where its specks lie close, so many a pixel: a bottle, a bag, a laptop's lid. */
const BAND = 5;
const BAND_CLOSE = 1;
const CLOSELY = 2.5;
/** Pale specks of another colour than the wall's that fill a patch wider than twice this (pixels) are a thing: a bright screen. */
const PALE_THING = 2;
/** Fainter specks (opacity, of 255) say nothing about the outline. */
const FAINT = 70;
/** A part of a piece smaller than this (pixels: 0.016 m2) that touches nothing else of it is loose specks. */
const LEAST_PART = 40;
/** A speck in the wall's very colour at a piece's edge is one when it reaches (so many sigma) out of the outline. */
const REACH = 1.5;

const slope = (from, to, v) => {
  const t = Math.max(0, Math.min(1, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * In steps: one byte a speck, whole rows of SPECK_ROW, 255 for a smudge. `packed`: readPackedSplats'; `frames`, `layout`:
 * the walls and their places in the map; `map`: wallPaintMap's.
 */
export function* wallSmudges({ n, ids, box, words }, frames, layout, map) {
  const smudge = new Uint8Array(Math.max(1, Math.ceil(n / SPECK_ROW)) * SPECK_ROW);
  const places = new Uint16Array(words.buffer, words.byteOffset, n * 16);
  const bytes = new Uint8Array(words.buffer, words.byteOffset, n * 32);
  const { old } = map;
  const shrink = map.width / old.width;
  // per piece and wall: the pixels of what is clearly not like the wall; the other specks, their pixels, and whether they have its very colour
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    if (i % 2000 === 1999) yield;
    const alpha = bytes[i * 32 + 11];
    if (alpha < 8) continue;
    const x = box[0] + places[i * 16] / 65535 * box[3];
    const y = box[1] + places[i * 16 + 1] / 65535 * box[4];
    const z = box[2] + places[i * 16 + 2] / 65535 * box[5];
    let wall = -1;
    let nearest = FAR;
    let [px, py] = [0, 0];
    for (let w = 0; w < layout.tiles.length; w++) {
      const f = frames[w];
      const along = (x - f.x) * f.ux + (z - f.z) * f.uz;
      if (along < 0 || along > f.length) continue;
      const front = (x - f.x) * f.nx + (z - f.z) * f.nz;
      if (Math.abs(front) > WALL_REACH + FAR) continue;
      const tile = layout.tiles[w];
      const u = tile.x + Math.min(tile.w - 1, Math.floor(along / WALL_PIXEL));
      const v = tile.y + Math.max(0, Math.min(tile.h - 1, Math.floor(y / WALL_PIXEL)));
      const gap = Math.abs(front - (map.data[(v * map.width + u) * 4 + 2] / 255 * 2 - 1) * WALL_REACH);
      if (gap < nearest) {
        nearest = gap;
        wall = w;
        px = u - tile.x;
        py = v - tile.y;
      }
    }
    if (wall < 0) continue;
    const tile = layout.tiles[wall];
    const o = (Math.min(old.height - 1, Math.floor((py + tile.y) / shrink)) * old.width + Math.min(old.width - 1, Math.floor((px + tile.x) / shrink))) * 4;
    const [red, blue, tone] = [old.data[o] / 255, old.data[o + 1] / 255, (old.data[o + 2] / 255 - 1) * 4];
    const [r, g, b] = [bytes[i * 32 + 8], bytes[i * 32 + 9], bytes[i * 32 + 10]];
    const all = r + g + b + 1;
    const hue = Math.abs(r / all - red) + Math.abs(b / all - blue);
    const lighter = Math.log(Math.max(0.035, (0.299 * r + 0.587 * g + 0.114 * b) / 255)) - tone;
    // (a wall of a colour of its own is told from furniture more easily than a grey one)
    const own = slope(0.04, 0.09, Math.abs(red - 1 / 3) + Math.abs(blue - 1 / 3) + Math.abs(red + blue - 2 / 3));
    const unlike = hue > 0.12 + 0.08 * own || lighter < -0.6 || lighter > 1.3;
    const very = hue < 0.03 + 0.02 * own && Math.abs(lighter) < 0.4;
    const key = bytes[i * 32 + 6] * 64 + wall;
    let group = groups.get(key);
    if (!group) groups.set(key, group = { wall, shape: [], pale: [], rest: [], on: [], far: 0, count: 0 });
    group.count++;
    if (nearest > OFF) group.far++;
    else if (nearest < ON_WALL) group.on.push(i);
    if (!unlike) group.pale.push(i, py * tile.w + px, very ? 1 : 0, nearest > OFF ? 1 : 0);
    else {
      if (alpha >= FAINT) group.shape.push(py * tile.w + px);
      group.rest.push(i, py * tile.w + px);
    }
  }
  for (const { wall, shape, pale, rest, on, far, count } of groups.values()) {
    if (far > count / 2) for (const i of on) smudge[i] = 255;
    const { w, h } = layout.tiles[wall];
    const all = new Uint16Array(w * h);
    const very = new Uint16Array(w * h);
    const off = new Uint16Array(w * h);
    for (let k = 0; k < pale.length; k += 4) {
      if (smudge[pale[k]]) continue;
      all[pale[k + 1]]++;
      very[pale[k + 1]] += pale[k + 2];
      off[pale[k + 1]] += pale[k + 3];
    }
    const { inside, parts } = yield* outlineOf(shape, all, w, h);
    for (let k = 0; k < rest.length; k += 2) if (!parts[rest[k + 1]]) smudge[rest[k]] = 255;
    yield;
    if (!pale.length) continue;
    const cells = new Uint8Array(w * h);
    const seen = new Uint8Array(w * h);
    let since = 0;
    for (let k = 0; k < pale.length; k += 4) {
      const at = pale[k + 1];
      if (inside[at] || seen[at]) continue;
      seen[at] = 1;
      let [some, most] = [0, 0];
      const x = at % w;
      const y = (at - x) / w;
      for (let q = Math.max(0, y - VOTE); q <= Math.min(h - 1, y + VOTE); q++) {
        for (let i = Math.max(0, x - VOTE); i <= Math.min(w - 1, x + VOTE); i++) {
          some += very[q * w + i];
          most += all[q * w + i];
        }
      }
      if (some >= most * VERY) cells[at] = 1;
      if (++since % 400 === 0) yield;
    }
    // (specks leave single pixels empty: closed first, or no patch would look wide)
    const whole = yield* grow(yield* grow(cells, w, h, 1), w, h, 1, 0);
    const wide = yield* grow(yield* grow(whole, w, h, BAND, 0), w, h, 2 * BAND);
    const close = yield* closeThings(off, w, h);
    dropFloating(close, parts, very, all, w, h);
    const thing = yield* paleThings(all, whole, w, h);
    for (let k = 0; k < pale.length; k += 4) {
      const [i, at] = [pale[k], pale[k + 1]];
      const own = pale[k + 3] && close[at];
      if (cells[at] && !wide[at] && !own) smudge[i] = 255;
      else if (inside[at]) {
        const s = pale[k + 2] ? Math.round(spread(places, i, frames[wall]) / WALL_PIXEL * REACH) : 0;
        if (!s) continue;
        const x = at % w;
        const y = (at - x) / w;
        let out = 0;
        for (const [dx, dy] of [[-s, 0], [s, 0], [0, -s], [0, s]]) if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h || !inside[(y + dy) * w + x + dx]) out++;
        if (out > 1) smudge[i] = 255;
      } else if (!parts[at] && !wide[at] && !thing[at] && !own) smudge[i] = 255;
    }
    yield;
  }
  return smudge;
}

/** The pixels of pale things whatever their colour: patches more than a pixel or two wide whose specks (`all`, a pixel) lie close. */
function* closeThings(all, w, h) {
  const cells = Uint8Array.from(all, count => (count ? 1 : 0));
  const whole = yield* grow(yield* grow(cells, w, h, 1), w, h, 1, 0);
  const thick = yield* grow(yield* grow(whole, w, h, BAND_CLOSE, 0), w, h, BAND_CLOSE);
  const out = new Uint8Array(w * h);
  // (close round each pixel, not all in all: a thing's own fringe is none)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const k = y * w + x;
      if (!thick[k]) continue;
      let sum = 0;
      for (let r = -w; r <= w; r += w) sum += all[k + r - 1] + all[k + r] + all[k + r + 1];
      if (sum >= CLOSELY * 9) out[k] = 1;
    }
    if (y % 40 === 39) yield;
  }
  yield* dropSpecks(out, w, h, 1, LEAST_PART / 4);
  return yield* grow(out, w, h, 1);
}

/** Takes out of `close` the patches in the wall's very colour that touch none of the piece's `parts`: the old wall, floating. */
function dropFloating(close, parts, very, all, w, h) {
  const seen = new Uint8Array(w * h);
  for (let from = 0; from < w * h; from++) {
    if (!close[from] || seen[from]) continue;
    seen[from] = 1;
    const patch = [from];
    let [touches, some, most] = [false, 0, 0];
    for (let i = 0; i < patch.length; i++) {
      const k = patch[i];
      if (parts[k]) touches = true;
      some += very[k];
      most += all[k];
      const x = k % w;
      for (const to of [x > 0 ? k - 1 : k, x < w - 1 ? k + 1 : k, k - w, k + w]) {
        if (!close[to] || seen[to]) continue;
        seen[to] = 1;
        patch.push(to);
      }
    }
    if (!touches && some >= most * VERY) for (const k of patch) close[k] = 0;
  }
}

/** The pixels of pale things: where specks (`all`, a pixel) lie close and are not `like` the wall. */
function* paleThings(all, like, w, h) {
  const cells = Uint8Array.from(all, (count, k) => (count && !like[k] ? 1 : 0));
  const whole = yield* grow(yield* grow(cells, w, h, 1), w, h, 1, 0);
  const thick = yield* grow(yield* grow(whole, w, h, PALE_THING, 0), w, h, PALE_THING + 1);
  yield* dropSpecks(thick, w, h, 1, LEAST_PART);
  return thick;
}

/** A half-precision number from its 16 bits. */
const half = v => {
  const e = (v >> 10) & 31;
  return (v & 32768 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + (v & 1023) / 1024) : (v & 1023) / 1024 * 2 ** -14);
};

/** How wide (m, one sigma) speck i is along a wall, or up it if that is less: its covariance (cm2) is xx xy | xz yy | yz zz. */
function spread(places, i, { ux, uz }) {
  const [xx, , xz, yy, , zz] = [6, 7, 8, 9, 10, 11].map(k => half(places[i * 16 + k]));
  return Math.sqrt(Math.max(0, Math.min(ux * ux * xx + 2 * ux * uz * xz + uz * uz * zz, yy))) / 100;
}

/**
 * `inside`: 1 for each pixel that is the piece's: what cannot be reached from outside over pixels that are empty or where most
 * specks are `pale` (their number a pixel). A frame of `shape` (pixels of specks unlike it), a pixel wide, is enough to
 * keep what is in it. `parts`: 1 for each pixel of its parts and right beside them, without the smallest.
 */
function* outlineOf(shape, pale, w, h) {
  const count = new Uint16Array(w * h);
  for (const k of shape) count[k]++;
  // (single specks far from the rest are none of it: a pixel counts with others round it)
  let cells = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const k = y * w + x;
      if (!count[k] || count[k] < pale[k] * MOST) continue;
      let some = 0;
      for (let r = -w; r <= w; r += w) some += count[k + r - 1] + count[k + r] + count[k + r + 1];
      if (some >= 3) cells[k] = 1;
    }
    if (y % 40 === 39) yield;
  }
  cells = yield* grow(yield* grow(cells, w, h, CLOSE), w, h, CLOSE, 0);
  yield* dropSpecks(cells, w, h, 1, LEAST_PART);
  const list = [];
  const inside = new Uint8Array(w * h).fill(1);
  const reach = k => {
    if (!inside[k] || cells[k]) return;
    inside[k] = 0;
    list.push(k);
  };
  for (let x = 0; x < w; x++) {
    reach(x);
    reach((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    reach(y * w);
    reach(y * w + w - 1);
  }
  let since = 0;
  while (list.length) {
    const k = list.pop();
    const x = k % w;
    if (x > 0) reach(k - 1);
    if (x < w - 1) reach(k + 1);
    if (k >= w) reach(k - w);
    if (k < w * (h - 1)) reach(k + w);
    if (++since % 6000 === 0) yield;
  }
  const parts = yield* grow(inside, w, h, RIM + 1);
  return { inside: yield* grow(inside, w, h, RIM, 0), parts };
}
