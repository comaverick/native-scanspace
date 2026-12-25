/**
 * New paint on a scanned room's walls. Each wall is looked at straight on, as a flat picture (WALL_PIXEL a pixel) of what
 * the scan and the cloud's patches show there and how far in front of the room's outline it stands. From that picture:
 * - its light: what is left of its brightness once every step in colour is taken out (old paint, stains, a door's edge
 *   are steps; a lamp's glow and a dim corner change slowly), so a wall that was half black and half grey comes out in
 *   one new colour under the room's own light. How light it is as a whole, beside the other walls, the ceiling tells
 *   (roomLight.js): a hallway's walls stay dim, those round a lamp bright;
 * - which of it is wall: not what hangs on it or stands before it.
 * The scan and the patches are both painted from it, so they always match. Same rules for every room.
 */

/** Size of a wall picture's pixel (m), and how far from the outline (m) it reaches, both ways (a window's bay is deep). */
export const WALL_PIXEL = 0.02;
export const WALL_REACH = 0.8;
/** Pixels between two walls in the picture of all. */
export const WALL_GAP = 2;

/**
 * Each wall's own frame: along (ux, uz) from its start, (nx, nz) into the room. `slot`: which of the room's walls
 * (`base`, the outline its colours are kept for) it is. `polygon` may be the outline as scanned, with an inner corner the
 * room's own outline does not have: an inner wall goes with the wall that faces the same way behind it.
 */
export function wallFrames(polygon, base = polygon) {
  const own = framesOf(base).map((f, slot) => ({ ...f, slot }));
  if (polygon === base) return own;
  return framesOf(polygon).map(f => {
    let slot = 0;
    let nearest = Infinity;
    for (const g of own) {
      const x = f.x + f.ux * f.length / 2 - g.x;
      const z = f.z + f.uz * f.length / 2 - g.z;
      const along = x * g.ux + z * g.uz;
      const far = Math.abs(x * g.nx + z * g.nz) + 2 * Math.max(0, -along, along - g.length) + (f.nx * g.nx + f.nz * g.nz > 0.8 ? 0 : 100);
      if (far < nearest) {
        nearest = far;
        slot = g.slot;
      }
    }
    return { ...f, slot };
  });
}

function framesOf(polygon) {
  let area = 0;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    area += a.x * b.z - b.x * a.z;
  });
  const side = area >= 0 ? 1 : -1;
  return polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    const length = Math.max(0.01, Math.hypot(b.x - a.x, b.z - a.z));
    const ux = (b.x - a.x) / length;
    const uz = (b.z - a.z) / length;
    return { x: a.x, z: a.z, ux, uz, nx: -uz * side, nz: ux * side, length };
  });
}

/**
 * The doors, windows and curtains the cloud knew in the photos ([{ kind, a: [x, z], b: [x, z], low, high }], on the wall's
 * line) as they lie on `frames`: [{ wall, kind, from, to, low, high }] in metres along and up.
 */
export function openingsOn(frames, openings) {
  const found = [];
  for (const { kind, a, b, low, high } of openings || []) {
    frames.forEach((f, wall) => {
      const [s, t] = [a, b].map(([x, z]) => (x - f.x) * f.ux + (z - f.z) * f.uz);
      const front = Math.max(...[a, b].map(([x, z]) => Math.abs((x - f.x) * f.nx + (z - f.z) * f.nz)));
      // (the same way along: not the back of another wall)
      if (front < 0.35 && t - s > 0.9 * Math.hypot(b[0] - a[0], b[1] - a[1]) && t > 0 && s < f.length) found.push({ wall, kind, from: s, to: t, low, high });
    });
  }
  return found;
}

/** Where each wall lies in the picture of all: one above the other. { width, height, tiles: [{ x, y, w, h }] } */
export function wallLayout(frames, height) {
  const h = Math.max(8, Math.round(height / WALL_PIXEL));
  let y = WALL_GAP;
  let width = 8;
  const tiles = frames.map(frame => {
    const w = Math.max(4, Math.round(frame.length / WALL_PIXEL));
    const tile = { x: WALL_GAP, y, w, h };
    y += h + WALL_GAP;
    width = Math.max(width, w + WALL_GAP * 2);
    return tile;
  });
  return { width, height: y, tiles };
}

/** Block (pixels) the wall's surface and light are worked out in. */
const SURFACE_BLOCK = 6;
const LIGHT_BLOCK = 2;
/** A thing's front stands this far off the wall (m); steps in depth larger than JUMP (m a pixel) part it from the wall. */
const THING_OFF = 0.06;
const THING_IN = 0.1;
const JUMP = 0.018;
/** Change of brightness (log, a light block) that is a change of colour, not of light. */
const EDGE = 0.05;
export const DARKEST = 0.035;

/** The value `share` of the way through the counted `values` (`count` of them). */
function shareOf(values, count, share) {
  if (!count) return NaN;
  const some = values.subarray(0, count).sort();
  return some[Math.min(count - 1, Math.floor(count * share))];
}

/** Cells without a value (NaN) take the mean of their neighbours, a ring at a time. */
function fillIn(cells, w, h, rest = 0) {
  for (let pass = 0; pass < w + h; pass++) {
    const next = cells.slice();
    let missing = 0;
    let got = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!Number.isNaN(cells[y * w + x])) continue;
        let sum = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h) continue;
            const v = cells[(y + dy) * w + x + dx];
            if (!Number.isNaN(v)) {
              sum += v;
              n++;
            }
          }
        }
        if (n) {
          next[y * w + x] = sum / n;
          got++;
        } else missing++;
      }
    }
    cells.set(next);
    if (!missing || !got) break;
  }
  for (let k = 0; k < cells.length; k++) if (Number.isNaN(cells[k])) cells[k] = rest;
  return cells;
}

/** `cells` (0, 1, or NaN: not known) with each unknown one as most of those next to it are, from the known ones on. */
function* fillNear(cells, w, h) {
  const out = new Uint8Array(w * h);
  const known = new Uint8Array(w * h);
  let edge = [];
  for (let k = 0; k < w * h; k++) {
    if (Number.isNaN(cells[k])) continue;
    known[k] = 1;
    out[k] = cells[k] > 0.5 ? 1 : 0;
  }
  yield;
  const each = (k, what) => {
    const x = k % w;
    if (x > 0) what(k - 1);
    if (x < w - 1) what(k + 1);
    if (k >= w) what(k - w);
    if (k < w * (h - 1)) what(k + w);
  };
  for (let k = 0; k < w * h; k++) {
    if (known[k]) continue;
    let near = false;
    each(k, n => { near ||= known[n] === 1; });
    if (near) edge.push(k);
    if (k % 12000 === 11999) yield;
  }
  let since = 0;
  while (edge.length) {
    // (a ring at a time, all of it from the ring before)
    const values = [];
    for (const k of edge) {
      let sum = 0;
      let n = 0;
      each(k, m => {
        if (known[m] !== 1) return;
        sum += out[m];
        n++;
      });
      values.push(sum * 2 > n ? 1 : 0);
    }
    edge.forEach((k, i) => {
      known[k] = 1;
      out[k] = values[i];
    });
    const next = [];
    for (const k of edge) {
      each(k, m => {
        if (known[m]) return;
        known[m] = 2;
        next.push(m);
      });
    }
    since += edge.length;
    if (since > 3000) {
      since = 0;
      yield;
    }
    edge = next;
  }
  return out;
}

/** Blurred by a running mean of 2r + 1, both ways, twice. */
function* soften(cells, w, h, r) {
  let from = cells;
  for (let pass = 0; pass < 4; pass++) {
    const across = pass % 2 === 0;
    const n = across ? w : h;
    const lines = across ? h : w;
    const step = across ? 1 : w;
    const to = new Float32Array(cells.length);
    for (let line = 0; line < lines; line++) {
      const start = across ? line * w : line;
      let sum = 0;
      if (line * n % 12000 > 12000 - n) yield;
      for (let k = -r; k <= r; k++) sum += from[start + Math.min(n - 1, Math.max(0, k)) * step];
      for (let k = 0; k < n; k++) {
        to[start + k * step] = sum / (2 * r + 1);
        sum += from[start + Math.min(n - 1, k + r + 1) * step] - from[start + Math.max(0, k - r) * step];
      }
    }
    from = to;
  }
  return from;
}

/** A row of values read between two of them. */
function alongAt(values, at) {
  const x = Math.max(0, Math.min(values.length - 1, at));
  const i = Math.min(values.length - 2, Math.floor(x));
  return values[i] + (values[i + 1] - values[i]) * (x - i);
}

/** A cell grid read between its cells' middles. */
function between(cells, w, h, fx, fy) {
  const x = Math.max(0, Math.min(w - 1, fx));
  const y = Math.max(0, Math.min(h - 1, fy));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  return (cells[y0 * w + x0] * (1 - tx) + cells[y0 * w + x1] * tx) * (1 - ty) + (cells[y1 * w + x0] * (1 - tx) + cells[y1 * w + x1] * tx) * ty;
}

/** Depths (m) that count as one when the wall's own is looked for, and how much the whole wall's says about a spot. */
const DEPTH_BIN = 0.04;
const WHOLE_COUNTS = 0.45;

/** The wall's own surface: how far (m) in front of the outline it lies, in blocks, behind whatever stands before it. */
function* wallSurface(depth, w, h) {
  const b = SURFACE_BLOCK;
  const bw = Math.ceil(w / b);
  const bh = Math.ceil(h / b);
  const cells = new Float32Array(bw * bh).fill(NaN);
  const some = new Float32Array(b * b);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let n = 0;
      for (let r = y * b; r < Math.min(h, y * b + b); r++) {
        for (let i = x * b; i < Math.min(w, x * b + b); i++) {
          const d = depth[r * w + i];
          if (!Number.isNaN(d)) some[n++] = d;
        }
      }
      if (n >= 6) cells[y * bw + x] = shareOf(some, n, 0.4);
    }
  }
  yield;
  // where most of it lies, over about a metre each way: the wall may stand behind a cupboard or before a window's bay.
  // How deep most of the whole wall lies counts too, where things hide much of it
  const reach = 5;
  const bins = Math.ceil(2 * WALL_REACH / DEPTH_BIN);
  const binOf = d => Math.max(0, Math.min(bins - 1, Math.floor((d + WALL_REACH) / DEPTH_BIN)));
  const whole = new Float32Array(bins);
  let seen = 0;
  for (const d of cells) {
    if (Number.isNaN(d)) continue;
    whole[binOf(d)]++;
    seen++;
  }
  const count = new Float32Array(bins);
  const near = (list, k) => list[k] + ((list[k - 1] || 0) + (list[k + 1] || 0)) * 0.8;
  const surface = new Float32Array(bw * bh).fill(NaN);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const [y0, y1, x0, x1] = [Math.max(0, y - reach), Math.min(bh - 1, y + reach), Math.max(0, x - reach), Math.min(bw - 1, x + reach)];
      let n = 0;
      count.fill(0);
      for (let r = y0; r <= y1; r++) {
        for (let i = x0; i <= x1; i++) {
          const d = cells[r * bw + i];
          if (Number.isNaN(d)) continue;
          count[binOf(d)]++;
          n++;
        }
      }
      if (n < 8) continue;
      let best = 0;
      let most = -1;
      for (let k = 0; k < bins; k++) {
        if (!count[k]) continue;
        const score = near(count, k) / n + WHOLE_COUNTS * near(whole, k) / seen;
        if (score > most) {
          most = score;
          best = k;
        }
      }
      const middle = (best + 0.5) * DEPTH_BIN - WALL_REACH;
      let sum = 0;
      let own = 0;
      for (let r = y0; r <= y1; r++) {
        for (let i = x0; i <= x1; i++) {
          const d = cells[r * bw + i];
          if (!(Math.abs(d - middle) < DEPTH_BIN * 1.25)) continue;
          sum += d;
          own++;
        }
      }
      surface[y * bw + x] = sum / own;
    }
    if (y % 2) yield;
  }
  return { cells: yield* soften(fillIn(surface, bw, bh), bw, bh, 1), w: bw, h: bh, block: b };
}

/** Things smaller than this (m2) are specks, and gaps between things narrower than TOGETHER (m) belong to them. */
const LEAST_THING = 0.03;
const TOGETHER = 0.06;
/** Pixels along a wall's ends, foot and top that show the next wall, the floor or the ceiling: they say nothing. */
const END_PIXELS = 6;
const FOOT_PIXELS = 5;

/** `cells` (0 or 1) grown by `r` pixels to all sides (a square), or with `on` 0 shrunk. */
export function* grow(cells, w, h, r, on = 1) {
  let from = cells;
  for (const across of [true, false]) {
    const n = across ? w : h;
    const lines = across ? h : w;
    const step = across ? 1 : w;
    const to = new Uint8Array(cells.length);
    for (let line = 0; line < lines; line++) {
      const start = across ? line * w : line;
      let last = -Infinity;
      if (line * n % 12000 > 12000 - n) yield;
      for (let k = 0; k < n; k++) {
        if (from[start + k * step] === on) last = k;
        to[start + k * step] = k - last <= r ? on : 1 - on;
      }
      last = Infinity;
      for (let k = n - 1; k >= 0; k--) {
        if (from[start + k * step] === on) last = k;
        if (last - k <= r) to[start + k * step] = on;
      }
    }
    from = to;
  }
  return from;
}

/** Areas of `cells` that are `value`, smaller than `least` pixels, turned to the other value. */
export function* dropSpecks(cells, w, h, value, least) {
  const had = new Uint8Array(w * h);
  const list = new Int32Array(w * h);
  let since = 0;
  for (let start = 0; start < w * h; start++) {
    if (start % 16000 === 15999) yield;
    if (had[start] || cells[start] !== value) continue;
    let top = 0;
    let done = 0;
    list[top++] = start;
    had[start] = 1;
    while (done < top) {
      const k = list[done++];
      const x = k % w;
      if (x > 0 && !had[k - 1] && cells[k - 1] === value) { had[k - 1] = 1; list[top++] = k - 1; }
      if (x < w - 1 && !had[k + 1] && cells[k + 1] === value) { had[k + 1] = 1; list[top++] = k + 1; }
      if (k >= w && !had[k - w] && cells[k - w] === value) { had[k - w] = 1; list[top++] = k - w; }
      if (k < w * (h - 1) && !had[k + w] && cells[k + w] === value) { had[k + w] = 1; list[top++] = k + w; }
      if (++since > 8000) {
        since = 0;
        yield;
      }
    }
    if (top < least) for (let i = 0; i < top; i++) cells[list[i]] = 1 - value;
  }
}

/** A part standing off the wall this much like it in colour (share of red, green, blue) and brightness (log) is wall. */
const LIKE_HUE = 0.022;
const LIKE_TONE = 0.3;
const LIKE_OFF = 0.15;
/** Cell (pixels) the wall's own colours are kept in. */
export const COLOUR_BLOCK = 4;

/** Farther off than this (m) nothing is a bulge of the wall. */
const BULGE = 0.3;

/** Whether pixel k has the wall's own colour there (`colours` of wallColours). */
function likeWall({ cells: [red, blue, tone], w: bw }, colourOf, w) {
  const seen = [0, 0, 0];
  return k => {
    const x = k % w;
    const c = Math.floor((k - x) / w / COLOUR_BLOCK) * bw + Math.floor(x / COLOUR_BLOCK);
    colourOf(k, seen);
    return Math.abs(seen[0] - red[c]) + Math.abs(seen[1] - blue[c]) < LIKE_HUE * 1.4 && Math.abs(seen[2] - tone[c]) < LIKE_TONE;
  };
}

/** The wall's own colour round every spot of it (shares of red and blue, brightness as a log), also behind things. */
function* wallColours(w, h, isWall, colourOf) {
  const b = COLOUR_BLOCK;
  const bw = Math.ceil(w / b);
  const bh = Math.ceil(h / b);
  const kinds = [0, 1, 2].map(() => new Float32Array(bw * bh).fill(NaN));
  const seen = [0, 0, 0];
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let n = 0;
      let [r, bl, tone] = [0, 0, 0];
      for (let q = y * b; q < Math.min(h, y * b + b); q += 2) {
        for (let i = x * b; i < Math.min(w, x * b + b); i += 2) {
          const k = q * w + i;
          if (!isWall(k)) continue;
          colourOf(k, seen);
          r += seen[0];
          bl += seen[1];
          tone += seen[2];
          n++;
        }
      }
      if (n) [r, bl, tone].forEach((v, c) => { kinds[c][y * bw + x] = v / n; });
    }
    if (y % 8 === 7) yield;
  }
  const cells = [];
  for (const kind of kinds) {
    cells.push(yield* soften(fillIn(kind, bw, bh, kind === kinds[2] ? 0 : 1 / 3), bw, bh, 1));
    yield;
  }
  return { cells, w: bw, h: bh };
}

/**
 * Which pixels are something on the wall or before it (1), not wall (0): areas parted by a step in depth. A panel of
 * the wall that stands out or back a little, in the wall's own colour, is wall. `colourOf(k, to)`: a pixel's shares of
 * red and blue and its brightness.
 */
function* thingsOnWall(depth, surface, w, h, colourOf) {
  const off = new Float32Array(w * h).fill(NaN);
  for (let y = FOOT_PIXELS; y < h - FOOT_PIXELS; y++) {
    for (let x = END_PIXELS; x < w - END_PIXELS; x++) {
      const d = depth[y * w + x];
      if (!Number.isNaN(d)) off[y * w + x] = d - between(surface.cells, surface.w, surface.h, (x + 0.5) / surface.block - 0.5, (y + 0.5) / surface.block - 0.5);
    }
    if (y % 48 === 47) yield;
  }
  yield;
  const had = new Uint8Array(w * h);
  const list = new Int32Array(w * h);
  const thing = new Float32Array(w * h).fill(NaN);
  const seen = [0, 0, 0];
  const colour = [0, 0, 0];
  const rim = [0, 0, 0];
  let since = 0;
  for (let start = 0; start < w * h; start++) {
    if (had[start] || Number.isNaN(off[start])) continue;
    let top = 0;
    let done = 0;
    let sum = 0;
    let rims = 0;
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    colour.fill(0);
    list[top++] = start;
    had[start] = 1;
    // (`list` keeps what was reached: it is the area too)
    while (done < top) {
      const k = list[done++];
      const near = off[k];
      const x = k % w;
      const y = (k - x) / w;
      sum += near;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      colourOf(k, seen);
      for (let c = 0; c < 3; c++) colour[c] += seen[c];
      if (x > 0 && !had[k - 1] && Math.abs(off[k - 1] - near) < JUMP) { had[k - 1] = 1; list[top++] = k - 1; }
      if (x < w - 1 && !had[k + 1] && Math.abs(off[k + 1] - near) < JUMP) { had[k + 1] = 1; list[top++] = k + 1; }
      if (k >= w && !had[k - w] && Math.abs(off[k - w] - near) < JUMP) { had[k - w] = 1; list[top++] = k - w; }
      if (k < w * (h - 1) && !had[k + w] && Math.abs(off[k + w] - near) < JUMP) { had[k + w] = 1; list[top++] = k + w; }
      if (++since > 6000) {
        since = 0;
        yield;
      }
    }
    // (specks say nothing: they go by what is round them)
    if (top < 12) continue;
    const mean = sum / top;
    let isThing = mean >= THING_OFF || mean <= -THING_IN;
    if (isThing && Math.abs(mean) < LIKE_OFF) {
      // the wall's colour just round it
      rim.fill(0);
      const reach = 8;
      for (let y = Math.max(0, minY - reach); y <= Math.min(h - 1, maxY + reach); y += 2) {
        for (let x = Math.max(0, minX - reach); x <= Math.min(w - 1, maxX + reach); x += 2) {
          if (x >= minX && x <= maxX && y >= minY && y <= maxY) continue;
          const k = y * w + x;
          if (!(Math.abs(off[k]) < THING_OFF)) continue;
          colourOf(k, seen);
          for (let c = 0; c < 3; c++) rim[c] += seen[c];
          rims++;
        }
      }
      if (rims > 12 && Math.abs(rim[0] / rims - colour[0] / top) + Math.abs(rim[1] / rims - colour[1] / top) < LIKE_HUE && Math.abs(rim[2] / rims - colour[2] / top) < LIKE_TONE) isThing = false;
    }
    for (let i = 0; i < top; i++) thing[list[i]] = isThing ? 1 : 0;
  }
  yield;
  let cells = yield* fillNear(thing, w, h);
  yield;
  const least = Math.round(LEAST_THING / (WALL_PIXEL * WALL_PIXEL));
  yield* dropSpecks(cells, w, h, 1, least);
  yield;
  // a thing's parts, with the narrow gaps between them, are one thing
  const r = Math.round(TOGETHER / WALL_PIXEL);
  cells = yield* grow(yield* grow(cells, w, h, r), w, h, r, 0);
  yield;
  yield* dropSpecks(cells, w, h, 0, least);
  yield;
  // what bulges there in the wall's own colour is wall: the scan joins a hanging bag to the wall round it
  const colours = yield* wallColours(w, h, k => !cells[k] && !Number.isNaN(off[k]), colourOf);
  const like = likeWall(colours, colourOf, w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (cells[k] && Math.abs(off[k]) < BULGE && like(k)) cells[k] = 0;
    }
    if (y % 48 === 47) yield;
  }
  yield* dropSpecks(cells, w, h, 1, least / 3);
  yield* dropSpecks(cells, w, h, 0, least / 3);
  return { cells, colours };
}

/** No old paint threw back more of its light than this: a wall that looks brighter stands in more light than the ceiling
 * beside it says. (Told by the brighter part of the wall round each spot, this far (cells) to both sides.) */
const WHITEST = 0.86;
const BRIGHT_ROUND = 14;

/** How firmly a wall's light is held to the room's beside it (roomLight): over more than about a metre, that one tells. */
const HOLD = 0.004;
/** Light on a wall changes slowly: over this many cells to both sides, twice (about a metre). What the photos show that
 * is smaller is one photo beside another, a stain, or the shadow of something that may be moved. So much of it (log) at
 * most is told by the photos. */
const CALM = 12;
const MOST_OWN = 0.22;

/**
 * The light on the wall (log, 0 = its usual light), in LIGHT_BLOCK cells: its brightness put together again from the
 * slow changes only. Solved from coarse to fine. `beside(m)`: the room's light along the wall, where it is known: then 0
 * is the room's usual light.
 */
function* wallLight(pixels, at, stride, isThing, w, h, beside) {
  const b = LIGHT_BLOCK;
  const bw = Math.ceil(w / b);
  const bh = Math.ceil(h / b);
  const n = bw * bh;
  const tone = new Float32Array(n).fill(NaN);
  const red = new Float32Array(n);
  const blue = new Float32Array(n);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let sum = 0;
      let r = 0;
      let g = 0;
      let bl = 0;
      for (let q = y * b; q < Math.min(h, y * b + b); q++) {
        for (let i = x * b; i < Math.min(w, x * b + b); i++) {
          const o = at + (q * stride + i) * 4;
          if (!pixels[o + 3] || isThing(q * w + i)) continue;
          r += pixels[o];
          g += pixels[o + 1];
          bl += pixels[o + 2];
          sum++;
        }
      }
      if (!sum) continue;
      const all = r + g + bl + 1;
      tone[y * bw + x] = Math.log(Math.max(DARKEST, (0.299 * r + 0.587 * g + 0.114 * bl) / sum / 255));
      red[y * bw + x] = r / all;
      blue[y * bw + x] = bl / all;
    }
  }
  yield;
  // the change from each cell to the next, across and up: none where the colour changes, or where nothing was seen
  let level = { w: bw, h: bh, across: new Float32Array(n), up: new Float32Array(n), trust: new Float32Array(n).fill(0.02), trustUp: new Float32Array(n).fill(0.02) };
  const change = (a, c) => {
    const d = tone[c] - tone[a];
    if (Number.isNaN(d) || Math.abs(d) > EDGE || Math.abs(red[a] - red[c]) + Math.abs(blue[a] - blue[c]) > 0.03) return NaN;
    return d;
  };
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const k = y * bw + x;
      if (x < bw - 1) {
        const d = change(k, k + 1);
        if (!Number.isNaN(d)) {
          level.across[k] = d;
          level.trust[k] = 1;
        } else if (!Number.isNaN(tone[k]) && !Number.isNaN(tone[k + 1])) level.trust[k] = 0.35;
      }
      if (y < bh - 1) {
        const d = change(k, k + bw);
        if (!Number.isNaN(d)) {
          level.up[k] = d;
          level.trustUp[k] = 1;
        } else if (!Number.isNaN(tone[k]) && !Number.isNaN(tone[k + bw])) level.trustUp[k] = 0.35;
      }
    }
  }
  yield;
  const levels = [level];
  while (Math.min(level.w, level.h) > 6) {
    const { w: fw, h: fh, across, up, trust, trustUp } = level;
    const cw = Math.ceil(fw / 2);
    const ch = Math.ceil(fh / 2);
    const next = { w: cw, h: ch, across: new Float32Array(cw * ch), up: new Float32Array(cw * ch), trust: new Float32Array(cw * ch).fill(0.02), trustUp: new Float32Array(cw * ch).fill(0.02) };
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        // (a coarse step is two fine ones, on both of its rows)
        let sum = 0;
        let weight = 0;
        for (let r = 0; r < 2; r++) {
          const k = Math.min(fh - 1, y * 2 + r) * fw + x * 2;
          if (x * 2 + 2 >= fw) continue;
          const t = Math.min(trust[k], trust[k + 1]) * 0.5 + (trust[k] + trust[k + 1]) * 0.25;
          sum += (across[k] + across[k + 1]) * t;
          weight += t;
        }
        if (weight > 0) {
          next.across[y * cw + x] = sum / weight;
          next.trust[y * cw + x] = weight / 2;
        }
        sum = 0;
        weight = 0;
        for (let r = 0; r < 2; r++) {
          const k = y * 2 * fw + Math.min(fw - 1, x * 2 + r);
          if (y * 2 + 2 >= fh) continue;
          const t = Math.min(trustUp[k], trustUp[k + fw]) * 0.5 + (trustUp[k] + trustUp[k + fw]) * 0.25;
          sum += (up[k] + up[k + fw]) * t;
          weight += t;
        }
        if (weight > 0) {
          next.up[y * cw + x] = sum / weight;
          next.trustUp[y * cw + x] = weight / 2;
        }
      }
    }
    levels.push(next);
    level = next;
  }
  yield;
  const target = new Float32Array(bw);
  if (beside) {
    const some = new Float32Array(bh * (BRIGHT_ROUND * 2 + 1));
    for (let x = 0; x < bw; x++) {
      let count = 0;
      for (let i = Math.max(0, x - BRIGHT_ROUND); i <= Math.min(bw - 1, x + BRIGHT_ROUND); i += 2) for (let y = 0; y < bh; y += 2) if (!Number.isNaN(tone[y * bw + i])) some[count++] = tone[y * bw + i];
      const least = count > bh ? shareOf(some, count, 0.75) - Math.log(WHITEST) : -Infinity;
      target[x] = Math.max(least, beside((x + 0.5) * b * WALL_PIXEL));
      if (x % 8 === 7) yield;
    }
  }
  const heldTo = (lw, x) => target[Math.min(bw - 1, Math.floor((x + 0.5) / lw * bw))];
  let light = new Float32Array(level.w * level.h);
  for (let k = 0; k < light.length; k++) light[k] = heldTo(level.w, k % level.w);
  let was = level;
  for (let l = levels.length - 1; l >= 0; l--) {
    const { w: lw, h: lh, across, up, trust, trustUp } = levels[l];
    if (levels[l] !== was) {
      const finer = new Float32Array(lw * lh);
      for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) finer[y * lw + x] = between(light, was.w, was.h, (x + 0.5) / 2 - 0.5, (y + 0.5) / 2 - 0.5);
      light = finer;
      was = levels[l];
    }
    const passes = l === levels.length - 1 ? 60 : l ? 16 : 6;
    const hold = beside ? HOLD * 4 ** l : 0.0004;
    const held = Float32Array.from({ length: lw }, (_, x) => heldTo(lw, x) * hold);
    for (let pass = 0; pass < passes; pass++) {
      for (let y = 0; y < lh; y++) {
        for (let x = 0; x < lw; x++) {
          const k = y * lw + x;
          let sum = held[x];
          let weight = hold; // (held to the usual light, faintly)
          if (x > 0) { const t = trust[k - 1]; sum += t * (light[k - 1] + across[k - 1]); weight += t; }
          if (x < lw - 1) { const t = trust[k]; sum += t * (light[k + 1] - across[k]); weight += t; }
          if (y > 0) { const t = trustUp[k - lw]; sum += t * (light[k - lw] + up[k - lw]); weight += t; }
          if (y < lh - 1) { const t = trustUp[k]; sum += t * (light[k + lw] - up[k]); weight += t; }
          light[k] = sum / weight;
        }
      }
      if (lw * lh > 4000) yield;
    }
  }
  return { cells: yield* calmed(light, tone, bw, bh, beside ? target : null), w: bw, h: bh };
}

/** `light` as it falls on a wall: slow changes only, told by what was seen of it (`tone`), round the room's own light. */
function* calmed(light, tone, w, h, target) {
  const base = new Float32Array(w * h);
  if (target) {
    const line = yield* soften(target, w, 1, CALM);
    for (let k = 0; k < w * h; k++) base[k] = line[k % w];
  }
  yield;
  const own = light.map((v, k) => (v - base[k]) * (Number.isNaN(tone[k]) ? 0.03 : 1));
  const count = tone.map(v => (Number.isNaN(v) ? 0.03 : 1));
  yield;
  const sum = yield* soften(own, w, h, CALM);
  const seen = yield* soften(count, w, h, CALM);
  yield;
  if (!target) return sum.map((v, k) => v / seen[k]);
  return base.map((v, k) => v + MOST_OWN * Math.tanh(sum[k] / seen[k] / MOST_OWN));
}

/** Where two walls meet, their light does too: cells of each brought to their mean over about this many (0.7 m). */
const CORNER_MEET = 18;
/** An opening's edge this near (pixels) a corner that stands inside the outline is the corner's. */
const AT_CORNER = 6;
/** So much of the difference stays: one wall of a corner is a little lighter than the other. */
const CORNER_STEP = 0.05;

function meetAtCorners(walls) {
  walls.forEach((wall, i) => {
    const next = walls[(i + 1) % walls.length];
    if (!wall.light || !next.light || next === wall) return;
    const [a, b] = [wall.light, next.light];
    // (where the corner is on each, in cells)
    const atA = Math.max(0, a.w - 1 - Math.round(wall.ends[1] / LIGHT_BLOCK));
    const atB = Math.min(b.w - 1, Math.round(next.ends[0] / LIGHT_BLOCK));
    for (let y = 0; y < Math.min(a.h, b.h); y++) {
      const gap = (b.cells[y * b.w + atB] - next.usual - a.cells[y * a.w + atA] + wall.usual) * (1 - CORNER_STEP) / 2;
      for (let x = 0; x < a.w; x++) a.cells[y * a.w + x] += gap * Math.exp(-Math.abs(x - atA) / CORNER_MEET);
      for (let x = 0; x < b.w; x++) b.cells[y * b.w + x] -= gap * Math.exp(-Math.abs(x - atB) / CORNER_MEET);
    }
  });
}

/** How far (pixels) from an outline's end a wall ends: where the next wall's own surface stands (before a window's bay it
 * stands well inside the outline). `ends`: [at its start, at its end]. */
function endsOf(walls, tiles) {
  const inside = (i, atEnd) => {
    const { place } = walls[i];
    if (!place) return 0;
    const { w, h } = tiles[i];
    const some = new Float32Array(16 * h);
    let count = 0;
    for (let n = 5; n < Math.min(21, w); n++) for (let y = h >> 2; y < h - 10; y += 3) some[count++] = place[y * w + (atEnd ? w - 1 - n : n)];
    const far = shareOf(some, count, 0.5) / WALL_PIXEL;
    return far > 4 ? Math.round(far) : 0;
  };
  walls.forEach((wall, i) => {
    const [before, after] = [(i + walls.length - 1) % walls.length, (i + 1) % walls.length];
    const most = tiles[i].w >> 2;
    wall.ends = [Math.min(most, inside(before, true)), Math.min(most, inside(after, false))];
  });
}

/** What lies farther (m) than this from a wall's plane says nothing of it, the first time round and later. */
const OFF_PLANE = [0.25, 0.1, 0.06];
const MOST_LEAN = 0.15;

/** The plane a wall's scan lies about, for no wall stands quite straight: how far (m) from its outline at its start, at the
 * floor, and how much more a metre along it and a metre up. */
function planeOf({ place, open, thing }, w, h) {
  if (!place) return [0, 0, 0];
  const some = new Float32Array((place.length / 7 | 0) + 1);
  let count = 0;
  for (let k = 0; k < place.length; k += 7) if (!open[k] && !thing[k]) some[count++] = place[k];
  let plane = [count ? shareOf(some, count, 0.5) : 0, 0, 0];
  for (const off of OFF_PLANE) {
    // (least squares, about the middle of what is near the last plane)
    let [n, x, y, z, xx, xy, yy, xz, yz] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < place.length; k += 7) {
      if (open[k] || thing[k]) continue;
      const [a, b, c] = [k % w * WALL_PIXEL, (k / w | 0) * WALL_PIXEL, place[k]];
      if (!(Math.abs(c - plane[0] - plane[1] * a - plane[2] * b) < off)) continue;
      n++; x += a; y += b; z += c; xx += a * a; xy += a * b; yy += b * b; xz += a * c; yz += b * c;
    }
    if (n < 200) break;
    [xx, xy, yy, xz, yz] = [xx - x * x / n, xy - x * y / n, yy - y * y / n, xz - x * z / n, yz - y * z / n];
    const all = xx * yy - xy * xy;
    if (!(all > 1e-6 * n * n)) break;
    const lean = [(xz * yy - yz * xy) / all, (yz * xx - xz * xy) / all].map(v => Math.max(-MOST_LEAN, Math.min(MOST_LEAN, v)));
    plane = [(z - lean[0] * x - lean[1] * y) / n, ...lean];
  }
  return plane;
}

/** What lies this near (m) to the wall's surface beside a thing, and looks like it, is the wall, this far in (pixels). */
const ON_WALL = 0.045;
const RIM = 9;
/** A door, a picture or a TV is seen in a box a little too large: what also looks like the wall there, or its shade (this much
 * darker, log), is the wall. Its sides are straight: at most this share of the box, or this many pixels, goes. */
const IN_SHADE = 1.2;
const SIDE_SHARE = 0.2;
const SIDE_MOST = 14;

/** (Told by its colour, when at most this share of the box's middle looks like the wall.) */
const BOX_LIKE = 0.1;
/** And so far in (pixels) from that line, bits in the wall's very colour, no darker than this (log). */
const PALE_RIM = 4;
const PALE = 0.45;

/** Takes the wall that shows round things, doors and pictures (`boxes`: left, right, foot, top) out of `thing` and `open`. */
function* wallRoundThings(open, thing, boxes, behind, depth, { cells, w: sw, h: sh, block }, { cells: [red, blue, tone], w: cw }, colourOf, w, h) {
  const off = k => {
    const x = k % w;
    return Math.abs(behind[k] - between(cells, sw, sh, (x + 0.5) / block - 0.5, ((k - x) / w + 0.5) / block - 0.5));
  };
  const seen = [0, 0, 0];
  const looksWall = (k, hues = 2, shade = IN_SHADE) => {
    if (!(off(k) < THING_OFF)) return false;
    const x = k % w;
    const c = Math.floor((k - x) / w / COLOUR_BLOCK) * cw + Math.floor(x / COLOUR_BLOCK);
    colourOf(k, seen);
    const lighter = seen[2] - tone[c];
    return Math.abs(seen[0] - red[c]) + Math.abs(seen[1] - blue[c]) < LIKE_HUE * hues && lighter < 0.4 && lighter > -shade;
  };
  // (what has the wall's own colour, a white door in a white wall, stays as it was found)
  const clear = boxes.filter(([x0, x1, y0, y1]) => {
    let [like, all] = [0, 0];
    for (let y = y0 + (y1 - y0 >> 2); y < y1 - (y1 - y0 >> 2); y += 3) {
      for (let x = x0 + (x1 - x0 >> 2); x < x1 - (x1 - x0 >> 2); x += 3) {
        all++;
        if (looksWall(y * w + x)) like++;
      }
    }
    return all > 0 && like <= all * BOX_LIKE;
  });
  for (const [x0, x1, y0, y1] of boxes) {
    // (a TV, not a poster)
    const some = [];
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) if (open[y * w + x] === 2 && !Number.isNaN(behind[y * w + x])) some.push(off(y * w + x));
    if (some.length < 20 || some.sort((a, b) => a - b)[some.length >> 1] < ON_WALL) continue;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (open[y * w + x] === 2) open[y * w + x] = STANDS_OFF;
    yield;
  }
  for (const [x0, x1, y0, y1] of clear) {
    // each side's line: how far in the wall goes near its two ends
    const sides = [[x0, 1, y0, y1, false], [x1 - 1, -1, y0, y1, false], [y0, 1, x0, x1, true], [y1 - 1, -1, x0, x1, true]].map(([edge, way, from, to, flat]) => {
      const most = Math.min(SIDE_MOST, Math.floor((flat ? y1 - y0 : x1 - x0) * SIDE_SHARE));
      const third = Math.max(2, Math.floor((to - from) / 3));
      const goes = [from, to - third].map(start => {
        const some = [];
        for (let j = start; j < start + third; j++) {
          let n = 0;
          for (let miss = 0; n < most && miss < 2; n++) {
            const k = flat ? (edge + way * n) * w + j : j * w + edge + way * n;
            miss = looksWall(k) ? 0 : miss + 1;
          }
          some.push(n < most ? Math.max(0, n - 2) : most);
        }
        return some.sort((a, b) => a - b)[some.length >> 1];
      });
      // (at line j: the middles of the thirds, and straight on past them)
      return j => goes[0] + (goes[1] - goes[0]) * (j - from - third / 2) / Math.max(1, to - from - third);
    });
    yield;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const k = y * w + x;
        if (!open[k] || open[k] === 3 || (x - x0 >= sides[0](y) && x1 - 1 - x >= sides[1](y) && y - y0 >= sides[2](x) && y1 - 1 - y >= sides[3](x))) continue;
        open[k] = 0;
        thing[k] = 0;
        if (off(k) < THING_OFF) depth[k] = behind[k];
      }
    }
    yield;
  }
  // round things: from the wall inwards, a pixel at a time (right on the wall, a tinge from what hangs there is none of it)
  let edge = [];
  for (let k = 0; k < w * h; k++) {
    if (k % 8000 === 7999) yield;
    if (!open[k] && !thing[k]) continue;
    const x = k % w;
    for (const m of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, k - w, k + w]) if (m >= 0 && m < w * h && !open[m] && !thing[m]) edge.push(m);
  }
  for (let ring = 0; ring < RIM && edge.length; ring++) {
    const next = [];
    for (const k of edge) {
      const x = k % w;
      for (const m of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, k - w, k + w]) {
        if (m < 0 || m >= w * h || !(off(m) < ON_WALL)) continue;
        if (open[m] ? (open[m] !== 2 && open[m] !== STANDS_OFF) || ring >= PALE_RIM || !clear.length || !looksWall(m, 2, PALE) : !thing[m] || !looksWall(m, 4, IN_SHADE / 2)) continue;
        if (open[m]) depth[m] = behind[m];
        open[m] = 0;
        thing[m] = 0;
        next.push(m);
      }
    }
    edge = next;
    yield;
  }
  yield* dropSpecks(thing, w, h, 1, Math.round(LEAST_THING / (WALL_PIXEL * WALL_PIXEL) / 3));
}

/** Shade (share of the light) that a curtain, a TV or what hangs there throws on the wall round it, a little downwards
 * (pixels), and how wide it is (pixels). */
const HANG_SHADE = 0.3;
const HANG_DOWN = 2;
const HANG_WIDE = 3;

/** What `open` holds: nothing, a door or window, a picture, a curtain, a picture that stands off the wall (a TV: from the
 * side the wall is seen behind it); and what the map keeps of it. */
const STANDS_OFF = 4;
export const OPEN_BYTE = [0, 255, 255, 255, 160];

/** The ceiling's height is told this far (m) above and below the room's. */
export const TOP_RANGE = 0.3;

/** Whether the corner each of `frames` starts at stands out into the room. */
export const outerCorners = frames => frames.map((f, i) => {
  const before = frames[(i + frames.length - 1) % frames.length];
  return f.ux * before.nx + f.uz * before.nz < -0.1;
});

/** How far (pixels) an opening's edge may be from where the cloud saw it; the strip under a curtain's rail, and how
 * much wider the curtain may be there. */
const EDGE_OFF = 7;
const RAIL = 22;
const WIDER = 50;

/** An opening's edges in its wall's picture (pixels: left, right, foot, top), each where the colours step most near it. */
function openingEdges(pixels, at, stride, w, h, { kind, from, to, low, high }) {
  const box = [[from, w], [to, w], [low, h], [high, h]].map(([v, most]) => Math.max(0, Math.min(most, Math.round(v / WALL_PIXEL))));
  const step = (x, y, dx, dy) => {
    const a = at + ((y - dy) * stride + x - dx) * 4;
    const b = at + ((y + dy) * stride + x + dx) * 4;
    return pixels[a + 3] && pixels[b + 3] ? Math.min(60, Math.abs(pixels[a] - pixels[b]) + Math.abs(pixels[a + 1] - pixels[b + 1]) + Math.abs(pixels[a + 2] - pixels[b + 2])) : 0;
  };
  const edges = box.map((edge, side) => {
    const up = side > 1;
    const most = up ? h : w;
    // (at the wall's end, the floor or the ceiling it stays there)
    if (edge < 4 || edge > most - 4) return edge < 4 ? 0 : most;
    const [start, end] = up ? [box[0], box[1]] : [box[2], box[3]];
    let best = edge;
    let most_ = 0;
    for (let off = -EDGE_OFF; off <= EDGE_OFF; off++) {
      const k = edge + off;
      if (k < 2 || k > most - 3) continue;
      let sum = 0;
      for (let j = Math.max(0, start); j < Math.min(up ? w : h, end); j += 2) sum += up ? step(j, k, 0, 1) : step(k, j, 1, 0);
      sum *= 1 - 0.03 * Math.abs(off);
      if (sum > most_) {
        most_ = sum;
        best = k;
      }
    }
    return best;
  });
  if (kind !== 'curtain') return edges;
  // a curtain goes on as long as it looks like itself under its rail, and unlike the wall above
  const [x0, x1, y0, y1] = edges;
  const look = (xs, xe, ys, ye) => {
    const sum = [0, 0, 0, 0];
    for (let y = Math.max(0, ys); y < Math.min(h, ye); y++) {
      for (let x = xs; x < xe; x++) {
        const o = at + (y * stride + x) * 4;
        if (!pixels[o + 3]) continue;
        for (let c = 0; c < 3; c++) sum[c] += pixels[o + c];
        sum[3]++;
      }
    }
    return sum[3] > 0.3 * (xe - xs) * (ye - ys) ? sum.slice(0, 3).map(v => v / sum[3]) : null;
  };
  const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const foot = Math.max(y0, y1 - RAIL);
  const own = look(x0, x1, foot, y1 - 3);
  if (!own) return edges;
  for (const way of [-1, 1]) {
    for (let k = 1, miss = 0; k <= WIDER && miss < 4; k++) {
      const x = way < 0 ? x0 - k : x1 - 1 + k;
      if (x < 0 || x >= w) break;
      const here = look(x, x + 1, foot, y1 - 3);
      const above = look(Math.max(0, x - 3), Math.min(w, x + 4), y1 + 4, y1 + 14);
      if (here && above && apart(here, own) < 0.5 * apart(here, above)) {
        miss = 0;
        edges[way < 0 ? 0 : 1] = way < 0 ? x : x + 1;
      } else miss++;
    }
  }
  return edges;
}

/** Shade in the corners and along the ceiling and floor: [share of the light, how wide (m)], the crease and round it. */
const CORNER_SHADES = [[0.08, 0.035], [0.09, 0.25]];
/** The map's light is stored as a byte: this many for the wall's usual light. */
export const LIGHT_BYTE = 200;

/** Light (log) as an eye takes it in: a dim wall is seen as the same paint in less light, not as a darker paint, and a
 * lamp's glow does not turn a colour into white. At most this far below and above the usual (it nears them slowly). */
const DIMMEST = 0.7;
const BRIGHTEST = 0.12;
const eased = light => Math.exp(light < 0 ? -DIMMEST * (1 - Math.exp(light / DIMMEST)) : BRIGHTEST * (1 - Math.exp(-light / BRIGHTEST)));

/**
 * The map the walls are painted from, in steps. `pixels`: RGBA of the picture of all walls (wallLayout; rows from the
 * floor up): its colour, alpha 0 where nothing is. `depths`: RGBA of the same: how far in front of the outline it is
 * (-WALL_REACH..WALL_REACH, as red * 256 + green), blue 255 where it is the scan (0: a patch).
 * `openings`: doors, curtains and windows (openingsOn): left as they are. `lit`: the room's light along each wall
 * (roomLight), if known. `outer`: whether the corner each wall starts at stands out into the room (outerCorners).
 * Returns { width, height, data, old, ends, flat, bright }: a pixel's red is its light (LIGHT_BYTE: usual), green how much of it is
 * wall, blue where the wall's surface is (-WALL_REACH..WALL_REACH), alpha what of it is a door, window, picture or curtain (OPEN_BYTE); `old` is
 * the walls' old colours, a quarter the size (shares of red and blue, brightness as 1 + log / 4), and in as many rows
 * after them, in the lower half of a wall's, the tint of the light there (red and blue, 128: none) and in green how much
 * higher than the room's height the ceiling is (128: none, TOP_RANGE either way), in the upper the ceiling's colour beside
 * it (alpha 0: not seen); `ends`
 * how far (m) from each wall's outline's ends its corners are; `flat` the plane it lies about (planeOf); `bright` how bright white paint looks in these photos.
 */
export function* wallPaintMap(pixels, depths, layout, openings = null, lit = null, outer = null) {
  const { width, height, tiles } = layout;
  const data = new Uint8Array(width * height * 4);
  const walls = [];
  const lumas = new Uint32Array(256);
  let all = 0;
  for (let i = 0; i < tiles.length; i++) {
    const { x: left, y: low, w, h } = tiles[i];
    const at = (low * width + left) * 4;
    const depth = new Float32Array(w * h).fill(NaN);
    let seen = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = at + (y * width + x) * 4;
        if (!pixels[o + 3]) continue;
        if (depths[o + 2] > 127) {
          lumas[Math.round(0.299 * pixels[o] + 0.587 * pixels[o + 1] + 0.114 * pixels[o + 2])]++;
          all++;
        }
        depth[y * w + x] = ((depths[o] * 256 + depths[o + 1]) / 65535 * 2 - 1) * WALL_REACH;
        seen++;
      }
      if (y % 48 === 47) yield;
    }
    // doors, curtains and windows are no part of the wall's surface or light
    const open = new Uint8Array(w * h);
    const behind = depth.slice();
    const boxes = [];
    for (const opening of openings || []) {
      if (opening.wall !== i) continue;
      const [x0, x1, y0, y1] = openingEdges(pixels, at, width, w, h, opening);
      if (opening.kind === 'picture' || opening.kind === 'door') boxes.push([x0, x1, y0, y1]);
      yield;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          if (open[y * w + x]) continue;
          open[y * w + x] = opening.kind === 'picture' ? 2 : opening.kind === 'curtain' ? 3 : 1;
          depth[y * w + x] = NaN;
          seen--;
        }
      }
    }
    yield;
    if (seen < 60) {
      walls.push({ open });
      continue;
    }
    const surface = yield* wallSurface(depth, w, h);
    const colourOf = (k, to) => {
      const x = k % w;
      const o = at + ((k - x) / w * width + x) * 4;
      const r = pixels[o];
      const g = pixels[o + 1];
      const b = pixels[o + 2];
      to[0] = r / (r + g + b + 1);
      to[1] = b / (r + g + b + 1);
      to[2] = Math.log(Math.max(DARKEST, (0.299 * r + 0.587 * g + 0.114 * b) / 255));
    };
    const { cells: thing, colours } = yield* thingsOnWall(depth, surface, w, h, colourOf);
    yield;
    yield* wallRoundThings(open, thing, boxes, behind, depth, surface, colours, colourOf, w, h);
    yield;
    const beside = lit?.[i]?.tone ? m => alongAt(lit[i].tone, m / lit[i].step) : null;
    const light = yield* wallLight(pixels, at, width, k => thing[k] || open[k], w, h, beside);
    // its usual light: the brighter part of it
    const some = light.cells.slice();
    const like = likeWall(colours, colourOf, w);
    // where the wall stands: as it was seen, its bulges and panels too; behind a thing, the wall round it
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = y * w + x;
        const usual = between(surface.cells, surface.w, surface.h, (x + 0.5) / SURFACE_BLOCK - 0.5, (y + 0.5) / SURFACE_BLOCK - 0.5);
        if (Number.isNaN(depth[k]) || thing[k] || (Math.abs(depth[k] - usual) > LIKE_OFF && !(Math.abs(depth[k] - usual) < BULGE && like(k)))) depth[k] = usual;
      }
      if (y % 48 === 47) yield;
    }
    walls.push({ open, place: yield* soften(depth, w, h, 1), thing, colours, light, usual: beside ? 0 : shareOf(some, some.length, 0.75) });
    yield;
  }
  endsOf(walls, tiles);
  meetAtCorners(walls);
  // (a window in a bay's side starts behind the corner, not on it)
  walls.forEach(({ open, ends }, i) => {
    const { w, h } = tiles[i];
    for (const at of [ends[0], ends[1] && w - 1 - ends[1]]) {
      if (at) for (let y = 0; y < h; y++) open.fill(0, y * w + Math.max(0, at - AT_CORNER), y * w + Math.min(w, at + AT_CORNER + 1));
    }
  });
  // (a corner that stands out into the room gathers no shade)
  const outward = tiles.map((_, i) => outer?.[i] ?? false);
  for (let i = 0; i < tiles.length; i++) {
    const { x: left, y: low, w, h } = tiles[i];
    const wall = walls[i];
    const things = wall.thing ? yield* soften(Float32Array.from(wall.thing), w, h, 1) : null;
    const hangs = wall.thing ? yield* soften(Float32Array.from(wall.thing, (v, k) => (v || wall.open[k] > 1 ? 1 : 0)), w, h, HANG_WIDE) : null;
    yield;
    const near = d => CORNER_SHADES.reduce((left, [share, wide]) => left * (1 - share * Math.exp(-d * WALL_PIXEL / wide)), 1);
    const shadeX = Float32Array.from({ length: w }, (_, x) => (outward[i] ? 1 : near(Math.max(0, x - wall.ends[0]))) * (outward[(i + 1) % tiles.length] ? 1 : near(Math.max(0, w - 1 - x - wall.ends[1]))));
    const shadeY = Float32Array.from({ length: h }, (_, y) => near(h - 1 - y) * near(y));
    for (let y = -WALL_GAP; y < h + WALL_GAP; y++) {
      if (y % 16 === 15) yield;
      for (let x = -WALL_GAP; x < w + WALL_GAP; x++) {
        if (left + x >= width || low + y >= height) continue;
        const px = Math.max(0, Math.min(w - 1, x));
        const py = Math.max(0, Math.min(h - 1, y));
        const o = ((low + y) * width + left + x) * 4;
        let light = 1;
        let surface = 0;
        if (wall.light) {
          light = eased(between(wall.light.cells, wall.light.w, wall.light.h, (px + 0.5) / LIGHT_BLOCK - 0.5, (py + 0.5) / LIGHT_BLOCK - 0.5) - wall.usual);
          surface = wall.place[py * w + px];
        }
        light *= shadeX[px] * shadeY[py];
        if (hangs) light *= 1 - HANG_SHADE * hangs[Math.min(h - 1, py + HANG_DOWN) * w + px];
        data[o] = Math.round(Math.min(255, light * LIGHT_BYTE));
        data[o + 1] = Math.round(255 * (things ? 1 - things[py * w + px] : 1));
        data[o + 2] = Math.round((surface / WALL_REACH + 1) / 2 * 255);
        data[o + 3] = OPEN_BYTE[wall.open[py * w + px]];
      }
    }
    yield;
  }
  // the walls' old colours, small: furniture's specks in them are bits of the wall behind it
  const old = { width: Math.ceil(width / COLOUR_BLOCK), height: Math.ceil(height / COLOUR_BLOCK) };
  old.data = new Uint8Array(old.width * old.height * 2 * 4).fill(128, old.width * old.height * 4);
  for (let y = 0; y < old.height; y++) {
    const gy = y * COLOUR_BLOCK + COLOUR_BLOCK / 2;
    if (y % 24 === 23) yield;
    const i = tiles.findIndex(t => gy < t.y + t.h + WALL_GAP);
    if (i < 0) continue;
    const { x: left, y: low, w, h } = tiles[i];
    for (let x = 0; lit?.[i] && x < old.width; x++) {
      const step = ((x + 0.5) * COLOUR_BLOCK - left) * WALL_PIXEL / lit[i].step;
      const warm = lit[i].warm ? alongAt(lit[i].warm, step) : 0;
      const o = ((y + old.height) * old.width + x) * 4;
      old.data[o] = Math.round(128 * Math.exp(warm));
      old.data[o + 1] = Math.round(128 + Math.max(-1, Math.min(1, alongAt(lit[i].top, step) / TOP_RANGE)) * 127);
      old.data[o + 2] = Math.round(128 * Math.exp(-warm));
      if (gy - low < h / 2) continue;
      const at = Math.max(0, Math.min(lit[i].top.length - 1, Math.round(step))) * 3;
      const sky = lit[i].sky?.subarray(at, at + 3);
      const known = sky && sky[0] + sky[1] + sky[2] > 0;
      for (let c = 0; c < 3; c++) old.data[o + c] = known ? sky[c] : 0;
      old.data[o + 3] = known ? 255 : 0;
    }
    if (!walls[i].colours) continue;
    const { cells: [red, blue, tone], w: bw } = walls[i].colours;
    const py = Math.max(0, Math.min(h - 1, Math.floor(gy - low)));
    for (let x = 0; x < old.width; x++) {
      const px = Math.max(0, Math.min(w - 1, x * COLOUR_BLOCK + COLOUR_BLOCK / 2 - left));
      const c = Math.floor(py / COLOUR_BLOCK) * bw + Math.floor(px / COLOUR_BLOCK);
      const o = (y * old.width + x) * 4;
      old.data[o] = Math.round(red[c] * 255);
      old.data[o + 1] = Math.round(blue[c] * 255);
      old.data[o + 2] = Math.round(Math.max(0, 1 + tone[c] / 4) * 255);
      old.data[o + 3] = 255;
    }
  }
  // white in these photos: near their brightest
  let white = 255;
  for (let left = all * 0.05; white > 0 && left > 0; white--) left -= lumas[white];
  const ends = walls.map(wall => wall.ends.map(n => n * WALL_PIXEL));
  const flat = walls.map((wall, i) => planeOf(wall, tiles[i].w, tiles[i].h));
  return { width, height, data, old, ends, flat, bright: Math.max(0.84, Math.min(1, 0.5 + 0.5 * white / 255)) };
}

/** How far (m) from a corner the scan may still show the other wall, and how near it that wall must be. */
const CORNER_REACH = 0.3;
const CORNER_NEAR = 0.1;
/** As unlike the other wall as this (see `unlike`) it is not its colour. */
const LIKE_OTHER = 1.4;
/** Where (m from the corner) the two walls' colours are looked up. */
const CORNER_LOOKS = [0.15, 0.25, 0.4, 0.55, 0.7];
/** A rounded corner runs from the floor to the ceiling: over at least this share of the height, or it is something else. */
const CORNER_TALL = 0.4;

/**
 * The scan rounds a corner off: a strip of one wall then lies, and faces, as if it were the other's, and stayed in the old
 * colour when only its own wall was painted. Where the walls differ in colour, the photos tell: seen from the corner, what
 * has the other wall's colour is the other wall's. Changes `map` (its surface is put far off there, so it is left to
 * the other wall). `pixels`, `depths`: as wallPaintMap's.
 */
export function* cornersByColour(map, frames, { width, tiles }, pixels, depths) {
  const { data, old } = map;
  const shrink = width / old.width;
  const placeAt = (tile, x, y) => (data[((tile.y + y) * width + tile.x + x) * 4 + 2] / 255 * 2 - 1) * WALL_REACH;
  // [share of red, share of blue, brightness] round a spot of a wall, and how unlike two of them are
  const lookedUp = (tile, x, y) => {
    const o = (Math.min(old.height - 1, Math.floor((tile.y + y) / shrink)) * old.width + Math.min(old.width - 1, Math.floor((tile.x + x) / shrink))) * 4;
    return old.data[o + 3] ? [old.data[o] / 255, old.data[o + 1] / 255, (old.data[o + 2] / 255 - 1) * 4] : null;
  };
  const unlike = (seen, looks) => Math.min(...looks.map(c => (c ? (Math.abs(seen[0] - c[0]) + Math.abs(seen[1] - c[1])) / LIKE_HUE + Math.abs(seen[2] - c[2]) / LIKE_TONE / 2 : Infinity)));
  const taken = [];
  for (let i = 0; i < tiles.length; i++) {
    for (const end of [0, 1]) {
      const other = (i + (end ? 1 : tiles.length - 1)) % tiles.length;
      const [f, g] = [frames[i], frames[other]];
      const [tile, next] = [tiles[i], tiles[other]];
      const reach = Math.min(Math.round(CORNER_REACH / WALL_PIXEL), tile.w >> 1);
      const fromCorner = (t, atEnd, m) => {
        const x = Math.min(t.w - 1, Math.round(m / WALL_PIXEL));
        return atEnd ? t.w - 1 - x : x;
      };
      const strips = new Uint8Array(tile.h);
      const most = new Uint8Array(tile.h); // (as far as the other wall is near)
      for (let y = 0; y < tile.h; y++) {
        if (y % 12 === 11) yield;
        const own = CORNER_LOOKS.slice(1).map(m => lookedUp(tile, fromCorner(tile, end, m), y));
        const its = CORNER_LOOKS.map(m => lookedUp(next, fromCorner(next, !end, m), y));
        let [sum, best] = [0, 1];
        for (let n = 0; n < reach; n++) {
          const x = end ? tile.w - 1 - n : n;
          const o = ((tile.y + y) * width + tile.x + x) * 4;
          if (data[o + 3] > 127) break;
          if (!pixels[o + 3] || depths[o + 2] < 128) continue;
          const place = placeAt(tile, x, y);
          const along = (x + 0.5) * WALL_PIXEL;
          const [px, pz] = [f.x + f.ux * along + f.nx * place - g.x, f.z + f.uz * along + f.nz * place - g.z];
          const there = Math.max(0, Math.min(next.w - 1, Math.floor((px * g.ux + pz * g.uz) / WALL_PIXEL)));
          if (Math.abs(px * g.nx + pz * g.nz - placeAt(next, there, y)) > CORNER_NEAR) break;
          most[y] = n + 1;
          const [r, gr, b] = [pixels[o], pixels[o + 1], pixels[o + 2]];
          const all = r + gr + b + 1;
          const seen = [r / all, b / all, Math.log(Math.max(DARKEST, (0.299 * r + 0.587 * gr + 0.114 * b) / 255))];
          const [mine, theirs] = [unlike(seen, own), unlike(seen, its)];
          // (what looks like neither wall, a pipe in the corner, speaks against it: the strip starts at the corner itself)
          sum += theirs < LIKE_OTHER && theirs < mine * 0.6 && mine > 1.2 ? 1 : -1;
          if (sum > best) {
            best = sum;
            strips[y] = n + 1;
          }
        }
      }
      taken.push({ tile, end, strips, most });
    }
  }
  for (const { tile, end, strips, most } of taken) {
    // (as wide as the rows round it say: no teeth)
    const wide = Array.from(strips, (_, y) => Array.from({ length: 9 }, (_, k) => strips[Math.max(0, Math.min(tile.h - 1, y + k - 4))]).sort((a, b) => a - b)[4]);
    if (wide.filter(Boolean).length < tile.h * CORNER_TALL) continue;
    let below = 0;
    for (let y = 0; y < tile.h; y++) {
      // (rows that could not tell, between rows that could)
      let above = y;
      while (above < tile.h && !wide[above]) above++;
      const strip = wide[y] || Math.min(below, wide[above] || 0, most[y]);
      if (wide[y]) below = wide[y];
      for (let n = -WALL_GAP; strip && n < strip; n++) {
        const x = tile.x + (end ? tile.w - 1 - n : n);
        if (x >= 0 && x < width) data[((tile.y + y) * width + x) * 4 + 2] = 0;
      }
    }
  }
}

/**
 * Which of the room's walls a spot on the scan belongs to (its slot), or -1: the nearest one within `reach` m. `map`:
 * { layout, data } of wallPaintMap, once there is one: the walls are where it says, not on the outline.
 */
export function wallAt(frames, { x, y, z }, map = null, reach = 0.35) {
  let best = -1;
  let nearest = reach;
  frames.forEach((f, i) => {
    const along = (x - f.x) * f.ux + (z - f.z) * f.uz;
    const beyond = Math.max(0, -along, along - f.length);
    let place = 0;
    const tile = map?.layout.tiles[i];
    if (tile) {
      const px = tile.x + Math.max(0, Math.min(tile.w - 1, Math.floor(along / WALL_PIXEL)));
      const py = tile.y + Math.max(0, Math.min(tile.h - 1, Math.floor(y / WALL_PIXEL)));
      place = (map.data[(py * map.layout.width + px) * 4 + 2] / 255 * 2 - 1) * WALL_REACH;
    }
    const front = Math.abs((x - f.x) * f.nx + (z - f.z) * f.nz - place);
    const far = Math.hypot(beyond, front);
    if (far < nearest) {
      nearest = far;
      best = f.slot;
    }
  });
  return best;
}
