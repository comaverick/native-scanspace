/**
 * The light that falls on each wall of a scanned room, told by the room itself: every spot of a wall gets what it sees
 * of the ceiling, the lamps on it, the floor and the furniture, in the colours the photos show. So a wall is bright by a
 * lamp, dim in a hallway, and shaded behind a wardrobe and round a TV, and a wooden floor warms its foot. The old walls'
 * own colours do not count: those are painted over. Same rules for every room.
 */
import { outerCorners, WALL_PIXEL, WALL_REACH } from './wallPaint';

/** The room is kept in blocks this wide (m), and the light in spots this wide. */
const BLOCK = 0.08;
export const GLOW_CELL = 0.08;
const FLOOR_BLOCKS = 3;
/** From each spot this many looks into the room, in as many turns (spots side by side look elsewhere: see `calm`). */
const LOOKS = 48;
const TURNS = 4;
const FARTHEST = 9;
/** A scan's bit is the wall's own when it lies this near (m) to its surface; a look starts this far off it and passes the
 * walls for its first steps (the scan's sheets are not flat). Where nothing hangs on the wall, what floats this near before
 * it is a flake of it. */
const OF_WALL = 0.09;
const LOOSE_OFF = 0.3;
const START_OFF = 0.05;
const PASS_WALLS = 0.35;
/** What is nearer (m) than this gives a wall no more light than this share of the room's usual: it stands in its own
 * shade there, which the photos, taken from its other side, do not show. (Not so the floor and the ceiling.) */
const NEAR = 0.5;
const NEAR_MOST = 0.7;
/** What a photo shows as white on a ceiling is a lamp or its glow, brighter than white: so much more. */
const LAMP_FROM = 0.5;
const LAMP_GAIN = 4;
/** New paint throws this share of its light on, and the light between the walls is counted this often. */
const THROWN = 0.5;
const BOUNCES = 3;
/** The light as the photos would show it: this power of it (a photo is told in steps of the eye, not of light), and how
 * much of its colour (the camera, too, takes most of it out), at most. */
const SHOWN = 0.95;
const TINT = 0.2;
const MOST_TINT = 0.05;

/** The light of two walls meets in their corner over about this many spots. */
const MEET_OVER = 3;

const LINEAR = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2);
const lum = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;

/**
 * The room in blocks, in steps, for wallGlow. `parts`: [{ positions, uvs, gains, indices, pictures: [{ data: RGBA, w, h }],
 * page (each corner's picture, or null: the first), owner (each triangle's piece, from 1, or 0) }]; `map`: wallPaintMap's.
 */
export function* roomBlocks(parts, frames, layout, map, height) {
  const [xs, zs] = [frames.map(f => f.x), frames.map(f => f.z)];
  const from = [Math.min(...xs) - 0.4, -0.2, Math.min(...zs) - 0.4];
  const size = [Math.max(...xs) + 0.4, height + 0.4, Math.max(...zs) + 0.4].map((v, c) => Math.ceil((v - from[c]) / BLOCK));
  const still = { sum: new Float32Array(size[0] * size[1] * size[2] * 3), count: new Uint16Array(size[0] * size[1] * size[2]), wall: new Uint8Array(size[0] * size[1] * size[2]) };
  const pieces = new Map(); // piece -> its bits: x, y, z, red, green, blue of each
  // the wall (from 1) whose own surface this is, or 0
  const ofWall = (x, y, z) => {
    let nearest = 0;
    let least = Infinity;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const [dx, dz] = [x - f.x, z - f.z];
      const along = dx * f.ux + dz * f.uz;
      const front = dx * f.nx + dz * f.nz;
      if (along < -0.1 || along > f.length + 0.1 || Math.abs(front) > WALL_REACH) continue;
      const t = layout.tiles[i];
      const px = Math.max(0, Math.min(t.w - 1, Math.floor(along / WALL_PIXEL)));
      const py = Math.max(0, Math.min(t.h - 1, Math.floor(y / WALL_PIXEL)));
      const o = ((t.y + py) * layout.width + t.x + px) * 4;
      // (a window, a curtain or a thing on the wall has its own colour and light)
      if (map.data[o + 1] <= 127 || map.data[o + 3] >= 40) continue;
      const off = front - (map.data[o + 2] / 127.5 - 1) * WALL_REACH;
      if (off < -OF_WALL || off > LOOSE_OFF || Math.abs(off) >= least) continue;
      least = Math.abs(off);
      nearest = i + 1;
    }
    return nearest;
  };
  let since = 0;
  for (const { positions: P, uvs, gains, indices: I, pictures, page, owner } of parts) {
    for (let t = 0; t < I.length / 3; t++) {
      if (++since % 1500 === 0) yield;
      const [a, b, c] = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
      const { data, w, h } = pictures[page ? page[a] : 0] || {};
      if (!data) continue;
      const wide = Math.max(Math.abs(P[a * 3] - P[b * 3]), Math.abs(P[a * 3 + 1] - P[b * 3 + 1]), Math.abs(P[a * 3 + 2] - P[b * 3 + 2]),
        Math.abs(P[a * 3] - P[c * 3]), Math.abs(P[a * 3 + 1] - P[c * 3 + 1]), Math.abs(P[a * 3 + 2] - P[c * 3 + 2]));
      const n = Math.max(1, Math.min(40, Math.ceil(wide / BLOCK)));
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n - i; j++) {
          const u = (i + 1 / 3) / n;
          const v = (j + 1 / 3) / n;
          const s = 1 - u - v;
          const x = P[a * 3] * s + P[b * 3] * u + P[c * 3] * v;
          const y = P[a * 3 + 1] * s + P[b * 3 + 1] * u + P[c * 3 + 1] * v;
          const z = P[a * 3 + 2] * s + P[b * 3 + 2] * u + P[c * 3 + 2] * v;
          const px = Math.max(0, Math.min(w - 1, Math.floor((uvs[a * 2] * s + uvs[b * 2] * u + uvs[c * 2] * v) * w)));
          const py = Math.max(0, Math.min(h - 1, Math.floor((uvs[a * 2 + 1] * s + uvs[b * 2 + 1] * u + uvs[c * 2 + 1] * v) * h)));
          const o = (py * w + px) * 4;
          const red = LINEAR[Math.min(255, Math.round(data[o] * gains[a * 3]))];
          const green = LINEAR[Math.min(255, Math.round(data[o + 1] * gains[a * 3 + 1]))];
          const blue = LINEAR[Math.min(255, Math.round(data[o + 2] * gains[a * 3 + 2]))];
          if (owner?.[t]) {
            if (!pieces.has(owner[t])) pieces.set(owner[t], []);
            pieces.get(owner[t]).push(x, y, z, red, green, blue);
            continue;
          }
          const [bx, by, bz] = [Math.floor((x - from[0]) / BLOCK), Math.floor((y - from[1]) / BLOCK), Math.floor((z - from[2]) / BLOCK)];
          if (bx < 0 || by < 0 || bz < 0 || bx >= size[0] || by >= size[1] || bz >= size[2]) continue;
          const k = bx + size[0] * (by + size[1] * bz);
          const high = y > height - 0.1;
          const wall = high ? 0 : ofWall(x, y, z);
          if (wall) {
            if (!still.count[k]) still.wall[k] = wall;
            continue;
          }
          const most = Math.max(red, green, blue);
          const lamp = y > height - 0.3 && most > LAMP_FROM ? 1 + (most - LAMP_FROM) * LAMP_GAIN / most : 1;
          still.wall[k] = 0;
          still.count[k]++;
          still.sum[k * 3] += red * lamp;
          still.sum[k * 3 + 1] += green * lamp;
          still.sum[k * 3 + 2] += blue * lamp;
        }
      }
    }
    yield;
  }
  return { from, size, still, pieces: new Map([...pieces].map(([id, bits]) => [id, Float32Array.from(bits)])) };
}

/** Looks from a wall into the room, spread as a wall takes light: [along, up, inward] of each. */
const looksOf = turn => Float32Array.from({ length: LOOKS * 3 }, (_, i) => {
  const at = Math.floor(i / 3);
  const wide = Math.sqrt((at + (turn + 0.5) / TURNS) / LOOKS);
  const round = at * 2.399963 + turn * 1.7;
  return [wide * Math.cos(round), wide * Math.sin(round), Math.sqrt(1 - wide * wide)][i % 3];
});

/**
 * The light on each wall, in steps: [{ w, h, light: [red, green, blue] of each spot, 1: the walls' usual }], rows from the
 * floor. `places`: piece -> null (where it was scanned) or { x, z, turn, fromX, fromZ }; a piece not in it is gone.
 */
export function* wallGlow({ from, size, still, pieces }, frames, layout, map, height, places) {
  const [W, H, D] = size;
  const sum = still.sum.slice();
  const count = still.count.slice();
  const wall = still.wall.slice();
  yield;
  // what the scan left loose in and round a piece goes with it (not the floor it stood on)
  for (const [id, bits] of pieces) {
    if (places.get(id) === null) continue;
    for (let i = 0; i < bits.length; i += 6) {
      if (i % 3000 === 2994) yield;
      const [bx, by, bz] = [0, 1, 2].map(c => Math.floor((bits[i + c] - from[c]) / BLOCK));
      for (let k = 0; k < 27; k++) {
        const [x, y, z] = [bx + k % 3 - 1, by + Math.floor(k / 3) % 3 - 1, bz + Math.floor(k / 9) - 1];
        if (x < 0 || y <= FLOOR_BLOCKS || z < 0 || x >= W || y >= H || z >= D) continue;
        const at = x + W * (y + H * z);
        if (count[at]) sum.fill(0, at * 3, at * 3 + 3);
        count[at] = 0;
      }
    }
    yield;
  }
  for (const [id, bits] of pieces) {
    const to = places.get(id);
    if (to === undefined) continue;
    const [cos, sin] = to ? [Math.cos(to.turn), Math.sin(to.turn)] : [1, 0];
    for (let i = 0; i < bits.length; i += 6) {
      if (i % 12000 === 11994) yield;
      let [x, z] = [bits[i], bits[i + 2]];
      if (to) [x, z] = [(x - to.fromX) * cos + (z - to.fromZ) * sin + to.x, (z - to.fromZ) * cos - (x - to.fromX) * sin + to.z];
      const [bx, by, bz] = [Math.floor((x - from[0]) / BLOCK), Math.floor((bits[i + 1] - from[1]) / BLOCK), Math.floor((z - from[2]) / BLOCK)];
      if (bx < 0 || by < 0 || bz < 0 || bx >= W || by >= H || bz >= D) continue;
      const k = bx + W * (by + H * bz);
      wall[k] = 0;
      count[k]++;
      for (let c = 0; c < 3; c++) sum[k * 3 + c] += bits[i + 3 + c];
    }
    yield;
  }
  const mean = [0, 0, 0];
  let filled = 0;
  // how many blocks (along x, y and z together) from each to the nearest that holds something
  const off = new Uint8Array(W * H * D);
  for (let k = 0; k < off.length; k++) {
    off[k] = count[k] || wall[k] ? 0 : 60;
    if (!count[k]) continue;
    filled++;
    for (let c = 0; c < 3; c++) mean[c] += (sum[k * 3 + c] /= count[k]);
    if (filled % 4000 === 0) yield;
  }
  if (!filled) return null;
  for (let c = 0; c < 3; c++) mean[c] /= filled;
  const usual = lum(...mean);
  yield;
  for (const way of [1, -1]) {
    for (let i = 0; i < D; i++) {
      const z = way > 0 ? i : D - 1 - i;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          let k = x + W * (y + H * z);
          if (way < 0) k = W - 1 - x + W * (H - 1 - y + H * z);
          const [bx, by] = way > 0 ? [x, y] : [W - 1 - x, H - 1 - y];
          let least = off[k];
          const beside = [bx - way, by - way, z - way];
          if (beside[0] >= 0 && beside[0] < W) least = Math.min(least, off[k - way] + 1);
          if (beside[1] >= 0 && beside[1] < H) least = Math.min(least, off[k - way * W] + 1);
          if (beside[2] >= 0 && beside[2] < D) least = Math.min(least, off[k - way * W * H] + 1);
          off[k] = least;
        }
      }
      if (i % 4 === 3) yield;
    }
  }
  const looks = Array.from({ length: TURNS }, (_, turn) => looksOf(turn));
  const grids = [];
  let spots = 0;
  for (const f of frames) {
    grids.push({ w: Math.max(2, Math.ceil(f.length / GLOW_CELL)), h: Math.max(2, Math.ceil(height / GLOW_CELL)), at: spots });
    spots += grids.at(-1).w * grids.at(-1).h;
  }
  const own = new Float32Array(spots * 3); // what comes from the room, and which spots of other walls each look meets
  const met = new Int32Array(spots * LOOKS).fill(-1);
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const { w, h, at } = grids[i];
    const tile = layout.tiles[i];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if ((y * w + x) % 24 === 23) yield;
        const along = (x + 0.5) * f.length / w;
        const up = (y + 0.5) * height / h;
        const o = ((tile.y + Math.min(tile.h - 1, Math.floor(up / WALL_PIXEL))) * layout.width + tile.x + Math.min(tile.w - 1, Math.floor(along / WALL_PIXEL))) * 4;
        const out = (map.data[o + 2] / 127.5 - 1) * WALL_REACH + START_OFF;
        const [sx, sz] = [f.x + f.ux * along + f.nx * out - from[0], f.z + f.uz * along + f.nz * out - from[2]];
        const sy = up - from[1];
        const spot = at + y * w + x;
        const ways = looks[(x % 2) + (y % 2) * 2];
        let [red, green, blue] = [0, 0, 0];
        for (let n = 0; n < LOOKS; n++) {
          const [p, q, r] = [ways[n * 3], ways[n * 3 + 1], ways[n * 3 + 2]];
          const dx = f.ux * p + f.nx * r;
          const dz = f.uz * p + f.nz * r;
          let seen = -1;
          for (let d = 0.04; d < FARTHEST;) {
            const bx = Math.floor((sx + dx * d) / BLOCK);
            const by = Math.floor((sy + q * d) / BLOCK);
            const bz = Math.floor((sz + dz * d) / BLOCK);
            if (bx < 0 || by < 0 || bz < 0 || bx >= W || by >= H || bz >= D) break;
            const k = bx + W * (by + H * bz);
            const free = off[k];
            if (free) {
              d += Math.max(0.6, (free - 1) / 1.75) * BLOCK;
              continue;
            }
            if (wall[k]) {
              if (d < PASS_WALLS || wall[k] === i + 1) {
                d += BLOCK * 0.6;
                continue;
              }
              const g = frames[wall[k] - 1];
              const grid = grids[wall[k] - 1];
              const [ox, oz] = [sx + from[0] + dx * d - g.x, sz + from[2] + dz * d - g.z];
              const gx = Math.max(0, Math.min(grid.w - 1, Math.floor((ox * g.ux + oz * g.uz) / g.length * grid.w)));
              const gy = Math.max(0, Math.min(grid.h - 1, Math.floor((up + q * d) / height * grid.h)));
              met[spot * LOOKS + n] = grid.at + gy * grid.w + gx;
              seen = -2;
              break;
            }
            seen = k;
            const high = up + q * d;
            if (d < NEAR && high > 0.1 && high < height - 0.25) {
              const most = usual * NEAR_MOST / Math.max(1e-4, lum(sum[k * 3], sum[k * 3 + 1], sum[k * 3 + 2]));
              if (most < 1) {
                red += sum[k * 3] * most;
                green += sum[k * 3 + 1] * most;
                blue += sum[k * 3 + 2] * most;
                seen = -2;
              }
            }
            break;
          }
          if (seen === -2) continue;
          red += seen < 0 ? mean[0] : sum[seen * 3];
          green += seen < 0 ? mean[1] : sum[seen * 3 + 1];
          blue += seen < 0 ? mean[2] : sum[seen * 3 + 2];
        }
        own[spot * 3] = red / LOOKS;
        own[spot * 3 + 1] = green / LOOKS;
        own[spot * 3 + 2] = blue / LOOKS;
      }
    }
  }
  yield;
  let light = own.slice();
  for (let bounce = 0; bounce < BOUNCES; bounce++) {
    const was = light;
    light = own.slice();
    for (let s = 0; s < spots; s++) {
      if (s % 400 === 399) yield;
      for (let n = 0; n < LOOKS; n++) {
        const other = met[s * LOOKS + n];
        if (other < 0) continue;
        for (let c = 0; c < 3; c++) light[s * 3 + c] += was[other * 3 + c] * THROWN / LOOKS;
      }
    }
    yield;
  }
  const all = [0, 1, 2].map(c => Float32Array.from({ length: spots }, (_, s) => light[s * 3 + c]).sort()[spots >> 1] || 1);
  const walls = [];
  for (const { w, h, at } of grids) {
    walls.push({ w, h, light: calm(calm(Float32Array.from({ length: w * h * 3 }, (_, i) => light[at * 3 + i] / all[i % 3]), w, h), w, h) });
    yield;
  }
  // in a corner that does not stand out into the room both walls have the same light
  const outer = outerCorners(frames);
  walls.forEach((next, i) => {
    if (outer[i]) return;
    const last = (i + walls.length - 1) % walls.length;
    const before = walls[last];
    // (where the corner is on each: before a window's bay it stands inside the outline)
    const atA = Math.max(0, before.w - 1 - Math.round((map.ends?.[last][1] || 0) / GLOW_CELL));
    const atB = Math.min(next.w - 1, Math.round((map.ends?.[i][0] || 0) / GLOW_CELL));
    for (let k = 0; k < before.h * 3; k++) {
      const [row, c] = [Math.floor(k / 3), k % 3];
      const [a, b] = [(row * before.w + atA) * 3 + c, (row * next.w + atB) * 3 + c];
      const half = Math.log(Math.max(0.05, next.light[b]) / Math.max(0.05, before.light[a])) / 2;
      for (let x = atA; x >= 0 && x > atA - MEET_OVER * 4; x--) before.light[a + (x - atA) * 3] *= Math.exp(half * Math.exp((x - atA) / MEET_OVER));
      for (let x = atB; x < next.w && x < atB + MEET_OVER * 4; x++) next.light[b + (x - atB) * 3] *= Math.exp(-half * Math.exp((atB - x) / MEET_OVER));
    }
  });
  return walls;
}

/** Each spot with its neighbours: the four turns of the looks together. */
function calm(from, w, h) {
  const to = new Float32Array(from.length);
  for (let y = 0; y < h; y++) {
    const rows = [Math.max(0, y - 1), y, Math.min(h - 1, y + 1)];
    for (let x = 0; x < w; x++) {
      const [before, after] = [Math.max(0, x - 1), Math.min(w - 1, x + 1)];
      for (let c = 0; c < 3; c++) {
        const row = r => from[(rows[r] * w + before) * 3 + c] + 2 * from[(rows[r] * w + x) * 3 + c] + from[(rows[r] * w + after) * 3 + c];
        to[(y * w + x) * 3 + c] = (row(0) + 2 * row(1) + row(2)) / 16;
      }
    }
  }
  return to;
}

/** The light of wallGlow at a spot of one wall (m along it, m up), as new paint shows it: [brightness, red, blue]. */
export function glowAt({ w, h, light }, across, up, to) {
  const x = Math.max(0, Math.min(w - 1.001, across * w - 0.5));
  const y = Math.max(0, Math.min(h - 1.001, up * h - 0.5));
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [x - i, y - j];
  const k = (j * w + i) * 3;
  const one = c => (light[k + c] * (1 - u) + light[k + 3 + c] * u) * (1 - v) + (light[k + w * 3 + c] * (1 - u) + light[k + w * 3 + 3 + c] * u) * v;
  const [red, green, blue] = [one(0), one(1), one(2)];
  const tint = colour => Math.exp(Math.max(-MOST_TINT, Math.min(MOST_TINT, Math.log(Math.max(0.05, colour) / Math.max(0.05, green)) * TINT)));
  to[0] = Math.max(0.01, lum(red, green, blue)) ** SHOWN;
  to[1] = tint(red);
  to[2] = tint(blue);
  return to;
}
