/**
 * How light a scanned room is beside each of its walls, and how warm or cool that light. The walls' own photos do not
 * tell it (a dim wall and a dark one look the same); the ceiling does: it has one colour all over, nothing stands before
 * it, and a lamp's glow and a dim hallway show on it. Where it was not scanned, the floor tells. Same rules for every room.
 */

/** Steps (m) along a wall the light is told in, and how far (m) from the wall it is looked up. */
const LIGHT_STEP = 0.1;
const LOOK_IN = 0.25;
/** The light is a running mean over this many steps to both sides, twice: about a metre, light on a wall has no spots. */
const SMOOTH = 5;
/** A ceiling or floor tells the light when at least this share of the room's was seen. */
const LEAST_SEEN = 0.15;
/** What differs from its usual colour by this (shares of red, green and blue) is something else: a lamp's frame, a mat. */
const OTHER_COLOUR = 0.13;
/** Round a lamp a ceiling is brighter than its light at the walls: this much (log) over the usual at most. */
const MOST_GLOW = 0.3;
/** Walls dim faster than the ceiling and the floor do (those get more of the light that is thrown about). */
const WALLS_SHARE = { ceiling: 1.2, floor: 1 };
/** How much of the light's warmth (more red, less blue: a lamp; less red, more blue: a window) new paint shows, and its
 * most (log). Not its green: that is thrown up by an old wall's colour, and goes with it. */
const WARM_SHARE = 0.4;
const MOST_WARM = 0.02;
/** The ceiling's height beside a wall is told by this strip of it (m from the wall), over this many steps to both sides. */
const TOP_STRIP = [0.1, 0.18, 0.26, 0.34];
const TOP_ROUND = 5;

const middle = (values, share) => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))];

/** One picture from above ({ data: RGBA, w, h, minX, minZ, cell }) as light: blurred logs with how much was seen, or null. */
function* readLight(picture, area) {
  const { data, w, h, cell } = picture;
  const seen = [];
  for (let k = 0; k < w * h; k++) if (data[k * 4 + 3] > 127 && data[k * 4] + data[k * 4 + 1] + data[k * 4 + 2] > 24) seen.push(k);
  if (seen.length * cell * cell < LEAST_SEEN * area) return null;
  const share = (k, c) => data[k * 4 + c] / (data[k * 4] + data[k * 4 + 1] + data[k * 4 + 2]);
  const own = [0, 1, 2].map(c => middle(Float32Array.from(seen, k => share(k, c)), 0.5));
  yield;
  const like = seen.filter(k => Math.abs(share(k, 0) - own[0]) + Math.abs(share(k, 1) - own[1]) + Math.abs(share(k, 2) - own[2]) < OTHER_COLOUR);
  if (like.length * cell * cell < LEAST_SEEN * area) return null;
  const tone = k => Math.log((0.299 * data[k * 4] + 0.587 * data[k * 4 + 1] + 0.114 * data[k * 4 + 2]) / 255);
  const usual = middle(Float32Array.from(like, tone), 0.7);
  // [seen, brightness, warmth]
  let layers = Array.from({ length: 3 }, () => new Float32Array(w * h));
  for (const k of like) {
    layers[0][k] = 1;
    layers[1][k] = Math.min(MOST_GLOW, tone(k) - usual);
    layers[2][k] = (Math.log(Math.max(0.02, share(k, 0)) / own[0]) - Math.log(Math.max(0.02, share(k, 2)) / own[2])) / 2;
  }
  yield;
  const r = Math.max(1, Math.round(0.14 / cell));
  for (let pass = 0; pass < 4; pass++) {
    const [n, lines, step, line] = pass % 2 ? [h, w, w, 1] : [w, h, 1, w];
    layers = layers.map(from => {
      const to = new Float32Array(w * h);
      for (let l = 0; l < lines; l++) {
        let sum = 0;
        for (let i = -r; i < n; i++) {
          if (i + r < n) sum += from[l * line + (i + r) * step];
          if (i - r - 1 >= 0) sum -= from[l * line + (i - r - 1) * step];
          if (i >= 0) to[l * line + i * step] = sum / (2 * r + 1);
        }
      }
      return to;
    });
    yield;
  }
  return { ...picture, layers };
}

/**
 * The light along each of `frames` (wallFrames), from pictures of the `ceiling` and the `floor` from above (or null), in
 * steps: [{ step (m), tone, warm, top }]: `tone` and `warm` are logs (0: the room's usual) or null where neither tells of
 * them; `top` how much (m) higher than the room's height the ceiling is there, `sky` its colour (red, green, blue of
 * each step, or null). A picture's alpha tells how high it lies:
 * from `low` (128) to `high` (255).
 */
export function* roomLight(ceiling, floor, frames) {
  let area = 0;
  frames.forEach((f, i) => {
    const g = frames[(i + 1) % frames.length];
    area += (f.x * g.z - g.x * f.z) / 2;
  });
  const from = [];
  for (const [kind, picture] of [['ceiling', ceiling], ['floor', floor]]) {
    const light = picture && (yield* readLight(picture, Math.abs(area)));
    if (light) from.push({ ...light, share: WALLS_SHARE[kind] });
  }
  const { lines: tops, skies } = ceilingLine(ceiling, frames);
  yield;
  const walls = frames.map((f, wall) => {
    const n = Math.max(2, Math.ceil(f.length / LIGHT_STEP) + 1);
    const values = [0, 1].map(() => new Float32Array(n).fill(NaN));
    for (let i = 0; i < n; i++) {
      const along = Math.max(0.1, Math.min(f.length - 0.1, i * LIGHT_STEP));
      const x = f.x + f.ux * along + f.nx * LOOK_IN;
      const z = f.z + f.uz * along + f.nz * LOOK_IN;
      for (const { layers, w, h, minX, minZ, cell, share } of from) {
        const cx = Math.floor((x - minX) / cell);
        const cz = Math.floor((z - minZ) / cell);
        if (cx < 0 || cz < 0 || cx >= w || cz >= h) continue;
        const k = cz * w + cx;
        if (layers[0][k] < 0.12) continue;
        values[0][i] = layers[1][k] / layers[0][k] * share;
        values[1][i] = Math.max(-MOST_WARM, Math.min(MOST_WARM, layers[2][k] / layers[0][k] * WARM_SHARE));
        break;
      }
    }
    if (values[0].every(Number.isNaN)) return { step: LIGHT_STEP, tone: null, warm: null, top: tops[wall], sky: skies[wall] };
    // where neither was seen: from the nearest spots along the wall that were
    for (const line of values) {
      const known = [...line.keys()].filter(i => !Number.isNaN(line[i]));
      const was = line.slice();
      for (let i = 0; i < n; i++) {
        if (!Number.isNaN(was[i])) continue;
        const before = known.findLast(j => j < i) ?? known[0];
        const after = known.find(j => j > i) ?? before;
        line[i] = after === before ? was[before] : was[before] + (was[after] - was[before]) * Math.max(0, Math.min(1, (i - before) / (after - before)));
      }
    }
    const smooth = line => line.map((_, i) => {
      let sum = 0;
      for (let k = -SMOOTH; k <= SMOOTH; k++) sum += line[Math.max(0, Math.min(n - 1, i + k))];
      return sum / (SMOOTH * 2 + 1);
    });
    const [tone, warm] = values.map(line => smooth(smooth(line)));
    return { step: LIGHT_STEP, tone, warm, top: tops[wall], sky: skies[wall] };
  });
  // the light is as warm on both sides of a corner
  walls.forEach((wall, i) => {
    const next = walls[(i + 1) % walls.length];
    if (wall.warm && next.warm) meet(wall.warm, next.warm, 6);
  });
  return walls;
}

/** The end of one row of values and the start of the next brought to their mean, less and less over `reach` values. */
function meet(before, after, reach) {
  const last = before.length - 1;
  const gap = (after[0] - before[last]) / 2;
  for (let k = 0; k < before.length; k++) before[last - k] += gap * Math.exp(-k / reach);
  for (let k = 0; k < after.length; k++) after[k] -= gap * Math.exp(-k / reach);
}

/** How much higher (m) than the room's height the ceiling is along each wall, and its colour there, in steps. */
function ceilingLine(picture, frames) {
  const lines = frames.map(f => new Float32Array(Math.max(2, Math.ceil(f.length / LIGHT_STEP) + 1)).fill(NaN));
  if (!picture || picture.high === undefined) return { lines: lines.map(line => line.fill(0)), skies: lines.map(() => null) };
  const skies = lines.map(line => new Float32Array(line.length * 3));
  const { data, w, h, minX, minZ, cell, low, high } = picture;
  const every = [];
  frames.forEach((f, wall) => {
    const spots = Array.from(lines[wall], (_, i) => TOP_STRIP.flatMap(inward => {
      const along = Math.max(0.1, Math.min(f.length - 0.1, i * LIGHT_STEP));
      const x = Math.floor((f.x + f.ux * along + f.nx * inward - minX) / cell);
      const z = Math.floor((f.z + f.uz * along + f.nz * inward - minZ) / cell);
      const o = (z * w + x) * 4;
      return x < 0 || z < 0 || x >= w || z >= h || data[o + 3] < 128 ? [] : [o];
    }));
    lines[wall].forEach((_, i) => {
      const near = spots.slice(Math.max(0, i - TOP_ROUND), i + TOP_ROUND + 1).flat();
      if (near.length < 12) return;
      lines[wall][i] = low + (middle(near.map(o => data[o + 3]), 0.5) - 128) / 127 * (high - low);
      for (let c = 0; c < 3; c++) skies[wall][i * 3 + c] = middle(near.map(o => data[o + c]), 0.5);
      every.push(lines[wall][i]);
    });
  });
  const usual = every.length ? middle(every, 0.5) : 0;
  const smooth = lines.map(line => {
    const known = line.map(v => (Number.isNaN(v) || Math.abs(v - usual) > 0.12 ? usual : v));
    return known.map((_, i) => {
      let sum = 0;
      for (let k = -3; k <= 3; k++) sum += known[Math.max(0, Math.min(known.length - 1, i + k))];
      return sum / 7;
    });
  });
  return { lines: smooth, skies };
}
