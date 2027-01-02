/**
 * New paint on a scanned room's walls. Each wall is looked at straight on, as a flat picture (WALL_PIXEL a pixel) of what
 * the scan and the cloud's patches show there and how far in front of the room's outline it stands. From that picture:
 * - its shade in corners and round what hangs there; the room's light on it comes from the room itself (wallGlow.js);
 * - its old colour, and how clean it was: a clean wall's own surface, its cables and seams, shows through the new paint;
 * - which of it is wall: not what hangs on it or stands before it.
 * The scan and the patches are both painted from it, so they always match. Same rules for every room.
 */

/** Size of a wall picture's pixel (m), and how far from the outline (m) it reaches, both ways (a window's bay is deep). */
export const WALL_PIXEL = 0.02;
export const WALL_REACH = 0.8;
/** Pixels between two walls in the picture of all. */
export const WALL_GAP = 2;
/** A cabinet that fills this share of a wall is all there is to it. */
const CABINET_WALL = 0.8;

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
 * The doors, windows, curtains, cabinets, shelves and pipes the cloud knew in the photos ([{ kind, a: [x, z], b: [x, z],
 * low, high }], on the wall's line) as they lie on `frames`: [{ wall, kind, from, to, low, high }] in metres along and up.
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
/** Whether wall `slot` of the room is a built-in cabinet nearly from end to end: there is nothing on it to paint. */
export function isCabinetWall(polygon, height, openings, slot) {
  if (!openings?.some(o => o.kind === 'cabinet')) return false;
  const frames = wallFrames(polygon);
  const whole = frames.reduce((sum, f) => sum + (f.slot === slot ? f.length * height : 0), 0);
  const filled = openingsOn(frames, openings).reduce((sum, o) => {
    const f = frames[o.wall];
    if (o.kind !== 'cabinet' || f.slot !== slot) return sum;
    return sum + (Math.min(f.length, o.to) - Math.max(0, o.from)) * (Math.min(height, o.high) - Math.max(0, o.low));
  }, 0);
  return whole > 0 && filled > CABINET_WALL * whole;
}

export function wallLayout(frames, height) {
  const h = Math.max(8, Math.round(height / WALL_PIXEL));
  let y = WALL_GAP;
  let width = 8;
  const tiles = frames.map(frame => {
    const w = Math.max(4, Math.round(frame.length / WALL_PIXEL));
    const tile = { x: WALL_GAP, y, w, h };
    // (each has a rim of its own)
    y += h + WALL_GAP * 2;
    width = Math.max(width, w + WALL_GAP * 2);
    return tile;
  });
  return { width, height: y, tiles };
}

/** Block (pixels) the wall's surface is worked out in. */
const SURFACE_BLOCK = 6;
/** A thing's front stands this far off the wall (m); steps in depth larger than JUMP (m a pixel) part it from the wall. */
const THING_OFF = 0.06;
const THING_IN = 0.1;
const JUMP = 0.018;
/** No colour is told darker than this. */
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
/** What a filled hole counts beside the scan: it was put where the room's outline is, and the wall may stand before that. */
const FILLED_COUNTS = 0.2;

/** The wall's own surface: how far (m) in front of the outline it lies, in blocks, behind whatever stands before it.
 * `scanned` is 1 where the scan saw it, 0 where a hole was filled. */
function* wallSurface(depth, scanned, w, h) {
  const b = SURFACE_BLOCK;
  const bw = Math.ceil(w / b);
  const bh = Math.ceil(h / b);
  const cells = new Float32Array(bw * bh).fill(NaN);
  const counts = new Float32Array(bw * bh);
  const some = new Float32Array(b * b);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let n = 0;
      let own = 0;
      for (let r = y * b; r < Math.min(h, y * b + b); r++) {
        for (let i = x * b; i < Math.min(w, x * b + b); i++) {
          const d = depth[r * w + i];
          if (Number.isNaN(d)) continue;
          some[n++] = d;
          own += scanned[r * w + i];
        }
      }
      if (n < 6) continue;
      cells[y * bw + x] = shareOf(some, n, 0.4);
      counts[y * bw + x] = own * 2 >= n ? 1 : FILLED_COUNTS;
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
  cells.forEach((d, k) => {
    if (Number.isNaN(d)) return;
    whole[binOf(d)] += counts[k];
    seen += counts[k];
  });
  const count = new Float32Array(bins);
  const near = (list, k) => list[k] + ((list[k - 1] || 0) + (list[k + 1] || 0)) * 0.8;
  const surface = new Float32Array(bw * bh).fill(NaN);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const [y0, y1, x0, x1] = [Math.max(0, y - reach), Math.min(bh - 1, y + reach), Math.max(0, x - reach), Math.min(bw - 1, x + reach)];
      let n = 0;
      let all = 0;
      count.fill(0);
      for (let r = y0; r <= y1; r++) {
        for (let i = x0; i <= x1; i++) {
          const d = cells[r * bw + i];
          if (Number.isNaN(d)) continue;
          count[binOf(d)] += counts[r * bw + i];
          all += counts[r * bw + i];
          n++;
        }
      }
      if (n < 8) continue;
      let best = 0;
      let most = -1;
      for (let k = 0; k < bins; k++) {
        if (!count[k]) continue;
        const score = near(count, k) / all + WHOLE_COUNTS * near(whole, k) / seen;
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

/** How many pixels the largest area of `cells` has. */
function largest(cells, w, h) {
  const had = new Uint8Array(w * h);
  let most = 0;
  for (let start = 0; start < w * h; start++) {
    if (had[start] || !cells[start]) continue;
    const list = [start];
    had[start] = 1;
    for (let i = 0; i < list.length; i++) {
      const x = list[i] % w;
      for (const k of [x > 0 ? list[i] - 1 : -1, x < w - 1 ? list[i] + 1 : -1, list[i] - w, list[i] + w]) {
        if (k < 0 || k >= w * h || had[k] || !cells[k]) continue;
        had[k] = 1;
        list.push(k);
      }
    }
    most = Math.max(most, list.length);
  }
  return most;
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

/** Where the old wall's marks (log of their brightness) are this faint it was clean, and its own surface, with the fine
 * shades on it, shows through new paint; where they are this strong nothing of it does. Told over so many cells. */
const CLEAN = [0.03, 0.085];
/** In a photo darker than this there is more noise than wall. */
const TOO_DARK = [Math.log(0.06), Math.log(0.13)];
const CLEAN_ROUND = 3;

/** How clean the wall was round every cell of its colours (wallColours): 1 to 0. */
function* cleanness({ cells: [, , tone], w: bw, h: bh }, isWall, colourOf, w, h) {
  const marks = new Float32Array(bw * bh).fill(NaN);
  const seen = [0, 0, 0];
  const some = [];
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      some.length = 0;
      for (let q = y * COLOUR_BLOCK; q < Math.min(h, (y + 1) * COLOUR_BLOCK); q++) {
        for (let i = x * COLOUR_BLOCK; i < Math.min(w, (x + 1) * COLOUR_BLOCK); i++) {
          if (!isWall(q * w + i)) continue;
          colourOf(q * w + i, seen);
          some.push(Math.abs(seen[2] - between(tone, bw, bh, (i + 0.5) / COLOUR_BLOCK - 0.5, (q + 0.5) / COLOUR_BLOCK - 0.5)));
        }
      }
      if (some.length > 5) marks[y * bw + x] = some.sort((a, b) => a - b)[Math.floor(some.length * 0.6)];
    }
    if (y % 8 === 7) yield;
  }
  const clean = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      some.length = 0;
      for (let q = Math.max(0, y - CLEAN_ROUND); q <= Math.min(bh - 1, y + CLEAN_ROUND); q++) {
        for (let i = Math.max(0, x - CLEAN_ROUND); i <= Math.min(bw - 1, x + CLEAN_ROUND); i++) if (!Number.isNaN(marks[q * bw + i])) some.push(marks[q * bw + i]);
      }
      if (some.length < 8) continue;
      const usual = some.sort((a, b) => a - b)[Math.floor(some.length * 0.6)];
      const lit = Math.max(0, Math.min(1, (tone[y * bw + x] - TOO_DARK[0]) / (TOO_DARK[1] - TOO_DARK[0]))) || 0;
      clean[y * bw + x] = lit * (1 - Math.max(0, Math.min(1, (usual - CLEAN[0]) / (CLEAN[1] - CLEAN[0]))));
    }
    if (y % 8 === 7) yield;
  }
  return yield* soften(clean, bw, bh, 1);
}

/** A switch, a curtain's rod, a strip of trim: what is flat on the wall and not in its colour. A pixel belongs to one from
 * this far off the wall's hue (shares of red and blue together); one is as far off as the second on average, and by its
 * brightness (0 to 1) times that as much as the third (a dark spot's hue is noise), of so many pixels at least. One
 * thicker than so many pixels fills this share of its box and has so many pixels at most: else it is the wall in another
 * colour. */
const FLAT_HUE = [0.05, 0.085, 0.028];
const FLAT_LEAST = 9;
const FLAT_THICK = 2.6;
const FLAT_FILLS = 0.6;
const FLAT_MOST = 260;
const FLAT_CORNER = 20;

/** Which pixels of a wall are something flat on it (1), with a rim of one pixel. `ends`: its corners are so far in;
 * `counts`: whether a pixel says it is one (one is enough). */
function* flatThings({ cells: [red, blue], w: bw, h: bh }, isWall, colourOf, w, h, ends, counts) {
  const hue = new Float32Array(w * h);
  const seen = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (!isWall(k)) continue;
      colourOf(k, seen);
      const [cx, cy] = [(x + 0.5) / COLOUR_BLOCK - 0.5, (y + 0.5) / COLOUR_BLOCK - 0.5];
      hue[k] = Math.abs(seen[0] - between(red, bw, bh, cx, cy)) + Math.abs(seen[1] - between(blue, bw, bh, cx, cy));
    }
    if (y % 24 === 23) yield;
  }
  const flat = new Uint8Array(w * h);
  const had = new Uint8Array(w * h);
  const list = [];
  for (let start = 0; start < w * h; start++) {
    if (had[start] || hue[start] < FLAT_HUE[0]) continue;
    list.length = 0;
    list.push(start);
    had[start] = 1;
    let sum = 0;
    let strong = 0;
    let [x0, x1, y0, y1] = [w, 0, h, 0];
    for (let i = 0; i < list.length; i++) {
      const x = list[i] % w;
      const y = (list[i] - x) / w;
      sum += hue[list[i]];
      colourOf(list[i], seen);
      strong += hue[list[i]] * Math.exp(seen[2]);
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
      for (let q = Math.max(0, y - 1); q <= Math.min(h - 1, y + 1); q++) {
        for (let p = Math.max(0, x - 1); p <= Math.min(w - 1, x + 1); p++) {
          const k = q * w + p;
          if (had[k] || hue[k] < FLAT_HUE[0]) continue;
          had[k] = 1;
          list.push(k);
        }
      }
    }
    const [wide, tall] = [x1 - x0 + 1, y1 - y0 + 1];
    if (list.length < FLAT_LEAST || sum < FLAT_HUE[1] * list.length || strong < FLAT_HUE[2] * list.length || !list.some(counts)) continue;
    // (a piece of what runs along under the ceiling: that is left whole (underTrim) or not at all)
    if (y0 >= h - TRIM - 1 && wide > 2 * tall) continue;
    // (a streak in a corner is the other wall's, or its shade)
    if (tall > 3 * wide && (x0 < ends[0] + FLAT_CORNER || x1 >= w - ends[1] - FLAT_CORNER)) continue;
    if (list.length > FLAT_THICK * Math.max(wide, tall) && (list.length > FLAT_MOST || list.length < FLAT_FILLS * wide * tall)) continue;
    for (const k of list) {
      const x = k % w;
      const y = (k - x) / w;
      for (let q = Math.max(0, y - 1); q <= Math.min(h - 1, y + 1); q++) for (let p = Math.max(0, x - 1); p <= Math.min(w - 1, x + 1); p++) flat[q * w + p] = 1;
    }
    yield;
  }
  return flat;
}

/** A pipe that runs up a corner is painted with the walls: a thing at the wall's end, at most so many pixels wide, in at
 * least so many rows. */
const PIPE_WIDE = 11;
const PIPE_ROWS = 18;

function paintPipes(thing, w, h, ends) {
  for (const atEnd of [false, true]) {
    const at = (x, y) => y * w + (atEnd ? w - 1 - ends[1] - x : ends[0] + x);
    const rows = [];
    for (let y = 0; y < h; y++) {
      let far = 0;
      for (let x = 0; x <= PIPE_WIDE; x++) if (thing[at(x, y)]) far = x + 1;
      if (far && far <= PIPE_WIDE) rows.push([y, far]);
    }
    if (rows.length >= PIPE_ROWS) for (const [y, far] of rows) for (let x = 0; x < far; x++) thing[at(x, y)] = 0;
  }
}

/** Colours of a wall (wallColours) without what is small on it, a switch or a stain: each cell the middle one of so many
 * cells round it. */
const PLAIN_ROUND = 2;

function* plainColours({ cells, w: bw, h: bh }) {
  const plain = [];
  const some = new Float32Array((PLAIN_ROUND * 2 + 1) ** 2);
  for (const cell of cells) {
    const to = new Float32Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        let n = 0;
        for (let q = Math.max(0, y - PLAIN_ROUND); q <= Math.min(bh - 1, y + PLAIN_ROUND); q++) for (let i = Math.max(0, x - PLAIN_ROUND); i <= Math.min(bw - 1, x + PLAIN_ROUND); i++) some[n++] = cell[q * bw + i];
        to[y * bw + x] = some.subarray(0, n).sort()[n >> 1];
      }
      if (y % 6 === 5) yield;
    }
    plain.push(yield* soften(to, bw, bh, 1));
  }
  return { cells: plain, w: bw, h: bh };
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

/** An opening's edge this near (pixels) a corner that stands inside the outline is the corner's. */
const AT_CORNER = 6;
/** How far a cabinet stands out is measured on so many pixels beside the corner. */
const CABINET_SIDE = 7;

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
const PAST_LINE = 7;
const PALE = 0.45;

/** A small thing's or an air conditioner's box may be so far off (pixels); an air conditioner's hose goes at most so far on
 * from it; and what is so far off the wall's hue, so much lighter or, in a small thing, darker (log) is it, not the wall. */
const BOX_OFF = 3;
const HOSE = 45;
const THING_HUE = 0.045;
const THING_LIGHT = 0.3;
const THING_DARK = 0.45;
const THING_OWN = 0.1;
const MOST_DARK = 0.6;
/** Up to so large (pixels, its short and its long side) it is a switch or socket, and its whole box when less than this share of
 * that stands out. */
const PLATE = [7, 12];
const PLATE_FOUND = 0.25;
/** A curtain's rod goes on past it at most so far, so thick, with gaps so wide (pixels) where the photos lost it. */
const ROD = 45;
const ROD_THICK = 5;
const ROD_GAP = 6;
const ROD_BAND = [9, 7];
const ROD_WALL = Math.log(0.25);
/** (What stands out less than this share of what the rod did so far is not it.) */
const ROD_PLAIN = 0.4;
/** In a wall's flat picture, which has no noise, a rod is as little as this off what a thing is else. */
const ROD_CALM = 0.5;
/** ... and in a curtain's box the wall shows beside it at most so far in (pixels): what is at most this far off the hue and the
 * light (log) of the wall just next to it, when no more than this share of the curtain is. */
const CURTAIN_SIDE = 24;
const BESIDE_HUE = 0.028;
const BESIDE_LIGHT = 0.35;
const CURTAIN_LIKE = 0.3;
/** (Its edge moves at most so far, in pixels, from one row to the next.) */
const RAGGED = 0.7;

/**
 * Finds small things on the wall (switches, carvings) and air conditioners with their hoses by their own outline in and round
 * their boxes, the ends of the curtains' rods, and the wall that shows in a curtain's box beside it. Changes `open`, `thing`
 * and `depth` (see wallPaintMap). `here`: the openings, `edges`: their boxes in pixels, `calm`:
 * whether a pixel is the wall's flat picture's.
 */
function* outlineThings(here, edges, open, thing, behind, depth, { cells, w: sw, h: sh, block }, { cells: [red, blue, tone], w: cw, h: ch }, colourOf, w, h, calm) {
  const seen = [0, 0, 0];
  // how far off the wall (m), off its hue, and lighter than it (log) a pixel is; null: not seen
  const unlike = k => {
    if (Number.isNaN(behind[k])) return null;
    const x = k % w;
    const y = (k - x) / w;
    colourOf(k, seen);
    const [cx, cy] = [(x + 0.5) / COLOUR_BLOCK - 0.5, (y + 0.5) / COLOUR_BLOCK - 0.5];
    return [
      behind[k] - between(cells, sw, sh, (x + 0.5) / block - 0.5, (y + 0.5) / block - 0.5),
      Math.abs(seen[0] - between(red, cw, ch, cx, cy)) + Math.abs(seen[1] - between(blue, cw, ch, cx, cy)),
      seen[2] - between(tone, cw, ch, cx, cy)
    ];
  };
  const wallAgain = k => {
    open[k] = 0;
    thing[k] = 0;
    if (!Number.isNaN(behind[k])) depth[k] = behind[k];
  };
  for (const [n, { kind }] of here.entries()) {
    const [x0, x1, y0, y1] = edges[n];
    if (kind === 'thing' || kind === 'air') {
      const air = kind === 'air';
      const mask = new Uint8Array(w * h);
      const list = [];
      const isIt = (k, inBox) => {
        const at = unlike(k);
        if (!at) return false;
        const [off, hue, light] = at;
        if (!inBox) return hue > THING_HUE && light > -THING_DARK;
        return hue > THING_HUE || (inBox !== 'seen' && off > THING_OFF / 2) || ((air || shadeToo) && light > THING_LIGHT) || (shadeToo && light < -THING_DARK);
      };
      // (a black switch is only darker; where the thing has a colour of its own, what is darker or lighter is a shadow's edge)
      // (nor is a switch's: most of its box is dark and but its lamp has a colour)
      let shadeToo = false;
      if (!air) {
        let own = 0;
        let dark = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
          if (isIt(y * w + x, true)) own++;
          if (unlike(y * w + x)?.[2] < -THING_DARK) dark++;
        }
        shadeToo = own < THING_OWN * (x1 - x0) * (y1 - y0) || dark > MOST_DARK * (x1 - x0) * (y1 - y0);
      }
      // (a switch's box is right: round it on a stained wall much is darker than the rest)
      const plate = !air && Math.min(x1 - x0, y1 - y0) <= PLATE[0] && Math.max(x1 - x0, y1 - y0) <= PLATE[1];
      const round = plate ? 0 : BOX_OFF;
      const [bx0, bx1, by0, by1] = [Math.max(0, x0 - round), Math.min(w, x1 + round), Math.max(0, y0 - round), Math.min(h, y1 + round)];
      for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) if (isIt(y * w + x, true)) { mask[y * w + x] = 1; list.push(y * w + x); }
      yield;
      if (air) {
        const own = list.length;
        for (let i = 0; i < list.length; i++) {
          const x = list[i] % w;
          const y = (list[i] - x) / w;
          for (let q = Math.max(0, y - 1); q <= Math.min(h - 1, y + 1); q++) {
            for (let p = Math.max(0, x - 1); p <= Math.min(w - 1, x + 1); p++) {
              const k = q * w + p;
              if (mask[k] || p < x0 - HOSE || p >= x1 + HOSE || q < y0 - HOSE || q >= y1 + BOX_OFF || (open[k] && open[k] !== AIR) || !isIt(k, false)) continue;
              mask[k] = 1;
              list.push(k);
            }
          }
        }
        // (a hose is narrow: what grows as large as the thing itself is the wall in another light)
        if (list.length > 1.5 * own) for (const k of list.splice(own)) mask[k] = 0;
        yield;
      }
      let whole = yield* grow(yield* grow(mask, w, h, 1), w, h, 1, 0);
      // (what lies in the box beside the thing itself is a shadow's or a stain's)
      yield* dropSpecks(whole, w, h, 1, Math.max(FLAT_LEAST, 0.3 * largest(whole, w, h)));
      // (the scan swells out round a thing: what has the wall's own colour in its flat picture is the wall. Only now: it joins a hose to its air conditioner)
      if (!plate) {
        for (let k = 0; k < w * h; k++) if (whole[k] && calm(k) && !isIt(k, 'seen')) whole[k] = 0;
        whole = yield* grow(yield* grow(whole, w, h, 1), w, h, 1, 0);
        yield* dropSpecks(whole, w, h, 1, FLAT_LEAST);
      }
      // (a plate in the wall's own colour has no outline to find: its box, then)
      let found = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (whole[y * w + x]) found++;
      if (plate && found < PLATE_FOUND * (x1 - x0) * (y1 - y0)) {
        whole.fill(0);
        for (let y = y0; y < y1; y++) whole.fill(1, y * w + x0, y * w + x1);
      }
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (open[y * w + x] === (air ? AIR : SMALL)) wallAgain(y * w + x);
      for (let k = 0; k < w * h; k++) {
        if (!whole[k] || open[k]) continue;
        open[k] = 2;
        thing[k] = 0;
        depth[k] = NaN;
      }
      yield;
    }
    if (kind === 'curtain') {
      for (const way of [1, -1]) {
        // each row beside the wall just next to it there
        const beside = [];
        for (let y = y0; y < y1; y += 4) {
          const some = [];
          for (let q = Math.max(y0, y - 6); q < Math.min(y1, y + 7); q += 2) {
            for (let c = 3; c < 12; c++) {
              const x = way > 0 ? x0 - c : x1 - 1 + c;
              if (x < 0 || x >= w || open[q * w + x] || !(Math.abs(unlike(q * w + x)?.[0]) < THING_OFF)) continue;
              some.push(seen.slice());
            }
          }
          beside.push(some.length < 12 ? null : [0, 1, 2].map(c => some.map(v => v[c]).sort((a, b) => a - b)[some.length >> 1]));
        }
        const same = (y, n) => {
          const x = way > 0 ? x0 + n : x1 - 1 - n;
          const wall = beside[y - y0 >> 2];
          if (!wall || x < 0 || x >= w || Number.isNaN(behind[y * w + x])) return false;
          colourOf(y * w + x, seen);
          return Math.abs(seen[0] - wall[0]) + Math.abs(seen[1] - wall[1]) < BESIDE_HUE && Math.abs(seen[2] - wall[2]) < BESIDE_LIGHT;
        };
        // (a curtain in the wall's colour is left as it was found)
        let [like, all] = [0, 0];
        for (let y = y0; y < y1; y += 3) for (let k = x1 - x0 >> 2; k < x1 - x0 >> 1; k += 3) if (beside[y - y0 >> 2]) { all++; if (same(y, k)) like++; }
        yield;
        if (all < 20 || like > CURTAIN_LIKE * all) continue;
        const goes = [];
        for (let y = y0; y < y1; y++) {
          let n = 0;
          for (let miss = 0; n < CURTAIN_SIDE && miss < 2; n++) miss = same(y, n) ? 0 : miss + 1;
          goes.push(n < CURTAIN_SIDE ? Math.max(0, n - 2) : 0);
        }
        // (its edge is a calm line: where it jumps about, both are too dark to tell apart, and it stays as it was found.
        // Else the middle of the rows round each)
        let jumps = 0;
        for (let i = 1; i < goes.length; i++) jumps += Math.abs(goes[i] - goes[i - 1]);
        if (jumps > RAGGED * goes.length) continue;
        for (let y = y0; y < y1; y++) {
          const round = goes.slice(Math.max(0, y - y0 - 5), y - y0 + 6).sort((a, b) => a - b);
          for (let n = 0; n < round[round.length >> 1]; n++) {
            const k = y * w + (way > 0 ? x0 + n : x1 - 1 - n);
            if (open[k] === 3) wallAgain(k);
          }
        }
        yield;
      }
      for (const way of [-1, 1]) {
        const bits = [];
        let at = -1;
        let far = 0;
        const plain = [];
        for (let n = 1, gap = 0; n <= ROD && gap <= ROD_GAP; n++) {
          const x = way < 0 ? x0 - n : x1 - 1 + n;
          if (x < 0 || x >= w) break;
          // the run of pixels most unlike the wall, near to where the rod was (its shadow is less so, and specks past its end)
          let best = null;
          for (let y = Math.max(0, y1 - ROD_BAND[0]), start = -1, sums = []; y <= Math.min(h, y1 + ROD_BAND[1]); y++) {
            const it = y < Math.min(h, y1 + ROD_BAND[1]) ? unlike(y * w + x) : null;
            // (on a dark wall neither says much)
            const least = it && calm(y * w + x) ? ROD_CALM : 1;
            const on = it && seen[2] - it[2] > ROD_WALL && (it[1] > THING_HUE * least || it[2] < -THING_DARK * least);
            if (on && start < 0) [start, sums] = [y, []];
            if (on) sums.push(it[1] / THING_HUE - it[2] / THING_DARK);
            if (on || start < 0) continue;
            const sum = Math.max(...sums);
            // (without the paler or darker bits over and under it)
            const [low, tall] = [start + sums.findIndex(v => v > ROD_PLAIN * sum), y - start];
            let high = y;
            while (sums[high - 1 - start] <= ROD_PLAIN * sum) high--;
            const middle = (low + high - 1) / 2;
            if (tall <= ROD_THICK && (at < 0 || Math.abs(middle - at) <= 3 + gap / 2) && (!best || sum > best[3])) best = [middle, low, high, sum];
            start = -1;
          }
          if (!best || best[3] < ROD_PLAIN * (plain[plain.length >> 1] || 0)) {
            gap++;
            continue;
          }
          gap = 0;
          at = best[0];
          plain.push(best[3]);
          plain.sort((a, b) => a - b);
          far = n;
          bits.push([x, best[1], best[2]]);
        }
        if (bits.length < 4 || bits.length < 0.5 * far) continue;
        // (and across the gaps, from one bit to the next)
        bits.forEach(([x, from, to], n) => {
          const [next, low, high] = bits[n + 1] || [x + way, from, to];
          for (let i = 0; i < Math.abs(next - x); i++) {
            const share = i / Math.abs(next - x);
            for (let y = Math.round(from + (low - from) * share); y < Math.round(to + (high - to) * share); y++) {
              const k = y * w + x + way * i;
              if (open[k]) continue;
              open[k] = 2;
              thing[k] = 0;
              depth[k] = NaN;
            }
          }
        });
        yield;
      }
    }
  }
}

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
    // (a little past the straight line too, where some rows of the wall go on: bits of it beside a door)
    for (const side of [0, 1]) {
      const [edge, way] = side ? [x1 - 1, -1] : [x0, 1];
      for (let y = y0; y < y1; y++) {
        const start = Math.max(0, Math.round(sides[side](y)) - 1);
        for (let n = start; n < start + PAST_LINE; n++) {
          const k = y * w + edge + way * n;
          if (edge + way * n < x0 || edge + way * n >= x1 || !(off(k) < THING_OFF) || !looksWall(k, 1.5)) break;
          if (open[k] === 1 || open[k] === 2) {
            open[k] = 0;
            thing[k] = 0;
            depth[k] = behind[k];
          }
        }
      }
    }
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
 * side the wall is seen behind it), a pipe; and what the map keeps of it. */
const STANDS_OFF = 4;
const PIPE = 5;
/** A pipe's sides are looked for this far (pixels) from where the cloud saw them. */
const PIPE_SIDE = 4;
/** A window or shelves in the wall: what stands in there is no other wall's either. */
const RECESS = 6;
/** The boxes of a small thing and of an air conditioner, until their outline is found in them (outlineThings). */
const SMALL = 7;
const AIR = 8;
/** (a pipe's is low: from it to the wall's 0 the map passes no mark that would leave the wall beside it unpainted) */
export const OPEN_BYTE = [0, 255, 255, 255, 160, 40, 245];
/** From so far (m) behind the wall's surface to so far. */
export const RECESS_IN = [0.03, 0.45];
/** How far (m) a pipe comes out of its wall, at least and at most: what is there, in a corner too, is the pipe and not the
 * next wall. */
export const PIPE_OFF = 0.025;
export const PIPE_OUT = 0.22;
/** ... and where something flat is on the wall (flatThings). */
export const FLAT_BYTE = 60;
/** Alpha in the picture of the walls: what shows here is the wall's own flat picture (components/flatSheets.js), not the
 * scan. (What is a thing by the scan's depth is then left as it is in that picture.) And blue in that of the depths where
 * only that picture tells. */
export const SHEET_SEEN = 128;
export const SHEET_ALONE = 160;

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
/** Openings this near (pixels) over each other are one (joinOpenings). */
const JOIN = 14;
const RAIL = 22;
const WIDER = 50;

/** A door's or window's frame goes on at most this far (pixels) past it; the wall is looked up this far off, in thirds of
 * the side; and this share of a line of it does not look like that wall. */
const FRAME_MOST = 9;
const FRAME_WALL = [11, 20];
const FRAME_LIKE = 0.6;

/** An opening's edges ([left, right, foot, top], pixels) with the frame round it: what is still unlike the wall. */
function withFrame(edges, pixels, at, stride, w, h) {
  const colour = (x, y) => {
    const o = at + (y * stride + x) * 4;
    if (x < 0 || y < 0 || x >= w || y >= h || !pixels[o + 3]) return null;
    const [r, g, b] = [pixels[o], pixels[o + 1], pixels[o + 2]];
    return [r / (r + g + b + 1), b / (r + g + b + 1), Math.log(Math.max(DARKEST, (0.299 * r + 0.587 * g + 0.114 * b) / 255))];
  };
  const out = edges.slice();
  for (const side of [0, 1, 3]) {
    const way = side === 0 ? -1 : 1;
    const up = side === 3;
    const [start, end] = up ? [edges[0], edges[1]] : [edges[2], edges[3]];
    const spot = (n, j) => (up ? colour(j, edges[side] + n - 1) : colour(way < 0 ? edges[side] - n : edges[side] + n - 1, j));
    const third = Math.max(1, (end - start) / 3);
    const walls = [0, 1, 2].map(i => {
      const some = [];
      for (let j = Math.round(start + i * third); j < start + (i + 1) * third; j += 2) for (let n = FRAME_WALL[0]; n < FRAME_WALL[1]; n += 2) some.push(spot(n, j));
      const seen = some.filter(Boolean);
      return seen.length < 0.3 * some.length || !seen.length ? null : [0, 1, 2].map(c => seen.map(v => v[c]).sort((a, b) => a - b)[seen.length >> 1]);
    });
    let far = 0;
    for (let n = 1, miss = 0; n <= FRAME_MOST + 1 && miss < 2; n++) {
      const [other, all] = [[0, 0, 0], [0, 0, 0]];
      for (let j = start; j < end; j += 2) {
        const part = Math.min(2, Math.floor((j - start) / third));
        const wall = walls[part];
        const here = wall && spot(n, j);
        if (!here) continue;
        all[part]++;
        if (Math.abs(here[0] - wall[0]) + Math.abs(here[1] - wall[1]) > LIKE_HUE * 1.6 || Math.abs(here[2] - wall[2]) > LIKE_TONE * 1.2) other[part]++;
      }
      // (along all of the side: half of it is a shadow)
      if (all.some(v => v > third / 8) && all.every((v, part) => other[part] >= v * FRAME_LIKE)) {
        far = n;
        miss = 0;
      } else miss++;
    }
    // (what goes on and on is no frame: the light changes there)
    if (far <= FRAME_MOST) out[side] = Math.max(0, Math.min(up ? h : w, edges[side] + way * far));
  }
  return out;
}

/** A pipe's two sides, as (row => pixel from the left): a straight line each, which may lean, along where the colours change
 * from the pipe's to the wall's near `box`'s sides. */
function pipeSides(pixels, at, stride, w, [x0, x1, y0, y1]) {
  const middle = list => list.sort((a, b) => a - b)[list.length >> 1];
  const seen = (x, y) => x >= 0 && x < w && pixels[at + (y * stride + x) * 4 + 3] > 0;
  const colour = (x, y, c) => pixels[at + (y * stride + x) * 4 + c];
  const third = Math.max(1, (y1 - y0) / 3);
  const wide = x1 - x0;
  return [x0, x1].map((edge, side) => {
    const way = side ? 1 : -1;
    const goes = [0, 1, 2].map(part => {
      const found = [];
      for (let y = Math.round(y0 + part * third); y < Math.min(y1, y0 + (part + 1) * third); y++) {
        // (the pipe's colour in its middle there; its side is where half the way to the wall's is gone)
        const own = [0, 1, 2].map(c => middle(Array.from({ length: Math.max(1, wide >> 1) }, (_, i) => x0 + (wide >> 2) + i).filter(x => seen(x, y)).map(x => colour(x, y, c))));
        const off = x => Math.abs(colour(x, y, 0) - own[0]) + Math.abs(colour(x, y, 1) - own[1]) + Math.abs(colour(x, y, 2) - own[2]);
        const out = edge + way * PIPE_SIDE - side;
        if (own[0] === undefined || !seen(out, y) || off(out) < 40) continue;
        const half = off(out) / 2;
        let x = out;
        while ((x - (x0 + x1) / 2) * way > 0 && (!seen(x, y) || off(x) > half)) x -= way;
        found.push(side ? x + 1 : x);
      }
      return found.length > 4 ? middle(found) : NaN;
    });
    const known = goes.map((x, i) => [i, x]).filter(([, x]) => !Number.isNaN(x));
    if (!known.length) return () => edge;
    // (the straight line nearest to what the thirds say)
    const [mi, mx] = [0, 1].map(k => known.reduce((sum, v) => sum + v[k], 0) / known.length);
    const over = known.reduce((sum, [i]) => sum + (i - mi) ** 2, 0);
    const slope = over ? known.reduce((sum, [i, x]) => sum + (i - mi) * (x - mx), 0) / over : 0;
    return y => mx + slope * ((y - y0) / third - 0.5 - mi);
  });
}

/** A window over shelves in the wall is one opening with them: no strip of wall between, and the same sides (`edges`: see
 * openingEdges; changed). */
function joinOpenings(openings, edges) {
  openings.forEach(({ kind }, n) => {
    if (kind !== 'niche') return;
    openings.forEach((other, m) => {
      const [low, high] = edges[n][2] < edges[m][2] ? [edges[n], edges[m]] : [edges[m], edges[n]];
      const both = Math.min(low[1], high[1]) - Math.max(low[0], high[0]);
      if (m === n || (other.kind !== 'window' && other.kind !== 'niche') || Math.abs(high[2] - low[3]) > JOIN || both < 0.7 * Math.max(low[1] - low[0], high[1] - high[0])) return;
      low[3] = Math.max(low[3], high[2]);
      for (const [side, most] of [[0, Math.min], [1, Math.max]]) low[side] = high[side] = most(low[side], high[side]);
    });
  });
}

/** An opening's edges in its wall's picture (pixels: left, right, foot, top), each where the colours step most near it. */
function openingEdges(pixels, at, stride, w, h, { kind, from, to, low, high }) {
  const box = [[from, w], [to, w], [low, h], [high, h]].map(([v, most]) => Math.max(0, Math.min(most, Math.round(v / WALL_PIXEL))));
  // (its sides are looked for along it: pipeSides)
  if (kind === 'pipe' || kind === 'thing' || kind === 'air') return box;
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
  if (kind === 'door' || kind === 'window' || kind === 'niche') return withFrame(edges, pixels, at, stride, w, h);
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
      // (at least half way from the wall's colour to its own, or past that in a dark fold)
      const goes = here && above && above.reduce((sum, v, c) => sum + (here[c] - v) * (own[c] - v), 0) / Math.max(1, apart(own, above) ** 2);
      const aside = goes > 0.5 && Math.sqrt(Math.max(0, apart(here, above) ** 2 - (goes * apart(own, above)) ** 2));
      if (goes > 0.5 && aside < 0.5 * goes * apart(own, above)) {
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

/**
 * The map the walls are painted from, in steps. `pixels`: RGBA of the picture of all walls (wallLayout; rows from the
 * floor up): its colour, alpha 0 where nothing is (SHEET_SEEN). `depths`: RGBA of the same: how far in front of the outline it is
 * (-WALL_REACH..WALL_REACH, as red * 256 + green), blue 255 where it is the scan (0: a patch; SHEET_ALONE).
 * `openings`: doors, curtains and windows (openingsOn): left as they are. `ceiling`: its height and colour along each
 * wall (ceilingLine), if known. `outer`: whether the corner each wall starts at stands out into the room (outerCorners).
 * Returns { width, height, data, old, ends, flat, bright }: a pixel's red is its shade in corners
 * and round things (LIGHT_BYTE: none; wallGlowSteps puts the room's light on it), green how much of it is
 * wall, blue where the wall's surface is (-WALL_REACH..WALL_REACH), alpha what of it is a door, window, picture or curtain (OPEN_BYTE); `old` is
 * the walls' old colours, a quarter the size (shares of red and blue, brightness as 1 + log / 4), and in as many rows
 * after them, in the lower half of a wall's, the tint of the light there (red and blue, 128: none) and in green how much
 * higher than the room's height the ceiling is (128: none, TOP_RANGE either way), in the upper the ceiling's colour beside
 * it (alpha 0: not seen); `ends`
 * how far (m) from each wall's outline's ends its corners are; `flat` the plane it lies about (planeOf); `bright` how bright white paint looks in these photos.
 */
/** The moulding under a ceiling is no wall: at most so high (pixels) in the picture, this much lighter (log) than the wall under it
 * and this far off its hue; along at least this share of the wall, looked up over so many pixels to both sides. */
const TRIM = 9;
const TRIM_LIGHT = 0.22;
const TRIM_HUE = 0.022;
const TRIM_MOST = 0.55;
const TRIM_ROUND = 50;
const TRIM_JUMPS = 0.08;
const TRIM_FAR = 0.05;

/** The ceiling's line along a wall (ceilingLine), lowered to under the moulding, where there is one. */
function underTrim(line, pixels, at, stride, w, h) {
  if (!line) return line;
  const look = (x, y) => {
    const o = at + (y * stride + x) * 4;
    const all = pixels[o] + pixels[o + 1] + pixels[o + 2] + 1;
    return pixels[o + 3] ? [pixels[o] / all, pixels[o + 2] / all, Math.log(Math.max(DARKEST, all / 765))] : null;
  };
  const middle = list => list.sort((a, b) => a - b)[list.length >> 1];
  const foot = new Float32Array(w).fill(NaN);
  const pale = [[], [], []];
  const offs = [];
  let known = 0;
  for (let x = 0; x < w; x++) {
    const under = [];
    for (let y = h - TRIM - 8; y < h - TRIM; y++) for (const p of [x - 1, x, x + 1]) if (p >= 0 && p < w) { const seen = look(p, y); if (seen) under.push(seen); }
    if (under.length < 8) continue;
    known++;
    const wall = [0, 1, 2].map(c => middle(under.map(v => v[c])));
    let low = h;
    for (let y = h - 1, miss = 0; y >= h - TRIM && miss < 2; y--) {
      // (the ceiling's edge may show over it)
      const seen = look(x, y);
      const other = seen && Math.abs(seen[0] - wall[0]) + Math.abs(seen[1] - wall[1]) > TRIM_HUE;
      if (other && seen[2] - wall[2] > TRIM_LIGHT) {
        low = y;
        offs.push(Math.abs(seen[0] - wall[0]) + Math.abs(seen[1] - wall[1]));
        for (let c = 0; c < 3; c++) pale[c].push(pixels[at + (y * stride + x) * 4 + c]);
      }
      miss = other ? 0 : miss + 1;
    }
    if (low < h && low > h - TRIM) foot[x] = low;
    else if (low < h) known--;
  }
  const all = Array.from(foot).filter(v => !Number.isNaN(v));
  if (all.length < TRIM_MOST * known || all.length < 20) return line;
  const usual = middle(all);
  // (a moulding's lower edge is a line: old paint coming off up there has none)
  let jumps = 0;
  for (let x = 1; x < w; x++) if (Math.abs(foot[x] - foot[x - 1]) > 1) jumps++;
  if (jumps > TRIM_JUMPS * all.length) return line;
  const feet = Array.from(line.top, (_, i) => {
    const x = Math.round(i * line.step / WALL_PIXEL);
    const near = Array.from(foot.subarray(Math.max(0, x - TRIM_ROUND), Math.max(0, x + TRIM_ROUND))).filter(v => !Number.isNaN(v));
    return near.length > TRIM_ROUND / 2 ? near.reduce((sum, v) => sum + v, 0) / near.length : usual;
  });
  // (over the line only what has not the moulding's colour is a bit of wall, where the two are far apart)
  const own = middle(offs) > TRIM_FAR ? pale.map(middle) : [0, 0, 0];
  const sky = Uint8Array.from({ length: line.top.length * 3 }, (_, i) => own[i % 3]);
  return { ...line, sky, top: Float32Array.from(line.top, (v, i) => Math.min(v, (feet[i] - h) * WALL_PIXEL)) };
}

/** Cabinets that fill a wall up to its corner stand out before it there: the next wall ends at their front, in one straight
 * line, and what the scan shows of it beside them is left. */
function endAtCabinets(walls, tiles, outward) {
  walls.forEach(({ cabinets, front }, i) => {
    const { w } = tiles[i];
    for (const [x0, x1, y0, y1] of cabinets) {
      for (const atEnd of [false, true]) {
        if (atEnd ? x1 < w - AT_CORNER || outward[(i + 1) % walls.length] : x0 > AT_CORNER || outward[i]) continue;
        const some = new Float32Array(CABINET_SIDE * (y1 - y0));
        let count = 0;
        for (let y = y0; y < y1; y++) {
          for (let n = 0; n < CABINET_SIDE; n++) {
            const off = front[y * w + (atEnd ? w - 1 - n : n)];
            if (off > 0) some[count++] = off;
          }
        }
        const out = count > some.length / 4 ? Math.round(shareOf(some, count, 0.75) / WALL_PIXEL) : 0;
        const next = (i + (atEnd ? 1 : walls.length - 1)) % walls.length;
        if (out < 3 || out > tiles[next].w >> 2) continue;
        for (let y = y0; y < y1; y++) {
          for (let n = 0; n < out; n++) {
            const k = y * tiles[next].w + (atEnd ? n : tiles[next].w - 1 - n);
            if (!walls[next].open[k]) walls[next].open[k] = 1;
          }
        }
      }
    }
  });
}

export function* wallPaintMap(pixels, depths, layout, openings = null, ceiling = null, outer = null) {
  const { width, height, tiles } = layout;
  const data = new Uint8Array(width * height * 4);
  const walls = [];
  ceiling = ceiling?.map((line, i) => underTrim(line, pixels, (tiles[i].y * width + tiles[i].x) * 4, width, tiles[i].w, tiles[i].h));
  const lumas = new Uint32Array(256);
  let all = 0;
  for (let i = 0; i < tiles.length; i++) {
    const { x: left, y: low, w, h } = tiles[i];
    const at = (low * width + left) * 4;
    const depth = new Float32Array(w * h).fill(NaN);
    const scanned = new Uint8Array(w * h);
    let seen = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = at + (y * width + x) * 4;
        if (!pixels[o + 3]) continue;
        if (depths[o + 2] > 127) {
          scanned[y * w + x] = 1;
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
    const calm = k => pixels[at + ((k - k % w) / w * width + k % w) * 4 + 3] === SHEET_SEEN;
    // (what is part of a wall's flat picture stands before nothing)
    const front = depth.map((v, k) => (calm(k) ? NaN : v));
    const boxes = [];
    const cabinets = [];
    const here = (openings || []).filter(opening => opening.wall === i);
    const edges = here.map(opening => openingEdges(pixels, at, width, w, h, opening));
    joinOpenings(here, edges);
    for (const [n, opening] of here.entries()) {
      const [x0, x1, y0, y1] = edges[n];
      if (opening.kind === 'picture' || opening.kind === 'door') boxes.push([x0, x1, y0, y1]);
      if (opening.kind === 'cabinet') cabinets.push(edges[n]);
      const sides = opening.kind === 'pipe' ? pipeSides(pixels, at, width, w, edges[n]) : null;
      yield;
      for (let y = y0; y < y1; y++) {
        const [from, to] = sides ? sides.map(side => Math.max(0, Math.min(w, Math.round(side(y))))) : [x0, x1];
        for (let x = from; x < to; x++) {
          if (!open[y * w + x]) seen--;
          else if (opening.kind !== 'pipe') continue;
          open[y * w + x] = { picture: 2, curtain: 3, pipe: PIPE, window: RECESS, niche: RECESS, thing: SMALL, air: AIR }[opening.kind] || 1;
          depth[y * w + x] = NaN;
        }
      }
    }
    yield;
    if (seen < 60) {
      walls.push({ open, front, cabinets });
      continue;
    }
    const surface = yield* wallSurface(depth, scanned, w, h);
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
    // (nothing stands off the wall where only its flat picture is)
    for (let k = 0; k < w * h; k++) if (depths[at + ((k - k % w) / w * width + k % w) * 4 + 2] === SHEET_ALONE) thing[k] = 0;
    yield;
    yield* outlineThings(here, edges, open, thing, behind, depth, surface, colours, colourOf, w, h, calm);
    yield* wallRoundThings(open, thing, boxes, behind, depth, surface, colours, colourOf, w, h);
    yield;
    const plain = yield* plainColours(colours);
    const clean = yield* cleanness(colours, k => !thing[k] && !open[k] && !Number.isNaN(depth[k]), colourOf, w, h);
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
    walls.push({ open, front, cabinets, place: yield* soften(depth, w, h, 1), thing, colourOf, colours: plain, clean, calm });
    yield;
  }
  endsOf(walls, tiles);
  // (a window in a bay's side starts behind the corner, not on it; a pipe stands in it)
  walls.forEach(({ open, ends }, i) => {
    const { w, h } = tiles[i];
    for (const [at, before, after] of [[ends[0], 0, FRAME_MOST], [ends[1] && w - 1 - ends[1], FRAME_MOST, 0]]) {
      if (at) for (let y = 0; y < h; y++) for (let x = Math.max(0, at - AT_CORNER - before); x < Math.min(w, at + AT_CORNER + after + 1); x++) if (open[y * w + x] !== PIPE) open[y * w + x] = 0;
    }
  });
  // (a corner that stands out into the room gathers no shade)
  const outward = tiles.map((_, i) => outer?.[i] ?? false);
  endAtCabinets(walls, tiles, outward);
  for (let i = 0; i < tiles.length; i++) {
    const { x: left, y: low, w, h } = tiles[i];
    const wall = walls[i];
    if (wall.thing) {
      paintPipes(wall.thing, w, h, wall.ends);
      const at = (low * width + left) * 4 + 3;
      // (a TV's own rim, or the light it throws)
      const besideTv = (open, k) => [-4, 4, -4 * w, 4 * w].some(d => open[k + d] === 2 || open[k + d] === STANDS_OFF);
      // (in the wall's clean picture chips of old paint are as sharp as a switch: only a window's frame and the like count,
      // which go on from an opening. Switches are among the openings)
      const counts = k => !wall.calm(k) || [-2, 2, -2 * w, 2 * w].some(d => wall.open[k + d]);
      wall.flat = yield* flatThings(wall.colours, k => !wall.thing[k] && !wall.open[k] && pixels[at + ((k - k % w) / w * width + k % w) * 4] > 0 && !besideTv(wall.open, k), wall.colourOf, w, h, wall.ends, counts);
    }
    // (the scan swells out round a thing: what has the wall's own colour in its flat picture is the wall)
    let inSheet = null;
    if (wall.thing) {
      const like = likeWall(wall.colours, wall.colourOf, w);
      inSheet = yield* grow(yield* grow(Uint8Array.from(wall.thing, (v, k) => (v && wall.calm(k) && !like(k) ? 1 : 0)), w, h, 1), w, h, 1, 0);
      yield* dropSpecks(inSheet, w, h, 1, FLAT_LEAST);
    }
    const things = wall.thing ? yield* soften(Float32Array.from(wall.thing), w, h, 1) : null;
    const hangs = wall.thing ? yield* soften(Float32Array.from(wall.thing, (v, k) => (v || (wall.open[k] > 1 && wall.open[k] !== RECESS) ? 1 : 0)), w, h, HANG_WIDE) : null;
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
        const surface = wall.place ? wall.place[py * w + px] : 0;
        let light = shadeX[px] * shadeY[py];
        if (hangs) light *= 1 - HANG_SHADE * hangs[Math.min(h - 1, py + HANG_DOWN) * w + px];
        data[o] = Math.round(Math.min(255, light * LIGHT_BYTE));
        data[o + 1] = Math.round(255 * (things ? 1 - things[py * w + px] : 1));
        data[o + 2] = Math.round((surface / WALL_REACH + 1) / 2 * 255);
        data[o + 3] = OPEN_BYTE[wall.open[py * w + px]] || (inSheet?.[py * w + px] && wall.calm(py * w + px) ? 255 : 0) || (wall.flat?.[py * w + px] ? FLAT_BYTE : 0);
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
    for (let x = 0; ceiling && x < old.width; x++) {
      const step = ((x + 0.5) * COLOUR_BLOCK - left) * WALL_PIXEL / ceiling[i].step;
      const o = ((y + old.height) * old.width + x) * 4;
      old.data[o + 1] = Math.round(128 + Math.max(-1, Math.min(1, alongAt(ceiling[i].top, step) / TOP_RANGE)) * 127);
      // (the row that is half the light's tint is all of it: see wallGlowSteps)
      if (gy - COLOUR_BLOCK / 2 - low < h / 2) continue;
      const at = Math.max(0, Math.min(ceiling[i].top.length - 1, Math.round(step))) * 3;
      const sky = ceiling[i].sky?.subarray(at, at + 3);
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
      old.data[o + 3] = 1 + Math.round(walls[i].clean[c] * 254);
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
          if (data[o + 3] > 127 || data[o + 3] === OPEN_BYTE[PIPE]) break;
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
